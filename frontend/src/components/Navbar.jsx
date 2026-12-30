import React, { useState, useRef, useEffect } from 'react';
import { useI18n } from '../context/I18nContext';
import {
  Home, MessageSquare, Bell, Settings, Plus, Boxes,
  Check, ChevronDown, Languages,
} from 'lucide-react';
import { cn } from '../utils/cn';
import BrandMark from './BrandMark';

// 顶部导航：品牌区 + 主标签页 + 设备管理 + 语言切换 + 用户区。
const Navbar = ({ activeTab, setActiveTab, setShowConnectionManager }) => {
  const { lang, setLang, languages, t } = useI18n();
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const langMenuRef = useRef(null);

  const tabs = [
    { id: 'home', labelKey: 'nav.home', Icon: Home },
    { id: 'messages', labelKey: 'nav.messages', Icon: MessageSquare },
    { id: 'notifications', labelKey: 'nav.notifications', Icon: Bell },
    { id: 'config', labelKey: 'nav.config', Icon: Settings },
    { id: 'yang-models', labelKey: 'nav.yangModels', Icon: Boxes },
  ];

  // 点外面关闭语言下拉
  useEffect(() => {
    const handler = (e) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target)) {
        setLangMenuOpen(false);
      }
    };
    if (langMenuOpen) {
      document.addEventListener('mousedown', handler);
      return () => document.removeEventListener('mousedown', handler);
    }
  }, [langMenuOpen]);

  return (
    <nav className="bg-surface/85 backdrop-blur-xl px-5 lg:px-6 h-16 flex items-center justify-between gap-4 border-b border-line/60 relative z-30">
      {/* 左侧：品牌 + 标签页 */}
      <div className="flex items-center gap-5 min-w-0">
        <button
          onClick={() => setActiveTab('home')}
          className="flex items-center gap-2.5 group shrink-0"
        >
          <BrandMark className="h-9 w-9 transition-transform group-hover:scale-[1.03]" />
          <div className="text-left hidden sm:block">
            <h1 className="text-[15px] font-semibold tracking-tight text-text leading-none">
              {t('nav.brand')}
            </h1>
            <p className="text-[11px] text-text-muted mt-1 leading-none font-medium">
              {t('nav.brandSub')}
            </p>
          </div>
        </button>

        {/* 标签页组 */}
        <div className="flex items-center gap-0.5 bg-elevated/80 p-1 rounded-xl border border-line/70">
          {tabs.map(({ id, labelKey, Icon }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              aria-current={activeTab === id ? 'page' : undefined}
              className={cn('tab', activeTab === id && 'active')}
            >
              <Icon className="h-4 w-4" strokeWidth={2.1} />
              <span>{t(labelKey)}</span>
            </button>
          ))}
        </div>
      </div>

      {/* 右侧：设备管理 + 语言 + 用户 */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={() => setShowConnectionManager(true)}
          className="btn btn-primary btn-md"
        >
          <Plus className="h-[1.05em] w-[1.05em]" strokeWidth={2.4} />
          <span>{t('nav.manageDevices')}</span>
        </button>

        {/* 语言切换下拉 */}
        <div className="relative" ref={langMenuRef}>
          <button
            onClick={() => setLangMenuOpen((o) => !o)}
            className="h-10 px-2.5 bg-surface hover:bg-elevated text-text-soft hover:text-text rounded-xl border border-line/70 transition-colors flex items-center gap-1 shadow-xs"
            title={t('nav.switchLang')}
            aria-label={t('nav.switchLang')}
          >
            <Languages className="h-[18px] w-[18px]" strokeWidth={2} />
            <ChevronDown className={cn('h-3.5 w-3.5 text-text-muted transition-transform', langMenuOpen && 'rotate-180')} strokeWidth={2.2} />
          </button>
          {langMenuOpen && (
            <div className="absolute right-0 mt-2 w-40 bg-surface rounded-xl shadow-xl border border-line/70 overflow-hidden z-50 p-1.5 fade-in">
              {languages.map((l) => (
                <button
                  key={l.id}
                  onClick={() => { setLang(l.id); setLangMenuOpen(false); }}
                  className={cn(
                    'w-full flex items-center justify-between px-3 py-2 text-sm rounded-lg transition-colors',
                    lang === l.id ? 'bg-accent/10 text-accent font-medium' : 'text-text-soft hover:bg-elevated hover:text-text',
                  )}
                >
                  <span>{l.label}</span>
                  {lang === l.id && <Check className="h-4 w-4 text-accent" strokeWidth={2.4} />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="hidden md:flex items-center gap-2.5 pl-1.5">
          <div className="w-9 h-9 rounded-full bg-blue-50 text-blue-700 border border-blue-100 flex items-center justify-center text-xs font-semibold">
            AD
          </div>
          <div className="leading-tight">
            <p className="text-sm font-medium text-text">{t('nav.user')}</p>
            <p className="text-[11px] text-emerald-600 font-medium inline-flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              {t('nav.online')}
            </p>
          </div>
        </div>
      </div>
    </nav>
  );
};

export default Navbar;
