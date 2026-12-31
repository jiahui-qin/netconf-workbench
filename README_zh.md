# NETCONF 工作台

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-339933.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Python](https://img.shields.io/badge/python-3.10%2B%20optional-3776ab.svg)](#yang-插件可选)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](#docker-镜像)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/jiahui-qin/netconf-workbench/pulls)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb.svg)](https://jiahui-qin.github.io/netconf-workbench/)

一个现代化的浏览器端 **NETCONF 工作台**，面向 NETCONF 初学者和调试真实设备的工程师。支持通过 SSH 连接 NETCONF 设备、发送原始 `<rpc>` 请求、格式化查看回包、订阅通知、查看数据存储，以及基于 YANG 模型生成或解析 XML。

没有硬件？没问题。工具内置了一台真正的 NETCONF 设备——进程内的 SSH 服务（RFC 6241/6242），监听 `127.0.0.1:1830`，账号 `demo`/`demo`——安装启动后即可体验包括 `edit-config` 和实时通知在内的全部功能。

> **在线静态演示：** <https://jiahui-qin.github.io/netconf-workbench/> —— 纯浏览器内模拟演示，不依赖后端、不连接真实设备、不包含 YANG 引擎。
>
> English documentation: [README.md](README.md) · YANG 引擎在独立仓库 [`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen)

## 目录

- [快速开始](#快速开始)
- [第一个五分钟](#第一个五分钟)
- [主要功能](#主要功能)
- [使用截图](#使用截图)
- [开发](#开发)
- [配置项](#配置项)
- [YANG 插件可选](#yang-插件可选)
- [Docker 镜像](#docker-镜像)
- [独立可执行文件](#独立可执行文件)
- [架构](#架构)
- [API 概览](#api-概览)
- [测试](#测试)
- [常见问题排查](#常见问题排查)
- [设计边界](#设计边界)
- [贡献](#贡献)
- [相关项目](#相关项目)
- [许可证](#许可证)

## 快速开始

### 前置条件

- **Node.js 18+**（推荐 20 LTS）与 npm 9+
- **Python 3.10+**——可选，仅 YANG 插件需要
- **Docker**——可选，仅容器镜像部署需要

### 核心模式

设备管理、RPC 控制台、通知订阅、配置查看和内置虚拟设备等核心功能只需要本仓库：

```bash
git clone https://github.com/jiahui-qin/netconf-workbench.git
cd netconf-workbench
npm start
```

`npm start` 会运行 `scripts/start.js`，自动完成：

1. 根据 `package.json` / lockfile 时间戳安装缺失或过期的 `backend/`、`frontend/` 依赖；
2. 当 `frontend/dist` 不存在或落后于源码时重新构建前端；
3. 把 `frontend/dist` 同步到 `backend/dist`；
4. 启动单端口服务。

打开 **http://localhost:3001**——侧边栏里已经有一台虚拟设备 `demo-device`，点「连接」即可开始体验。


### 完整模式

可选的 YANG 插件位于独立仓库。把两个仓库放在同一父目录下，默认路径才能互相对应：

```text
workspace/
├── netconf-workbench/      # 本仓库
└── yang-xml-gen/    # YANG 引擎
```

```bash
cd workspace
git clone https://github.com/jiahui-qin/yang-xml-gen.git
python -m pip install -e yang-xml-gen

cd netconf-workbench
npm start
```

另开终端验证插件状态（Python worker 首次调用时懒启动）：

```bash
curl http://localhost:3001/api/yanggen/status
# {"enabled":true,"ready":false,...}
```

### 第一个五分钟

1. 启动应用并打开 **http://localhost:3001**。
2. 在侧边栏连接带 **演示** 徽标的设备 `demo-device`（`127.0.0.1:1830`）。
3. 打开 **报文** 页面，点一个内置模板——例如 **修改配置示例 (demo-device)**——再点 **发送报文**。回包会以格式化 XML 展示；`<rpc-error>` 会附带通俗解释，并且**不会断开连接**。
4. 打开 **通知** 页面，订阅 `NETCONF` 流：约 1 秒后收到首条 `link-event`，之后每 30 秒一条。
5. 打开 **配置** 页面读取 `running` / `startup`；安装 YANG 插件后，可在 **YANG 模型** 页面从虚拟设备拉取 `demo-device` 模型。

接真机时，点击 **管理设备 → 添加新设备**，填入主机、端口和凭据即可。

## 主要功能

- **设备管理** — 添加多台 NETCONF-over-SSH 设备、测试连接、连接/断开、持久化凭据，通过 Socket.io 实时推送连接状态。
- **内置虚拟演示设备** — 进程内 SSH + NETCONF 服务端（RFC 6241/6242 分帧、hello/能力交换、`get`、`get-config`、`edit-config`、`copy-config`、`delete-config`、`lock`/`unlock`、`validate`、`get-schema`、`create-subscription`）。订阅后约 1 秒推送首条通知，之后每 30 秒一条 link-event。界面显示演示徽标，禁止编辑/删除，且不写入持久化设备列表；可用 `SIM_DEVICE_ENABLED=false` 关闭。
- **RPC 控制台** — Monaco 编辑器、5 个一键模板（获取运行配置、获取全部数据、修改配置示例、拉取演示模型、保存到 startup）、格式化/压缩 XML、复制/下载、一键解析为 JSON、按设备保留报文历史，以及通俗的 `<rpc-error>` 错误解释。设备返回的 `<rpc-error>` 作为正常 `rpc-reply` 返回，会话保持存活；单连接 RPC 串行锁避免共享 SSH 通道上的并发回包串扰。
- **心跳监控** — 每台设备周期性健康探测，可查看心跳历史时间线，状态实时广播。
- **通知订阅** — `create-subscription`、实时通知流、可搜索历史和多选类型筛选（`eventTime` 与通知类型在前端解析展示）。
- **配置查看** — 读取 `running` / `candidate` / `startup` 数据存储，支持 subtree filter，结果可一键解析为 JSON。
- **YANG 插件（可选）** — 基于 YANG 模型生成 `edit-config` / `get-config` / `get` / `rpc` / 裸 XML，反向解析回包，按 YANG 叶子类型约束校验取值，并通过 RFC 6022 `<get-schema>` 从设备拉取模型，在线预览或打包下载 ZIP。由懒启动的 Python worker 驱动。
- **演示用 YANG 模型** — 虚拟设备内置一个小而完整的 `demo-device` 模块（设备信息、接口、系统），字段少、命名直白、可随意修改，适合上手。
- **克制的本地小工具** — 单端口部署、中英文运行时切换、单一清爽亮色主题，支持 Docker 镜像或独立可执行文件（Windows / Linux / macOS）。

## 使用截图

以下截图全部基于**内置虚拟设备**拍摄——无需任何硬件即可复现 README 里的每个界面。

| 首页 — 设备、统计、快捷入口 | 报文控制台 — 实时请求/响应 |
|---|---|
| ![首页](test/screenshots/readme_01_dashboard.png) | ![报文](test/screenshots/readme_02_messages.png) |

| 通知 — 订阅与实时历史 | 配置 — running 数据存储查看 |
|---|---|
| ![通知](test/screenshots/readme_03_notifications.png) | ![配置](test/screenshots/readme_04_config.png) |

| YANG 模型 — 从设备拉取，ZIP 下载 | 设备管理 — 添加/编辑并导入 YANG |
|---|---|
| ![YANG 模型](test/screenshots/readme_05_yang_models.png) | ![设备管理](test/screenshots/readme_06_device_manager.png) |

## 开发

```bash
# 终端 1 — 后端，监听 :3001
npm run dev:backend

# 终端 2 — Vite 热更新，访问 http://localhost:5173
npm run dev:frontend
```

打开 **http://localhost:5173**。Vite 已把 `/api` 和 `/socket.io` 代理到 `http://localhost:3001`（见 `frontend/vite.config.js`）。首次使用开发模式前，请先运行一次 `npm start` 安装依赖（或分别进入 `backend/`、`frontend/` 执行 `npm install`）。

### 常用命令

| 命令 | 作用 |
|---|---|
| `npm start` | 安装/刷新依赖，必要时重建前端，启动 `:3001` 服务 |
| `npm run rebuild` | 强制重建前端并同步到 `backend/dist` |
| `npm run dev:backend` | 只启动后端（`node index.js`，`:3001`） |
| `npm run dev:frontend` | 启动 Vite 开发服务器（`:5173`，热更新） |
| `npm test` | 后端测试套件：rpc-lock、subscription-lock、simdevice |
| `npm run build` | 构建生产前端并复制到 `backend/dist` |
| `npm run package:win` | 打包 Windows 可执行文件到 `dist/` |
| `npm run package:linux` / `package:mac` | 打包 Linux / macOS 可执行文件到 `dist/` |

### 项目结构

```text
netconf-workbench/
├── backend/
│   ├── index.js                 # Express + Socket.io 入口（单端口）
│   ├── src/
│   │   ├── core/                # ConnectionManager、MessageHandler、NotificationManager、DeviceStore 等
│   │   ├── routes/              # REST 路由：connections / messages / notifications / yanggen
│   │   └── plugins/
│   │       ├── simdevice/       # 内置虚拟 NETCONF 设备（SSH 服务端、datastore、YANG 模型）
│   │       └── yanggen/         # Python worker 桥（stdio 上的 JSON-RPC）
│   └── test/                    # 纯 Node 集成测试（rpc-lock、subscription-lock、simdevice）
├── frontend/
│   ├── src/
│   │   ├── pages/               # 首页、报文、通知、配置、YANG 模型
│   │   ├── components/          # Sidebar、ConnectionManager、YangGeneratorModal 等
│   │   ├── i18n/translations.js # 中英文文案
│   │   └── utils/               # yangApi、xmlFormat、Monaco 主题等
│   └── vite.config.js           # 开发服务器 + /api、/socket.io 代理
├── scripts/                     # start.js、sync-frontend.js、Windows 辅助脚本
├── docs/                        # Windows 指南、GitHub Actions 说明
├── .github/workflows/           # CI：后端测试、Docker/可执行文件构建、发版
├── test/                        # 历史 Python/Postman 脚本（仅作参考）
├── Dockerfile / docker-compose.yml
└── package.json                 # 根目录脚本
```

## 配置项

默认零配置。可在 shell 中设置环境变量，或把仅后端使用的变量写入 `backend/.env`（后端启动时由 dotenv 加载）。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | API + UI 的 HTTP 端口 |
| `NETCONF_DATA_DIR` | `backend/data`（开发） | `devices.json` 持久化目录 |
| `SIM_DEVICE_ENABLED` | `true` | 设 `false` 关闭内置虚拟设备 |
| `SIM_DEVICE_PORT` | `1830` | 虚拟设备 SSH 端口 |
| `SIM_DEVICE_NOTIF_INTERVAL_MS` | `30000` | 周期通知间隔（毫秒） |
| `SIM_DEVICE_FIRST_NOTIF_DELAY_MS` | `1000` | 订阅后首条通知的延迟（毫秒） |
| `YANG_GEN_ENABLED` | `true` | 设 `false` 关闭 YANG 插件 |
| `YANG_GEN_PYTHON` | 自动探测 | YANG worker 使用的 Python 可执行文件 |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models` | YANG 模型根目录（相对 `netconf-workbench/`） |

```bash
# bash
PORT=8080 npm start

# PowerShell
$env:PORT=8080; npm start
```

## YANG 插件可选

仓库：[`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen)（需要 Python 3.10+）。

```bash
python --version                    # 需要 3.10+
python -m pip install -e ../yang-xml-gen   # 在 netconf-workbench/ 下执行，两个仓库并列放置
```

验证：`curl http://localhost:3001/api/yanggen/status` → `{"enabled":true,...}`。安装引擎或导入新模型后请重启后端。

它提供的能力：

- **正向生成** — 选择 YANG 模块 + 根节点 → 填数据 → 生成 `edit-config` / `get-config` / `get` / `rpc` / 裸 XML。
- **反向解析** — 把 `<rpc-reply>` 或配置片段解析回 JSON。
- **内联校验** — 发送前按 YANG 叶子类型约束预检（以非阻断告警呈现；设备仍是最终权威）。
- **设备模型** — 通过 RFC 6022 `<get-schema>` 从在线设备拉取模型，按设备存入 `yang-xml-gen/models/devices/<device-id>/` overlay，支持在线预览和打包下载 ZIP。

插件可选且懒启动：没有 Python / `yang-xml-gen` 时其余功能照常工作，`/api/yanggen/*` 会返回 503 并附安装提示。引擎内部细节（spec 格式、CLI、库 API、RPC worker 协议）见 [`yang-xml-gen` README](https://github.com/jiahui-qin/yang-xml-gen/blob/main/README_zh.md)。

## Docker 镜像

本仓库的 `Dockerfile` 构建**完整镜像**（Node 后端 + 前端 + Python + `yang-xml-gen`），因此要求以包含两个仓库的父目录作为构建上下文（`workspace/` 下同时有 `netconf-workbench/` 与 `yang-xml-gen/`）：

```bash
cd workspace
docker build -f netconf-workbench/Dockerfile -t netconf-workbench:latest .
docker run -d --name netconf-workbench -p 3001:3001 netconf-workbench:latest
```

可选持久化：

```bash
docker run -d --name netconf-workbench -p 3001:3001 \
  -v "$PWD/netconf-data:/app/data" \
  -v "$PWD/yang-models-devices:/yang-xml-gen/models/devices" \
  netconf-workbench:latest
```

说明：

- `Dockerfile` 默认使用公共 `node:20-alpine` 基础镜像；如需走镜像源，可传 `--build-arg NODE_IMAGE=<mirror>/library/node:20-alpine`。
- `docker-compose.yml` 默认使用本地构建的 `netconf-workbench:latest` 镜像（也可改 `image:` 指向镜像仓库），首次使用前请先执行上面的 `docker build`。

## 独立可执行文件

```bash
npm run package:win     # → dist/netconf-workbench-win-x64.exe
npm run package:linux   # → dist/netconf-workbench-linux-x64
npm run package:mac     # → dist/netconf-workbench-macos-x64
```

使用 `pkg` 打包，首次构建会下载对应平台的 Node 基础二进制。可执行文件内置前端和虚拟设备的演示 YANG 模型；YANG 插件仍需要 Python 3.10+ 以及可执行文件旁的 `yang-xml-gen/models` 目录（或直接使用 Docker 镜像获得完整环境）。Windows 下的启动脚本和打包步骤见 [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md)。

## 架构

```text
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

- **单端口** — 后端同时提供 REST/Socket.io API 和构建后的前端，整个应用是一个进程、一个 Docker 容器或一个可执行文件。
- **虚拟设备就是一台普通设备** — `simdevice` 内嵌暴露真实 `netconf` 子系统的 SSH 服务，`ConnectionManager` 对待它与物理设备完全一样；它禁止编辑/删除，也不写入 `devices.json`。
- **YANG 插件可选且懒加载** — 常驻 Python worker 让生成/解析保持快速；没有 Python 时其余功能照常可用，`/api/yanggen/*` 返回 503 并附安装提示。
- **协议错误不等于连接断开** — 设备返回的 `<rpc-error>` 作为 `rpc-reply` 结果返回，不会销毁 SSH 会话。

## API 概览

所有路由前缀为 `/api`。

| 分组 | 端点 |
|---|---|
| 连接 | `POST /connections/add`、`POST /connections/test`、`POST /connections/:id/connect`、`POST /connections/:id/disconnect`、`GET /connections`、`GET /connections/:id`、`PUT /connections/:id`、`DELETE /connections/:id`、`GET /connections/:id/heartbeat-history`、`POST /connections/cleanup` |
| 报文 | `POST /messages/send`、`GET /messages/history`、`DELETE /messages/history`、`POST /messages/validate`、`POST /messages/format` |
| 通知 | `POST /notifications/subscribe`、`POST /notifications/unsubscribe`、`GET /notifications/subscriptions`、`GET /notifications/history`、`DELETE /notifications/history` |
| YANG 插件 | `GET /yanggen/status`、`GET /yanggen/modules`、`GET /yanggen/roots`、`POST /yanggen/template`、`POST /yanggen/build`、`POST /yanggen/parse`、`POST /yanggen/validate`、`POST /yanggen/import-from-device`、`POST /yanggen/import-with-config`、`GET /yanggen/device-models`、`GET /yanggen/device-models/file`、`GET /yanggen/device-models/search`、`GET /yanggen/device-models/zip`、`GET /yanggen/device-models/schema-tree` |
| 系统 | `GET /health` |

```bash
curl http://localhost:3001/health
curl http://localhost:3001/api/connections

# 向已连接的演示设备发送一个 RPC
curl -X POST http://localhost:3001/api/messages/send \
  -H "Content-Type: application/json" \
  -d '{"connectionId":"demo-device","message":"<rpc><get/></rpc>"}'
```

## 测试

```bash
npm test          # 在仓库根目录执行：rpc-lock + subscription-lock + simdevice
npm run build     # 验证前端生产构建 + 同步
```

- 后端测试是纯 Node 脚本（不依赖测试框架）：RPC 串行锁、订阅锁，以及 `simdevice` 集成测试（hello、get/get-config、subtree filter、edit-config、copy/delete-config、lock/unlock、get-schema、订阅与通知送达、虚拟设备保护、rpc-error 连接保持）。
- 如果 `18300` 端口被占用，可换测试端口：`SIM_TEST_PORT=18310 npm test`（PowerShell：`$env:SIM_TEST_PORT='18310'; npm test`）。
- `cd frontend && npm run lint` 目前仍会报告未改动文件中的历史遗留问题；lint 尚未作为 CI 门禁，提交 PR 时请勿引入新的告警。
- `test/` 目录下的 Python + Postman 脚本为历史参考，不再作为主测试入口。

## 常见问题排查

- **侧边栏没有 `demo-device`** — 可能是 `1830` 端口被占用，或设置了 `SIM_DEVICE_ENABLED=false`。查看启动日志是否出现 `[simdevice] virtual NETCONF device listening ...`；必要时用 `SIM_DEVICE_PORT` 换一个空闲端口。
- **`/api/yanggen/*` 返回 503** — 未安装 Python 3.10+ 或 `yang-xml-gen`，或未执行 `pip install -e`。执行 `python -m pip install -e ../yang-xml-gen`，必要时设置 `YANG_GEN_PYTHON` / `YANG_GEN_MODELS_DIR`，然后重启后端。
- **拉取新代码后前端像旧版本** — 执行 `npm run rebuild`（或删除 `frontend/dist` 后重新 `npm start`）。当 `package.json`/lockfile 变化时，`npm start` 也会自动重装前后端依赖。
- **演示设备不能编辑或删除** — 刻意设计：它是内置教学设备，界面隐藏编辑/删除按钮，后端也会拒绝。
- **重启后演示设备配置恢复初始值** — 虚拟设备的 `running`/`startup` 只保存在内存中；需要持久配置请连接真实设备。
- **发错 RPC 后收到 `<rpc-error>` 而不是弹窗报错** — 这是真实的 NETCONF 协议回复：界面会展示 XML 和通俗解释，连接保持存活。
- **设备凭据存在哪里？** — 明文 JSON：`NETCONF_DATA_DIR/devices.json`（开发环境为 `backend/data/devices.json`）。工具没有鉴权，请仅在本机或可信内网使用，并控制该文件的访问权限。
- **Windows 命令行提示** — 见 [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md)。

## 设计边界

这是一个刻意保持简单的**本地小工具**，不是编排平台：

- 单用户使用，无账号/RBAC/数据库；唯一持久化状态是 `devices.json`（以及可选的 YANG 模型缓存）。
- 报文、通知、心跳历史均在内存中并限制条数。
- 每台设备一条 NETCONF 会话；同一连接上的 RPC 串行发送。
- 虚拟设备用于学习和调试，不是生产级模拟器。
- YANG 校验覆盖叶子类型约束，而非 RFC 7950 的全部约束。
- 不做批量操作、定时任务、告警平台或多租户部署。

## 贡献

欢迎提 Issue 和 Pull Request。非微小改动请先开 Issue 讨论方案。PR 保持小而聚焦；涉及用户可见行为或文案时同步更新 `README.md`、`README_zh.md` 与 `translations.js`；提交前运行 `npm test` 和 `npm run build`。

## 相关项目

- [`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen) — 可选插件使用的 YANG 加载 / XML 构建 / 解析 / 校验引擎。
- [`docs/GITHUB-ACTIONS.md`](docs/GITHUB-ACTIONS.md) — CI 与发布流水线说明。
- [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md) — Windows 快速开始、开发与打包指南。

## 许可证

[MIT](LICENSE) — Copyright (c) 2026 qinjh。
