// Monaco 编辑器主题：单一亮色界面统一使用内置 vs 亮色主题。
export function monacoThemeId() {
  return 'vs';
}

// 保留注册钩子，便于将来自定义 Monaco 配色时扩展；目前使用内置 vs。
export function registerMonacoThemes() {}
