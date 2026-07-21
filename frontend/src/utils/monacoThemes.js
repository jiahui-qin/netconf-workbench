// Monaco 编辑器主题：跟随界面主题。
//
// Monaco 内置只有 vs(亮) / vs-dark(暗) / hc-black / hc-light。
// 为让编辑器与 5 套界面主题视觉一致，这里用 monaco.editor.defineTheme 注册
// 3 个自定义主题，映射如下：
//   dark / midnight       -> netconf-dark（基于 vs-dark，背景跟随 midnight 略调整）
//   light                 -> vs（内置亮色）
//   nord                  -> netconf-nord
//   solarized             -> netconf-solarized
//
// 各 <Editor> 组件在 beforeMount 里调用 registerMonacoThemes(monaco) 注册一次，
// 然后 theme prop 传 monacoThemeId(themeId) 的返回值。
//

// 界面 themeId -> Monaco 主题字符串
export function monacoThemeId(themeId) {
  switch (themeId) {
    case 'light':
      return 'vs';
    case 'nord':
      return 'netconf-nord';
    case 'solarized':
      return 'netconf-solarized';
    case 'midnight':
      return 'netconf-midnight';
    case 'dark':
    default:
      return 'netconf-dark';
  }
}

// 注册自定义 Monaco 主题（幂等：重复调用安全）。
// 接收 monaco 实例（来自 @monaco-editor/react 的 beforeMount 回调参数）。
export function registerMonacoThemes(monaco) {
  if (!monaco || !monaco.editor || typeof monaco.editor.defineTheme !== 'function') return;

  // Dark：基于 vs-dark，背景用 app 变量同色域（gray-900 系）
  monaco.editor.defineTheme('netconf-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#0f172a',
      'editor.lineHighlightBackground': '#1e293b',
      'editorLineNumber.foreground': '#475569',
      'editorLineNumber.activeForeground': '#94a3b8',
    },
  });

  // Midnight：更深的纯黑
  monaco.editor.defineTheme('netconf-midnight', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#030306',
      'editor.lineHighlightBackground': '#181823',
      'editorLineNumber.foreground': '#3a3a4a',
      'editorLineNumber.activeForeground': '#9090a8',
    },
  });

  // Nord：冷色蓝灰
  monaco.editor.defineTheme('netconf-nord', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '616e88', fontStyle: 'italic' },
      { token: 'string', foreground: 'a3be8c' },
      { token: 'keyword', foreground: '81a1c1' },
      { token: 'number', foreground: 'b48ead' },
      { token: 'tag', foreground: '81a1c1' },
      { token: 'attribute.name', foreground: '8fbcbb' },
      { token: 'attribute.value', foreground: 'a3be8c' },
    ],
    colors: {
      'editor.background': '#2e3440',
      'editor.foreground': '#d8dee9',
      'editor.lineHighlightBackground': '#3b4252',
      'editorLineNumber.foreground': '#4c566a',
      'editorLineNumber.activeForeground': '#d8dee9',
      'editor.selectionBackground': '#434c5e',
    },
  });

  // Solarized：暖色
  monaco.editor.defineTheme('netconf-solarized', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: '586e75', fontStyle: 'italic' },
      { token: 'string', foreground: '2aa198' },
      { token: 'keyword', foreground: '859900' },
      { token: 'number', foreground: 'd33682' },
      { token: 'tag', foreground: '268bd2' },
      { token: 'attribute.name', foreground: 'b58900' },
      { token: 'attribute.value', foreground: '2aa198' },
    ],
    colors: {
      'editor.background': '#002b36',
      'editor.foreground': '#fdf6e3',
      'editor.lineHighlightBackground': '#073642',
      'editorLineNumber.foreground': '#586e75',
      'editorLineNumber.activeForeground': '#93a1a1',
      'editor.selectionBackground': '#073642',
    },
  });
}
