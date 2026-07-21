import React, { useState, useEffect } from 'react';
import axios from 'axios';

const API_URL = import.meta.env.VITE_API_URL || '';

// 欢迎落地页：作为应用默认首页，给出一眼可见的设备概览和快捷入口。
// 自包含——自己 fetch 设备列表和通知历史，不依赖 Sidebar 的状态。
const HomePage = ({ onManageDevices, onNavigate, onSelectDevice, selectedDeviceId }) => {
  const [devices, setDevices] = useState([]);
  const [notificationCount, setNotificationCount] = useState(0);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [devRes, notifRes] = await Promise.allSettled([
          axios.get(`${API_URL}/api/connections`),
          axios.get(`${API_URL}/api/notifications/history?limit=50`)
        ]);
        if (cancelled) return;
        if (devRes.status === 'fulfilled' && Array.isArray(devRes.value.data)) {
          setDevices(devRes.value.data);
        }
        if (notifRes.status === 'fulfilled' && Array.isArray(notifRes.value.data)) {
          setNotificationCount(notifRes.value.data.length);
        }
      } catch (e) {
        // 静默失败——首页不应因接口出错而崩溃
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, []);

  const connectedDevices = devices.filter((d) => d.status === 'connected');
  const connectedCount = connectedDevices.length;
  const totalCount = devices.length;

  // 快捷入口：需要先选已连接设备的功能，未选时给出提示而非静默跳转
  const requireConnected = (target) => {
    if (connectedCount === 0) {
      alert('Please connect a device first (use the Manage Devices button or the sidebar).');
      return;
    }
    // 已有选中且仍连着就用它；否则取第一个已连接设备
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
      default: return 'bg-gray-500';
    }
  };

  return (
    <div className="h-full overflow-auto">
      {/* Hero 区 */}
      <div className="relative mb-8 rounded-3xl overflow-hidden border border-gray-700/50 shadow-2xl">
        <div className="absolute inset-0 bg-gradient-to-br from-blue-600/20 via-purple-600/10 to-transparent"></div>
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(99,102,241,0.15),transparent_60%)]"></div>
        <div className="relative p-8 md:p-10">
          <div className="flex items-center space-x-4 mb-4">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center shadow-lg">
              <svg className="w-8 h-8 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M12 5l7 7-7 7" />
              </svg>
            </div>
            <div>
              <h1 className="text-3xl md:text-4xl font-bold bg-gradient-to-r from-blue-300 via-purple-300 to-pink-300 bg-clip-text text-transparent">
                Netconf Tool
              </h1>
              <p className="text-gray-300 text-sm md:text-base mt-1">
                Professional NETCONF device management — send RPCs, subscribe to notifications, inspect config.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 mt-5">
            <span className="inline-flex items-center space-x-2 px-4 py-2 bg-gray-900/60 backdrop-blur rounded-full border border-gray-600/50">
              <span className={`w-2.5 h-2.5 rounded-full ${connectedCount > 0 ? 'bg-green-400' : 'bg-gray-500'} ${connectedCount > 0 ? 'animate-pulse' : ''}`}></span>
              <span className="text-sm text-gray-200 font-medium">
                {loading ? 'Loading…' : `${connectedCount} / ${totalCount} devices connected`}
              </span>
            </span>
            <button
              onClick={onManageDevices}
              className="inline-flex items-center space-x-2 px-4 py-2 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 rounded-full text-sm font-medium transition-all duration-200 transform hover:scale-105 shadow-lg"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              <span>Manage Devices</span>
            </button>
          </div>
        </div>
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 mb-8">
        <StatCard
          label="Total Devices"
          value={loading ? '—' : totalCount}
          accent="from-blue-500 to-cyan-500"
          icon="M12 6v6m0 0v6m0-6h6m-6 0H6"
          sub="registered in store"
        />
        <StatCard
          label="Connected"
          value={loading ? '—' : connectedCount}
          accent="from-green-500 to-emerald-500"
          icon="M5 13l4 4L19 7"
          sub="active SSH sessions"
        />
        <StatCard
          label="Recent Notifications"
          value={loading ? '—' : notificationCount}
          accent="from-purple-500 to-pink-500"
          icon="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5"
          sub="last 50 stored"
        />
      </div>

      {/* 快捷入口 */}
      <div className="mb-8">
        <h2 className="text-lg font-semibold text-gray-200 mb-4 flex items-center space-x-2">
          <div className="w-1.5 h-5 rounded bg-gradient-to-b from-blue-500 to-purple-500"></div>
          <span>Quick Actions</span>
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <ActionCard
            title="Manage Devices"
            desc="Add, connect, or remove NETCONF devices"
            accent="from-green-500/20 to-emerald-500/20 border-green-500/30"
            icon="M12 4v16m8-8H4"
            onClick={onManageDevices}
          />
          <ActionCard
            title="Send RPC Message"
            desc="Compose and send raw NETCONF RPC XML"
            accent="from-blue-500/20 to-cyan-500/20 border-blue-500/30"
            icon="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z"
            onClick={() => requireConnected('messages')}
          />
          <ActionCard
            title="Subscribe to Notifications"
            desc="Create a NETCONF notification subscription"
            accent="from-emerald-500/20 to-teal-500/20 border-emerald-500/30"
            icon="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5"
            onClick={() => requireConnected('notifications')}
          />
          <ActionCard
            title="View Configuration"
            desc="Fetch and inspect the running config"
            accent="from-purple-500/20 to-indigo-500/20 border-purple-500/30"
            icon="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z M15 12a3 3 0 11-6 0 3 3 0 016 0z"
            onClick={() => requireConnected('config')}
          />
        </div>
      </div>

      {/* 设备速览 */}
      <div>
        <h2 className="text-lg font-semibold text-gray-200 mb-4 flex items-center space-x-2">
          <div className="w-1.5 h-5 rounded bg-gradient-to-b from-blue-500 to-purple-500"></div>
          <span>Devices</span>
        </h2>
        {loading ? (
          <div className="flex items-center justify-center py-10 text-gray-400">
            <div className="animate-spin rounded-full h-7 w-7 border-b-2 border-blue-500"></div>
            <span className="ml-3">Loading devices…</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="bg-gray-800/50 rounded-2xl p-8 text-center border border-gray-700/50">
            <div className="w-14 h-14 mx-auto mb-3 text-gray-500">
              <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
              </svg>
            </div>
            <p className="text-gray-300 font-medium">No devices yet</p>
            <p className="text-gray-500 text-sm mt-1">Add a device to get started.</p>
            <button
              onClick={onManageDevices}
              className="mt-4 px-5 py-2.5 bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 rounded-xl text-sm font-medium transition-all transform hover:scale-105"
            >
              Add Device
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {devices.map((device) => {
              const isSelected = selectedDeviceId === device.id;
              const isConnected = device.status === 'connected';
              return (
                <div
                  key={device.id}
                  className={`relative bg-gradient-to-br from-gray-800/80 to-gray-900/80 rounded-2xl p-5 border transition-all duration-200 ${
                    isSelected
                      ? 'border-blue-500 shadow-lg shadow-blue-500/10'
                      : 'border-gray-700/50 hover:border-blue-500/40 hover:shadow-md'
                  }`}
                >
                  {isSelected && <div className="absolute left-0 top-4 bottom-4 w-1 rounded-r bg-blue-500"></div>}
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex items-center space-x-3">
                      <div className={`w-3 h-3 rounded-full ${getStatusColor(device.status)} ring-2 ring-gray-900/50`}></div>
                      <h3 className="font-semibold text-white text-base">{device.id}</h3>
                    </div>
                    {isConnected ? (
                      <button
                        onClick={() => handleQuickSelect(device)}
                        className="px-3 py-1.5 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-xs font-medium rounded-lg transition-all"
                      >
                        Select & Open
                      </button>
                    ) : (
                      <span className="px-3 py-1.5 bg-gray-700/60 text-gray-400 text-xs font-medium rounded-lg">
                        Disconnected
                      </span>
                    )}
                  </div>
                  <div className="flex items-center text-sm text-gray-400">
                    <svg className="w-3.5 h-3.5 mr-1.5 text-gray-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
                    </svg>
                    {(device.config && device.config.host) ? `${device.config.host}:${device.config.port || 830}` : '-'}
                    <span className="mx-2 text-gray-600">·</span>
                    {(device.config && device.config.username) || '-'}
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

// 统计卡片
const StatCard = ({ label, value, sub, accent, icon }) => (
  <div className="bg-gradient-to-br from-gray-800/80 to-gray-900/80 rounded-2xl p-5 border border-gray-700/50 shadow-xl">
    <div className="flex items-center justify-between">
      <div>
        <p className="text-xs uppercase tracking-wider text-gray-400 font-medium">{label}</p>
        <p className="text-3xl font-bold text-white mt-1">{value}</p>
        {sub && <p className="text-xs text-gray-500 mt-1">{sub}</p>}
      </div>
      <div className={`w-12 h-12 rounded-xl bg-gradient-to-br ${accent} flex items-center justify-center shadow-lg`}>
        <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={icon} />
        </svg>
      </div>
    </div>
  </div>
);

// 快捷入口卡片
const ActionCard = ({ title, desc, accent, icon, onClick }) => (
  <button
    onClick={onClick}
    className={`text-left bg-gradient-to-br ${accent} rounded-2xl p-5 border transition-all duration-200 transform hover:scale-[1.03] hover:shadow-lg group`}
  >
    <div className="w-10 h-10 rounded-xl bg-gray-900/40 flex items-center justify-center mb-3 group-hover:bg-gray-900/60 transition-colors">
      <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={icon} />
      </svg>
    </div>
    <h3 className="font-semibold text-white text-sm mb-1">{title}</h3>
    <p className="text-xs text-gray-300/80 leading-relaxed">{desc}</p>
  </button>
);

export default HomePage;
