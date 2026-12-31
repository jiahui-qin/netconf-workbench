# NETCONF Workbench

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-339933.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Python](https://img.shields.io/badge/python-3.10%2B%20optional-3776ab.svg)](#yang-plugin-optional)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](#docker-image)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/jiahui-qin/netconf-workbench/pulls)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-2563eb.svg)](https://jiahui-qin.github.io/netconf-workbench/)

A modern, browser-based **NETCONF workbench** for people learning NETCONF and engineers debugging real devices. Connect to NETCONF-over-SSH devices, send raw `<rpc>` requests, read formatted replies, subscribe to notifications, inspect datastores, and generate or parse XML from YANG models.

No hardware? No problem. A real NETCONF device is built in — an in-process SSH server speaking RFC 6241/6242 on `127.0.0.1:1830` (`demo`/`demo`) — so you can explore every feature immediately, including `edit-config` and live notifications.

> **Live static demo:** <https://jiahui-qin.github.io/netconf-workbench/> — a browser-only showcase with a simulated demo device (no backend, no real SSH, no YANG engine).
>
> 中文文档：[README_zh.md](README_zh.md) · YANG engine (separate repo): [`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen)

## Contents

- [Quick start](#quick-start)
- [First five minutes](#first-five-minutes)
- [Features](#features)
- [Screenshots](#screenshots)
- [Development](#development)
- [Configuration](#configuration)
- [YANG plugin (optional)](#yang-plugin-optional)
- [Docker image](#docker-image)
- [Standalone binaries](#standalone-binaries)
- [Architecture](#architecture)
- [API overview](#api-overview)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Design notes and scope](#design-notes-and-scope)
- [Contributing](#contributing)
- [Related projects](#related-projects)
- [License](#license)

## Quick start

### Prerequisites

- **Node.js 18+** (20 LTS recommended) and npm 9+
- **Python 3.10+** — optional, only for the YANG plugin
- **Docker** — optional, only for the container image

### Core mode

All core features (device management, RPC console, notifications, config viewer, built-in demo device) need only this repository:

```bash
git clone https://github.com/jiahui-qin/netconf-workbench.git
cd netconf-workbench
npm start
```

`npm start` runs `scripts/start.js`, which automatically:

1. installs missing or outdated dependencies in `backend/` and `frontend/` (based on `package.json` / lockfile timestamps),
2. builds the frontend when `frontend/dist` is missing or older than its sources,
3. syncs `frontend/dist` → `backend/dist`, and
4. starts the single-port server.

Open **http://localhost:3001** — the virtual `demo-device` is already in the sidebar. Click **Connect** and explore.


### Full mode

The optional YANG plugin lives in a separate repository. Keep the repositories side by side so default paths line up:

```text
workspace/
├── netconf-workbench/      # this repo
└── yang-xml-gen/    # YANG engine
```

```bash
cd workspace
git clone https://github.com/jiahui-qin/yang-xml-gen.git
python -m pip install -e yang-xml-gen

cd netconf-workbench
npm start
```

Verify the plugin from another terminal (the Python worker starts lazily on first use):

```bash
curl http://localhost:3001/api/yanggen/status
# {"enabled":true,"ready":false,...}
```

### First five minutes

1. Start the app and open **http://localhost:3001**.
2. In the sidebar, connect the **Demo** device `demo-device` (`127.0.0.1:1830`).
3. Open **Messages** and pick a built-in template — for example **Edit config (demo-device)** — then click **Send**. Replies are formatted XML; `<rpc-error>` replies get a plain-language hint and **do not drop the connection**.
4. Open **Notifications**, subscribe to the `NETCONF` stream: the first `link-event` arrives in about a second, then one every 30 seconds.
5. Open **Config** to read `running` / `startup`, or **YANG Models** (with the YANG plugin installed) to pull the `demo-device` schema from the device.

To work with real hardware, click **Manage Devices → Add New Device** and enter its host/port/credentials.

## Features

- **Device management** — add multiple NETCONF-over-SSH devices, test connections, connect/disconnect, persist credentials, and receive live connection status over Socket.io.
- **Built-in virtual demo device** — an in-process SSH + NETCONF server (RFC 6241/6242 framing, hello/capabilities, `get`, `get-config`, `edit-config`, `copy-config`, `delete-config`, `lock`/`unlock`, `validate`, `get-schema`, `create-subscription`). It sends a first notification ~1 s after subscribing, then a link-event every 30 s. Marked as a Demo device; protected from edit/delete and excluded from persisted devices. Disable it with `SIM_DEVICE_ENABLED=false`.
- **RPC console** — Monaco editor, five one-click templates (get-config, get, edit-config example, get-schema, copy-config), formatted/minified XML, copy/download, one-click parse to JSON, per-device history, and plain-language `<rpc-error>` hints. A device `<rpc-error>` reply is returned as a normal `rpc-reply` and keeps the session alive. A per-connection RPC serial lock prevents concurrent replies from corrupting each other on the shared SSH channel.
- **Heartbeat monitoring** — periodic health probes per device, viewable heartbeat timeline, real-time status broadcast.
- **Notifications** — `create-subscription`, live feed, history with search and multi-select type filters (`eventTime` and notification type parsed client-side).
- **Config inspector** — read `running` / `candidate` / `startup` datastores with optional subtree filters and parse results to JSON.
- **YANG plugin (optional)** — generate `edit-config` / `get-config` / `get` / `rpc` / raw XML from YANG models, parse replies back, validate leaf type constraints, and fetch device models via RFC 6022 `<get-schema>` for in-app preview or ZIP download. Powered by a lazy Python worker.
- **Demo YANG model** — the virtual device ships a small, self-contained `demo-device` module (device info, interfaces, system) designed for onboarding: few fields, clear names, safe to edit.
- **Small tool by design** — single-port deployment, English/中文 runtime switch, a clean light theme, Docker image or standalone binary (Windows / Linux / macOS).

## Screenshots

All screenshots were taken against the **built-in virtual device** — every screen is reproducible with zero hardware.

| Dashboard — devices, stats, quick actions | RPC console — live request/response |
|---|---|
| ![Dashboard](test/screenshots/readme_01_dashboard.png) | ![Messages](test/screenshots/readme_02_messages.png) |

| Notifications — subscription & live history | Config — running datastore inspector |
|---|---|
| ![Notifications](test/screenshots/readme_03_notifications.png) | ![Config](test/screenshots/readme_04_config.png) |

| YANG Models — fetched from the device, ZIP download | Manage Devices — add/edit & import YANG |
|---|---|
| ![YANG Models](test/screenshots/readme_05_yang_models.png) | ![Device Manager](test/screenshots/readme_06_device_manager.png) |

## Development

```bash
# terminal 1 — backend on :3001
npm run dev:backend

# terminal 2 — Vite HMR on http://localhost:5173
npm run dev:frontend
```

Open **http://localhost:5173**. Vite proxies `/api` and `/socket.io` to `http://localhost:3001` (configured in `frontend/vite.config.js`). Run `npm start` once first — or install dependencies manually in `backend/` and `frontend/` — before using the dev servers.

### Common commands

| Command | What it does |
|---|---|
| `npm start` | Install/refresh deps, build frontend if stale, start on `:3001` |
| `npm run rebuild` | Force a frontend rebuild and sync it to `backend/dist` |
| `npm run dev:backend` | Backend only (`node index.js` on `:3001`) |
| `npm run dev:frontend` | Vite dev server with HMR on `:5173` |
| `npm test` | Backend test suites: rpc-lock, subscription-lock, simdevice |
| `npm run build` | Production frontend build + copy into `backend/dist` |
| `npm run package:win` | Build a Windows standalone binary into `dist/` |
| `npm run package:linux` / `package:mac` | Build Linux / macOS binaries into `dist/` |

### Project layout

```text
netconf-workbench/
├── backend/
│   ├── index.js                 # Express + Socket.io entry (single port)
│   ├── src/
│   │   ├── core/                # ConnectionManager, MessageHandler, NotificationManager, DeviceStore...
│   │   ├── routes/              # REST endpoints: connections / messages / notifications / yanggen
│   │   └── plugins/
│   │       ├── simdevice/       # built-in virtual NETCONF device (SSH server, datastore, YANG models)
│   │       └── yanggen/         # Python worker bridge (JSON-RPC over stdio)
│   └── test/                    # plain Node integration tests (rpc-lock, subscription-lock, simdevice)
├── frontend/
│   ├── src/
│   │   ├── pages/               # Home, Messages, Notifications, Config, YangModels
│   │   ├── components/          # Sidebar, ConnectionManager, YangGeneratorModal...
│   │   ├── i18n/translations.js # zh / en strings
│   │   └── utils/               # yangApi, xmlFormat, monaco themes...
│   └── vite.config.js           # dev server + /api and /socket.io proxy
├── scripts/                     # start.js, sync-frontend.js, Windows helpers
├── docs/                        # Windows guide, GitHub Actions notes
├── .github/workflows/           # CI: backend tests, Docker/binary builds, release
├── test/                        # legacy Python/Postman scripts (historical reference)
├── Dockerfile / docker-compose.yml
└── package.json                 # root scripts
```

## Configuration

Zero config by default. Set variables in your shell, or put backend-only variables in `backend/.env` (loaded by dotenv when the backend starts).

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP port for API + UI |
| `NETCONF_DATA_DIR` | `backend/data` (dev) | Directory for persisted `devices.json` |
| `SIM_DEVICE_ENABLED` | `true` | Set `false` to disable the built-in virtual device |
| `SIM_DEVICE_PORT` | `1830` | SSH port of the virtual device |
| `SIM_DEVICE_NOTIF_INTERVAL_MS` | `30000` | Periodic notification interval (ms) |
| `SIM_DEVICE_FIRST_NOTIF_DELAY_MS` | `1000` | Delay before the first notification after subscribing (ms) |
| `YANG_GEN_ENABLED` | `true` | Set `false` to disable the YANG plugin |
| `YANG_GEN_PYTHON` | auto-detect | Python executable used by the YANG worker |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models` | YANG models root (relative to `netconf-workbench/`) |

```bash
# bash
PORT=8080 npm start

# PowerShell
$env:PORT=8080; npm start
```

## YANG plugin (optional)

Location: [`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen) (Python 3.10+).

```bash
python --version                    # needs 3.10+
python -m pip install -e ../yang-xml-gen   # from netconf-workbench/, with both repos side by side
```

Verify: `curl http://localhost:3001/api/yanggen/status` → `{"enabled":true,...}`. Restart the backend after installing the engine or importing new models.

What it adds:

- **Generation** — pick a YANG module + root node, fill data, generate `edit-config` / `get-config` / `get` / `rpc` / raw XML.
- **Reverse parsing** — parse an `<rpc-reply>` or config fragment back to JSON.
- **Validation** — pre-send checks against YANG leaf type constraints (collected as non-blocking warnings; the device stays authoritative).
- **Device models** — pull vendor models through RFC 6022 `<get-schema>` into the per-device overlay `yang-xml-gen/models/devices/<device-id>/`, preview them in-app, or download a ZIP.

The plugin is optional and lazy: without Python / `yang-xml-gen`, the rest of the app works normally and `/api/yanggen/*` returns 503 with an install hint. Engine internals (spec format, CLI, library API, RPC worker protocol) are documented in the [`yang-xml-gen` README](https://github.com/jiahui-qin/yang-xml-gen/blob/main/README.md).

## Docker image

Dockerfile builds the **full** image (Node backend + frontend + Python + `yang-xml-gen`), so it expects the two-repo workspace layout as its build context (`workspace/` containing `netconf-workbench/` and `yang-xml-gen/`):

```bash
cd workspace
docker build -f netconf-workbench/Dockerfile -t netconf-workbench:latest .
docker run -d --name netconf-workbench -p 3001:3001 netconf-workbench:latest
```

Optional persistence:

```bash
docker run -d --name netconf-workbench -p 3001:3001 \
  -v "$PWD/netconf-data:/app/data" \
  -v "$PWD/yang-models-devices:/yang-xml-gen/models/devices" \
  netconf-workbench:latest
```

Notes:

- The Dockerfile defaults to the public `node:20-alpine` base image. Behind a mirror, pass `--build-arg NODE_IMAGE=<mirror>/library/node:20-alpine`.
- `docker-compose.yml` uses the locally built `netconf-workbench:latest` image (override `image:` if pulling from a registry), so run the `docker build` above once before `docker compose up -d`.

## Standalone binaries

```bash
npm run package:win     # → dist/netconf-workbench-win-x64.exe
npm run package:linux   # → dist/netconf-workbench-linux-x64
npm run package:mac     # → dist/netconf-workbench-macos-x64
```

Built with `pkg`; the first build downloads the target Node base binary. Binaries bundle the frontend and the built-in demo YANG schemas. The YANG plugin still requires Python 3.10+ and a `yang-xml-gen/models` directory next to the executable (or use the Docker image for a batteries-included deployment). See [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md) for Windows-specific steps and batch/PowerShell helpers.

## Architecture

```text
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

- **Single port** — the backend serves both the REST/Socket.io API and the built frontend, so the whole app ships as one process, one Docker container, or one binary.
- **The virtual device is just another device** — `simdevice` embeds an SSH server exposing a real `netconf` subsystem; `ConnectionManager` talks to it exactly like a physical box. It is protected from edit/delete and not written to `devices.json`.
- **YANG plugin is optional and lazy** — a warm Python worker keeps generate/parse calls fast; without Python the rest of the app works and `/api/yanggen/*` returns 503 with an install hint.
- **Protocol error ≠ broken connection** — device `<rpc-error>` replies are returned as `rpc-reply` results instead of tearing down the SSH session.

## API overview

All routes are under `/api`.

| Group | Endpoints |
|---|---|
| Connections | `POST /connections/add`, `POST /connections/test`, `POST /connections/:id/connect`, `POST /connections/:id/disconnect`, `GET /connections`, `GET /connections/:id`, `PUT /connections/:id`, `DELETE /connections/:id`, `GET /connections/:id/heartbeat-history`, `POST /connections/cleanup` |
| Messages | `POST /messages/send`, `GET /messages/history`, `DELETE /messages/history`, `POST /messages/validate`, `POST /messages/format` |
| Notifications | `POST /notifications/subscribe`, `POST /notifications/unsubscribe`, `GET /notifications/subscriptions`, `GET /notifications/history`, `DELETE /notifications/history` |
| YANG plugin | `GET /yanggen/status`, `GET /yanggen/modules`, `GET /yanggen/roots`, `POST /yanggen/template`, `POST /yanggen/build`, `POST /yanggen/parse`, `POST /yanggen/validate`, `POST /yanggen/import-from-device`, `POST /yanggen/import-with-config`, `GET /yanggen/device-models`, `GET /yanggen/device-models/file`, `GET /yanggen/device-models/search`, `GET /yanggen/device-models/zip`, `GET /yanggen/device-models/schema-tree` |
| System | `GET /health` |

```bash
curl http://localhost:3001/health
curl http://localhost:3001/api/connections

# send an RPC to the connected demo device
curl -X POST http://localhost:3001/api/messages/send \
  -H "Content-Type: application/json" \
  -d '{"connectionId":"demo-device","message":"<rpc><get/></rpc>"}'
```

## Testing

```bash
npm test          # from repo root: rpc-lock + subscription-lock + simdevice
npm run build     # verify the frontend production build + sync
```

- The backend tests are plain Node scripts (no framework): RPC serial lock, subscription lock, and the `simdevice` integration suite (hello, get/get-config, subtree filters, edit-config, copy/delete-config, lock/unlock, get-schema, subscriptions + notification delivery, virtual-device protection, rpc-error resilience).
- If port `18300` is busy, pick another test port: `SIM_TEST_PORT=18310 npm test` (PowerShell: `$env:SIM_TEST_PORT='18310'; npm test`).
- `cd frontend && npm run lint` currently reports pre-existing legacy issues in untouched files; lint is not yet a CI gate — don't add new warnings in PRs.
- The scripts under `test/` (Python + Postman collection) are legacy references kept for history.

## Troubleshooting

- **`demo-device` is missing from the sidebar** — port `1830` may already be in use, or `SIM_DEVICE_ENABLED=false`. Check the startup log for `[simdevice] virtual NETCONF device listening ...`; set `SIM_DEVICE_PORT` to a free port if needed.
- **`/api/yanggen/*` returns 503** — Python 3.10+ or `yang-xml-gen` is missing / not installed. Run `python -m pip install -e ../yang-xml-gen`, optionally set `YANG_GEN_PYTHON` / `YANG_GEN_MODELS_DIR`, then restart the backend.
- **Frontend looks stale after pulling** — run `npm run rebuild` (or delete `frontend/dist` and run `npm start` again). `npm start` also reinstalls backend/frontend dependencies once when `package.json`/lockfile changed.
- **Demo device cannot be edited or deleted** — intentional: it is the built-in teaching device. Edit/delete are hidden in the UI and rejected by the backend.
- **Demo config resets after restarting the server** — the virtual device stores `running`/`startup` in memory. Use a real device for persistent network configuration.
- **A bad RPC returns `<rpc-error>` instead of an error popup** — that is the real NETCONF protocol reply. The UI shows the XML plus a plain-language hint, and the connection stays alive.
- **Where are device credentials stored?** — plaintext JSON in `NETCONF_DATA_DIR/devices.json` (`backend/data/devices.json` in development). The tool has no authentication; run it locally or on a trusted internal network and keep that file's permissions restricted.
- **Windows shell tips** — see [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md).

## Design notes and scope

This is intentionally a **small, local-first tool**, not an orchestration platform:

- Single-user, no accounts/RBAC/database; `devices.json` is the only persisted state (plus the optional YANG model cache).
- Message, notification, and heartbeat histories are in memory and bounded.
- One NETCONF session per device; RPCs on a connection are serialized.
- The virtual device is a learning/testing aid, not a production simulator.
- YANG validation covers leaf type constraints rather than every RFC 7950 constraint.
- No batch operations, schedulers, alerting platform, or multi-tenant deployment model — keep it simple.

## Contributing

Issues and pull requests are welcome. For non-trivial changes, open an issue first to discuss the approach. Keep PRs small and focused, update both `README.md` and `README_zh.md` / `translations.js` when user-facing behavior or copy changes, and run `npm test` + `npm run build` before submitting.

## Related projects

- [`jiahui-qin/yang-xml-gen`](https://github.com/jiahui-qin/yang-xml-gen) — YANG loader / XML builder / parser / validator used by the optional plugin.
- [`docs/GITHUB-ACTIONS.md`](docs/GITHUB-ACTIONS.md) — CI and release pipeline notes.
- [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md) — Windows quick start, dev, and packaging guide.

## License

[MIT](LICENSE) — Copyright (c) 2026 qinjh.
