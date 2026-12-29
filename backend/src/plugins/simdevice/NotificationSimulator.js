// 通知模拟器：给已订阅 <create-subscription> 的会话定时推送合成通知。
//
// 教学设计：每 interval 毫秒随机挑一个接口做 link up/down 翻动——
//   1. 发一条 demo 命名空间下的 <notification>（eventTime + link 状态）
//   2. 同步修改 Datastore 里该接口的 oper-status
// 这样用户可以体验"收到通知 → <get-config> 验证数据变化"的完整闭环。
//
// 首条通知更快到达：create-subscription 成功、会话层把 <ok/> 回复写出后，
// NetconfSession 调 scheduleFirstNotification(session)，延迟
// SIM_DEVICE_FIRST_NOTIF_DELAY_MS（默认 1000ms）只向该新订阅会话 unicast
// 一条 link-event，不影响其他已订阅会话；之后仍按 intervalMs 周期广播
// （由 SIM_DEVICE_NOTIF_INTERVAL_MS 控制，默认 30000ms）。
//
// 通知格式遵循 RFC 5277：
//   <notification xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0">
//     <eventTime>...</eventTime>
//     <link-event xmlns="urn:demo:device">...</link-event>
//   </notification>

class NotificationSimulator {
  constructor(datastore, intervalMs = 30000) {
    this.ds = datastore;
    this.intervalMs = intervalMs;
    // 新订阅首条通知延迟：环境变量可调（含 0），非法/未设置时默认 1000ms
    const envFirstDelay = parseInt(process.env.SIM_DEVICE_FIRST_NOTIF_DELAY_MS, 10);
    this.firstNotifDelayMs =
      Number.isFinite(envFirstDelay) && envFirstDelay >= 0 ? envFirstDelay : 1000;
    this.sessions = new Set(); // 已订阅的 NetconfSession
    this.firstNotifTimers = new Map(); // session -> 待触发的首条通知定时器
    this.timer = null;
    this.eventCount = 0;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this._emitOne(), this.intervalMs);
    // 不阻止进程退出
    if (this.timer.unref) this.timer.unref();
    console.log(
      `[simdevice] notification simulator started (every ${this.intervalMs / 1000}s, ` +
        `first notification after ${this.firstNotifDelayMs}ms)`,
    );
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const timer of this.firstNotifTimers.values()) {
      clearTimeout(timer);
    }
    this.firstNotifTimers.clear();
    this.sessions.clear();
  }

  registerSession(session) {
    this.sessions.add(session);
  }

  unregisterSession(session) {
    const pending = this.firstNotifTimers.get(session);
    if (pending) {
      clearTimeout(pending);
      this.firstNotifTimers.delete(session);
    }
    this.sessions.delete(session);
  }

  // 为单个新订阅会话安排一条尽快到达的首条通知（unicast）。
  // 必须在会话层已把 create-subscription 的 <ok/> 回复写出之后调用，
  // 保证通知帧严格排在确认帧之后（不破坏 rpcStream 首帧锁约定）。
  // 同一会话重复调用会先清掉旧定时器，避免重复推送。
  scheduleFirstNotification(session) {
    if (!session || session.closed || !this.sessions.has(session)) return;
    const pending = this.firstNotifTimers.get(session);
    if (pending) {
      clearTimeout(pending);
      this.firstNotifTimers.delete(session);
    }
    const timer = setTimeout(() => {
      this.firstNotifTimers.delete(session);
      if (session.closed || !this.sessions.has(session)) return;
      this._emitOne(session); // 只发给该新会话，不给其他已订阅会话额外多发
    }, this.firstNotifDelayMs);
    if (timer.unref) timer.unref();
    this.firstNotifTimers.set(session, timer);
  }

  // 挑一个接口翻动 oper-status 并发送通知。
  // targetSession 非空时只 unicast 给它；否则广播给所有已订阅会话。
  _emitOne(targetSession = null) {
    if (targetSession) {
      if (targetSession.closed || !this.sessions.has(targetSession)) return;
    } else if (this.sessions.size === 0) {
      return; // 无人订阅不发（省日志）
    }
    const iface = this._pickInterface();
    if (!iface) return;

    const nowIso = new Date().toISOString();
    const newStatus = iface['oper-status'] === 'up' ? 'down' : 'up';
    iface['oper-status'] = newStatus;

    this.eventCount += 1;
    const xml =
      `<notification xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0">` +
      `<eventTime>${nowIso}</eventTime>` +
      `<link-event xmlns="urn:demo:device">` +
      `<interface>${iface.name}</interface>` +
      `<oper-status>${newStatus}</oper-status>` +
      `<sequence>${this.eventCount}</sequence>` +
      `</link-event>` +
      `</notification>`;

    if (targetSession) {
      targetSession.send(xml);
      return;
    }
    for (const session of this.sessions) {
      session.send(xml);
    }
  }

  // 从 running 数据树里随机挑一个接口节点
  _pickInterface() {
    try {
      const dd = this.ds.running && this.ds.running['demo-device'];
      const ifaces = dd && dd.interfaces && dd.interfaces.interface;
      if (!Array.isArray(ifaces) || ifaces.length === 0) return null;
      return ifaces[Math.floor(Math.random() * ifaces.length)];
    } catch (e) {
      return null;
    }
  }
}

module.exports = { NotificationSimulator };
