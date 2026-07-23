// 把用户在前端写的 NETCONF 原始 XML 转成 netconf-client 内部期望的"操作对象"。
//
// 背景：netconf-client@2.x 没有公开的"发送原始 XML"接口。
// 公开的 rpc(xpath, values) 走 schema 构建器，发不了 <get-config> 这类标准 RPC；
// 底层 rpcExec(request) / rpcStream(request, stop$) 在 TS 里是 protected，
// 但编译成 JS 后是原型上的普通函数，运行时可调用。
// rpcExec 期望"内层操作对象"（如 { 'get-config': {...} }），库自己再包一层
// 带 message-id 的 <rpc>。所以这里用 xml2js 解析用户 XML，剥掉外层 <rpc>，
// 把内层对象喂给 rpcExec / rpcStream。
//
// xml2js 选项与库内部保持一致（explicitArray:false, trim:true），
// 保证属性落在 $、子元素结构正确，喂回去后库能正确重建 XML。

const xml2js = require('xml2js');

const PARSER_OPTIONS = {
  explicitArray: false,
  trim: true,
};

const parser = new xml2js.Parser(PARSER_OPTIONS);

// NETCONF base namespace (RFC 6241/6242). yang-xml-gen and many devices emit
// <nc:rpc xmlns:nc="..."> with this prefix; the library's sendRequest expects
// an unprefixed operation object (it adds xmlns itself). So we detect this
// prefix on the root and strip it from the whole tree before returning.
const NETCONF_BASE_NS = 'urn:ietf:params:netconf:base:1.0';

/**
 * 找到根元素上的 NETCONF base namespace 前缀（如有）。
 * xml2js 把 <nc:rpc xmlns:nc="urn:ietf:params:netconf:base:1.0"> 解析成
 * { "nc:rpc": { "$": { "xmlns:nc": "urn:ietf:params:netconf:base:1.0" } } }。
 * 本函数从根对象的 $ 属性里查 xmlns:xxx = NETCONF_BASE_NS，返回 "nc"；
 * 无前缀（xmlns 默认命名空间或无声明）时返回空串。
 * @param {object} rootObj 根元素对应的对象（parsed["nc:rpc"] 或 parsed.rpc）
 * @returns {string} 前缀（不含冒号），无则空串
 */
function detectNetconfPrefix(rootObj) {
  const attrs = rootObj && rootObj.$;
  if (!attrs || typeof attrs !== 'object') return '';
  for (const key of Object.keys(attrs)) {
    // xmlns:nc="urn:ietf:params:netconf:base:1.0"
    const m = /^xmlns:(.+)$/.exec(key);
    if (m && attrs[key] === NETCONF_BASE_NS) {
      return m[1];
    }
  }
  return '';
}

/**
 * 递归去掉对象里所有带 `prefix:` 前缀的键，以及 $ 里对应的 xmlns:prefix 声明。
 * 例如 prefix="nc" 时：
 *   { "nc:get-config": { "$": { "xmlns:nc": "..." }, "nc:target": {...} } }
 *   → { "get-config": { "$": {}, "target": {...} } }
 * 原地修改并返回同一对象。非对象（字符串/数组叶子）原样返回。
 * @param {*} node xml2js 解析出的节点
 * @param {string} prefix 要去掉的命名空间前缀
 * @returns {*} 处理后的节点
 */
function stripPrefix(node, prefix) {
  if (!prefix || !node || typeof node !== 'object') return node;

  // 数组：逐项处理（explicitArray:false 下通常不出现，但稳妥起见处理）
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = stripPrefix(node[i], prefix);
    return node;
  }

  const pfx = prefix + ':';
  const renamed = {};
  for (const key of Object.keys(node)) {
    if (key === '$') {
      // 处理属性：去掉 xmlns:prefix 声明，去掉带前缀的属性名
      const newAttrs = {};
      for (const ak of Object.keys(node.$)) {
        if (ak === 'xmlns:' + prefix) continue; // 丢弃命名空间声明
        if (ak.startsWith(pfx)) {
          newAttrs[ak.slice(pfx.length)] = node.$[ak];
        } else {
          newAttrs[ak] = node.$[ak];
        }
      }
      renamed.$ = newAttrs;
    } else if (key.startsWith(pfx)) {
      renamed[key.slice(pfx.length)] = stripPrefix(node[key], prefix);
    } else {
      renamed[key] = stripPrefix(node[key], prefix);
    }
  }
  // 清空原对象再回填，保持引用稳定
  for (const k of Object.keys(node)) delete node[k];
  Object.assign(node, renamed);
  return node;
}

// create-subscription 属于通知 namespace，不属于 base netconf namespace。
// 库的 sendRequest 会给 <rpc> 加 xmlns=base:1.0，但不会给内层操作加 namespace。
// 库自己的 subscription() 方法会显式给 create-subscription 加这个 xmlns；
// 我们走 rpcStream 直接传操作对象，必须自己补上，否则设备会报
// "Node create-subscription not found in the ietf-netconf module"。
const NOTIFICATION_NS = 'urn:ietf:params:xml:ns:netconf:notification:1.0';
const NAMESPACED_OPERATIONS = new Set(['create-subscription']);

/**
 * 解析 NETCONF RPC XML 字符串为操作对象。
 *
 * 输入形如：
 *   <rpc><get-config><source><running/></source></get-config></rpc>
 * 输出：
 *   { 'get-config': { source: { running: '' } } }
 *
 * 剥掉外层 <rpc>（连同其属性），返回内层第一个操作元素对应的对象。
 * 库的 sendRequest 会重新包 <rpc message-id xmlns=...>。
 *
 * @param {string} xmlString
 * @returns {Promise<object>} 内层操作对象，可直接传给 netconf.rpcExec / rpcStream
 * @throws {Error} XML 解析失败、根元素不是 rpc、rpc 内没有操作元素
 */
async function rpcXmlToRequest(xmlString) {
  if (!xmlString || typeof xmlString !== 'string') {
    throw new Error('RPC XML must be a non-empty string');
  }

  let parsed;
  try {
    parsed = await parser.parseStringPromise(xmlString);
  } catch (e) {
    throw new Error(`Invalid XML: ${e.message}`);
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('XML did not parse to an object');
  }

  // 根元素可以是 <rpc> 或带 NETCONF base 前缀的 <nc:rpc>（yang-xml-gen 等
  // 生成器常用 nc 前缀）。先按字面 "rpc" 取；取不到再找任何 "xxx:rpc" 形式
  // 且其 $ 里声明了 NETCONF base namespace 的键。
  let rpc = parsed.rpc;
  let prefix = '';
  if (!rpc || typeof rpc !== 'object') {
    const rootKey = Object.keys(parsed).find((k) => {
      if (k === 'rpc') return false;
      const m = /^(.+):rpc$/.exec(k);
      if (!m) return false;
      const obj = parsed[k];
      return obj && typeof obj === 'object' && detectNetconfPrefix(obj) === m[1];
    });
    if (rootKey) {
      prefix = /^(.+):rpc$/.exec(rootKey)[1];
      rpc = parsed[rootKey];
    }
  }
  if (!rpc || typeof rpc !== 'object') {
    throw new Error("Root element must be <rpc>, got: " + Object.keys(parsed).join(', '));
  }

  // 若根带了 nc: 前缀，递归去掉整棵树的前缀，让库的 sendRequest 拿到无前缀的
  // 操作对象（库自己会补 xmlns）。
  if (prefix) {
    rpc = stripPrefix(rpc, prefix);
  }

  // rpc 下应只有一个操作元素（get-config / get / edit-config / create-subscription / 自定义）
  // rpc 上的属性（如 message-id、xmlns）由库自己补，这里剥掉
  const opKeys = Object.keys(rpc).filter((k) => k !== '$');
  if (opKeys.length === 0) {
    throw new Error('<rpc> contains no operation element');
  }

  // 取第一个操作元素作为 request 对象。
  // 标准 NETCONF 一次 rpc 只有一个操作，多出来的元素多半是误写，给出明确报错。
  if (opKeys.length > 1) {
    throw new Error(`<rpc> must contain exactly one operation element, got ${opKeys.length}: ${opKeys.join(', ')}`);
  }

  const opKey = opKeys[0];
  const opValue = rpc[opKey];

  // 构造 request = { 'op-key': opValue }。
  // opValue 可能是对象（带子元素/属性）或空字符串（如 <lock/> 这种叶子操作）。
  const request = {};
  request[opKey] = opValue;

  // create-subscription 这类操作属于通知 namespace，需要在内层操作上显式声明 xmlns。
  // 用户在前端写的 XML 通常不带 xmlns（base namespace 由库补），所以这里自动补上。
  // 与库内置 subscription() 的行为保持一致，避免设备报 namespace 不匹配。
  if (NAMESPACED_OPERATIONS.has(opKey)) {
    request[opKey] = ensureNotificationNamespace(request[opKey]);
  }

  return request;
}

/**
 * 给操作对象补上通知 namespace（如果还没有的话）。
 * opValue 可能是对象（正常情况）或空字符串（<create-subscription/> 无子元素）。
 * 空/非对象时包一层，保证能挂 $ 属性。返回处理后的对象。
 * @param {*} opValue
 * @returns {object}
 */
function ensureNotificationNamespace(opValue) {
  if (opValue && typeof opValue === 'object') {
    if (!opValue.$) opValue.$ = {};
    if (!opValue.$.xmlns) opValue.$.xmlns = NOTIFICATION_NS;
    return opValue;
  }
  // 例如 <create-subscription/> 解析成 ''，需要升级成对象以挂 xmlns
  return { $: { xmlns: NOTIFICATION_NS } };
}

/**
 * 判断操作对象是否为 create-subscription（用于路由到 rpcStream）。
 * @param {object} request rpcXmlToRequest 的返回值
 * @returns {boolean}
 */
function isCreateSubscription(request) {
  return !!(request && Object.prototype.hasOwnProperty.call(request, 'create-subscription'));
}

module.exports = {
  rpcXmlToRequest,
  isCreateSubscription,
};
