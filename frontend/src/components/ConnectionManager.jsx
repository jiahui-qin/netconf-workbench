import React, { useState, useEffect, useRef, useCallback } from 'react';
import axios from 'axios';
import io from 'socket.io-client';
import {
  Plus, Trash2, Server, Globe, Hash, User, Lock, Tag,
  CheckCircle2, XCircle, Plug, ListChecks, Loader2, MinusCircle,
  Pencil, CloudDownload, AlertTriangle, X,
} from 'lucide-react';
import Modal from './Modal';
import Button from './Button';
import { cn } from '../utils/cn';
import { useI18n } from '../context/I18nContext';
import * as yangApi from '../utils/yangApi';

// 根据环境确定API地址
const API_URL = import.meta.env.VITE_API_URL || '';

// 带前导图标的输入框。
// 必须定义在组件函数外（模块级），否则每次渲染都产生新的函数引用，
// React 会把它当作不同的组件类型卸载并重建 <input> DOM 节点——
// 表现为每输入一个字符输入框就失焦。
const Field = ({ icon: Icon, ...props }) => (
  <div className="relative">
    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-text-muted">
      <Icon className="h-[1.1em] w-[1.1em]" strokeWidth={2.2} />
    </div>
    <input
      {...props}
      className={cn('input pl-10', props.className)}
    />
  </div>
);

// 共享的导入进度面板：只在有导入活动（进行中 / 已有日志）时显示。
// 同样定义在模块级：状态由父组件通过 props 传入，避免内联定义导致的失焦/
// 重建问题（虽不直接持有 input，但内联组件每次渲染都会被卸载重建其子树，
// 影响其中可能的焦点状态与性能）。
const ImportProgressPanel = ({
  t, importing, importPhase, importMsg, importCurrent, importTotal, importLog,
}) => {
  if (!importing && !importPhase && importLog.length === 0) return null;
  return (
    <div className="rounded-xl border border-line/70 bg-elevated/40 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-2.5 border-b border-line-soft/70">
        {importing ? (
          <Loader2 className="h-4 w-4 text-emerald-700 animate-spin" />
        ) : importPhase === 'done' ? (
          <CheckCircle2 className="h-4 w-4 text-emerald-700" />
        ) : importPhase === 'error' ? (
          <AlertTriangle className="h-4 w-4 text-red-600" />
        ) : (
          <CloudDownload className="h-4 w-4 text-emerald-700" />
        )}
        <span className="text-sm font-medium text-text">{t('connection.importHeader')}</span>
        {importTotal > 0 && (
          <span className="text-xs text-text-muted ml-auto">
            {importing ? t('connection.importProgress', { cur: importCurrent, total: importTotal }) : t('connection.importTotal', { total: importTotal })}
          </span>
        )}
      </div>
      {/* 进度条 */}
      {importTotal > 0 && (
        <div className="h-1 bg-line-soft/40">
          <div
            className={cn(
              'h-full transition-all duration-300',
              importPhase === 'error' ? 'bg-red-500' : 'bg-emerald-500'
            )}
            style={{ width: `${importTotal > 0 ? Math.round((importCurrent / importTotal) * 100) : 0}%` }}
          />
        </div>
      )}
      {/* 当前状态文案 */}
      {importMsg && (
        <div className="px-4 py-2 text-xs text-text-soft break-all">{importMsg}</div>
      )}
      {/* 明细日志（最多展示最近若干条，失败项标红） */}
      {importLog.length > 0 && (
        <div className="max-h-32 overflow-y-auto px-4 py-2 border-t border-line-soft/50 space-y-1">
          {importLog.slice(-30).map((entry, i) => (
            <div key={i} className="text-xs flex gap-2 items-start">
              <span className="text-text-muted shrink-0 tabular-nums">
                {new Date(entry.ts).toLocaleTimeString()}
              </span>
              <span className={entry.error ? 'text-red-600' : entry.saved ? 'text-emerald-700' : 'text-text-soft'}>
                {entry.message}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const ConnectionManager = ({ onClose }) => {
  const { t } = useI18n();
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newDevice, setNewDevice] = useState({
    id: '',
    host: '',
    port: '830',
    username: '',
    password: ''
  });
  const [adding, setAdding] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);

  // 编辑设备状态：editingDevice 为待编辑设备对象（null 表示未进入编辑）。
  // editForm 含 id/host/port/username/password，其中 id 即「改名」字段。
  const [editingDevice, setEditingDevice] = useState(null);
  const [editForm, setEditForm] = useState({ id: '', host: '', port: '830', username: '', password: '' });
  const [editTesting, setEditTesting] = useState(false);
  const [editTestResult, setEditTestResult] = useState(null);
  const [editSaving, setEditSaving] = useState(false);

  // 从设备导入 YANG 模型（<get-schema>）的进度状态。
  // 进度按 progressKey/connectionId 过滤，每个导入目标一个 key：
  //   - 新建表单：`new-${ts}`（每次点导入生成）
  //   - 编辑表单：`edit-${id}-${ts}`
  //   - 已连接设备列表项：设备 id（直接复用）
  // importKey 标记当前正在追踪进度的目标，socket 监听只渲染匹配它的进度。
  const [importKey, setImportKey] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importPhase, setImportPhase] = useState('');
  const [importMsg, setImportMsg] = useState('');
  const [importCurrent, setImportCurrent] = useState(0);
  const [importTotal, setImportTotal] = useState(0);
  const [importLog, setImportLog] = useState([]);
  const socketRef = useRef(null);

  useEffect(() => {
    fetchDevices();
  }, []);

  // 监听后端 schemaImportProgress 事件，实时展示从设备拉模型的进度。
  // 复刻 YangGeneratorModal 的 socket 模式：useRef 持有连接，按 importKey 过滤，
  // 卸载时 disconnect。socket 在组件 mount 时建立（导入可能在任意时刻发起）。
  // 依赖 importKey：key 变化时重挂监听，使新导入目标的进度从头渲染。
  useEffect(() => {
    const sock = io();
    socketRef.current = sock;
    sock.on('schemaImportProgress', (payload) => {
      if (!payload || !importKey || payload.connectionId !== importKey) return;
      setImportPhase(payload.phase || '');
      if (typeof payload.message === 'string') setImportMsg(payload.message);
      if (typeof payload.current === 'number') setImportCurrent(payload.current);
      if (typeof payload.total === 'number') setImportTotal(payload.total);
      setImportLog((prev) => {
        const next = [...prev, {
          phase: payload.phase,
          identifier: payload.identifier,
          version: payload.version,
          current: payload.current,
          total: payload.total,
          message: payload.message,
          saved: payload.saved,
          error: payload.error,
          ts: Date.now(),
        }];
        return next.length > 200 ? next.slice(-200) : next;
      });
      if (payload.phase === 'done' || payload.phase === 'error') {
        setImporting(false);
      }
    });
    return () => {
      sock.disconnect();
      socketRef.current = null;
    };
  }, [importKey]);

  // 重置导入进度面板状态（开始一次新导入前调用）
  const resetImportProgress = useCallback((key) => {
    setImportKey(key);
    setImportPhase('list');
    setImportMsg(t('connection.importStarting'));
    setImportCurrent(0);
    setImportTotal(0);
    setImportLog([]);
  }, [t]);

  // 清空导入进度面板（关闭表单 / 切换目标时）
  const clearImportProgress = useCallback(() => {
    setImportKey(null);
    setImportPhase('');
    setImportMsg('');
    setImportCurrent(0);
    setImportTotal(0);
    setImportLog([]);
    setImporting(false);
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

  const handleTestConnection = async () => {
    if (!newDevice.host || !newDevice.port || !newDevice.username || !newDevice.password) {
      alert(t('connection.fillAll'));
      return;
    }

    try {
      setTesting(true);
      setTestResult(null);
      const response = await axios.post(`${API_URL}/api/connections/test`, {
        config: {
          host: newDevice.host,
          port: newDevice.port,
          username: newDevice.username,
          password: newDevice.password
        }
      });
      setTestResult({ success: true, message: response.data.message });
    } catch (error) {
      console.error('Test connection failed:', error);
      setTestResult({
        success: false,
        message: error.response?.data?.message || error.message
      });
    } finally {
      setTesting(false);
    }
  };

  // 从新建表单的凭据导入 YANG 模型（临时连接，拉完即关）。
  const handleImportNew = useCallback(async () => {
    if (!newDevice.host || !newDevice.username || !newDevice.password) {
      alert(t('connection.fillHostUser'));
      return;
    }
    if (importing) return;
    const key = `new-${Date.now()}`;
    resetImportProgress(key);
    setImporting(true);
    try {
      await yangApi.importWithConfig(
        {
          host: newDevice.host,
          port: newDevice.port,
          username: newDevice.username,
          password: newDevice.password,
        },
        key
      );
    } catch (e) {
      setImportPhase('error');
      setImportMsg(t('connection.importFail') + e.message);
      setImporting(false);
    }
  }, [newDevice, importing, resetImportProgress, t]);

  const handleAddDevice = async (e) => {
    e.preventDefault();
    try {
      setAdding(true);
      console.log('Adding device:', newDevice);
      const response = await axios.post(`${API_URL}/api/connections/add`, {
        id: newDevice.id,
        config: {
          host: newDevice.host,
          port: newDevice.port,
          username: newDevice.username,
          password: newDevice.password
        }
      });
      console.log('Add device response:', response.data);
      setShowAddForm(false);
      setNewDevice({
        id: '',
        host: '',
        port: '830',
        username: '',
        password: ''
      });
      setTestResult(null);
      clearImportProgress();
      // 直接刷新设备列表，不需要延迟
      console.log('Refreshing devices...');
      await fetchDevices();
    } catch (error) {
      console.error('Error adding device:', error);
      alert(t('connection.addFail') + (error.response?.data?.error || error.message));
    } finally {
      setAdding(false);
    }
  };

  // ---- 编辑设备 ----

  // 进入编辑模式：把设备填入 editForm，清掉编辑相关的测试/导入结果。
  const openEdit = useCallback((device) => {
    // 虚拟演示设备不可编辑：后端亦会拒绝，这里提前拦截避免进入编辑表单
    if (!device || device.virtual) return;
    setEditingDevice(device);
    setEditForm({
      id: device.id,
      host: device.config.host,
      port: device.config.port,
      username: device.config.username,
      password: '', // 出于安全不回显旧密码，用户可留空表示不改
    });
    setEditTestResult(null);
    clearImportProgress();
  }, [clearImportProgress]);

  const cancelEdit = useCallback(() => {
    setEditingDevice(null);
    setEditTestResult(null);
    clearImportProgress();
  }, [clearImportProgress]);

  // 编辑表单的测试连接：用当前 editForm 的凭据测一次。
  const handleTestEdit = useCallback(async () => {
    if (!editForm.host || !editForm.username) {
      alert(t('connection.fillHostUserEdit'));
      return;
    }
    if (!editForm.password) {
      // 测试连接需要密码；留空则提示用户先填
      alert(t('connection.fillPwdTest'));
      return;
    }
    try {
      setEditTesting(true);
      setEditTestResult(null);
      const response = await axios.post(`${API_URL}/api/connections/test`, {
        config: {
          host: editForm.host,
          port: editForm.port,
          username: editForm.username,
          password: editForm.password
        }
      });
      setEditTestResult({ success: true, message: response.data.message });
    } catch (error) {
      setEditTestResult({
        success: false,
        message: error.response?.data?.message || error.message
      });
    } finally {
      setEditTesting(false);
    }
  }, [editForm, t]);

  // 保存编辑。PUT /api/connections/:id，body 含 config 与可选 newId（改名）。
  // 密码留空表示不改：后端 updateDevice 会保留旧密码。
  const handleSaveEdit = useCallback(async () => {
    if (!editingDevice) return;
    if (!editForm.host || !editForm.username) {
      alert(t('connection.fillHostUserEdit'));
      return;
    }
    try {
      setEditSaving(true);
      const body = {
        config: {
          host: editForm.host,
          port: editForm.port,
          username: editForm.username,
        },
      };
      if (editForm.password) body.config.password = editForm.password;
      // 改名：id 字段变了才传 newId
      if (editForm.id && editForm.id !== editingDevice.id) {
        body.newId = editForm.id;
      }
      await axios.put(`${API_URL}/api/connections/${editingDevice.id}`, body);
      setEditingDevice(null);
      setEditTestResult(null);
      clearImportProgress();
      await fetchDevices();
    } catch (error) {
      alert(t('connection.updateFail') + (error.response?.data?.error || error.message));
    } finally {
      setEditSaving(false);
    }
  }, [editingDevice, editForm, clearImportProgress, t]);

  // 从编辑表单的凭据导入 YANG 模型（临时连接，拉完即关）。
  // 优先用 editForm 里改后的凭据，让用户「填好新凭据 → 先导入 → 再保存」。
  const handleImportEdit = useCallback(async () => {
    if (!editForm.host || !editForm.username) {
      alert(t('connection.fillHostUser'));
      return;
    }
    if (!editForm.password) {
      alert(t('connection.fillPwdImport'));
      return;
    }
    if (importing) return;
    const key = `edit-${editingDevice?.id || 'x'}-${Date.now()}`;
    resetImportProgress(key);
    setImporting(true);
    try {
      await yangApi.importWithConfig(
        {
          host: editForm.host,
          port: editForm.port,
          username: editForm.username,
          password: editForm.password,
        },
        key
      );
    } catch (e) {
      setImportPhase('error');
      setImportMsg(t('connection.importFail') + e.message);
      setImporting(false);
    }
  }, [editForm, editingDevice, importing, resetImportProgress, t]);

  // 已连接设备的导入：用现有 connectionId，复用后端 fetchSchemasFromDevice。
  const handleImportConnected = useCallback(async (device) => {
    if (importing) return;
    const key = device.id;
    resetImportProgress(key);
    setImporting(true);
    try {
      await yangApi.importFromDevice(device.id);
    } catch (e) {
      setImportPhase('error');
      setImportMsg(t('connection.importFail') + e.message);
      setImporting(false);
    }
  }, [importing, resetImportProgress, t]);

  const handleDeleteDevice = async (id) => {
    if (window.confirm(t('connection.confirmDelete'))) {
      try {
        await axios.delete(`${API_URL}/api/connections/${id}`);
        // 若正在编辑被删的设备，退出编辑
        if (editingDevice && editingDevice.id === id) {
          cancelEdit();
        }
        fetchDevices();
      } catch (error) {
        console.error('Error deleting device:', error);
        alert(t('connection.deleteFail') + (error.response?.data?.error || error.message));
      }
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

  return (
    <Modal
      onClose={onClose}
      size="lg"
      headerIcon={Server}
      headerAccent="bg-gradient-to-br from-blue-500 to-indigo-600"
      header={
        <div>
          <h2 className="text-xl font-bold text-text">{t('connection.title')}</h2>
          <p className="text-sm text-text-muted">{t('connection.sub')}</p>
        </div>
      }
    >
      {/* 添加设备按钮 */}
      <div className="mb-6">
        <Button
          variant={showAddForm ? 'secondary' : 'primary'}
          size="lg"
          icon={showAddForm ? MinusCircle : Plus}
          onClick={() => { setShowAddForm(!showAddForm); if (showAddForm) clearImportProgress(); }}
        >
          {showAddForm ? t('connection.cancelAdding') : t('connection.addNew')}
        </Button>
      </div>

      {/* 添加设备表单 */}
      {showAddForm && (
        <div className="mb-8 bg-elevated/40 rounded-2xl p-6 border border-line-soft/70">
          <h3 className="text-lg font-semibold text-text mb-4">{t('connection.addConfig')}</h3>
          <form onSubmit={handleAddDevice} className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.deviceId')}</label>
                <Field
                  icon={Tag}
                  type="text"
                  value={newDevice.id}
                  onChange={(e) => setNewDevice({ ...newDevice, id: e.target.value })}
                  placeholder={t('connection.placeholderId')}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.host')}</label>
                <Field
                  icon={Globe}
                  type="text"
                  value={newDevice.host}
                  onChange={(e) => setNewDevice({ ...newDevice, host: e.target.value })}
                  placeholder={t('connection.placeholderHost')}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.port')}</label>
                <Field
                  icon={Hash}
                  type="number"
                  value={newDevice.port}
                  onChange={(e) => setNewDevice({ ...newDevice, port: e.target.value })}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.username')}</label>
                <Field
                  icon={User}
                  type="text"
                  value={newDevice.username}
                  onChange={(e) => setNewDevice({ ...newDevice, username: e.target.value })}
                  placeholder={t('connection.placeholderUser')}
                  required
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.password')}</label>
                <Field
                  icon={Lock}
                  type="password"
                  value={newDevice.password}
                  onChange={(e) => setNewDevice({ ...newDevice, password: e.target.value })}
                  placeholder="••••••••"
                  required
                />
              </div>
            </div>
            <div className="pt-4 flex flex-col sm:flex-row gap-3">
              <Button
                type="button"
                variant="secondary"
                size="lg"
                icon={Plug}
                loading={testing}
                onClick={handleTestConnection}
                disabled={testing}
                className="sm:flex-none"
              >
                {testing ? t('connection.testing') : t('connection.testConnection')}
              </Button>
              <Button
                type="submit"
                variant="success"
                size="lg"
                icon={Plus}
                loading={adding}
                disabled={adding}
                className="sm:flex-none"
              >
                {adding ? t('connection.adding') : t('connection.addDevice')}
              </Button>
              {/* 从设备导入：用当前表单凭据建临时连接拉模型，拉完即关。
                  可在添加设备前先把模型拉到本地，无需先登记设备。 */}
              <Button
                type="button"
                variant="secondary"
                size="lg"
                icon={CloudDownload}
                loading={importing}
                onClick={handleImportNew}
                disabled={importing}
                className="sm:flex-none"
              >
                {importing ? t('connection.importing') : t('connection.importFromDevice')}
              </Button>
            </div>
            {testResult && (
              <div className={cn(
                'mt-4 p-4 rounded-xl flex items-center gap-2 text-sm',
                testResult.success
                  ? 'bg-green-500/10 border border-green-500/30 text-emerald-700'
                  : 'bg-red-500/10 border border-red-500/30 text-red-600'
              )}>
                {testResult.success
                  ? <CheckCircle2 className="h-5 w-5 shrink-0" />
                  : <XCircle className="h-5 w-5 shrink-0" />}
                <span className="font-medium">{testResult.message}</span>
              </div>
            )}
            {/* 导入进度面板（新建表单的导入目标） */}
            <ImportProgressPanel
              t={t}
              importing={importing}
              importPhase={importPhase}
              importMsg={importMsg}
              importCurrent={importCurrent}
              importTotal={importTotal}
              importLog={importLog}
            />
          </form>
        </div>
      )}

      {/* 现有设备列表 */}
      <div>
        <h3 className="text-lg font-semibold text-text mb-4 flex items-center gap-2">
          <ListChecks className="h-5 w-5 text-text-muted" />
          {t('connection.devices')}
        </h3>
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <Loader2 className="h-9 w-9 text-accent animate-spin" />
            <span className="ml-3 text-text-muted">{t('connection.loadingDevices')}</span>
          </div>
        ) : devices.length === 0 ? (
          <div className="text-center py-12 bg-elevated/30 rounded-xl border border-line-soft/70">
            <Server className="h-14 w-14 mx-auto mb-4 text-text-muted" strokeWidth={1.5} />
            <p className="text-text-muted text-lg mb-1">{t('connection.noDevices')}</p>
            <p className="text-text-muted text-sm">{t('connection.noDevicesHint')}</p>
          </div>
        ) : (
          <div className="space-y-3">
            {devices.map((device) => (
              <div
                key={device.id}
                className="bg-elevated/40 rounded-xl p-5 border border-line-soft/70 hover:border-accent/40 transition-all"
              >
                {/* 编辑模式：展开内联编辑表单 */}
                {editingDevice && editingDevice.id === device.id ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="font-semibold text-text text-lg flex items-center gap-2">
                        <Pencil className="h-4 w-4 text-accent" />
                        {t('connection.editing')}{device.id}
                      </h4>
                      <button
                        onClick={cancelEdit}
                        className="p-2 text-text-muted hover:text-text hover:bg-line-soft/40 rounded-lg transition-colors"
                        title={t('connection.cancelEdit')}
                      >
                        <X className="h-5 w-5" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="md:col-span-2">
                        <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.deviceId')}</label>
                        <Field
                          icon={Tag}
                          type="text"
                          value={editForm.id}
                          onChange={(e) => setEditForm({ ...editForm, id: e.target.value })}
                          placeholder={t('connection.placeholderId')}
                        />
                        <p className="text-xs text-text-muted mt-1">{t('connection.renameHint')}</p>
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.host')}</label>
                        <Field
                          icon={Globe}
                          type="text"
                          value={editForm.host}
                          onChange={(e) => setEditForm({ ...editForm, host: e.target.value })}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.port')}</label>
                        <Field
                          icon={Hash}
                          type="number"
                          value={editForm.port}
                          onChange={(e) => setEditForm({ ...editForm, port: e.target.value })}
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.username')}</label>
                        <Field
                          icon={User}
                          type="text"
                          value={editForm.username}
                          onChange={(e) => setEditForm({ ...editForm, username: e.target.value })}
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-sm font-medium text-text-soft mb-2">{t('connection.password')}</label>
                        <Field
                          icon={Lock}
                          type="password"
                          value={editForm.password}
                          onChange={(e) => setEditForm({ ...editForm, password: e.target.value })}
                          placeholder={t('connection.passwordEditPlaceholder')}
                        />
                      </div>
                    </div>
                    {/* 已连接设备编辑提示：保存会断开旧连接 */}
                    {device.status === 'connected' && (
                      <p className="text-xs text-amber-700 flex items-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5" />
                        {t('connection.connectedEditWarn')}
                      </p>
                    )}
                    <div className="pt-2 flex flex-col sm:flex-row gap-3">
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        icon={Plug}
                        loading={editTesting}
                        onClick={handleTestEdit}
                        disabled={editTesting}
                        className="sm:flex-none"
                      >
                        {editTesting ? t('connection.testing') : t('connection.testConnection')}
                      </Button>
                      <Button
                        type="button"
                        variant="success"
                        size="lg"
                        icon={CheckCircle2}
                        loading={editSaving}
                        onClick={handleSaveEdit}
                        disabled={editSaving}
                        className="sm:flex-none"
                      >
                        {editSaving ? t('connection.saving') : t('connection.save')}
                      </Button>
                      {/* 从设备导入：用编辑后的凭据建临时连接拉模型 */}
                      <Button
                        type="button"
                        variant="secondary"
                        size="lg"
                        icon={CloudDownload}
                        loading={importing}
                        onClick={handleImportEdit}
                        disabled={importing}
                        className="sm:flex-none"
                      >
                        {importing ? t('connection.importing') : t('connection.importFromDevice')}
                      </Button>
                    </div>
                    {editTestResult && (
                      <div className={cn(
                        'p-4 rounded-xl flex items-center gap-2 text-sm',
                        editTestResult.success
                          ? 'bg-green-500/10 border border-green-500/30 text-emerald-700'
                          : 'bg-red-500/10 border border-red-500/30 text-red-600'
                      )}>
                        {editTestResult.success
                          ? <CheckCircle2 className="h-5 w-5 shrink-0" />
                          : <XCircle className="h-5 w-5 shrink-0" />}
                        <span className="font-medium">{editTestResult.message}</span>
                      </div>
                    )}
                    {/* 导入进度面板（编辑表单的导入目标） */}
                    <ImportProgressPanel
              t={t}
              importing={importing}
              importPhase={importPhase}
              importMsg={importMsg}
              importCurrent={importCurrent}
              importTotal={importTotal}
              importLog={importLog}
            />
                  </div>
                ) : (
                  /* 普通展示模式 */
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <div className="flex items-center space-x-3 mb-2">
                        <h4 className="font-semibold text-text text-lg">{device.id}</h4>
                        {device.virtual && (
                          <span className="shrink-0 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 text-[11px] font-semibold border border-emerald-500/25">
                            {t('connection.demoBadge')}
                          </span>
                        )}
                        <div className={cn('w-3 h-3 rounded-full', getStatusColor(device.status))}></div>
                      </div>
                      <div className="text-text-soft flex items-center text-sm gap-2">
                        <Globe className="h-4 w-4 text-text-muted" />
                        {device.config.host}:{device.config.port}
                      </div>
                      <div className="text-text-muted text-sm mt-1 flex items-center gap-2">
                        <User className="h-4 w-4 text-text-muted" />
                        {device.config.username}
                      </div>
                      {device.virtual && (
                        <p className="text-xs text-text-muted mt-1.5">{t('connection.demoHint')}</p>
                      )}
                      {/* 已连接设备的导入按钮：复用现有持久连接 */}
                      {device.status === 'connected' && (
                        <button
                          onClick={() => handleImportConnected(device)}
                          disabled={importing}
                          className="mt-3 inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                          title={t('connection.importTooltip')}
                        >
                          <CloudDownload className="h-3.5 w-3.5" />
                          {importing && importKey === device.id ? t('connection.importingShort') : t('connection.importFromDevice')}
                        </button>
                      )}
                    </div>
                    {!device.virtual && (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => openEdit(device)}
                          className="p-2 text-text-muted hover:text-accent hover:bg-accent/10 rounded-lg transition-colors"
                          title={t('connection.editDevice')}
                        >
                          <Pencil className="h-5 w-5" />
                        </button>
                        <button
                          onClick={() => handleDeleteDevice(device.id)}
                          className="p-2 text-text-muted hover:text-red-600 hover:bg-red-500/10 rounded-lg transition-colors"
                          title={t('connection.deleteDevice')}
                        >
                          <Trash2 className="h-5 w-5" />
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 列表项已连接设备导入的进度面板（独立于表单，挂在列表下方） */}
      {editingDevice === null && !showAddForm && importKey && !loading && devices.length > 0 && (
        <div className="mt-4">
          <ImportProgressPanel
            t={t}
            importing={importing}
            importPhase={importPhase}
            importMsg={importMsg}
            importCurrent={importCurrent}
            importTotal={importTotal}
            importLog={importLog}
          />
        </div>
      )}
    </Modal>
  );
};

export default ConnectionManager;
