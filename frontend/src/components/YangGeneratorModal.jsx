/**
 * YANG 驱动的 NETCONF XML 生成器模态面板
 *
 * 三步式工作流（单模态内分步，不开新页）：
 *   1. 选模型与节点：module → root → wrap 形态
 *   2. 填数据：生成骨架 JSON 后在 Monaco(json) 编辑，get-config/get 形态额外有
 *      filter 编辑器 + with-defaults
 *   3. 预览与校验：生成 XML 在 Monaco(xml) 预览，warnings 非阻断展示，
 *      「插入到请求编辑器」回填 MessagePage，「直接发送」复用 onSend
 *
 * 视觉风格克隆 HeartbeatHistoryModal（遮罩、from-surface to-app 主体、Esc 关闭）。
 * 后端 API 见 utils/yangApi.js。
 */

import React, { useState, useEffect, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import { useTheme } from '../context/ThemeContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import * as yangApi from '../utils/yangApi';

const WRAPS = [
  { value: 'edit-config', label: 'edit-config', desc: '写入配置（需 target）' },
  { value: 'get-config', label: 'get-config', desc: '读取配置（可带 filter）' },
  { value: 'get', label: 'get', desc: '读取运行态（可带 filter）' },
  { value: 'rpc', label: 'rpc', desc: '调用 RPC 操作' },
  { value: 'bare', label: 'bare', desc: '仅根节点片段，不包信封' }
];

const TARGETS = ['running', 'candidate', 'startup'];

const YangGeneratorModal = ({ show, onClose, onInsert, onSend, selectedDeviceId }) => {
  const { theme } = useTheme();
  const [step, setStep] = useState(1);            // 1=选模型 2=填数据 3=预览
  const [status, setStatus] = useState(null);     // /api/yanggen/status
  const [statusError, setStatusError] = useState('');

  const [modules, setModules] = useState([]);
  const [module, setModule] = useState('');
  const [roots, setRoots] = useState([]);
  const [root, setRoot] = useState('');
  const [wrap, setWrap] = useState('edit-config');
  const [target, setTarget] = useState('running');
  const [filterMode, setFilterMode] = useState('subtree'); // 'subtree' | 'xpath'
  const [filterText, setFilterText] = useState('');
  const [withDefaults, setWithDefaults] = useState('');

  const [data, setData] = useState('{}');
  const [xml, setXml] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 打开时拉一次状态 + 模块列表；每次 show 切回 true 都刷新
  const initPanel = useCallback(async () => {
    setError('');
    setStatusError('');
    try {
      const s = await yangApi.getStatus();
      setStatus(s);
    } catch (e) {
      setStatusError(e.message);
      setStatus({ enabled: true, ready: false });
    }
    try {
      const mods = await yangApi.getModules();
      setModules(mods);
    } catch (e) {
      setError(e.message);
      setModules([]);
    }
  }, []);

  useEffect(() => {
    if (show) {
      setStep(1);
      setXml('');
      setWarnings([]);
      setData('{}');
      setFilterText('');
      initPanel();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  // module 变化时拉 roots
  useEffect(() => {
    if (!module) {
      setRoots([]);
      setRoot('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        setError('');
        const rs = await yangApi.getRoots(module);
        if (cancelled) return;
        setRoots(rs);
        // 默认选第一个 container（rpc 节点用 rpc wrap）
        const firstContainer = rs.find((r) => r.kind === 'container');
        const firstAny = rs[0];
        const chosen = firstContainer || firstAny;
        if (chosen) {
          setRoot(chosen.name);
          if (chosen.kind === 'rpc') setWrap('rpc');
        } else {
          setRoot('');
        }
      } catch (e) {
        if (!cancelled) {
          setError(e.message);
          setRoots([]);
          setRoot('');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [module]);

  // Esc 关闭
  useEffect(() => {
    if (!show) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [show, onClose]);

  if (!show) return null;

  const ready = status && status.enabled && status.ready;
  const needsFilter = wrap === 'get-config' || wrap === 'get';

  // 第 1 步 → 第 2 步：生成骨架模板
  const handleGenerateTemplate = async () => {
    if (!module || !root) {
      setError('请先选择模块和节点');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const tpl = await yangApi.buildTemplate({ module, root });
      setData(JSON.stringify(tpl.data || {}, null, 2));
      // get-config/get 默认 filter 为空对象（选整棵子树）
      if (needsFilter) {
        setFilterMode('subtree');
        setFilterText('{}');
      }
      setStep(2);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  // 第 2 步 → 第 3 步：组装参数调 build
  const handleBuild = async () => {
    setLoading(true);
    setError('');
    setWarnings([]);
    try {
      let parsedData;
      try {
        parsedData = JSON.parse(data);
      } catch (e) {
        throw new Error('数据 JSON 解析失败: ' + e.message);
      }
      const params = { module, root, data: parsedData, wrap };
      if (wrap === 'edit-config' || wrap === 'get-config') {
        params.target = target;
      }
      if (needsFilter) {
        if (filterMode === 'subtree') {
          try {
            params.filter = JSON.parse(filterText || '{}');
          } catch (e) {
            throw new Error('filter JSON 解析失败: ' + e.message);
          }
        } else {
          params.filter_select = filterText;
        }
        if (withDefaults) params.with_defaults = withDefaults;
      }
      const result = await yangApi.buildXml(params);
      setXml(result.xml || '');
      setWarnings(result.warnings || []);
      setStep(3);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  // 第 3 步：插入到请求编辑器
  const handleInsert = () => {
    if (onInsert) onInsert(xml);
    onClose();
  };

  // 第 3 步：直接发送（复用 MessagePage 的发送逻辑）
  const handleSend = () => {
    if (onInsert) onInsert(xml);
    if (onSend) onSend();
    onClose();
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-gradient-to-br from-surface to-app rounded-2xl shadow-2xl w-full max-w-5xl max-h-[90vh] overflow-hidden border border-line flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="bg-surface px-6 py-4 border-b border-line flex justify-between items-center">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-text">YANG XML 生成器</h2>
              <p className="text-sm text-text-muted truncate">
                {ready
                  ? `${status.moduleCount || 0} 个模型已加载`
                  : (statusError || (status && !status.enabled ? '插件已禁用' : '插件未就绪'))}
              </p>
            </div>
          </div>
          {/* Stepper */}
          <div className="hidden md:flex items-center space-x-2">
            {[1, 2, 3].map((s) => (
              <div key={s} className="flex items-center">
                <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${
                  step >= s ? 'bg-emerald-600 text-white' : 'bg-elevated text-text-muted'
                }`}>{s}</div>
                {s < 3 && <div className={`w-8 h-0.5 ${step > s ? 'bg-emerald-600' : 'bg-line-soft'}`} />}
              </div>
            ))}
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-hover text-text-muted hover:text-text transition-colors flex-shrink-0"
            title="Close (Esc)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* 主体 */}
        <div className="p-6 overflow-y-auto flex-1">
          {/* 未就绪提示 */}
          {!ready && (
            <div className="mb-4 p-4 rounded-xl bg-amber-500/10 border border-amber-500/40 text-amber-400 text-sm">
              <p className="font-medium mb-1">YANG 插件未就绪</p>
              <p className="text-amber-400/80">{statusError || '请确认已安装 Python 3，并在 yang-xml-gen 目录运行 pip install -e .'}</p>
              {status && status.modelsDirExists === false && (
                <p className="text-amber-400/80 mt-1">models 目录不存在: {status.modelsDir}</p>
              )}
            </div>
          )}

          {error && (
            <div className="mb-4 p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm break-all">
              {error}
            </div>
          )}

          {/* 第 1 步：选模型与节点 */}
          {step === 1 && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-soft mb-2">模块 (module)</label>
                  <select
                    value={module}
                    onChange={(e) => setModule(e.target.value)}
                    className="w-full px-3 py-2 bg-elevated/50 border border-line-soft rounded-lg text-text focus:outline-none focus:border-emerald-500"
                  >
                    <option value="">— 选择模块 —</option>
                    {modules.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-soft mb-2">根节点 (root)</label>
                  <select
                    value={root}
                    onChange={(e) => setRoot(e.target.value)}
                    disabled={!roots.length}
                    className="w-full px-3 py-2 bg-elevated/50 border border-line-soft rounded-lg text-text focus:outline-none focus:border-emerald-500 disabled:opacity-50"
                  >
                    <option value="">— 选择节点 —</option>
                    {roots.map((r) => (
                      <option key={r.name} value={r.name}>{r.name} ({r.kind})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-sm font-medium text-text-soft mb-2">报文形态 (wrap)</label>
                  <select
                    value={wrap}
                    onChange={(e) => setWrap(e.target.value)}
                    className="w-full px-3 py-2 bg-elevated/50 border border-line-soft rounded-lg text-text focus:outline-none focus:border-emerald-500"
                  >
                    {WRAPS.map((w) => (
                      <option key={w.value} value={w.value}>{w.label}</option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="text-xs text-text-muted">{WRAPS.find((w) => w.value === wrap)?.desc}</p>

              {(wrap === 'edit-config' || wrap === 'get-config') && (
                <div>
                  <label className="block text-sm font-medium text-text-soft mb-2">target (数据存储)</label>
                  <select
                    value={target}
                    onChange={(e) => setTarget(e.target.value)}
                    className="w-full md:w-48 px-3 py-2 bg-elevated/50 border border-line-soft rounded-lg text-text focus:outline-none focus:border-emerald-500"
                  >
                    {TARGETS.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="flex justify-end pt-4 border-t border-line-soft">
                <button
                  onClick={handleGenerateTemplate}
                  disabled={!module || !root || loading || !ready}
                  className="px-6 py-3 bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-medium rounded-xl shadow-lg hover:shadow-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center space-x-2"
                >
                  {loading ? (
                    <><div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white" /><span>生成模板...</span></>
                  ) : (
                    <><span>生成模板</span><svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg></>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* 第 2 步：填数据 */}
          {step === 2 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="text-sm text-text-muted">
                  <span className="font-mono text-text-soft">{module}.{root}</span> · {wrap}
                </div>
                <button onClick={() => setStep(1)} className="text-xs text-text-muted hover:text-text underline">← 返回选择</button>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-text-soft mb-2">数据 (JSON)</label>
                  <div className="h-72 rounded-xl overflow-hidden border border-line">
                    <Editor
                      height="100%"
                      defaultLanguage="json"
                      value={data}
                      onChange={(v) => setData(v || '')}
                      theme={monacoThemeId(theme)}
                      beforeMount={registerMonacoThemes}
                      options={{
                        minimap: { enabled: false },
                        scrollBeyondLastLine: false,
                        wordWrap: 'on',
                        fontSize: 13,
                        lineNumbers: 'on',
                        automaticLayout: true
                      }}
                    />
                  </div>
                </div>

                {needsFilter ? (
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <label className="text-sm font-medium text-text-soft">filter</label>
                      <div className="flex items-center bg-elevated/50 rounded-lg p-0.5 border border-line-soft/40">
                        <button
                          onClick={() => { setFilterMode('subtree'); setFilterText(filterMode === 'subtree' ? filterText : '{}'); }}
                          className={`px-3 py-1 text-xs rounded-md ${filterMode === 'subtree' ? 'bg-emerald-600 text-white' : 'text-text-soft'}`}
                        >subtree</button>
                        <button
                          onClick={() => { setFilterMode('xpath'); setFilterText(filterMode === 'xpath' ? filterText : ''); }}
                          className={`px-3 py-1 text-xs rounded-md ${filterMode === 'xpath' ? 'bg-emerald-600 text-white' : 'text-text-soft'}`}
                        >xpath</button>
                      </div>
                    </div>
                    <div className="h-60 rounded-xl overflow-hidden border border-line">
                      <Editor
                        height="100%"
                        defaultLanguage={filterMode === 'subtree' ? 'json' : 'plaintext'}
                        value={filterText}
                        onChange={(v) => setFilterText(v || '')}
                        theme={monacoThemeId(theme)}
                        beforeMount={registerMonacoThemes}
                        options={{
                          minimap: { enabled: false },
                          scrollBeyondLastLine: false,
                          wordWrap: 'on',
                          fontSize: 13,
                          lineNumbers: 'on',
                          automaticLayout: true
                        }}
                      />
                    </div>
                    <div className="mt-2">
                      <label className="block text-xs font-medium text-text-muted mb-1">with-defaults (可选)</label>
                      <select
                        value={withDefaults}
                        onChange={(e) => setWithDefaults(e.target.value)}
                        className="w-full md:w-48 px-2 py-1.5 bg-elevated/50 border border-line-soft rounded-lg text-text text-sm focus:outline-none focus:border-emerald-500"
                      >
                        <option value="">— 不设置 —</option>
                        <option value="report-all">report-all</option>
                        <option value="report-all-tagged">report-all-tagged</option>
                        <option value="trim">trim</option>
                        <option value="explicit">explicit</option>
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-center text-text-muted text-sm border border-dashed border-line-soft rounded-xl h-72">
                    <span>此形态无 filter 参数</span>
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-4 border-t border-line-soft">
                <button
                  onClick={handleBuild}
                  disabled={loading}
                  className="px-6 py-3 bg-gradient-to-r from-emerald-600 to-teal-700 hover:from-emerald-700 hover:to-teal-800 text-white font-medium rounded-xl shadow-lg hover:shadow-xl transition-all disabled:opacity-50 flex items-center space-x-2"
                >
                  {loading ? (
                    <><div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white" /><span>生成 XML...</span></>
                  ) : (
                    <><span>生成 XML</span><svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg></>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* 第 3 步：预览与校验 */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="text-sm text-text-muted">
                  <span className="font-mono text-text-soft">{module}.{root}</span> · {wrap}
                </div>
                <button onClick={() => setStep(2)} className="text-xs text-text-muted hover:text-text underline">← 返回编辑</button>
              </div>

              {warnings.length > 0 && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/40 text-amber-400 text-sm">
                  <p className="font-medium mb-1">⚠ {warnings.length} 条校验告警（非阻断）</p>
                  <ul className="list-disc list-inside space-y-0.5 text-amber-400/90">
                    {warnings.map((w, i) => (
                      <li key={i}>{w.message}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-text-soft mb-2">生成的 XML</label>
                <div className="h-80 rounded-xl overflow-hidden border border-line">
                  <Editor
                    height="100%"
                    defaultLanguage="xml"
                    value={xml}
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
              </div>

              <div className="flex flex-col sm:flex-row sm:justify-end gap-3 pt-4 border-t border-line-soft">
                <button
                  onClick={handleInsert}
                  className="px-5 py-2.5 bg-elevated/60 hover:bg-hover text-text-soft hover:text-text font-medium rounded-xl border border-line-soft transition-all flex items-center justify-center space-x-2"
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" /></svg>
                  <span>插入到请求编辑器</span>
                </button>
                <button
                  onClick={handleSend}
                  disabled={!selectedDeviceId}
                  className="px-5 py-2.5 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white font-medium rounded-xl shadow-lg transition-all disabled:opacity-50 flex items-center justify-center space-x-2"
                  title={selectedDeviceId ? `发送到 ${selectedDeviceId}` : '请先选择已连接设备'}
                >
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
                  <span>直接发送</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default YangGeneratorModal;
