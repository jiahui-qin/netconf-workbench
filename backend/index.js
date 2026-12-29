const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const fs = require('fs');

// 加载环境变量
dotenv.config();

// 创建Express应用
const app = express();
const server = http.createServer(app);

// 配置CORS
app.use(cors());
app.use(express.json());

// 确定静态文件路径（支持开发环境和打包环境）
const getStaticPath = () => {
  // 检查是否在pkg打包环境中
  if (process.pkg) {
    // 优先检查可执行文件同目录下的dist文件夹
    const pkgPath1 = path.join(path.dirname(process.execPath), 'dist');
    if (fs.existsSync(pkgPath1)) {
      return pkgPath1;
    }
    // 检查是否是snapshot内的资源
    try {
      const snapshotPath = path.join(__dirname, 'dist');
      if (fs.existsSync(snapshotPath)) {
        return snapshotPath;
      }
    } catch (e) {
      // 忽略snapshot错误
    }
    // 最后返回默认路径
    return path.join(path.dirname(process.execPath), 'dist');
  }
  
  // 开发环境路径
  const devPath1 = path.join(__dirname, '../frontend/dist');
  if (fs.existsSync(devPath1)) {
    return devPath1;
  }
  
  // 检查后端目录下的dist
  const devPath2 = path.join(__dirname, 'dist');
  if (fs.existsSync(devPath2)) {
    return devPath2;
  }
  
  // 返回默认路径
  return path.join(__dirname, 'dist');
};

const staticPath = getStaticPath();
console.log('Serving static files from:', staticPath);

// 创建Socket.io服务器
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// 导入路由
const connectionRoutes = require('./src/routes/connection');
const messageRoutes = require('./src/routes/message');
const notificationRoutes = require('./src/routes/notification');
const yanggenRoutes = require('./src/routes/yanggen');
const connectionManager = require('./src/core/ConnectionManager');
// YANG-XML-Gen 插件 worker 管理器（懒启动，shutdown 时调 stop()）
const yanggenClient = require('./src/plugins/yanggen/Client');
// 内置虚拟演示设备（新手入门）：进程内 SSH NETCONF 服务端
const simdevice = require('./src/plugins/simdevice');

// 注入心跳事件推送器：checkHeartbeat 每次记录心跳后会调用它，
// 把结果实时推给所有前端（前端 HeartbeatHistoryModal 监听 heartbeatUpdate）。
// 在这里注入而非 ConnectionManager 顶部 require io，避免循环依赖。
connectionManager.setHeartbeatEmitter((payload) => {
  io.emit('heartbeatUpdate', payload);
});

// 注入模型导入进度推送器：fetchSchemasFromDevice 在列清单/拉取每个 schema/
// 写盘时调用它，前端导入面板实时展示进度（监听 schemaImportProgress）。
connectionManager.setImportProgressEmitter((payload) => {
  io.emit('schemaImportProgress', payload);
});

// 使用路由
app.use('/api/connections', connectionRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/yanggen', yanggenRoutes);

// 静态文件服务（用于生产环境提供前端）
if (fs.existsSync(staticPath)) {
  app.use(express.static(staticPath));
}

// 健康检查
app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 所有非API请求都返回前端页面
app.use((req, res, next) => {
  // 如果是API请求，继续处理
  if (req.path.startsWith('/api/')) {
    return next();
  }
  
  // 否则返回前端页面
  const indexPath = path.join(staticPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.json({ 
      message: 'NETCONF Workbench API Server',
      status: 'running',
      frontend: 'not found - please build the frontend first'
    });
  }
});

// 定期广播连接状态
// 注意：推送格式必须与 GET /api/connections 返回保持一致，
// 前端 Sidebar 收到后会直接用这个数组覆盖本地 devices，
// 缺少 config 字段会导致 device.config.host 访问 undefined 而崩溃。
const broadcastConnectionStatus = () => {
  const connections = connectionManager.getAllConnections();
  const statuses = connections.map(conn => ({
    id: conn.id,
    status: conn.status,
    heartbeatStatus: conn.heartbeatStatus || 'unknown',
    lastActivity: conn.lastActivity,
    lastHeartbeat: conn.lastHeartbeat,
    deviceCapabilities: conn.deviceCapabilities || [],
    connectionError: conn.connectionError,
    virtual: !!conn.virtual,
    config: {
      host: conn.config && conn.config.host,
      port: conn.config && conn.config.port,
      username: conn.config && conn.config.username
    }
  }));
  io.emit('connectionStatusUpdate', statuses);
};

// 每5秒广播一次连接状态
setInterval(broadcastConnectionStatus, 5000);

// 监听Socket连接
io.on('connection', (socket) => {
  console.log('New client connected');
  
  // 立即发送当前连接状态
  broadcastConnectionStatus();
  
  socket.on('disconnect', () => {
    console.log('Client disconnected');
  });
});

// 导出io实例供其他模块使用
module.exports.io = io;

// 优雅关闭：收到信号时停心跳、关连接、落盘，再退出
let shuttingDown = false;
async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}, shutting down gracefully...`);

  try {
    // 给在途请求一点时间，然后关 HTTP 服务
    server.close(() => { /* ignore */ });
    // 停止内置虚拟演示设备（关 SSH server + 通知模拟器）
    simdevice.stop();
    // 关闭所有 netconf 连接并落盘设备配置
    await connectionManager.shutdown();
    // 关闭 YANG 插件 worker 子进程（发 shutdown，超时强杀）
    await yanggenClient.stop();
  } catch (e) {
    console.error('Error during graceful shutdown:', e.message);
  } finally {
    console.log('Shutdown complete, exiting.');
    process.exit(0);
  }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
// Windows 下 Ctrl+C 通常发 SIGINT；SIGBREAK 作为兜底
if (process.platform === 'win32') {
  process.on('SIGBREAK', () => gracefulShutdown('SIGBREAK'));
}
// uncaughtException 时区分处理：
//   - ssh2 在关闭连接/通道时可能抛 ECONNABORTED / ECONNRESET / EPIPE 这类瞬态
//     网络错误（写到已关闭的 socket）。这些不是真正的进程级故障，杀掉整个服务
//     会让所有用户的连接一起断。这里只记日志，不让服务退出。
//   - 其他异常仍走优雅关闭，避免留下半开连接。
const TRANSIENT_ERR_CODES = new Set(['ECONNABORTED', 'ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTCONN']);
process.on('uncaughtException', (err) => {
  const code = err && err.code;
  if (code && TRANSIENT_ERR_CODES.has(code)) {
    // 瞬态网络错误：通常来自正在关闭的 SSH/netconf 会话，不是进程级故障
    console.error(`Transient network error (ignored, server stays up) [${code}]:`, err.message);
    return;
  }
  console.error('Uncaught exception:', err);
  gracefulShutdown('uncaughtException');
});

// 启动服务器
const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Open http://localhost:${PORT} to access the app`);

  // 启动内置虚拟演示设备（进程内 SSH NETCONF 服务端，只绑 127.0.0.1）。
  // 成功后注册为 'demo-device'（virtual 标记，不持久化、禁编辑删除）。
  // 失败只记日志：虚拟设备是教学辅助，不可用不影响真实设备管理。
  simdevice.start().then((desc) => {
    if (desc) {
      try {
        connectionManager.registerVirtualDevice(desc);
      } catch (e) {
        console.error('[simdevice] failed to register demo device:', e.message);
      }
    }
  }).catch((e) => {
    console.error('[simdevice] startup error:', e.message);
  });

  // YANG 插件 worker 预热：fire-and-forget，在服务起来后提前 spawn worker
  // 并加载模型，消除用户首次打开 YANG 生成器面板时的「插件未就绪」闪烁与
  // 首次查询延迟。失败只记日志（Python 未装等），保留懒启动的 503 兜底。
  if (process.env.YANG_GEN_ENABLED !== 'false') {
    yanggenClient.warmup().catch((e) => {
      console.error('[yanggen] warmup error:', e.message);
    });
  }

  // 设备 YANG 模型缓存的 7 天 TTL 清理：每小时扫描 models/devices/ 各子目录，
  // 删除断开连接超过 7 天的目录（依据各目录 meta.json 的 lastDisconnectedAt）。
  // 定时器已 unref，不阻止进程退出；gracefulShutdown 经 connectionManager.shutdown()
  // 显式停止它。
  connectionManager.startStaleModelCleanup();
});
