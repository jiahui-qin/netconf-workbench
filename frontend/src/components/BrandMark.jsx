import React from 'react';
import { cn } from '../utils/cn';

// 统一品牌标识：三层节点 + 连线，代表 NETCONF 设备工作台。
const BrandMark = ({ className = 'h-10 w-10' }) => (
  <div
    className={cn(
      'shrink-0 rounded-xl bg-gradient-to-br from-blue-500 via-blue-600 to-indigo-700 text-white',
      'flex items-center justify-center ring-1 ring-inset ring-white/20',
      'shadow-[0_1px_2px_rgba(15,23,42,0.12),0_8px_20px_-8px_rgba(37,99,235,0.55)]',
      className,
    )}
    aria-hidden="true"
  >
    <svg viewBox="0 0 24 24" className="h-[60%] w-[60%]" fill="none">
      <path
        d="M6.5 7.5h6M6.5 16.5h6M12.5 12h6M12.5 7.5V12m0 4.5V12"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        opacity="0.9"
      />
      <circle cx="5.5" cy="7.5" r="1.7" fill="currentColor" />
      <circle cx="5.5" cy="16.5" r="1.7" fill="currentColor" />
      <circle cx="12.5" cy="12" r="1.7" fill="currentColor" />
      <circle cx="18.5" cy="12" r="1.8" fill="currentColor" />
    </svg>
  </div>
);

export default BrandMark;
