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
 * 遮罩 / Esc 关闭 / 点击外部关闭 / 进入动画 / 顶部装饰条均由共享 Modal 基础组件提供。
 * 后端 API 见 utils/yangApi.js。
 */

import React, { useState, useEffect, useCallback } from 'react';
import Editor from '@monaco-editor/react';
import {
  Sparkles, ArrowRight, Code2, Send, Download, AlertTriangle,
  ArrowLeft,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import * as yangApi from '../utils/yangApi';
import Modal from './Modal';
import Button from './Button';
import SearchableSelect from './SearchableSelect';
import { cn } from '../utils/cn';

const WRAPS = [
  { value: 'edit-config', label: 'edit-config' },
  { value: 'get-config', label: 'get-config' },
  { value: 'get', label: 'get' },
  { value: 'rpc', label: 'rpc' },
  { value: 'bare', label: 'bare' },
];

// wrap value → 翻译 key（描述走 i18n，label 是协议术语保留英文）
const WRAP_DESC_KEY = {
  'edit-config': 'yanggen.wrapEditConfig',
  'get-config': 'yanggen.wrapGetConfig',
  'get': 'yanggen.wrapGet',
  'rpc': 'yanggen.wrapRpc',
  'bare': 'yanggen.wrapBare',
};

const TARGETS = ['running', 'candidate', 'startup'];

const YangGeneratorModal = ({ show, onClose, onInsert, onSend, selectedDeviceId }) => {
  const { theme } = useTheme();
  const { t } = useI18n();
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

  if (!show) return null;

  const ready = status && status.enabled && status.ready;
  const needsFilter = wrap === 'get-config' || wrap === 'get';

  // 第 1 步 → 第 2 步：生成骨架模板
  const handleGenerateTemplate = async () => {
    if (!module || !root) {
      setError(t('yanggen.selectModuleRoot'));
      return;
    }
    setLoading(true);
    setError('');
    try {
      const tpl = await yangApi.buildTemplate({ module, root });
      const tplJson = JSON.stringify(tpl.data || {}, null, 2);
      // edit-config/rpc/bare 编辑 data；get-config/get 的 data 字段后端不用，
      // 真正生效的是 filter，所以把骨架填进 filter 编辑器，让用户直接在
      // filter 里裁剪选择子树（含 content match 节点）。
      if (needsFilter) {
        setFilterMode('subtree');
        setFilterText(tplJson);
        setData('{}');
      } else {
        setData(tplJson);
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
        throw new Error(t('yanggen.dataJsonParseFail') + e.message);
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
            throw new Error(t('yanggen.filterJsonParseFail') + e.message);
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

  // 顶部 Stepper（右上角，header 内右侧）
  const Stepper = (
    <div className="hidden md:flex items-center gap-2">
      {[1, 2, 3].map((s) => (
        <div key={s} className="flex items-center">
          <div className={cn(
            'w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold transition-colors',
            step >= s ? 'bg-emerald-600 text-white' : 'bg-elevated text-text-muted'
          )}>{s}</div>
          {s < 3 && (
            <div className={cn('w-8 h-0.5', step > s ? 'bg-emerald-600' : 'bg-line-soft')} />
          )}
        </div>
      ))}
    </div>
  );

  return (
    <Modal
      show={show}
      onClose={onClose}
      size="xl"
      className="max-w-6xl"
      headerIcon={Sparkles}
      headerAccent="bg-gradient-to-br from-emerald-500 to-teal-600"
      header={
        <div className="flex-1 min-w-0 flex items-center justify-between gap-4 pr-2">
          <div className="min-w-0">
            <h2 className="text-xl font-bold text-text">{t('yanggen.title')}</h2>
            <p className="text-sm text-text-muted truncate">
              {ready
                ? t('yanggen.statusReady', { n: status.moduleCount || 0 })
                : (statusError || (status && !status.enabled ? t('yanggen.statusDisabled') : t('yanggen.statusNotReady')))}
            </p>
          </div>
          {Stepper}
        </div>
      }
    >
      {/* 未就绪提示 */}
      {!ready && (
        <div className="mb-4 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-sm flex gap-2">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium mb-1">{t('yanggen.notReadyTitle')}</p>
            <p className="text-amber-400/80">{statusError || t('yanggen.notReadyHint')}</p>
            {status && status.modelsDirExists === false && (
              <p className="text-amber-400/80 mt-1">{t('yanggen.modelsDirMissing')}{status.modelsDir}</p>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="mb-4 p-4 rounded-xl bg-red-500/10 border border-red-500/30 text-red-400 text-sm break-all flex gap-2">
          <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* 第 1 步：选模型与节点 */}
      {step === 1 && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.module')}</label>
              <SearchableSelect
                value={module}
                onChange={setModule}
                options={modules}
                placeholder={t('yanggen.selectModule')}
                emptyText={t('yanggen.noMatch')}
                disabled={!ready}
                ariaLabel={t('yanggen.module')}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.root')}</label>
              <SearchableSelect
                value={root}
                onChange={setRoot}
                options={roots.map((r) => ({ value: r.name, label: `${r.name} (${r.kind})` }))}
                placeholder={t('yanggen.selectRoot')}
                emptyText={t('yanggen.noMatch')}
                disabled={!roots.length}
                ariaLabel={t('yanggen.root')}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.wrap')}</label>
              <SearchableSelect
                value={wrap}
                onChange={setWrap}
                options={WRAPS}
                ariaLabel={t('yanggen.wrap')}
              />
            </div>
          </div>
          <p className="text-xs text-text-muted">{WRAP_DESC_KEY[wrap] ? t(WRAP_DESC_KEY[wrap]) : ''}</p>

          {(wrap === 'edit-config' || wrap === 'get-config') && (
            <div>
              <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.target')}</label>
              <SearchableSelect
                value={target}
                onChange={setTarget}
                options={TARGETS}
                ariaLabel={t('yanggen.target')}
                className="max-w-[12rem]"
              />
            </div>
          )}

          <div className="flex justify-end pt-4 border-t border-line-soft/70">
            <Button
              variant="success"
              size="lg"
              iconRight={ArrowRight}
              loading={loading}
              disabled={!module || !root || loading || !ready}
              onClick={handleGenerateTemplate}
            >
              {loading ? t('yanggen.generatingTpl') : t('yanggen.generateTpl')}
            </Button>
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
            <button
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> {t('yanggen.backToSelect')}
            </button>
          </div>

          <div className={cn('grid gap-4', needsFilter ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2')}>
            {!needsFilter && (
              <div>
                <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.dataJson')}</label>
                <div className="h-[420px] rounded-xl overflow-hidden border border-line/70">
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
            )}

            {needsFilter ? (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="text-sm font-medium text-text-soft">filter {t('yanggen.dataJson')}</label>
                  <div className="flex items-center bg-elevated/50 rounded-lg p-0.5 border border-line-soft/40">
                    <button
                      onClick={() => { setFilterMode('subtree'); setFilterText(filterMode === 'subtree' ? filterText : '{}'); }}
                      className={cn(
                        'px-3 py-1 text-xs rounded-md transition-colors',
                        filterMode === 'subtree' ? 'bg-emerald-600 text-white' : 'text-text-soft hover:text-text'
                      )}
                    >subtree</button>
                    <button
                      onClick={() => { setFilterMode('xpath'); setFilterText(filterMode === 'xpath' ? filterText : ''); }}
                      className={cn(
                        'px-3 py-1 text-xs rounded-md transition-colors',
                        filterMode === 'xpath' ? 'bg-emerald-600 text-white' : 'text-text-soft hover:text-text'
                      )}
                    >xpath</button>
                  </div>
                </div>
                <div className="h-[360px] rounded-xl overflow-hidden border border-line/70">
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
                  <label className="block text-xs font-medium text-text-muted mb-1">{t('yanggen.withDefaults')}</label>
                  <SearchableSelect
                    value={withDefaults}
                    onChange={setWithDefaults}
                    options={[
                      { value: '', label: t('yanggen.withDefaultsNone') },
                      { value: 'report-all', label: 'report-all' },
                      { value: 'report-all-tagged', label: 'report-all-tagged' },
                      { value: 'trim', label: 'trim' },
                      { value: 'explicit', label: 'explicit' },
                    ]}
                    ariaLabel={t('yanggen.withDefaults')}
                    className="max-w-[12rem] text-sm"
                  />
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center text-text-muted text-sm border border-dashed border-line-soft/70 rounded-xl h-[420px]">
                <span>{t('yanggen.noFilter')}</span>
              </div>
            )}
          </div>

          <div className="flex justify-end pt-4 border-t border-line-soft/70">
            <Button
              variant="success"
              size="lg"
              icon={Code2}
              loading={loading}
              disabled={loading}
              onClick={handleBuild}
            >
              {loading ? t('yanggen.generatingXml') : t('yanggen.generateXml')}
            </Button>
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
            <button
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> {t('yanggen.backToEdit')}
            </button>
          </div>

          {warnings.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400 text-sm flex gap-2">
              <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-medium mb-1">{t('yanggen.warnings', { n: warnings.length })}</p>
                <ul className="list-disc list-inside space-y-0.5 text-amber-400/90">
                  {warnings.map((w, i) => (
                    <li key={i}>{w.message}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-text-soft mb-2">{t('yanggen.generatedXml')}</label>
            <div className="h-[460px] rounded-xl overflow-hidden border border-line/70">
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

          <div className="flex flex-col sm:flex-row sm:justify-end gap-3 pt-4 border-t border-line-soft/70">
            <Button
              variant="secondary"
              size="lg"
              icon={Download}
              onClick={handleInsert}
            >
              {t('yanggen.insertToEditor')}
            </Button>
            <Button
              variant="success"
              size="lg"
              icon={Send}
              onClick={handleSend}
              disabled={!selectedDeviceId}
              title={selectedDeviceId ? t('yanggen.sendTo', { id: selectedDeviceId }) : t('yanggen.selectDeviceFirst')}
            >
              {t('yanggen.sendDirectly')}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
};

export default YangGeneratorModal;
