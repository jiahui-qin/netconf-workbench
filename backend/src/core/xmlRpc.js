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

  const rpc = parsed.rpc;
  if (!rpc || typeof rpc !== 'object') {
    throw new Error("Root element must be <rpc>, got: " + Object.keys(parsed).join(', '));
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
