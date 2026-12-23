import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { resolveTimeWindow } from "./db/sqlite_store.mjs";
import { ipMatchesAllowlist, normalizeIpAddress } from "./ssrf_policy.mjs";

export const DISPLAY_ALLOWED_RANGES = ["1h", "6h", "24h", "7d"];
export const DISPLAY_ALLOWED_RANGE_SET = new Set(DISPLAY_ALLOWED_RANGES);
export const DISPLAY_ALLOWED_LABEL_MODES = new Set(["masked", "alias", "hostname"]);
export const PUBLIC_DEVICE_TYPES = new Set([
  "desktop",
  "laptop",
  "smartphone",
  "tablet",
  "smart_tv",
  "printer",
  "server",
  "network_device",
  "unknown",
]);
export const DISPLAY_DEFAULT_REFRESH_SEC = 30;
export const DISPLAY_MIN_REFRESH_SEC = 15;
export const DISPLAY_MAX_REFRESH_SEC = 300;
export const DISPLAY_CACHE_TTL_MS = 15_000;

export const DISPLAY_ATTRIBUTION_RULE =
  "Traffic is attributed to the Access Point recorded in the controller's latest client association snapshot. Wired clients appear under All Access Points only; clients without a known Access Point are excluded from single-Access Point views and never guessed.";

const MAC_REGEX = /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i;
const DEVICE_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const AP_ID_REGEX = /^[a-z0-9][a-z0-9:._-]{0,63}$/i;

function isAddressIdentifier(value) {
  const clean = String(value || "").trim();
  if (!clean) return true;
  if (MAC_REGEX.test(clean)) return true;
  if (net.isIP(clean) !== 0) return true;
  return false;
}

function parseCsvEnv(raw) {
  return String(raw || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function resolveFrontendBuildVersion(rootDir = process.cwd()) {
  try {
    const manifestPath = path.join(rootDir, "frontend", "dist", ".vite", "manifest.json");
    if (fs.existsSync(manifestPath)) {
      const stat = fs.statSync(manifestPath);
      return `dist-${Math.round(stat.mtimeMs)}`;
    }
    const indexPath = path.join(rootDir, "frontend", "dist", "index.html");
    if (fs.existsSync(indexPath)) {
      const html = fs.readFileSync(indexPath, "utf8");
      const hash = crypto.createHash("sha1").update(html).digest("hex").slice(0, 12);
      return `dist-${hash}`;
    }
    const pkgPath = path.join(rootDir, "frontend", "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      return `dev-${pkg.version || "0.1.0"}`;
    }
  } catch {
    // ignore fs read errors
  }
  return "dev-unknown";
}

export function readDisplayExposureConfig(env = process.env) {
  const enabled = String(env.DISPLAY_ENABLED || "false").trim().toLowerCase() === "true";
  const allowedDeviceIds = parseCsvEnv(env.DISPLAY_ALLOWED_DEVICE_IDS);
  const rawDefaultId = String(env.DISPLAY_DEFAULT_DEVICE_ID || "").trim() || null;
  const allowedSet = new Set(allowedDeviceIds);

  // If explicit allow-list is configured, restrict default ID to that allow-list.
  // If allow-list is empty and default ID is configured, only that default ID is enabled.
  const effectiveAllowedSet =
    allowedSet.size > 0
      ? allowedSet
      : rawDefaultId
        ? new Set([rawDefaultId])
        : new Set();

  const defaultDeviceId =
    rawDefaultId && effectiveAllowedSet.has(rawDefaultId)
      ? rawDefaultId
      : allowedDeviceIds.length === 1
        ? allowedDeviceIds[0]
        : null;

  const allowedNetworks = parseCsvEnv(env.DISPLAY_ALLOWED_NETWORKS);
  const accessToken = String(env.DISPLAY_ACCESS_TOKEN || "").trim();
  const rawMode = String(env.DISPLAY_USER_LABEL_MODE || "masked").trim().toLowerCase();
  const userLabelMode = DISPLAY_ALLOWED_LABEL_MODES.has(rawMode) ? rawMode : "masked";
  const showUsers = String(env.DISPLAY_SHOW_USERS ?? "true").trim().toLowerCase() !== "false";
  const showUserIps = String(env.DISPLAY_SHOW_USER_IPS || "false").trim().toLowerCase() === "true";

  const rawRefresh = Number(env.DISPLAY_REFRESH_SEC || DISPLAY_DEFAULT_REFRESH_SEC);
  const defaultRefreshSec = Number.isFinite(rawRefresh)
    ? Math.min(DISPLAY_MAX_REFRESH_SEC, Math.max(DISPLAY_MIN_REFRESH_SEC, Math.round(rawRefresh)))
    : DISPLAY_DEFAULT_REFRESH_SEC;

  const frameOrigins = parseCsvEnv(env.DISPLAY_FRAME_ORIGINS).filter((o) =>
    /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o)
  );

  return {
    enabled,
    allowedDeviceIds: [...effectiveAllowedSet],
    allowedDeviceSet: effectiveAllowedSet,
    defaultDeviceId,
    allowedNetworks,
    accessToken,
    userLabelMode,
    showUsers,
    showUserIps,
    defaultRefreshSec,
    frameOrigins,
  };
}

/**
 * Derive a daily-stable alias number (1..99) avoiding collisions within the active top list.
 */
function pickDailyAlias(clientKey, utcDay, usedNumbers) {
  const digest = crypto.createHash("sha256").update(`${utcDay}:${clientKey}`).digest();
  let candidate = (digest.readUInt16BE(0) % 99) + 1;
  while (usedNumbers.has(candidate) && usedNumbers.size < 99) {
    candidate = (candidate % 99) + 1;
  }
  usedNumbers.add(candidate);
  return `Device ${String(candidate).padStart(2, "0")}`;
}

export function classifyPublicDeviceType(rawName, { isWired = null, role = null } = {}) {
  if (role) {
    const cleanRole = String(role).trim().toLowerCase();
    if (["gateway", "switch", "ap", "network_device"].includes(cleanRole)) {
      return "network_device";
    }
  }

  const name = String(rawName || "").trim();
  const safeName = isAddressIdentifier(name) ? "" : name.toLowerCase();
  if (!safeName) return "unknown";

  if (/\b(printer|laserjet|inkjet|epson|canon|brother|ricoh|xerox|kyocera)\b/.test(safeName) || /^npi[a-z0-9]+$/i.test(safeName)) {
    return "printer";
  }
  if (/\b(smart[-_\s]?tv|apple[-_\s]?tv|bravia|fire[-_\s]?tv|roku|chromecast|android[-_\s]?tv|webos|tizen)\b/.test(safeName) || /[-_]tv$/.test(safeName)) {
    return "smart_tv";
  }
  if (/\b(ipad|tablet|tab[-_\s]?[a-z0-9]+|galaxy[-_\s]?tab)\b/.test(safeName)) {
    return "tablet";
  }
  if (
    /\b(iphone|android|redmi|realme|poco|oneplus|xiaomi|oppo|vivo|pixel|galaxy[-_\s]?[asm]|moto[-_\s]?[eg])\b/.test(safeName) ||
    /^(sm-[a-z0-9]+|v2\d{3}|cph\d+|rmx\d+)/i.test(safeName)
  ) {
    return "smartphone";
  }
  if (/\b(laptop|macbook|thinkpad|ideapad|latitude|elitebook|probook|notebook|zenbook|inspiron|pavilion|surface[-_\s]?laptop)\b/.test(safeName)) {
    return "laptop";
  }
  if (
    /\b(desktop|workstation|imac|optiplex|thinkcentre|prodesk|elitedesk|kiosk)\b/.test(safeName) ||
    /^desktop-[a-z0-9]+/i.test(safeName)
  ) {
    return "desktop";
  }
  if (/\b(server|srv|pacs|nas|synology|qnap|esxi|proxmox|vmhost|linux[-_\s]?srv)\b/.test(safeName) || /-srv\b/.test(safeName)) {
    return "server";
  }
  if (
    /\b(udm|switch|router|gateway|unifi|cam|camera|nvr|cctv|dvr|ap[-_])\b/.test(safeName) ||
    /^(gs\d{3}|uap|u6|u7|usw|uxg)/i.test(safeName)
  ) {
    return "network_device";
  }

  void isWired;
  return "unknown";
}

export function formatPublicUserLabel(rawName, clientKey, { mode = "masked", utcDay, usedAliases }) {
  const clean = String(rawName || "").trim();
  const safeName = isAddressIdentifier(clean) ? "" : clean;

  if (mode === "alias" || !safeName) {
    return pickDailyAlias(clientKey || String(usedAliases.size + 1), utcDay, usedAliases);
  }
  if (mode === "hostname") {
    return safeName;
  }
  // Default "masked": preserve first 3 and last 3 characters for longer names (e.g., ayushman-laptop -> ayu••••top)
  if (safeName.length >= 7) {
    return `${safeName.slice(0, 3)}••••${safeName.slice(-3)}`;
  }
  if (safeName.length >= 4) {
    return `${safeName.slice(0, 2)}••••${safeName.slice(-1)}`;
  }
  return `${safeName[0]}••••`;
}

export class PublicDisplayRateLimiter {
  constructor({ maxRequests = 60, windowMs = 60_000, now = () => Date.now() } = {}) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.now = now;
    this.buckets = new Map();
  }

  check(rawIp) {
    const key = normalizeIpAddress(rawIp) || "unknown";
    const t = this.now();
    const list = (this.buckets.get(key) || []).filter((ts) => t - ts < this.windowMs);
    if (list.length >= this.maxRequests) {
      const oldest = list[0];
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (t - oldest)) / 1000));
      const err = new Error("Too many requests");
      err.statusCode = 429;
      err.retryAfterSec = retryAfterSec;
      throw err;
    }
    list.push(t);
    this.buckets.set(key, list);
  }
}

function timingSafeTokenEqual(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildPublicSecurityHeaders(config) {
  const frameDirective =
    config.frameOrigins && config.frameOrigins.length > 0
      ? `frame-ancestors 'self' ${config.frameOrigins.join(" ")}`
      : "frame-ancestors 'none'";
  const headers = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Content-Security-Policy": `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; ${frameDirective}`,
  };
  if (!config.frameOrigins || config.frameOrigins.length === 0) {
    headers["X-Frame-Options"] = "DENY";
  }
  return headers;
}

export class PublicDisplayService {
  constructor({
    store,
    overviewTopUsage,
    responseCache,
    getConfig = () => readDisplayExposureConfig(process.env),
    rateLimiter = new PublicDisplayRateLimiter(),
    buildVersion = resolveFrontendBuildVersion(),
    now = () => new Date(),
  }) {
    this.store = store;
    this.overviewTopUsage = overviewTopUsage;
    this.responseCache = responseCache;
    this.getConfig = getConfig;
    this.rateLimiter = rateLimiter;
    this.buildVersion = buildVersion;
    this.now = now;
    this.recordExposureConfigAudit();
  }

  recordExposureConfigAudit() {
    if (!this.store?.db) return;
    try {
      const cfg = this.getConfig();
      const nonSecretSnapshot = JSON.stringify({
        enabled: cfg.enabled,
        allowedDeviceIds: cfg.allowedDeviceIds,
        defaultDeviceId: cfg.defaultDeviceId,
        allowedNetworksCount: cfg.allowedNetworks.length,
        tokenConfigured: Boolean(cfg.accessToken),
        userLabelMode: cfg.userLabelMode,
        showUsers: cfg.showUsers,
      });
      const prefKey = "public_display_config_snapshot";
      const prevRow = this.store.db
        .prepare("SELECT selected_controller_id AS val FROM user_preferences WHERE user_id = ?")
        .get(prefKey);
      if (prevRow?.val === nonSecretSnapshot) return;

      const nowIso = this.now().toISOString();
      this.store.db
        .prepare(
          `INSERT INTO user_preferences (user_id, selected_controller_id, updated_at_utc)
           VALUES (?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             selected_controller_id = excluded.selected_controller_id,
             updated_at_utc = excluded.updated_at_utc`
        )
        .run(prefKey, nonSecretSnapshot, nowIso);

      const auditCtrl = cfg.defaultDeviceId || this.store.registry?.getDefaultEnabledDevice()?.id || "ctrl-primary";
      const existsCtrl = this.store.db.prepare("SELECT id FROM managed_devices WHERE id = ?").get(auditCtrl);
      if (existsCtrl) {
        this.store.db
          .prepare(
            `INSERT INTO managed_device_audit_log
               (controller_id, actor, action, summary, before_json, after_json, created_at_utc)
             VALUES (?, 'system', 'display_config_updated', ?, ?, ?, ?)`
          )
          .run(
            auditCtrl,
            `Public display exposure settings updated (enabled=${cfg.enabled}, mode=${cfg.userLabelMode}, showUsers=${cfg.showUsers}, token=${Boolean(cfg.accessToken)})`,
            prevRow?.val ?? null,
            nonSecretSnapshot,
            nowIso
          );
      }
    } catch {
      // Do not block startup if schema is mid-migration in isolated test setups
    }
  }

  enforceAccess(req, url) {
    const config = this.getConfig();
    if (!config.enabled) {
      const err = new Error("Display unavailable");
      err.statusCode = 404;
      throw err;
    }

    const remoteIp = normalizeIpAddress(req?.socket?.remoteAddress || "");
    if (config.allowedNetworks.length > 0 && !ipMatchesAllowlist(remoteIp, config.allowedNetworks)) {
      const err = new Error("Display unavailable");
      err.statusCode = 404;
      throw err;
    }

    if (config.accessToken) {
      const suppliedKey = url?.searchParams?.get("key") || "";
      if (!timingSafeTokenEqual(suppliedKey, config.accessToken)) {
        const err = new Error("Display unavailable");
        err.statusCode = 404;
        throw err;
      }
    }

    this.rateLimiter.check(remoteIp);
    return config;
  }

  validateQueryParams(url) {
    if (String(url.search || "").length > 512) {
      const err = new Error("Invalid request parameters");
      err.statusCode = 400;
      throw err;
    }
    for (const [, val] of url.searchParams.entries()) {
      if (val.length > 128) {
        const err = new Error("Invalid request parameters");
        err.statusCode = 400;
        throw err;
      }
    }

    const rawDevice = url.searchParams.get("device");
    let deviceId = null;
    if (rawDevice !== null && rawDevice.trim() !== "") {
      const cleaned = rawDevice.trim();
      if (!DEVICE_ID_REGEX.test(cleaned)) {
        const err = new Error("Invalid request parameters");
        err.statusCode = 400;
        throw err;
      }
      deviceId = cleaned;
    }

    const rawAp = url.searchParams.get("ap");
    let apId = null;
    if (rawAp !== null && rawAp.trim() !== "" && rawAp.trim().toLowerCase() !== "all") {
      const cleaned = rawAp.trim();
      if (!AP_ID_REGEX.test(cleaned)) {
        const err = new Error("Invalid request parameters");
        err.statusCode = 400;
        throw err;
      }
      apId = cleaned;
    }

    const rawRange = url.searchParams.get("range");
    const range = rawRange !== null && rawRange.trim() !== "" ? rawRange.trim().toLowerCase() : "24h";
    if (!DISPLAY_ALLOWED_RANGE_SET.has(range)) {
      const err = new Error("Invalid request parameters");
      err.statusCode = 400;
      throw err;
    }

    return { deviceId, apId, range };
  }

  resolvePublicController(requestedDeviceId, config) {
    const targetId = requestedDeviceId || config.defaultDeviceId;
    // Unknown ID and non-display-enabled ID return identical generic 404 to block ID discovery
    if (!targetId || !config.allowedDeviceSet.has(targetId)) {
      const err = new Error("Display unavailable");
      err.statusCode = 404;
      throw err;
    }
    const dev = this.store.registry?.getDevice(targetId);
    if (!dev || !dev.enabled || dev.deleted_at) {
      const err = new Error("Display unavailable");
      err.statusCode = 404;
      throw err;
    }
    return {
      id: String(dev.id),
      label: String(dev.name || dev.id),
      siteId: String(dev.site_id || "default"),
    };
  }

  listAccessPointsInternal(controllerId) {
    return this.store.db
      .prepare(
        `SELECT device_id AS id, COALESCE(NULLIF(TRIM(name), ''), device_id) AS label, is_online
         FROM device_inventory
         WHERE controller_id = ? AND LOWER(COALESCE(role, '')) = 'ap'
         ORDER BY LOWER(COALESCE(NULLIF(TRIM(name), ''), device_id)) ASC`
      )
      .all(controllerId);
  }

  getPublicConfig({ deviceId, config }) {
    const controller = this.resolvePublicController(deviceId, config);
    return {
      enabled: true,
      controller: {
        id: controller.id,
        label: controller.label,
      },
      allowed_ranges: [...DISPLAY_ALLOWED_RANGES],
      default_range: "24h",
      refresh_interval_sec: config.defaultRefreshSec,
      min_refresh_sec: DISPLAY_MIN_REFRESH_SEC,
      max_refresh_sec: DISPLAY_MAX_REFRESH_SEC,
      user_label_mode: config.userLabelMode,
      show_users: config.showUsers,
      build_version: this.buildVersion,
    };
  }

  getPublicAccessPoints({ deviceId, config }) {
    const controller = this.resolvePublicController(deviceId, config);
    const rows = this.listAccessPointsInternal(controller.id);
    return {
      controller: {
        id: controller.id,
        label: controller.label,
      },
      access_points: rows.map((r) => ({
        id: String(r.id),
        label: String(r.label),
      })),
      generated_at: this.now().toISOString(),
    };
  }

  readConnectedClientsCount(controllerId, apId, apMeta) {
    const latestSiteSnap = this.store.db
      .prepare(
        `SELECT time, connected_client_count
         FROM client_snapshots
         WHERE controller_id = ? AND device_id IS NULL
         ORDER BY time DESC LIMIT 1`
      )
      .get(controllerId);

    if (!apId) {
      if (latestSiteSnap && latestSiteSnap.connected_client_count !== null && latestSiteSnap.connected_client_count !== undefined) {
        return {
          count: Number(latestSiteSnap.connected_client_count),
          snapshotTime: latestSiteSnap.time || null,
        };
      }
      // Fallback: count clients in latest collection window if snapshots absent
      const latestAssoc = this.store.db
        .prepare("SELECT MAX(updated_at_utc) AS t FROM client_association WHERE controller_id = ?")
        .get(controllerId);
      if (latestAssoc?.t) {
        const cntRow = this.store.db
          .prepare(
            "SELECT COUNT(*) AS c FROM client_association WHERE controller_id = ? AND updated_at_utc >= datetime(?, '-120 seconds')"
          )
          .get(controllerId, latestAssoc.t);
        return { count: Number(cntRow?.c ?? 0), snapshotTime: latestAssoc.t };
      }
      return { count: null, snapshotTime: null };
    }

    const apSnap = this.store.db
      .prepare(
        `SELECT cs.time, cs.connected_client_count
         FROM client_snapshots cs
         LEFT JOIN devices d
           ON d.controller_id = cs.controller_id AND d.id = cs.device_id
         WHERE cs.controller_id = ?
           AND (cs.device_id = ? OR (d.name IS NOT NULL AND d.name = ?))
         ORDER BY cs.time DESC LIMIT 1`
      )
      .get(controllerId, apId, String(apMeta?.label || ""));

    if (apSnap) {
      // If site snapshots continued advancing while this AP stopped reporting (offline), return 0 when AP offline
      if (
        latestSiteSnap?.time &&
        apSnap.time &&
        Date.parse(latestSiteSnap.time) - Date.parse(apSnap.time) > 120_000 &&
        Number(apMeta?.is_online) === 0
      ) {
        return { count: 0, snapshotTime: latestSiteSnap.time };
      }
      return {
        count: Number(apSnap.connected_client_count ?? 0),
        snapshotTime: apSnap.time || latestSiteSnap?.time || null,
      };
    }

    if (apMeta && Number(apMeta.is_online) === 0) {
      return { count: 0, snapshotTime: latestSiteSnap?.time || null };
    }
    return { count: null, snapshotTime: latestSiteSnap?.time || null };
  }

  readLatestDataTimestamp(controllerId, resolution, snapshotTime) {
    let latestFlowTs = null;
    if (resolution === "flow") {
      latestFlowTs =
        this.store.db
          .prepare("SELECT MAX(observed_at_utc) AS t FROM traffic_flows WHERE controller_id = ?")
          .get(controllerId)?.t ?? null;
    } else if (resolution === "hourly_rollup") {
      latestFlowTs =
        this.store.db
          .prepare("SELECT MAX(hour_utc) AS t FROM traffic_flow_rollups_hourly WHERE controller_id = ?")
          .get(controllerId)?.t ?? null;
    }
    const candidates = [latestFlowTs, snapshotTime]
      .filter(Boolean)
      .map((t) => ({ iso: t, ms: Date.parse(t) }))
      .filter((x) => Number.isFinite(x.ms));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => b.ms - a.ms);
    return candidates[0].iso;
  }

  async getPublicSummary({ deviceId, apId, range, config }) {
    const controller = this.resolvePublicController(deviceId, config);
    const apRows = this.listAccessPointsInternal(controller.id);
    let selectedAp = null;
    if (apId) {
      selectedAp = apRows.find((r) => r.id === apId) || null;
      if (!selectedAp) {
        const err = new Error("Access Point unavailable");
        err.statusCode = 404;
        throw err;
      }
    }

    const cacheKey = `publicDisplay:summary:ctrl=${controller.id}:ap=${apId || "all"}:range=${range}:mode=${config.userLabelMode}:users=${config.showUsers ? 1 : 0}:ips=${config.showUserIps ? 1 : 0}`;
    const { entry } = await this.responseCache.getOrCompute(cacheKey, {
      ttlMs: DISPLAY_CACHE_TTL_MS,
      compute: async () => {
      const nowDate = this.now();
      const win = resolveTimeWindow({ range });
      const resolvedSiteId = this.resolveSiteForController(controller);

      const usage = this.overviewTopUsage.getTopUsage({
        controllerId: controller.id,
        from: win.from,
        to: win.to,
        metric: "total",
        apFilter: apId || "",
        siteId: controller.siteId,
        resolvedSiteId,
        limit: 10,
        includeUsers: true,
      });

      const hasCollectedStore = usage.resolution !== "unavailable";
      const rawRx = usage.totals?.bytes_rx;
      const rawTx = usage.totals?.bytes_tx;
      const bytesRx = hasCollectedStore ? Number(rawRx ?? 0) : null;
      const bytesTx = hasCollectedStore ? Number(rawTx ?? 0) : null;
      const bytesTotal =
        bytesRx !== null && bytesTx !== null ? bytesRx + bytesTx : null;

      // Build applications strictly by copying allow-listed fields into fresh objects
      const applications = (usage.applications || []).slice(0, 10).map((app, index) => {
        const rx = Number(app.bytes_rx ?? 0);
        const tx = Number(app.bytes_tx ?? 0);
        const appName = String(app.name || "Unknown / Unclassified");
        const isGenericBucket = /^(ssl\/tls|unknown \/ unclassified|http protocol over tls ssl|quic|tls)$/i.test(
          appName
        );
        const topSites =
          isGenericBucket && Array.isArray(app.top_sites)
            ? app.top_sites
                .filter((s) => s?.site && !/^\d{1,3}(\.\d{1,3}){3}$/.test(String(s.site)))
                .slice(0, 4)
                .map((s) => ({
                  site: String(s.site),
                  bytes_total: Number(s.bytes_total ?? 0),
                  share_pct: Number(s.share_pct ?? 0),
                }))
            : [];
        return {
          rank: index + 1,
          name: appName,
          category: String(app.category || "Uncategorized"),
          bytes_rx: rx,
          bytes_tx: tx,
          bytes_total: rx + tx,
          share_pct: Number(app.share_pct ?? 0),
          top_sites: topSites,
        };
      });

      const utcDay = nowDate.toISOString().slice(0, 10);
      const usedAliases = new Set();
      let users = null;
      if (config.showUsers) {
        const assocWiredByMac = new Map();
        for (const row of this.store.db
          .prepare("SELECT LOWER(mac) AS mac, is_wired FROM client_association WHERE controller_id = ?")
          .all(controller.id)) {
          if (row.mac) assocWiredByMac.set(row.mac, Number(row.is_wired) === 1);
        }
        const invRoleByName = new Map();
        for (const row of this.store.db
          .prepare("SELECT LOWER(COALESCE(name, '')) AS name, role FROM device_inventory WHERE controller_id = ?")
          .all(controller.id)) {
          if (row.name) invRoleByName.set(row.name, row.role || null);
        }
        const snapshotIpByMac = new Map();
        if (config.showUserIps) {
          for (const row of this.store.db
            .prepare(
              `SELECT LOWER(mac) AS mac, ip
               FROM clients
               WHERE controller_id = ? AND ip IS NOT NULL
               ORDER BY last_seen_at DESC`
            )
            .all(controller.id)) {
            if (row.mac && row.ip && !snapshotIpByMac.has(row.mac)) {
              snapshotIpByMac.set(row.mac, row.ip);
            }
          }
          for (const row of this.store.db
            .prepare(
              `SELECT LOWER(mac) AS mac, ip_address
               FROM client_ip_history
               WHERE controller_id = ? AND ip_address IS NOT NULL
               ORDER BY last_seen_utc DESC
               LIMIT 1000`
            )
            .all(controller.id)) {
            if (row.mac && row.ip_address && !snapshotIpByMac.has(row.mac)) {
              snapshotIpByMac.set(row.mac, row.ip_address);
            }
          }
        }

        users = (usage.users || []).slice(0, 10).map((usr, index) => {
          const rx = Number(usr.bytes_rx ?? 0);
          const tx = Number(usr.bytes_tx ?? 0);
          const macKey = String(usr.mac || usr.client_id || "").toLowerCase();
          const rawClientName = String(usr.name || "").trim();
          const deviceType = classifyPublicDeviceType(rawClientName, {
            isWired: assocWiredByMac.has(macKey) ? assocWiredByMac.get(macKey) : null,
            role: invRoleByName.get(rawClientName.toLowerCase()) ?? null,
          });
          const row = {
            rank: index + 1,
            label: formatPublicUserLabel(usr.name, usr.client_id || String(index + 1), {
              mode: config.userLabelMode,
              utcDay,
              usedAliases,
            }),
            device_type: PUBLIC_DEVICE_TYPES.has(deviceType) ? deviceType : "unknown",
            bytes_rx: rx,
            bytes_tx: tx,
            bytes_total: rx + tx,
            share_pct: Number(usr.share_pct ?? 0),
          };
          if (config.showUserIps) {
            const candidateIp = String(usr.ip || snapshotIpByMac.get(macKey) || "").trim();
            row.ip = candidateIp && net.isIP(candidateIp) !== 0 ? candidateIp : null;
          }
          return row;
        });
      }

      const { count: connectedClients, snapshotTime } = this.readConnectedClientsCount(
        controller.id,
        apId,
        selectedAp
      );
      const latestDataIso = this.readLatestDataTimestamp(controller.id, usage.resolution, snapshotTime);
      const nowIso = nowDate.toISOString();
      const dataAgeSeconds =
        latestDataIso && Number.isFinite(Date.parse(latestDataIso))
          ? Math.max(0, Math.round((nowDate.getTime() - Date.parse(latestDataIso)) / 1000))
          : null;

      return {
        applications,
        users,
        totals: {
          bytes_rx: bytesRx,
          bytes_tx: bytesTx,
          bytes_total: bytesTotal,
        },
        counts: {
          active_users:
            usage.resolution === "unavailable"
              ? null
              : Number(usage.summary_counts?.active_users ?? 0),
          applications_observed:
            usage.resolution === "unavailable"
              ? null
              : Number(usage.summary_counts?.applications_observed ?? 0),
          connected_clients: connectedClients,
        },
        scope: {
          controller_id: controller.id,
          controller_label: controller.label,
          ap_id: selectedAp ? String(selectedAp.id) : null,
          ap_label: selectedAp ? String(selectedAp.label) : "All Access Points",
          range,
        },
        attribution_rule: DISPLAY_ATTRIBUTION_RULE,
        data_source: usage.resolution === "hourly_rollup" ? "hourly_rollup_store" : "flow_store",
        resolution: String(usage.resolution || "unavailable"),
        generated_at: nowIso,
        last_updated_at: latestDataIso || nowIso,
        data_age_seconds: dataAgeSeconds,
        show_users: config.showUsers,
        user_label_mode: config.userLabelMode,
        build_version: this.buildVersion,
      };
      },
    });

    return JSON.parse(entry.jsonBuf.toString("utf8"));
  }

  resolveSiteForController(controller) {
    const sites = this.store.queryStoredSites(controller.id);
    if (!sites || sites.length === 0) return controller.siteId || "default";
    const def = sites.find(
      (s) =>
        s.internal_reference === controller.siteId ||
        s.id === controller.siteId ||
        s.internal_reference === "default"
    );
    return def ? def.id : sites[0].id;
  }
}
