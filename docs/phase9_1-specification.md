# Phase 9.1 Specification — Performance and Independent Scroll Layout

**Project:** UniFi Network Monitor  
**Primary Areas:** Application Shell Layout, Backend Caching & Compression, SQLite/Query Optimization, Frontend Query & Bundle Architecture, Performance Observability

---

## 1. Objective

Deliver two foundational architectural improvements across the application:

1. **Independent sidebar and main scrolling (Part A):** Confine scrolling to dedicated sidebar (`data-scroll-region="sidebar"`) and main content (`data-scroll-region="main"`) containers inside a viewport-locked (`100dvh`) shell so window scrolling is eliminated and navigation behaves cleanly across desktop, tablet, mobile drawer, collapsed rail, and keyboard navigation.
2. **Faster API data and frontend responsiveness (Part B):** Eliminate live UniFi Integration API calls on read-heavy request paths when collector snapshots exist in the local store, eliminate unindexed `LOWER()` joins on raw flow reads, add built-in response caching with single-flight coalescing, `ETag` (`304 Not Modified`), `Cache-Control`, `Server-Timing`, gzip/deflate compression, route/chart code splitting, and Diagnostics performance observability.

---

## 2. Part A — Independent Sidebar and Main Scrolling

### 2.1 Shell & Scroll Containers
- Root shell fills the viewport height (`h-[100dvh] overflow-hidden`) so the document window never scrolls (`window.scrollY === 0`).
- Desktop sidebar fixes its top brand header and bottom footer control (`shrink-0`), while only its `<nav>` (`data-scroll-region="sidebar"`) scrolls with `min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]`.
- TopBar remains fixed (`shrink-0`) above the main region.
- Main container renders `<main data-scroll-region="main" className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable] p-4 md:p-6">`.
- `PageHeader` uses sticky positioning inside the main scroll region so the active page heading stays accessible during scroll without blocking inner table sticky headers.

### 2.2 Route Transitions, Collapsed Rail & Mobile Drawer
- **Route transitions:** Save scroll offsets by `location.key`. On forward/push navigation, reset `main.scrollTop = 0`; on `POP` (browser back/forward), restore the saved scroll offset. Move keyboard focus (`preventScroll: true`) to the primary `<h1>` heading when navigating routes.
- **Active sidebar reveal:** Automatically scroll the active navigation item (`aria-current="page"`) into view (`block: "nearest"`) when the route or auth state changes.
- **Collapsed rail tooltips:** Render hover/focus tooltips via fixed portal positioning outside the clipped scroll container (`data-scroll-region="sidebar"`).
- **Mobile navigation drawer:** Render inside an overlay whose inner navigation scrolls independently (`overscroll-contain`), trap `Tab` / `Shift+Tab` keyboard focus inside the dialog while open, close on `Escape`, and restore focus to the mobile menu trigger button on close.
- **Window scroll audit:** Zero `window.scrollTo` / `window.scrollY` dependencies in application code.

---

## 3. Part B — Backend & Frontend Performance Architecture

### 3.1 Backend Optimization & Caching
- **No external dependencies:** Built using Node.js built-ins (`node:zlib`, `node:crypto`, `node:perf_hooks`, `node:sqlite`).
- **Response Cache (`backend/cache.mjs`):**
  - Bounded in-memory TTL store with per-resource TTL ceilings strictly at or below collector refresh intervals:
    - Live overview / devices / clients: `5s`
    - Dashboard aggregates / top lists: `15s`–`30s`
    - Traffic & flow lists: `30s`
    - Inventory (devices, networks, VLANs, ports, clients): `60s`
    - Reports / validation summaries: `300s` (or `5s`–`30s` when parameterized)
  - **Single-flight request coalescing:** Concurrent identical in-flight requests share a single underlying computation/promise.
  - **Conditional GET (`ETag` / `If-None-Match`):** Deterministic strong/weak entity tags derived from serialized response bytes; matching `If-None-Match` returns `304 Not Modified`.
  - **Strict data integrity:** Cached entries preserve `null` values (`Not collected`) verbatim; non-2xx error responses are never cached.
  - **Collector-backed snapshots:** Update `ScheduledCollector` to expose in-memory + SQLite snapshots for `/api/v1/overview`, `/api/v1/devices`, `/api/v1/clients`, `/api/v1/networks`, and `/api/v1/networks/sites` so normal page loads execute zero live UniFi HTTP round-trips when background collection has populated state (with fallback to cached live fetch if empty or `?fresh=1`).
  - **Raw flow query fix:** Remove unindexed `LOWER(ca.mac) = LOWER(tf.client_mac)` joins from `OverviewTopUsageService.loadRawRecords` in favor of preloaded in-memory maps, omit destination columns on aggregate summary queries, and quantize sliding preset time windows in cache keys so hits succeed across consecutive requests.
  - **Pagination guard:** Respect `limit` and `offset` on `/api/v1/inventory/clients` while retaining existing array response envelope when unspecified or for smaller lists, and compress HTTP payloads with `gzip`/`deflate` when accepted by `Accept-Encoding`.

### 3.2 SQLite Tuning & Observability (`backend/server_timing.mjs`)
- Configure SQLite PRAGMAs on open: `journal_mode = WAL`, `synchronous = NORMAL`, `cache_size = -64000`, `temp_store = MEMORY`, `foreign_keys = ON`, `busy_timeout = 5000`.
- Record per-request `Server-Timing` metrics (`total`, `db`, `unifi`, `serialize`, `cache`) on `/api/v1/*` responses.
- Track per-endpoint p50/p95 latencies, cache hit/miss/coalesced counters, slow requests (`> 300ms`), and periodic `monitorEventLoopDelay` metrics (`GET /api/v1/diagnostics/performance`).

### 3.3 Frontend Optimization & Performance Panel
- Configure shared TanStack `QueryClient` defaults (`staleTime: 10_000`, `refetchOnWindowFocus: false`, background `refetchIntervalInBackground: false` so polling pauses when hidden).
- Wrap route pages cleanly with `React.lazy` + `Suspense` route-level splitting and ECharts chunk isolation in Vite build so initial JS bundle is compact.
- Add sidebar link hover/focus query prefetching and skeleton placeholders.
- Add **Performance** tab/view (`DIAGNOSTICS_SECTION_TABS` -> `/diagnostics/performance`) displaying endpoint p50/p95 breakdown, cache hit ratio, slow request log, and event-loop lag.

---

## 4. Performance Budgets & Verification Targets

- Live / dashboard read endpoints: `p95 <= 100ms` (with zero live UniFi calls in the request path once snapshots are active).
- 24-hour top usage / aggregate queries on `250,000+` flows: `p95 <= 300ms`.
- Paged list queries (`15`–`50` rows): `p95 <= 150ms`.
- Initial page load API calls: `<= 6` per route.
- Before/after metrics recorded in `docs/performance-baseline.md`.
