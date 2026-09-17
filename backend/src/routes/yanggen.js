/**
 * YANG-XML-Gen 插件路由
 *
 * 把前端请求转发给常驻 Python worker（见 plugins/yanggen/Client.js）。
 * 每个业务 handler 先 `await client.start()` 确保 worker 就绪，再
 * `client.call(...)`，把 `{ok, result, error, warnings}` 映射成 HTTP 响应：
 *
 *   - worker 进程级故障（启动失败/崩溃/超时/禁用）→ call() reject
 *     → 503 + 安装提示。
 *   - worker 返回 ok:false 且 error.type 为 RuntimeError（models 缺失）
 *     → 503 + 安装提示。
 *   - KeyError/BuildError/ParseError/MethodError → 400 + 错误消息。
 *   - 其他 ok:false → 500。
 *   - warnings 始终随 200 响应返回，前端非阻断展示。
 *
 * /status 不调 worker，只读 Client 本地状态，用于面板就绪态展示。
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const router = express.Router();
const client = require('../plugins/yanggen/Client');
const connectionManager = require('../core/ConnectionManager');

const MODELS_DIR = client.MODELS_DIR;

// 把 worker 调用结果映射成 HTTP 响应。业务 handler 把方法名与请求体
// 传进来，这里统一处理成功/失败两种分支。
async function dispatch(res, method, params) {
  let resp;
  try {
    resp = await client.call(method, params);
  } catch (e) {
    // 进程级故障：Python 未装、worker 崩溃、请求超时等
    const hint = installHint(e);
    return res.status(503).json({
      error: e.message,
      type: e.type || 'WorkerError',
      hint,
    });
  }

  if (!resp.ok) {
    const t = resp.error && resp.error.type;
    const msg = (resp.error && resp.error.message) || '未知错误';
    if (t === 'RuntimeError') {
      // models 目录缺失等环境问题
      return res.status(503).json({ error: msg, type: t, hint: installHint() });
    }
    if (t === 'KeyError' || t === 'BuildError' || t === 'ParseError' || t === 'MethodError' || t === 'ValueError') {
      return res.status(400).json({ error: msg, type: t });
    }
    return res.status(500).json({ error: msg, type: t || 'Error' });
  }

  // worker 的 result 可能是数组（list_modules/roots）、对象（template/build/parse/validate）
  // 或标量。warnings 是与 result 平级的顶层字段。对象型 result 直接挂 warnings；
  // 数组/标量则包成 {data, warnings} 以免破坏结构。
  const r = resp.result;
  const hasWarns = Array.isArray(resp.warnings) && resp.warnings.length;
  if (r && typeof r === 'object' && !Array.isArray(r)) {
    const body = { ...r };
    if (hasWarns) body.warnings = resp.warnings;
    res.json(body);
  } else {
    const body = { data: r };
    if (hasWarns) body.warnings = resp.warnings;
    res.json(body);
  }
}

function installHint(e) {
  if (e && e.type === 'Disabled') return '插件已通过 YANG_GEN_ENABLED=false 禁用';
  if (e && e.type === 'SpawnError') {
    return '未找到 Python 或未安装 yang-xml-gen。请安装 Python 3，并在 yang-xml-gen 目录运行 pip install -e .';
  }
  return '请确认已安装 Python 3，并在 yang-xml-gen 目录运行 pip install -e .，必要时设置 YANG_GEN_MODELS_DIR';
}

// ---- 路由 ------------------------------------------------------------

// 插件状态（不调 worker）
router.get('/status', (req, res) => {
  res.json(client.status());
});

// 列出已加载的 YANG 模块
router.get('/modules', async (req, res) => {
  await dispatch(res, 'list_modules', {});
});

// 某模块的根节点（container/rpc），按 kind 分组
router.get('/roots', async (req, res) => {
  const module = req.query.module;
  if (!module) {
    return res.status(400).json({ error: 'module 查询参数必填' });
  }
  await dispatch(res, 'roots', { module });
});

// 某模块的完整 schema 树（含递归 children），供前端可视化
// 与 /roots 一样只取 module——worker 是进程级全局 schema 上下文，
// module 名唯一确定 schema，无需 connectionId。
router.get('/device-models/schema-tree', async (req, res) => {
  const module = req.query.module;
  if (!module) {
    return res.status(400).json({ error: 'module 查询参数必填' });
  }
  await dispatch(res, 'schema_tree', { module });
});

// 生成骨架模板 JSON
router.post('/template', async (req, res) => {
  const { module, root, include_state } = req.body || {};
  if (!module) {
    return res.status(400).json({ error: 'module 必填' });
  }
  await dispatch(res, 'template', { module, root, include_state });
});

// 生成 NETCONF XML
router.post('/build', async (req, res) => {
  const { module, root, data, wrap, operation, target, message_id, filter, filter_select, with_defaults } = req.body || {};
  if (!module || !wrap) {
    return res.status(400).json({ error: 'module 和 wrap 必填' });
  }
  await dispatch(res, 'build', {
    module, root, data, wrap, operation, target, message_id,
    filter, filter_select, with_defaults,
  });
});

// 反向解析：rpc-reply 或 fragment → JSON
router.post('/parse', async (req, res) => {
  const { xml, mode, module, root, data_only } = req.body || {};
  if (!xml) {
    return res.status(400).json({ error: 'xml 必填' });
  }
  if (mode === 'reply') {
    await dispatch(res, 'parse_reply', { xml, data_only });
  } else if (mode === 'fragment') {
    await dispatch(res, 'parse_fragment', { xml, module, root, data_only });
  } else {
    res.status(400).json({ error: 'mode 必须为 reply 或 fragment' });
  }
});

// 内联值校验：返回 warnings，不返回 XML
router.post('/validate', async (req, res) => {
  const { module, root, data } = req.body || {};
  if (!module) {
    return res.status(400).json({ error: 'module 必填' });
  }
  await dispatch(res, 'validate', { module, root, data });
});

// 从设备拉取缺失的 YANG 模型（<get-schema>，RFC 6022）
//
// 不走 worker（dispatch），而是调 ConnectionManager.fetchSchemasFromDevice：
// 向设备发 ietf-netconf-monitoring 的 <get> netconf-state/schemas 列清单，
// 与本地 models 目录比对后逐个 <get-schema> 拉取并落盘，最后 stop worker
// 让下次 call 懒重启重读磁盘。进度经 socket.io 的 schemaImportProgress 实时推前端。
//
// 前端在导入面板点「从设备导入」，传当前选中的 connectionId。响应返回汇总
// （fetched/skipped/total/failed/reloaded），但实时进度主要靠 socket 推送。
router.post('/import-from-device', async (req, res) => {
  const { connectionId } = req.body || {};
  if (!connectionId) {
    return res.status(400).json({ error: 'connectionId 必填' });
  }
  try {
    const result = await connectionManager.fetchSchemasFromDevice(connectionId);
    res.json(result);
  } catch (error) {
    // 设备未连接 / 不支持 ietf-netconf-monitoring / models 目录不可写等
    res.status(500).json({ error: error.message });
  }
});

// 用临时凭据导入 YANG 模型（不要求设备已在设备管理里登记或已连接）。
// 供「新建设备 / 编辑设备」表单里的导入按钮：还没建立持久连接时，用表单里
// 填的凭据建一次性 NETCONF 连接，拉完模型即关闭，不留下无主连接。
// body: { config: {host, port, username, password}, progressKey }
// 进度经现有 importProgressEmitter 推 schemaImportProgress，payload 的
// connectionId 字段用前端传的 progressKey，让前端按 key 过滤。
router.post('/import-with-config', async (req, res) => {
  const { config, progressKey } = req.body || {};
  if (!config) {
    return res.status(400).json({ error: 'config 必填' });
  }
  try {
    const result = await connectionManager.fetchSchemasWithConfig(config, progressKey);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ---- 设备 YANG 模型查看 / 下载 ----------------------------------------
//
// 从设备 <get-schema> 拉到的 YANG 文件已落盘到
// <MODELS_DIR>/devices/<deviceId>/*.yang（见 ConnectionManager._fetchSchemasWithClient）。
// 这里直接读磁盘做列表 / 单文件查看 / 打包 zip，不回设备拉，也不走 Python worker。
// 「包含共享标准库」开关 = 同时纳入 <MODELS_DIR>/*.yang（IETF/IANA）。

// 解析 module@rev.yang 文件名 → { name, revision }
function parseYangFilename(filename) {
  const base = filename.endsWith('.yang') ? filename.slice(0, -5) : filename;
  const at = base.lastIndexOf('@');
  if (at > 0) {
    return { name: base.slice(0, at), revision: base.slice(at + 1) };
  }
  return { name: base, revision: '' };
}

// 列某目录下 *.yang，返回 { filename, name, revision, size, source }
function scanYangDir(dir, source) {
  if (!fs.existsSync(dir)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!e.name.endsWith('.yang')) continue;
    const { name, revision } = parseYangFilename(e.name);
    let size = 0;
    try {
      size = fs.statSync(path.join(dir, e.name)).size;
    } catch { /* ignore */ }
    out.push({ filename: e.name, name, revision, size, source });
  }
  return out;
}

// 路径穿越校验：确保 resolved 在 base 目录之内
function ensureWithin(base, sub) {
  const resolved = path.resolve(base, sub);
  const normalizedBase = path.resolve(base);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return resolved;
}

// 列出某已连接设备的 YANG 模型文件
//   ?connectionId=<id>&includeShared=true|false
// 设备目录不存在 → { data: [], imported: false }，前端据此显示「未导入」空态。
router.get('/device-models', (req, res) => {
  const { connectionId } = req.query;
  const includeShared = String(req.query.includeShared) === 'true';
  if (!connectionId) {
    return res.status(400).json({ error: 'connectionId 必填' });
  }
  // deviceId 来自用户登记的设备 id，但这里只当目录名用；做穿越校验
  const deviceDir = ensureWithin(MODELS_DIR, path.join('devices', connectionId));
  if (!deviceDir) {
    return res.status(400).json({ error: '非法 connectionId' });
  }
  const deviceFiles = scanYangDir(deviceDir, 'device');
  const imported = deviceFiles.length > 0 || fs.existsSync(deviceDir);
  let data = deviceFiles;
  if (includeShared) {
    const sharedFiles = scanYangDir(MODELS_DIR, 'shared');
    // 同名优先 device 来源（已在前）；shared 仅补充 device 没有的
    const seen = new Set(deviceFiles.map((f) => f.name));
    for (const f of sharedFiles) {
      if (!seen.has(f.name)) data.push(f);
    }
  }
  res.json({ data, imported });
});

// 读单个 YANG 文件文本（前端 Monaco 只读展示）
//   ?connectionId=<id>&filename=<name>&source=device|shared
router.get('/device-models/file', (req, res) => {
  const { connectionId, filename, source } = req.query;
  if (!connectionId || !filename) {
    return res.status(400).json({ error: 'connectionId 和 filename 必填' });
  }
  if (/\.\.|[\/\\]/.test(filename)) {
    return res.status(400).json({ error: '非法 filename' });
  }
  let dir;
  if (source === 'shared') {
    dir = MODELS_DIR;
  } else {
    dir = ensureWithin(MODELS_DIR, path.join('devices', connectionId));
    if (!dir) return res.status(400).json({ error: '非法 connectionId' });
  }
  const filePath = ensureWithin(dir, filename);
  if (!filePath || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: '文件不存在' });
  }
  res.set('Content-Type', 'text/plain; charset=utf-8');
  fs.createReadStream(filePath).pipe(res);
});

// 在某设备模型目录或共享库里全文检索关键词。
//   ?connectionId=<id>&scope=device|shared&q=<keyword>&limit=200
// scope=device → <MODELS_DIR>/devices/<connectionId>/*.yang
// scope=shared → <MODELS_DIR>/*.yang（排除 devices/ 子目录，避免混入设备 overlay）
// 逐文件按行扫，大小写不敏感子串匹配，返回每个命中行 {filename, source, name, revision, line, text}。
// 单文件命中与总命中都封顶，避免巨型文件刷屏。
router.get('/device-models/search', (req, res) => {
  const { connectionId, scope, q } = req.query;
  const limit = Math.min(parseInt(req.query.limit, 10) || 200, 1000);
  if (!connectionId) {
    return res.status(400).json({ error: 'connectionId 必填' });
  }
  if (scope !== 'device' && scope !== 'shared') {
    return res.status(400).json({ error: 'scope 必须为 device 或 shared' });
  }
  const keyword = typeof q === 'string' ? q.trim() : '';
  if (!keyword) {
    return res.json({ data: [], truncated: false });
  }
  if (keyword.length > 200) {
    return res.status(400).json({ error: '关键词过长（上限 200 字符）' });
  }

  // 选定搜索目录
  let dir;
  if (scope === 'shared') {
    dir = MODELS_DIR;
  } else {
    dir = ensureWithin(MODELS_DIR, path.join('devices', connectionId));
    if (!dir) return res.status(400).json({ error: '非法 connectionId' });
  }
  if (!fs.existsSync(dir)) {
    return res.json({ data: [], truncated: false });
  }

  // 列出要搜的 .yang 文件
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return res.json({ data: [], truncated: false });
  }
  const files = entries.filter((e) => e.isFile() && e.name.endsWith('.yang')).map((e) => e.name);
  if (scope === 'shared') {
    // 共享库目录里若混入了 devices/ 子目录里的文件名（不会，因为只列 isFile），
    // 这里无需额外排除；readdirSync withFileTypes 已只取文件。
  }

  const lower = keyword.toLowerCase();
  const PER_FILE_CAP = 200; // 单文件最多收集 200 个命中行
  const results = [];
  let truncated = false;

  outer:
  for (const filename of files) {
    const filePath = ensureWithin(dir, filename);
    if (!filePath) continue;
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }
    const { name, revision } = parseYangFilename(filename);
    const lines = text.split('\n');
    let fileHits = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(lower)) {
        results.push({
          filename,
          source: scope === 'device' ? 'device' : 'shared',
          name,
          revision,
          line: i + 1,
          text: lines[i],
        });
        fileHits += 1;
        if (results.length >= limit) {
          truncated = true;
          break outer;
        }
        if (fileHits >= PER_FILE_CAP) break; // 单文件封顶，跳到下一个文件
      }
    }
  }

  res.json({ data: results, truncated });
});

// 打包某设备 YANG 模型为 zip 下载
//   ?connectionId=<id>&includeShared=true|false
router.get('/device-models/zip', async (req, res) => {
  const { connectionId } = req.query;
  const includeShared = String(req.query.includeShared) === 'true';
  if (!connectionId) {
    return res.status(400).json({ error: 'connectionId 必填' });
  }
  const deviceDir = ensureWithin(MODELS_DIR, path.join('devices', connectionId));
  if (!deviceDir) {
    return res.status(400).json({ error: '非法 connectionId' });
  }
  const hasDevice = fs.existsSync(deviceDir) && fs.readdirSync(deviceDir).some((n) => n.endsWith('.yang'));
  const sharedDir = MODELS_DIR;
  const hasShared = includeShared && fs.existsSync(sharedDir) &&
    fs.readdirSync(sharedDir, { withFileTypes: true }).some((e) => e.isFile() && e.name.endsWith('.yang'));
  if (!hasDevice && !hasShared) {
    return res.status(404).json({ error: '无可打包的 YANG 文件，请先从设备导入' });
  }
  let archiver;
  try {
    archiver = require('archiver');
  } catch {
    return res.status(500).json({ error: 'archiver 依赖未安装，后端无法打包 zip' });
  }
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="yang-models-${connectionId}.zip"`);
  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err) => {
    if (!res.headersSent) res.status(500).json({ error: err.message });
  });
  archive.pipe(res);
  if (hasDevice) {
    archive.directory(deviceDir, connectionId);
  }
  if (hasShared) {
    // 共享库放进 shared/ 子目录，且排除 devices/ 子目录避免把所有设备都打进去
    archive.directory(sharedDir, 'shared', (entry) => {
      if (entry.type === 'directory' && entry.name === 'devices') return false;
      return entry;
    });
  }
  archive.finalize();
});

module.exports = router;
