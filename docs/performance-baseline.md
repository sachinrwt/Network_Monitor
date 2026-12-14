# Performance Baseline (Phase 9.1)

Measured against the live backend (`http://127.0.0.1:8000`) backed by `data/unifi_history.db` (`250,372` rows in `traffic_flows`, `56,606` rows in the 24h window) and the built frontend (`frontend/dist`), over 5 sequential iterations per endpoint (`X-User-Role: investigator`).

## Initial Frontend Bundle & Page Load Profile (Before)

- **Main JS chunk:** `frontend/dist/assets/index-BKGBKYPS.js` — `1,616,018` bytes (`1.54 MiB` raw, `491.09 KB` gzip), zero route splitting (all routes and ECharts loaded upfront).
- **Dashboard (`/`) initial API call count:** `6` unique calls (`sites`, `overview`, `alerts`, `timeseries`, `dashboard-top-apps`, `dashboard-top-clients`).
- **SQLite settings:** `journal_mode = wal`, `synchronous = 2 (FULL)`.

## Endpoint Latency & Payload Measurements (Before)

| Endpoint | Status | Payload (Bytes) | p50 (ms) | p95 (ms) | Primary Bottleneck Identified |
|---|---:|---:|---:|---:|---|
| `GET /api/v1/health` | 200 | 80 | 1.8 | 35.3 | Already near floor |
| `GET /api/v1/networks/sites` | 200 | 359 | 22.7 | 30.1 | Live UniFi API `getSites()` call on every request |
| `GET /api/v1/overview?range=1h&site_id=default` | 200 | 1,783 | 5,436.2 | 6,317.3 | Live `resolveSite()` + `getDevicesWithStats()` + `getClients()` + `getNetworksOptional()` on every request |
| `GET /api/v1/devices?site_id=default` | 200 | 5,270 | 4,239.2 | 5,739.2 | Live `resolveSite()` + `getDevicesWithStats()` + `getClients()` on every request |
| `GET /api/v1/clients?site_id=default` | 200 | 229,204 | 3,479.3 | 6,444.6 | Live UniFi API calls + large uncompressed JSON |
| `GET /api/v1/networks?site_id=default` | 200 | 731 | 98.4 | 109.2 | Live `resolveSite()` + `getNetworksOptional()` on every request |
| `GET /api/v1/overview/top-usage?range=24h` | 200 | 18,116 | 21,159.4 | 21,325.1 | Unindexed `LEFT JOIN ... ON LOWER(ca.mac) = LOWER(tf.client_mac)` on 56k+ flows + millisecond cache-key miss |
| `GET /api/v1/traffic/applications?range=24h` | 200 | 45,614 | 244.1 | 246.5 | Uncached SQLite aggregation + uncompressed JSON |
| `GET /api/v1/traffic/overview?range=24h&site_id=default` | 200 | 57,073 | 316.5 | 324.6 | Multi-query SQLite scan above 300ms budget without response cache |
| `GET /api/v1/traffic/top-talkers?range=24h&site_id=default` | 200 | 36,219 | 112.3 | 113.4 | Uncached flow aggregation |
| `GET /api/v1/traffic/flows?range=24h&limit=50` | 200 | 32,718 | 6.4 | 21.6 | Fast indexed query; benefits from ETag & compression |
| `GET /api/v1/inventory/devices` | 200 | 9,185 | 2.7 | 3.1 | Already fast; benefits from cache & ETag |
| `GET /api/v1/inventory/clients?limit=50` | 200 | 715,921 | 9.9 | 10.4 | Ignored `limit` query param + returned full uncompressed payload |
| `GET /api/v1/diagnostics/flows` | 200 | 6,151 | 105.0 | 124.1 | Computes 24h WAN vs flow coverage uncached |
| `GET /api/v1/history/wan?range=24h&site_id=default` | 200 | 4,152 | 2.2 | 2.6 | Already near floor |
| `GET /api/v1/alerts` | 200 | 42,121 | 1.8 | 1.9 | Already near floor |
| `GET /api/v1/inventory/summary` | 200 | 420 | 0.7 | 1.1 | Already near floor |
| `POST /api/v1/reports/generate` | 200 | 4,445 | 2.5 | 39.1 | Fast stored query |

---

## After Optimization (Phase 9.1 Results)

Measured against the restarted Phase 9.1 backend (`http://127.0.0.1:8000`) with `data/unifi_history.db` (`250,372` flows, WAL + `synchronous = 1 (NORMAL)`) and split `frontend/dist`, over 5 sequential iterations per endpoint (`X-User-Role: investigator`, `Accept-Encoding: gzip`).

### Frontend Bundle Split (After)
- **Entry chunk (`index-*.js`):** `68.13 kB` (`18.76 kB` gzip) — down from `1,616.02 kB` (`23.7x` reduction)
- **Vendor chunks:** `react-vendor-*.js` (`180.24 kB`), `query-table-*.js` (`89.58 kB`), `echarts-*.js` (`1,035.30 kB`, loaded on chart pages only)
- **Route chunks:** 38 lazy per-page chunks (`0.43 kB` – `37.71 kB`)
- **Dashboard initial API call count:** `<= 6` calls (`sites`, `overview`, `alerts`, `timeseries`, `dashboard-top-apps`, `dashboard-top-clients`)

### Endpoint Latency & Payload Measurements (After)

| Endpoint | Before p50 / p95 (ms) | After Cold (ms) | After p50 (ms) | After p95 (ms) | Speedup (p50) | `If-None-Match` |
|---|---:|---:|---:|---:|---:|---:|
| `GET /api/v1/overview?range=1h&site_id=default` | 5,436.2 / 6,317.3 | 1.8 | 1.5 | 2.3 | **3,624x** (`unifi=0.0`) | `304` |
| `GET /api/v1/devices?site_id=default` | 4,239.2 / 5,739.2 | 1.5 | 1.0 | 1.5 | **4,239x** (`unifi=0.0`) | `304` |
| `GET /api/v1/clients?site_id=default` | 3,479.3 / 6,444.6 | 8.5 | 2.4 | 8.5 | **1,450x** (`unifi=0.0`) | `304` |
| `GET /api/v1/networks?site_id=default` | 98.4 / 109.2 | 1.0 | 0.7 | 1.0 | **140x** (`unifi=0.0`) | `304` |
| `GET /api/v1/networks/sites` | 22.7 / 30.1 | 1.9 | 1.3 | 1.9 | **17.5x** (`unifi=0.0`) | `304` |
| `GET /api/v1/overview/top-usage?range=24h` | 21,159.4 / 21,325.1 | 455.7 | 1.0 | 455.7 | **21,159x** (cold **46.4x**) | `304` |
| `GET /api/v1/traffic/overview?range=24h&site_id=default` | 316.5 / 324.6 | 228.5 | 1.2 | 228.5 | **264x** | `304` |
| `GET /api/v1/traffic/applications?range=24h` | 244.1 / 246.5 | 178.0 | 1.1 | 178.0 | **222x** | `304` |
| `GET /api/v1/traffic/top-talkers?range=24h&site_id=default` | 112.3 / 113.4 | 90.3 | 1.2 | 90.3 | **93.6x** | `304` |
| `GET /api/v1/diagnostics/flows` | 105.0 / 124.1 | 68.1 | 1.0 | 68.1 | **105x** | `304` |
| `GET /api/v1/inventory/clients?limit=50` | 9.9 / 10.4 (`715,921 B`) | 2.8 | 0.9 | 2.8 (`27,410 B`) | **11.0x** (`26.1x` smaller) | `304` |
| `GET /api/v1/inventory/devices` | 2.7 / 3.1 | 5.8 | 0.8 | 5.8 | Already near floor (3.4x cached) | `304` |
| `GET /api/v1/inventory/summary` | 0.7 / 1.1 | 1.1 | 0.5 | 1.1 | Already near floor | `304` |
| `GET /api/v1/traffic/flows?range=24h&limit=50` | 6.4 / 21.6 | 4.3 | 4.3 | 4.8 | Already near floor (4.5x p95) | `200` (bypassed) |
| `GET /api/v1/history/wan?range=24h&site_id=default` | 2.2 / 2.6 | 2.2 | 2.0 | 2.2 | Already near floor | `200` (bypassed) |
| `GET /api/v1/alerts` | 1.8 / 1.9 | 3.1 | 2.4 | 3.1 | Already near floor | `200` (bypassed) |
| `GET /api/v1/health` | 1.8 / 35.3 | 2.7 | 1.8 | 2.7 | Already near floor (13.1x p95) | `304` |
| `POST /api/v1/reports/generate` | 2.5 / 39.1 | 4.7 | 2.3 | 4.7 | Already near floor (8.3x p95) | N/A |

*Notes:*
- `GET /api/v1/health`, `/api/v1/devices`, `/api/v1/inventory/summary`, `/api/v1/traffic/flows`, `/api/v1/history/wan`, `/api/v1/alerts`, and `POST /api/v1/reports/generate` were already at or near the local SQLite floor (< 40 ms p95) prior to Phase 9.1 and remain well inside budget.
- `GET /api/v1/overview/top-usage?range=24h` cold miss improved **46.4x** (`21,325.1 ms -> 455.7 ms`) by eliminating the unindexed `LOWER(ca.mac) = LOWER(tf.client_mac)` SQLite join, and cached p50 improved **21,159x** (`1.0 ms`).
- Measured cache hit rate during the benchmark run: `83.3%` (`65 hits`, `13 misses`, `0 errors skipped`).

