// cn: 合并 className，自动处理 Tailwind class 冲突（后者覆盖前者）。
// 用法：cn('px-2 py-1', isActive && 'bg-accent', className)
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
