import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import Editor from '@monaco-editor/react';
import { io } from 'socket.io-client';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { monacoThemeId, registerMonacoThemes } from '../utils/monacoThemes';
import {
  Bell, Plus, Trash2, CheckCircle2, Loader2, Radio,
} from 'lucide-react';
import { cn } from '../utils/cn';

const API_URL = import.meta.env.VITE_API_URL || '';

// 前端兜底美化：与后端 NotificationManager.prettyXml 同款。
// 覆盖两类场景：1) /history 拉到的旧通知是美化前的单行 XML；
// 2) 万一后端某帧没美化，前端展示前再兜一次。已多行的原样返回。
function prettyXml(xml) {
  if (typeof xml !== 'string' || !xml.trim()) return xml;
  if (/\n\s*<\S/.test(xml)) return xml;
  let out = '';
  let indent = 0;
  const pad = (n) => '  '.repeat(n);
  const tokens = xml.replace(/>\s+</g, '><').trim().match(/<[^>]*>|[^<]+/g) || [];
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    if (tok.startsWith('<?') || tok.startsWith('<!')) {
      out += tok + '\n';
    } else if (tok.startsWith('</')) {
      indent = Math.max(0, indent - 1);
      out += pad(indent) + tok;
      if (tokens[i + 1] && !tokens[i + 1].startsWith('<')) out += tokens[++i];
      out += '\n';
    } else if (tok.startsWith('<') && tok.endsWith('/>')) {
      out += pad(indent) + tok + '\n';
    } else if (tok.startsWith('<')) {
      out += pad(indent) + tok;
      if (tokens[i + 1] && !tokens[i + 1].startsWith('<')) {
        out += tokens[++i];
        if (tokens[i + 1] && tokens[i + 1].startsWith('</')) {
          out += tokens[++i] + '\n';
        } else {
          out += '\n';
          indent++;
        }
      } else {
        out += '\n';
        indent++;
      }
    } else {
      out += pad(indent) + tok + '\n';
    }
  }
  return out.trim();
}

// 默认的 create-subscription XML。
// NETCONF 标准订阅：订阅 NETCONF 流的通知。
// 用户可在编辑器里改成带 filter 的形式，例如：
//   <create-subscription>
//     <stream>NETCONF</stream>
//     <filter type="subtree"><configuration/></filter>
//   </create-subscription>
const DEFAULT_SUBSCRIPTION_XML = `<rpc>
  <create-subscription>
    <stream>NETCONF</stream>
  </create-subscription>
</rpc>`;

const NotificationPage = ({ selectedDeviceId }) => {
  const { theme } = useTheme();
  const { t } = useI18n();
  const [subscriptions, setSubscriptions] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [loading, setLoading] = useState(false);
  const [subscriptionXml, setSubscriptionXml] = useState(DEFAULT_SUBSCRIPTION_XML);
  const socketRef = useRef(null);

  useEffect(() => {
    // Initialize WebSocket connection
    socketRef.current = io(window.location.origin);

    socketRef.current.on('notification', (data) => {
      setNotifications(prev => [data, ...prev]);
    });

    // 设备断联自动重连成功后，后端按登记的 XML 在新连接上重建订阅，
    // 新订阅的 subId 与旧的不同，这里用后端推来的新列表替换掉该连接的旧订阅卡片，
    // 否则前端会拿着失效的旧 subId 去取消订阅，导致 404。
    socketRef.current.on('subscriptionsRestored', ({ connectionId, subscriptions: restored }) => {
      if (!connectionId || !Array.isArray(restored)) return;
      setSubscriptions(prev => {
        const others = prev.filter(s => s.connectionId !== connectionId);
        const newOnes = restored.map(s => ({
          id: s.id,
          connectionId: s.connectionId,
          xml: s.xml
        }));
        return [...others, ...newOnes];
      });
    });

    return () => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
    };
  }, []);

  // 挂载时恢复订阅列表 + 通知历史。
  // 由于 App.jsx 已让 NotificationPage 常驻挂载（切页只隐藏不卸载），
  // 这里主要覆盖「页面首次加载 / 浏览器刷新」后重建状态的场景。
  // 仅在已选中设备时拉取，避免无设备时发空请求。
  useEffect(() => {
    if (!selectedDeviceId) {
      setSubscriptions([]);
      setNotifications([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const [subsRes, histRes] = await Promise.all([
          axios.get(`${API_URL}/api/notifications/subscriptions`, {
            params: { connectionId: selectedDeviceId }
          }),
          axios.get(`${API_URL}/api/notifications/history`, {
            params: { connectionId: selectedDeviceId, limit: 200 }
          }),
        ]);
        if (cancelled) return;
        setSubscriptions((subsRes.data || []).map(s => ({
          id: s.id,
          connectionId: s.connectionId,
          xml: s.xml
        })));
        // 历史按时间倒序展示（后端 push 时已是新→旧，history 是旧→新）
        setNotifications((histRes.data || []).slice().reverse());
      } catch (error) {
        console.error('Error restoring notification state:', error);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedDeviceId]);

  const handleSubscribe = async () => {
    if (!selectedDeviceId) {
      alert(t('notification.selectDeviceAlert'));
      return;
    }

    try {
      setLoading(true);
      const result = await axios.post(`${API_URL}/api/notifications/subscribe`, {
        connectionId: selectedDeviceId,
        message: subscriptionXml
      });

      setSubscriptions(prev => [...prev, {
        id: result.data.subscriptionId,
        connectionId: selectedDeviceId,
        xml: subscriptionXml
      }]);

      alert(t('notification.createOk'));
    } catch (error) {
      console.error('Error creating subscription:', error);
      alert(t('notification.createFail') + (error.response?.data?.error || error.message));
    } finally {
      setLoading(false);
    }
  };

  const handleUnsubscribe = async (subscriptionId) => {
    if (!selectedDeviceId) {
      alert(t('notification.selectDeviceAlert'));
      return;
    }

    try {
      await axios.post(`${API_URL}/api/notifications/unsubscribe`, {
        connectionId: selectedDeviceId,
        subscriptionId
      });

      setSubscriptions(prev => prev.filter(sub => sub.id !== subscriptionId));
      alert(t('notification.cancelOk'));
    } catch (error) {
      console.error('Error cancelling subscription:', error);
      alert(t('notification.cancelFail') + (error.response?.data?.error || error.message));
    }
  };

  const handleClearNotifications = async () => {
    setNotifications([]);
  };

  if (!selectedDeviceId) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-center p-8 card max-w-md">
          <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-elevated/60 flex items-center justify-center text-text-muted">
            <Bell className="h-8 w-8" strokeWidth={1.5} />
          </div>
          <h2 className="text-xl font-semibold text-text mb-2">{t('notification.selectDevice')}</h2>
          <p className="text-text-muted text-sm">{t('notification.selectDeviceHint')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col">
      <div className="mb-6">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-green-500 to-emerald-600 flex items-center justify-center shadow-md">
            <Bell className="h-5 w-5 text-white" strokeWidth={2.2} />
          </div>
          <h2 className="text-2xl font-bold bg-gradient-to-r from-green-400 to-emerald-400 bg-clip-text text-transparent">
            {t('notification.title')}
          </h2>
        </div>
        <div className="flex flex-wrap items-end gap-4 p-4 bg-surface/50 rounded-xl border border-line-soft/70">
          <div className="flex-1 min-w-[250px]">
            <div className="text-sm font-medium text-text-soft mb-1">{t('notification.selectedDevice')}</div>
            <div className="px-4 py-3 bg-app border border-line rounded-xl text-text-soft">
              {selectedDeviceId}
            </div>
          </div>
          <div className="flex gap-3 pt-6">
            <button onClick={handleSubscribe} className="btn btn-success btn-md">
              <Plus className="h-4 w-4" strokeWidth={2.4} />
              <span>{t('notification.subscribe')}</span>
            </button>
            <button onClick={handleClearNotifications} className="btn btn-danger btn-md">
              <Trash2 className="h-4 w-4" strokeWidth={2.2} />
              <span>{t('notification.clear')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* 订阅 XML 编辑器 */}
      <div className="mb-6 card p-5">
        <div className="flex items-center gap-2 mb-3">
          <div className="w-1.5 h-6 rounded bg-gradient-to-b from-green-500 to-emerald-500"></div>
          <h3 className="text-lg font-semibold text-text-soft">{t('notification.subXml')}</h3>
          <span className="text-xs text-text-muted ml-2">{t('notification.subXmlHint')}</span>
        </div>
        <div className="h-48 rounded-xl overflow-hidden border border-line-soft">
          <Editor
            height="100%"
            defaultLanguage="xml"
            value={subscriptionXml}
            onChange={(value) => setSubscriptionXml(value || '')}
            theme={monacoThemeId(theme)}
            beforeMount={registerMonacoThemes}
            options={{
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              wordWrap: 'on',
              fontSize: 13,
              lineNumbers: 'on',
              automaticLayout: true
            }}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 flex-1 min-h-0">
        {/* 订阅列表 */}
        <div className="card p-5 flex flex-col">
          <div className="flex items-center gap-2 mb-4">
            <div className="w-1.5 h-6 rounded bg-gradient-to-b from-green-500 to-emerald-500"></div>
            <h3 className="text-lg font-semibold text-text-soft">{t('notification.subscriptions')}</h3>
          </div>
          {subscriptions.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-32 text-text-muted gap-2">
              <Radio className="w-12 h-12 opacity-50" strokeWidth={1.5} />
              <span>{t('notification.noSubs')}</span>
            </div>
          ) : (
            <div className="space-y-3 max-h-[calc(100%-4rem)] overflow-y-auto">
              {subscriptions.map((sub) => (
                <div key={sub.id} className="p-4 bg-app/50 rounded-xl border border-line-soft/70 hover:border-green-500/50 transition-colors">
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-sm font-medium text-green-400">{t('notification.unsubId')}{sub.id}</div>
                    <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></div>
                  </div>
                  <div className="text-xs text-text-muted mb-3 truncate font-mono" title={sub.xml}>
                    {sub.xml}
                  </div>
                  <button
                    onClick={() => handleUnsubscribe(sub.id)}
                    className="w-full btn btn-danger btn-sm"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={2.2} />
                    <span>{t('notification.unsubscribe')}</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 通知历史 */}
        <div className="card p-5 lg:col-span-2 flex flex-col">
          <div className="flex items-center gap-2 mb-4">
            <div className="w-1.5 h-6 rounded bg-gradient-to-b from-green-500 to-emerald-500"></div>
            <h3 className="text-lg font-semibold text-text-soft">{t('notification.history')}</h3>
            {notifications.length > 0 && (
              <span className="ml-auto px-3 py-1 bg-green-500/20 text-green-400 rounded-full text-xs font-medium">
                {t('notification.count', { n: notifications.length })}
              </span>
            )}
          </div>
          {loading ? (
            <div className="flex flex-col items-center justify-center h-48 text-text-muted gap-3">
              <Loader2 className="h-10 w-10 text-green-500 animate-spin" />
              <span className="text-lg">{t('notification.loading')}</span>
            </div>
          ) : notifications.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-text-muted gap-2">
              <Bell className="w-16 h-16 opacity-50" strokeWidth={1.5} />
              <span className="text-lg">{t('notification.none')}</span>
              <span className="text-sm opacity-75">{t('notification.noneHint')}</span>
            </div>
          ) : (
            <div className="space-y-3 max-h-[calc(100%-4rem)] overflow-y-auto pr-2">
              {notifications.map((notification, index) => (
                <div
                  key={index}
                  className="p-4 bg-app/50 rounded-xl border border-line-soft/70 hover:border-green-500/30 transition-colors slide-in"
                >
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-green-500/20 to-emerald-500/20 flex items-center justify-center">
                        <CheckCircle2 className="w-4 h-4 text-green-400" strokeWidth={2.2} />
                      </div>
                      <div>
                        <div className="text-sm font-medium text-text-soft">{notification.connectionId}</div>
                        <div className="text-xs text-text-muted">{new Date(notification.timestamp).toLocaleString()}</div>
                      </div>
                    </div>
                    <div className="text-xs text-text-muted bg-surface/50 px-2 py-1 rounded-lg">
                      {notification.subscriptionId}
                    </div>
                  </div>
                  <div className="text-xs font-mono bg-app p-3 rounded-lg overflow-auto max-h-40 text-text-soft border border-line-soft/70">
                    <pre>{prettyXml(notification.content)}</pre>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default NotificationPage;
