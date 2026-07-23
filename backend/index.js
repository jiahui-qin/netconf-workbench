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

// 注入心跳事件推送器：checkHeartbeat 每次记录心跳后会调用它，
// 把结果实时推给所有前端（前端 HeartbeatHistoryModal 监听 heartbeatUpdate）。
// 在这里注入而非 ConnectionManager 顶部 require io，避免循环依赖。
connectionManager.setHeartbeatEmitter((payload) => {
  io.emit('heartbeatUpdate', payload);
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
      message: 'Netconf Tool API Server',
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
// uncaughtException 时也尝试清理，避免留下半开连接
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception:', err);
  gracefulShutdown('uncaughtException');
});

// 启动服务器
const PORT = process.env.PORT || 3001;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
  console.log(`Open http://localhost:${PORT} to access the app`);
});
