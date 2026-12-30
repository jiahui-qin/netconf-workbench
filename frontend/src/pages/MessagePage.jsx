import React, { useState, useEffect, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import axios from 'axios';
import { formatXml, minifyXml, isXml } from '../utils/xmlFormat';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import YangGeneratorModal from '../components/YangGeneratorModal';
import * as yangApi from '../utils/yangApi';
import {
  MessageSquare, Send, AlignLeft, Sparkles, Copy, Check, Download,
  Code2, CheckCircle2, Clock, Trash2, Loader2, Terminal, AlertTriangle,
} from 'lucide-react';
import { cn } from '../utils/cn';

const API_URL = import.meta.env.VITE_API_URL || '';

// 常用 RPC 模板：全部可在内置虚拟设备 demo-device 上直接执行。
// 只需写外层 <rpc> 与单个操作元素；message-id、base xmlns 由后端库自动补齐。
// （后端 rpcXmlToRequest 会剥掉 <rpc> 并取出唯一的操作元素喂给 netconf-client）
const RPC_TEMPLATES = [
  {
    id: 'getConfig',
    labelKey: 'message.templateGetConfig',
    tipKey: 'message.templateGetConfigTip',
    xml: '<rpc><get-config><source><running/></source></get-config></rpc>',
  },
  {
    id: 'getAll',
    labelKey: 'message.templateGetAll',
    tipKey: 'message.templateGetAllTip',
    xml: '<rpc><get/></rpc>',
  },
  {
    id: 'editConfig',
    labelKey: 'message.templateEditConfig',
    tipKey: 'message.templateEditConfigTip',
    xml: [
      '<rpc>',
      '  <edit-config>',
      '    <target>',
      '      <running/>',
      '    </target>',
      '    <config>',
      '      <demo-device xmlns="urn:demo:device">',
      '        <system>',
      '          <hostname>demo-router-2</hostname>',
      '        </system>',
      '      </demo-device>',
      '    </config>',
      '  </edit-config>',
      '</rpc>',
    ].join('\n'),
  },
  {
    id: 'getSchema',
    labelKey: 'message.templateGetSchema',
    tipKey: 'message.templateGetSchemaTip',
    xml: [
      '<rpc>',
      '  <get-schema xmlns="urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring">',
      '    <identifier>demo-device</identifier>',
      '    <format>yang</format>',
      '  </get-schema>',
      '</rpc>',
    ].join('\n'),
  },
  {
    id: 'copyConfig',
    labelKey: 'message.templateCopyConfig',
    tipKey: 'message.templateCopyConfigTip',
    xml: '<rpc><copy-config><source><running/></source><target><startup/></target></copy-config></rpc>',
  },
];

// 常见 rpc-error error-tag：用于纯文本错误（isErrorResponse）里做关键词匹配，
// 以及判断是否有对应的本地化解释（message.rpcErrorHints.<tag>）。
const RPC_ERROR_TAGS = [
  'data-exists',
  'data-missing',
  'operation-not-supported',
  'invalid-value',
  'missing-element',
  'lock-denied',
  'access-denied',
  'operation-failed',
  'unknown-element',
  'unknown-namespace',
];

function decodeXmlEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

// 从响应文本中提取 rpc-error 信息，便于在响应区展示友好提示。
// - XML 响应：识别 <rpc-error>，提取 <error-tag> 和 <error-message>；
// - 纯错误字符串（isErrorResponse）：按常见 error-tag 关键词匹配。
// 无错误时返回 null，不影响原有响应展示/格式化/复制/下载/解析逻辑。
function parseRpcError(rawText, isErrorResponse) {
  if (!rawText || typeof rawText !== 'string') return null;

  const hasRpcErrorElement = /<rpc-error[\s>]/i.test(rawText);
  let tag = '';
  let message = '';

  const tagMatch = /<error-tag[^>]*>\s*([\s\S]*?)\s*<\/error-tag>/i.exec(rawText);
  if (tagMatch) tag = tagMatch[1].trim();

  const msgMatch = /<error-message[^>]*>\s*([\s\S]*?)\s*<\/error-message>/i.exec(rawText);
  if (msgMatch) {
    // 去掉 message 里可能嵌套的标签，并还原常见 XML 实体
    message = decodeXmlEntities(msgMatch[1].replace(/<[^>]+>/g, '').trim());
  }

  if (!tag && isErrorResponse) {
    const lower = rawText.toLowerCase();
    tag = RPC_ERROR_TAGS.find((item) => lower.includes(item)) || '';
  }

  if (!hasRpcErrorElement && !tag) return null;

  // 纯错误字符串没有 <error-message> 标签，用原始错误文本作为详情
  const detail = message || (isErrorResponse ? rawText.trim() : '');
  return { tag, message: detail };
}

// 后端历史是 outgoing/incoming 成对记录（incoming 的 relatedMessageId 指向 outgoing.id）。
// 这里把它们配对成单条 { id, request, response, timestamp, isError } 供列表渲染。
// 响应记录的 message 字段：成功时是库的 {xml, result}，失败时是 {error}（带 isError:true）。
function pairHistory(records, t) {
  const outgoing = new Map();
  const pairs = [];
  for (const r of records) {
    if (r.direction === 'outgoing') {
      outgoing.set(r.id, r);
    }
  }
  for (const r of records) {
    if (r.direction !== 'incoming') continue;
    const req = r.relatedMessageId ? outgoing.get(r.relatedMessageId) : null;
    if (!req) continue; // 残留的 incoming（理论上不会发生），跳过
    const isError = !!r.isError;
    let responseContent;
    if (isError) {
      responseContent = t('message.errorPrefix') + (r.message?.error || t('message.unknownError'));
    } else {
      const m = r.message;
      responseContent = (m && typeof m.xml === 'string')
        ? m.xml
        : (typeof m === 'string' ? m : JSON.stringify(m, null, 2));
    }
    // rpc-error 现在作为正常 rpc-reply 返回（连接不中断），历史里也按错误样式标记
    const hasRpcError = !isError && typeof responseContent === 'string' && responseContent.includes('<rpc-error');
    pairs.push({
      id: req.id,
      connectionId: req.connectionId,
      request: req.message,
      response: responseContent,
      isError: isError || hasRpcError,
      timestamp: r.timestamp
    });
  }
  return pairs;
}

const MessagePage = ({ selectedDeviceId }) => {
  const { theme } = useTheme();
  const { t } = useI18n();
  // 默认报文：取完整 running 配置。不硬编码 <filter type="subtree"><configuration/></filter>——
  // <configuration/> 是 Juniper 私有根节点，openconfig 设备会报
  // "Subtree filter node 'configuration' without a namespace does not match any YANG nodes"。
  // 与 ConfigPage.buildGetConfigRpc('') 的输出保持一致，跨设备通用。
  const [message, setMessage] = useState('<rpc><get-config><source><running/></source></get-config></rpc>');
  const [responseRaw, setResponseRaw] = useState('');      // 后端原始响应字符串
  const [responseView, setResponseView] = useState('formatted'); // 'formatted' | 'compressed'
  const [isErrorResponse, setIsErrorResponse] = useState(false); // 非 XML（如 Error: ...）时降级
  const [copied, setCopied] = useState(false);             // Copy 按钮的瞬时反馈
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState([]);              // 配对后的历史项 {id, request, response, isError, timestamp}
  const [isFormatting, setIsFormatting] = useState(false);
  const [showYangGen, setShowYangGen] = useState(false);   // YANG 生成器模态
  const [parsedJson, setParsedJson] = useState('');        // 反向解析结果（JSON 文本）
  const [parseError, setParseError] = useState('');        // 反向解析错误
  const [isParsing, setIsParsing] = useState(false);

  // 拉取后端历史并配对。selectedDeviceId 变化或发完消息后调用。
  const refreshHistory = useCallback(async () => {
    if (!selectedDeviceId) {
      setHistory([]);
      return;
    }
    try {
      const res = await axios.get(`${API_URL}/api/messages/history`, {
        params: { connectionId: selectedDeviceId, limit: 100 }
      });
      setHistory(pairHistory(res.data || [], t));
    } catch (error) {
      console.error('Error fetching message history:', error);
      setHistory([]);
    }
  }, [selectedDeviceId, t]);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  // 派生：根据视图模式计算最终展示内容。
  // XML 响应可在 formatted / compressed 间切换；错误响应固定原样。
  const responseDisplay = React.useMemo(() => {
    if (!responseRaw) return '';
    if (isErrorResponse || !isXml(responseRaw)) return responseRaw;
    return responseView === 'compressed' ? minifyXml(responseRaw) : formatXml(responseRaw);
  }, [responseRaw, responseView, isErrorResponse]);

  // rpc-error 友好提示：无错误返回 null，仅影响提示条显隐
  const rpcError = React.useMemo(
    () => parseRpcError(responseRaw, isErrorResponse),
    [responseRaw, isErrorResponse],
  );
  const rpcErrorHint = !rpcError
    ? ''
    : (rpcError.tag && RPC_ERROR_TAGS.includes(rpcError.tag)
        ? t(`message.rpcErrorHints.${rpcError.tag}`)
        : t('message.rpcErrorHintUnknown'));

  const handleFormatMessage = () => {
    setIsFormatting(true);
    try {
      const formatted = formatXml(message);
      setMessage(formatted);
    } catch (error) {
      console.error('Error formatting message:', error);
    } finally {
      setIsFormatting(false);
    }
  };

  const handleSendMessage = async () => {
    if (!selectedDeviceId) {
      alert(t('message.selectDeviceAlert'));
      return;
    }

    try {
      setLoading(true);
      const result = await axios.post(`${API_URL}/api/messages/send`, {
        connectionId: selectedDeviceId,
        message
      });
      // 后端 executeRPC 返回库的 { xml, result }。
      // 优先取原始 XML 响应（更直观），没有 xml 时回退到 JSON。
      const resp = result.data.response;
      const respContent = (resp && typeof resp.xml === 'string')
        ? resp.xml
        : (typeof resp === 'string' ? resp : JSON.stringify(resp, null, 2));
      setResponseRaw(respContent);
      setIsErrorResponse(false);
      // XML 响应默认展示美化版，非 XML（如纯文本/JSON）保持原样
      setResponseView(isXml(respContent) ? 'formatted' : 'compressed');
      setCopied(false);

      // 后端已记录历史，刷新即可（不再本地 push）
      refreshHistory();
    } catch (error) {
      console.error('Error sending message:', error);
      setResponseRaw(t('message.errorPrefix') + (error.response?.data?.error || error.message));
      setIsErrorResponse(true);
      setCopied(false);
      // 失败也记录了历史，刷新以显示这条失败记录
      refreshHistory();
    } finally {
      setLoading(false);
    }
  };

  // 复制当前展示内容到剪贴板，按钮文案短暂变为 Copied!
  const handleCopy = async () => {
    if (!responseDisplay) return;
    try {
      await navigator.clipboard.writeText(responseDisplay);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      // 某些环境 clipboard 不可用，降级用传统方式
      const ta = document.createElement('textarea');
      ta.value = responseDisplay;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch (_) {}
      document.body.removeChild(ta);
    }
  };

  // 下载当前展示内容为 .xml 文件
  const handleDownload = () => {
    if (!responseDisplay) return;
    const blob = new Blob([responseDisplay], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `response_${Date.now()}.xml`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // 点击历史项：同时回填请求和响应面板（相对旧版只回填请求的改进）
  const handleSelectHistory = (item) => {
    setMessage(item.request);
    setResponseRaw(item.response);
    setIsErrorResponse(item.isError);
    setResponseView(isXml(item.response) ? 'formatted' : 'compressed');
    setCopied(false);
  };

  // 清空当前设备的历史（调后端 DELETE）
  const handleClearHistory = async () => {
    if (!selectedDeviceId) return;
    try {
      await axios.delete(`${API_URL}/api/messages/history`, {
        params: { connectionId: selectedDeviceId }
      });
      setHistory([]);
    } catch (error) {
      console.error('Error clearing message history:', error);
      alert(t('message.clearHistoryFail') + (error.response?.data?.error || error.message));
    }
  };

  // 反向解析当前响应：rpc-reply 用 reply 模式，否则 fragment
  const handleParseResponse = async () => {
    if (!responseRaw) return;
    setIsParsing(true);
    setParseError('');
    setParsedJson('');
    try {
      const mode = yangApi.inferParseMode(responseRaw);
      const result = await yangApi.parseXml({ xml: responseRaw, mode });
      // 对象型结果直接是解析数据；fragment 返回的是裸数据对象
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
            <Terminal className="h-8 w-8" strokeWidth={1.5} />
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">{t('message.selectDevice')}</h2>
          <p className="text-text-muted text-sm">{t('message.selectDeviceHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col gap-4">
      {/* Header */}
      <div className="card p-5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-semibold tracking-tight text-text mb-1.5 flex items-center gap-2.5">
              <span className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center">
                <MessageSquare className="h-5 w-5" strokeWidth={2.1} />
              </span>
              {t('message.console')}
            </h2>
            <p className="text-text-muted text-sm">{t('message.connectedTo')}<span className="text-accent font-medium">{selectedDeviceId}</span></p>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setShowYangGen(true)}
              className="btn btn-success-soft btn-md"
              title={t('message.yangGenTooltip')}
            >
              <Sparkles className="h-4 w-4" strokeWidth={2.2} />
              <span>{t('message.fromYang')}</span>
            </button>
            <button
              onClick={handleFormatMessage}
              className="btn btn-secondary btn-md"
              disabled={isFormatting}
            >
              {isFormatting ? <Loader2 className="h-4 w-4 animate-spin" /> : <AlignLeft className="h-4 w-4" strokeWidth={2.2} />}
              <span>{isFormatting ? t('message.formatting') : t('message.format')}</span>
            </button>
            <button
              onClick={handleSendMessage}
              className="btn btn-success btn-md"
              disabled={loading}
            >
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" strokeWidth={2.2} />}
              <span>{loading ? t('message.sending') : t('message.sendMessage')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Editor Panels */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4 min-h-0">
        {/* Request Panel */}
        <div className="card p-5 flex flex-col min-h-0">
          <PanelHeading icon={Code2} iconClass="text-accent" title={t('message.request')} />
          {/* 常用 RPC 模板：点击只回填请求编辑器，不清空当前响应 */}
          <div className="mt-3 mb-3 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-medium text-text-muted mr-0.5 shrink-0">
              {t('message.templatesLabel')}
            </span>
            {RPC_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setMessage(tpl.xml)}
                className="px-2.5 py-1 text-xs font-medium rounded-full bg-elevated/60 border border-line-soft/40 text-text-soft hover:text-text hover:bg-hover hover:border-accent/40 transition-colors"
                title={t(tpl.tipKey)}
              >
                {t(tpl.labelKey)}
              </button>
            ))}
          </div>
          <div className="flex-1 min-h-0 rounded-xl overflow-hidden border border-line">
            <Editor
              height="100%"
              defaultLanguage="xml"
              value={message}
              onChange={(value) => setMessage(value || '')}
              theme={monacoThemeId(theme)}
              beforeMount={registerMonacoThemes}
              options={{
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                fontSize: 13,
                lineNumbers: 'on',
                renderIndentGuides: true
              }}
            />
          </div>
        </div>

        {/* Response Panel */}
        <div className="card p-5 flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <PanelHeading
              icon={CheckCircle2}
              iconClass="text-emerald-700"
              title={t('message.response')}
              badge={isErrorResponse ? t('message.errorBadge') : null}
            />
            {/* Response 工具栏：仅在有内容且是 XML 时显示（错误文本无格式化/压缩意义） */}
            {responseRaw && !isErrorResponse && isXml(responseRaw) && (
              <div className="flex items-center gap-2">
                <div className="flex items-center bg-elevated/50 rounded-lg p-0.5 border border-line-soft/40">
                  <button
                    onClick={() => setResponseView('formatted')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-md transition-colors',
                      responseView === 'formatted' ? 'bg-accent text-white shadow-sm' : 'text-text-soft hover:text-text hover:bg-hover/50',
                    )}
                    title={t('message.formatTooltip')}
                  >
                    {t('message.format')}
                  </button>
                  <button
                    onClick={() => setResponseView('compressed')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-md transition-colors',
                      responseView === 'compressed' ? 'bg-accent text-white shadow-sm' : 'text-text-soft hover:text-text hover:bg-hover/50',
                    )}
                    title={t('message.compressTooltip')}
                  >
                    {t('message.compress')}
                  </button>
                </div>
                <button
                  onClick={handleCopy}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-colors flex items-center gap-1 border border-line-soft/40"
                  title={t('message.copyTooltip')}
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" strokeWidth={2.4} />
                      <span className="text-emerald-700">{t('message.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" strokeWidth={2.2} />
                      <span>{t('message.copy')}</span>
                    </>
                  )}
                </button>
                <button
                  onClick={handleDownload}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-colors flex items-center gap-1 border border-line-soft/40"
                  title={t('message.downloadTooltip')}
                >
                  <Download className="w-3.5 h-3.5" strokeWidth={2.2} />
                  <span>{t('message.download')}</span>
                </button>
                <button
                  onClick={handleParseResponse}
                  disabled={isParsing}
                  className="btn btn-success-soft btn-sm"
                  title={t('message.parseTooltip')}
                >
                  {isParsing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Code2 className="h-3.5 w-3.5" strokeWidth={2.2} />}
                  <span>{isParsing ? t('message.parsing') : t('message.parseToJson')}</span>
                </button>
              </div>
            )}
          </div>
          {/* rpc-error 友好提示：仅错误时显示，不改变下方响应内容与工具栏 */}
          {rpcError && (
            <div className="mb-3 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" strokeWidth={2.2} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center flex-wrap gap-x-2 gap-y-1">
                  <span className="text-xs font-medium text-amber-700">{t('message.rpcErrorHintTitle')}</span>
                  {rpcError.tag && (
                    <code className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/25 text-amber-700 font-mono text-xs">
                      {rpcError.tag}
                    </code>
                  )}
                </div>
                <p className="mt-1 text-xs text-amber-700/90 leading-relaxed break-words">{rpcErrorHint}</p>
                {rpcError.message && (
                  <p className="mt-1 text-xs font-mono text-amber-700/80 leading-relaxed break-all">
                    <span className="text-amber-700/70">{t('message.rpcErrorMessageLabel')}</span>
                    {rpcError.message}
                  </p>
                )}
              </div>
            </div>
          )}
          <div className="flex-1 min-h-0 rounded-xl overflow-hidden border border-line">
            {responseRaw ? (
              isErrorResponse ? (
                // 错误文本降级为红色 <pre>，无语法高亮
                <div className="h-full bg-app p-5 overflow-auto">
                  <pre className="text-red-600 whitespace-pre-wrap font-mono text-sm">{responseDisplay}</pre>
                </div>
              ) : isXml(responseRaw) ? (
                <Editor
                  height="100%"
                  defaultLanguage="xml"
                  value={responseDisplay}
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
                    folding: true,
                    padding: { top: 12, bottom: 12 }
                  }}
                />
              ) : (
                <div className="h-full bg-app p-5 overflow-auto">
                  <pre className="text-text-soft whitespace-pre-wrap font-mono text-sm">{responseDisplay}</pre>
                </div>
              )
            ) : (
              <div className="h-full flex items-center justify-center text-text-muted bg-app">
                <div className="text-center">
                  <Terminal className="h-12 w-12 mx-auto mb-3 text-text-disabled" strokeWidth={1.5} />
                  <p>{t('message.responseEmpty')}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 反向解析结果：点「解析为 JSON」后在此展示 */}
      {(parsedJson || parseError) && (
        <div className="card p-5 fade-in">
          <div className="flex items-center justify-between mb-3">
            <PanelHeading icon={Code2} iconClass="text-emerald-700" title={t('message.parseJsonTitle')} />
            <button
              onClick={() => { setParsedJson(''); setParseError(''); }}
              className="btn btn-secondary btn-sm"
            >
              {t('message.close')}
            </button>
          </div>
          {parseError ? (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-red-600 text-sm break-all">{parseError}</div>
          ) : (
            <div className="h-64 rounded-xl overflow-hidden border border-line">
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

      {/* History Panel */}
      {history.length > 0 && (
        <div className="card p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-text flex items-center gap-2">
              <Clock className="h-5 w-5 text-violet-600" strokeWidth={2.2} />
              {t('message.recent')}
              <span className="ml-1 px-2 py-0.5 rounded-full bg-elevated/60 text-text-soft text-xs font-medium border border-line-soft/40">
                {history.length}
              </span>
            </h3>
            <button
              onClick={handleClearHistory}
              className="btn btn-secondary btn-sm"
              title={t('message.clearTooltip')}
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={2.2} />
              <span>{t('message.clear')}</span>
            </button>
          </div>
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {history.slice(-20).reverse().map((item) => (
              <div
                key={item.id}
                className="p-3 bg-elevated/50 rounded-xl border border-line-soft/60 hover:border-accent/50 transition-colors cursor-pointer"
                onClick={() => handleSelectHistory(item)}
              >
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center gap-2 min-w-0">
                    {/* 响应状态点：绿 ok / 红 error */}
                    <span className={cn('w-2 h-2 rounded-full shrink-0', item.isError ? 'bg-red-500' : 'bg-green-500')}></span>
                    <span className="text-xs font-mono text-text-soft truncate">{item.request.substring(0, 100)}</span>
                  </div>
                  <span className="text-xs text-text-muted shrink-0 ml-2">{new Date(item.timestamp).toLocaleString()}</span>
                </div>
                {item.isError && (
                  <div className="text-xs text-red-600 truncate mt-1">{item.response}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* YANG 生成器模态 */}
      <YangGeneratorModal
        show={showYangGen}
        onClose={() => setShowYangGen(false)}
        onInsert={setMessage}
        onSend={handleSendMessage}
        selectedDeviceId={selectedDeviceId}
      />
    </div>
  );
};

// 面板小标题：图标 + 标题 + 可选 badge
const PanelHeading = ({ icon: Icon, iconClass, title, badge }) => (
  <h3 className="text-lg font-semibold text-text flex items-center gap-2">
    <Icon className={cn('h-5 w-5', iconClass)} strokeWidth={2.2} />
    {title}
    {badge && (
      <span className="ml-1 px-2 py-0.5 rounded-full bg-red-500/15 text-red-600 text-xs font-medium border border-red-500/20">{badge}</span>
    )}
  </h3>
);

export default MessagePage;
