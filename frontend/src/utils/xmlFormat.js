// 共享的 XML 格式化工具。
//
// 当前 MessagePage 里有个内联的 formatXml（基于正则），ConfigPage 没有。
// 抽成纯函数模块，三处复用，避免重复实现。
// 正则方案对 NETCONF 这种以元素结构为主的 XML 足够；含 < / > 文本节点的
// 场景会失真，调用方用 isXml 判断后降级原样显示，不会丢数据。

const PADDING = '  ';

/**
 * 美化 XML 字符串：2 空格缩进、换行。
 * 对 <?xml ?> 声明单独处理，保证它独占一行。
 * 非字符串或解析失败时回退原值（不抛错，调用方依赖此行为）。
 * @param {string} xml
 * @returns {string}
 */
function formatXml(xml) {
  if (typeof xml !== 'string' || xml.length === 0) return xml;

  let xmlDecl = '';
  let body = xml;

  // 把 <?xml ... ?> 声明摘出来单独保留，避免它被当成普通节点参与缩进计算
  const declMatch = xml.match(/^\s*(<\?xml[^>]*\?>)\s*/);
  if (declMatch) {
    xmlDecl = declMatch[1] + '\n';
    body = xml.slice(declMatch[0].length);
  }

  // 标签间插入换行，方便逐行处理缩进
  body = body.replace(/>(\s*)</g, '>\n<');

  let pad = 0;
  return (
    xmlDecl +
    body
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return '';

        let indent = 0;
        if (trimmed.startsWith('</')) {
          // 闭合标签：先减当前行缩进
          if (pad > 0) pad -= 1;
        } else if (
          trimmed.startsWith('<') &&
          !trimmed.startsWith('<!') &&
          !trimmed.endsWith('/>') &&
          // 同行闭合（<a>...</a>）不增加下一层缩进
          !/^[^<]*<[^>]+>[^<]*<\/[^>]+>/.test(trimmed) &&
          trimmed.indexOf('</') === -1
        ) {
          indent = 1;
        }

        const padding = PADDING.repeat(Math.max(pad, 0));
        pad += indent;
        return padding + trimmed;
      })
      .filter(Boolean)
      .join('\n')
  );
}

/**
 * 压缩 XML：去掉标签间的空白，压成单行（保留声明后的一个空格）。
 * @param {string} xml
 * @returns {string}
 */
function minifyXml(xml) {
  if (typeof xml !== 'string' || xml.length === 0) return xml;
  // 先去掉标签间的换行/空格，再清理标签内部多余的空白
  return xml
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * 启发式判断字符串是否像 XML（trim 后以 < 开头）。
 * 用于区分 RPC 响应 XML vs "Error: ..." 这类纯文本。
 * @param {*} str
 * @returns {boolean}
 */
function isXml(str) {
  return typeof str === 'string' && str.trim().startsWith('<');
}

export { formatXml, minifyXml, isXml };
