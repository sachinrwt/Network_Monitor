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

### 5. Public Wall Display (`/display`)
Zero-login read-only wallboard featuring **Ayushman ↔ Gen-Reg** Access Point slideshow rotation, **Application Ranking** with local brand/hospital logos (including EyeSmart EMR), and **User Ranking — Download vs Upload** with device icons and configurable privacy modes.

![Public Wall Display](docs/images/public-display.png)

---

## Key Features (Phases 1–15)

| Area | Highlights & Implemented Capabilities |
|---|---|
| **Dual UniFi Collection & Validation** | Official Integration API (`X-API-Key`) + mutex-guarded local session auth (`TOKEN` + `X-CSRF-Token`) with paginated reconciliation (`api_total_count` vs normalized counts), duplicate ID detection, stale heartbeat tracking, and `Diagnostics` validation endpoints. |
| **Multi-Device Controller Management** | Manage multiple UDM / UniFi controllers from **Administration → Device Management** (`/admin/devices`) and switch active scope globally from the Top Bar (`controller_id` partitioning across migrations `001`–`010`, AES-256-GCM encrypted secrets, SSRF host protection, per-controller collector isolation). |
| **Public Wall Display (`/display`)** | Standalone unauthenticated TV/wallboard dashboard with **Application Ranking** & **User Ranking (Download vs Upload)**, local brand/hospital/device icons, optional full hostname + IP sub-headings, and configurable **Ayushman ↔ Gen-Reg** AP slideshow. |
| **90-Day Historical Time-Series** | Automated scheduled collectors (`15s` WAN throughput, `30s` device CPU/memory & client snapshots, `60s` traffic flows & syslog, `300s` full device/VLAN inventory) backed by idempotent SQLite migrations (`001`–`010`) and automatic `traffic_flow_rollups_hourly` / `client_traffic_hourly` aggregation. |
| **Top Applications & Top Users** | Duration-attributed `/api/v1/overview/top-usage` analytics with `"Other"` buckets, cross-filtering by application or client, CSV exports, and role-enforced user attribution (`Investigator` / `Administrator`). |
| **Websites & Unknown Traffic Analysis** | Evidence precedence hierarchy (`HTTP_HOST_OBSERVED > TLS_SNI_OBSERVED > FLOW_CONFIRMED > DNS_OBSERVED > IP_ONLY`), time-bounded DHCP `client_ip_history` matching, modular local DNS resolver ingestor (`adguard`, `pihole`, `generic`), PCAP DNS Answer IP/TTL parsing, immutable `rule_audit_log` triggers, and interactive drill-downs (`/investigation/websites`, `/investigation/websites/:domain`, `/clients/:clientId/websites`). |
| **Network Inventory & Client Workflows** | Device inventory with default **Clients** view + **Ports** tab, searchable **Clients** table linking hostnames directly to per-client bandwidth & website history, VLAN/subnet mapping, and protocol/service port rollups. |
| **Security Posture, Reports & RBAC** | Firewall policy visibility (`/security/firewall`), DNS/TLS metadata view (`/investigation/dns-tls`), CSV Operational Reports in decimal `MB`, and backend-enforced three-role RBAC (`Admin`, `Network Engineer`, `Viewer`) with per-controller `View` / `Manage` assignments. |
| **Multi-User Auth, Controlled Changes & Audit** | Real cookie-session authentication (`node:crypto` `scrypt`, CSRF, brute-force lockout, RFC 6238 TOTP 2FA + recovery codes, first-run Admin setup), two-step server-verified change confirmations (`/network/changes`), optional guarded controller writes, 9-step TLS-pinned controller onboarding (`/admin/devices/new`), shared backend/frontend validation (`shared/validation.mjs`), and append-only SHA-256 hash-chained `audit_log` (`/admin/audit`). |
| **Performance & Independent Scroll UI** | Fixed `100dvh` app shell with independent sidebar/content scrolling, lazy route code-splitting (`React.lazy`), response LRU cache with single-flight coalescing, ETag/304 & gzip support, and `/diagnostics/performance`. |

---

## Multi-User Access Control, Controlled Changes & Audit

- **Three Backend-Authoritative Roles:**
  - **Admin (`admin`):** Manages users, role/device assignments, controller onboarding, system settings, and full audit log verification/export.
  - **Network Engineer (`network_engineer`):** Investigates traffic, websites, packet captures, and alerts on assigned devices; applies controlled changes on devices with `Manage` access; views own activity (`My activity`).
  - **Viewer (`viewer`):** Read-only aggregate dashboards and aggregate reports on assigned devices (per-client details hidden by default unless `VIEWER_SEES_CLIENT_NAMES=true`).
- **Device Assignment Isolation:** Non-Admin users only see and query controllers explicitly assigned to them (`View` or `Manage`). Authorization runs on the backend before cache lookups, returning `404` for unassigned devices identically to non-existent ones.
- **Authentication & Session Security:** Per-user `scrypt` password hashing (min 12 chars + common-password check), `HttpOnly` / `SameSite=Lax` cookies, `30m` idle and `12h` absolute timeouts, `X-CSRF-Token` validation on non-GET requests, rate-limited login lockout, mandatory TOTP 2FA for Admins by default, and self-service session revocation (`/account`).
- **Two-Step Controlled Changes & Lockout Protection:** Controller write actions are off by default (`CONTROLLER_WRITES_ENABLED=false` globally and `writes_enabled=false` per device). Every change requires `POST /api/v1/changes/preview` followed by `POST /api/v1/changes/:id/confirm` with plan-hash verification, state-drift checks, and typed confirmation + password re-auth for high-risk actions, while blocking uplink/trunk/gateway lockouts.
- **Tamper-Evident Audit Log & Onboarding Wizard:** SQLite triggers prevent `UPDATE`/`DELETE` on `audit_log`, each row chains SHA-256 `prev_hash` → `row_hash`, secrets are redacted via `scrubAuditDetail`, and Admins can onboard controllers with SHA-256 TLS fingerprint pinning via `/admin/devices/new`.

---

## Public Wall Display Feature (`/display`)

The **Public Wall Display** (`/display`) provides a zero-login, read-only operational monitor built for clinic lobbies, NOC TVs, and unattended wallboards. It runs outside the authenticated application shell (no sidebar, Top Bar, admin routes, or `/api/v1/*` requests) and omits time-series charts so the screen stays readable at a glance.

### Visual & Operational Highlights
- **Full-Height No-Scroll Rankings:** Side-by-side **Application Ranking** and **User Ranking — Download vs Upload** panels expand cleanly to show all 10 ranked entries without inner panel scrollbars, displaying complete unwrapped names (`break-words whitespace-normal` + hover tooltips) and paired `MB` / `GB` units (`1 MB = 1,000,000 bytes`).
- **Local Brand, Hospital & Device Icons:**
  - Application rows render bundled local SVG brand/protocol marks (`YouTube`, `Google`, `Microsoft 365`, `WhatsApp`, `Zoom`, `TLS`, `QUIC`, `SMB`, `SSH`, etc.) and the bundled local hospital logo (`frontend/src/assets/eyesmart-emr.png`) for **EyeSmart EMR** (`sceh.eyesmartemr.in`), with zero external CDN requests.
  - User rows render server-classified device icons (`desktop`, `laptop`, `smartphone`, `tablet`, `smart_tv`, `printer`, `server`, `network_device`, `unknown`) without exposing OS banners, MAC addresses, or vendor strings.
- **Automatic Access Point Slideshow (`Ayushman ↔ Gen-Reg`):**
  - Automatically rotates between dynamic **Ayushman** and **Gen-Reg** Access Points on a configurable interval (`30s` default, `15s`–`300s` presets) with a prominent **Current Access Point** badge and summary card, slide progress indicator, and non-overlapping React Query caching.
  - Includes read-only controls (`Previous`, `Pause`/`Resume`, `Next`, `Auto: On/Off`, interval selector) persisted in `localStorage`, degrades gracefully if an AP goes offline, and hides interactive controls automatically in `?kiosk=1` mode.
- **Privacy, Attribution & Fail-Closed Security:**
  - **Disabled by default (`DISPLAY_ENABLED=false` → `404`)** and restricted strictly to `PUBLIC_ROUTE_ALLOWLIST` (`/display`, `/api/public/display/config`, `/api/public/display/access-points`, `/api/public/display/summary`), while all `/api/v1/*` routes fail closed with `401`.
  - Configurable user visibility via `DISPLAY_USER_LABEL_MODE` (`masked` e.g. `ayu••••top`, daily-stable `alias` e.g. `Device 07`, or `hostname` for full LAN hostnames), optional IP sub-headings (`DISPLAY_SHOW_USER_IPS=true|false`), or complete user-panel hiding (`DISPLAY_SHOW_USERS=false`).
  - Optional source IP/CIDR restriction (`DISPLAY_ALLOWED_NETWORKS`), optional `?key=` shared secret (`DISPLAY_ACCESS_TOKEN`), rate limiting (`60 req/min/IP`), `15s` single-flight `ResponseCache`, dark-mode burn-in pixel shift, Screen Wake Lock, and daily `03:00` soft reload for 24/7 TV stability.

### `/display` URL Parameters

| Parameter | Description | Default |
|---|---|---|
| `?device=<id>` | Managed controller ID (must be in `DISPLAY_ALLOWED_DEVICE_IDS`) | `DISPLAY_DEFAULT_DEVICE_ID` |
| `?ap=<apId>` | Pins view to one Access Point (`?ap=all` pins All Access Points; overrides slideshow) | Auto-slideshow / All APs |
| `?slideshow=1\|0` | Explicitly enables or disables `Ayushman ↔ Gen-Reg` rotation | `1` (when both exist) |
| `?slideInterval=15..300` | Seconds per AP slide during slideshow rotation | `30` |
| `?range=1h\|6h\|24h\|7d` | Aggregation window | `24h` |
| `?refresh=15..300` | Background polling cadence in seconds | `30` |
| `?theme=dark\|light` | Wallboard color scheme | `dark` |
| `?kiosk=1` | Hides controls and auto-hides idle cursor for unattended TVs | Off |
| `?key=<token>` | Shared access secret (required only if `DISPLAY_ACCESS_TOKEN` is set) | Unset |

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
    SQLITE[("SQLite WAL<br/>data/unifi_history.db<br/>(Migrations 001-010)")]
    PUB["Public Display API<br/>(/api/public/display/*)"]
  end

  subgraph Frontend["React 18 + TypeScript Console (:5175)"]
    UI["Overview, Top Usage, Network,<br/>Traffic, Websites & Domains,<br/>Packet Analyzer, Diagnostics"]
    DISP["Standalone Wall Display<br/>(/display + AP Slideshow)"]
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
  SQLITE --> PUB
  CACHE --> PUB
  PUB --> DISP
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
UNIFI_HOST=UNIFI_HOST ADDRESS
UNIFI_API_KEY=<your-integration-api-key>
UNIFI_VERIFY_TLS=false

# Local Controller Session API (Phases 5-11: inventory, v2 flows, firewall)
UNIFI_LOCAL_BASE_URL=UNIFI_HOST ADDRESS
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

# Optional Phases 13-14 Public Wall Display (/display)
# DISPLAY_ENABLED=true
# DISPLAY_DEFAULT_DEVICE_ID=ctrl-primary
# DISPLAY_ALLOWED_DEVICE_IDS=ctrl-primary
# DISPLAY_USER_LABEL_MODE=hostname
# DISPLAY_SHOW_USER_IPS=true
# DISPLAY_SHOW_USERS=true
# DISPLAY_ALLOWED_NETWORKS=172.17.0.0/16,127.0.0.1/32
# DISPLAY_ACCESS_TOKEN=<optional-shared-secret>
```

### 2. Start the Backend Server & Collectors

```powershell
node backend/server.mjs
```

The API listens on `http://127.0.0.1:8000` and automatically applies SQLite migrations (`backend/db/migrations/001_*.sql` through `010_*.sql`). Production PostgreSQL + TimescaleDB reference DDL files are also maintained alongside each migration.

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
# Run all 13 backend test suites (45 tests)
node --test backend/tests/*.test.mjs

# Run TypeScript check, production Vite build, and all 10 frontend test files (65 tests)
cd frontend
npm run build
npm test
```

Latest verified test coverage:
- **Backend (`node:test`):** `45/45` passing across `13` suites (API integration, SQLite persistence, counter resets, local inventory/topology, flow dedup, PCAP/PCAPNG parsing, firewall & CSV formula sanitization, cache/Server-Timing, Top Usage rollups, Phase 11 domain visibility + populated DB migration, Phase 12 multi-device isolation/encryption/SSRF, Phase 13–14 public display route isolation & device classification, and Phase 15 auth/sessions/TOTP/RBAC/assignments/two-step changes/audit hash chain).
- **Frontend (`Vitest` + `tsc -b`):** `65/65` passing across `10` test suites with clean `vite build`.

---

## Project Structure & Further Docs

```text
backend/                 Zero-dependency Node.js ESM HTTP API, collectors, SQLite WAL & attribution engine
  db/migrations/         Incremental SQLite (001-010) & TimescaleDB reference DDL files
  tests/                 12 backend unit, integration & live-migration test suites
frontend/                React 18, TypeScript, Vite, Tailwind CSS, TanStack Query/Table & ECharts 5 UI
  src/features/          Overview, Network, Traffic, Investigation (Websites/Packets), Display, Security & Diagnostics
  src/tests/             9 Vitest UI, navigation, RBAC, display & workflow regression suites
docs/                    Phase specs, retention policies, performance baseline & architecture docs
collector/ & grafana/    Optional Python InfluxDB collector & Grafana provisioning templates
```

### Reference Documentation

- [Platform Overview & Complete API Reference](docs/project-overview.md)
- [Access Control & Authentication Architecture](docs/access-control.md)
- [Connecting and Configuring UniFi Devices](docs/connecting-unifi-devices.md)
- [Tamper-Evident Audit Log](docs/audit-log.md)
- [Shared Input Validation Rules](docs/validation-rules.md)
- [Phase 11 Specification — Unknown Application & Website Visibility](docs/phase11-specification.md)
- [Phase 12 Specification — Multi-Device Management & Global Device Selector](docs/phase12-specification.md)
- [Unknown Traffic Baseline Audit](docs/unknown-traffic-baseline.md)
- [Data Retention Policy](docs/retention.md)
- [Performance Baseline & Server-Timing Guide](docs/performance-baseline.md)
- [Operations & Deployment Runbook](docs/runbook.md)
