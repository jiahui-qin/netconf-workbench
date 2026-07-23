import React, { useState, useEffect, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import axios from 'axios';
import { formatXml, minifyXml, isXml } from '../utils/xmlFormat';
import { useTheme } from '../context/ThemeContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import YangGeneratorModal from '../components/YangGeneratorModal';
import * as yangApi from '../utils/yangApi';

const API_URL = import.meta.env.VITE_API_URL || '';

// 后端历史是 outgoing/incoming 成对记录（incoming 的 relatedMessageId 指向 outgoing.id）。
// 这里把它们配对成单条 { id, request, response, timestamp, isError } 供列表渲染。
// 响应记录的 message 字段：成功时是库的 {xml, result}，失败时是 {error}（带 isError:true）。
function pairHistory(records) {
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
      responseContent = 'Error: ' + (r.message?.error || 'Unknown error');
    } else {
      const m = r.message;
      responseContent = (m && typeof m.xml === 'string')
        ? m.xml
        : (typeof m === 'string' ? m : JSON.stringify(m, null, 2));
    }
    pairs.push({
      id: req.id,
      connectionId: req.connectionId,
      request: req.message,
      response: responseContent,
      isError,
      timestamp: r.timestamp
    });
  }
  return pairs;
}

const MessagePage = ({ selectedDeviceId }) => {
  const { theme } = useTheme();
  const [message, setMessage] = useState('<rpc><get-config><source><running/></source><filter type="subtree"><configuration/></filter></get-config></rpc>');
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
      setHistory(pairHistory(res.data || []));
    } catch (error) {
      console.error('Error fetching message history:', error);
      setHistory([]);
    }
  }, [selectedDeviceId]);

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
      alert('Please select a connected device from the sidebar');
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
      setResponseRaw('Error: ' + (error.response?.data?.error || error.message));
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
      alert('Failed to clear history: ' + (error.response?.data?.error || error.message));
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
        <div className="text-center p-8 bg-surface rounded-2xl border border-line shadow-lg max-w-md">
          <div className="w-16 h-16 mx-auto mb-4 text-text-muted">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">Select a Device</h2>
          <p className="text-text-muted text-sm">Please connect and select a device from the sidebar to send Netconf messages</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col space-y-4">
      {/* Header */}
      <div className="bg-surface rounded-2xl p-6 shadow-lg border border-line">
        <div className="flex flex-col md:flex-row md:items-end md:justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold text-text mb-2 flex items-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 mr-2 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
              </svg>
              Netconf Message Console
            </h2>
            <p className="text-text-muted text-sm">Connected to: <span className="text-blue-400 font-medium">{selectedDeviceId}</span></p>
          </div>

          <div className="flex space-x-3">
            <button
              onClick={() => setShowYangGen(true)}
              className="px-5 py-3 bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-medium rounded-xl shadow-lg hover:shadow-xl transition-all flex items-center space-x-2"
              title="用 YANG 模型驱动生成 NETCONF XML"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <span>从 YANG 生成</span>
            </button>
            <button
              onClick={handleFormatMessage}
              className="px-5 py-3 bg-gradient-to-r from-purple-600 to-purple-700 hover:from-purple-700 hover:to-purple-800 text-white font-medium rounded-xl shadow-lg hover:shadow-xl transition-all flex items-center space-x-2 disabled:opacity-50"
              disabled={isFormatting}
            >
              {isFormatting ? (
                <>
                  <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
                  <span>Formatting...</span>
                </>
              ) : (
                <>
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16m-7 6h7" />
                  </svg>
                  <span>Format</span>
                </>
              )}
            </button>
            <button
              onClick={handleSendMessage}
              className="px-6 py-3 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white font-medium rounded-xl shadow-lg hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center space-x-2"
              disabled={loading}
            >
              {loading ? (
                <>
                  <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
                  <span>Sending...</span>
                </>
              ) : (
                <>
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                  </svg>
                  <span>Send Message</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Editor Panels */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Request Panel */}
        <div className="bg-surface rounded-2xl p-5 shadow-lg border border-line flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-text flex items-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
              Request (RPC)
            </h3>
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
        <div className="bg-surface rounded-2xl p-5 shadow-lg border border-line flex flex-col">
          <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
            <h3 className="text-lg font-semibold text-text flex items-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2 text-green-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Response
              {isErrorResponse && (
                <span className="ml-3 px-2 py-0.5 rounded-full bg-red-500/15 text-red-400 text-xs font-medium border border-red-500/20">Error</span>
              )}
            </h3>
            {/* Response 工具栏：仅在有内容且是 XML 时显示（错误文本无格式化/压缩意义） */}
            {responseRaw && !isErrorResponse && isXml(responseRaw) && (
              <div className="flex items-center gap-2">
                <div className="flex items-center bg-elevated/50 rounded-lg p-0.5 border border-line-soft/40">
                  <button
                    onClick={() => setResponseView('formatted')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${responseView === 'formatted' ? 'bg-blue-600 text-white shadow-sm' : 'text-text-soft hover:text-text hover:bg-hover/50'}`}
                    title="Pretty-print with indentation"
                  >
                    Format
                  </button>
                  <button
                    onClick={() => setResponseView('compressed')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-all ${responseView === 'compressed' ? 'bg-blue-600 text-white shadow-sm' : 'text-text-soft hover:text-text hover:bg-hover/50'}`}
                    title="Compress to a single line"
                  >
                    Compress
                  </button>
                </div>
                <button
                  onClick={handleCopy}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-all flex items-center space-x-1 border border-line-soft/40"
                  title="Copy to clipboard"
                >
                  {copied ? (
                    <>
                      <svg className="w-3.5 h-3.5 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      <span className="text-green-400">Copied!</span>
                    </>
                  ) : (
                    <>
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                      <span>Copy</span>
                    </>
                  )}
                </button>
                <button
                  onClick={handleDownload}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-all flex items-center space-x-1 border border-line-soft/40"
                  title="Download as .xml"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  <span>Download</span>
                </button>
                <button
                  onClick={handleParseResponse}
                  disabled={isParsing}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-400 transition-all flex items-center space-x-1 border border-emerald-500/30 disabled:opacity-50"
                  title="用 YANG 模型把响应 XML 解析回 JSON"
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
            )}
          </div>
          <div className="flex-1 min-h-0 rounded-xl overflow-hidden border border-line">
            {responseRaw ? (
              isErrorResponse ? (
                // 错误文本降级为红色 <pre>，无语法高亮
                <div className="h-full bg-app p-5 overflow-auto">
                  <pre className="text-red-300 whitespace-pre-wrap font-mono text-sm">{responseDisplay}</pre>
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
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 mx-auto mb-3 text-text-disabled" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 9l3 3-3 3m5 0h3M5 20h14a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                  <p>Response will appear here</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 反向解析结果：点「解析为 JSON」后在此展示 */}
      {(parsedJson || parseError) && (
        <div className="bg-surface rounded-2xl p-5 shadow-lg border border-line">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-lg font-semibold text-text flex items-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
              </svg>
              解析为 JSON
            </h3>
            <button
              onClick={() => { setParsedJson(''); setParseError(''); }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft transition-all border border-line-soft/40"
            >
              关闭
            </button>
          </div>
          {parseError ? (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm break-all">{parseError}</div>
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
        <div className="bg-surface rounded-2xl p-5 shadow-lg border border-line">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-text flex items-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 mr-2 text-purple-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Recent Messages
              <span className="ml-3 px-2 py-0.5 rounded-full bg-elevated/60 text-text-soft text-xs font-medium border border-line-soft/40">
                {history.length}
              </span>
            </h3>
            <button
              onClick={handleClearHistory}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-elevated/60 hover:bg-hover text-text-soft hover:text-text transition-all flex items-center space-x-1 border border-line-soft/40"
              title="Clear history for this device"
            >
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              <span>Clear</span>
            </button>
          </div>
          <div className="space-y-2 max-h-48 overflow-y-auto">
            {history.slice(-20).reverse().map((item) => (
              <div
                key={item.id}
                className="p-3 bg-elevated/50 rounded-xl border border-line-soft hover:border-blue-500/50 transition-all cursor-pointer group"
                onClick={() => handleSelectHistory(item)}
              >
                <div className="flex items-center justify-between mb-1">
                  <div className="flex items-center space-x-2 min-w-0">
                    {/* 响应状态点：绿 ok / 红 error */}
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${item.isError ? 'bg-red-500' : 'bg-green-500'}`}></span>
                    <span className="text-xs font-mono text-text-soft truncate">{item.request.substring(0, 100)}</span>
                  </div>
                  <span className="text-xs text-text-muted flex-shrink-0 ml-2">{new Date(item.timestamp).toLocaleString()}</span>
                </div>
                {item.isError && (
                  <div className="text-xs text-red-400 truncate mt-1">{item.response}</div>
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

export default MessagePage;
