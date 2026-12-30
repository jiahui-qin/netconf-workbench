/**
 * YangSchemaTreeModal — YANG 模块 schema 树可视化弹窗。
 *
 * 接收后端 /device-models/schema-tree 返回的 {module, tree} 结构，把整棵
 * SchemaNode 树渲染成可折叠的层级视图，右侧固定一个详情面板展示选中节点的
 * description / type / keys / namespace / config-state / augment 来源。
 *
 * augment 标注：节点 module_name 与父节点不同（且非根层）即为外部 aug 进来
 * 的节点（pyang 已把 augment 合并进 i_children，i_module 指向发起方模块），
 * 前端给紫色「aug」徽章 + tooltip 标出来源模块。
 */
import { useState, useEffect, useCallback } from 'react';
import {
  GitBranch, ChevronRight, ChevronDown, Box, List as ListIcon,
  Circle, Layers, Send, AlertTriangle, Loader2,
} from 'lucide-react';
import Modal from './Modal';
import { useI18n } from '../context/I18nContext';
import { cn } from '../utils/cn';

// 按 kind 选图标
const KIND_ICON = {
  container: Box,
  list: ListIcon,
  leaf: Circle,
  'leaf-list': Layers,
  rpc: Send,
};

// 递归收集一棵子树下所有 container/list 节点的路径，用于展开/收起全部。
// 返回 Set<string>，元素是节点唯一路径（从根到该节点的 name 序列）。
function collectExpandablePaths(node, basePath = '', acc = new Set()) {
  const childKeys = Object.keys(node.children || {});
  if (childKeys.length === 0) return acc;
  for (const [name, child] of Object.entries(node.children)) {
    if (child.kind === 'container' || child.kind === 'list') {
      const p = basePath + '/' + name;
      acc.add(p);
      collectExpandablePaths(child, p, acc);
    }
  }
  return acc;
}

// 单个树节点行
function TreeNode({ node, path, parentModule, defaultOpen, expanded, onToggle, onSelect, selectedPath, rootModule }) {
  const { t } = useI18n();
  const childNames = Object.keys(node.children || {});
  const hasChildren = childNames.length > 0;
  const isOpen = expanded.has(path);

  const Icon = KIND_ICON[node.kind] || Circle;
  const isAugmented = parentModule && node.module_name && node.module_name !== parentModule;
  const isState = node.is_config === false;

  const handleClickRow = () => {
    onSelect(node, path);
    if (hasChildren) onToggle(path);
  };

  const handleToggle = (e) => {
    e.stopPropagation();
    onToggle(path);
  };

  return (
    <div>
      <div
        onClick={handleClickRow}
        className={cn(
          'flex items-center gap-1.5 px-2 py-1 rounded-lg cursor-pointer transition-colors group',
          selectedPath === path
            ? 'bg-emerald-500/15 text-emerald-700'
            : 'hover:bg-elevated/40 text-text-soft',
        )}
      >
        {/* 展开/收起箭头 */}
        {hasChildren ? (
          <button
            onClick={handleToggle}
            className="shrink-0 p-0.5 rounded hover:bg-hover transition-colors"
            tabIndex={-1}
          >
            {isOpen
              ? <ChevronDown className="h-3.5 w-3.5 text-text-muted" strokeWidth={2.2} />
              : <ChevronRight className="h-3.5 w-3.5 text-text-muted" strokeWidth={2.2} />}
          </button>
        ) : (
          <span className="w-[22px] shrink-0" />
        )}

        {/* kind 图标 */}
        <Icon
          className={cn(
            'h-4 w-4 shrink-0',
            node.kind === 'rpc' ? 'text-amber-700'
              : node.kind === 'list' ? 'text-blue-600'
              : node.kind === 'leaf' || node.kind === 'leaf-list' ? 'text-text-muted'
              : 'text-emerald-700',
          )}
          strokeWidth={2}
        />

        {/* 节点名 */}
        <span className="font-mono text-sm truncate">{node.name}</span>

        {/* 徽章区 */}
        {node.kind === 'list' && node.keys && node.keys.length > 0 && (
          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-blue-500/15 text-blue-600">
            {t('yangmodels.keyLeaves')}: {node.keys.join(', ')}
          </span>
        )}
        {isAugmented && (
          <span
            className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-purple-500/15 text-violet-600"
            title={t('yangmodels.augmentFrom', { module: node.module_name })}
          >
            aug
          </span>
        )}
        {isState && (
          <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
            {t('yangmodels.configFalse')}
          </span>
        )}
        {node.type && (
          <span className="shrink-0 font-mono text-[11px] text-text-muted truncate">
            {node.type.name}
            {node.type.enums && node.type.enums.length > 0
              ? ` (${node.type.enums.slice(0, 3).join('|')}${node.type.enums.length > 3 ? '…' : ''})`
              : ''}
          </span>
        )}
      </div>

      {/* 子节点 */}
      {hasChildren && isOpen && (
        <div className="ml-4 border-l border-line-soft/50 pl-1">
          {childNames.map((name) => (
            <TreeNode
              key={name}
              node={node.children[name]}
              path={path + '/' + name}
              parentModule={node.module_name}
              defaultOpen={false}
              expanded={expanded}
              onToggle={onToggle}
              onSelect={onSelect}
              selectedPath={selectedPath}
              rootModule={rootModule}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// 右侧详情面板
function NodeDetail({ node }) {
  const { t } = useI18n();
  if (!node) {
    return (
      <div className="h-full flex items-center justify-center p-6 text-center">
        <p className="text-sm text-text-muted">{t('yangmodels.selectNodeHint')}</p>
      </div>
    );
  }

  const Row = ({ label, children }) => (
    <div className="mb-3">
      <div className="text-[11px] uppercase tracking-wide text-text-muted mb-0.5">{label}</div>
      <div className="text-sm text-text-soft break-all">{children || '—'}</div>
    </div>
  );

  return (
    <div className="p-4 overflow-y-auto h-full">
      <div className="mb-4">
        <div className="flex items-center gap-2 mb-1">
          {(() => {
            const Icon = KIND_ICON[node.kind] || Circle;
            return <Icon className="h-4 w-4 text-emerald-700 shrink-0" strokeWidth={2} />;
          })()}
          <span className="font-mono text-base font-semibold text-text">{node.name}</span>
        </div>
        <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-elevated/60 text-text-muted">
          {node.kind}
        </span>
      </div>

      <Row label={t('yangmodels.moduleLabel')}>
        {node.module_name}
      </Row>
      <Row label={t('yangmodels.namespace')}>
        <span className="font-mono text-xs">{node.namespace}</span>
      </Row>
      <Row label={t('yangmodels.nodeType')}>
        <span
          className={cn(
            'px-2 py-0.5 rounded-full text-xs font-medium',
            node.is_config
              ? 'bg-emerald-500/15 text-emerald-700'
              : 'bg-slate-100 text-slate-600 border border-slate-200',
          )}
        >
          {node.is_config ? t('yangmodels.configTrue') : t('yangmodels.configFalse')}
        </span>
      </Row>
      {node.keys && node.keys.length > 0 && (
        <Row label={t('yangmodels.keyLeaves')}>
          <span className="font-mono text-xs">{node.keys.join(', ')}</span>
        </Row>
      )}
      {node.type && (
        <Row label={t('yangmodels.nodeType')}>
          <div>
            <span className="font-mono text-xs text-text-soft">{node.type.name}</span>
            {node.type.identity_base_module && (
              <div className="font-mono text-[11px] text-text-muted mt-0.5">
                base: {node.type.identity_base_module}
              </div>
            )}
            {node.type.enums && node.type.enums.length > 0 && (
              <div className="flex flex-wrap gap-1 mt-1">
                {node.type.enums.map((e) => (
                  <span key={e} className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-elevated/50 text-text-muted">
                    {e}
                  </span>
                ))}
              </div>
            )}
          </div>
        </Row>
      )}
      <div className="mt-4 pt-4 border-t border-line-soft/50">
        <div className="text-[11px] uppercase tracking-wide text-text-muted mb-1">description</div>
        {node.description ? (
          <p className="text-sm text-text-soft whitespace-pre-wrap break-words leading-relaxed">
            {node.description}
          </p>
        ) : (
          <p className="text-sm text-text-muted italic">{t('yangmodels.noDescription')}</p>
        )}
      </div>
    </div>
  );
}

export default function YangSchemaTreeModal({ show, onClose, module, treeData, loading, error }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(() => new Set());
  const [selectedNode, setSelectedNode] = useState(null);
  const [selectedPath, setSelectedPath] = useState('');

  // 树数据变化时重置：默认展开第一层（根的直接子节点路径）
  const rootModule = treeData?.module || module || '';
  const tree = treeData?.tree;

  useEffect(() => {
    const init = new Set();
    if (tree) {
      // 第一层子节点路径形如 "/<name>"
      for (const name of Object.keys(tree.children || {})) {
        const child = tree.children[name];
        if (child.kind === 'container' || child.kind === 'list') {
          init.add('/' + name);
        }
      }
    }
    setExpanded(init);
    setSelectedNode(null);
    setSelectedPath('');
  }, [tree]);

  const handleToggle = useCallback((path) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const handleSelect = useCallback((node, path) => {
    setSelectedNode(node);
    setSelectedPath(path);
  }, []);

  const handleExpandAll = () => {
    if (!tree) return;
    setExpanded(collectExpandablePaths(tree));
  };

  const handleCollapseAll = () => {
    setExpanded(new Set());
  };

  const header = (
    <div>
      <h2 className="text-lg font-bold text-text">
        {t('yangmodels.schemaTreeTitle', { module: rootModule })}
      </h2>
      <p className="text-xs text-text-muted mt-0.5">{t('yangmodels.schemaTreeSubtitle')}</p>
    </div>
  );

  return (
    <Modal
      show={show}
      onClose={onClose}
      size="xl"
      headerIcon={GitBranch}
      headerAccent="bg-gradient-to-br from-emerald-500 to-teal-600"
      header={header}
      className="max-h-[88vh]"
    >
      {/* 主体：左树 + 右详情 */}
      <div className="flex gap-4 h-[70vh]">
        {/* 左侧树区 */}
        <div className="flex-1 flex flex-col min-w-0 border border-line-soft/60 rounded-xl overflow-hidden">
          {/* 工具栏 */}
          <div className="flex items-center gap-2 px-3 py-2 border-b border-line-soft/50 bg-surface/50 shrink-0">
            <button
              onClick={handleExpandAll}
              className="btn btn-secondary btn-sm"
              title={t('yangmodels.expandAll')}
            >
              <ChevronDown className="h-3.5 w-3.5" strokeWidth={2.2} />
              <span className="text-xs">{t('yangmodels.expandAll')}</span>
            </button>
            <button
              onClick={handleCollapseAll}
              className="btn btn-secondary btn-sm"
              title={t('yangmodels.collapseAll')}
            >
              <ChevronRight className="h-3.5 w-3.5" strokeWidth={2.2} />
              <span className="text-xs">{t('yangmodels.collapseAll')}</span>
            </button>
          </div>

          {/* 树内容 */}
          <div className="flex-1 overflow-y-auto p-2">
            {loading ? (
              <div className="flex flex-col items-center justify-center h-full text-text-muted gap-3">
                <Loader2 className="h-8 w-8 text-emerald-700 animate-spin" />
                <span className="text-sm">{t('yangmodels.loadingTree')}</span>
              </div>
            ) : error ? (
              <div className="flex items-start gap-2 p-3 m-2 rounded-lg bg-red-500/10 border border-red-500/40 text-red-600 text-sm">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" strokeWidth={2} />
                <span className="break-all">{error}</span>
              </div>
            ) : !tree || Object.keys(tree.children || {}).length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-text-muted gap-2 py-8">
                <Box className="h-8 w-8 text-text-muted/40" strokeWidth={1.5} />
                <p className="text-sm">{t('yangmodels.treeEmpty')}</p>
              </div>
            ) : (
              <div>
                {/* 根节点标题（合成根，显示模块名） */}
                <div className="flex items-center gap-1.5 px-2 py-1 mb-1">
                  <Box className="h-4 w-4 text-emerald-700 shrink-0" strokeWidth={2} />
                  <span className="font-mono text-sm font-semibold text-text">{tree.name}</span>
                  <span className="text-[10px] text-text-muted">(module root)</span>
                </div>
                {/* 第一层子节点 */}
                <div className="ml-4 border-l border-line-soft/50 pl-1">
                  {Object.keys(tree.children).map((name) => (
                    <TreeNode
                      key={name}
                      node={tree.children[name]}
                      path={'/' + name}
                      parentModule={tree.module_name}
                      defaultOpen={true}
                      expanded={expanded}
                      onToggle={handleToggle}
                      onSelect={handleSelect}
                      selectedPath={selectedPath}
                      rootModule={rootModule}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 右侧详情面板 */}
        <div className="w-72 shrink-0 border border-line-soft/60 rounded-xl overflow-hidden bg-surface/30">
          <div className="px-4 py-2.5 border-b border-line-soft/50 bg-surface/50">
            <div className="w-1.5 h-4 rounded bg-gradient-to-b from-emerald-500 to-teal-500 inline-block align-middle mr-2"></div>
            <span className="text-sm font-semibold text-text-soft">{t('yangmodels.nodeDetail')}</span>
          </div>
          <div className="h-[calc(100%-2.75rem)]">
            <NodeDetail node={selectedNode} />
          </div>
        </div>
      </div>
    </Modal>
  );
}
