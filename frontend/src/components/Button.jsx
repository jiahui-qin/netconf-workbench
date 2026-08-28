/**
 * Button — 共享按钮基础组件，统一全站按钮样式。
 *
 * 替代散落在各页面的 `bg-gradient-to-r from-X-600 to-X-700 ... rounded-xl shadow-lg`
 * 重复模式。配合 index.css 里的 .btn / .btn-* 组件类。
 *
 * variant:  primary | secondary | success | danger | ghost | accent-soft | success-soft
 * size:     sm | md | lg
 */
import { cn } from '../utils/cn';

const SIZES = {
  sm: 'btn-sm',
  md: 'btn-md',
  lg: 'btn-lg',
};

const VARIANTS = {
  primary: 'btn-primary',
  secondary: 'btn-secondary',
  success: 'btn-success',
  danger: 'btn-danger',
  ghost: 'btn-ghost',
  'accent-soft': 'btn-accent-soft',
  'success-soft': 'btn-success-soft',
};

export default function Button({
  children,
  variant = 'primary',
  size = 'md',
  className,
  icon: Icon,        // lucide 图标组件
  iconRight: IconRight,
  loading = false,
  disabled = false,
  ...rest
}) {
  const isDisabled = disabled || loading;
  return (
    <button
      className={cn(
        'btn',
        SIZES[size] || size,
        VARIANTS[variant] || variant,
        className,
      )}
      disabled={isDisabled}
      {...rest}
    >
      {loading ? (
        <span className="loading-spinner" aria-hidden="true" />
      ) : (
        Icon && <Icon className="h-[1.1em] w-[1.1em]" strokeWidth={2.2} />
      )}
      {children}
      {IconRight && <IconRight className="h-[1.1em] w-[1.1em]" strokeWidth={2.2} />}
    </button>
  );
}
