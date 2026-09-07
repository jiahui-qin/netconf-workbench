/**
 * 设备配置持久化模块
 *
 * 将设备列表（含连接凭据）以明文 JSON 落盘，进程重启或容器重建后可恢复。
 * 内网工具，凭据按明文存储即可——保护由文件系统权限与部署环境控制。
 *
 * 数据目录解析优先级：
 *   1. 环境变量 NETCONF_DATA_DIR（docker-compose / pkg 部署指向宿主机挂载卷）
 *   2. 开发环境：backend/data/
 *   3. pkg 打包环境：可执行文件同目录下的 data/
 *
 * 设计原则：持久化是辅助功能，IO 失败只记日志、不抛出，避免拖垮主流程。
 */

const fs = require('fs');
const path = require('path');

function resolveDataDir() {
  const env = process.env.NETCONF_DATA_DIR;
  if (env && env.trim()) return path.resolve(env.trim());
  if (!process.pkg) {
    return path.join(__dirname, '..', '..', 'data');
  }
  return path.join(path.dirname(process.execPath), 'data');
}

const DATA_DIR = resolveDataDir();
const DATA_FILE = path.join(DATA_DIR, 'devices.json');

/**
 * 确保数据目录存在。
 */
function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
  } catch (e) {
    console.error('DeviceStore: failed to create data dir:', e.message);
  }
}

/**
 * 加载已持久化的设备列表。
 * @returns {Array<{id:string, config:{host,port,username,password}}>} 设备配置数组，失败返回空数组
 */
function loadDevices() {
  try {
    if (!fs.existsSync(DATA_FILE)) return [];
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.devices)) return [];

    return parsed.devices.map((d) => ({
      id: d.id,
      config: {
        host: d.config && d.config.host,
        port: d.config && d.config.port,
        username: d.config && d.config.username,
        password: d.config && d.config.password
      }
    })).filter((d) => d.id && d.config && d.config.host);
  } catch (e) {
    console.error('DeviceStore: failed to load devices:', e.message);
    return [];
  }
}

/**
 * 持久化整个设备列表。整体覆盖写入，简单可靠。
 * @param {Array<{id:string, config:object}>} devices 当前内存中的设备列表
 */
function saveDevices(devices) {
  try {
    ensureDataDir();
    const serializable = {
      devices: devices.map((d) => ({
        id: d.id,
        config: {
          host: d.config && d.config.host,
          port: d.config && d.config.port,
          username: d.config && d.config.username,
          password: d.config && d.config.password
        }
      }))
    };
    // 写临时文件再 rename，避免崩溃导致数据文件损坏
    const tmpFile = DATA_FILE + '.tmp';
    fs.writeFileSync(tmpFile, JSON.stringify(serializable, null, 2), 'utf8');
    fs.renameSync(tmpFile, DATA_FILE);
  } catch (e) {
    console.error('DeviceStore: failed to save devices:', e.message);
  }
}

module.exports = {
  loadDevices,
  saveDevices,
  DATA_FILE
};
