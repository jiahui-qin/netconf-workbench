/**
 * SearchableSelect — 可输入字符快速筛选的下拉选择组件。
 *
 * 保留原生 .select 的外观，把原生 <option> 换成自定义浮层列表，
 * 用户在输入框里键入字符即按子串（不区分大小写）过滤候选项。
 *
 * 键盘交互：
 *   - 聚焦后 ↓/↑ 移动高亮、Enter 选中、Esc 关闭并清空查询
 *   - 输入会自动展开下拉并滚动到首个匹配项
 *
 * 仍可用于候选项很少的场景（行为等同普通 select，只是多一层过滤）。
 */
import React, { useState, useRef, useEffect, useId, useMemo } from 'react';
import { ChevronDown, Check, X } from 'lucide-react';
import { cn } from '../utils/cn';

export default function SearchableSelect({
  value,
  onChange,
  options,            // Array<string> | Array<{ value, label }>
  placeholder,        // 输入框占位（未选中时）
  emptyText,          // 无匹配候选项时的提示
  disabled = false,
  className,
  // 可清空（显示右侧 × 按钮，点击后 onChange('')）
  clearable = false,
  // 输入框 aria-label
  ariaLabel,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const wrapperRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const listId = useId();

  // 归一化选项：统一为 { value, label }
  const normalized = useMemo(
    () => (options || []).map((o) =>
      typeof o === 'string' ? { value: o, label: o } : { value: o.value, label: o.label ?? String(o.value) }
    ),
    [options]
  );

  // 当前选中项的 label（用于输入框回显）
  const selectedLabel = useMemo(() => {
    const hit = normalized.find((o) => o.value === value);
    return hit ? hit.label : '';
  }, [normalized, value]);

  // 过滤后的候选项
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return normalized;
    return normalized.filter((o) =>
      o.label.toLowerCase().includes(q) || String(o.value).toLowerCase().includes(q)
    );
  }, [normalized, query]);

  // 选中态下输入框显示 label；展开/有查询时显示查询文本
  const inputValue = open ? query : (selectedLabel || '');

  // 展开下拉并对齐高亮到已选值（若仍可见），同时清空上次的查询
  const openMenu = () => {
    setQuery('');
    const idx = normalized.findIndex((o) => o.value === value);
    setActiveIndex(idx >= 0 ? idx : 0);
    setOpen(true);
  };

  // 点击外部关闭
  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // 让活动项滚动进可视区
  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-idx="${activeIndex}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const selectOption = (o) => {
    onChange && onChange(o.value);
    setOpen(false);
    setQuery('');
  };

  const onKeyDown = (e) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) openMenu();
      else setActiveIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) openMenu();
      else setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      if (open && filtered[activeIndex]) {
        e.preventDefault();
        selectOption(filtered[activeIndex]);
      }
    } else if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        setOpen(false);
      }
    }
  };

  const showClear = clearable && !!value && !disabled;

  return (
    <div ref={wrapperRef} className={cn('relative', disabled && 'opacity-50', className)}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={ariaLabel}
        disabled={disabled}
        value={inputValue}
        placeholder={placeholder}
        className="select pr-9 cursor-pointer"
        autoComplete="off"
        spellCheck={false}
        onFocus={() => { if (!open) openMenu(); }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onKeyDown={onKeyDown}
      />

      {/* 右侧图标：清空 × / 下拉箭头 */}
      {showClear ? (
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => { e.stopPropagation(); onChange && onChange(''); }}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text transition-colors"
          aria-label="clear"
        >
          <X className="h-4 w-4" />
        </button>
      ) : (
        <ChevronDown
          className={cn(
            'pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted transition-transform',
            open && 'rotate-180'
          )}
        />
      )}

      {open && (
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          className={cn(
            'absolute z-30 left-0 right-0 mt-1 max-h-60 overflow-y-auto',
            'bg-surface border border-line rounded-xl shadow-lg py-1',
            'text-sm'
          )}
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-text-muted">{emptyText || '—'}</li>
          ) : (
            filtered.map((o, i) => (
              <li
                key={o.value}
                data-idx={i}
                role="option"
                aria-selected={o.value === value}
                onMouseDown={(e) => { e.preventDefault(); selectOption(o); }}
                onMouseEnter={() => setActiveIndex(i)}
                className={cn(
                  'flex items-center justify-between gap-2 px-3 py-1.5 cursor-pointer transition-colors',
                  i === activeIndex ? 'bg-hover text-text' : 'text-text-soft hover:bg-hover/60',
                  o.value === value && 'text-text'
                )}
              >
                <span className="truncate">{o.label}</span>
                {o.value === value && <Check className="h-3.5 w-3.5 text-accent shrink-0" />}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
