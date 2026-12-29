// 虚拟设备的 SSH 服务端：在进程内监听 127.0.0.1:PORT，提供 'netconf' subsystem。
//
// 认证：固定 demo/demo（教学演示用，只绑回环地址，无安全暴露）。
// 协议：ssh2 的 Server API——subsys(name, info, accept) 回调拿到 channel，
// 每条 channel 建一个 NetconfSession。
//
// 这里用 ssh2（netconf-client 的直接依赖，版本 ^1.16.0），服务端模式是
// 该库的成熟功能。主机密钥用 ssh2 的 generateKey 不可行（异步且慢），
// 改用每次启动时用 crypto 生成一份随机 RSA 密钥（ssh2 支持 PEM 输入），
// 通过 ssh2-streams 的 utils 生成。简单做法：使用 node:crypto 生成
// RSA-PKCS8 PEM，ssh2 可直接吃。

const { Server } = require('ssh2');
const { generateKeyPairSync } = require('crypto');
const Datastore = require('./Datastore');
const { NetconfSession } = require('./NetconfSession');
const { NotificationSimulator } = require('./NotificationSimulator');

const USERNAME = 'demo';
const PASSWORD = 'demo';

class SshNetconfServer {
  constructor(opts = {}) {
    this.port = opts.port || 1830;
    this.host = opts.host || '127.0.0.1';
    this.notificationIntervalMs = opts.notificationIntervalMs || 30000;

    this.server = null;
    this.datastore = null;
    this.simulator = null;
    this.sessions = new Map(); // sessionId -> NetconfSession
    this._nextSessionId = 1;
    this.running = false;
  }

  // 启动：初始化 datastore / 模拟器 / SSH server
  async start() {
    if (this.running) return { port: this.port, host: this.host };

    // 数据与模拟器
    this.datastore = new Datastore();
    this.datastore.reset();
    this.simulator = new NotificationSimulator(this.datastore, this.notificationIntervalMs);
    this.simulator.start();

    // 主机密钥：每次启动生成新的随机 RSA-2048（演示设备无需稳定指纹）
    const { privateKey: hostKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    // schema 清单加载（hello 能力 / get-schema 用）
    const { schemas } = require('./Schemas');
    schemas.load();
    this.schemas = schemas;

    await new Promise((resolve, reject) => {
      this.server = new Server(
        {
          hostKeys: [hostKey],
          // 教学设备不限制算法，接受客户端默认提议
        },
        (client) => this._onClient(client),
      );

      this.server.on('error', (err) => {
        console.error('[simdevice] SSH server error:', err.message);
      });

      this.server.listen(this.port, this.host, () => {
        this.running = true;
        console.log(
          `[simdevice] virtual NETCONF device listening on ${this.host}:${this.port} (user/pass: demo/demo)`,
        );
        resolve();
      });

      this.server.once('error', reject);
    });

    return { port: this.port, host: this.host };
  }

  // 每条 SSH 连接
  _onClient(client) {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.username === USERNAME && ctx.password === PASSWORD) {
        ctx.accept();
      } else if (ctx.method === 'none') {
        ctx.reject(['password']);
      } else {
        ctx.reject(['password']);
      }
    });

    client.on('ready', () => {
      // 会话通道请求（subsystem 等）在 session 事件里处理
    });

    client.on('session', (accept) => {
      const session = accept();
      // subsystem 事件签名（ssh2@1.17）：(acceptSubsys, rejectSubsys, { name })
      // 非 netconf 的子系统不开 channel（拒绝方式就是不开），ssh2 会向客户端回失败。
      session.on('subsystem', (acceptSubsys, rejectSubsys, info) => {
        if (!info || info.name !== 'netconf') {
          console.warn(`[simdevice] rejected subsystem request '${info && info.name}' (only netconf is served)`);
          if (typeof rejectSubsys === 'function') rejectSubsys();
          return;
        }
        const channel = acceptSubsys();
        new NetconfSession(
          channel,
          this.datastore,
          this.sessions,
          this.schemas,
          this.simulator,
          () => this._allocateSessionId(),
        );
      });
    });

    client.on('error', (err) => {
      // 客户端断开等瞬态错误：记日志即可
      console.error('[simdevice] client error:', err.message);
    });

    client.on('close', () => {
      /* channel close 时各 session 自行清理 */
    });
  }

  _allocateSessionId() {
    const id = String(this._nextSessionId++);
    return id;
  }

  // 停止：关所有会话、停模拟器、关 SSH server
  stop() {
    if (!this.running) return;
    this.running = false;
    for (const session of this.sessions.values()) {
      try {
        session.close();
      } catch (e) {
        /* ignore */
      }
    }
    this.sessions.clear();
    if (this.simulator) this.simulator.stop();
    if (this.server) {
      try {
        this.server.close();
      } catch (e) {
        /* ignore */
      }
    }
    console.log('[simdevice] virtual NETCONF device stopped');
  }

  isRunning() {
    return this.running;
  }
}

module.exports = { SshNetconfServer };
