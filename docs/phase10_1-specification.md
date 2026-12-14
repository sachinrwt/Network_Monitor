# Phase 10.1 Specification — Overview: Top 10 Applications & Top 10 Users (with Flow Accuracy, Coverage & Hourly Rollups)

**Status:** Approved for Implementation  
**Phase:** 10.1 (including Phase 10.2 Flow Accuracy, Flow Coverage, and Hourly Rollup prerequisites)  
**Prerequisites:** Phases 1–10 implemented  
**Primary Areas:** Backend SQLite / Rollups / Flow Sync / RBAC, Overview Navigation & Top Usage Dashboard

---

## 1. Purpose

Provide an operational **Top Applications & Users** overview screen under the **Overview** navigation group (`/overview/top-usage`) that ranks the ten busiest applications and ten most active users (UniFi clients) with visual charts, cross-filtering, and exact tables.

Because ranking accuracy depends directly on stored flow counters, WAN coverage comparison, and historical availability beyond raw flow retention, this phase also implements three prerequisite items from Phase 10.2:

1. **Flow accuracy (`traffic_flows` upsert):** Update long-running or re-synced flows (`ON CONFLICT(flow_id) DO UPDATE`) keeping monotonic maximum byte counters (`rx_bytes`, `tx_bytes`, `packets_rx`, `packets_tx`, `flow_count`, `duration_ms`) rather than dropping updates via `INSERT OR IGNORE`.
2. **Flow coverage (`flow_coverage_pct`):** Compare total flow bytes against integrated gateway WAN bytes (`wan_metrics`) over the same time window, and expose coverage diagnostics on `/api/v1/diagnostics/flows` as well as `/api/v1/overview/top-usage`.
3. **Hourly rollups (`traffic_flow_rollups_hourly`, `client_traffic_hourly`):** Compute and maintain idempotent 90-day hourly rollups during flow sync and automatically fall back to hourly rollups when the requested window extends beyond raw flow retention.

---

## 2. Architecture & Data Semantics

### 2.1 Meaning of "User"
A **user** represents a UniFi client device identified by its canonical `client_id` (lowercase MAC / client record key). A person using multiple devices appears once per device; UI headings and tooltips label this explicitly as **Users (clients)**.

### 2.2 Flow-Duration Attribution
- For raw `traffic_flows` rows with `duration_ms > 0`:
  - `end_ms = Date.parse(observed_at_utc)`
  - `start_ms = end_ms - duration_ms`
  - For any requested window or time bucket `[b_start, b_end)`, the attributed share is `overlap(start_ms, end_ms, b_start, b_end) / duration_ms`.
  - Both ranking totals and time-series buckets integrate over `[from, to)` so time-series bucket sums match window totals accurately.
- For flows where `duration_ms` is `null` or `<= 0`, 100% of bytes are attributed to the record's `observed_at_utc` timestamp bucket.

### 2.3 WAN Flow Coverage Calculation
- `flow_bytes`: total attributed flow bytes (`rx_bytes + tx_bytes`) in `[from, to)`.
- `wan_bytes`: sum over active 60-second (for windows `<= 6h`) or 300-second (`> 6h`) `wan_metrics` buckets of `(AVG(rx_bytes_per_second) + AVG(tx_bytes_per_second)) * bucket_seconds`.
- When zero `wan_metrics` samples exist in the window, `wan_bytes = null` and `flow_coverage_pct = null` (displayed as **Not collected**, never zero or synthetic).
- Otherwise, `flow_coverage_pct = round((flow_bytes / wan_bytes) * 100, 1)`.

### 2.4 Fallback to Hourly Rollups
- If raw `traffic_flows` exist in `[from, to)` and the requested `from` falls within raw flow coverage (`from >= oldest_flow_at` or raw flows cover the window), serve `resolution: "flow"`.
- If `traffic_flows` have been pruned for the requested window (older ranges up to 90 days) and `traffic_flow_rollups_hourly` / `client_traffic_hourly` contain records, serve `resolution: "hourly_rollup"` with `bucket_seconds = 3600` (or coarser for 30d+ spans).
- If neither table contains records for the window, return `resolution: "unavailable"` with empty arrays and `null` totals (displayed as **Not collected**).

### 2.5 Units & Integrity
- Backend APIs always return **raw byte counts**.
- Frontend views format bytes to **decimal MB (`1 MB = 1,000,000 bytes`)** via the shared `formatBytesToMb` utility from Phase 10, summing raw values before rounding.
- Traffic beyond the top `limit` entries is aggregated into `other_applications` / `other_users` (`"Other"`) so percentages sum to `100%`.

---

## 3. Database Migration (`008_phase10_1_rollups_and_indexes`)

Paired SQLite (`008_phase10_1_rollups_and_indexes.sql`) and TimescaleDB (`008_phase10_1_rollups_and_indexes_timescaledb.sql`) migrations:
- Composite indexes on `traffic_flows` (`(site_id, observed_at_utc DESC)`, `(category_id, app_id, observed_at_utc DESC)`).
- `traffic_flow_rollups_hourly`: `(hour_utc, site_id, client_mac, category_key, app_key, vlan_id)` primary key, `app_name`, `category_name`, `network_name`, `rx_bytes`, `tx_bytes`, `flow_count`, `blocked_flows`, `updated_at_utc`. Retention: 90 days.
- `client_traffic_hourly`: `(hour_utc, site_id, client_mac)` primary key, `client_name`, `client_ip`, `vlan_id`, `network_name`, `rx_bytes`, `tx_bytes`, `flow_count`, `blocked_flows`, `top_app_name`, `updated_at_utc`. Retention: 90 days.

Hourly rollup refresh recomputes only affected `hour_utc` buckets from `traffic_flows` using `ON CONFLICT DO UPDATE` so monotonic updates to active flows never double-count hourly totals.

---

## 4. Backend Endpoints & Authorization

### 4.1 `GET /api/v1/overview/top-usage`
Query params:
- `range`: `1h` | `6h` | `24h` | `7d` | `30d` | `90d` (default `24h`) or explicit `from` / `to` ISO timestamps (validated, max 90 days)
- `metric`: `total` | `rx` | `tx` (default `total`)
- `network`: optional VLAN ID or network filter
- `app`: optional application ID (`app_id` or `app_name`) to cross-filter users
- `client`: optional `client_id` / MAC to cross-filter applications
- `siteId`: site scope (`default`, stored site ID, or `all`)
- `limit`: integer 1..25 (default `10`)

Authorization rule:
- `applications`, `other_applications`, `app_series`, `totals`, `coverage`, and `resolution` are visible to any Overview role.
- `users`, `other_users`, `user_series`, and `user_app_matrix` require `investigator` or `administrator`. Other roles (such as `viewer` and `network_operator`) receive `null` for those fields and `users_restricted: true`.
- Response cache TTL: 30 seconds keyed by query parameters and role visibility tier (`admin_investigator` vs `restricted`).

### 4.2 `GET /api/v1/overview/top-usage/users/:clientId`
- Requires `investigator` or `administrator` (enforced in backend with HTTP `403` for other roles).
- Returns per-user summary, `series` (download/upload buckets), `app_mix` (for donut), `hour_heatmap` (day × hour of day byte matrix), `top_destinations` (domains/IPs + blocked flow counts).

### 4.3 Extended `GET /api/v1/diagnostics/flows`
Adds:
- `oldest_flow_at`, `newest_flow_at`
- `ingest_rate_per_hour`, `effective_retention_hours`, `pruned_by` (`time` | `row_cap` | `none`)
- `flow_coverage_24h` (`flow_bytes`, `wan_bytes`, `flow_coverage_pct`)
- `hourly_rollup_rows`, `client_hourly_rows`, `oldest_rollup_at`, `rollup_retention_days`

---

## 5. Frontend UI & Navigation

- Add `Top Applications & Users` (`/overview/top-usage`) under **Overview** in `frontend/src/lib/navigation.ts` (`permission: "view_overview"`).
- Add `"View all →"` links on Dashboard Top Applications and Top Clients widgets to `/overview/top-usage`.
- Page layout:
  1. **Controls bar:** range selector (`1h`, `6h`, `24h`, `7d`, custom start/end inside retention), metric (`total`, `rx`, `tx`), VLAN/network dropdown, active app/client filter chips, manual Refresh, and `DataFreshnessBadge`.
  2. **Summary strip:** Total Traffic (MB), Top 10 Apps Share (%), Top 10 Users Share (%) (or Restricted for non-investigator/admin roles), Flow Coverage (%), and Data Source (`Raw Flows` vs `Hourly Rollups` vs `Unavailable`).
  3. **Top 10 Applications section:** horizontal bar ranking chart, category share donut (+ "Other"), stacked area over time (+ "Other"), **View as table** toggle, and exact Applications table (linking app names to `/traffic/applications?app=...`).
  4. **Top 10 Users (clients) section** (replaced with clear restricted notice when role lacks user access): horizontal stacked RX/TX bars, small-multiple user activity timelines, User × Application heatmap, **View as table** toggle, and exact Users table (linking user names to `/traffic/clients/:id`).
  5. **Selected User Panel:** inline detail card (slide-over drawer on mobile) showing RX/TX time series, user app mix donut, hour-of-day activity heatmap, and top destinations + blocked flows + Client Traffic Details link.
- Accessibility: keyboard focusable bars/cells/timelines, color-blind-safe palette paired with numeric labels, **View as table** toggle on every chart group, `:focus-visible`, and `prefers-reduced-motion`.

---

## 6. Explicit Exclusions

- No changes to UniFi authentication or live capture engines.
- No new npm visualization/backend packages (reuses existing ECharts and `node:sqlite`).
- No removal of Phase 1–10 tests or routes.
