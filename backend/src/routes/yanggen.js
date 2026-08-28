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
const router = express.Router();
const client = require('../plugins/yanggen/Client');
const connectionManager = require('../core/ConnectionManager');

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

module.exports = router;
