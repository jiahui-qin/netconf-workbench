// 调试脚本：起 simdevice，用 netconf-client 发 get-config + edit-config，
// 服务端打印收到的原始 XML。用 SIM_TEST_PORT=18301 避免与测试端口冲突。
process.env.SIM_DEVICE_PORT = '18301';
process.env.SIM_DEVICE_ENABLED = 'true';
process.env.SIM_DEVICE_NOTIF_INTERVAL_MS = '3600000';

const simdevice = require('../src/plugins/simdevice');
const { firstValueFrom } = require('rxjs');

// patch NetconfSession 打印每帧
const { NetconfSession } = require('../src/plugins/simdevice/NetconfSession');
const origHandle = NetconfSession.prototype._handleDocument;
NetconfSession.prototype._handleDocument = async function (doc) {
  console.log('\n===== SERVER RECEIVED =====\n' + doc + '\n===========================\n');
  return origHandle.call(this, doc);
};

async function main() {
  const desc = await simdevice.start();
  const { Netconf } = await import('netconf-client');
  const netconf = new Netconf({
    host: desc.config.host,
    port: parseInt(desc.config.port, 10),
    user: 'demo',
    pass: 'demo',
  });

  // 触发一次连接（hello 交换会打印）
  await firstValueFrom(netconf.getData('/'));

  // get-config with filter
  try {
    const r = await firstValueFrom(netconf.rpcExec({
      'get-config': {
        source: { running: '' },
        filter: {
          $: { type: 'subtree' },
          'demo-device': { $: { xmlns: 'urn:demo:device' }, interfaces: { interface: { name: 'eth0' } } },
        },
      },
    }));
    console.log('\n>>> get-config filter REPLY:\n' + r.xml);
  } catch (e) {
    console.error('get-config error:', e.message);
  }

  // edit-config
  try {
    const r = await firstValueFrom(netconf.rpcExec({
      'edit-config': {
        target: { running: '' },
        config: {
          'demo-device': { $: { xmlns: 'urn:demo:device' }, system: { hostname: 'x' } },
        },
      },
    }));
    console.log('\n>>> edit-config REPLY:\n' + r.xml);
  } catch (e) {
    console.error('edit-config error:', e.message);
  }

  simdevice.stop();
  setTimeout(() => process.exit(0), 300).unref();
}

main().catch((e) => { console.error(e); process.exit(1); });
