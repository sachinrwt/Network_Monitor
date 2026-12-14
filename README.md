# UniFi Network Monitor

Monitoring application for UniFi Dream Machine Pro / Pro Max using the **Official UniFi Integration API (`X-API-Key`)**, persistent SQLite time-series storage (with a PostgreSQL + TimescaleDB production schema), and a React + TypeScript + ECharts frontend.

## Current Phases Implemented

- **Phase 1 — UniFi API Integration:** Live sites, devices, clients, networks, and gateway uplink stats via `X-API-Key` only (no local UniFi username/password required).
- **Phase 2 — Data Validation & Accuracy:** Paginated reconciliation (`api_total_count` vs `unique_normalized_count`), duplicate ID detection, explicit WAN bit/s → byte/s normalization, stale heartbeat detection, null-safe **Not collected** handling, and `/diagnostics`.
- **Phase 3 — Historical Monitoring & Time-Series Analytics:** Scheduled collector (`15s` WAN, `30s` device metrics & client snapshots, `5m` network inventory), idempotent SQLite persistence (`data/unifi_history.db`), status transition tracking, historical API endpoints, and UI pages:
  - `/analytics/history` — Historical Analytics (WAN RX/TX & connected clients over `15m`–`30d`)
  - `/devices/history` — Device CPU/Memory trends & Online/Offline transition timeline
  - `/diagnostics/collector` — Collector Health, duplicate-prevention stats, retries, and run history

- **Phase 4 — Network Traffic Analysis & Application Visibility:** API capability matrix (`v11.1.61`), synced DPI reference catalog, gateway/AP uplink throughput, delta/counter-reset engine, and `/traffic`, `/traffic/top-talkers`, `/traffic/applications`, `/traffic/clients/:id`, `/diagnostics/traffic`.
- **Phase 5 — Network Inventory, VLAN & Device Intelligence:** Dual-auth model adding local controller session cookie + `X-CSRF-Token` client (`UNIFI_LOCAL_USER` / `UNIFI_LOCAL_PASS`), `stat/*` capability probe, switch ports, LLDP + uplink topology tree/graph, VLAN mapping, client AP/port associations, change log, and `/inventory/*` + `/diagnostics/inventory`.

## Configuration (`.env`)

```env
UNIFI_HOST=https://172.17.30.1
UNIFI_API_KEY=<your-integration-api-key>
# Set to false for default self-signed console certs in local dev,
# or provide a path to the pinned PEM certificate in production.
UNIFI_VERIFY_TLS=false

# Phase 5: Dedicated local read-only controller account (for stat/device, stat/sta, rest/networkconf)
UNIFI_LOCAL_BASE_URL=https://172.17.30.1
UNIFI_LOCAL_SITE=default
UNIFI_LOCAL_USER=monitor
UNIFI_LOCAL_PASS=<your-local-readonly-password>
# Optional SHA-256 certificate fingerprint pinning
# UNIFI_CERT_FINGERPRINT=AA:BB:...

# Optional Phase 3-5 collector & storage overrides
HISTORY_DB_PATH=./data/unifi_history.db
COLLECT_WAN_INTERVAL_SEC=15
COLLECT_METRICS_INTERVAL_SEC=30
COLLECT_INVENTORY_INTERVAL_SEC=300
COLLECT_INVENTORY_SYNC_SEC=300
```

## Running Locally (Node.js 22+/26 + Vite)

1. Start the backend + scheduled collector:
   ```bash
   node backend/server.mjs
   ```
2. Start the frontend (`frontend/.env` uses `VITE_USE_MOCKS=false` to proxy `/api` to `127.0.0.1:8000`):
   ```bash
   cd frontend
   npm install
   npm run dev -- --host 127.0.0.1 --port 5175
   ```
3. Open `http://127.0.0.1:5175/`.

## Database Schemas & Retention

- **Active local persistent store:** [001_sqlite_schema.sql](backend/db/migrations/001_sqlite_schema.sql) via built-in `node:sqlite`.
- **Production PostgreSQL + TimescaleDB schema:** [001_timescaledb_schema.sql](backend/db/migrations/001_timescaledb_schema.sql).
- **Retention:** `HistoryStore.applyRetention({ wanDays, deviceDays, clientDays, runsDays, dryRun })` supports configurable dry-run and deletion; retention deletion is not enabled automatically until your policy is approved.

## Verification & Tests

```bash
# Backend unit, validation, collector, DB, and HTTP API tests
node --test backend/tests/*.test.mjs

# Frontend production build & Vitest suite
cd frontend
npm run build
npm test
```
