import { retryWithBackoff } from "./collector.mjs";
import { normalizeFirewallPolicy } from "./security.mjs";
import { matchCustomAppRule, resolveDpiAppName } from "./traffic.mjs";
import { toNumberOrNull } from "./unifi_integration.mjs";

function msToIso(msRaw, fallbackIso) {
  const n = toNumberOrNull(msRaw);
  if (n === null || n <= 0) return fallbackIso;
  const d = new Date(n > 1e12 ? n : n * 1000);
  return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
}

export function normalizeTrafficFlow(raw, siteId, { appNames, catNames, customAppRules = [], fallbackIso }) {
  const rawAppId = toNumberOrNull(raw?.application?.app);
  const rawCatId = toNumberOrNull(raw?.application?.cat);
  const src = raw?.source ?? {};
  const dst = raw?.destination ?? {};
  const td = raw?.traffic_data ?? {};
  const dstDomain =
    Array.isArray(dst?.domains) && dst.domains[0] ? String(dst.domains[0]) : null;
  const customRule = matchCustomAppRule(dstDomain, customAppRules);

  const appId = customRule ? customRule.app_id : rawAppId;
  const catId = customRule ? customRule.category_id : rawCatId;
  const appName = customRule ? customRule.app_name : resolveDpiAppName(appNames, catId, appId);
  const categoryName = customRule
    ? customRule.category_name
    : catId !== null
      ? (catNames.get(catId) ?? `Category #${catId}`)
      : null;

  const policyName = Array.isArray(raw?.policies) && raw.policies[0]?.name
    ? String(raw.policies[0].name)
    : raw?.category
      ? String(raw.category)
      : null;

  return {
    flow_id: String(raw?.id ?? `${raw?.time || fallbackIso}-${src.mac || "unknown"}-${dst.ip || "unknown"}`),
    site_id: siteId,
    observed_at_utc: msToIso(raw?.time ?? raw?.flow_end_time ?? raw?.flow_start_time, fallbackIso),
    action: raw?.action ? String(raw.action).toLowerCase() : null,
    direction: raw?.direction ? String(raw.direction).toLowerCase() : null,
    protocol: raw?.protocol ? String(raw.protocol) : null,
    service: raw?.service ? String(raw.service) : null,
    risk: raw?.risk ? String(raw.risk).toLowerCase() : null,
    client_mac: src?.mac ? String(src.mac).toLowerCase() : null,
    client_ip: src?.ip ? String(src.ip) : null,
    client_name: src?.client_name
      ? String(src.client_name)
      : src?.host_name
        ? String(src.host_name)
        : null,
    dst_ip: dst?.ip ? String(dst.ip) : null,
    dst_port: toNumberOrNull(dst?.port),
    dst_domain: dstDomain,
    dst_region: dst?.region ? String(dst.region) : null,
    dst_zone: dst?.zone_name ? String(dst.zone_name) : null,
    wan_network: raw?.out?.network_name ? String(raw.out.network_name) : null,
    app_id: appId,
    app_name: appName,
    category_id: catId,
    category_name: categoryName,
    policy_name: policyName,
    flow_count: toNumberOrNull(raw?.count) ?? 1,
    duration_ms: toNumberOrNull(raw?.duration_milliseconds),
    rx_bytes: toNumberOrNull(td?.bytes_rx),
    tx_bytes: toNumberOrNull(td?.bytes_tx),
    packets_rx: toNumberOrNull(td?.packets_rx),
    packets_tx: toNumberOrNull(td?.packets_tx),
  };
}

export function formatSystemLogMessage(raw) {
  let msg = String(raw?.message_raw ?? raw?.title_raw ?? raw?.event ?? "");
  const params = raw?.parameters ?? {};
  msg = msg.replace(/\{([A-Z0-9_]+)\}/g, (full, key) => {
    const val = params[key];
    if (val && typeof val === "object") {
      return String(val.name ?? val.id ?? full);
    }
    return val !== undefined ? String(val) : full;
  });
  return msg;
}

export function normalizeSystemLogEvent(raw, siteId, fallbackIso) {
  return {
    event_id: String(raw?.id ?? `${raw?.timestamp || fallbackIso}-${raw?.event || "event"}`),
    site_id: siteId,
    occurred_at_utc: msToIso(raw?.timestamp, fallbackIso),
    category: raw?.category ? String(raw.category) : null,
    subcategory: raw?.subcategory ? String(raw.subcategory) : null,
    event_type: raw?.event ? String(raw.event) : null,
    severity: raw?.severity ? String(raw.severity).toLowerCase() : null,
    title: raw?.title_raw ? String(raw.title_raw) : null,
    message: formatSystemLogMessage(raw),
    parameters_json: raw?.parameters ? JSON.stringify(raw.parameters) : null,
  };
}

export function normalizeSubsystemHealth(rawSubsystems, siteId, observedAt) {
  return rawSubsystems.map((s) => ({
    time: observedAt,
    site_id: siteId,
    subsystem: String(s.subsystem ?? "unknown"),
    status: s.status ? String(s.status) : null,
    rx_bytes_per_sec: toNumberOrNull(s["rx_bytes-r"]),
    tx_bytes_per_sec: toNumberOrNull(s["tx_bytes-r"]),
    num_user: toNumberOrNull(s.num_user),
    num_guest: toNumberOrNull(s.num_guest),
    num_iot: toNumberOrNull(s.num_iot),
  }));
}

export class FlowSyncManager {
  constructor({
    controllerId = "ctrl-primary",
    getLocalClient,
    store,
    intervalSec = 60,
    retentionDays = 7,
    rollupRetentionDays = 90,
    maxRows = 250000,
    maxFlowPagesPerSync = 5,
    maxRetries = 2,
    baseDelayMs = 400,
    onSynced = null,
    now = () => new Date(),
  }) {
    this.controllerId = controllerId;
    this.getLocalClient = getLocalClient;
    this.store = store;
    this.intervalSec = intervalSec;
    this.retentionDays = retentionDays;
    this.rollupRetentionDays = rollupRetentionDays;
    this.maxRows = maxRows;
    this.maxFlowPagesPerSync = maxFlowPagesPerSync;
    this.maxRetries = maxRetries;
    this.baseDelayMs = baseDelayMs;
    this.onSynced = onSynced;
    this.now = now;

    this.running = false;
    this.timer = null;
    this.active = false;
    this.lastSyncAtMs = null;
    this.lastPolicySyncAtMs = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    void this.syncOnce();
    this.timer = setInterval(() => {
      void this.syncOnce();
    }, this.intervalSec * 1000);
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  evaluateAlertRules(siteId, observedAt) {
    const rules = this.store.queryAlertRules(this.controllerId).filter((r) => r.enabled === 1);
    let triggered = 0;

    for (const rule of rules) {
      if (rule.metric_type === "device_offline") {
        const offlineDevs = this.store.db
          .prepare("SELECT id, name, ip FROM devices WHERE controller_id = ? AND state = 'offline'")
          .all(this.controllerId);
        const activeTargets = [];
        for (const d of offlineDevs) {
          const target = `${d.name}${d.ip ? ` (${d.ip})` : ""}`;
          activeTargets.push(target);
          const res = this.store.upsertAlertEvent({
            controllerId: this.controllerId,
            rule_id: rule.rule_id,
            site_id: siteId,
            severity: rule.severity,
            title: `UniFi device offline: ${d.name}`,
            target,
            detail: { device_id: d.id, ip: d.ip },
            observedAt,
          });
          if (res.created) triggered += 1;
        }
        this.store.resolveClearedAlerts({
          controllerId: this.controllerId,
          rule_id: rule.rule_id,
          activeTargets,
          observedAt,
        });
      } else if (rule.metric_type === "high_cpu") {
        const latestDevs = this.store.db
          .prepare(
            `SELECT d.id, d.name, d.ip, m.cpu_percent
             FROM devices d
             JOIN device_metrics m ON m.controller_id = d.controller_id AND m.device_id = d.id
             WHERE d.controller_id = ?
               AND m.time = (
                 SELECT MAX(m2.time) FROM device_metrics m2
                 WHERE m2.controller_id = d.controller_id AND m2.device_id = d.id
               )
               AND m.cpu_percent >= ?`
          )
          .all(this.controllerId, rule.threshold_value);
        const activeTargets = [];
        for (const d of latestDevs) {
          const target = `${d.name}${d.ip ? ` (${d.ip})` : ""}`;
          activeTargets.push(target);
          const res = this.store.upsertAlertEvent({
            controllerId: this.controllerId,
            rule_id: rule.rule_id,
            site_id: siteId,
            severity: rule.severity,
            title: `High CPU (${d.cpu_percent}% >= ${rule.threshold_value}%) on ${d.name}`,
            target,
            detail: { device_id: d.id, cpu_percent: d.cpu_percent },
            observedAt,
          });
          if (res.created) triggered += 1;
        }
        this.store.resolveClearedAlerts({
          controllerId: this.controllerId,
          rule_id: rule.rule_id,
          activeTargets,
          observedAt,
        });
      } else if (rule.metric_type === "blocked_flow_spike") {
        const sinceIso = new Date(
          Date.parse(observedAt) - rule.window_minutes * 60_000
        ).toISOString();
        const spikes = this.store.db
          .prepare(
            `SELECT client_mac, COALESCE(MAX(client_name), client_mac) AS label, COUNT(*) AS cnt
             FROM traffic_flows
             WHERE controller_id = ? AND action = 'blocked' AND observed_at_utc >= ? AND client_mac IS NOT NULL
             GROUP BY client_mac
             HAVING cnt >= ?`
          )
          .all(this.controllerId, sinceIso, rule.threshold_value);
        const activeTargets = [];
        for (const s of spikes) {
          const target = `${s.label} (${s.client_mac})`;
          activeTargets.push(target);
          const res = this.store.upsertAlertEvent({
            controllerId: this.controllerId,
            rule_id: rule.rule_id,
            site_id: siteId,
            severity: rule.severity,
            title: `Blocked flow spike: ${s.cnt} blocked flows in ${rule.window_minutes}m`,
            target,
            detail: { client_mac: s.client_mac, blocked_count: s.cnt },
            observedAt,
          });
          if (res.created) triggered += 1;
        }
        this.store.resolveClearedAlerts({
          controllerId: this.controllerId,
          rule_id: rule.rule_id,
          activeTargets,
          observedAt,
        });
      }
    }

    return triggered;
  }

  async syncOnce() {
    if (this.active) return { skippedOverlap: true };
    this.active = true;

    let clientInfo;
    try {
      clientInfo = this.getLocalClient();
    } catch (err) {
      this.active = false;
      return { configured: false, error: err.message };
    }

    const { client, siteId } = clientInfo;
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const observedAt = nowDate.toISOString();
    const runId = this.store.startFlowSyncRun(observedAt, this.controllerId);
    const errors = [];

    let flowsInserted = 0;
    let flowsUpdated = 0;
    let flowsPruned = 0;
    let syslogInserted = 0;
    let alertsTriggered = 0;

    try {
      const fromMs = this.lastSyncAtMs ? this.lastSyncAtMs - 60_000 : nowMs - 3_600_000;

      // 1. Subsystem health (stat/health)
      try {
        const healthRes = await retryWithBackoff(() => client.getHealth(), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        this.store.insertSubsystemHealthSamples(
          normalizeSubsystemHealth(healthRes.value, siteId, observedAt),
          this.controllerId
        );
      } catch (err) {
        errors.push(`health: ${err.message}`);
      }

      // 2. v2 Traffic Flow Latest Statistics (DAY top 30)
      try {
        const statsRes = await retryWithBackoff(() => client.getTrafficFlowStats("DAY", 30), {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseDelayMs,
        });
        if (statsRes.value && typeof statsRes.value === "object") {
          this.store.insertFlowStatsSnapshot({
            controllerId: this.controllerId,
            observedAt,
            siteId,
            period: "DAY",
            stats: statsRes.value,
          });
        }
      } catch (err) {
        errors.push(`flow-stats: ${err.message}`);
      }

      // 3. v2 Per-flow records (paginated, bounded)
      try {
        const { apps, cats } = this.store.getDpiLookupMaps();
        const customAppRules = this.store.queryCustomAppRules(this.controllerId);
        const pageSize = 200;
        for (let page = 0; page < this.maxFlowPagesPerSync; page += 1) {
          const flowsRes = await retryWithBackoff(
            () =>
              client.getTrafficFlows({
                timestampFrom: fromMs,
                timestampTo: nowMs,
                pageSize,
                pageNumber: page,
              }),
            { maxRetries: this.maxRetries, baseDelayMs: this.baseDelayMs }
          );
          const batch = flowsRes.value;
          if (batch.length === 0) break;
          const normalized = batch.map((f) =>
            normalizeTrafficFlow(f, siteId, {
              appNames: apps,
              catNames: cats,
              customAppRules,
              fallbackIso: observedAt,
            })
          );
          const res = this.store.insertTrafficFlows(normalized, { controllerId: this.controllerId });
          flowsInserted += res.inserted;
          flowsUpdated += res.updated ?? 0;
          if (batch.length < pageSize) break;
        }
        flowsPruned = this.store.pruneTrafficFlows({
          controllerId: this.controllerId,
          retentionDays: this.retentionDays,
          maxRows: this.maxRows,
        });
        this.store.pruneHourlyRollups({
          controllerId: this.controllerId,
          retentionDays: this.rollupRetentionDays,
        });
        this.store.pruneDomainVisibility({
          controllerId: this.controllerId,
          observationRetentionDays: Number(process.env.DOMAIN_OBSERVATION_RETENTION_DAYS || 30),
          ipHistoryRetentionDays: Number(process.env.IP_HISTORY_RETENTION_DAYS || 90),
        });
      } catch (err) {
        errors.push(`traffic-flows: ${err.message}`);
      }

      // 4. v2 System Log events
      try {
        const logRes = await retryWithBackoff(
          () =>
            client.getSystemLog({
              timestampFrom: nowMs - 86_400_000,
              timestampTo: nowMs,
              pageSize: 100,
              pageNumber: 0,
            }),
          { maxRetries: this.maxRetries, baseDelayMs: this.baseDelayMs }
        );
        const normalizedLogs = logRes.value.map((e) =>
          normalizeSystemLogEvent(e, siteId, observedAt)
        );
        syslogInserted = this.store.insertSystemLogEvents(normalizedLogs, this.controllerId);
      } catch (err) {
        errors.push(`system-log: ${err.message}`);
      }

      // 5. v2 Active Client Cumulative Byte Counter Snapshots (for per-client delta history)
      if (typeof client.getV2ActiveClients === "function") {
        try {
          const activeClientsRes = await retryWithBackoff(() => client.getV2ActiveClients(), {
            maxRetries: this.maxRetries,
            baseDelayMs: this.baseDelayMs,
          });
          this.store.recordV2ClientCounterSnapshots(
            activeClientsRes.value,
            siteId,
            observedAt,
            this.controllerId
          );
        } catch (err) {
          errors.push(`clients-active: ${err.message}`);
        }
      }

      // 6. Periodic Firewall Policy sync (every 300s alongside flow sync)
      if (
        typeof client.getFirewallPolicies === "function" &&
        nowMs - this.lastPolicySyncAtMs >= 300_000
      ) {
        try {
          const secRunId = this.store.startSecuritySyncRun(observedAt, this.controllerId);
          const fwRes = await retryWithBackoff(() => client.getFirewallPolicies(), {
            maxRetries: this.maxRetries,
            baseDelayMs: this.baseDelayMs,
          });
          const normalizedPolicies = (fwRes.value ?? []).map((p) =>
            normalizeFirewallPolicy(p, siteId, observedAt)
          );
          const upserted = this.store.upsertFirewallPolicies(normalizedPolicies, this.controllerId);
          this.store.finishSecuritySyncRun(secRunId, {
            finishedAt: this.now().toISOString(),
            status: "ok",
            policiesUpserted: upserted,
          });
          this.lastPolicySyncAtMs = nowMs;
        } catch (err) {
          errors.push(`firewall-policies: ${err.message}`);
        }
      }

      // 6. Evaluate Alert Rules
      try {
        alertsTriggered = this.evaluateAlertRules(siteId, observedAt);
      } catch (err) {
        errors.push(`alerts: ${err.message}`);
      }

      this.lastSyncAtMs = nowMs;
      const status =
        errors.length === 0
          ? "ok"
          : flowsInserted > 0 || syslogInserted > 0
            ? "partial"
            : "failed";

      this.store.finishFlowSyncRun(runId, {
        finishedAt: this.now().toISOString(),
        status,
        flowsInserted,
        flowsPruned,
        syslogInserted,
        alertsTriggered,
        errors: errors.length > 0 ? errors : null,
      });

      if (typeof this.onSynced === "function") {
        this.onSynced();
      }

      return {
        runId,
        status,
        flowsInserted,
        flowsUpdated,
        flowsPruned,
        syslogInserted,
        alertsTriggered,
        errors,
      };
    } catch (err) {
      this.store.finishFlowSyncRun(runId, {
        finishedAt: this.now().toISOString(),
        status: "failed",
        errors: [err.message || "Flow sync failed"],
      });
      return { runId, status: "failed", error: err.message };
    } finally {
      this.active = false;
    }
  }
}
