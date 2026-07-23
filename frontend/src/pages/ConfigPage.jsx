import React, { useState, useEffect } from 'react';
import Editor from '@monaco-editor/react';
import axios from 'axios';
import { formatXml } from '../utils/xmlFormat';
import { useTheme } from '../context/ThemeContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import * as yangApi from '../utils/yangApi';

const API_URL = import.meta.env.VITE_API_URL || '';

// 构建 get-config RPC。
// subtreeFilter 非空时拼成 <filter type="subtree">{filter}</filter>，
// 空则不带 filter（取完整 running 配置）。
// 注意：早期版本硬编码 <configuration/> 子树过滤，在 openconfig 设备上会报
// "Subtree filter node without a namespace does not match any YANG nodes"，
// 故默认改为无 filter，用户可按需填入模块化命名空间下的元素（如 <interfaces/>）。
function buildGetConfigRpc(subtreeFilter) {
  const trimmed = (subtreeFilter || '').trim();
  if (!trimmed) {
    return '<rpc><get-config><source><running/></source></get-config></rpc>';
  }
  return `<rpc><get-config><source><running/></source><filter type="subtree">${trimmed}</filter></get-config></rpc>`;
}

// 最小校验 subtree filter：非空时必须像单个 XML 元素（<.../> 或 <...>...</...>）。
// 不做严格 XML 解析，避免阻塞用户；后端/设备会给出真正的校验反馈。
function isValidSubtreeFilter(filter) {
  const trimmed = (filter || '').trim();
  if (!trimmed) return true; // 空合法
  // 简单判定：以 < 开头，且以 /> 或 ></...> 收尾
  if (!trimmed.startsWith('<')) return false;
  if (trimmed.endsWith('/>')) return true;
  if (trimmed.endsWith('>')) return true;
  return false;
}

// 从 <rpc-reply><data>...</data></rpc-reply> 中提取 data 内部的配置内容。
// 用 DOMParser 解析（浏览器原生，比正则可靠），保留命名空间（openconfig 等模块化命名空间有意义）。
// 解析失败或无 data 节点时回退到 formatXml 原文，保证健壮。
function extractConfigContent(xml) {
  if (!xml || typeof xml !== 'string') return xml || '';
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    // 解析错误检测
    if (doc.getElementsByTagName('parsererror').length > 0) {
      return formatXml(xml);
    }
    // rpc-reply 可能在默认命名空间下，getElementsByTagName 仍能按 localName 命中
    const rpcReply = doc.getElementsByTagName('rpc-reply')[0];
    if (!rpcReply) return formatXml(xml);
    const data = rpcReply.getElementsByTagName('data')[0];
    if (!data) {
      // 无 data（如 rpc-error），返回整个 rpc-reply 序列化内容
      return formatXml(new XMLSerializer().serializeToString(rpcReply));
    }
    // 取 data 内部所有子节点序列化（保留命名空间声明）
    const inner = Array.from(data.childNodes)
      .map((node) => new XMLSerializer().serializeToString(node))
      .join('\n');
    return inner ? formatXml(inner) : '<!-- empty configuration -->';
  } catch (e) {
    return formatXml(xml);
  }
}

// 检测 rpc-reply 是否包含 rpc-error（设备端错误）
function hasRpcError(xml) {
  if (!xml || typeof xml !== 'string') return false;
  return xml.includes('<rpc-error');
}

const ConfigPage = ({ selectedDeviceId }) => {
  const { theme } = useTheme();
  const [config, setConfig] = useState('');
  const [loading, setLoading] = useState(false);
  const [subtreeFilter, setSubtreeFilter] = useState(''); // 用户填的 subtree filter，空则取完整 running
  const [error, setError] = useState('');                 // 设备端错误（rpc-error 或请求异常）
  const [parsedJson, setParsedJson] = useState('');       // 反向解析结果（JSON 文本）
  const [parseError, setParseError] = useState('');       // 反向解析错误
  const [isParsing, setIsParsing] = useState(false);

  const fetchConfig = async () => {
    if (!selectedDeviceId) {
      return;
    }
    if (!isValidSubtreeFilter(subtreeFilter)) {
      setError('Invalid subtree filter: must be an XML element like <interfaces/>');
      return;
    }

    try {
      setLoading(true);
      setError('');
      // 不再硬编码 <configuration/> filter（openconfig 设备会报错）；
      // 用 buildGetConfigRpc 按用户输入拼装，默认取完整 running 配置。
      const getConfigMessage = buildGetConfigRpc(subtreeFilter);
      const result = await axios.post(`${API_URL}/api/messages/send`, {
        connectionId: selectedDeviceId,
        message: getConfigMessage
      });

      if (result.data.response) {
        const resp = result.data.response;
        // 后端返回 { xml, result }，优先用原始 XML
        if (resp && typeof resp.xml === 'string') {
          // 设备端错误（rpc-error）：单独标记，编辑器里仍显示原文供排查
          if (hasRpcError(resp.xml)) {
            setError('Device returned an rpc-error. See content below for details.');
            setConfig(formatXml(resp.xml));
          } else {
            // 正常响应：剥掉 <rpc-reply>/<data> 外壳，只显示配置内容
            setConfig(extractConfigContent(resp.xml));
          }
        } else if (resp && resp.result) {
          setConfig(JSON.stringify(resp.result, null, 2));
        } else {
          setConfig(typeof resp === 'string' ? resp : JSON.stringify(resp, null, 2));
        }
      } else {
        setConfig('No configuration found');
      }
    } catch (error_) {
      console.error('Error fetching config:', error_);
      const msg = error_.response?.data?.error || error_.message;
      setError('Error fetching configuration: ' + msg);
      setConfig('');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (selectedDeviceId) {
      // 切换设备时重置 filter 和错误，重新拉取完整 running 配置
      setSubtreeFilter('');
      setError('');
      setParsedJson('');
      setParseError('');
      fetchConfig();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDeviceId]);

  // 反向解析当前展示的配置内容为 JSON。
  // ConfigPage 展示的是剥掉 <rpc-reply>/<data> 外壳的配置片段，用 fragment 模式；
  // 模块从根元素 xmlns 推断，无需用户指定。
  const handleParseConfig = async () => {
    if (!config) return;
    setIsParsing(true);
    setParseError('');
    setParsedJson('');
    try {
      const result = await yangApi.parseXml({ xml: config, mode: 'fragment' });
      const data = result.data !== undefined ? result.data : result;
      setParsedJson(JSON.stringify(data, null, 2));
    } catch (e) {
      setParseError(e.message);
    } finally {
      setIsParsing(false);
    }
  };

  if (!selectedDeviceId) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center p-8 bg-surface rounded-2xl border border-line shadow-lg max-w-md">
          <div className="w-16 h-16 mx-auto mb-4 text-text-muted">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">Select a Device</h2>
          <p className="text-text-muted text-sm">Please connect and select a device from the sidebar to view configuration</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="mb-6">
        <div className="flex items-center space-x-3 mb-4">
          <div className="w-10 h-10 rounded-lg bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center">
            <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </div>
          <h2 className="text-2xl font-bold bg-gradient-to-r from-purple-400 to-indigo-400 bg-clip-text text-transparent">
            Device Configuration
          </h2>
        </div>
        <div className="flex flex-wrap items-end gap-4 p-4 bg-surface/50 rounded-xl border border-line-soft">
          <div className="flex-1 min-w-[200px]">
            <div className="text-sm font-medium text-text-soft mb-1">Selected Device</div>
            <div className="px-4 py-3 bg-app border border-line rounded-xl text-text-soft">
              {selectedDeviceId}
            </div>
          </div>
          <div className="flex-1 min-w-[260px]">
            <label htmlFor="subtree-filter" className="block text-sm font-medium text-text-soft mb-1">
              Subtree Filter
              <span className="text-text-muted ml-2 font-normal">(empty = full running config)</span>
            </label>
            <input
              id="subtree-filter"
              type="text"
              value={subtreeFilter}
              onChange={(e) => setSubtreeFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  fetchConfig();
                }
              }}
              placeholder="<interfaces/>"
              spellCheck={false}
              className="w-full px-4 py-3 bg-app border border-line rounded-xl text-text-soft font-mono text-sm placeholder:text-text-disabled focus:outline-none focus:ring-2 focus:ring-purple-500/50 focus:border-purple-500/50 transition-colors"
            />
          </div>
          <div>
            <button
              onClick={fetchConfig}
              className="px-6 py-3 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 rounded-xl font-medium transition-all duration-200 transform hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed disabled:transform-none flex items-center space-x-2 shadow-lg"
              disabled={loading}
            >
              {loading ? (
                <>
                  <svg className="animate-spin h-5 w-5" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  <span>Loading...</span>
                </>
              ) : (
                <>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  <span>Refresh</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 bg-gradient-to-br from-surface/80 to-app/80 rounded-2xl p-6 border border-line-soft shadow-xl">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center space-x-2">
            <div className="w-2 h-6 rounded bg-gradient-to-b from-purple-500 to-indigo-500"></div>
            <h3 className="text-lg font-semibold text-text-soft">Running Configuration</h3>
          </div>
          <button
            onClick={handleParseConfig}
            disabled={isParsing || !config}
            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-400 transition-all flex items-center space-x-1 border border-emerald-500/30 disabled:opacity-50"
            title="用 YANG 模型把配置 XML 解析回 JSON"
          >
            {isParsing ? (
              <div className="animate-spin rounded-full h-3.5 w-3.5 border-b-2 border-emerald-400"></div>
            ) : (
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
            )}
            <span>{isParsing ? '解析中...' : '解析为 JSON'}</span>
          </button>
        </div>
        {/* 错误条：设备端 rpc-error 或请求异常时显示，红色背景 + 圆形警示图标 */}
        {error && (
          <div className="mb-3 flex items-start space-x-2 p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm">
            <svg className="h-5 w-5 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5.07 19h13.86c1.54 0 2.5-1.67 1.73-3L13.73 4a2 2 0 00-3.46 0L3.34 16c-.77 1.33.19 3 1.73 3z" />
            </svg>
            <span className="break-all">{error}</span>
          </div>
        )}
        <div className="flex-1 h-[calc(100%-4rem)] rounded-xl overflow-hidden border border-line-soft">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full text-text-muted space-y-3">
              <svg className="animate-spin h-10 w-10 text-purple-500" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <span className="text-lg">Loading configuration...</span>
            </div>
          ) : (
            <Editor
              height="100%"
              defaultLanguage="xml"
              value={config}
              theme={monacoThemeId(theme)}
              beforeMount={registerMonacoThemes}
              options={{
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                readOnly: true,
                fontSize: 14,
                lineNumbers: 'on',
                automaticLayout: true,
                padding: { top: 16, bottom: 16 }
              }}
            />
          )}
        </div>

        {/* 反向解析结果：点「解析为 JSON」后展示 */}
        {(parsedJson || parseError) && (
          <div className="mt-4">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-semibold text-emerald-400 flex items-center">
                <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
                </svg>
                解析为 JSON
              </h4>
              <button
                onClick={() => { setParsedJson(''); setParseError(''); }}
                className="px-2.5 py-1 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-all border border-line-soft/40"
              >
                关闭
              </button>
            </div>
            {parseError ? (
              <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm break-all">{parseError}</div>
            ) : (
              <div className="h-56 rounded-xl overflow-hidden border border-line-soft">
                <Editor
                  height="100%"
                  defaultLanguage="json"
                  value={parsedJson}
                  theme={monacoThemeId(theme)}
                  beforeMount={registerMonacoThemes}
                  options={{
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    wordWrap: 'on',
                    readOnly: true,
                    fontSize: 13,
                    lineNumbers: 'on',
                    automaticLayout: true,
                    folding: true
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ConfigPage;
