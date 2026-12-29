# Netconf Tool

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-green.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](#docker-deployment)

A modern, web-based NETCONF device management tool. Connect to real devices over
SSH, or try everything instantly with the **built-in virtual demo device** — no
hardware needed.

> 中文文档见 [README_zh.md](README_zh.md) · The YANG engine lives in the sibling
> project [`yang-xml-gen`](../yang-xml-gen).

---

## Key features

**Device management** — add multiple NETCONF devices (host / port / credentials),
test connections, connect/disconnect, with persisted credentials and real-time
status via Socket.io.

**Virtual demo device** — a built-in NETCONF device (SSH on `127.0.0.1:1830`,
login `demo`/`demo`) starts automatically with the server. It speaks the real
protocol — hello/capabilities, get/get-config/edit-config, notifications (first
event about 1s after subscribing, then every 30s), `<get-schema>` YANG
download — so you can explore every feature without a physical device.

**RPC console** — compose and send raw NETCONF XML with a Monaco editor, view
formatted replies, keep full per-device message history, and parse replies to
JSON with one click. Built-in common-RPC templates and plain-language `<rpc-error>`
hints make it friendly for NETCONF beginners. A per-connection RPC serial lock
prevents concurrent-RPC reply corruption on the shared SSH channel.

**Heartbeat monitoring** — periodic health probes per device with a viewable
heartbeat history; connection status is broadcast in real time.

**Notifications** — subscribe with `create-subscription`, receive live
notifications, and browse a searchable history with type filters (type badges
and `eventTime` parsed client-side).

**Config inspector** — read `running` / `candidate` / `startup` datastores with
optional subtree filters, plus one-click *Parse to JSON*.

**YANG plugin** — powered by [`yang-xml-gen`](../yang-xml-gen): generate
`edit-config` / `get-config` / `rpc` XML from YANG models, parse replies back,
validate values against YANG type constraints, and fetch a device's own models
via RFC 6022 `<get-schema>` — view them in-app or download as a ZIP.

**Built-in demo YANG model** — the virtual device ships a small
`demo-device` YANG module (device info, interfaces, system) designed for
onboarding: small, self-explanatory, safe to edit.

Also: 🌐 English/中文 UI switchable at runtime · 🎨 5 themes · 📦 single-port
deploy as Docker image or standalone binary (Windows / Linux / macOS).

## Screenshots

All shots below were taken against the **built-in virtual device** — you can
reproduce every screen in this README with zero hardware.

| Dashboard — devices, stats, quick actions | RPC console — live request/response |
|---|---|
| ![Dashboard](test/screenshots/readme_01_dashboard.png) | ![Messages](test/screenshots/readme_02_messages.png) |

| Notifications — subscription & live history | Config — running datastore inspector |
|---|---|
| ![Notifications](test/screenshots/readme_03_notifications.png) | ![Config](test/screenshots/readme_04_config.png) |

| YANG Models — fetched from the device, ZIP download | Manage Devices — add/edit & import YANG |
|---|---|
| ![YANG Models](test/screenshots/readme_05_yang_models.png) | ![Device Manager](test/screenshots/readme_06_device_manager.png) |

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│                        Browser (SPA)                             │
│   React 19 + Vite + Tailwind + Monaco Editor + Socket.io-client  │
│   Pages: Home / Messages / Notifications / Config / YANG Models  │
└──────────────┬─────────────────────────────┬─────────────────────┘
               │ REST /api                   │ Socket.io (live events)
┌──────────────▼─────────────────────────────▼─────────────────────┐
│                Node.js backend (single port)                     │
│                                                                  │
│  routes/                     core/                               │
│   ├── connection.js    ──►    ConnectionManager ──┐              │
│   ├── message.js        ──►    (heartbeat, RPC     │ SSH          │
│   ├── notification.js   ──►    serial lock,        │ (netconf-    │
│   └── yanggen.js        ──►    auto-reconnect)     │  client)     │
│                                        ▲           ▼              │
│  plugins/                              │      NETCONF devices     │
│   ├── simdevice/  ── built-in virtual device (SSH server :1830)   │
│   └── yanggen/    ── Python worker bridge (JSON-RPC over stdio)   │
│                              │                                    │
│                    ┌─────────▼──────────┐                         │
│                    │  yang-xml-gen       │  YANG loader / builder  │
│                    │  (Python, pyang)    │  parser / validator     │
│                    └────────────────────┘                         │
└──────────────────────────────────────────────────────────────────┘
```

Three things worth knowing:

- **Single port** — the backend serves both the REST/Socket.io API and the built
  frontend; deploy the whole app as one Docker container or one binary.
- **Virtual device is just another device** — `simdevice` embeds an SSH server
  exposing a real NETCONF subsystem; the connection manager talks to it exactly
  like a physical box. Set `SIM_DEVICE_ENABLED=false` to turn it off.
- **YANG plugin is optional and lazy** — a warm Python worker keeps
  generate/parse calls in millisecond range; without Python the rest of the app
  works fine (`/api/yanggen/*` returns 503 with an install hint).

## Quick start

```bash
npm start          # installs deps, builds frontend, starts server
```

Open **http://localhost:3001** — the virtual `demo-device` is already in the
sidebar; click **Connect** and explore.

Real device? Click **Manage Devices → Add New Device** and enter its
host/port/credentials.

With Docker:

```bash
docker build -f netconfSub/Dockerfile -t netconf-tool:latest .   # from repo root
docker run -d -p 3001:3001 netconf-tool:latest
```

Standalone binaries: `npm run package:win|linux|mac`.

## More

- Configuration & environment variables, development mode, YANG plugin
  installation, API overview, and testing: see the sections below.
- The YANG engine (spec format, CLI, library API, RPC worker protocol) is
  documented in [`../yang-xml-gen/README.md`](../yang-xml-gen/README.md).

### Configuration

Zero config by default. Optional environment variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP port for API + UI |
| `NETCONF_DATA_DIR` | `backend/data` (dev) | Persisted `devices.json` location |
| `SIM_DEVICE_ENABLED` | `true` | Set `false` to disable the virtual demo device |
| `SIM_DEVICE_PORT` | `1830` | Virtual device SSH port |
| `YANG_GEN_ENABLED` | `true` | Set `false` to disable the YANG plugin |
| `YANG_GEN_PYTHON` | auto-detect | Python executable path |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models` | YANG models root |

### Development mode

```bash
npm run dev:backend   # terminal 1 — backend
npm run dev:frontend  # terminal 2 — Vite HMR at http://localhost:5173
```

### YANG plugin install (optional)

```bash
python --version                 # needs 3.10+
cd ../yang-xml-gen
pip install -e .
```

Verify: `curl http://localhost:3001/api/yanggen/status` → `{"enabled":true,...}`

### API overview

All routes under `/api`. Highlights:

| Group | Endpoints |
|---|---|
| Connections | `POST /connections/add`, `POST /connections/:id/connect`, `GET /connections`, heartbeat history, cleanup |
| Messages | `POST /messages/send`, `GET /messages/history`, validate, format |
| Notifications | `POST /notifications/subscribe`, `GET /notifications/history` |
| YANG plugin | `/yanggen/status`, `/yanggen/modules`, `/yanggen/build`, `/yanggen/parse`, `/yanggen/import-from-device`, `/yanggen/device-models/zip` |
| System | `GET /health` |

### Testing

```bash
cd backend && npm test          # backend tests (rpc-lock, subscription-lock, simdevice)
cd frontend && npm run lint
```

The scripts under `test/` (Python + Postman collection) are kept for historical
reference only.

## Contributing

Issues and pull requests are welcome. For non-trivial changes, please open an
issue first to discuss what you'd like to change.

## License

[MIT](LICENSE) — Copyright (c) 2026 qinjh.
