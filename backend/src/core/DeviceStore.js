/**
 * 设备配置持久化模块
 *
 * 将设备列表（含连接凭据）落盘到 JSON 文件，进程重启后可恢复。
 * 密码使用 AES-256-GCM 加密存储，密钥来源优先级：
 *   1. 环境变量 NETCONF_ENC_KEY（推荐生产使用）
 *   2. 机器级派生密钥（基于 hostname + 用户目录，本机可解、跨机不可读）
 *
 * 设计原则：持久化是辅助功能，IO 失败只记日志、不抛出，避免拖垮主流程。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

// 数据文件路径：pkg 打包时 __dirname 在 snapshot 内不可写，
// 这种情况下回退到可执行文件同目录
function resolveDataDir() {
  // 开发环境：backend/data/
  const devDir = path.join(__dirname, '..', '..', 'data');
  if (!process.pkg) {
    return devDir;
  }
  // pkg 打包环境：可执行文件同目录下的 data/
  return path.join(path.dirname(process.execPath), 'data');
}

const DATA_DIR = resolveDataDir();
const DATA_FILE = path.join(DATA_DIR, 'devices.json');

const ALGO = 'aes-256-gcm';
const IV_LEN = 12; // GCM 推荐 12 字节 IV
const TAG_LEN = 16;

/**
 * 派生 32 字节密钥。优先用环境变量，否则基于本机特征派生。
 * 派生密钥不是高强度保护——它只防"文件被复制到别的机器后凭据可用"，
 * 真正的威胁模型应通过文件系统权限和部署环境控制。
 */
function deriveKey() {
  if (process.env.NETCONF_ENC_KEY) {
    // 用环境变量派生固定密钥，方便部署且可移植
    return crypto.createHash('sha256').update(process.env.NETCONF_ENC_KEY).digest();
  }
  // 机器级派生：hostname + 当前用户主目录
  const fingerprint = `${os.hostname()}:${os.userInfo().username}:${os.homedir()}`;
  return crypto.createHash('sha256').update(fingerprint).digest();
}

const KEY = deriveKey();
const USING_ENV_KEY = !!process.env.NETCONF_ENC_KEY;

/**
 * 加密明文字符串，返回 base64(iv|tag|ciphertext) 拼接形式。
 */
function encrypt(plain) {
  if (plain == null) return null;
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}

/**
 * 解密 encrypt() 的输出。失败返回 null（例如密钥变更后旧数据无法解密）。
 */
function decrypt(payload) {
  if (!payload) return null;
  try {
    const buf = Buffer.from(payload, 'base64');
    if (buf.length < IV_LEN + TAG_LEN) return null;
    const iv = buf.subarray(0, IV_LEN);
    const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
    const encrypted = buf.subarray(IV_LEN + TAG_LEN);
    const decipher = crypto.createDecipheriv(ALGO, KEY, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch (e) {
    // 密钥变更或数据损坏，无法解密
    console.error('DeviceStore: decrypt failed:', e.message);
    return null;
  }
}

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

    // 解密密码；解密失败的设备密码置空，用户需重新填写
    return parsed.devices.map((d) => ({
      id: d.id,
      config: {
        host: d.config && d.config.host,
        port: d.config && d.config.port,
        username: d.config && d.config.username,
        password: decrypt(d.config && d.config.password) || ''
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
          password: encrypt(d.config && d.config.password)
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

// 启动时打印一次密钥来源提示，便于运维排查
if (!USING_ENV_KEY) {
  console.warn('DeviceStore: NETCONF_ENC_KEY not set, using machine-derived key. Set NETCONF_ENC_KEY for portable encryption.');
}

module.exports = {
  loadDevices,
  saveDevices,
  encrypt, // 导出便于测试
  decrypt,
  DATA_FILE
};
