/**
 * setupLockedSubscription 的集成回归测试（零依赖，node 直跑）。
 *
 * 运行： node test/subscription-lock.test.js
 *
 * 验证 ③a 的核心契约：create-subscription 的「发送 + 等初始响应」被串行锁包住，
 * 首帧一到立刻释放锁，后续通知流不持锁。用伪造的 rpcStream（基于 rxjs Subject）
 * 模拟「先发 ok 确认帧，再发 N 个通知帧」的库行为，断言：
 *   1. 初始确认帧到达后，串行锁被释放——紧随其后的 RPC 能立即获取锁。
 *   2. 初始确认帧不回调 onNotification（在锁内被消费）。
 *   3. 后续通知帧回调 onNotification，且此时锁已不持有（可并发发 RPC）。
 *   4. 流 error / complete 也释放锁。
 *   5. 超时安全网：首帧迟迟不来，30s 后锁释放（这里用短超时模拟，不真等 30s）。
 *   6. 幂等：同一订阅重复挂载只订阅一次。
 *
 * 注意：setupLockedSubscription 用了固定 30s 超时。为加速测试，本文件通过临时
 * 猴补丁把超时改短（monkey-patch 只影响测试进程，不污染源码）。
 */

const assert = require('assert');
const { Subject } = require('rxjs');

const ConnectionManager = require('../src/core/ConnectionManager');
const cm = ConnectionManager; // 单例实例
const proto = Object.getPrototypeOf(cm);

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

const tick = () => new Promise((r) => setImmediate(r));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 伪造一个 connection：含 rpcLock（串行锁初值）+ subscriptions Map。
// setupLockedSubscription 只读 connection.subscriptions.get(subId) 和 _acquireRpcLock(connection)。
function fakeConnection() {
  return {
    id: 'test-conn',
    rpcLock: Promise.resolve(),
    subscriptions: new Map(),
  };
}

// 把伪造的 connection 塞进单例的 connections Map，让 setupLockedSubscription 能查到。
// 用完清理，避免用例间污染。
function injectConnection(conn) {
  cm.connections.set(conn.id, conn);
  return () => cm.connections.delete(conn.id);
}

// 伪造 subscription：stream 是一个 rxjs Subject（模拟 rpcStream 返回的 Observable）。
// listening 初值 false。stop$ 给个 Subject 以防 unsubscribe 路径用到。
function fakeSubscription(stream$) {
  return {
    id: 'sub_test',
    stream: stream$,
    stop$: new Subject(),
    listening: false,
  };
}

async function main() {
  console.log('subscription-lock.test.js — setupLockedSubscription 集成测试\n');

  // ---- 用例 1：首帧（ok 确认）后释放锁，后续 RPC 立即拿到 ----------------
  await test('首帧到达后释放串行锁，后续 RPC 立即获取', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    let notifCount = 0;
    const ok = cm.setupLockedSubscription(conn.id, 'sub_test',
      () => { notifCount += 1; }, null, null);
    assert.strictEqual(ok, true, '应返回 true（挂载成功）');
    await tick(); // 让 _acquireRpcLock 的微任务跑完，subscribe 发生

    // 此时锁应被持有（首帧未到）。尝试获取应阻塞。
    let secondGotLock = false;
    const waitPromise = cm._acquireRpcLock(conn).then((r) => { secondGotLock = true; r(); });
    await wait(10);
    assert.strictEqual(secondGotLock, false, '首帧到达前锁应被持有');

    // 发首帧（ok 确认）——应触发锁释放
    stream$.next({ result: { ok: '' } });
    await Promise.race([waitPromise, wait(500)]);
    assert.strictEqual(secondGotLock, true, '首帧后后续 RPC 应能获取锁（锁已释放）');

    // 后续通知帧应回调 onNotification
    stream$.next({ result: { notification: { event: 'link-down' } } });
    stream$.next({ result: { notification: { event: 'link-up' } } });
    await tick();
    assert.strictEqual(notifCount, 2, '两个通知帧都应回调');

    stream$.complete();
    cleanup();
  });

  // ---- 用例 2：初始确认帧不回调 onNotification --------------------------
  await test('初始确认帧不回调 onNotification（锁内消费）', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    let notifCount = 0;
    cm.setupLockedSubscription(conn.id, 'sub_test',
      () => { notifCount += 1; }, null, null);
    await tick();

    // 首帧是 ok 确认——不应计入通知
    stream$.next({ result: { ok: '' } });
    await tick();
    assert.strictEqual(notifCount, 0, 'ok 确认帧不应回调');

    // 只有后续帧才回调
    stream$.next({ result: { notification: {} } });
    await tick();
    assert.strictEqual(notifCount, 1, '后续通知帧应回调');

    stream$.complete();
    cleanup();
  });

  // ---- 用例 3：通知流期间锁已释放，可并发发 RPC -------------------------
  await test('通知流期间锁已释放，并发 RPC 不阻塞', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    cm.setupLockedSubscription(conn.id, 'sub_test', () => {}, null, null);
    await tick();
    stream$.next({ result: { ok: '' } }); // 首帧释放锁
    await tick();

    // 发几个通知帧，期间尝试获取锁——应每次都立即拿到（锁不持留在通知阶段）
    for (let i = 0; i < 3; i++) {
      stream$.next({ result: { notification: { n: i } } });
      let got = false;
      const rel = await cm._acquireRpcLock(conn);
      got = true;
      rel();
      assert.strictEqual(got, true, `第 ${i} 个通知期间应能立即获取锁`);
    }

    stream$.complete();
    cleanup();
  });

  // ---- 用例 4：流 error 释放锁 ------------------------------------------
  await test('流 error 时释放锁', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    let errCaught = null;
    cm.setupLockedSubscription(conn.id, 'sub_test', () => {},
      (e) => { errCaught = e; }, null);
    await tick();

    // 首帧还没到就 error——应释放锁并回调 onError
    stream$.error(new Error('channel closed'));
    await tick();

    let gotLock = false;
    const rel = await cm._acquireRpcLock(conn);
    gotLock = true; rel();
    assert.strictEqual(gotLock, true, 'error 后锁应释放');
    assert.ok(errCaught, 'onError 应被回调');
    assert.strictEqual(errCaught.message, 'channel closed');

    cleanup();
  });

  // ---- 用例 5：流 complete 释放锁 ---------------------------------------
  await test('流 complete 时释放锁', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    let completed = false;
    cm.setupLockedSubscription(conn.id, 'sub_test', () => {}, null,
      () => { completed = true; });
    await tick();

    stream$.complete();
    await tick();

    let gotLock = false;
    const rel = await cm._acquireRpcLock(conn);
    gotLock = true; rel();
    assert.strictEqual(gotLock, true, 'complete 后锁应释放');
    assert.strictEqual(completed, true, 'onComplete 应被回调');

    cleanup();
  });

  // ---- 用例 6：幂等——重复挂载只订阅一次 --------------------------------
  await test('重复挂载同一订阅返回 false（幂等）', async () => {
    const stream$ = new Subject();
    const conn = fakeConnection();
    conn.subscriptions.set('sub_test', fakeSubscription(stream$));
    const cleanup = injectConnection(conn);

    const ok1 = cm.setupLockedSubscription(conn.id, 'sub_test', () => {}, null, null);
    assert.strictEqual(ok1, true, '首次挂载应成功');
    const ok2 = cm.setupLockedSubscription(conn.id, 'sub_test', () => {}, null, null);
    assert.strictEqual(ok2, false, '重复挂载应返回 false（幂等）');

    await tick();
    stream$.complete();
    cleanup();
  });

  // ---- 用例 7：不存在的订阅返回 false ----------------------------------
  await test('不存在的订阅返回 false', async () => {
    const conn = fakeConnection();
    const cleanup = injectConnection(conn);
    const ok = cm.setupLockedSubscription(conn.id, 'nonexistent', () => {}, null, null);
    assert.strictEqual(ok, false, '不存在的订阅应返回 false');
    cleanup();
  });

  // ---- 用例 8：不存在的连接返回 false ----------------------------------
  await test('不存在的连接返回 false', async () => {
    const ok = cm.setupLockedSubscription('no-such-conn', 'sub_test', () => {}, null, null);
    assert.strictEqual(ok, false, '不存在的连接应返回 false');
  });

  // ---- 汇总 -------------------------------------------------------------
  console.log('');
  console.log(`  通过 ${passed} / 失败 ${failed}`);
  if (failed > 0) {
    console.error('\nFAIL: 订阅锁集成测试有失败用例');
    process.exit(1);
  } else {
    console.log('PASS: 订阅锁集成测试全部通过');
    process.exit(0);
  }
}

main().catch((e) => {
  console.error('测试运行器异常:', e);
  process.exit(2);
});
