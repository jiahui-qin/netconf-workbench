// 单一亮色主题 Context。
// 仍保留 useTheme() 的 { theme, setTheme, themes } 接口，页面与 Monaco 编辑器
// 无需感知主题切换逻辑；theme 恒为 'light'。
import { createContext, useContext, useEffect } from 'react';

export const THEMES = [
  { id: 'light', label: 'Light', swatch: '#f8fafc' },
];

const ThemeContext = createContext({
  theme: 'light',
  setTheme: () => {},
  themes: THEMES,
});

export const ThemeProvider = ({ children }) => {
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', 'light');
    try {
      // 清理旧版本遗留的主题偏好，避免回到已移除的暗色主题
      localStorage.removeItem('netconf-theme');
    } catch (_) {
      // 隐私模式等场景忽略
    }
  }, []);

  return (
    <ThemeContext.Provider value={{ theme: 'light', setTheme: () => {}, themes: THEMES }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = () => useContext(ThemeContext);

export default ThemeContext;
