import { computeFlowCoverage, toUtcHourStart } from "./rollups.mjs";

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 64;

function getMetricBytes(rx, tx, metric) {
  if (metric === "rx") return Number(rx ?? 0);
  if (metric === "tx") return Number(tx ?? 0);
  return Number(rx ?? 0) + Number(tx ?? 0);
}

function chooseBucketSeconds(fromMs, toMs, resolution) {
  const spanSec = Math.max(60, Math.round((toMs - fromMs) / 1000));
  if (resolution === "hourly_rollup") {
    return spanSec > 30 * 86400 ? 21600 : 3600;
  }
  if (spanSec <= 3600) return 60;
  if (spanSec <= 6 * 3600) return 300;
  if (spanSec <= 24 * 3600) return 900;
  return 3600;
}

/**
 * Attribute a flow's bytes evenly across its [observed_at - duration_ms, observed_at) span,
 * counting only the portion intersecting [fromMs, toMs). If duration_ms is absent/<=0,
 * attributes 100% to the bucket containing observed_at_utc.
 */
export function attributeFlowAcrossBuckets(flow, fromMs, toMs, bucketMs, bucketCount) {
  const endMs = Date.parse(flow.observed_at_utc);
  if (!Number.isFinite(endMs)) {
    return { rxTotal: 0, txTotal: 0, buckets: [] };
  }
  const rxRaw = Number(flow.rx_bytes ?? 0);
  const txRaw = Number(flow.tx_bytes ?? 0);
  const durationMs = Number(flow.duration_ms ?? 0);

  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    if (endMs < fromMs || endMs >= toMs) {
      return { rxTotal: 0, txTotal: 0, buckets: [] };
    }
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((endMs - fromMs) / bucketMs)));
    return {
      rxTotal: rxRaw,
      txTotal: txRaw,
      buckets: [{ idx, rx: rxRaw, tx: txRaw }],
    };
  }

  const startMs = endMs - durationMs;
  const clipStart = Math.max(startMs, fromMs);
  const clipEnd = Math.min(endMs, toMs);
  if (clipEnd <= clipStart) {
    return { rxTotal: 0, txTotal: 0, buckets: [] };
  }

  const firstIdx = Math.max(0, Math.floor((clipStart - fromMs) / bucketMs));
  const lastIdx = Math.min(bucketCount - 1, Math.floor((clipEnd - 1 - fromMs) / bucketMs));
  const contributions = [];
  let rxSum = 0;
  let txSum = 0;

  for (let idx = firstIdx; idx <= lastIdx; idx += 1) {
    const bStart = fromMs + idx * bucketMs;
    const bEnd = bStart + bucketMs;
    const ovStart = Math.max(clipStart, bStart);
    const ovEnd = Math.min(clipEnd, bEnd);
    if (ovEnd <= ovStart) continue;
    const share = (ovEnd - ovStart) / durationMs;
    const rxPart = Math.round(rxRaw * share);
    const txPart = Math.round(txRaw * share);
    rxSum += rxPart;
    txSum += txPart;
    contributions.push({ idx, rx: rxPart, tx: txPart });
  }

  return { rxTotal: rxSum, txTotal: txSum, buckets: contributions };
}

function matchesNetworkFilter(row, networkFilter) {
  if (!networkFilter) return true;
  const f = String(networkFilter).trim().toLowerCase();
  if (!f || f === "all") return true;
  if (row.vlan_id !== null && row.vlan_id !== undefined && String(row.vlan_id) === f) return true;
  if (row.network_name && String(row.network_name).toLowerCase() === f) return true;
  return false;
}

function makeAppKey(catId, appId, appName) {
  return `${catId ?? -1}:${appId ?? appName ?? "unknown"}`;
}

export class OverviewTopUsageService {
  constructor(store, { now = () => new Date() } = {}) {
    this.store = store;
    this.now = now;
    this.cache = new Map();
  }

  invalidateCache(controllerId = null) {
    if (!controllerId) {
      this.cache.clear();
      return;
    }
    const needle = `"controllerId":"${controllerId}"`;
    for (const key of this.cache.keys()) {
      if (key.includes(needle)) this.cache.delete(key);
    }
  }

  getCached(key) {
    const hit = this.cache.get(key);
    if (!hit) return null;
    if (Date.now() - hit.createdAt > CACHE_TTL_MS) {
      this.cache.delete(key);
      return null;
    }
    return hit.value;
  }

  setCached(key, value) {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(key, { createdAt: Date.now(), value });
  }

  resolveDataSource({ from, to, flowSiteId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND site_id = ?";
      params.push(flowSiteId);
    }

    const globalOldestRow = this.store.db
      .prepare(`SELECT MIN(observed_at_utc) AS oldest FROM traffic_flows WHERE controller_id = ?${siteClause}`)
      .get(...(flowSiteId ? [controllerId, flowSiteId] : [controllerId]));
    const rawCountRow = this.store.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?${siteClause}`
      )
      .get(...params);

    const rawCount = Number(rawCountRow?.cnt ?? 0);
    const globalOldest = globalOldestRow?.oldest ?? null;

    // If requested start falls strictly before the hour of the oldest raw flow AND earlier rollups exist, serve rollups
    const oldestHour = toUtcHourStart(globalOldest);
    if (oldestHour && from < oldestHour) {
      const rollupBeforeRaw = this.store.db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM traffic_flow_rollups_hourly
           WHERE controller_id = ? AND hour_utc >= ? AND hour_utc < ?${siteClause}`
        )
        .get(controllerId, from, oldestHour, ...(flowSiteId ? [flowSiteId] : []));
      if (Number(rollupBeforeRaw?.cnt ?? 0) > 0) {
        return "hourly_rollup";
      }
    }

    if (rawCount > 0) return "flow";

    const rollupAny = this.store.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM traffic_flow_rollups_hourly
         WHERE controller_id = ? AND hour_utc >= ? AND hour_utc < ?${siteClause}`
      )
      .get(...params);
    if (Number(rollupAny?.cnt ?? 0) > 0) return "hourly_rollup";

    return "unavailable";
  }

  getTopUsage({
    from,
    to,
    metric = "total",
    network = "",
    appFilter = "",
    clientFilter = "",
    apFilter = "",
    siteId = "default",
    resolvedSiteId = "default",
    controllerId = "ctrl-primary",
    limit = 10,
    includeUsers = true,
  }) {
    const cleanLimit = Math.min(25, Math.max(1, Number(limit) || 10));
    const cleanMetric = metric === "rx" || metric === "tx" ? metric : "total";
    const cleanApFilter = String(apFilter || "").trim();
    const flowSiteId = this.store.resolveFlowSiteFilter(resolvedSiteId, controllerId);
    const cacheKey = JSON.stringify({
      controllerId,
      from,
      to,
      cleanMetric,
      network: network || "",
      appFilter: appFilter || "",
      clientFilter: clientFilter || "",
      apFilter: cleanApFilter,
      flowSiteId: flowSiteId || "all",
      cleanLimit,
      includeUsers,
    });

    const cached = this.getCached(cacheKey);
    if (cached) return cached;

    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    const resolution = this.resolveDataSource({ from, to, flowSiteId, controllerId });
    const bucketSeconds = chooseBucketSeconds(fromMs, toMs, resolution === "unavailable" ? "flow" : resolution);
    const bucketMs = bucketSeconds * 1000;
    const bucketCount = Math.max(1, Math.ceil((toMs - fromMs) / bucketMs));
    const buckets = Array.from({ length: bucketCount }, (_, i) =>
      new Date(fromMs + i * bucketMs).toISOString()
    );

    const coverage = computeFlowCoverage(this.store.db, {
      from,
      to,
      siteId: resolvedSiteId,
      flowSiteId,
      controllerId,
    });

    if (resolution === "unavailable") {
      const emptyResult = {
        from,
        to,
        resolution: "unavailable",
        bucket_seconds: bucketSeconds,
        metric: cleanMetric,
        coverage,
        totals: { bytes_rx: null, bytes_tx: null },
        summary_counts: {
          active_users: 0,
          applications_observed: 0,
        },
        networks: [],
        applications: [],
        other_applications: { bytes_rx: 0, bytes_tx: 0, share_pct: 0 },
        app_series: { buckets, series: [] },
        users_restricted: !includeUsers,
        users: includeUsers ? [] : null,
        other_users: includeUsers ? { bytes_rx: 0, bytes_tx: 0, share_pct: 0 } : null,
        user_series: includeUsers ? { buckets, series: [] } : null,
        user_app_matrix: includeUsers ? { users: [], apps: [], bytes: [] } : null,
      };
      this.setCached(cacheKey, emptyResult);
      return emptyResult;
    }

    const records =
      resolution === "flow"
        ? this.loadRawRecords({ from, to, flowSiteId, controllerId, includeDestinations: true })
        : this.loadRollupRecords({ from, to, flowSiteId, controllerId });

    // Discover available VLAN/network options from observed records
    const networkMap = new Map();
    for (const r of records) {
      if (r.vlan_id !== null && r.vlan_id !== undefined && r.vlan_id >= 0) {
        const key = String(r.vlan_id);
        if (!networkMap.has(key)) {
          networkMap.set(key, {
            id: key,
            vlan_id: r.vlan_id,
            name: r.network_name || `VLAN ${r.vlan_id}`,
          });
        }
      } else if (r.network_name) {
        const key = r.network_name;
        if (!networkMap.has(key)) {
          networkMap.set(key, { id: key, vlan_id: null, name: r.network_name });
        }
      }
    }
    const networks = [...networkMap.values()].sort((a, b) => a.name.localeCompare(b.name));

    const netRecords = records.filter(
      (r) =>
        matchesNetworkFilter(r, network) &&
        (!cleanApFilter || (r.ap_device_id && r.ap_device_id === cleanApFilter))
    );
    const appNeedle = String(appFilter || "").trim().toLowerCase();
    const clientNeedle = String(clientFilter || "").trim().toLowerCase();

    let totalRx = 0;
    let totalTx = 0;

    // Applications aggregate (filtered by clientFilter when user cross-filters)
    const appMap = new Map();
    // Users aggregate (filtered by appFilter when app cross-filters)
    const userMap = new Map();
    // Pair matrix (raw metric bytes for netRecords without app/client cross-filter or with both)
    const pairMetricMap = new Map();

    for (const r of netRecords) {
      const attr =
        resolution === "flow"
          ? attributeFlowAcrossBuckets(r, fromMs, toMs, bucketMs, bucketCount)
          : (() => {
              const ms = Date.parse(r.hour_utc);
              if (!Number.isFinite(ms) || ms < fromMs || ms >= toMs) {
                return { rxTotal: 0, txTotal: 0, buckets: [] };
              }
              const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - fromMs) / bucketMs)));
              const rx = Number(r.rx_bytes ?? 0);
              const tx = Number(r.tx_bytes ?? 0);
              return { rxTotal: rx, txTotal: tx, buckets: [{ idx, rx, tx }] };
            })();

      if (attr.buckets.length === 0) continue;

      const rxVal = attr.rxTotal;
      const txVal = attr.txTotal;
      totalRx += rxVal;
      totalTx += txVal;

      const appKey = makeAppKey(r.category_id, r.app_id, r.app_name);
      const clientKey = r.client_mac || "";
      const isBlocked = r.action === "blocked" ? 1 : Number(r.blocked_flows ?? 0);
      const flowsCount = Number(r.flow_count ?? 1);

      const matchesClient =
        !clientNeedle ||
        (clientKey && clientKey.toLowerCase() === clientNeedle) ||
        (r.client_name && r.client_name.toLowerCase() === clientNeedle);
      const matchesApp =
        !appNeedle ||
        appKey.toLowerCase() === appNeedle ||
        (r.app_id !== null && r.app_id !== undefined && String(r.app_id) === appNeedle) ||
        (r.app_name && r.app_name.toLowerCase() === appNeedle);

      if (matchesClient) {
        let a = appMap.get(appKey);
        if (!a) {
          a = {
            appKey,
            app_id: r.app_id ?? null,
            name: r.app_name || "Unknown / Unclassified",
            category: r.category_name || "Uncategorized",
            bytes_rx: 0,
            bytes_tx: 0,
            flows: 0,
            blocked_flows: 0,
            clientSet: new Set(),
            siteMap: new Map(),
            ipMap: new Map(),
            bucketRx: new Array(bucketCount).fill(0),
            bucketTx: new Array(bucketCount).fill(0),
          };
          appMap.set(appKey, a);
        }
        a.bytes_rx += rxVal;
        a.bytes_tx += txVal;
        a.flows += flowsCount;
        a.blocked_flows += isBlocked;
        if (clientKey) a.clientSet.add(clientKey);
        const siteDomain = r.dst_domain ? String(r.dst_domain).trim() : null;
        if (siteDomain) {
          a.siteMap.set(siteDomain, (a.siteMap.get(siteDomain) ?? 0) + rxVal + txVal);
        } else if (r.dst_ip) {
          const ipStr = String(r.dst_ip).trim();
          if (ipStr) a.ipMap.set(ipStr, (a.ipMap.get(ipStr) ?? 0) + rxVal + txVal);
        }
        for (const b of attr.buckets) {
          a.bucketRx[b.idx] += b.rx;
          a.bucketTx[b.idx] += b.tx;
        }
      }

      if (includeUsers && clientKey && matchesApp) {
        let u = userMap.get(clientKey);
        if (!u) {
          u = {
            client_id: clientKey,
            mac: clientKey,
            name: r.client_name || r.client_ip || clientKey,
            ip: r.client_ip || null,
            network: r.network_name || (r.vlan_id !== null && r.vlan_id !== undefined && r.vlan_id >= 0 ? `VLAN ${r.vlan_id}` : null),
            bytes_rx: 0,
            bytes_tx: 0,
            flows: 0,
            blocked_flows: 0,
            bucketRx: new Array(bucketCount).fill(0),
            bucketTx: new Array(bucketCount).fill(0),
            appTotals: new Map(),
          };
          userMap.set(clientKey, u);
        }
        u.bytes_rx += rxVal;
        u.bytes_tx += txVal;
        u.flows += flowsCount;
        u.blocked_flows += isBlocked;
        const appDisplayName = r.app_name || "Unknown / Unclassified";
        u.appTotals.set(
          appDisplayName,
          (u.appTotals.get(appDisplayName) ?? 0) + getMetricBytes(rxVal, txVal, cleanMetric)
        );
        for (const b of attr.buckets) {
          u.bucketRx[b.idx] += b.rx;
          u.bucketTx[b.idx] += b.tx;
        }
      }

      if (includeUsers && clientKey) {
        const pairKey = `${clientKey}|||${appKey}`;
        pairMetricMap.set(
          pairKey,
          (pairMetricMap.get(pairKey) ?? 0) + getMetricBytes(rxVal, txVal, cleanMetric)
        );
      }
    }

    const sortedApps = [...appMap.values()].sort(
      (a, b) =>
        getMetricBytes(b.bytes_rx, b.bytes_tx, cleanMetric) -
          getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric) ||
        b.flows - a.flows
    );

    const appTotalMetric = sortedApps.reduce(
      (sum, a) => sum + getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric),
      0
    );

    const topAppsRaw = sortedApps.slice(0, cleanLimit);
    const restAppsRaw = sortedApps.slice(cleanLimit);

    const otherAppRx = restAppsRaw.reduce((s, a) => s + a.bytes_rx, 0);
    const otherAppTx = restAppsRaw.reduce((s, a) => s + a.bytes_tx, 0);
    const otherAppMetric = getMetricBytes(otherAppRx, otherAppTx, cleanMetric);

    const applications = topAppsRaw.map((a) => {
      const mVal = getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric);
      const totalAppBytes = a.bytes_rx + a.bytes_tx;
      const siteEntries =
        a.siteMap.size > 0
          ? [...a.siteMap.entries()]
          : [...a.ipMap.entries()];
      const top_sites = siteEntries
        .sort((x, y) => y[1] - x[1])
        .slice(0, 5)
        .map(([site, bytes]) => ({
          site,
          bytes_total: bytes,
          share_pct: totalAppBytes > 0 ? Number(((bytes / totalAppBytes) * 100).toFixed(1)) : 0,
        }));
      return {
        app_id: a.app_id,
        name: a.name,
        category: a.category,
        bytes_rx: a.bytes_rx,
        bytes_tx: a.bytes_tx,
        share_pct: appTotalMetric > 0 ? Number(((mVal / appTotalMetric) * 100).toFixed(1)) : 0,
        flows: a.flows,
        blocked_flows: a.blocked_flows,
        clients: a.clientSet.size,
        top_sites,
      };
    });

    const other_applications = {
      bytes_rx: otherAppRx,
      bytes_tx: otherAppTx,
      share_pct: appTotalMetric > 0 ? Number(((otherAppMetric / appTotalMetric) * 100).toFixed(1)) : 0,
    };

    const appSeriesList = topAppsRaw.map((a) => ({
      app_id: a.app_id,
      name: a.name,
      bytes: buckets.map((_, idx) => getMetricBytes(a.bucketRx[idx], a.bucketTx[idx], cleanMetric)),
    }));
    if (restAppsRaw.length > 0) {
      const otherBuckets = buckets.map((_, idx) =>
        restAppsRaw.reduce(
          (sum, a) => sum + getMetricBytes(a.bucketRx[idx], a.bucketTx[idx], cleanMetric),
          0
        )
      );
      appSeriesList.push({ app_id: null, name: "Other", bytes: otherBuckets });
    }

    let users = null;
    let other_users = null;
    let user_series = null;
    let user_app_matrix = null;

    let sortedUsersLength = 0;
    if (includeUsers) {
      const sortedUsers = [...userMap.values()].sort(
        (a, b) =>
          getMetricBytes(b.bytes_rx, b.bytes_tx, cleanMetric) -
            getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric) ||
          b.flows - a.flows
      );
      sortedUsersLength = sortedUsers.length;

      const userTotalMetric = sortedUsers.reduce(
        (sum, u) => sum + getMetricBytes(u.bytes_rx, u.bytes_tx, cleanMetric),
        0
      );

      const topUsersRaw = sortedUsers.slice(0, cleanLimit);
      const restUsersRaw = sortedUsers.slice(cleanLimit);

      const otherUserRx = restUsersRaw.reduce((s, u) => s + u.bytes_rx, 0);
      const otherUserTx = restUsersRaw.reduce((s, u) => s + u.bytes_tx, 0);
      const otherUserMetric = getMetricBytes(otherUserRx, otherUserTx, cleanMetric);

      users = topUsersRaw.map((u) => {
        const mVal = getMetricBytes(u.bytes_rx, u.bytes_tx, cleanMetric);
        let topAppName = "";
        let topAppBytes = -1;
        for (const [an, ab] of u.appTotals.entries()) {
          if (ab > topAppBytes) {
            topAppBytes = ab;
            topAppName = an;
          }
        }
        return {
          client_id: u.client_id,
          mac: u.mac,
          name: u.name,
          ip: u.ip,
          network: u.network,
          bytes_rx: u.bytes_rx,
          bytes_tx: u.bytes_tx,
          share_pct: userTotalMetric > 0 ? Number(((mVal / userTotalMetric) * 100).toFixed(1)) : 0,
          flows: u.flows,
          blocked_flows: u.blocked_flows,
          top_app: topAppName,
        };
      });

      other_users = {
        bytes_rx: otherUserRx,
        bytes_tx: otherUserTx,
        share_pct: userTotalMetric > 0 ? Number(((otherUserMetric / userTotalMetric) * 100).toFixed(1)) : 0,
      };

      user_series = {
        buckets,
        series: topUsersRaw.map((u) => ({
          client_id: u.client_id,
          name: u.name,
          bytes: buckets.map((_, idx) => getMetricBytes(u.bucketRx[idx], u.bucketTx[idx], cleanMetric)),
        })),
      };

      user_app_matrix = {
        users: topUsersRaw.map((u) => ({ client_id: u.client_id, name: u.name })),
        apps: topAppsRaw.map((a) => ({ app_id: a.app_id, name: a.name, appKey: a.appKey })),
        bytes: topUsersRaw.map((u) =>
          topAppsRaw.map((a) => pairMetricMap.get(`${u.client_id}|||${a.appKey}`) ?? 0)
        ),
      };
    }

    const result = {
      from,
      to,
      resolution,
      bucket_seconds: bucketSeconds,
      metric: cleanMetric,
      coverage,
      totals: {
        bytes_rx: totalRx,
        bytes_tx: totalTx,
      },
      summary_counts: {
        active_users: includeUsers ? sortedUsersLength : null,
        applications_observed: sortedApps.length,
      },
      networks,
      applications,
      other_applications,
      app_series: {
        buckets,
        series: appSeriesList,
      },
      users_restricted: !includeUsers,
      users,
      other_users,
      user_series,
      user_app_matrix,
    };

    this.setCached(cacheKey, result);
    return result;
  }

  getTopUsageUserDetail({
    clientId,
    from,
    to,
    metric = "total",
    resolvedSiteId = "default",
    controllerId = "ctrl-primary",
  }) {
    const cleanMetric = metric === "rx" || metric === "tx" ? metric : "total";
    const flowSiteId = this.store.resolveFlowSiteFilter(resolvedSiteId, controllerId);
    const mac = String(clientId || "").trim().toLowerCase();
    const resolution = this.resolveDataSource({ from, to, flowSiteId, controllerId });
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    const bucketSeconds = chooseBucketSeconds(fromMs, toMs, resolution === "unavailable" ? "flow" : resolution);
    const bucketMs = bucketSeconds * 1000;
    const bucketCount = Math.max(1, Math.ceil((toMs - fromMs) / bucketMs));
    const buckets = Array.from({ length: bucketCount }, (_, i) =>
      new Date(fromMs + i * bucketMs).toISOString()
    );

    if (!mac || resolution === "unavailable") {
      return {
        client_id: mac,
        resolution: "unavailable",
        from,
        to,
        user: null,
        buckets,
        series: { bytes_rx: [], bytes_tx: [] },
        app_mix: [],
        hour_heatmap: [],
        top_destinations: [],
      };
    }

    const records =
      resolution === "flow"
        ? this.loadRawRecords({ from, to, flowSiteId, controllerId, clientMac: mac, includeDestinations: true })
        : this.loadRollupRecords({ from, to, flowSiteId, controllerId, clientMac: mac });

    if (records.length === 0) {
      return {
        client_id: mac,
        resolution,
        from,
        to,
        user: null,
        buckets,
        series: {
          bytes_rx: new Array(bucketCount).fill(0),
          bytes_tx: new Array(bucketCount).fill(0),
        },
        app_mix: [],
        hour_heatmap: [],
        top_destinations: [],
      };
    }

    const bucketRx = new Array(bucketCount).fill(0);
    const bucketTx = new Array(bucketCount).fill(0);
    const appMap = new Map();
    const hourHeatMap = new Map();
    const destMap = new Map();

    let totalRx = 0;
    let totalTx = 0;
    let totalFlows = 0;
    let blockedFlows = 0;
    let displayName = mac;
    let ip = null;
    let network = null;
    let vlanId = null;

    for (const r of records) {
      if (r.client_name) displayName = r.client_name;
      if (r.client_ip) ip = r.client_ip;
      if (r.vlan_id !== null && r.vlan_id !== undefined && r.vlan_id >= 0) vlanId = r.vlan_id;
      if (r.network_name) network = r.network_name;
      else if (!network && vlanId !== null) network = `VLAN ${vlanId}`;

      const attr =
        resolution === "flow"
          ? attributeFlowAcrossBuckets(r, fromMs, toMs, bucketMs, bucketCount)
          : (() => {
              const ms = Date.parse(r.hour_utc);
              if (!Number.isFinite(ms) || ms < fromMs || ms >= toMs) {
                return { rxTotal: 0, txTotal: 0, buckets: [] };
              }
              const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((ms - fromMs) / bucketMs)));
              const rx = Number(r.rx_bytes ?? 0);
              const tx = Number(r.tx_bytes ?? 0);
              return { rxTotal: rx, txTotal: tx, buckets: [{ idx, rx, tx }] };
            })();

      if (attr.buckets.length === 0) continue;

      const rx = attr.rxTotal;
      const tx = attr.txTotal;
      totalRx += rx;
      totalTx += tx;
      totalFlows += Number(r.flow_count ?? 1);
      blockedFlows += r.action === "blocked" ? 1 : Number(r.blocked_flows ?? 0);

      for (const b of attr.buckets) {
        bucketRx[b.idx] += b.rx;
        bucketTx[b.idx] += b.tx;
      }

      const appKey = makeAppKey(r.category_id, r.app_id, r.app_name);
      let a = appMap.get(appKey);
      if (!a) {
        a = {
          app_id: r.app_id ?? null,
          name: r.app_name || "Unknown / Unclassified",
          category: r.category_name || "Uncategorized",
          bytes_rx: 0,
          bytes_tx: 0,
          flows: 0,
        };
        appMap.set(appKey, a);
      }
      a.bytes_rx += rx;
      a.bytes_tx += tx;
      a.flows += Number(r.flow_count ?? 1);

      const tsStr = r.observed_at_utc || r.hour_utc;
      const d = new Date(tsStr);
      if (!Number.isNaN(d.getTime())) {
        const day = d.toISOString().slice(0, 10);
        const hour = d.getUTCHours();
        const hKey = `${day}|${hour}`;
        let cell = hourHeatMap.get(hKey);
        if (!cell) {
          cell = { day, hour, bytes_rx: 0, bytes_tx: 0, total_bytes: 0 };
          hourHeatMap.set(hKey, cell);
        }
        cell.bytes_rx += rx;
        cell.bytes_tx += tx;
        cell.total_bytes += rx + tx;
      }

      if (resolution === "flow") {
        const dst = r.dst_domain || r.dst_ip;
        if (dst) {
          let destRow = destMap.get(dst);
          if (!destRow) {
            destRow = {
              destination: dst,
              bytes_rx: 0,
              bytes_tx: 0,
              flows: 0,
              blocked_flows: 0,
            };
            destMap.set(dst, destRow);
          }
          destRow.bytes_rx += rx;
          destRow.bytes_tx += tx;
          destRow.flows += Number(r.flow_count ?? 1);
          if (r.action === "blocked") destRow.blocked_flows += 1;
        }
      }
    }

    const totalMetric = getMetricBytes(totalRx, totalTx, cleanMetric);
    const app_mix = [...appMap.values()]
      .sort(
        (a, b) =>
          getMetricBytes(b.bytes_rx, b.bytes_tx, cleanMetric) -
          getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric)
      )
      .slice(0, 10)
      .map((a) => ({
        ...a,
        share_pct:
          totalMetric > 0
            ? Number(((getMetricBytes(a.bytes_rx, a.bytes_tx, cleanMetric) / totalMetric) * 100).toFixed(1))
            : 0,
      }));

    const top_destinations = [...destMap.values()]
      .sort((a, b) => b.bytes_rx + b.bytes_tx - (a.bytes_rx + a.bytes_tx))
      .slice(0, 15);

    const hour_heatmap = [...hourHeatMap.values()].sort(
      (a, b) => a.day.localeCompare(b.day) || a.hour - b.hour
    );

    return {
      client_id: mac,
      resolution,
      from,
      to,
      user: {
        client_id: mac,
        mac,
        name: displayName,
        ip,
        network,
        vlan_id: vlanId,
        bytes_rx: totalRx,
        bytes_tx: totalTx,
        flows: totalFlows,
        blocked_flows: blockedFlows,
      },
      buckets,
      series: {
        bytes_rx: bucketRx,
        bytes_tx: bucketTx,
      },
      app_mix,
      hour_heatmap,
      top_destinations,
    };
  }

  preloadMetaMaps(controllerId = "ctrl-primary") {
    const netNameById = new Map();
    for (const row of this.store.db.prepare("SELECT network_id, name FROM network_inventory WHERE controller_id = ?").all(controllerId)) {
      if (row.network_id) netNameById.set(row.network_id, row.name || null);
    }
    const apByMac = new Map();
    for (const row of this.store.db
      .prepare("SELECT device_id, LOWER(mac) AS mac, name FROM device_inventory WHERE controller_id = ? AND LOWER(COALESCE(role, '')) = 'ap'")
      .all(controllerId)) {
      if (row.mac) {
        apByMac.set(row.mac, {
          device_id: row.device_id,
          name: row.name || row.device_id,
        });
      }
    }
    const assocByKey = new Map();
    const assocByMac = new Map();
    for (const row of this.store.db
      .prepare(
        "SELECT site_id, LOWER(mac) AS mac, hostname, vlan_id, network_id, LOWER(ap_mac) AS ap_mac, is_wired, last_seen_utc FROM client_association WHERE controller_id = ? ORDER BY last_seen_utc DESC"
      )
      .all(controllerId)) {
      if (row.mac) {
        const entry = {
          hostname: row.hostname || null,
          vlan_id: row.vlan_id !== null && row.vlan_id !== undefined ? Number(row.vlan_id) : null,
          network_name: row.network_id ? netNameById.get(row.network_id) || null : null,
          ap_mac: row.ap_mac || null,
          is_wired: Number(row.is_wired) === 1,
        };
        const siteKey = `${row.site_id}|${row.mac}`;
        if (!assocByKey.has(siteKey)) assocByKey.set(siteKey, entry);
        if (!assocByMac.has(row.mac)) assocByMac.set(row.mac, entry);
      }
    }
    return { assocByKey, assocByMac, apByMac };
  }

  loadRawRecords({ from, to, flowSiteId, controllerId = "ctrl-primary", clientMac = null, includeDestinations = false }) {
    const toExtended = new Date(Date.parse(to) + 2 * 3600_000).toISOString();
    const params = [controllerId, from, toExtended];
    let clauses = "tf.controller_id = ? AND tf.observed_at_utc >= ? AND tf.observed_at_utc < ?";
    if (flowSiteId) {
      clauses += " AND tf.site_id = ?";
      params.push(flowSiteId);
    }
    if (clientMac) {
      clauses += " AND LOWER(tf.client_mac) = ?";
      params.push(clientMac.toLowerCase());
    }
    const destCols = includeDestinations ? ",\n           tf.dst_domain,\n           tf.dst_ip" : "";
    const rows = this.store.db
      .prepare(
        `SELECT
           tf.site_id,
           tf.observed_at_utc,
           tf.action,
           LOWER(tf.client_mac) AS client_mac,
           tf.client_name,
           tf.client_ip,
           tf.wan_network,
           tf.app_id,
           tf.app_name,
           tf.category_id,
           tf.category_name${destCols},
           tf.flow_count,
           tf.duration_ms,
           tf.rx_bytes,
           tf.tx_bytes
         FROM traffic_flows tf
         WHERE ${clauses}`
      )
      .all(...params);

    const { assocByKey, assocByMac, apByMac } = this.preloadMetaMaps(controllerId);
    for (const r of rows) {
      const assoc = r.client_mac
        ? assocByKey.get(`${r.site_id || "default"}|${r.client_mac}`) || assocByMac.get(r.client_mac)
        : null;
      r.client_name = assoc?.hostname || r.client_name || r.client_ip || r.client_mac || null;
      r.vlan_id = assoc?.vlan_id ?? null;
      r.network_name = assoc?.network_name || r.wan_network || null;
      const ap = assoc && !assoc.is_wired && assoc.ap_mac ? apByMac.get(assoc.ap_mac) : null;
      r.ap_device_id = ap?.device_id ?? null;
      r.ap_name = ap?.name ?? null;
    }
    return rows;
  }

  loadRollupRecords({ from, to, flowSiteId, controllerId = "ctrl-primary", clientMac = null }) {
    const params = [controllerId, from, to];
    let clauses = "r.controller_id = ? AND r.hour_utc >= ? AND r.hour_utc < ?";
    if (flowSiteId) {
      clauses += " AND r.site_id = ?";
      params.push(flowSiteId);
    }
    if (clientMac) {
      clauses += " AND LOWER(r.client_mac) = ?";
      params.push(clientMac.toLowerCase());
    }
    const rows = this.store.db
      .prepare(
        `SELECT
           r.site_id,
           r.hour_utc,
           LOWER(r.client_mac) AS client_mac,
           COALESCE(ch.client_name, ca.hostname, LOWER(r.client_mac)) AS client_name,
           COALESCE(ch.client_ip, NULL) AS client_ip,
           CASE WHEN r.vlan_id >= 0 THEN r.vlan_id ELSE ch.vlan_id END AS vlan_id,
           COALESCE(r.network_name, ch.network_name) AS network_name,
           CASE WHEN r.app_key >= 0 THEN r.app_key ELSE NULL END AS app_id,
           r.app_name,
           CASE WHEN r.category_key >= 0 THEN r.category_key ELSE NULL END AS category_id,
           r.category_name,
           r.flow_count,
           r.blocked_flows,
           r.rx_bytes,
           r.tx_bytes
         FROM traffic_flow_rollups_hourly r
         LEFT JOIN client_traffic_hourly ch
           ON ch.controller_id = r.controller_id AND ch.hour_utc = r.hour_utc AND ch.site_id = r.site_id AND ch.client_mac = r.client_mac
         LEFT JOIN client_association ca
           ON ca.controller_id = r.controller_id AND LOWER(ca.mac) = LOWER(r.client_mac) AND ca.site_id = r.site_id
         WHERE ${clauses}`
      )
      .all(...params);

    const { assocByKey, assocByMac, apByMac } = this.preloadMetaMaps(controllerId);
    for (const r of rows) {
      const assoc = r.client_mac
        ? assocByKey.get(`${r.site_id || "default"}|${r.client_mac}`) || assocByMac.get(r.client_mac)
        : null;
      const ap = assoc && !assoc.is_wired && assoc.ap_mac ? apByMac.get(assoc.ap_mac) : null;
      r.ap_device_id = ap?.device_id ?? null;
      r.ap_name = ap?.name ?? null;
    }
    return rows;
  }
}
