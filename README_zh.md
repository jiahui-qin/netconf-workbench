# Netconf Tool

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-green.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](README_zh.md#docker-部署)
[![Python](https://img.shields.io/badge/python-可选(YANG插件)-3776ab.svg)](README_zh.md#yang-插件可选)

一个现代化的 Web 端 NETCONF 设备管理工具。支持多连接管理、实时心跳监控、通知订阅、报文收发与历史、配置查看，并通过兄弟项目 [`yang-xml-gen`](../yang-xml-gen) 用 YANG 模型驱动生成/解析/校验 NETCONF XML。

> English documentation: [README.md](README.md)

---

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [快速开始](#快速开始)
- [配置项](#配置项)
- [YANG 插件（可选）](#yang-插件可选)
- [Docker 部署](#docker-部署)
- [打包为可执行文件](#打包为可执行文件)
- [API 接口](#api-接口)
- [项目结构](#项目结构)
- [测试](#测试)
- [路线图](#路线图)
- [贡献](#贡献)
- [许可证](#许可证)

## 功能特性

- 📡 **多连接管理** — 同时管理多台 NETCONF 设备；支持连接测试、重连/断开、凭据持久化（明文 JSON 落盘）
- 💓 **心跳监控** — 周期性健康探测，心跳历史时间线可查；状态经 Socket.io 实时广播
- 💬 **NETCONF 报文** — 收发 XML RPC，完整历史可查；单连接 **RPC 串行锁** 避免并发 RPC 在共享 SSH 通道上回包错乱
- 🔔 **实时通知** — 订阅设备通知（`create-subscription`），通知历史可查
- ⚙️ **配置管理** — 读取 `running` / `candidate` / `startup` 数据存储，支持 subtree filter
- 🧩 **YANG 插件** — 基于兄弟项目 [`yang-xml-gen`](../yang-xml-gen) 用 YANG 模型生成/解析/校验 NETCONF XML；通过 RFC 6022 `<get-schema>` 拉取设备模型；专门的「YANG 模型」页面支持查看文件内容并打包下载 ZIP
- 🌐 **中英文 i18n** — 运行时一键切换
- 🎨 **5 套主题** — Dark / Light / Midnight / Nord / Solarized
- 📦 **单端口部署** — 后端同时提供 API 与前端页面；支持 Docker 镜像或 pkg 打包的独立可执行文件（Windows/Linux/macOS）

## 技术栈

**后端** — Node.js 18+、Express 5、Socket.io、[`netconf-client`](https://www.npmjs.com/package/netconf-client)、可选 Python 3.10+ YANG worker

**前端** — React 19、Vite、Tailwind CSS 3、Monaco Editor、Socket.io-client、自研轻量 i18n

## 快速开始

### 前置条件

- Node.js v18+（推荐 v20+）
- npm v9+
- （可选）Python 3.10+，用于 YANG 插件

### 一键启动（本地）

在项目根目录执行：

```bash
npm start
```

脚本会自动安装依赖、构建前端、同步产物到 `backend/dist` 并启动后端，**单端口**提供 API 与前端页面。

启动后访问 **http://localhost:3001**。

> 强制重新构建前端：删除 `frontend/dist` 后再 `npm start`，或执行 `npm run rebuild`。
> 自定义端口：`PORT=8080 npm start`（PowerShell：`$env:PORT=8080; npm start`）。

### 开发模式（热更新）

两个终端：

```bash
npm run dev:backend   # 终端 1 — 后端
npm run dev:frontend  # 终端 2 — Vite HMR，访问 http://localhost:5173
```

### Windows 脚本

`scripts/start-windows.bat` 与 `scripts/create-release.bat` 提供一键启动/打包。详见 [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md)。

## 配置项

零配置即可运行。以下环境变量均为可选：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3001` | HTTP 端口（API + UI） |
| `NETCONF_DATA_DIR` | `backend/data`（开发） | `devices.json` 落盘目录。Docker/pkg 部署时指向宿主机挂载卷。 |
| `YANG_GEN_ENABLED` | `true` | 设为 `false` 完全禁用 YANG 插件 |
| `YANG_GEN_PYTHON` | 自动探测 | Python 可执行路径（`python`/`python3`/`py`） |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models`（相对 backend） | YANG 模型根目录；`devices/<id>/` 子目录为按设备隔离的 overlay |

## YANG 插件（可选）

基于兄弟项目 [`yang-xml-gen`](../yang-xml-gen) 的可选插件，**懒加载**：未装 Python 时主服务照常启动，调用 `/api/yanggen/*` 时返回 503 + 安装提示。

- **正向生成** — 选 YANG 模块 + 根节点 → 填数据 → 生成 `edit-config`/`get-config`/`get`/`rpc`/裸 XML；get-config/get 模式下模板骨架直接填入 filter 编辑器
- **反向解析** — 把 `<rpc-reply>` 或配置片段解析回 JSON
- **内联校验** — 发送前按 YANG 类型约束预检，违例以非阻断告警呈现（设备仍是最终权威）
- **设备模型导入** — 通过 RFC 6022 `<get-schema>` 从在线设备拉取 YANG 模型，按设备 ID 存入 `models/devices/<id>/` overlay
- **查看与下载** — 「YANG 模型」页面列出设备模型文件，Monaco 预览文件内容，支持单文件下载与打包 ZIP 下载
- **可搜索下拉** — 模块/根节点列表支持输入子串过滤

### 安装

```bash
python --version                 # 需 3.10+
cd ../yang-xml-gen
pip install -e .                 # editable 安装
```

然后正常 `npm start` 即可，无需额外配置。

### 验证

```bash
curl http://localhost:3001/api/yanggen/status
# {"enabled":true,"ready":false,"moduleCount":102,...}
```

`ready: false` 正常 — worker 首次调用 `/api/yanggen/modules` 时才启动。

### 常见问题

- **`/api/yanggen/*` 返回 503** — 未装 Python 或 `yang-xml-gen`。按上面步骤安装。
- **`moduleCount: 0`** — models 目录找不到。检查 `YANG_GEN_MODELS_DIR`。
- **首次调用较慢（秒级）** — worker 启动时解析全部 YANG 模型，只发生一次，之后常驻毫秒级。
- **生成的 XML 带 `nc:` 前缀能直接发送吗** — 能。发送管线自动剥离 NETCONF base 命名空间前缀。
- **「从设备拉取」后模块没更新** — 导入文件写入 `models/devices/<id>/`，需重启 worker 重读磁盘。重启后端或调用任意 yanggen 端点触发懒重启。

## Docker 部署

### 构建

构建上下文是**仓库根**（Dockerfile 要 `COPY yang-xml-gen`）：

```bash
# 在仓库根目录
docker build -f netconfSub/Dockerfile -t netconf-tool:latest .
```

### 运行

```bash
docker run -d -p 3001:3001 --name netconf-tool netconf-tool:latest
```

或用 Docker Compose：

```bash
docker-compose up -d
```

镜像以非 root 用户运行，暴露 `3001`，含 `/health` 健康检查。Python 与 `yang-xml-gen` 已内建，YANG 插件开箱即用（如挂载自定义模型目录，设 `YANG_GEN_MODELS_DIR`）。

## 打包为可执行文件

用内置 `pkg` 脚本（无需 Docker）：

```bash
npm run package:win     # → dist/netconf-tool-win-x64.exe
npm run package:linux   # → dist/netconf-tool-linux-x64
npm run package:mac     # → dist/netconf-tool-macos-x64
npm run package:all     # → 三份全部
```

每个脚本先构建前端再用 `pkg` 打包后端，产物在 `dist/`。如需更完整的 Windows 发布包（含启动脚本与文档），运行 `scripts/create-release.bat`。

## API 接口

所有路由前缀 `/api`。

### 连接管理

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/connections/add` | 添加设备凭据 |
| POST | `/connections/test` | 测试连接（不保存） |
| POST | `/connections/:id/connect` | 建立连接 |
| POST | `/connections/:id/disconnect` | 断开连接 |
| GET | `/connections` | 列出所有连接（已脱敏） |
| GET | `/connections/:id` | 连接详情 |
| PUT | `/connections/:id` | 更新凭据 |
| DELETE | `/connections/:id` | 删除连接 |
| GET | `/connections/:id/status` | 连接状态 |
| GET | `/connections/:id/status/detail` | 详细状态 |
| GET | `/connections/:id/heartbeat-history` | 心跳历史 |
| POST | `/connections/cleanup` | 清理闲置连接 |

### 消息处理

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/messages/send` | 发送 NETCONF RPC |
| GET | `/messages/history` | 消息历史 |
| DELETE | `/messages/history` | 清空消息历史 |
| POST | `/messages/validate` | 校验 XML 格式 |
| POST | `/messages/format` | 格式化 XML |

### 通知管理

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/notifications/subscribe` | 创建订阅 |
| POST | `/notifications/unsubscribe` | 取消订阅 |
| GET | `/notifications/history` | 通知历史 |
| DELETE | `/notifications/history` | 清空通知历史 |

### YANG 插件（`/yanggen`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/yanggen/status` | 插件状态（不启动 worker） |
| GET | `/yanggen/modules` | 列出已加载 YANG 模块 |
| GET | `/yanggen/roots?module=` | 列出模块根节点 |
| POST | `/yanggen/template` | 生成数据骨架 |
| POST | `/yanggen/build` | 根据数据生成 NETCONF XML |
| POST | `/yanggen/parse` | 解析 XML → JSON（reply/fragment） |
| POST | `/yanggen/validate` | YANG 类型约束校验 |
| POST | `/yanggen/import-from-device` | 通过 `<get-schema>` 拉取设备模型 |
| POST | `/yanggen/import-with-config` | 用临时凭据拉取模型 |
| GET | `/yanggen/device-models` | 列出设备 YANG 模型文件 |
| GET | `/yanggen/device-models/file` | 读取单个 YANG 文件文本 |
| GET | `/yanggen/device-models/zip` | 打包下载设备模型 ZIP |

### 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |

## 项目结构

```
netconfSub/
├── backend/
│   ├── src/
│   │   ├── core/
│   │   │   ├── ConnectionManager.js      # 连接管理 / 心跳 / RPC 串行锁
│   │   │   ├── MessageHandler.js         # 消息处理
│   │   │   ├── NotificationManager.js    # 通知订阅
│   │   │   ├── DeviceStore.js            # 凭据加密持久化
│   │   │   ├── xmlRpc.js                 # NETCONF XML 序列化
│   │   │   └── errors.js                 # 连接错误分类
│   │   ├── plugins/yanggen/
│   │   │   └── Client.js                 # YANG 插件 Python worker 管理器
│   │   └── routes/
│   │       ├── connection.js
│   │       ├── message.js
│   │       ├── notification.js
│   │       └── yanggen.js                # YANG API（含设备模型导入/查看/zip）
│   └── index.js                          # 后端入口
├── frontend/
│   └── src/
│       ├── components/                   # Navbar, Sidebar, ConnectionManager,
│       │                                # YangGeneratorModal, SearchableSelect, ...
│       ├── pages/                        # Home, Messages, Notifications, Config, YangModels
│       ├── i18n/translations.js          # 中英文文案
│       └── utils/                        # yangApi, monacoThemes, xmlFormat, ...
├── scripts/                              # start.js, sync-frontend.js, Windows .bat
├── test/                                 # e2e 测试（Python + Postman）+ 截图
├── docs/                                 # WINDOWS-GUIDE, GITHUB-ACTIONS, ...
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## 测试

端到端测试在 [`test/`](test/)（Python + Postman）：

```bash
cd test
python -m pytest
```

通知流程的 Postman 集合在 `test/notification.postman_collection.json`。

前端 lint：

```bash
cd frontend && npm run lint
```

## 路线图

- **候选配置事务工作流** — 一等公民 UI 支持 `<lock>`/`<commit>`/`<discard-changes>`/`<validate>`，带单连接事务状态机
- **`must`/`when`/`mandatory` 校验** — YANG 插件目前只校验单叶类型约束
- **可观测性** — 导出消息/通知/心跳历史为 JSON/CSV；心跳失败率告警阈值
- **前端单测**（Vitest）覆盖关键组件
- **多设备批量操作** — 向多台设备下发同一份 edit-config，diff get-config 结果

## 贡献

欢迎提交 Issue 和 Pull Request。较大改动请先开 Issue 讨论方案。

1. Fork 仓库并创建功能分支
2. 本地开发用 `npm run dev:frontend` + `npm run dev:backend`
3. 确保 `cd frontend && npm run lint` 通过
4. 提交 PR 说明改动与动机

## 许可证

[MIT](LICENSE) — Copyright (c) 2026 qinjh.
