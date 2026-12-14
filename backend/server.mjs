import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, URL } from "node:url";
import zlib from "node:zlib";
import { CACHE_TTL_POLICY_MS, computeEtag, ResponseCache } from "./cache.mjs";
import { ScheduledCollector } from "./collector.mjs";
import { HistoryStore, resolveTimeWindow } from "./db/sqlite_store.mjs";
import { DnsResolverIngestor } from "./dns_ingestor.mjs";
import { loadRootEnv, parseVerifyTls } from "./env.mjs";
import { FlowSyncManager } from "./flow_sync.mjs";
import { InventorySyncManager } from "./inventory_sync.mjs";
import { OverviewTopUsageService } from "./overview_top_usage.mjs";
import { PacketCaptureManager } from "./packet_capture.mjs";
import {
  formatCsvReportInMb,
  normalizeFirewallPolicy,
  PHASE8_SECURITY_CAPABILITIES,
} from "./security.mjs";
import { PerformanceTracker, RequestTiming } from "./server_timing.mjs";
import { PHASE4_API_CAPABILITIES } from "./traffic.mjs";
import { UniFiLocalClient } from "./unifi_local.mjs";
import {
  buildOverviewFromIntegration,
  buildValidationReport,
  normalizeClients,
  normalizeDevices,
  normalizeSites,
  normalizeVlans,
  UniFiIntegrationClient,
} from "./unifi_integration.mjs";

const PORT = Number(process.env.BACKEND_PORT || 8000);
const HOST = process.env.BACKEND_HOST || "127.0.0.1";
const ENV_PATH = path.resolve(process.cwd(), ".env");

function buildMeta(source, observedAt, extra = {}) {
  const now = new Date().toISOString();
  return {
    from: extra.from ?? now,
    to: extra.to ?? now,
    interval: extra.interval ?? undefined,
    source,
    observed_at: observedAt,
    ingested_at: now,
    stale: Boolean(extra.stale),
    coverage: extra.coverage ?? "full",
    units: extra.units ?? undefined,
    next_cursor: null,
    has_more: false,
  };
}

function sendJson(res, statusCode, payload, { maxAgeSec = 0 } = {}) {
  const timing = res.__timing;
  const serT0 = performance.now();
  const jsonText = JSON.stringify(payload);
  const jsonBuf = Buffer.from(jsonText, "utf8");
  const etag = computeEtag(jsonBuf);
  const gzipBuf =
    res.__acceptsGzip && jsonBuf.length >= 1024 ? zlib.gzipSync(jsonBuf, { level: 6 }) : null;
  if (timing) timing.addSerialize(performance.now() - serT0);

  const cacheControl =
    statusCode >= 200 && statusCode < 300 && maxAgeSec > 0
      ? `private, max-age=${maxAgeSec}`
      : "no-store";

  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": cacheControl,
    ETag: etag,
    Vary: "Accept-Encoding",
  };
  if (timing) {
    headers["Server-Timing"] = timing.toHeaderValue();
  }

  if (
    res.__req?.method === "GET" &&
    statusCode >= 200 &&
    statusCode < 300 &&
    res.__req.headers?.["if-none-match"] === etag
  ) {
    res.writeHead(304, headers);
    res.end();
    res.__perfTracker?.record(res.__pathname || "/", timing, {
      statusCode: 304,
      bytes: 0,
      method: res.__req?.method || "GET",
    });
    return;
  }

  if (gzipBuf) {
    headers["Content-Encoding"] = "gzip";
  }
  res.writeHead(statusCode, headers);
  const bodyBuf = gzipBuf || jsonBuf;
  res.end(bodyBuf);
  if (timing) {
    res.__perfTracker?.record(res.__pathname || "/", timing, {
      statusCode,
      bytes: bodyBuf.length,
      method: res.__req?.method || "GET",
    });
  }
}

function readBinaryBody(req, maxBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        const err = new Error(`Upload exceeds maximum allowed size (${maxBytes} bytes)`);
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const BACKEND_ROLE_PERMS = {
  viewer: new Set(["view_overview"]),
  network_operator: new Set(["view_overview", "view_network", "view_dns_metadata"]),
  investigator: new Set(["view_overview", "view_network", "view_dns_metadata", "view_packet_headers", "export_pcap"]),
  security_analyst: new Set(["view_overview", "view_network", "view_endpoint", "view_dns_metadata", "view_packet_headers", "manage_alerts"]),
  administrator: new Set(["view_overview", "view_network", "view_endpoint", "view_dns_metadata", "manage_capture_policy", "manage_users", "view_audit"]),
  auditor: new Set(["view_overview", "view_audit"]),
};

function getRequestRole(req) {
  const rawRole = String(req.headers["x-user-role"] || "").trim().toLowerCase();
  const actor = String(req.headers["x-actor-name"] || rawRole || "operator").trim().slice(0, 64);
  if (!rawRole) {
    // When called directly on localhost without RBAC header, allow read/manage checks explicitly if not viewer.
    return { role: null, actor, hasExplicitRole: false };
  }
  return { role: rawRole, actor, hasExplicitRole: true };
}

function requirePermission(req, allowedPerms) {
  const ctx = getRequestRole(req);
  if (!ctx.hasExplicitRole) return ctx;
  const perms = BACKEND_ROLE_PERMS[ctx.role];
  if (!perms) {
    const err = new Error(`Unknown role '${ctx.role}'`);
    err.statusCode = 403;
    throw err;
  }
  const list = Array.isArray(allowedPerms) ? allowedPerms : [allowedPerms];
  const ok = list.some((p) => perms.has(p));
  if (!ok) {
    const err = new Error(`Forbidden: role '${ctx.role}' requires one of [${list.join(", ")}]`);
    err.statusCode = 403;
    throw err;
  }
  return ctx;
}

function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        const err = new Error("Invalid JSON request body");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

export function getClientFromEnv(envPath = ENV_PATH) {
  const env = loadRootEnv(envPath);
  const host = (env.UNIFI_HOST || "").trim();
  const apiKey = (env.UNIFI_API_KEY || "").trim();
  const verifyTls = parseVerifyTls(env.UNIFI_VERIFY_TLS);

  if (!host || !apiKey) {
    const missing = [];
    if (!host) missing.push("UNIFI_HOST");
    if (!apiKey) missing.push("UNIFI_API_KEY");
    const err = new Error(
      `Missing ${missing.join(" and ")} in .env. Add UNIFI_HOST and UNIFI_API_KEY to connect.`
    );
    err.statusCode = 503;
    throw err;
  }

  return {
    client: new UniFiIntegrationClient({ host, apiKey, verifyTls }),
    host,
    verifyTls,
  };
}

export function getLocalClientFromEnv(envPath = ENV_PATH) {
  const env = loadRootEnv(envPath);
  const baseUrl = (env.UNIFI_LOCAL_BASE_URL || env.UNIFI_HOST || "").trim();
  const username = (env.UNIFI_LOCAL_USER || "").trim();
  const password = (env.UNIFI_LOCAL_PASS || "").trim();
  const site = (env.UNIFI_LOCAL_SITE || "default").trim() || "default";
  const verifyTls = parseVerifyTls(env.UNIFI_VERIFY_TLS);
  const certFingerprint = (env.UNIFI_CERT_FINGERPRINT || "").trim() || null;

  if (!baseUrl || !username || !password) {
    const missing = [];
    if (!baseUrl) missing.push("UNIFI_LOCAL_BASE_URL");
    if (!username) missing.push("UNIFI_LOCAL_USER");
    if (!password) missing.push("UNIFI_LOCAL_PASS");
    const err = new Error(
      `Local controller credentials not configured (${missing.join(", ")} missing in .env).`
    );
    err.statusCode = 503;
    throw err;
  }

  return {
    client: new UniFiLocalClient({
      baseUrl,
      username,
      password,
      site,
      verifyTls,
      certFingerprint,
    }),
    siteId: site,
    baseUrl,
  };
}

async function resolveSite(client, requestedSiteId) {
  const sitesMeta = await client.getSitesWithMeta();
  const sites = normalizeSites(sitesMeta.uniqueItems);
  if (sites.length === 0) {
    throw new Error("UniFi Integration API returned zero sites.");
  }
  if (!requestedSiteId || requestedSiteId === "default") {
    const exactDefault = sitesMeta.uniqueItems.find(
      (s) => s.internalReference === "default" || s.id === "default"
    );
    return {
      siteId: String(exactDefault?.id ?? sites[0].id),
      sites,
      sitesMeta,
    };
  }
  const match = sites.find((s) => s.id === requestedSiteId);
  return {
    siteId: match ? match.id : sites[0].id,
    sites,
    sitesMeta,
  };
}

function stripInternalClientFields(client) {
  const { _raw_rx_bytes: _rx, _raw_tx_bytes: _tx, ...publicFields } = client;
  return publicFields;
}

function stripInternalDeviceFields(device) {
  const {
    _uplink_rx_bps: _rx,
    _uplink_tx_bps: _tx,
    _raw_uplink_rx_bits_ps: _rrx,
    _raw_uplink_tx_bits_ps: _rtx,
    _stats_error: _se,
    ...publicFields
  } = device;
  return publicFields;
}

function resolveStoredSiteId(store, requestedSiteId) {
  if (!requestedSiteId || requestedSiteId === "all") return "all";
  const storedSites = store.queryStoredSites();
  if (storedSites.length === 0) return requestedSiteId;
  if (requestedSiteId === "default") {
    const def = storedSites.find(
      (s) => s.internal_reference === "default" || s.id === "default"
    );
    return def ? def.id : storedSites[0].id;
  }
  const exact = storedSites.find((s) => s.id === requestedSiteId);
  return exact ? exact.id : requestedSiteId;
}

export function createRequestHandler({
  store,
  collector,
  inventorySync = null,
  flowSync = null,
  packetCapture = null,
  dnsIngestor = null,
  overviewTopUsage = new OverviewTopUsageService(store),
  responseCache = new ResponseCache(),
  perfTracker = new PerformanceTracker({ enableLoopMonitor: false }),
  getClient = () => getClientFromEnv(),
  getLocalClient = () => getLocalClientFromEnv(),
}) {
  const collectionStateBySite = new Map();

  function sendCachedEntry(req, res, entry, maxAgeSec) {
    const timing = res.__timing;
    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": maxAgeSec > 0 ? `private, max-age=${maxAgeSec}` : "no-store",
      ETag: entry.etag,
      Vary: "Accept-Encoding",
    };
    if (timing) {
      headers["Server-Timing"] = timing.toHeaderValue();
    }
    if (
      req.method === "GET" &&
      entry.statusCode >= 200 &&
      entry.statusCode < 300 &&
      req.headers?.["if-none-match"] === entry.etag
    ) {
      res.writeHead(304, headers);
      res.end();
      perfTracker?.record(res.__pathname || "/", timing, {
        statusCode: 304,
        bytes: 0,
        method: req.method,
      });
      return;
    }
    const useGzip = Boolean(entry.gzipBuf) && res.__acceptsGzip;
    if (useGzip) headers["Content-Encoding"] = "gzip";
    const bodyBuf = useGzip ? entry.gzipBuf : entry.jsonBuf;
    res.writeHead(entry.statusCode, headers);
    res.end(bodyBuf);
    if (timing) {
      perfTracker?.record(res.__pathname || "/", timing, {
        statusCode: entry.statusCode,
        bytes: bodyBuf.length,
        method: req.method,
      });
    }
  }

  async function sendCached(req, res, { key, ttlMs, compute, bypass = false }) {
    const timing = res.__timing;
    if (bypass) responseCache.invalidatePrefix(key);
    const { entry, cacheStatus } = await responseCache.getOrCompute(key, {
      ttlMs,
      compute: async () => {
        const serT0 = performance.now();
        const payload = await compute();
        if (timing) timing.addSerialize(performance.now() - serT0);
        return payload;
      },
    });
    if (timing) timing.setCacheStatus(bypass ? "BYPASS" : cacheStatus);
    sendCachedEntry(req, res, entry, Math.max(0, Math.floor(ttlMs / 1000)));
  }

  function resolveSnapshotForSite(requestedSiteId) {
    if (!collector?.latestSnapshots || collector.latestSnapshots.size === 0) return null;
    if (collector.latestSnapshots.has(requestedSiteId)) {
      return collector.latestSnapshots.get(requestedSiteId);
    }
    if (!requestedSiteId || requestedSiteId === "default") {
      const exactDefault = collector.latestSites?.rawSites?.find(
        (s) => s.internalReference === "default" || s.id === "default"
      );
      if (exactDefault && collector.latestSnapshots.has(String(exactDefault.id))) {
        return collector.latestSnapshots.get(String(exactDefault.id));
      }
      return collector.latestSnapshots.values().next().value || null;
    }
    return collector.latestSnapshots.values().next().value || null;
  }

  function getCollectionState(siteId) {
    const collectorHealth = collector?.getHealth();
    return (
      collectionStateBySite.get(siteId) ?? {
        last_successful_collection_at: collectorHealth?.last_successful_collection_at ?? null,
        last_attempt_at: collectorHealth?.last_attempt_at ?? null,
        last_error_at: collectorHealth?.last_error_at ?? null,
        last_error: collectorHealth?.last_error ?? null,
        consecutive_failures: collectorHealth?.consecutive_failures ?? 0,
      }
    );
  }

  function recordCollectionSuccess(siteId, timestamp) {
    const state = {
      last_successful_collection_at: timestamp,
      last_attempt_at: timestamp,
      last_error_at: getCollectionState(siteId).last_error_at,
      last_error: null,
      consecutive_failures: 0,
    };
    collectionStateBySite.set(siteId, state);
    return state;
  }

  function recordCollectionError(siteId, err) {
    const prev = getCollectionState(siteId);
    const nowIso = new Date().toISOString();
    const state = {
      last_successful_collection_at: prev.last_successful_collection_at,
      last_attempt_at: nowIso,
      last_error_at: nowIso,
      last_error: err?.message || "Collection failed",
      consecutive_failures: prev.consecutive_failures + 1,
    };
    collectionStateBySite.set(siteId, state);
    return state;
  }

  return async (req, res) => {
    const timing = new RequestTiming();
    const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
    const pathname = url.pathname;
    res.__timing = timing;
    res.__perfTracker = perfTracker;
    res.__req = req;
    res.__pathname = pathname;
    res.__acceptsGzip = /\bgzip\b/i.test(String(req.headers?.["accept-encoding"] || ""));

    const requestedSite =
      url.searchParams.get("siteId") || url.searchParams.get("site_id") || "default";
    const requestedDevice =
      url.searchParams.get("deviceId") || url.searchParams.get("device_id") || undefined;

    try {
      if (pathname === "/api/v1/health") {
        return sendJson(res, 200, {
          status: "ok",
          mode: "unifi_integration_v1",
          phase: 3,
          collector_running: Boolean(collector?.running),
        });
      }

      if (pathname === "/api/v1/diagnostics/performance") {
        const dbT0 = performance.now();
        const jm = store.db.prepare("PRAGMA journal_mode").get()?.journal_mode ?? null;
        const sync = store.db.prepare("PRAGMA synchronous").get()?.synchronous ?? null;
        timing.addDb(performance.now() - dbT0);
        return sendJson(res, 200, {
          data: {
            ...perfTracker.getReport(responseCache),
            sqlite: {
              journal_mode: jm,
              synchronous: sync,
            },
          },
          meta: buildMeta("server_timing", new Date().toISOString()),
        });
      }

      // ---- Phase 3 Collector & Historical Endpoints (read from persistent store) ----

      if (pathname === "/api/v1/diagnostics/collector") {
        const health = collector?.getHealth() ?? { running: false, stale: true };
        const recentRuns = store.queryCollectionRuns({ limit: 5 });
        return sendJson(res, 200, {
          data: { ...health, recent_runs: recentRuns },
          meta: buildMeta("collector_scheduler", health.last_successful_collection_at, {
            stale: health.stale,
          }),
        });
      }

      if (pathname === "/api/v1/diagnostics/collection-history") {
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50;
        const runs = store.queryCollectionRuns({ limit });
        return sendJson(res, 200, {
          data: runs,
          meta: buildMeta("sqlite_history", runs[0]?.started_at ?? null),
        });
      }

      if (pathname === "/api/v1/history/wan") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const points = store.queryWanHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
        });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            {
              from: win.from,
              to: win.to,
              interval: win.intervalLabel,
              units: {
                rx_bps: "bytes_per_second",
                tx_bps: "bytes_per_second",
                rx_bits_per_second: "bits_per_second",
                tx_bits_per_second: "bits_per_second",
              },
            }
          ),
        });
      }

      if (pathname === "/api/v1/history/devices") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const points = store.queryDeviceHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
        });
        const storedDevices = store.queryStoredDevices(siteId);
        return sendJson(res, 200, {
          data: { points, devices: storedDevices },
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            {
              from: win.from,
              to: win.to,
              interval: win.intervalLabel,
              units: { cpu_percent: "percent", memory_percent: "percent", uptime_seconds: "seconds" },
            }
          ),
        });
      }

      if (pathname === "/api/v1/history/clients") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const points = store.queryClientHistory({
          ...win,
          siteId,
          deviceId: requestedDevice ?? null,
        });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            { from: win.from, to: win.to, interval: win.intervalLabel }
          ),
        });
      }

      if (pathname === "/api/v1/history/device-status") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const transitions = store.queryDeviceStatusHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
        });
        return sendJson(res, 200, {
          data: transitions,
          meta: buildMeta("sqlite_history", transitions[0]?.time ?? null, {
            from: win.from,
            to: win.to,
          }),
        });
      }

      if (pathname === "/api/v1/history/overview" || pathname === "/api/v1/analytics/traffic") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const summary = store.queryTrafficAnalytics({ ...win, siteId });
        const wanSeries = store.queryWanHistory({ ...win, siteId, deviceId: requestedDevice });
        const clientSeries = store.queryClientHistory({ ...win, siteId });
        return sendJson(res, 200, {
          data: {
            summary,
            wan_series: wanSeries,
            client_series: clientSeries,
          },
          meta: buildMeta(
            wanSeries.length > 0 || clientSeries.length > 0 ? "sqlite_history" : "not_collected",
            wanSeries.at(-1)?.timestamp ?? clientSeries.at(-1)?.timestamp ?? null,
            {
              from: win.from,
              to: win.to,
              interval: win.intervalLabel,
              units: { throughput: "bytes_per_second" },
            }
          ),
        });
      }

      if (pathname === "/api/v1/analytics/top-devices") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const top = store.queryTopDevices({ ...win, siteId });
        return sendJson(res, 200, {
          data: top,
          meta: buildMeta(top.length > 0 ? "sqlite_history" : "not_collected", win.to, {
            from: win.from,
            to: win.to,
          }),
        });
      }

      if (pathname === "/api/v1/metrics/timeseries") {
        const requestedRange = url.searchParams.get("range") || "1h";
        const effectiveRange = requestedRange === "live" ? "15m" : requestedRange;
        const win = resolveTimeWindow({ range: effectiveRange });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const points = store.queryWanHistory({ ...win, siteId });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            { from: win.from, to: win.to, interval: win.intervalLabel }
          ),
        });
      }

      // ---- Phase 4 Traffic Analysis & Application Visibility Endpoints ----

      if (pathname === "/api/v1/traffic/overview") {
        return await sendCached(req, res, {
          key: `traffic:overview:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const siteId = resolveStoredSiteId(store, requestedSite);
            const summary = store.queryTrafficAnalytics({ ...win, siteId });
            const wanSeries = store.queryWanHistory({ ...win, siteId });
            const wanInterfaces = store.queryWanInterfaces(siteId);
            const apUplinks = store.queryDeviceUplinkTraffic({ ...win, siteId });
            const flowStats = store.queryLatestFlowStats("all");
            const subsystemHealth = store.querySubsystemHealthLatest("all");
            const flowApps = store.queryFlowApplications({ ...win, siteId: "all" });
            const flowTalkers = store.queryFlowTopTalkers({ ...win, siteId: "all", limit: 5 });

            const applications =
              flowApps.apps.length > 0
                ? flowApps.apps
                : store.queryApplicationTraffic({ ...win, siteId });
            const categories =
              flowApps.categories.length > 0
                ? flowApps.categories
                : store.queryCategoryTraffic({ ...win, siteId });
            const topTalkers =
              flowTalkers.length > 0
                ? flowTalkers
                : store.queryTopTalkers({ ...win, siteId, limit: 5 });
            timing.addDb(performance.now() - dbT0);

            return {
              data: {
                summary: summary.wan,
                wan_series: wanSeries,
                wan_interfaces: wanInterfaces,
                ap_uplinks: apUplinks,
                applications,
                categories,
                top_talkers: topTalkers,
                flow_stats: flowStats,
                subsystem_health: subsystemHealth,
                availability: {
                  wan_uplink: wanSeries.length > 0,
                  ap_uplink: apUplinks.length > 0,
                  client_bytes: topTalkers.length > 0,
                  dpi_usage: applications.length > 0 || (flowStats?.top_apps?.length ?? 0) > 0,
                },
              },
              meta: buildMeta(
                wanSeries.length > 0 || apUplinks.length > 0 ? "sqlite_history" : "not_collected",
                wanSeries.at(-1)?.timestamp ?? null,
                {
                  from: win.from,
                  to: win.to,
                  interval: win.intervalLabel,
                  units: { throughput: "bytes_per_second" },
                }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/top-talkers") {
        return await sendCached(req, res, {
          key: `traffic:talkers:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const direction = url.searchParams.get("direction") || "both";
            const siteId = resolveStoredSiteId(store, requestedSite);
            const flowClients = store.queryFlowTopTalkers({
              ...win,
              siteId: "all",
              direction,
              limit: 50,
            });
            const clients =
              flowClients.length > 0
                ? flowClients
                : store.queryTopTalkers({ ...win, siteId, direction, limit: 50 });
            const apUplinks = store.queryDeviceUplinkTraffic({ ...win, siteId });
            const flowStats = store.queryLatestFlowStats("all");
            timing.addDb(performance.now() - dbT0);

            return {
              data: {
                clients,
                ap_uplinks: apUplinks,
                top_clients_by_flow_count: flowStats?.top_clients ?? [],
                top_blocked_clients: flowStats?.top_blocked_clients ?? [],
                client_traffic_available: clients.length > 0,
                reason:
                  clients.length > 0
                    ? null
                    : "No client traffic flow records synced yet for this window.",
              },
              meta: buildMeta(
                clients.length > 0 ? "unifi_v2_traffic_flows" : "not_collected",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/applications") {
        return await sendCached(req, res, {
          key: `traffic:apps:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const search = url.searchParams.get("search") || "";
            const siteId = resolveStoredSiteId(store, requestedSite);
            const flowApps = store.queryFlowApplications({ ...win, siteId: "all" });
            const applications =
              flowApps.apps.length > 0
                ? flowApps.apps
                : store.queryApplicationTraffic({ ...win, siteId });
            const categories =
              flowApps.categories.length > 0
                ? flowApps.categories
                : store.queryCategoryTraffic({ ...win, siteId });
            const flowStats = store.queryLatestFlowStats("all");
            const catalog = store.queryDpiCatalogSummary({ search, limit: 100 });
            timing.addDb(performance.now() - dbT0);
            const usageAvailable =
              applications.length > 0 ||
              categories.length > 0 ||
              (flowStats?.top_apps?.length ?? 0) > 0;

            return {
              data: {
                applications,
                categories,
                websites: flowApps.websites ?? [],
                custom_apps: store.queryCustomAppRules(),
                daily_top_apps: flowStats?.top_apps ?? [],
                daily_top_destinations: flowStats?.top_destinations ?? [],
                usage_available: usageAvailable,
                reason: usageAvailable
                  ? null
                  : "No v2 traffic flow or DPI statistics synced yet for this window.",
                catalog,
              },
              meta: buildMeta(usageAvailable ? "unifi_v2_traffic_flows" : "not_collected", win.to, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/custom-apps") {
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const result = store.upsertCustomAppRule({
            domainPattern: body?.domain_pattern || body?.domain,
            appName: body?.app_name,
            categoryName: body?.category_name || "Custom Applications",
          });
          overviewTopUsage.invalidateCache();
          responseCache.invalidatePrefix("traffic:");
          responseCache.invalidatePrefix("topUsage:");
          responseCache.invalidatePrefix("dashboard:");
          return sendJson(res, 201, {
            data: result,
            meta: buildMeta("custom_application_rules", new Date().toISOString()),
          });
        }
        return sendJson(res, 200, {
          data: store.queryCustomAppRules(),
          meta: buildMeta("custom_application_rules", new Date().toISOString()),
        });
      }

      if (pathname.startsWith("/api/v1/traffic/custom-apps/") && req.method === "DELETE") {
        const ruleId = decodeURIComponent(
          pathname.slice("/api/v1/traffic/custom-apps/".length)
        );
        const ok = store.deleteCustomAppRule(ruleId);
        if (!ok) {
          return sendJson(res, 404, { error: `Custom app rule ${ruleId} not found` });
        }
        overviewTopUsage.invalidateCache();
        responseCache.invalidatePrefix("traffic:");
        responseCache.invalidatePrefix("topUsage:");
        responseCache.invalidatePrefix("dashboard:");
        responseCache.invalidatePrefix("websites:");
        responseCache.invalidatePrefix("unknown:");
        return sendJson(res, 200, {
          data: { deleted: true, rules: store.queryCustomAppRules() },
          meta: buildMeta("custom_application_rules", new Date().toISOString()),
        });
      }

      // ---- Phase 11: Unknown Application Analysis & Website Visibility ----

      if (pathname === "/api/v1/websites/rules" && req.method === "POST") {
        const ctx = requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        if (
          ctx.hasExplicitRole &&
          ctx.role !== "investigator" &&
          ctx.role !== "administrator"
        ) {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires investigator or administrator access to promote rules`,
          });
        }
        const body = await readJsonBody(req);
        const promoted = store.promoteDomainRule({
          domain: body?.domain || body?.domain_pattern,
          appName: body?.app_name,
          categoryName: body?.category_name || "Custom Applications",
          actor: ctx.actor,
          reason: body?.reason || "",
          confirmMedium: Boolean(body?.confirm_medium ?? body?.confirmMedium),
        });
        overviewTopUsage.invalidateCache();
        responseCache.invalidatePrefix("websites:");
        responseCache.invalidatePrefix("unknown:");
        responseCache.invalidatePrefix("traffic:");
        responseCache.invalidatePrefix("topUsage:");
        responseCache.invalidatePrefix("dashboard:");
        return sendJson(res, 201, {
          data: promoted,
          meta: buildMeta("custom_application_rules", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/websites/summary") {
        const ctx = getRequestRole(req);
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `websites:summary:${url.searchParams.toString()}:${ctx.role || "anon"}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryWebsitesSummary({ ...win, siteId });
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta("domain_visibility", win.to, { from: win.from, to: win.to }),
            };
          },
        });
      }

      if (pathname === "/api/v1/websites") {
        const ctx = getRequestRole(req);
        const includeClients = !ctx.hasExplicitRole || ctx.role === "investigator" || ctx.role === "administrator";
        const clientFilter = url.searchParams.get("client") || "";
        if (clientFilter && !includeClients) {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' cannot filter Websites & Domains by client`,
          });
        }
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `websites:list:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const result = store.queryWebsitesList({
              from: win.from,
              to: win.to,
              siteId,
              search: url.searchParams.get("search") || "",
              client: includeClients ? clientFilter : "",
              vlan: url.searchParams.get("vlan") || "",
              classification: url.searchParams.get("classification") || "",
              evidenceType: url.searchParams.get("evidenceType") || "",
              confidence: url.searchParams.get("confidence") || "",
              minBytes: Number(url.searchParams.get("minBytes") || "0") || 0,
              minFlows: Number(url.searchParams.get("minFlows") || "0") || 0,
              sortBy: url.searchParams.get("sortBy") || "bytes",
              sortDir: url.searchParams.get("sortDir") || "desc",
              page: Number(url.searchParams.get("page") || "1") || 1,
              pageSize: Number(url.searchParams.get("pageSize") || "25") || 25,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: result,
              meta: buildMeta(result.rows.length > 0 ? "domain_visibility" : "not_collected", win.to, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/websites/") && pathname.endsWith("/clients")) {
        const ctx = getRequestRole(req);
        if (ctx.hasExplicitRole && ctx.role !== "investigator" && ctx.role !== "administrator") {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires investigator or administrator access for domain client attribution`,
          });
        }
        const domain = decodeURIComponent(
          pathname.slice("/api/v1/websites/".length, -"/clients".length)
        );
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `websites:dom-clients:${domain}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const result = store.queryWebsiteClients(domain, {
              from: win.from,
              to: win.to,
              siteId,
              page: Number(url.searchParams.get("page") || "1") || 1,
              pageSize: Number(url.searchParams.get("pageSize") || "25") || 25,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: result,
              meta: buildMeta(result.rows.length > 0 ? "domain_visibility" : "not_collected", win.to, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/websites/")) {
        const ctx = getRequestRole(req);
        const includeClients = !ctx.hasExplicitRole || ctx.role === "investigator" || ctx.role === "administrator";
        const domain = decodeURIComponent(pathname.slice("/api/v1/websites/".length));
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `websites:detail:${domain}:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const detail = store.queryWebsiteDetail(domain, {
              from: win.from,
              to: win.to,
              siteId,
              includeClients,
            });
            timing.addDb(performance.now() - dbT0);
            if (!detail) {
              return { statusCode: 404, payload: { error: `No visibility observations found for '${domain}'` } };
            }
            return {
              data: detail,
              meta: buildMeta("domain_visibility", detail.aggregate.last_seen_utc, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/clients/") && pathname.endsWith("/websites")) {
        const ctx = getRequestRole(req);
        if (ctx.hasExplicitRole && ctx.role !== "investigator" && ctx.role !== "administrator") {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires investigator or administrator access for client website history`,
          });
        }
        const clientId = decodeURIComponent(
          pathname.slice("/api/v1/clients/".length, -"/websites".length)
        );
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `websites:client-hist:${clientId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const resHist = store.queryClientWebsites(clientId, {
              from: win.from,
              to: win.to,
              siteId,
              evidenceType: url.searchParams.get("evidenceType") || "",
              classification: url.searchParams.get("classification") || "",
              page: Number(url.searchParams.get("page") || "1") || 1,
              pageSize: Number(url.searchParams.get("pageSize") || "25") || 25,
            });
            timing.addDb(performance.now() - dbT0);
            if (!resHist) {
              return { statusCode: 404, payload: { error: "Client identifier is required" } };
            }
            return {
              data: resHist,
              meta: buildMeta(resHist.rows.length > 0 ? "domain_visibility" : "not_collected", win.to, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/unknown/summary") {
        const ctx = getRequestRole(req);
        const includeClients = !ctx.hasExplicitRole || ctx.role === "investigator" || ctx.role === "administrator";
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `unknown:summary:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryUnknownTrafficSummary({ ...win, siteId, includeClients });
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta(
                summary.total_unknown_flows > 0 ? "unknown_flow_classifications" : "not_collected",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/unknown") {
        const ctx = getRequestRole(req);
        const maskClients = ctx.hasExplicitRole && ctx.role !== "investigator" && ctx.role !== "administrator";
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `unknown:flows:${url.searchParams.toString()}:m=${maskClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const resFlows = store.queryUnknownTrafficFlows({
              from: win.from,
              to: win.to,
              siteId,
              reason: url.searchParams.get("reason") || "",
              search: url.searchParams.get("search") || "",
              port: url.searchParams.get("port") || "",
              client: url.searchParams.get("client") || "",
              vlan: url.searchParams.get("vlan") || "",
              page: Number(url.searchParams.get("page") || "1") || 1,
              pageSize: Number(url.searchParams.get("pageSize") || "25") || 25,
              maskClients,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: resFlows,
              meta: buildMeta(resFlows.rows.length > 0 ? "unknown_flow_classifications" : "not_collected", win.to, {
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/diagnostics/domain-visibility") {
        const bypass = url.searchParams.get("fresh") === "1";
        return await sendCached(req, res, {
          key: "websites:diagnostics",
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const diag = store.queryDomainVisibilityDiagnostics({ dnsIngestor, packetCapture });
            timing.addDb(performance.now() - dbT0);
            return {
              data: diag,
              meta: buildMeta("domain_visibility", new Date().toISOString()),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/traffic/clients/")) {
        const clientId = decodeURIComponent(
          pathname.slice("/api/v1/traffic/clients/".length)
        );
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const detail = store.queryClientTrafficHistory({
          ...win,
          siteId,
          clientId,
          bucketSeconds: win.bucketSeconds,
        });
        const clientsList = store.queryRankedClientList({ ...win, siteId, limit: 200 });
        const targetMac = detail.targetMac;
        const flowsRes = targetMac
          ? store.queryTrafficFlows({ ...win, clientMac: targetMac, limit: 50 })
          : { total: 0, rows: [] };
        const flowApps = targetMac
          ? store.queryFlowApplications({ ...win, clientMac: targetMac })
          : { apps: [], categories: [] };

        const flowTotalBytes = flowApps.apps.reduce(
          (s, a) => s + Number(a.total_bytes ?? 0),
          0
        );
        const enrichedApps =
          flowApps.apps.length > 0
            ? flowApps.apps.map((a) => ({
                ...a,
                share_pct:
                  flowTotalBytes > 0
                    ? Number(((Number(a.total_bytes ?? 0) / flowTotalBytes) * 100).toFixed(1))
                    : 0,
              }))
            : detail.applications;

        const hasCounterDeltas = detail.series.some(
          (pt) => pt.rx_delta_bytes !== null || pt.tx_delta_bytes !== null
        );
        const counterRxTotal = detail.series.reduce(
          (s, pt) => s + Number(pt.rx_delta_bytes ?? 0),
          0
        );
        const counterTxTotal = detail.series.reduce(
          (s, pt) => s + Number(pt.tx_delta_bytes ?? 0),
          0
        );
        const counterResets = detail.series.reduce(
          (s, pt) => s + Number(pt.counter_reset ?? 0),
          0
        );
        const flowRxTotal = (detail.flow_series ?? []).reduce(
          (s, pt) => s + Number(pt.rx_delta_bytes ?? 0),
          0
        );
        const flowTxTotal = (detail.flow_series ?? []).reduce(
          (s, pt) => s + Number(pt.tx_delta_bytes ?? 0),
          0
        );

        const available =
          hasCounterDeltas ||
          detail.series.length > 0 ||
          (detail.flow_series?.length ?? 0) > 0 ||
          flowsRes.rows.length > 0;

        return sendJson(res, 200, {
          data: {
            client: detail.client,
            series: detail.series,
            flow_series: detail.flow_series ?? [],
            applications: enrichedApps,
            categories: flowApps.categories,
            recent_flows: flowsRes.rows,
            summary: {
              has_counter_deltas: hasCounterDeltas,
              counter_samples: detail.series.length,
              counter_rx_bytes: hasCounterDeltas ? counterRxTotal : null,
              counter_tx_bytes: hasCounterDeltas ? counterTxTotal : null,
              counter_resets: counterResets,
              flow_rx_bytes: flowRxTotal,
              flow_tx_bytes: flowTxTotal,
              flow_count: flowsRes.total,
            },
            available,
            reason: available
              ? null
              : "No client traffic counters (v2/clients/active) or flow records (v2/traffic-flows) collected yet for this client in the selected window.",
            clients_list: clientsList,
          },
          meta: buildMeta(
            hasCounterDeltas
              ? "v2_clients_active_counters + unifi_v2_traffic_flows"
              : available
                ? "unifi_v2_traffic_flows"
                : "not_collected",
            win.to,
            { from: win.from, to: win.to, interval: win.intervalLabel }
          ),
        });
      }

      // ---- Phase 10.1: Overview Top Applications & Users ----

      if (pathname === "/api/v1/overview/top-usage") {
        const ctx = getRequestRole(req);
        const includeUsers = !ctx.hasExplicitRole || ctx.role === "investigator" || ctx.role === "administrator";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const limitRaw = url.searchParams.get("limit");
        let limit = 10;
        if (limitRaw !== null) {
          const parsedLimit = Number(limitRaw);
          if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 25) {
            return sendJson(res, 400, { error: "limit must be an integer between 1 and 25" });
          }
          limit = parsedLimit;
        }
        const resolvedSiteId = resolveStoredSiteId(store, requestedSite);
        const cacheKey = `topUsage:summary:${url.searchParams.toString()}:u=${includeUsers ? 1 : 0}`;
        return await sendCached(req, res, {
          key: cacheKey,
          ttlMs: CACHE_TTL_POLICY_MS.topUsage,
          compute: () => {
            const dbT0 = performance.now();
            const payload = overviewTopUsage.getTopUsage({
              from: win.from,
              to: win.to,
              metric: url.searchParams.get("metric") || "total",
              network: url.searchParams.get("network") || "",
              appFilter: url.searchParams.get("app") || "",
              clientFilter: includeUsers ? url.searchParams.get("client") || "" : "",
              siteId: requestedSite,
              resolvedSiteId,
              limit,
              includeUsers,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: payload,
              meta: buildMeta(
                payload.resolution === "unavailable"
                  ? "not_collected"
                  : payload.resolution === "hourly_rollup"
                    ? "hourly_rollup"
                    : "unifi_v2_traffic_flows",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/overview/top-usage/users/")) {
        const ctx = getRequestRole(req);
        if (ctx.hasExplicitRole && ctx.role !== "investigator" && ctx.role !== "administrator") {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires investigator or administrator access for per-user analytics`,
          });
        }
        const clientId = decodeURIComponent(
          pathname.slice("/api/v1/overview/top-usage/users/".length)
        );
        if (!clientId) {
          return sendJson(res, 400, { error: "Missing clientId" });
        }
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const resolvedSiteId = resolveStoredSiteId(store, requestedSite);
        return await sendCached(req, res, {
          key: `topUsage:user:${clientId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.topUsage,
          compute: () => {
            const dbT0 = performance.now();
            const detail = overviewTopUsage.getTopUsageUserDetail({
              clientId,
              from: win.from,
              to: win.to,
              metric: url.searchParams.get("metric") || "total",
              resolvedSiteId,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: detail,
              meta: buildMeta(
                detail.resolution === "unavailable"
                  ? "not_collected"
                  : detail.resolution === "hourly_rollup"
                    ? "hourly_rollup"
                    : "unifi_v2_traffic_flows",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      // ---- Phase 7: Dashboard Rankings, WAN Investigation & Packet Analyzer ----

      if (pathname === "/api/v1/dashboard/top-applications") {
        return await sendCached(req, res, {
          key: `dashboard:apps:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.dashboard,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const limitRaw = Number(url.searchParams.get("limit") || "8");
            const sortBy = url.searchParams.get("sortBy") || "total_bytes";
            const siteId = resolveStoredSiteId(store, requestedSite);
            const result = store.queryDashboardTopApplications({
              from: win.from,
              to: win.to,
              siteId,
              sortBy,
              limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 50) : 8,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: {
                ...result,
                available: result.items.length > 0,
                ranking_metric: sortBy,
                reason:
                  result.items.length > 0
                    ? null
                    : "No traffic flow records collected for this site and time range.",
              },
              meta: buildMeta(
                result.items.length > 0 ? "unifi_v2_traffic_flows" : "not_collected",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/dashboard/top-clients") {
        return await sendCached(req, res, {
          key: `dashboard:clients:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.dashboard,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const limitRaw = Number(url.searchParams.get("limit") || "8");
            const sortBy = url.searchParams.get("sortBy") || "total_bytes";
            const siteId = resolveStoredSiteId(store, requestedSite);
            const result = store.queryDashboardTopClients({
              from: win.from,
              to: win.to,
              siteId,
              sortBy,
              limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 50) : 8,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: {
                ...result,
                available: result.items.length > 0,
                ranking_metric: sortBy,
                reason:
                  result.items.length > 0
                    ? null
                    : "No client traffic flow records collected for this site and time range.",
              },
              meta: buildMeta(
                result.items.length > 0 ? "unifi_v2_traffic_flows" : "not_collected",
                win.to,
                { from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/investigation/traffic") {
        const siteId = resolveStoredSiteId(store, requestedSite);
        const limitRaw = Number(url.searchParams.get("limit") || "25");
        const result = store.queryWanBucketInvestigation({
          siteId,
          gatewayDeviceId: url.searchParams.get("gatewayDeviceId") || requestedDevice,
          timestamp: url.searchParams.get("timestamp") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || "30s",
          limit: Number.isFinite(limitRaw) ? limitRaw : 25,
        });
        return sendJson(res, 200, {
          data: result,
          meta: buildMeta(
            result.flows_summary.available
              ? "wan_metrics + unifi_v2_traffic_flows"
              : result.wan_metrics.has_samples
                ? "wan_metrics"
                : "not_collected",
            result.bucket_end,
            {
              from: result.bucket_start,
              to: result.bucket_end,
              interval: `${result.interval_sec}s`,
              units: { throughput: "bytes_per_second" },
            }
          ),
        });
      }

      if (pathname === "/api/v1/packets/capabilities") {
        requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        if (!packetCapture) {
          return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
        }
        const caps = await packetCapture.probeCapabilities();
        return sendJson(res, 200, {
          data: caps,
          meta: buildMeta("packet_capture_adapter", caps.probed_at_utc),
        });
      }

      if (pathname === "/api/v1/packets/interfaces") {
        requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        if (!packetCapture) {
          return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
        }
        const caps = await packetCapture.probeCapabilities();
        const interfaces = caps.sources.flatMap((s) =>
          (s.interfaces || []).map((iface) => ({
            source_id: s.source_id,
            source_name: s.name,
            interface_name: iface,
            source_status: s.status,
            reason: s.reason,
          }))
        );
        return sendJson(res, 200, {
          data: interfaces,
          meta: buildMeta("packet_capture_adapter", caps.probed_at_utc),
        });
      }

      if (pathname === "/api/v1/packets/audit") {
        requirePermission(req, ["view_audit", "manage_capture_policy", "view_packet_headers"]);
        const sessionId = url.searchParams.get("sessionId") || undefined;
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const events = store.queryPacketAuditEvents({
          sessionId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 100,
        });
        return sendJson(res, 200, {
          data: events,
          meta: buildMeta("packet_audit_events", events[0]?.created_at_utc ?? null),
        });
      }

      if (pathname === "/api/v1/packets/import" && req.method === "POST") {
        const ctx = requirePermission(req, "manage_capture_policy");
        if (!packetCapture) {
          return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
        }
        const filename = String(url.searchParams.get("filename") || req.headers["x-capture-filename"] || "upload.pcap");
        const buf = await readBinaryBody(req, packetCapture.maxFileBytes);
        const session = packetCapture.importCaptureBuffer({
          buffer: buf,
          originalFilename: filename,
          siteId: resolveStoredSiteId(store, requestedSite),
          actor: ctx.actor,
        });
        return sendJson(res, 201, {
          data: session,
          meta: buildMeta("pcap_import", session?.updated_at_utc ?? new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/packets/sessions") {
        if (req.method === "POST") {
          const ctx = requirePermission(req, "manage_capture_policy");
          if (!packetCapture) {
            return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
          }
          const body = await readJsonBody(req);
          const session = packetCapture.createSession({
            siteId: resolveStoredSiteId(store, body.siteId || requestedSite),
            sourceId: body.source_id || body.sourceId || "udm_ssh_tcpdump",
            interfaceName: body.interface_name || body.interface || "br0",
            filterInput: body.filter ?? body.capture_filter ?? {},
            snaplen: body.snaplen,
            durationLimitSec: body.duration_limit_sec ?? body.durationSec,
            maxPackets: body.max_packets ?? body.maxPackets,
            maxBytes: body.max_bytes ?? body.maxBytes,
            actor: ctx.actor,
          });
          return sendJson(res, 201, {
            data: session,
            meta: buildMeta(session.source_id, session.created_at_utc),
          });
        }
        requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const siteFilter = url.searchParams.get("siteId") ? resolveStoredSiteId(store, requestedSite) : undefined;
        const sessions = store.queryCaptureSessions({
          siteId: siteFilter,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50,
        });
        return sendJson(res, 200, {
          data: sessions,
          meta: buildMeta("packet_capture_sessions", sessions[0]?.updated_at_utc ?? null),
        });
      }

      if (pathname.startsWith("/api/v1/packets/sessions/")) {
        if (!packetCapture) {
          return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
        }
        const rest = pathname.slice("/api/v1/packets/sessions/".length);
        const parts = rest.split("/").filter(Boolean);
        const sessionId = decodeURIComponent(parts[0] || "");
        if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
          return sendJson(res, 400, { error: "Invalid capture session ID" });
        }

        if (parts.length === 1) {
          if (req.method === "DELETE") {
            const ctx = requirePermission(req, "manage_capture_policy");
            const deleted = packetCapture.deleteSession(sessionId, { actor: ctx.actor });
            return sendJson(res, 200, {
              data: deleted,
              meta: buildMeta("packet_capture_sessions", new Date().toISOString()),
            });
          }
          requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
          const session = store.queryCaptureSession(sessionId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc),
          });
        }

        if (parts.length === 2 && parts[1] === "start" && req.method === "POST") {
          const ctx = requirePermission(req, "manage_capture_policy");
          const session = await packetCapture.startSession(sessionId, { actor: ctx.actor });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc),
          });
        }

        if (parts.length === 2 && parts[1] === "stop" && req.method === "POST") {
          const ctx = requirePermission(req, "manage_capture_policy");
          const session = await packetCapture.stopSession(sessionId, { actor: ctx.actor });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc),
          });
        }

        if (parts.length === 2 && parts[1] === "stats") {
          requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
          const session = store.queryCaptureSession(sessionId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          const stats = store.queryCaptureStats(sessionId);
          return sendJson(res, 200, {
            data: { session, ...stats },
            meta: buildMeta(session.source_id, session.updated_at_utc),
          });
        }

        if (parts.length === 2 && parts[1] === "download") {
          const ctx = requirePermission(req, "export_pcap");
          const session = store.queryCaptureSession(sessionId);
          if (!session || !session.file_id) {
            return sendJson(res, 404, { error: `Capture file for ${sessionId} not found` });
          }
          const file = store.queryCaptureFile(session.file_id);
          if (!file || file.deleted_at_utc) {
            return sendJson(res, 404, { error: "Capture file deleted or unavailable" });
          }
          const fullPath = packetCapture.resolveSafeFilePath(file.relative_name);
          if (!fs.existsSync(fullPath)) {
            return sendJson(res, 404, { error: "Capture file missing on disk" });
          }
          store.adjustFileActiveDownloads(file.file_id, 1);
          store.logPacketAudit({
            sessionId,
            action: "downloaded",
            actor: ctx.actor,
            detail: `Downloaded ${file.relative_name} (${file.size_bytes} bytes)`,
            createdAt: new Date().toISOString(),
          });
          res.writeHead(200, {
            "Content-Type": "application/vnd.tcpdump.pcap",
            "Content-Disposition": `attachment; filename="${file.relative_name}"`,
            "Content-Length": String(fs.statSync(fullPath).size),
            "Cache-Control": "no-store",
          });
          const stream = fs.createReadStream(fullPath);
          const release = () => {
            try {
              store.adjustFileActiveDownloads(file.file_id, -1);
            } catch {
              // Ignore if store closed during shutdown
            }
          };
          stream.on("close", release);
          stream.on("error", release);
          stream.pipe(res);
          return;
        }

        if (parts.length === 2 && parts[1] === "packets") {
          requirePermission(req, "view_packet_headers");
          const session = store.queryCaptureSession(sessionId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          const limitRaw = Number(url.searchParams.get("limit") || "100");
          const offsetRaw = Number(url.searchParams.get("offset") || "0");
          const resData = store.querySessionPackets(sessionId, {
            protocol: url.searchParams.get("protocol") || undefined,
            srcIp: url.searchParams.get("srcIp") || undefined,
            dstIp: url.searchParams.get("dstIp") || undefined,
            port: url.searchParams.get("port") || undefined,
            search: url.searchParams.get("search") || undefined,
            sortBy: url.searchParams.get("sortBy") || "frame_no",
            sortDir: url.searchParams.get("sortDir") || "asc",
            limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 100,
            offset: Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0,
          });
          return sendJson(res, 200, {
            data: resData.rows,
            total: resData.total,
            meta: buildMeta(session.source_id, session.updated_at_utc),
          });
        }

        if (parts.length === 3 && parts[1] === "packets") {
          const ctx = requirePermission(req, "view_packet_headers");
          const packetId = decodeURIComponent(parts[2]);
          const wantsPayload = url.searchParams.get("includePayload") === "true";
          const perms = ctx.hasExplicitRole ? BACKEND_ROLE_PERMS[ctx.role] : null;
          const allowPayload = wantsPayload && (!ctx.hasExplicitRole || perms?.has("view_packet_payload"));
          const detail = packetCapture.getPacketDetailWithPayload(sessionId, packetId, {
            includePayload: Boolean(allowPayload),
            actor: ctx.actor,
          });
          if (!detail) return sendJson(res, 404, { error: `Packet ${packetId} not found` });
          return sendJson(res, 200, {
            data: detail,
            meta: buildMeta("pcap_decoder", detail.timestamp),
          });
        }
      }

      // ---- Phase 8: Security Posture, Protocols, DNS/TLS, Conversations, Reports & Admin ----

      if (pathname === "/api/v1/security/sync" && req.method === "POST") {
        const { client, siteId } = getLocalClient();
        const startedAt = new Date().toISOString();
        const secRunId = store.startSecuritySyncRun(startedAt);
        try {
          const rawPolicies = await client.getFirewallPolicies();
          const policies = rawPolicies.map((p) => normalizeFirewallPolicy(p, siteId, startedAt));
          const upserted = store.upsertFirewallPolicies(policies);
          if (flowSync) flowSync.lastPolicySyncAtMs = Date.now();
          store.finishSecuritySyncRun(secRunId, {
            finishedAt: new Date().toISOString(),
            status: "ok",
            policiesUpserted: upserted,
          });
          return sendJson(res, 200, {
            data: { status: "ok", policies_upserted: upserted },
            meta: buildMeta("unifi_v2_firewall_policies", new Date().toISOString()),
          });
        } catch (err) {
          store.finishSecuritySyncRun(secRunId, {
            finishedAt: new Date().toISOString(),
            status: "failed",
            errors: [err.message || "Security sync failed"],
          });
          throw err;
        }
      }

      if (pathname === "/api/v1/security/posture") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const limitRaw = Number(url.searchParams.get("limit") || "200");
        const data = store.querySecurityPosture({
          from: win.from,
          to: win.to,
          siteId,
          actionFilter: url.searchParams.get("action") || undefined,
          search: url.searchParams.get("search") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 200,
        });
        return sendJson(res, 200, {
          data: {
            ...data,
            capabilities: PHASE8_SECURITY_CAPABILITIES,
          },
          meta: buildMeta(
            data.summary.total_policies > 0 || data.summary.blocked_flows > 0
              ? "unifi_v2_firewall_policies + traffic_flows"
              : "not_collected",
            data.last_sync?.finished_at_utc ?? win.to,
            { from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/traffic/protocols") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const resData = store.queryProtocolBreakdown({
          from: win.from,
          to: win.to,
          siteId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50,
        });
        return sendJson(res, 200, {
          data: {
            ...resData,
            available: resData.items.length > 0,
          },
          meta: buildMeta(
            resData.items.length > 0 ? "unifi_v2_traffic_flows" : "not_collected",
            win.to,
            { from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/investigation/dns-tls") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const data = store.queryDnsTlsMetadata({
          from: win.from,
          to: win.to,
          siteId,
          search: url.searchParams.get("search") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 100,
        });
        return sendJson(res, 200, {
          data,
          meta: buildMeta(
            data.flow_domains.length > 0 || data.packet_dns_tls.length > 0
              ? "unifi_v2_flows + pcap_metadata"
              : "not_collected",
            win.to,
            { from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/conversations") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite);
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const rows = store.queryConversations({
          from: win.from,
          to: win.to,
          siteId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 100,
        });
        return sendJson(res, 200, {
          data: rows,
          meta: buildMeta(rows.length > 0 ? "unifi_v2_traffic_flows" : "not_collected", win.to, {
            from: win.from,
            to: win.to,
          }),
        });
      }

      if (pathname === "/api/v1/reports/generate") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const type = url.searchParams.get("type") || "wan_summary";
        const format = (url.searchParams.get("format") || "json").toLowerCase();
        const siteId = resolveStoredSiteId(store, requestedSite);
        const dataset = store.queryReportDataset({
          type,
          from: win.from,
          to: win.to,
          siteId,
          limit: 500,
        });

        if (format === "csv") {
          const safeType = type.replace(/[^a-zA-Z0-9_-]/g, "_");
          const csv = formatCsvReportInMb(dataset.columns, dataset.rows);
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="unifi_${safeType}_${win.from.slice(0, 10)}.csv"`,
            "Cache-Control": "no-store",
          });
          res.end(csv);
          return;
        }

        return sendJson(res, 200, {
          data: {
            report_type: type,
            generated_at_utc: new Date().toISOString(),
            from: win.from,
            to: win.to,
            row_count: dataset.rows.length,
            columns: dataset.columns,
            rows: dataset.rows,
          },
          meta: buildMeta("sqlite_history", new Date().toISOString(), { from: win.from, to: win.to }),
        });
      }

      if (pathname === "/api/v1/admin/overview") {
        requirePermission(req, ["manage_users", "view_audit"]);
        const data = store.queryAdminOverview({
          collector,
          inventorySync,
          flowSync,
          packetCapture,
        });
        return sendJson(res, 200, {
          data,
          meta: buildMeta("system_governance", new Date().toISOString()),
        });
      }

      // ---- Phase 6: Flow Logs, System Log & Alert Management Endpoints ----

      if (pathname === "/api/v1/traffic/flows") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const offsetRaw = Number(url.searchParams.get("offset") || "0");
        const result = store.queryTrafficFlows({
          from: win.from,
          to: win.to,
          action: url.searchParams.get("action") || undefined,
          clientMac: url.searchParams.get("client_mac") || undefined,
          appId: url.searchParams.get("app_id") || undefined,
          categoryId: url.searchParams.get("category_id") || undefined,
          search: url.searchParams.get("search") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 100,
          offset: Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0,
        });
        return sendJson(res, 200, {
          data: result.rows,
          total: result.total,
          meta: buildMeta(
            result.rows.length > 0 ? "unifi_v2_traffic_flows" : "not_collected",
            result.rows[0]?.observed_at_utc ?? null,
            { from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/flows/sync" && req.method === "POST") {
        if (!flowSync) {
          return sendJson(res, 503, { error: "FlowSyncManager not initialized" });
        }
        const syncRes = await flowSync.syncOnce();
        return sendJson(res, 200, {
          data: syncRes,
          meta: buildMeta("unifi_v2_traffic_flows", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/diagnostics/flows") {
        return await sendCached(req, res, {
          key: `traffic:diag-flows:${flowSync?.retentionDays ?? 7}:${flowSync?.maxRows ?? 250000}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const diag = store.queryFlowDiagnostics({
              retentionDays: flowSync?.retentionDays ?? 7,
              maxRows: flowSync?.maxRows ?? 250000,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: {
                ...diag,
                running: Boolean(flowSync?.running),
              },
              meta: buildMeta("unifi_v2_traffic_flows", diag.sync_runs[0]?.started_at_utc ?? null),
            };
          },
        });
      }

      if (pathname === "/api/v1/security/system-log") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const events = store.querySystemLog({
          from: win.from,
          to: win.to,
          category: url.searchParams.get("category") || undefined,
          search: url.searchParams.get("search") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 100,
        });
        return sendJson(res, 200, {
          data: events,
          meta: buildMeta(
            events.length > 0 ? "unifi_v2_system_log" : "not_collected",
            events[0]?.occurred_at_utc ?? null,
            { from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/alerts/rules") {
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          if (!body?.rule_id) {
            return sendJson(res, 400, { error: "rule_id is required" });
          }
          const updated = store.updateAlertRule({
            rule_id: String(body.rule_id),
            threshold_value:
              body.threshold_value !== undefined ? Number(body.threshold_value) : undefined,
            enabled: body.enabled,
            window_minutes:
              body.window_minutes !== undefined ? Number(body.window_minutes) : undefined,
            severity: body.severity ? String(body.severity) : undefined,
          });
          if (!updated) {
            return sendJson(res, 404, { error: `Alert rule ${body.rule_id} not found` });
          }
        }
        return sendJson(res, 200, {
          data: store.queryAlertRules(),
          meta: buildMeta("alert_engine", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/alerts") {
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          if (!body?.id || !["open", "acknowledged", "resolved"].includes(body.status)) {
            return sendJson(res, 400, { error: "id and valid status (open|acknowledged|resolved) are required" });
          }
          const ok = store.updateAlertEventStatus({
            id: body.id,
            status: body.status,
            owner: body.owner,
          });
          if (!ok) {
            return sendJson(res, 404, { error: `Alert ${body.id} not found` });
          }
        }
        const statusFilter = url.searchParams.get("status") || undefined;
        const events = store.queryAlertEvents({ status: statusFilter, limit: 100 });
        return sendJson(res, 200, {
          data: events,
          meta: buildMeta("alert_engine", events[0]?.last_seen ?? new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/diagnostics/traffic") {
        const siteId = resolveStoredSiteId(store, requestedSite);
        const diag = store.queryTrafficDiagnostics(siteId);
        let applicationVersion = null;
        try {
          const { client } = getClient();
          const infoRes = await client.getInfoOptional();
          applicationVersion = infoRes.info?.applicationVersion ?? null;
        } catch {
          applicationVersion = null;
        }
        return sendJson(res, 200, {
          data: {
            ...diag,
            application_version: applicationVersion,
            capabilities: PHASE4_API_CAPABILITIES,
          },
          meta: buildMeta("unifi_integration_v1", new Date().toISOString()),
        });
      }

      // ---- Phase 5 Inventory, VLAN & Device Intelligence Endpoints ----

      if (pathname === "/api/v1/diagnostics/inventory/capabilities") {
        try {
          const { client, siteId, baseUrl } = getLocalClient();
          const capabilities = await client.probeCapabilities();
          if (inventorySync) inventorySync.lastCapabilities = capabilities;
          return sendJson(res, 200, {
            data: {
              configured: true,
              base_url: baseUrl,
              site: siteId,
              probed_at_utc: new Date().toISOString(),
              capabilities,
            },
            meta: buildMeta("unifi_local_controller", new Date().toISOString()),
          });
        } catch (err) {
          return sendJson(res, 200, {
            data: {
              configured: false,
              error: err.message,
              probed_at_utc: new Date().toISOString(),
              capabilities: [],
            },
            meta: buildMeta("not_collected", null),
          });
        }
      }

      if (pathname === "/api/v1/diagnostics/inventory") {
        const invSite = url.searchParams.get("site") || "all";
        const diag = store.queryInventoryDiagnostics(invSite);
        let localConfigured = false;
        let localError = null;
        try {
          getLocalClient();
          localConfigured = true;
        } catch (err) {
          localError = err.message;
        }

        // Cross-API count reconciliation against stored Integration API counts
        const integrationDevices = store.queryStoredDevices("all").length;
        const integrationClientsLatest = store.db
          .prepare("SELECT normalized_count FROM client_snapshots WHERE device_id IS NULL ORDER BY time DESC LIMIT 1")
          .get()?.normalized_count ?? null;

        return sendJson(res, 200, {
          data: {
            local_configured: localConfigured,
            local_error: localError,
            capabilities: inventorySync?.lastCapabilities ?? [],
            reconciliation: {
              inventory_devices: diag.summary.devices.total,
              integration_devices: integrationDevices,
              device_delta: integrationDevices - diag.summary.devices.total,
              inventory_clients: diag.summary.clients,
              integration_clients: integrationClientsLatest,
              client_delta:
                integrationClientsLatest !== null
                  ? integrationClientsLatest - diag.summary.clients
                  : null,
            },
            ...diag,
          },
          meta: buildMeta(
            localConfigured ? "unifi_local_controller" : "not_collected",
            diag.sync_runs[0]?.started_at_utc ?? null
          ),
        });
      }

      if (pathname === "/api/v1/inventory/sync" && req.method === "POST") {
        if (!inventorySync) {
          return sendJson(res, 503, { error: "InventorySyncManager not initialized" });
        }
        const resSync = await inventorySync.syncOnce();
        responseCache.invalidatePrefix("inventory:");
        return sendJson(res, 200, { data: resSync, meta: buildMeta("unifi_local_controller", new Date().toISOString()) });
      }

      if (pathname === "/api/v1/inventory/summary") {
        const invSite = url.searchParams.get("site") || "all";
        return await sendCached(req, res, {
          key: `inventory:summary:${invSite}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryInventorySummary(invSite);
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta(summary.devices.total > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
            };
          },
        });
      }

      if (pathname === "/api/v1/inventory/devices") {
        return await sendCached(req, res, {
          key: `inventory:devices:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const devices = store.queryInventoryDevices({
              siteId: url.searchParams.get("site") || "all",
              role: url.searchParams.get("role") || undefined,
              online: url.searchParams.get("online") || undefined,
              vlan: url.searchParams.get("vlan") || undefined,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: devices,
              meta: buildMeta(devices.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/inventory/devices/")) {
        const deviceId = decodeURIComponent(pathname.slice("/api/v1/inventory/devices/".length));
        const detail = store.queryInventoryDeviceDetail(deviceId);
        if (!detail) {
          return sendJson(res, 404, { error: `Device ${deviceId} not found in inventory` });
        }
        return sendJson(res, 200, {
          data: detail,
          meta: buildMeta("unifi_local_controller", detail.device.updated_at_utc),
        });
      }

      if (pathname === "/api/v1/inventory/networks") {
        const invSite = url.searchParams.get("site") || "all";
        const nets = store.queryInventoryNetworks(invSite);
        return sendJson(res, 200, {
          data: nets,
          meta: buildMeta(nets.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/inventory/vlans") {
        const invSite = url.searchParams.get("site") || "all";
        const vlans = store.queryInventoryVlans(invSite);
        return sendJson(res, 200, {
          data: vlans,
          meta: buildMeta(vlans.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/inventory/topology") {
        const invSite = url.searchParams.get("site") || "all";
        const topo = store.queryInventoryTopology(invSite);
        return sendJson(res, 200, {
          data: topo,
          meta: buildMeta(topo.nodes.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/inventory/clients") {
        return await sendCached(req, res, {
          key: `inventory:clients:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const limitRaw = url.searchParams.get("limit");
            const offsetRaw = url.searchParams.get("offset");
            const clients = store.queryInventoryClients({
              siteId: url.searchParams.get("site") || "all",
              vlan: url.searchParams.get("vlan") || undefined,
              apMac: url.searchParams.get("ap_mac") || undefined,
              switchMac: url.searchParams.get("switch_mac") || undefined,
              limit: limitRaw ? Number(limitRaw) : undefined,
              offset: offsetRaw ? Number(offsetRaw) : 0,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: clients,
              meta: buildMeta(clients.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
            };
          },
        });
      }

      if (pathname === "/api/v1/inventory/ports") {
        const ports = store.queryInventoryPorts({
          siteId: url.searchParams.get("site") || "all",
          deviceId: url.searchParams.get("device_id") || undefined,
        });
        return sendJson(res, 200, {
          data: ports,
          meta: buildMeta(ports.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/inventory/changes") {
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const changes = store.queryInventoryChanges({
          entityType: url.searchParams.get("entity_type") || undefined,
          changeType: url.searchParams.get("change_type") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 100,
        });
        return sendJson(res, 200, {
          data: changes,
          meta: buildMeta("unifi_local_controller", changes[0]?.observed_at_utc ?? null),
        });
      }

      if (pathname.startsWith("/api/v1/inventory/lifecycle/")) {
        const deviceId = decodeURIComponent(pathname.slice("/api/v1/inventory/lifecycle/".length));
        const timeline = store.queryDeviceLifecycle(deviceId);
        return sendJson(res, 200, {
          data: timeline,
          meta: buildMeta("unifi_local_controller", timeline[0]?.time ?? null),
        });
      }

      // ---- Phase 1 & 2 Live UniFi Integration API Endpoints ----

      const forceFresh = url.searchParams.get("fresh") === "1";

      if (pathname === "/api/v1/networks/sites") {
        return await sendCached(req, res, {
          key: `live:sites:${forceFresh ? "fresh" : "snap"}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: async () => {
            if (!forceFresh && collector?.latestSites?.sites?.length > 0) {
              return {
                data: collector.latestSites.sites,
                meta: buildMeta("unifi_integration_v1", collector.latestSites.observedAt),
              };
            }
            const stored = store.queryStoredSites();
            if (!forceFresh && stored.length > 0) {
              return {
                data: stored.map((s) => ({
                  id: s.id,
                  name: s.name,
                  description: null,
                })),
                meta: buildMeta("unifi_integration_v1", stored[0].last_seen_at),
              };
            }
            const { client } = getClient();
            const uniT0 = performance.now();
            const rawSites = await client.getSites();
            timing.addUnifi(performance.now() - uniT0);
            return {
              data: normalizeSites(rawSites),
              meta: buildMeta("unifi_integration_v1", new Date().toISOString()),
            };
          },
        });
      }

      if (!forceFresh) {
        const snap = resolveSnapshotForSite(requestedSite);
        if (snap) {
          if (pathname === "/api/v1/devices") {
            return await sendCached(req, res, {
              key: `live:devices:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.devices.map(stripInternalDeviceFields),
                meta: buildMeta("unifi_integration_v1", snap.observedAt),
              }),
            });
          }
          if (pathname === "/api/v1/clients") {
            return await sendCached(req, res, {
              key: `live:clients:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.clients.map(stripInternalClientFields),
                meta: buildMeta("unifi_integration_v1", snap.observedAt),
              }),
            });
          }
          if (pathname === "/api/v1/networks") {
            return await sendCached(req, res, {
              key: `live:networks:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.inventory,
              compute: () => ({
                data: snap.networks,
                meta: buildMeta(
                  snap.networksSupported ? "unifi_integration_v1" : "not_collected",
                  snap.observedAt
                ),
              }),
            });
          }
          if (pathname === "/api/v1/overview") {
            return await sendCached(req, res, {
              key: `live:overview:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.overview,
                meta: buildMeta("unifi_integration_v1", snap.observedAt),
              }),
            });
          }
        }
      }

      const { client, host, verifyTls } = getClient();
      const uniSiteT0 = performance.now();
      const { siteId, sites, sitesMeta } = await resolveSite(client, requestedSite);
      timing.addUnifi(performance.now() - uniSiteT0);

      if (pathname === "/api/v1/diagnostics/validation") {
        const [devicesMeta, clientsMeta, networksMeta] = await Promise.all([
          client.getDevicesWithStatsMeta(siteId),
          client.getClientsWithMeta(siteId),
          client.getNetworksOptional(siteId),
        ]);
        const normalizedDevices = normalizeDevices(
          devicesMeta.uniqueItems,
          siteId,
          clientsMeta.uniqueItems
        );
        const normalizedClients = normalizeClients(
          clientsMeta.uniqueItems,
          siteId,
          devicesMeta.uniqueItems
        );
        const observedAt = new Date().toISOString();
        const collectionState = recordCollectionSuccess(siteId, observedAt);
        const report = buildValidationReport({
          siteId,
          sitesMeta,
          devicesMeta,
          clientsMeta,
          networksMeta,
          normalizedDevices,
          normalizedClients,
          collectionState,
        });
        return sendJson(res, 200, {
          data: report,
          meta: buildMeta("unifi_integration_v1", observedAt),
        });
      }

      if (pathname === "/api/v1/diagnostics/unifi") {
        const [devicesMeta, clientsMeta, networksMeta] = await Promise.all([
          client.getDevicesWithStatsMeta(siteId),
          client.getClientsWithMeta(siteId),
          client.getNetworksOptional(siteId),
        ]);
        const observedAt = new Date().toISOString();
        recordCollectionSuccess(siteId, observedAt);
        return sendJson(res, 200, {
          connected: true,
          host,
          verify_tls: verifyTls,
          resolved_site_id: siteId,
          last_successful_collection_at: observedAt,
          counts: {
            sites: sites.length,
            devices: devicesMeta.uniqueItems.length,
            clients: clientsMeta.uniqueItems.length,
            clients_api_total: clientsMeta.apiTotalCount,
            networks: networksMeta.supported ? networksMeta.uniqueItems.length : "unsupported_on_v1",
          },
          sample_device_keys: devicesMeta.uniqueItems[0]
            ? Object.keys(devicesMeta.uniqueItems[0])
            : [],
          sample_client_keys: clientsMeta.uniqueItems[0]
            ? Object.keys(clientsMeta.uniqueItems[0])
            : [],
          raw_preview: {
            site: sitesMeta.uniqueItems[0] ?? null,
            device: devicesMeta.uniqueItems[0] ?? null,
            client: clientsMeta.uniqueItems[0] ?? null,
          },
        });
      }

      if (pathname === "/api/v1/devices") {
        return await sendCached(req, res, {
          key: `live:devices:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.live,
          compute: async () => {
            const uniT0 = performance.now();
            const [rawDevices, rawClients] = await Promise.all([
              client.getDevicesWithStats(siteId),
              client.getClients(siteId),
            ]);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt);
            return {
              data: normalizeDevices(rawDevices, siteId, rawClients).map(stripInternalDeviceFields),
              meta: buildMeta("unifi_integration_v1", observedAt),
            };
          },
        });
      }

      if (pathname === "/api/v1/clients") {
        return await sendCached(req, res, {
          key: `live:clients:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.live,
          compute: async () => {
            const uniT0 = performance.now();
            const [rawClients, rawDevices] = await Promise.all([
              client.getClients(siteId),
              client.getDevices(siteId),
            ]);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt);
            return {
              data: normalizeClients(rawClients, siteId, rawDevices).map(stripInternalClientFields),
              meta: buildMeta("unifi_integration_v1", observedAt),
            };
          },
        });
      }

      if (pathname === "/api/v1/networks") {
        return await sendCached(req, res, {
          key: `live:networks:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: async () => {
            const uniT0 = performance.now();
            const networksMeta = await client.getNetworksOptional(siteId);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt);
            return {
              data: normalizeVlans(networksMeta.uniqueItems, siteId),
              meta: buildMeta(
                networksMeta.supported ? "unifi_integration_v1" : "not_collected",
                observedAt
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/overview") {
        return await sendCached(req, res, {
          key: `live:overview:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.live,
          compute: async () => {
            const uniT0 = performance.now();
            const [rawDevices, rawClients, networksMeta] = await Promise.all([
              client.getDevicesWithStats(siteId),
              client.getClients(siteId),
              client.getNetworksOptional(siteId),
            ]);
            timing.addUnifi(performance.now() - uniT0);
            const devices = normalizeDevices(rawDevices, siteId, rawClients);
            const clients = normalizeClients(rawClients, siteId, rawDevices);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt);
            const overview = buildOverviewFromIntegration({
              clients,
              devices,
              observedAt,
              networksSupported: networksMeta.supported,
            });
            return {
              data: overview,
              meta: buildMeta("unifi_integration_v1", observedAt),
            };
          },
        });
      }

      return sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
    } catch (err) {
      recordCollectionError(requestedSite, err);
      const status = err.statusCode || 502;
      return sendJson(res, status, {
        error: err.message || "Failed to query UniFi Integration API",
      });
    }
  };
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  const dbPath =
    process.env.HISTORY_DB_PATH || path.resolve(process.cwd(), "data", "unifi_history.db");
  const store = new HistoryStore(dbPath);
  const responseCache = new ResponseCache();
  const perfTracker = new PerformanceTracker({ enableLoopMonitor: true });
  const collector = new ScheduledCollector({
    getClient: () => getClientFromEnv(),
    store,
    intervals: {
      wanSec: Number(process.env.COLLECT_WAN_INTERVAL_SEC || 15),
      metricsSec: Number(process.env.COLLECT_METRICS_INTERVAL_SEC || 30),
      inventorySec: Number(process.env.COLLECT_INVENTORY_INTERVAL_SEC || 300),
    },
    onSnapshotUpdated: () => {
      responseCache.invalidatePrefix("live:");
    },
  });
  const inventorySync = new InventorySyncManager({
    getLocalClient: () => getLocalClientFromEnv(),
    store,
    intervalSec: Number(process.env.COLLECT_INVENTORY_SYNC_SEC || 300),
  });
  const env = loadRootEnv(ENV_PATH);
  const dnsIngestor = new DnsResolverIngestor({
    store,
    resolverUrl: env.DNS_RESOLVER_URL || env.ADGUARD_URL || "",
    resolverType: env.DNS_RESOLVER_TYPE || (env.ADGUARD_URL ? "adguard" : "generic"),
    username: env.DNS_RESOLVER_USER || env.ADGUARD_USER || "",
    password: env.DNS_RESOLVER_PASS || env.ADGUARD_PASS || "",
    token: env.DNS_RESOLVER_TOKEN || "",
    siteId: env.UNIFI_LOCAL_SITE || "default",
    intervalSec: Number(env.DNS_POLL_INTERVAL_SEC || 60),
  });
  const overviewTopUsage = new OverviewTopUsageService(store);
  const flowSync = new FlowSyncManager({
    getLocalClient: () => getLocalClientFromEnv(),
    store,
    intervalSec: Number(process.env.COLLECT_FLOW_SYNC_SEC || 60),
    retentionDays: Number(process.env.FLOW_RETENTION_DAYS || 7),
    maxRows: Number(process.env.FLOW_MAX_ROWS || 250000),
    onSynced: () => {
      overviewTopUsage.invalidateCache();
      responseCache.invalidatePrefix("topUsage:");
      responseCache.invalidatePrefix("traffic:");
      responseCache.invalidatePrefix("dashboard:");
      responseCache.invalidatePrefix("websites:");
      responseCache.invalidatePrefix("unknown:");
    },
  });
  const packetCapture = new PacketCaptureManager({
    store,
    captureDir: process.env.CAPTURE_DIR || path.resolve(process.cwd(), "data", "captures"),
    retentionDays: Number(process.env.CAPTURE_RETENTION_DAYS || 14),
    maxTotalBytes: Number(process.env.CAPTURE_MAX_BYTES || 500 * 1024 * 1024),
    maxFileBytes: Number(process.env.CAPTURE_MAX_FILE_BYTES || 50 * 1024 * 1024),
  });

  const handler = createRequestHandler({
    store,
    collector,
    inventorySync,
    flowSync,
    packetCapture,
    dnsIngestor,
    overviewTopUsage,
    responseCache,
    perfTracker,
  });
  const server = http.createServer(handler);

  let backfillTimer = null;
  const runBackfillStep = () => {
    try {
      const resBackfill = store.syncDomainVisibility({ maxFlows: 20000 });
      responseCache.invalidatePrefix("websites:");
      responseCache.invalidatePrefix("unknown:");
      if (resBackfill.processedFlows >= 20000) {
        backfillTimer = setTimeout(runBackfillStep, 750);
      }
    } catch {
      // Backfill retries safely on next restart/sync
    }
  };

  server.listen(PORT, HOST, () => {
    console.log(`UniFi Network Monitor backend (Phase 11) listening on http://${HOST}:${PORT}`);
    console.log(`Historical SQLite DB: ${dbPath}`);
    collector.start();
    inventorySync.start();
    flowSync.start();
    dnsIngestor.start();
    backfillTimer = setTimeout(runBackfillStep, 1200);
  });

  const shutdown = () => {
    if (backfillTimer) clearTimeout(backfillTimer);
    collector.stop();
    inventorySync.stop();
    flowSync.stop();
    dnsIngestor.stop();
    perfTracker.close();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
