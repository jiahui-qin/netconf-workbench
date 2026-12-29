// 单条 SSH channel 上的 NETCONF 服务端会话。
//
// 职责：
//   1. RFC 6242 分帧：EOM（base:1.0 的 ]]>]]!）与 chunked（base:1.1 的 \n#N\n）
//      都要能收；回复用 hello 协商出的共同最高版本编码。
//   2. <hello> 交换：收到 client hello → 回 server hello（能力清单）。
//   3. <rpc> 循环：每帧解析 → RpcDispatcher.dispatch → 编码回写。
//   4. close-session / channel 关闭清理（从会话登记表摘除）。
//
// 实现注意：
//   - ssh2 的 subsystem channel 是裸字节流，分帧状态机在 Framer 类里。
//   - netconf-client 的 sendRequest 给 <rpc> 自动加 xmlns=base:1.0，我们的
//     解析用 xml2js explicitArray:true（与 Datastore/Dispatcher 一致）。
//   - 通知推送：session.send(xml) 供 NotificationSimulator 调用，按会话协商
//     的 framing 编码后写 channel。

const xml2js = require('xml2js');
const { RpcDispatcher } = require('./RpcDispatcher');

const parseOptions = { explicitArray: true, trim: true };
const parser = new xml2js.Parser(parseOptions);

const NETCONF_BASE_NS = 'urn:ietf:params:xml:ns:netconf:base:1.0';
const EOM = ']]>]]>';
const CHUNK_START = '\n#';
const CHUNK_END = '\n##\n';

// ---- RFC 6242 分帧器 -------------------------------------------------------
//
// 状态机：累积字节 → 切出完整 XML 文档。
//   - EOM 模式：以 ]]>]]! 分隔
//   - chunked 模式：\n#N\n 后跟 N 字节，\n##\n 结束
// 两种可能混在同一条流的开头（client hello 用 EOM，协商 1.1 后切 chunked），
// 所以每帧独立探测。
class Framer {
  constructor() {
    this.buffer = Buffer.alloc(0);
  }

  // 喂入新字节，返回切出的完整 XML 文档数组（可能 0..n 个）
  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const docs = [];
    // 循环切帧，一次 push 可能含多帧
    for (;;) {
      const doc = this._extractOne();
      if (doc === null) break;
      if (doc.length > 0) docs.push(doc);
    }
    return docs;
  }

  _extractOne() {
    if (this.buffer.length === 0) return null;

    // 探测 chunked 起始（跳过前导换行）：\n#<digits>\n
    // 找第一个换行位置
    const nlIdx = this.buffer.indexOf(0x0a);
    if (nlIdx === -1) {
      // 还没收齐一行：若缓冲已经很长且没有换行，大概率是 EOM 帧，走 EOM 路径
      return this._extractEom();
    }
    // 行内容（去掉换行）
    const line = this.buffer.slice(0, nlIdx).toString('utf8');
    const chunkMatch = /^#(\d+)$/.exec(line);
    if (chunkMatch) {
      return this._extractChunk(nlIdx + 1, parseInt(chunkMatch[1], 10));
    }
    // 不是 chunk 头：EOM 帧
    return this._extractEom();
  }

  // 提取一个 chunked 帧：headersStart 后至少 need 字节 + \n##\n 尾
  _extractChunk(headersStart, need) {
    const total = headersStart + need;
    if (this.buffer.length < total) return null; // 帧体没收齐
    const body = this.buffer.slice(headersStart, total);
    // 后面应跟 \n##\n（忽略后续可能的 chunk，把 \n##\n 当帧尾）
    const tail = this.buffer.slice(total, total + CHUNK_END.length);
    if (tail.toString('utf8') === CHUNK_END) {
      this.buffer = this.buffer.slice(total + CHUNK_END.length);
      return body.toString('utf8');
    }
    // \n##\n 还没收齐：等下一轮
    if (this.buffer.length < total + CHUNK_END.length) return null;
    // 内容不匹配：协议违规。丢弃到下一个换行为止并报空帧，避免死循环。
    this.buffer = this.buffer.slice(total);
    return '';
  }

  // 提取一个 EOM 帧
  _extractEom() {
    const idx = this.buffer.indexOf(EOM);
    if (idx === -1) {
      // 保护：缓冲异常大（无 EOM 无换行）时丢弃，防内存膨胀
      if (this.buffer.length > 10 * 1024 * 1024) this.buffer = Buffer.alloc(0);
      return null;
    }
    const body = this.buffer.slice(0, idx).toString('utf8');
    this.buffer = this.buffer.slice(idx + EOM.length);
    return body;
  }

  // 按指定版本编码一帧
  static encode(xml, version) {
    if (version === '1.1') {
      const len = Buffer.byteLength(xml, 'utf8');
      return `\n#${len}\n${xml}${CHUNK_END}`;
    }
    return `${xml}${EOM}`;
  }
}

// ---- 会话 -------------------------------------------------------------------

class NetconfSession {
  // channel: ssh2 subsystem channel
  // datastore: 共享 Datastore
  // sessions: Map<sessionId, NetconfSession> 服务端登记表
  // schemas: Schemas 单例
  // simulator: NotificationSimulator（订阅登记用）
  // sessionIdPool: 服务端 session-id 分配器（函数）
  constructor(channel, datastore, sessions, schemas, simulator, allocateSessionId) {
    this.channel = channel;
    this.ds = datastore;
    this.sessions = sessions;
    this.schemas = schemas;
    this.simulator = simulator;
    this.id = allocateSessionId();
    this.framer = new Framer();
    this.baseVersion = '1.0'; // hello 协商前的默认；client hello 宣称 1.1 则升
    this.closed = false;
    this.subscribed = false;

    this.dispatcher = new RpcDispatcher(datastore, sessions, this, schemas);

    channel.on('data', (chunk) => this._onData(chunk));
    channel.on('close', () => this._onClose());
    channel.on('error', (err) => {
      console.error(`[simdevice] session ${this.id} channel error:`, err.message);
      this._onClose();
    });

    // 会话登记（kill-session / 全局锁 owner 显示用）
    this.sessions.set(this.id, this);
  }

  // 发送一帧 XML（按协商版本编码）
  send(xml) {
    if (this.closed) return;
    try {
      this.channel.write(Framer.encode(xml, this.baseVersion));
    } catch (e) {
      console.error(`[simdevice] session ${this.id} write error:`, e.message);
      this._onClose();
    }
  }

  // 关闭会话（kill-session / 服务停止用）
  close() {
    if (this.closed) return;
    try {
      this.channel.end();
      this.channel.close();
    } catch (e) {
      /* 已关闭则忽略 */
    }
    this._onClose();
  }

  // 订阅登记（create-subscription 成功后由 dispatcher 回调）
  onSubscribe() {
    this.subscribed = true;
    if (this.simulator) this.simulator.registerSession(this);
  }

  _onData(chunk) {
    let docs;
    try {
      docs = this.framer.push(chunk);
    } catch (e) {
      console.error(`[simdevice] session ${this.id} framing error:`, e.message);
      this.close();
      return;
    }

    for (const doc of docs) {
      this._handleDocument(doc).catch((e) => {
        console.error(`[simdevice] session ${this.id} handler error:`, e.message);
        // 处理器异常不能杀会话，回一个错误帧
        this.send(
          `<rpc-reply xmlns="${NETCONF_BASE_NS}">` +
            `<rpc-error><error-type>application</error-type>` +
            `<error-tag>operation-failed</error-tag><error-severity>error</error-severity>` +
            `<error-message>Internal demo-device error</error-message></rpc-error>` +
            `</rpc-reply>`,
        );
      });
    }
  }

  async _handleDocument(doc) {
    const text = doc.trim();
    if (!text) return;

    let parsed;
    try {
      parsed = await parser.parseStringPromise(text);
    } catch (e) {
      console.error(`[simdevice] session ${this.id} XML parse error:`, e.message);
      this.close(); // 协议违规：关闭会话（RFC 6241 对非法消息的处理）
      return;
    }

    // hello 阶段
    if (parsed.hello) {
      this._handleHello(parsed.hello);
      return;
    }

    // RPC 阶段
    if (parsed.rpc) {
      // close-session：回 ok 后关闭
      const opKeys = Object.keys(parsed.rpc).filter((k) => k !== '$');
      const firstOp = opKeys.length ? opKeys[0] : '';
      const opName = firstOp.includes(':') ? firstOp.split(':').pop() : firstOp;

      const reply = await this.dispatcher.dispatch(parsed);
      this.send(reply);

      // create-subscription 成功且 <ok/> 帧已写出后，再安排该新订阅会话的
      // 首条通知：严格晚于确认帧，避免破坏 rpcStream 的首帧锁约定。
      if (
        opName === 'create-subscription' &&
        reply.includes('<ok/>') &&
        this.subscribed &&
        this.simulator
      ) {
        this.simulator.scheduleFirstNotification(this);
      }

      if (opName === 'close-session') {
        // 给回复一点时间飞出去再关
        setTimeout(() => this.close(), 50);
      }
      return;
    }

    // 非 hello 非 rpc：协议违规
    this.close();
  }

  _handleHello(hello) {
    // 检查 client 能力里的 base:1.1，决定后续 framing 版本
    const caps = Array.isArray(hello.capability) ? hello.capability : [];
    const capStrings = caps.map((c) => (typeof c === 'object' && c._ ? c._ : String(c)));
    if (capStrings.includes('urn:ietf:params:netconf:base:1.1')) {
      this.baseVersion = '1.1';
    }

    // server hello：能力清单 + session-id
    const capsXml = this.schemas.capabilityList().map((c) => `<capability>${c}</capability>`).join('');
    this.send(
      `<?xml version="1.0" encoding="UTF-8"?>` +
        `<hello xmlns="${NETCONF_BASE_NS}">` +
        `<capabilities>${capsXml}</capabilities>` +
        `<session-id>${this.id}</session-id>` +
        `</hello>`,
    );
    console.log(`[simdevice] session ${this.id} hello exchanged (base ${this.baseVersion})`);
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    this.sessions.delete(this.id);
    // 释放全局锁（若本会话持有）
    if (this.ds.lockOwner === this.id) this.ds.lockOwner = null;
    // 摘除通知订阅
    if (this.subscribed && this.simulator) this.simulator.unregisterSession(this);
  }
}

module.exports = { NetconfSession, Framer };
