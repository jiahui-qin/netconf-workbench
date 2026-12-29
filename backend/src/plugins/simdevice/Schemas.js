// 内置 YANG schema 清单与文件内容管理（RFC 6022 的 <get-schema> 服务端）。
//
// models/ 目录下的 .yang 文件在插件启动时读入内存：
//   - 清单用于 <get> netconf-state/schemas 和 server hello 能力列表
//   - 文本用于 <get-schema> 响应
// 另外把 ietf-netconf-monitoring 自身也列进清单（真实设备都这么做），
// 让"从设备导入模型"能把它也拉走。

const fs = require('fs');
const path = require('path');

const MODELS_DIR = path.join(__dirname, 'models');

// 从 .yang 文件文本里抽取 module 名 / revision / namespace（轻量正则，够演示用）
function parseYangMeta(text) {
  const nameMatch = /^\s*module\s+([\w-]+)/m.exec(text);
  const nsMatch = /namespace\s+"([^"]+)"/.exec(text);
  const revMatch = /revision\s+([\d-]+)/.exec(text);
  return {
    identifier: nameMatch ? nameMatch[1] : null,
    namespace: nsMatch ? nsMatch[1] : null,
    version: revMatch ? revMatch[1] : '',
  };
}

class Schemas {
  constructor() {
    // identifier -> { identifier, version, namespace, text }
    this.entries = new Map();
  }

  // 读 models/ 目录装载全部内置模型
  load() {
    this.entries.clear();
    const files = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.yang'));
    for (const f of files) {
      const text = fs.readFileSync(path.join(MODELS_DIR, f), 'utf8');
      const meta = parseYangMeta(text);
      if (!meta.identifier) {
        console.warn(`[simdevice] cannot parse module name from ${f}, skipped`);
        continue;
      }
      this.entries.set(meta.identifier, { ...meta, text });
    }
    console.log(`[simdevice] loaded ${this.entries.size} built-in YANG schema(s)`);
  }

  // server hello 能力列表：base:1.0 / base:1.1 + 各模块的 URN。
  // 注意 XML 转义：查询串里的 & 必须写成 &amp;（RFC 6241 能力 URN 带查询参数）。
  capabilityList() {
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const caps = [
      'urn:ietf:params:netconf:base:1.0',
      'urn:ietf:params:netconf:base:1.1',
    ];
    for (const e of this.entries.values()) {
      // 能力 URN 形如 urn:ietf:params:xml:ns:yang:xxx?module=xxx&revision=...
      const q = e.version ? `?module=${e.identifier}&revision=${e.version}` : `?module=${e.identifier}`;
      caps.push(esc(`${e.namespace}${q}`));
    }
    return caps;
  }

  // netconf-state/schemas 清单（xml2js explicitArray:true 风格）
  schemaListTree() {
    const list = [];
    for (const e of this.entries.values()) {
      list.push({
        identifier: [e.identifier],
        version: [e.version],
        format: ['yang'],
        namespace: [e.namespace || ''],
        location: ['NETCONF'],
      });
    }
    return {
      'netconf-state': {
        $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
        schemas: { schema: list },
      },
    };
  }

  // <get-schema> 取 YANG 文本；找不到返回 null
  getSchemaText(identifier, version) {
    const e = this.entries.get(identifier);
    if (!e) return null;
    if (version && e.version && version !== e.version) return null;
    return e.text;
  }
}

// 模块级单例（模型文件随包发布，进程内只读一份）
module.exports = { Schemas, schemas: new Schemas() };
