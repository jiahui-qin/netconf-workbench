const express = require('express');
const router = express.Router();
const connectionManager = require('../core/ConnectionManager');
const notificationManager = require('../core/NotificationManager');

// 创建订阅
// 前端传 create-subscription 的原始 XML 字符串（payload: { connectionId, message }），
// 后端解析后走 netconf-client 的 rpcStream。
router.post('/subscribe', async (req, res) => {
  try {
    const { connectionId, message } = req.body;
    if (!connectionId || !message) {
      return res.status(400).json({ error: 'Connection ID and message (create-subscription XML) are required' });
    }

    const result = await connectionManager.subscribeNotification(connectionId, message);
    // 订阅创建成功后立即挂载监听器，不再依赖周期性扫描
    notificationManager.attachListener(connectionId, result.subscriptionId);
    // 登记订阅（保留原始 XML），前端切页/刷新后可经 GET /subscriptions 恢复列表
    notificationManager.registerSubscription(connectionId, result.subscriptionId, message);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 取消订阅
router.post('/unsubscribe', async (req, res) => {
  try {
    const { connectionId, subscriptionId } = req.body;
    if (!connectionId || !subscriptionId) {
      return res.status(400).json({ error: 'Connection ID and subscription ID are required' });
    }
    
    const result = await connectionManager.unsubscribeNotification(connectionId, subscriptionId);
    notificationManager.unregisterSubscription(subscriptionId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取通知历史
router.get('/history', (req, res) => {
  try {
    const { connectionId, limit } = req.query;
    const notifications = notificationManager.getNotifications(connectionId, parseInt(limit) || 50);
    res.json(notifications);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 列出活跃订阅
// 前端 NotificationPage 挂载时拉一次，恢复切页/刷新前的订阅列表。
// 服务端始终维护 connection.subscriptions（真实订阅状态）与
// notificationManager.subscriptions（含原始 XML 的登记表），这里并集返回，
// 并以服务端真实状态为准过滤掉已失效的登记项。
router.get('/subscriptions', (req, res) => {
  try {
    const { connectionId } = req.query;
    const registered = notificationManager.getSubscriptions(connectionId);
    const connection = connectionId ? connectionManager.getConnection(connectionId) : null;
    const liveIds = new Set(
      connection && connection.subscriptions
        ? Array.from(connection.subscriptions.keys())
        : []
    );
    const result = registered.filter(s => !connectionId || liveIds.has(s.id));
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 清除通知历史
router.delete('/history', (req, res) => {
  try {
    const { connectionId } = req.query;
    const result = notificationManager.clearNotifications(connectionId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
