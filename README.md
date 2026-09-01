# Netconf Tool

一个现代化的Netconf设备管理工具，支持多连接管理、实时心跳监控、通知订阅、消息发送和配置管理。

## ✨ 功能特性

- 📡 **多连接管理** - 同时管理多个Netconf设备连接，支持连接测试、手动重连/断开、设备凭据持久化
- 💓 **心跳监控** - 实时监控设备连接状态，自动检测连接健康，心跳历史可查
- 💬 **Netconf消息** - 发送和接收Netconf XML消息，支持历史记录；RPC 串行锁保证单连接上的请求有序执行，避免并发冲突
- 🔔 **实时通知** - 订阅和接收设备通知，通知历史可查
- ⚙️ **配置管理** - 查看 `running` / `candidate` / `startup` 数据存储配置
- 🧩 **YANG 插件** - 基于 [yang-xml-gen](../yang-xml-gen) 用 YANG 模型驱动生成 / 解析 / 校验 NETCONF XML；支持从设备 `<get-schema>` 拉取 YANG 模型并按设备隔离存放（可选，需另装 Python 依赖）
- 🌐 **中英文 i18n** - 前端界面中英文双语一键切换
- 🎨 **多主题界面** - Dark / Light / Midnight / Nord / Solarized 五套主题，响应式设计，流畅动画
- 📦 **开箱即用** - 支持打包成独立可执行文件（Windows/Linux/macOS）
- 🐳 **Docker支持** - 一键部署容器化应用
- 🪟 **Windows优化** - 专为Windows平台提供启动脚本和打包工具

## 🛠️ 技术栈

### 后端
- Node.js
- Express.js
- netconf-client
- Socket.io (实时通信)

### 前端
- React 19
- Vite
- Tailwind CSS 3
- Monaco Editor (代码编辑器)
- Socket.io-client
- i18n（自研轻量方案，中英文双语）

## 🚀 快速开始

### 前置条件

确保你的系统已安装：
- Node.js (v18+ 推荐)
- npm (v9+)

### 一键启动（推荐，本地部署）

在项目根目录执行：

```bash
npm start
```

脚本会自动完成：
1. 检查并安装前后端依赖（已安装则跳过）
2. 构建前端（`frontend/dist` 已存在则跳过，加快二次启动）
3. 同步前端构建产物到 `backend/dist`
4. 启动后端服务，**单端口**提供 API 与前端页面

启动后访问 **http://localhost:3001** 即可使用。

> 📌 想强制重新构建前端？删除 `frontend/dist` 目录后再 `npm start`，或直接执行 `npm run rebuild`。
> 📌 自定义端口？`PORT=8080 npm start`（Windows PowerShell：`$env:PORT=8080; npm start`）。

### 开发模式（热更新，可选）

需要改前端代码并实时预览时，分两个终端：

```bash
# 终端 1：起后端
npm run dev:backend

# 终端 2：起前端（Vite HMR，访问 http://localhost:5173）
npm run dev:frontend
```

### Windows 用户

也可以使用项目提供的批处理脚本：

1. 进入 `scripts` 目录
2. 双击运行 `start-windows.bat`
3. 浏览器访问 http://localhost:3001

> 💡 更多 Windows 使用详情请查看：[Windows使用指南](./docs/WINDOWS-GUIDE.md)

### 传统分步启动

```bash
# 后端
cd backend && npm install && npm start

# 前端（开发模式，http://localhost:5173）
cd frontend && npm install && npm run dev
```

## 📦 打包部署

### Windows平台打包（推荐）

Windows用户可以使用自动化脚本一键打包：

```cmd
# 进入 scripts 目录
cd scripts

# 双击运行 create-release.bat
# 或在命令行执行
create-release.bat
```

这将自动完成以下步骤：
- 检查环境和依赖
- 构建前端
- 打包成exe文件
- 组装完整的发布包
- 创建压缩包（如支持）

发布包将生成在 `release/` 目录中。

### 打包成可执行文件

#### 安装打包依赖

```bash
cd backend
npm install
```

#### 构建前端并打包

```bash
# 在项目根目录
npm run package
```

或者针对特定平台：

```bash
# Windows
npm run package:win

# Linux
npm run package:linux

# macOS
npm run package:mac
```

打包后的文件将生成在 `dist/` 目录下。

#### 使用打包后的应用

1. 进入 `dist/` 目录
2. 确保 `dist/` 文件夹下有 `dist/` 子文件夹（包含前端构建文件）
3. 运行对应的可执行文件：
   - Windows: `netconf-tool.exe`
   - Linux: `./netconf-tool`
   - macOS: `./netconf-tool`

> 💡 **Windows用户特别说明：** 建议使用 `scripts/` 目录下的 `create-release.bat` 脚本来创建完整的发布包，这样会包含启动脚本和文档，使用更方便。

### Docker部署

#### 构建Docker镜像

```bash
npm run docker:build
```

或者手动构建：

```bash
docker build -t netconf-tool .
```

#### 运行Docker容器

```bash
npm run docker:run
```

或者手动运行：

```bash
docker run -d -p 3001:3001 --name netconf-tool netconf-tool
```

#### 使用Docker Compose

```bash
docker-compose up -d
```

## 🧩 YANG 插件（可选）

Netconf Tool 内置一个可选的 **YANG 模型驱动** 插件，基于同仓库的 [`yang-xml-gen`](../yang-xml-gen) 项目，让你不用手写 NETCONF XML：

- **正向生成**：选 YANG 模型 + 根节点 → 填数据 → 自动生成 `edit-config` / `get-config` / `get` / `rpc` / 裸 XML；get-config/get 模式下模板骨架直接填入 filter 编辑器，便于裁剪选择子树
- **反向解析**：把设备返回的 `<rpc-reply>` 或配置片段解析回 JSON
- **内联校验**：发送前按 YANG 类型约束做预检，越界/类型不符会给出告警（非阻断）
- **设备模型导入**：通过 RFC 6022 `<get-schema>` 从在线设备拉取 YANG 模型，按设备 ID 隔离存放到 `models/devices/<id>/` overlay 目录，与共享标准库（IETF/IANA）共存；同名模块以最新 revision 为准
- **可搜索下拉**：模块/根节点列表支持输入子串快速筛选，适配上百个 YANG 模块的场景

插件**默认启用但懒加载**：未安装 Python 依赖时主服务照常启动，只在调用 `/api/yanggen/*` 时返回 503 + 安装提示。

### 安装

插件需要一个能跑的 Python（3.8+）和同仓的 `yang-xml-gen`：

```bash
# 1. 确保有 Python（Windows 可装官方 python.org 版本或用 py launcher）
python --version

# 2. 安装 yang-xml-gen（开发态，editable）
cd ../yang-xml-gen
pip install -e .
# 若 pip 不在 PATH：python -m pip install -e .
```

装好后回 netconfSub 正常 `npm start` 即可，无需额外配置。

### 配置项

下列环境变量可在启动前设置（都有默认值，通常不用动）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `YANG_GEN_ENABLED` | `true` | 设为 `false` 完全禁用插件 |
| `YANG_GEN_PYTHON` | 自动探测 `python` / `python3` / `py` | Python 可执行路径 |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models`（相对 backend） | YANG 模型根目录；其下 `devices/<id>/` 子目录为按设备隔离的 overlay，由「设备模型导入」自动写入 |

### 验证

启动后访问状态接口，应返回 `enabled: true` 且 `moduleCount > 0`：

```bash
curl http://localhost:3001/api/yanggen/status
# {"enabled":true,"ready":false,"python":"python","modelsDir":"...","moduleCount":102,...}
```

> `ready: false` 是正常的——worker 在首次调用 `/api/yanggen/modules` 时才会启动（懒加载）。调用一次后 `ready` 变 `true`。

前端用法：`Messages` 标签页点「从 YANG 生成」打开生成器面板；响应区/`Config` 标签页点「解析为 JSON」做反向解析。

### 常见问题

- **`/api/yanggen/*` 返回 503**：未找到 Python 或未 `pip install -e ../yang-xml-gen`。按上面「安装」步骤装好。
- **`moduleCount: 0`**：models 目录找不到。检查 `YANG_GEN_MODELS_DIR` 是否指向正确的目录，或保持默认（与 yang-xml-gen 同仓时通常不用设）。
- **首次调用较慢（几秒）**：worker 启动时要解析全部 YANG 模型，只发生一次，之后常驻复用。
- **生成器产出的 XML 带 `nc:` 前缀能直接发送吗**：能。发送管线会自动识别并剥离 NETCONF base 命名空间前缀（`<nc:rpc xmlns:nc="...">`），无需手动改写。手写的带前缀 XML 同样支持。
- **「设备模型导入」后模块没更新**：导入按设备 ID 写入 `models/devices/<id>/`，需要重启插件 worker 才会重新加载 Loader（避免运行中替换 schema 导致不一致）。重启后端或调用一次会触发懒重启。
- **模块/根节点太多找不到**：生成器面板的下拉框支持输入子串过滤，直接键入模块名关键字即可。

## 📖 使用说明

### 1. 访问应用

打开浏览器访问 `http://localhost:3001`

### 2. 管理连接

- 点击右上角的 `Manage Connections` 按钮
- 添加新的Netconf设备连接（主机、端口、用户名、密码）
- 查看连接的实时状态和心跳信息
- 绿色表示连接正常，红色表示连接断开

### 3. 发送Netconf消息

- 在 `Messages` 标签页中选择一个连接
- 编辑或输入Netconf XML消息（支持带 `nc:` 命名空间前缀的 `<rpc>`）
- 点击 `Send Message` 发送
- 查看响应和历史消息记录
- 不想手写 XML？点「从 YANG 生成」用 YANG 模型驱动生成报文（需启用 YANG 插件，见上文）
- 响应区点「解析为 JSON」可把设备返回的 `<rpc-reply>` 反向解析回结构化数据（需启用 YANG 插件）

### 4. 订阅通知

- 在 `Notifications` 标签页中选择一个连接
- 点击 `Subscribe` 创建通知订阅
- 实时接收设备推送的通知

### 5. 查看配置

- 在 `Config` 标签页中选择一个连接
- 点击 `Refresh` 获取设备配置
- 在编辑器中查看格式化的配置信息

## 🏗️ 项目结构

```
netconfSub/
├── backend/
│   ├── src/
│   │   ├── core/
│   │   │   ├── ConnectionManager.js      # 连接管理 / 心跳 / RPC 串行锁
│   │   │   ├── MessageHandler.js         # 消息处理
│   │   │   ├── NotificationManager.js    # 通知管理
│   │   │   ├── DeviceStore.js            # 设备凭据持久化（磁盘）
│   │   │   ├── xmlRpc.js                 # NETCONF XML 请求/响应序列化
│   │   │   └── errors.js                 # 连接错误分类
│   │   ├── plugins/
│   │   │   └── yanggen/
│   │   │       └── Client.js             # YANG 插件 Python worker 管理器
│   │   └── routes/
│   │       ├── connection.js             # 连接API
│   │       ├── message.js                # 消息API
│   │       ├── notification.js           # 通知API
│   │       └── yanggen.js                # YANG 插件API（含设备模型导入）
│   ├── index.js                          # 后端入口
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── Navbar.jsx                # 顶栏（设备/主题/语言切换）
│   │   │   ├── Sidebar.jsx
│   │   │   ├── ConnectionManager.jsx
│   │   │   ├── YangGeneratorModal.jsx    # YANG 生成器面板
│   │   │   ├── SearchableSelect.jsx      # 可搜索下拉组件
│   │   │   ├── HeartbeatHistoryModal.jsx # 心跳历史弹窗
│   │   │   ├── Modal.jsx / Button.jsx / Card.jsx
│   │   ├── pages/
│   │   │   ├── HomePage.jsx
│   │   │   ├── MessagePage.jsx
│   │   │   ├── NotificationPage.jsx
│   │   │   └── ConfigPage.jsx
│   │   ├── i18n/
│   │   │   └── translations.js           # 中英文文案表
│   │   ├── utils/
│   │   │   ├── yangApi.js                # YANG 插件 API 封装
│   │   │   ├── monacoThemes.js           # 5 套主题注册
│   │   │   ├── xmlFormat.js              # XML 格式化
│   │   │   └── cn.js
│   │   └── App.jsx
│   └── package.json
├── scripts/                              # Windows 启动 / 打包脚本 + 跨平台 start.js
│   ├── start.js                          # npm start 入口：一键构建并启动
│   └── sync-frontend.js                  # 同步前端产物到 backend/dist
├── test/                                 # 端到端测试（Python + Postman）
│   ├── test_*.py
│   └── notification.postman_collection.json
├── docs/                                 # 文档
├── dist/                                 # 打包输出目录
├── Dockerfile                            # Docker配置
├── docker-compose.yml                    # Docker Compose配置
├── package.json                          # 根目录配置
└── README.md
```

## 🔌 API接口

### 连接管理
- `POST /api/connections/add` - 添加设备连接凭据
- `POST /api/connections/test` - 测试连接（不保存）
- `POST /api/connections/:id/connect` - 建立连接
- `POST /api/connections/:id/disconnect` - 断开连接
- `GET /api/connections` - 获取所有连接
- `GET /api/connections/:id` - 获取连接信息
- `PUT /api/connections/:id` - 更新连接凭据
- `DELETE /api/connections/:id` - 删除连接
- `GET /api/connections/:id/status` - 获取连接状态
- `GET /api/connections/:id/status/detail` - 获取详细连接状态
- `GET /api/connections/:id/heartbeat-history` - 获取心跳历史
- `POST /api/connections/cleanup` - 清理闲置连接

### 消息处理
- `POST /api/messages/send` - 发送Netconf消息
- `GET /api/messages/history` - 获取消息历史
- `DELETE /api/messages/history` - 清理消息历史
- `POST /api/messages/validate` - 验证消息格式
- `POST /api/messages/format` - 格式化消息

### 通知管理
- `POST /api/notifications/subscribe` - 创建订阅
- `POST /api/notifications/unsubscribe` - 取消订阅
- `GET /api/notifications/history` - 获取通知历史
- `DELETE /api/notifications/history` - 清理通知历史

### YANG 插件（可选，需安装 yang-xml-gen）
- `GET /api/yanggen/status` - 插件状态（不启动 worker）
- `GET /api/yanggen/modules` - 列出可用 YANG 模块
- `GET /api/yanggen/roots?module=` - 列出模块的根节点
- `POST /api/yanggen/template` - 生成数据模板骨架
- `POST /api/yanggen/build` - 根据数据生成 NETCONF XML
- `POST /api/yanggen/parse` - 解析 XML 回 JSON（reply/fragment 两种模式）
- `POST /api/yanggen/validate` - YANG 类型约束校验
- `POST /api/yanggen/import-from-device` - 通过 `<get-schema>` 从在线设备拉取 YANG 模型到 `devices/<id>/` overlay
- `POST /api/yanggen/import-with-config` - 用已有 YANG 配置文本导入模型

### 系统
- `GET /health` - 健康检查

## 💓 心跳机制

- 默认心跳间隔：30秒
- 通过发送简单的Netconf请求检测连接健康
- 实时更新连接状态（通过Socket.io广播）
- 心跳历史可在「心跳历史」弹窗中查看时间线，定位断连时刻
- **RPC 串行锁**：同一连接上的请求排队执行，避免并发 RPC 互相错乱回包；锁粒度为单连接，不同连接互不阻塞

## 🎨 界面预览

- **五套主题** - Dark / Light / Midnight / Nord / Solarized，运行时一键切换
- **中英文双语** - 顶部语言切换，协议术语保留英文
- **响应式布局** - 适配各种屏幕尺寸
- **流畅动画** - 平滑的过渡和交互反馈
- **实时更新** - WebSocket实时推送状态变化

## 📝 开发说明

### 前端开发

```bash
cd frontend
npm run dev
```

### 构建前端

```bash
cd frontend
npm run build
```

### 代码规范

```bash
cd frontend
npm run lint
```

## ⚠️ 注意事项

- 确保目标设备已启用Netconf服务
- 确保网络连接通畅且防火墙允许相应端口
- 妥善保管设备凭据，避免泄露
- 生产环境建议修改默认端口和添加身份验证
- 心跳间隔可根据网络状况调整

## 🤝 贡献

欢迎提交Issue和Pull Request！

## 📄 许可证

MIT License
