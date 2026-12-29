// simdevice 插件入口：内置虚拟 NETCONF 设备（新手演示用）。
//
// 环境变量：
//   SIM_DEVICE_ENABLED  默认 'true'；'false' 时不启动
//   SIM_DEVICE_PORT     默认 1830（830 需要特权端口，避让）
//   SIM_DEVICE_NOTIF_INTERVAL_MS  通知模拟器间隔，默认 30000
//
// 生命周期：index.js 服务启动后调 start()；失败只记日志不阻塞主服务
//（虚拟设备是教学辅助功能）。shutdown 时调 stop()。
//
// start() 成功后，ConnectionManager 会注册一个 'demo-device' 设备指向本服务。
// 这里只暴露设备接入参数，注册逻辑在 ConnectionManager.registerVirtualDevice。

const { SshNetconfServer } = require('./SshNetconfServer');

const DEVICE_ID = 'demo-device';

class SimDevicePlugin {
  constructor() {
    this.server = null;
  }

  isEnabled() {
    const v = process.env.SIM_DEVICE_ENABLED;
    return v !== 'false' && v !== '0';
  }

  async start() {
    if (!this.isEnabled()) {
      console.log('[simdevice] disabled by SIM_DEVICE_ENABLED');
      return null;
    }
    if (this.server && this.server.isRunning()) {
      return this.describe();
    }

    this.server = new SshNetconfServer({
      port: parseInt(process.env.SIM_DEVICE_PORT, 10) || 1830,
      host: '127.0.0.1',
      notificationIntervalMs: parseInt(process.env.SIM_DEVICE_NOTIF_INTERVAL_MS, 10) || 30000,
    });

    try {
      await this.server.start();
    } catch (e) {
      // 端口被占等启动失败：虚拟设备不可用不影响主服务
      console.error('[simdevice] failed to start virtual device:', e.message);
      this.server = null;
      return null;
    }
    return this.describe();
  }

  stop() {
    if (this.server) {
      this.server.stop();
      this.server = null;
    }
  }

  // 设备接入参数（ConnectionManager 注册用）
  describe() {
    if (!this.server || !this.server.isRunning()) return null;
    return {
      id: DEVICE_ID,
      config: {
        host: this.server.host,
        port: String(this.server.port),
        username: 'demo',
        password: 'demo',
      },
    };
  }
}

const plugin = new SimDevicePlugin();

module.exports = plugin;
module.exports.DEVICE_ID = DEVICE_ID;
