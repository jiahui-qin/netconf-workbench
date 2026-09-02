import React, { useState, useRef, useEffect } from 'react';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import {
  ArrowRight, Home, MessageSquare, Bell, Settings, Plus, Boxes,
  Palette, Check, ChevronDown, Languages,
} from 'lucide-react';
import { cn } from '../utils/cn';

// 顶部导航：品牌区 + 主标签页 + 设备管理 + 主题切换 + 语言切换 + 用户区。
// 现代化要点：统一 lucide 图标、克制阴影、.tab 组件类、更清爽的间距。
const Navbar = ({ activeTab, setActiveTab, setShowConnectionManager }) => {
  const { theme, setTheme, themes } = useTheme();
  const { lang, setLang, languages, t } = useI18n();
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const themeMenuRef = useRef(null);
  const langMenuRef = useRef(null);

  // tab 定义：icon 直接用 lucide 组件，label 通过 t() 本地化
  const tabs = [
    { id: 'home', labelKey: 'nav.home', Icon: Home },
    { id: 'messages', labelKey: 'nav.messages', Icon: MessageSquare },
    { id: 'notifications', labelKey: 'nav.notifications', Icon: Bell },
    { id: 'config', labelKey: 'nav.config', Icon: Settings },
    { id: 'yang-models', labelKey: 'nav.yangModels', Icon: Boxes },
  ];

  // 点外面关闭主题/语言下拉
  useEffect(() => {
    const handler = (e) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(e.target)) {
        setThemeMenuOpen(false);
      }
      if (langMenuRef.current && !langMenuRef.current.contains(e.target)) {
        setLangMenuOpen(false);
      }
    };
    if (themeMenuOpen || langMenuOpen) {
      document.addEventListener('mousedown', handler);
      return () => document.removeEventListener('mousedown', handler);
    }
  }, [themeMenuOpen, langMenuOpen]);

  return (
    <nav className="bg-surface/95 backdrop-blur-md px-6 h-16 flex items-center justify-between border-b border-line/60 relative z-30">
      {/* 左侧：品牌 + 标签页 */}
      <div className="flex items-center gap-6">
        <button
          onClick={() => setActiveTab('home')}
          className="flex items-center gap-3 group"
        >
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center shadow-md group-hover:shadow-glow-accent transition-all">
            <ArrowRight className="h-5 w-5 text-white" strokeWidth={2.5} />
          </div>
          <div className="text-left">
            <h1 className="text-lg font-bold bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent leading-none">
              {t('nav.brand')}
            </h1>
            <p className="text-[11px] text-text-muted mt-1 leading-none">{t('nav.brandSub')}</p>
          </div>
        </button>

        {/* 标签页组：用 .tab / .tab.active 组件类统一 */}
        <div className="flex items-center gap-1 bg-elevated/40 p-1 rounded-xl border border-line-soft/40">
          {tabs.map((tab) => {
            const { id, labelKey, Icon } = tab;
            return (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={cn('tab', activeTab === id && 'active')}
              >
                <Icon className="h-4 w-4" strokeWidth={2.2} />
                <span>{t(labelKey)}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 右侧：设备管理 + 主题 + 语言 + 用户 */}
      <div className="flex items-center gap-3">
        <button
          onClick={() => setShowConnectionManager(true)}
          className="btn btn-success btn-md"
        >
          <Plus className="h-[1.1em] w-[1.1em]" strokeWidth={2.4} />
          <span>{t('nav.manageDevices')}</span>
        </button>

        {/* 主题切换下拉 */}
        <div className="relative" ref={themeMenuRef}>
          <button
            onClick={() => setThemeMenuOpen((o) => !o)}
            className="p-2.5 bg-elevated/40 hover:bg-hover/60 text-text-soft hover:text-text rounded-xl border border-line-soft/40 transition-colors flex items-center gap-1.5"
            title={t('nav.switchTheme')}
            aria-label={t('nav.switchTheme')}
          >
            <Palette className="h-5 w-5" strokeWidth={2} />
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', themeMenuOpen && 'rotate-180')} strokeWidth={2.2} />
          </button>
          {themeMenuOpen && (
            <div className="absolute right-0 mt-2 w-48 bg-surface rounded-xl shadow-lg border border-line/70 overflow-hidden z-50 fade-in">
              {themes.map((tm) => (
                <button
                  key={tm.id}
                  onClick={() => { setTheme(tm.id); setThemeMenuOpen(false); }}
                  className={cn(
                    'w-full flex items-center justify-between px-4 py-2.5 text-sm transition-colors',
                    theme === tm.id ? 'bg-accent/15 text-text' : 'text-text-soft hover:bg-hover/50 hover:text-text',
                  )}
                >
                  <span className="flex items-center gap-3">
                    <span className="w-4 h-4 rounded-full border border-line-soft shadow-sm" style={{ backgroundColor: tm.swatch }}></span>
                    <span>{t(`theme.${tm.id}`)}</span>
                  </span>
                  {theme === tm.id && <Check className="h-4 w-4 text-accent" strokeWidth={2.4} />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 语言切换下拉 */}
        <div className="relative" ref={langMenuRef}>
          <button
            onClick={() => setLangMenuOpen((o) => !o)}
            className="p-2.5 bg-elevated/40 hover:bg-hover/60 text-text-soft hover:text-text rounded-xl border border-line-soft/40 transition-colors flex items-center gap-1.5"
            title={t('nav.switchLang')}
            aria-label={t('nav.switchLang')}
          >
            <Languages className="h-5 w-5" strokeWidth={2} />
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', langMenuOpen && 'rotate-180')} strokeWidth={2.2} />
          </button>
          {langMenuOpen && (
            <div className="absolute right-0 mt-2 w-40 bg-surface rounded-xl shadow-lg border border-line/70 overflow-hidden z-50 fade-in">
              {languages.map((l) => (
                <button
                  key={l.id}
                  onClick={() => { setLang(l.id); setLangMenuOpen(false); }}
                  className={cn(
                    'w-full flex items-center justify-between px-4 py-2.5 text-sm transition-colors',
                    lang === l.id ? 'bg-accent/15 text-text' : 'text-text-soft hover:bg-hover/50 hover:text-text',
                  )}
                >
                  <span>{l.label}</span>
                  {lang === l.id && <Check className="h-4 w-4 text-accent" strokeWidth={2.4} />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-3 bg-elevated/40 px-3.5 py-1.5 rounded-xl border border-line-soft/40">
          <div className="w-9 h-9 rounded-full bg-gradient-to-br from-purple-500 to-pink-600 flex items-center justify-center text-white text-xs font-semibold shadow-sm">
            <span>AD</span>
          </div>
          <div className="hidden sm:block leading-tight">
            <p className="text-sm font-medium text-text">{t('nav.user')}</p>
            <p className="text-[11px] text-text-muted">{t('nav.online')}</p>
          </div>
        </div>
      </div>
    </nav>
  );
};

export default Navbar;
