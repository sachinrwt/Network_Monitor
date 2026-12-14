import { monitorEventLoopDelay, performance } from "node:perf_hooks";

const MAX_SAMPLES_PER_ROUTE = 120;
const MAX_SLOW_REQUESTS = 50;
const DEFAULT_SLOW_THRESHOLD_MS = 300;

function percentile(sorted, pct) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((pct / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

export function normalizeRouteKey(pathname) {
  if (!pathname) return "/";
  if (pathname.startsWith("/api/v1/overview/top-usage/users/")) {
    return "/api/v1/overview/top-usage/users/:clientId";
  }
  if (pathname.startsWith("/api/v1/websites/") && pathname.endsWith("/clients")) {
    return "/api/v1/websites/:domain/clients";
  }
  if (pathname.startsWith("/api/v1/websites/") && pathname !== "/api/v1/websites/summary" && pathname !== "/api/v1/websites/rules") {
    return "/api/v1/websites/:domain";
  }
  if (pathname.startsWith("/api/v1/clients/") && pathname.endsWith("/websites")) {
    return "/api/v1/clients/:clientId/websites";
  }
  if (pathname.startsWith("/api/v1/inventory/devices/")) {
    return "/api/v1/inventory/devices/:id";
  }
  if (pathname.startsWith("/api/v1/inventory/lifecycle/")) {
    return "/api/v1/inventory/lifecycle/:deviceId";
  }
  if (pathname.startsWith("/api/v1/packets/sessions/")) {
    return "/api/v1/packets/sessions/:id";
  }
  if (pathname.startsWith("/api/v1/alerts/")) {
    return "/api/v1/alerts/:id";
  }
  if (pathname.startsWith("/api/v1/custom-apps/")) {
    return "/api/v1/custom-apps/:id";
  }
  return pathname;
}

export class RequestTiming {
  constructor() {
    this.startedAt = performance.now();
    this.dbMs = 0;
    this.unifiMs = 0;
    this.serializeMs = 0;
    this.cacheStatus = "BYPASS";
  }

  addDb(ms) {
    if (Number.isFinite(ms) && ms > 0) this.dbMs += ms;
  }

  addUnifi(ms) {
    if (Number.isFinite(ms) && ms > 0) this.unifiMs += ms;
  }

  addSerialize(ms) {
    if (Number.isFinite(ms) && ms > 0) this.serializeMs += ms;
  }

  setCacheStatus(status) {
    this.cacheStatus = status || "BYPASS";
  }

  totalMs() {
    return Math.max(0.01, performance.now() - this.startedAt);
  }

  toHeaderValue() {
    const total = this.totalMs();
    return [
      `db;dur=${this.dbMs.toFixed(1)}`,
      `unifi;dur=${this.unifiMs.toFixed(1)}`,
      `serialize;dur=${this.serializeMs.toFixed(1)}`,
      `total;dur=${total.toFixed(1)};desc="${this.cacheStatus}"`,
    ].join(", ");
  }
}

export class PerformanceTracker {
  constructor({ slowThresholdMs = DEFAULT_SLOW_THRESHOLD_MS, enableLoopMonitor = true } = {}) {
    this.slowThresholdMs = slowThresholdMs;
    this.routes = new Map();
    this.slowRequests = [];
    this.loopDelay = null;
    if (enableLoopMonitor) {
      try {
        this.loopDelay = monitorEventLoopDelay({ resolution: 20 });
        this.loopDelay.enable();
      } catch {
        this.loopDelay = null;
      }
    }
  }

  close() {
    if (this.loopDelay) {
      try {
        this.loopDelay.disable();
      } catch {
        // ignore
      }
    }
  }

  record(pathname, timing, { statusCode = 200, bytes = 0, method = "GET" } = {}) {
    const route = `${method} ${normalizeRouteKey(pathname)}`;
    const totalMs = timing.totalMs();

    let bucket = this.routes.get(route);
    if (!bucket) {
      bucket = {
        route,
        count: 0,
        cacheHits: 0,
        totals: [],
        dbSum: 0,
        unifiSum: 0,
        serializeSum: 0,
        lastBytes: 0,
        lastStatus: statusCode,
      };
      this.routes.set(route, bucket);
    }

    bucket.count += 1;
    if (timing.cacheStatus === "HIT" || timing.cacheStatus === "COALESCED") {
      bucket.cacheHits += 1;
    }
    bucket.totals.push(totalMs);
    if (bucket.totals.length > MAX_SAMPLES_PER_ROUTE) {
      bucket.totals.shift();
    }
    bucket.dbSum += timing.dbMs;
    bucket.unifiSum += timing.unifiMs;
    bucket.serializeSum += timing.serializeMs;
    bucket.lastBytes = bytes;
    bucket.lastStatus = statusCode;

    if (totalMs > this.slowThresholdMs) {
      this.slowRequests.unshift({
        recorded_at: new Date().toISOString(),
        route,
        total_ms: Number(totalMs.toFixed(1)),
        db_ms: Number(timing.dbMs.toFixed(1)),
        unifi_ms: Number(timing.unifiMs.toFixed(1)),
        serialize_ms: Number(timing.serializeMs.toFixed(1)),
        cache_status: timing.cacheStatus,
        status_code: statusCode,
      });
      if (this.slowRequests.length > MAX_SLOW_REQUESTS) {
        this.slowRequests.length = MAX_SLOW_REQUESTS;
      }
    }
  }

  getReport(cache) {
    const routes = [...this.routes.values()]
      .map((b) => {
        const sorted = [...b.totals].sort((a, c) => a - c);
        return {
          route: b.route,
          count: b.count,
          p50_ms: percentile(sorted, 50),
          p95_ms: percentile(sorted, 95),
          avg_db_ms: Number((b.dbSum / b.count).toFixed(2)),
          avg_unifi_ms: Number((b.unifiSum / b.count).toFixed(2)),
          avg_serialize_ms: Number((b.serializeSum / b.count).toFixed(2)),
          cache_hit_pct: Number(((b.cacheHits / b.count) * 100).toFixed(1)),
          last_bytes: b.lastBytes,
          last_status: b.lastStatus,
        };
      })
      .sort((a, b) => b.p95_ms - a.p95_ms);

    const eventLoop = this.loopDelay
      ? {
          mean_ms: Number((this.loopDelay.mean / 1e6).toFixed(2)),
          p95_ms: Number((this.loopDelay.percentile(95) / 1e6).toFixed(2)),
          max_ms: Number((this.loopDelay.max / 1e6).toFixed(2)),
        }
      : { mean_ms: null, p95_ms: null, max_ms: null };

    return {
      slow_threshold_ms: this.slowThresholdMs,
      routes,
      cache: cache ? cache.getStats() : null,
      event_loop: eventLoop,
      slow_requests: this.slowRequests,
    };
  }
}
