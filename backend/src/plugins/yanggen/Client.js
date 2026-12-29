/**
 * YANG-XML-Gen 插件 —— Python 常驻 worker 管理器
 *
 * 在 netconf-workbench 后端进程内 spawn 一个常驻的 `yang_xml_gen.rpc_worker`
 * 子进程，通过 stdin/stdout 的换行分隔 JSON-RPC 通信。worker 启动时
 * 一次性构造 `Loader(models_dir)`（解析+校验 124 个 YANG 模型，耗时
 * 数百毫秒到秒级），后续每个请求只走内存里的 schema，毫秒级返回。
 *
 * 生命周期策略：
 *   - 懒启动：首次 `call()` 才 spawn。没装 Python 或没装 yang-xml-gen
 *     时主服务照常起，只在调用时返回 503 + 安装提示。
 *   - 崩溃恢复：监听子进程 `exit`，非主动关闭则置 `ready=false`，reject
 *     所有 pending，下次 `call()` 自动重启。
 *   - 优雅关闭：`stop()` 发 `shutdown` 方法，子进程退出码 0。
 *
 * 协议（与 rpc_worker.py 对齐）：
 *   - 启动首行 stdout：`{"ready": true, "models_dir":..., "module_count":N}`
 *     或 `{"ready": false, "error":{"type","message"}}`。
 *   - 请求：`{"id":..., "method":..., "params":...}` 一行。
 *   - 响应：`{"id":..., "ok": true, "result":..., "warnings":[...]}`
 *     或 `{"id":..., "ok": false, "error":{"type","message"}}`。
 *
 * 配置（环境变量，沿用项目 .env 风格）：
 *   - YANG_GEN_ENABLED  默认 true —— 是否启用插件
 *   - YANG_GEN_PYTHON   默认探测 python/python3/py —— Python 可执行路径
 *   - YANG_GEN_MODELS_DIR 默认 ../../yang-xml-gen/models（相对 backend，pkg 环境相对 exe）
 */

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { once } = require('events');

// ---- 配置 ------------------------------------------------------------

const ENABLED = process.env.YANG_GEN_ENABLED !== 'false';

/**
 * models 目录：默认指向同仓的 yang-xml-gen/models。
 * 开发环境相对 backend 源码目录；pkg 打包环境相对可执行文件目录。
 */
function resolveModelsDir() {
  const env = process.env.YANG_GEN_MODELS_DIR;
  if (env && env.trim()) return path.resolve(env.trim());
  if (process.pkg) {
    return path.join(path.dirname(process.execPath), 'yang-xml-gen', 'models');
  }
  // backend/src/plugins/yanggen/ -> backend/src/plugins -> backend/src ->
  //   backend -> netconf-workbench -> netconf (repo root) -> yang-xml-gen/models
  return path.join(__dirname, '..', '..', '..', '..', '..', 'yang-xml-gen', 'models');
}

const MODELS_DIR = resolveModelsDir();

/**
 * Python 可执行：优先环境变量；否则探测 python/python3/py。
 * 探测结果缓存，避免每次 call 都 spawn --version。
 */
let _pythonCache = null;
async function resolvePython() {
  const env = process.env.YANG_GEN_PYTHON;
  if (env && env.trim()) return env.trim();
  if (_pythonCache) return _pythonCache;
  const candidates = ['python', 'python3', 'py'];
  for (const cmd of candidates) {
    try {
      const child = spawn(cmd, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
      const [code] = await once(child, 'exit');
      if (code === 0) {
        _pythonCache = cmd;
        return cmd;
      }
    } catch (e) {
      // ENOENT：该候选不存在，继续试下一个
    }
  }
  throw new Error(
    "未找到 Python 可执行文件。请安装 Python 3，或设置环境变量 YANG_GEN_PYTHON 指向 python.exe 路径。"
  );
}

// ---- worker 进程管理 -------------------------------------------------

class YanggenWorker {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.lastError = null;       // 启动期 {type, message}，用于 /status 诊断
    this.moduleCount = null;
    this.modelsDir = null;
    this.pending = new Map();    // id -> {resolve, reject, timer}
    this.seq = 0;
    this.starting = null;        // 进行中的 start() Promise，避免并发启动
    this.stopping = false;       // 主动关闭中，抑制 exit 事件的崩溃恢复日志
    this._stdoutBuf = '';        // stdout 分行 buffer（greeting + 响应共用）
    this._greeted = false;       // 首行 greeting 已处理
  }

  /**
   * 启动 worker。已就绪或正在启动则直接返回。
   * 懒启动由 call() 触发；外部也可显式调 start() 预热。
   */
  async start() {
    if (this.ready) return;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * 预热：启动 worker 并发一次 list_modules 把模型加载进内存。
   *
   * 解决的问题：worker 懒启动时，用户第一次打开 YANG 生成器面板才会 spawn
   * worker（数百毫秒到秒级），其间前端可能短暂看到「插件未就绪」闪烁。
   * 在服务启动后 fire-and-forget 调一次 warmup，把这笔成本提前付掉，
   * 用户打开面板时 worker 已就绪、首次查询毫秒级返回。
   *
   * 失败不抛错（Python 未装 / models 缺失等）——只记日志，保留懒启动的
   * 503 兜底行为。ENABLED 为 false 时直接 no-op。
   */
  async warmup() {
    if (!ENABLED) return;
    try {
      await this.start();
      if (this.ready) {
        // 触发一次 list_modules 让 worker 把模型 schema 全部解析进内存，
        // 结果丢弃即可（greeting 已带 module_count，这里只是预热缓存）。
        await this.call('list_modules', {});
      }
    } catch (e) {
      console.error('[yanggen] warmup failed (插件将在首次调用时再尝试启动):', e.message);
    }
  }

  async _start() {
    const python = await resolvePython();
    this.lastError = null;
    this._greeted = false;
    this._stdoutBuf = '';

    const child = spawn(python, ['-m', 'yang_xml_gen.rpc_worker'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, YANG_XML_GEN_MODELS_DIR: MODELS_DIR },
      // 不用 shell，避免 Windows 引号转义问题
      windowsHide: true,
    });
    this.proc = child;

    // stdout：单一分行监听器。首行交 greeting，后续行交响应分发。
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this._stdoutBuf += chunk;
      let idx;
      while ((idx = this._stdoutBuf.indexOf('\n')) >= 0) {
        const line = this._stdoutBuf.slice(0, idx).replace(/\r$/, '');
        this._stdoutBuf = this._stdoutBuf.slice(idx + 1);
        if (!line) continue;
        if (!this._greeted) {
          this._greeted = true;
          this._handleGreeting(line);
        } else {
          this._dispatchResponse(line);
        }
      }
    });

    // stderr：逐行转发到 console 用于排错，不参与协议。
    let stderrBuf = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
      let idx;
      while ((idx = stderrBuf.indexOf('\n')) >= 0) {
        const line = stderrBuf.slice(0, idx);
        stderrBuf = stderrBuf.slice(idx + 1);
        if (line.trim()) console.error('[yanggen-worker stderr]', line);
      }
    });

    child.on('error', (err) => {
      // spawn 本身失败（ENOENT 等）或运行中管道错误
      this.lastError = { type: 'SpawnError', message: err.message };
      this._handleExit(1, null);
    });

    child.on('exit', (code, signal) => {
      this._handleExit(code, signal);
    });

    // 等待 greeting 行处理完毕（_handleGreeting 会 resolve 它）。
    await new Promise((resolve) => {
      this._greetingResolve = resolve;
    });
  }

  _handleGreeting(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      this.ready = false;
      this.lastError = { type: 'HandshakeError', message: `无法解析 greeting 行: ${line}` };
      this._resolveGreeting();
      return;
    }
    if (msg.ready === true) {
      this.ready = true;
      this.modelsDir = msg.models_dir;
      this.moduleCount = msg.module_count;
      this.lastError = null;
    } else {
      this.ready = false;
      this.lastError = msg.error || { type: 'Unknown', message: 'worker 未就绪' };
    }
    this._resolveGreeting();
  }

  _resolveGreeting() {
    if (this._greetingResolve) {
      const r = this._greetingResolve;
      this._greetingResolve = null;
      r();
    }
  }

  /**
   * 子进程退出处理。主动关闭则静默；否则视为崩溃，置就绪态、
   * reject 所有 pending，下次 call 自动重启。
   */
  _handleExit(code, signal) {
    const wasReady = this.ready;
    this.ready = false;
    this.proc = null;
    const err = new Error(
      this.stopping
        ? 'worker 已关闭'
        : `worker 意外退出（code=${code}, signal=${signal}）`
    );
    err.type = this.stopping ? 'Shutdown' : 'Crash';
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(err);
    }
    this.pending.clear();
    // 若还在等 greeting，也要解锁，否则 start() 永久挂起
    if (!this._greeted) this._resolveGreeting();
    if (!this.stopping && wasReady) {
      console.error('[yanggen] worker 意外退出，下次调用将自动重启');
    }
    this.stopping = false;
  }

  _dispatchResponse(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      console.error('[yanggen] 无法解析响应行:', line);
      return;
    }
    const entry = this.pending.get(msg.id);
    if (!entry) return; // 超时或已 reject
    this.pending.delete(msg.id);
    clearTimeout(entry.timer);
    entry.resolve(msg);
  }

  /**
   * 调用一个 RPC 方法。懒启动 worker。
   * @param {string} method
   * @param {object} params
   * @param {number} timeoutMs 默认 30000
   * @returns {Promise<{ok:boolean, result?, error?, warnings?}>}
   *   worker 进程级故障（启动失败、崩溃、超时、写失败）reject；
   *   worker 返回的 ok:false 以 resolve 形式上抛（由路由层映射 HTTP 状态码）。
   */
  async call(method, params = {}, timeoutMs = 30000) {
    if (!ENABLED) {
      const e = new Error('YANG 插件已禁用（YANG_GEN_ENABLED=false）');
      e.type = 'Disabled';
      throw e;
    }
    if (!this.ready) {
      await this.start();
      if (!this.ready) {
        const e = new Error(
          this.lastError
            ? `worker 未就绪: ${this.lastError.message}`
            : 'worker 启动失败'
        );
        e.type = (this.lastError && this.lastError.type) || 'NotReady';
        throw e;
      }
    }

    const id = ++this.seq;
    const req = JSON.stringify({ id, method, params }) + '\n';

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const e = new Error(`请求超时（${timeoutMs}ms）: ${method}`);
        e.type = 'Timeout';
        reject(e);
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });

      try {
        this.proc.stdin.write(req, (err) => {
          if (err && this.pending.has(id)) {
            clearTimeout(timer);
            this.pending.delete(id);
            const e = new Error(`写入 worker stdin 失败: ${err.message}`);
            e.type = 'WriteError';
            reject(e);
          }
        });
      } catch (e) {
        if (this.pending.has(id)) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(e);
        }
      }
    });
  }

  /**
   * 优雅关闭：发 shutdown，超时后强杀。
   */
  async stop() {
    if (!this.proc) return;
    this.stopping = true;
    try {
      this.proc.stdin.write(JSON.stringify({ method: 'shutdown' }) + '\n');
    } catch (e) {
      // ignore
    }
    const child = this.proc;
    const forceKill = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (e) { /* ignore */ }
    }, 3000);
    try {
      await once(child, 'exit');
    } finally {
      clearTimeout(forceKill);
    }
  }

  /**
   * 重启 worker 以重新加载磁盘上的 YANG 模型。
   *
   * 解决的问题：从设备 <get-schema> 拉取 .yang 文件写入 models/
   * （含 devices/<id>/ overlay）后，运行中的 worker 持有的仍是旧 Loader
   * 快照。stop() 之后下次 call() 会懒懒地重新 spawn，新 worker 启动时
   * 重新解析 models 目录，新文件自然生效。
   *
   * 等价于 stop()；单独命名仅为调用点语义清晰（"重载模型"而非"关闭插件"）。
   */
  async restart() {
    await this.stop();
    // 不主动 start()：保持懒启动语义，下次 call() 时按需重启
  }

  /**
   * 本地状态快照（不调 worker），供 /status 路由用。
   */
  status() {
    return {
      enabled: ENABLED,
      ready: this.ready,
      python: process.env.YANG_GEN_PYTHON || null,
      modelsDir: MODELS_DIR,
      modelsDirExists: fs.existsSync(MODELS_DIR),
      moduleCount: this.moduleCount,
      lastError: this.lastError,
    };
  }
}

// 模块级单例
const client = new YanggenWorker();

// 导出 models 目录解析结果，供 ConnectionManager.fetchSchemasFromDevice
// 把从设备 <get-schema> 拉到的 .yang 写到与 worker 同一个目录。
client.MODELS_DIR = MODELS_DIR;
client.resolveModelsDir = resolveModelsDir;

module.exports = client;
