import React, { useState, useEffect, useRef, useMemo } from 'react';
import axios from 'axios';
import { io } from 'socket.io-client';
import {
  Plus, CheckCircle2, Bell, Server, MessageSquare,
  Settings, Globe, Loader2, Clock, Cpu, Activity, ChevronRight,
} from 'lucide-react';
import { cn } from '../utils/cn';
import { useI18n } from '../context/I18nContext';
import BrandMark from '../components/BrandMark';

const API_URL = import.meta.env.VITE_API_URL || '';

// 把毫秒差格式化成「x天 y时 z分」「x时 y分」「x分」「刚刚」这种简短相对时间。
function formatDuration(ms) {
  if (!ms || ms < 0) return '-';
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ${sec % 60}s`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ${min % 60}m`;
  const day = Math.floor(hr / 24);
  return `${day}d ${hr % 24}h`;
}

// 把 Date / ISO 字符串格式化成 HH:MM:SS
function formatTime(ts) {
  if (!ts) return '-';
  const d = ts instanceof Date ? ts : new Date(ts);
  if (isNaN(d.getTime())) return '-';
  return d.toLocaleTimeString();
}

// 欢迎落地页：作为应用默认首页，给出一眼可见的设备概览和快捷入口。
// 自包含——自己 fetch 设备列表和通知历史，并轮询 + 监听 socket 实时刷新。
const HomePage = ({ onManageDevices, onNavigate, onSelectDevice, selectedDeviceId }) => {
  const { t } = useI18n();
  const [devices, setDevices] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => new Date());
  const socketRef = useRef(null);

  // 设备列表 + 通知历史的拉取逻辑（供挂载与轮询复用）。
  // 用 Promise.allSettled 让任一接口失败都不影响另一个。
  const load = async (silent = false) => {
    try {
      const [devRes, notifRes] = await Promise.allSettled([
        axios.get(`${API_URL}/api/connections`),
        axios.get(`${API_URL}/api/notifications/history?limit=200`),
      ]);
      if (devRes.status === 'fulfilled' && Array.isArray(devRes.value.data)) {
        setDevices(devRes.value.data);
      }
      if (notifRes.status === 'fulfilled' && Array.isArray(notifRes.value.data)) {
        // 后端按时间旧→新存，前端展示新→旧
        setNotifications(notifRes.value.data.slice().reverse());
      }
    } catch (e) {
      // 静默失败——首页不应因接口出错而崩溃
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // 设备连接状态会因侧栏的连接/断开/心跳而变化，10s 轮询一次足够，
    // 不需要更激进——socket.io 通道负责通知实时推送。
    const pollTimer = setInterval(() => load(true), 10000);
    return () => clearInterval(pollTimer);
  }, []);

  // 监听 socket.io 的 notification 事件，实时累加通知计数与最近通知预览。
  // 复用与 NotificationPage 一致的事件名 'notification'。
  useEffect(() => {
    socketRef.current = io(window.location.origin);
    socketRef.current.on('notification', (data) => {
      setNotifications(prev => [data, ...prev].slice(0, 200));
    });
    return () => {
      if (socketRef.current) socketRef.current.disconnect();
    };
  }, []);

  // 顶栏时钟：每秒更新一次，用于显示当前时间和「已连接时长」相对时间。
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const connectedDevices = devices.filter((d) => d.status === 'connected');
  const connectedCount = connectedDevices.length;
  const totalCount = devices.length;
  const notificationCount = notifications.length;
  const recentNotifications = notifications.slice(0, 5);

  // 当前选中的设备（用于 Hero 区状态条）。即使它当前未连接也展示——
  // 给用户一个明确的「我现在在操作谁」的锚点。
  const selectedDevice = useMemo(
    () => devices.find((d) => d.id === selectedDeviceId),
    [devices, selectedDeviceId]
  );

  // 快捷入口：需要先选已连接设备的功能，未选时给出提示而非静默跳转
  const requireConnected = (target) => {
    if (connectedCount === 0) {
      alert(t('home.requireConnectedAlert'));
      return;
    }
    const current = devices.find((d) => d.id === selectedDeviceId && d.status === 'connected');
    if (!current && onSelectDevice) {
      onSelectDevice(connectedDevices[0].id);
    }
    onNavigate(target);
  };

  const handleQuickSelect = (device) => {
    if (device.status !== 'connected') return;
    if (onSelectDevice) onSelectDevice(device.id);
    onNavigate('messages');
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'connected': return 'bg-green-500';
      case 'disconnected': return 'bg-red-500';
      default: return 'bg-text-muted';
    }
  };

  // 计算已连接时长：lastActivity 在连接成功时被置为当前时间（见后端
  // ConnectionManager.connectDevice），所以 now - lastActivity 近似会话存活时长。
  const selectedUptime = selectedDevice && selectedDevice.status === 'connected' && selectedDevice.lastActivity
    ? formatDuration(now - new Date(selectedDevice.lastActivity))
    : null;

  return (
    <div className="h-full overflow-auto">
      {/* Hero 区 */}
      <div className="hero-surface relative mb-8 rounded-3xl overflow-hidden border border-line/70 slide-in">
        <div className="relative p-6 md:p-8">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="flex items-center gap-4 mb-4">
              <BrandMark className="h-12 w-12" />
              <div>
                <h1 className="text-[28px] md:text-[34px] font-semibold tracking-tight text-text leading-tight">
                  {t('home.brand')}
                </h1>
                <p className="text-text-soft text-sm md:text-[15px] mt-1.5 max-w-xl leading-relaxed">
                  {t('home.sub')}
                </p>
              </div>
            </div>
            {/* 顶栏时钟：实时刷新，给首页一个「活着」的感觉 */}
            <div className="flex items-center gap-2 px-4 py-2 bg-surface/80 rounded-full border border-line/70 shadow-xs">
              <Clock className="w-4 h-4 text-accent" strokeWidth={2} />
              <span className="text-sm font-mono text-text-soft tabular-nums">
                {now.toLocaleTimeString()}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 mt-6">
            <span className="inline-flex items-center gap-2 px-4 py-2 bg-surface/80 rounded-full border border-line/70 shadow-xs">
              <span className={cn(
                'w-2.5 h-2.5 rounded-full',
                connectedCount > 0 ? 'bg-green-400 animate-pulse' : 'bg-text-muted',
              )}></span>
              <span className="text-sm text-text-soft font-medium">
                {loading ? t('home.loadingStats') : t('home.statsConnected', { c: connectedCount, t: totalCount })}
              </span>
            </span>
            <button onClick={onManageDevices} className="btn btn-primary btn-md rounded-full">
              <Plus className="h-4 w-4" strokeWidth={2.4} />
              <span>{t('home.manageDevices')}</span>
            </button>
          </div>

          {/* 当前选中设备状态条：给用户一个「我在操作谁」的锚点。
              即使未连接也显示，但用不同色调区分。 */}
          {selectedDevice && (
            <div className={cn(
              'mt-5 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 rounded-2xl border',
              selectedDevice.status === 'connected'
                ? 'bg-emerald-50/70 border-emerald-200/80'
                : 'bg-surface/70 border-line/70',
            )}>
              <div className="flex items-center gap-2">
                <span className={cn('w-2 h-2 rounded-full', getStatusColor(selectedDevice.status))}></span>
                <span className="text-sm font-semibold text-text">{selectedDevice.id}</span>
                {selectedDevice.virtual && (
                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold border border-emerald-200/80 leading-none">
                    {t('sidebar.demoBadge')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 text-xs text-text-muted">
                <Globe className="w-3.5 h-3.5" strokeWidth={2} />
                {selectedDevice.config?.host ? `${selectedDevice.config.host}:${selectedDevice.config.port || 830}` : '-'}
              </div>
              {selectedUptime && (
                <div className="flex items-center gap-1.5 text-xs text-text-muted">
                  <Activity className="w-3.5 h-3.5 text-emerald-700" strokeWidth={2} />
                  <span>{t('home.uptime', { d: selectedUptime })}</span>
                </div>
              )}
              <div className="flex items-center gap-1.5 text-xs text-text-muted">
                <Cpu className="w-3.5 h-3.5" strokeWidth={2} />
                <span>{t('home.capCount', { n: selectedDevice.deviceCapabilities?.length || 0 })}</span>
              </div>
              <button
                onClick={() => onNavigate('messages')}
                className="ml-auto text-xs text-accent hover:text-accent/80 inline-flex items-center gap-1"
              >
                {t('home.openDevice')}
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.4} />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
        <StatCard
          label={t('home.statTotal')}
          value={loading ? '—' : totalCount}
          tint="blue"
          Icon={Server}
          sub={t('home.statTotalSub')}
        />
        <StatCard
          label={t('home.statConnected')}
          value={loading ? '—' : connectedCount}
          tint="green"
          Icon={CheckCircle2}
          sub={t('home.statConnectedSub')}
        />
        <StatCard
          label={t('home.statNotif')}
          value={loading ? '—' : notificationCount}
          tint="purple"
          Icon={Bell}
          sub={t('home.statNotifSub')}
        />
      </div>

      {/* 快捷入口 */}
      <div className="mb-8">
        <SectionHeading>{t('home.quickActions')}</SectionHeading>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <ActionCard
            title={t('home.actionManage')}
            desc={t('home.actionManageDesc')}
            tint="green"
            Icon={Plus}
            onClick={onManageDevices}
          />
          <ActionCard
            title={t('home.actionRpc')}
            desc={t('home.actionRpcDesc')}
            tint="blue"
            Icon={MessageSquare}
            onClick={() => requireConnected('messages')}
          />
          <ActionCard
            title={t('home.actionNotif')}
            desc={t('home.actionNotifDesc')}
            tint="emerald"
            Icon={Bell}
            onClick={() => requireConnected('notifications')}
          />
          <ActionCard
            title={t('home.actionConfig')}
            desc={t('home.actionConfigDesc')}
            tint="purple"
            Icon={Settings}
            onClick={() => requireConnected('config')}
          />
        </div>
      </div>

      {/* 最近通知预览：点条目或「查看全部」跳到通知页 */}
      <div className="mb-8">
        <div className="flex items-center justify-between mb-4">
          <SectionHeading>{t('home.recentNotif')}</SectionHeading>
          {notificationCount > 0 && (
            <button
              onClick={() => requireConnected('notifications')}
              className="text-xs text-accent hover:text-accent/80 inline-flex items-center gap-1"
            >
              {t('home.viewAllNotif')}
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={2.4} />
            </button>
          )}
        </div>
        {loading ? (
          <div className="flex items-center justify-center py-8 text-text-muted">
            <Loader2 className="h-6 w-6 text-accent animate-spin" />
            <span className="ml-3 text-sm">{t('home.loadingNotif')}</span>
          </div>
        ) : recentNotifications.length === 0 ? (
          <div className="bg-surface/50 rounded-2xl p-6 text-center border border-line-soft/70">
            <Bell className="w-10 h-10 mx-auto mb-2 text-text-muted opacity-50" strokeWidth={1.5} />
            <p className="text-text-muted text-sm">{t('home.noRecentNotif')}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {recentNotifications.map((n, idx) => (
              <button
                key={idx}
                onClick={() => requireConnected('notifications')}
                className="w-full text-left bg-surface rounded-xl p-3.5 border border-line-soft/70 hover:border-accent/40 hover:shadow-sm transition-all duration-200 group"
              >
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 shrink-0 rounded-lg bg-purple-500/15 flex items-center justify-center">
                    <Bell className="w-4 h-4 text-violet-600" strokeWidth={2.2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-xs text-text-muted">
                      <span className="font-medium text-text-soft">{n.connectionId}</span>
                      <span>·</span>
                      <span>{formatTime(n.timestamp)}</span>
                    </div>
                    <pre className="mt-1 text-xs font-mono text-text-soft/80 whitespace-nowrap overflow-hidden text-ellipsis">
                      {n.content}
                    </pre>
                  </div>
                  <ChevronRight className="w-4 h-4 text-text-muted shrink-0 opacity-0 group-hover:opacity-100 transition-opacity" strokeWidth={2.2} />
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 设备速览 */}
      <div>
        <SectionHeading>{t('home.devices')}</SectionHeading>
        {loading ? (
          <div className="flex items-center justify-center py-10 text-text-muted">
            <Loader2 className="h-7 w-7 text-accent animate-spin" />
            <span className="ml-3">{t('home.loadingDevices')}</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="bg-surface/50 rounded-2xl p-8 text-center border border-line-soft/70">
            <div className="w-14 h-14 mx-auto mb-3 rounded-2xl bg-hover/50 flex items-center justify-center text-text-muted">
              <Plus className="h-7 w-7" strokeWidth={1.8} />
            </div>
            <p className="text-text-soft font-medium">{t('home.noDevices')}</p>
            <p className="text-text-muted text-sm mt-1">{t('home.noDevicesHint')}</p>
            <button onClick={onManageDevices} className="btn btn-success btn-md mt-4">
              <Plus className="h-4 w-4" strokeWidth={2.4} />
              {t('home.addDevice')}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {devices.map((device) => {
              const isSelected = selectedDeviceId === device.id;
              const isConnected = device.status === 'connected';
              const uptime = isConnected && device.lastActivity
                ? formatDuration(now - new Date(device.lastActivity))
                : null;
              const capCount = device.deviceCapabilities?.length || 0;
              return (
                <div
                  key={device.id}
                  className={cn(
                    'relative bg-surface rounded-2xl p-5 border transition-all duration-200',
                    isSelected
                      ? 'border-accent/60 bg-accent/[0.035] shadow-sm'
                      : 'border-line/70 hover:border-accent/40 hover:shadow-sm',
                  )}
                >
                  {isSelected && <div className="absolute left-0 top-4 bottom-4 w-1 rounded-r bg-accent"></div>}
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <span className={cn(
                        'w-3 h-3 rounded-full ring-2 ring-ring-base/50',
                        getStatusColor(device.status),
                      )}></span>
                      <h3 className="font-semibold text-text text-base">{device.id}</h3>
                      {device.virtual && (
                        <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold border border-emerald-200/80 leading-none">
                          {t('sidebar.demoBadge')}
                        </span>
                      )}
                    </div>
                    {isConnected ? (
                      <button
                        onClick={() => handleQuickSelect(device)}
                        className="btn btn-accent-soft btn-sm"
                      >
                        {t('home.selectOpen')}
                      </button>
                    ) : (
                      <span className="px-3 py-1.5 bg-elevated/60 text-text-muted text-xs font-medium rounded-lg">
                        {t('home.disconnected')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center text-sm text-text-muted">
                    <Globe className="w-3.5 h-3.5 mr-1.5 text-text-muted" strokeWidth={2} />
                    {(device.config && device.config.host) ? `${device.config.host}:${device.config.port || 830}` : '-'}
                    <span className="mx-2 text-text-disabled">·</span>
                    {(device.config && device.config.username) || '-'}
                  </div>
                  {/* 设备卡片补充信息：能力数 / 已连时长 / 最近活动。
                      未连接时只显示能力数（若有），其余留空。 */}
                  <div className="mt-3 pt-3 border-t border-line-soft/50 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-text-muted">
                    {capCount > 0 && (
                      <span className="inline-flex items-center gap-1">
                        <Cpu className="w-3.5 h-3.5" strokeWidth={2} />
                        {t('home.capCount', { n: capCount })}
                      </span>
                    )}
                    {uptime && (
                      <span className="inline-flex items-center gap-1">
                        <Activity className="w-3.5 h-3.5 text-emerald-700" strokeWidth={2} />
                        {t('home.uptime', { d: uptime })}
                      </span>
                    )}
                    {device.lastActivity && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" strokeWidth={2} />
                        {t('home.lastActivity', { time: formatTime(device.lastActivity) })}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

// 区段小标题：细色条 + 标题
const SectionHeading = ({ children }) => (
  <h2 className="text-[15px] font-semibold tracking-tight text-text mb-3.5 flex items-center gap-2">
    <span className="w-1 h-4 rounded-full bg-accent"></span>
    <span>{children}</span>
  </h2>
);

// 柔和语义色底（亮色主题）
const TINTS = {
  green:   'bg-emerald-50 text-emerald-600 border-emerald-100',
  blue:    'bg-blue-50 text-blue-600 border-blue-100',
  emerald: 'bg-emerald-50 text-emerald-600 border-emerald-100',
  purple:  'bg-violet-50 text-violet-600 border-violet-100',
};

// 统计卡片：柔和图标底色 + 大数字
const StatCard = ({ label, value, sub, tint = 'blue', Icon }) => (
  <div className="card p-5 hover:shadow-md">
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-[0.12em] text-text-muted font-semibold">{label}</p>
        <p className="text-[32px] leading-none font-semibold tracking-tight text-text mt-2 tabular-nums">{value}</p>
        {sub && <p className="text-xs text-text-muted mt-2">{sub}</p>}
      </div>
      <div className={cn('w-11 h-11 shrink-0 rounded-2xl border flex items-center justify-center', TINTS[tint] || TINTS.blue)}>
        <Icon className="w-5 h-5" strokeWidth={2.1} />
      </div>
    </div>
  </div>
);

// 快捷入口卡片：hover 微抬升 + 箭头提示
const ActionCard = ({ title, desc, tint = 'blue', Icon, onClick }) => (
  <button
    onClick={onClick}
    className="text-left bg-surface rounded-2xl p-4 border border-line/70 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:border-accent/40 group focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
  >
    <div className="flex items-start justify-between mb-3">
      <div className={cn('w-10 h-10 rounded-xl flex items-center justify-center border transition-colors', TINTS[tint])}>
        <Icon className="w-5 h-5" strokeWidth={2.1} />
      </div>
      <ChevronRight className="w-4 h-4 text-text-disabled opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all" strokeWidth={2.2} />
    </div>
    <h3 className="font-semibold text-text text-sm mb-1">{title}</h3>
    <p className="text-xs text-text-muted leading-relaxed" style={{ textWrap: 'balance' }}>{desc}</p>
  </button>
);

export default HomePage;
