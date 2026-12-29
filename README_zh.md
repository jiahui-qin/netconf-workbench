# Netconf Tool

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-green.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](#docker-部署)

一个现代化的 Web 端 NETCONF 设备管理工具。通过 SSH 连接真实设备，也可以用**内置虚拟演示设备**立即体验全部功能——无需任何硬件。

> English documentation: [README.md](README.md) · YANG 引擎在兄弟项目 [`yang-xml-gen`](../yang-xml-gen)。

---

## 主要功能

**设备管理** — 添加多台 NETCONF 设备（主机 / 端口 / 凭据），支持连接测试、连接/断开、凭据持久化，状态经 Socket.io 实时推送。

**内置虚拟设备** — 服务启动时自动拉起一台 NETCONF 虚拟设备（SSH `127.0.0.1:1830`，账号 `demo`/`demo`）。它说的是真正的协议——hello/能力交换、get/get-config/edit-config、通知（订阅后约 1 秒收到首条事件，之后每 30 秒一条）、`<get-schema>` 模型下载——不接真机也能体验所有功能。

**RPC 控制台** — 用 Monaco 编辑器编写并发送原始 NETCONF XML，回包格式化展示，按设备保留完整报文历史，一键解析为 JSON。内置常用 RPC 模板与通俗的 `<rpc-error>` 错误解释，初学者也能直接上手调试。单连接 **RPC 串行锁** 避免并发 RPC 在共享 SSH 通道上回包错乱。

**心跳监控** — 每台设备周期性健康探测，心跳历史时间线可查，连接状态实时广播。

**通知订阅** — `create-subscription` 订阅设备通知，实时接收，历史可按类型筛选（类型徽章与 `eventTime` 在前端解析）。

**配置查看** — 读取 `running` / `candidate` / `startup` 数据存储，支持 subtree filter，一键「解析为 JSON」。

**YANG 插件** — 由 [`yang-xml-gen`](../yang-xml-gen) 驱动：用 YANG 模型生成 `edit-config` / `get-config` / `rpc` XML，反向解析回包，按 YANG 类型约束校验取值，并通过 RFC 6022 `<get-schema>` 从设备拉取厂商模型——在线预览或打包下载 ZIP。

**演示用 YANG 模型** — 虚拟设备内置一个小的 `demo-device` YANG 模块（设备信息、接口、系统），专为上手设计：字段少、含义直白、随便改（startup 可恢复 running）。

还有：🌐 中英文一键切换 · 🎨 5 套主题 · 📦 单端口部署，支持 Docker 镜像或独立可执行文件（Windows / Linux / macOS）。

## 使用截图

以下截图全部基于**内置虚拟设备**拍摄——不需要任何硬件就能复现 README 里的每一个界面。

| 首页 — 设备、统计、快捷入口 | 报文控制台 — 实时请求/响应 |
|---|---|
| ![首页](test/screenshots/readme_01_dashboard.png) | ![报文](test/screenshots/readme_02_messages.png) |

| 通知 — 订阅与实时历史 | 配置 — running 数据存储查看 |
|---|---|
| ![通知](test/screenshots/readme_03_notifications.png) | ![配置](test/screenshots/readme_04_config.png) |

| YANG 模型 — 从设备拉取，ZIP 下载 | 设备管理 — 添加/编辑并导入 YANG |
|---|---|
| ![YANG 模型](test/screenshots/readme_05_yang_models.png) | ![设备管理](test/screenshots/readme_06_device_manager.png) |

## 架构

```
┌──────────────────────────────────────────────────────────────────┐
│                        浏览器 (SPA)                               │
│   React 19 + Vite + Tailwind + Monaco Editor + Socket.io-client  │
│   页面：首页 / 报文 / 通知 / 配置 / YANG 模型                      │
└──────────────┬─────────────────────────────┬─────────────────────┘
               │ REST /api                   │ Socket.io（实时事件）
┌──────────────▼─────────────────────────────▼─────────────────────┐
│                  Node.js 后端（单端口）                            │
│                                                                  │
│  routes/                     core/                               │
│   ├── connection.js    ──►    ConnectionManager ──┐              │
│   ├── message.js        ──►    （心跳、RPC 串行    │ SSH          │
│   ├── notification.js   ──►     锁、自动重连）      │ (netconf-    │
│   └── yanggen.js        ──►                       │  client)     │
│                                        ▲           ▼              │
│  plugins/                              │      NETCONF 设备        │
│   ├── simdevice/  ── 内置虚拟设备（SSH 服务 :1830）                │
│   └── yanggen/    ── Python worker 桥（stdio 上的 JSON-RPC）       │
│                              │                                    │
│                    ┌─────────▼──────────┐                         │
│                    │  yang-xml-gen       │  YANG 加载 / 生成        │
│                    │  (Python, pyang)    │  解析 / 校验             │
│                    └────────────────────┘                         │
└──────────────────────────────────────────────────────────────────┘
```

三点值得了解：

- **单端口** — 后端同时提供 REST/Socket.io API 和构建好的前端；整个应用可以打包成一个 Docker 容器或一个可执行文件。
- **虚拟设备就是一台普通设备** — `simdevice` 内嵌了一个暴露真正 NETCONF 子系统的 SSH 服务；连接管理器对待它与物理设备完全一样。设 `SIM_DEVICE_ENABLED=false` 即可关闭。
- **YANG 插件可选且懒加载** — 常驻 Python worker 让生成/解析保持在毫秒级；没有 Python 其余功能照常工作（`/api/yanggen/*` 返回 503 并附安装提示）。

## 快速开始

```bash
npm start          # 自动装依赖、构建前端、启动服务
```

打开 **http://localhost:3001** —— 侧边栏里已经有虚拟设备 `demo-device`，点「连接」即可开始体验。

接真机？点「管理设备 → 添加新设备」，填入主机/端口/凭据。

Docker 部署：

```bash
docker build -f netconfSub/Dockerfile -t netconf-tool:latest .   # 在仓库根目录执行
docker run -d -p 3001:3001 netconf-tool:latest
```

独立可执行文件：`npm run package:win|linux|mac`。

## 更多

- 配置项与环境变量、开发模式、YANG 插件安装、API 概览与测试见下文。
- YANG 引擎（spec 格式、CLI、库 API、RPC worker 协议）见 [`../yang-xml-gen/README_zh.md`](../yang-xml-gen/README_zh.md)。

### 配置项

默认零配置。可选环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | API + UI 的 HTTP 端口 |
| `NETCONF_DATA_DIR` | `backend/data`（开发） | `devices.json` 持久化目录 |
| `SIM_DEVICE_ENABLED` | `true` | 设 `false` 关闭虚拟演示设备 |
| `SIM_DEVICE_PORT` | `1830` | 虚拟设备 SSH 端口 |
| `YANG_GEN_ENABLED` | `true` | 设 `false` 关闭 YANG 插件 |
| `YANG_GEN_PYTHON` | 自动探测 | Python 可执行文件路径 |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models` | YANG 模型根目录 |

### 开发模式（热更新）

```bash
npm run dev:backend   # 终端 1 — 后端
npm run dev:frontend  # 终端 2 — Vite HMR，访问 http://localhost:5173
```

### YANG 插件安装（可选）

```bash
python --version                 # 需要 3.10+
cd ../yang-xml-gen
pip install -e .
```

验证：`curl http://localhost:3001/api/yanggen/status` → `{"enabled":true,...}`

### API 概览

所有路由前缀 `/api`。主要端点：

| 分组 | 端点 |
|---|---|
| 连接 | `POST /connections/add`、`POST /connections/:id/connect`、`GET /connections`、心跳历史、清理 |
| 报文 | `POST /messages/send`、`GET /messages/history`、校验、格式化 |
| 通知 | `POST /notifications/subscribe`、`GET /notifications/history` |
| YANG 插件 | `/yanggen/status`、`/yanggen/modules`、`/yanggen/build`、`/yanggen/parse`、`/yanggen/import-from-device`、`/yanggen/device-models/zip` |
| 系统 | `GET /health` |

### 测试

```bash
cd backend && npm test          # 后端测试（rpc-lock、subscription-lock、simdevice）
cd frontend && npm run lint
```

`test/` 目录下的脚本（Python + Postman 集合）仅作历史参考。

## 贡献

欢迎提 Issue 和 Pull Request。非微小改动请先开 Issue 讨论方案。

## 许可证

[MIT](LICENSE) — Copyright (c) 2026 qinjh.
