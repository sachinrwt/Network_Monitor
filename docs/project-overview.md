# UniFi Network Monitor — Platform Overview (Phases 1–13)

A full-stack multi-controller network monitoring, diagnostics, inventory, traffic-flow, domain-visibility, and alerting platform built for **UniFi OS / Network** controllers (verified against a live **UniFi UDM Pro Max** running UniFi Network `11.1.61`, plus arbitrary dynamically added controllers).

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
| `backend/credentials.mjs` | Phase 12 AES-256-GCM envelope cipher, master key resolution (`UNIFI_SECRET_KEY` / auto-persisted `.unifi_master_key`), and secret redaction |
| `backend/ssrf_policy.mjs` | Phase 12 SSRF URL validator (HTTPS-only, metadata/loopback block, private CIDR allowlist) & per-key probe rate limiter |
| `backend/device_registry.mjs` | Phase 12 multi-device CRUD, `.env` `ctrl-primary` bootstrap, encrypted secret rotation, connection probing, audit log & preferences |
| `backend/multi_device_orchestrator.mjs` | Phase 12 per-controller worker isolation (`ScheduledCollector`, `InventorySyncManager`, `FlowSyncManager`, `DnsResolverIngestor`) with bounded concurrency & failure isolation |
| `backend/public_display.mjs` | Phase 13 public read-only `/display` exposure controls, field allow-list builder, user label masking (`masked`/`alias`/`hostname`), CIDR/token/rate-limit enforcement |
| `backend/db/sqlite_store.mjs` | SQLite connection, automatic migration runner, all Phase 3–13 queries & writes strictly scoped by `controller_id` |

### Database Migrations (`backend/db/migrations/`)
| Migration File | Tables Created |
|---|---|
| `001_sqlite_schema.sql` (+ `001_timescaledb_schema.sql`) | `schema_migrations`, `sites`, `devices`, `networks`, `clients`, `collection_runs`, `device_metrics`, `wan_metrics`, `client_snapshots`, `device_status_history`, `validation_history` |
| `002_phase4_traffic_schema.sql` | `dpi_categories`, `dpi_applications`, `wan_interfaces`, `device_uplink_metrics`, `traffic_snapshots`, `application_traffic`, `category_traffic`, `traffic_collection_runs` |
| `003_phase5_inventory.sql` (+ `003_phase5_timescaledb.sql`) | `device_inventory`, `device_uplink_map`, `switch_port_state`, `lldp_neighbors`, `network_inventory`, `client_association`, `inventory_change_log`, `inventory_sync_runs` |
| `004_phase6_flows_alerts.sql` (+ `004_phase6_timescaledb.sql`) | `traffic_flows`, `traffic_flow_stats_snapshots`, `subsystem_health_samples`, `system_log_events`, `alert_rules`, `alert_events`, `flow_sync_runs` |
| `005_phase7_packets.sql` (+ `005_phase7_timescaledb.sql`) | `packet_capture_sources`, `packet_capture_sessions`, `packet_capture_files`, `packet_capture_stats`, `packet_metadata`, `packet_processing_runs`, `packet_audit_events` |
| `006_phase8_security.sql` | Security policy cache & audit extensions |
| `007_custom_app_rules.sql` | `custom_application_rules` domain-to-application mapping overrides |
| `008_phase10_1_rollups_and_indexes.sql` | `traffic_flow_rollups_hourly`, `client_traffic_hourly` + composite throughput indexes |
| `009_phase11_domain_visibility.sql` | `domain_observations`, `domain_aggregates`, `client_ip_history`, `unknown_flow_classifications`, `dns_ingestion_runs`, `rule_audit_log` |
| `010_phase12_multi_device.sql` (+ `010_phase12_multi_device_timescaledb.sql`) | `managed_devices`, `managed_device_secrets`, `managed_device_audit_log`, `user_preferences`, plus `controller_id` partitioning & composite keys/FKs across all Phase 1–11 tables |

### Docs & Tests
- **Docs:** `docs/phase6-specification.md`, `docs/runbook.md` *(early Phase 1 Docker/InfluxDB draft)*, `docs/project-overview.md` *(this document)*
- **Backend Tests (`backend/tests/`):**
  - `unifi_integration.test.mjs` — `.env` parsing, `null`/`Not collected` normalization, numeric/unit validation, stale telemetry, pagination, overview capabilities
  - `history_store.test.mjs` — SQLite idempotency, transitions, aggregation, retention, collector overlap/retry, `/api/v1/history/*`
  - `phase4_traffic.test.mjs` — Counter deltas/resets, DPI/uplink storage, Phase 4 HTTP endpoints
  - `phase5_inventory.test.mjs` — Local auth mutex on `401`, capability probing, topology fallback + cycle safety, AP/VLAN move detection, partial failure resilience
  - `phase6_flows.test.mjs` — v2 flow & syslog normalization, flow deduplication, 7d retention & row cap pruning, alert rule firing, Phase 6 HTTP routes
  - `phase7_packets.test.mjs` — PCAP/PCAPNG binary decoding, BPF filter injection guard, capture session lifecycle & RBAC, download lock, dashboard Top Apps/Clients, and WAN bucket investigation
  - `phase12_multi_device.test.mjs` — AES-256-GCM encryption & redaction, SSRF URL policy & probe rate limits, Registry CRUD/rotation/soft-delete & immutable audit triggers, `001..009 → 010` populated upgrade, and 3-controller overlapping-ID isolation + RBAC + preferences
  - `phase13_display.test.mjs` — Route Isolation Guard (every registered route outside explicit public allow-list rejects unauthenticated requests with `401`), `DISPLAY_ENABLED=false` `404` kill switch, `405`/CIDR/token/rate-limit/security headers, response allow-list snapshot, privacy modes, AP attribution, controller isolation, and single-flight cache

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
| **Multi-Device Management & Global Selector (Phase 12)** | `GET / POST /api/v1/devices/managed`, `GET / PATCH / DELETE /api/v1/devices/managed/:id`, `PUT /api/v1/devices/managed/:id/credentials`, `POST /api/v1/devices/managed/test-connection`, `POST /api/v1/devices/managed/:id/{test,sync}`, `GET /api/v1/devices/managed/:id/audit`, `GET / PUT /api/v1/users/me/preferences/selected-device` *(all telemetry routes accept `?managedDeviceId=` / `X-Managed-Device-Id`)* |
| **Public Read-Only Display (Phase 13)** | Explicit public `GET`-only allow-list (`PUBLIC_ROUTE_ALLOWLIST`): `GET /api/public/display/config`, `GET /api/public/display/access-points`, `GET /api/public/display/summary`, `GET /display` *(gated by `DISPLAY_ENABLED`; returns only allow-listed metrics without MACs/IPs/URLs/credentials/domains; ignores session/role headers)* |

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
| `UNIFI_SECRET_KEY` / `CREDENTIAL_ENCRYPTION_KEY` | 32-byte AES-256-GCM encryption key for `managed_device_secrets` | Auto-generated in `data/.unifi_master_key` when unset (`0600`) |
| `UNIFI_REQUIRE_SECRET_KEY` | Fail closed on startup if explicit env encryption key is absent | `false` |
| `UNIFI_ALLOWED_CONTROLLER_CIDRS` / `UNIFI_ALLOWED_CONTROLLER_HOSTS` | SSRF allowlists beyond RFC1918 CIDRs for managed controller URLs | Empty (RFC1918 + HTTPS enforced by default) |
| `DISPLAY_ENABLED` | Kill switch for `/display` & `/api/public/display/*` (`404` when `false`) | `false` |
| `DISPLAY_ALLOWED_DEVICE_IDS` / `DISPLAY_DEFAULT_DEVICE_ID` | Display-enabled managed controller allowlist and default controller ID | Empty / `none` |
| `DISPLAY_ALLOWED_NETWORKS` / `DISPLAY_ACCESS_TOKEN` | Optional source IP/CIDR restriction and optional `?key=` shared secret | Empty (off) |
| `DISPLAY_USER_LABEL_MODE` / `DISPLAY_SHOW_USERS` | Server-side label privacy (`masked` \| `alias` \| `hostname`) & toggle for User Ranking | `masked` / `true` |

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

### Phase 12 — Multi-Device UniFi Management & Global Device Selector
- **Schema & Safe Upgrade (`010_phase12_multi_device.sql`, `docs/phase12-specification.md`):** Introduced `managed_devices`, `managed_device_secrets`, immutable `managed_device_audit_log`, and `user_preferences`, while rebuilding/altering all Phase 1–11 historical, inventory, flow, packet, and domain-visibility tables to partition every row by `controller_id` (backfilling existing single-controller data to `'ctrl-primary'` cleanly without losing rows or foreign key integrity).
- **Backend Security, Registry & Orchestration (`credentials.mjs`, `ssrf_policy.mjs`, `device_registry.mjs`, `multi_device_orchestrator.mjs`, `server.mjs`):**
  - Idempotent `.env` bootstrap registers `ctrl-primary` automatically on startup without overwriting later UI edits, while encrypting `api_key` and `local_pass` using AES-256-GCM and never returning secret material to HTTP clients or logs.
  - Enforces HTTPS-only controller URLs, blocks cloud metadata (`169.254.169.254`), loopback, and unapproved destinations via `assertSafeControllerUrl`, rate-limits connection probes, and restricts all device mutations to `administrator` (`403` for non-admins).
  - Isolates background collectors (`ScheduledCollector`, `InventorySyncManager`, `FlowSyncManager`, `DnsResolverIngestor`) per enabled controller with bounded concurrency (`Semaphore(3)`), hot-reloading on edits/key rotations/soft-deletes so an unreachable peer degrades independently without halting healthy controllers.
  - Strict API isolation: `resolveManagedDeviceContext` resolves `managedDeviceId` / `X-Managed-Device-Id`, persists/reads per-role preferences, prefixes cache entries with `ctrl=${controllerId}`, and rejects nonexistent or disabled controller IDs cleanly without silently querying across controllers.
- **Frontend Global Selector & Device Management (`TopBar.tsx`, `useGlobalFilters.tsx`, `DeviceManagementPage.tsx`):**
  - Added the accessible **Managed UniFi Controller** dropdown in the Top Bar with live connection health status, React Query cache isolation (`queryKey` scoping + `cancelQueries`/`removeQueries` + stale `siteId`/entity selection reset on switch), and `localStorage`/server preference persistence.
  - Added **Device Management** (`/admin/devices`) for administrators with dynamic KPI cards, Add Controller + pre-save Connection Probe, Edit configuration, empty-input Key Rotation, manual Sync trigger, soft Remove preserving historical telemetry under `controller_id`, and immutable Audit Log inspection.

### Phase 13 — Public Read-Only Display Dashboard (`/display`)
- **Explicit Public Route Allow-List & Route Isolation (`public_display.mjs`, `server.mjs`, `vite.config.ts`):**
  - Enforces fail-closed `401 Authentication required` on every `/api/v1/*` route outside `PUBLIC_ROUTE_ALLOWLIST` (`/api/public/display/config`, `/api/public/display/access-points`, `/api/public/display/summary`, `/display`), permanently guarded by the `Route Isolation Guard` backend test.
  - Public endpoints reject non-`GET` methods (`405`), enforce rate limiting (`60 req/min/IP` with `429 Retry-After`), ignore cookies/session headers, set strict security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, `Cross-Origin-Resource-Policy: same-origin`, `X-Frame-Options: DENY` / CSP), and return `404 Display unavailable` by default (`DISPLAY_ENABLED=false`).
- **Response Allow-List, Privacy & Access Point Attribution (`overview_top_usage.mjs`, `public_display.mjs`):**
  - Reuses `OverviewTopUsageService` internally with a `15s` single-flight `ResponseCache` (zero live UniFi calls from public endpoints), constructing fresh objects copying ONLY allow-listed fields (`applications[]`, `users[]`, `totals`, `counts`, `scope`, `generated_at`, `last_updated_at`, `data_age_seconds`, `resolution`) and never exposing MAC addresses, IPs, URLs, credentials, site IDs, domains, or alerts.
  - Supports server-side user masking (`masked` e.g. `ayu••••top`, daily-stable `alias` e.g. `Device 07`, `hostname` still excluding raw IPs/MACs, or `DISPLAY_SHOW_USERS=false`).
  - Dynamically lists Access Points (`id`, `label` only) and attributes client traffic using the controller's latest `client_association` snapshot: wired clients and unknown-AP clients appear under **All Access Points** only and are excluded from single-AP views.
- **Standalone Wall-Display UI (`PublicDisplayPage.tsx`, `router.tsx`, `public-display-client.ts`):**
  - Mounted outside `AppShell` without sidebar, TopBar, navigation, or any `/api/v1/*` calls, and intentionally omits **Application Usage Over Time (MB)** / all time-series charts.
  - Supports `?device=`, `?ap=`, `?range=1h|6h|24h|7d`, `?refresh=15..300`, `?theme=dark|light`, `?kiosk=1`, and `?key=`; renders side-by-side **Application Ranking** and **User Ranking (Download vs Upload)** on wide screens (`1080p`/`4K` no-scroll fit, paired `MB`/`GB` scaling with decimal `1 MB = 1,000,000 bytes`), stacking cleanly on narrow screens; handles jittered non-overlapping refresh, stale (`> 3× refresh`), exponential error backoff up to 5m, AP disappearance fallback, fullscreen + Wake Lock, cursor auto-hide, subtle dark-mode burn-in shift, build-version reload, and quiet-hour daily soft reload.

### Phase 14 — Display Dashboard Visual Enhancement & Access Point Slideshow (`/display`)
- **Local Brand & Hospital Application Icons (`DisplayIcons.tsx`, `frontend/src/assets/eyesmart-emr.png`):**
  - Renders bundled `eyesmart-emr.png` for **EyeSmart EMR** (`sceh.eyesmartemr.in`) and crisp local SVG brand/protocol badges (`YouTube`, `Google`, `Google Play`, `Gmail`, `Microsoft 365`, `Microsoft Teams`, `Windows Update`, `WhatsApp`, `Instagram`, `Facebook`, `Snapchat`, `Pinterest`, `Netflix`, `Amazon Video`, `Zoom`, `Apple`, `ChatGPT`, `GitHub`, `Docker`, `Adobe`, `DICOM/PACS`, `TLS`, `QUIC`, `SMB`, `SSH`, `DNS`, `HTTP`, and neutral unknown fallback) with zero external icon CDN requests and an in-memory match cache (`APP_ICON_CACHE`).
- **Device-Type Classification & Icons (`public_display.mjs`, `display.ts`, `DisplayIcons.tsx`):**
  - Classifies each active client into a safe allow-listed `device_type` (`desktop | laptop | smartphone | tablet | smart_tv | printer | server | network_device | unknown`) from normalized hostname/role signals without exposing MACs, IPs, OS banners, or vendor strings, defaulting unidentifiable or IP-only names to `unknown` without guessing.
- **Complete Unwrapped Names (`PublicDisplayPage.tsx`):**
  - Removes CSS truncation ellipses on Application Ranking and User Ranking labels (`break-words whitespace-normal` + `title` tooltips) while keeping numeric totals, shares, and Download/Upload figures cleanly aligned.
- **Ayushman ↔ Gen-Reg Slideshow & React Query Coordination (`PublicDisplayPage.tsx`):**
  - Automatically alternates between dynamic **Ayushman** and **Gen-Reg** Access Points at a configurable interval (default `30s`, `?slideInterval=15..300`, `localStorage` persistence `unifi_display_slideshow_pref_v1`) with prominent Current Access Point display in header & summary strip, countdown indicator, smooth opacity transition, `Pause`/`Resume`/`Previous`/`Next`/`Auto` controls (hidden in `?kiosk=1`), single-AP/no-AP fallback notices, manual `?ap=` precedence, and non-overlapping `useQuery` caching (`queryKey` per controller, AP, range).

---

- **Run All Backend Tests:**
  ```powershell
  node --test backend/tests/*.test.mjs
  ```
- **Build & Test Frontend:**
  ```powershell
  cd frontend
  npx.cmd tsc -b; npm.cmd run build; npm.cmd test
  ```

### Latest Verified Test & Live Status
- **Backend tests:** 42/42 passing across all test suites (including `phase13_display.test.mjs`: Route Isolation Guard across all registered protected routes, kill switch, headers, response allow-list + `device_type`, privacy modes, AP attribution, controller isolation, rate limiting, and single-flight cache).
- **Frontend build & tests:** `tsc -b && vite build` clean; 62/62 tests passing across all 9 Vitest suites (`app.test.tsx`, `navigation.test.tsx`, `phase9_1_scroll_perf.test.tsx`, `phase10.test.tsx`, `phase10_1_overview.test.tsx`, `phase11_domain_visibility.test.tsx`, `phase12_multi_device.test.tsx`, `phase13_display.test.tsx`, `phase14_display.test.tsx`).
- **Known Limitations:** `010_phase12_multi_device_timescaledb.sql` is a schema mirror not executed against a live TimescaleDB instance; device-type badges rely on hostname/inventory metadata and intentionally classify opaque/IP-only hostnames as `unknown` rather than guessing; 24-hour continuous kiosk soak behavior uses bounded React Query cache + jittered polling + daily quiet-hour soft reload and was verified with unit/timer tests rather than a multi-hour wall-clock run.
