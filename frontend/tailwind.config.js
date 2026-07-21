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
      colors: {
        // 中性表面（从深到浅）
        app: 'rgb(var(--c-app) / <alpha-value>)',         // 页面/最底层背景
        surface: 'rgb(var(--c-surface) / <alpha-value>)', // 卡片/面板
        elevated: 'rgb(var(--c-elevated) / <alpha-value>)', // 凹陷/输入框/嵌套
        hover: 'rgb(var(--c-hover) / <alpha-value>)',     // hover 态背景
        // 边框
        line: 'rgb(var(--c-line) / <alpha-value>)',       // 主边框
        lineSoft: 'rgb(var(--c-line-soft) / <alpha-value>)', // 次边框
        // 文字
        text: 'rgb(var(--c-text) / <alpha-value>)',       // 主文字
        textSoft: 'rgb(var(--c-text-soft) / <alpha-value>)', // 次文字
        textMuted: 'rgb(var(--c-text-muted) / <alpha-value>)', // 弱文字
        textDisabled: 'rgb(var(--c-text-disabled) / <alpha-value>)',
        // 强调色（焦点环、选中态描边、链接）——随主题调
        accent: 'rgb(var(--c-accent) / <alpha-value>)',
        // 选区 ring 描边底色（状态点 ring 用）
        ringBase: 'rgb(var(--c-ring-base) / <alpha-value>)',
      },
    },
  },
  plugins: [],
}
