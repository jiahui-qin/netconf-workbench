const connectionManager = require('./ConnectionManager');

// 同步 XML 美化器：把单行紧凑 XML 缩进成多行。
// netconf-client 透传的 frame.xml 通常是单行紧凑串，前端 <pre> 直接展示会全挤在
// 一行，故这里在入库前统一美化。已多行的 XML（含换行 + 缩进）原样返回，避免二次处理。
// 不走 xml2js 是为了保留原始命名空间前缀/属性顺序/自闭合写法，且无需异步。
function prettyXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) return xml;
  if (/\n\s*<\S/.test(xml)) return xml; // 已多行，不再重排
  let out = '';
  let indent = 0;
  const pad = (n) => '  '.repeat(n);
  // 抹掉标签间空白后按 < 切分：标签 token 与文本 token 交替
  const tokens = xml.replace(/>\s+</g, '><').trim().match(/<[^>]*>|[^<]+/g) || [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (tok.startsWith('<?') || tok.startsWith('<!')) {
      out += tok + '\n';
    } else if (tok.startsWith('</')) {
      indent = Math.max(0, indent - 1);
      out += pad(indent) + tok;
      if (tokens[i + 1] && !tokens[i + 1].startsWith('<')) out += tokens[++i];
      out += '\n';
    } else if (tok.startsWith('<') && tok.endsWith('/>')) {
      out += pad(indent) + tok + '\n';
    } else if (tok.startsWith('<')) {
      out += pad(indent) + tok;
      if (tokens[i + 1] && !tokens[i + 1].startsWith('<')) {
        // 内联文本 + 期望紧接的 </tag> 收尾
        out += tokens[++i];
        if (tokens[i + 1] && tokens[i + 1].startsWith('</')) {
          out += tokens[++i] + '\n';
        } else {
          out += '\n';
          indent++;
        }
      } else {
        out += '\n';
        indent++;
      }
    } else {
      out += pad(indent) + tok + '\n';
    }
  }
  return out.trim();
}

// 注意：不能用 `const io = require('../../index').io` 在模块顶部取 io。
// index.js 在 require 链中创建本模块时，尚未把 io 挂到 module.exports.io，
// 顶部读取会拿到 undefined 并被冻结，后续 io.emit 会抛
// "Cannot read properties of undefined (reading 'emit')" 触发 uncaughtException。
// 这里改为懒查：每次需要 io 时再从 index.js 现取。
function getIo() {
  return require('../../index').io;
}

class NotificationManager {
  constructor() {
    this.notifications = [];
    // 服务端登记的活跃订阅。key 为 subscriptionId，value 为
    // { id, connectionId, xml, timestamp }。前端切页/刷新后可通过
    // getSubscriptions 重新拉取，避免订阅「凭空消失」。
    this.subscriptions = new Map();
  }

  /**
   * 登记一个新建的订阅。subscribe 路由在订阅创建成功后调用。
   * 保留原始 create-subscription XML，便于前端在切页/刷新后重建订阅列表。
   */
  registerSubscription(connectionId, subscriptionId, xml) {
    this.subscriptions.set(subscriptionId, {
      id: subscriptionId,
      connectionId,
      xml,
      timestamp: new Date()
    });
  }

  /**
   * 注销订阅。unsubscribe 路由在取消成功后调用。
   */
  unregisterSubscription(subscriptionId) {
    this.subscriptions.delete(subscriptionId);
  }

  /**
   * 列出（按 connectionId 过滤的）活跃订阅。
   * 前端 NotificationPage 挂载时拉一次，恢复切页/刷新前的订阅列表。
   */
  getSubscriptions(connectionId) {
    const all = Array.from(this.subscriptions.values());
    if (!connectionId) return all;
    return all.filter(s => s.connectionId === connectionId);
  }

  /**
   * 为刚创建的订阅挂载监听器。应在订阅创建成功后立即调用，
   * 不再依赖周期性全量扫描。
   *
   * @param {string} connectionId
   * @param {string} subscriptionId
   * @returns {boolean} 是否成功挂载（订阅不存在或已挂载时返回 false）
   */
  attachListener(connectionId, subscriptionId) {
    const connection = connectionManager.getConnection(connectionId);
    if (!connection || !connection.subscriptions) return false;

    const subscription = connection.subscriptions.get(subscriptionId);
    if (!subscription) return false;

    this.setupNotificationListener(connectionId, subscriptionId, subscription);
    return true;
  }

  // 设置通知监听器（幂等：同一订阅只会挂载一次）
  //
  // rpcStream 返回的 Observable 依次发：
  //   1. rpc-reply（订阅确认，result 里有 ok 或 rpc-reply）
  //   2. NotificationResult × N（真通知）
  //   3. undefined（stop$ 触发后的停止信号）
  // 这里只把真通知推给前端，过滤掉确认响应和停止信号，
  // 否则订阅确认会被显示成一条假通知。
  //
  // 订阅本身（subscription.stream.subscribe）不再在这里直接调用，而是委托给
  // connectionManager.setupLockedSubscription——它把 create-subscription 的「发送
  // + 等初始响应」包进 RPC 串行锁，消除「开订阅的瞬间并发 RPC 串扰」的遗留风险，
  // 首帧一到就释放锁，后续通知流不持锁。初始确认帧在锁内被消费掉，不会回调到
  // 下面的 onNotification，所以这里的 ok/rpc-reply 过滤只是防御性兜底。
  setupNotificationListener(connectionId, subscriptionId, subscription) {
    // 确保只设置一次监听器
    if (subscription.listening) return;

    connectionManager.setupLockedSubscription(
      connectionId,
      subscriptionId,
      // onNotification：真通知（初始确认帧已被 setupLockedSubscription 消费）
      (notification) => {
        // 停止信号，忽略
        if (notification === undefined || notification === null) return;
        // 防御性兜底：过滤掉漏网的订阅确认帧（正常不会到这）
        const result = notification && notification.result;
        if (result && typeof result === 'object') {
          if (Object.prototype.hasOwnProperty.call(result, 'ok')) return;
          if (Object.prototype.hasOwnProperty.call(result, 'rpc-reply')) return;
        }
        this.handleNotification(connectionId, subscriptionId, notification);
      },
      // onError
      (error) => {
        console.error(`Error in subscription ${subscriptionId}:`, error);
        subscription.listening = false;
      },
      // onComplete
      () => {
        console.log(`Subscription ${subscriptionId} completed`);
        subscription.listening = false;
      }
    );
  }

  // 处理接收到的通知
  //
  // netconf-client 的 sendXml 在每帧上同时携带原始 XML 和解析后的 JS 对象
  // （见 netconf-client.js: replySubject.next({ xml: original, result: parsed })）。
  // 前端要求通知返回结果保持 XML，因此这里优先取 frame.xml 作为 content；
  // 若库未透传 xml（旧版本/异常帧），则用 xml2js 把 result 回建成 XML 兜底，
  // 保证 content 始终是 XML 字符串而非 JS 对象。
  handleNotification(connectionId, subscriptionId, notification) {
    let contentXml;
    if (notification && typeof notification.xml === 'string') {
      contentXml = prettyXml(notification.xml);
    } else if (notification && notification.result && typeof notification.result === 'object') {
      try {
        const builder = new (require('xml2js').Builder)({
          renderOpts: { pretty: true, indent: '  ', newline: '\n' },
          headless: true
        });
        contentXml = builder.buildObject(notification.result);
      } catch (e) {
        contentXml = JSON.stringify(notification.result, null, 2);
      }
    } else {
      contentXml = String(notification ?? '');
    }

    const notificationData = {
      connectionId,
      subscriptionId,
      timestamp: new Date(),
      content: contentXml
    };

    // 存储通知
    this.notifications.push(notificationData);
    
    // 限制通知存储数量
    if (this.notifications.length > 1000) {
      this.notifications = this.notifications.slice(-1000);
    }

    // 通过WebSocket推送通知（懒查 io，避免循环依赖导致的 undefined）
    const io = getIo();
    if (io) {
      io.emit('notification', notificationData);
    } else {
      console.warn('NotificationManager: socket.io instance not ready, notification not pushed');
    }
  }

  // 获取通知历史
  getNotifications(connectionId, limit = 50) {
    let notifications = this.notifications;
    
    if (connectionId) {
      notifications = notifications.filter(n => n.connectionId === connectionId);
    }
    
    return notifications.slice(-limit);
  }

  // 清除通知历史
  clearNotifications(connectionId) {
    if (connectionId) {
      this.notifications = this.notifications.filter(n => n.connectionId !== connectionId);
    } else {
      this.notifications = [];
    }
    
    return { message: 'Notifications cleared successfully' };
  }
}

// 导出单例
const notificationManager = new NotificationManager();

module.exports = notificationManager;
