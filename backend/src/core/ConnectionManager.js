const { firstValueFrom } = require('rxjs');
const { Subject } = require('rxjs');
const { classifyConnectionError } = require('./errors');
const deviceStore = require('./DeviceStore');
const { rpcXmlToRequest, isCreateSubscription } = require('./xmlRpc');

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

// 从 netconf 响应中尽量解析出设备能力列表
function parseCapabilities(result) {
  try {
    if (result && typeof result === 'object') {
      if (Array.isArray(result.capabilities)) return result.capabilities;
      if (result.data && Array.isArray(result.data.capabilities)) return result.data.capabilities;
      if (result.rpc && Array.isArray(result.rpc.capabilities)) return result.rpc.capabilities;
    }
  } catch (capError) {
    console.error('Error parsing device capabilities:', capError);
  }
  return [];
}

class ConnectionManager {
  constructor() {
    this.connections = new Map();
    this.heartbeatIntervals = new Map();
    this.heartbeatIntervalMs = 30000; // 默认30秒心跳
    this.reconnectAttempts = new Map(); // 记录每个连接的重连次数，避免无限重连
    // 心跳事件推送器：由 index.js 注入 (payload) => io.emit('heartbeatUpdate', payload)。
    // 不在模块顶部 require io 以避免循环依赖（参考 NotificationManager 的处理）。
    this.heartbeatEmitter = null;

    // 启动时从磁盘恢复已持久化的设备列表（仅注册，不自动连接）
    this.loadPersistedDevices();
  }

  // 由 index.js 启动后注入，让 checkHeartbeat 能把每次心跳结果实时推给前端
  setHeartbeatEmitter(fn) {
    this.heartbeatEmitter = typeof fn === 'function' ? fn : null;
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
        connectionError: null
      });
    }
    console.log(`ConnectionManager: restored ${persisted.length} persisted device(s)`);
  }

  // 将当前所有设备配置持久化（凭据加密后落盘）
  persistDevices() {
    const devices = Array.from(this.connections.values()).map((d) => ({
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
      connectionError: null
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
      const netconf = new Netconf({
        host,
        port: parseInt(port) || 830,
        user: username,
        pass: password
      });

      // 测试连接
      const result = await firstValueFrom(netconf.getData('/'));

      // 解析设备能力
      const deviceCapabilities = parseCapabilities(result);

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
      const netconf = new Netconf({
        host,
        port: parseInt(port) || 830,
        user: username,
        pass: password
      });

      // 测试连接并获取设备能力
      const result = await firstValueFrom(netconf.getData('/'));

      // 解析设备能力
      const deviceCapabilities = parseCapabilities(result);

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
        await firstValueFrom(device.netconf.close());
      }
      
      device.netconf = null;
      device.status = 'disconnected';
      device.heartbeatStatus = 'unknown';
      device.connectionError = null;
      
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
      
      throw new Error(`Failed to disconnect: ${error.message}`);
    }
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

    try {
      // 发送一个简单的请求来检查连接状态
      await firstValueFrom(connection.netconf.getData('/'));
      connection.lastHeartbeat = new Date();
      connection.heartbeatStatus = 'ok';
      connection.status = 'connected';
      // 心跳成功则清零重连计数
      this.reconnectAttempts.set(id, 0);
      this.recordHeartbeat(connection, 'ok');
    } catch (error) {
      console.error(`Heartbeat failed for ${id}:`, error.message);

      // 关键：失败时必须彻底清理，否则会进入僵尸态——
      // 旧 netconf 客户端留在内存里，每 30s 还在死连接上抛错，
      // 且再次 connectDevice 会 new 一个新 Netconf 覆盖旧的，造成泄漏。
      this.stopHeartbeat(id);
      connection.heartbeatStatus = 'error';
      connection.status = 'disconnected';
      connection.netconf = null;
      connection.connectionError = `Heartbeat failed: ${error.message}`;
      this.recordHeartbeat(connection, 'error', error.message);

      // 尝试一次保守的自动重连：仅对曾被用户主动连接过的设备，
      // 且重连失败不会再次进入此分支递归（reconnectDevice 内部失败只记录不重试）
      this.attemptReconnect(id).catch((reconnectError) => {
        console.error(`Auto-reconnect failed for ${id}:`, reconnectError.message);
      });
    }
  }

  // 记录一条心跳结果到 connection.heartbeatHistory 并实时推送给前端。
  // 上限 100 条，超出裁掉最旧的。
  recordHeartbeat(connection, status, message) {
    const entry = { timestamp: new Date(), status };
    if (status === 'error' && message) entry.message = message;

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

    const maxAttempts = 3;
    const attempts = (this.reconnectAttempts.get(id) || 0) + 1;
    this.reconnectAttempts.set(id, attempts);

    if (attempts > maxAttempts) {
      console.log(`Reconnect attempts exhausted for ${id}, giving up (manual reconnect required)`);
      return;
    }

    console.log(`Attempting auto-reconnect #${attempts}/${maxAttempts} for ${id}`);
    try {
      // 复用 connectDevice 逻辑，但它内部对 status==='connected' 会直接返回，所以这里安全
      await this.connectDevice(id);
      console.log(`Auto-reconnect succeeded for ${id}`);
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

    try {
      // 停止心跳
      this.stopHeartbeat(id);
      // netconf 可能为 null（已断开或心跳失败后被清理），需做空值保护
      if (connection.netconf) {
        await firstValueFrom(connection.netconf.close());
      }
      this.connections.delete(id);
      this.reconnectAttempts.delete(id);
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
      this.persistDevices();
      throw new Error(`Failed to close connection: ${error.message}`);
    }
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

    try {
      connection.lastActivity = new Date();
      const result = await firstValueFrom(connection.netconf.rpcExec(request));
      return result;
    } catch (error) {
      throw new Error(`Failed to execute RPC: ${error.message}`);
    }
  }

  // 订阅通知
  //
  // 走底层 rpcStream(request, stop$)：库会发 create-subscription 并持续接收通知。
  // 用 stop$ (rxjs Subject) 管理生命周期，取消订阅时 next() 让库停止。
  // 前端传 create-subscription 的原始 XML，这里解析成操作对象，校验确实是
  // create-subscription 后喂给 rpcStream。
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
