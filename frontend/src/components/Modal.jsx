/**
 * Modal — 共享模态框基础组件。
 *
 * 统一三个模态（ConnectionManager / HeartbeatHistoryModal / YangGeneratorModal）
 * 重复的遮罩 + 面板结构、Esc 关闭、点击外部关闭、进入动画。
 *
 * 顶部装饰条 + 标题区由 header prop 渲染（保持各模态自己的图标/标题自由度），
 * 关闭按钮内置。children 为模态主体（可滚动）。
 */
import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { cn } from '../utils/cn';
import { useI18n } from '../context/I18nContext';

const SIZES = {
  sm: 'max-w-md',
  md: 'max-w-2xl',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
};

export default function Modal({
  show = true,
  onClose,
  header,            // ReactNode：图标 + 标题区，渲染在顶部
  children,
  footer,            // ReactNode：底部固定栏（可选）
  size = 'lg',       // sm | md | lg | xl
  headerAccent = 'bg-gradient-to-br from-blue-500 to-indigo-600',
  headerIcon,        // lucide 图标组件
  closeOnBackdrop = true,
  className,
}) {
  const { t } = useI18n();
  // Esc 关闭
  useEffect(() => {
    if (!show) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    // 打开时锁滚动（body 本身 overflow:hidden，这里防止聚焦类组件越界）
    return () => window.removeEventListener('keydown', onKey);
  }, [show, onClose]);

  if (!show) return null;

  const Icon = headerIcon;

  return (
    <div
      className={cn(
        'modal-overlay fixed inset-0 z-50 flex items-center justify-center p-4',
        'bg-black/55 backdrop-blur-md',
      )}
      onMouseDown={(e) => {
        // 用 mousedown 而非 click，避免在面板内拖选文本释放到遮罩时误关
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'modal-panel relative flex flex-col w-full overflow-hidden',
          'bg-surface border border-line rounded-2.5xl shadow-xl',
          'max-h-[90vh]',
          SIZES[size] || size,
          className,
        )}
      >
        {/* 顶部装饰渐变条 */}
        <div className="h-1 w-full bg-gradient-to-r from-accent via-indigo-500 to-purple-500 opacity-80" />

        {/* 标题区 */}
        {header && (
          <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-line/70 bg-surface">
            <div className="flex items-center gap-3 min-w-0">
              {Icon && (
                <div className={cn(
                  'flex items-center justify-center w-10 h-10 rounded-xl shrink-0 text-white shadow-sm',
                  headerAccent,
                )}>
                  <Icon className="h-5 w-5" strokeWidth={2.2} />
                </div>
              )}
              <div className="min-w-0">{header}</div>
            </div>
            <button
              onClick={onClose}
              className="shrink-0 p-2 rounded-lg text-text-muted hover:text-text hover:bg-hover transition-colors"
              title={t('common.closeEsc')}
              aria-label={t('common.close')}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        )}

        {/* 主体 */}
        <div className="flex-1 overflow-y-auto p-6">
          {children}
        </div>

        {/* 底部固定栏（可选） */}
        {footer && (
          <div className="px-6 py-4 border-t border-line/70 bg-surface/60">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
