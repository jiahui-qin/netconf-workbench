// 虚拟设备的 RPC 分发器：操作名 → handler。
//
// 输入是 xml2js（explicitArray:true）解析出的 <rpc> 内层操作对象：
//   { 'get-config': { $: {...}, source: { running: [''] } } }
// 输出是完整的 <rpc-reply> XML 字符串（含 <ok/> / <data> / <rpc-error>）。
//
// rpc-error 遵循 RFC 6241 附录 A 的 error-tag 词汇；message-id 原样回带。

const Datastore = require('./Datastore');

const xml2js = require('xml2js');
const parseOptions = { explicitArray: true, trim: true };
const parser = new xml2js.Parser(parseOptions);

// 便捷取值：explicitArray:true 下取第一个子元素
function first(node, key) {
  if (!node || typeof node !== 'object') return undefined;
  const v = node[key];
  if (v === undefined) return undefined;
  return Array.isArray(v) ? v[0] : v;
}

// 从 <source>/<target> 里取出 datastore 名（第一个子元素名，如 running/startup）
function datastoreName(node) {
  if (!node || typeof node !== 'object') return null;
  const keys = Object.keys(node).filter((k) => k !== '$');
  return keys.length ? keys[0] : null;
}

// 构造 <rpc-error> XML 片段
function rpcErrorXml(tag, message, extra = '') {
  return (
    `<rpc-error>` +
    `<error-type>application</error-type>` +
    `<error-tag>${tag}</error-tag>` +
    `<error-severity>error</error-severity>` +
    (extra || '') +
    `<error-message xml:lang="en">${escapeXml(message)}</error-message>` +
    `</rpc-error>`
  );
}

function escapeXml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// 操作元素名（kebab-case）→ handler 方法名（camelCase）。
// get / lock / unlock / validate / get-schema 与方法名相同，不在此表。
const OPERATION_HANDLERS = {
  'get-config': 'getConfig',
  'edit-config': 'editConfig',
  'copy-config': 'copyConfig',
  'delete-config': 'deleteConfig',
  'close-session': 'closeSession',
  'kill-session': 'killSession',
  'create-subscription': 'createSubscription',
  'get-schema': 'getSchema',
};

class RpcDispatcher {
  // datastore: Datastore 实例（多会话共享同一个）
  // sessions: 服务端会话登记表（kill-session 用），Map<sessionId, session>
  // session: 当前会话对象 { id, send(xml), close() }
  // schemas: Schemas 单例（<get> netconf-state/schemas 清单用）
  constructor(datastore, sessions, session, schemas) {
    this.ds = datastore;
    this.sessions = sessions;
    this.session = session;
    this.schemas = schemas;
  }

  // 入口：分发一个已解析的 <rpc>。返回完整 <rpc-reply> 字符串。
  async dispatch(parsedRpc) {
    const rpc = parsedRpc.rpc;
    const messageId = rpc && rpc.$ && rpc.$['message-id'] !== undefined ? rpc.$['message-id'] : '';
    const replyOpen = messageId
      ? `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0" message-id="${escapeXml(messageId)}">`
      : `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0">`;
    const replyClose = '</rpc-reply>';

    // 找操作元素（rpc 下除 $ 外的第一个键）
    const opKeys = Object.keys(rpc).filter((k) => k !== '$');
    if (opKeys.length === 0) {
      return replyOpen + rpcErrorXml('operation-failed', '<rpc> contains no operation') + replyClose;
    }
    const op = opKeys[0];
    // explicitArray:true 下操作元素也是数组，取第一个；其余 handler 用 first() 取子元素
    const opNodeRaw = rpc[op];
    const opNode = Array.isArray(opNodeRaw) ? opNodeRaw[0] : opNodeRaw;

    // 带前缀的操作名（如 nc:get-config）：剥掉前缀再匹配
    const opName = op.includes(':') ? op.split(':').pop() : op;
    // kebab-case 操作名映射到 camelCase handler；get/lock 等直接同名匹配
    const methodName = OPERATION_HANDLERS[opName] || opName;
    const handler = this[methodName];

    let body;
    try {
      if (typeof handler === 'function') {
        body = await handler.call(this, opNode);
      } else {
        body = this._unknown(opNode, opName);
      }
    } catch (e) {
      body = rpcErrorXml('operation-failed', e.message || String(e));
    }

    // 通知订阅类操作在这里只回 <ok/>，后续通知由 NotificationSimulator 推送
    return replyOpen + body + replyClose;
  }

  // ---- 各操作 handler，返回 rpc-reply 的 body ------------------------------

  // <get>：running 配置 + 状态数据，支持 subtree filter
  async get(opNode) {
    const filterType = opNode && opNode.$ && opNode.$.type;
    if (filterType === 'xpath') {
      throw new Error('XPath filters are not supported by the demo device (use type="subtree")');
    }
    let tree = this.ds.getTree();
    // ietf-netconf-monitoring 的 netconf-state（RFC 6022）：schema 清单挂在状态数据下
    if (this.schemas) {
      tree['netconf-state'] = this.schemas.schemaListTree()['netconf-state'];
    }
    const filterNode = first(opNode, 'filter');
    if (filterNode && Object.keys(filterNode).length > 0) {
      // 重建 filter 的 XML 再解析成树，保证与数据树同构
      const filterXml = buildInnerXml(filterNode);
      const filterTree = await parser.parseStringPromise(filterXml);
      tree = Datastore.applySubtreeFilter(tree, filterTree);
      if (tree === undefined) tree = {};
    }
    const dataXml = Datastore.treeToXml(tree);
    return `<data>${dataXml}</data>`;
  }

  // <get-config>：source=running/startup，支持 subtree filter
  async getConfig(opNode) {
    const source = datastoreName(first(opNode, 'source')) || 'running';
    if (source !== 'running' && source !== 'startup') {
      return rpcErrorXml(
        'invalid-value',
        `Unknown source datastore '${source}' (demo device supports: running, startup)`,
      );
    }
    let tree = this.ds.getConfigTree(source);
    const filterNode = first(opNode, 'filter');
    if (filterNode && Object.keys(filterNode).length > 0) {
      const filterXml = buildInnerXml(filterNode);
      const filterTree = await parser.parseStringPromise(filterXml);
      tree = Datastore.applySubtreeFilter(tree, filterTree);
      if (tree === undefined) tree = {};
    }
    return `<data>${Datastore.treeToXml(tree)}</data>`;
  }

  // <edit-config>：target=running；config 子树合并
  async editConfig(opNode) {
    const target = datastoreName(first(opNode, 'target')) || 'running';
    if (target !== 'running') {
      return rpcErrorXml(
        'invalid-value',
        `Demo device only supports target=running (got '${target}')`,
      );
    }

    // 默认操作（default-operation），演示设备支持 merge/replace，none 报不支持
    const defaultOpNode = first(opNode, 'default-operation');
    const defaultOp = defaultOpNode && typeof defaultOpNode === 'object' ? textOf(defaultOpNode) : 'merge';
    if (defaultOp === 'none') {
      return rpcErrorXml('operation-not-supported', 'default-operation=none is not supported by the demo device');
    }

    const configNode = first(opNode, 'config');
    if (!configNode) {
      return rpcErrorXml('missing-element', '<edit-config> requires a <config> element');
    }

    // 重建 config 的 XML 再解析，保持与 handler 期望的树结构一致
    const configXml = buildInnerXml(configNode);
    const configTree = await parser.parseStringPromise(configXml);

    // default-operation=replace：整体替换 running
    if (defaultOp === 'replace') {
      this.ds.running = Datastore._stripOperationAttrs(Datastore.cloneTree(configTree));
      return '<ok/>';
    }

    // merge：递归合并
    const errors = Datastore.mergeEdit(this.ds.running, configTree);
    if (errors.length > 0) {
      const errXml = errors
        .map((e) => rpcErrorXml(e.tag, `${e.tag} at ${e.path}`, `<error-path>${escapeXml(e.path)}</error-path>`))
        .join('');
      return errXml;
    }
    return '<ok/>';
  }

  // <copy-config>：running ↔ startup 互拷
  async copyConfig(opNode) {
    const source = datastoreName(first(opNode, 'source')) || 'running';
    const target = datastoreName(first(opNode, 'target')) || 'startup';
    const valid = ['running', 'startup'];
    if (!valid.includes(source) || !valid.includes(target)) {
      return rpcErrorXml('invalid-value', `Demo device supports datastores: ${valid.join(', ')}`);
    }
    if (source === target) {
      return rpcErrorXml('invalid-value', 'source and target are the same datastore');
    }
    if (source === 'running') {
      this.ds.startup = Datastore.cloneTree(this.ds.running);
    } else {
      this.ds.running = Datastore.cloneTree(this.ds.startup);
    }
    return '<ok/>';
  }

  // <delete-config>：只允许删 startup（教学点：恢复出厂）
  async deleteConfig(opNode) {
    const target = datastoreName(first(opNode, 'target'));
    if (target !== 'startup') {
      return rpcErrorXml(
        'operation-not-supported',
        'delete-config is only supported for the startup datastore on the demo device',
      );
    }
    // 删除 startup = 恢复出厂配置（重新生成初始快照）
    const saved = this.ds.running;
    this.ds.reset(this.ds.bootTime || Date.now());
    this.ds.running = saved;
    return '<ok/>';
  }

  // <lock> / <unlock>：全局锁（不区分 datastore，简化教学）
  async lock(opNode) {
    if (this.ds.lockOwner && this.ds.lockOwner !== this.session.id) {
      return rpcErrorXml(
        'lock-denied',
        `Lock is held by session ${this.ds.lockOwner}`,
        `<error-info><session-id>${escapeXml(this.ds.lockOwner)}</session-id></error-info>`,
      );
    }
    this.ds.lockOwner = this.session.id;
    return '<ok/>';
  }

  async unlock(opNode) {
    if (!this.ds.lockOwner) {
      return rpcErrorXml('operation-failed', 'Lock is not currently held');
    }
    if (this.ds.lockOwner !== this.session.id) {
      return rpcErrorXml(
        'lock-denied',
        `Lock is held by session ${this.ds.lockOwner}, not this session`,
        `<error-info><session-id>${escapeXml(this.ds.lockOwner)}</session-id></error-info>`,
      );
    }
    this.ds.lockOwner = null;
    return '<ok/>';
  }

  // <validate>：演示设备不校验 schema，直接 ok
  async validate() {
    return '<ok/>';
  }

  // <get-schema>：返回内置 YANG 文件文本（RFC 6022）
  async getSchema(opNode) {
    const identifier = textOf(first(opNode, 'identifier'));
    const version = textOf(first(opNode, 'version'));
    const format = textOf(first(opNode, 'format')) || 'yang';
    if (format !== 'yang') {
      return rpcErrorXml('invalid-value', `Only format=yang is supported (got '${format}')`);
    }
    const text = this.schemas.getSchemaText(identifier, version);
    if (text === null) {
      return rpcErrorXml('invalid-value', `Schema '${identifier}@${version || 'any'}' not found on demo device`);
    }
    // RFC 6022：YANG 文本放在 <data> 的文本内容里
    return `<data>${escapeXml(text)}</data>`;
  }

  // <create-subscription>：回 <ok/>，把会话登记给通知模拟器。
  // <ok/> 由 NetconfSession 写出后，再调 simulator.scheduleFirstNotification
  // 给该会话发一条首条通知；之后由 NotificationSimulator 周期推送
  //（session 对象暴露 send）。
  async createSubscription(opNode) {
    const stream = textOf(first(opNode, 'stream')) || 'NETCONF';
    if (stream !== 'NETCONF') {
      return rpcErrorXml('invalid-value', `Unknown event stream '${stream}' (demo device only supports NETCONF)`);
    }
    if (this.session.onSubscribe) this.session.onSubscribe();
    return '<ok/>';
  }

  // <close-session>：<ok/> 后由会话层负责关闭 channel（见 NetconfSession）
  async closeSession() {
    return '<ok/>';
  }

  // <kill-session>：杀掉其它活跃会话
  async killSession(opNode) {
    const targetId = textOf(first(opNode, 'session-id'));
    if (!targetId || targetId === this.session.id) {
      return rpcErrorXml('operation-failed', `Invalid or own session-id '${targetId}'`);
    }
    const target = this.sessions.get(targetId);
    if (!target) {
      return rpcErrorXml('operation-failed', `Session '${targetId}' not found`);
    }
    target.close();
    return '<ok/>';
  }

  // 未知操作
  _unknown(opNode, opName) {
    return rpcErrorXml('operation-not-supported', `Operation '${opName}' is not supported by the demo device`);
  }
}

// 把 xml2js 节点重建为 XML 字符串（无 xml 声明）。用于把 filter/config 子树
// 从原始解析树里拿出来重新序列化——比在两套 explicitArray 配置间转换可靠。
function buildInnerXml(node) {
  const b = new xml2js.Builder({ headless: true, explicitArray: true, renderOpts: { pretty: false } });
  // 包一个临时根避免多根错误；属性会出现在 <root ...> 上，正则需兼容属性再剥掉
  return b
    .buildObject({ root: node })
    .replace(/^<root(\s[^>]*)?>/, '')
    .replace(/<\/root>$/, '');
}

// 取元素的文本内容（explicitArray:true 下文本在 _）
function textOf(node) {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node;
  if (typeof node === 'object' && typeof node._ === 'string') return node._;
  if (typeof node === 'object') {
    // <running/> 空元素 → 键名本身是 datastore 名，无文本
    return '';
  }
  return '';
}

module.exports = { RpcDispatcher, rpcErrorXml };
