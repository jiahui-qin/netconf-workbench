import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import io from 'socket.io-client';
import { Clock, Loader2, Activity } from 'lucide-react';
import Modal from './Modal';
import { useI18n } from '../context/I18nContext';

const API_URL = import.meta.env.VITE_API_URL || '';

// 心跳历史模态框：打开时拉一次历史，打开期间监听 socket 'heartbeatUpdate' 实时 prepend。
// 遮罩 / Esc 关闭 / 点击外部关闭 / 进入动画 / 顶部装饰条均由共享 Modal 基础组件提供。
const HeartbeatHistoryModal = ({ deviceId, onClose }) => {
  const { t } = useI18n();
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
      setError(t('heartbeat.loadFail') + (err.response?.data?.error || err.message));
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

  const formatTime = (ts) => {
    if (!ts) return '-';
    try {
      return new Date(ts).toLocaleString();
    } catch (_) {
      return '-';
    }
  };

  return (
    <Modal
      show={!!deviceId}
      onClose={onClose}
      size="md"
      headerIcon={Activity}
      headerAccent="bg-gradient-to-br from-purple-500 to-indigo-600"
      header={
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-text">{t('heartbeat.title')}</h2>
          <p className="text-sm text-text-muted truncate" title={deviceId}>{deviceId}</p>
        </div>
      }
    >
      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 text-violet-600 animate-spin" />
          <span className="ml-3 text-text-muted">{t('heartbeat.loading')}</span>
        </div>
      ) : error ? (
        <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-red-600 text-sm">
          {error}
        </div>
      ) : history.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-text-muted">
          <Clock className="h-12 w-12 mb-3 text-text-disabled" strokeWidth={1.5} />
          <p>{t('heartbeat.none')}</p>
          <p className="text-xs mt-1">{t('heartbeat.noneHint')}</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm text-text-muted">
              {t('heartbeat.count', { n: history.length })}
            </span>
            <span className="text-xs text-text-muted">{t('heartbeat.realtime')}</span>
          </div>
          <ul className="space-y-2">
            {history.map((entry, idx) => {
              const isError = entry.status === 'error';
              // warning：探针被设备以 rpc-error 拒绝，但连接本身健康（应用层错误）
              const isWarning = entry.status === 'warning';
              const rowCls = isError
                ? 'bg-red-500/5 border-red-500/30'
                : isWarning
                  ? 'bg-amber-500/5 border-amber-500/30'
                  : 'bg-elevated/40 border-line-soft';
              const dotCls = isError
                ? 'bg-red-500'
                : isWarning
                  ? 'bg-amber-400'
                  : 'bg-green-500';
              const labelCls = isError
                ? 'text-red-600'
                : isWarning
                  ? 'text-amber-700'
                  : 'text-text-soft';
              const labelKey = isError ? 'heartbeat.statusError' : isWarning ? 'heartbeat.statusWarning' : 'heartbeat.statusOk';
              const label = t(labelKey);
              const title = isError ? 'error' : isWarning ? 'warning' : 'ok';
              const msgCls = isError
                ? 'text-red-600/90'
                : 'text-amber-700/90';
              return (
                <li
                  key={`${entry.timestamp}-${idx}`}
                  className={`p-3 rounded-xl border flex items-start space-x-3 ${rowCls}`}
                >
                  <span
                    className={`w-2.5 h-2.5 rounded-full flex-shrink-0 mt-1.5 ${dotCls} ring-2 ring-ring-base/40`}
                    title={title}
                  ></span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-sm font-medium ${labelCls}`}>
                        {label}
                      </span>
                      <span className="text-xs text-text-muted font-mono">{formatTime(entry.timestamp)}</span>
                    </div>
                    {(isError || isWarning) && entry.message && (
                      <div className={`text-xs ${msgCls} mt-1 break-all font-mono`}>{entry.message}</div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Modal>
  );
};

export default HeartbeatHistoryModal;
