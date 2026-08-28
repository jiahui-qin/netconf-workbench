import React, { useState, useEffect } from 'react';
import Editor from '@monaco-editor/react';
import axios from 'axios';
import { formatXml } from '../utils/xmlFormat';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import * as yangApi from '../utils/yangApi';
import {
  Settings, RefreshCw, Loader2, Code2, AlertTriangle, X,
} from 'lucide-react';
import { cn } from '../utils/cn';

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
  const { t } = useI18n();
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
      setError(t('config.invalidFilter'));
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
            setError(t('config.rpcError'));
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
        setConfig(t('config.notFound'));
      }
    } catch (error_) {
      console.error('Error fetching config:', error_);
      const msg = error_.response?.data?.error || error_.message;
      setError(t('config.fetchFail') + msg);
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
        <div className="text-center p-8 card max-w-md">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-elevated/60 flex items-center justify-center text-text-muted">
            <Settings className="h-8 w-8" strokeWidth={1.5} />
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">{t('config.selectDevice')}</h2>
          <p className="text-text-muted text-sm">{t('config.selectDeviceHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center shadow-md">
            <Settings className="h-5 w-5 text-white" strokeWidth={2.2} />
          </div>
          <h2 className="text-2xl font-bold bg-gradient-to-r from-purple-400 to-indigo-400 bg-clip-text text-transparent">
            {t('config.title')}
          </h2>
        </div>
        <div className="flex flex-wrap items-end gap-4 p-4 bg-surface/50 rounded-xl border border-line-soft/70">
          <div className="flex-1 min-w-[200px]">
            <div className="text-sm font-medium text-text-soft mb-1">{t('config.selectedDevice')}</div>
            <div className="px-4 py-3 bg-app border border-line rounded-xl text-text-soft">
              {selectedDeviceId}
            </div>
          </div>
          <div className="flex-1 min-w-[260px]">
            <label htmlFor="subtree-filter" className="block text-sm font-medium text-text-soft mb-1">
              {t('config.subtreeFilter')}
              <span className="text-text-muted ml-2 font-normal">{t('config.subtreeFilterHint')}</span>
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
              placeholder={t('config.placeholder')}
              spellCheck={false}
              className="input font-mono"
            />
          </div>
          <div>
            <button
              onClick={fetchConfig}
              className="btn btn-primary btn-md"
              disabled={loading}
            >
              {loading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t('config.loading')}</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4" strokeWidth={2.2} />
                  <span>{t('config.refresh')}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 card p-6 flex flex-col min-h-0">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-1.5 h-6 rounded bg-gradient-to-b from-purple-500 to-indigo-500"></div>
            <h3 className="text-lg font-semibold text-text-soft">{t('config.running')}</h3>
          </div>
          <button
            onClick={handleParseConfig}
            disabled={isParsing || !config}
            className="btn btn-success-soft btn-sm"
            title={t('config.parseTooltip')}
          >
            {isParsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Code2 className="h-3.5 w-3.5" strokeWidth={2.2} />}
            <span>{isParsing ? t('config.parsing') : t('config.parseToJson')}</span>
          </button>
        </div>
        {/* 错误条：设备端 rpc-error 或请求异常时显示，红色背景 + 圆形警示图标 */}
        {error && (
          <div className="mb-3 flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm">
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" strokeWidth={2} />
            <span className="break-all">{error}</span>
          </div>
        )}
        <div className="flex-1 min-h-0 rounded-xl overflow-hidden border border-line-soft">
          {loading ? (
            <div className="flex flex-col items-center justify-center h-full text-text-muted gap-3">
              <Loader2 className="h-10 w-10 text-purple-500 animate-spin" />
              <span className="text-lg">{t('config.loadingConfig')}</span>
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
          <div className="mt-4 fade-in">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-sm font-semibold text-emerald-400 flex items-center gap-1.5">
                <Code2 className="w-4 h-4" strokeWidth={2.2} />
                {t('config.parseJsonTitle')}
              </h4>
              <button
                onClick={() => { setParsedJson(''); setParseError(''); }}
                className="btn btn-secondary btn-sm"
              >
                <X className="h-3.5 w-3.5" strokeWidth={2.2} />
                {t('config.close')}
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
