#!/usr/bin/env node
/**
 * NETCONF Workbench 一键启动脚本（生产态，单端口）
 *
 * 流程：
 *   1. 检查根/前端/后端依赖，缺失则自动安装
 *   2. 前端 dist 不存在或源码更新过则构建前端
 *   3. 把前端构建产物同步到 backend/dist（后端会托管静态文件）
 *   4. 启动后端，单端口 3001 提供 API + 前端页面
 *
 * 跨平台，不依赖 .bat，Windows/Linux/macOS 均可直接 `npm start`。
 */

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT, 'backend');
const FRONTEND_DIR = path.join(ROOT, 'frontend');
const FRONTEND_DIST = path.join(FRONTEND_DIR, 'dist');
const BACKEND_DIST = path.join(BACKEND_DIR, 'dist');
// 同仓的 yang-xml-gen 项目：默认 models 目录与 Python worker 来源
const YANGGEN_DIR = path.join(ROOT, '..', 'yang-xml-gen');

const PORT = process.env.PORT || 3001;

// ---- 工具函数 ----

const log = (...args) => console.log('[start]', ...args);
const step = (n, msg) => console.log(`\n[${n}] ${msg}\n${'-'.repeat(50)}`);

// 判断依赖是否需要重新安装：返回原因字符串，已就绪返回 null
function depsInstallReason(dir) {
  const nodeModules = path.join(dir, 'node_modules');
  if (!fs.existsSync(nodeModules)) return '缺少 node_modules';
  const marker = path.join(nodeModules, '.package-lock.json');
  if (!fs.existsSync(marker)) return '缺少 node_modules/.package-lock.json';
  const markerTime = fs.statSync(marker).mtimeMs;
  for (const name of ['package.json', 'package-lock.json']) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.statSync(file).mtimeMs > markerTime) {
      return `${name} 有更新`;
    }
  }
  return null;
}

// 判断前端是否已构建
function frontendBuilt() {
  return fs.existsSync(path.join(FRONTEND_DIST, 'index.html'));
}

// 影响前端产物的顶层文件（相对 frontend 目录）
const FRONTEND_ROOT_INPUTS = [
  'index.html',
  'package.json',
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts'
];

// 在目录中查找比指定时间更新的文件（跳过 node_modules）
function findNewerFile(dir, sinceMtime) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = findNewerFile(full, sinceMtime);
      if (hit) return hit;
    } else if (fs.statSync(full).mtimeMs > sinceMtime) {
      return full;
    }
  }
  return null;
}

// 判断前端是否需要重新构建：返回原因字符串，已是最新返回 null
function frontendBuildReason() {
  const indexHtml = path.join(FRONTEND_DIST, 'index.html');
  if (!fs.existsSync(indexHtml)) return 'frontend/dist/index.html 不存在';
  const distTime = fs.statSync(indexHtml).mtimeMs;
  const srcDir = path.join(FRONTEND_DIR, 'src');
  if (fs.existsSync(srcDir)) {
    const newer = findNewerFile(srcDir, distTime);
    if (newer) return `前端源码有更新（${path.relative(FRONTEND_DIR, newer)}）`;
  }
  for (const name of FRONTEND_ROOT_INPUTS) {
    const file = path.join(FRONTEND_DIR, name);
    if (fs.existsSync(file) && fs.statSync(file).mtimeMs > distTime) {
      return `前端源码有更新（${name}）`;
    }
  }
  return null;
}

// 同步执行 npm 命令（继承 stdio，实时输出）
function runNpm(args, cwd) {
  const cmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`Command failed: ${cmd} ${args.join(' ')} (exit ${result.status})`);
  }
  return result;
}

// 递归复制目录
function copyDir(src, dest) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// 递归删除目录
function rmrf(dir) {
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true });
}

// ---- 主流程 ----

function ensureDeps() {
  step(1, '检查依赖');
  const tasks = [
    { dir: FRONTEND_DIR, label: 'frontend' },
    { dir: BACKEND_DIR, label: 'backend' }
  ];
  for (const { dir, label } of tasks) {
    const reason = depsInstallReason(dir);
    if (!reason) {
      log(`✓ ${label} 依赖已就绪`);
    } else {
      log(`↓ 安装 ${label} 依赖（${reason}）...`);
      runNpm(['install'], dir);
      log(`✓ ${label} 依赖安装完成`);
    }
  }
}

function buildFrontend() {
  step(2, '构建前端');
  const reason = frontendBuildReason();
  if (!reason) {
    log('✓ 前端已构建且为最新（frontend/dist 存在），跳过');
    log('  如需强制重新构建，请删除 frontend/dist 后重试');
  } else {
    log(`↓ 构建前端（${reason}）...`);
    runNpm(['run', 'build'], FRONTEND_DIR);
    log('✓ 前端构建完成');
  }
}

function syncFrontendToBackend() {
  step(3, '同步前端资源到 backend/dist');
  if (!frontendBuilt()) {
    throw new Error('前端未构建，无法同步');
  }
  rmrf(BACKEND_DIST);
  copyDir(FRONTEND_DIST, BACKEND_DIST);
  log(`✓ 已同步 ${FRONTEND_DIST} -> ${BACKEND_DIST}`);
}

// 探测 YANG 插件是否可用（可选功能，缺失不阻断启动）
// 仅打印状态行，让用户知道插件是否会被启用；真正的可用性由后端 /api/yanggen/status 判断。
function probeYangPlugin() {
  if (process.env.YANG_GEN_ENABLED === 'false') {
    log('○ YANG 插件已通过 YANG_GEN_ENABLED=false 显式禁用');
    return;
  }
  const pyproject = path.join(YANGGEN_DIR, 'pyproject.toml');
  const modelsDir = process.env.YANG_GEN_MODELS_DIR || path.join(YANGGEN_DIR, 'models');
  if (!fs.existsSync(YANGGEN_DIR) || !fs.existsSync(pyproject)) {
    log('○ YANG 插件未启用：未找到 ../yang-xml-gen（调用 /api/yanggen/* 时会返回 503）');
    log('  如需启用：cd ../yang-xml-gen && pip install -e .');
    return;
  }
  if (!fs.existsSync(modelsDir)) {
    log(`○ YANG 插件未启用：models 目录不存在（${modelsDir}）`);
    log('  可设置 YANG_GEN_MODELS_DIR 指向正确的 models 目录');
    return;
  }
  log(`✓ YANG 插件已启用（models: ${modelsDir}）`);
  log('  首次调用 /api/yanggen/* 时会启动 Python worker，请确保已 pip install -e ../yang-xml-gen');
}

function startBackend() {
  step(4, '启动服务');
  log(`应用地址: http://localhost:${PORT}`);
  log(`健康检查: http://localhost:${PORT}/health`);
  log('按 Ctrl+C 停止服务\n');

  const cmd = process.platform === 'win32' ? 'node.exe' : 'node';
  const child = spawn(cmd, ['index.js'], {
    cwd: BACKEND_DIR,
    stdio: 'inherit',
    env: { ...process.env, PORT: String(PORT) }
  });

  child.on('close', (code) => {
    console.log(`\n[start] 服务已停止，退出码 ${code}`);
    process.exit(code ?? 0);
  });
}

function main() {
  console.log('========================================');
  console.log('   NETCONF Workbench - 一键启动');
  console.log('========================================');
  try {
    ensureDeps();
    buildFrontend();
    syncFrontendToBackend();
    probeYangPlugin();
    startBackend();
  } catch (e) {
    console.error(`\n[start] 启动失败: ${e.message}`);
    process.exit(1);
  }
}

main();
