import React, { useState, useEffect } from 'react';
import axios from 'axios';
import io from 'socket.io-client';
import HeartbeatHistoryModal from './HeartbeatHistoryModal';

// 根据环境确定API地址
const API_URL = import.meta.env.VITE_API_URL || '';

const Sidebar = ({ selectedDeviceId, onSelectDevice }) => {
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
      alert('Failed to connect: ' + (error.response?.data?.error || error.message));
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
      alert('Failed to disconnect: ' + (error.response?.data?.error || error.message));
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
    <div className="w-80 bg-gradient-to-b from-surface to-app p-5 overflow-y-auto border-r border-line/60 flex flex-col">
      <div className="mb-6">
        <div className="flex items-center justify-between mb-1">
          <div className="flex items-center space-x-2">
            <div className="w-5 h-5 text-blue-400">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8z"/>
                <path d="M8 14c0 1.1.9 2 2 2h4c1.1 0 2-.9 2-2v-3H8v3zm-3-2h2v-4H5v4zm10-4v4h2v-4h-2z"/>
              </svg>
            </div>
            <h2 className="text-xl font-bold text-text">Devices</h2>
          </div>
          {!loading && devices.length > 0 && (
            <div className="flex items-center space-x-1.5">
              <span className="px-2 py-0.5 rounded-full bg-green-500/15 text-green-400 text-[11px] font-semibold border border-green-500/20">
                {devices.filter(d => d.status === 'connected').length} on
              </span>
              <span className="px-2 py-0.5 rounded-full bg-elevated/60 text-text-soft text-[11px] font-semibold border border-line-soft/40">
                {devices.length} total
              </span>
            </div>
          )}
        </div>
        <p className="text-xs text-text-muted">Click to select for operations</p>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-8">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-500"></div>
          <span className="ml-3 text-text-muted">Loading...</span>
        </div>
      ) : devices.length === 0 ? (
        <div className="bg-elevated/50 rounded-xl p-6 text-center border border-line-soft">
          <div className="w-12 h-12 mx-auto mb-3 text-text-muted">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
          </div>
          <p className="text-text-muted text-sm">No devices yet</p>
          <p className="text-text-muted text-xs mt-1">Add a device to get started</p>
        </div>
      ) : (
        <ul className="space-y-3 flex-1">
          {devices.map((device) => (
            <li
              key={device.id}
              className={`relative bg-elevated/50 rounded-xl p-4 border transition-all duration-200 hover:shadow-md cursor-pointer overflow-hidden ${
                selectedDeviceId === device.id
                  ? 'border-blue-500 bg-elevated/80 shadow-sm'
                  : 'border-line-soft hover:border-blue-500/50'
              }`}
              onClick={() => {
                if (device.status === 'connected') {
                  onSelectDevice(selectedDeviceId === device.id ? null : device.id);
                }
              }}
            >
              {selectedDeviceId === device.id && (
                <div className="absolute left-0 top-4 bottom-4 w-1 rounded-r bg-blue-500"></div>
              )}
              <div className="flex items-start justify-between">
                  <div className="flex-1 min-w-0">
                  <div className="flex items-center space-x-3 mb-2">
                    <h3 className="font-semibold text-text text-base truncate" title={device.id}>{device.id}</h3>
                    <div className={`w-3 h-3 rounded-full ${getStatusColor(device.status)} ring-2 ring-ring-base/60 shadow-sm`}></div>
                  </div>
                  <div className="text-sm text-text-soft flex items-center min-w-0 truncate" title={`${device.config.host}:${device.config.port}`}>
                    <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 mr-1.5 text-text-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
                    </svg>
                    {device.config.host}:{device.config.port}
                  </div>
                </div>

                <div className="flex flex-col items-end space-y-2">
                  {/* 连接/断开按钮 */}
                  {device.status === 'disconnected' ? (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleConnect(device.id);
                      }}
                      disabled={connectingId === device.id}
                      className="px-3 py-1.5 bg-gradient-to-r from-green-600 to-green-700 hover:from-green-700 hover:to-green-800 text-white text-xs font-medium rounded-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center space-x-1"
                    >
                      {connectingId === device.id ? (
                        <>
                          <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-white"></div>
                          <span>Connecting...</span>
                        </>
                      ) : (
                        <span>Connect</span>
                      )}
                    </button>
                  ) : (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDisconnect(device.id);
                      }}
                      className="px-3 py-1.5 bg-gradient-to-r from-red-600 to-red-700 hover:from-red-700 hover:to-red-800 text-white text-xs font-medium rounded-lg transition-all flex items-center space-x-1"
                    >
                      <span>Disconnect</span>
                    </button>
                  )}

                  {/* 心跳状态指示器 + 历史图标按钮 */}
                  <div className="flex items-center space-x-1">
                    <span className="text-xs text-text-muted">Heartbeat</span>
                    <div className={`w-3.5 h-3.5 rounded-full ${getHeartbeatColor(device.heartbeatStatus)} ring-2 ring-ring-base/40 shadow-sm`}></div>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setHeartbeatModalDeviceId(device.id);
                      }}
                      className="ml-1 p-1 rounded-md text-text-muted hover:text-purple-400 hover:bg-hover/60 transition-colors"
                      title="View heartbeat history"
                      aria-label={`Heartbeat history for ${device.id}`}
                    >
                      {/* 小时钟图标 */}
                      <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                    </button>
                  </div>
                </div>
              </div>

              {/* 时间信息 */}
              <div className="mt-3 pt-3 border-t border-line-soft flex justify-between text-xs text-text-muted">
                <div className="flex items-center">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0a9 9 0 0118 0z" />
                  </svg>
                  Last HB: {formatDateTime(device.lastHeartbeat)}
                </div>
                <div className="flex items-center">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0a3 3 0 016 0zm6 3a2 2 0 11-4 0a2 2 0 014 0zM7 10a2 2 0 11-4 0a2 2 0 014 0z" />
                  </svg>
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
                      className="w-full flex items-center justify-between text-xs text-text-muted hover:text-emerald-400 transition-colors group"
                      title="设备通告的 YANG 模块"
                    >
                      <span className="flex items-center">
                        <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3 mr-1 text-emerald-400/70" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                        </svg>
                        {modules.length} 个 YANG 模块
                      </span>
                      <svg className={`h-3 w-3 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                      </svg>
                    </button>
                    {expanded && (
                      <div className="mt-1.5 max-h-40 overflow-y-auto rounded-lg bg-app/60 border border-line-soft/50 p-2 space-y-0.5">
                        {modules.map((m) => (
                          <div key={m.name} className="flex items-center justify-between text-[11px] text-text-soft font-mono leading-relaxed">
                            <span className="truncate" title={m.name}>{m.name}</span>
                            {m.revision && (
                              <span className="text-text-muted ml-2 flex-shrink-0">{m.revision}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 选中状态提示 */}
              {selectedDeviceId === device.id && (
                <div className="mt-2 pt-2 border-t border-blue-500/30 text-blue-400 text-xs flex items-center">
                  <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3 mr-1" viewBox="0 0 24 24" fill="currentColor">
                    <path fillRule="evenodd" d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12zm13.36-1.814a.75.75 0 00-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 00-1.06 1.06l2.25 2.25a.75.75 0 001.14-.094l3.75-5.25z" clipRule="evenodd" />
                  </svg>
                  Selected for operations
                </div>
              )}
            </li>
          ))}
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
