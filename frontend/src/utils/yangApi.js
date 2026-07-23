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

export default {
  getStatus,
  getModules,
  getRoots,
  buildTemplate,
  buildXml,
  parseXml,
  validate,
  inferParseMode
};
