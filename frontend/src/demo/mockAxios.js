// 静态演示模式的 axios 替代：在浏览器内存中模拟 NETCONF Workbench 后端。
// 不发起任何真实网络请求，不连接真实设备，也不包含 YANG 引擎。
import { emit } from './demoBus';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const nowIso = () => new Date().toISOString();
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

class DemoApiError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.response = { status, data: { error: message, message } };
  }
}

const DEMO_YANG = `module demo-device {
  namespace "urn:demo:device";
  prefix dd;

  description
    "Built-in demo YANG model for the virtual NETCONF device.
     Small, self-explanatory fields, safe to edit.";

  revision 2026-11-01 {
    description "Initial demo model.";
  }

  container device-info {
    config false;
    description "Read-only device metadata (shown via <get>).";
    leaf model-name { type string; }
    leaf serial-number { type string; }
    leaf firmware-version { type string; }
    leaf uptime-seconds { type uint32; }
  }

  container interfaces {
    description "Physical and logical interfaces.";
    list interface {
      key "name";
      leaf name { type string; }
      leaf enabled { type boolean; default "false"; }
      leaf mtu { type uint16 { range "68..9000"; } default 1500; }
      leaf description { type string; }
      leaf address { type string; }
      leaf oper-status {
        type enumeration { enum up; enum down; enum testing; }
        config false;
      }
    }
  }

  container system {
    leaf hostname { type string; }
    leaf timezone { type string; default "UTC"; }
    leaf-list ntp-server { type string; }
  }
}
`;

const MONITORING_YANG = `module ietf-netconf-monitoring {
  namespace "urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring";
  prefix ncm;
  revision 2026-11-01 {
    description "Minimal monitoring subset for the static demo.";
  }
}
`;

const YANG_FILES = [
  { filename: 'demo-device@2026-11-01.yang', name: 'demo-device', revision: '2026-11-01', source: 'device', content: DEMO_YANG },
  { filename: 'ietf-netconf-monitoring@2026-11-01.yang', name: 'ietf-netconf-monitoring', revision: '2026-11-01', source: 'device', content: MONITORING_YANG },
];

const CAPABILITIES = [
  'urn:ietf:params:netconf:base:1.0',
  'urn:ietf:params:netconf:base:1.1',
  'urn:demo:device?module=demo-device&revision=2026-11-01',
  'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring?module=ietf-netconf-monitoring&revision=2026-11-01',
];

function initialRunning() {
  return {
    hostname: 'demo-router',
    timezone: 'UTC',
    ntp: ['192.168.1.100'],
    interfaces: [
      { name: 'eth0', enabled: 'true', mtu: '1500', description: 'Uplink to core', address: '192.168.1.1', operStatus: 'up' },
      { name: 'eth1', enabled: 'false', mtu: '1500', description: 'Spare port', address: '192.168.2.1', operStatus: 'down' },
      { name: 'lo', enabled: 'true', mtu: '65536', description: 'Loopback', address: '127.0.0.1', operStatus: 'up' },
    ],
  };
}

function initialHeartbeatHistory() {
  const statuses = ['ok', 'ok', 'ok', 'ok', 'warning', 'ok', 'ok', 'ok'];
  return statuses.map((status, i) => ({
    timestamp: new Date(Date.now() - (statuses.length - i) * 30000).toISOString(),
    status,
    ...(status === 'warning' ? { message: 'Demo warning: sample application-level rpc-error' } : {}),
  }));
}

const STATE = {
  bootTime: Date.now() - 1000 * 60 * 42,
  running: initialRunning(),
  startup: initialRunning(),
  msgSeq: 1,
  subSeq: 1,
  eventSeq: 0,
  messages: [],
  notifications: [],
  subscriptions: [],
  subTimers: new Map(),
  devices: [
    {
      id: 'demo-device',
      virtual: true,
      status: 'connected',
      heartbeatStatus: 'ok',
      lastActivity: new Date(Date.now() - 1000 * 60 * 42).toISOString(),
      lastHeartbeat: new Date().toISOString(),
      heartbeatHistory: initialHeartbeatHistory(),
      deviceCapabilities: CAPABILITIES,
      config: { host: '127.0.0.1', port: '1830', username: 'demo' },
    },
    {
      id: 'lab-router-01',
      virtual: false,
      status: 'disconnected',
      heartbeatStatus: 'unknown',
      lastActivity: new Date(Date.now() - 1000 * 60 * 90).toISOString(),
      lastHeartbeat: null,
      heartbeatHistory: [],
      deviceCapabilities: [],
      config: { host: '192.168.10.1', port: '830', username: 'admin' },
    },
  ],
};

function serializeDevice(d) {
  return {
    id: d.id,
    status: d.status,
    heartbeatStatus: d.heartbeatStatus,
    lastActivity: d.lastActivity,
    lastHeartbeat: d.lastHeartbeat,
    deviceCapabilities: d.deviceCapabilities || [],
    connectionError: null,
    virtual: !!d.virtual,
    config: { host: d.config.host, port: d.config.port, username: d.config.username },
  };
}

function broadcastStatus() {
  emit('connectionStatusUpdate', STATE.devices.map(serializeDevice));
}

function getDevice(id) {
  const dev = STATE.devices.find((d) => d.id === id);
  if (!dev) throw new DemoApiError('Connection not found', 404);
  return dev;
}

// ---- XML builders ---------------------------------------------------------

function interfacesXml() {
  return STATE.running.interfaces.map((i) => (
    `<interface><name>${esc(i.name)}</name><enabled>${esc(i.enabled)}</enabled><mtu>${esc(i.mtu)}</mtu>` +
    `<description>${esc(i.description)}</description><address>${esc(i.address)}</address>` +
    `<oper-status>${esc(i.operStatus)}</oper-status></interface>`
  )).join('');
}

function stateDataXml() {
  const uptime = Math.floor((Date.now() - STATE.bootTime) / 1000);
  return `<device-info><model-name>Demo-1000</model-name><serial-number>DEMO00000001</serial-number>` +
    `<firmware-version>1.0.0-demo</firmware-version><uptime-seconds>${uptime}</uptime-seconds></device-info>`;
}

function dataXml({ includeState = false } = {}) {
  const cfg = STATE.running;
  const ntp = (cfg.ntp || []).map((v) => `<ntp-server>${esc(v)}</ntp-server>`).join('');
  return `<data><demo-device xmlns="urn:demo:device">${includeState ? stateDataXml() : ''}` +
    `<interfaces>${interfacesXml()}</interfaces>` +
    `<system><hostname>${esc(cfg.hostname)}</hostname><timezone>${esc(cfg.timezone)}</timezone>${ntp}</system>` +
    `</demo-device></data>`;
}

function replyXml(inner, messageId) {
  const mid = messageId ? ` message-id="${esc(messageId)}"` : '';
  return `<rpc-reply xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"${mid}>${inner}</rpc-reply>`;
}

function rpcErrorXml(tag, message) {
  return `<rpc-error><error-type>application</error-type><error-tag>${esc(tag)}</error-tag>` +
    `<error-severity>error</error-severity><error-message xml:lang="en">${esc(message)}</error-message></rpc-error>`;
}

// ---- RPC simulation (subset of the virtual demo device) -------------------

function handleRpcRequest(connectionId, requestXml) {
  const doc = new DOMParser().parseFromString(requestXml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new DemoApiError('Invalid RPC XML', 400);
  }
  const rpcEl = doc.documentElement.localName === 'rpc'
    ? doc.documentElement
    : doc.getElementsByTagName('rpc')[0];
  if (!rpcEl) throw new DemoApiError('Invalid RPC XML: missing <rpc> root', 400);

  const opEl = Array.from(rpcEl.children)[0];
  const op = opEl ? opEl.localName : '';
  const messageId = rpcEl.getAttribute('message-id') || String(STATE.msgSeq++);
  const firstText = (parent, tag) => {
    const el = parent.getElementsByTagName(tag)[0];
    return el ? el.textContent.trim() : '';
  };
  const rawOp = opEl || doc.createElement('empty');

  let inner = '';
  switch (op) {
    case 'get':
      inner = dataXml({ includeState: true });
      break;
    case 'get-config': {
      const sourceEl = rawOp.getElementsByTagName('source')[0];
      const source = sourceEl && sourceEl.firstElementChild ? sourceEl.firstElementChild.localName : 'running';
      if (source !== 'running' && source !== 'startup') {
        inner = rpcErrorXml('invalid-value', `Unknown source datastore '${source}' (demo supports running, startup)`);
      } else {
        const tree = source === 'startup' ? STATE.startup : STATE.running;
        const saved = STATE.running;
        STATE.running = tree;
        inner = dataXml({ includeState: false });
        STATE.running = saved;
      }
      break;
    }
    case 'edit-config': {
      const targetEl = rawOp.getElementsByTagName('target')[0];
      const target = targetEl && targetEl.firstElementChild ? targetEl.firstElementChild.localName : 'running';
      if (target !== 'running') {
        inner = rpcErrorXml('invalid-value', `Demo device only supports target=running (got '${target}')`);
        break;
      }
      const configEl = rawOp.getElementsByTagName('config')[0];
      if (!configEl) {
        inner = rpcErrorXml('missing-element', '<edit-config> requires a <config> element');
        break;
      }
      const defaultOpEl = rawOp.getElementsByTagName('default-operation')[0];
      const defaultOp = defaultOpEl ? defaultOpEl.textContent.trim() : 'merge';
      if (defaultOp === 'replace') {
        const newRunning = initialRunning();
        const hn = firstText(configEl, 'hostname');
        if (hn) newRunning.hostname = hn;
        STATE.running = newRunning;
        STATE.startup = clone(newRunning);
        inner = '<ok/>';
        break;
      }
      const hostname = firstText(configEl, 'hostname');
      if (hostname) STATE.running.hostname = hostname;
      const timezone = firstText(configEl, 'timezone');
      if (timezone) STATE.running.timezone = timezone;
      const ifaceEls = Array.from(configEl.getElementsByTagName('interface'));
      let errorXml = '';
      for (const el of ifaceEls) {
        const name = firstText(el, 'name');
        if (!name) continue;
        const operation = el.getAttribute('operation') || el.getAttribute('nc:operation') || '';
        const idx = STATE.running.interfaces.findIndex((i) => i.name === name);
        if (operation === 'create' && idx >= 0) {
          errorXml = rpcErrorXml('data-exists', 'data-exists at demo-device/interfaces/interface');
          break;
        }
        if (operation === 'delete') {
          if (idx < 0) { errorXml = rpcErrorXml('data-missing', 'data-missing at demo-device/interfaces/interface'); break; }
          STATE.running.interfaces.splice(idx, 1);
          continue;
        }
        if (operation === 'remove') {
          if (idx >= 0) STATE.running.interfaces.splice(idx, 1);
          continue;
        }
        const fields = {};
        for (const tag of ['enabled', 'mtu', 'description', 'address']) {
          const v = firstText(el, tag);
          if (v) fields[tag] = v;
        }
        if (idx >= 0) {
          Object.assign(STATE.running.interfaces[idx], fields);
        } else {
          STATE.running.interfaces.push({
            name,
            enabled: fields.enabled || 'false',
            mtu: fields.mtu || '1500',
            description: fields.description || '',
            address: fields.address || '',
            operStatus: 'up',
          });
        }
      }
      inner = errorXml || '<ok/>';
      break;
    }
    case 'copy-config': {
      const sourceEl = rawOp.getElementsByTagName('source')[0];
      const targetEl = rawOp.getElementsByTagName('target')[0];
      const source = sourceEl && sourceEl.firstElementChild ? sourceEl.firstElementChild.localName : 'running';
      const target = targetEl && targetEl.firstElementChild ? targetEl.firstElementChild.localName : 'startup';
      if (!['running', 'startup'].includes(source) || !['running', 'startup'].includes(target)) {
        inner = rpcErrorXml('invalid-value', 'Demo device supports datastores: running, startup');
      } else if (source === target) {
        inner = rpcErrorXml('invalid-value', 'source and target are the same datastore');
      } else if (source === 'running') {
        STATE.startup = clone(STATE.running);
        inner = '<ok/>';
      } else {
        STATE.running = clone(STATE.startup);
        inner = '<ok/>';
      }
      break;
    }
    case 'delete-config': {
      const targetEl = rawOp.getElementsByTagName('target')[0];
      const target = targetEl && targetEl.firstElementChild ? targetEl.firstElementChild.localName : '';
      if (target !== 'startup') {
        inner = rpcErrorXml('operation-not-supported', 'delete-config is only supported for the startup datastore on the demo device');
      } else {
        STATE.startup = initialRunning();
        inner = '<ok/>';
      }
      break;
    }
    case 'get-schema': {
      const identifier = firstText(rawOp, 'identifier');
      const format = firstText(rawOp, 'format') || 'yang';
      if (format !== 'yang') {
        inner = rpcErrorXml('invalid-value', `Only format=yang is supported (got '${format}')`);
      } else if (identifier === 'demo-device') {
        inner = `<data>${esc(DEMO_YANG)}</data>`;
      } else if (identifier === 'ietf-netconf-monitoring') {
        inner = `<data>${esc(MONITORING_YANG)}</data>`;
      } else {
        inner = rpcErrorXml('invalid-value', `Schema '${identifier}@any' not found on demo device`);
      }
      break;
    }
    case 'validate':
    case 'lock':
    case 'unlock':
    case 'close-session':
    case 'create-subscription':
      inner = '<ok/>';
      break;
    default:
      inner = rpcErrorXml('operation-not-supported', `Operation '${op}' is not supported by the demo device`);
  }

  const reply = replyXml(inner, messageId);
  const when = Date.now();
  const outId = `msg_${when}_${STATE.msgSeq++}`;
  STATE.messages.push({
    id: outId,
    connectionId,
    direction: 'outgoing',
    message: requestXml,
    timestamp: new Date(when).toISOString(),
  });
  STATE.messages.push({
    id: `${outId}_response`,
    connectionId,
    direction: 'incoming',
    message: { xml: reply, result: {} },
    timestamp: new Date(when + 1).toISOString(),
    relatedMessageId: outId,
  });
  if (STATE.messages.length > 1000) STATE.messages = STATE.messages.slice(-1000);
  return { outId, reply };
}

// ---- Notifications --------------------------------------------------------

function clearSubscriptionTimers(subId) {
  const timers = STATE.subTimers.get(subId);
  if (!timers) return;
  if (timers.first) clearTimeout(timers.first);
  if (timers.interval) clearInterval(timers.interval);
  STATE.subTimers.delete(subId);
}

function emitLinkEvent(subscriptionId, connectionId) {
  if (!STATE.subscriptions.some((s) => s.id === subscriptionId)) return;
  const ifaces = STATE.running.interfaces;
  if (!ifaces.length) return;
  const iface = ifaces[STATE.eventSeq % ifaces.length];
  iface.operStatus = iface.operStatus === 'up' ? 'down' : 'up';
  STATE.eventSeq += 1;
  const eventTime = nowIso();
  const content =
    `<notification xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0">` +
    `<eventTime>${eventTime}</eventTime>` +
    `<link-event xmlns="urn:demo:device"><interface>${esc(iface.name)}</interface>` +
    `<oper-status>${iface.operStatus}</oper-status><sequence>${STATE.eventSeq}</sequence></link-event></notification>`;
  const payload = { connectionId, subscriptionId, timestamp: new Date(), content };
  STATE.notifications.push(payload);
  if (STATE.notifications.length > 1000) STATE.notifications = STATE.notifications.slice(-1000);
  emit('notification', payload);
}

function scheduleSubscriptionEvents(subId, connectionId) {
  const first = setTimeout(() => {
    emitLinkEvent(subId, connectionId);
    const interval = setInterval(() => emitLinkEvent(subId, connectionId), 15000);
    STATE.subTimers.set(subId, { first: null, interval });
  }, 1100);
  STATE.subTimers.set(subId, { first, interval: null });
}

// ---- YANG helpers (static demo has no YANG engine) ------------------------

function xmlElementToJson(el) {
  const children = Array.from(el.children);
  if (children.length === 0) return el.textContent.trim();
  const out = {};
  for (const child of children) {
    const key = child.localName;
    const val = xmlElementToJson(child);
    if (Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = Array.isArray(out[key]) ? [...out[key], val] : [out[key], val];
    } else {
      out[key] = val;
    }
  }
  return out;
}

function parseXmlDemo(xml) {
  const doc = new DOMParser().parseFromString(xml || '', 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new DemoApiError('XML parse error', 400);
  }
  const replyEl = doc.getElementsByTagName('rpc-reply')[0];
  const root = replyEl || doc.documentElement;
  const dataEl = replyEl ? replyEl.getElementsByTagName('data')[0] : root;
  if (!dataEl) return { data: {}, warnings: [] };
  if (dataEl.localName !== 'data') {
    return { data: { [dataEl.localName]: xmlElementToJson(dataEl) }, warnings: [] };
  }
  const out = {};
  for (const child of Array.from(dataEl.children)) {
    out[child.localName] = xmlElementToJson(child);
  }
  return { data: out, warnings: [] };
}

// ---- Router ---------------------------------------------------------------

async function route(method, pathname, body, config) {
  const params = (config && config.params) || {};
  await delay(90);

  if (method === 'GET' && pathname === '/health') return { status: 'ok', demo: true };
  if (method === 'GET' && pathname === '/api/connections') return STATE.devices.map(serializeDevice);

  let m = pathname.match(/^\/api\/connections\/([^/]+)\/(connect|disconnect|heartbeat-history)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    if (action === 'heartbeat-history' && method === 'GET') {
      const dev = getDevice(id);
      return { connectionId: id, history: dev.heartbeatHistory || [] };
    }
    if (action === 'connect' && method === 'POST') {
      await delay(350);
      const dev = getDevice(id);
      dev.status = 'connected';
      dev.heartbeatStatus = 'ok';
      dev.lastActivity = nowIso();
      dev.lastHeartbeat = nowIso();
      dev.deviceCapabilities = dev.deviceCapabilities.length ? dev.deviceCapabilities : CAPABILITIES;
      dev.heartbeatHistory = (dev.heartbeatHistory || []).concat({ timestamp: nowIso(), status: 'ok' });
      broadcastStatus();
      emit('heartbeatUpdate', { connectionId: id, timestamp: nowIso(), status: 'ok' });
      return { id, status: 'connected', message: 'Device connected successfully', deviceCapabilities: dev.deviceCapabilities };
    }
    if (action === 'disconnect' && method === 'POST') {
      const dev = getDevice(id);
      for (const sub of STATE.subscriptions.filter((s) => s.connectionId === id)) clearSubscriptionTimers(sub.id);
      STATE.subscriptions = STATE.subscriptions.filter((s) => s.connectionId !== id);
      dev.status = 'disconnected';
      dev.heartbeatStatus = 'unknown';
      broadcastStatus();
      return { id, status: 'disconnected', message: 'Device disconnected successfully' };
    }
  }

  if (method === 'POST' && pathname === '/api/connections/test') {
    await delay(250);
    return { success: true, message: 'Connection test successful (static demo)', deviceCapabilities: CAPABILITIES };
  }
  if (method === 'POST' && pathname === '/api/connections/add') {
    const id = String((body && body.id) || '').trim();
    if (!id) throw new DemoApiError('Device id is required', 400);
    if (STATE.devices.some((d) => d.id === id)) throw new DemoApiError(`Device with id '${id}' already exists`, 400);
    const cfg = (body && body.config) || {};
    STATE.devices.push({
      id,
      virtual: false,
      status: 'disconnected',
      heartbeatStatus: 'unknown',
      lastActivity: nowIso(),
      lastHeartbeat: null,
      heartbeatHistory: [],
      deviceCapabilities: [],
      config: { host: cfg.host || '', port: cfg.port || '830', username: cfg.username || '' },
    });
    broadcastStatus();
    return { id, status: 'disconnected', message: 'Device added successfully' };
  }
  m = pathname.match(/^\/api\/connections\/([^/]+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    if (method === 'GET') return serializeDevice(getDevice(id));
    if (method === 'PUT') {
      const dev = getDevice(id);
      if (dev.virtual) throw new DemoApiError('Built-in demo device cannot be edited', 400);
      const cfg = (body && body.config) || {};
      dev.config = {
        host: cfg.host !== undefined ? cfg.host : dev.config.host,
        port: cfg.port !== undefined ? String(cfg.port) : dev.config.port,
        username: cfg.username !== undefined ? cfg.username : dev.config.username,
      };
      const newId = body && body.newId;
      if (newId && newId !== id) {
        if (STATE.devices.some((d) => d.id === newId)) throw new DemoApiError(`Device with id '${newId}' already exists`, 400);
        dev.id = newId;
      }
      broadcastStatus();
      return { success: true, id: dev.id, message: 'Device updated successfully' };
    }
    if (method === 'DELETE') {
      const dev = getDevice(id);
      if (dev.virtual) throw new DemoApiError('Built-in demo device cannot be deleted', 400);
      STATE.devices = STATE.devices.filter((d) => d.id !== id);
      STATE.messages = STATE.messages.filter((x) => x.connectionId !== id);
      STATE.notifications = STATE.notifications.filter((x) => x.connectionId !== id);
      STATE.subscriptions = STATE.subscriptions.filter((s) => s.connectionId !== id);
      broadcastStatus();
      return { success: true, message: 'Deleted successfully' };
    }
  }

  // ---- Messages ----
  if (method === 'POST' && pathname === '/api/messages/send') {
    const connectionId = body && body.connectionId;
    const dev = getDevice(connectionId);
    if (dev.status !== 'connected') throw new DemoApiError('Device is not connected', 400);
    const { outId, reply } = handleRpcRequest(connectionId, body.message || '');
    return { success: true, messageId: outId, response: { xml: reply, result: {} } };
  }
  if (method === 'GET' && pathname === '/api/messages/history') {
    const connectionId = params.connectionId;
    const limit = parseInt(params.limit, 10) || 100;
    let list = STATE.messages;
    if (connectionId) list = list.filter((x) => x.connectionId === connectionId);
    return list.slice(-limit);
  }
  if (method === 'DELETE' && pathname === '/api/messages/history') {
    const connectionId = params.connectionId;
    STATE.messages = connectionId ? STATE.messages.filter((x) => x.connectionId !== connectionId) : [];
    return { message: 'Message history cleared successfully' };
  }
  if (method === 'POST' && (pathname === '/api/messages/validate' || pathname === '/api/messages/format')) {
    return { valid: true, formatted: body && body.message };
  }

  // ---- Notifications ----
  if (method === 'GET' && pathname === '/api/notifications/subscriptions') {
    const connectionId = params.connectionId;
    return STATE.subscriptions
      .filter((s) => !connectionId || s.connectionId === connectionId)
      .map((s) => ({ id: s.id, connectionId: s.connectionId, xml: s.xml }));
  }
  if (method === 'POST' && pathname === '/api/notifications/subscribe') {
    const connectionId = body && body.connectionId;
    const dev = getDevice(connectionId);
    if (dev.status !== 'connected') throw new DemoApiError('Device is not connected', 400);
    const id = `demo-sub-${STATE.subSeq++}`;
    STATE.subscriptions.push({ id, connectionId, xml: (body && body.message) || '' });
    scheduleSubscriptionEvents(id, connectionId);
    return { success: true, subscriptionId: id };
  }
  if (method === 'POST' && pathname === '/api/notifications/unsubscribe') {
    const id = body && body.subscriptionId;
    if (!id || !STATE.subscriptions.some((s) => s.id === id)) throw new DemoApiError('Subscription not found', 404);
    clearSubscriptionTimers(id);
    STATE.subscriptions = STATE.subscriptions.filter((s) => s.id !== id);
    return { success: true, message: 'Unsubscribed' };
  }
  if (method === 'GET' && pathname === '/api/notifications/history') {
    const connectionId = params.connectionId;
    const limit = parseInt(params.limit, 10) || 200;
    let list = STATE.notifications;
    if (connectionId) list = list.filter((x) => x.connectionId === connectionId);
    return list.slice(-limit);
  }
  if (method === 'DELETE' && pathname === '/api/notifications/history') {
    STATE.notifications = [];
    return { message: 'Notification history cleared successfully' };
  }

  // ---- YANG (static demo: model viewing works, engine features are unavailable) ----
  if (pathname.startsWith('/api/yanggen/')) {
    const sub = pathname.slice('/api/yanggen/'.length);
    if (sub === 'status') {
      throw new DemoApiError(
        'Static demo mode: the YANG engine (yang-xml-gen) is not included. Core RPC / config / notification features are fully interactive.',
        503,
      );
    }
    if (sub === 'modules' || sub === 'roots') return { data: [] };
    if (sub === 'device-models' && method === 'GET') {
      const files = YANG_FILES.map(({ content, ...meta }) => ({ ...meta, size: new Blob([content]).size }));
      return { data: files, imported: true };
    }
    if (sub === 'device-models/file' && method === 'GET') {
      const f = YANG_FILES.find((x) => x.filename === params.filename);
      if (!f) throw new DemoApiError('YANG file not found', 404);
      return f.content;
    }
    if (sub === 'device-models/search' && method === 'GET') {
      const q = String(params.q || '').toLowerCase();
      if (!q) return { data: [], truncated: false };
      const hits = [];
      for (const f of YANG_FILES) {
        f.content.split(/\r?\n/).forEach((text, i) => {
          if (text.toLowerCase().includes(q)) {
            hits.push({ filename: f.filename, source: f.source, name: f.name, revision: f.revision, line: i + 1, text: text.trim() });
          }
        });
      }
      return { data: hits.slice(0, 200), truncated: hits.length > 200 };
    }
    if (sub === 'import-from-device' || sub === 'import-with-config') {
      const key = (body && (body.connectionId || body.progressKey)) || '';
      const phases = [
        { phase: 'list', message: 'Static demo: demo-device YANG models are ready', current: 0, total: YANG_FILES.length },
        { phase: 'done', message: `Static demo: ${YANG_FILES.length} models available`, current: YANG_FILES.length, total: YANG_FILES.length },
      ];
      setTimeout(() => emit('schemaImportProgress', { connectionId: key, ...phases[0] }), 120);
      setTimeout(() => emit('schemaImportProgress', { connectionId: key, ...phases[1] }), 650);
      return { fetched: 0, skipped: YANG_FILES.length, total: YANG_FILES.length, failed: 0, reloaded: false, message: 'Static demo: demo models are already available' };
    }
    if (sub === 'parse' && method === 'POST') return parseXmlDemo(body && body.xml);
    if (sub === 'validate' && method === 'POST') return { warnings: [] };
    if (sub === 'device-models/schema-tree') {
      throw new DemoApiError('Static demo mode: the YANG schema tree requires the YANG engine.', 503);
    }
    throw new DemoApiError('Static demo mode: this YANG engine feature is not available.', 503);
  }

  throw new DemoApiError(`Demo API: no handler for ${method} ${pathname}`, 404);
}

async function request(method, url, data, config = {}) {
  const u = new URL(url, window.location.origin);
  let pathname = u.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  const params = { ...(config.params || {}) };
  for (const [k, v] of u.searchParams.entries()) {
    if (v !== null && v !== undefined) params[k] = v;
  }
  const mergedConfig = { ...config, params };
  let result;
  try {
    result = await route(method, pathname, data, mergedConfig);
  } catch (err) {
    if (err instanceof DemoApiError) throw err;
    throw new DemoApiError(err.message || String(err), 500);
  }
  const payload = config.responseType === 'text' && typeof result === 'string'
    ? result
    : (typeof result === 'string' ? result : clone(result));
  return { data: payload, status: 200, statusText: 'OK', headers: {}, config: mergedConfig };
}

const demoAxios = {
  get(url, config) { return request('GET', url, undefined, config || {}); },
  post(url, data, config) { return request('POST', url, data, config || {}); },
  put(url, data, config) { return request('PUT', url, data, config || {}); },
  patch(url, data, config) { return request('PATCH', url, data, config || {}); },
  delete(url, config) { return request('DELETE', url, undefined, config || {}); },
};

// 仅静态 Demo 使用：便于调试/自动化测试查看内存状态
if (typeof window !== 'undefined') {
  window.__NETCONF_DEMO__ = { getState: () => clone(STATE) };
}

export default demoAxios;
