/**
 * Card — 共享卡片基础组件。
 *
 * 用 .card 组件类（index.css）统一外观：bg-surface / rounded-2xl / border / shadow-sm。
 * 支持可选 header（标题 + 描述 + 操作区）和 padding 控制。
 */
import React from 'react';
import { cn } from '../utils/cn';

export default function Card({
  children,
  className,
  header,        // ReactNode 或 { title, desc, icon, actions, accent }
  headerAccent,  // 左侧小色条颜色，如 'from-blue-500 to-indigo-500'
  bodyClassName,
  ...rest
}) {
  // header 可以是对象 { title, desc, icon, actions, accent } 或自定义 ReactNode
  const h = header && typeof header === 'object' && !React.isValidElement(header) ? header : null;

  return (
    <div className={cn('card flex flex-col', className)} {...rest}>
      {(h || (header && React.isValidElement(header))) && (
        <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
          {h ? (
            <div className="flex items-center gap-3 min-w-0">
              {(h.icon || h.accent) && (
                <div className={cn(
                  'flex items-center justify-center shrink-0',
                  h.accent ? 'w-1.5 h-7 rounded-full bg-gradient-to-b' : 'w-9 h-9 rounded-xl text-white',
                  h.accent || 'bg-gradient-to-br from-blue-500 to-indigo-600',
                )}>
                  {h.icon}
                </div>
              )}
              <div className="min-w-0">
                {h.title && <h3 className="text-base font-semibold text-text-soft truncate">{h.title}</h3>}
                {h.desc && <p className="text-xs text-text-muted truncate mt-0.5">{h.desc}</p>}
              </div>
            </div>
          ) : (
            header
          )}
          {h?.actions && <div className="flex items-center gap-2 shrink-0">{h.actions}</div>}
        </div>
      )}
      <div className={cn('flex-1 p-5', bodyClassName)}>
        {children}
      </div>
    </div>
  );
}
