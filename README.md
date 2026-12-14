<p align="center">
  <img src="docs/images/hero-banner.jpg" alt="UniFi Network Monitor Banner" width="100%" />
</p>

<p align="center">
  <strong>Full-Stack Observability, Flow Analytics, Packet Inspection &amp; Domain Visibility for UniFi UDM Pro / Pro Max</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Backend-Node.js%20ESM%20(%3E%3D22)-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js ESM" />
  <img src="https://img.shields.io/badge/Frontend-React%2018%20%2B%20TypeScript-155EEF?style=flat-square&logo=react&logoColor=white" alt="React TypeScript" />
  <img src="https://img.shields.io/badge/Database-SQLite%20WAL%20%2F%20TimescaleDB-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite and TimescaleDB" />
  <img src="https://img.shields.io/badge/Charts-Apache%20ECharts%205-AA344D?style=flat-square&logo=apacheecharts&logoColor=white" alt="Apache ECharts" />
  <img src="https://img.shields.io/badge/UniFi%20OS-Network%2011.1.61-0559C9?style=flat-square" alt="UniFi Network 11.1.61" />
</p>

---

## Overview

**UniFi Network Monitor** is a self-hosted network telemetry, historical analytics, traffic forensics, and website visibility platform designed for **UniFi Dream Machine Pro / Pro Max** gateways. It combines UniFi's **Official Integration API (`X-API-Key`)** with local controller `stat/*` / `v2` APIs, optional local DNS resolver logs, and controlled packet capture into a single **SQLite WAL** (plus **PostgreSQL + TimescaleDB** schema mirror) store and a high-contrast **React + ECharts** web console.

### Core Engineering Guarantees

- **Strict Provenance & Zero Fabricated Metrics:** Unsupported or unavailable UniFi fields remain `null` and render explicitly as **`Not collected`** rather than silent zeros.
- **Privacy-First Visibility:** Domain attribution operates exclusively at the **normalized hostname** level (Flow Domain, TLS SNI, HTTP Host, DNS lookup). Encrypted HTTPS URL paths and response payloads are never collected.
- **Deterministic Ambiguity Handling:** Shared CDN/cloud IPs and overlapping DHCP lease windows are flagged explicitly (`AMBIGUOUS_DOMAIN_MATCH` / `is_ambiguous`) instead of guessing client or domain attribution.
- **Consistent Units & Totals:** Operational traffic views and reports compute sums from raw bytes before rounding and display decimal megabytes (`1 MB = 1,000,000 bytes`).

---

## Visual Tour

### 1. Network Overview Dashboard (`/`)
Live WAN throughput, connected client totals, active alert severity breakdown, top application & client shortcuts, and collector health telemetry with `Server-Timing` instrumentation.

![Network Overview Dashboard](docs/images/overview-dashboard.png)

### 2. Top Applications & Top Users (`/overview/top-usage`)
Duration-attributed traffic analytics across selectable windows (`1h` to `30d` backed by 90-day hourly rollups), interactive category breakdown, User x Application heatmap, and WAN flow coverage diagnostics.

![Top Applications & Top Users](docs/images/top-applications-users.png)

### 3. Websites, Domains & Unknown Reason Analysis (`/investigation/websites`)
Evidence-tiered domain visibility distinguishing **Flow Confirmed** (`HTTP Host`, `TLS SNI`, `Flow Confirmed`) from **DNS Lookup Only**, paired with a 6-reason Unknown Traffic diagnostic breakdown and guarded rule promotion (`exact > specific > wildcard`).

![Websites & Domains](docs/images/websites-domains.png)

### 4. Controlled Packet Analyzer (`/live/packets`)
Built-in zero-dependency `.pcap` / `.pcapng` frame decoder with optional bounded SSH `tcpdump` capture control (`snaplen`, BPF validation, byte/packet caps), VLAN/DNS/TLS SNI/HTTP Host metadata indexing, and payload RBAC isolation.

![Packet Analyzer](docs/images/packet-analyzer.png)

---

## Key Features (Phases 1–11)

| Area | Highlights & Implemented Capabilities |
|---|---|
| **Dual UniFi Collection & Validation** | Official Integration API (`X-API-Key`) + mutex-guarded local session auth (`TOKEN` + `X-CSRF-Token`) with paginated reconciliation (`api_total_count` vs normalized counts), duplicate ID detection, stale heartbeat tracking, and `Diagnostics` validation endpoints. |
| **90-Day Historical Time-Series** | Automated scheduled collectors (`15s` WAN throughput, `30s` device CPU/memory & client snapshots, `60s` traffic flows & syslog, `300s` full device/VLAN inventory) backed by idempotent SQLite migrations (`001`–`009`) and automatic `traffic_flow_rollups_hourly` / `client_traffic_hourly` aggregation. |
| **Top Applications & Top Users** | Duration-attributed `/api/v1/overview/top-usage` analytics with `"Other"` buckets, cross-filtering by application or client, CSV exports, and role-enforced user attribution (`Investigator` / `Administrator`). |
| **Websites & Unknown Traffic Analysis** | Evidence precedence hierarchy (`HTTP_HOST_OBSERVED > TLS_SNI_OBSERVED > FLOW_CONFIRMED > DNS_OBSERVED > IP_ONLY`), time-bounded DHCP `client_ip_history` matching, modular local DNS resolver ingestor (`adguard`, `pihole`, `generic`), PCAP DNS Answer IP/TTL parsing, immutable `rule_audit_log` triggers, and interactive drill-downs (`/investigation/websites`, `/investigation/websites/:domain`, `/clients/:clientId/websites`). |
| **Network Inventory & Client Workflows** | Device inventory with default **Clients** view + **Ports** tab, searchable **Clients** table linking hostnames directly to per-client bandwidth & website history, VLAN/subnet mapping, and protocol/service port rollups. |
| **Security Posture, Reports & RBAC** | Firewall policy visibility (`/security/firewall`), DNS/TLS metadata view (`/investigation/dns-tls`), CSV Operational Reports in decimal `MB`, and granular RBAC separating `Viewer`, `Network Operator`, `Investigator`, `Security Analyst`, `Administrator`, and `Auditor`. |
| **Performance & Independent Scroll UI** | Fixed `100dvh` app shell with independent sidebar/content scrolling, lazy route code-splitting (`React.lazy`), response LRU cache with single-flight coalescing, ETag/304 & gzip support, and `/diagnostics/performance`. |

---

## Architecture

```mermaid
flowchart LR
  subgraph Sources["Network & Telemetry Sources"]
    U1["UniFi Integration API<br/>(X-API-Key)"]
    U2["UniFi Local Controller<br/>(stat/*, rest/*, v2 flows)"]
    DNS["Optional DNS Resolver<br/>(AdGuard / Pi-hole / JSON)"]
    SSH["Optional UDM SSH tcpdump /<br/>.pcap .pcapng Uploads"]
  end

  subgraph Backend["Node.js ESM Backend (:8000)"]
    COL["Scheduled Collectors<br/>(wan, metrics, inventory, flowSync)"]
    VIS["Attribution & Analysis<br/>(domain_visibility, top_usage, pcap_parser)"]
    CACHE["LRU Response Cache +<br/>Server-Timing + RBAC"]
    SQLITE[("SQLite WAL<br/>data/unifi_history.db<br/>(Migrations 001-009)")]
  end

  subgraph Frontend["React 18 + TypeScript Console (:5175)"]
    UI["Overview, Top Usage, Network,<br/>Traffic, Websites & Domains,<br/>Packet Analyzer, Diagnostics"]
  end

  U1 --> COL
  U2 --> COL
  DNS --> VIS
  SSH --> VIS
  COL --> SQLITE
  COL --> VIS
  VIS --> SQLITE
  SQLITE --> CACHE
  CACHE --> UI
```

---

## Quick Start

### Prerequisites

- **Node.js 22+** (uses built-in `node:sqlite`, zero external backend npm runtime dependencies)
- **npm** (for frontend dependencies and Vite build)
- A **UniFi Dream Machine Pro / Pro Max** (or run the frontend standalone in mock demo mode)

### 1. Configure Environment (`.env`)

Create a `.env` file in the project root (never commit `.env` — it is excluded by [`.gitignore`](.gitignore)):

```env
# Official UniFi Integration API (Phases 1-4)
UNIFI_HOST=https://172.17.30.1
UNIFI_API_KEY=<your-integration-api-key>
UNIFI_VERIFY_TLS=false

# Local Controller Session API (Phases 5-11: inventory, v2 flows, firewall)
UNIFI_LOCAL_BASE_URL=https://172.17.30.1
UNIFI_LOCAL_SITE=default
UNIFI_LOCAL_USER=monitor
UNIFI_LOCAL_PASS=<your-local-readonly-password>
# UNIFI_CERT_FINGERPRINT=AA:BB:...

# Storage, Collectors & Retention
HISTORY_DB_PATH=./data/unifi_history.db
BACKEND_HOST=127.0.0.1
BACKEND_PORT=8000
COLLECT_WAN_INTERVAL_SEC=15
COLLECT_METRICS_INTERVAL_SEC=30
COLLECT_INVENTORY_INTERVAL_SEC=300
COLLECT_INVENTORY_SYNC_SEC=300
COLLECT_FLOW_SYNC_SEC=60
FLOW_RETENTION_DAYS=7
FLOW_MAX_ROWS=250000
DOMAIN_OBSERVATION_RETENTION_DAYS=30
CLIENT_IP_HISTORY_RETENTION_DAYS=90

# Optional Phase 7 SSH Live Packet Capture
# CAPTURE_DIR=./data/captures
# CAPTURE_RETENTION_DAYS=14
# CAPTURE_MAX_BYTES=524288000
# CAPTURE_SSH_HOST=172.17.30.1
# CAPTURE_SSH_USER=root

# Optional Phase 11 Modular Local DNS Resolver Adapter (adguard | pihole | generic)
# DNS_RESOLVER_TYPE=adguard
# DNS_RESOLVER_URL=http://127.0.0.1:3000/control/querylog
# DNS_RESOLVER_TOKEN=<optional-token>
# DNS_POLL_INTERVAL_SEC=60
```

### 2. Start the Backend Server & Collectors

```powershell
node backend/server.mjs
```

The API listens on `http://127.0.0.1:8000` and automatically applies SQLite migrations (`backend/db/migrations/001_*.sql` through `009_*.sql`). Production PostgreSQL + TimescaleDB reference DDL files are also maintained alongside each migration.

### 3. Start the Frontend Console

```powershell
cd frontend
npm install
npm run dev -- --host 127.0.0.1 --port 5175
```

- Live backend mode (`frontend/.env`): `VITE_USE_MOCKS=false` (proxies `/api` to `http://127.0.0.1:8000`)
- Sanitized offline demo mode: `npx vite --mode test --host 127.0.0.1 --port 5175`

Open **`http://127.0.0.1:5175/`** in your browser.

---

## Verification & Test Suites

```powershell
# Run all 10 backend test suites (33 tests)
Get-ChildItem -Name backend/tests/*.test.mjs | Sort-Object | ForEach-Object { node --test "backend/tests/$_" }

# Run TypeScript check, production Vite build, and all 6 frontend test files (51 tests)
cd frontend
npm run build
npm test
```

Latest verified test coverage:
- **Backend (`node:test`):** `33/33` passing across `10` suites (API integration, SQLite persistence, counter resets, local inventory/topology, flow dedup, PCAP/PCAPNG parsing, firewall & CSV formula sanitization, cache/Server-Timing, Top Usage rollups, and Phase 11 domain visibility + populated DB migration).
- **Frontend (`Vitest` + `tsc -b`):** `51/51` passing across `6` test suites with clean `vite build`.

---

## Project Structure & Further Docs

```text
backend/                 Zero-dependency Node.js ESM HTTP API, collectors, SQLite WAL & attribution engine
  db/migrations/         Incremental SQLite (001-009) & TimescaleDB reference DDL files
  tests/                 10 backend unit, integration & live-migration test suites
frontend/                React 18, TypeScript, Vite, Tailwind CSS, TanStack Query/Table & ECharts 5 UI
  src/features/          Overview, Network, Traffic, Investigation (Websites/Packets), Security & Diagnostics
  src/tests/             6 Vitest UI, navigation, RBAC & workflow regression suites
docs/                    Phase specs, retention policies, performance baseline & architecture docs
collector/ & grafana/    Optional Python InfluxDB collector & Grafana provisioning templates
```

### Reference Documentation

- [Platform Overview & Complete API Reference](docs/project-overview.md)
- [Phase 11 Specification — Unknown Application & Website Visibility](docs/phase11-specification.md)
- [Unknown Traffic Baseline Audit](docs/unknown-traffic-baseline.md)
- [Data Retention Policy](docs/retention.md)
- [Performance Baseline & Server-Timing Guide](docs/performance-baseline.md)
- [Operations & Deployment Runbook](docs/runbook.md)
