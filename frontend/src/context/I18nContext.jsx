// 多语言 Context：管理当前语言、持久化到 localStorage、提供 t() 翻译函数。
//
// 镜像 ThemeContext 的范式（const 枚举 + STORAGE_KEY + DEFAULT + 校验 +
// 懒初始化 + Provider + hook）。i18n 无需同步到 document 属性，故省去
// ThemeContext 里 setAttribute 那一步，只写 localStorage。
//
// t(key, params?) 支持点路径（'nav.home'）与 {name} 占位符替换；
// 未命中当前语言时回退到 en，仍缺失则返回 key 本身（便于发现遗漏）。
//
import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { LANGUAGES, translations } from '../i18n/translations';

const STORAGE_KEY = 'netconf-lang';
const DEFAULT_LANG = 'zh';

const I18nContext = createContext({
  lang: DEFAULT_LANG,
  setLang: () => {},
  languages: LANGUAGES,
  t: (k) => k,
});

// 无存储时按浏览器语言探测：zh 开头用中文，否则英文。
function detectLang() {
  try {
    const nav = typeof navigator !== 'undefined' ? navigator.language : '';
    if (nav && nav.toLowerCase().startsWith('zh')) return 'zh';
  } catch {
    // navigator 不可用时静默回退默认
  }
  return 'en';
}

function readStoredLang() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && LANGUAGES.some((l) => l.id === v)) return v;
  } catch {
    // localStorage 不可用时静默回退
  }
  return detectLang();
}

// 按点路径从 translations[lang] 取值；未命中返回 undefined。
function lookup(lang, key) {
  const dict = translations[lang];
  if (!dict) return undefined;
  const parts = key.split('.');
  let cur = dict;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in cur) {
      cur = cur[p];
    } else {
      return undefined;
    }
  }
  return typeof cur === 'string' ? cur : undefined;
}

// {name} 占位符替换。
function interpolate(str, params) {
  if (!params) return str;
  return str.replace(/\{(\w+)\}/g, (m, name) =>
    (params[name] !== undefined && params[name] !== null) ? String(params[name]) : m
  );
}

export const I18nProvider = ({ children }) => {
  const [lang, setLangState] = useState(readStoredLang);

  // 语言变化时持久化（i18n 不需要同步 document 属性）
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      // 忽略写入失败（隐私模式等）
    }
  }, [lang]);

  const setLang = (id) => {
    if (LANGUAGES.some((l) => l.id === id)) setLangState(id);
  };

  const t = useCallback((key, params) => {
    const raw = lookup(lang, key) ?? lookup('en', key) ?? key;
    return interpolate(raw, params);
  }, [lang]);

  return (
    <I18nContext.Provider value={{ lang, setLang, languages: LANGUAGES, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export const useI18n = () => useContext(I18nContext);

export default I18nContext;
