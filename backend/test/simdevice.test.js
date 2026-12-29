// simdevice 集成测试：起虚拟设备 → netconf-client 连接 → 全套 RPC 断言。
//
// 运行：node test/simdevice.test.js
// 前置：backend 已 npm install（netconf-client + ssh2）。
//
// 覆盖：hello 协商、get、get-config（running/startup + subtree filter）、
// edit-config（merge/create/delete 语义 + rpc-error）、copy-config、
// delete-config、lock/unlock、get-schema、close-session、
// registerVirtualDevice 同名冲突保护、create-subscription 首条通知端到端送达。

const fs = require('fs');
const os = require('os');
const path = require('path');

// 隔离持久化目录：测试会调用 persistDevices()，不碰 backend/data/devices.json
const TEST_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'netconf-simdevice-test-'));
process.env.NETCONF_DATA_DIR = TEST_DATA_DIR;

const { firstValueFrom, Subject } = require('rxjs');
const simdevice = require('../src/plugins/simdevice');
const connectionManager = require('../src/core/ConnectionManager');
const { rpcXmlToRequest } = require('../src/core/xmlRpc');

const PORT = parseInt(process.env.SIM_TEST_PORT, 10) || 18300;

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, name, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 从 rpcExec 结果里拿原始 XML
function xmlOf(result) {
  return (result && result.xml) || '';
}

// 最近一次收到的原始 rpc-reply。netconf-client 在 rpc-error 时会抛错并销毁连接，
// 拿不到 rpcExec 的返回值；包一层 parseXml 把原始报文留下来供断言 error-tag。
let lastReplyXml = '';

function attachReplyCapture(netconf) {
  const origParseXml = netconf.parseXml.bind(netconf);
  netconf.parseXml = (xml, ignoreAttrs) => {
    if (xml && xml.includes('<rpc-reply')) lastReplyXml = xml;
    return origParseXml(xml, ignoreAttrs);
  };
  return netconf;
}

async function connectNetconf(desc) {
  const { Netconf } = await import('netconf-client');
  const netconf = new Netconf({
    host: desc.config.host,
    port: parseInt(desc.config.port, 10),
    user: 'demo',
    pass: 'demo',
  });
  return attachReplyCapture(netconf);
}

// 从解析结果里取内层对象（xml2js explicitArray:false，与库一致）
function inner(result, key) {
  const reply = result && result.result && (result.result['rpc-reply'] || result.result.rpcReply);
  return reply ? reply[key] : undefined;
}

// 从原始 <get> XML 里抽某个 <interface> 的 oper-status（用于核对通知状态）
function ifaceOperStatus(xml, ifaceName) {
  const re = /<interface(?:\s[^>]*)?>[\s\S]*?<\/interface>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0].includes(`<name>${ifaceName}</name>`)) {
      const st = /<oper-status>([^<]+)<\/oper-status>/.exec(m[0]);
      return st ? st[1] : null;
    }
  }
  return null;
}

// 发送 RPC。成功返回 { xml, result }；收到 rpc-error 时 netconf-client 会抛错并
// 关掉连接，这里返回 { xml: 原始 rpc-reply, error }，调用方断言后需重连。
async function rpc(netconf, request) {
  lastReplyXml = '';
  try {
    return await firstValueFrom(netconf.rpcExec(request));
  } catch (error) {
    return { xml: lastReplyXml, error };
  }
}

async function main() {
  console.log('Starting virtual device on port', PORT);
  process.env.SIM_DEVICE_PORT = String(PORT);
  // 首条通知调快到 300ms（默认 1000ms）；周期广播调大避免测试期间额外
  // 通知干扰，同时验证 SIM_DEVICE_NOTIF_INTERVAL_MS 仍生效。
  process.env.SIM_DEVICE_FIRST_NOTIF_DELAY_MS = '300';
  process.env.SIM_DEVICE_NOTIF_INTERVAL_MS = '3600000';
  const desc = await simdevice.start();
  if (!desc) throw new Error('simdevice failed to start');
  console.log('Virtual device started:', desc.config.host + ':' + desc.config.port);

  // 注册到 ConnectionManager（走生产同款路径）
  connectionManager.registerVirtualDevice(desc);
  assert(connectionManager.isVirtualDevice(desc.id), 'ConnectionManager registers virtual device');

  // ---- 直接用 netconf-client 连接 ----------------------------------------
  let netconf = await connectNetconf(desc);

  console.log('\n[1] connect + <get>');
  const getRes = await rpc(netconf, { get: {} });
  const getXml = xmlOf(getRes);
  assert(getXml.includes('<data>'), 'get returns <data>');
  assert(getXml.includes('demo-router'), 'get contains hostname demo-router');
  assert(getXml.includes('device-info'), 'get contains state data device-info');
  assert(getXml.includes('Demo-1000'), 'device-info has model name');

  console.log('\n[2] <get-config> running');
  const gcRes = await rpc(netconf, {
    'get-config': { source: { running: '' }, filter: { $: { type: 'subtree' } } },
  });
  assert(xmlOf(gcRes).includes('demo-router'), 'get-config running returns config');
  assert(!xmlOf(gcRes).includes('device-info'), 'get-config excludes state data');

  console.log('\n[3] subtree filter: only interfaces/interface[name=eth0]');
  const filterRes = await rpc(netconf, {
    'get-config': {
      source: { running: '' },
      filter: {
        $: { type: 'subtree' },
        'demo-device': {
          $: { xmlns: 'urn:demo:device' },
          interfaces: { interface: { name: 'eth0' } },
        },
      },
    },
  });
  const filterXml = xmlOf(filterRes);
  assert(filterXml.includes('eth0'), 'subtree filter matches eth0');
  assert(filterXml.includes('192.168.1.1'), 'matched interface keeps full subtree');
  assert(!filterXml.includes('eth1'), 'subtree filter excludes eth1');
  assert(!filterXml.includes('hostname'), 'subtree filter excludes system');

  console.log('\n[4] <edit-config> merge: change hostname');
  const editRes = await rpc(netconf, {
    'edit-config': {
      target: { running: '' },
      config: {
        'demo-device': {
          $: { xmlns: 'urn:demo:device' },
          system: { hostname: 'renamed-router' },
        },
      },
    },
  });
  assert(xmlOf(editRes).includes('<ok/>'), 'edit-config merge returns ok');
  const verify1 = await rpc(netconf, {
    'get-config': {
      source: { running: '' },
      filter: { $: { type: 'subtree' }, 'demo-device': { $: { xmlns: 'urn:demo:device' }, system: {} } },
    },
  });
  assert(xmlOf(verify1).includes('renamed-router'), 'merged hostname visible in get-config');

  console.log('\n[5] <edit-config> create existing → rpc-error data-exists');
  const createErr = await rpc(netconf, {
    'edit-config': {
      target: { running: '' },
      config: {
        'demo-device': {
          $: { xmlns: 'urn:demo:device' },
          interfaces: {
            interface: {
              $: { operation: 'create' },
              name: 'eth0',
              enabled: 'true',
            },
          },
        },
      },
    },
  });
  assert(!!createErr.error, 'create existing rejects with rpc-error');
  assert(xmlOf(createErr).includes('data-exists'), 'create existing returns data-exists');
  assert(!xmlOf(createErr).includes('<ok/>'), 'create existing does not return ok');
  // netconf-client 遇到 rpc-error 会销毁连接，后续用例重连后再发
  netconf = await connectNetconf(desc);

  console.log('\n[6] <edit-config> delete new list entry + verify gone');
  await rpc(netconf, {
    'edit-config': {
      target: { running: '' },
      config: {
        'demo-device': {
          $: { xmlns: 'urn:demo:device' },
          interfaces: {
            interface: {
              $: { operation: 'create' },
              name: 'eth9',
              enabled: 'false',
            },
          },
        },
      },
    },
  });
  const addCheck = await rpc(netconf, {
    'get-config': {
      source: { running: '' },
      filter: { $: { type: 'subtree' }, 'demo-device': { $: { xmlns: 'urn:demo:device' }, interfaces: {} } },
    },
  });
  assert(xmlOf(addCheck).includes('eth9'), 'created eth9 visible');
  await rpc(netconf, {
    'edit-config': {
      target: { running: '' },
      config: {
        'demo-device': {
          $: { xmlns: 'urn:demo:device' },
          interfaces: {
            interface: {
              $: { operation: 'delete' },
              name: 'eth9',
            },
          },
        },
      },
    },
  });
  const delCheck = await rpc(netconf, {
    'get-config': {
      source: { running: '' },
      filter: { $: { type: 'subtree' }, 'demo-device': { $: { xmlns: 'urn:demo:device' }, interfaces: {} } },
    },
  });
  assert(!xmlOf(delCheck).includes('eth9'), 'deleted eth9 gone');

  console.log('\n[7] <copy-config> running → startup');
  const copyRes = await rpc(netconf, {
    'copy-config': { source: { running: '' }, target: { startup: '' } },
  });
  assert(xmlOf(copyRes).includes('<ok/>'), 'copy-config returns ok');
  const startupCheck = await rpc(netconf, {
    'get-config': {
      source: { startup: '' },
      filter: { $: { type: 'subtree' }, 'demo-device': { $: { xmlns: 'urn:demo:device' }, system: {} } },
    },
  });
  assert(xmlOf(startupCheck).includes('renamed-router'), 'startup reflects copied config');

  console.log('\n[8] <delete-config> startup → factory reset, running untouched');
  const delCfg = await rpc(netconf, { 'delete-config': { target: { startup: '' } } });
  assert(xmlOf(delCfg).includes('<ok/>'), 'delete-config startup returns ok');
  const badDel = await rpc(netconf, { 'delete-config': { target: { running: '' } } });
  assert(!!badDel.error, 'delete-config running rejects with rpc-error');
  assert(xmlOf(badDel).includes('operation-not-supported'), 'delete-config running rejected');
  netconf = await connectNetconf(desc);
  const stillThere = await rpc(netconf, {
    'get-config': { source: { running: '' }, filter: { $: { type: 'subtree' } } },
  });
  assert(xmlOf(stillThere).includes('renamed-router'), 'running config survives startup reset');

  console.log('\n[9] <lock> / <unlock>');
  const lockRes = await rpc(netconf, { lock: { target: { running: '' } } });
  assert(xmlOf(lockRes).includes('<ok/>'), 'lock returns ok');
  const unlockRes = await rpc(netconf, { unlock: { target: { running: '' } } });
  assert(xmlOf(unlockRes).includes('<ok/>'), 'unlock returns ok');
  const unlockAgain = await rpc(netconf, { unlock: { target: { running: '' } } });
  assert(!!unlockAgain.error, 'unlock without lock rejects with rpc-error');
  assert(xmlOf(unlockAgain).includes('operation-failed'), 'unlock without lock fails');
  netconf = await connectNetconf(desc);

  console.log('\n[10] <get-schema> demo-device');
  const schemaRes = await rpc(netconf, {
    'get-schema': {
      $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
      identifier: { _: 'demo-device' },
      format: { _: 'yang' },
    },
  });
  assert(xmlOf(schemaRes).includes('module demo-device'), 'get-schema returns YANG text');
  const badSchema = await rpc(netconf, {
    'get-schema': {
      $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
      identifier: { _: 'no-such-module' },
      format: { _: 'yang' },
    },
  });
  assert(!!badSchema.error, 'get-schema unknown module rejects with rpc-error');
  assert(xmlOf(badSchema).includes('invalid-value'), 'get-schema unknown module rejected');
  netconf = await connectNetconf(desc);

  console.log('\n[11] netconf-state/schemas list');
  const stateRes = await rpc(netconf, {
    get: {
      filter: {
        $: { type: 'subtree' },
        'netconf-state': {
          $: { xmlns: 'urn:ietf:params:xml:ns:yang:ietf-netconf-monitoring' },
          schemas: {},
        },
      },
    },
  });
  assert(xmlOf(stateRes).includes('demo-device'), 'schema list contains demo-device');
  assert(xmlOf(stateRes).includes('ietf-netconf-monitoring'), 'schema list contains monitoring');

  console.log('\n[12] unknown operation');
  const unknownRes = await rpc(netconf, { 'some-bogus-op': {} });
  assert(!!unknownRes.error, 'unknown op rejects with rpc-error');
  assert(xmlOf(unknownRes).includes('operation-not-supported'), 'unknown op rejected');
  netconf = await connectNetconf(desc);

  console.log('\n[13] create-subscription');
  const subRes = await rpc(netconf, {
    'create-subscription': {
      $: { xmlns: 'urn:ietf:params:xml:ns:netconf:notification:1.0' },
      stream: { _: 'NETCONF' },
    },
  });
  assert(xmlOf(subRes).includes('<ok/>'), 'create-subscription returns ok');

  console.log('\n[14] close-session');
  await firstValueFrom(netconf.close());
  console.log('  ✓ client closed cleanly');

  // ---- 走 ConnectionManager 全链路（生产路径）----------------------------
  console.log('\n[15] ConnectionManager full path: connect demo-device');
  await connectionManager.connectDevice(desc.id);
  const status = connectionManager.getConnectionStatus(desc.id);
  assert(status.status === 'connected', 'ConnectionManager connects demo-device');
  assert(Array.isArray(status.deviceCapabilities) && status.deviceCapabilities.length >= 2,
    'capabilities parsed from hello', JSON.stringify(status.deviceCapabilities));

  console.log('\n[16] executeRPC via manager (raw XML path)');
  const rawResult = await connectionManager.executeRPC(
    desc.id,
    '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><get/></rpc>',
  );
  assert(xmlOf(rawResult).includes('renamed-router'), 'executeRPC raw XML works');

  console.log('\n[17] heartbeat probe (state check)');
  const conn = connectionManager.getConnection(desc.id);
  const probe = await connectionManager.sendHeartbeatProbe(conn);
  assert(probe && probe.alive === true, 'heartbeat probe reports alive');

  console.log('\n[18] protection: updateDevice / closeConnection rejected');
  let updateRejected = false;
  try {
    await connectionManager.updateDevice(desc.id, { host: '1.2.3.4', username: 'x' });
  } catch (e) {
    updateRejected = e.message.includes('cannot be edited');
  }
  assert(updateRejected, 'updateDevice on virtual device rejected');
  let deleteRejected = false;
  try {
    await connectionManager.closeConnection(desc.id);
  } catch (e) {
    deleteRejected = e.message.includes('cannot be deleted');
  }
  assert(deleteRejected, 'closeConnection(delete) on virtual device rejected');

  console.log('\n[19] disconnect + persist excludes virtual device');
  await connectionManager.disconnectDevice(desc.id);
  assert(connectionManager.getConnectionStatus(desc.id).status === 'disconnected', 'demo-device disconnected');
  connectionManager.persistDevices();
  const persisted = JSON.parse(fs.readFileSync(path.join(TEST_DATA_DIR, 'devices.json'), 'utf8')).devices;
  assert(!persisted.some((d) => d.id === desc.id), 'persisted devices.json excludes virtual demo device');


  console.log('\n[20] registerVirtualDevice conflict protection');
  // 模拟用户已持久化同名真实设备：先清掉当前 demo-device 虚拟条目，再添加真实设备
  connectionManager.connections.delete(desc.id);
  const realConfig = {
    host: '10.20.30.40',
    port: '830',
    username: 'real-user',
    password: 'real-pass',
  };
  connectionManager.addDevice(desc.id, realConfig);
  const conflictRes = connectionManager.registerVirtualDevice(desc);
  const keptReal = connectionManager.getConnection(desc.id);
  assert(!!keptReal && !keptReal.virtual && keptReal.config.host === realConfig.host,
    'existing same-name real device is not overwritten');
  assert(conflictRes.id === `${desc.id}-2`, 'virtual device falls back to first free alternate id', conflictRes.id);
  assert(connectionManager.isVirtualDevice(conflictRes.id), 'fallback connection is marked virtual');
  const fallbackConn = connectionManager.getConnection(conflictRes.id);
  assert(!!fallbackConn && fallbackConn.config.host === desc.config.host && fallbackConn.config.port === desc.config.port,
    'fallback virtual device points at simdevice');
  connectionManager.persistDevices();
  const persistedWithConflict = JSON.parse(
    fs.readFileSync(path.join(TEST_DATA_DIR, 'devices.json'), 'utf8'),
  ).devices;
  assert(persistedWithConflict.some((d) => d.id === desc.id && d.config.host === realConfig.host),
    'user real device survives persistDevices');
  assert(!persistedWithConflict.some((d) => d.id === conflictRes.id),
    'fallback virtual device excluded from devices.json');
  // 清理：移除备用虚拟设备与真实设备，恢复干净状态
  connectionManager.connections.delete(conflictRes.id);
  await connectionManager.closeConnection(desc.id);

  console.log('\n[21] registerVirtualDevice replaces same-config historical residue');
  connectionManager.addDevice(desc.id, { ...desc.config });
  const residueRes = connectionManager.registerVirtualDevice(desc);
  assert(residueRes.id === desc.id, 'same-config residue reuses default demo id');
  const residueConn = connectionManager.getConnection(desc.id);
  assert(!!residueConn && residueConn.virtual === true,
    'same-config residue replaced by virtual device');
  connectionManager.connections.delete(desc.id);

  console.log('\n[22] notification end-to-end: first link-event via rpcStream');
  const notifNetconf = await connectNetconf(desc);
  const initialGetRes = await rpc(notifNetconf, { get: {} });
  const initialGetXml = xmlOf(initialGetRes);
  const stop$ = new Subject();
  const createSubXml =
    '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0">' +
    '<create-subscription xmlns="urn:ietf:params:xml:ns:netconf:notification:1.0">' +
    '<stream>NETCONF</stream></create-subscription></rpc>';
  const subRequest = await rpcXmlToRequest(createSubXml);
  let notifSub = null;
  let gotReplyOk = false;
  const firstNotification = await new Promise((resolve) => {
    let settled = false;
    const deadline = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 5000);
    notifSub = notifNetconf.rpcStream(subRequest, stop$).subscribe({
      next: (frame) => {
        const xml = frame && typeof frame.xml === 'string' ? frame.xml : '';
        if (xml.includes('<rpc-reply') && xml.includes('<ok/>')) gotReplyOk = true;
        if (xml.includes('<notification') && xml.includes('<link-event')) {
          if (!settled) {
            settled = true;
            clearTimeout(deadline);
            resolve(frame);
          }
        }
      },
      error: () => {
        if (!settled) {
          settled = true;
          clearTimeout(deadline);
          resolve(null);
        }
      },
      complete: () => {
        if (!settled) {
          settled = true;
          clearTimeout(deadline);
          resolve(null);
        }
      },
    });
  });
  stop$.next();
  stop$.complete();
  if (notifSub) notifSub.unsubscribe();

  const notifXml = firstNotification && typeof firstNotification.xml === 'string' ? firstNotification.xml : '';
  assert(!!firstNotification, 'first notification arrives before timeout');
  assert(notifXml.includes('<notification') && notifXml.includes('<link-event'),
    'notification frame contains <notification>/<link-event>');
  assert(gotReplyOk, 'create-subscription <ok/> frame precedes notification');
  const notifIfaceMatch = /<interface>([^<]+)<\/interface>/.exec(notifXml);
  const notifStatusMatch = /<oper-status>([^<]+)<\/oper-status>/.exec(notifXml);
  const notifIface = notifIfaceMatch ? notifIfaceMatch[1] : '';
  const notifStatus = notifStatusMatch ? notifStatusMatch[1] : '';
  assert(!!notifIface && (notifStatus === 'up' || notifStatus === 'down'),
    'notification carries interface and oper-status', `${notifIface}/${notifStatus}`);

  const checkNetconf = await connectNetconf(desc);
  const latestGetRes = await rpc(checkNetconf, { get: {} });
  const latestGetXml = xmlOf(latestGetRes);
  const initialStatus = notifIface ? ifaceOperStatus(initialGetXml, notifIface) : null;
  const latestStatus = notifIface ? ifaceOperStatus(latestGetXml, notifIface) : null;
  assert(!!initialStatus && notifStatus !== initialStatus,
    'notification oper-status flipped relative to previous state', `${initialStatus} -> ${notifStatus}`);
  assert(latestStatus === notifStatus,
    'notification oper-status matches latest device state', `${notifStatus} vs ${latestStatus}`);
  try { await firstValueFrom(notifNetconf.close()); } catch (e) { /* 清理忽略 */ }
  try { await firstValueFrom(checkNetconf.close()); } catch (e) { /* 清理忽略 */ }

  console.log('\n[23] rpc-error keeps ConnectionManager session alive');
  connectionManager.registerVirtualDevice(desc);
  await connectionManager.connectDevice(desc.id);
  const errConn = connectionManager.getConnection(desc.id);
  let errReply = null;
  let errThrown = null;
  try {
    errReply = await connectionManager.executeRPC(
      desc.id,
      '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><some-unknown-op/></rpc>',
    );
  } catch (e) {
    errThrown = e;
  }
  assert(!errThrown, 'executeRPC resolves on rpc-error', errThrown ? errThrown.message : '');
  const errXml = xmlOf(errReply);
  assert(errXml.includes('<rpc-error>'), 'rpc-error reply XML preserved');
  assert(errXml.includes('operation-not-supported'), 'rpc-error carries operation-not-supported');
  assert(connectionManager.getConnectionStatus(desc.id).status === 'connected',
    'connection stays connected after rpc-error');
  assert(!!errConn.netconf, 'netconf client remains attached after rpc-error');
  let followReply = null;
  let followThrown = null;
  try {
    followReply = await connectionManager.executeRPC(
      desc.id,
      '<rpc xmlns="urn:ietf:params:xml:ns:netconf:base:1.0"><get/></rpc>',
    );
  } catch (e) {
    followThrown = e;
  }
  assert(!followThrown, 'follow-up <get> succeeds on same connection', followThrown ? followThrown.message : '');
  const followXml = xmlOf(followReply);
  assert(followXml.includes('<data>'), 'follow-up <get> returns <data>');
  assert(followXml.includes('renamed-router'), 'follow-up <get> reflects current hostname');
  assert(followXml.includes('device-info'), 'follow-up <get> contains state data device-info');
  await connectionManager.disconnectDevice(desc.id);
  assert(connectionManager.getConnectionStatus(desc.id).status === 'disconnected',
    'demo-device cleaned up by disconnectDevice');

  console.log('\n' + '='.repeat(60));
  console.log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    console.log('Failed:', failures.join(', '));
    process.exitCode = 1;
  }

  // 清理
  simdevice.stop();
  cleanupTestDataDir();
  setTimeout(() => process.exit(process.exitCode || 0), 200).unref();
}

function cleanupTestDataDir() {
  try {
    fs.rmSync(TEST_DATA_DIR, { recursive: true, force: true });
  } catch (e) {
    /* 临时目录清理失败不影响测试结论 */
  }
}

main().catch((e) => {
  console.error('TEST RUNNER ERROR:', e);
  simdevice.stop();
  cleanupTestDataDir();
  process.exit(1);
});
