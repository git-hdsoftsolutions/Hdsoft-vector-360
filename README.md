# Hdsoft Vector 360 — Real-Time System Monitor Portal

Hdsoft Vector 360 is a full-stack, real-time system monitoring portal and multi-node telemetry hub. It streams live host metrics every second over Server-Sent Events (SSE), visualizes CPU, memory, storage, and network activity on high-DPI canvas oscilloscopes, evaluates custom server-side alert triggers, exports historical telemetry, and supports registering remote machines via a zero-dependency Node.js agent.

It boots clean with zero pre-seeded nodes, sample rules, test events, or mock metrics—nothing appears until you register remote machines or opt in to monitor the host server itself.

---

## Features

- **Real-Time Host Telemetry (`1s` cadence)**
  - **Processor**: Aggregate, user-space, kernel, IO-wait, and per-logical-core utilization, 1m/5m/15m load averages, context switches, interrupts, and live clock speed.
  - **Memory**: Physical RAM & swap utilization, active/inactive pages, page cache, kernel slab, buffers, and dirty pages.
  - **Storage**: Block-device or aggregate process read/write throughput, read/write ops/sec, and mounted filesystem capacity breakdown.
  - **Network**: Mirrored bidirectional RX/TX butterfly oscilloscope, packet rate, per-interface counters, errors, and drops.
  - **Processes**: Searchable, sortable live process table (`PID`, user, state, `CPU%`, `MEM%`, `RSS`, threads, elapsed time, command).
- **Hardware Inventory**
  - Displays CPU vendor, model name, family/model/stepping, cache size, topology, virtualization support, instruction flags, SMBIOS/DMI memory modules (when exposed by the host), motherboard/BIOS info, OS release, kernel version, and IP addresses.
- **Multi-Node Agent Fleet**
  - Register multiple remote Windows, macOS, or Linux systems from the **Nodes** tab.
  - Each remote node receives a one-time Bearer token (stored on the server as a SHA-256 hash and verified with constant-time comparison).
  - Download or copy the self-contained, zero-dependency `hdsoft-vector-360-agent.mjs` script directly from the UI and switch active nodes from the sidebar.
- **Custom Alert Triggers & Incident Log**
  - Create, edit, toggle, test-fire, and delete threshold rules across CPU, load average, RAM, swap, disk usage/I/O, and network traffic with configurable hold durations and cooldowns.
  - Enabled rules render dashed threshold guide lines directly on matching live charts and raise toast notifications and incident log entries.
- **Historical Data Export**
  - Rolling in-memory ring buffer retains up to 3,600 samples (`1 hour` at `1s` intervals) per node.
  - Export selected time windows (`1m`, `5m`, `15m`, `1h`, or `all`), sampling strides (`1s`–`60s`), and subsystems to **CSV** or **JSON**.
- **Light & Dark Mode**
  - Instant theme switching with persistent `localStorage` preference and high-contrast green, yellow, red, orange, and blue semantic palettes across UI surfaces and canvas charts.

---

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Lucide icons, custom high-DPI HTML5 Canvas charts (`OscilloscopeChart`, `ButterflyNetworkChart`, `MiniSparkline`, `RadialArcGauge`).
- **Backend**: Node.js, Express 4, SQLite (`node:sqlite` in WAL mode), Server-Sent Events (`EventSource`), native `/proc`, `os`, `df`, `ps`, `lscpu`, and `dmidecode` collectors.
- **Build & Tooling**: Vite 8, `tsx`, TypeScript.

---

## Getting Started

### Prerequisites

- **Node.js** 18+ (Node 20+ or 22+ recommended)

### Installation & Development

```bash
npm install
npm run dev
```

The server starts on `http://localhost:3000` (configurable via `PORT`). In development mode, Express mounts Vite middleware so both the API and React SPA run on the same port.

### Production Build & Start

```bash
npm run build
NODE_ENV=production npm start
```

### Available Scripts

| Script | Command | Description |
| :--- | :--- | :--- |
| `dev` | `tsx server.ts` | Start Express + Vite middleware dev server on port 3000 |
| `build` | `vite build` | Build production frontend assets into `dist/` |
| `start` | `node server.ts` | Run the server entry point |
| `lint` | `tsc --noEmit` | Run TypeScript type-checking |
| `clean` | `rm -rf dist server.js` | Clean build artifacts |

---

## Hosting & Vercel Compatibility

**Will this work on Vercel as-is?** **No.** Vercel runs backends as ephemeral serverless functions rather than a persistent long-running Node.js server, which conflicts with how Hdsoft Vector 360 works:

1. **No persistent background polling or in-memory ring buffers**: `server.ts` runs a continuous `1s` sampling loop (`setInterval`), keeps up to 3,600 rolling samples per node in RAM, and maintains active SSE client connections. Serverless invocations terminate and lose in-memory state between requests.
2. **SSE connection timeouts**: `/api/telemetry/stream` relies on long-lived Server-Sent Events streams, which hit serverless execution duration limits on Vercel.
3. **Ephemeral filesystem**: Alert rules, events, telemetry history, and registered agent credentials are persisted in SQLite (`hdsoft-vector-360.db`), which requires a persistent disk or volume rather than ephemeral serverless storage.
4. **Host inspection**: Built-in host collectors (`/proc`, `os`, `df`, `ps`) only measure the container running `server.ts`, which on Vercel would be a temporary serverless worker rather than your target server.

### Recommended Deployment: Railway (and Persistent Node Hosts)

`railway.json` is preconfigured for zero-config Railway deployment:

1. Push this repository to GitHub and create a new **Railway** project from the repo.
2. Railway automatically uses **Node >= 22.18.0**, runs `npm run build`, starts the production server with `NODE_ENV=production npm start`, and monitors `GET /api/health`.
3. **(Recommended)** Attach a Railway **Volume** (for example mounted at `/data`) and set the environment variable:
   ```env
   DATA_DIR=/data
   ```
   This persists your SQLite database (`hdsoft-vector-360.db`) containing alert rules, incident logs, telemetry history, and registered agent credentials across deployments.
   *(Optional)* Set `MONITOR_LOCAL_HOST=true` if you also want the server to automatically monitor its own Railway container host on startup (otherwise you can toggle **Monitor this server** anytime from the UI).
4. Once deployed, generate a public Railway domain and connect external machines using `hdsoft-vector-360-agent.mjs`.

Other compatible persistent Node/container hosts include **Fly.io**, **Render**, **DigitalOcean App Platform**, **Docker**, or a **Linux/Windows VPS**.

### Deploying on Fly.io (Volume + Always-On)

`fly.toml` is preconfigured for persistent single-node deployment (`auto_stop_machines = "off"`, `min_machines_running = 1`, `DATA_DIR = "/data"`, and `/api/health`):

1. Create a persistent volume so registered nodes, tokens, and alert rules survive restarts and redeploys:
   ```bash
   fly volumes create hdsoft_data --size 1 --region sin
   ```
2. Deploy with a single machine (so Fly Proxy does not route half of requests to an empty second machine):
   ```bash
   fly deploy --ha=false
   ```
   If you already deployed 2 machines with `fly launch`, scale down to 1 machine (`fly scale count 1`) and attach the volume mounted at `/data`.

---

## Monitoring Remote Systems (Agent Setup)

1. Open the **Nodes** tab in Hdsoft Vector 360 and click **Register system**.
2. Enter a name, role, and location to generate a Node ID and one-time Bearer token.
3. Click **Download agent** (or **Copy script**) to save `hdsoft-vector-360-agent.mjs` locally.
4. Run the agent from any machine with Node.js 18+ that can reach your Hdsoft Vector 360 server URL:

```bash
node hdsoft-vector-360-agent.mjs --url="https://your-server-url" --node="node-xxxxxxxx" --token="vkt_xxxxxxxx"
```

Environment variables (`VECTOR360_URL`, `VECTOR360_NODE_ID`, `VECTOR360_TOKEN`, `VECTOR360_INTERVAL_MS`) are also supported.

> **Note**: If the Hdsoft Vector 360 server is hosted behind an authenticated preview gateway, remote machines will receive HTML login redirects when pushing telemetry. Use a publicly reachable or LAN deployment URL for external agents.

---

## API Overview

| Endpoint | Method | Description |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Healthcheck endpoint for Railway/load-balancer readiness probes |
| `/api/telemetry/stream` | `GET` | SSE stream emitting `init`, `telemetry`, `nodes`, `rules`, `events`, and `alert` events |
| `/api/telemetry/history` | `GET` | Fetch historical samples (`?nodeId=&range=1m\|5m\|15m\|1h\|all`) |
| `/api/telemetry/processes` | `GET` | Fetch latest process snapshot (`?nodeId=`) |
| `/api/agents` | `GET` | List registered nodes and local host monitoring status |
| `/api/local-monitor` | `POST` | Enable or disable live telemetry collection on the server host (`{ enabled }`) |
| `/api/agents/register` | `POST` | Register a remote node and issue a one-time Bearer token |
| `/api/agents/:id/snapshot` | `GET` | Fetch latest sample, history, and processes for a specific node |
| `/api/agents/:id/telemetry` | `POST` | Authenticated remote agent telemetry ingestion (`Authorization: Bearer <token>`) |
| `/api/agents/:id/rotate-token` | `POST` | Rotate a remote node's Bearer token |
| `/api/agents/:id` | `DELETE` | Remove a registered remote node |
| `/api/agents/script` | `GET` | Download `hdsoft-vector-360-agent.mjs` source |
| `/api/alerts/rules` | `GET` / `POST` | List or create custom alert rules |
| `/api/alerts/rules/:id` | `PUT` / `DELETE` | Update or delete an alert rule |
| `/api/alerts/rules/:id/test` | `POST` | Trigger a test alert event for a rule |
| `/api/alerts/events` | `GET` / `DELETE` | Fetch or clear the incident log |
| `/api/alerts/events/:id/ack` | `POST` | Acknowledge a single alert event |
| `/api/alerts/events/ack-all` | `POST` | Acknowledge all alert events |
| `/api/export` | `GET` | Download telemetry history as CSV or JSON (`?nodeId=&format=&range=&stride=&sections=`) |

---

## Project Structure

```text
├── server.ts                  # Express + SSE telemetry hub, local collectors, alert engine & export API
├── server/
│   └── db.ts                  # SQLite persistence layer (agents, alert rules/events, telemetry & snapshots)
├── shared/
│   ├── telemetry.ts           # Shared TypeScript models & alert metric definitions
│   └── agentScript.ts         # Cross-platform zero-dependency remote agent generator
├── src/
│   ├── App.tsx                # Portal layout, SSE client, theme & active-node state
│   ├── index.css              # Tailwind v4 configuration & light/dark semantic CSS variables
│   ├── main.tsx               # React entry point
│   ├── components/
│   │   ├── LiveCharts.tsx     # Canvas oscilloscope, butterfly network chart, sparklines & gauges
│   │   ├── OverviewView.tsx   # Main multi-subsystem overview dashboard
│   │   ├── HardwareView.tsx   # Detailed CPU, memory, board, BIOS & OS inventory
│   │   ├── NodesView.tsx      # Multi-system fleet manager & agent onboarding
│   │   ├── SubsystemViews.tsx # Processor, Memory, Storage, Network & Process views
│   │   ├── AlertsView.tsx     # Custom trigger rules & incident log
│   │   └── ExportView.tsx     # Historical CSV/JSON exporter with live preview
│   └── utils/
│       └── format.ts          # Byte, throughput, percentage & duration formatters
├── .data/                     # Default SQLite database directory (override with DATA_DIR or SQLITE_DB_PATH)
├── railway.json               # Railway build, start & /api/health deployment config
├── index.html
├── package.json
├── tsconfig.json
└── vite.config.ts
```
