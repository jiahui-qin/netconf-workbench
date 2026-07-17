#!/usr/bin/env node
/**
 * 把 frontend/dist 同步到 backend/dist。
 * 适用于开发期改完前端重新 build 后，让后端托管最新静态资源。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FRONTEND_DIST = path.join(ROOT, 'frontend', 'dist');
const BACKEND_DIST = path.join(ROOT, 'backend', 'dist');

function rmrf(dir) {
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

function copyDir(src, dest) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

if (!fs.existsSync(path.join(FRONTEND_DIST, 'index.html'))) {
  console.error('[sync] 前端未构建，请先 cd frontend && npm run build');
  process.exit(1);
}

rmrf(BACKEND_DIST);
copyDir(FRONTEND_DIST, BACKEND_DIST);
console.log(`[sync] 已同步 ${FRONTEND_DIST} -> ${BACKEND_DIST}`);
