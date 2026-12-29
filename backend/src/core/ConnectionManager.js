const { firstValueFrom } = require('rxjs');
const { Subject } = require('rxjs');
const fs = require('fs');
const path = require('path');
const { classifyConnectionError } = require('./errors');
const deviceStore = require('./DeviceStore');
const { rpcXmlToRequest, isCreateSubscription } = require('./xmlRpc');
// YANG 插件 worker 管理器：fetchSchemasFromDevice 把拉到的 .yang 写到 worker 的
// models 目录（client.MODELS_DIR），与 worker / loader._pick_latest 看的是同一份。
const yanggenClient = require('../plugins/yanggen/Client');

// netconf-client@2.x 是 ESM-only（"type":"module"），无法用 require() 加载。
// 这里用懒加载：第一次实际需要 new Netconf(...) 时才动态 import()，
// 之后缓存到模块级变量，避免每次连接都重复加载。
let _NetconfCtor = null;
async function loadNetconf() {
  if (_NetconfCtor) return _NetconfCtor;
  const mod = await import('netconf-client');
  _NetconfCtor = mod.Netconf;
  if (!_NetconfCtor) {
    throw new Error("netconf-client did not export 'Netconf'");
  }
  return _NetconfCtor;
}

// 创建经过统一加固的 Netconf 客户端实例。
//
// netconf-client@2.x 的 parseXml 在 rpc-reply 里发现 <rpc-error> 时会调用
// this.hasError(reply['rpc-reply'])，非空就 throw Error('Netconf RPC error: ...')；
// 随后 sendRequest/sendXml 的 catchError 调 handleError(err)，销毁 channel 与
// sshClient 并把 netconfChannelSubject$ 推到 error 态——整条 SSH 会话被拆掉。
// 对 NETCONF 调试工具而言，<rpc-error> 是设备正常的应用层协议回复（操作不支持、
// 参数错误等），不是传输层断连，不应毁掉会话。这里把实例的 hasError 覆盖为
// 返回 undefined，parseXml 便正常返回 { parsed, original }，rpcExec 得到
// { xml: 原始 rpc-reply, result: 解析对象 }，会话保持存活。
//
// 真正的 SSH/超时/消息过大等错误不走 hasError，仍由库的 handleError 处理。
// 注意：rpcStream 还会在首帧不是 <ok/> 时主动抛错并 handleError（订阅首帧收到
// rpc-error 仍可能拆会话），这里不改变库内那部分行为。
function createNetconfClient(Netconf, params) {
  const netconf = new Netconf(params);
  netconf.hasError = () => undefined;
  return netconf;
}
// 从 netconf 响应中尽量解析出设备能力列表。
// netconf-client 2.x：hello() 返回 { xml, result: { hello: { capabilities: { capability: [...] } } } }；
// 旧版/其它路径可能把 capabilities 放在 result.capabilities / result.data.capabilities 下。
function parseCapabilities(result) {
  try {
    if (result && typeof result === 'object') {
      const hello = (result.result && result.result.hello) || result.hello || (result.rpc && result.rpc.hello);
      if (hello && hello.capabilities) {
        const raw = hello.capabilities.capability;
        const list = Array.isArray(raw) ? raw : (raw !== undefined && raw !== null ? [raw] : []);
        const caps = list
          .map((c) => (c && typeof c === 'object' ? c._ : c))
          .filter((c) => typeof c === 'string' && c.length > 0);
        if (caps.length > 0) return caps;
      }
      if (Array.isArray(result.capabilities)) return result.capabilities;
      if (result.data && Array.isArray(result.data.capabilities)) return result.data.capabilities;
      if (result.rpc && Array.isArray(result.rpc.capabilities)) return result.rpc.capabilities;
    }
  } catch (capError) {
    console.error('Error parsing device capabilities:', capError);
  }
  return [];
}

// 先尝试从 getData 结果解析能力（兼容旧结构）；为空时再取 netconf-client 的 hello
// 报文（2.x 的能力实际在这里）。hello 拿不到时保持空列表，不影响连接。
async function resolveDeviceCapabilities(netconf, getDataResult) {
  let caps = parseCapabilities(getDataResult);
  if (caps.length === 0) {
    try {
      const helloResult = await firstValueFrom(netconf.hello());
      caps = parseCapabilities(helloResult);
    } catch (e) {
      /* hello 不可用：保持空能力列表 */
    }
  }
  return caps;
}

class ConnectionManager {
  constructor() {
    this.connections = new Map();
    this.heartbeatIntervals = new Map();
    this.heartbeatIntervalMs = 30000; // 默认30秒心跳
    this.reconnectAttempts = new Map(); // 记录每个连接的重连次数，避免无限重连
    // 重连冷却：记录每个连接最近一次发起重连的时间戳。
    // 心跳触发的重连若距上次重连不足 reconnectCooldownMs，则跳过本次重连，
    // 避免设备"SSH 能连上但 NETCONF 通道随即被关"时陷入每 30s 一次的
    // 重连风暴（曾出现 28 次 "Auto-reconnect succeeded" 后 ECONNABORTED 崩溃）。
    this.lastReconnectAt = new Map();
    this.reconnectCooldownMs = 60000; // 60s 冷却
    // 心跳事件推送器：由 index.js 注入 (payload) => io.emit('heartbeatUpdate', payload)。
    // 不在模块顶部 require io 以避免循环依赖（参考 NotificationManager 的处理）。
    this.heartbeatEmitter = null;
    // 模型导入进度推送器：由 index.js 注入 (payload) => io.emit('schemaImportProgress', payload)。
    // fetchSchemasFromDevice 在列/拉/写每个 schema 时调用，前端实时展示进度。
    this.importProgressEmitter = null;
    // 后台模型清理定时器（startStaleModelCleanup 启动，shutdown 停止）
    this._modelCleanupTimer = null;

    // 启动时从磁盘恢复已持久化的设备列表（仅注册，不自动连接）
    this.loadPersistedDevices();
  }

  // 注册内置虚拟演示设备（demo-device）。
  // 由 index.js 在 simdevice 插件启动成功后调用。虚拟设备：
  //   - 不持久化（每次启动动态注册，避免 devices.json 残留）
  //   - 带 virtual: true 标记，前端据此显示 Demo 徽标、隐藏编辑/删除
  //   - 禁止改名/改配置/删除（保护逻辑在 updateDevice/closeConnection）
  //
  // 同名冲突保护：
  //   - 无同名连接：直接以 desc.id 注册（通常为 demo-device，README/前端依赖）。
  //   - 已有同名连接且它已是 virtual，或其配置与 desc.config 等价（host、
  //     String(port)、username、password 全相同，视为旧版本无 virtual 标记的
  //     历史残留）：摘除旧条目，以插件当前描述注册虚拟设备。
  //   - 否则视为用户真实设备：保留原设备不动（否则 persistDevices 过滤 virtual
  //     后会把用户原设备从 devices.json 抹掉），另选第一个空闲的备用 id
  //     '<desc.id>-2'、'<desc.id>-3'… 注册虚拟设备，并 console.warn 提示。
  registerVirtualDevice(desc) {
    if (!desc || !desc.id || !desc.config) {
      throw new Error('registerVirtualDevice requires { id, config }');
    }

    let id = desc.id;
    if (this.connections.has(id)) {
      const existing = this.connections.get(id);
      if (existing.virtual || this._isSameDeviceConfig(existing.config, desc.config)) {
        this.connections.delete(id);
      } else {
        let suffix = 2;
        while (this.connections.has(`${desc.id}-${suffix}`)) {
          suffix += 1;
        }
        id = `${desc.id}-${suffix}`;
        console.warn(
          `ConnectionManager: virtual device id '${desc.id}' is occupied by an existing user device; ` +
            `registering the built-in demo device as '${id}' instead`,
        );
      }
    }

    this.connections.set(id, {
      id,
      config: desc.config,
      netconf: null,
      status: 'disconnected',
      lastActivity: new Date(),
      lastHeartbeat: null,
      heartbeatStatus: 'unknown',
      heartbeatHistory: [],
      deviceCapabilities: [],
      connectionError: null,
      virtual: true,
      rpcLock: Promise.resolve()
    });
    console.log(`ConnectionManager: registered virtual demo device '${id}' (${desc.config.host}:${desc.config.port})`);
    return { id, status: 'disconnected', message: 'Virtual demo device registered' };
  }

  // 配置等价判断：host、String(port)、username、password 全相同即视为同一设备。
  // 用于识别旧版本未带 virtual 标记时残留在 connections 里的演示设备条目。
  _isSameDeviceConfig(a, b) {
    if (!a || !b) return false;
    return (
      a.host === b.host &&
      String(a.port) === String(b.port) &&
      a.username === b.username &&
      a.password === b.password
    );
  }

  // 判断某设备是否为受保护的虚拟演示设备
  isVirtualDevice(id) {
    const conn = this.connections.get(id);
    return !!(conn && conn.virtual);
  }

  // 由 index.js 启动后注入，让 checkHeartbeat 能把每次心跳结果实时推给前端
  setHeartbeatEmitter(fn) {
    this.heartbeatEmitter = typeof fn === 'function' ? fn : null;
  }

  // 由 index.js 注入，让 fetchSchemasFromDevice 能把每个 schema 的拉取进度推给前端
  setImportProgressEmitter(fn) {
    this.importProgressEmitter = typeof fn === 'function' ? fn : null;
  }

  // 从持久化存储加载设备
  loadPersistedDevices() {
    const persisted = deviceStore.loadDevices();
    if (persisted.length === 0) return;

    for (const dev of persisted) {
      // 跳过已存在的同名设备，避免重复加载
      if (this.connections.has(dev.id)) continue;

      this.connections.set(dev.id, {
        id: dev.id,
        config: dev.config,
        netconf: null,
        status: 'disconnected',
        lastActivity: new Date(),
        lastHeartbeat: null,
        heartbeatStatus: 'unknown',
        heartbeatHistory: [],   // 每连接一份心跳历史（内存，上限 100 条）
        deviceCapabilities: [],
        connectionError: null,
        // 每连接一把 RPC 串行锁：保证任一时刻最多一个 rpcExec 在飞。
        // 详见 _acquireRpcLock 的注释——netconf-client 在 rpc-error 时会
        // 销毁共享 SSH 通道并 fan-out 错误，并发 RPC 会互相串扰错误归因。
        rpcLock: Promise.resolve()
      });
    }
    console.log(`ConnectionManager: restored ${persisted.length} persisted device(s)`);
  }

  // 将当前所有设备配置持久化（明文落盘）。
  // 虚拟演示设备不落盘：每次启动由 registerVirtualDevice 动态注册。
  persistDevices() {
    const devices = Array.from(this.connections.values())
      .filter((d) => !d.virtual)
      .map((d) => ({
        id: d.id,
        config: d.config
      }));
    deviceStore.saveDevices(devices);
  }

  // 获取所有连接（Map）
  getConnectionsMap() {
    return this.connections;
  }

  // 添加设备配置（不立即连接）
  addDevice(id, config) {
    if (this.connections.has(id)) {
      throw new Error(`Device with id '${id}' already exists`);
    }

    const device = {
      id,
      config,
      netconf: null,
      status: 'disconnected',
      lastActivity: new Date(),
      lastHeartbeat: null,
      heartbeatStatus: 'unknown',
      heartbeatHistory: [],   // 每连接一份心跳历史（内存，上限 100 条）
      deviceCapabilities: [],
      connectionError: null,
      // 每连接一把 RPC 串行锁：保证任一时刻最多一个 rpcExec 在飞。
      // 详见 _acquireRpcLock 的注释——netconf-client 在 rpc-error 时会
      // 销毁共享 SSH 通道并 fan-out 错误，并发 RPC 会互相串扰错误归因。
      rpcLock: Promise.resolve()
    };
    
    this.connections.set(id, device);
    this.persistDevices();

    return {
      id,
      status: 'disconnected',
      message: 'Device added successfully'
    };
  }

  // 测试连接（不保存连接）
  async testConnection(config) {
    try {
      const { host, port, username, password } = config;

      const Netconf = await loadNetconf();
      const netconf = createNetconfClient(Netconf, {
        host,
        port: parseInt(port) || 830,
        user: username,
        pass: password
      });

      // 测试连接
      const result = await firstValueFrom(netconf.getData('/'));

      // 解析设备能力
      const deviceCapabilities = await resolveDeviceCapabilities(netconf, result);

      // 关闭测试连接
      try {
        await firstValueFrom(netconf.close());
      } catch (e) {
        // 忽略关闭错误
      }

      return {
        success: true,
        message: 'Connection test successful',
        deviceCapabilities: deviceCapabilities
      };
    } catch (error) {
      console.error('Connection test failed:', error);
      const classified = classifyConnectionError(error, config);
      return {
        success: false,
        code: classified.code,
        message: classified.message,
        originalError: classified.originalError
      };
    }
  }

  // 连接到设备
  async connectDevice(id) {
    const device = this.connections.get(id);
    if (!device) {
      throw new Error('Device not found');
    }

    if (device.status === 'connected') {
      return {
        id,
        status: 'connected',
        message: 'Device already connected',
        deviceCapabilities: device.deviceCapabilities
      };
    }

    try {
      const { host, port, username, password } = device.config;

      const Netconf = await loadNetconf();
      const netconf = createNetconfClient(Netconf, {
        host,
        port: parseInt(port) || 830,
        user: username,
        pass: password
      });

      // 测试连接并获取设备能力
      const result = await firstValueFrom(netconf.getData('/'));

      // 解析设备能力
      const deviceCapabilities = await resolveDeviceCapabilities(netconf, result);

      // 更新设备信息
      device.netconf = netconf;
      device.status = 'connected';
      device.lastActivity = new Date();
      device.heartbeatStatus = 'ok';
      device.deviceCapabilities = deviceCapabilities;
      device.connectionError = null;

      this.connections.set(id, device);

      // 连接成功，重置重连计数
      this.reconnectAttempts.set(id, 0);

      // 确保设备模型目录存在（如无则创建，已有则保留）。
      // 重连成功时清掉 lastDisconnectedAt —— 否则服务重启后设备处于"已注册未连接"状态，
      // 残留的断开时间戳会让 TTL 清理误删仍在使用中的模型缓存。
      const deviceModelsDir = this._ensureDeviceModelsDir(id);
      if (deviceModelsDir) {
        this._updateDeviceModelsMeta(id, {
          deviceId: id,
          lastConnectedAt: Date.now(),
          lastDisconnectedAt: null,
        });
      }

      // 启动心跳
      this.startHeartbeat(id);

      return {
        id,
        status: 'connected',
        message: 'Device connected successfully',
        deviceCapabilities: deviceCapabilities
      };
    } catch (error) {
      console.error(`Connection failed for ${id}:`, error);
      const classified = classifyConnectionError(error, device.config);

      device.status = 'disconnected';
      device.connectionError = classified.message;

      throw new Error(JSON.stringify({
        code: classified.code,
        message: classified.message,
        originalError: classified.originalError
      }));
    }
  }

  // 断开设备连接
  async disconnectDevice(id) {
    const device = this.connections.get(id);
    if (!device) {
      throw new Error('Device not found');
    }

    if (device.status !== 'connected') {
      return {
        id,
        status: 'disconnected',
        message: 'Device already disconnected'
      };
    }

    try {
      // 停止心跳
      this.stopHeartbeat(id);

      if (device.netconf) {
        // 同样走 RPC 串行锁：close() 内部会发 <close-session>（经 sendRequest →
        // sendXml → parseXml），与正在飞的用户 RPC 并发时同样会被 rpc-error
        // fan-out 串扰错误归因。等正在飞的 RPC 完成再关，避免把它的错误记成
        // close 相关的错误。锁在 finally 里释放，关闭失败也释放。
        const release = await this._acquireRpcLock(device);
        try {
          await firstValueFrom(device.netconf.close());
        } finally {
          release();
        }
      }

      device.netconf = null;
      device.status = 'disconnected';
      device.heartbeatStatus = 'unknown';
      device.connectionError = null;

      // 手动断开时清理本连接上残留的订阅 stream：通知各 rpcStream 停止，
      // 清空 connection.subscriptions。注意这里不注销 notificationManager 的
      // 登记表——登记表跨重连保留，restoreSubscriptions 才有原始 XML 可用。
      // 手动断开不同于重连：用户显式断开通常意味着不再需要这些订阅，
      // 但保留登记表也无害，重连后是否恢复由 restoreSubscriptions 按需触发。
      this._cleanupConnectionSubscriptions(device);

      // 记录断开时间供 7 天 TTL 清理（成功断开路径）
      this._updateDeviceModelsMeta(id, {
        deviceId: id,
        lastDisconnectedAt: Date.now(),
      });

      return {
        id,
        status: 'disconnected',
        message: 'Device disconnected successfully'
      };
    } catch (error) {
      // 即使关闭失败也停止心跳和清理
      this.stopHeartbeat(id);
      device.netconf = null;
      device.status = 'disconnected';
      device.heartbeatStatus = 'unknown';

      // 失败路径也清理残留订阅 stream
      this._cleanupConnectionSubscriptions(device);

      // 失败路径也记录断开时间（关闭出错更不该留模型目录）
      this._updateDeviceModelsMeta(id, {
        deviceId: id,
        lastDisconnectedAt: Date.now(),
      });

      throw new Error(`Failed to disconnect: ${error.message}`);
    }
  }

  // 清理某连接上残留的订阅 stream：通知各 rpcStream 的 stop$ 停止，清空
  // connection.subscriptions Map。只动 connection 上的运行时订阅状态，不碰
  // notificationManager 登记表（登记表跨重连保留，用于 restoreSubscriptions）。
  // 在 disconnectDevice 成功/失败两条路径都会调用，确保旧客户端上的 rx 流不会
  // 在库内部触发无意义的 error 回调。
  _cleanupConnectionSubscriptions(connection) {
    if (!connection || !connection.subscriptions) return;
    for (const sub of connection.subscriptions.values()) {
      try {
        if (sub.stop$) { sub.stop$.next(); sub.stop$.complete(); }
      } catch (e) { /* 旧流已出错/完成，忽略 */ }
    }
    connection.subscriptions.clear();
  }

  // 启动心跳
  startHeartbeat(id) {
    if (this.heartbeatIntervals.has(id)) {
      this.stopHeartbeat(id);
    }

    const interval = setInterval(async () => {
      await this.checkHeartbeat(id);
    }, this.heartbeatIntervalMs);

    this.heartbeatIntervals.set(id, interval);
  }

  // 停止心跳
  stopHeartbeat(id) {
    if (this.heartbeatIntervals.has(id)) {
      clearInterval(this.heartbeatIntervals.get(id));
      this.heartbeatIntervals.delete(id);
    }
  }

  // 检查心跳
  async checkHeartbeat(id) {
    const connection = this.connections.get(id);
    if (!connection) {
      this.stopHeartbeat(id);
      return;
    }

    // 已断开的连接不再发心跳，避免在死连接上反复报错
    if (connection.status !== 'connected') {
      this.stopHeartbeat(id);
      return;
    }

    let probeResult;
    try {
      // 发送心跳探针检查会话是否存活。探针实现见 sendHeartbeatProbe：
      // 优先无侵入地读 SSH 通道状态，状态不明确时才兜底发轻量 RPC。
      // 关键是探针被设备以 rpc-error 拒绝时不能把连接拆掉重连——见下面
      // "Netconf RPC error:" 分支的说明。
      probeResult = await this.sendHeartbeatProbe(connection);
    } catch (error) {
      const msg = (error && error.message) ? error.message : String(error);

      // 区分应用层错误与传输层错误：
      //   - "Netconf RPC error:" 前缀 → 设备回了 rpc-error，连接本身是好的
      //   - 其他（timeout / closed / SSH error 等）→ 传输层断了
      if (msg.startsWith('Netconf RPC error:')) {
        // 应用层拒绝：连接健康，只是这个探针被设备拒了。不要拆连接、不要重连，
        // 否则会把同会话上正在进行的用户请求拖进重连风暴（曾出现 wsses get
        // 被串上心跳的 "configuration" 错误的现象）。
        console.warn(`Heartbeat probe rejected by device for ${id} (connection still healthy): ${msg}`);
        connection.lastHeartbeat = new Date();
        connection.heartbeatStatus = 'warning';
        connection.status = 'connected';
        this.reconnectAttempts.set(id, 0);
        this.recordHeartbeat(connection, 'warning', msg);
        return;
      }

      // 真正的传输层断开：彻底清理 + 尝试重连
      console.error(`Heartbeat failed for ${id}:`, msg);

      // 关键：失败时必须彻底清理，否则会进入僵尸态——
      // 旧 netconf 客户端留在内存里，每 30s 还在死连接上抛错，
      // 且再次 connectDevice 会 new 一个新 Netconf 覆盖旧的，造成泄漏。
      this.stopHeartbeat(id);
      connection.heartbeatStatus = 'error';
      connection.status = 'disconnected';
      connection.netconf = null;
      connection.connectionError = `Heartbeat failed: ${msg}`;
      this.recordHeartbeat(connection, 'error', msg);

      // 尝试一次保守的自动重连：仅对曾被用户主动连接过的设备，
      // 且重连失败不会再次进入此分支递归（reconnectDevice 内部失败只记录不重试）
      this.attemptReconnect(id).catch((reconnectError) => {
        console.error(`Auto-reconnect failed for ${id}:`, reconnectError.message);
      });
      return;
    }

    // 探针返回但未抛错：根据 probeResult.alive 判定。
    if (probeResult && probeResult.alive === false) {
      // 状态查询得出"非 ready"（如 connecting / uninitialized）：会话还在建立或
      // 库内部尚未确认断连。既不算成功也不算传输层断连，记一条 warning，不动连接。
      const detail = probeResult.state ? `state=${probeResult.state}` : probeResult.via || 'unknown';
      connection.lastHeartbeat = new Date();
      connection.heartbeatStatus = 'warning';
      connection.status = 'connected';
      this.recordHeartbeat(connection, 'warning', `Channel not ready (${detail})`);
      return;
    }

    // 探针确认会话存活（state===ready 或 RPC 成功）：连接健康
    connection.lastHeartbeat = new Date();
    connection.heartbeatStatus = 'ok';
    connection.status = 'connected';
    // 心跳成功则清零重连计数
    this.reconnectAttempts.set(id, 0);
    this.recordHeartbeat(connection, 'ok');
  }

  // 发送心跳探针。
  //
  // 设计目标：检查会话是否还活着，但**不能**因为探针被设备拒绝（应用层 rpc-error）
  // 而把连接拆掉重连——否则会把同 SSH 会话上正在进行的用户请求拖进重连风暴
  // （曾出现 wsses get 被串上心跳 "configuration" 错误的现象）。
  //
  // 难点：netconf-client 的 sendRequest 在收到 rpc-error 时会内部调 handleError，
  // 销毁 SSH 通道并让 netconfChannelSubject$ 进入 error 态。也就是说只要发 RPC，
  // 一次应用层 rpc-error 就会"误杀"整条会话。所以这里采用两段式探针：
  //
  //   1. 先做无侵入的状态检查：读 netconfChannelSubject$ 当前值。
  //      - SSH 通道已断（半开 TCP 被对端关闭）时，库会调 handleError 让 subject
  //        进入 error 态，getValue() 会抛——这正好说明会话死了，无需发 RPC。
  //      - state === 'ready' 说明库内部没收到任何 SSH 错误事件，会话大概率活着，
  //        直接当成功，不发 RPC，避免误杀。
  //   2. 只有当状态查不到明确结论时（比如 subject 还没 error 但通道可能已静默断开），
  //      才发一个轻量 RPC（ietf-netconf-monitoring 的 netconf-state 子树过滤）确认。
  //      这条路径在极少数"半开但库没察觉"的场景下才会走到，命中 rpc-error 的概率很低。
  //
  // 第 1 步覆盖了绝大多数真实断连（设备重启、网络中断、SSH 超时），第 2 步只是兜底。
  async sendHeartbeatProbe(connection) {
    if (!connection.netconf) {
      throw new Error('Connection has no netconf client');
    }

    // 第 1 步：无侵入的状态检查。
    // netconf-client 的 netconfChannelSubject$ 是 BehaviorSubject；SSH 错误/关闭/
    // 超时事件都会调 handleError 把它推进 error 态，此时 getValue() 抛错。
    // 我们捕获这个抛错当作"会话已死"——这是真实的传输层断连信号，应触发重连。
    let state;
    try {
      const subject = connection.netconf.netconfChannelSubject$;
      if (!subject) {
        throw new Error('Connection channel subject is gone');
      }
      state = subject.getValue();
    } catch (stateErr) {
      // subject 已 error：会话确实死了，向上抛让 checkHeartbeat 走传输层断连分支
      throw new Error(`SSH channel errored: ${stateErr.message || stateErr}`);
    }
    // state === 'ready' 说明库内部没收到任何断连信号，会话活着，直接返回不发 RPC。
    if (state && state.state === 'ready') {
      return { alive: true, via: 'state' };
    }
    // state 为 'connecting' / 'uninitialized' 等中间态：会话还没建立好，
    // 不发 RPC（会失败），当作还在连接中处理，记一条 warning。
    if (state && state.state) {
      return { alive: false, via: 'state', state: state.state };
    }

    // 第 2 步：兜底，状态查不到明确结论时发轻量 RPC。
    // 用 ietf-netconf-monitoring 的 netconf-state 子树过滤：RFC 6242 强制实现，
    // 不触碰 configuration 数据树，数据量极小。若设备仍未实现而回 rpc-error，
    // 由 checkHeartbeat 的 "Netconf RPC error:" 分支按应用层错误处理（不重连）。
    //
    // 必须走 RPC 串行锁（同 executeRPC）：这条兜底 RPC 命中 rpc-error 时也会触发
    // netconf-client 的 handleError，若与用户 RPC 并发会把错误 fan-out 串扰归因。
    // 锁保证它和用户 RPC 永不并发。
    // <get> 不显式声明 xmlns：netconf-client 的 sendRequest 在 <rpc> 上自动加
    // NETCONF base 命名空间，<get> 继承即可。显式写错 URI 会导致设备报
    // "No module with namespace ... in the context"。
    const request = {
      get: {
        filter: {
          $: { type: 'subtree' },
          'netconf-state': {
            $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
          },
        },
      },
    };
    const release = await this._acquireRpcLock(connection);
    try {
      const result = await firstValueFrom(connection.netconf.sendRequest(request));
      return { alive: true, via: 'rpc', result };
    } finally {
      release();
    }
  }

  // 记录一条心跳结果到 connection.heartbeatHistory 并实时推送给前端。
  // 上限 100 条，超出裁掉最旧的。
  recordHeartbeat(connection, status, message) {
    const entry = { timestamp: new Date(), status };
    // error 和 warning 都带 message（warning 是应用层 rpc-error的设备拒绝信息）
    if ((status === 'error' || status === 'warning') && message) entry.message = message;

    if (!Array.isArray(connection.heartbeatHistory)) {
      connection.heartbeatHistory = [];
    }
    connection.heartbeatHistory.push(entry);
    if (connection.heartbeatHistory.length > 100) {
      connection.heartbeatHistory = connection.heartbeatHistory.slice(-100);
    }

    if (this.heartbeatEmitter) {
      this.heartbeatEmitter({
        connectionId: connection.id,
        status,
        timestamp: entry.timestamp,
        ...(message ? { message } : {})
      });
    }
  }

  // 获取某连接的心跳历史（连接不存在返回 null，由路由层判断 404）
  getHeartbeatHistory(connectionId) {
    const connection = this.connections.get(connectionId);
    if (!connection) return null;
    return Array.isArray(connection.heartbeatHistory) ? connection.heartbeatHistory : [];
  }

  // 保守的自动重连：限制最大尝试次数，失败即放弃，依赖用户手动重连
  async attemptReconnect(id) {
    const connection = this.connections.get(id);
    if (!connection) return;

    // 冷却检查：距上次重连不足冷却期则跳过，避免"SSH 能连上但 NETCONF 通道
    // 随即被关"的设备每 30s 触发一次重连风暴。冷却期内仍把连接标成 disconnected，
    // 让前端看到状态，但不发起重连，等冷却结束后的下一次心跳再试。
    const lastAt = this.lastReconnectAt.get(id) || 0;
    const elapsed = Date.now() - lastAt;
    if (elapsed < this.reconnectCooldownMs) {
      const wait = Math.ceil((this.reconnectCooldownMs - elapsed) / 1000);
      console.log(`Reconnect on cooldown for ${id}, skipping (last attempt ${Math.ceil(elapsed / 1000)}s ago, need ${wait}s more)`);
      return;
    }

    const maxAttempts = 3;
    const attempts = (this.reconnectAttempts.get(id) || 0) + 1;
    this.reconnectAttempts.set(id, attempts);

    if (attempts > maxAttempts) {
      console.log(`Reconnect attempts exhausted for ${id}, giving up (manual reconnect required)`);
      return;
    }

    // 记录本次重连发起时间，作为冷却窗口的起点
    this.lastReconnectAt.set(id, Date.now());

    console.log(`Attempting auto-reconnect #${attempts}/${maxAttempts} for ${id}`);
    try {
      // 复用 connectDevice 逻辑，但它内部对 status==='connected' 会直接返回，所以这里安全
      await this.connectDevice(id);
      console.log(`Auto-reconnect succeeded for ${id}`);

      // 重连成功后，恢复设备断联前的通知订阅。
      // notificationManager 订阅登记表里保留了原始 create-subscription XML，
      // restoreSubscriptions 会在新连接上逐个重建并推送新订阅列表给前端。
      // 放在 connectDevice 之后、用 require 懒查避免循环依赖（与 getIo 同理）。
      try {
        const notificationManager = require('./NotificationManager');
        const restored = await notificationManager.restoreSubscriptions(id);
        if (restored.length > 0) {
          console.log(`Auto-reconnect: restored ${restored.length} subscription(s) for ${id}`);
        }
      } catch (e) {
        // 订阅恢复失败不影响已成功的重连，仅记日志
        console.error(`Auto-reconnect: subscription restore failed for ${id}:`, e.message);
      }
    } catch (error) {
      // 重连失败不在此处再次触发重连，避免递归
      console.error(`Auto-reconnect #${attempts} failed for ${id}:`, error.message);
    }
  }

  // 获取连接状态详情
  getConnectionStatus(id) {
    const connection = this.connections.get(id);
    if (!connection) {
      return { status: 'not_found' };
    }

    return {
      id,
      status: connection.status,
      heartbeatStatus: connection.heartbeatStatus,
      lastActivity: connection.lastActivity,
      lastHeartbeat: connection.lastHeartbeat,
      deviceCapabilities: connection.deviceCapabilities || [],
      connectionError: connection.connectionError,
      config: {
        host: connection.config.host,
        port: connection.config.port,
        username: connection.config.username
      }
    };
  }

  // 获取连接
  getConnection(id) {
    return this.connections.get(id);
  }

  // 获取所有连接
  getAllConnections() {
    return Array.from(this.connections.values());
  }

  // 关闭连接
  async closeConnection(id) {
    const connection = this.connections.get(id);
    if (!connection) {
      throw new Error('Connection not found');
    }

    // 虚拟演示设备：禁止删除（它是新手上手功能的载体）。断开允许——
    // 走 disconnectDevice；这里直接拒绝 delete 语义。
    if (connection.virtual) {
      throw new Error('Built-in demo device cannot be deleted');
    }

    try {
      // 停止心跳
      this.stopHeartbeat(id);
      // netconf 可能为 null（已断开或心跳失败后被清理），需做空值保护
      if (connection.netconf) {
        // 走 RPC 串行锁（同 disconnectDevice）：close() 内部发 <close-session>，
        // 与正在飞的用户 RPC 并发会被 rpc-error fan-out 串扰错误归因。
        const release = await this._acquireRpcLock(connection);
        try {
          await firstValueFrom(connection.netconf.close());
        } finally {
          release();
        }
      }
      this.connections.delete(id);
      this.reconnectAttempts.delete(id);
      this.lastReconnectAt.delete(id);
      // 用户主动删除设备 → 立即删除其模型缓存（不再保留 7 天）
      this._removeDeviceModelsDir(id);
      this.persistDevices();
      return {
        id,
        status: 'disconnected',
        message: 'Connection closed successfully'
      };
    } catch (error) {
      // 即使关闭失败也停止心跳和清理连接
      this.stopHeartbeat(id);
      this.connections.delete(id);
      this.reconnectAttempts.delete(id);
      this.lastReconnectAt.delete(id);
      this.persistDevices();
      throw new Error(`Failed to close connection: ${error.message}`);
    }
  }

  // 获取某连接的 RPC 串行锁，返回一个 release 函数。
  //
  // 为什么要串行化：
  // netconf-client@2.x 的 sendXml 为每个 RPC 注册自己的 channel.on('data', handler)，
  // 但每个 handler 都扫描**全部**到达字节并按各自的 rpcReplyRegexp 匹配。两个并发
  // RPC 时，回复 A 的数据会同时进两个 handler；若回复 A 带 rpc-error，parseXml 抛错
  // 后 sendXml 的 catchError 会调 handleError——它 channel.destroy() + sshClient.destroy()
  // + netconfChannelSubject$.error(err)，**销毁整条 SSH 通道并把同一个错误 fan-out
  // 给所有订阅者**。于是并发中的另一个 RPC 的 firstValueFrom 也会以"别人"的错误
  // reject，错误归因张冠李戴（曾出现无过滤 <get-config> 被记成 "Subtree filter
  // node wss ..." 错误，以及 "Netconf channel closed unexpectedly"）。
  //
  // 串行化保证任一时刻最多一个 rpcExec 在飞：回复只进一个 handler，rpc-error 即使
  // 触发 handleError 也只会影响它自己，错误归因正确。心跳探针第一阶段（state 检查）
  // 本就不发 RPC，第二阶段兜底 RPC 也走这把锁，故心跳与用户 RPC 永不并发。
  //
  // 进锁的路径：executeRPC（rpcExec 全程）、心跳探针第二阶段兜底、fetchSchemasFromDevice
  // 的每条 <get>/<get-schema>、setupLockedSubscription 的「create-subscription 发送 +
  // 等初始响应」阶段。rpcStream 是冷 Observable，发送只在订阅时发生，所以订阅入口
  // （setupLockedSubscription）必须进锁；但通知尾流是长连接，不能持锁——首帧一到立刻
  // release，后续 notification 不持锁（详见 setupLockedSubscription 的注释）。
  _acquireRpcLock(connection) {
    // 标准的 promise 链式互斥锁。关键点：返回的 promise 只等"旧锁释放"，
    // 不等本锁的 next——否则 caller 永远拿不到 release，会自死锁。
    //   old = 调用前的 rpcLock（上一个持有者释放后才 resolve）
    //   next = 本锁的持有态，由 release() resolve
    //   新 rpcLock = old.then(() => next)：下一个调用者要等 old 和 next 都释放
    //   返回 = old.then(() => release)：caller 等 old 释放后拿到 release 函数，
    //         调 release() 让 next resolve，放行后续调用者。
    const old = connection.rpcLock;
    let release;
    const next = new Promise((resolve) => { release = resolve; });
    connection.rpcLock = old.then(() => next);
    return old.then(() => release);
  }

  // 执行RPC命令
  //
  // netconf-client@2.x 没有公开的"发送原始 XML"接口，公开的 rpc(xpath,values)
  // 走 schema 构建器，发不了 <get-config> 这类标准 RPC。这里改走底层 rpcExec：
  // 它期望"内层操作对象"（如 { 'get-config': {...} }），库自己包带 message-id 的 <rpc>。
  // 所以把前端传来的原始 XML 用 xmlRpc.rpcXmlToRequest 解析成操作对象再喂进去。
  //
  // 返回库的完整结果 { xml, result }，前端可优先显示 xml（原始 XML 响应）。
  async executeRPC(id, xmlString) {
    const connection = this.connections.get(id);
    if (!connection) {
      throw new Error('Connection not found');
    }
    if (connection.status !== 'connected' || !connection.netconf) {
      throw new Error('Device is not connected');
    }

    let request;
    try {
      request = await rpcXmlToRequest(xmlString);
    } catch (e) {
      throw new Error(`Invalid RPC XML: ${e.message}`);
    }

    // 串行化：等同一连接上正在飞的 RPC（包括心跳探针第二阶段兜底）完成再发。
    // 详见 _acquireRpcLock 的注释——并发 RPC 会被 netconf-client 的 rpc-error
    // fan-out 串扰错误归因。锁覆盖"发送 + 等待响应"全程，try/finally 保证异常
    // 时也释放，不会死锁后续 RPC。
    const release = await this._acquireRpcLock(connection);
    try {
      connection.lastActivity = new Date();
      const result = await firstValueFrom(connection.netconf.rpcExec(request));
      return result;
    } catch (error) {
      throw new Error(`Failed to execute RPC: ${error.message}`);
    } finally {
      release();
    }
  }

  // ---- 设备 YANG 模型目录管理（devices/<id>/，含 meta.json + 7天 TTL）-----

  // 确保某设备的模型目录存在；无 meta.json 则初始化一份。
  // 返回目录绝对路径，失败返回 null（不抛错，模型目录是辅助功能）。
  _ensureDeviceModelsDir(deviceId) {
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return null;
    const deviceDir = path.join(baseDir, 'devices', deviceId);
    try {
      fs.mkdirSync(deviceDir, { recursive: true });
      const metaPath = path.join(deviceDir, 'meta.json');
      if (!fs.existsSync(metaPath)) {
        fs.writeFileSync(
          metaPath,
          JSON.stringify(
            {
              deviceId,
              createdAt: Date.now(),
              lastConnectedAt: Date.now(),
              lastDisconnectedAt: null,
              lastFetchedAt: null,
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
      }
      return deviceDir;
    } catch (e) {
      console.error(`ConnectionManager: failed to create models dir for device '${deviceId}':`, e.message);
      return null;
    }
  }

  // 更新某设备 meta.json 的字段（merge，不整体覆盖）。
  _updateDeviceModelsMeta(deviceId, updates) {
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return;
    const deviceDir = path.join(baseDir, 'devices', deviceId);
    const metaPath = path.join(deviceDir, 'meta.json');
    try {
      let meta = {};
      if (fs.existsSync(metaPath)) {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      }
      Object.assign(meta, updates);
      // 目录可能已被外部删除，确保存在
      fs.mkdirSync(deviceDir, { recursive: true });
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    } catch (e) {
      // meta 读/写失败不影响主流程，只记日志
      console.error(`ConnectionManager: failed to update meta for device '${deviceId}':`, e.message);
    }
  }

  // 读取某设备的 meta.json。不存在解析失败均返回 null。
  _readDeviceModelsMeta(deviceId) {
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return null;
    const metaPath = path.join(baseDir, 'devices', deviceId, 'meta.json');
    try {
      if (!fs.existsSync(metaPath)) return null;
      return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (e) {
      return null;
    }
  }

  // 删除某设备的模型目录（含 meta.json 与所有 .yang 文件）。
  _removeDeviceModelsDir(deviceId) {
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return;
    const deviceDir = path.join(baseDir, 'devices', deviceId);
    try {
      if (fs.existsSync(deviceDir)) {
        fs.rmSync(deviceDir, { recursive: true });
        console.log(`ConnectionManager: removed YANG model dir for device '${deviceId}'`);
      }
    } catch (e) {
      console.error(`ConnectionManager: failed to remove model dir for '${deviceId}':`, e.message);
    }
  }

  // 设备改名时迁移模型目录。目标已存在则直接删旧目录（数据转移失败时
  // 连接设备后重新拉取即可，模型数据本质上是缓存）。
  _renameDeviceModelsDir(oldId, newId) {
    if (oldId === newId) return;
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return;
    const oldDir = path.join(baseDir, 'devices', oldId);
    const newDir = path.join(baseDir, 'devices', newId);
    try {
      if (!fs.existsSync(oldDir)) return; // 旧目录不存在，无权限
      if (fs.existsSync(newDir)) {
        // 冲突：目标目录已存在，直接删旧的（下次连接重新拉取）
        fs.rmSync(oldDir, { recursive: true });
        return;
      }
      fs.renameSync(oldDir, newDir);
      this._updateDeviceModelsMeta(newId, { deviceId: newId });
      console.log(`ConnectionManager: renamed YANG model dir ${oldId} -> ${newId}`);
    } catch (e) {
      console.error(`ConnectionManager: failed to rename model dir ${oldId} -> ${newId}:`, e.message);
    }
  }

  // 启动后台定时任务，每小时扫描 devices/ 各子目录，
  // 删除断开连接超过 TTL（默认 7 天）的目录。
  startStaleModelCleanup(intervalMs = 60 * 60 * 1000) {
    if (this._modelCleanupTimer) return;
    // 启动时立即执行一次
    this._cleanupStaleModelDirs();
    this._modelCleanupTimer = setInterval(() => {
      this._cleanupStaleModelDirs();
    }, intervalMs);
    // 不阻止进程退出
    if (this._modelCleanupTimer.unref) this._modelCleanupTimer.unref();
  }

  // 实际的清理逻辑：扫描 models/devices/ 下每个子目录，
  // 若 meta.json 里 lastDisconnectedAt 超过 TTL 且设备当前未连接，则删除。
  _cleanupStaleModelDirs(ttlMs = 7 * 24 * 60 * 60 * 1000) {
    const baseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!baseDir) return;
    const devicesDir = path.join(baseDir, 'devices');
    if (!fs.existsSync(devicesDir)) return;

    const now = Date.now();
    let cleaned = 0;
    for (const entry of fs.readdirSync(devicesDir)) {
      const deviceDir = path.join(devicesDir, entry);
      try {
        if (!fs.statSync(deviceDir).isDirectory()) continue;

        // 跳过正在连接的设备：数据原则上只在断开 7 天后删除
        const conn = this.connections.get(entry);
        if (conn && conn.status === 'connected') continue;

        const meta = this._readDeviceModelsMeta(entry);
        if (!meta || !meta.lastDisconnectedAt) continue;

        if (now - meta.lastDisconnectedAt > ttlMs) {
          fs.rmSync(deviceDir, { recursive: true });
          cleaned += 1;
          console.log(
            `ConnectionManager: cleaned up stale YANG models for '${entry}' ` +
            `(disconnected ${Math.round((now - meta.lastDisconnectedAt) / (24 * 60 * 60 * 1000))} days ago)`,
          );
        }
      } catch (e) {
        console.error(`ConnectionManager: error cleaning model dir for '${entry}':`, e.message);
      }
    }
    if (cleaned > 0) {
      console.log(`ConnectionManager: stale YANG model dirs cleanup done, removed ${cleaned} dir(s)`);
    }
  }

  // 停止后台清理定时器（用于 shutdown）
  stopStaleModelCleanup() {
    if (this._modelCleanupTimer) {
      clearInterval(this._modelCleanupTimer);
      this._modelCleanupTimer = null;
    }
  }

  // ---- 从设备拉取 YANG 模型（<get-schema>，RFC 6022）---------------------
  //
  // 解决的问题：Sidebar 显示的「设备能力里宣称的 N 个 YANG 模块」与 yang-xml-gen
  // 插件实际加载的 M 个本地 .yang 经常不一致（设备型号/版本不同，内置模型不同）。
  // 用户在前端看到"设备支持 ietf-foo 但插件里选不到这个模块"。本方法直接向设备
  // 发 ietf-netconf-monitoring 的 <get-schema>，把缺失的 .yang 文件落到 worker 的
  // models 目录，然后重载 worker（stop + 下次 call 懒重启，重读磁盘）。
  //
  // 两个入口：
  //   - fetchSchemasFromDevice(id)：已连接设备，复用 connection.netconf。
  //   - fetchSchemasWithConfig(config, progressKey)：临时凭据，建一次性连接拉完
  //     即关（供新建设备 / 编辑设备凭据测试时导入，还没建立持久连接）。
  // 两者都委托 _fetchSchemasWithClient(netconf, onProgress, connection) 做实际拉取。
  //
  // 流程：
  //   1. <get> + netconf-state/schemas 子树过滤 → 设备上全部可下载 schema 清单
  //      （identifier / version / format / namespace / location）。
  //   2. 只取 format === 'yang' 的项，按 identifier 去重取最新 version。
  //   3. 与 models 目录现有 `module@rev.yang` 比对：本地已存在同 revision 或
  //      更新 revision 的同名模块则跳过（loader._pick_latest 也是取最新 rev）。
  //   4. 对每个缺失项发 <get-schema>（identifier + version + format=yang），
  //      响应的 <data> 里是 YANG 文本，写到 `MODELS_DIR/<identifier>@<version>.yang`。
  //   5. 全程经 onProgress 推进度给前端（列清单 / 拉取中 i/N / 完成）。
  //
  // 串行锁：本方法对每个 schema 发一条 <get> + N 条 <get-schema>，全部走
  // _acquireRpcLock（同 executeRPC / 心跳探针第二阶段），避免与用户 RPC 并发
  // 触发 netconf-client 的 rpc-error fan-out 串扰。锁在每条 RPC 之间释放，
  // 不长期持有，用户的 RPC 只会被排队，不会被阻塞到整个导入完成。

  // 把进度事件推给前端（若注入了 emitter）。payload 形如：
  //   { connectionId, phase: 'list'|'fetch'|'done'|'error', identifier, version,
  //     current, total, message, error }
  _emitImportProgress(connection, payload) {
    if (!this.importProgressEmitter) return;
    try {
      this.importProgressEmitter({ connectionId: connection.id, ...payload });
    } catch (e) {
      // 推送失败不影响导入流程
    }
  }

  // 从 <get> netconf-state/schemas 的解析结果里抽取 schema 清单。
  // 响应结构（xml2js）：
  //   { 'rpc-reply': { data: { 'netconf-state': { schemas: { schema: [ {...}, ... ] } } } } }
  // 每个 schema: { identifier: 'ietf-interfaces', version: '2018-02-20', format: 'yang',
  //                namespace: 'urn:...', location: 'NETCONF' }
  // xml2js 把叶子元素包成数组：identifier: ['ietf-interfaces']，这里取 [0]。
  // 返回 [{ identifier, version, format, namespace }]，format 非 'yang' 的保留但
  // 调用方只取 yang；version 可能为空（设备没填）。
  static _extractSchemaList(result) {
    const empty = [];
    if (!result || typeof result !== 'object') return empty;
    const reply = result['rpc-reply'] || result['rpcReply'];
    if (!reply) return empty;
    const data = reply.data;
    if (!data) return empty;
    const state = data['netconf-state'];
    if (!state) return empty;
    const schemas = state.schemas;
    if (!schemas || !Array.isArray(schemas.schema)) return empty;
    const out = [];
    for (const s of schemas.schema) {
      const pick = (k) => {
        const v = s[k];
        return Array.isArray(v) ? (v[0] || '') : (v || '');
      };
      out.push({
        identifier: pick('identifier'),
        version: pick('version'),
        format: pick('format'),
        namespace: pick('namespace'),
      });
    }
    return out;
  }

  // 从 <get-schema> 响应里取 YANG 文本。
  // 响应结构：{ 'rpc-reply': { data: { _: '<yang text>' } } }
  // 设备可能用 CDATA（xml2js → _）或转义文本。data 里若有子元素则不是纯文本，
  // 视为失败。返回字符串或 null。
  static _extractSchemaText(result) {
    if (!result || typeof result !== 'object') return null;
    const reply = result['rpc-reply'] || result['rpcReply'];
    if (!reply) return null;
    const data = reply.data;
    if (!data) return null;
    // 纯文本内容：xml2js 放在 '_'。若是对象且只有 '$'（属性无文本）则空。
    const txt = data._;
    if (typeof txt === 'string') return txt;
    // 兜底：data 本身可能是字符串（某些解析配置下）
    if (typeof data === 'string') return data;
    return null;
  }

  // 已连接设备导入：用现成的 connection.netconf 调 _fetchSchemasWithClient。
  // 进度事件的 connectionId 用设备 id，前端按它过滤 socket。
  // 设备未连接时抛清晰错误，提示先连接或改用 fetchSchemasWithConfig（凭据临时导入）。
  async fetchSchemasFromDevice(id) {
    const connection = this.connections.get(id);
    if (!connection) {
      throw new Error('Connection not found');
    }
    if (connection.status !== 'connected' || !connection.netconf) {
      throw new Error('Device is not connected');
    }
    const onProgress = (payload) => this._emitImportProgress(connection, payload);
    return this._fetchSchemasWithClient(connection.netconf, onProgress, connection);
  }

  // 临时凭据导入：用 config 建一次性 NETCONF 连接，拉完模型后关闭。
  // 供「新建设备 / 编辑设备」时还没建立持久连接的场景使用——复刻 testConnection
  // 的生命周期（建连 → 拉 → 关），避免留下无主连接。
  // progressKey 是前端生成的唯一键，作为进度事件的 connectionId，让前端 socket
  // 能按 key 过滤；多个并发临时导入互不串扰。
  async fetchSchemasWithConfig(config, progressKey) {
    const { host, port, username, password } = config || {};
    if (!host || !username || password === undefined) {
      throw new Error('config 需包含 host / username / password');
    }
    const key = progressKey || `temp:${host}`;
    const onProgress = (payload) => {
      if (this.importProgressEmitter) {
        try {
          this.importProgressEmitter({ connectionId: key, ...payload });
        } catch (e) {
          // 推送失败不影响导入流程
        }
      }
    };

    const Netconf = await loadNetconf();
    const netconf = createNetconfClient(Netconf, {
      host,
      port: parseInt(port) || 830,
      user: username,
      pass: password,
    });

    let netconfClosed = false;
    const ensureClose = async () => {
      if (netconfClosed) return;
      netconfClosed = true;
      try {
        await firstValueFrom(netconf.close());
      } catch (e) {
        // 忽略关闭错误：临时连接拉完即弃，关不干净也无妨
      }
    };

    try {
      return await this._fetchSchemasWithClient(netconf, onProgress, null);
    } finally {
      await ensureClose();
    }
  }

  // 拉取主体：列 schemas → diff 本地 → 逐个 <get-schema> 落盘 → 重载 worker。
  // 接受一个 netconf 客户端实例（已连接的 connection.netconf 或临时连接）和
  // 一个 onProgress(payload) 回调；不再依赖 connection 对象，便于两种入口复用。
  // connection 可为 null（临时凭据导入场景），此时不更新 lastActivity。
  // 串行锁：本方法对每个 schema 发一条 <get> + N 条 <get-schema>，全部走
  // _acquireRpcLock（同 executeRPC / 心跳探针第二阶段），避免与用户 RPC 并发
  // 触发 netconf-client 的 rpc-error fan-out 串扰。锁在每条 RPC 之间释放，
  // 不长期持有，用户的 RPC 只会被排队，不会被阻塞到整个导入完成。
  async _fetchSchemasWithClient(netconf, onProgress, connection) {
    const modelsBaseDir = yanggenClient && yanggenClient.MODELS_DIR;
    if (!modelsBaseDir) {
      throw new Error('YANG 插件未启用，无法确定 models 目录（检查 YANG_GEN_ENABLED）');
    }
    // 已注册设备 => 写到 models/devices/<id>/（按设备隔离）；
    // 临时凭据导入 => command 写到 models/ 根目录（全局共享，兼容旧行为）。
    const deviceId = connection ? connection.id : null;
    const modelsDir = deviceId
      ? path.join(modelsBaseDir, 'devices', deviceId)
      : modelsBaseDir;
    // 确保目标目录存在
    try {
      fs.mkdirSync(modelsDir, { recursive: true });
    } catch (e) {
      throw new Error(`无法写入 models 目录 ${modelsDir}: ${e.message}`);
    }

    // 临时连接的串行锁：connection 为 null 时用本地的 lock 状态，生命周期与
    // 这次导入一致（拉完即弃，不存在跨调用复用）。
    let localLock = Promise.resolve();
    const acquireLock = async () => {
      if (connection) return this._acquireRpcLock(connection);
      const old = localLock;
      let release;
      const next = new Promise((resolve) => { release = resolve; });
      localLock = old.then(() => next);
      return old.then(() => release);
    };

    // 第 1 步：列设备上的 schema 清单
    onProgress({ phase: 'list', message: '正在向设备查询可下载的 YANG 模型清单...' });
    // 注意：<get> 不显式声明 xmlns。netconf-client 的 sendRequest 会在外层 <rpc>
    // 上自动加 NETCONF base 命名空间（urn:ietf:params:xml:ns:netconf:base:1.0），
    // <get> 继承父元素命名空间即可。若在 <get> 上写错 URI（如 ...params:netconf:base
    // 而非 ...params:xml:ns:netconf:base），设备会因命名空间不一致报
    // "No module with namespace ... in the context"。
    const listRequest = {
      get: {
        filter: {
          $: { type: 'subtree' },
          'netconf-state': {
            $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
            schemas: {},
          },
        },
      },
    };
    let schemaList;
    {
      const release = await acquireLock();
      try {
        if (connection) connection.lastActivity = new Date();
        const resp = await firstValueFrom(netconf.sendRequest(listRequest));
        schemaList = ConnectionManager._extractSchemaList(resp.result);
      } catch (e) {
        onProgress({ phase: 'error', message: `查询 schema 清单失败: ${e.message}`, error: e.message });
        throw new Error(`查询设备 schema 清单失败: ${e.message}`);
      } finally {
        release();
      }
    }

    if (schemaList.length === 0) {
      onProgress({ phase: 'done', message: '设备未返回任何 schema（可能不支持 ietf-netconf-monitoring 的 netconf-state/schemas）', fetched: 0, skipped: 0, total: 0 });
      return { fetched: 0, skipped: 0, total: 0, message: '设备未返回任何 schema' };
    }

    // 第 2 步：只取 yang 格式，按 identifier 去重取最新 version
    const byModule = new Map(); // identifier -> { version, namespace }
    for (const s of schemaList) {
      if (s.format !== 'yang') continue;
      if (!s.identifier) continue;
      const cur = byModule.get(s.identifier);
      if (!cur || (s.version && (!cur.version || s.version > cur.version))) {
        byModule.set(s.identifier, { version: s.version || cur?.version || '', namespace: s.namespace || cur?.namespace || '' });
      }
    }
    const candidates = Array.from(byModule.entries())
      .map(([identifier, info]) => ({ identifier, version: info.version, namespace: info.namespace }))
      .sort((a, b) => a.identifier.localeCompare(b.identifier));

    // 第 3 步：全量覆盖拉取
    // 每次都把设备上列出的所有 YANG 模型重新拉下来覆盖落盘，不因"本地已有
    // 同 revision"就跳过——设备可能升级了内容相同 revision 的私有 fork，
    // 增量跳过会让更新永远拉不到。代价是每次全量拉取稍慢，但对内网工具可接受。
    const toFetch = candidates;
    const skipped = 0;
    const total = toFetch.length;

    onProgress({
      phase: 'list',
      message: `设备共 ${candidates.length} 个 YANG 模型，全部重新拉取并覆盖本地`,
      total,
      skipped,
      candidates: candidates.length,
    });

    if (total === 0) {
      onProgress({ phase: 'done', message: `设备未返回任何需要拉取的模型`, fetched: 0, skipped, total: 0 });
      return { fetched: 0, skipped, total: 0, candidates: candidates.length };
    }

    // 第 4 步：逐个 <get-schema> 拉取并落盘
    let fetched = 0;
    const failed = [];
    for (let i = 0; i < toFetch.length; i++) {
      const { identifier, version } = toFetch[i];
      const idx = i + 1;
      onProgress({
        phase: 'fetch',
        identifier,
        version,
        current: idx,
        total,
        message: `正在拉取 ${identifier}@${version || '无版本'} (${idx}/${total})`,
      });

      const getSchemaReq = {
        'get-schema': {
          $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
          identifier: { _: identifier },
          version: { _: version },
          format: { _: 'yang' },
        },
      };
      // version 可能为空，设备一般要求非空；空则跳过该子元素（多数设备 version 必填）
      if (!version) delete getSchemaReq['get-schema'].version;

      let text = null;
      const release = await acquireLock();
      try {
        if (connection) connection.lastActivity = new Date();
        const resp = await firstValueFrom(netconf.sendRequest(getSchemaReq));
        text = ConnectionManager._extractSchemaText(resp.result);
      } catch (e) {
        failed.push({ identifier, version, error: e.message });
        onProgress({
          phase: 'fetch',
          identifier,
          version,
          current: idx,
          total,
          message: `拉取 ${identifier}@${version} 失败: ${e.message}`,
          error: e.message,
        });
        continue;
      } finally {
        release();
      }

      if (!text || !text.trim()) {
        failed.push({ identifier, version, error: '响应中未包含 YANG 文本' });
        continue;
      }

      // 落盘：module@version.yang（version 形如 2018-02-20）
      // 写入设备专属目录 modelsDir（可能等于 base 目录，取决于是否是临时导入）
      const fname = version ? `${identifier}@${version}.yang` : `${identifier}.yang`;
      const fpath = path.join(modelsDir, fname);
      try {
        fs.writeFileSync(fpath, text, 'utf8');
        fetched += 1;
        onProgress({
          phase: 'fetch',
          identifier,
          version,
          current: idx,
          total,
          message: `已保存 ${fname} (${idx}/${total})`,
          saved: true,
        });
      } catch (e) {
        failed.push({ identifier, version, error: `写文件失败: ${e.message}` });
        onProgress({
          phase: 'fetch',
          identifier,
          version,
          current: idx,
          total,
          message: `保存 ${fname} 失败: ${e.message}`,
          error: e.message,
        });
      }
    }

    // 更新设备模型元数据（已注册设备的每次 fetch 都会刷新 lastFetchedAt；
    // 临时凭据导入无 deviceId，跳过元数据记录）
    if (deviceId) {
      this._updateDeviceModelsMeta(deviceId, {
        deviceId,
        lastFetchedAt: Date.now(),
        modelCount: fs.readdirSync(modelsDir).filter((f) => f.endsWith('.yang')).length,
      });
    }

    // 第 5 步：重载 worker（restart = stop + 下次 call 懒重启会重读磁盘）
    let reloaded = false;
    if (fetched > 0 && yanggenClient && typeof yanggenClient.restart === 'function') {
      try {
        await yanggenClient.restart();
        reloaded = true;
      } catch (e) {
        // 重载失败不影响已落盘的文件，前端可手动刷新
      }
    }

    const message = `导入完成：拉取 ${fetched}/${total}，跳过 ${skipped}，失败 ${failed.length}` + (reloaded ? '，worker 已重载' : '');
    onProgress({
      phase: 'done',
      fetched,
      skipped,
      total,
      failed: failed.length,
      failedList: failed,
      reloaded,
      message,
    });

    return { fetched, skipped, total, candidates: candidates.length, failed, reloaded, message };
  }

  // 编辑设备配置（host/port/username/password），支持改名（newId）。
  // 设计要点：
  //   - 若设备当前已连接：先 stopHeartbeat + netconf.close() 断开旧连接。凭据已
  //     变，旧 SSH 通道不再有效；不假设新凭据能复用旧通道。断开后置
  //     status='disconnected'、清 deviceCapabilities，用户需重新点 Connect。
  //   - 改名：若 newId 与原 id 不同且新 id 已被占用，抛错（前端 alert）；
  //     否则迁移 Map key（delete 旧 → set 新 → device.id = newId）。
  //   - 持久化两次：一次在断开清理后，一次在改名 / 更新 config 后。
  async updateDevice(id, newConfig, newId) {
    const device = this.connections.get(id);
    if (!device) {
      throw new Error('Device not found');
    }
    // 虚拟演示设备：禁止编辑凭据/改名（其 host/port 由内置 SSH 服务决定）
    if (device.virtual) {
      throw new Error('Built-in demo device cannot be edited');
    }
    if (!newConfig || !newConfig.host || !newConfig.username) {
      throw new Error('newConfig 需包含 host / username');
    }

    // 改名冲突预检（在断开前做，避免断开了又因冲突回不去）
    const targetId = newId && newId !== id ? newId : id;
    if (targetId !== id && this.connections.has(targetId)) {
      throw new Error(`Device with id '${targetId}' already exists`);
    }

    // 若已连接，断开旧连接（凭据已变）
    if (device.status === 'connected' && device.netconf) {
      try {
        this.stopHeartbeat(id);
        const release = await this._acquireRpcLock(device);
        try {
          await firstValueFrom(device.netconf.close());
        } finally {
          release();
        }
      } catch (e) {
        // 关闭失败也继续清理：旧通道反正要弃
      }
      device.netconf = null;
      device.status = 'disconnected';
      device.heartbeatStatus = 'unknown';
      device.deviceCapabilities = [];
      device.connectionError = null;

      // 编辑导致断开也算断开：记录时间供 7 天 TTL 清理
      // （若改名，下面的 _renameDeviceModelsDir 会把 meta 一并带到新目录）
      this._updateDeviceModelsMeta(id, {
        deviceId: id,
        lastDisconnectedAt: Date.now(),
      });
    }

    // 更新 config（保留 port 字符串形式，与 addDevice 一致）
    device.config = {
      host: newConfig.host,
      port: newConfig.port !== undefined ? newConfig.port : device.config.port,
      username: newConfig.username,
      password: newConfig.password !== undefined ? newConfig.password : device.config.password,
    };

    // 改名：迁移 Map key，模型缓存目录一并改名（保留已拉取的模型）
    if (targetId !== id) {
      this.connections.delete(id);
      device.id = targetId;
      this.connections.set(targetId, device);
      this._renameDeviceModelsDir(id, targetId);
    }

    this.persistDevices();

    return {
      id: targetId,
      oldId: targetId !== id ? id : undefined,
      status: device.status,
      config: {
        host: device.config.host,
        port: device.config.port,
        username: device.config.username,
      },
      message: 'Device updated successfully',
    };
  }

  // 订阅通知
  //
  // 走底层 rpcStream(request, stop$)：库会发 create-subscription 并持续接收通知。
  // 用 stop$ (rxjs Subject) 管理生命周期，取消订阅时 next() 让库停止。
  // 前端传 create-subscription 的原始 XML，这里解析成操作对象，校验确实是
  // create-subscription 后喂给 rpcStream。
  //
  // RPC 串行锁：rpcStream 是冷 Observable——create-subscription 的发送 + 初始
  // <ok>/<rpc-error> 响应只在「订阅」时才发生（见 netconf-client sendXml 的
  // channel.write 在 tap 里，subscription 时才跑）。真正的订阅在
  // NotificationManager.attachListener 里发生，那里调本类的 setupLockedSubscription
  // 把「发 create-subscription + 等首帧」包进 _acquireRpcLock，首帧一到立刻释放，
  // 后续通知流不持锁——既消除「开订阅的瞬间并发 RPC 串扰」的遗留风险，又不会
  // 因锁住长连接流而死锁后续 RPC。详见 setupLockedSubscription 的注释。
  async subscribeNotification(id, xmlString) {
    const connection = this.connections.get(id);
    if (!connection) {
      throw new Error('Connection not found');
    }
    if (connection.status !== 'connected' || !connection.netconf) {
      throw new Error('Device is not connected');
    }

    let request;
    try {
      request = await rpcXmlToRequest(xmlString);
    } catch (e) {
      throw new Error(`Invalid subscription XML: ${e.message}`);
    }
    if (!isCreateSubscription(request)) {
      throw new Error('Subscription XML must contain a <create-subscription> operation');
    }

    try {
      const stop$ = new Subject();
      const stream = connection.netconf.rpcStream(request, stop$);

      if (!connection.subscriptions) {
        connection.subscriptions = new Map();
      }

      const subId = `sub_${Date.now()}`;
      connection.subscriptions.set(subId, {
        id: subId,
        request,
        stream,
        stop$,
        listening: false
      });

      return {
        subscriptionId: subId,
        message: 'Subscription created successfully'
      };
    } catch (error) {
      throw new Error(`Failed to create subscription: ${error.message}`);
    }
  }

  // 取消订阅
  //
  // 通过 stop$.next() 通知库停止订阅流，而非调用不存在的 stream.unsubscribe()。
  // rpcStream 的 Observable 会收到停止信号后发 undefined 并 complete。
  async unsubscribeNotification(id, subscriptionId) {
    const connection = this.connections.get(id);
    if (!connection || !connection.subscriptions) {
      throw new Error('Connection or subscription not found');
    }

    const subscription = connection.subscriptions.get(subscriptionId);
    if (!subscription) {
      throw new Error('Subscription not found');
    }

    try {
      // 触发 rpcStream 的停止信号
      try {
        subscription.stop$.next();
        subscription.stop$.complete();
      } catch (e) {
        // stop$ 已完成或出错则忽略
      }
      connection.subscriptions.delete(subscriptionId);

      return {
        subscriptionId,
        message: 'Subscription cancelled successfully'
      };
    } catch (error) {
      throw new Error(`Failed to cancel subscription: ${error.message}`);
    }
  }

  // 挂载通知监听器，并把 create-subscription 的「发送 + 等初始响应」包进
  // _acquireRpcLock。由 NotificationManager.attachListener 调用，取代原来直接
  // subscription.stream.subscribe(...) 的写法。
  //
  // 为什么要把锁加在这里而不是 subscribeNotification：rpcStream 是冷 Observable，
  // create-subscription 的 channel.write 只在「订阅」时才发生（见 netconf-client
  // sendXml：write 在 combineLatest 的 tap 里，subscription 时才跑）。subscribeNotification
  // 只是把 stream 存进 connection.subscriptions，并不订阅，所以那里加锁没用。真正的
  // 发送发生在本方法 subscription.stream.subscribe(...) 的瞬间。
  //
  // 锁的边界——只锁「初始响应阶段」，不锁通知尾流：
  //   - subscribe 前 acquire，保证发送 create-subscription 时与并发 RPC 互斥。
  //   - 首帧（create-subscription 的 <ok> 或 <rpc-error>）一到就 release，
  //     之后的 notification 不再持锁——否则锁会被长连接流永久占用，后续 RPC 死锁。
  //   - onError / onComplete / 30s 安全超时也 release（idempotent，releaseOnce）。
  //
  // onNotification / onError / onComplete 与 NotificationManager 原来的语义一致：
  // onNotification 收到的是「过滤掉初始确认帧之后」的真通知；初始帧在锁内消费掉、
  // 不回调。onError/onComplete 释放锁后透传给调用方做清理。
  //
  // 返回值：true 表示成功挂载并已发起订阅；false 表示订阅不存在或已挂载（幂等）。
  setupLockedSubscription(connectionId, subscriptionId, onNotification, onError, onComplete) {
    const connection = this.connections.get(connectionId);
    if (!connection || !connection.subscriptions) return false;

    const subscription = connection.subscriptions.get(subscriptionId);
    if (!subscription) return false;
    if (subscription.listening) return false; // 幂等：已挂载则不重复订阅
    subscription.listening = true;

    // releaseOnce：保证锁只释放一次。首帧、error、complete、超时四条路径都可能
    // 触发，任一条先到放行，其余 no-op。锁是 promise 链式互斥，重复 release 不会
    // 破坏正确性（resolve 是幂等的），但记日志便于排查「为何超时了才收到首帧」。
    let released = false;
    let initialFrameSeen = false;
    const releaseOnce = (reason) => {
      if (released) return;
      released = true;
      clearTimeout(safetyTimer);
      try { release(); } catch (e) { /* release 函数本身不会抛 */ }
    };

    // 先拿锁再订阅——subscribe 是同步触发 channel.write 的入口，必须落在锁内。
    // _acquireRpcLock 返回的 promise resolve 时拿到 release 函数（等的是「上一个
    // 持有者释放」，不是本锁的 next，不会自死锁——见 _acquireRpcLock 注释）。
    let release;
    const lockPromise = this._acquireRpcLock(connection);

    // 30s 安全超时：设备若始终不回首帧（网络黑洞 / 设备不回 create-subscription），
    // 锁不能永远被占着。超时后释放锁，但不取消订阅——通知可能仍会迟到，让流继续。
    const SUBSCRIPTION_LOCK_TIMEOUT_MS = 30000;
    let safetyTimer;

    // 锁是异步获取的，subscribe 必须在锁到手后执行，否则 sendRequest 的 write
    // 可能跑在锁外。用 .then 挂订阅，不阻塞调用方（attachListener 是同步路径）。
    lockPromise.then((r) => {
      release = r;
      safetyTimer = setTimeout(() => {
        if (!released) {
          console.warn(`[subscription] 初始响应超时 ${SUBSCRIPTION_LOCK_TIMEOUT_MS}ms，释放串行锁（订阅流保留）: ${subscriptionId}`);
          releaseOnce('timeout');
        }
      }, SUBSCRIPTION_LOCK_TIMEOUT_MS);

      try {
        subscription.stream.subscribe(
          (frame) => {
            // 首帧：create-subscription 的确认（<ok> 或 <rpc-error>）。锁内消费，
            // 不回调 onNotification。释放锁，放行后续 RPC。
            if (!initialFrameSeen) {
              initialFrameSeen = true;
              releaseOnce('initial-frame');
              // 判断是否为错误帧：rpcStream 的 tap 在非 ok 时已 throw 并走
              // catchError(handleError) + EMPTY，所以正常首帧到这里都是 ok；
              // rpc-error 走的是下面的 error 通道。这里无需额外处理错误帧。
              return;
            }
            // 后续帧：真通知 或 stop$ 的 undefined 停止信号。透传给调用方过滤。
            onNotification(frame);
          },
          (error) => {
            // 初始响应阶段或后续流任一时刻出错都走这里。释放锁（若尚未释放）。
            releaseOnce('error');
            if (onError) onError(error);
          },
          () => {
            // 流结束（stop$ 触发或连接断开）。释放锁（若尚未释放）。
            releaseOnce('complete');
            if (onComplete) onComplete();
          }
        );
      } catch (e) {
        // subscribe 同步抛（极罕见，库内部错误）——必须释放锁，否则死锁。
        releaseOnce('subscribe-throw');
        if (onError) onError(e);
      }
    }).catch((e) => {
      // _acquireRpcLock 本身不会 reject（promise 链式锁的 release 是 resolve），
      // 但防御性兜底：拿锁失败就回退成无锁订阅，保证功能可用。
      console.error('[subscription] 获取串行锁失败，回退无锁订阅:', e.message);
      subscription.listening = false; // 允许下次重试
      try {
        subscription.stream.subscribe(
          (frame) => { onNotification(frame); },
          (error) => { if (onError) onError(error); },
          () => { if (onComplete) onComplete(); }
        );
        subscription.listening = true;
      } catch (e2) {
        if (onError) onError(e2);
      }
    });

    return true;
  }

  // 检查连接状态
  checkConnectionStatus(id) {
    const connection = this.connections.get(id);
    if (!connection) {
      return { status: 'not_found' };
    }

    return {
      status: connection.status,
      lastActivity: connection.lastActivity
    };
  }

  // 清理闲置连接
  // 注意：只断开连接、不删除设备配置。设备凭据已持久化，
  // 误删会导致用户下次启动后需要重新添加设备。
  async cleanupIdleConnections(timeout = 3600000) { // 默认1小时
    const now = new Date();
    const toClean = [];

    for (const [id, connection] of this.connections.entries()) {
      if (connection.status === 'connected' && now - connection.lastActivity > timeout) {
        toClean.push(id);
      }
    }

    for (const id of toClean) {
      const connection = this.connections.get(id);
      if (!connection) continue;
      this.stopHeartbeat(id);
      if (connection.netconf) {
        try {
          await firstValueFrom(connection.netconf.close());
        } catch (error) {
          console.error(`Error closing idle connection ${id}:`, error);
        }
      }
      // 仅断开，保留设备配置
      connection.netconf = null;
      connection.status = 'disconnected';
      connection.heartbeatStatus = 'unknown';
    }

    return toClean.length;
  }

  /**
   * 优雅关闭：停止所有心跳、关闭所有 netconf 连接、落盘设备配置。
   * 用于进程退出钩子，避免设备侧留下半开 SSH 会话。
   * 设计为幂等、不抛错——退出路径上不能再出错。
   */
  async shutdown() {
    console.log('ConnectionManager: shutting down...');
    // 停止后台模型清理定时器，避免进程退出后仍持有回调
    this.stopStaleModelCleanup();
    const ids = Array.from(this.connections.keys());

    for (const id of ids) {
      this.stopHeartbeat(id);
      const conn = this.connections.get(id);
      if (conn && conn.netconf) {
        try {
          await firstValueFrom(conn.netconf.close());
        } catch (e) {
          // 退出路径上忽略关闭错误
          console.error(`ConnectionManager: error closing ${id} on shutdown:`, e.message);
        }
        conn.netconf = null;
        conn.status = 'disconnected';
      }
    }

    // 确保最终状态落盘
    this.persistDevices();
    console.log(`ConnectionManager: shutdown complete (${ids.length} connection(s) processed)`);
  }
}

// 导出单例
module.exports = new ConnectionManager();
