import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import io from 'socket.io-client';

const API_URL = import.meta.env.VITE_API_URL || '';

// 心跳历史模态框：打开时拉一次历史，打开期间监听 socket 'heartbeatUpdate' 实时 prepend。
// 视觉风格与 ConnectionManager 模态框一致（bg-black/60 遮罩、from-surface to-app 主体、语义色 token）。
const HeartbeatHistoryModal = ({ deviceId, onClose }) => {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // socket 实例放 ref，避免渲染期间访问它；
  // 不放 state 是因为它不影响渲染输出，且能避免 StrictMode 双调用下的重复连接。
  const socketRef = useRef(null);

  // 拉取一次历史
  const fetchHistory = async (id) => {
    try {
      setLoading(true);
      setError('');
      const res = await axios.get(`${API_URL}/api/connections/${encodeURIComponent(id)}/heartbeat-history`);
      // 后端返回 { connectionId, history: [...] }；按时间倒序展示（最新在前）
      const list = (res.data && Array.isArray(res.data.history)) ? res.data.history : [];
      setHistory(list.slice().reverse());
    } catch (err) {
      console.error('Error fetching heartbeat history:', err);
      setError('Failed to load heartbeat history: ' + (err.response?.data?.error || err.message));
      setHistory([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!deviceId) return;

    fetchHistory(deviceId);

    // 监听实时心跳事件：仅处理属于当前设备的事件，prepend 到列表顶部
    const sock = io();
    socketRef.current = sock;
    sock.on('heartbeatUpdate', (payload) => {
      if (!payload || payload.connectionId !== deviceId) return;
      const entry = {
        timestamp: payload.timestamp,
        status: payload.status,
        ...(payload.message ? { message: payload.message } : {})
      };
      setHistory((prev) => [entry, ...prev].slice(0, 100));
    });

    return () => {
      sock.disconnect();
      socketRef.current = null;
    };
  }, [deviceId]);

  // Esc 关闭
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const formatTime = (ts) => {
    if (!ts) return '-';
    try {
      return new Date(ts).toLocaleString();
    } catch (_) {
      return '-';
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-gradient-to-br from-surface to-app rounded-2xl shadow-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden border border-line flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 头部 */}
        <div className="bg-surface px-6 py-4 border-b border-line flex justify-between items-center">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-5 w-5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-text">Heartbeat History</h2>
              <p className="text-sm text-text-muted truncate" title={deviceId}>{deviceId}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg hover:bg-hover text-text-muted hover:text-text transition-colors flex-shrink-0"
            title="Close (Esc)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* 主体 */}
        <div className="p-6 overflow-y-auto flex-1">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-500"></div>
              <span className="ml-3 text-text-muted">Loading...</span>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-red-400 text-sm">
              {error}
            </div>
          ) : history.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-text-muted">
              <svg xmlns="http://www.w3.org/2000/svg" className="h-12 w-12 mb-3 text-text-disabled" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              <p>No heartbeat records yet</p>
              <p className="text-xs mt-1">Records appear here every 30s while the device is connected</p>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between mb-4">
                <span className="text-sm text-text-muted">
                  {history.length} record{history.length === 1 ? '' : 's'} · newest first
                </span>
                <span className="text-xs text-text-muted">Real-time updates enabled</span>
              </div>
              <ul className="space-y-2">
                {history.map((entry, idx) => {
                  const isError = entry.status === 'error';
                  return (
                    <li
                      key={`${entry.timestamp}-${idx}`}
                      className={`p-3 rounded-xl border flex items-start space-x-3 ${
                        isError
                          ? 'bg-red-500/5 border-red-500/30'
                          : 'bg-elevated/40 border-line-soft'
                      }`}
                    >
                      <span
                        className={`w-2.5 h-2.5 rounded-full flex-shrink-0 mt-1.5 ${
                          isError ? 'bg-red-500' : 'bg-green-500'
                        } ring-2 ring-ring-base/40`}
                        title={isError ? 'error' : 'ok'}
                      ></span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-sm font-medium ${isError ? 'text-red-400' : 'text-text-soft'}`}>
                            {isError ? 'Error' : 'OK'}
                          </span>
                          <span className="text-xs text-text-muted font-mono">{formatTime(entry.timestamp)}</span>
                        </div>
                        {isError && entry.message && (
                          <div className="text-xs text-red-400/90 mt-1 break-all font-mono">{entry.message}</div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default HeartbeatHistoryModal;
