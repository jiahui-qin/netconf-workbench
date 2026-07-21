// 多主题 Context：管理当前主题、持久化到 localStorage、应用到 document.documentElement[data-theme]。
//
// 主题 ID 必须与 index.css 里的 [data-theme="..."] 选择器一一对应。
// Monaco 编辑器主题由 monacoThemes.js 按 themeId 映射，各 Editor 组件通过
// useTheme() 拿到 themeId 后传给 <Editor theme={...} />。
//
import { createContext, useContext, useEffect, useState } from 'react';

export const THEMES = [
  { id: 'dark',      label: 'Dark',      swatch: '#0f172a' },
  { id: 'light',     label: 'Light',     swatch: '#f9fafb' },
  { id: 'midnight',  label: 'Midnight',  swatch: '#030306' },
  { id: 'nord',      label: 'Nord',      swatch: '#2e3440' },
  { id: 'solarized', label: 'Solarized', swatch: '#002b36' },
];

const STORAGE_KEY = 'netconf-theme';
const DEFAULT_THEME = 'dark';

const ThemeContext = createContext({
  theme: DEFAULT_THEME,
  setTheme: () => {},
  themes: THEMES,
});

function readStoredTheme() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && THEMES.some((t) => t.id === v)) return v;
  } catch (_) {
    // localStorage 不可用时静默回退默认
  }
  return DEFAULT_THEME;
}

export const ThemeProvider = ({ children }) => {
  const [theme, setThemeState] = useState(readStoredTheme);

  // 主题变化时同步到 <html data-theme> 和 localStorage
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch (_) {
      // 忽略写入失败（隐私模式等）
    }
  }, [theme]);

  const setTheme = (id) => {
    if (THEMES.some((t) => t.id === id)) setThemeState(id);
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme, themes: THEMES }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);

export default ThemeContext;
