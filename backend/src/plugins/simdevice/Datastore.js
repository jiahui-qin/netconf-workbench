// 虚拟设备的内存数据存储。
//
// 设计目标：教学演示的最小可用子集，不做完整 YANG 校验。
//   - running / startup 两棵配置树（candidate 不宣称，简化）
//   - <get> 返回 running + 状态数据（device-info、oper-status 由模拟器维护）
//   - subtree filter 引擎：RFC 6241 6.2.2 的"选择节点 + 内容匹配节点"简化实现
//   - merge / replace / create / delete / remove 子树操作
//
// 数据表示：与 xml2js 解析结构一致的普通 JS 对象
//   { interfaces: { interface: [ { name:'eth0', enabled:'true', ... }, ... ] },
//     system: { hostname: 'demo-router', ... } }
// 叶子值是字符串，list 的多个实例放在数组里。用 xml2js 的 Builder 重建 XML。
//
// 注意：xml2js explicitArray:false 模式下，单元素 list 也可能是对象而非数组。
// 本类内部统一把 list 键规整成数组（normalize），builder 输出不受影响。

const xml2js = require('xml2js');

const PARSER_OPTIONS = { explicitArray: true, trim: true, mergeAttrs: false };
const parser = new xml2js.Parser(PARSER_OPTIONS);
const builder = new xml2js.Builder({ headless: true, renderOpts: { pretty: false } });

// 数据树根节点名（<data> 内容的直接子容器们）
class Datastore {
  constructor() {
    this.running = null;
    this.startup = null;
    this.lockOwner = null; // lock/unlock：session-id 字符串或 null
  }

  // ---- 初始化 / 重置 ------------------------------------------------------

  // 出厂配置：预置 3 个接口 + system 配置。startup 是 running 的初始快照，
  // <copy-config> 可在两者之间互拷，<delete-config> startup 相当于"恢复出厂"。
  reset(bootTime = Date.now()) {
    this.running = {
      'demo-device': {
        $: { xmlns: 'urn:demo:device' },
        interfaces: {
          interface: [
            { name: 'eth0', enabled: 'true', mtu: '1500', description: 'Uplink to core', address: '192.168.1.1', 'oper-status': 'up' },
            { name: 'eth1', enabled: 'false', mtu: '1500', description: 'Spare port', address: '192.168.2.1', 'oper-status': 'down' },
            { name: 'lo', enabled: 'true', mtu: '65536', description: 'Loopback', address: '127.0.0.1', 'oper-status': 'up' },
          ],
        },
        system: {
          hostname: 'demo-router',
          timezone: 'UTC',
          'ntp-server': ['192.168.1.100'],
        },
      },
    };
    this.startup = structuredClone(this.running);
    this.bootTime = bootTime;
    this.lockOwner = null;
  }

  // ---- 状态数据（<get> 专有，不参与 get-config）---------------------------

  // device-info 是只读状态容器：设备名/序列号/固件随 uptime 动态生成。
  buildStateData() {
    const uptimeSec = Math.floor((Date.now() - this.bootTime) / 1000);
    return {
      $: { xmlns: 'urn:demo:device' },
      'device-info': {
        'model-name': 'Demo-1000',
        'serial-number': 'DEMO00000001',
        'firmware-version': '1.0.0-demo',
        'uptime-seconds': String(uptimeSec),
      },
    };
  }

  // <get> = running 配置 + 状态数据
  getTree() {
    const running = structuredClone(this.running || {});
    if (!running['demo-device']) running['demo-device'] = { $: { xmlns: 'urn:demo:device' } };
    // device-info 放最前面，接口/系统配置跟在后面
    const dd = running['demo-device'];
    const merged = { ...dd };
    merged['device-info'] = this.buildStateData()['device-info'];
    running['demo-device'] = merged;
    return running;
  }

  getConfigTree(source) {
    if (source === 'startup') return this.startup;
    return this.running; // running（candidate 未宣称）
  }

  // ---- subtree filter（RFC 6241 6.2.2 简化实现）---------------------------
  //
  // 语义（够教学用）：
  //   - 空过滤 → 整棵树
  //   - 某层出现选择节点（子元素）→ 该层只保留过滤里点名的子元素
  //   - 无子元素的选择节点 → 整个节点原样保留
  //   - 内容匹配节点：叶子带文本（如 <name>eth0</name>）→ 该叶子值必须相等；
  //     内容匹配节点一旦命中，整棵子树原样保留（RFC 6241 6.2.2 示例）
  //
  // 输入 filter 是 xml2js 解析后的对象（explicitArray:true，来自原始 XML），
  // 输出是与数据树同构的子集对象。

  static applySubtreeFilter(tree, filter) {
    if (!filter || Object.keys(filter).length === 0) return tree;
    return Datastore._filterNode(tree, filter);
  }

  // 数据树叶子节点的文本（兼容纯字符串与 xml2js 的 { _: 'text' } 对象）
  static _nodeText(node) {
    if (node === undefined || node === null) return '';
    if (typeof node === 'string') return node.trim();
    if (typeof node === 'number' || typeof node === 'boolean') return String(node);
    if (typeof node === 'object' && typeof node._ === 'string') return node._.trim();
    return '';
  }

  // 过滤节点里的单个元素是否叶子文本值（内容匹配值，如 ['eth0'] 里的 'eth0'）
  static _isLeafFilterValue(v) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return true;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const childKeys = Object.keys(v).filter((k) => k !== '$' && k !== '_');
      return childKeys.length === 0 && typeof v._ === 'string';
    }
    return false;
  }

  // 叶子内容匹配：node 的文本（或 leaf-list 数组里任一值）与过滤值相等
  static _matchLeafValue(node, filterValue) {
    const fText = Datastore._nodeText(filterValue);
    if (Array.isArray(node)) {
      return node.some((n) => Datastore._nodeText(n) === fText);
    }
    return Datastore._nodeText(node) === fText;
  }

  // node: 数据树当前层；filterNode: 过滤树单个元素（已按同名元素展开）
  static _filterNode(node, filterNode) {
    if (node === undefined || node === null) return undefined;

    // 1) 叶子文本过滤值：内容匹配。空字符串（<name/>）→ 选择节点，保留整棵。
    if (typeof filterNode !== 'object' || filterNode === null) {
      const fText = Datastore._nodeText(filterNode);
      if (fText === '') return node;
      return Datastore._matchLeafValue(node, fText) ? node : undefined;
    }

    const filterKeys = Object.keys(filterNode).filter((k) => k !== '$' && k !== '_');

    // 2) 无子元素的过滤节点：带文本则是内容匹配叶子，否则是选择节点。
    if (filterKeys.length === 0) {
      if (typeof filterNode._ === 'string' && filterNode._.trim() !== '') {
        return Datastore._matchLeafValue(node, filterNode._) ? node : undefined;
      }
      return node;
    }

    if (typeof node !== 'object' || Array.isArray(node)) return undefined;

    // 3) 直接子元素里带叶子文本 → 本节点是内容匹配节点：全部内容匹配通过后
    //    整棵子树原样保留（例如 <interface><name>eth0</name></interface> 命中
    //    后返回 eth0 的 enabled/mtu 等全部字段）。
    const contentMatchKeys = [];
    for (const key of filterKeys) {
      const raw = filterNode[key];
      const items = Array.isArray(raw) ? raw : [raw];
      if (items.length > 0 && items.every((it) => Datastore._isLeafFilterValue(it) && Datastore._nodeText(it) !== '')) {
        contentMatchKeys.push(key);
      }
    }
    if (contentMatchKeys.length > 0) {
      for (const key of contentMatchKeys) {
        const raw = filterNode[key];
        const items = Array.isArray(raw) ? raw : [raw];
        const nodeVal = node[key];
        if (nodeVal === undefined) return undefined;
        for (const fItem of items) {
          if (!Datastore._matchLeafValue(nodeVal, fItem)) return undefined;
        }
      }
      return node;
    }

    // 4) 纯选择节点（子元素都是空元素/容器过滤）：按过滤里点名的子元素裁剪。
    const result = {};
    if (node.$) result.$ = node.$; // 保留属性（xmlns 等）

    for (const key of filterKeys) {
      const filterVal = filterNode[key];
      const nodeVal = node[key];
      if (nodeVal === undefined) continue; // 数据树没有这个子节点：不输出

      // normalize：数据树的 list 单实例可能是对象，过滤树值可能是数组或单值
      const nodeItems = Array.isArray(nodeVal) ? nodeVal : [nodeVal];
      const filterItems = Array.isArray(filterVal) ? filterVal : [filterVal];

      const matched = [];
      for (const fItem of filterItems) {
        for (const nItem of nodeItems) {
          const r = Datastore._filterNode(nItem, fItem);
          if (r !== undefined && !matched.includes(r)) matched.push(r);
        }
      }
      if (matched.length === 0) continue;
      // 数据树原样是数组就保持数组，否则保持对象（builder 输出等价）
      result[key] = Array.isArray(nodeVal) ? matched : matched[0];
    }

    if (Object.keys(result).length === (result.$ ? 1 : 0)) return undefined;
    return result;
  }

  // ---- edit-config 合并引擎 ----------------------------------------------

  // 深拷贝一棵 xml2js 风格的树
  static cloneTree(tree) {
    return structuredClone(tree);
  }

  // 把 edit-config 的 <config> 子树合并进 target 树。
  // editTree 来自 xml2js（explicitArray:true）；target 是数据树。
  // 操作语义（RFC 6241 7.2）：
  //   - 默认操作 merge：递归下钻，叶子覆盖，容器/list 合并
  //   - list 实例按 key（这里用第一个叶子字段，如 name）匹配
  //   - operation 属性（$['operation']）处理 create/delete/replace/remove
  static mergeEdit(target, editTree) {
    const errors = [];
    // edit-config 的 <config> 顶层就是数据根（demo-device 容器）
    Datastore._mergeNode(target, editTree, [], errors);
    return errors;
  }

  // 递归合并。path 是当前的元素路径（用于报错信息），errors 收集 rpc-error 信息。
  // 返回 undefined；错误通过 errors 数组上抛（调用方决定整体失败还是继续）。
  static _mergeNode(target, source, path, errors) {
    for (const key of Object.keys(source)) {
      if (key === '$') continue;
      const items = Array.isArray(source[key]) ? source[key] : [source[key]];
      for (const item of items) {
        Datastore._mergeItem(target, key, item, path.concat(key), errors);
      }
    }
  }

  static _mergeItem(target, key, item, path, errors) {
    const operation = (item && item.$ && (item.$['operation'] || item.$['nc:operation'])) || 'merge';
    const existing = target[key];

    // list 实例（existing 是数组、item 是单个实例对象）：按 key 叶子定位具体实例。
    // 不能把整个 list 数组当成"该 key 已存在/不存在"：create 判断实例是否重复，
    // delete/remove 只删匹配实例，replace/merge 只作用于匹配实例。
    if (Array.isArray(existing) && item && typeof item === 'object') {
      const keyLeaf = Datastore._firstStringLeaf(item);
      const idx = keyLeaf
        ? existing.findIndex((e) => e && typeof e === 'object' && Datastore._matchLeafValue(e[keyLeaf.k], keyLeaf.v))
        : -1;
      const stripItem = () => Datastore._stripOperationAttrs(Datastore.cloneTree(item));
      if (operation === 'create') {
        if (idx >= 0) {
          errors.push(Datastore.rpcError('data-exists', path.join('/')));
          return;
        }
        existing.push(stripItem());
        return;
      }
      if (operation === 'delete') {
        if (idx < 0) {
          errors.push(Datastore.rpcError('data-missing', path.join('/')));
          return;
        }
        existing.splice(idx, 1);
        return;
      }
      if (operation === 'remove') {
        if (idx >= 0) existing.splice(idx, 1);
        return;
      }
      if (operation === 'replace') {
        if (idx >= 0) existing[idx] = stripItem();
        else existing.push(stripItem());
        return;
      }
      // merge
      if (idx >= 0) {
        Datastore._mergeNode(existing[idx], item, path, errors);
      } else {
        existing.push(stripItem());
      }
      return;
    }

    // 叶子（字符串）或空元素
    if (typeof item === 'string' || item === undefined || item === null) {
      if (operation === 'delete' || operation === 'remove') {
        if (operation === 'delete' && existing === undefined) {
          errors.push(Datastore.rpcError('data-missing', path.join('/')));
          return;
        }
        delete target[key];
        return;
      }
      if (operation === 'create' && existing !== undefined) {
        errors.push(Datastore.rpcError('data-exists', path.join('/')));
        return;
      }
      target[key] = item;
      return;
    }

    // 元素节点（对象）
    const isLeafNode = Object.keys(item).every((k) => k === '$' || typeof item[k] === 'string');
    const hasText = typeof item._ === 'string' || typeof item === 'string';

    if (operation === 'delete' || operation === 'remove') {
      if (operation === 'delete' && existing === undefined) {
        errors.push(Datastore.rpcError('data-missing', path.join('/')));
        return;
      }
      delete target[key];
      return;
    }

    if (operation === 'create') {
      if (existing !== undefined) {
        errors.push(Datastore.rpcError('data-exists', path.join('/')));
        return;
      }
      target[key] = Datastore._stripOperationAttrs(item);
      return;
    }

    if (operation === 'replace') {
      target[key] = Datastore._stripOperationAttrs(Datastore.cloneTree(item));
      return;
    }

    // merge：
    //   - 叶子节点带文本 → 直接覆盖（保留其他属性）
    if (isLeafNode && hasText !== false && Object.keys(item).some((k) => k !== '$')) {
      target[key] = typeof item === 'string' ? item : Datastore._stripOperationAttrs(item);
      if (typeof item === 'object' && item.$ && target[key]) {
        target[key].$ = { ...(target[key].$ || {}), ...item.$ };
        delete target[key].$.operation;
      }
      return;
    }

    //   - 不存在 → 深拷贝整棵进去
    if (existing === undefined) {
      target[key] = Datastore._stripOperationAttrs(Datastore.cloneTree(item));
      return;
    }

    //   - 存在且是对象 → 递归合并
    if (typeof existing === 'object' && typeof item === 'object' && !Array.isArray(item)) {
      // list：数组里按 key 叶子匹配实例
      if (Array.isArray(existing)) {
        const keyLeaf = Datastore._firstStringLeaf(item);
        const idx = keyLeaf
          ? existing.findIndex((e) => typeof e === 'object' && e[keyLeaf.k] === keyLeaf.v)
          : -1;
        if (idx >= 0) {
          Datastore._mergeNode(existing[idx], item, path, errors);
        } else {
          existing.push(Datastore._stripOperationAttrs(Datastore.cloneTree(item)));
        }
        return;
      }
      Datastore._mergeNode(existing, item, path, errors);
      return;
    }

    // 其他情况（类型不匹配等）：覆盖
    target[key] = Datastore._stripOperationAttrs(Datastore.cloneTree(item));
  }

  // 找对象里第一个字符串叶子（作为 list 的 key 匹配依据）
  static _firstStringLeaf(obj) {
    if (!obj || typeof obj !== 'object') return null;
    for (const k of Object.keys(obj)) {
      if (k === '$' || k === '_') continue;
      const v = obj[k];
      if (typeof v === 'string') return { k, v };
      if (Array.isArray(v) && v.length && typeof v[0] === 'string') return { k, v: v[0] };
    }
    return null;
  }

  // 去掉 $ 里所有带前缀的属性和 operation 属性（合并后 operation 不该留在数据树里）
  static _stripOperationAttrs(node) {
    if (typeof node !== 'object' || node === null) return node;
    const out = Array.isArray(node) ? [] : {};
    for (const k of Object.keys(node)) {
      if (k === '$') {
        const attrs = {};
        for (const ak of Object.keys(node.$)) {
          if (ak === 'operation' || ak.includes(':')) continue;
          attrs[ak] = node.$[ak];
        }
        if (Object.keys(attrs).length) out.$ = attrs;
        continue;
      }
      out[k] = node[k];
    }
    return out;
  }

  static rpcError(tag, path) {
    return { tag, path };
  }

  // ---- XML 序列化 ----------------------------------------------------------

  // 把数据树（顶层容器 map）序列化成 <data> 内部 XML 字符串（无外层 <data>）。
  // xml2js Builder 需要单根：包一个临时根再剥掉。
  static treeToXml(tree) {
    if (!tree || Object.keys(tree).length === 0) return '';
    const xml = builder.buildObject({ data: tree });
    // builder 产出 <data>...</data>，剥掉首尾标签
    return xml.replace(/^<data>/, '').replace(/<\/data>$/, '');
  }

  // 把原始 XML 片段解析成 explicitArray:true 的树（用于 edit-config 的 config 子树）
  static async xmlToTree(xmlString) {
    const parsed = await parser.parseStringPromise(xmlString);
    return parsed;
  }
}

module.exports = Datastore;
