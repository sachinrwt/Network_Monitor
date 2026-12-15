import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { URL } from "node:url";

export const DEFAULT_STALE_HEARTBEAT_SECONDS = 180;

function requestJson(fullUrl, { headers = {}, verifyTls = true, timeoutMs = 15000 } = {}) {
  const parsed = new URL(fullUrl);
  const isHttps = parsed.protocol === "https:";
  const transport = isHttps ? https : http;

  let tlsOptions = {};
  if (isHttps) {
    if (verifyTls === false) {
      tlsOptions = { rejectUnauthorized: false };
    } else if (typeof verifyTls === "string") {
      tlsOptions = {
        rejectUnauthorized: true,
        ca: fs.readFileSync(verifyTls, "utf8"),
      };
    } else {
      tlsOptions = { rejectUnauthorized: true };
    }
  }

  return new Promise((resolve, reject) => {
    const req = transport.request(
      parsed,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          ...headers,
        },
        timeout: timeoutMs,
        ...tlsOptions,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = text ? JSON.parse(text) : {};
          } catch {
            json = { raw: text };
          }
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ statusCode: res.statusCode, body: json });
          } else {
            const err = new Error(
              `UniFi API ${res.statusCode}: ${json?.message || res.statusMessage || text.slice(0, 200)}`
            );
            err.statusCode = res.statusCode;
            err.body = json;
            reject(err);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`UniFi API request timed out after ${timeoutMs}ms`));
    });
    req.on("error", reject);
    req.end();
  });
}

export class UniFiIntegrationClient {
  constructor({ host, apiKey, verifyTls = true, pageSize = 200, timeoutMs = 15000 }) {
    this.host = host.replace(/\/+$/, "");
    this.apiKey = apiKey;
    this.verifyTls = verifyTls;
    this.pageSize = pageSize;
    this.timeoutMs = timeoutMs;
  }

  async getPage(path, { offset = 0, limit = this.pageSize } = {}) {
    const cleanPath = path.replace(/^\/+/, "");
    const sep = cleanPath.includes("?") ? "&" : "?";
    const url = `${this.host}/proxy/network/integration/v1/${cleanPath}${sep}offset=${offset}&limit=${limit}`;
    const { body } = await requestJson(url, {
      headers: { "X-API-Key": this.apiKey },
      verifyTls: this.verifyTls,
      timeoutMs: this.timeoutMs,
    });
    return body;
  }

  async getAllWithMeta(path, maxPages = 50) {
    const items = [];
    const pages = [];
    const seenIds = new Set();
    const duplicateIds = [];
    const uniqueItems = [];
    let offset = 0;
    let apiTotalCount = null;
    let truncated = false;

    for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
      const payload = await this.getPage(path, { offset, limit: this.pageSize });
      const batch = Array.isArray(payload?.data) ? payload.data : [];
      const pageTotal =
        typeof payload?.totalCount === "number" ? payload.totalCount : null;
      if (pageTotal !== null) {
        apiTotalCount = pageTotal;
      }

      pages.push({
        page: pageIndex + 1,
        offset,
        limit: typeof payload?.limit === "number" ? payload.limit : this.pageSize,
        count: typeof payload?.count === "number" ? payload.count : batch.length,
        totalCount: pageTotal,
        received: batch.length,
      });

      for (const item of batch) {
        items.push(item);
        const itemId = item?.id !== undefined && item?.id !== null ? String(item.id) : null;
        if (itemId) {
          if (seenIds.has(itemId)) {
            duplicateIds.push(itemId);
          } else {
            seenIds.add(itemId);
            uniqueItems.push(item);
          }
        } else {
          uniqueItems.push(item);
        }
      }

      const targetTotal = apiTotalCount ?? items.length;
      if (batch.length === 0 || items.length >= targetTotal) {
        break;
      }
      if (pageIndex === maxPages - 1 && items.length < targetTotal) {
        truncated = true;
      }
      offset += batch.length;
    }

    return {
      items,
      uniqueItems,
      duplicateIds: [...new Set(duplicateIds)],
      apiTotalCount: apiTotalCount ?? items.length,
      pages,
      truncated,
    };
  }

  async getAll(path, maxPages = 50) {
    const res = await this.getAllWithMeta(path, maxPages);
    return res.uniqueItems;
  }

  getSitesWithMeta() {
    return this.getAllWithMeta("sites");
  }

  getSites() {
    return this.getAll("sites");
  }

  getDevicesWithMeta(siteId) {
    return this.getAllWithMeta(`sites/${encodeURIComponent(siteId)}/devices`);
  }

  getDevices(siteId) {
    return this.getAll(`sites/${encodeURIComponent(siteId)}/devices`);
  }

  async getDeviceStatsOptional(siteId, deviceId) {
    try {
      const stats = await this.getPage(
        `sites/${encodeURIComponent(siteId)}/devices/${encodeURIComponent(deviceId)}/statistics/latest`
      );
      return { ok: true, stats, error: null };
    } catch (err) {
      return { ok: false, stats: null, error: err.message || "Failed to fetch device stats" };
    }
  }

  async getDevicesWithStatsMeta(siteId) {
    const deviceCollection = await this.getDevicesWithMeta(siteId);
    const statResults = await Promise.all(
      deviceCollection.uniqueItems.map((d) =>
        String(d.state ?? "").toUpperCase() === "ONLINE"
          ? this.getDeviceStatsOptional(siteId, d.id)
          : Promise.resolve({ ok: true, stats: null, error: null })
      )
    );
    const enriched = deviceCollection.uniqueItems.map((d, idx) => ({
      ...d,
      statistics: statResults[idx].stats ?? d.statistics ?? null,
      _statsError: statResults[idx].error,
    }));
    return { ...deviceCollection, uniqueItems: enriched };
  }

  async getDevicesWithStats(siteId) {
    const res = await this.getDevicesWithStatsMeta(siteId);
    return res.uniqueItems;
  }

  getClientsWithMeta(siteId) {
    return this.getAllWithMeta(`sites/${encodeURIComponent(siteId)}/clients`);
  }

  getClients(siteId) {
    return this.getAll(`sites/${encodeURIComponent(siteId)}/clients`);
  }

  async getNetworksOptional(siteId) {
    try {
      const res = await this.getAllWithMeta(`sites/${encodeURIComponent(siteId)}/networks`);
      return { supported: true, ...res };
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 400) {
        return {
          supported: false,
          items: [],
          uniqueItems: [],
          duplicateIds: [],
          apiTotalCount: 0,
          pages: [],
          truncated: false,
        };
      }
      throw err;
    }
  }

  async getInfoOptional() {
    try {
      const info = await this.getPage("info");
      return { supported: true, info };
    } catch {
      return { supported: false, info: null };
    }
  }

  async getWansOptional(siteId) {
    try {
      const res = await this.getAllWithMeta(`sites/${encodeURIComponent(siteId)}/wans`);
      return { supported: true, ...res };
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 400) {
        return { supported: false, uniqueItems: [] };
      }
      throw err;
    }
  }

  async getDpiCategoriesOptional() {
    try {
      const res = await this.getAllWithMeta("dpi/categories");
      return { supported: true, data: res.uniqueItems };
    } catch {
      return { supported: false, data: [] };
    }
  }

  async getDpiApplicationsOptional() {
    try {
      const res = await this.getAllWithMeta("dpi/applications");
      return { supported: true, data: res.uniqueItems };
    } catch {
      return { supported: false, data: [] };
    }
  }
}

export function toNumberOrNull(val) {
  if (val === null || val === undefined || val === "" || typeof val === "boolean") {
    return null;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * UniFi Integration API reports uplink.rxRateBps and txRateBps in bits/sec.
 * Convert to bytes/sec so all normalized *_bps fields share one consistent unit.
 */
export function bitsPerSecToBytesPerSec(bitsPerSec) {
  const n = toNumberOrNull(bitsPerSec);
  if (n === null || n < 0) return null;
  return Math.round(n / 8);
}

function mapDeviceState(rawState) {
  const s = String(rawState ?? "").toUpperCase();
  if (["ONLINE", "CONNECTED", "1", "ACTIVE"].includes(s)) return "online";
  if (["OFFLINE", "DISCONNECTED", "0"].includes(s)) return "offline";
  return "degraded";
}

function mapDeviceRole(raw) {
  const features = Array.isArray(raw?.features)
    ? raw.features.map((f) => String(f).toLowerCase())
    : [];
  const model = String(raw?.model ?? "").toUpperCase();
  if (features.includes("gateway") || model.includes("UDM") || model.includes("UXG")) {
    return "gateway";
  }
  if (features.includes("switching") || model.includes("USW")) {
    return "switch";
  }
  return "ap";
}

export function normalizeSites(rawSites) {
  return rawSites.map((s) => ({
    id: String(s.id ?? s.internalReference ?? "default"),
    name: String(s.name ?? s.internalReference ?? s.id ?? "Default Site"),
    description: s.internalReference ? `Ref: ${s.internalReference}` : "UniFi Site",
  }));
}

export function normalizeDevices(rawDevices, siteId, rawClients = []) {
  const clientCounts = new Map();
  for (const c of rawClients) {
    if (c?.uplinkDeviceId) {
      const id = String(c.uplinkDeviceId);
      clientCounts.set(id, (clientCounts.get(id) ?? 0) + 1);
    }
  }

  return rawDevices.map((d) => {
    const id = String(d.id ?? d.macAddress ?? d.mac ?? "unknown");
    const stats = d.statistics ?? null;
    const state = mapDeviceState(d.state ?? d.status);
    const explicitClients = toNumberOrNull(d.connectedClientCount ?? d.num_sta);
    const numClients =
      explicitClients !== null
        ? explicitClients
        : state === "online"
          ? clientCounts.get(id) ?? 0
          : null;

    return {
      id,
      name: String(d.name ?? d.hostname ?? d.macAddress ?? d.model ?? "Unnamed Device").trim(),
      model: String(d.model ?? "Unknown"),
      role: mapDeviceRole(d),
      ip: d.ipAddress || d.ip ? String(d.ipAddress ?? d.ip) : null,
      mac: String(d.macAddress ?? d.mac ?? "").toLowerCase() || null,
      firmware: d.firmwareVersion || d.version ? String(d.firmwareVersion ?? d.version) : null,
      state,
      cpu_pct: toNumberOrNull(d.cpuUtilizationPct ?? d.cpu ?? stats?.cpuUtilizationPct),
      mem_pct: toNumberOrNull(d.memoryUtilizationPct ?? d.mem ?? stats?.memoryUtilizationPct),
      uptime_seconds: toNumberOrNull(d.uptimeSec ?? d.uptime ?? stats?.uptimeSec),
      num_clients: numClients,
      site_id: siteId,
      last_seen: stats?.lastHeartbeatAt ?? d.lastSeenAt ?? d.updatedAt ?? null,
      _uplink_rx_bps: bitsPerSecToBytesPerSec(stats?.uplink?.rxRateBps),
      _uplink_tx_bps: bitsPerSecToBytesPerSec(stats?.uplink?.txRateBps),
      _raw_uplink_rx_bits_ps: toNumberOrNull(stats?.uplink?.rxRateBps),
      _raw_uplink_tx_bits_ps: toNumberOrNull(stats?.uplink?.txRateBps),
      _stats_error: d._statsError ?? null,
    };
  });
}

export function normalizeClients(rawClients, siteId, rawDevices = []) {
  const deviceNameById = new Map();
  for (const d of rawDevices) {
    if (d?.id) {
      deviceNameById.set(
        String(d.id),
        String(d.name ?? d.hostname ?? d.macAddress ?? d.id).trim()
      );
    }
  }

  return rawClients.map((c) => {
    const rawType = String(c.type ?? "").toUpperCase();
    const isWireless = rawType === "WIRELESS";
    const rxBps = bitsPerSecToBytesPerSec(c.rxRateBps ?? c.rxBps ?? c?.traffic?.rxRateBps);
    const txBps = bitsPerSecToBytesPerSec(c.txRateBps ?? c.txBps ?? c?.traffic?.txRateBps);
    const rxBytes = toNumberOrNull(c.rxBytes ?? c?.traffic?.rxBytes);
    const txBytes = toNumberOrNull(c.txBytes ?? c?.traffic?.txBytes);
    const totalBytes =
      rxBytes !== null || txBytes !== null ? (rxBytes ?? 0) + (txBytes ?? 0) : null;

    const uplinkId = c.uplinkDeviceId ? String(c.uplinkDeviceId) : null;
    const uplinkName =
      c.uplinkDeviceName ?? (uplinkId ? deviceNameById.get(uplinkId) : null) ?? null;

    return {
      id: String(c.id ?? c.macAddress ?? "unknown"),
      hostname: String(c.name ?? c.hostname ?? c.macAddress ?? "Unknown Client"),
      owner_label: c?.access?.type === "GUEST" ? "Guest Access" : null,
      ip: c.ipAddress || c.ip ? String(c.ipAddress ?? c.ip) : null,
      mac: String(c.macAddress ?? c.mac ?? "").toLowerCase() || null,
      site_id: siteId,
      network_name: c.networkName ? String(c.networkName) : null,
      vlan_id: toNumberOrNull(c.vlanId),
      connection_type: isWireless ? "wireless" : "wired",
      uplink_device: uplinkName ? String(uplinkName) : null,
      uplink_port_or_ssid:
        c.ssid ?? c.portIdx ?? (rawType ? rawType : null),
      rx_bps: rxBps,
      tx_bps: txBps,
      total_bytes: totalBytes,
      signal_dbm: toNumberOrNull(c.signalStrengthDbm ?? c.signal),
      last_seen: c.lastSeenAt ?? c.connectedAt ?? null,
      has_endpoint_agent: false,
      _raw_rx_bytes: rxBytes,
      _raw_tx_bytes: txBytes,
    };
  });
}

export function normalizeVlans(rawNetworks, siteId) {
  return rawNetworks.map((n) => ({
    id: String(n.id ?? n.name ?? "net"),
    site_id: siteId,
    name: String(n.name ?? "Unnamed Network"),
    vlan_id: toNumberOrNull(n.vlanId),
    subnet: n.subnet ?? n?.ipv4Configuration?.hostIpAddress ?? null,
    gateway_ip: n?.ipv4Configuration?.hostIpAddress ?? null,
    dhcp_enabled:
      n.dhcpEnabled !== undefined
        ? Boolean(n.dhcpEnabled)
        : n?.ipv4Configuration?.dhcpConfiguration !== undefined
          ? Boolean(n.ipv4Configuration.dhcpConfiguration)
          : null,
    active_clients: toNumberOrNull(n.activeClients),
    rx_bps: null,
    tx_bps: null,
  }));
}

export function buildOverviewFromIntegration({
  clients,
  devices,
  observedAt,
  networksSupported,
}) {
  const gatewayWithUplink = devices.find(
    (d) => d.role === "gateway" && (d._uplink_rx_bps !== null || d._uplink_tx_bps !== null)
  );
  const apDevicesWithUplink = devices.filter(
    (d) => d.role === "ap" && (d._uplink_rx_bps !== null || d._uplink_tx_bps !== null)
  );

  let totalRx = null;
  let totalTx = null;
  if (gatewayWithUplink) {
    totalRx = gatewayWithUplink._uplink_rx_bps;
    totalTx = gatewayWithUplink._uplink_tx_bps;
  } else if (apDevicesWithUplink.length > 0) {
    totalRx = apDevicesWithUplink.reduce((sum, d) => sum + (d._uplink_rx_bps ?? 0), 0);
    totalTx = apDevicesWithUplink.reduce((sum, d) => sum + (d._uplink_tx_bps ?? 0), 0);
  }
  const hasRates = totalRx !== null && totalTx !== null;

  const clientsWithBytes = clients.filter((c) => c.total_bytes !== null);
  const topTalkers = clientsWithBytes
    .sort((a, b) => (b.total_bytes ?? 0) - (a.total_bytes ?? 0))
    .slice(0, 5)
    .map((c) => ({
      id: c.id,
      label: c.hostname,
      ip: c.ip ?? "—",
      bytes: c.total_bytes ?? 0,
      packets: null,
    }));

  const offlineDevices = devices.filter((d) => d.state === "offline").length;

  return {
    wan_rx_bps: hasRates ? totalRx : null,
    wan_tx_bps: hasRates ? totalTx : null,
    wan_peak_rx_bps: null,
    wan_peak_tx_bps: null,
    wan_latency_ms: null,
    wan_packet_loss_pct: null,
    wan_availability_pct: null,
    connected_clients: clients.length,
    clients_joined: null,
    clients_left: null,
    sensor_pps: null,
    sensor_bps: null,
    sensor_drops: null,
    sensor_interface_state: "not_configured",
    endpoint_summary: {
      online: 0,
      stale: 0,
      unhealthy: 0,
      agent_missing: 0,
      quality: "not_collected",
    },
    open_alerts: {
      critical: 0,
      high: offlineDevices,
      medium: 0,
      low: 0,
    },
    top_talkers: topTalkers,
    top_protocols: [],
    sources: [
      {
        id: "src-unifi-integration",
        name: "UniFi Official Integration API (X-API-Key)",
        status: "healthy",
        last_observed_at: observedAt,
        detail: `${devices.length} device(s) (${offlineDevices} offline), ${clients.length} client(s)${networksSupported ? ", networks endpoint active" : ""}`,
      },
      {
        id: "src-sensor",
        name: "Mirror Sensor (Zeek + dumpcap)",
        status: "not_configured",
        last_observed_at: null,
        detail: "Out of scope for Phase 1-2",
      },
      {
        id: "src-endpoint",
        name: "Endpoint Telemetry (osquery/Fleet)",
        status: "not_configured",
        last_observed_at: null,
        detail: "Out of scope for Phase 1-2",
      },
    ],
    widget_quality: {
      wan: {
        state: hasRates ? "ok" : "not_collected",
        source: "unifi_integration_v1",
        observed_at: observedAt,
      },
      wan_latency: {
        state: "not_collected",
        source: "unifi_integration_v1",
        observed_at: null,
      },
      top_talkers: {
        state: clientsWithBytes.length > 0 ? "ok" : "not_collected",
        source: "unifi_integration_v1",
        observed_at: clientsWithBytes.length > 0 ? observedAt : null,
      },
      sensor: {
        state: "not_collected",
        source: "zeek_sensor",
        observed_at: null,
      },
      endpoints: {
        state: "not_collected",
        source: "fleet_osquery",
        observed_at: null,
      },
    },
  };
}

export function validateNumericRange(value, min, max, label) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return `${label} is not a finite number`;
  }
  if (value < min || value > max) {
    return `${label} (${value}) is outside expected range [${min}, ${max}]`;
  }
  return null;
}

export function validateDeviceStatistics(
  devices,
  { nowMs = Date.now(), staleThresholdSeconds = DEFAULT_STALE_HEARTBEAT_SECONDS } = {}
) {
  return devices.map((d) => {
    const issues = [];
    let stale = false;
    let heartbeatAgeSeconds = null;

    if (d.last_seen) {
      const hbMs = Date.parse(d.last_seen);
      if (Number.isNaN(hbMs)) {
        issues.push(`Invalid lastHeartbeatAt timestamp: ${d.last_seen}`);
      } else {
        heartbeatAgeSeconds = Math.max(0, Math.round((nowMs - hbMs) / 1000));
        if (d.state === "online" && heartbeatAgeSeconds > staleThresholdSeconds) {
          stale = true;
          issues.push(
            `Stale device stats: heartbeat ${heartbeatAgeSeconds}s old (> ${staleThresholdSeconds}s)`
          );
        }
      }
    } else if (d.state === "online") {
      stale = true;
      issues.push("ONLINE device is missing lastHeartbeatAt / statistics");
    }

    if (d._stats_error) {
      issues.push(`statistics/latest error: ${d._stats_error}`);
    }

    for (const msg of [
      validateNumericRange(d.cpu_pct, 0, 100, "cpu_pct"),
      validateNumericRange(d.mem_pct, 0, 100, "mem_pct"),
      validateNumericRange(d.uptime_seconds, 0, Number.MAX_SAFE_INTEGER, "uptime_seconds"),
      validateNumericRange(d._uplink_rx_bps, 0, Number.MAX_SAFE_INTEGER, "uplink_rx_bps"),
      validateNumericRange(d._uplink_tx_bps, 0, Number.MAX_SAFE_INTEGER, "uplink_tx_bps"),
    ]) {
      if (msg) issues.push(msg);
    }

    return {
      id: d.id,
      name: d.name,
      model: d.model,
      role: d.role,
      state: d.state,
      cpu_pct: d.cpu_pct,
      mem_pct: d.mem_pct,
      uptime_seconds: d.uptime_seconds,
      num_clients: d.num_clients,
      uplink_rx_bytes_ps: d._uplink_rx_bps,
      uplink_tx_bytes_ps: d._uplink_tx_bps,
      raw_uplink_rx_bits_ps: d._raw_uplink_rx_bits_ps,
      raw_uplink_tx_bits_ps: d._raw_uplink_tx_bits_ps,
      last_heartbeat_at: d.last_seen,
      heartbeat_age_seconds: heartbeatAgeSeconds,
      stale,
      valid: issues.length === 0,
      issues,
    };
  });
}

export function buildValidationReport({
  siteId,
  sitesMeta,
  devicesMeta,
  clientsMeta,
  networksMeta,
  normalizedDevices,
  normalizedClients,
  collectionState,
  nowMs = Date.now(),
  staleThresholdSeconds = DEFAULT_STALE_HEARTBEAT_SECONDS,
}) {
  const reconcile = (name, meta, normalizedCount) => {
    const apiTotal = meta.apiTotalCount;
    const rawFetched = meta.items.length;
    const duplicateIds = meta.duplicateIds;
    const delta = apiTotal - normalizedCount;
    const status =
      meta.supported === false
        ? "not_collected"
        : delta === 0 && duplicateIds.length === 0 && !meta.truncated
          ? "match"
          : "mismatch";
    return {
      resource: name,
      api_total_count: apiTotal,
      raw_fetched_count: rawFetched,
      unique_normalized_count: normalizedCount,
      duplicate_ids: duplicateIds,
      delta,
      pages_processed: meta.pages.length,
      pages: meta.pages,
      truncated: Boolean(meta.truncated),
      status,
    };
  };

  const deviceValidation = validateDeviceStatistics(normalizedDevices, {
    nowMs,
    staleThresholdSeconds,
  });

  const anyClientHasBytes = normalizedClients.some((c) => c.total_bytes !== null);
  const anyClientHasRates = normalizedClients.some((c) => c.rx_bps !== null || c.tx_bps !== null);
  const anyClientHasVlan = normalizedClients.some((c) => c.vlan_id !== null);
  const gatewayDevice = normalizedDevices.find((d) => d.role === "gateway");

  const fieldCoverage = [
    {
      field: "Sites, Devices & Active Clients Inventory",
      status: "collected",
      source: "Integration API v1 (/sites, /devices, /clients)",
      note: `${normalizedDevices.length} devices, ${normalizedClients.length} clients`,
    },
    {
      field: "Device CPU, Memory, Uptime & Uplink Rates",
      status: deviceValidation.some((d) => d.cpu_pct !== null) ? "collected" : "not_collected",
      source: "Integration API v1 (/devices/{id}/statistics/latest)",
      note: gatewayDevice
        ? `Gateway (${gatewayDevice.name}): uplink reported in bits/s, normalized ÷8 to B/s`
        : "Online devices polled individually",
    },
    {
      field: "Client RX/TX Rates & Total Bytes",
      status: anyClientHasRates || anyClientHasBytes ? "collected" : "not_collected",
      source: "Integration API v1 (/clients)",
      note: anyClientHasRates || anyClientHasBytes
        ? "Reported on client payload"
        : "Not exposed by Official Integration API v1 client list on this firmware",
    },
    {
      field: "Client VLAN / Network Name",
      status: anyClientHasVlan ? "collected" : "not_collected",
      source: "Integration API v1 (/clients)",
      note: anyClientHasVlan
        ? "Reported on client payload"
        : "Client endpoint exposes uplinkDeviceId and access.type only; marked Not collected",
    },
    {
      field: "WAN Latency & Packet Loss",
      status: "not_collected",
      source: "Official Integration API v1",
      note: "Not exposed in Integration API v1 device statistics; marked Not collected",
    },
    {
      field: "DPI Applications & Historical Rollups",
      status: "not_collected",
      source: "Internal Controller API (out of scope)",
      note: "Requires local credentials or Phase 3+ time-series storage",
    },
  ];

  return {
    site_id: siteId,
    validated_at: new Date(nowMs).toISOString(),
    collection: collectionState,
    reconciliation: [
      reconcile("sites", sitesMeta, sitesMeta.uniqueItems.length),
      reconcile("devices", devicesMeta, normalizedDevices.length),
      reconcile("clients", clientsMeta, normalizedClients.length),
      reconcile("networks", networksMeta, networksMeta.uniqueItems.length),
    ],
    device_validation: deviceValidation,
    summary: {
      online_devices: deviceValidation.filter((d) => d.state === "online").length,
      offline_devices: deviceValidation.filter((d) => d.state === "offline").length,
      stale_device_stats: deviceValidation.filter((d) => d.stale).length,
      devices_with_issues: deviceValidation.filter((d) => !d.valid).length,
    },
    field_coverage: fieldCoverage,
  };
}
