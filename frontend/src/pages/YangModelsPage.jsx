import React, { useState, useEffect, useRef, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import io from 'socket.io-client';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import * as yangApi from '../utils/yangApi';
import {
  Boxes, RefreshCw, Loader2, Download, Eye, AlertTriangle, X, Package, HardDriveDownload, Search, GitBranch,
} from 'lucide-react';
import { cn } from '../utils/cn';
import YangSchemaTreeModal from '../components/YangSchemaTreeModal';

const formatBytes = (n) => {
  if (!n) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
};

// 设备 YANG 模型查看 / 下载页面。
// 文件来源：<MODELS_DIR>/devices/<id>/*.yang（已从设备 get-schema 拉取落盘），
// 可选并入 <MODELS_DIR>/*.yang 的 IETF/IANA 共享标准库。直接读磁盘，不回设备拉。
const YangModelsPage = ({ selectedDeviceId }) => {
  const { theme } = useTheme();
  const { t } = useI18n();
  const [includeShared, setIncludeShared] = useState(false);
  const [models, setModels] = useState([]);
  const [imported, setImported] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // 从设备拉取模型的进度（socket 推送）
  const [fetching, setFetching] = useState(false);
  const [fetchPhase, setFetchPhase] = useState('');
  const [fetchMsg, setFetchMsg] = useState('');
  const [fetchCurrent, setFetchCurrent] = useState(0);
  const [fetchTotal, setFetchTotal] = useState(0);
  const socketRef = useRef(null);

  // 查看弹窗
  const [viewFile, setViewFile] = useState(null); // { filename, source, gotoLine? }
  const [viewContent, setViewContent] = useState('');
  const [viewLoading, setViewLoading] = useState(false);
  const [viewError, setViewError] = useState('');
  const editorRef = useRef(null); // Monaco editor 实例，用于跳转到指定行

  // schema 树可视化弹窗
  const [treeModule, setTreeModule] = useState(null); // 正在可视化的模块名
  const [treeData, setTreeData] = useState(null); // {module, tree}
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState('');

  // 全文搜索
  const [searchScope, setSearchScope] = useState('device'); // 'device' | 'shared'
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchTruncated, setSearchTruncated] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');

  const loadModels = useCallback(async () => {
    if (!selectedDeviceId) return;
    setLoading(true);
    setError('');
    try {
      const { data, imported: imp } = await yangApi.listDeviceModels(selectedDeviceId, includeShared);
      setModels(data);
      setImported(imp);
    } catch (e) {
      setError(e.message);
      setModels([]);
      setImported(false);
    } finally {
      setLoading(false);
    }
  }, [selectedDeviceId, includeShared]);

  // 切设备 / 切共享开关 → 重新拉列表
  useEffect(() => {
    loadModels();
  }, [loadModels]);

  // 切设备 / 切搜索范围 → 清空旧搜索结果（范围变了，旧命中不再适用）
  useEffect(() => {
    setSearchResults([]);
    setSearchTruncated(false);
    setSearchError('');
  }, [selectedDeviceId, searchScope]);

  // socket 监听导入进度，按 connectionId = selectedDeviceId 过滤
  useEffect(() => {
    if (!selectedDeviceId) return;
    const sock = io();
    socketRef.current = sock;
    sock.on('schemaImportProgress', (payload) => {
      if (!payload || payload.connectionId !== selectedDeviceId) return;
      setFetchPhase(payload.phase || '');
      if (typeof payload.message === 'string') setFetchMsg(payload.message);
      if (typeof payload.current === 'number') setFetchCurrent(payload.current);
      if (typeof payload.total === 'number') setFetchTotal(payload.total);
      if (payload.phase === 'done' || payload.phase === 'error') {
        setFetching(false);
        if (payload.phase === 'done') loadModels();
      }
    });
    return () => {
      sock.disconnect();
      socketRef.current = null;
    };
  }, [selectedDeviceId, loadModels]);

  const handleFetchFromDevice = async () => {
    if (!selectedDeviceId) return;
    setFetching(true);
    setFetchPhase('list');
    setFetchMsg('');
    setFetchCurrent(0);
    setFetchTotal(0);
    setError('');
    try {
      await yangApi.importFromDevice(selectedDeviceId);
      // 进度主要靠 socket，这里不重复刷新；done 时会触发 loadModels
    } catch (e) {
      setFetching(false);
      setError(e.message);
    }
  };

  const handleDownloadZip = () => {
    if (!selectedDeviceId || import.meta.env.VITE_DEMO === 'true') return;
    const url = yangApi.deviceModelsZipUrl(selectedDeviceId, includeShared);
    const a = document.createElement('a');
    a.href = url;
    a.download = `yang-models-${selectedDeviceId}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleDownloadSingle = async (file) => {
    try {
      const text = await yangApi.getDeviceModelFile(selectedDeviceId, file.filename, file.source);
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleView = async (file) => {
    setViewFile(file);
    setViewContent('');
    setViewError('');
    setViewLoading(true);
    try {
      const text = await yangApi.getDeviceModelFile(selectedDeviceId, file.filename, file.source);
      setViewContent(text);
    } catch (e) {
      setViewError(e.message);
    } finally {
      setViewLoading(false);
    }
  };

  // schema 树可视化：file.name 即模块名（module@rev.yang 解析后的 name）
  const handleVisualize = async (file) => {
    setTreeModule(file.name);
    setTreeData(null);
    setTreeError('');
    setTreeLoading(true);
    try {
      const data = await yangApi.getSchemaTree(file.name);
      setTreeData(data);
    } catch (e) {
      setTreeError(e.message);
    } finally {
      setTreeLoading(false);
    }
  };

  // 点击搜索命中项：打开该文件并跳到对应行
  const handleSearchHitClick = async (hit) => {
    await handleView({ filename: hit.filename, source: hit.source, gotoLine: hit.line });
  };

  // 执行全文搜索
  const handleSearch = async (e) => {
    e && e.preventDefault();
    if (!selectedDeviceId) return;
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchTruncated(false);
      setSearchError('');
      return;
    }
    setSearching(true);
    setSearchError('');
    try {
      const { data, truncated } = await yangApi.searchDeviceModels(selectedDeviceId, searchScope, q);
      setSearchResults(data);
      setSearchTruncated(truncated);
    } catch (err) {
      setSearchError(err.message);
      setSearchResults([]);
      setSearchTruncated(false);
    } finally {
      setSearching(false);
    }
  };

  const clearSearch = () => {
    setSearchQuery('');
    setSearchResults([]);
    setSearchTruncated(false);
    setSearchError('');
  };

  // Monaco 加载后存实例；若当前查看带 gotoLine，跳到该行
  const handleEditorMount = (editor) => {
    editorRef.current = editor;
  };

  // 内容加载完成且带 gotoLine → 跳到该行。Monaco onMount 只在挂载时触发一次，
  // 而文件内容是异步拉取的，挂载时 viewContent 可能还是空串，所以靠这个 effect 兜底。
  useEffect(() => {
    if (editorRef.current && viewContent && viewFile && viewFile.gotoLine) {
      const line = viewFile.gotoLine;
      editorRef.current.revealLineInCenter(line);
      editorRef.current.setPosition({ lineNumber: line, column: 1 });
      editorRef.current.focus();
    }
  }, [viewContent, viewFile]);

  if (!selectedDeviceId) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center p-8 card max-w-md">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-elevated/60 flex items-center justify-center text-text-muted">
            <Boxes className="h-8 w-8" strokeWidth={1.5} />
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">{t('yangmodels.selectDevice')}</h2>
          <p className="text-text-muted text-sm">{t('yangmodels.selectDeviceHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      {/* 标题区 */}
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center">
            <Boxes className="h-5 w-5" strokeWidth={2.1} />
          </div>
          <h2 className="text-[22px] font-semibold tracking-tight text-text">
            {t('yangmodels.title')}
          </h2>
        </div>

        {/* 工具栏 */}
        <div className="flex flex-wrap items-center gap-4 p-4 bg-surface/80 rounded-2xl border border-line/70 shadow-xs">
          <div className="flex-1 min-w-[180px]">
            <div className="text-sm font-medium text-text-soft mb-1">{t('yangmodels.selectedDevice')}</div>
            <div className="px-4 py-3 bg-app border border-line rounded-xl text-text-soft">{selectedDeviceId}</div>
          </div>

          <label className="flex items-center gap-2 cursor-pointer select-none py-3">
            <input
              type="checkbox"
              checked={includeShared}
              onChange={(e) => setIncludeShared(e.target.checked)}
              className="w-4 h-4 accent-emerald-500"
            />
            <span className="text-sm text-text-soft">{t('yangmodels.includeShared')}</span>
          </label>

          <button
            onClick={handleFetchFromDevice}
            disabled={fetching}
            className="btn btn-secondary btn-md"
            title={t('yangmodels.fetchFromDevice')}
          >
            {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDriveDownload className="h-4 w-4" strokeWidth={2.2} />}
            <span>{t('yangmodels.fetchFromDevice')}</span>
          </button>

          <button
            onClick={loadModels}
            disabled={loading || fetching}
            className="btn btn-secondary btn-md"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" strokeWidth={2.2} />}
            <span>{t('common.refresh')}</span>
          </button>

          <button
            onClick={handleDownloadZip}
            disabled={!models.length || fetching || import.meta.env.VITE_DEMO === 'true'}
            className="btn btn-primary btn-md"
            title={import.meta.env.VITE_DEMO === 'true' ? t('common.demoZipDisabled') : t('yangmodels.downloadZip')}
          >
            <Package className="h-4 w-4" strokeWidth={2.2} />
            <span>{t('yangmodels.downloadZip')}</span>
          </button>
        </div>

        {/* 全文搜索栏 */}
        <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2 mt-3 p-3 bg-surface/40 rounded-xl border border-line-soft/50">
          <div className="flex items-center gap-1.5">
            <Search className="h-4 w-4 text-text-muted shrink-0" strokeWidth={2} />
            <select
              value={searchScope}
              onChange={(e) => setSearchScope(e.target.value)}
              className="bg-app border border-line rounded-lg px-2 py-2 text-sm text-text-soft outline-none focus:border-emerald-500"
              title={t('yangmodels.searchScopeLabel')}
            >
              <option value="device">{t('yangmodels.searchScopeDevice')}</option>
              <option value="shared">{t('yangmodels.searchScopeShared')}</option>
            </select>
          </div>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t('yangmodels.searchPlaceholder')}
            className="flex-1 min-w-[160px] bg-app border border-line rounded-lg px-3 py-2 text-sm text-text outline-none focus:border-emerald-500"
          />
          <button type="submit" disabled={searching} className="btn btn-secondary btn-md">
            {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" strokeWidth={2.2} />}
            <span>{t('yangmodels.search')}</span>
          </button>
          {searchResults.length > 0 || searchQuery ? (
            <button type="button" onClick={clearSearch} className="btn btn-secondary btn-md">
              <X className="h-4 w-4" strokeWidth={2.2} />
              <span>{t('yangmodels.clearSearch')}</span>
            </button>
          ) : null}
        </form>
      </div>

      {/* 搜索结果面板 */}
      {searchResults.length > 0 || searching || searchError || (searchQuery.trim() && !searching && searchResults.length === 0) ? (
        <div className="mb-4 card p-4 max-h-[40vh] overflow-auto">
          <div className="flex items-center gap-2 mb-3">
            <div className="w-1 h-4 rounded-full bg-amber-500"></div>
            <h3 className="text-base font-semibold text-text-soft">
              {t('yangmodels.searchResults')}
              {searchResults.length > 0 && <span className="ml-2 text-text-muted text-sm">({searchResults.length})</span>}
            </h3>
          </div>
          {searching ? (
            <div className="flex items-center gap-2 text-text-muted text-sm py-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t('yangmodels.searching')}</span>
            </div>
          ) : searchError ? (
            <div className="flex items-start gap-2 text-red-600 text-sm py-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" strokeWidth={2} />
              <span className="break-all">{searchError}</span>
            </div>
          ) : searchResults.length === 0 ? (
            <p className="text-text-muted text-sm py-2">{t('yangmodels.searchEmpty')}</p>
          ) : (
            <>
              {searchTruncated && (
                <p className="text-amber-700 text-xs mb-2">{t('yangmodels.searchTruncated')}</p>
              )}
              <ul className="space-y-1">
                {searchResults.map((hit, idx) => (
                  <li key={`${hit.filename}-${hit.line}-${idx}`}>
                    <button
                      onClick={() => handleSearchHitClick(hit)}
                      className="w-full text-left flex items-start gap-2 px-2 py-1.5 rounded-lg hover:bg-elevated/40 transition-colors group"
                    >
                      <span
                        className={cn(
                          'px-1.5 py-0.5 rounded-full text-[10px] font-medium shrink-0 mt-0.5',
                          hit.source === 'device'
                            ? 'bg-emerald-500/15 text-emerald-700'
                            : 'bg-blue-500/15 text-blue-600'
                        )}
                      >
                        {hit.source === 'device' ? t('yangmodels.sourceDevice') : t('yangmodels.sourceShared')}
                      </span>
                      <span className="font-mono text-xs text-text-soft shrink-0">{hit.filename}</span>
                      <span className="font-mono text-xs text-amber-700 shrink-0">:{hit.line}</span>
                      <span className="font-mono text-xs text-text-muted truncate group-hover:text-text-soft">{hit.text.trim()}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}

      {/* 导入进度条 */}
      {fetching && (
        <div className="mb-4 p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/40">
          <div className="flex items-center justify-between mb-2 text-sm">
            <span className="text-emerald-700 font-medium">{t('yangmodels.fetching')}</span>
            {fetchTotal > 0 && (
              <span className="text-text-muted">{fetchCurrent} / {fetchTotal}</span>
            )}
          </div>
          {fetchTotal > 0 && (
            <div className="h-1.5 rounded-full bg-elevated/60 overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all"
                style={{ width: `${fetchTotal ? (fetchCurrent / fetchTotal) * 100 : 0}%` }}
              />
            </div>
          )}
          {fetchMsg && <p className="text-xs text-text-muted mt-2 break-all">{fetchMsg}</p>}
        </div>
      )}

      {/* 错误条 */}
      {error && (
        <div className="mb-4 flex items-start gap-2 p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-600 text-sm">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" strokeWidth={2} />
          <span className="break-all">{error}</span>
        </div>
      )}

      {/* 文件列表 */}
      <div className="flex-1 card p-6 flex flex-col min-h-0">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <div className="w-1 h-4 rounded-full bg-emerald-500"></div>
            <h3 className="text-lg font-semibold text-text-soft">
              {t('yangmodels.fileList')}
              {models.length > 0 && <span className="ml-2 text-text-muted text-sm">({models.length})</span>}
            </h3>
          </div>
        </div>

        {loading ? (
          <div className="flex flex-col items-center justify-center flex-1 text-text-muted gap-3">
            <Loader2 className="h-10 w-10 text-emerald-700 animate-spin" />
            <span className="text-lg">{t('common.loading')}</span>
          </div>
        ) : models.length === 0 ? (
          <div className="flex flex-col items-center justify-center flex-1 text-text-muted gap-4 py-12">
            <Boxes className="h-12 w-12 text-text-muted/40" strokeWidth={1.5} />
            <div className="text-center">
              <p className="text-text-soft mb-1">{t('yangmodels.empty')}</p>
              <p className="text-sm text-text-muted">{t('yangmodels.emptyHint')}</p>
            </div>
            <button onClick={handleFetchFromDevice} disabled={fetching} className="btn btn-primary btn-md">
              {fetching ? <Loader2 className="h-4 w-4 animate-spin" /> : <HardDriveDownload className="h-4 w-4" strokeWidth={2.2} />}
              <span>{t('yangmodels.fetchFromDevice')}</span>
            </button>
          </div>
        ) : (
          <div className="flex-1 overflow-auto -mx-2">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface">
                <tr className="text-left text-text-muted border-b border-line-soft">
                  <th className="px-3 py-2 font-medium">{t('yangmodels.fileName')}</th>
                  <th className="px-3 py-2 font-medium">{t('yangmodels.revision')}</th>
                  <th className="px-3 py-2 font-medium">{t('yangmodels.size')}</th>
                  <th className="px-3 py-2 font-medium">{t('yangmodels.source')}</th>
                  <th className="px-3 py-2 font-medium text-right">{t('yangmodels.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {models.map((f) => (
                  <tr
                    key={`${f.source}-${f.filename}`}
                    className="border-b border-line-soft/50 hover:bg-elevated/30 transition-colors"
                  >
                    <td className="px-3 py-2 font-mono text-text-soft break-all">{f.name}</td>
                    <td className="px-3 py-2 font-mono text-text-muted">{f.revision || '-'}</td>
                    <td className="px-3 py-2 text-text-muted">{formatBytes(f.size)}</td>
                    <td className="px-3 py-2">
                      <span
                        className={cn(
                          'px-2 py-0.5 rounded-full text-xs font-medium',
                          f.source === 'device'
                            ? 'bg-emerald-500/15 text-emerald-700'
                            : 'bg-blue-500/15 text-blue-600'
                        )}
                      >
                        {f.source === 'device' ? t('yangmodels.sourceDevice') : t('yangmodels.sourceShared')}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          onClick={() => handleView(f)}
                          className="btn btn-secondary btn-sm"
                          title={t('yangmodels.view')}
                        >
                          <Eye className="h-3.5 w-3.5" strokeWidth={2.2} />
                        </button>
                        <button
                          onClick={() => handleVisualize(f)}
                          className="btn btn-secondary btn-sm"
                          title={t('yangmodels.visualize')}
                        >
                          <GitBranch className="h-3.5 w-3.5" strokeWidth={2.2} />
                        </button>
                        <button
                          onClick={() => handleDownloadSingle(f)}
                          className="btn btn-secondary btn-sm"
                          title={t('yangmodels.download')}
                        >
                          <Download className="h-3.5 w-3.5" strokeWidth={2.2} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* 文件查看弹窗 */}
      {viewFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4 fade-in">
          <div className="bg-surface rounded-2xl border border-line shadow-2xl w-full max-w-4xl h-[80vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-line-soft">
              <div className="flex items-center gap-2 min-w-0">
                <Eye className="h-5 w-5 text-emerald-700 shrink-0" strokeWidth={2.2} />
                <span className="font-mono text-text-soft truncate">{viewFile.filename}</span>
                {viewFile.gotoLine && (
                  <span className="font-mono text-xs text-amber-700 shrink-0">:{viewFile.gotoLine}</span>
                )}
                <span
                  className={cn(
                    'px-2 py-0.5 rounded-full text-xs font-medium shrink-0',
                    viewFile.source === 'device'
                      ? 'bg-emerald-500/15 text-emerald-700'
                      : 'bg-blue-500/15 text-blue-600'
                  )}
                >
                  {viewFile.source === 'device' ? t('yangmodels.sourceDevice') : t('yangmodels.sourceShared')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleDownloadSingle(viewFile)}
                  className="btn btn-secondary btn-sm"
                  title={t('yangmodels.download')}
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={2.2} />
                </button>
                <button onClick={() => setViewFile(null)} className="btn btn-secondary btn-sm">
                  <X className="h-3.5 w-3.5" strokeWidth={2.2} />
                  {t('common.close')}
                </button>
              </div>
            </div>
            <div className="flex-1 min-h-0 p-2">
              {viewLoading ? (
                <div className="flex flex-col items-center justify-center h-full text-text-muted gap-3">
                  <Loader2 className="h-8 w-8 text-emerald-700 animate-spin" />
                  <span>{t('common.loading')}</span>
                </div>
              ) : viewError ? (
                <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/40 text-red-600 text-sm break-all">
                  {viewError}
                </div>
              ) : (
                <Editor
                  height="100%"
                  defaultLanguage="yaml"
                  value={viewContent}
                  theme={monacoThemeId(theme)}
                  beforeMount={registerMonacoThemes}
                  onMount={handleEditorMount}
                  options={{
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    wordWrap: 'on',
                    readOnly: true,
                    fontSize: 13,
                    lineNumbers: 'on',
                    automaticLayout: true,
                    padding: { top: 12, bottom: 12 },
                  }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* schema 树可视化弹窗 */}
      <YangSchemaTreeModal
        show={!!treeModule}
        onClose={() => setTreeModule(null)}
        module={treeModule}
        treeData={treeData}
        loading={treeLoading}
        error={treeError}
      />
    </div>
  );
};

export default YangModelsPage;
