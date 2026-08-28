/** @type {import('tailwindcss').Config} */
//
// 多主题方案：语义色 token 指向 CSS 变量（RGB 通道值，如 "17 24 39"），
// 在 index.css 里按 [data-theme="..."] 切换变量值。
// 用 rgb(var(--c-xxx) / <alpha-value>) 形式，可保留 Tailwind 的 /50 透明度修饰符。
// 彩色品牌色（green/blue/purple/red 等）不在 token 里，直接用 Tailwind 原生色——
// 它们在任何主题下都成立。
//
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter Variable"', 'Inter', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      colors: {
        // 中性表面（从深到浅）
        app: 'rgb(var(--c-app) / <alpha-value>)',         // 页面/最底层背景
        surface: 'rgb(var(--c-surface) / <alpha-value>)', // 卡片/面板
        elevated: 'rgb(var(--c-elevated) / <alpha-value>)', // 凹陷/输入框/嵌套
        hover: 'rgb(var(--c-hover) / <alpha-value>)',     // hover 态背景
        // 边框
        line: 'rgb(var(--c-line) / <alpha-value>)',       // 主边框
        'line-soft': 'rgb(var(--c-line-soft) / <alpha-value>)', // 次边框
        // 文字
        text: 'rgb(var(--c-text) / <alpha-value>)',       // 主文字
        'text-soft': 'rgb(var(--c-text-soft) / <alpha-value>)', // 次文字
        'text-muted': 'rgb(var(--c-text-muted) / <alpha-value>)', // 弱文字
        'text-disabled': 'rgb(var(--c-text-disabled) / <alpha-value>)',
        // 强调色（焦点环、选中态描边、链接）——随主题调
        accent: 'rgb(var(--c-accent) / <alpha-value>)',
        // 选区 ring 描边底色（状态点 ring 用）
        'ring-base': 'rgb(var(--c-ring-base) / <alpha-value>)',
      },
      // 克制的分层阴影：替代原来到处 shadow-lg/shadow-2xl 的厚重观感
      boxShadow: {
        'xs': '0 1px 2px 0 rgb(0 0 0 / 0.05)',
        'sm': '0 1px 3px 0 rgb(0 0 0 / 0.08), 0 1px 2px -1px rgb(0 0 0 / 0.08)',
        'md': '0 4px 6px -1px rgb(0 0 0 / 0.08), 0 2px 4px -2px rgb(0 0 0 / 0.06)',
        'lg': '0 10px 20px -6px rgb(0 0 0 / 0.12), 0 4px 8px -4px rgb(0 0 0 / 0.08)',
        'xl': '0 20px 40px -12px rgb(0 0 0 / 0.18), 0 8px 16px -8px rgb(0 0 0 / 0.12)',
        'glow-accent': '0 0 0 1px rgb(var(--c-accent) / 0.2), 0 4px 16px -2px rgb(var(--c-accent) / 0.25)',
      },
      borderRadius: {
        '2.5xl': '1.25rem',
      },
      transitionTimingFunction: {
        'out-expo': 'cubic-bezier(0.16, 1, 0.3, 1)',
      },
      keyframes: {
        'fade-in': {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        'slide-up': {
          from: { opacity: '0', transform: 'translateY(12px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        'scale-in': {
          from: { opacity: '0', transform: 'scale(0.97)' },
          to: { opacity: '1', transform: 'scale(1)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
        'slide-up': 'slide-up 0.3s cubic-bezier(0.16, 1, 0.3, 1)',
        'scale-in': 'scale-in 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
      },
    },
  },
  plugins: [],
}
