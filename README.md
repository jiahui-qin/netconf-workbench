# Netconf Tool

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D18-green.svg)](https://nodejs.org)
[![React](https://img.shields.io/badge/react-19-61dafb.svg)](https://react.dev)
[![Docker](https://img.shields.io/badge/docker-ready-2496ed.svg)](#docker-deployment)
[![Python](https://img.shields.io/badge/python-optional%20(YANG%20plugin)-3776ab.svg)](#yang-plugin-optional)

A modern, web-based NETCONF device management tool. Manage multiple device
connections, send/receive NETCONF XML messages with a live RPC history, subscribe
to notifications, browse running/candidate/startup config, and generate
schema-driven XML from YANG models — all from a single-page UI.

> 中文文档见 [README_zh.md](README_zh.md)（Chinese documentation).

---

## Table of contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Tech stack](#tech-stack)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [YANG plugin (optional)](#yang-plugin-optional)
- [Docker deployment](#docker-deployment)
- [Packaging as a standalone binary](#packaging-as-a-standalone-binary)
- [API reference](#api-reference)
- [Project structure](#project-structure)
- [Testing](#testing)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

## Features

- 📡 **Multi-connection management** — connect to several NETCONF devices at once;
  test, reconnect, disconnect, and persist credentials (plaintext JSON on disk).
- 💓 **Heartbeat monitoring** — periodic health probes with a viewable heartbeat
  history timeline; status broadcast in real time via Socket.io.
- 💬 **NETCONF messaging** — send/receive XML RPCs with full history; per-connection
  **RPC serial lock** prevents concurrent-RPC reply corruption on a shared SSH channel.
- 🔔 **Live notifications** — subscribe to device notifications (`create-subscription`)
  and review notification history.
- ⚙️ **Config management** — read `running` / `candidate` / `startup` datastores with
  optional subtree filters.
- 🧩 **YANG plugin** — generate, parse, and validate NETCONF XML from YANG models
  via the sibling [`yang-xml-gen`](../yang-xml-gen) project. Fetch device schemas with
  RFC 6022 `<get-schema>`; view and download a device's YANG models as a ZIP.
- 🌐 **i18n** — English / Chinese UI, switchable at runtime.
- 🎨 **5 themes** — Dark, Light, Midnight, Nord, Solarized.
- 📦 **Single-port deploy** — backend serves the built frontend on one port; ship as a
  Docker image or a pkg-bundled executable (Windows / Linux / macOS).

## Screenshots

Screenshots are in [`test/screenshots/`](test/screenshots/). Key views:

| | |
|---|---|
| Initial page | `01_initial_page.png` |
| Device manager | `02_device_manager.png` |
| Add device form | `03_add_device_form.png` |
| Connected device | `05_first_device_added.png` |

## Tech stack

**Backend** — Node.js 18+, Express 5, Socket.io, [`netconf-client`](https://www.npmjs.com/package/netconf-client),
optional Python 3.10+ worker for YANG.

**Frontend** — React 19, Vite, Tailwind CSS 3, Monaco Editor, Socket.io-client,
a lightweight in-house i18n layer.

## Quick start

### Prerequisites

- Node.js v18+ (v20+ recommended)
- npm v9+
- (optional) Python 3.10+ for the YANG plugin

### One-command launch (local)

From the repo root:

```bash
npm start
```

This installs dependencies (if missing), builds the frontend (skipped if
`frontend/dist` exists), syncs it to `backend/dist`, and starts the backend —
serving both API and UI on a **single port**.

Open **http://localhost:3001**.

> Force a frontend rebuild: delete `frontend/dist` and run `npm start`, or run
> `npm run rebuild`.\
> Custom port: `PORT=8080 npm start` (PowerShell: `$env:PORT=8080; npm start`).

### Development mode (hot reload)

Two terminals:

```bash
npm run dev:backend   # terminal 1 — backend
npm run dev:frontend  # terminal 2 — Vite HMR at http://localhost:5173
```

### Windows convenience scripts

`scripts/start-windows.bat` and `scripts/create-release.bat` provide one-click
launch/packaging. See [`docs/WINDOWS-GUIDE.md`](docs/WINDOWS-GUIDE.md).

## Configuration

The app works with zero configuration. The following environment variables are
optional:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP port for API + UI |
| `NETCONF_DATA_DIR` | `backend/data` (dev) | Directory for the persisted `devices.json`. Point at a host-mounted volume in Docker/pkg deployments. |
| `YANG_GEN_ENABLED` | `true` | Set `false` to disable the YANG plugin entirely |
| `YANG_GEN_PYTHON` | auto-detect | Python executable path (`python` / `python3` / `py`) |
| `YANG_GEN_MODELS_DIR` | `../yang-xml-gen/models` (rel. backend) | YANG models root; `devices/<id>/` subdirs are per-device overlays |

## YANG plugin (optional)

An optional, schema-driven plugin built on the sibling
[`yang-xml-gen`](../yang-xml-gen) project. **Lazy-loaded**: the main service
starts fine without Python; `/api/yanggen/*` returns 503 with an install hint
until the dependency is present.

- **Forward generation** — pick a YANG module + root node → fill data → emit
  `edit-config` / `get-config` / `get` / `rpc` / bare XML. For `get-config`/`get`
  the template skeleton is injected into the filter editor so you can trim the
  subtree directly.
- **Reverse parsing** — parse `<rpc-reply>` or config fragments back to JSON.
- **Inline validation** — YANG type constraints are checked pre-send; violations
  surface as non-blocking warnings (the device is the final authority).
- **Device model import** — pull YANG schemas from a live device via RFC 6022
  `<get-schema>`; files land in `models/devices/<id>/` per-device overlays.
- **View & download** — a dedicated "YANG Models" page lists a device's model
  files, previews file content in Monaco, and downloads them individually or as
  a ZIP.
- **Searchable dropdowns** — filter modules/roots by substring when the model set
  is large.

### Install

```bash
python --version                 # needs 3.10+
cd ../yang-xml-gen
pip install -e .                 # editable install
```

Then run `npm start` as usual — no extra config needed.

### Verify

```bash
curl http://localhost:3001/api/yanggen/status
# {"enabled":true,"ready":false,"moduleCount":102,...}
```

`ready: false` is normal — the worker starts lazily on the first
`/api/yanggen/modules` call.

### FAQ

- **`/api/yanggen/*` returns 503** — Python or `yang-xml-gen` not installed. Run
  the install steps above.
- **`moduleCount: 0`** — models dir not found. Check `YANG_GEN_MODELS_DIR`.
- **First call is slow (seconds)** — the worker parses all YANG models once, then
  stays resident. Subsequent calls are millisecond-level.
- **Generated XML carries an `nc:` prefix — can I send it?** Yes. The send
  pipeline strips NETCONF base-namespace prefixes automatically.
- **"Fetch from device" didn't update the module list** — imported files land in
  `models/devices/<id>/`; the worker needs a restart to re-read disk. Restart the
  backend, or trigger a lazy restart by calling any yanggen endpoint.

## Docker deployment

### Build

Build context is the **repo root** (the Dockerfile `COPY`s `yang-xml-gen`):

```bash
# from repo root
docker build -f netconfSub/Dockerfile -t netconf-tool:latest .
```

### Run

```bash
docker run -d -p 3001:3001 --name netconf-tool netconf-tool:latest
```

Or with Docker Compose:

```bash
docker-compose up -d
```

The image runs as a non-root user, exposes `3001`, and includes a healthcheck
against `/health`. Python + `yang-xml-gen` are baked in, so the YANG plugin is
ready out of the box (set `YANG_GEN_MODELS_DIR` if you mount your own models).

## Packaging as a standalone binary

Use the bundled `pkg` scripts (no Docker needed):

```bash
npm run package:win     # → dist/netconf-tool-win-x64.exe
npm run package:linux   # → dist/netconf-tool-linux-x64
npm run package:mac     # → dist/netconf-tool-macos-x64
npm run package:all     # → all three
```

Each script builds the frontend then bundles the backend with `pkg`. Output
lands in `dist/`. For a fuller Windows release (with launcher scripts and docs),
run `scripts/create-release.bat` instead.

## API reference

All routes are prefixed `/api`.

### Connections

| Method | Path | Description |
|---|---|---|
| POST | `/connections/add` | Add device credentials |
| POST | `/connections/test` | Test a connection (not saved) |
| POST | `/connections/:id/connect` | Establish connection |
| POST | `/connections/:id/disconnect` | Disconnect |
| GET | `/connections` | List all connections (password stripped) |
| GET | `/connections/:id` | Connection detail |
| PUT | `/connections/:id` | Update credentials |
| DELETE | `/connections/:id` | Delete connection |
| GET | `/connections/:id/status` | Connection status |
| GET | `/connections/:id/status/detail` | Detailed status |
| GET | `/connections/:id/heartbeat-history` | Heartbeat history |
| POST | `/connections/cleanup` | Reap idle connections |

### Messages

| Method | Path | Description |
|---|---|---|
| POST | `/messages/send` | Send a NETCONF RPC |
| GET | `/messages/history` | Message history |
| DELETE | `/messages/history` | Clear message history |
| POST | `/messages/validate` | Validate XML format |
| POST | `/messages/format` | Format XML |

### Notifications

| Method | Path | Description |
|---|---|---|
| POST | `/notifications/subscribe` | Create subscription |
| POST | `/notifications/unsubscribe` | Cancel subscription |
| GET | `/notifications/history` | Notification history |
| DELETE | `/notifications/history` | Clear notification history |

### YANG plugin (`/yanggen`)

| Method | Path | Description |
|---|---|---|
| GET | `/yanggen/status` | Plugin status (no worker start) |
| GET | `/yanggen/modules` | List loaded YANG modules |
| GET | `/yanggen/roots?module=` | List module root nodes |
| POST | `/yanggen/template` | Generate a data skeleton |
| POST | `/yanggen/build` | Build NETCONF XML from data |
| POST | `/yanggen/parse` | Parse XML → JSON (reply/fragment) |
| POST | `/yanggen/validate` | YANG type-constraint validation |
| POST | `/yanggen/import-from-device` | Fetch YANG schemas via `<get-schema>` |
| POST | `/yanggen/import-with-config` | Fetch schemas with ad-hoc credentials |
| GET | `/yanggen/device-models` | List a device's YANG model files |
| GET | `/yanggen/device-models/file` | Read a single YANG file's text |
| GET | `/yanggen/device-models/zip` | Download device models as a ZIP |

### System

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Health check |

## Project structure

```
netconfSub/
├── backend/
│   ├── src/
│   │   ├── core/
│   │   │   ├── ConnectionManager.js      # connections, heartbeat, RPC serial lock
│   │   │   ├── MessageHandler.js         # message handling
│   │   │   ├── NotificationManager.js    # notification subscriptions
│   │   │   ├── DeviceStore.js            # credential persistence (plaintext JSON)
│   │   │   ├── xmlRpc.js                 # NETCONF XML request/response serialization
│   │   │   └── errors.js                 # connection error classification
│   │   ├── plugins/yanggen/
│   │   │   └── Client.js                 # YANG plugin Python worker manager
│   │   └── routes/
│   │       ├── connection.js
│   │       ├── message.js
│   │       ├── notification.js
│   │       └── yanggen.js                # YANG API (incl. device model import/view/zip)
│   └── index.js                          # backend entry
├── frontend/
│   └── src/
│       ├── components/                   # Navbar, Sidebar, ConnectionManager,
│       │                                # YangGeneratorModal, SearchableSelect, ...
│       ├── pages/                        # Home, Messages, Notifications, Config, YangModels
│       ├── i18n/translations.js          # en/zh strings
│       └── utils/                        # yangApi, monacoThemes, xmlFormat, ...
├── scripts/                              # start.js, sync-frontend.js, Windows .bat
├── test/                                 # e2e tests (Python + Postman) + screenshots
├── docs/                                 # WINDOWS-GUIDE, GITHUB-ACTIONS, ...
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## Testing

End-to-end tests live in [`test/`](test/) (Python + Postman):

```bash
cd test
python -m pytest
```

A Postman collection for the notification flow is at
`test/notification.postman_collection.json`.

Frontend lint:

```bash
cd frontend && npm run lint
```

## Roadmap

- **Candidate datastore workflow** — first-class UI for `<lock>` / `<commit>` /
  `<discard-changes>` / `<validate>`, with a per-connection transaction state machine.
- **`must` / `when` / `mandatory` validation** in the YANG plugin (currently only
  single-leaf type constraints are checked).
- **Observability** — export message/notification/heartbeat history to JSON/CSV;
  alert thresholds on heartbeat failure rate.
- **Frontend unit tests** (Vitest) for key components.
- **Multi-device batch operations** — push one `edit-config` to many devices and
  diff `get-config` results.

## Contributing

Issues and pull requests are welcome. For non-trivial changes, please open an
issue first to discuss what you'd like to change.

1. Fork the repo and create a feature branch.
2. Run `npm run dev:frontend` + `npm run dev:backend` for local development.
3. Ensure `cd frontend && npm run lint` passes.
4. Open a PR describing the change and its motivation.

## License

[MIT](LICENSE) — Copyright (c) 2026 qinjh.
