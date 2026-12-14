# UniFi Network Monitor — Phase 6 Specification (Revised)

**Status:** Ready for Implementation  
**Prerequisite:** Phase 5 (Local Controller Auth + Inventory) completed  
**Target Controller:** UniFi OS / Network Application `11.1.61` (verified against `172.17.30.1`)

---

## 1. Live `11.1.61` API Capability Verification

Before finalizing Phase 6, candidate endpoints were probed directly on the UDM Pro Max (`11.1.61`) using `UniFiLocalClient`:

| Endpoint | Method | Observed HTTP | Observed Result on `11.1.61` | Phase 6 Decision |
|---|---|---:|---|---|
| `stat/session` | `GET` / `POST` | `400` / `200` | `POST` returns `data: []` (empty) | **Do not use** |
| `stat/sitedpi`, `stat/stadpi` | `POST` | `200` | Returns `[{}]` / `[]` | **Do not use** |
| `stat/event`, `stat/alarm` | `GET` | `404` | Removed / unavailable | **Replaced by v2 `system-log/all`** |
| `stat/report/{5minutes,hourly,daily}.*` | `POST` | `200` / `500` | Empty `[]` or `500` | **Do not use** |
| `stat/health` | `GET` | `200` | `wan`, `wlan`, `lan`, `www` subsystem rates & counts | **Use for WAN/WLAN health** |
| `v2/api/site/{site}/traffic-flow-latest-statistics?period=DAY&top=30` | `GET` | `200` | Top clients, destinations, apps, regions, blocked policies | **Use in 6A** |
| `v2/api/site/{site}/traffic-flows` | `POST` | `200` | Per-flow records (`action`, `application`, `destination`, `policies`) | **Use in 6A** |
| `v2/api/site/{site}/system-log/all` | `POST` | `200` | Controller audit, security, and client events | **Use in 6C** |

> **Important:** `UniFiLocalClient._siteUrl()` currently prefixes `/proxy/network/api/s/{site}/`. For v2 endpoints, add a `requestV2(method, path, body)` helper targeting `/proxy/network/v2/api/site/{site}/{path}` (reusing the same mutex-guarded `TOKEN` cookie + `X-CSRF-Token` session).

---

## 2. Resolved Design Decisions

1. **Scope Split & SSH Gating (`6A + 6C` now, `6B` deferred to Phase 7):**
   - **Phase 6 implements 6A (v2 Traffic Flows + Statistics) and 6C (Alerts & System-Log Audit)** immediately using the existing `UniFiLocalClient` session.
   - **6B (SSH `tcpdump` Packet Capture) moves to Phase 7:** UniFi OS Console SSH uses `root` with an SSH key configured in Console Settings (the read-only `monitor` Network user has no SSH shell). Keeping SSH capture in Phase 7 prevents blocking flow/alert analytics on SSH key provisioning and isolates gigabit capture performance risks.
   - When Phase 7 (`6B`) is built: use dedicated `UNIFI_SSH_HOST`, `UNIFI_SSH_USER=root`, `UNIFI_SSH_KEY_PATH`, default `snaplen=128`, enforce 1 active capture per interface, and provide **both** a bounded backend-parsed JSON packet feed (max 5,000 rows) and raw `.pcap` download.
2. **Database Engine:**
   - Continue using **SQLite (`node:sqlite`, `data/unifi_history.db`)** with `004_phase6_flows_alerts.sql` (and a matching `004_phase6_timescaledb.sql` production mirror), matching Phases 3–5.
3. **Retention & Write Protection:**
   - **7-day default retention** (`FLOW_RETENTION_DAYS=7`, configurable via env) + **hard cap of 250,000 rows** (`FLOW_MAX_ROWS=250000`) on `traffic_flows`, enforced after each sync batch via `DELETE` of oldest records.
   - Deduplicate flows by UniFi flow `id` (`PRIMARY KEY` + `INSERT OR IGNORE`).
4. **Route & Table Alignment with Phases 1–5:**
   - Enhance existing Phase 4 routes (`/traffic/top-talkers`, `/traffic/applications`, `/traffic/clients/:id`) and Phase 5 `/inventory/devices/:id` rather than creating duplicate routes.
   - Wire existing `/security/alerts` (`AlertsPage.tsx`) to real `alert_rules`, `alert_events`, and `system_log_events` instead of mock alerts.
   - Add `/traffic/flows` (`TrafficFlowsPage.tsx`) and `/security/audit` (`SystemLogPage.tsx`).

---

## 3. Locked Database Schema (`004_phase6_flows_alerts.sql`)

```sql
-- Phase 6: v2 Traffic Flows, Top Statistics, System Log & Alerting (SQLite)

CREATE TABLE IF NOT EXISTS traffic_flows (
  flow_id          TEXT PRIMARY KEY,          -- UniFi v2 flow UUID
  site_id          TEXT NOT NULL,
  observed_at_utc  TEXT NOT NULL,             -- UTC timestamp from flow or sync
  action           TEXT,                      -- allowed | blocked
  direction        TEXT,                      -- local | outbound | inbound
  client_mac       TEXT,
  client_ip        TEXT,
  client_name      TEXT,
  dst_ip           TEXT,
  dst_port         INTEGER,
  dst_domain       TEXT,
  dst_zone         TEXT,
  app_id           INTEGER,
  app_name         TEXT,
  category_id      INTEGER,
  category_name    TEXT,
  policy_name      TEXT,
  flow_count       INTEGER,
  rx_bytes         INTEGER,                   -- NULL when v2 flow omits byte count
  tx_bytes         INTEGER
);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_time ON traffic_flows(observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_client ON traffic_flows(client_mac, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_app ON traffic_flows(app_id, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS traffic_flow_stats_snapshots (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  observed_at_utc  TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  period           TEXT NOT NULL,             -- e.g. DAY
  stats_json       TEXT NOT NULL              -- top_all_traffic_by_application, top_all_count_by_client, regions, etc.
);
CREATE INDEX IF NOT EXISTS idx_flow_stats_site_time ON traffic_flow_stats_snapshots(site_id, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS subsystem_health_samples (
  time             TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  subsystem        TEXT NOT NULL,             -- wan | wlan | lan | www
  status           TEXT,
  rx_bytes_per_sec REAL,
  tx_bytes_per_sec REAL,
  num_user         INTEGER,
  num_guest        INTEGER,
  num_iot          INTEGER,
  PRIMARY KEY (time, site_id, subsystem)
);

CREATE TABLE IF NOT EXISTS system_log_events (
  event_id         TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  occurred_at_utc  TEXT NOT NULL,
  category         TEXT,                      -- CLIENT_DEVICES | SECURITY | SYSTEM | ...
  event_type       TEXT,
  severity         TEXT,
  message          TEXT,
  parameters_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_syslog_time ON system_log_events(occurred_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_syslog_cat ON system_log_events(category, occurred_at_utc DESC);

CREATE TABLE IF NOT EXISTS alert_rules (
  rule_id          TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  metric_type      TEXT NOT NULL,             -- blocked_flow_spike | device_offline | wan_utilization | high_cpu
  threshold_value  REAL NOT NULL,
  window_minutes   INTEGER NOT NULL DEFAULT 5,
  severity         TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  enabled          INTEGER NOT NULL DEFAULT 1,
  updated_at_utc   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id          TEXT NOT NULL REFERENCES alert_rules(rule_id) ON DELETE CASCADE,
  site_id          TEXT NOT NULL,
  severity         TEXT NOT NULL,
  title            TEXT NOT NULL,
  target           TEXT,
  detail_json      TEXT,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  owner            TEXT,
  first_seen_utc   TEXT NOT NULL,
  last_seen_utc    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_events_status ON alert_events(status, last_seen_utc DESC);
```

*(Note: `rx_bytes` and `tx_bytes` stay `NULL` if a v2 flow object only reports `count` and does not expose byte counters — displaying `Not collected` rather than `0`.)*

---

## 4. Collector & Endpoint Specification

### 4.1 Collector Job (`flow_and_alert_sync`, every `60s`)
- Independent scheduled job in `backend/flow_sync.mjs` (never blocks Integration API or Phase 5 Inventory jobs):
  1. `GET stat/health` → store `subsystem_health_samples`
  2. `GET v2/api/site/{site}/traffic-flow-latest-statistics?period=DAY&top=30` → store `traffic_flow_stats_snapshots`
  3. `POST v2/api/site/{site}/traffic-flows` (window = `lastSync - 60s` to `now`, paginated) → resolve `app_id`/`category_id` names from Phase 4 `dpi_applications` & `dpi_categories` tables → `INSERT OR IGNORE` into `traffic_flows` → prune by `FLOW_RETENTION_DAYS` & `FLOW_MAX_ROWS`
  4. `POST v2/api/site/{site}/system-log/all` → `INSERT OR IGNORE` into `system_log_events`
  5. Evaluate `alert_rules` (offline devices, blocked-flow spikes, gateway CPU > threshold) → upsert/cooldown `alert_events`

### 4.2 Backend Endpoints (`/api/v1`)

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/v1/traffic/flows` | Paginated, filtered `traffic_flows` (`from`, `to`, `action`, `client_mac`, `app_id`, `category_id`, `limit`, `offset`) |
| `GET` | `/api/v1/traffic/overview` *(enhanced)* | Adds `subsystem_health` (`stat/health`) & `flow_stats` (`top_all_traffic_by_application`, regions, blocked counts) |
| `GET` | `/api/v1/traffic/top-talkers` *(enhanced)* | Merges `top_all_count_by_client` & `top_blocked_count_by_client` + flow counts alongside `Not collected` note where bytes are absent |
| `GET` | `/api/v1/traffic/applications` *(enhanced)* | Populates real app & category counts from `traffic_flows` + `traffic_flow_stats_snapshots` |
| `GET` | `/api/v1/traffic/clients/:id` *(enhanced)* | Adds recent `traffic_flows` and `system_log_events` for that client MAC |
| `GET` | `/api/v1/security/system-log` | Searchable `system_log_events` (`category`, `from`, `to`, `limit`) |
| `GET` / `POST` | `/api/v1/alerts` *(enhanced)* | Lists `alert_events` + supports `acknowledge` / `resolve` workflow actions |
| `GET` / `PUT` | `/api/v1/alerts/rules` | View and update `alert_rules` thresholds |
| `GET` | `/api/v1/diagnostics/flows` | Flow sync run status, row count vs `FLOW_MAX_ROWS`, retention cutoff, and v2 endpoint health |

---

## 5. Module & Frontend Breakdown

### Backend Modules
- `backend/unifi_local.mjs` — Add `requestV2(method, path, body)`, `getHealth()`, `getTrafficFlowStats(period, top)`, `getTrafficFlows({ timestampFrom, timestampTo, pageSize, pageNumber })`, `getSystemLog({ timestampFrom, timestampTo, pageSize, pageNumber })`.
- `backend/db/migrations/004_phase6_flows_alerts.sql` + `004_phase6_timescaledb.sql`.
- `backend/flow_sync.mjs` — Scheduled 60s v2 flow + system-log + alert-rule evaluation + retention pruning.
- `backend/db/sqlite_store.mjs` & `backend/server.mjs` — Flow/syslog/alert queries and routes.

### Frontend Pages
- `TrafficFlowsPage.tsx` (`/traffic/flows`) — Filterable table of allowed/blocked flows (`action`, client, destination IP/domain/port, application, category, policy, count/bytes).
- `SystemLogPage.tsx` (`/security/audit`) — Searchable UniFi controller event & audit log (`CLIENT_DEVICES`, `SECURITY`, etc.).
- `AlertsPage.tsx` (`/security/alerts`, enhanced) — Real `alert_events` + Acknowledge/Resolve actions + editable `alert_rules` thresholds.
- Existing `TrafficOverviewPage`, `TopTalkersPage`, `ApplicationsPage`, and `ClientTrafficDetailsPage` automatically display the newly populated v2 flow/application/client statistics while keeping `Not collected` for any absent byte counters.
