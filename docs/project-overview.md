# UniFi Network Monitor — Platform Overview (Phases 1–11)

A full-stack network monitoring, diagnostics, inventory, traffic-flow, and alerting platform built for a **UniFi UDM Pro Max** (verified against UniFi Network `11.1.61` at `https://172.17.30.1`).

---

## 1. Architecture & Tech Stack

### Backend (`backend/`)
- **Runtime:** Node.js ESM HTTP server (`node:http`, `node:sqlite`) with zero external npm dependencies on the backend.
- **Bind Address:** `http://127.0.0.1:8000` (configurable via `BACKEND_HOST` and `BACKEND_PORT`).
- **Database:** Local SQLite (`data/unifi_history.db` via `HISTORY_DB_PATH`) with schema migrations in `backend/db/migrations/` (plus matching TimescaleDB/PostgreSQL DDL mirrors for production reference).
- **Dual UniFi API Model:**
  1. **Official Integration API (`backend/unifi_integration.mjs`)** — `X-API-Key` header for sites, devices, live device statistics, clients, networks, and optional controller info/DPI catalog.
  2. **Local Controller Session & v2 API (`backend/unifi_local.mjs`)** — Session cookie (`TOKEN`) + `X-CSRF-Token` with mutex-guarded single re-authentication on `401`/`403`, optional certificate fingerprint pinning (`UNIFI_CERT_FINGERPRINT`) or `UNIFI_VERIFY_TLS` control, legacy `stat/*` + `rest/networkconf` endpoints, and UniFi Network `11.1.61` `v2/api/site/{site}/*` endpoints.

### Frontend (`frontend/`)
- **Stack:** React `18.3.1`, TypeScript `5.7.3`, Vite `7.3.8`, Tailwind CSS `3.4.17`, React Router `7.1.5`, TanStack Query `5.66.0`, TanStack Table `8.21.2`, ECharts `5.6.0`, and `lucide-react`.
- **Dev Server:** Binds on LAN (`http://localhost:5175/` / `http://172.17.28.6:5175/`) and proxies `/api` requests to `http://127.0.0.1:8000`.
- **Testing:** Vitest `3.0.6` + Testing Library + jsdom (`frontend/src/tests/app.test.tsx`).

### Core Data Integrity Invariant
- Missing or unsupported telemetry from any UniFi API endpoint is stored and returned as `null` and rendered in the UI as **`Not collected`** (never zero-filled).

---

## 2. Phase-by-Phase Capabilities Built

### Phase 1 — Official UniFi Integration & Live Overview
- Paginated retrieval and normalization of sites, devices (plus device statistics), connected clients, and networks/VLANs via the Official Integration API.
- Live views for Overview (`/`), Live Monitor (`/live`), Devices (`/network/devices`), Clients (`/network/clients`), and VLANs (`/network/vlans`).

### Phase 2 — Data Validation & Accuracy
- Validation engine (`buildValidationReport`, `validateDeviceStatistics` in `backend/unifi_integration.mjs`):
  - Reconciles raw API totals vs. normalized backend totals.
  - Verifies pagination page completion and detects duplicate entity IDs.
  - Validates numeric fields and converts uplink throughput from bits/sec to bytes/sec.
  - Detects stale device statistics and missing telemetry on `ONLINE` devices.
- **Diagnostics Page (`/diagnostics`):** Surfaces collection status, discrepancies, last successful collection timestamp, and explicit `Not collected` capability flags.

### Phase 3 — Historical Monitoring & Scheduled Collection
- Persistent SQLite layer (`HistoryStore` in `backend/db/sqlite_store.mjs`) using `001_sqlite_schema.sql`.
- Background collector (`ScheduledCollector` in `backend/collector.mjs`) with per-job overlap guards and exponential backoff retries (`retryWithBackoff`, skipping retries on `400`/`401`/`403`):
  - **WAN throughput (`wan`):** every `15s` (`COLLECT_WAN_INTERVAL_SEC`)
  - **Device metrics & client snapshots (`metrics`):** every `30s` (`COLLECT_METRICS_INTERVAL_SEC`)
  - **Site/device/network metadata (`inventory`):** every `300s` (`COLLECT_INVENTORY_INTERVAL_SEC`)
- Tracks device `ONLINE`/`OFFLINE` status transitions, device CPU/memory/uptime/client-count series, WAN RX/TX trends, and collector health (`collection_runs`).
- **UI Pages:** Historical Analytics (`/analytics/history`), Device History (`/devices/history`), Collector Health (`/diagnostics/collector`).

### Phase 4 — Network Traffic Analysis & Uplink Deltas
- Traffic normalization and counter-delta helpers (`backend/traffic.mjs`, `computeCounterDelta`) using `002_phase4_traffic_schema.sql`:
  - Computes safe traffic deltas from cumulative counters and guards against counter resets so resets do not create artificial traffic spikes.
  - Stores WAN interface and device uplink traffic history alongside DPI category/application catalogs (`dpi_categories`, `dpi_applications`) when exposed.
  - Honestly reports when client-level DPI endpoints (`stat/sitedpi`, `stat/stadpi`, legacy `stat/report/*`) are unavailable via the Official Integration API.
- **UI Pages:** Traffic Overview (`/traffic`), Top Talkers (`/traffic/top-talkers`), Applications (`/traffic/applications`), Client Traffic Details (`/traffic/clients/:id`), Traffic Diagnostics (`/diagnostics/traffic`).

### Phase 5 — Local Controller Inventory, VLANs & Topology Intelligence
- Session-authenticated `UniFiLocalClient` (`backend/unifi_local.mjs`), normalizers (`backend/inventory.mjs`), and background sync (`InventorySyncManager` in `backend/inventory_sync.mjs`, every `300s` via `COLLECT_INVENTORY_SYNC_SEC`) backed by `003_phase5_inventory.sql`.
- Runtime capability probing (`GET /api/v1/diagnostics/inventory/capabilities`) to verify legacy local endpoints (`stat/device`, `stat/sta`, `stat/alluser`, `rest/networkconf`, `stat/sysinfo`, `stat/topology`).
- **Collected Intelligence:**
  - Full device inventory, model/firmware/serial/IP, online status, and lifecycle timeline.
  - Switch port intelligence (`switch_port_state`): link up/down, speed Mbps, PoE enablement/state/watts, VLAN assignment.
  - Client-to-AP / switch-port / VLAN associations (`client_association`) and network/DHCP subnet inventory (`network_inventory`).
  - Automatic change log (`inventory_change_log`) recording device `created`/`online`/`offline` transitions and client `moved_ap` / `vlan_changed` events.
  - Topology derivation (`buildTopologyGraph`): LLDP-first (`lldp_neighbors`) with `device_uplink_map` fallback and defensive cycle detection.
  - Partial failure isolation: preserves last-good network/port inventory if a sub-step fails during a sync run.
- **UI Pages:** Inventory Overview (`/inventory`), Devices Full (`/inventory/devices`), Device Detail (`/inventory/devices/:id`), Networks (`/inventory/networks`), VLANs (`/inventory/vlans`), Port Intelligence (`/inventory/ports`), Client Associations (`/inventory/clients`), Topology (`/inventory/topology`), Inventory Diagnostics (`/diagnostics/inventory`).

### Phase 6 (6A + 6C) — v2 Traffic Flows, System Log Audit & Alert Engine
- Specification locked in `docs/phase6-specification.md`; schema added in `004_phase6_flows_alerts.sql` (and `004_phase6_timescaledb.sql`).
- Background sync (`FlowSyncManager` in `backend/flow_sync.mjs`, every `60s` via `COLLECT_FLOW_SYNC_SEC`):
  - **6A Flow Telemetry:** Polls UniFi Network `11.1.61` v2 endpoints (`GET v2/api/site/{site}/traffic-flow-latest-statistics`, `POST v2/api/site/{site}/traffic-flows`, `GET stat/health`).
  - Normalizes source client MAC/IP/hostname, destination IP/port/domain/region/zone, WAN egress network, DPI app/category, policy name, duration, and RX/TX bytes & packets.
  - Deduplicates by `flow_id` (`INSERT OR IGNORE`) and prunes via 7-day retention (`FLOW_RETENTION_DAYS=7`) and 250,000-row ceiling (`FLOW_MAX_ROWS=250000`).
  - Powers ranked Top Talkers (`/api/v1/traffic/top-talkers`) and Application/Category breakdowns (`/api/v1/traffic/applications`) directly from ingested flow data.
  - **6C System Audit Log & Alert Rules Engine:**
    - Polls `POST v2/api/site/{site}/system-log/all`, formats structured template parameters into readable messages (`formatSystemLogMessage`), and persists to `system_log_events`.
    - Evaluates configurable SQLite `alert_rules` (`device_offline`, `high_cpu`, `blocked_flow_spike`) and manages alert lifecycle (`open`, `acknowledged`, `resolved`, owner assignment) with automatic resolution when conditions clear.
- **UI Pages:** Traffic Flows (`/traffic/flows`), Controller System & Audit Log (`/security/audit`), Alerts & Detection Rules (`/security/alerts`).

### Phase 7 — Packet Analyzer, Main Dashboard Traffic Rankings & WAN Investigation
- **Verified Capture Feasibility:** Live probe against `172.17.30.1` confirmed UniFi Network `11.1.61` v2 & Integration APIs do not expose raw packet capture (`404`), SSH port `22` on the UDM Pro Max is disabled/unreachable (`ECONNREFUSED` / timeout), and `tshark`/`dumpcap` are not installed on this Windows host.
- **Modular Packet Capture & Native PCAP/PCAPNG Engine (`backend/packet_capture.mjs`, `backend/pcap_parser.mjs`, `005_phase7_packets.sql`):**
  - Supports multi-adapter capability probing (`udm_ssh_tcpdump`, `remote_sensor_ssh`, and `pcap_import`), isolated file storage (`data/captures/`) outside public frontend directories, path traversal blocking, concurrent-capture prevention (`409`), active-download deletion lock (`409`), startup orphan recovery (`incomplete`), retention/quota pruning (`14d` / `500 MB`), and server-side filter validation (strict BPF allowlist + structured filters).
  - Pure Node.js binary PCAP & PCAPNG dissector supporting Ethernet II, 802.1Q VLAN, ARP, IPv4, IPv6, TCP, UDP, ICMP/ICMPv6, DNS, HTTP, and TLS SNI metadata, indexing packet metadata without storing raw payloads in SQLite rows and gating payload hex inspection strictly on `view_packet_payload`.
- **Main Dashboard Improvements (`/`):** Removed `WAN Latency & Loss` and `Capture Sensor Rate`, replacing them with live **Top Applications** (`/api/v1/dashboard/top-applications`) and **Top Clients** (`/api/v1/dashboard/top-clients`) backed by Phase 6 flows and Phase 5 client/AP/VLAN associations.
- **Interactive WAN Bucket Investigation (`/investigation/traffic` & Overview Drawer):** Selecting any aligned WAN Bandwidth Utilization chart bucket queries `/api/v1/investigation/traffic` for exact `[bucket_start, bucket_end)` boundaries without cross-bucket double counting, displaying WAN throughput, Top Applications, Top Clients, related flows, resolution disclosures, and overlapping PCAP capture sessions.
- **UI Pages:** Packet Analyzer (`/live/packets`), Time-Bucket Traffic Investigation (`/investigation/traffic`). Remaining future placeholder routes in `frontend/src/app/router.tsx`: `/network/topology`, `/network/protocols`, `/investigation/conversations`, `/investigation/dns-tls`, `/endpoints`, `/reports`, and `/admin`.

---

## 3. Repository File Inventory

### Backend (`backend/`)
| File | Purpose |
|---|---|
| `backend/server.mjs` | HTTP REST server, static routing, error/meta envelopes, collector/sync lifecycle |
| `backend/env.mjs` | `.env` parser (`parseDotEnv`, `loadRootEnv`) and TLS verification flag parsing |
| `backend/unifi_integration.mjs` | Official `X-API-Key` UniFi Integration API client, normalizers, validation engine |
| `backend/unifi_local.mjs` | Local controller session/CSRF client, cert pinning, legacy `stat/*` & `v2/*` callers |
| `backend/collector.mjs` | Phase 3 scheduled WAN/metrics/inventory collector & backoff retry helper |
| `backend/traffic.mjs` | Phase 4 counter-delta calculation & capability definitions |
| `backend/inventory.mjs` | Phase 5 normalizers (`device`, `port`, `LLDP`, `network`, `client`) & topology graph builder |
| `backend/inventory_sync.mjs` | Phase 5 `InventorySyncManager` (300s cadence) |
| `backend/flow_sync.mjs` | Phase 6 `FlowSyncManager` (60s cadence), v2 flow/syslog formatters, health & alert evaluator |
| `backend/packet_capture.mjs` | Phase 7 capture adapter, SSH feasibility probe, BPF validator, storage/quota/audit manager |
| `backend/pcap_parser.mjs` | Phase 7 zero-dependency PCAP/PCAPNG binary parser & protocol dissector |
| `backend/db/sqlite_store.mjs` | SQLite connection, automatic migration runner, all Phase 3–7 queries & writes |

### Database Migrations (`backend/db/migrations/`)
| Migration File | Tables Created |
|---|---|
| `001_sqlite_schema.sql` (+ `001_timescaledb_schema.sql`) | `schema_migrations`, `sites`, `devices`, `networks`, `clients`, `collection_runs`, `device_metrics`, `wan_metrics`, `client_snapshots`, `device_status_history`, `validation_history` |
| `002_phase4_traffic_schema.sql` | `dpi_categories`, `dpi_applications`, `wan_interfaces`, `device_uplink_metrics`, `traffic_snapshots`, `application_traffic`, `category_traffic`, `traffic_collection_runs` |
| `003_phase5_inventory.sql` (+ `003_phase5_timescaledb.sql`) | `device_inventory`, `device_uplink_map`, `switch_port_state`, `lldp_neighbors`, `network_inventory`, `client_association`, `inventory_change_log`, `inventory_sync_runs` |
| `004_phase6_flows_alerts.sql` (+ `004_phase6_timescaledb.sql`) | `traffic_flows`, `traffic_flow_stats_snapshots`, `subsystem_health_samples`, `system_log_events`, `alert_rules`, `alert_events`, `flow_sync_runs` |
| `005_phase7_packets.sql` (+ `005_phase7_timescaledb.sql`) | `packet_capture_sources`, `packet_capture_sessions`, `packet_capture_files`, `packet_capture_stats`, `packet_metadata`, `packet_processing_runs`, `packet_audit_events` |

### Docs & Tests
- **Docs:** `docs/phase6-specification.md`, `docs/runbook.md` *(early Phase 1 Docker/InfluxDB draft)*, `docs/project-overview.md` *(this document)*
- **Backend Tests (`backend/tests/`):**
  - `unifi_integration.test.mjs` — `.env` parsing, `null`/`Not collected` normalization, numeric/unit validation, stale telemetry, pagination, overview capabilities
  - `history_store.test.mjs` — SQLite idempotency, transitions, aggregation, retention, collector overlap/retry, `/api/v1/history/*`
  - `phase4_traffic.test.mjs` — Counter deltas/resets, DPI/uplink storage, Phase 4 HTTP endpoints
  - `phase5_inventory.test.mjs` — Local auth mutex on `401`, capability probing, topology fallback + cycle safety, AP/VLAN move detection, partial failure resilience
  - `phase6_flows.test.mjs` — v2 flow & syslog normalization, flow deduplication, 7d retention & row cap pruning, alert rule firing, Phase 6 HTTP routes
  - `phase7_packets.test.mjs` — PCAP/PCAPNG binary decoding, BPF filter injection guard, capture session lifecycle & RBAC, download lock, dashboard Top Apps/Clients, and WAN bucket investigation

---

## 4. Backend HTTP API Reference (`/api/v1/*`)

| Domain | Endpoints |
|---|---|
| **Live Integration (Phases 1–2)** | `GET /api/v1/health`, `GET /api/v1/overview`, `GET /api/v1/networks/sites`, `GET /api/v1/devices`, `GET /api/v1/clients`, `GET /api/v1/networks`, `GET /api/v1/diagnostics/validation`, `GET /api/v1/diagnostics/unifi`, `GET /api/v1/conversations` |
| **Historical & Analytics (Phase 3)** | `GET /api/v1/history/wan`, `GET /api/v1/history/devices`, `GET /api/v1/history/clients`, `GET /api/v1/history/device-status`, `GET /api/v1/history/overview`, `GET /api/v1/analytics/traffic`, `GET /api/v1/analytics/top-devices`, `GET /api/v1/metrics/timeseries`, `GET /api/v1/diagnostics/collector`, `GET /api/v1/diagnostics/collection-history` |
| **Traffic & Flows (Phases 4 & 6)** | `GET /api/v1/traffic/overview`, `GET /api/v1/traffic/top-talkers`, `GET /api/v1/traffic/applications`, `GET /api/v1/traffic/clients/:id`, `GET /api/v1/traffic/flows`, `POST /api/v1/flows/sync`, `GET /api/v1/diagnostics/traffic`, `GET /api/v1/diagnostics/flows` |
| **Inventory & Topology (Phase 5)** | `POST /api/v1/inventory/sync`, `GET /api/v1/inventory/summary`, `GET /api/v1/inventory/devices`, `GET /api/v1/inventory/devices/:id`, `GET /api/v1/inventory/networks`, `GET /api/v1/inventory/vlans`, `GET /api/v1/inventory/topology`, `GET /api/v1/inventory/clients`, `GET /api/v1/inventory/ports`, `GET /api/v1/inventory/changes`, `GET /api/v1/inventory/lifecycle/:deviceId`, `GET /api/v1/diagnostics/inventory`, `GET /api/v1/diagnostics/inventory/capabilities` |
| **Alerts & System Log (Phase 6)** | `GET /api/v1/security/system-log`, `GET / POST /api/v1/alerts`, `GET / PUT /api/v1/alerts/rules` |
| **Dashboard Rankings, Investigation & Packets (Phase 7)** | `GET /api/v1/dashboard/top-applications`, `GET /api/v1/dashboard/top-clients`, `GET /api/v1/investigation/traffic`, `GET /api/v1/packets/capabilities`, `GET /api/v1/packets/interfaces`, `GET /api/v1/packets/audit`, `POST /api/v1/packets/import`, `GET / POST /api/v1/packets/sessions`, `GET / DELETE /api/v1/packets/sessions/:id`, `POST /api/v1/packets/sessions/:id/{start,stop}`, `GET /api/v1/packets/sessions/:id/{stats,packets,packets/:packetId,download}` |
| **Overview Top Usage & Diagnostics Performance (Phases 9.1–10.1)** | `GET /api/v1/overview/top-usage`, `GET /api/v1/overview/top-usage/users/:clientId`, `GET /api/v1/diagnostics/performance` |
| **Unknown Application Analysis & Website Visibility (Phase 11)** | `GET /api/v1/websites/summary`, `GET /api/v1/websites`, `GET /api/v1/websites/:domain`, `GET /api/v1/websites/:domain/clients`, `GET /api/v1/clients/:clientId/websites`, `POST /api/v1/websites/rules`, `GET /api/v1/traffic/unknown/summary`, `GET /api/v1/traffic/unknown`, `GET /api/v1/diagnostics/domain-visibility` |

---

## 5. Configuration & Running Commands

### Environment Variables (`.env` in repository root)
| Variable | Role | Default / Notes |
|---|---|---|
| `UNIFI_HOST` | Official Integration API base URL | Required for Integration API |
| `UNIFI_API_KEY` | Official Integration API `X-API-Key` | Server-side only |
| `UNIFI_VERIFY_TLS` | TLS verification (`true`/`false`/CA path) | `true` |
| `UNIFI_LOCAL_BASE_URL` | Local controller URL (falls back to `UNIFI_HOST`) | Required for Phases 5–6 |
| `UNIFI_LOCAL_USER` / `UNIFI_LOCAL_PASS` | Local controller credentials | Server-side only |
| `UNIFI_LOCAL_SITE` | UniFi site slug | `default` |
| `UNIFI_CERT_FINGERPRINT` | Optional TLS cert fingerprint pin | `null` |
| `BACKEND_HOST` / `BACKEND_PORT` | Backend bind address/port | `127.0.0.1` / `8000` |
| `HISTORY_DB_PATH` | SQLite database file path | `data/unifi_history.db` |
| `COLLECT_WAN_INTERVAL_SEC` | Phase 3 WAN poll interval | `15` |
| `COLLECT_METRICS_INTERVAL_SEC` | Phase 3 metrics poll interval | `30` |
| `COLLECT_INVENTORY_INTERVAL_SEC` | Phase 3 metadata interval | `300` |
| `COLLECT_INVENTORY_SYNC_SEC` | Phase 5 local inventory interval | `300` |
| `COLLECT_FLOW_SYNC_SEC` | Phase 6 flow & syslog interval | `60` |
| `FLOW_RETENTION_DAYS` / `FLOW_MAX_ROWS` | Traffic flow retention & row ceiling | `7` / `250000` |
| `CAPTURE_DIR` / `CAPTURE_RETENTION_DAYS` / `CAPTURE_MAX_BYTES` | Packet capture storage directory, retention, quota | `data/captures` / `14` / `500MB` |
| `CAPTURE_SSH_*` / `CAPTURE_SENSOR_*` | Optional key-based SSH `tcpdump` capture host settings | Unconfigured by default |
| `DNS_RESOLVER_TYPE` / `DNS_RESOLVER_URL` / `DNS_POLL_INTERVAL_SEC` | Optional modular local DNS resolver query log adapter (`adguard`, `pihole`, `generic`) | Disabled when `DNS_RESOLVER_URL` unset |
| `DOMAIN_OBSERVATION_RETENTION_DAYS` / `CLIENT_IP_HISTORY_RETENTION_DAYS` | Retention windows for domain evidence & client IP history | `30` / `90` days |

### Commands
- **Start Backend:** `node backend/server.mjs`
- **Start Frontend Dev Server:** `cd frontend && npm.cmd run dev` (or `npm run dev`)
### Phase 9 — UI/UX Refinement, Sidebar Navigation & Visual Consistency
- Consolidated navigation in `frontend/src/lib/navigation.ts` with single active-item route resolution (`resolveActiveNavItem`), collapsible neutral parent group disclosure (`aria-expanded`), mobile navigation drawer (`role="dialog"`), `PageTabs` contextual sibling tabs, keyboard `:focus-visible`, and `prefers-reduced-motion` support.

### Phase 9.1 — Performance & Independent Scroll Layout
- **Independent Shell Scrolling (`AppShell.tsx`, `Sidebar.tsx`, `TopBar.tsx`, `globals.css`):** Locked viewport shell to `100dvh` (`overflow-hidden` on `html/body/#root` and root flex shell) with dedicated `data-scroll-region="sidebar"` and `data-scroll-region="main"` containers (`overscroll-contain`, `scrollbar-gutter: stable`). Implemented sticky `PageHeader`, main scroll-to-top on `PUSH` / scroll restoration on `POP` + heading focus management, active sidebar item auto-reveal, unclipped fixed portal tooltips in collapsed rail mode, route hover/focus query prefetching, and mobile drawer keyboard focus trapping + focus restoration.
- **Backend Caching, Snapshots & Query Speedups (`backend/cache.mjs`, `backend/server_timing.mjs`, `backend/collector.mjs`, `backend/overview_top_usage.mjs`, `backend/server.mjs`):** Added built-in `ResponseCache` with single-flight coalescing, TTL policy ceilings (`5s` live, `15s` dashboard, `30s` traffic/top-usage, `60s` inventory), `ETag`/`If-None-Match` (`304`), `Cache-Control`, `gzip` compression, `Server-Timing` (`db`, `unifi`, `serialize`, `total`), `monitorEventLoopDelay` tracking, SQLite WAL + `synchronous=NORMAL` + 64 MB page cache, collector snapshot fast path eliminating live UniFi calls on dashboard/device/client/overview reads, and in-memory metadata maps removing unindexed `LOWER()` joins in `OverviewTopUsageService`.
- **Bundle Splitting & Diagnostics Performance (`router.tsx`, `vite.config.ts`, `PerformanceDiagnosticsPage.tsx`):** Split route pages via `React.lazy` + `<Suspense>` and isolated ECharts/vendor chunks (`dist/assets/index-*.js` reduced from `1,616 kB` to `68.1 kB`). Added `/diagnostics/performance` under **Diagnostics** tabs. See `docs/performance-baseline.md`.

### Phase 10 — Dashboard, Network & Traffic Workflow Refinement
- **Overview (`OverviewPage.tsx`):** Removed Historical Analytics from the sidebar (`/analytics/history` renders a retired-feature card preserving shared historical APIs for Device History & Traffic Overview). Wired Dashboard Top Applications (`?app=...`) and Top Clients (`client_id`) KPIs & widget items directly into Application & Categories and Client Traffic Details.
- **Network (`navigation.ts`, `DeviceDetailPage.tsx`, `ClientsPage.tsx`, `ClientInventoryPage.tsx`, `router.tsx`):** Removed Inventory Overview (`/inventory`), Port Intelligence (`/inventory/ports`), and Topology (`/network/topology`, `/inventory/topology`) from sidebar navigation with deliberate retired-route pages. Updated Device Detail to land on **Clients** tab by default while preserving URL-synced **Ports** tab and `/inventory/devices/:id/ports`. Made Client Hostnames clickable via stable `client_id` (falling back to MAC/ID) without breaking drawer selection, sorting, or pagination.
- **Traffic (`TrafficOverviewPage.tsx`, `ApplicationsPage.tsx`):** Removed WAN Upload/Download Trend charts from Traffic Overview while preserving summary KPIs and Gateway/AP uplinks. Placed **Custom Domain Application Rules** first on Application & Categories, added selected-application focus filtering from `?app=`, and limited both **Application Traffic Usage** and **Category Traffic Usage** to 15 rows per page independently. Removed Client Traffic Details as a standalone Traffic sidebar item (kept accessible via Clients & Dashboard Top Clients, matching `Clients` in navigation).
- **Operational Reports (`ReportsPage.tsx`, `formatters.ts`, `security.mjs`, `server.mjs`):** Kept raw byte values unchanged in SQLite and JSON APIs while formatting all report byte columns, summary cards (summed from raw bytes before rounding), and CSV exports in decimal megabytes (`1 MB = 1,000,000 bytes`, 2 decimal places).

### Phase 10.1 & 10.2 Prerequisites — Overview: Top 10 Applications & Top 10 Users
- **Flow Accuracy, WAN Coverage & 90-Day Rollups (`backend/rollups.mjs`, `008_phase10_1_rollups_and_indexes.sql`):**
  - Updated `insertTrafficFlows` to monotonically update open flow byte counters (`rx_bytes`, `tx_bytes`, `packets_rx`, `packets_tx`, `flow_count`, `duration_ms`) without duplicate rows or double-counted rollups.
  - Added `traffic_flow_rollups_hourly` and `client_traffic_hourly` (90-day retention, documented in [retention.md](docs/retention.md)) refreshed on each flow sync and automatically queried when requests extend past raw flow retention.
  - Added WAN `flow_coverage_pct`, ingest rate (`flows/hr`), effective retention hours, and pruning cause diagnostics to `/api/v1/diagnostics/flows` and [TrafficDiagnosticsPage.tsx](frontend/src/features/traffic/TrafficDiagnosticsPage.tsx).
- **Overview Top Usage API & UI (`/overview/top-usage`, `OverviewTopUsageService`, `TopUsagePage.tsx`, `TopUsageCharts.tsx`):**
  - Implemented `GET /api/v1/overview/top-usage` (duration-attributed time series, `"Other"` rollups, 30s response cache) and `GET /api/v1/overview/top-usage/users/:clientId`, enforcing **Investigator**/**Administrator** authorization on per-user analytics.
  - Added `/overview/top-usage` under **Overview** with range/metric/network controls, URL state round-trip, Top 10 Applications (ranking bars, category share donut, stacked time-series, table toggle), Top 10 Users (client horizontal stacked bars, small-multiple timelines, User × Application heatmap, table toggle), and Selected User detail panel.

### Phase 11 — Unknown Application Analysis & Website Visibility
- **Baseline Audit & Spec ([docs/unknown-traffic-baseline.md](docs/unknown-traffic-baseline.md), [docs/phase11-specification.md](docs/phase11-specification.md), [docs/retention.md](docs/retention.md)):** Audited `250,000` live UniFi flows (`69.14%` carrying `dst_domain`), defined the 6-reason Unknown Application taxonomy, and established evidence provenance (`HTTP_HOST_OBSERVED` > `TLS_SNI_OBSERVED` > `FLOW_CONFIRMED` > `DNS_OBSERVED` > `IP_ONLY`) without ever claiming HTTPS paths/payloads or guessing shared CDN IPs.
- **Schema, DNS Adapter & Rule Precedence (`009_phase11_domain_visibility.sql`, `domain_visibility.mjs`, `dns_ingestor.mjs`, `pcap_parser.mjs`, `traffic.mjs`):**
  - Added time-bounded `client_ip_history` resolution (marking DHCP overlaps as ambiguous), normalized IDNA domains, custom rule precedence (exact > longest specific > wildcard) + conflict detection, immutable `rule_audit_log` append-only triggers, PCAP DNS Answer IP/Min-TTL extraction, and modular DNS resolver ingestion (`DnsResolverIngestor`).
  - Added chunked background domain-visibility backfill and `/api/v1/websites/*`, `/api/v1/traffic/unknown*`, `/api/v1/clients/:clientId/websites`, and `/api/v1/diagnostics/domain-visibility` endpoints enforcing Investigator/Administrator access on per-client & rule-promotion endpoints.
- **Frontend Views (`WebsitesDomainsPage.tsx`, `DomainDetailPage.tsx`, `ClientWebsitesPage.tsx`, `ClientTrafficDetailsPage.tsx`):** Added **Websites & Domains** (`/investigation/websites`) under Investigation with Observed Domains, Unknown Reason Analysis, and Source Health & Coverage tabs, Domain Detail (`/investigation/websites/:domain`) with evidence timeline and Promote to Application workflow, and Client Website History (`/clients/:clientId/websites`) linked from Client Traffic Details.

---

- **Run All Backend Tests:**
  ```powershell
  Get-ChildItem -Name backend/tests/*.test.mjs | ForEach-Object { node --test "backend/tests/$_" }
  ```
- **Build & Test Frontend:**
  ```powershell
  cd frontend
  npm.cmd run build
  npm.cmd test
  ```

### Latest Verified Test & Live Status
- **Backend tests:** 33/33 passing across all 10 suites (`phase11_domain_visibility.test.mjs` includes normalization, DHCP IP history ambiguity, evidence precedence, DNS ingestor fixtures, Unknown taxonomy, RBAC, immutable audit triggers, retention, and populated `008`→`009` DB migration).
- **Frontend build & tests:** `tsc -b && vite build` clean; 51/51 tests passing across all 6 Vitest files (`app.test.tsx`, `navigation.test.tsx`, `phase9_1_scroll_perf.test.tsx`, `phase10.test.tsx`, `phase10_1_overview.test.tsx`, `phase11_domain_visibility.test.tsx`).
