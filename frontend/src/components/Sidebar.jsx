import React, { useState, useEffect } from 'react';
import axios from 'axios';
import io from 'socket.io-client';
import {
  Server, Plus, Globe, Clock, Users, ChevronDown, Boxes,
  CheckCircle2, Loader2,
} from 'lucide-react';
import { cn } from '../utils/cn';
import { useI18n } from '../context/I18nContext';
import HeartbeatHistoryModal from './HeartbeatHistoryModal';

// 根据环境确定API地址
const API_URL = import.meta.env.VITE_API_URL || '';

const Sidebar = ({ selectedDeviceId, onSelectDevice }) => {
  const { t } = useI18n();
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [socket, setSocket] = useState(null);
  const [connectingId, setConnectingId] = useState(null);
  // 心跳历史模态框：存当前打开的设备 id，null 表示关闭
  const [heartbeatModalDeviceId, setHeartbeatModalDeviceId] = useState(null);
  // 设备能力（YANG 模块）展开的设备 id，null 表示全部折叠
  const [expandedCapDeviceId, setExpandedCapDeviceId] = useState(null);

  useEffect(() => {
    // 初始化Socket.IO连接
    const newSocket = io();
    setSocket(newSocket);

    // 监听连接状态更新
    // 后端每 5s 推送一次状态，但历史版本曾漏掉 config 字段，
    // 直接覆盖会让 device.config.host 访问 undefined 而崩溃。
    // 这里做合并：保留已有 config，仅更新状态相关字段。
    newSocket.on('connectionStatusUpdate', (statuses) => {
      if (!Array.isArray(statuses)) {
        console.error('Invalid statuses format:', statuses);
        return;
      }
      setDevices(prev => {
        const prevById = new Map(prev.map(d => [d.id, d]));
        return statuses.map(s => {
          const old = prevById.get(s.id);
          // 优先用本次推送的 config；若后端漏推则回退到上次的 config
          const config = (s.config && (s.config.host || s.config.port || s.config.username))
            ? s.config
            : (old && old.config) || { host: '-', port: '-', username: '-' };
          return { ...old, ...s, config };
        });
      });
    });

    // 初始获取连接列表
    fetchDevices();

    return () => {
      newSocket.disconnect();
    };
  }, []);

  const fetchDevices = async () => {
    try {
      setLoading(true);
      const response = await axios.get(`${API_URL}/api/connections`);
      if (Array.isArray(response.data)) {
        setDevices(response.data);
      } else {
        console.error('Invalid devices format:', response.data);
        setDevices([]);
      }
    } catch (error) {
      console.error('Error fetching devices:', error);
      // 即使出错也保持设备列表为空数组，避免页面异常
      setDevices([]);
    } finally {
      setLoading(false);
    }
  };

  const handleConnect = async (deviceId) => {
    try {
      setConnectingId(deviceId);
      await axios.post(`${API_URL}/api/connections/${deviceId}/connect`);
      // 刷新设备列表
      fetchDevices();
    } catch (error) {
      console.error('Error connecting to device:', error);
      alert(t('sidebar.connectFail') + (error.response?.data?.error || error.message));
    } finally {
      setConnectingId(null);
    }
  };

  const handleDisconnect = async (deviceId) => {
    try {
      await axios.post(`${API_URL}/api/connections/${deviceId}/disconnect`);
      // 如果当前选择的设备被断开，取消选择
      if (selectedDeviceId === deviceId) {
        onSelectDevice(null);
      }
      // 刷新设备列表
      fetchDevices();
    } catch (error) {
      console.error('Error disconnecting from device:', error);
      alert(t('sidebar.disconnectFail') + (error.response?.data?.error || error.message));
    }
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'connected':
        return 'bg-green-500';
      case 'disconnected':
        return 'bg-red-500';
      default:
        return 'bg-text-muted';
    }
  };

  const getHeartbeatColor = (heartbeatStatus) => {
    switch (heartbeatStatus) {
      case 'ok':
        return 'bg-blue-400';
      case 'warning':
        // 探针被设备以 rpc-error 拒绝，但连接本身健康（应用层错误，非传输层断连）
        return 'bg-amber-400';
      case 'error':
        return 'bg-orange-500';
      default:
        return 'bg-text-muted';
    }
  };

  const formatDateTime = (dateStr) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleTimeString();
  };

  // 从 NETCONF 能力 URI 里提取 YANG 模块名与版本。
  // 典型形如：urn:ietf:params:xml:ns:yang:ietf-interfaces?module=ietf-interfaces&revision=2018-02-20
  // 或简单：urn:ietf:params:netconf:base:1.1（这类没有 module=，归入「其它」不展示）
  const parseCapModules = (capabilities) => {
    if (!Array.isArray(capabilities)) return [];
    const seen = new Map();
    for (const cap of capabilities) {
      if (typeof cap !== 'string') continue;
      const qIdx = cap.indexOf('?');
      const base = qIdx >= 0 ? cap.slice(0, qIdx) : cap;
      const query = qIdx >= 0 ? cap.slice(qIdx + 1) : '';
      const params = new URLSearchParams(query);
      const mod = params.get('module');
      const rev = params.get('revision');
      // 只关心 yang: 命名空间的模块；base/notification 等协议能力跳过
      if (!mod || !base.includes('yang:')) continue;
      if (!seen.has(mod)) seen.set(mod, rev || '');
    }
    return Array.from(seen.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, revision]) => ({ name, revision }));
  };

  return (
    <div className="w-80 bg-surface/70 backdrop-blur-sm p-5 overflow-y-auto border-r border-line/60 flex flex-col">
      {/* 标题区 */}
      <div className="mb-6">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 border border-blue-100 flex items-center justify-center">
              <Server className="h-4 w-4" strokeWidth={2.2} />
            </div>
            <h2 className="text-lg font-semibold tracking-tight text-text">{t('sidebar.title')}</h2>
          </div>
          {!loading && devices.length > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[11px] font-semibold border border-emerald-200/80">
                {t('sidebar.connectedBadge', { n: devices.filter(d => d.status === 'connected').length })}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-elevated text-text-soft text-[11px] font-semibold border border-line/70">
                {t('sidebar.totalBadge', { n: devices.length })}
              </span>
            </div>
          )}
        </div>
        <p className="text-xs text-text-muted mt-1.5 leading-relaxed">{t('sidebar.hint')}</p>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-8">
          <Loader2 className="h-7 w-7 text-accent animate-spin" />
          <span className="ml-3 text-text-muted">{t('sidebar.loading')}</span>
        </div>
      ) : devices.length === 0 ? (
        <div className="bg-surface/70 rounded-2xl p-6 text-center border border-line/70">
          <div className="w-12 h-12 mx-auto mb-3 rounded-xl bg-elevated flex items-center justify-center text-text-muted">
            <Plus className="h-6 w-6" strokeWidth={1.8} />
          </div>
          <p className="text-text-muted text-sm">{t('sidebar.noDevices')}</p>
          <p className="text-text-muted text-xs mt-1">{t('sidebar.noDevicesHint')}</p>
        </div>
      ) : (
        <ul className="space-y-3 flex-1">
          {devices.map((device) => {
            const isSelected = selectedDeviceId === device.id;
            return (
              <li
                key={device.id}
                className={cn(
                  'relative rounded-2xl p-4 border transition-all duration-200 cursor-pointer overflow-hidden bg-surface',
                  isSelected
                    ? 'border-accent/60 bg-accent/[0.045] shadow-sm'
                    : 'border-line/70 hover:border-accent/40 hover:shadow-sm',
                )}
                onClick={() => {
                  if (device.status === 'connected') {
                    onSelectDevice(selectedDeviceId === device.id ? null : device.id);
                  }
                }}
              >
                {isSelected && (
                  <div className="absolute left-0 top-4 bottom-4 w-1 rounded-r bg-accent"></div>
                )}
                <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2.5 mb-2">
                      <h3 className="font-semibold text-text text-[15px] truncate" title={device.id}>{device.id}</h3>
                      {device.virtual && (
                        <span
                          className="shrink-0 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-semibold border border-emerald-200/80 leading-none"
                          title={t('sidebar.demoBadgeTip')}
                        >
                          {t('sidebar.demoBadge')}
                        </span>
                      )}
                      <span className={cn(
                        'w-2.5 h-2.5 rounded-full shrink-0 ring-2 ring-ring-base/60',
                        getStatusColor(device.status),
                      )}></span>
                    </div>
                    <div className="text-sm text-text-soft flex items-center min-w-0 truncate" title={`${device.config.host}:${device.config.port}`}>
                      <Globe className="h-3.5 w-3.5 mr-1.5 text-text-muted shrink-0" strokeWidth={2} />
                      {device.config.host}:{device.config.port}
                    </div>
                  </div>

                  <div className="flex flex-col items-end gap-2">
                    {/* 连接/断开按钮 */}
                    {device.status === 'disconnected' ? (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleConnect(device.id);
                        }}
                        disabled={connectingId === device.id}
                        className="btn btn-success btn-sm"
                      >
                        {connectingId === device.id ? (
                          <>
                            <Loader2 className="h-3 w-3 animate-spin" />
                            <span>{t('sidebar.connecting')}</span>
                          </>
                        ) : (
                          <span>{t('sidebar.connect')}</span>
                        )}
                      </button>
                    ) : (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDisconnect(device.id);
                        }}
                        className="btn btn-secondary btn-sm hover:text-red-600 hover:border-red-200 hover:bg-red-50"
                      >
                        <span>{t('sidebar.disconnect')}</span>
                      </button>
                    )}

                    {/* 心跳状态指示器 + 历史图标按钮 */}
                    <div className="flex items-center gap-1">
                      <span className="text-xs text-text-muted">{t('sidebar.heartbeat')}</span>
                      <span className={cn(
                        'w-3 h-3 rounded-full ring-2 ring-ring-base/40',
                        getHeartbeatColor(device.heartbeatStatus),
                      )}></span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setHeartbeatModalDeviceId(device.id);
                        }}
                        className="ml-1 p-1 rounded-md text-text-muted hover:text-accent hover:bg-blue-50 transition-colors"
                        title={t('sidebar.hbHistoryTitle')}
                        aria-label={t('sidebar.hbHistoryAria', { id: device.id })}
                      >
                        <Clock className="h-3.5 w-3.5" strokeWidth={2} />
                      </button>
                    </div>
                  </div>
                </div>

                {/* 时间信息 */}
                <div className="mt-3 pt-3 border-t border-line-soft/50 flex justify-between text-xs text-text-muted">
                  <div className="flex items-center">
                    <Clock className="h-3 w-3 mr-1" strokeWidth={2} />
                    {t('sidebar.lastHb')}{formatDateTime(device.lastHeartbeat)}
                  </div>
                  <div className="flex items-center">
                    <Users className="h-3 w-3 mr-1" strokeWidth={2} />
                    {device.config.username}
                  </div>
                </div>

                {/* 设备能力（YANG 模块）：仅连接成功且有模块时展示，可点击展开列表 */}
                {device.status === 'connected' && (() => {
                  const modules = parseCapModules(device.deviceCapabilities);
                  if (modules.length === 0) return null;
                  const expanded = expandedCapDeviceId === device.id;
                  return (
                    <div className="mt-2">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setExpandedCapDeviceId(expanded ? null : device.id);
                        }}
                        className="w-full flex items-center justify-between text-xs text-text-muted hover:text-emerald-700 transition-colors group"
                        title={t('sidebar.capModulesTitle')}
                      >
                        <span className="flex items-center">
                          <Boxes className="h-3.5 w-3.5 mr-1 text-emerald-600" strokeWidth={2} />
                          {t('sidebar.capModulesCount', { n: modules.length })}
                        </span>
                        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')} strokeWidth={2} />
                      </button>
                      {expanded && (
                        <div className="mt-1.5 max-h-40 overflow-y-auto rounded-lg bg-elevated border border-line/60 p-2 space-y-0.5 fade-in">
                          {modules.map((m) => (
                            <div key={m.name} className="flex items-center justify-between text-[11px] text-text-soft font-mono leading-relaxed">
                              <span className="truncate" title={m.name}>{m.name}</span>
                              {m.revision && (
                                <span className="text-text-muted ml-2 shrink-0">{m.revision}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* 选中状态提示 */}
                {isSelected && (
                  <div className="mt-2 pt-2 border-t border-accent/15 text-accent text-xs font-medium flex items-center">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1" strokeWidth={2} />
                    {t('sidebar.selected')}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {/* 心跳历史模态框 */}
      {heartbeatModalDeviceId && (
        <HeartbeatHistoryModal
          deviceId={heartbeatModalDeviceId}
          onClose={() => setHeartbeatModalDeviceId(null)}
        />
      )}
    </div>
  );
};

export default Sidebar;
