import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL, URL } from "node:url";
import zlib from "node:zlib";
import { AuditLogService } from "./audit_log.mjs";
import { AuthService, mapLegacyRole, PHASE15_ROLES } from "./auth_service.mjs";
import { CACHE_TTL_POLICY_MS, computeEtag, ResponseCache } from "./cache.mjs";
import { ChangeManagementService } from "./change_service.mjs";
import { ScheduledCollector } from "./collector.mjs";
import { CredentialCipher } from "./credentials.mjs";
import { HistoryStore, resolveTimeWindow } from "./db/sqlite_store.mjs";
import { DnsResolverIngestor } from "./dns_ingestor.mjs";
import { loadRootEnv, parseVerifyTls } from "./env.mjs";
import { FlowSyncManager } from "./flow_sync.mjs";
import { InventorySyncManager } from "./inventory_sync.mjs";
import { MultiDeviceOrchestrator } from "./multi_device_orchestrator.mjs";
import { OverviewTopUsageService } from "./overview_top_usage.mjs";
import { PacketCaptureManager } from "./packet_capture.mjs";
import {
  formatCsvReportInMb,
  normalizeFirewallPolicy,
  PHASE8_SECURITY_CAPABILITIES,
} from "./security.mjs";
import {
  buildPublicSecurityHeaders,
  PublicDisplayService,
  readDisplayExposureConfig,
} from "./public_display.mjs";
import { PerformanceTracker, RequestTiming } from "./server_timing.mjs";
import { ConnectionTestRateLimiter } from "./ssrf_policy.mjs";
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
    controller_id: extra.controller_id ?? undefined,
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
  viewer: new Set(["view_overview", "view_network", "view_alerts", "export_aggregate"]),
  network_engineer: new Set([
    "view_overview",
    "view_network",
    "view_client_details",
    "view_dns_metadata",
    "view_packet_headers",
    "export_pcap",
    "view_endpoint",
    "manage_alerts",
    "apply_changes",
    "view_own_audit",
    "export_reports",
  ]),
  admin: new Set([
    "view_overview",
    "view_network",
    "view_client_details",
    "view_dns_metadata",
    "view_packet_headers",
    "export_pcap",
    "view_endpoint",
    "manage_alerts",
    "apply_changes",
    "manage_capture_policy",
    "manage_users",
    "manage_devices",
    "view_audit",
    "manage_settings",
    "export_reports",
  ]),
};

function sendPublicJson(res, statusCode, payload, config, { maxAgeSec = 0, extraHeaders = {} } = {}) {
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
      ? `public, max-age=${maxAgeSec}`
      : "no-store";

  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": cacheControl,
    ETag: etag,
    Vary: "Accept-Encoding",
    ...buildPublicSecurityHeaders(config),
    ...extraHeaders,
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
    return;
  }
  if (gzipBuf) headers["Content-Encoding"] = "gzip";
  res.writeHead(statusCode, headers);
  res.end(gzipBuf || jsonBuf);
}

export const PUBLIC_ROUTE_ALLOWLIST = new Set([
  "/api/public/display/config",
  "/api/public/display/access-points",
  "/api/public/display/summary",
  "/display",
]);

export const REGISTERED_PROTECTED_ROUTES = [
  ["GET", "/api/v1/health"],
  ["GET", "/api/v1/auth/me"],
  ["POST", "/api/v1/auth/change-password"],
  ["GET", "/api/v1/auth/sessions"],
  ["DELETE", "/api/v1/auth/sessions/sess1234"],
  ["POST", "/api/v1/auth/totp/enrol"],
  ["POST", "/api/v1/auth/totp/verify"],
  ["GET", "/api/v1/devices"],
  ["GET", "/api/v1/admin/users"],
  ["POST", "/api/v1/admin/users"],
  ["PATCH", "/api/v1/admin/users/usr-1"],
  ["DELETE", "/api/v1/admin/users/usr-1"],
  ["POST", "/api/v1/admin/users/usr-1/reset-password"],
  ["PUT", "/api/v1/admin/users/usr-1/assignments"],
  ["GET", "/api/v1/admin/settings"],
  ["PUT", "/api/v1/admin/settings"],
  ["POST", "/api/v1/admin/devices/inspect-cert"],
  ["POST", "/api/v1/admin/devices/probe"],
  ["GET", "/api/v1/changes"],
  ["GET", "/api/v1/changes/catalog"],
  ["POST", "/api/v1/changes/preview"],
  ["POST", "/api/v1/changes/chg-1/confirm"],
  ["POST", "/api/v1/changes/chg-1/cancel"],
  ["GET", "/api/v1/audit"],
  ["GET", "/api/v1/audit/export"],
  ["POST", "/api/v1/audit/verify"],
  ["GET", "/api/v1/diagnostics/performance"],
  ["GET", "/api/v1/users/me/preferences/selected-device"],
  ["PUT", "/api/v1/users/me/preferences/selected-device"],
  ["GET", "/api/v1/devices/managed"],
  ["POST", "/api/v1/devices/managed"],
  ["POST", "/api/v1/devices/managed/test"],
  ["GET", "/api/v1/devices/managed/ctrl-primary"],
  ["PATCH", "/api/v1/devices/managed/ctrl-primary"],
  ["DELETE", "/api/v1/devices/managed/ctrl-primary"],
  ["PUT", "/api/v1/devices/managed/ctrl-primary/credentials"],
  ["POST", "/api/v1/devices/managed/ctrl-primary/test"],
  ["POST", "/api/v1/devices/managed/ctrl-primary/sync"],
  ["GET", "/api/v1/devices/managed/ctrl-primary/audit"],
  ["GET", "/api/v1/admin/overview"],
  ["GET", "/api/v1/diagnostics/collector"],
  ["GET", "/api/v1/diagnostics/collection-history"],
  ["GET", "/api/v1/history/wan"],
  ["GET", "/api/v1/history/devices"],
  ["GET", "/api/v1/history/clients"],
  ["GET", "/api/v1/history/device-status"],
  ["GET", "/api/v1/history/overview"],
  ["GET", "/api/v1/analytics/traffic"],
  ["GET", "/api/v1/analytics/top-devices"],
  ["GET", "/api/v1/metrics/timeseries"],
  ["GET", "/api/v1/traffic/overview"],
  ["GET", "/api/v1/traffic/top-talkers"],
  ["GET", "/api/v1/traffic/applications"],
  ["GET", "/api/v1/traffic/custom-apps"],
  ["POST", "/api/v1/traffic/custom-apps"],
  ["DELETE", "/api/v1/traffic/custom-apps/rule-1"],
  ["POST", "/api/v1/websites/rules"],
  ["GET", "/api/v1/websites/summary"],
  ["GET", "/api/v1/websites"],
  ["GET", "/api/v1/websites/example.com/clients"],
  ["GET", "/api/v1/websites/example.com"],
  ["GET", "/api/v1/clients/00:00:00:00:00:01/websites"],
  ["GET", "/api/v1/traffic/unknown/summary"],
  ["GET", "/api/v1/traffic/unknown"],
  ["GET", "/api/v1/diagnostics/domain-visibility"],
  ["GET", "/api/v1/traffic/clients/first"],
  ["GET", "/api/v1/overview/top-usage"],
  ["GET", "/api/v1/overview/top-usage/users/00:00:00:00:00:01"],
  ["GET", "/api/v1/dashboard/top-applications"],
  ["GET", "/api/v1/dashboard/top-clients"],
  ["GET", "/api/v1/investigation/traffic"],
  ["GET", "/api/v1/packets/capabilities"],
  ["GET", "/api/v1/packets/interfaces"],
  ["GET", "/api/v1/packets/audit"],
  ["POST", "/api/v1/packets/import"],
  ["GET", "/api/v1/packets/sessions"],
  ["POST", "/api/v1/packets/sessions"],
  ["GET", "/api/v1/packets/sessions/cap-1"],
  ["DELETE", "/api/v1/packets/sessions/cap-1"],
  ["POST", "/api/v1/packets/sessions/cap-1/start"],
  ["POST", "/api/v1/packets/sessions/cap-1/stop"],
  ["GET", "/api/v1/packets/sessions/cap-1/stats"],
  ["GET", "/api/v1/packets/sessions/cap-1/packets"],
  ["GET", "/api/v1/packets/sessions/cap-1/packets/1"],
  ["GET", "/api/v1/packets/sessions/cap-1/download"],
  ["POST", "/api/v1/security/sync"],
  ["GET", "/api/v1/security/posture"],
  ["GET", "/api/v1/traffic/protocols"],
  ["GET", "/api/v1/investigation/dns-tls"],
  ["GET", "/api/v1/conversations"],
  ["GET", "/api/v1/reports/generate"],
  ["GET", "/api/v1/traffic/flows"],
  ["POST", "/api/v1/flows/sync"],
  ["GET", "/api/v1/diagnostics/flows"],
  ["GET", "/api/v1/security/system-log"],
  ["GET", "/api/v1/alerts/rules"],
  ["PUT", "/api/v1/alerts/rules"],
  ["GET", "/api/v1/alerts"],
  ["POST", "/api/v1/alerts"],
  ["GET", "/api/v1/diagnostics/traffic"],
  ["GET", "/api/v1/diagnostics/inventory/capabilities"],
  ["GET", "/api/v1/diagnostics/inventory"],
  ["POST", "/api/v1/inventory/sync"],
  ["GET", "/api/v1/inventory/summary"],
  ["GET", "/api/v1/inventory/devices"],
  ["GET", "/api/v1/inventory/devices/gw-1"],
  ["GET", "/api/v1/inventory/networks"],
  ["GET", "/api/v1/inventory/vlans"],
  ["GET", "/api/v1/inventory/topology"],
  ["GET", "/api/v1/inventory/clients"],
  ["GET", "/api/v1/inventory/ports"],
  ["GET", "/api/v1/inventory/changes"],
  ["GET", "/api/v1/inventory/lifecycle/gw-1"],
  ["GET", "/api/v1/networks/sites"],
  ["GET", "/api/v1/diagnostics/validation"],
  ["GET", "/api/v1/diagnostics/unifi"],
  ["GET", "/api/v1/devices"],
  ["GET", "/api/v1/clients"],
  ["GET", "/api/v1/networks"],
  ["GET", "/api/v1/overview"],
];

function parseCookies(req) {
  const header = String(req.headers?.cookie || "");
  const out = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isHttpsRequest(req) {
  if (req.socket?.encrypted) return true;
  return String(req.headers?.["x-forwarded-proto"] || "").toLowerCase() === "https";
}

function buildSessionCookie(sessionId, { req, maxAgeSec } = {}) {
  const parts = [
    `unifi_session=${encodeURIComponent(sessionId)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (isHttpsRequest(req)) parts.push("Secure");
  if (Number.isFinite(maxAgeSec)) parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`);
  return parts.join("; ");
}

function buildClearSessionCookie(req) {
  const parts = ["unifi_session=", "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (isHttpsRequest(req)) parts.push("Secure");
  return parts.join("; ");
}

function getRequestContext(req) {
  const forwarded = String(req.headers?.["x-forwarded-for"] || "").split(",")[0]?.trim();
  const sourceIp = forwarded || req.socket?.remoteAddress || "unknown";
  const userAgent = String(req.headers?.["user-agent"] || "").slice(0, 256);
  const requestId = String(req.headers?.["x-request-id"] || crypto.randomUUID()).slice(0, 64);
  return { sourceIp, userAgent, requestId };
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name ?? user.username,
    role: user.role,
    is_active: Boolean(user.is_active ?? 1),
    totp_enabled: Boolean(user.totp_enabled),
    must_change_password: Boolean(user.must_change_password),
    last_login_at_utc: user.last_login_at_utc ?? null,
  };
}

function getRequestRole(req) {
  if (req.__auth) {
    return {
      role: req.__auth.role,
      actor: req.__auth.actor,
      user: req.__auth.user,
      session: req.__auth.session,
      hasExplicitRole: true,
      isLegacyTest: Boolean(req.__auth.isLegacyTest),
    };
  }
  return { role: null, actor: "anonymous", user: null, session: null, hasExplicitRole: false, isLegacyTest: false };
}

function requireAuthenticated(req) {
  const ctx = getRequestRole(req);
  if (!ctx.hasExplicitRole || !ctx.role) {
    const err = new Error("Authentication required");
    err.statusCode = 401;
    throw err;
  }
  if (!BACKEND_ROLE_PERMS[ctx.role]) {
    const err = new Error("Invalid authentication credentials");
    err.statusCode = 401;
    throw err;
  }
  return ctx;
}

function requirePermission(req, allowedPerms) {
  const ctx = requireAuthenticated(req);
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

function resolveStoredSiteId(store, requestedSiteId, controllerId = "ctrl-primary") {
  if (!requestedSiteId || requestedSiteId === "all") return "all";
  const storedSites = store.queryStoredSites(controllerId);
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
  collector = null,
  orchestrator = null,
  inventorySync = null,
  flowSync = null,
  packetCapture = null,
  dnsIngestor = null,
  overviewTopUsage = new OverviewTopUsageService(store),
  responseCache = new ResponseCache(),
  perfTracker = new PerformanceTracker({ enableLoopMonitor: false }),
  connectionTestRateLimiter = new ConnectionTestRateLimiter(),
  publicDisplay = null,
  getDisplayConfig = () => readDisplayExposureConfig(process.env),
  allowPrivateControllerTests = false,
  allowLegacyHeaderAuthForTests = false,
  auditLog = new AuditLogService(store),
  authService = null,
  changeService = null,
  getClient = () => getClientFromEnv(),
  getLocalClient = () => getLocalClientFromEnv(),
}) {
  const collectionStateBySite = new Map();
  const displayService =
    publicDisplay ||
    new PublicDisplayService({
      store,
      overviewTopUsage,
      responseCache,
      getConfig: getDisplayConfig,
    });

  function getActiveCollector(controllerId) {
    if (orchestrator) {
      return orchestrator.getCollector(controllerId);
    }
    return controllerId === "ctrl-primary" ? collector : null;
  }

  function getActiveInventorySync(controllerId) {
    if (orchestrator) {
      return orchestrator.getInventorySync(controllerId);
    }
    return controllerId === "ctrl-primary" ? inventorySync : null;
  }

  function getActiveFlowSync(controllerId) {
    if (orchestrator) {
      return orchestrator.getFlowSync(controllerId);
    }
    return controllerId === "ctrl-primary" ? flowSync : null;
  }

  function getActiveDnsIngestor(controllerId) {
    if (orchestrator) {
      return orchestrator.getDnsIngestor(controllerId);
    }
    return controllerId === "ctrl-primary" ? dnsIngestor : null;
  }

  function getActiveClient(controllerId) {
    if (orchestrator) {
      return orchestrator.getIntegrationClient(controllerId);
    }
    return getClient();
  }

  function getActiveLocalClient(controllerId) {
    if (orchestrator) {
      return orchestrator.getLocalClientInfo(controllerId);
    }
    return getLocalClient();
  }

  const resolvedAuditLog = auditLog;
  const resolvedAuthService =
    authService ||
    new AuthService(store, {
      cipher: store.registry?.cipher || new CredentialCipher({ env: process.env }),
      auditLog: resolvedAuditLog,
      env: process.env,
    });
  const resolvedChangeService =
    changeService ||
    new ChangeManagementService(store, {
      authService: resolvedAuthService,
      auditLog: resolvedAuditLog,
      deviceRegistry: store.registry,
      env: process.env,
    });

  function isViewerClientNamesEnabled() {
    const row = store.db
      .prepare("SELECT value FROM system_settings WHERE key = 'VIEWER_SEES_CLIENT_NAMES'")
      .get();
    if (row) return String(row.value).toLowerCase() === "true";
    return String(process.env.VIEWER_SEES_CLIENT_NAMES || "false").trim().toLowerCase() === "true";
  }

  function requireClientDetailsAccess(req) {
    const ctx = requireAuthenticated(req);
    if (ctx.role === "viewer" && !isViewerClientNamesEnabled()) {
      const err = new Error("Forbidden: Viewer role cannot access per-client details");
      err.statusCode = 403;
      throw err;
    }
    return ctx;
  }

  function canAccessDevice(req, deviceId, level = "view") {
    const ctx = getRequestRole(req);
    if (ctx.isLegacyTest) return true;
    return resolvedAuthService.canAccessDevice(ctx.user, deviceId, level);
  }

  function resolveManagedDeviceContext(req, url) {
    const requestedId = String(
      url.searchParams.get("managedDeviceId") || req.headers["x-managed-device-id"] || ""
    ).trim();
    const { actor, role } = getRequestRole(req);

    if (requestedId) {
      const dev = store.registry.getDevice(requestedId);
      if (!dev || !canAccessDevice(req, dev.id, "view") || (dev.disabled && role !== "admin")) {
        const err = new Error(`Managed device '${requestedId}' not found`);
        err.statusCode = 404;
        throw err;
      }
      if (!dev.enabled) {
        const err = new Error(`Managed device '${requestedId}' is disabled`);
        err.statusCode = 409;
        throw err;
      }
      return { controllerId: dev.id, device: dev };
    }

    const pref = store.registry.getSelectedDevicePreference(actor);
    if (pref?.selected_controller_id) {
      const prefDev = store.registry.getDevice(pref.selected_controller_id);
      if (prefDev && prefDev.enabled && !prefDev.disabled && canAccessDevice(req, prefDev.id, "view")) {
        return { controllerId: prefDev.id, device: prefDev };
      }
    }

    const allEnabled = store.registry
      .listDevices({ includeDisabled: false })
      .filter((d) => !d.disabled && canAccessDevice(req, d.id, "view"));
    if (allEnabled.length > 0) {
      const def = allEnabled.find((d) => d.is_default) || allEnabled[0];
      return { controllerId: def.id, device: def };
    }

    const anyRegistered = store.registry.listDevices({ includeDisabled: true });
    if (anyRegistered.length > 0) {
      const hasAnyAccessible = anyRegistered.some((d) => canAccessDevice(req, d.id, "view"));
      if (!hasAnyAccessible && role !== "admin") {
        const err = new Error(
          "No UniFi controllers are assigned to your account. Ask an Admin to assign a device."
        );
        err.statusCode = 403;
        throw err;
      }
      const err = new Error(
        "No enabled managed UniFi controller is configured. Enable a controller in Administration -> Device Management."
      );
      err.statusCode = 503;
      throw err;
    }

    // Fallback for isolated single-device unit tests that do not bootstrap managed_devices
    return {
      controllerId: "ctrl-primary",
      device: {
        id: "ctrl-primary",
        name: "Primary UniFi Controller",
        site_reference: "default",
        enabled: true,
      },
    };
  }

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

  function resolveSnapshotForSite(requestedSiteId, controllerId = "ctrl-primary") {
    const activeCollector = getActiveCollector(controllerId);
    if (!activeCollector?.latestSnapshots || activeCollector.latestSnapshots.size === 0) return null;
    if (activeCollector.latestSnapshots.has(requestedSiteId)) {
      return activeCollector.latestSnapshots.get(requestedSiteId);
    }
    if (!requestedSiteId || requestedSiteId === "default") {
      const exactDefault = activeCollector.latestSites?.rawSites?.find(
        (s) => s.internalReference === "default" || s.id === "default"
      );
      if (exactDefault && activeCollector.latestSnapshots.has(String(exactDefault.id))) {
        return activeCollector.latestSnapshots.get(String(exactDefault.id));
      }
      return activeCollector.latestSnapshots.values().next().value || null;
    }
    return activeCollector.latestSnapshots.values().next().value || null;
  }

  function getCollectionState(siteId, controllerId = "ctrl-primary") {
    const collectorHealth = getActiveCollector(controllerId)?.getHealth();
    return (
      collectionStateBySite.get(`${controllerId}:${siteId}`) ?? {
        last_successful_collection_at: collectorHealth?.last_successful_collection_at ?? null,
        last_attempt_at: collectorHealth?.last_attempt_at ?? null,
        last_error_at: collectorHealth?.last_error_at ?? null,
        last_error: collectorHealth?.last_error ?? null,
        consecutive_failures: collectorHealth?.consecutive_failures ?? 0,
      }
    );
  }

  function recordCollectionSuccess(siteId, timestamp, controllerId = "ctrl-primary") {
    const state = {
      last_successful_collection_at: timestamp,
      last_attempt_at: timestamp,
      last_error_at: getCollectionState(siteId, controllerId).last_error_at,
      last_error: null,
      consecutive_failures: 0,
    };
    collectionStateBySite.set(`${controllerId}:${siteId}`, state);
    return state;
  }

  function recordCollectionError(siteId, err, controllerId = "ctrl-primary") {
    const prev = getCollectionState(siteId, controllerId);
    const nowIso = new Date().toISOString();
    const state = {
      last_successful_collection_at: prev.last_successful_collection_at,
      last_attempt_at: nowIso,
      last_error_at: nowIso,
      last_error: err?.message || "Collection failed",
      consecutive_failures: prev.consecutive_failures + 1,
    };
    collectionStateBySite.set(`${controllerId}:${siteId}`, state);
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
    let activeControllerId = "ctrl-primary";

    try {
      // Explicit public read-only display allow-list (unauthenticated, GET-only, allow-listed fields only)
      if (
        PUBLIC_ROUTE_ALLOWLIST.has(pathname) ||
        pathname.startsWith("/api/public/display/")
      ) {
        const displayConfig = displayService.getConfig();
        try {
          if (req.method !== "GET") {
            return sendPublicJson(
              res,
              405,
              { error: "Method not allowed" },
              displayConfig,
              { extraHeaders: { Allow: "GET" } }
            );
          }
          const enforcedConfig = displayService.enforceAccess(req, url);
          if (pathname === "/display") {
            return sendPublicJson(
              res,
              200,
              { status: "ok", mode: "public_display" },
              enforcedConfig
            );
          }
          if (!PUBLIC_ROUTE_ALLOWLIST.has(pathname)) {
            return sendPublicJson(res, 404, { error: "Display unavailable" }, enforcedConfig);
          }
          const params = displayService.validateQueryParams(url);
          if (pathname === "/api/public/display/config") {
            const payload = displayService.getPublicConfig({
              deviceId: params.deviceId,
              config: enforcedConfig,
            });
            return sendPublicJson(res, 200, payload, enforcedConfig, { maxAgeSec: 15 });
          }
          if (pathname === "/api/public/display/access-points") {
            const payload = displayService.getPublicAccessPoints({
              deviceId: params.deviceId,
              config: enforcedConfig,
            });
            return sendPublicJson(res, 200, payload, enforcedConfig, { maxAgeSec: 15 });
          }
          if (pathname === "/api/public/display/summary") {
            const dbT0 = performance.now();
            const payload = await displayService.getPublicSummary({
              deviceId: params.deviceId,
              apId: params.apId,
              range: params.range,
              config: enforcedConfig,
            });
            timing.addDb(performance.now() - dbT0);
            return sendPublicJson(res, 200, payload, enforcedConfig, { maxAgeSec: 15 });
          }
          return sendPublicJson(res, 404, { error: "Display unavailable" }, enforcedConfig);
        } catch (pubErr) {
          const status = pubErr.statusCode || 404;
          const safeMsg =
            status === 400
              ? "Invalid request parameters"
              : status === 429
                ? "Too many requests"
                : status === 405
                  ? "Method not allowed"
                  : status === 503
                    ? "Service unavailable"
                    : "Display unavailable";
          const extraHeaders = {};
          if (status === 429 && pubErr.retryAfterSec) {
            extraHeaders["Retry-After"] = String(pubErr.retryAfterSec);
          }
          return sendPublicJson(res, status, { error: safeMsg }, displayConfig, { extraHeaders });
        }
      }

      const reqCtx = getRequestContext(req);

      // ---- Phase 15 Public Auth Endpoints (setup-status, setup, login, logout) ----
      if (pathname === "/api/v1/auth/setup-status" && req.method === "GET") {
        return sendJson(res, 200, {
          data: resolvedAuthService.getSetupStatus(),
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/setup" && req.method === "POST") {
        const body = await readJsonBody(req);
        const createdUser = resolvedAuthService.createInitialAdmin(
          {
            setupToken: body?.setupToken ?? body?.setup_token,
            username: body?.username,
            displayName: body?.displayName ?? body?.display_name,
            password: body?.password,
          },
          reqCtx
        );
        const session = resolvedAuthService.createSession(createdUser, reqCtx);
        res.setHeader(
          "Set-Cookie",
          buildSessionCookie(session.id, {
            req,
            maxAgeSec: resolvedAuthService.sessionAbsoluteHours * 3600,
          })
        );
        return sendJson(res, 201, {
          data: {
            user: sanitizeUser(createdUser),
            csrf_token: session.csrf_token,
            permissions: Array.from(BACKEND_ROLE_PERMS[createdUser.role] || []),
          },
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/login" && req.method === "POST") {
        const body = await readJsonBody(req);
        const loginRes = resolvedAuthService.login(
          {
            username: body?.username,
            password: body?.password,
            totpCode: body?.totpCode ?? body?.totp_code ?? null,
            recoveryCode: body?.recoveryCode ?? body?.recovery_code ?? null,
          },
          reqCtx
        );
        if (loginRes.requires_totp) {
          return sendJson(res, 200, {
            data: { requires_totp: true },
            meta: buildMeta("auth_service", new Date().toISOString()),
          });
        }
        res.setHeader(
          "Set-Cookie",
          buildSessionCookie(loginRes.session.id, {
            req,
            maxAgeSec: resolvedAuthService.sessionAbsoluteHours * 3600,
          })
        );
        return sendJson(res, 200, {
          data: {
            user: sanitizeUser(loginRes.user),
            csrf_token: loginRes.session.csrf_token,
            must_change_password: Boolean(loginRes.user.must_change_password),
            permissions: Array.from(BACKEND_ROLE_PERMS[loginRes.user.role] || []),
          },
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/logout" && req.method === "POST") {
        const cookies = parseCookies(req);
        if (cookies.unifi_session) {
          resolvedAuthService.logout(cookies.unifi_session, reqCtx);
        }
        res.setHeader("Set-Cookie", buildClearSessionCookie(req));
        return sendJson(res, 200, {
          data: { ok: true },
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      // Every route outside the explicit public allow-list requires valid authentication
      const cookies = parseCookies(req);
      if (cookies.unifi_session) {
        const authed = resolvedAuthService.authenticateSession(cookies.unifi_session, reqCtx);
        if (!authed) {
          res.setHeader("Set-Cookie", buildClearSessionCookie(req));
        } else {
          req.__auth = {
            user: authed.user,
            session: authed.session,
            role: authed.user.role,
            actor: authed.user.username,
            isLegacyTest: false,
          };
          if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
            const csrfHeader = String(req.headers["x-csrf-token"] || "");
            const expected = String(authed.session.csrf_token || "");
            const a = Buffer.from(csrfHeader, "utf8");
            const b = Buffer.from(expected, "utf8");
            if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
              resolvedAuditLog.record({
                userId: authed.user.id,
                username: authed.user.username,
                role: authed.user.role,
                action: "csrf_validation_failed",
                targetType: "http_request",
                targetId: pathname,
                result: "denied",
                reasonCode: "csrf_invalid",
                ...reqCtx,
              });
              return sendJson(res, 403, { error: "Invalid or missing CSRF token" });
            }
          }
        }
      } else if (allowLegacyHeaderAuthForTests && req.headers["x-user-role"]) {
        const rawRole = String(req.headers["x-user-role"] || "").trim().toLowerCase();
        const mappedRole = mapLegacyRole(rawRole) || rawRole;
        const actor = String(req.headers["x-actor-name"] || rawRole || "operator")
          .trim()
          .slice(0, 64);
        req.__auth = {
          user: { id: actor, username: actor, role: mappedRole, isLegacyTest: true },
          session: null,
          role: mappedRole,
          actor,
          isLegacyTest: true,
        };
      }
      requireAuthenticated(req);

      // ---- Phase 15 Authenticated Account & Self-Service Routes ----
      if (pathname === "/api/v1/auth/me" && req.method === "GET") {
        const authCtx = getRequestRole(req);
        return sendJson(res, 200, {
          data: {
            user: sanitizeUser(authCtx.user),
            csrf_token: authCtx.session?.csrf_token ?? null,
            permissions: Array.from(BACKEND_ROLE_PERMS[authCtx.role] || []),
            viewer_sees_client_names: isViewerClientNamesEnabled(),
          },
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/change-password" && req.method === "POST") {
        const authCtx = requireAuthenticated(req);
        const body = await readJsonBody(req);
        const result = resolvedAuthService.changeOwnPassword(
          {
            user: authCtx.user,
            currentPassword: body?.currentPassword ?? body?.current_password,
            newPassword: body?.newPassword ?? body?.new_password,
          },
          reqCtx
        );
        return sendJson(res, 200, {
          data: result,
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/sessions" && req.method === "GET") {
        const authCtx = requireAuthenticated(req);
        const sessions = resolvedAuthService.listSessions(authCtx.user.id);
        return sendJson(res, 200, {
          data: sessions,
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname.startsWith("/api/v1/auth/sessions/") && req.method === "DELETE") {
        const authCtx = requireAuthenticated(req);
        const prefix = decodeURIComponent(pathname.slice("/api/v1/auth/sessions/".length));
        const revoked = resolvedAuthService.revokeSessionByPrefix(
          prefix,
          { actor: authCtx.user, targetUserId: authCtx.user.id },
          reqCtx
        );
        return sendJson(res, 200, {
          data: revoked,
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/totp/enrol" && req.method === "POST") {
        const authCtx = requireAuthenticated(req);
        const enrolment = resolvedAuthService.enrolTotp(authCtx.user, reqCtx);
        return sendJson(res, 200, {
          data: enrolment,
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/auth/totp/verify" && req.method === "POST") {
        const authCtx = requireAuthenticated(req);
        const body = await readJsonBody(req);
        const verified = resolvedAuthService.verifyAndEnableTotp(
          authCtx.user,
          body?.code,
          reqCtx
        );
        return sendJson(res, 200, {
          data: verified,
          meta: buildMeta("auth_service", new Date().toISOString()),
        });
      }

      // ---- Phase 15 Assigned Device Switcher List ----
      if (pathname === "/api/v1/devices" && req.method === "GET" && url.searchParams.get("scope") === "assigned") {
        const authCtx = requireAuthenticated(req);
        const allDevs = store.registry
          .listDevices({ includeDisabled: authCtx.role === "admin" })
          .filter((d) => !d.disabled && canAccessDevice(req, d.id, "view"));
        return sendJson(res, 200, {
          data: allDevs,
          meta: buildMeta("managed_devices", new Date().toISOString()),
        });
      }

      // ---- Phase 15 Admin Users, Assignments & Settings ----
      if (pathname === "/api/v1/admin/users") {
        const authCtx = requirePermission(req, ["manage_users"]);
        if (req.method === "POST") {
          const body = await readJsonBody(req);
          const created = resolvedAuthService.createUser(
            {
              username: body?.username,
              displayName: body?.displayName ?? body?.display_name,
              role: body?.role,
              password: body?.password,
              mustChangePassword: Boolean(body?.mustChangePassword ?? body?.must_change_password),
            },
            authCtx.user,
            reqCtx
          );
          return sendJson(res, 201, {
            data: created,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        return sendJson(res, 200, {
          data: resolvedAuthService.listUsers(),
          meta: buildMeta("user_management", new Date().toISOString()),
        });
      }

      if (pathname.startsWith("/api/v1/admin/users/")) {
        const authCtx = requirePermission(req, ["manage_users"]);
        const rest = pathname.slice("/api/v1/admin/users/".length);
        const parts = rest.split("/").filter(Boolean);
        const targetUserId = decodeURIComponent(parts[0] || "");
        if (!targetUserId) {
          return sendJson(res, 400, { error: "Missing user ID" });
        }
        if (parts.length === 1 && req.method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = resolvedAuthService.updateUser(
            targetUserId,
            {
              role: body?.role,
              displayName: body?.displayName ?? body?.display_name,
              disabled: body?.disabled,
            },
            authCtx.user,
            reqCtx
          );
          return sendJson(res, 200, {
            data: updated,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        if (parts.length === 1 && req.method === "DELETE") {
          const removed = resolvedAuthService.deleteUser(targetUserId, authCtx.user, reqCtx);
          return sendJson(res, 200, {
            data: removed,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        if (parts.length === 2 && parts[1] === "reset-password" && req.method === "POST") {
          const body = await readJsonBody(req);
          const resetRes = resolvedAuthService.resetUserPassword(
            targetUserId,
            body?.tempPassword ?? body?.temp_password ?? body?.password,
            authCtx.user,
            reqCtx
          );
          return sendJson(res, 200, {
            data: resetRes,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        if (parts.length === 2 && parts[1] === "assignments" && req.method === "PUT") {
          const body = await readJsonBody(req);
          const assignments = Array.isArray(body?.assignments) ? body.assignments : [];
          const saved = resolvedAuthService.setUserAssignments(
            targetUserId,
            assignments,
            authCtx.user,
            reqCtx
          );
          return sendJson(res, 200, {
            data: saved,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        if (parts.length === 2 && parts[1] === "sessions" && req.method === "GET") {
          return sendJson(res, 200, {
            data: resolvedAuthService.listSessions(targetUserId),
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
        if (parts.length === 3 && parts[1] === "sessions" && req.method === "DELETE") {
          const prefix = decodeURIComponent(parts[2] || "");
          const revoked = resolvedAuthService.revokeSessionByPrefix(
            prefix,
            { actor: authCtx.user, targetUserId },
            reqCtx
          );
          return sendJson(res, 200, {
            data: revoked,
            meta: buildMeta("user_management", new Date().toISOString()),
          });
        }
      }

      if (pathname === "/api/v1/admin/settings") {
        const authCtx = requirePermission(req, ["manage_settings"]);
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          const nowIso = new Date().toISOString();
          const upsert = store.db.prepare(`
            INSERT INTO system_settings (key, value, updated_by, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
              value = excluded.value,
              updated_by = excluded.updated_by,
              updated_at = excluded.updated_at
          `);
          const allowedKeys = [
            "CONTROLLER_WRITES_ENABLED",
            "VIEWER_SEES_CLIENT_NAMES",
            "ALLOW_PUBLIC_CONTROLLER_HOSTS",
            "AUDIT_RETENTION_DAYS",
          ];
          const updated = {};
          for (const key of allowedKeys) {
            if (body && Object.prototype.hasOwnProperty.call(body, key)) {
              const val = String(body[key]);
              upsert.run(key, val, authCtx.user.id, nowIso);
              updated[key] = val;
            }
          }
          resolvedAuditLog.record({
            userId: authCtx.user.id,
            username: authCtx.user.username,
            role: authCtx.role,
            action: "admin_settings_update",
            targetType: "system_settings",
            targetId: Object.keys(updated).join(",") || "none",
            result: "success",
            detail: { updated },
            ...reqCtx,
          });
          return sendJson(res, 200, {
            data: updated,
            meta: buildMeta("system_settings", nowIso),
          });
        }
        const rows = store.db.prepare("SELECT key, value, updated_at FROM system_settings").all();
        const settingsMap = Object.fromEntries(rows.map((r) => [r.key, r.value]));
        return sendJson(res, 200, {
          data: {
            CONTROLLER_WRITES_ENABLED: resolvedChangeService.isGlobalControllerWritesEnabled(),
            VIEWER_SEES_CLIENT_NAMES: isViewerClientNamesEnabled(),
            ALLOW_PUBLIC_CONTROLLER_HOSTS:
              String(settingsMap.ALLOW_PUBLIC_CONTROLLER_HOSTS || process.env.ALLOW_PUBLIC_CONTROLLER_HOSTS || "false")
                .toLowerCase() === "true",
            AUDIT_RETENTION_DAYS: Number(
              settingsMap.AUDIT_RETENTION_DAYS || process.env.AUDIT_RETENTION_DAYS || 365
            ),
          },
          meta: buildMeta("system_settings", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/admin/devices/inspect-cert" && req.method === "POST") {
        const authCtx = requirePermission(req, ["manage_devices"]);
        connectionTestRateLimiter.check(authCtx.actor);
        const body = await readJsonBody(req);
        const cert = await store.registry.inspectTlsFingerprint(body?.base_url, {
          allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
        });
        resolvedAuditLog.record({
          userId: authCtx.user.id,
          username: authCtx.user.username,
          role: authCtx.role,
          action: "device_cert_inspect",
          targetType: "managed_device",
          targetId: String(body?.base_url || "").slice(0, 128),
          result: "success",
          detail: { sha256_fingerprint: cert.sha256_fingerprint },
          ...reqCtx,
        });
        return sendJson(res, 200, {
          data: cert,
          meta: buildMeta("tls_inspect", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/admin/devices/probe" && req.method === "POST") {
        const authCtx = requirePermission(req, ["manage_devices"]);
        connectionTestRateLimiter.check(authCtx.actor);
        const body = await readJsonBody(req);
        const probe = await store.registry.probeCapabilities({
          ...(body || {}),
          allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
        });
        resolvedAuditLog.record({
          userId: authCtx.user.id,
          username: authCtx.user.username,
          role: authCtx.role,
          action: "device_capability_probe",
          targetType: "managed_device",
          targetId: String(body?.id || body?.base_url || "new").slice(0, 128),
          result: probe.reachable ? "success" : "failure",
          detail: { reachable: probe.reachable, checks: probe.checks },
          ...reqCtx,
        });
        return sendJson(res, 200, {
          data: probe,
          meta: buildMeta("capability_probe", new Date().toISOString()),
        });
      }

      // ---- Phase 15 Two-Step Change Confirmation & Controller Change Actions ----
      if (pathname === "/api/v1/changes/catalog" && req.method === "GET") {
        const authCtx = requireAuthenticated(req);
        const devId = url.searchParams.get("managedDeviceId") || null;
        if (devId && !canAccessDevice(req, devId, "view")) {
          return sendJson(res, 404, { error: `Managed device '${devId}' not found` });
        }
        return sendJson(res, 200, {
          data: resolvedChangeService.getCatalog({ user: authCtx.user, deviceId: devId }),
          meta: buildMeta("change_management", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/changes/preview" && req.method === "POST") {
        const authCtx = requireAuthenticated(req);
        const body = await readJsonBody(req);
        const preview = await resolvedChangeService.previewChange(
          {
            user: authCtx.user,
            deviceId: body?.device_id ?? body?.managedDeviceId ?? null,
            action: body?.action,
            params: body?.params || {},
          },
          reqCtx
        );
        return sendJson(res, 200, {
          data: preview,
          meta: buildMeta("change_management", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/changes" && req.method === "GET") {
        const authCtx = requireAuthenticated(req);
        const devId = url.searchParams.get("managedDeviceId") || null;
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const list = resolvedChangeService.listChanges({
          user: authCtx.user,
          deviceId: devId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50,
        });
        return sendJson(res, 200, {
          data: list,
          meta: buildMeta("change_management", new Date().toISOString()),
        });
      }

      if (pathname.startsWith("/api/v1/changes/") && req.method === "POST") {
        const authCtx = requireAuthenticated(req);
        const rest = pathname.slice("/api/v1/changes/".length);
        const parts = rest.split("/").filter(Boolean);
        const changeId = decodeURIComponent(parts[0] || "");
        const sub = parts[1];
        if (sub === "confirm") {
          const body = await readJsonBody(req);
          const applied = await resolvedChangeService.confirmChange(
            {
              user: authCtx.user,
              changeId,
              typedConfirmation: body?.typed_confirmation ?? body?.typedConfirmation ?? null,
              password: body?.password ?? null,
            },
            reqCtx
          );
          if (applied?.device_id) {
            responseCache.invalidateMatching(`ctrl=${applied.device_id}`);
          }
          return sendJson(res, 200, {
            data: applied,
            meta: buildMeta("change_management", new Date().toISOString()),
          });
        }
        if (sub === "cancel") {
          const cancelled = resolvedChangeService.cancelChange(
            { user: authCtx.user, changeId },
            reqCtx
          );
          return sendJson(res, 200, {
            data: cancelled,
            meta: buildMeta("change_management", new Date().toISOString()),
          });
        }
      }

      // ---- Phase 15 Tamper-Evident Audit Log ----
      if (pathname === "/api/v1/audit" && req.method === "GET") {
        const authCtx = requirePermission(req, ["view_audit", "view_own_audit"]);
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const offsetRaw = Number(url.searchParams.get("offset") || "0");
        const logs = resolvedAuditLog.queryLogs({
          callerRole: authCtx.role,
          callerUserId: authCtx.user?.id ?? authCtx.actor,
          userId: url.searchParams.get("userId") || undefined,
          action: url.searchParams.get("action") || undefined,
          result: url.searchParams.get("result") || undefined,
          deviceId: url.searchParams.get("deviceId") || url.searchParams.get("managedDeviceId") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          search: url.searchParams.get("search") || undefined,
          limit: Number.isFinite(limitRaw) ? limitRaw : 100,
          offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
        });
        return sendJson(res, 200, {
          data: logs,
          meta: buildMeta("audit_log", logs.entries[0]?.ts ?? null),
        });
      }

      if (pathname === "/api/v1/audit/export" && req.method === "GET") {
        const authCtx = requirePermission(req, ["view_audit"]);
        const csv = resolvedAuditLog.exportCsv({
          callerRole: authCtx.role,
          callerUserId: authCtx.user?.id ?? authCtx.actor,
          userId: url.searchParams.get("userId") || undefined,
          action: url.searchParams.get("action") || undefined,
          result: url.searchParams.get("result") || undefined,
          deviceId: url.searchParams.get("deviceId") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          search: url.searchParams.get("search") || undefined,
        });
        resolvedAuditLog.record({
          userId: authCtx.user?.id ?? null,
          username: authCtx.actor,
          role: authCtx.role,
          action: "audit_export_csv",
          targetType: "audit_log",
          targetId: "csv",
          result: "success",
          ...reqCtx,
        });
        res.writeHead(200, {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": "attachment; filename=\"audit_log.csv\"",
          "Cache-Control": "no-store",
        });
        res.end(csv);
        return;
      }

      if (pathname === "/api/v1/audit/verify" && req.method === "POST") {
        const authCtx = requirePermission(req, ["view_audit"]);
        const verification = resolvedAuditLog.verifyChain();
        resolvedAuditLog.record({
          userId: authCtx.user?.id ?? null,
          username: authCtx.actor,
          role: authCtx.role,
          action: "audit_chain_verify",
          targetType: "audit_log",
          targetId: "chain",
          result: verification.ok ? "success" : "failure",
          detail: verification,
          ...reqCtx,
        });
        return sendJson(res, 200, {
          data: verification,
          meta: buildMeta("audit_log", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/health") {
        const defaultCtrl = store.registry.getDefaultEnabledDevice();
        const defaultCollector = defaultCtrl
          ? getActiveCollector(defaultCtrl.id)
          : collector;
        return sendJson(res, 200, {
          status: "ok",
          mode: "unifi_integration_v1",
          phase: 13,
          collector_running: Boolean(
            orchestrator ? orchestrator.running : defaultCollector?.running
          ),
          managed_devices: store.registry.listDevices({ includeDisabled: true }).length,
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

      // ---- Phase 12: Multi-Device Registry & User Device Preference Endpoints ----

      if (pathname === "/api/v1/users/me/preferences/selected-device") {
        const { actor } = getRequestRole(req);
        if (req.method === "PUT") {
          const body = await readJsonBody(req);
          const nextId = String(body?.controller_id || body?.managedDeviceId || "").trim();
          const saved = store.registry.setSelectedDevicePreference(actor, nextId);
          return sendJson(res, 200, {
            data: { selected_device_id: saved?.selected_controller_id ?? null },
            meta: buildMeta("user_preferences", new Date().toISOString()),
          });
        }
        const selectedPref = store.registry.getSelectedDevicePreference(actor);
        const selectedId = selectedPref?.selected_controller_id ?? null;
        const resolved = selectedId ? store.registry.getDevice(selectedId) : null;
        const effective =
          resolved && resolved.enabled
            ? resolved
            : store.registry.getDefaultEnabledDevice();
        return sendJson(res, 200, {
          data: {
            selected_device_id: effective?.id ?? null,
            saved_device_id: selectedId,
          },
          meta: buildMeta("user_preferences", new Date().toISOString()),
        });
      }

      if (pathname === "/api/v1/devices/managed") {
        if (req.method === "POST") {
          const ctx = requirePermission(req, ["manage_devices"]);
          const body = await readJsonBody(req);
          const created = await store.registry.createDevice(body, {
            actor: ctx.actor,
            allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
          });
          orchestrator?.syncRegistry();
          return sendJson(res, 201, {
            data: created,
            meta: buildMeta("managed_devices", new Date().toISOString(), {
              controller_id: created.id,
            }),
          });
        }
        const includeDisabled = url.searchParams.get("includeDisabled") !== "false";
        const { actor, role } = getRequestRole(req);
        const devices = store.registry
          .listDevices({ includeDisabled })
          .filter((d) => (!d.disabled || role === "admin") && canAccessDevice(req, d.id, "view"));
        const savedId = store.registry.getSelectedDevicePreference(actor)?.selected_controller_id ?? null;
        const defaultDev = devices.find((d) => d.is_default && d.enabled) || devices.find((d) => d.enabled) || null;
        return sendJson(res, 200, {
          data: devices,
          meta: {
            ...buildMeta("managed_devices", new Date().toISOString()),
            default_device_id: defaultDev?.id ?? null,
            selected_device_id:
              savedId && devices.some((d) => d.id === savedId && d.enabled)
                ? savedId
                : defaultDev?.id ?? null,
          },
        });
      }

      if (pathname === "/api/v1/devices/managed/test" && req.method === "POST") {
        const ctx = requirePermission(req, ["manage_devices"]);
        connectionTestRateLimiter.check(ctx.actor);
        const body = await readJsonBody(req);
        const result = await store.registry.testConnection({
          id: body?.id,
          base_url: body?.base_url,
          api_key: body?.api_key,
          verify_tls: body?.verify_tls,
          actor: ctx.actor,
          allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
        });
        return sendJson(res, 200, {
          data: result,
          meta: buildMeta("managed_device_probe", new Date().toISOString()),
        });
      }

      if (pathname.startsWith("/api/v1/devices/managed/")) {
        const rest = pathname.slice("/api/v1/devices/managed/".length);
        const parts = rest.split("/").filter(Boolean);
        const targetId = decodeURIComponent(parts[0] || "");
        if (!targetId) {
          return sendJson(res, 400, { error: "Missing managed device ID" });
        }

        if (parts.length === 1) {
          if (req.method === "PATCH") {
            const ctx = requirePermission(req, ["manage_devices"]);
            const body = await readJsonBody(req);
            const updated = await store.registry.updateDevice(targetId, body, {
              actor: ctx.actor,
              allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
            });
            if (!updated) {
              return sendJson(res, 404, { error: `Managed device '${targetId}' not found` });
            }
            responseCache.invalidateMatching(`ctrl=${targetId}`);
            orchestrator?.syncRegistry();
            return sendJson(res, 200, {
              data: updated,
              meta: buildMeta("managed_devices", new Date().toISOString(), {
                controller_id: targetId,
              }),
            });
          }
          if (req.method === "DELETE") {
            const ctx = requirePermission(req, ["manage_devices"]);
            let replacementDeviceId = url.searchParams.get("replacementDeviceId") || null;
            if (!replacementDeviceId && req.headers["content-length"] && Number(req.headers["content-length"]) > 0) {
              const body = await readJsonBody(req);
              replacementDeviceId = body?.replacementDeviceId || null;
            }
            const resDelete = store.registry.deactivateDevice(targetId, {
              actor: ctx.actor,
              replacementDeviceId,
            });
            if (!resDelete) {
              return sendJson(res, 404, { error: `Managed device '${targetId}' not found` });
            }
            responseCache.invalidateMatching(`ctrl=${targetId}`);
            orchestrator?.syncRegistry();
            return sendJson(res, 200, {
              data: resDelete,
              meta: buildMeta("managed_devices", new Date().toISOString()),
            });
          }
          const dev = store.registry.getDevice(targetId);
          const { role } = getRequestRole(req);
          if (!dev || !canAccessDevice(req, targetId, "view") || (dev.disabled && role !== "admin")) {
            return sendJson(res, 404, { error: `Managed device '${targetId}' not found` });
          }
          return sendJson(res, 200, {
            data: dev,
            meta: buildMeta("managed_devices", dev.updated_at_utc, { controller_id: targetId }),
          });
        }

        if (parts.length === 2 && parts[1] === "credential" && req.method === "PUT") {
          const ctx = requirePermission(req, ["manage_devices"]);
          const body = await readJsonBody(req);
          const rotated = store.registry.replaceCredential(targetId, body, {
            actor: ctx.actor,
          });
          if (!rotated) {
            return sendJson(res, 404, { error: `Managed device '${targetId}' not found` });
          }
          responseCache.invalidateMatching(`ctrl=${targetId}`);
          orchestrator?.syncRegistry();
          return sendJson(res, 200, {
            data: rotated,
            meta: buildMeta("managed_devices", new Date().toISOString(), {
              controller_id: targetId,
            }),
          });
        }

        if (parts.length === 2 && parts[1] === "test" && req.method === "POST") {
          const ctx = requirePermission(req, ["manage_devices"]);
          connectionTestRateLimiter.check(ctx.actor);
          const result = await store.registry.testConnection({
            id: targetId,
            actor: ctx.actor,
            allowPrivateOpts: allowPrivateControllerTests ? { allowLoopback: true } : {},
          });
          return sendJson(res, 200, {
            data: result,
            meta: buildMeta("managed_device_probe", new Date().toISOString(), {
              controller_id: targetId,
            }),
          });
        }

        if (parts.length === 2 && parts[1] === "sync" && req.method === "POST") {
          const ctx = requirePermission(req, ["manage_devices"]);
          if (orchestrator) {
            const syncRes = await orchestrator.triggerSync(targetId, { actor: ctx.actor });
            overviewTopUsage.invalidateCache(targetId);
            return sendJson(res, 200, {
              data: syncRes,
              meta: buildMeta("multi_device_orchestrator", new Date().toISOString(), {
                controller_id: targetId,
              }),
            });
          }
          const activeCol = getActiveCollector(targetId);
          if (!activeCol) {
            return sendJson(res, 404, { error: `No collector runtime for '${targetId}'` });
          }
          const colRes = await activeCol.collectFullSnapshot();
          responseCache.invalidateMatching(`ctrl=${targetId}`);
          return sendJson(res, 200, {
            data: { controller_id: targetId, ok: colRes.status === "success", collector: colRes },
            meta: buildMeta("collector_scheduler", new Date().toISOString(), {
              controller_id: targetId,
            }),
          });
        }

        if (parts.length === 2 && parts[1] === "audit") {
          requirePermission(req, ["manage_devices", "view_audit"]);
          const limitRaw = Number(url.searchParams.get("limit") || "50");
          const logs = store.registry.getAuditLog({
            controllerId: targetId,
            limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 50,
          });
          return sendJson(res, 200, {
            data: logs,
            meta: buildMeta("managed_device_audit_log", logs[0]?.created_at_utc ?? null, {
              controller_id: targetId,
            }),
          });
        }
      }

      if (pathname === "/api/v1/admin/overview") {
        requirePermission(req, ["manage_users", "view_audit"]);
        const scopedCtrl = url.searchParams.get("managedDeviceId") || null;
        const data = store.queryAdminOverview({
          collector: scopedCtrl ? getActiveCollector(scopedCtrl) : collector,
          inventorySync: scopedCtrl ? getActiveInventorySync(scopedCtrl) : inventorySync,
          flowSync: scopedCtrl ? getActiveFlowSync(scopedCtrl) : flowSync,
          packetCapture,
          controllerId: scopedCtrl,
        });
        return sendJson(res, 200, {
          data: {
            ...data,
            managed_devices_health: orchestrator ? orchestrator.getDiagnosticsSummary() : null,
          },
          meta: buildMeta("system_governance", new Date().toISOString()),
        });
      }

      // ---- Device-Scoped Execution Context (Phase 12) ----
      const resolvedDeviceCtx = resolveManagedDeviceContext(req, url);
      const controllerId = resolvedDeviceCtx.controllerId;
      activeControllerId = controllerId;
      const activeCollector = getActiveCollector(controllerId);
      const activeInventorySync = getActiveInventorySync(controllerId);
      const activeFlowSync = getActiveFlowSync(controllerId);
      const activeDnsIngestor = getActiveDnsIngestor(controllerId);

      // ---- Phase 3 Collector & Historical Endpoints (read from persistent store) ----

      if (pathname === "/api/v1/diagnostics/collector") {
        const health = activeCollector?.getHealth() ?? { running: false, stale: true };
        const recentRuns = store.queryCollectionRuns({ limit: 5, controllerId });
        return sendJson(res, 200, {
          data: { ...health, controller_id: controllerId, recent_runs: recentRuns },
          meta: buildMeta("collector_scheduler", health.last_successful_collection_at, {
            stale: health.stale,
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/diagnostics/collection-history") {
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50;
        const runs = store.queryCollectionRuns({ limit, controllerId });
        return sendJson(res, 200, {
          data: runs,
          meta: buildMeta("sqlite_history", runs[0]?.started_at ?? null, {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/history/wan") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          interval: url.searchParams.get("interval") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const points = store.queryWanHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
          controllerId,
        });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            {
              controller_id: controllerId,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const points = store.queryDeviceHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
          controllerId,
        });
        const storedDevices = store.queryStoredDevices(siteId, controllerId);
        return sendJson(res, 200, {
          data: { points, devices: storedDevices },
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            {
              controller_id: controllerId,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const points = store.queryClientHistory({
          ...win,
          siteId,
          deviceId: requestedDevice ?? null,
          controllerId,
        });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            { controller_id: controllerId, from: win.from, to: win.to, interval: win.intervalLabel }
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const transitions = store.queryDeviceStatusHistory({
          ...win,
          siteId,
          deviceId: requestedDevice,
          controllerId,
        });
        return sendJson(res, 200, {
          data: transitions,
          meta: buildMeta("sqlite_history", transitions[0]?.time ?? null, {
            controller_id: controllerId,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const summary = store.queryTrafficAnalytics({ ...win, siteId, controllerId });
        const wanSeries = store.queryWanHistory({ ...win, siteId, deviceId: requestedDevice, controllerId });
        const clientSeries = store.queryClientHistory({ ...win, siteId, controllerId });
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
              controller_id: controllerId,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const top = store.queryTopDevices({ ...win, siteId, controllerId });
        return sendJson(res, 200, {
          data: top,
          meta: buildMeta(top.length > 0 ? "sqlite_history" : "not_collected", win.to, {
            controller_id: controllerId,
            from: win.from,
            to: win.to,
          }),
        });
      }

      if (pathname === "/api/v1/metrics/timeseries") {
        const requestedRange = url.searchParams.get("range") || "1h";
        const effectiveRange = requestedRange === "live" ? "15m" : requestedRange;
        const win = resolveTimeWindow({ range: effectiveRange });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const points = store.queryWanHistory({ ...win, siteId, controllerId });
        return sendJson(res, 200, {
          data: points,
          meta: buildMeta(
            points.length > 0 ? "sqlite_history" : "not_collected",
            points.at(-1)?.timestamp ?? null,
            { controller_id: controllerId, from: win.from, to: win.to, interval: win.intervalLabel }
          ),
        });
      }

      // ---- Phase 4 Traffic Analysis & Application Visibility Endpoints ----

      if (pathname === "/api/v1/traffic/overview") {
        return await sendCached(req, res, {
          key: `traffic:overview:ctrl=${controllerId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
            const summary = store.queryTrafficAnalytics({ ...win, siteId, controllerId });
            const wanSeries = store.queryWanHistory({ ...win, siteId, controllerId });
            const wanInterfaces = store.queryWanInterfaces(siteId, controllerId);
            const apUplinks = store.queryDeviceUplinkTraffic({ ...win, siteId, controllerId });
            const flowStats = store.queryLatestFlowStats("all", controllerId);
            const subsystemHealth = store.querySubsystemHealthLatest("all", controllerId);
            const flowApps = store.queryFlowApplications({ ...win, siteId: "all", controllerId });
            const flowTalkers = store.queryFlowTopTalkers({ ...win, siteId: "all", limit: 5, controllerId });

            const applications =
              flowApps.apps.length > 0
                ? flowApps.apps
                : store.queryApplicationTraffic({ ...win, siteId, controllerId });
            const categories =
              flowApps.categories.length > 0
                ? flowApps.categories
                : store.queryCategoryTraffic({ ...win, siteId, controllerId });
            const topTalkers =
              flowTalkers.length > 0
                ? flowTalkers
                : store.queryTopTalkers({ ...win, siteId, limit: 5, controllerId });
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
                  controller_id: controllerId,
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
        requireClientDetailsAccess(req);
        return await sendCached(req, res, {
          key: `traffic:talkers:ctrl=${controllerId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const direction = url.searchParams.get("direction") || "both";
            const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
            const flowClients = store.queryFlowTopTalkers({
              ...win,
              siteId: "all",
              direction,
              limit: 50,
              controllerId,
            });
            const clients =
              flowClients.length > 0
                ? flowClients
                : store.queryTopTalkers({ ...win, siteId, direction, limit: 50, controllerId });
            const apUplinks = store.queryDeviceUplinkTraffic({ ...win, siteId, controllerId });
            const flowStats = store.queryLatestFlowStats("all", controllerId);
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
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/applications") {
        return await sendCached(req, res, {
          key: `traffic:apps:ctrl=${controllerId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const win = resolveTimeWindow({
              range: url.searchParams.get("range") || undefined,
              from: url.searchParams.get("from") || undefined,
              to: url.searchParams.get("to") || undefined,
            });
            const search = url.searchParams.get("search") || "";
            const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
            const flowApps = store.queryFlowApplications({ ...win, siteId: "all", controllerId });
            const applications =
              flowApps.apps.length > 0
                ? flowApps.apps
                : store.queryApplicationTraffic({ ...win, siteId, controllerId });
            const categories =
              flowApps.categories.length > 0
                ? flowApps.categories
                : store.queryCategoryTraffic({ ...win, siteId, controllerId });
            const flowStats = store.queryLatestFlowStats("all", controllerId);
            const catalog = store.queryDpiCatalogSummary({ search, limit: 100, controllerId });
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
                custom_apps: store.queryCustomAppRules(controllerId),
                daily_top_apps: flowStats?.top_apps ?? [],
                daily_top_destinations: flowStats?.top_destinations ?? [],
                usage_available: usageAvailable,
                reason: usageAvailable
                  ? null
                  : "No v2 traffic flow or DPI statistics synced yet for this window.",
                catalog,
              },
              meta: buildMeta(usageAvailable ? "unifi_v2_traffic_flows" : "not_collected", win.to, {
                controller_id: controllerId,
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
            controllerId,
            domainPattern: body?.domain_pattern || body?.domain,
            appName: body?.app_name,
            categoryName: body?.category_name || "Custom Applications",
          });
          overviewTopUsage.invalidateCache(controllerId);
          responseCache.invalidateMatching(`ctrl=${controllerId}`);
          return sendJson(res, 201, {
            data: result,
            meta: buildMeta("custom_application_rules", new Date().toISOString(), {
              controller_id: controllerId,
            }),
          });
        }
        return sendJson(res, 200, {
          data: store.queryCustomAppRules(controllerId),
          meta: buildMeta("custom_application_rules", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname.startsWith("/api/v1/traffic/custom-apps/") && req.method === "DELETE") {
        const ruleId = decodeURIComponent(
          pathname.slice("/api/v1/traffic/custom-apps/".length)
        );
        const ok = store.deleteCustomAppRule(ruleId, controllerId);
        if (!ok) {
          return sendJson(res, 404, { error: `Custom app rule ${ruleId} not found` });
        }
        overviewTopUsage.invalidateCache(controllerId);
        responseCache.invalidateMatching(`ctrl=${controllerId}`);
        return sendJson(res, 200, {
          data: { deleted: true, rules: store.queryCustomAppRules(controllerId) },
          meta: buildMeta("custom_application_rules", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      // ---- Phase 11: Unknown Application Analysis & Website Visibility ----

      if (pathname === "/api/v1/websites/rules" && req.method === "POST") {
        const ctx = requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        if (
          ctx.hasExplicitRole &&
          ctx.role !== "network_engineer" &&
          ctx.role !== "admin"
        ) {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires network_engineer or admin access to promote rules`,
          });
        }
        const body = await readJsonBody(req);
        const promoted = store.promoteDomainRule({
          controllerId,
          domain: body?.domain || body?.domain_pattern,
          appName: body?.app_name,
          categoryName: body?.category_name || "Custom Applications",
          actor: ctx.actor,
          reason: body?.reason || "",
          confirmMedium: Boolean(body?.confirm_medium ?? body?.confirmMedium),
        });
        overviewTopUsage.invalidateCache(controllerId);
        responseCache.invalidateMatching(`ctrl=${controllerId}`);
        return sendJson(res, 201, {
          data: promoted,
          meta: buildMeta("custom_application_rules", new Date().toISOString(), {
            controller_id: controllerId,
          }),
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `websites:summary:ctrl=${controllerId}:${url.searchParams.toString()}:${ctx.role || "anon"}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryWebsitesSummary({ ...win, siteId, controllerId });
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta("domain_visibility", win.to, {
                controller_id: controllerId,
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/websites") {
        const ctx = getRequestRole(req);
        const includeClients =
          !ctx.hasExplicitRole ||
          ctx.role === "network_engineer" ||
          ctx.role === "admin" ||
          (ctx.role === "viewer" && isViewerClientNamesEnabled());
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `websites:list:ctrl=${controllerId}:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const result = store.queryWebsitesList({
              controllerId,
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
                controller_id: controllerId,
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/websites/") && pathname.endsWith("/clients")) {
        const ctx = getRequestRole(req);
        if (
          ctx.hasExplicitRole &&
          ctx.role !== "network_engineer" &&
          ctx.role !== "admin" &&
          !(ctx.role === "viewer" && isViewerClientNamesEnabled())
        ) {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires network_engineer or admin access for domain client attribution`,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `websites:dom-clients:ctrl=${controllerId}:${domain}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const result = store.queryWebsiteClients(domain, {
              controllerId,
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
                controller_id: controllerId,
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/websites/")) {
        const ctx = getRequestRole(req);
        const includeClients =
          !ctx.hasExplicitRole ||
          ctx.role === "network_engineer" ||
          ctx.role === "admin" ||
          (ctx.role === "viewer" && isViewerClientNamesEnabled());
        const domain = decodeURIComponent(pathname.slice("/api/v1/websites/".length));
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `websites:detail:ctrl=${controllerId}:${domain}:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const detail = store.queryWebsiteDetail(domain, {
              controllerId,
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
                controller_id: controllerId,
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/clients/") && pathname.endsWith("/websites")) {
        const ctx = getRequestRole(req);
        if (
          ctx.hasExplicitRole &&
          ctx.role !== "network_engineer" &&
          ctx.role !== "admin" &&
          !(ctx.role === "viewer" && isViewerClientNamesEnabled())
        ) {
          return sendJson(res, 403, {
            error: `Forbidden: role '${ctx.role}' requires network_engineer or admin access for client website history`,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `websites:client-hist:ctrl=${controllerId}:${clientId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const resHist = store.queryClientWebsites(clientId, {
              controllerId,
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
                controller_id: controllerId,
                from: win.from,
                to: win.to,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/unknown/summary") {
        const ctx = getRequestRole(req);
        const includeClients =
          !ctx.hasExplicitRole ||
          ctx.role === "network_engineer" ||
          ctx.role === "admin" ||
          (ctx.role === "viewer" && isViewerClientNamesEnabled());
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `unknown:summary:ctrl=${controllerId}:${url.searchParams.toString()}:c=${includeClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryUnknownTrafficSummary({ ...win, siteId, includeClients, controllerId });
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta(
                summary.total_unknown_flows > 0 ? "unknown_flow_classifications" : "not_collected",
                win.to,
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/traffic/unknown") {
        const ctx = getRequestRole(req);
        const maskClients =
          ctx.hasExplicitRole &&
          ctx.role !== "network_engineer" &&
          ctx.role !== "admin" &&
          !(ctx.role === "viewer" && isViewerClientNamesEnabled());
        const bypass = url.searchParams.get("fresh") === "1";
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "24h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `unknown:flows:ctrl=${controllerId}:${url.searchParams.toString()}:m=${maskClients ? 1 : 0}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const resFlows = store.queryUnknownTrafficFlows({
              controllerId,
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
                controller_id: controllerId,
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
          key: `websites:diagnostics:ctrl=${controllerId}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          bypass,
          compute: () => {
            const dbT0 = performance.now();
            const diag = store.queryDomainVisibilityDiagnostics({
              controllerId,
              dnsIngestor: activeDnsIngestor,
              packetCapture,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: diag,
              meta: buildMeta("domain_visibility", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/traffic/clients/")) {
        requireClientDetailsAccess(req);
        const clientId = decodeURIComponent(
          pathname.slice("/api/v1/traffic/clients/".length)
        );
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const detail = store.queryClientTrafficHistory({
          ...win,
          siteId,
          clientId,
          bucketSeconds: win.bucketSeconds,
          controllerId,
        });
        const clientsList = store.queryRankedClientList({ ...win, siteId, limit: 200, controllerId });
        const targetMac = detail.targetMac;
        const flowsRes = targetMac
          ? store.queryTrafficFlows({ ...win, clientMac: targetMac, limit: 50, controllerId })
          : { total: 0, rows: [] };
        const flowApps = targetMac
          ? store.queryFlowApplications({ ...win, clientMac: targetMac, controllerId })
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
            { controller_id: controllerId, from: win.from, to: win.to, interval: win.intervalLabel }
          ),
        });
      }

      // ---- Phase 10.1: Overview Top Applications & Users ----

      if (pathname === "/api/v1/overview/top-usage") {
        const ctx = getRequestRole(req);
        const includeUsers =
          !ctx.hasExplicitRole ||
          ctx.role === "network_engineer" ||
          ctx.role === "admin" ||
          (ctx.role === "viewer" && isViewerClientNamesEnabled());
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
        const resolvedSiteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const cacheKey = `topUsage:summary:ctrl=${controllerId}:${url.searchParams.toString()}:u=${includeUsers ? 1 : 0}`;
        return await sendCached(req, res, {
          key: cacheKey,
          ttlMs: CACHE_TTL_POLICY_MS.topUsage,
          compute: () => {
            const dbT0 = performance.now();
            const payload = overviewTopUsage.getTopUsage({
              controllerId,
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
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/overview/top-usage/users/")) {
        requireClientDetailsAccess(req);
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
        const resolvedSiteId = resolveStoredSiteId(store, requestedSite, controllerId);
        return await sendCached(req, res, {
          key: `topUsage:user:ctrl=${controllerId}:${clientId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.topUsage,
          compute: () => {
            const dbT0 = performance.now();
            const detail = overviewTopUsage.getTopUsageUserDetail({
              controllerId,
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
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      // ---- Phase 7: Dashboard Rankings, WAN Investigation & Packet Analyzer ----

      if (pathname === "/api/v1/dashboard/top-applications") {
        return await sendCached(req, res, {
          key: `dashboard:apps:ctrl=${controllerId}:${url.searchParams.toString()}`,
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
            const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
            const result = store.queryDashboardTopApplications({
              controllerId,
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
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/dashboard/top-clients") {
        return await sendCached(req, res, {
          key: `dashboard:clients:ctrl=${controllerId}:${url.searchParams.toString()}`,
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
            const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
            const result = store.queryDashboardTopClients({
              controllerId,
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
                { controller_id: controllerId, from: win.from, to: win.to }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/investigation/traffic") {
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const limitRaw = Number(url.searchParams.get("limit") || "25");
        const result = store.queryWanBucketInvestigation({
          controllerId,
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
              controller_id: controllerId,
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
        const caps = await packetCapture.probeCapabilities({ controllerId, controller: managedDevice });
        return sendJson(res, 200, {
          data: caps,
          meta: buildMeta("packet_capture_adapter", caps.probed_at_utc, { controller_id: controllerId }),
        });
      }

      if (pathname === "/api/v1/packets/interfaces") {
        requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        if (!packetCapture) {
          return sendJson(res, 503, { error: "PacketCaptureManager not initialized" });
        }
        const caps = await packetCapture.probeCapabilities({ controllerId, controller: managedDevice });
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
          meta: buildMeta("packet_capture_adapter", caps.probed_at_utc, { controller_id: controllerId }),
        });
      }

      if (pathname === "/api/v1/packets/audit") {
        requirePermission(req, ["view_audit", "manage_capture_policy", "view_packet_headers"]);
        const sessionId = url.searchParams.get("sessionId") || undefined;
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const events = store.queryPacketAuditEvents({
          controllerId,
          sessionId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 100,
        });
        return sendJson(res, 200, {
          data: events,
          meta: buildMeta("packet_audit_events", events[0]?.created_at_utc ?? null, {
            controller_id: controllerId,
          }),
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
          controllerId,
          buffer: buf,
          originalFilename: filename,
          siteId: resolveStoredSiteId(store, requestedSite, controllerId),
          actor: ctx.actor,
        });
        return sendJson(res, 201, {
          data: session,
          meta: buildMeta("pcap_import", session?.updated_at_utc ?? new Date().toISOString(), {
            controller_id: controllerId,
          }),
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
            controllerId,
            siteId: resolveStoredSiteId(store, body.siteId || requestedSite, controllerId),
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
            meta: buildMeta(session.source_id, session.created_at_utc, { controller_id: controllerId }),
          });
        }
        requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const siteFilter = url.searchParams.get("siteId")
          ? resolveStoredSiteId(store, requestedSite, controllerId)
          : undefined;
        const sessions = store.queryCaptureSessions({
          controllerId,
          siteId: siteFilter,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 200) : 50,
        });
        return sendJson(res, 200, {
          data: sessions,
          meta: buildMeta("packet_capture_sessions", sessions[0]?.updated_at_utc ?? null, {
            controller_id: controllerId,
          }),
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
            const deleted = packetCapture.deleteSession(sessionId, {
              actor: ctx.actor,
              controllerId,
            });
            return sendJson(res, 200, {
              data: deleted,
              meta: buildMeta("packet_capture_sessions", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            });
          }
          requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
          const session = store.queryCaptureSession(sessionId, controllerId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc, { controller_id: controllerId }),
          });
        }

        if (parts.length === 2 && parts[1] === "start" && req.method === "POST") {
          const ctx = requirePermission(req, "manage_capture_policy");
          const session = await packetCapture.startSession(sessionId, {
            actor: ctx.actor,
            controllerId,
          });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc, { controller_id: controllerId }),
          });
        }

        if (parts.length === 2 && parts[1] === "stop" && req.method === "POST") {
          const ctx = requirePermission(req, "manage_capture_policy");
          const session = await packetCapture.stopSession(sessionId, {
            actor: ctx.actor,
            controllerId,
          });
          return sendJson(res, 200, {
            data: session,
            meta: buildMeta(session.source_id, session.updated_at_utc, { controller_id: controllerId }),
          });
        }

        if (parts.length === 2 && parts[1] === "stats") {
          requirePermission(req, ["view_packet_headers", "manage_capture_policy"]);
          const session = store.queryCaptureSession(sessionId, controllerId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          const stats = store.queryCaptureStats(sessionId);
          return sendJson(res, 200, {
            data: { session, ...stats },
            meta: buildMeta(session.source_id, session.updated_at_utc, { controller_id: controllerId }),
          });
        }

        if (parts.length === 2 && parts[1] === "download") {
          const ctx = requirePermission(req, "export_pcap");
          const session = store.queryCaptureSession(sessionId, controllerId);
          if (!session || !session.file_id) {
            return sendJson(res, 404, { error: `Capture file for ${sessionId} not found` });
          }
          const file = store.queryCaptureFile(session.file_id, controllerId);
          if (!file || file.deleted_at_utc) {
            return sendJson(res, 404, { error: "Capture file deleted or unavailable" });
          }
          const fullPath = packetCapture.resolveSafeFilePath(file.relative_name);
          if (!fs.existsSync(fullPath)) {
            return sendJson(res, 404, { error: "Capture file missing on disk" });
          }
          store.adjustFileActiveDownloads(file.file_id, 1);
          store.logPacketAudit({
            controllerId,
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
          const session = store.queryCaptureSession(sessionId, controllerId);
          if (!session) return sendJson(res, 404, { error: `Session ${sessionId} not found` });
          const limitRaw = Number(url.searchParams.get("limit") || "100");
          const offsetRaw = Number(url.searchParams.get("offset") || "0");
          const resData = store.querySessionPackets(sessionId, {
            controllerId,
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
            meta: buildMeta(session.source_id, session.updated_at_utc, { controller_id: controllerId }),
          });
        }

        if (parts.length === 3 && parts[1] === "packets") {
          const ctx = requirePermission(req, "view_packet_headers");
          const packetId = decodeURIComponent(parts[2]);
          const wantsPayload = url.searchParams.get("includePayload") === "true";
          const perms = ctx.hasExplicitRole ? BACKEND_ROLE_PERMS[ctx.role] : null;
          const allowPayload = wantsPayload && (!ctx.hasExplicitRole || perms?.has("view_packet_payload"));
          const detail = packetCapture.getPacketDetailWithPayload(sessionId, packetId, {
            controllerId,
            includePayload: Boolean(allowPayload),
            actor: ctx.actor,
          });
          if (!detail) return sendJson(res, 404, { error: `Packet ${packetId} not found` });
          return sendJson(res, 200, {
            data: detail,
            meta: buildMeta("pcap_decoder", detail.timestamp, { controller_id: controllerId }),
          });
        }
      }

      // ---- Phase 8: Security Posture, Protocols, DNS/TLS, Conversations, Reports & Admin ----

      if (pathname === "/api/v1/security/sync" && req.method === "POST") {
        const { client, siteId } = getActiveLocalClient(controllerId);
        const startedAt = new Date().toISOString();
        const secRunId = store.startSecuritySyncRun(startedAt, controllerId);
        try {
          const rawPolicies = await client.getFirewallPolicies();
          const policies = rawPolicies.map((p) => normalizeFirewallPolicy(p, siteId, startedAt));
          const upserted = store.upsertFirewallPolicies(policies, controllerId);
          if (activeFlowSync) activeFlowSync.lastPolicySyncAtMs = Date.now();
          store.finishSecuritySyncRun(secRunId, {
            finishedAt: new Date().toISOString(),
            status: "ok",
            policiesUpserted: upserted,
          });
          return sendJson(res, 200, {
            data: { status: "ok", policies_upserted: upserted },
            meta: buildMeta("unifi_v2_firewall_policies", new Date().toISOString(), {
              controller_id: controllerId,
            }),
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const limitRaw = Number(url.searchParams.get("limit") || "200");
        const data = store.querySecurityPosture({
          controllerId,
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
            { controller_id: controllerId, from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/traffic/protocols") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const limitRaw = Number(url.searchParams.get("limit") || "50");
        const resData = store.queryProtocolBreakdown({
          controllerId,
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
            { controller_id: controllerId, from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/investigation/dns-tls") {
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const data = store.queryDnsTlsMetadata({
          controllerId,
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
            { controller_id: controllerId, from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/conversations") {
        requireClientDetailsAccess(req);
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") === "live" ? "15m" : url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const rows = store.queryConversations({
          controllerId,
          from: win.from,
          to: win.to,
          siteId,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 250) : 100,
        });
        return sendJson(res, 200, {
          data: rows,
          meta: buildMeta(rows.length > 0 ? "unifi_v2_traffic_flows" : "not_collected", win.to, {
            controller_id: controllerId,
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
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const dataset = store.queryReportDataset({
          controllerId,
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
            "Content-Disposition": `attachment; filename="unifi_${controllerId}_${safeType}_${win.from.slice(0, 10)}.csv"`,
            "Cache-Control": "no-store",
          });
          res.end(csv);
          return;
        }

        return sendJson(res, 200, {
          data: {
            report_type: type,
            controller_id: controllerId,
            generated_at_utc: new Date().toISOString(),
            from: win.from,
            to: win.to,
            row_count: dataset.rows.length,
            columns: dataset.columns,
            rows: dataset.rows,
          },
          meta: buildMeta("sqlite_history", new Date().toISOString(), {
            controller_id: controllerId,
            from: win.from,
            to: win.to,
          }),
        });
      }

      // ---- Phase 6: Flow Logs, System Log & Alert Management Endpoints ----

      if (pathname === "/api/v1/traffic/flows") {
        requireClientDetailsAccess(req);
        const win = resolveTimeWindow({
          range: url.searchParams.get("range") || "1h",
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
        });
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const offsetRaw = Number(url.searchParams.get("offset") || "0");
        const result = store.queryTrafficFlows({
          controllerId,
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
            { controller_id: controllerId, from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/flows/sync" && req.method === "POST") {
        if (!activeFlowSync) {
          return sendJson(res, 503, { error: `FlowSyncManager not initialized for ${controllerId}` });
        }
        const syncRes = await activeFlowSync.syncOnce();
        return sendJson(res, 200, {
          data: syncRes,
          meta: buildMeta("unifi_v2_traffic_flows", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/diagnostics/flows") {
        return await sendCached(req, res, {
          key: `traffic:diag-flows:ctrl=${controllerId}:${activeFlowSync?.retentionDays ?? 7}:${activeFlowSync?.maxRows ?? 250000}`,
          ttlMs: CACHE_TTL_POLICY_MS.traffic,
          compute: () => {
            const dbT0 = performance.now();
            const diag = store.queryFlowDiagnostics({
              controllerId,
              retentionDays: activeFlowSync?.retentionDays ?? 7,
              maxRows: activeFlowSync?.maxRows ?? 250000,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: {
                ...diag,
                running: Boolean(activeFlowSync?.running),
              },
              meta: buildMeta("unifi_v2_traffic_flows", diag.sync_runs[0]?.started_at_utc ?? null, {
                controller_id: controllerId,
              }),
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
          controllerId,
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
            { controller_id: controllerId, from: win.from, to: win.to }
          ),
        });
      }

      if (pathname === "/api/v1/alerts/rules") {
        if (req.method === "PUT") {
          const authCtx = requirePermission(req, ["manage_alerts"]);
          const body = await readJsonBody(req);
          if (!body?.rule_id) {
            return sendJson(res, 400, { error: "rule_id is required" });
          }
          const updated = store.updateAlertRule({
            controllerId,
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
          resolvedAuditLog.record({
            userId: authCtx.user?.id ?? null,
            username: authCtx.actor,
            role: authCtx.role,
            action: "alert_rule_update",
            targetType: "alert_rule",
            targetId: String(body.rule_id),
            deviceId: controllerId,
            result: "success",
            detail: { after: updated },
            ...reqCtx,
          });
        }
        return sendJson(res, 200, {
          data: store.queryAlertRules({ controllerId }),
          meta: buildMeta("alert_engine", new Date().toISOString(), { controller_id: controllerId }),
        });
      }

      if (pathname === "/api/v1/alerts") {
        if (req.method === "POST") {
          const authCtx = requirePermission(req, ["manage_alerts"]);
          const body = await readJsonBody(req);
          if (!body?.id || !["open", "acknowledged", "resolved"].includes(body.status)) {
            return sendJson(res, 400, { error: "id and valid status (open|acknowledged|resolved) are required" });
          }
          const ok = store.updateAlertEventStatus({
            controllerId,
            id: body.id,
            status: body.status,
            owner: body.owner,
          });
          if (!ok) {
            return sendJson(res, 404, { error: `Alert ${body.id} not found` });
          }
          resolvedAuditLog.record({
            userId: authCtx.user?.id ?? null,
            username: authCtx.actor,
            role: authCtx.role,
            action: "alert_status_update",
            targetType: "alert_event",
            targetId: String(body.id),
            deviceId: controllerId,
            result: "success",
            detail: { status: body.status, owner: body.owner ?? null },
            ...reqCtx,
          });
        }
        const statusFilter = url.searchParams.get("status") || undefined;
        const events = store.queryAlertEvents({ controllerId, status: statusFilter, limit: 100 });
        return sendJson(res, 200, {
          data: events,
          meta: buildMeta("alert_engine", events[0]?.last_seen ?? new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/diagnostics/traffic") {
        const siteId = resolveStoredSiteId(store, requestedSite, controllerId);
        const diag = store.queryTrafficDiagnostics(siteId, controllerId);
        let applicationVersion = null;
        try {
          const { client } = getActiveClient(controllerId);
          const infoRes = await client.getInfoOptional();
          applicationVersion = infoRes.info?.applicationVersion ?? null;
        } catch {
          applicationVersion = null;
        }
        return sendJson(res, 200, {
          data: {
            ...diag,
            controller_id: controllerId,
            application_version: applicationVersion,
            capabilities: PHASE4_API_CAPABILITIES,
          },
          meta: buildMeta("unifi_integration_v1", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      // ---- Phase 5 Inventory, VLAN & Device Intelligence Endpoints ----

      if (pathname === "/api/v1/diagnostics/inventory/capabilities") {
        try {
          const { client, siteId, baseUrl } = getActiveLocalClient(controllerId);
          const capabilities = await client.probeCapabilities();
          if (activeInventorySync) activeInventorySync.lastCapabilities = capabilities;
          return sendJson(res, 200, {
            data: {
              controller_id: controllerId,
              configured: true,
              base_url: baseUrl,
              site: siteId,
              probed_at_utc: new Date().toISOString(),
              capabilities,
            },
            meta: buildMeta("unifi_local_controller", new Date().toISOString(), {
              controller_id: controllerId,
            }),
          });
        } catch (err) {
          return sendJson(res, 200, {
            data: {
              controller_id: controllerId,
              configured: false,
              error: err.message,
              probed_at_utc: new Date().toISOString(),
              capabilities: [],
            },
            meta: buildMeta("not_collected", null, { controller_id: controllerId }),
          });
        }
      }

      if (pathname === "/api/v1/diagnostics/inventory") {
        const invSite = url.searchParams.get("site") || "all";
        const diag = store.queryInventoryDiagnostics(invSite, controllerId);
        let localConfigured = false;
        let localError = null;
        try {
          getActiveLocalClient(controllerId);
          localConfigured = true;
        } catch (err) {
          localError = err.message;
        }

        // Cross-API count reconciliation against stored Integration API counts
        const integrationDevices = store.queryStoredDevices("all", controllerId).length;
        const integrationClientsLatest = store.db
          .prepare(
            "SELECT normalized_count FROM client_snapshots WHERE controller_id = ? AND device_id IS NULL ORDER BY time DESC LIMIT 1"
          )
          .get(controllerId)?.normalized_count ?? null;

        return sendJson(res, 200, {
          data: {
            controller_id: controllerId,
            local_configured: localConfigured,
            local_error: localError,
            capabilities: activeInventorySync?.lastCapabilities ?? [],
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
            diag.sync_runs[0]?.started_at_utc ?? null,
            { controller_id: controllerId }
          ),
        });
      }

      if (pathname === "/api/v1/inventory/sync" && req.method === "POST") {
        if (!activeInventorySync) {
          return sendJson(res, 503, { error: `InventorySyncManager not initialized for ${controllerId}` });
        }
        const resSync = await activeInventorySync.syncOnce();
        responseCache.invalidateMatching(`ctrl=${controllerId}`);
        return sendJson(res, 200, {
          data: resSync,
          meta: buildMeta("unifi_local_controller", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/summary") {
        const invSite = url.searchParams.get("site") || "all";
        return await sendCached(req, res, {
          key: `inventory:summary:ctrl=${controllerId}:${invSite}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const summary = store.queryInventorySummary(invSite, controllerId);
            timing.addDb(performance.now() - dbT0);
            return {
              data: summary,
              meta: buildMeta(summary.devices.total > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/inventory/devices") {
        return await sendCached(req, res, {
          key: `inventory:devices:ctrl=${controllerId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const devices = store.queryInventoryDevices({
              controllerId,
              siteId: url.searchParams.get("site") || "all",
              role: url.searchParams.get("role") || undefined,
              online: url.searchParams.get("online") || undefined,
              vlan: url.searchParams.get("vlan") || undefined,
            });
            timing.addDb(performance.now() - dbT0);
            return {
              data: devices,
              meta: buildMeta(devices.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            };
          },
        });
      }

      if (pathname.startsWith("/api/v1/inventory/devices/")) {
        const deviceId = decodeURIComponent(pathname.slice("/api/v1/inventory/devices/".length));
        const detail = store.queryInventoryDeviceDetail(deviceId, controllerId);
        if (!detail) {
          return sendJson(res, 404, { error: `Device ${deviceId} not found in inventory` });
        }
        return sendJson(res, 200, {
          data: detail,
          meta: buildMeta("unifi_local_controller", detail.device.updated_at_utc, {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/networks") {
        const invSite = url.searchParams.get("site") || "all";
        const nets = store.queryInventoryNetworks(invSite, controllerId);
        return sendJson(res, 200, {
          data: nets,
          meta: buildMeta(nets.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/vlans") {
        const invSite = url.searchParams.get("site") || "all";
        const vlans = store.queryInventoryVlans(invSite, controllerId);
        return sendJson(res, 200, {
          data: vlans,
          meta: buildMeta(vlans.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/topology") {
        const invSite = url.searchParams.get("site") || "all";
        const topo = store.queryInventoryTopology(invSite, controllerId);
        return sendJson(res, 200, {
          data: topo,
          meta: buildMeta(topo.nodes.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/clients") {
        requireClientDetailsAccess(req);
        return await sendCached(req, res, {
          key: `inventory:clients:ctrl=${controllerId}:${url.searchParams.toString()}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: () => {
            const dbT0 = performance.now();
            const limitRaw = url.searchParams.get("limit");
            const offsetRaw = url.searchParams.get("offset");
            const clients = store.queryInventoryClients({
              controllerId,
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
              meta: buildMeta(clients.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            };
          },
        });
      }

      if (pathname === "/api/v1/inventory/ports") {
        const ports = store.queryInventoryPorts({
          controllerId,
          siteId: url.searchParams.get("site") || "all",
          deviceId: url.searchParams.get("device_id") || undefined,
        });
        return sendJson(res, 200, {
          data: ports,
          meta: buildMeta(ports.length > 0 ? "unifi_local_controller" : "not_collected", new Date().toISOString(), {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname === "/api/v1/inventory/changes") {
        const limitRaw = Number(url.searchParams.get("limit") || "100");
        const changes = store.queryInventoryChanges({
          controllerId,
          entityType: url.searchParams.get("entity_type") || undefined,
          changeType: url.searchParams.get("change_type") || undefined,
          from: url.searchParams.get("from") || undefined,
          to: url.searchParams.get("to") || undefined,
          limit: Number.isFinite(limitRaw) ? Math.min(Math.max(1, limitRaw), 500) : 100,
        });
        return sendJson(res, 200, {
          data: changes,
          meta: buildMeta("unifi_local_controller", changes[0]?.observed_at_utc ?? null, {
            controller_id: controllerId,
          }),
        });
      }

      if (pathname.startsWith("/api/v1/inventory/lifecycle/")) {
        const deviceId = decodeURIComponent(pathname.slice("/api/v1/inventory/lifecycle/".length));
        const timeline = store.queryDeviceLifecycle(deviceId, controllerId);
        return sendJson(res, 200, {
          data: timeline,
          meta: buildMeta("unifi_local_controller", timeline[0]?.time ?? null, {
            controller_id: controllerId,
          }),
        });
      }

      // ---- Phase 1 & 2 Live UniFi Integration API Endpoints ----

      const forceFresh = url.searchParams.get("fresh") === "1";

      if (pathname === "/api/v1/networks/sites") {
        return await sendCached(req, res, {
          key: `live:sites:ctrl=${controllerId}:${forceFresh ? "fresh" : "snap"}`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: async () => {
            if (!forceFresh && activeCollector?.latestSites?.sites?.length > 0) {
              return {
                data: activeCollector.latestSites.sites,
                meta: buildMeta("unifi_integration_v1", activeCollector.latestSites.observedAt, {
                  controller_id: controllerId,
                }),
              };
            }
            const stored = store.queryStoredSites(controllerId);
            if (!forceFresh && stored.length > 0) {
              return {
                data: stored.map((s) => ({
                  id: s.id,
                  name: s.name,
                  description: null,
                })),
                meta: buildMeta("unifi_integration_v1", stored[0].last_seen_at, {
                  controller_id: controllerId,
                }),
              };
            }
            const { client } = getActiveClient(controllerId);
            const uniT0 = performance.now();
            const rawSites = await client.getSites();
            timing.addUnifi(performance.now() - uniT0);
            return {
              data: normalizeSites(rawSites),
              meta: buildMeta("unifi_integration_v1", new Date().toISOString(), {
                controller_id: controllerId,
              }),
            };
          },
        });
      }

      if (!forceFresh) {
        const snap = resolveSnapshotForSite(requestedSite, controllerId);
        if (snap) {
          if (pathname === "/api/v1/devices") {
            return await sendCached(req, res, {
              key: `live:devices:ctrl=${controllerId}:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.devices.map(stripInternalDeviceFields),
                meta: buildMeta("unifi_integration_v1", snap.observedAt, {
                  controller_id: controllerId,
                }),
              }),
            });
          }
          if (pathname === "/api/v1/clients") {
            requireClientDetailsAccess(req);
            return await sendCached(req, res, {
              key: `live:clients:ctrl=${controllerId}:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.clients.map(stripInternalClientFields),
                meta: buildMeta("unifi_integration_v1", snap.observedAt, {
                  controller_id: controllerId,
                }),
              }),
            });
          }
          if (pathname === "/api/v1/networks") {
            return await sendCached(req, res, {
              key: `live:networks:ctrl=${controllerId}:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.inventory,
              compute: () => ({
                data: snap.networks,
                meta: buildMeta(
                  snap.networksSupported ? "unifi_integration_v1" : "not_collected",
                  snap.observedAt,
                  { controller_id: controllerId }
                ),
              }),
            });
          }
          if (pathname === "/api/v1/overview") {
            return await sendCached(req, res, {
              key: `live:overview:ctrl=${controllerId}:${snap.siteId}:${snap.observedAt}`,
              ttlMs: CACHE_TTL_POLICY_MS.live,
              compute: () => ({
                data: snap.overview,
                meta: buildMeta("unifi_integration_v1", snap.observedAt, {
                  controller_id: controllerId,
                }),
              }),
            });
          }
        }
      }

      const { client, host, verifyTls } = getActiveClient(controllerId);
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
        const collectionState = recordCollectionSuccess(siteId, observedAt, controllerId);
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
          data: { ...report, controller_id: controllerId },
          meta: buildMeta("unifi_integration_v1", observedAt, { controller_id: controllerId }),
        });
      }

      if (pathname === "/api/v1/diagnostics/unifi") {
        const [devicesMeta, clientsMeta, networksMeta] = await Promise.all([
          client.getDevicesWithStatsMeta(siteId),
          client.getClientsWithMeta(siteId),
          client.getNetworksOptional(siteId),
        ]);
        const observedAt = new Date().toISOString();
        recordCollectionSuccess(siteId, observedAt, controllerId);
        return sendJson(res, 200, {
          controller_id: controllerId,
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
          key: `live:devices:ctrl=${controllerId}:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.live,
          compute: async () => {
            const uniT0 = performance.now();
            const [rawDevices, rawClients] = await Promise.all([
              client.getDevicesWithStats(siteId),
              client.getClients(siteId),
            ]);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt, controllerId);
            return {
              data: normalizeDevices(rawDevices, siteId, rawClients).map(stripInternalDeviceFields),
              meta: buildMeta("unifi_integration_v1", observedAt, { controller_id: controllerId }),
            };
          },
        });
      }

      if (pathname === "/api/v1/clients") {
        requireClientDetailsAccess(req);
        return await sendCached(req, res, {
          key: `live:clients:ctrl=${controllerId}:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.live,
          compute: async () => {
            const uniT0 = performance.now();
            const [rawClients, rawDevices] = await Promise.all([
              client.getClients(siteId),
              client.getDevices(siteId),
            ]);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt, controllerId);
            return {
              data: normalizeClients(rawClients, siteId, rawDevices).map(stripInternalClientFields),
              meta: buildMeta("unifi_integration_v1", observedAt, { controller_id: controllerId }),
            };
          },
        });
      }

      if (pathname === "/api/v1/networks") {
        return await sendCached(req, res, {
          key: `live:networks:ctrl=${controllerId}:${siteId}:fallback`,
          ttlMs: CACHE_TTL_POLICY_MS.inventory,
          compute: async () => {
            const uniT0 = performance.now();
            const networksMeta = await client.getNetworksOptional(siteId);
            timing.addUnifi(performance.now() - uniT0);
            const observedAt = new Date().toISOString();
            recordCollectionSuccess(siteId, observedAt, controllerId);
            return {
              data: normalizeVlans(networksMeta.uniqueItems, siteId),
              meta: buildMeta(
                networksMeta.supported ? "unifi_integration_v1" : "not_collected",
                observedAt,
                { controller_id: controllerId }
              ),
            };
          },
        });
      }

      if (pathname === "/api/v1/overview") {
        return await sendCached(req, res, {
          key: `live:overview:ctrl=${controllerId}:${siteId}:fallback`,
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
            recordCollectionSuccess(siteId, observedAt, controllerId);
            const overview = buildOverviewFromIntegration({
              clients,
              devices,
              observedAt,
              networksSupported: networksMeta.supported,
            });
            return {
              data: overview,
              meta: buildMeta("unifi_integration_v1", observedAt, { controller_id: controllerId }),
            };
          },
        });
      }

      return sendJson(res, 404, { error: `Unknown endpoint: ${pathname}` });
    } catch (err) {
      recordCollectionError(requestedSite, err, activeControllerId);
      const status = err.statusCode || 502;
      if (err.fields) {
        return sendJson(res, status, {
          error: "validation_failed",
          message: err.message,
          fields: err.fields,
          ...(err.reasonCode ? { reason_code: err.reasonCode } : {}),
        });
      }
      return sendJson(res, status, {
        error: err.message || "Failed to query UniFi Integration API",
        ...(err.reasonCode ? { reason_code: err.reasonCode } : {}),
      });
    }
  };
}

const isEntryPoint =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntryPoint) {
  const dbPath =
    process.env.HISTORY_DB_PATH || path.resolve(process.cwd(), "data", "unifi_history.db");
  const env = loadRootEnv(ENV_PATH);
  const store = new HistoryStore(dbPath);
  const bootstrapSummary = store.bootstrapManagedDevices(env);
  const responseCache = new ResponseCache();
  const perfTracker = new PerformanceTracker({ enableLoopMonitor: true });
  const overviewTopUsage = new OverviewTopUsageService(store);

  const orchestrator = new MultiDeviceOrchestrator({
    store,
    responseCache,
    env,
    wanIntervalSec: Number(process.env.COLLECT_WAN_INTERVAL_SEC || 15),
    metricsIntervalSec: Number(process.env.COLLECT_METRICS_INTERVAL_SEC || 30),
    inventoryIntervalSec: Number(process.env.COLLECT_INVENTORY_SYNC_SEC || 300),
    flowIntervalSec: Number(process.env.COLLECT_FLOW_SYNC_SEC || 60),
    flowRetentionDays: Number(process.env.FLOW_RETENTION_DAYS || 7),
    flowMaxRows: Number(process.env.FLOW_MAX_ROWS || 250000),
  });

  // Ensure OverviewTopUsageService cache invalidates on each controller's flow sync
  const origInvalidateControllerCache = orchestrator.invalidateControllerCache.bind(orchestrator);
  orchestrator.invalidateControllerCache = (controllerId) => {
    overviewTopUsage.invalidateCache(controllerId);
    origInvalidateControllerCache(controllerId);
  };

  const packetCapture = new PacketCaptureManager({
    store,
    captureDir: process.env.CAPTURE_DIR || path.resolve(process.cwd(), "data", "captures"),
    retentionDays: Number(process.env.CAPTURE_RETENTION_DAYS || 14),
    maxTotalBytes: Number(process.env.CAPTURE_MAX_BYTES || 500 * 1024 * 1024),
    maxFileBytes: Number(process.env.CAPTURE_MAX_FILE_BYTES || 50 * 1024 * 1024),
  });

  const auditLog = new AuditLogService(store, {
    retentionDays: Number(process.env.AUDIT_RETENTION_DAYS || 365),
  });
  const authService = new AuthService(store, {
    cipher: store.registry?.cipher || new CredentialCipher({ env }),
    auditLog,
    env,
  });
  const changeService = new ChangeManagementService(store, {
    authService,
    auditLog,
    deviceRegistry: store.registry,
    env,
  });

  const handler = createRequestHandler({
    store,
    orchestrator,
    packetCapture,
    overviewTopUsage,
    responseCache,
    perfTracker,
    auditLog,
    authService,
    changeService,
    allowLegacyHeaderAuthForTests: false,
    getDisplayConfig: () => readDisplayExposureConfig(loadRootEnv(ENV_PATH)),
    allowPrivateControllerTests: true,
  });
  const server = http.createServer(handler);

  let backfillTimer = null;
  const runBackfillStep = () => {
    try {
      const devices = store.registry.listDevices({ includeDisabled: false });
      let morePending = false;
      for (const dev of devices) {
        const resBackfill = store.syncDomainVisibility({ maxFlows: 20000, controllerId: dev.id });
        responseCache.invalidateMatching(`ctrl=${dev.id}`);
        if (resBackfill.processedFlows >= 20000) morePending = true;
      }
      if (morePending) {
        backfillTimer = setTimeout(runBackfillStep, 750);
      }
    } catch {
      // Backfill retries safely on next restart/sync
    }
  };

  server.listen(PORT, HOST, () => {
    const registeredCount = store.registry.listDevices({ includeDisabled: true }).length;
    console.log(
      `UniFi Network Monitor backend (Phase 15) listening on http://${HOST}:${PORT} (${registeredCount} managed controller(s))`
    );
    const setupStatus = authService.getSetupStatus();
    if (setupStatus.needs_initial_setup) {
      const setupToken = authService.getPendingSetupToken();
      console.log(
        `[FIRST-RUN SETUP] No Admin account exists. Use one-time setup token on /login: ${setupToken}`
      );
    }
    if (bootstrapSummary?.imported?.length > 0) {
      console.log(`Bootstrapped controllers from .env: ${bootstrapSummary.imported.join(", ")}`);
    }
    console.log(`Historical SQLite DB: ${dbPath}`);
    orchestrator.start();
    backfillTimer = setTimeout(runBackfillStep, 1200);
  });

  const shutdown = () => {
    if (backfillTimer) clearTimeout(backfillTimer);
    orchestrator.stop();
    perfTracker.close();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
