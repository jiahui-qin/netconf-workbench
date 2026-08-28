/**
 * 串行锁 _acquireRpcLock 的回归测试（零依赖，node 直跑）。
 *
 * 运行： node test/rpc-lock.test.js
 *   退出码 0 = 全部通过；非 0 = 有失败。
 *
 * 测试目标：ConnectionManager.prototype._acquireRpcLock 是一把「每连接」的
 * promise 链式互斥锁，用来保证同一连接上最多一个 rpcExec 在飞（见源码注释）。
 * 本文件用伪造的 connection 对象（只含 rpcLock 字段）直接调原型方法，不实例化
 * ConnectionManager 单例，也不依赖 DeviceStore / yanggen / netconf-client，
 * 把锁的逻辑与外部副作用完全隔离。
 */

const assert = require('assert');

// ConnectionManager 导出的是单例实例（module.exports = new ConnectionManager()），
// 不是类本身，所以拿不到 .prototype。从实例的原型链上取方法。不直接用单例实例调
// （避免触发其构造期的 DeviceStore 读取副作用——require 时已读过，这里只取方法引用）。
const ConnectionManager = require('../src/core/ConnectionManager');
const acquireRpcLock = Object.getPrototypeOf(ConnectionManager)._acquireRpcLock;

// 统计：所有用例共用一个 results 数组，最后汇总打印。
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    failures.push({ name, err: e });
    console.error(`  ✗ ${name}`);
    console.error(`      ${e && e.stack ? e.stack.split('\n').join('\n      ') : e}`);
  }
}

// 假装一个 connection：只有 rpcLock 字段是 _acquireRpcLock 关心的。
function fakeConnection() {
  return { rpcLock: Promise.resolve() };
}

// 微任务让一拍：让 .then 链推进。锁是 promise 链，需要微任务推进才能观测状态。
const tick = () => new Promise((r) => setImmediate(r));

// 记录并发进入临界区的「在飞数」峰值。每个 worker 进临界区时 +1、退出时 -1，
// 期望峰值始终 == 1（互斥）。若锁失效，峰值会 > 1。
function makeWorker(connection, id, holdMs, log) {
  return async () => {
    const release = await acquireRpcLock(connection);
    log.inFlight += 1;
    log.peakInFlight = Math.max(log.peakInFlight, log.inFlight);
    log.order.push(id);
    // 模拟 rpcExec 的网络往返耗时
    await new Promise((r) => setTimeout(r, holdMs));
    log.inFlight -= 1;
    release();
  };
}

async function main() {
  console.log('rpc-lock.test.js — _acquireRpcLock 回归测试\n');

  // ---- 用例 1：首次获取不阻塞（无需等待任何前置锁）-------------------------
  await test('首次获取立即拿到 release（不等待）', async () => {
    const conn = fakeConnection();
    const t0 = Date.now();
    const release = await acquireRpcLock(conn);
    const elapsed = Date.now() - t0;
    // Promise.resolve().then(...) 是一个微任务，不应有可观测的宏任务延迟。
    assert.strictEqual(typeof release, 'function', '应拿到 release 函数');
    assert.ok(elapsed < 50, `首次获取应在微任务内完成，实际 ${elapsed}ms`);
    release();
    await tick();
  });

  // ---- 用例 2：并发 5 个 worker，临界区互斥（峰值 inFlight == 1）----------
  await test('并发 5 个 worker 临界区严格互斥（峰值在飞数 == 1）', async () => {
    const conn = fakeConnection();
    const log = { inFlight: 0, peakInFlight: 0, order: [] };
    const workers = [];
    for (let i = 0; i < 5; i++) {
      workers.push(makeWorker(conn, i, 20, log));
    }
    // 同时触发 5 个 worker（不等任何一个完成）
    await Promise.all(workers.map((w) => w()));
    assert.strictEqual(log.peakInFlight, 1, `峰值在飞数应为 1（互斥），实际 ${log.peakInFlight}`);
    assert.strictEqual(log.inFlight, 0, '全部结束后在飞数应归零');
    assert.strictEqual(log.order.length, 5, '5 个 worker 都应进入临界区');
  });

  // ---- 用例 3：临界区内抛异常，锁仍正确释放（不死锁后续）-----------------
  await test('临界区内抛异常仍释放锁，后续 RPC 不死锁', async () => {
    const conn = fakeConnection();
    let secondReached = false;

    // 第一个 worker 进临界区后抛异常（模拟 rpcExec reject），且**不**手动 release
    // —— 验证 try/finally 模式下 finally 的 release 仍执行。
    const worker1 = async () => {
      const release = await acquireRpcLock(conn);
      try {
        throw new Error('模拟设备返回 rpc-error');
      } finally {
        release(); // 即使抛异常也必须释放
      }
    };
    const worker2 = async () => {
      const release = await acquireRpcLock(conn);
      try {
        secondReached = true;
      } finally {
        release();
      }
    };

    // 先启动 worker1（会抛），捕获它的异常；再启动 worker2，必须在合理时间内进入。
    let worker1Threw = false;
    try { await worker1(); } catch (e) { worker1Threw = true; }
    assert.strictEqual(worker1Threw, true, 'worker1 应抛异常');

    // worker2 不能因 worker1 抛了而永久阻塞——给 1s 超时兜底。
    const reached = await Promise.race([
      worker2().then(() => true),
      new Promise((r) => setTimeout(() => r(false), 1000)),
    ]);
    assert.strictEqual(reached, true, 'worker2 应能在 worker1 抛异常后进入临界区（锁已释放）');
    assert.strictEqual(secondReached, true, 'worker2 临界区应执行');
  });

  // ---- 用例 4：release 幂等（多次调用不破坏后续锁）-----------------------
  await test('release 重复调用幂等，不破坏后续获取', async () => {
    const conn = fakeConnection();
    const release = await acquireRpcLock(conn);
    release();
    release(); // 重复释放
    release(); // 再重复

    // 后续获取应能立即拿到（前一个锁已释放，重复 resolve 无副作用）
    const release2 = await acquireRpcLock(conn);
    assert.strictEqual(typeof release2, 'function', '重复 release 后仍能获取新锁');
    let entered = false;
    // 验证 release2 确实能放行再下一个
    const next = acquireRpcLock(conn).then((r) => { entered = true; r(); });
    release2();
    await Promise.race([next, new Promise((r) => setTimeout(() => r(), 500))]);
    assert.strictEqual(entered, true, 'release2 释放后下一个等待者应进入');
  });

  // ---- 用例 5：串行顺序近似 FIFO（先等先得）------------------------------
  await test('串行顺序近似 FIFO（先发起先进入）', async () => {
    const conn = fakeConnection();
    const log = { inFlight: 0, peakInFlight: 0, order: [] };
    // 第一个 worker 长持锁，让后续 4 个排队
    const workers = [
      makeWorker(conn, 0, 50, log),
      makeWorker(conn, 1, 10, log),
      makeWorker(conn, 2, 10, log),
      makeWorker(conn, 3, 10, log),
      makeWorker(conn, 4, 10, log),
    ];
    // 同步启动所有 promise（按数组顺序发起 acquireRpcLock）
    const promises = workers.map((w) => w());
    await Promise.all(promises);
    assert.deepStrictEqual(log.order, [0, 1, 2, 3, 4], `进入顺序应为 0..4，实际 ${JSON.stringify(log.order)}`);
    assert.strictEqual(log.peakInFlight, 1, '全程互斥');
  });

  // ---- 用例 6：锁不跨连接（两个连接的锁互相独立、可并发）-----------------
  await test('不同连接的锁互相独立（可并发持有）', async () => {
    const connA = fakeConnection();
    const connB = fakeConnection();
    let aInFlight = false;
    let bInFlight = false;
    let bothAtOnce = false;

    const releaseA = await acquireRpcLock(connA);
    aInFlight = true;
    const releaseB = await acquireRpcLock(connB);
    bInFlight = true;
    if (aInFlight && bInFlight) bothAtOnce = true;
    releaseA();
    releaseB();
    assert.strictEqual(bothAtOnce, true, '两个连接应能同时各自持锁（锁是每连接的）');
  });

  // ---- 用例 7：长时间持锁后释放，等待者最终进入（不泄漏）-----------------
  await test('长持锁释放后等待者最终进入（无泄漏）', async () => {
    const conn = fakeConnection();
    const release1 = await acquireRpcLock(conn);
    let waiterEntered = false;
    const waiter = acquireRpcLock(conn).then((r) => {
      waiterEntered = true;
      r();
    });
    // 此时 waiter 应还在等（release1 没调）
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(waiterEntered, false, '持锁期间等待者不应进入');
    release1();
    await Promise.race([waiter, new Promise((r) => setTimeout(() => r(), 500))]);
    assert.strictEqual(waiterEntered, true, '释放后等待者应进入');
  });

  // ---- 汇总 -------------------------------------------------------------
  console.log('');
  console.log(`  通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    console.error('\nFAIL: 串行锁回归测试有失败用例');
    process.exit(1);
  } else {
    console.log('PASS: 串行锁回归测试全部通过');
    process.exit(0);
  }
}

main().catch((e) => {
  console.error('测试运行器异常:', e);
  process.exit(2);
});
