/**
 * YANG-XML-Gen 插件的前端 API 封装
 *
 * 项目各组件目前各自用 axios，没有统一客户端。本文件只为 YANG 生成器
 * 面板集中封装一组调用，避免在组件里散落 URL 拼接与错误提取逻辑。
 *
 * 后端路由见 backend/src/routes/yanggen.js。响应形状：
 *   - 数组型结果（modules/roots）→ { data: [...] }
 *   - 对象型结果（template/build/parse/validate）→ { ...result }
 *   - 失败 → 4xx/5xx，body 含 { error, type, hint? }
 *
 * 统一把后端错误抛成 Error，message 取 error.response?.data?.error
 * || error.message，让调用方只需 try/catch 一处。
 */

import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || '';
const BASE = `${API_URL}/api/yanggen`;

function extractError(err) {
  const body = err.response && err.response.data;
  const message = (body && (body.error || body.message)) || err.message;
  const e = new Error(message);
  if (body && body.type) e.type = body.type;
  if (body && body.hint) e.hint = body.hint;
  if (err.response) e.status = err.response.status;
  return e;
}

// 插件状态（本地探测，不调 worker）。返回 { enabled, ready, python, modelsDir, ... }
export async function getStatus() {
  try {
    const res = await axios.get(`${BASE}/status`);
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 已加载的 YANG 模块名列表
export async function getModules() {
  try {
    const res = await axios.get(`${BASE}/modules`);
    return res.data.data || [];
  } catch (err) {
    throw extractError(err);
  }
}

// 某模块的根节点 [{name, kind}]
export async function getRoots(module) {
  try {
    const res = await axios.get(`${BASE}/roots`, { params: { module } });
    return res.data.data || [];
  } catch (err) {
    throw extractError(err);
  }
}

// 某模块的完整 schema 树：{module, tree, warnings?}
// tree 是递归 dict，每个节点含 name/kind/namespace/module_name/is_config/
// keys/description/type/children。
export async function getSchemaTree(module) {
  try {
    const res = await axios.get(`${BASE}/device-models/schema-tree`, { params: { module } });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 生成骨架模板 JSON：{module, root, data}
export async function buildTemplate({ module, root, includeState }) {
  try {
    const res = await axios.post(`${BASE}/template`, {
      module,
      root,
      include_state: includeState
    });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 生成 NETCONF XML：{xml, warnings?}
export async function buildXml(params) {
  try {
    const res = await axios.post(`${BASE}/build`, params);
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 反向解析：{module?, root?, data} 或 {data} + warnings
// mode: 'reply' | 'fragment'
export async function parseXml({ xml, mode, module, root, dataOnly }) {
  try {
    const res = await axios.post(`${BASE}/parse`, {
      xml,
      mode,
      module,
      root,
      data_only: dataOnly
    });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 内联值校验：{warnings: [...]}
export async function validate({ module, root, data }) {
  try {
    const res = await axios.post(`${BASE}/validate`, { module, root, data });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 根据 XML 文本自动判断解析模式：含 <rpc-reply> 用 reply，否则 fragment
export function inferParseMode(xml) {
  return /<rpc-reply[\s>]/i.test(xml || '') ? 'reply' : 'fragment';
}

// 从设备拉取缺失的 YANG 模型（<get-schema>，RFC 6022）。
// 传当前选中的 connectionId；后端会向该设备发 <get> netconf-state/schemas
// 列清单、逐个 <get-schema> 拉取落盘，最后重载 worker。
// 实时进度经 socket.io 的 'schemaImportProgress' 事件推送（见组件侧监听），
// 这里只返回最终汇总 { fetched, skipped, total, failed, reloaded, message }。
export async function importFromDevice(connectionId) {
  try {
    const res = await axios.post(`${BASE}/import-from-device`, { connectionId });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 用临时凭据拉取 YANG 模型（不要求设备已登记或已连接）。
// 供设备管理「新建 / 编辑」表单的导入按钮：用表单里的凭据建一次性连接，
// 拉完即关。progressKey 由前端生成（唯一），后端把它作为进度事件的
// connectionId 字段，前端 socket 按 key 过滤，多个并发导入互不串扰。
export async function importWithConfig(config, progressKey) {
  try {
    const res = await axios.post(`${BASE}/import-with-config`, { config, progressKey });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// ---- 设备 YANG 模型查看 / 下载 ----------------------------------------
// 文件已落盘到 <MODELS_DIR>/devices/<connectionId>/*.yang，后端直接读磁盘，
// 不回设备拉也不走 Python worker。includeShared=true 时并入根目录的 IETF/IANA 共享库。

// 列出某已连接设备的 YANG 模型文件。
// 返回 { data: [{filename, name, revision, size, source}], imported: bool }
export async function listDeviceModels(connectionId, includeShared) {
  try {
    const res = await axios.get(`${BASE}/device-models`, {
      params: { connectionId, includeShared: includeShared ? 'true' : 'false' },
    });
    return { data: res.data.data || [], imported: !!res.data.imported };
  } catch (err) {
    throw extractError(err);
  }
}

// 读单个 YANG 文件文本（供 Monaco 只读展示）。
// source: 'device' | 'shared'
export async function getDeviceModelFile(connectionId, filename, source) {
  try {
    const res = await axios.get(`${BASE}/device-models/file`, {
      params: { connectionId, filename, source },
      responseType: 'text',
    });
    return res.data;
  } catch (err) {
    throw extractError(err);
  }
}

// 拼 zip 下载 URL（供 <a download> 直接触发，不走 axios）。
export function deviceModelsZipUrl(connectionId, includeShared) {
  const q = new URLSearchParams({ connectionId, includeShared: includeShared ? 'true' : 'false' });
  return `${BASE}/device-models/zip?${q.toString()}`;
}

// 全文搜索某设备模型目录或共享库里的 YANG 文件内容。
// scope: 'device' | 'shared'。返回 { data: [{filename, source, name, revision, line, text}], truncated }
// 命中项的 line 是 1-based 行号，点击后前端 Monaco 跳到该行。
export async function searchDeviceModels(connectionId, scope, q, limit) {
  try {
    const params = { connectionId, scope, q };
    if (limit) params.limit = limit;
    const res = await axios.get(`${BASE}/device-models/search`, { params });
    return { data: res.data.data || [], truncated: !!res.data.truncated };
  } catch (err) {
    throw extractError(err);
  }
}

export default {
  getStatus,
  getModules,
  getRoots,
  getSchemaTree,
  buildTemplate,
  buildXml,
  parseXml,
  validate,
  inferParseMode,
  importFromDevice,
  importWithConfig,
  listDeviceModels,
  getDeviceModelFile,
  deviceModelsZipUrl,
  searchDeviceModels
};
