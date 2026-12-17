import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CredentialCipher } from "../credentials.mjs";
import { DeviceRegistryService } from "../device_registry.mjs";
import { buildTopologyGraph } from "../inventory.mjs";
import {
  backfillMissingRollupHours,
  computeFlowCoverage,
  pruneHourlyRollups,
  refreshHourlyRollups,
  toUtcHourStart,
} from "../rollups.mjs";
import { computeCounterDelta, normalizeDomain, resolveDpiAppName } from "../traffic.mjs";
import {
  backfillDomainVisibilityBatch,
  extractPcapDomainObservations,
  processFlowsIntoDomainVisibility,
  pruneDomainVisibility,
  rebuildDomainAggregates,
} from "../domain_visibility.mjs";
import {
  promoteVerifiedDomainRule,
  queryClientWebsites,
  queryDomainVisibilityDiagnostics,
  queryUnknownTrafficFlows,
  queryUnknownTrafficSummary,
  queryWebsiteClients,
  queryWebsiteDetail,
  queryWebsitesList,
  queryWebsitesSummary,
} from "../domain_visibility_queries.mjs";

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "migrations");

export const RANGE_SECONDS = {
  "15m": 15 * 60,
  "1h": 60 * 60,
  "6h": 6 * 60 * 60,
  "24h": 24 * 60 * 60,
  "7d": 7 * 24 * 60 * 60,
  "30d": 30 * 24 * 60 * 60,
  "90d": 90 * 24 * 60 * 60,
};

export function resolveTimeWindow({ range, from, to, interval }) {
  const now = new Date();
  let startDate;
  let endDate = to ? new Date(to) : now;

  if (Number.isNaN(endDate.getTime())) {
    const err = new Error("Invalid 'to' ISO-8601 timestamp");
    err.statusCode = 400;
    throw err;
  }

  if (from) {
    startDate = new Date(from);
    if (Number.isNaN(startDate.getTime())) {
      const err = new Error("Invalid 'from' ISO-8601 timestamp");
      err.statusCode = 400;
      throw err;
    }
  } else {
    const key = range || "1h";
    const spanSec = RANGE_SECONDS[key];
    if (!spanSec) {
      const err = new Error(
        `Unsupported range '${key}'. Allowed values: ${Object.keys(RANGE_SECONDS).join(", ")}`
      );
      err.statusCode = 400;
      throw err;
    }
    startDate = new Date(endDate.getTime() - spanSec * 1000);
  }

  if (startDate >= endDate) {
    const err = new Error("'from' timestamp must be earlier than 'to' timestamp");
    err.statusCode = 400;
    throw err;
  }

  const totalSec = Math.round((endDate.getTime() - startDate.getTime()) / 1000);
  if (totalSec > 90 * 86400) {
    const err = new Error("Requested range exceeds maximum allowed window of 90 days");
    err.statusCode = 400;
    throw err;
  }

  let bucketSeconds = 30;
  if (interval) {
    const parsed = parseIntervalSeconds(interval);
    if (parsed === null || parsed <= 0) {
      const err = new Error(`Invalid interval '${interval}'`);
      err.statusCode = 400;
      throw err;
    }
    bucketSeconds = parsed;
  } else if (totalSec <= 3600) {
    bucketSeconds = 30;
  } else if (totalSec <= 6 * 3600) {
    bucketSeconds = 120;
  } else if (totalSec <= 24 * 3600) {
    bucketSeconds = 300;
  } else if (totalSec <= 7 * 86400) {
    bucketSeconds = 1800;
  } else {
    bucketSeconds = 3600;
  }

  return {
    from: startDate.toISOString(),
    to: endDate.toISOString(),
    bucketSeconds,
    intervalLabel: `${bucketSeconds}s`,
  };
}

function parseIntervalSeconds(raw) {
  const m = String(raw).trim().match(/^(\d+)(s|m|h|d)?$/i);
  if (!m) return null;
  const val = Number(m[1]);
  const unit = (m[2] || "s").toLowerCase();
  const mult = unit === "d" ? 86400 : unit === "h" ? 3600 : unit === "m" ? 60 : 1;
  return val * mult;
}

export class HistoryStore {
  constructor(
    dbPath = path.resolve(process.cwd(), "data", "unifi_history.db"),
    { secretKey = process.env.UNIFI_SECRET_KEY || process.env.CREDENTIAL_ENCRYPTION_KEY || "", strictSecretKey = false, urlPolicyOpts = {} } = {}
  ) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.dbPath = dbPath;
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA cache_size = -64000;");
    this.db.exec("PRAGMA temp_store = MEMORY;");
    this.cipher = new CredentialCipher({
      secretKey,
      keyFilePath: dbPath !== ":memory:" ? path.join(path.dirname(dbPath), ".unifi_master_key") : null,
      strict: strictSecretKey,
    });
    this.migrate();
    this.registry = new DeviceRegistryService(this, {
      cipher: this.cipher,
      urlPolicyOpts,
    });
  }

  migrate() {
    const migrations = [
      "001_sqlite_schema.sql",
      "002_phase4_traffic_schema.sql",
      "003_phase5_inventory.sql",
      "004_phase6_flows_alerts.sql",
      "005_phase7_packets.sql",
      "006_phase8_security.sql",
      "007_custom_app_rules.sql",
      "008_phase10_1_rollups_and_indexes.sql",
      "009_phase11_domain_visibility.sql",
      "010_phase12_multi_device.sql",
      "011_phase15_access_changes_audit.sql",
    ];

    const hasMigTable = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
      .get();
    const appliedVersions = hasMigTable
      ? new Set(this.db.prepare("SELECT version FROM schema_migrations").all().map((r) => r.version))
      : new Set();

    for (const fileName of migrations) {
      const version = fileName.replace(".sql", "");
      if (appliedVersions.has(version)) continue;

      const migrationFile = path.join(MIGRATIONS_DIR, fileName);
      const sql = fs.readFileSync(migrationFile, "utf8");
      if (version === "010_phase12_multi_device") {
        this.db.exec("PRAGMA foreign_keys = OFF;");
        try {
          this.db.exec(sql);
        } finally {
          this.db.exec("PRAGMA foreign_keys = ON;");
        }
      } else {
        this.db.exec(sql);
      }
      this.db
        .prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(version, new Date().toISOString());
      appliedVersions.add(version);
    }
    this.seedDefaultAlertRules();
    this.seedDefaultCustomAppRules();
    this.backfillDpiNames();
    backfillMissingRollupHours(this.db);
  }

  bootstrapManagedDevices(env = {}) {
    return this.registry.bootstrapFromEnv(env);
  }

  seedDefaultCustomAppRules(controllerId = "ctrl-primary") {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO custom_application_rules
           (controller_id, domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        controllerId,
        "sceh.eyesmartemr.in",
        9001,
        "EyeSmart EMR (sceh.eyesmartemr.in)",
        900,
        "Healthcare / Clinical",
        nowIso
      );
  }

  queryCustomAppRules(controllerId = "ctrl-primary") {
    return this.db
      .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? ORDER BY app_id ASC")
      .all(controllerId);
  }

  upsertCustomAppRule({
    domainPattern,
    appName,
    categoryName = "Custom Applications",
    controllerId = "ctrl-primary",
    actor = "operator",
    reason = "Manual rule upsert",
  }) {
    const cleanDomain = normalizeDomain(domainPattern)?.replace(/^\*\./, "") ?? "";
    if (!cleanDomain) {
      const err = new Error("Valid domain pattern is required (e.g. sceh.eyesmartemr.in)");
      err.statusCode = 400;
      throw err;
    }
    const cleanApp = String(appName || cleanDomain).trim().slice(0, 80);
    const cleanCat = String(categoryName || "Custom Applications").trim().slice(0, 64);

    const existing = this.db
      .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND LOWER(domain_pattern) = ?")
      .get(controllerId, cleanDomain);

    let appId = existing?.app_id;
    if (!appId) {
      const maxRow = this.db
        .prepare("SELECT MAX(app_id) AS m FROM custom_application_rules WHERE controller_id = ?")
        .get(controllerId);
      appId = Math.max(9001, Number(maxRow?.m ?? 9000) + 1);
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO custom_application_rules
           (controller_id, domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc)
         VALUES (?, ?, ?, ?, 900, ?, 1, ?)
         ON CONFLICT(controller_id, domain_pattern) DO UPDATE SET
           app_name = excluded.app_name,
           category_name = excluded.category_name,
           enabled = 1`
      )
      .run(controllerId, cleanDomain, appId, cleanApp, cleanCat, nowIso);

    const afterRule = this.db
      .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND LOWER(domain_pattern) = ?")
      .get(controllerId, cleanDomain);
    this.db
      .prepare(
        `INSERT INTO rule_audit_log
           (controller_id, actor, action, domain_pattern, before_json, after_json, reason, created_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        String(actor || "operator").slice(0, 64),
        existing ? "rule_updated" : "rule_promoted",
        cleanDomain,
        existing ? JSON.stringify(existing) : null,
        afterRule ? JSON.stringify(afterRule) : null,
        String(reason || "Manual rule upsert").slice(0, 240),
        nowIso
      );

    const updated = this.backfillDpiNames(controllerId);
    rebuildDomainAggregates(this.db, { controllerId, updatedAtIso: nowIso });
    return { updated_flows: updated, rules: this.queryCustomAppRules(controllerId) };
  }

  deleteCustomAppRule(ruleId, { controllerId = "ctrl-primary", actor = "operator", reason = "Deleted via rules API" } = {}) {
    const rule = this.db
      .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND rule_id = ?")
      .get(controllerId, Number(ruleId));
    if (!rule) return false;
    this.db
      .prepare("DELETE FROM custom_application_rules WHERE controller_id = ? AND rule_id = ?")
      .run(controllerId, Number(ruleId));
    this.db
      .prepare(
        `INSERT INTO rule_audit_log
           (controller_id, actor, action, domain_pattern, before_json, after_json, reason, created_at_utc)
         VALUES (?, ?, 'rule_deleted', ?, ?, NULL, ?, ?)`
      )
      .run(
        controllerId,
        String(actor || "operator").slice(0, 64),
        rule.domain_pattern,
        JSON.stringify(rule),
        String(reason || "Deleted via rules API").slice(0, 240),
        new Date().toISOString()
      );
    // Revert flows promoted under this custom app_id back to SSL/TLS (20, 185) and re-run DPI backfill
    this.db
      .prepare(
        `UPDATE traffic_flows
         SET app_id = 185, app_name = 'SSL/TLS', category_id = 20, category_name = 'Network protocols'
         WHERE controller_id = ? AND app_id = ? AND category_id = ?`
      )
      .run(controllerId, rule.app_id, rule.category_id);
    this.backfillDpiNames(controllerId);
    rebuildDomainAggregates(this.db, { controllerId });
    return true;
  }

  backfillDpiNames(controllerId = null) {
    const hasApps = Number(
      this.db.prepare("SELECT COUNT(*) AS c FROM dpi_applications").get().c
    );
    const customRules = controllerId
      ? this.db.prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1").all(controllerId)
      : this.db.prepare("SELECT * FROM custom_application_rules WHERE enabled = 1").all();
    if (hasApps === 0 && customRules.length === 0) return 0;

    const ctrlClause = controllerId ? "controller_id = ? AND " : "";
    const ctrlArgs = controllerId ? [controllerId] : [];
    let changes = 0;
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (hasApps > 0) {
        const infoApps = this.db
          .prepare(
            `UPDATE traffic_flows
             SET app_name = (
               SELECT da.name FROM dpi_applications da
               WHERE da.id = CASE
                 WHEN traffic_flows.category_id IS NOT NULL
                   THEN ((traffic_flows.category_id << 16) | traffic_flows.app_id)
                 ELSE traffic_flows.app_id
               END
             )
             WHERE ${ctrlClause}app_id IS NOT NULL
               AND app_id < 9000
               AND EXISTS (
                 SELECT 1 FROM dpi_applications da
                 WHERE da.id = CASE
                   WHEN traffic_flows.category_id IS NOT NULL
                     THEN ((traffic_flows.category_id << 16) | traffic_flows.app_id)
                   ELSE traffic_flows.app_id
                 END
                 AND da.name != COALESCE(traffic_flows.app_name, '')
               )`
          )
          .run(...ctrlArgs);
        changes += infoApps.changes;

        this.db
          .prepare(
            `UPDATE traffic_flows
             SET category_name = (
               SELECT dc.name FROM dpi_categories dc WHERE dc.id = traffic_flows.category_id
             )
             WHERE ${ctrlClause}category_id IS NOT NULL
               AND category_id < 900
               AND EXISTS (
                 SELECT 1 FROM dpi_categories dc
                 WHERE dc.id = traffic_flows.category_id
                   AND dc.name != COALESCE(traffic_flows.category_name, '')
               )`
          )
          .run(...ctrlArgs);
      }

      const customStmt = this.db.prepare(
        `UPDATE traffic_flows
         SET app_id = ?, app_name = ?, category_id = ?, category_name = ?
         WHERE controller_id = ?
           AND dst_domain IS NOT NULL
           AND (LOWER(dst_domain) = LOWER(?) OR LOWER(dst_domain) LIKE '%.' || LOWER(?))
           AND (
             COALESCE(app_id, -1) != ? OR
             COALESCE(app_name, '') != ? OR
             COALESCE(category_id, -1) != ? OR
             COALESCE(category_name, '') != ?
           )`
      );
      for (const r of customRules) {
        const infoCustom = customStmt.run(
          r.app_id,
          r.app_name,
          r.category_id,
          r.category_name,
          r.controller_id || "ctrl-primary",
          r.domain_pattern,
          r.domain_pattern,
          r.app_id,
          r.app_name,
          r.category_id,
          r.category_name
        );
        changes += infoCustom.changes;
      }

      this.db.exec("COMMIT;");
      return changes;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  close() {
    this.db.close();
  }

  upsertSites(sites, observedAt, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO sites (controller_id, id, name, internal_reference, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET
        name = excluded.name,
        internal_reference = excluded.internal_reference,
        last_seen_at = excluded.last_seen_at
    `);
    for (const s of sites) {
      stmt.run(controllerId, s.id, s.name, s.internalReference ?? null, observedAt, observedAt);
    }
  }

  upsertDevices(devices, siteId, observedAt, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO devices (controller_id, id, site_id, name, model, role, ip, mac, firmware, state, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET
        site_id = excluded.site_id,
        name = excluded.name,
        model = excluded.model,
        role = excluded.role,
        ip = excluded.ip,
        mac = excluded.mac,
        firmware = excluded.firmware,
        state = excluded.state,
        last_seen_at = excluded.last_seen_at
    `);
    for (const d of devices) {
      stmt.run(
        controllerId,
        d.id,
        siteId,
        d.name,
        d.model,
        d.role,
        d.ip,
        d.mac,
        d.firmware,
        d.state,
        observedAt,
        observedAt
      );
    }
  }

  upsertNetworks(networks, siteId, observedAt, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO networks (controller_id, id, site_id, name, vlan_id, subnet, gateway_ip, dhcp_enabled, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET
        site_id = excluded.site_id,
        name = excluded.name,
        vlan_id = excluded.vlan_id,
        subnet = excluded.subnet,
        gateway_ip = excluded.gateway_ip,
        dhcp_enabled = excluded.dhcp_enabled,
        last_seen_at = excluded.last_seen_at
    `);
    for (const n of networks) {
      stmt.run(
        controllerId,
        n.id,
        siteId,
        n.name,
        n.vlan_id,
        n.subnet,
        n.gateway_ip,
        n.dhcp_enabled === null ? null : n.dhcp_enabled ? 1 : 0,
        observedAt
      );
    }
  }

  upsertClients(clients, siteId, observedAt, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO clients (controller_id, id, site_id, hostname, mac, ip, connection_type, uplink_device_id, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET
        site_id = excluded.site_id,
        hostname = excluded.hostname,
        mac = excluded.mac,
        ip = excluded.ip,
        connection_type = excluded.connection_type,
        uplink_device_id = excluded.uplink_device_id,
        last_seen_at = excluded.last_seen_at
    `);
    for (const c of clients) {
      stmt.run(
        controllerId,
        c.id,
        siteId,
        c.hostname,
        c.mac,
        c.ip,
        c.connection_type,
        c.uplink_device ?? null,
        observedAt
      );
    }
  }

  startCollectionRun({ jobName, siteId = null, controllerId = "ctrl-primary", startedAt = new Date().toISOString() }) {
    const res = this.db
      .prepare(
        `INSERT INTO collection_runs (controller_id, job_name, site_id, started_at, status) VALUES (?, ?, ?, ?, 'running')`
      )
      .run(controllerId, jobName, siteId, startedAt);
    return Number(res.lastInsertRowid);
  }

  finishCollectionRun(
    runId,
    {
      finishedAt = new Date().toISOString(),
      durationMs = 0,
      status,
      recordsReceived = 0,
      recordsNormalized = 0,
      recordsInserted = 0,
      recordsSkipped = 0,
      retryCount = 0,
      errorSummary = null,
      resourceStatus = null,
    }
  ) {
    this.db
      .prepare(
        `UPDATE collection_runs
         SET finished_at = ?, duration_ms = ?, status = ?,
             records_received = ?, records_normalized = ?,
             records_inserted = ?, records_skipped = ?,
             retry_count = ?, error_summary = ?, resource_status_json = ?
         WHERE id = ?`
      )
      .run(
        finishedAt,
        durationMs,
        status,
        recordsReceived,
        recordsNormalized,
        recordsInserted,
        recordsSkipped,
        retryCount,
        errorSummary,
        resourceStatus ? JSON.stringify(resourceStatus) : null,
        runId
      );
  }

  insertDeviceMetrics(rows, runId, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO device_metrics
        (controller_id, time, site_id, device_id, cpu_percent, memory_percent, uptime_seconds, source, collection_run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    let skipped = 0;
    for (const r of rows) {
      const info = stmt.run(
        controllerId,
        r.time,
        r.site_id,
        r.device_id,
        r.cpu_percent,
        r.memory_percent,
        r.uptime_seconds,
        r.source,
        runId
      );
      if (info.changes > 0) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  insertWanMetrics(rows, runId, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO wan_metrics
        (controller_id, time, site_id, gateway_device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, source, collection_run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    let skipped = 0;
    for (const r of rows) {
      const info = stmt.run(
        controllerId,
        r.time,
        r.site_id,
        r.gateway_device_id,
        r.rx_bits_per_second,
        r.tx_bits_per_second,
        r.rx_bytes_per_second,
        r.tx_bytes_per_second,
        r.source,
        runId
      );
      if (info.changes > 0) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  insertClientSnapshots(rows, runId, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO client_snapshots
        (controller_id, time, site_id, device_id, connected_client_count, api_total_count, normalized_count, collection_run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    let skipped = 0;
    for (const r of rows) {
      const info = stmt.run(
        controllerId,
        r.time,
        r.site_id,
        r.device_id ?? null,
        r.connected_client_count,
        r.api_total_count ?? null,
        r.normalized_count,
        runId
      );
      if (info.changes > 0) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  recordDeviceStatusTransitions(devices, siteId, observedAt, runId, controllerId = "ctrl-primary") {
    const latestStmt = this.db.prepare(`
      SELECT status FROM device_status_history
      WHERE controller_id = ? AND device_id = ?
      ORDER BY time DESC, id DESC
      LIMIT 1
    `);
    const insertStmt = this.db.prepare(`
      INSERT OR IGNORE INTO device_status_history
        (controller_id, time, site_id, device_id, status, previous_status, collection_run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    let skipped = 0;

    for (const d of devices) {
      const prev = latestStmt.get(controllerId, d.id);
      if (!prev || prev.status !== d.state) {
        const info = insertStmt.run(
          controllerId,
          observedAt,
          siteId,
          d.id,
          d.state,
          prev ? prev.status : null,
          runId
        );
        if (info.changes > 0) inserted += 1;
        else skipped += 1;
      }
    }
    return { inserted, skipped };
  }

  insertValidationHistory(siteId, report, runId, controllerId = "ctrl-primary") {
    const hasMismatch = report.reconciliation.some((r) => r.status === "mismatch");
    const status = hasMismatch || report.summary.devices_with_issues > 0 ? "warning" : "ok";
    this.db
      .prepare(
        `INSERT INTO validation_history (controller_id, time, site_id, status, report_json, collection_run_id)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(controllerId, report.validated_at, siteId, status, JSON.stringify(report), runId);
  }

  queryWanHistory({ from, to, siteId, deviceId, bucketSeconds, controllerId = "ctrl-primary" }) {
    const params = [bucketSeconds, bucketSeconds, controllerId, from, to];
    let filterSql = "controller_id = ? AND time >= ? AND time <= ?";
    if (siteId && siteId !== "all") {
      filterSql += " AND site_id = ?";
      params.push(siteId);
    }
    if (deviceId) {
      filterSql += " AND gateway_device_id = ?";
      params.push(deviceId);
    }

    const rows = this.db
      .prepare(
        `SELECT
           strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(strftime('%s', time) AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER), 'unixepoch') AS bucket_time,
           AVG(rx_bytes_per_second) AS avg_rx_bytes_ps,
           AVG(tx_bytes_per_second) AS avg_tx_bytes_ps,
           MAX(rx_bytes_per_second) AS max_rx_bytes_ps,
           MAX(tx_bytes_per_second) AS max_tx_bytes_ps,
           MIN(rx_bytes_per_second) AS min_rx_bytes_ps,
           MIN(tx_bytes_per_second) AS min_tx_bytes_ps,
           AVG(rx_bits_per_second) AS avg_rx_bits_ps,
           AVG(tx_bits_per_second) AS avg_tx_bits_ps,
           COUNT(*) AS sample_count
         FROM wan_metrics
         WHERE ${filterSql}
         GROUP BY bucket_time
         ORDER BY bucket_time ASC
         LIMIT 2000`
      )
      .all(...params);

    return rows.map((r) => ({
      timestamp: r.bucket_time,
      rx_bps: r.avg_rx_bytes_ps !== null ? Math.round(r.avg_rx_bytes_ps) : null,
      tx_bps: r.avg_tx_bytes_ps !== null ? Math.round(r.avg_tx_bytes_ps) : null,
      rx_bits_per_second: r.avg_rx_bits_ps !== null ? Math.round(r.avg_rx_bits_ps) : null,
      tx_bits_per_second: r.avg_tx_bits_ps !== null ? Math.round(r.avg_tx_bits_ps) : null,
      max_rx_bps: r.max_rx_bytes_ps !== null ? Math.round(r.max_rx_bytes_ps) : null,
      max_tx_bps: r.max_tx_bytes_ps !== null ? Math.round(r.max_tx_bytes_ps) : null,
      min_rx_bps: r.min_rx_bytes_ps !== null ? Math.round(r.min_rx_bytes_ps) : null,
      min_tx_bps: r.min_tx_bytes_ps !== null ? Math.round(r.min_tx_bytes_ps) : null,
      sample_count: r.sample_count,
    }));
  }

  queryDeviceHistory({ from, to, siteId, deviceId, bucketSeconds, controllerId = "ctrl-primary" }) {
    const params = [bucketSeconds, bucketSeconds, controllerId, from, to];
    let filterSql = "m.controller_id = ? AND m.time >= ? AND m.time <= ?";
    if (siteId && siteId !== "all") {
      filterSql += " AND m.site_id = ?";
      params.push(siteId);
    }
    if (deviceId) {
      filterSql += " AND m.device_id = ?";
      params.push(deviceId);
    }

    const rows = this.db
      .prepare(
        `SELECT
           strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(strftime('%s', m.time) AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER), 'unixepoch') AS bucket_time,
           m.device_id,
           d.name AS device_name,
           AVG(m.cpu_percent) AS cpu_percent,
           AVG(m.memory_percent) AS memory_percent,
           MAX(m.uptime_seconds) AS uptime_seconds,
           COUNT(*) AS sample_count
         FROM device_metrics m
         LEFT JOIN devices d ON d.controller_id = m.controller_id AND d.id = m.device_id
         WHERE ${filterSql}
         GROUP BY bucket_time, m.device_id
         ORDER BY bucket_time ASC
         LIMIT 3000`
      )
      .all(...params);

    return rows.map((r) => ({
      timestamp: r.bucket_time,
      device_id: r.device_id,
      device_name: r.device_name ?? r.device_id,
      cpu_percent: r.cpu_percent !== null ? Number(r.cpu_percent.toFixed(1)) : null,
      memory_percent: r.memory_percent !== null ? Number(r.memory_percent.toFixed(1)) : null,
      uptime_seconds: r.uptime_seconds,
      sample_count: r.sample_count,
    }));
  }

  queryClientHistory({ from, to, siteId, deviceId = null, bucketSeconds, controllerId = "ctrl-primary" }) {
    const params = [bucketSeconds, bucketSeconds, controllerId, from, to];
    let filterSql = "controller_id = ? AND time >= ? AND time <= ?";
    if (siteId && siteId !== "all") {
      filterSql += " AND site_id = ?";
      params.push(siteId);
    }
    if (deviceId) {
      filterSql += " AND device_id = ?";
      params.push(deviceId);
    } else {
      filterSql += " AND device_id IS NULL";
    }

    const rows = this.db
      .prepare(
        `SELECT
           strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(strftime('%s', time) AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER), 'unixepoch') AS bucket_time,
           ROUND(AVG(connected_client_count)) AS avg_clients,
           MAX(connected_client_count) AS max_clients,
           MIN(connected_client_count) AS min_clients,
           COUNT(*) AS sample_count
         FROM client_snapshots
         WHERE ${filterSql}
         GROUP BY bucket_time
         ORDER BY bucket_time ASC
         LIMIT 2000`
      )
      .all(...params);

    return rows.map((r) => ({
      timestamp: r.bucket_time,
      connected_clients: r.avg_clients,
      max_clients: r.max_clients,
      min_clients: r.min_clients,
      sample_count: r.sample_count,
    }));
  }

  queryDeviceStatusHistory({ from, to, siteId, deviceId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let filterSql = "h.controller_id = ? AND h.time >= ? AND h.time <= ?";
    if (siteId && siteId !== "all") {
      filterSql += " AND h.site_id = ?";
      params.push(siteId);
    }
    if (deviceId) {
      filterSql += " AND h.device_id = ?";
      params.push(deviceId);
    }

    return this.db
      .prepare(
        `SELECT h.time, h.site_id, h.device_id, d.name AS device_name, d.model, h.status, h.previous_status
         FROM device_status_history h
         LEFT JOIN devices d ON d.controller_id = h.controller_id AND d.id = h.device_id
         WHERE ${filterSql}
         ORDER BY h.time DESC
         LIMIT 500`
      )
      .all(...params);
  }

  queryTrafficAnalytics({ from, to, siteId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      siteClause = " AND site_id = ?";
      params.push(siteId);
    }

    const wanSummary = this.db
      .prepare(
        `SELECT
           COUNT(*) AS samples,
           AVG(rx_bytes_per_second) AS avg_rx_bps,
           MAX(rx_bytes_per_second) AS max_rx_bps,
           MIN(rx_bytes_per_second) AS min_rx_bps,
           AVG(tx_bytes_per_second) AS avg_tx_bps,
           MAX(tx_bytes_per_second) AS max_tx_bps,
           MIN(tx_bytes_per_second) AS min_tx_bps
         FROM wan_metrics
         WHERE controller_id = ? AND time >= ? AND time <= ?${siteClause}`
      )
      .get(...params);

    const clientSummary = this.db
      .prepare(
        `SELECT
           COUNT(*) AS samples,
           AVG(connected_client_count) AS avg_clients,
           MAX(connected_client_count) AS max_clients,
           MIN(connected_client_count) AS min_clients
         FROM client_snapshots
         WHERE controller_id = ? AND time >= ? AND time <= ? AND device_id IS NULL${siteClause}`
      )
      .get(...params);

    return {
      wan: {
        samples: wanSummary?.samples ?? 0,
        avg_rx_bps: wanSummary?.avg_rx_bps !== null && wanSummary?.avg_rx_bps !== undefined ? Math.round(wanSummary.avg_rx_bps) : null,
        max_rx_bps: wanSummary?.max_rx_bps !== null && wanSummary?.max_rx_bps !== undefined ? Math.round(wanSummary.max_rx_bps) : null,
        min_rx_bps: wanSummary?.min_rx_bps !== null && wanSummary?.min_rx_bps !== undefined ? Math.round(wanSummary.min_rx_bps) : null,
        avg_tx_bps: wanSummary?.avg_tx_bps !== null && wanSummary?.avg_tx_bps !== undefined ? Math.round(wanSummary.avg_tx_bps) : null,
        max_tx_bps: wanSummary?.max_tx_bps !== null && wanSummary?.max_tx_bps !== undefined ? Math.round(wanSummary.max_tx_bps) : null,
        min_tx_bps: wanSummary?.min_tx_bps !== null && wanSummary?.min_tx_bps !== undefined ? Math.round(wanSummary.min_tx_bps) : null,
      },
      clients: {
        samples: clientSummary?.samples ?? 0,
        avg_clients: clientSummary?.avg_clients !== null && clientSummary?.avg_clients !== undefined ? Math.round(clientSummary.avg_clients) : null,
        max_clients: clientSummary?.max_clients ?? null,
        min_clients: clientSummary?.min_clients ?? null,
      },
    };
  }

  queryTopDevices({ from, to, siteId, limit = 10, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      siteClause = " AND m.site_id = ?";
      params.push(siteId);
    }
    params.push(limit);

    return this.db
      .prepare(
        `SELECT
           d.id, d.name, d.model, d.role, d.state,
           ROUND(AVG(m.cpu_percent), 1) AS avg_cpu_percent,
           ROUND(MAX(m.cpu_percent), 1) AS max_cpu_percent,
           ROUND(AVG(m.memory_percent), 1) AS avg_memory_percent,
           COUNT(m.id) AS sample_count
         FROM device_metrics m
         JOIN devices d ON d.controller_id = m.controller_id AND d.id = m.device_id
         WHERE m.controller_id = ? AND m.time >= ? AND m.time <= ?${siteClause}
         GROUP BY d.id
         ORDER BY avg_cpu_percent DESC
         LIMIT ?`
      )
      .all(...params);
  }

  queryStoredDevices(siteId, controllerId = "ctrl-primary") {
    if (siteId && siteId !== "all") {
      return this.db
        .prepare("SELECT * FROM devices WHERE controller_id = ? AND site_id = ? ORDER BY name ASC")
        .all(controllerId, siteId);
    }
    return this.db
      .prepare("SELECT * FROM devices WHERE controller_id = ? ORDER BY name ASC")
      .all(controllerId);
  }

  queryStoredSites(controllerId = "ctrl-primary") {
    return this.db
      .prepare("SELECT * FROM sites WHERE controller_id = ? ORDER BY name ASC")
      .all(controllerId);
  }

  queryCollectionRuns({ limit = 50, controllerId = "ctrl-primary" } = {}) {
    return this.db
      .prepare(
        `SELECT * FROM collection_runs WHERE controller_id = ? ORDER BY id DESC LIMIT ?`
      )
      .all(controllerId, limit)
      .map((r) => ({
        ...r,
        resource_status: r.resource_status_json ? JSON.parse(r.resource_status_json) : null,
      }));
  }

  applyRetention({ wanDays = 30, deviceDays = 30, clientDays = 30, runsDays = 90, dryRun = true, controllerId = null } = {}) {
    const cutoff = (days) => new Date(Date.now() - days * 86400 * 1000).toISOString();
    const cutoffs = {
      wan_metrics: cutoff(wanDays),
      device_metrics: cutoff(deviceDays),
      client_snapshots: cutoff(clientDays),
      collection_runs: cutoff(runsDays),
    };
    const ctrlClause = controllerId ? "controller_id = ? AND " : "";
    const args = (ts) => (controllerId ? [controllerId, ts] : [ts]);

    if (dryRun) {
      return {
        dry_run: true,
        eligible: {
          wan_metrics: this.db.prepare(`SELECT COUNT(*) AS c FROM wan_metrics WHERE ${ctrlClause}time < ?`).get(...args(cutoffs.wan_metrics)).c,
          device_metrics: this.db.prepare(`SELECT COUNT(*) AS c FROM device_metrics WHERE ${ctrlClause}time < ?`).get(...args(cutoffs.device_metrics)).c,
          client_snapshots: this.db.prepare(`SELECT COUNT(*) AS c FROM client_snapshots WHERE ${ctrlClause}time < ?`).get(...args(cutoffs.client_snapshots)).c,
          collection_runs: this.db.prepare(`SELECT COUNT(*) AS c FROM collection_runs WHERE ${ctrlClause}started_at < ?`).get(...args(cutoffs.collection_runs)).c,
        },
      };
    }

    return {
      dry_run: false,
      deleted: {
        wan_metrics: this.db.prepare(`DELETE FROM wan_metrics WHERE ${ctrlClause}time < ?`).run(...args(cutoffs.wan_metrics)).changes,
        device_metrics: this.db.prepare(`DELETE FROM device_metrics WHERE ${ctrlClause}time < ?`).run(...args(cutoffs.device_metrics)).changes,
        client_snapshots: this.db.prepare(`DELETE FROM client_snapshots WHERE ${ctrlClause}time < ?`).run(...args(cutoffs.client_snapshots)).changes,
        collection_runs: this.db.prepare(`DELETE FROM collection_runs WHERE ${ctrlClause}started_at < ?`).run(...args(cutoffs.collection_runs)).changes,
      },
    };
  }

  // ---- Phase 4 Traffic Persistence & Queries ----

  upsertDpiCatalog({ categories = [], applications = [], syncedAt = new Date().toISOString() }) {
    if (categories.length > 0) {
      const stmtCat = this.db.prepare(`
        INSERT INTO dpi_categories (id, name, synced_at)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, synced_at = excluded.synced_at
      `);
      for (const c of categories) {
        stmtCat.run(Number(c.id), String(c.name), syncedAt);
      }
    }
    if (applications.length > 0) {
      const stmtApp = this.db.prepare(`
        INSERT INTO dpi_applications (id, name, synced_at)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, synced_at = excluded.synced_at
      `);
      for (const a of applications) {
        stmtApp.run(Number(a.id), String(a.name), syncedAt);
      }
      this.backfillDpiNames();
    }
  }

  upsertWanInterfaces(wans, siteId, observedAt, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO wan_interfaces (controller_id, id, site_id, name, last_seen_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET name = excluded.name, last_seen_at = excluded.last_seen_at
    `);
    for (const w of wans) {
      stmt.run(controllerId, String(w.id), siteId, String(w.name ?? w.id), observedAt);
    }
  }

  insertDeviceUplinkMetrics(rows, runId, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO device_uplink_metrics
        (controller_id, time, site_id, device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, collection_run_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    let skipped = 0;
    for (const r of rows) {
      const info = stmt.run(
        controllerId,
        r.time,
        r.site_id,
        r.device_id,
        r.rx_bits_per_second,
        r.tx_bits_per_second,
        r.rx_bytes_per_second,
        r.tx_bytes_per_second,
        runId
      );
      if (info.changes > 0) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  insertTrafficSnapshotWithDelta({
    timestamp,
    siteId,
    clientId,
    rxBytes,
    txBytes,
    collectionRunId = null,
    controllerId = "ctrl-primary",
  }) {
    const prev = this.db
      .prepare(
        `SELECT rx_bytes, tx_bytes FROM traffic_snapshots
         WHERE controller_id = ? AND client_id = ? AND timestamp < ?
         ORDER BY timestamp DESC LIMIT 1`
      )
      .get(controllerId, clientId, timestamp);

    const { rxDelta, txDelta, counterReset } = computeCounterDelta(prev, {
      rx_bytes: rxBytes,
      tx_bytes: txBytes,
    });

    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO traffic_snapshots
           (controller_id, timestamp, site_id, client_id, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        timestamp,
        siteId,
        clientId,
        rxBytes,
        txBytes,
        rxDelta,
        txDelta,
        counterReset ? 1 : 0,
        collectionRunId
      );

    return {
      inserted: info.changes > 0 ? 1 : 0,
      skipped: info.changes > 0 ? 0 : 1,
      counterReset,
      rxDelta,
      txDelta,
    };
  }

  insertApplicationTrafficWithDelta({
    timestamp,
    siteId,
    clientId = null,
    appId,
    appName,
    rxBytes,
    txBytes,
    collectionRunId = null,
    controllerId = "ctrl-primary",
  }) {
    const prev = this.db
      .prepare(
        `SELECT rx_bytes, tx_bytes FROM application_traffic
         WHERE controller_id = ? AND site_id = ? AND COALESCE(client_id, '__SITE__') = COALESCE(?, '__SITE__')
           AND app_id = ? AND timestamp < ?
         ORDER BY timestamp DESC LIMIT 1`
      )
      .get(controllerId, siteId, clientId, appId, timestamp);

    const { rxDelta, txDelta, counterReset } = computeCounterDelta(prev, {
      rx_bytes: rxBytes,
      tx_bytes: txBytes,
    });

    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO application_traffic
           (controller_id, timestamp, site_id, client_id, app_id, app_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        timestamp,
        siteId,
        clientId,
        appId,
        appName,
        rxBytes,
        txBytes,
        rxDelta,
        txDelta,
        counterReset ? 1 : 0,
        collectionRunId
      );

    return { inserted: info.changes > 0 ? 1 : 0, counterReset };
  }

  insertCategoryTrafficWithDelta({
    timestamp,
    siteId,
    clientId = null,
    categoryId,
    categoryName,
    rxBytes,
    txBytes,
    collectionRunId = null,
    controllerId = "ctrl-primary",
  }) {
    const prev = this.db
      .prepare(
        `SELECT rx_bytes, tx_bytes FROM category_traffic
         WHERE controller_id = ? AND site_id = ? AND COALESCE(client_id, '__SITE__') = COALESCE(?, '__SITE__')
           AND category_id = ? AND timestamp < ?
         ORDER BY timestamp DESC LIMIT 1`
      )
      .get(controllerId, siteId, clientId, categoryId, timestamp);

    const { rxDelta, txDelta, counterReset } = computeCounterDelta(prev, {
      rx_bytes: rxBytes,
      tx_bytes: txBytes,
    });

    const info = this.db
      .prepare(
        `INSERT OR IGNORE INTO category_traffic
           (controller_id, timestamp, site_id, client_id, category_id, category_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        timestamp,
        siteId,
        clientId,
        categoryId,
        categoryName,
        rxBytes,
        txBytes,
        rxDelta,
        txDelta,
        counterReset ? 1 : 0,
        collectionRunId
      );

    return { inserted: info.changes > 0 ? 1 : 0, counterReset };
  }

  startTrafficCollectionRun({ siteId = null, controllerId = "ctrl-primary", startTime = new Date().toISOString() }) {
    const res = this.db
      .prepare(
        `INSERT INTO traffic_collection_runs (controller_id, site_id, start_time, status) VALUES (?, ?, ?, 'running')`
      )
      .run(controllerId, siteId, startTime);
    return Number(res.lastInsertRowid);
  }

  finishTrafficCollectionRun(
    runId,
    {
      endTime = new Date().toISOString(),
      status,
      recordsCollected = 0,
      counterResetsDetected = 0,
      errors = null,
    }
  ) {
    this.db
      .prepare(
        `UPDATE traffic_collection_runs
         SET end_time = ?, status = ?, records_collected = ?, counter_resets_detected = ?, errors_json = ?
         WHERE id = ?`
      )
      .run(
        endTime,
        status,
        recordsCollected,
        counterResetsDetected,
        errors ? JSON.stringify(errors) : null,
        runId
      );
  }

  queryWanInterfaces(siteId, controllerId = "ctrl-primary") {
    if (siteId && siteId !== "all") {
      return this.db
        .prepare("SELECT id, site_id, name, last_seen_at FROM wan_interfaces WHERE controller_id = ? AND site_id = ? ORDER BY name ASC")
        .all(controllerId, siteId);
    }
    return this.db
      .prepare("SELECT id, site_id, name, last_seen_at FROM wan_interfaces WHERE controller_id = ? ORDER BY name ASC")
      .all(controllerId);
  }

  queryDpiCatalogSummary({ search = "", limit = 100 } = {}) {
    const catCount = this.db.prepare("SELECT COUNT(*) AS c FROM dpi_categories").get().c;
    const appCount = this.db.prepare("SELECT COUNT(*) AS c FROM dpi_applications").get().c;
    const categories = this.db
      .prepare("SELECT id, name, synced_at FROM dpi_categories ORDER BY name ASC")
      .all();

    const pattern = `%${search.trim()}%`;
    const applications = this.db
      .prepare(
        "SELECT id, name, synced_at FROM dpi_applications WHERE name LIKE ? ORDER BY name ASC LIMIT ?"
      )
      .all(pattern, limit);

    return {
      category_count: catCount,
      application_count: appCount,
      categories,
      applications,
    };
  }

  queryDeviceUplinkTraffic({ from, to, siteId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      siteClause = " AND m.site_id = ?";
      params.push(siteId);
    }
    const rows = this.db
      .prepare(
        `SELECT
           d.id AS device_id,
           d.name,
           d.model,
           d.role,
           d.state,
           ROUND(AVG(m.rx_bytes_per_second)) AS avg_rx_bps,
           ROUND(AVG(m.tx_bytes_per_second)) AS avg_tx_bps,
           MAX(m.rx_bytes_per_second) AS peak_rx_bps,
           MAX(m.tx_bytes_per_second) AS peak_tx_bps,
           COUNT(m.id) AS samples,
           MAX(m.time) AS last_sample_at
         FROM device_uplink_metrics m
         JOIN devices d ON d.controller_id = m.controller_id AND d.id = m.device_id
         WHERE m.controller_id = ? AND m.time >= ? AND m.time <= ?${siteClause}
         GROUP BY d.id
         ORDER BY (COALESCE(AVG(m.rx_bytes_per_second), 0) + COALESCE(AVG(m.tx_bytes_per_second), 0)) DESC`
      )
      .all(...params);

    return rows.map((r) => ({
      ...r,
      total_avg_bps: (r.avg_rx_bps ?? 0) + (r.avg_tx_bps ?? 0),
    }));
  }

  queryTopTalkers({ from, to, siteId, direction = "both", limit = 25, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      siteClause = " AND t.site_id = ?";
      params.push(siteId);
    }
    params.push(limit);

    const orderExpr =
      direction === "rx"
        ? "rx_bytes DESC"
        : direction === "tx"
          ? "tx_bytes DESC"
          : "total_bytes DESC";

    return this.db
      .prepare(
        `SELECT
           c.id AS client_id,
           c.hostname,
           c.ip,
           c.mac,
           c.connection_type,
           c.uplink_device_id AS uplink_device,
           COALESCE(SUM(t.rx_delta_bytes), 0) AS rx_bytes,
           COALESCE(SUM(t.tx_delta_bytes), 0) AS tx_bytes,
           COALESCE(SUM(t.rx_delta_bytes), 0) + COALESCE(SUM(t.tx_delta_bytes), 0) AS total_bytes,
           SUM(t.counter_reset) AS counter_resets,
           COUNT(t.id) AS samples
         FROM traffic_snapshots t
         JOIN clients c ON c.controller_id = t.controller_id AND c.id = t.client_id
         WHERE t.controller_id = ? AND t.timestamp >= ? AND t.timestamp <= ?
           AND (t.rx_delta_bytes IS NOT NULL OR t.tx_delta_bytes IS NOT NULL OR t.counter_reset = 1)${siteClause}
         GROUP BY c.id
         ORDER BY ${orderExpr}
         LIMIT ?`
      )
      .all(...params);
  }

  queryApplicationTraffic({ from, to, siteId, clientId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let filters = "controller_id = ? AND timestamp >= ? AND timestamp <= ? AND (rx_delta_bytes IS NOT NULL OR tx_delta_bytes IS NOT NULL)";
    if (siteId && siteId !== "all") {
      filters += " AND site_id = ?";
      params.push(siteId);
    }
    if (clientId) {
      filters += " AND client_id = ?";
      params.push(clientId);
    }

    return this.db
      .prepare(
        `SELECT
           app_id,
           app_name,
           COALESCE(SUM(rx_delta_bytes), 0) AS rx_bytes,
           COALESCE(SUM(tx_delta_bytes), 0) AS tx_bytes,
           COALESCE(SUM(rx_delta_bytes), 0) + COALESCE(SUM(tx_delta_bytes), 0) AS total_bytes,
           COUNT(DISTINCT client_id) AS client_count
         FROM application_traffic
         WHERE ${filters}
         GROUP BY app_id, app_name
         ORDER BY total_bytes DESC
         LIMIT 50`
      )
      .all(...params);
  }

  queryCategoryTraffic({ from, to, siteId, clientId, controllerId = "ctrl-primary" }) {
    const params = [controllerId, from, to];
    let filters = "controller_id = ? AND timestamp >= ? AND timestamp <= ? AND (rx_delta_bytes IS NOT NULL OR tx_delta_bytes IS NOT NULL)";
    if (siteId && siteId !== "all") {
      filters += " AND site_id = ?";
      params.push(siteId);
    }
    if (clientId) {
      filters += " AND client_id = ?";
      params.push(clientId);
    }

    return this.db
      .prepare(
        `SELECT
           category_id,
           category_name,
           COALESCE(SUM(rx_delta_bytes), 0) AS rx_bytes,
           COALESCE(SUM(tx_delta_bytes), 0) AS tx_bytes,
           COALESCE(SUM(rx_delta_bytes), 0) + COALESCE(SUM(tx_delta_bytes), 0) AS total_bytes
         FROM category_traffic
         WHERE ${filters}
         GROUP BY category_id, category_name
         ORDER BY total_bytes DESC
         LIMIT 50`
      )
      .all(...params);
  }

  recordV2ClientCounterSnapshots(activeClients, localSiteSlug = "default", observedAt, controllerId = "ctrl-primary") {
    if (!Array.isArray(activeClients) || activeClients.length === 0) {
      return { inserted: 0, skipped: 0 };
    }
    const storedSites = this.queryStoredSites(controllerId);
    let targetSiteId = storedSites.find(
      (s) => s.internal_reference === localSiteSlug || s.id === localSiteSlug
    )?.id;
    if (!targetSiteId && storedSites.length > 0) {
      targetSiteId = storedSites[0].id;
    }
    if (!targetSiteId) {
      targetSiteId = localSiteSlug || "default";
      this.upsertSites(
        [{ id: targetSiteId, name: targetSiteId, internalReference: localSiteSlug }],
        observedAt,
        controllerId
      );
    }

    const existingRows = this.db
      .prepare("SELECT id, LOWER(mac) AS mac FROM clients WHERE controller_id = ? AND site_id = ? AND mac IS NOT NULL")
      .all(controllerId, targetSiteId);
    const macToId = new Map(existingRows.map((r) => [r.mac, r.id]));

    const upsertClientStmt = this.db.prepare(`
      INSERT INTO clients (controller_id, id, site_id, hostname, mac, ip, connection_type, uplink_device_id, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, id) DO UPDATE SET
        hostname = COALESCE(excluded.hostname, clients.hostname),
        ip = COALESCE(excluded.ip, clients.ip),
        connection_type = COALESCE(excluded.connection_type, clients.connection_type),
        last_seen_at = excluded.last_seen_at
    `);

    let inserted = 0;
    let skipped = 0;
    for (const c of activeClients) {
      const mac = c?.mac ? String(c.mac).trim().toLowerCase() : null;
      if (!mac) continue;
      const rxRaw = c?.rx_bytes ?? c?.["wired-rx_bytes"];
      const txRaw = c?.tx_bytes ?? c?.["wired-tx_bytes"];
      const rxBytes = rxRaw !== undefined && rxRaw !== null && Number.isFinite(Number(rxRaw)) ? Math.round(Number(rxRaw)) : null;
      const txBytes = txRaw !== undefined && txRaw !== null && Number.isFinite(Number(txRaw)) ? Math.round(Number(txRaw)) : null;
      if (rxBytes === null && txBytes === null) continue;

      let cid = macToId.get(mac);
      if (!cid) {
        cid = mac;
        const hostname = String(c.hostname || c.name || c.display_name || mac);
        const ip = c.ip ? String(c.ip) : c.fixed_ip ? String(c.fixed_ip) : null;
        const connType = c.is_wired ? "wired" : "wireless";
        upsertClientStmt.run(controllerId, cid, targetSiteId, hostname, mac, ip, connType, null, observedAt);
        macToId.set(mac, cid);
      }

      const res = this.insertTrafficSnapshotWithDelta({
        timestamp: observedAt,
        siteId: targetSiteId,
        clientId: cid,
        rxBytes,
        txBytes,
        controllerId,
      });
      if (res.inserted) inserted += 1;
      else skipped += 1;
    }
    return { inserted, skipped };
  }

  queryClientTrafficHistory({ from, to, siteId, clientId, bucketSeconds = 60, controllerId = "ctrl-primary" }) {
    let resolvedClient = null;
    let targetMac = null;

    if (clientId === "first") {
      const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
      const topFlowRow = flowSiteId
        ? this.db
            .prepare(
              `SELECT client_mac FROM traffic_flows
               WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND client_mac IS NOT NULL AND site_id = ?
               GROUP BY client_mac
               ORDER BY SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) DESC
               LIMIT 1`
            )
            .get(controllerId, from, to, flowSiteId)
        : this.db
            .prepare(
              `SELECT client_mac FROM traffic_flows
               WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND client_mac IS NOT NULL
               GROUP BY client_mac
               ORDER BY SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) DESC
               LIMIT 1`
            )
            .get(controllerId, from, to);

      if (topFlowRow?.client_mac) {
        targetMac = topFlowRow.client_mac.toLowerCase();
      } else {
        const storedFirst = this.queryStoredClients(siteId, 1, controllerId)[0];
        if (storedFirst) {
          resolvedClient = storedFirst;
          targetMac = storedFirst.mac ? storedFirst.mac.toLowerCase() : null;
        }
      }
    }

    if (!resolvedClient) {
      const lookupId = targetMac || clientId;
      resolvedClient =
        this.db
          .prepare("SELECT * FROM clients WHERE controller_id = ? AND (id = ? OR LOWER(mac) = LOWER(?)) LIMIT 1")
          .get(controllerId, lookupId, lookupId) ?? null;
      if (resolvedClient?.mac) {
        targetMac = resolvedClient.mac.toLowerCase();
      } else if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(lookupId)) {
        targetMac = lookupId.toLowerCase();
      } else if (lookupId.includes("::")) {
        targetMac = lookupId.split("::")[0].toLowerCase();
      }
    }

    // Enrich with Phase 5 client_association (AP / Switch / VLAN / Network)
    const assoc = targetMac
      ? this.db
          .prepare(
            `SELECT ca.*, ap.name AS ap_name, sw.name AS switch_name, ni.name AS network_name
             FROM client_association ca
             LEFT JOIN device_inventory ap ON ap.controller_id = ca.controller_id AND ap.mac = ca.ap_mac
             LEFT JOIN device_inventory sw ON sw.controller_id = ca.controller_id AND sw.mac = ca.switch_mac
             LEFT JOIN network_inventory ni ON ni.controller_id = ca.controller_id AND ni.network_id = ca.network_id
             WHERE ca.controller_id = ? AND LOWER(ca.mac) = LOWER(?)
             ORDER BY ca.last_seen_utc DESC LIMIT 1`
          )
          .get(controllerId, targetMac)
      : null;

    // Fallback to flow client metadata if client wasn't in `clients` or `client_association`
    const flowMeta = targetMac
      ? this.db
          .prepare(
            `SELECT client_mac, MAX(client_name) AS client_name, MAX(client_ip) AS client_ip,
                    MAX(wan_network) AS wan_network
             FROM traffic_flows WHERE controller_id = ? AND LOWER(client_mac) = LOWER(?) GROUP BY client_mac LIMIT 1`
          )
          .get(controllerId, targetMac)
      : null;

    if (!resolvedClient && (assoc || flowMeta)) {
      resolvedClient = {
        id: targetMac || assoc.client_id,
        site_id: assoc?.site_id || siteId || "default",
        hostname: assoc?.hostname || flowMeta?.client_name || targetMac,
        mac: targetMac,
        ip: flowMeta?.client_ip ?? null,
        connection_type:
          assoc?.is_wired === 1 ? "wired" : assoc?.is_wired === 0 ? "wireless" : "flow",
      };
    } else if (resolvedClient && assoc) {
      resolvedClient = {
        ...resolvedClient,
        vlan_id: assoc.vlan_id ?? null,
        network_name: assoc.network_name ?? null,
        associated_device: assoc.ap_name || assoc.switch_name || null,
      };
    }

    if (resolvedClient && !resolvedClient.vlan_id && assoc?.vlan_id) {
      resolvedClient.vlan_id = assoc.vlan_id;
    }
    if (resolvedClient && !resolvedClient.associated_device && (assoc?.ap_name || assoc?.switch_name)) {
      resolvedClient.associated_device = assoc.ap_name || assoc.switch_name;
    }
    if (resolvedClient && !resolvedClient.network_name && assoc?.network_name) {
      resolvedClient.network_name = assoc.network_name;
    }

    // 1. Cumulative counter-delta history from traffic_snapshots (v2/clients/active)
    const idCandidates = new Set();
    if (resolvedClient?.id) idCandidates.add(resolvedClient.id);
    if (targetMac) idCandidates.add(targetMac);
    if (clientId && clientId !== "first") idCandidates.add(clientId);

    const matchingClientIds = Array.from(idCandidates);
    if (targetMac) {
      const macMatches = this.db
        .prepare("SELECT id FROM clients WHERE controller_id = ? AND LOWER(mac) = LOWER(?)")
        .all(controllerId, targetMac);
      for (const m of macMatches) idCandidates.add(m.id);
    }
    const allIds = Array.from(idCandidates);

    let series = [];
    if (allIds.length > 0) {
      const placeholders = allIds.map(() => "?").join(", ");
      series = this.db
        .prepare(
          `SELECT timestamp, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset
           FROM traffic_snapshots
           WHERE controller_id = ? AND client_id IN (${placeholders}) AND timestamp >= ? AND timestamp <= ?
           ORDER BY timestamp ASC
           LIMIT 2000`
        )
        .all(controllerId, ...allIds, from, to);
    }

    // 2. Time-bucketed flow volume history from traffic_flows (v2/traffic-flows)
    const flowSeries = targetMac
      ? this.db
          .prepare(
            `SELECT
               strftime('%Y-%m-%dT%H:%M:%SZ', (CAST(strftime('%s', observed_at_utc) AS INTEGER) / CAST(? AS INTEGER)) * CAST(? AS INTEGER), 'unixepoch') AS timestamp,
               SUM(COALESCE(rx_bytes, 0)) AS rx_delta_bytes,
               SUM(COALESCE(tx_bytes, 0)) AS tx_delta_bytes,
               COUNT(*) AS flow_count
             FROM traffic_flows
             WHERE controller_id = ? AND LOWER(client_mac) = LOWER(?) AND observed_at_utc >= ? AND observed_at_utc <= ?
             GROUP BY timestamp
             ORDER BY timestamp ASC
             LIMIT 2000`
          )
          .all(bucketSeconds, bucketSeconds, controllerId, targetMac, from, to)
      : [];

    const applications = resolvedClient
      ? this.queryApplicationTraffic({ from, to, siteId, clientId: resolvedClient.id, controllerId })
      : [];

    return {
      client: resolvedClient,
      targetMac,
      series,
      flow_series: flowSeries,
      applications,
    };
  }

  queryRankedClientList({ from, to, siteId, limit = 200, controllerId = "ctrl-primary" } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND site_id = ?";
      params.push(flowSiteId);
    }
    const flowClients = this.db
      .prepare(
        `SELECT
           client_mac AS id,
           COALESCE(MAX(client_name), MAX(client_ip), client_mac) AS hostname,
           MAX(client_ip) AS ip,
           client_mac AS mac,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND client_mac IS NOT NULL${siteClause}
         GROUP BY client_mac
         ORDER BY total_bytes DESC
         LIMIT ?`
      )
      .all(...params, limit);

    const stored = this.queryStoredClients(siteId, limit, controllerId);
    const seenMacs = new Set(flowClients.map((c) => String(c.mac || c.id).toLowerCase()));
    const combined = [...flowClients];
    for (const s of stored) {
      const m = s.mac ? s.mac.toLowerCase() : null;
      if (m && seenMacs.has(m)) continue;
      combined.push({ id: m || s.id, hostname: s.hostname, ip: s.ip, mac: s.mac, total_bytes: 0 });
      if (combined.length >= limit) break;
    }
    return combined;
  }

  queryStoredClients(siteId, limit = 200, controllerId = "ctrl-primary") {
    if (siteId && siteId !== "all") {
      return this.db
        .prepare("SELECT * FROM clients WHERE controller_id = ? AND site_id = ? ORDER BY hostname ASC LIMIT ?")
        .all(controllerId, siteId, limit);
    }
    return this.db
      .prepare("SELECT * FROM clients WHERE controller_id = ? ORDER BY hostname ASC LIMIT ?")
      .all(controllerId, limit);
  }

  queryTrafficDiagnostics(siteId, controllerId = "ctrl-primary") {
    const runs = this.db
      .prepare("SELECT * FROM traffic_collection_runs WHERE controller_id = ? ORDER BY id DESC LIMIT 30")
      .all(controllerId)
      .map((r) => ({
        ...r,
        errors: r.errors_json ? JSON.parse(r.errors_json) : null,
      }));
    const resets = this.db
      .prepare("SELECT COUNT(*) AS c FROM traffic_snapshots WHERE controller_id = ? AND counter_reset = 1")
      .get(controllerId).c;
    const snapshotCount = this.db
      .prepare("SELECT COUNT(*) AS c FROM traffic_snapshots WHERE controller_id = ?")
      .get(controllerId).c;
    const uplinkCount = this.db
      .prepare("SELECT COUNT(*) AS c FROM device_uplink_metrics WHERE controller_id = ?")
      .get(controllerId).c;
    const dpiCatCount = this.db.prepare("SELECT COUNT(*) AS c FROM dpi_categories").get().c;
    const dpiAppCount = this.db.prepare("SELECT COUNT(*) AS c FROM dpi_applications").get().c;

    return {
      site_id: siteId,
      stored_counts: {
        device_uplink_metrics: uplinkCount,
        traffic_snapshots: snapshotCount,
        dpi_categories: dpiCatCount,
        dpi_applications: dpiAppCount,
        counter_resets_detected: resets,
      },
      recent_runs: runs,
    };
  }

  // ---- Phase 5 Network Inventory, VLAN & Device Intelligence ----

  _logChange({ controllerId = "ctrl-primary", entityType, entityId, changeType, field = null, oldValue = null, newValue = null, observedAt }) {
    this.db
      .prepare(
        `INSERT INTO inventory_change_log
           (controller_id, entity_type, entity_id, change_type, field, old_value, new_value, observed_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        entityType,
        entityId,
        changeType,
        field,
        oldValue !== null && oldValue !== undefined ? String(oldValue) : null,
        newValue !== null && newValue !== undefined ? String(newValue) : null,
        observedAt
      );
  }

  upsertInventoryDevices(devices, observedAt, controllerId = "ctrl-primary") {
    const getStmt = this.db.prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND device_id = ?");
    const upsertStmt = this.db.prepare(`
      INSERT INTO device_inventory
        (controller_id, device_id, mac, site_id, model, model_name, serial, firmware, role, name, ip_address, is_online, adopt_time_utc, first_seen_utc, last_seen_utc, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, device_id) DO UPDATE SET
        mac = excluded.mac,
        site_id = excluded.site_id,
        model = excluded.model,
        model_name = excluded.model_name,
        serial = excluded.serial,
        firmware = excluded.firmware,
        role = excluded.role,
        name = excluded.name,
        ip_address = excluded.ip_address,
        is_online = excluded.is_online,
        adopt_time_utc = COALESCE(excluded.adopt_time_utc, device_inventory.adopt_time_utc),
        last_seen_utc = excluded.last_seen_utc,
        updated_at_utc = excluded.updated_at_utc
    `);

    for (const d of devices) {
      const prev = getStmt.get(controllerId, d.device_id);
      if (!prev) {
        this._logChange({
          controllerId,
          entityType: "device",
          entityId: d.device_id,
          changeType: "created",
          newValue: d.name || d.mac,
          observedAt,
        });
      } else {
        if (prev.is_online !== d.is_online && d.is_online !== null) {
          this._logChange({
            controllerId,
            entityType: "device",
            entityId: d.device_id,
            changeType: d.is_online === 1 ? "online" : "offline",
            field: "is_online",
            oldValue: prev.is_online,
            newValue: d.is_online,
            observedAt,
          });
        }
        for (const field of ["name", "firmware", "ip_address", "role"]) {
          if ((prev[field] ?? null) !== (d[field] ?? null)) {
            this._logChange({
              controllerId,
              entityType: "device",
              entityId: d.device_id,
              changeType: "updated",
              field,
              oldValue: prev[field],
              newValue: d[field],
              observedAt,
            });
          }
        }
      }

      upsertStmt.run(
        controllerId,
        d.device_id,
        d.mac,
        d.site_id,
        d.model,
        d.model_name,
        d.serial,
        d.firmware,
        d.role,
        d.name,
        d.ip_address,
        d.is_online,
        d.adopt_time_utc,
        prev?.first_seen_utc ?? d.first_seen_utc,
        d.last_seen_utc,
        observedAt
      );
    }
    return devices.length;
  }

  upsertDeviceUplinks(uplinks, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO device_uplink_map
        (controller_id, device_id, upstream_device, upstream_port, uplink_type, uplink_speed_mbps, depth, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, device_id) DO UPDATE SET
        upstream_device = excluded.upstream_device,
        upstream_port = excluded.upstream_port,
        uplink_type = excluded.uplink_type,
        uplink_speed_mbps = excluded.uplink_speed_mbps,
        depth = excluded.depth,
        updated_at_utc = excluded.updated_at_utc
    `);
    for (const u of uplinks) {
      stmt.run(
        controllerId,
        u.device_id,
        u.upstream_device,
        u.upstream_port,
        u.uplink_type,
        u.uplink_speed_mbps,
        u.depth,
        u.updated_at_utc
      );
    }
    return uplinks.length;
  }

  upsertSwitchPorts(ports, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO switch_port_state
        (controller_id, device_id, port_idx, port_name, is_up, speed_mbps, poe_enabled, poe_state, poe_power_w, vlan_id, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, device_id, port_idx) DO UPDATE SET
        port_name = excluded.port_name,
        is_up = excluded.is_up,
        speed_mbps = excluded.speed_mbps,
        poe_enabled = excluded.poe_enabled,
        poe_state = excluded.poe_state,
        poe_power_w = excluded.poe_power_w,
        vlan_id = excluded.vlan_id,
        updated_at_utc = excluded.updated_at_utc
    `);
    for (const p of ports) {
      stmt.run(
        controllerId,
        p.device_id,
        p.port_idx,
        p.port_name,
        p.is_up,
        p.speed_mbps,
        p.poe_enabled,
        p.poe_state,
        p.poe_power_w,
        p.vlan_id,
        p.updated_at_utc
      );
    }
    return ports.length;
  }

  upsertLldpNeighbors(neighbors, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO lldp_neighbors
        (controller_id, device_id, local_port, neighbor_mac, neighbor_name, neighbor_model, neighbor_ip, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, device_id, local_port, neighbor_mac) DO UPDATE SET
        neighbor_name = excluded.neighbor_name,
        neighbor_model = excluded.neighbor_model,
        neighbor_ip = excluded.neighbor_ip,
        updated_at_utc = excluded.updated_at_utc
    `);
    for (const l of neighbors) {
      stmt.run(
        controllerId,
        l.device_id,
        l.local_port,
        l.neighbor_mac,
        l.neighbor_name,
        l.neighbor_model,
        l.neighbor_ip,
        l.updated_at_utc
      );
    }
    return neighbors.length;
  }

  upsertInventoryNetworks(networks, observedAt, controllerId = "ctrl-primary") {
    const getStmt = this.db.prepare("SELECT * FROM network_inventory WHERE controller_id = ? AND network_id = ?");
    const upsertStmt = this.db.prepare(`
      INSERT INTO network_inventory
        (controller_id, network_id, site_id, name, purpose, vlan_id, subnet_cidr, gateway_ip, dhcp_enabled, dhcp_start, dhcp_stop, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, network_id) DO UPDATE SET
        site_id = excluded.site_id,
        name = excluded.name,
        purpose = excluded.purpose,
        vlan_id = excluded.vlan_id,
        subnet_cidr = excluded.subnet_cidr,
        gateway_ip = excluded.gateway_ip,
        dhcp_enabled = excluded.dhcp_enabled,
        dhcp_start = excluded.dhcp_start,
        dhcp_stop = excluded.dhcp_stop,
        updated_at_utc = excluded.updated_at_utc
    `);

    for (const n of networks) {
      const prev = getStmt.get(controllerId, n.network_id);
      if (!prev) {
        this._logChange({
          controllerId,
          entityType: "network",
          entityId: n.network_id,
          changeType: "created",
          newValue: n.name,
          observedAt,
        });
      } else {
        for (const field of ["name", "vlan_id", "subnet_cidr", "gateway_ip", "purpose"]) {
          if ((prev[field] ?? null) !== (n[field] ?? null)) {
            this._logChange({
              controllerId,
              entityType: "network",
              entityId: n.network_id,
              changeType: "updated",
              field,
              oldValue: prev[field],
              newValue: n[field],
              observedAt,
            });
          }
        }
      }

      upsertStmt.run(
        controllerId,
        n.network_id,
        n.site_id,
        n.name,
        n.purpose,
        n.vlan_id,
        n.subnet_cidr,
        n.gateway_ip,
        n.dhcp_enabled,
        n.dhcp_start,
        n.dhcp_stop,
        observedAt
      );
    }
    return networks.length;
  }

  upsertClientAssociations(clients, observedAt, controllerId = "ctrl-primary") {
    const getStmt = this.db.prepare("SELECT * FROM client_association WHERE controller_id = ? AND client_id = ?");
    const upsertStmt = this.db.prepare(`
      INSERT INTO client_association
        (controller_id, client_id, mac, site_id, hostname, ap_mac, switch_mac, switch_port, vlan_id, network_id, is_wired, signal_dbm, tx_rate_mbps, rx_rate_mbps, assoc_time_utc, first_seen_utc, last_seen_utc, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, client_id) DO UPDATE SET
        hostname = COALESCE(excluded.hostname, client_association.hostname),
        ap_mac = excluded.ap_mac,
        switch_mac = excluded.switch_mac,
        switch_port = excluded.switch_port,
        vlan_id = excluded.vlan_id,
        network_id = excluded.network_id,
        is_wired = excluded.is_wired,
        signal_dbm = excluded.signal_dbm,
        tx_rate_mbps = excluded.tx_rate_mbps,
        rx_rate_mbps = excluded.rx_rate_mbps,
        assoc_time_utc = excluded.assoc_time_utc,
        last_seen_utc = excluded.last_seen_utc,
        updated_at_utc = excluded.updated_at_utc
    `);

    for (const c of clients) {
      const prev = getStmt.get(controllerId, c.client_id);
      if (!prev) {
        this._logChange({
          controllerId,
          entityType: "client",
          entityId: c.client_id,
          changeType: "created",
          newValue: c.hostname || c.mac,
          observedAt,
        });
      } else {
        if (prev.ap_mac && c.ap_mac && prev.ap_mac !== c.ap_mac) {
          this._logChange({
            controllerId,
            entityType: "client",
            entityId: c.client_id,
            changeType: "moved_ap",
            field: "ap_mac",
            oldValue: prev.ap_mac,
            newValue: c.ap_mac,
            observedAt,
          });
        }
        if ((prev.vlan_id ?? null) !== (c.vlan_id ?? null) && (prev.vlan_id !== null || c.vlan_id !== null)) {
          this._logChange({
            controllerId,
            entityType: "client",
            entityId: c.client_id,
            changeType: "vlan_changed",
            field: "vlan_id",
            oldValue: prev.vlan_id,
            newValue: c.vlan_id,
            observedAt,
          });
        }
      }

      upsertStmt.run(
        controllerId,
        c.client_id,
        c.mac,
        c.site_id,
        c.hostname,
        c.ap_mac,
        c.switch_mac,
        c.switch_port,
        c.vlan_id,
        c.network_id,
        c.is_wired,
        c.signal_dbm,
        c.tx_rate_mbps,
        c.rx_rate_mbps,
        c.assoc_time_utc,
        prev?.first_seen_utc ?? c.first_seen_utc,
        c.last_seen_utc,
        observedAt
      );
    }
    return clients.length;
  }

  startInventorySyncRun(startedAt = new Date().toISOString(), controllerId = "ctrl-primary") {
    const res = this.db
      .prepare("INSERT INTO inventory_sync_runs (controller_id, started_at_utc, status) VALUES (?, ?, 'running')")
      .run(controllerId, startedAt);
    return Number(res.lastInsertRowid);
  }

  finishInventorySyncRun(
    runId,
    {
      finishedAt = new Date().toISOString(),
      status,
      devicesUpserted = 0,
      clientsUpserted = 0,
      networksUpserted = 0,
      portsUpserted = 0,
      errors = null,
    }
  ) {
    this.db
      .prepare(
        `UPDATE inventory_sync_runs
         SET finished_at_utc = ?, status = ?, devices_upserted = ?, clients_upserted = ?,
             networks_upserted = ?, ports_upserted = ?, errors = ?
         WHERE run_id = ?`
      )
      .run(
        finishedAt,
        status,
        devicesUpserted,
        clientsUpserted,
        networksUpserted,
        portsUpserted,
        errors ? JSON.stringify(errors) : null,
        runId
      );
  }

  queryInventorySummary(siteId, controllerId = "ctrl-primary") {
    const hasSite = Boolean(siteId && siteId !== "all");
    const siteFilter = hasSite ? " WHERE controller_id = ? AND site_id = ?" : " WHERE controller_id = ?";
    const params = hasSite ? [controllerId, siteId] : [controllerId];

    const roleRows = this.db
      .prepare(`SELECT role, is_online, COUNT(*) AS cnt FROM device_inventory${siteFilter} GROUP BY role, is_online`)
      .all(...params);

    const byRole = { gateway: 0, switch: 0, ap: 0, unknown: 0 };
    let online = 0;
    let offline = 0;
    let totalDevices = 0;

    for (const r of roleRows) {
      const c = r.cnt;
      totalDevices += c;
      if (r.role in byRole) byRole[r.role] += c;
      else byRole.unknown += c;
      if (r.is_online === 1) online += c;
      else if (r.is_online === 0) offline += c;
    }

    const totalNetworks = this.db
      .prepare(`SELECT COUNT(*) AS c FROM network_inventory${siteFilter}`)
      .get(...params).c;
    const totalVlans = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM network_inventory${siteFilter} AND vlan_id IS NOT NULL`
      )
      .get(...params).c;
    const totalClients = this.db
      .prepare(`SELECT COUNT(*) AS c FROM client_association${siteFilter}`)
      .get(...params).c;
    const totalPorts = this.db
      .prepare(
        `SELECT COUNT(*) AS c FROM switch_port_state p
         JOIN device_inventory d ON d.controller_id = p.controller_id AND d.device_id = p.device_id
         WHERE p.controller_id = ?${hasSite ? " AND d.site_id = ?" : ""}`
      )
      .get(...params).c;

    return {
      devices: { total: totalDevices, online, offline, by_role: byRole },
      networks: totalNetworks,
      vlans: totalVlans,
      clients: totalClients,
      ports: totalPorts,
    };
  }

  queryInventoryDevices({ siteId, role, online, vlan, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["d.controller_id = ?"];
    const params = [controllerId];
    if (siteId && siteId !== "all") {
      clauses.push("d.site_id = ?");
      params.push(siteId);
    }
    if (role) {
      clauses.push("d.role = ?");
      params.push(role);
    }
    if (online === "true" || online === "1") clauses.push("d.is_online = 1");
    if (online === "false" || online === "0") clauses.push("d.is_online = 0");
    if (vlan !== undefined && vlan !== null && vlan !== "") {
      clauses.push(
        "EXISTS (SELECT 1 FROM client_association c WHERE c.controller_id = d.controller_id AND (c.ap_mac = d.mac OR c.switch_mac = d.mac) AND c.vlan_id = ?)"
      );
      params.push(Number(vlan));
    }

    const where = `WHERE ${clauses.join(" AND ")}`;
    return this.db
      .prepare(
        `SELECT d.*,
           u.upstream_device, u.upstream_port, u.uplink_type, u.uplink_speed_mbps, u.depth,
           (SELECT COUNT(*) FROM switch_port_state p WHERE p.controller_id = d.controller_id AND p.device_id = d.device_id) AS port_count,
           (SELECT COUNT(*) FROM client_association c WHERE c.controller_id = d.controller_id AND (c.ap_mac = d.mac OR c.switch_mac = d.mac)) AS client_count
         FROM device_inventory d
         LEFT JOIN device_uplink_map u ON u.controller_id = d.controller_id AND u.device_id = d.device_id
         ${where}
         ORDER BY d.role ASC, d.name ASC`
      )
      .all(...params);
  }

  queryInventoryDeviceDetail(deviceId, controllerId = "ctrl-primary") {
    const device = this.db
      .prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND (device_id = ? OR mac = ?)")
      .get(controllerId, deviceId, deviceId.toLowerCase());
    if (!device) return null;

    const uplink =
      this.db
        .prepare("SELECT * FROM device_uplink_map WHERE controller_id = ? AND device_id = ?")
        .get(controllerId, device.device_id) ?? null;
    const ports = this.db
      .prepare("SELECT * FROM switch_port_state WHERE controller_id = ? AND device_id = ? ORDER BY port_idx ASC")
      .all(controllerId, device.device_id);
    const neighbors = this.db
      .prepare("SELECT * FROM lldp_neighbors WHERE controller_id = ? AND device_id = ? ORDER BY local_port ASC")
      .all(controllerId, device.device_id);
    const clients = this.db
      .prepare(
        "SELECT * FROM client_association WHERE controller_id = ? AND (ap_mac = ? OR switch_mac = ?) ORDER BY hostname ASC"
      )
      .all(controllerId, device.mac, device.mac);
    const lifecycle = this.queryDeviceLifecycle(device.device_id, controllerId);

    return { device, uplink, ports, neighbors, clients, lifecycle };
  }

  queryInventoryNetworks(siteId, controllerId = "ctrl-primary") {
    if (siteId && siteId !== "all") {
      return this.db
        .prepare("SELECT * FROM network_inventory WHERE controller_id = ? AND site_id = ? ORDER BY vlan_id ASC, name ASC")
        .all(controllerId, siteId);
    }
    return this.db
      .prepare("SELECT * FROM network_inventory WHERE controller_id = ? ORDER BY vlan_id ASC, name ASC")
      .all(controllerId);
  }

  queryInventoryVlans(siteId, controllerId = "ctrl-primary") {
    const hasSite = Boolean(siteId && siteId !== "all");
    const siteFilter = hasSite ? "AND n.site_id = ?" : "";
    const params = hasSite ? [controllerId, siteId] : [controllerId];
    return this.db
      .prepare(
        `SELECT n.*,
           (SELECT COUNT(*) FROM client_association c WHERE c.controller_id = n.controller_id AND c.vlan_id = n.vlan_id AND c.site_id = n.site_id) AS client_count,
           (SELECT COUNT(DISTINCT COALESCE(c.ap_mac, c.switch_mac)) FROM client_association c WHERE c.controller_id = n.controller_id AND c.vlan_id = n.vlan_id AND c.site_id = n.site_id) AS device_count
         FROM network_inventory n
         WHERE n.controller_id = ? AND n.vlan_id IS NOT NULL ${siteFilter}
         ORDER BY n.vlan_id ASC`
      )
      .all(...params);
  }

  queryInventoryTopology(siteId, controllerId = "ctrl-primary") {
    const hasSite = Boolean(siteId && siteId !== "all");
    const siteFilter = hasSite ? " WHERE controller_id = ? AND site_id = ?" : " WHERE controller_id = ?";
    const params = hasSite ? [controllerId, siteId] : [controllerId];
    const devices = this.db
      .prepare(`SELECT * FROM device_inventory${siteFilter}`)
      .all(...params);
    const uplinks = this.db
      .prepare("SELECT * FROM device_uplink_map WHERE controller_id = ?")
      .all(controllerId);
    const lldpNeighbors = this.db
      .prepare("SELECT * FROM lldp_neighbors WHERE controller_id = ?")
      .all(controllerId);
    const clientRows = this.db
      .prepare(
        `SELECT COALESCE(ap_mac, switch_mac) AS dev_mac, COUNT(*) AS cnt
         FROM client_association
         ${siteFilter} AND COALESCE(ap_mac, switch_mac) IS NOT NULL
         GROUP BY dev_mac`
      )
      .all(...params);

    const clientCountsByMac = {};
    for (const r of clientRows) {
      if (r.dev_mac) clientCountsByMac[r.dev_mac] = r.cnt;
    }

    return buildTopologyGraph({ devices, uplinks, lldpNeighbors, clientCountsByMac });
  }

  queryInventoryClients({ siteId, vlan, apMac, switchMac, limit, offset = 0, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["c.controller_id = ?"];
    const params = [controllerId];
    if (siteId && siteId !== "all") {
      clauses.push("c.site_id = ?");
      params.push(siteId);
    }
    if (vlan !== undefined && vlan !== null && vlan !== "") {
      clauses.push("c.vlan_id = ?");
      params.push(Number(vlan));
    }
    if (apMac) {
      clauses.push("c.ap_mac = ?");
      params.push(apMac.toLowerCase());
    }
    if (switchMac) {
      clauses.push("c.switch_mac = ?");
      params.push(switchMac.toLowerCase());
    }
    const where = `WHERE ${clauses.join(" AND ")}`;
    let limitClause = "";
    if (limit !== undefined && limit !== null && Number.isFinite(Number(limit)) && Number(limit) > 0) {
      const cleanLimit = Math.min(2000, Math.max(1, Math.floor(Number(limit))));
      const cleanOffset = Math.max(0, Math.floor(Number(offset) || 0));
      limitClause = " LIMIT ? OFFSET ?";
      params.push(cleanLimit, cleanOffset);
    }
    return this.db
      .prepare(
        `SELECT c.*,
           ap.name AS ap_name,
           sw.name AS switch_name,
           n.name AS network_name
         FROM client_association c
         LEFT JOIN device_inventory ap ON ap.controller_id = c.controller_id AND ap.mac = c.ap_mac
         LEFT JOIN device_inventory sw ON sw.controller_id = c.controller_id AND sw.mac = c.switch_mac
         LEFT JOIN network_inventory n ON n.controller_id = c.controller_id AND n.network_id = c.network_id
         ${where}
         ORDER BY c.hostname ASC${limitClause}`
      )
      .all(...params);
  }

  queryInventoryPorts({ siteId, deviceId, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["p.controller_id = ?"];
    const params = [controllerId];
    if (siteId && siteId !== "all") {
      clauses.push("d.site_id = ?");
      params.push(siteId);
    }
    if (deviceId) {
      clauses.push("d.device_id = ?");
      params.push(deviceId);
    }
    const where = `WHERE ${clauses.join(" AND ")}`;

    const ports = this.db
      .prepare(
        `SELECT p.*, d.name AS device_name, d.mac AS device_mac, d.model AS device_model, d.role AS device_role
         FROM switch_port_state p
         JOIN device_inventory d ON d.controller_id = p.controller_id AND d.device_id = p.device_id
         ${where}
         ORDER BY d.name ASC, p.port_idx ASC`
      )
      .all(...params);

    const wiredClients = this.db
      .prepare(
        "SELECT client_id, hostname, mac, switch_mac, switch_port, vlan_id FROM client_association WHERE controller_id = ? AND switch_mac IS NOT NULL AND switch_port IS NOT NULL"
      )
      .all(controllerId);

    const clientsByPortKey = new Map();
    for (const c of wiredClients) {
      const k = `${c.switch_mac}:${c.switch_port}`;
      const list = clientsByPortKey.get(k) ?? [];
      list.push(c);
      clientsByPortKey.set(k, list);
    }

    return ports.map((p) => ({
      ...p,
      connected_clients: clientsByPortKey.get(`${p.device_mac}:${p.port_idx}`) ?? [],
    }));
  }

  queryInventoryChanges({ entityType, changeType, from, to, limit = 100, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["controller_id = ?"];
    const params = [controllerId];
    if (entityType) {
      clauses.push("entity_type = ?");
      params.push(entityType);
    }
    if (changeType) {
      clauses.push("change_type = ?");
      params.push(changeType);
    }
    if (from) {
      clauses.push("observed_at_utc >= ?");
      params.push(from);
    }
    if (to) {
      clauses.push("observed_at_utc <= ?");
      params.push(to);
    }
    const where = `WHERE ${clauses.join(" AND ")}`;
    params.push(limit);

    return this.db
      .prepare(
        `SELECT * FROM inventory_change_log ${where} ORDER BY observed_at_utc DESC, id DESC LIMIT ?`
      )
      .all(...params);
  }

  queryDeviceLifecycle(deviceId, controllerId = "ctrl-primary") {
    const changes = this.db
      .prepare(
        `SELECT observed_at_utc AS time, 'change_log' AS source, change_type AS event, field, old_value, new_value
         FROM inventory_change_log
         WHERE controller_id = ? AND entity_type = 'device' AND entity_id = ?`
      )
      .all(controllerId, deviceId);

    const statusEvents = this.db
      .prepare(
        `SELECT time, 'status_history' AS source, status AS event, 'state' AS field, previous_status AS old_value, status AS new_value
         FROM device_status_history
         WHERE controller_id = ? AND device_id = ?`
      )
      .all(controllerId, deviceId);

    return [...changes, ...statusEvents].sort((a, b) => b.time.localeCompare(a.time));
  }

  queryInventoryDiagnostics(siteId, controllerId = "ctrl-primary") {
    const runs = this.db
      .prepare("SELECT * FROM inventory_sync_runs WHERE controller_id = ? ORDER BY run_id DESC LIMIT 25")
      .all(controllerId)
      .map((r) => ({
        ...r,
        errors: r.errors ? JSON.parse(r.errors) : null,
      }));
    const summary = this.queryInventorySummary(siteId, controllerId);
    const changeCount = this.db
      .prepare("SELECT COUNT(*) AS c FROM inventory_change_log WHERE controller_id = ?")
      .get(controllerId).c;
    const staleCutoff = new Date(Date.now() - 15 * 60_000).toISOString();
    const staleDevices = this.db
      .prepare("SELECT COUNT(*) AS c FROM device_inventory WHERE controller_id = ? AND updated_at_utc < ?")
      .get(controllerId, staleCutoff).c;

    return {
      summary,
      change_log_count: changeCount,
      stale_device_records: staleDevices,
      sync_runs: runs,
    };
  }

  // ---- Phase 6: v2 Traffic Flows, System Log & Alerting ----

  seedDefaultAlertRules(controllerId = "ctrl-primary") {
    const nowIso = new Date().toISOString();
    const defaults = [
      {
        rule_id: "device_offline",
        name: "UniFi Device Offline",
        metric_type: "device_offline",
        threshold_value: 1,
        window_minutes: 5,
        severity: "high",
      },
      {
        rule_id: "high_cpu",
        name: "Device CPU Sustained High (%)",
        metric_type: "high_cpu",
        threshold_value: 85,
        window_minutes: 5,
        severity: "high",
      },
      {
        rule_id: "blocked_flow_spike",
        name: "Blocked Traffic Flow Spike (per client / 5m)",
        metric_type: "blocked_flow_spike",
        threshold_value: 50,
        window_minutes: 5,
        severity: "medium",
      },
    ];
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO alert_rules
        (controller_id, rule_id, name, metric_type, threshold_value, window_minutes, severity, enabled, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `);
    for (const r of defaults) {
      stmt.run(controllerId, r.rule_id, r.name, r.metric_type, r.threshold_value, r.window_minutes, r.severity, nowIso);
    }
  }

  getDpiLookupMaps() {
    const apps = new Map();
    const cats = new Map();
    for (const row of this.db.prepare("SELECT id, name FROM dpi_applications").all()) {
      apps.set(row.id, row.name);
    }
    for (const row of this.db.prepare("SELECT id, name FROM dpi_categories").all()) {
      cats.set(row.id, row.name);
    }
    return { apps, cats };
  }

  insertTrafficFlows(flows, { updateRollups = true, updateDomainVisibility = true, controllerId = "ctrl-primary" } = {}) {
    if (!flows || flows.length === 0) return { inserted: 0, updated: 0, skipped: 0 };

    const checkStmt = this.db.prepare(
      `SELECT rx_bytes, tx_bytes, packets_rx, packets_tx, flow_count, duration_ms, app_name, category_name
       FROM traffic_flows WHERE controller_id = ? AND flow_id = ?`
    );
    const insertStmt = this.db.prepare(`
      INSERT INTO traffic_flows
        (controller_id, flow_id, site_id, observed_at_utc, action, direction, protocol, service, risk,
         client_mac, client_ip, client_name, dst_ip, dst_port, dst_domain, dst_region, dst_zone,
         wan_network, app_id, app_name, category_id, category_name, policy_name,
         flow_count, duration_ms, rx_bytes, tx_bytes, packets_rx, packets_tx)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upsertStmt = this.db.prepare(`
      UPDATE traffic_flows SET
        observed_at_utc = CASE WHEN ? > observed_at_utc THEN ? ELSE observed_at_utc END,
        action = COALESCE(?, action),
        direction = COALESCE(?, direction),
        client_ip = COALESCE(?, client_ip),
        client_name = COALESCE(?, client_name),
        dst_domain = COALESCE(?, dst_domain),
        app_id = COALESCE(?, app_id),
        app_name = COALESCE(?, app_name),
        category_id = COALESCE(?, category_id),
        category_name = COALESCE(?, category_name),
        flow_count = CASE WHEN COALESCE(?, 0) > COALESCE(flow_count, 0) THEN ? ELSE flow_count END,
        duration_ms = CASE WHEN COALESCE(?, 0) > COALESCE(duration_ms, 0) THEN ? ELSE duration_ms END,
        rx_bytes = CASE
          WHEN ? IS NULL THEN rx_bytes
          WHEN rx_bytes IS NULL OR ? > rx_bytes THEN ?
          ELSE rx_bytes
        END,
        tx_bytes = CASE
          WHEN ? IS NULL THEN tx_bytes
          WHEN tx_bytes IS NULL OR ? > tx_bytes THEN ?
          ELSE tx_bytes
        END,
        packets_rx = CASE
          WHEN ? IS NULL THEN packets_rx
          WHEN packets_rx IS NULL OR ? > packets_rx THEN ?
          ELSE packets_rx
        END,
        packets_tx = CASE
          WHEN ? IS NULL THEN packets_tx
          WHEN packets_tx IS NULL OR ? > packets_tx THEN ?
          ELSE packets_tx
        END
      WHERE controller_id = ? AND flow_id = ?
    `);

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    const touchedHours = new Set();

    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const f of flows) {
        const cid = f.controller_id || controllerId;
        const existing = checkStmt.get(cid, f.flow_id);
        if (!existing) {
          insertStmt.run(
            cid,
            f.flow_id,
            f.site_id,
            f.observed_at_utc,
            f.action,
            f.direction,
            f.protocol,
            f.service,
            f.risk,
            f.client_mac,
            f.client_ip,
            f.client_name,
            f.dst_ip,
            f.dst_port,
            f.dst_domain,
            f.dst_region,
            f.dst_zone,
            f.wan_network,
            f.app_id,
            f.app_name,
            f.category_id,
            f.category_name,
            f.policy_name,
            f.flow_count,
            f.duration_ms,
            f.rx_bytes,
            f.tx_bytes,
            f.packets_rx,
            f.packets_tx
          );
          inserted += 1;
          const hr = toUtcHourStart(f.observed_at_utc);
          if (hr) touchedHours.add(hr);
          continue;
        }

        const grew =
          (f.rx_bytes !== null && f.rx_bytes !== undefined && (existing.rx_bytes === null || f.rx_bytes > existing.rx_bytes)) ||
          (f.tx_bytes !== null && f.tx_bytes !== undefined && (existing.tx_bytes === null || f.tx_bytes > existing.tx_bytes)) ||
          (f.packets_rx !== null && f.packets_rx !== undefined && (existing.packets_rx === null || f.packets_rx > existing.packets_rx)) ||
          (f.packets_tx !== null && f.packets_tx !== undefined && (existing.packets_tx === null || f.packets_tx > existing.packets_tx)) ||
          ((f.flow_count ?? 0) > (existing.flow_count ?? 0)) ||
          ((f.duration_ms ?? 0) > (existing.duration_ms ?? 0));

        if (grew) {
          upsertStmt.run(
            f.observed_at_utc,
            f.observed_at_utc,
            f.action,
            f.direction,
            f.client_ip,
            f.client_name,
            f.dst_domain,
            f.app_id,
            f.app_name,
            f.category_id,
            f.category_name,
            f.flow_count,
            f.flow_count,
            f.duration_ms,
            f.duration_ms,
            f.rx_bytes,
            f.rx_bytes,
            f.rx_bytes,
            f.tx_bytes,
            f.tx_bytes,
            f.tx_bytes,
            f.packets_rx,
            f.packets_rx,
            f.packets_rx,
            f.packets_tx,
            f.packets_tx,
            f.packets_tx,
            cid,
            f.flow_id
          );
          updated += 1;
          const hr = toUtcHourStart(f.observed_at_utc);
          if (hr) touchedHours.add(hr);
        } else {
          skipped += 1;
        }
      }
      this.db.exec("COMMIT");
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore
      }
      throw err;
    }

    if (updateRollups && touchedHours.size > 0) {
      refreshHourlyRollups(this.db, touchedHours, new Date().toISOString(), controllerId);
    }
    if (updateDomainVisibility && (inserted > 0 || updated > 0)) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        processFlowsIntoDomainVisibility(this.db, flows, { controllerId });
        this.db.exec("COMMIT");
      } catch (err) {
        try {
          this.db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
      rebuildDomainAggregates(this.db, { controllerId });
    }
    return { inserted, updated, skipped };
  }

  syncDomainVisibility({ maxFlows = 5000, controllerId = "ctrl-primary" } = {}) {
    return backfillDomainVisibilityBatch(this.db, { maxFlows, controllerId });
  }

  extractPcapDomains({ controllerId = "ctrl-primary" } = {}) {
    const res = extractPcapDomainObservations(this.db, { controllerId });
    if (res.inserted > 0) rebuildDomainAggregates(this.db, { controllerId });
    return res;
  }

  pruneDomainVisibility(opts = {}) {
    return pruneDomainVisibility(this.db, opts);
  }

  promoteDomainRule(opts) {
    const controllerId = opts?.controllerId || "ctrl-primary";
    const res = promoteVerifiedDomainRule(this.db, {
      ...opts,
      controllerId,
      backfillFn: () => {
        const updated = this.backfillDpiNames(controllerId);
        rebuildDomainAggregates(this.db, { controllerId });
        return updated;
      },
    });
    return res;
  }

  _withFlowSite(opts = {}) {
    const controllerId = opts.controllerId || "ctrl-primary";
    return {
      ...opts,
      controllerId,
      siteId: this.resolveFlowSiteFilter(opts.siteId, controllerId) ?? "all",
    };
  }

  queryWebsitesSummary(opts = {}) {
    return queryWebsitesSummary(this.db, this._withFlowSite(opts));
  }

  queryWebsitesList(opts = {}) {
    return queryWebsitesList(this.db, this._withFlowSite(opts));
  }

  queryWebsiteDetail(domain, opts = {}) {
    return queryWebsiteDetail(this.db, domain, this._withFlowSite(opts));
  }

  queryWebsiteClients(domain, opts = {}) {
    return queryWebsiteClients(this.db, domain, this._withFlowSite(opts));
  }

  queryClientWebsites(clientId, opts = {}) {
    return queryClientWebsites(this.db, clientId, this._withFlowSite(opts));
  }

  queryUnknownTrafficSummary(opts = {}) {
    return queryUnknownTrafficSummary(this.db, this._withFlowSite(opts));
  }

  queryUnknownTrafficFlows(opts = {}) {
    return queryUnknownTrafficFlows(this.db, this._withFlowSite(opts));
  }

  queryDomainVisibilityDiagnostics(opts = {}) {
    return queryDomainVisibilityDiagnostics(this.db, { controllerId: "ctrl-primary", ...opts });
  }

  pruneHourlyRollups({ retentionDays = 90, controllerId } = {}) {
    return pruneHourlyRollups(this.db, { retentionDays, controllerId });
  }

  pruneTrafficFlows({ retentionDays = 7, maxRows = 250000, controllerId = "ctrl-primary" } = {}) {
    let pruned = 0;
    const cutoff = new Date(Date.now() - retentionDays * 86400 * 1000).toISOString();
    pruned += this.db
      .prepare("DELETE FROM traffic_flows WHERE controller_id = ? AND observed_at_utc < ?")
      .run(controllerId, cutoff).changes;

    const total = this.db
      .prepare("SELECT COUNT(*) AS c FROM traffic_flows WHERE controller_id = ?")
      .get(controllerId).c;
    if (total > maxRows) {
      const excess = total - maxRows;
      pruned += this.db
        .prepare(
          `DELETE FROM traffic_flows WHERE controller_id = ? AND flow_id IN (
             SELECT flow_id FROM traffic_flows WHERE controller_id = ? ORDER BY observed_at_utc ASC LIMIT ?
           )`
        )
        .run(controllerId, controllerId, excess).changes;
    }
    return pruned;
  }

  insertFlowStatsSnapshot({ observedAt, siteId, period, stats, controllerId = "ctrl-primary" }) {
    this.db
      .prepare(
        `INSERT INTO traffic_flow_stats_snapshots (controller_id, observed_at_utc, site_id, period, stats_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(controllerId, observedAt, siteId, period, JSON.stringify(stats));
  }

  insertSubsystemHealthSamples(samples, { controllerId = "ctrl-primary" } = {}) {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO subsystem_health_samples
        (controller_id, time, site_id, subsystem, status, rx_bytes_per_sec, tx_bytes_per_sec, num_user, num_guest, num_iot)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of samples) {
      stmt.run(
        s.controller_id || controllerId,
        s.time,
        s.site_id,
        s.subsystem,
        s.status,
        s.rx_bytes_per_sec,
        s.tx_bytes_per_sec,
        s.num_user,
        s.num_guest,
        s.num_iot
      );
    }
  }

  insertSystemLogEvents(events, { controllerId = "ctrl-primary" } = {}) {
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO system_log_events
        (controller_id, event_id, site_id, occurred_at_utc, category, subcategory, event_type, severity, title, message, parameters_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    let inserted = 0;
    for (const e of events) {
      const info = stmt.run(
        e.controller_id || controllerId,
        e.event_id,
        e.site_id,
        e.occurred_at_utc,
        e.category,
        e.subcategory,
        e.event_type,
        e.severity,
        e.title,
        e.message,
        e.parameters_json
      );
      if (info.changes > 0) inserted += 1;
    }
    return inserted;
  }

  queryAlertRules({ controllerId = "ctrl-primary" } = {}) {
    return this.db
      .prepare("SELECT * FROM alert_rules WHERE controller_id = ? ORDER BY rule_id ASC")
      .all(controllerId);
  }

  updateAlertRule({ rule_id, threshold_value, enabled, window_minutes, severity, controllerId = "ctrl-primary" }) {
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE alert_rules
         SET threshold_value = COALESCE(?, threshold_value),
             enabled = COALESCE(?, enabled),
             window_minutes = COALESCE(?, window_minutes),
             severity = COALESCE(?, severity),
             updated_at_utc = ?
         WHERE controller_id = ? AND rule_id = ?`
      )
      .run(
        threshold_value ?? null,
        enabled === undefined ? null : enabled ? 1 : 0,
        window_minutes ?? null,
        severity ?? null,
        nowIso,
        controllerId,
        rule_id
      );
    return res.changes > 0;
  }

  upsertAlertEvent({ rule_id, site_id, severity, title, target, detail, observedAt, controllerId = "ctrl-primary" }) {
    const existing = this.db
      .prepare(
        `SELECT id FROM alert_events
         WHERE controller_id = ? AND rule_id = ? AND COALESCE(target, '') = COALESCE(?, '') AND status IN ('open', 'acknowledged')
         LIMIT 1`
      )
      .get(controllerId, rule_id, target ?? "");

    if (existing) {
      this.db
        .prepare(
          `UPDATE alert_events SET last_seen_utc = ?, severity = ?, title = ?, detail_json = ? WHERE controller_id = ? AND id = ?`
        )
        .run(observedAt, severity, title, detail ? JSON.stringify(detail) : null, controllerId, existing.id);
      return { created: false, id: existing.id };
    }

    const res = this.db
      .prepare(
        `INSERT INTO alert_events
           (controller_id, rule_id, site_id, severity, title, target, detail_json, status, first_seen_utc, last_seen_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      )
      .run(
        controllerId,
        rule_id,
        site_id,
        severity,
        title,
        target ?? null,
        detail ? JSON.stringify(detail) : null,
        observedAt,
        observedAt
      );
    return { created: true, id: Number(res.lastInsertRowid) };
  }

  resolveClearedAlerts({ rule_id, activeTargets, observedAt, controllerId = "ctrl-primary" }) {
    const openRows = this.db
      .prepare("SELECT id, target FROM alert_events WHERE controller_id = ? AND rule_id = ? AND status = 'open'")
      .all(controllerId, rule_id);
    const activeSet = new Set(activeTargets);
    for (const row of openRows) {
      if (!activeSet.has(row.target)) {
        this.db
          .prepare("UPDATE alert_events SET status = 'resolved', last_seen_utc = ? WHERE controller_id = ? AND id = ?")
          .run(observedAt, controllerId, row.id);
      }
    }
  }

  queryAlertEvents({ status, limit = 100, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["e.controller_id = ?"];
    const params = [controllerId];
    if (status) {
      clauses.push("e.status = ?");
      params.push(status);
    }
    const where = `WHERE ${clauses.join(" AND ")}`;
    params.push(limit);

    return this.db
      .prepare(
        `SELECT e.*, r.name AS rule_name
         FROM alert_events e
         LEFT JOIN alert_rules r ON r.controller_id = e.controller_id AND r.rule_id = e.rule_id
         ${where}
         ORDER BY
           CASE e.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,
           e.last_seen_utc DESC
         LIMIT ?`
      )
      .all(...params)
      .map((r) => ({
        id: String(r.id),
        rule_id: r.rule_id,
        rule: r.rule_name ?? r.rule_id,
        severity: r.severity,
        title: r.title,
        source: "Alert Engine",
        affected_target: r.target ?? "Site",
        first_seen: r.first_seen_utc,
        last_seen: r.last_seen_utc,
        status: r.status,
        owner: r.owner,
        detail: r.detail_json ? JSON.parse(r.detail_json) : null,
      }));
  }

  updateAlertEventStatus({ id, status, owner, controllerId }) {
    if (controllerId) {
      const res = this.db
        .prepare(
          `UPDATE alert_events
           SET status = ?, owner = COALESCE(?, owner)
           WHERE controller_id = ? AND id = ?`
        )
        .run(status, owner ?? null, controllerId, Number(id));
      return res.changes > 0;
    }
    const res = this.db
      .prepare(
        `UPDATE alert_events
         SET status = ?, owner = COALESCE(?, owner)
         WHERE id = ?`
      )
      .run(status, owner ?? null, Number(id));
    return res.changes > 0;
  }

  startFlowSyncRun(startedAt = new Date().toISOString(), controllerId = "ctrl-primary") {
    const res = this.db
      .prepare("INSERT INTO flow_sync_runs (controller_id, started_at_utc, status) VALUES (?, ?, 'running')")
      .run(controllerId, startedAt);
    return Number(res.lastInsertRowid);
  }

  finishFlowSyncRun(
    runId,
    {
      finishedAt = new Date().toISOString(),
      status,
      flowsInserted = 0,
      flowsPruned = 0,
      syslogInserted = 0,
      alertsTriggered = 0,
      errors = null,
    }
  ) {
    this.db
      .prepare(
        `UPDATE flow_sync_runs
         SET finished_at_utc = ?, status = ?, flows_inserted = ?, flows_pruned = ?,
             syslog_inserted = ?, alerts_triggered = ?, errors = ?
         WHERE run_id = ?`
      )
      .run(
        finishedAt,
        status,
        flowsInserted,
        flowsPruned,
        syslogInserted,
        alertsTriggered,
        errors ? JSON.stringify(errors) : null,
        runId
      );
  }

  queryTrafficFlows({
    from,
    to,
    siteId,
    action,
    clientMac,
    appId,
    categoryId,
    search,
    limit = 100,
    offset = 0,
    controllerId = "ctrl-primary",
  } = {}) {
    const clauses = ["controller_id = ?"];
    const params = [controllerId];
    if (from) {
      clauses.push("observed_at_utc >= ?");
      params.push(from);
    }
    if (to) {
      clauses.push("observed_at_utc <= ?");
      params.push(to);
    }
    if (siteId && siteId !== "all") {
      clauses.push("site_id = ?");
      params.push(siteId);
    }
    if (action) {
      clauses.push("action = ?");
      params.push(action);
    }
    if (clientMac) {
      clauses.push("client_mac = ?");
      params.push(clientMac.toLowerCase());
    }
    if (appId !== undefined && appId !== null && appId !== "") {
      clauses.push("app_id = ?");
      params.push(Number(appId));
    }
    if (categoryId !== undefined && categoryId !== null && categoryId !== "") {
      clauses.push("category_id = ?");
      params.push(Number(categoryId));
    }
    if (search) {
      const q = `%${search.trim()}%`;
      clauses.push(
        "(client_name LIKE ? OR client_ip LIKE ? OR dst_domain LIKE ? OR dst_ip LIKE ? OR app_name LIKE ? OR category_name LIKE ?)"
      );
      params.push(q, q, q, q, q, q);
    }

    const where = `WHERE ${clauses.join(" AND ")}`;
    const total = this.db
      .prepare(`SELECT COUNT(*) AS c FROM traffic_flows ${where}`)
      .get(...params).c;

    const rows = this.db
      .prepare(
        `SELECT * FROM traffic_flows ${where} ORDER BY observed_at_utc DESC LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return { total, rows };
  }

  queryFlowTopTalkers({ from, to, siteId, direction = "both", limit = 25, controllerId = "ctrl-primary" } = {}) {
    const params = [controllerId, from, to];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      siteClause = " AND site_id = ?";
      params.push(siteId);
    }
    const orderExpr =
      direction === "rx"
        ? "rx_bytes DESC"
        : direction === "tx"
          ? "tx_bytes DESC"
          : "total_bytes DESC";

    return this.db
      .prepare(
        `SELECT
           client_mac AS client_id,
           COALESCE(MAX(client_name), client_mac) AS hostname,
           MAX(client_ip) AS ip,
           client_mac AS mac,
           'flow' AS connection_type,
           MAX(wan_network) AS uplink_device,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           0 AS counter_resets,
           COUNT(*) AS samples
         FROM traffic_flows
         WHERE controller_id = ?
           AND observed_at_utc >= ? AND observed_at_utc <= ?
           AND client_mac IS NOT NULL${siteClause}
         GROUP BY client_mac
         ORDER BY ${orderExpr}
         LIMIT ?`
      )
      .all(...params, limit);
  }

  queryFlowApplications({ from, to, siteId, clientMac, controllerId = "ctrl-primary" } = {}) {
    const params = [controllerId, from, to];
    let filters = "controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?";
    if (siteId && siteId !== "all") {
      filters += " AND site_id = ?";
      params.push(siteId);
    }
    if (clientMac) {
      filters += " AND client_mac = ?";
      params.push(clientMac.toLowerCase());
    }

    const apps = this.db
      .prepare(
        `SELECT
           app_id,
           category_id,
           COALESCE(MAX(app_name), 'App #' || app_id) AS app_name,
           COALESCE(MAX(category_name), 'Uncategorized') AS category_name,
           GROUP_CONCAT(DISTINCT dst_domain) AS domains_csv,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           COUNT(DISTINCT client_mac) AS client_count,
           COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE ${filters} AND app_id IS NOT NULL
         GROUP BY category_id, app_id
         ORDER BY total_bytes DESC, flow_count DESC
         LIMIT 50`
      )
      .all(...params)
      .map((r) => ({
        app_id: r.app_id,
        category_id: r.category_id,
        app_name: r.app_name,
        category_name: r.category_name,
        sample_domains: r.domains_csv
          ? String(r.domains_csv)
              .split(",")
              .filter(Boolean)
              .slice(0, 5)
          : [],
        rx_bytes: r.rx_bytes,
        tx_bytes: r.tx_bytes,
        total_bytes: r.total_bytes,
        client_count: r.client_count,
        flow_count: r.flow_count,
      }));

    const categories = this.db
      .prepare(
        `SELECT
           category_id,
           COALESCE(MAX(category_name), 'Category #' || category_id) AS category_name,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE ${filters} AND category_id IS NOT NULL
         GROUP BY category_id
         ORDER BY total_bytes DESC, flow_count DESC
         LIMIT 50`
      )
      .all(...params);

    const websites = this.db
      .prepare(
        `SELECT
           dst_domain AS domain,
           MAX(app_name) AS app_name,
           MAX(category_name) AS category_name,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           COUNT(DISTINCT client_mac) AS client_count,
           COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE ${filters} AND dst_domain IS NOT NULL AND dst_domain != ''
         GROUP BY dst_domain
         ORDER BY total_bytes DESC, flow_count DESC
         LIMIT 50`
      )
      .all(...params);

    return { apps, categories, websites };
  }

  queryLatestFlowStats(siteId, controllerId = "ctrl-primary") {
    const row =
      siteId && siteId !== "all"
        ? this.db
            .prepare(
              "SELECT * FROM traffic_flow_stats_snapshots WHERE controller_id = ? AND site_id = ? ORDER BY observed_at_utc DESC LIMIT 1"
            )
            .get(controllerId, siteId)
        : this.db
            .prepare(
              "SELECT * FROM traffic_flow_stats_snapshots WHERE controller_id = ? ORDER BY observed_at_utc DESC LIMIT 1"
            )
            .get(controllerId);

    if (!row) return null;
    const raw = JSON.parse(row.stats_json);
    const { apps, cats } = this.getDpiLookupMaps(controllerId);
    return {
      observed_at_utc: row.observed_at_utc,
      period: row.period,
      top_apps: (raw.top_all_traffic_by_application ?? []).map((a) => ({
        application_id: a.application_id,
        app_name: resolveDpiAppName(apps, a.category_id, a.application_id),
        category_id: a.category_id,
        category_name: cats.get(a.category_id) ?? `Category #${a.category_id}`,
        bytes: a.bytes,
      })),
      top_clients: raw.top_all_count_by_client ?? [],
      top_destinations: raw.top_all_count_by_destination ?? [],
      top_blocked_clients: raw.top_blocked_count_by_client ?? [],
      top_blocked_policies: raw.top_blocked_count_by_policy ?? [],
      regions: raw.all_count_by_region ?? {},
      blocked_regions: raw.blocked_count_by_region ?? {},
    };
  }

  querySubsystemHealthLatest(siteId, controllerId = "ctrl-primary") {
    const hasSite = siteId && siteId !== "all";
    const siteFilter = hasSite ? " AND site_id = ?" : "";
    const params = hasSite ? [controllerId, siteId] : [controllerId];
    const latestTime = this.db
      .prepare(`SELECT MAX(time) AS t FROM subsystem_health_samples WHERE controller_id = ?${siteFilter}`)
      .get(...params)?.t;
    if (!latestTime) return [];
    const rowParams = hasSite ? [controllerId, latestTime, siteId] : [controllerId, latestTime];
    return this.db
      .prepare(
        `SELECT * FROM subsystem_health_samples WHERE controller_id = ? AND time = ?${siteFilter} ORDER BY subsystem ASC`
      )
      .all(...rowParams);
  }

  querySystemLog({ from, to, category, search, limit = 100, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["controller_id = ?"];
    const params = [controllerId];
    if (from) {
      clauses.push("occurred_at_utc >= ?");
      params.push(from);
    }
    if (to) {
      clauses.push("occurred_at_utc <= ?");
      params.push(to);
    }
    if (category) {
      clauses.push("category = ?");
      params.push(category);
    }
    if (search) {
      const q = `%${search.trim()}%`;
      clauses.push("(title LIKE ? OR message LIKE ? OR event_type LIKE ?)");
      params.push(q, q, q);
    }
    const where = `WHERE ${clauses.join(" AND ")}`;
    return this.db
      .prepare(
        `SELECT * FROM system_log_events ${where} ORDER BY occurred_at_utc DESC LIMIT ?`
      )
      .all(...params, limit);
  }

  queryFlowDiagnostics({
    retentionDays = 7,
    maxRows = 250000,
    rollupRetentionDays = 90,
    controllerId = "ctrl-primary",
  } = {}) {
    const totalFlows = this.db
      .prepare("SELECT COUNT(*) AS c FROM traffic_flows WHERE controller_id = ?")
      .get(controllerId).c;
    const blockedFlows = this.db
      .prepare("SELECT COUNT(*) AS c FROM traffic_flows WHERE controller_id = ? AND action = 'blocked'")
      .get(controllerId).c;
    const bounds = this.db
      .prepare(
        "SELECT MIN(observed_at_utc) AS oldest, MAX(observed_at_utc) AS newest FROM traffic_flows WHERE controller_id = ?"
      )
      .get(controllerId);
    const oldestFlowAt = bounds?.oldest ?? null;
    const newestFlowAt = bounds?.newest ?? null;

    let ingestRatePerHour = null;
    let effectiveRetentionHours = retentionDays * 24;
    if (oldestFlowAt && newestFlowAt && totalFlows > 0) {
      const since24h = new Date(Date.parse(newestFlowAt) - 24 * 3600_000).toISOString();
      const windowStartMs = Math.max(Date.parse(oldestFlowAt), Date.parse(since24h));
      const spanHours = Math.max(1, (Date.parse(newestFlowAt) - windowStartMs) / 3600_000);
      const countRecent = this.db
        .prepare("SELECT COUNT(*) AS c FROM traffic_flows WHERE controller_id = ? AND observed_at_utc >= ?")
        .get(controllerId, new Date(windowStartMs).toISOString()).c;
      ingestRatePerHour = Number((countRecent / spanHours).toFixed(1));
      if (ingestRatePerHour > 0) {
        effectiveRetentionHours = Number(
          Math.min(retentionDays * 24, maxRows / ingestRatePerHour).toFixed(1)
        );
      }
    }

    const runs = this.db
      .prepare("SELECT * FROM flow_sync_runs WHERE controller_id = ? ORDER BY run_id DESC LIMIT 25")
      .all(controllerId)
      .map((r) => ({ ...r, errors: r.errors ? JSON.parse(r.errors) : null }));
    const latestPruned = runs.find((r) => (r.flows_pruned ?? 0) > 0)?.flows_pruned ?? 0;
    const prunedBy =
      totalFlows >= Math.floor(maxRows * 0.98) ||
      (effectiveRetentionHours < retentionDays * 24 && latestPruned > 0)
        ? "row_cap"
        : latestPruned > 0
          ? "time"
          : "none";

    const rollupStats = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt, MIN(hour_utc) AS oldest FROM traffic_flow_rollups_hourly WHERE controller_id = ?"
      )
      .get(controllerId);
    const clientHourlyCount = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM client_traffic_hourly WHERE controller_id = ?")
      .get(controllerId).cnt;

    const refNowIso = newestFlowAt || new Date().toISOString();
    const covFromIso = new Date(Date.parse(refNowIso) - 24 * 3600_000).toISOString();
    const coverage24h = computeFlowCoverage(this.db, {
      from: covFromIso,
      to: refNowIso,
      siteId: "all",
      flowSiteId: null,
      controllerId,
    });

    const syslogCount = this.db
      .prepare("SELECT COUNT(*) AS c FROM system_log_events WHERE controller_id = ?")
      .get(controllerId).c;
    const openAlerts = this.db
      .prepare("SELECT COUNT(*) AS c FROM alert_events WHERE controller_id = ? AND status = 'open'")
      .get(controllerId).c;

    return {
      controller_id: controllerId,
      total_flows: totalFlows,
      blocked_flows: blockedFlows,
      flow_max_rows: maxRows,
      retention_days: retentionDays,
      oldest_flow_at: oldestFlowAt,
      newest_flow_at: newestFlowAt,
      ingest_rate_per_hour: ingestRatePerHour,
      effective_retention_hours: effectiveRetentionHours,
      pruned_by: prunedBy,
      flow_coverage_24h: coverage24h,
      hourly_rollup_rows: rollupStats?.cnt ?? 0,
      client_hourly_rows: clientHourlyCount ?? 0,
      oldest_rollup_at: rollupStats?.oldest ?? null,
      rollup_retention_days: rollupRetentionDays,
      syslog_count: syslogCount,
      open_alerts: openAlerts,
      sync_runs: runs,
    };
  }

  // ---- Phase 7: Packet Capture, Storage, Dashboard Rankings & Investigation ----

  resolveFlowSiteFilter(siteId, controllerId = "ctrl-primary") {
    if (!siteId || siteId === "all") return null;
    const direct = this.db
      .prepare("SELECT 1 FROM traffic_flows WHERE controller_id = ? AND site_id = ? LIMIT 1")
      .get(controllerId, siteId);
    if (direct) return siteId;
    const siteRow = this.db
      .prepare("SELECT internal_reference FROM sites WHERE controller_id = ? AND id = ? LIMIT 1")
      .get(controllerId, siteId);
    if (siteRow?.internal_reference) {
      const mapped = this.db
        .prepare("SELECT 1 FROM traffic_flows WHERE controller_id = ? AND site_id = ? LIMIT 1")
        .get(controllerId, siteRow.internal_reference);
      if (mapped) return siteRow.internal_reference;
    }
    return siteId;
  }

  queryDashboardTopApplications({
    from,
    to,
    siteId,
    sortBy = "total_bytes",
    limit = 10,
    controllerId = "ctrl-primary",
  } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND site_id = ?";
      params.push(flowSiteId);
    }

    const totRow = this.db
      .prepare(
        `SELECT SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
                COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?${siteClause}`
      )
      .get(...params);

    const totalObservedBytes = Number(totRow?.total_bytes ?? 0);
    const totalFlows = Number(totRow?.flow_count ?? 0);
    const orderCol =
      sortBy === "rx_bytes"
        ? "rx_bytes DESC"
        : sortBy === "tx_bytes"
          ? "tx_bytes DESC"
          : sortBy === "flow_count"
            ? "flow_count DESC"
            : "total_bytes DESC";

    const rows = this.db
      .prepare(
        `SELECT
           COALESCE(app_id, -1) AS app_id,
           COALESCE(MAX(app_name), CASE WHEN app_id IS NULL THEN 'Unknown / Unclassified' ELSE 'App #' || app_id END) AS app_name,
           COALESCE(category_id, -1) AS cat_key,
           MAX(category_id) AS category_id,
           COALESCE(MAX(category_name), 'Uncategorized') AS category_name,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           COUNT(DISTINCT client_mac) AS client_count,
           COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?${siteClause}
         GROUP BY COALESCE(category_id, -1), COALESCE(app_id, -1)
         ORDER BY ${orderCol}, flow_count DESC
         LIMIT ?`
      )
      .all(...params, limit);

    return {
      total_observed_bytes: totalObservedBytes,
      total_flows: totalFlows,
      items: rows.map((r, idx) => ({
        rank: idx + 1,
        app_id: r.app_id >= 0 ? r.app_id : null,
        app_name: r.app_name,
        category_id: r.category_id ?? null,
        category_name: r.category_name,
        rx_bytes: Number(r.rx_bytes ?? 0),
        tx_bytes: Number(r.tx_bytes ?? 0),
        total_bytes: Number(r.total_bytes ?? 0),
        client_count: Number(r.client_count ?? 0),
        flow_count: Number(r.flow_count ?? 0),
        share_pct:
          totalObservedBytes > 0
            ? Number(((Number(r.total_bytes ?? 0) / totalObservedBytes) * 100).toFixed(1))
            : 0,
      })),
    };
  }

  queryDashboardTopClients({
    from,
    to,
    siteId,
    sortBy = "total_bytes",
    limit = 10,
    controllerId = "ctrl-primary",
  } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND tf.site_id = ?";
      params.push(flowSiteId);
    }

    const totRow = this.db
      .prepare(
        `SELECT SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
                COUNT(*) AS flow_count
         FROM traffic_flows tf
         WHERE tf.controller_id = ? AND tf.observed_at_utc >= ? AND tf.observed_at_utc < ?${siteClause}`
      )
      .get(...params);

    const totalObservedBytes = Number(totRow?.total_bytes ?? 0);
    const orderCol =
      sortBy === "rx_bytes"
        ? "rx_bytes DESC"
        : sortBy === "tx_bytes"
          ? "tx_bytes DESC"
          : sortBy === "flow_count"
            ? "flow_count DESC"
            : "total_bytes DESC";

    const rows = this.db
      .prepare(
        `SELECT
           tf.client_mac AS client_id,
           COALESCE(MAX(ca.hostname), MAX(tf.client_name), MAX(tf.client_ip), tf.client_mac) AS hostname,
           COALESCE(MAX(tf.client_ip), NULL) AS ip,
           tf.client_mac AS mac,
           MAX(ca.vlan_id) AS vlan_id,
           MAX(ni.name) AS network_name,
           MAX(ap.name) AS ap_name,
           MAX(sw.name) AS switch_name,
           MAX(ca.is_wired) AS is_wired,
           MAX(tf.wan_network) AS wan_network,
           SUM(COALESCE(tf.rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tf.tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(tf.rx_bytes, 0) + COALESCE(tf.tx_bytes, 0)) AS total_bytes,
           COUNT(*) AS flow_count
         FROM traffic_flows tf
         LEFT JOIN client_association ca
           ON ca.controller_id = tf.controller_id AND ca.mac = tf.client_mac AND ca.site_id = tf.site_id
         LEFT JOIN device_inventory ap
           ON ap.controller_id = ca.controller_id AND ap.mac = ca.ap_mac
         LEFT JOIN device_inventory sw
           ON sw.controller_id = ca.controller_id AND sw.mac = ca.switch_mac
         LEFT JOIN network_inventory ni
           ON ni.controller_id = ca.controller_id AND ni.network_id = ca.network_id
         WHERE tf.controller_id = ? AND tf.observed_at_utc >= ? AND tf.observed_at_utc < ?
           AND tf.client_mac IS NOT NULL${siteClause}
         GROUP BY tf.client_mac
         ORDER BY ${orderCol}, flow_count DESC
         LIMIT ?`
      )
      .all(...params, limit);

    return {
      total_observed_bytes: totalObservedBytes,
      total_flows: Number(totRow?.flow_count ?? 0),
      items: rows.map((r, idx) => ({
        rank: idx + 1,
        client_id: r.client_id,
        hostname: r.hostname,
        ip: r.ip ?? null,
        mac: r.mac ?? null,
        vlan_id: r.vlan_id ?? null,
        network_name: r.network_name ?? null,
        associated_device: r.ap_name || r.switch_name || r.wan_network || null,
        is_wired: r.is_wired !== null && r.is_wired !== undefined ? Boolean(r.is_wired) : null,
        rx_bytes: Number(r.rx_bytes ?? 0),
        tx_bytes: Number(r.tx_bytes ?? 0),
        total_bytes: Number(r.total_bytes ?? 0),
        flow_count: Number(r.flow_count ?? 0),
        share_pct:
          totalObservedBytes > 0
            ? Number(((Number(r.total_bytes ?? 0) / totalObservedBytes) * 100).toFixed(1))
            : 0,
      })),
    };
  }

  resolveInvestigationBucket({ timestamp, from, to, interval = "30s" }) {
    if (from && to) {
      const f = new Date(from);
      const t = new Date(to);
      if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime()) || f >= t) {
        const err = new Error("Invalid 'from'/'to' bucket boundaries");
        err.statusCode = 400;
        throw err;
      }
      const sec = Math.round((t.getTime() - f.getTime()) / 1000);
      if (sec > 7 * 86400) {
        const err = new Error("Investigation bucket cannot exceed 7 days");
        err.statusCode = 400;
        throw err;
      }
      return {
        selectedTimestamp: timestamp || f.toISOString(),
        bucketStart: f.toISOString(),
        bucketEnd: t.toISOString(),
        intervalSec: sec,
      };
    }

    const ts = new Date(timestamp || "");
    if (!timestamp || Number.isNaN(ts.getTime())) {
      const err = new Error("Valid 'timestamp' or ('from' and 'to') is required");
      err.statusCode = 400;
      throw err;
    }
    const intervalSec = parseIntervalSeconds(interval) || 30;
    const clampedSec = Math.min(Math.max(15, intervalSec), 86400);
    const epochSec = Math.floor(ts.getTime() / 1000);
    const startSec = Math.floor(epochSec / clampedSec) * clampedSec;
    const bucketStart = new Date(startSec * 1000).toISOString();
    const bucketEnd = new Date((startSec + clampedSec) * 1000).toISOString();
    return {
      selectedTimestamp: ts.toISOString(),
      bucketStart,
      bucketEnd,
      intervalSec: clampedSec,
    };
  }

  queryWanBucketInvestigation({
    siteId,
    gatewayDeviceId,
    timestamp,
    from,
    to,
    interval = "30s",
    limit = 25,
    controllerId = "ctrl-primary",
  }) {
    const bucket = this.resolveInvestigationBucket({ timestamp, from, to, interval });
    const safeLimit = Math.min(Math.max(1, Number(limit || 25)), 100);

    const wanParams = [controllerId, bucket.bucketStart, bucket.bucketEnd];
    let wanFilter = "controller_id = ? AND time >= ? AND time < ?";
    if (siteId && siteId !== "all") {
      wanFilter += " AND site_id = ?";
      wanParams.push(siteId);
    }
    if (gatewayDeviceId) {
      wanFilter += " AND gateway_device_id = ?";
      wanParams.push(gatewayDeviceId);
    }
    const wanRow = this.db
      .prepare(
        `SELECT
           AVG(rx_bytes_per_second) AS avg_rx_bytes_ps,
           AVG(tx_bytes_per_second) AS avg_tx_bytes_ps,
           AVG(rx_bits_per_second) AS avg_rx_bits_ps,
           AVG(tx_bits_per_second) AS avg_tx_bits_ps,
           MAX(rx_bytes_per_second) AS max_rx_bytes_ps,
           MAX(tx_bytes_per_second) AS max_tx_bytes_ps,
           COUNT(*) AS sample_count
         FROM wan_metrics
         WHERE ${wanFilter}`
      )
      .get(...wanParams);

    const topApplications = this.queryDashboardTopApplications({
      from: bucket.bucketStart,
      to: bucket.bucketEnd,
      siteId,
      limit: Math.min(safeLimit, 15),
      controllerId,
    });

    const topClients = this.queryDashboardTopClients({
      from: bucket.bucketStart,
      to: bucket.bucketEnd,
      siteId,
      limit: Math.min(safeLimit, 15),
      controllerId,
    });

    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const flowParams = [controllerId, bucket.bucketStart, bucket.bucketEnd];
    let flowSiteClause = "";
    if (flowSiteId) {
      flowSiteClause = " AND site_id = ?";
      flowParams.push(flowSiteId);
    }
    const relatedFlows = this.db
      .prepare(
        `SELECT * FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?${flowSiteClause}
         ORDER BY (COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) DESC, observed_at_utc DESC
         LIMIT ?`
      )
      .all(...flowParams, safeLimit);

    const overlappingCaptures = this.queryOverlappingCaptures({
      from: bucket.bucketStart,
      to: bucket.bucketEnd,
      siteId,
      controllerId,
    });

    const flowCadenceSec = 60;
    const resolutionWarning =
      bucket.intervalSec < flowCadenceSec
        ? `WAN metrics are bucketed at ${bucket.intervalSec}s resolution while UniFi v2 traffic flows sync every ~${flowCadenceSec}s.`
        : null;

    return {
      selected_timestamp: bucket.selectedTimestamp,
      bucket_start: bucket.bucketStart,
      bucket_end: bucket.bucketEnd,
      interval_sec: bucket.intervalSec,
      resolution_disclosure: resolutionWarning,
      wan_metrics: {
        has_samples: Number(wanRow?.sample_count ?? 0) > 0,
        sample_count: Number(wanRow?.sample_count ?? 0),
        rx_bps: wanRow?.avg_rx_bytes_ps !== null && wanRow?.avg_rx_bytes_ps !== undefined ? Math.round(wanRow.avg_rx_bytes_ps) : null,
        tx_bps: wanRow?.avg_tx_bytes_ps !== null && wanRow?.avg_tx_bytes_ps !== undefined ? Math.round(wanRow.avg_tx_bytes_ps) : null,
        rx_bits_per_second: wanRow?.avg_rx_bits_ps !== null && wanRow?.avg_rx_bits_ps !== undefined ? Math.round(wanRow.avg_rx_bits_ps) : null,
        tx_bits_per_second: wanRow?.avg_tx_bits_ps !== null && wanRow?.avg_tx_bits_ps !== undefined ? Math.round(wanRow.avg_tx_bits_ps) : null,
        max_rx_bps: wanRow?.max_rx_bytes_ps !== null && wanRow?.max_rx_bytes_ps !== undefined ? Math.round(wanRow.max_rx_bytes_ps) : null,
        max_tx_bps: wanRow?.max_tx_bytes_ps !== null && wanRow?.max_tx_bytes_ps !== undefined ? Math.round(wanRow.max_tx_bytes_ps) : null,
      },
      top_applications: topApplications.items,
      top_clients: topClients.items,
      related_flows: relatedFlows,
      flows_summary: {
        available: topApplications.total_flows > 0,
        total_flows: topApplications.total_flows,
        total_observed_bytes: topApplications.total_observed_bytes,
      },
      packet_captures: {
        available: overlappingCaptures.length > 0,
        sessions: overlappingCaptures,
      },
    };
  }

  upsertCaptureSource(src) {
    const controllerId = src.controller_id || "ctrl-primary";
    this.db
      .prepare(
        `INSERT INTO packet_capture_sources
           (controller_id, source_id, name, source_type, host, status, capabilities_json, reason, last_probed_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(controller_id, source_id) DO UPDATE SET
           name = excluded.name,
           source_type = excluded.source_type,
           host = excluded.host,
           status = excluded.status,
           capabilities_json = excluded.capabilities_json,
           reason = excluded.reason,
           last_probed_utc = excluded.last_probed_utc`
      )
      .run(
        controllerId,
        src.source_id,
        src.name,
        src.source_type,
        src.host ?? null,
        src.status,
        JSON.stringify(src.capabilities ?? {}),
        src.reason ?? null,
        src.last_probed_utc
      );
  }

  markInterruptedCaptureSessions(nowIso, controllerId = null) {
    const whereCtrl = controllerId ? " AND controller_id = ?" : "";
    const rows = controllerId
      ? this.db
          .prepare(
            "SELECT session_id, controller_id FROM packet_capture_sessions WHERE status IN ('running', 'stopping') AND controller_id = ?"
          )
          .all(controllerId)
      : this.db
          .prepare(
            "SELECT session_id, controller_id FROM packet_capture_sessions WHERE status IN ('running', 'stopping')"
          )
          .all();
    if (rows.length > 0) {
      const params = controllerId ? [nowIso, nowIso, controllerId] : [nowIso, nowIso];
      this.db
        .prepare(
          `UPDATE packet_capture_sessions
           SET status = 'incomplete',
               stopped_at_utc = COALESCE(stopped_at_utc, ?),
               error_message = COALESCE(error_message, 'Interrupted by backend restart'),
               updated_at_utc = ?
           WHERE status IN ('running', 'stopping')${whereCtrl}`
        )
        .run(...params);
    }
    return rows;
  }

  insertCaptureSession(s) {
    const controllerId = s.controller_id || "ctrl-primary";
    this.db
      .prepare(
        `INSERT INTO packet_capture_sessions
           (controller_id, session_id, site_id, source_id, interface_name, capture_filter, snaplen,
            duration_limit_sec, max_packets, max_bytes, status, started_at_utc, stopped_at_utc,
            packets_captured, bytes_captured, dropped_packets, file_id, error_message,
            created_by, created_at_utc, updated_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        s.session_id,
        s.site_id,
        s.source_id,
        s.interface_name ?? null,
        s.capture_filter ?? null,
        s.snaplen ?? null,
        s.duration_limit_sec ?? null,
        s.max_packets ?? null,
        s.max_bytes ?? null,
        s.status,
        s.started_at_utc ?? null,
        s.stopped_at_utc ?? null,
        s.packets_captured ?? null,
        s.bytes_captured ?? null,
        s.dropped_packets ?? null,
        s.file_id ?? null,
        s.error_message ?? null,
        s.created_by,
        s.created_at_utc,
        s.updated_at_utc
      );
  }

  updateCaptureSession(sessionId, patch) {
    const allowed = [
      "status",
      "started_at_utc",
      "stopped_at_utc",
      "packets_captured",
      "bytes_captured",
      "dropped_packets",
      "file_id",
      "error_message",
      "updated_at_utc",
    ];
    const sets = [];
    const params = [];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) {
        sets.push(`${key} = ?`);
        params.push(patch[key] ?? null);
      }
    }
    if (sets.length === 0) return;
    params.push(sessionId);
    this.db
      .prepare(`UPDATE packet_capture_sessions SET ${sets.join(", ")} WHERE session_id = ?`)
      .run(...params);
  }

  findRunningSession(sourceId, interfaceName, controllerId = "ctrl-primary") {
    return this.db
      .prepare(
        "SELECT * FROM packet_capture_sessions WHERE controller_id = ? AND source_id = ? AND interface_name = ? AND status = 'running' LIMIT 1"
      )
      .get(controllerId, sourceId, interfaceName);
  }

  queryCaptureSession(sessionId, controllerId = null) {
    const where = controllerId ? "WHERE s.session_id = ? AND s.controller_id = ?" : "WHERE s.session_id = ?";
    const params = controllerId ? [sessionId, controllerId] : [sessionId];
    const row = this.db
      .prepare(
        `SELECT s.*, f.relative_name, f.format, f.size_bytes AS file_size_bytes,
                f.sha256, f.active_downloads, f.deleted_at_utc,
                pr.status AS parse_status, pr.errors AS parse_errors
         FROM packet_capture_sessions s
         LEFT JOIN packet_capture_files f ON f.file_id = s.file_id
         LEFT JOIN packet_processing_runs pr ON pr.run_id = (
           SELECT run_id FROM packet_processing_runs r WHERE r.session_id = s.session_id ORDER BY r.run_id DESC LIMIT 1
         )
         ${where}`
      )
      .get(...params);
    return row || null;
  }

  queryCaptureSessions({ siteId, limit = 50, controllerId = "ctrl-primary" } = {}) {
    const clauses = ["s.controller_id = ?"];
    const params = [controllerId];
    if (siteId && siteId !== "all") {
      clauses.push("s.site_id = ?");
      params.push(siteId);
    }
    const where = `WHERE ${clauses.join(" AND ")}`;
    return this.db
      .prepare(
        `SELECT s.*, f.format, f.size_bytes AS file_size_bytes, f.deleted_at_utc,
                pr.status AS parse_status
         FROM packet_capture_sessions s
         LEFT JOIN packet_capture_files f ON f.file_id = s.file_id
         LEFT JOIN packet_processing_runs pr ON pr.run_id = (
           SELECT run_id FROM packet_processing_runs r WHERE r.session_id = s.session_id ORDER BY r.run_id DESC LIMIT 1
         )
         ${where}
         ORDER BY s.created_at_utc DESC
         LIMIT ?`
      )
      .all(...params, limit);
  }

  queryOverlappingCaptures({ from, to, siteId, controllerId = "ctrl-primary" } = {}) {
    const params = [controllerId, to, from];
    let siteClause = "";
    if (siteId && siteId !== "all") {
      const mapped = this.resolveFlowSiteFilter(siteId, controllerId);
      siteClause = " AND (s.site_id = ? OR s.site_id = ?)";
      params.push(siteId, mapped);
    }
    return this.db
      .prepare(
        `SELECT s.session_id, s.source_id, s.interface_name, s.status, s.started_at_utc, s.stopped_at_utc,
                s.packets_captured, s.bytes_captured, f.format, f.size_bytes AS file_size_bytes
         FROM packet_capture_sessions s
         LEFT JOIN packet_capture_files f ON f.file_id = s.file_id
         WHERE s.controller_id = ?
           AND s.started_at_utc IS NOT NULL
           AND s.started_at_utc <= ?
           AND COALESCE(s.stopped_at_utc, s.updated_at_utc) >= ?
           ${siteClause}
         ORDER BY s.started_at_utc DESC
         LIMIT 20`
      )
      .all(...params);
  }

  insertCaptureFile(f) {
    this.db
      .prepare(
        `INSERT INTO packet_capture_files
           (controller_id, file_id, session_id, relative_name, format, size_bytes, sha256, created_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        f.controller_id || "ctrl-primary",
        f.file_id,
        f.session_id,
        f.relative_name,
        f.format,
        f.size_bytes,
        f.sha256 ?? null,
        f.created_at_utc
      );
  }

  updateCaptureFileSize(fileId, sizeBytes, sha256) {
    this.db
      .prepare("UPDATE packet_capture_files SET size_bytes = ?, sha256 = ? WHERE file_id = ?")
      .run(sizeBytes, sha256 ?? null, fileId);
  }

  queryCaptureFile(fileId, controllerId = null) {
    if (controllerId) {
      return (
        this.db
          .prepare("SELECT * FROM packet_capture_files WHERE file_id = ? AND controller_id = ?")
          .get(fileId, controllerId) || null
      );
    }
    return this.db.prepare("SELECT * FROM packet_capture_files WHERE file_id = ?").get(fileId) || null;
  }

  adjustFileActiveDownloads(fileId, delta) {
    this.db
      .prepare(
        "UPDATE packet_capture_files SET active_downloads = MAX(0, active_downloads + ?) WHERE file_id = ?"
      )
      .run(delta, fileId);
  }

  markCaptureFileDeleted(fileId, deletedAt) {
    this.db
      .prepare("UPDATE packet_capture_files SET deleted_at_utc = ? WHERE file_id = ?")
      .run(deletedAt, fileId);
  }

  deleteCaptureSession(sessionId, controllerId = null) {
    const suffix = controllerId ? " AND controller_id = ?" : "";
    const params = controllerId ? [sessionId, controllerId] : [sessionId];
    this.db.prepare(`DELETE FROM packet_metadata WHERE session_id = ?${suffix}`).run(...params);
    this.db.prepare(`DELETE FROM packet_capture_stats WHERE session_id = ?${suffix}`).run(...params);
    this.db.prepare(`DELETE FROM packet_processing_runs WHERE session_id = ?${suffix}`).run(...params);
    this.db.prepare(`DELETE FROM packet_capture_sessions WHERE session_id = ?${suffix}`).run(...params);
  }

  queryDeletableSessionsBefore(cutoffIso) {
    return this.db
      .prepare(
        `SELECT s.session_id, s.controller_id, f.active_downloads, f.size_bytes
         FROM packet_capture_sessions s
         LEFT JOIN packet_capture_files f ON f.file_id = s.file_id
         WHERE s.created_at_utc < ? AND s.status NOT IN ('running', 'stopping')`
      )
      .all(cutoffIso);
  }

  queryOldestDeletableSessions(limit = 50) {
    return this.db
      .prepare(
        `SELECT s.session_id, s.controller_id, f.active_downloads, COALESCE(f.size_bytes, 0) AS size_bytes
         FROM packet_capture_sessions s
         LEFT JOIN packet_capture_files f ON f.file_id = s.file_id
         WHERE s.status NOT IN ('running', 'stopping') AND f.deleted_at_utc IS NULL
         ORDER BY s.created_at_utc ASC
         LIMIT ?`
      )
      .all(limit);
  }

  queryTotalCaptureFileBytes() {
    return Number(
      this.db
        .prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM packet_capture_files WHERE deleted_at_utc IS NULL")
        .get().total
    );
  }

  insertCaptureStat({
    sessionId,
    recordedAt,
    packetsCaptured,
    bytesCaptured,
    droppedPackets,
    parseStatus,
    controllerId = "ctrl-primary",
  }) {
    this.db
      .prepare(
        `INSERT INTO packet_capture_stats
           (controller_id, session_id, recorded_at_utc, packets_captured, bytes_captured, dropped_packets, parse_status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        sessionId,
        recordedAt,
        packetsCaptured ?? null,
        bytesCaptured ?? null,
        droppedPackets ?? null,
        parseStatus ?? null
      );
  }

  queryCaptureStats(sessionId) {
    const latest = this.db
      .prepare("SELECT * FROM packet_capture_stats WHERE session_id = ? ORDER BY stat_id DESC LIMIT 1")
      .get(sessionId);
    const runs = this.db
      .prepare("SELECT * FROM packet_processing_runs WHERE session_id = ? ORDER BY run_id DESC LIMIT 10")
      .all(sessionId);
    return { latest: latest || null, processing_runs: runs };
  }

  startPacketProcessingRun(sessionId, startedAt, controllerId = "ctrl-primary") {
    const info = this.db
      .prepare(
        "INSERT INTO packet_processing_runs (controller_id, session_id, started_at_utc, status) VALUES (?, ?, ?, 'running')"
      )
      .run(controllerId, sessionId, startedAt);
    return Number(info.lastInsertRowid);
  }

  finishPacketProcessingRun(runId, { finishedAt, status, packetsIndexed = 0, errors = null }) {
    this.db
      .prepare(
        "UPDATE packet_processing_runs SET finished_at_utc = ?, status = ?, packets_indexed = ?, errors = ? WHERE run_id = ?"
      )
      .run(finishedAt, status, packetsIndexed, errors, runId);
  }

  replaceSessionPackets(sessionId, packets, controllerId = "ctrl-primary") {
    this.db.prepare("DELETE FROM packet_metadata WHERE session_id = ?").run(sessionId);
    const stmt = this.db.prepare(
      `INSERT INTO packet_metadata
         (controller_id, packet_id, session_id, frame_no, timestamp_utc, src_ip, dst_ip, src_port, dst_port,
          protocol, length_bytes, orig_length_bytes, truncated, vlan_id, info, layers_json,
          byte_offset, captured_len)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of packets) {
      stmt.run(
        controllerId,
        `${sessionId}-f${p.frame_no}`,
        sessionId,
        p.frame_no,
        p.timestamp_utc,
        p.src_ip ?? null,
        p.dst_ip ?? null,
        p.src_port ?? null,
        p.dst_port ?? null,
        p.protocol,
        p.length_bytes,
        p.orig_length_bytes ?? null,
        p.truncated ? 1 : 0,
        p.vlan_id ?? null,
        p.info,
        JSON.stringify(p.layers ?? []),
        p.byte_offset,
        p.captured_len
      );
    }
    return packets.length;
  }

  querySessionPackets(
    sessionId,
    { protocol, srcIp, dstIp, port, search, sortBy = "frame_no", sortDir = "asc", limit = 100, offset = 0, controllerId } = {}
  ) {
    const clauses = ["session_id = ?"];
    const params = [sessionId];
    if (controllerId) {
      clauses.push("controller_id = ?");
      params.push(controllerId);
    }

    if (protocol) {
      clauses.push("UPPER(protocol) = UPPER(?)");
      params.push(protocol.trim());
    }
    if (srcIp) {
      clauses.push("src_ip LIKE ?");
      params.push(`${srcIp.trim()}%`);
    }
    if (dstIp) {
      clauses.push("dst_ip LIKE ?");
      params.push(`${dstIp.trim()}%`);
    }
    if (port !== undefined && port !== null && port !== "") {
      const p = Number(port);
      clauses.push("(src_port = ? OR dst_port = ?)");
      params.push(p, p);
    }
    if (search) {
      const q = `%${search.trim()}%`;
      clauses.push("(src_ip LIKE ? OR dst_ip LIKE ? OR protocol LIKE ? OR info LIKE ?)");
      params.push(q, q, q, q);
    }

    const where = clauses.join(" AND ");
    const total = this.db
      .prepare(`SELECT COUNT(*) AS c FROM packet_metadata WHERE ${where}`)
      .get(...params).c;

    const validCols = new Set(["frame_no", "timestamp_utc", "protocol", "length_bytes", "src_ip", "dst_ip"]);
    const col = validCols.has(sortBy) ? sortBy : "frame_no";
    const dir = String(sortDir).toLowerCase() === "desc" ? "DESC" : "ASC";

    const rows = this.db
      .prepare(
        `SELECT packet_id AS id, session_id, frame_no, timestamp_utc AS timestamp,
                src_ip AS src, dst_ip AS dst, src_port, dst_port, protocol,
                length_bytes AS length, orig_length_bytes, truncated, vlan_id, info
         FROM packet_metadata
         WHERE ${where}
         ORDER BY ${col} ${dir}
         LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return {
      total,
      rows: rows.map((r) => ({ ...r, truncated: Boolean(r.truncated) })),
    };
  }

  queryPacketDetail(sessionId, packetId, controllerId = null) {
    const row = controllerId
      ? this.db
          .prepare("SELECT * FROM packet_metadata WHERE controller_id = ? AND session_id = ? AND packet_id = ?")
          .get(controllerId, sessionId, packetId)
      : this.db
          .prepare("SELECT * FROM packet_metadata WHERE session_id = ? AND packet_id = ?")
          .get(sessionId, packetId);
    if (!row) return null;
    return {
      ...row,
      truncated: Boolean(row.truncated),
      layers: JSON.parse(row.layers_json),
    };
  }

  logPacketAudit({ sessionId = null, action, actor, detail = null, createdAt, controllerId = "ctrl-primary" }) {
    this.db
      .prepare(
        "INSERT INTO packet_audit_events (controller_id, session_id, action, actor, detail, created_at_utc) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(controllerId, sessionId, action, actor, detail, createdAt);
  }

  queryPacketAuditEvents({ sessionId, limit = 100, controllerId } = {}) {
    if (sessionId && controllerId) {
      return this.db
        .prepare("SELECT * FROM packet_audit_events WHERE controller_id = ? AND session_id = ? ORDER BY audit_id DESC LIMIT ?")
        .all(controllerId, sessionId, limit);
    }
    if (sessionId) {
      return this.db
        .prepare("SELECT * FROM packet_audit_events WHERE session_id = ? ORDER BY audit_id DESC LIMIT ?")
        .all(sessionId, limit);
    }
    if (controllerId) {
      return this.db
        .prepare("SELECT * FROM packet_audit_events WHERE controller_id = ? ORDER BY audit_id DESC LIMIT ?")
        .all(controllerId, limit);
    }
    return this.db
      .prepare("SELECT * FROM packet_audit_events ORDER BY audit_id DESC LIMIT ?")
      .all(limit);
  }

  // ---- Phase 8: Security Posture, Conversations, Protocols, DNS/TLS, Reports & Governance ----

  startSecuritySyncRun(startedAt, controllerId = "ctrl-primary") {
    const info = this.db
      .prepare("INSERT INTO security_sync_runs (controller_id, started_at_utc, status) VALUES (?, ?, 'running')")
      .run(controllerId, startedAt);
    return Number(info.lastInsertRowid);
  }

  finishSecuritySyncRun(runId, { finishedAt, status, policiesUpserted = 0, errors = null }) {
    this.db
      .prepare(
        "UPDATE security_sync_runs SET finished_at_utc = ?, status = ?, policies_upserted = ?, errors = ? WHERE run_id = ?"
      )
      .run(finishedAt, status, policiesUpserted, errors ? JSON.stringify(errors) : null, runId);
  }

  upsertFirewallPolicies(policies, controllerId = "ctrl-primary") {
    const stmt = this.db.prepare(`
      INSERT INTO firewall_policies
        (controller_id, policy_id, site_id, name, action, enabled, predefined, rule_index, ip_version,
         protocol, connection_state_type, logging, src_zone_id, src_target, dst_zone_id,
         dst_target, schedule_mode, raw_json, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(controller_id, policy_id) DO UPDATE SET
        site_id = excluded.site_id,
        name = excluded.name,
        action = excluded.action,
        enabled = excluded.enabled,
        predefined = excluded.predefined,
        rule_index = excluded.rule_index,
        ip_version = excluded.ip_version,
        protocol = excluded.protocol,
        connection_state_type = excluded.connection_state_type,
        logging = excluded.logging,
        src_zone_id = excluded.src_zone_id,
        src_target = excluded.src_target,
        dst_zone_id = excluded.dst_zone_id,
        dst_target = excluded.dst_target,
        schedule_mode = excluded.schedule_mode,
        raw_json = excluded.raw_json,
        updated_at_utc = excluded.updated_at_utc
    `);
    for (const p of policies) {
      stmt.run(
        p.controller_id || controllerId,
        p.policy_id,
        p.site_id,
        p.name,
        p.action,
        p.enabled,
        p.predefined,
        p.rule_index,
        p.ip_version,
        p.protocol,
        p.connection_state_type,
        p.logging,
        p.src_zone_id,
        p.src_target,
        p.dst_zone_id,
        p.dst_target,
        p.schedule_mode,
        p.raw_json ?? null,
        p.updated_at_utc
      );
    }
    return policies.length;
  }

  querySecurityPosture({ from, to, siteId, actionFilter, search, limit = 200, controllerId = "ctrl-primary" } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const flowParams = [controllerId, from, to];
    let flowSiteClause = "";
    if (flowSiteId) {
      flowSiteClause = " AND site_id = ?";
      flowParams.push(flowSiteId);
    }

    const polClauses = ["controller_id = ?"];
    const polParams = [controllerId];
    if (flowSiteId) {
      polClauses.push("site_id = ?");
      polParams.push(flowSiteId);
    }
    if (actionFilter) {
      polClauses.push("UPPER(action) = UPPER(?)");
      polParams.push(actionFilter.trim());
    }
    if (search) {
      const q = `%${search.trim()}%`;
      polClauses.push("(name LIKE ? OR protocol LIKE ? OR src_target LIKE ? OR dst_target LIKE ?)");
      polParams.push(q, q, q, q);
    }
    const polWhere = `WHERE ${polClauses.join(" AND ")}`;

    const policies = this.db
      .prepare(
        `SELECT policy_id, site_id, name, action, enabled, predefined, rule_index, ip_version,
                protocol, connection_state_type, logging, src_zone_id, src_target,
                dst_zone_id, dst_target, schedule_mode, updated_at_utc
         FROM firewall_policies
         ${polWhere}
         ORDER BY predefined ASC, rule_index ASC
         LIMIT ?`
      )
      .all(...polParams, limit);

    const policyCounts = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_policies,
           SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled_policies,
           SUM(CASE WHEN predefined = 0 THEN 1 ELSE 0 END) AS custom_policies,
           SUM(CASE WHEN UPPER(action) IN ('BLOCK', 'REJECT', 'DROP') THEN 1 ELSE 0 END) AS block_policies,
           SUM(CASE WHEN logging = 1 THEN 1 ELSE 0 END) AS logging_enabled
         FROM firewall_policies
         WHERE controller_id = ?`
      )
      .get(controllerId);

    const blockedSummary = this.db
      .prepare(
        `SELECT COUNT(*) AS blocked_flows,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS blocked_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND action = 'blocked'${flowSiteClause}`
      )
      .get(...flowParams);

    const blockedByPolicy = this.db
      .prepare(
        `SELECT COALESCE(policy_name, 'Implicit / Unspecified Policy') AS policy_name,
                COUNT(*) AS flow_count,
                COUNT(DISTINCT client_mac) AS client_count,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND action = 'blocked'${flowSiteClause}
         GROUP BY COALESCE(policy_name, 'Implicit / Unspecified Policy')
         ORDER BY flow_count DESC
         LIMIT 25`
      )
      .all(...flowParams);

    const blockedDestinations = this.db
      .prepare(
        `SELECT COALESCE(dst_domain, dst_ip, 'Unknown') AS destination,
                MAX(dst_ip) AS dst_ip,
                MAX(dst_port) AS dst_port,
                MAX(dst_region) AS dst_region,
                MAX(policy_name) AS policy_name,
                COUNT(*) AS flow_count,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND action = 'blocked'${flowSiteClause}
         GROUP BY COALESCE(dst_domain, dst_ip, 'Unknown')
         ORDER BY flow_count DESC
         LIMIT 25`
      )
      .all(...flowParams);

    const blockedClients = this.db
      .prepare(
        `SELECT client_mac,
                COALESCE(MAX(client_name), MAX(client_ip), client_mac) AS client_name,
                MAX(client_ip) AS client_ip,
                COUNT(*) AS flow_count,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND action = 'blocked' AND client_mac IS NOT NULL${flowSiteClause}
         GROUP BY client_mac
         ORDER BY flow_count DESC
         LIMIT 25`
      )
      .all(...flowParams);

    const securityEvents = this.db
      .prepare(
        `SELECT * FROM system_log_events
         WHERE controller_id = ? AND occurred_at_utc >= ? AND occurred_at_utc <= ?
           AND (category IN ('SECURITY', 'INTERNET', 'ADMIN_ACTIVITY') OR severity IN ('critical', 'high', 'medium'))
         ORDER BY occurred_at_utc DESC
         LIMIT 100`
      )
      .all(controllerId, from, to);

    const openAlerts = Number(
      this.db
        .prepare("SELECT COUNT(*) AS c FROM alert_events WHERE controller_id = ? AND status = 'open'")
        .get(controllerId).c
    );

    const lastSync = this.db
      .prepare("SELECT * FROM security_sync_runs WHERE controller_id = ? ORDER BY run_id DESC LIMIT 1")
      .get(controllerId);

    return {
      summary: {
        total_policies: Number(policyCounts?.total_policies ?? 0),
        enabled_policies: Number(policyCounts?.enabled_policies ?? 0),
        custom_policies: Number(policyCounts?.custom_policies ?? 0),
        block_policies: Number(policyCounts?.block_policies ?? 0),
        logging_enabled: Number(policyCounts?.logging_enabled ?? 0),
        blocked_flows: Number(blockedSummary?.blocked_flows ?? 0),
        blocked_bytes: Number(blockedSummary?.blocked_bytes ?? 0),
        security_events: securityEvents.length,
        open_alerts: openAlerts,
      },
      last_sync: lastSync || null,
      policies,
      blocked_by_policy: blockedByPolicy,
      blocked_destinations: blockedDestinations,
      blocked_clients: blockedClients,
      security_events: securityEvents,
    };
  }

  queryProtocolBreakdown({ from, to, siteId, limit = 50, controllerId = "ctrl-primary" } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND site_id = ?";
      params.push(flowSiteId);
    }

    const totRow = this.db
      .prepare(
        `SELECT SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
                COUNT(*) AS flow_count
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteClause}`
      )
      .get(...params);

    const totalBytes = Number(totRow?.total_bytes ?? 0);
    const rows = this.db
      .prepare(
        `SELECT
           UPPER(COALESCE(protocol, 'UNKNOWN')) AS protocol,
           COALESCE(service, 'Unclassified') AS service,
           dst_port,
           COUNT(*) AS flow_count,
           SUM(CASE WHEN action = 'blocked' THEN 1 ELSE 0 END) AS blocked_count,
           COUNT(DISTINCT client_mac) AS client_count,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteClause}
         GROUP BY UPPER(COALESCE(protocol, 'UNKNOWN')), COALESCE(service, 'Unclassified'), dst_port
         ORDER BY total_bytes DESC, flow_count DESC
         LIMIT ?`
      )
      .all(...params, limit);

    const transports = this.db
      .prepare(
        `SELECT UPPER(COALESCE(protocol, 'UNKNOWN')) AS protocol,
                COUNT(*) AS flow_count,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flows
         WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteClause}
         GROUP BY UPPER(COALESCE(protocol, 'UNKNOWN'))
         ORDER BY total_bytes DESC, flow_count DESC`
      )
      .all(...params);

    return {
      total_observed_bytes: totalBytes,
      total_flows: Number(totRow?.flow_count ?? 0),
      transports: transports.map((t) => ({
        ...t,
        share_pct:
          totalBytes > 0 ? Number(((Number(t.total_bytes ?? 0) / totalBytes) * 100).toFixed(1)) : 0,
      })),
      items: rows.map((r) => ({
        ...r,
        share_pct:
          totalBytes > 0 ? Number(((Number(r.total_bytes ?? 0) / totalBytes) * 100).toFixed(1)) : 0,
      })),
    };
  }

  queryDnsTlsMetadata({ from, to, siteId, search, limit = 100, controllerId = "ctrl-primary" } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const flowParams = [controllerId, from, to];
    let flowFilters =
      "controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND (dst_domain IS NOT NULL OR dst_port IN (53, 443, 853))";
    if (flowSiteId) {
      flowFilters += " AND site_id = ?";
      flowParams.push(flowSiteId);
    }
    if (search) {
      const q = `%${search.trim()}%`;
      flowFilters += " AND (dst_domain LIKE ? OR dst_ip LIKE ? OR client_name LIKE ? OR app_name LIKE ?)";
      flowParams.push(q, q, q, q);
    }

    const domains = this.db
      .prepare(
        `SELECT
           COALESCE(dst_domain, dst_ip || ':' || COALESCE(dst_port, 0)) AS domain_or_host,
           MAX(service) AS service,
           MAX(protocol) AS protocol,
           MAX(dst_port) AS dst_port,
           MAX(app_name) AS app_name,
           MAX(category_name) AS category_name,
           MAX(action) AS action,
           COUNT(*) AS flow_count,
           COUNT(DISTINCT client_mac) AS client_count,
           SUM(COALESCE(rx_bytes, 0)) AS rx_bytes,
           SUM(COALESCE(tx_bytes, 0)) AS tx_bytes,
           SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes,
           MAX(observed_at_utc) AS last_seen_utc
         FROM traffic_flows
         WHERE ${flowFilters}
         GROUP BY COALESCE(dst_domain, dst_ip || ':' || COALESCE(dst_port, 0))
         ORDER BY total_bytes DESC, flow_count DESC
         LIMIT ?`
      )
      .all(...flowParams, limit);

    const pktFilters = ["controller_id = ?", "(UPPER(protocol) IN ('DNS', 'MDNS') OR UPPER(protocol) LIKE 'TLS%')"];
    const pktParams = [controllerId];
    if (search) {
      const q = `%${search.trim()}%`;
      pktFilters.push("(info LIKE ? OR src_ip LIKE ? OR dst_ip LIKE ?)");
      pktParams.push(q, q, q);
    }
    const packetRecords = this.db
      .prepare(
        `SELECT packet_id AS id, session_id, frame_no, timestamp_utc, src_ip, dst_ip,
                src_port, dst_port, protocol, length_bytes, info
         FROM packet_metadata
         WHERE ${pktFilters.join(" AND ")}
         ORDER BY timestamp_utc DESC
         LIMIT ?`
      )
      .all(...pktParams, limit);

    return {
      flow_domains: domains,
      packet_dns_tls: packetRecords,
      visibility_limits: [
        "UniFi v2 traffic flows expose destination domain/SNI hints only when classified by gateway DPI; DoH/DoT or direct-IP connections without SNI show IP/port only.",
        "TLS 1.3 encrypts server certificates and application payloads. Only unencrypted ClientHello SNI and record version are decoded when a PCAP session covers that window.",
        "DNS query/response records in the Packet Metadata table originate strictly from imported or SSH-captured PCAP/PCAPNG sessions.",
      ],
    };
  }

  queryConversations({ from, to, siteId, limit = 100, controllerId = "ctrl-primary" } = {}) {
    const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
    const params = [controllerId, from, to];
    let siteClause = "";
    if (flowSiteId) {
      siteClause = " AND tf.site_id = ?";
      params.push(flowSiteId);
    }

    const rows = this.db
      .prepare(
        `SELECT
           tf.flow_id AS id,
           tf.site_id,
           tf.client_ip AS src_ip,
           tf.client_name,
           tf.client_mac,
           tf.dst_ip,
           tf.dst_port,
           tf.protocol,
           tf.service,
           tf.app_name,
           tf.dst_domain,
           tf.packets_rx,
           tf.packets_tx,
           tf.rx_bytes,
           tf.tx_bytes,
           tf.observed_at_utc,
           tf.duration_ms,
           tf.action,
           tf.wan_network,
           ca.vlan_id,
           EXISTS(
             SELECT 1 FROM packet_capture_sessions pcs
             WHERE pcs.controller_id = tf.controller_id
               AND pcs.started_at_utc IS NOT NULL
               AND pcs.started_at_utc <= tf.observed_at_utc
               AND COALESCE(pcs.stopped_at_utc, pcs.updated_at_utc) >= tf.observed_at_utc
           ) AS has_pcap
         FROM traffic_flows tf
         LEFT JOIN client_association ca
           ON ca.controller_id = tf.controller_id AND ca.mac = tf.client_mac AND ca.site_id = tf.site_id
         WHERE tf.controller_id = ? AND tf.observed_at_utc >= ? AND tf.observed_at_utc <= ?${siteClause}
         ORDER BY (COALESCE(tf.rx_bytes, 0) + COALESCE(tf.tx_bytes, 0)) DESC, tf.observed_at_utc DESC
         LIMIT ?`
      )
      .all(...params, limit);

    return rows.map((r) => ({
      id: r.id,
      site_id: r.site_id,
      src_ip: r.src_ip || r.client_name || r.client_mac || "unknown",
      src_port: 0,
      dst_ip: r.dst_ip || "unknown",
      dst_port: r.dst_port ?? 0,
      transport: (["TCP", "UDP", "ICMP"].includes(String(r.protocol || "").toUpperCase())
        ? String(r.protocol).toUpperCase()
        : "TCP"),
      app_protocol: r.app_name || r.service || r.protocol || "Unknown",
      evidence_source: "unifi_flow",
      domain_hint: r.dst_domain ?? null,
      packets_in: Number(r.packets_rx ?? 0),
      packets_out: Number(r.packets_tx ?? 0),
      bytes_in: Number(r.rx_bytes ?? 0),
      bytes_out: Number(r.tx_bytes ?? 0),
      start_time: r.observed_at_utc,
      last_seen: r.observed_at_utc,
      duration_seconds: r.duration_ms !== null ? Math.round(Number(r.duration_ms) / 1000) : 0,
      tcp_state: r.action ? String(r.action).toUpperCase() : "OBSERVED",
      vlan_id: r.vlan_id ?? 0,
      sensor_id: r.wan_network || "udm-v2-flows",
      client_id: r.client_mac ?? null,
      pcap_available: Boolean(r.has_pcap),
    }));
  }

  queryReportDataset({ type, from, to, siteId, limit = 500, controllerId = "ctrl-primary" } = {}) {
    if (type === "device_inventory") {
      const devices = this.queryInventoryDevices({ siteId: "all", controllerId });
      return {
        columns: [
          { key: "name", label: "Device Name" },
          { key: "model", label: "Model" },
          { key: "role", label: "Role" },
          { key: "ip_address", label: "IP Address" },
          { key: "mac", label: "MAC" },
          { key: "firmware", label: "Firmware" },
          { key: "is_online", label: "Online (1/0)" },
          { key: "last_seen_utc", label: "Last Seen (UTC)" },
        ],
        rows: devices.slice(0, limit),
      };
    }

    if (type === "top_traffic") {
      const apps = this.queryDashboardTopApplications({ from, to, siteId, limit: Math.min(limit, 100), controllerId });
      return {
        columns: [
          { key: "rank", label: "Rank" },
          { key: "app_name", label: "Application" },
          { key: "category_name", label: "Category" },
          { key: "rx_bytes", label: "Download Bytes" },
          { key: "tx_bytes", label: "Upload Bytes" },
          { key: "total_bytes", label: "Total Bytes" },
          { key: "share_pct", label: "Share %" },
          { key: "client_count", label: "Clients" },
          { key: "flow_count", label: "Flows" },
        ],
        rows: apps.items,
      };
    }

    if (type === "top_clients") {
      const clients = this.queryDashboardTopClients({ from, to, siteId, limit: Math.min(limit, 100), controllerId });
      return {
        columns: [
          { key: "rank", label: "Rank" },
          { key: "hostname", label: "Client" },
          { key: "ip", label: "IP Address" },
          { key: "associated_device", label: "AP / Switch" },
          { key: "vlan_id", label: "VLAN ID" },
          { key: "rx_bytes", label: "Download Bytes" },
          { key: "tx_bytes", label: "Upload Bytes" },
          { key: "total_bytes", label: "Total Bytes" },
          { key: "share_pct", label: "Share %" },
        ],
        rows: clients.items,
      };
    }

    if (type === "security_blocked") {
      const flowSiteId = this.resolveFlowSiteFilter(siteId, controllerId);
      const params = [controllerId, from, to];
      const siteClause = flowSiteId ? " AND site_id = ?" : "";
      if (flowSiteId) params.push(flowSiteId);
      const rows = this.db
        .prepare(
          `SELECT observed_at_utc, client_name, client_ip, dst_domain, dst_ip, dst_port,
                  protocol, app_name, policy_name, dst_region, rx_bytes, tx_bytes
           FROM traffic_flows
           WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ? AND action = 'blocked'${siteClause}
           ORDER BY observed_at_utc DESC
           LIMIT ?`
        )
        .all(...params, limit);
      return {
        columns: [
          { key: "observed_at_utc", label: "Observed (UTC)" },
          { key: "client_name", label: "Client" },
          { key: "client_ip", label: "Client IP" },
          { key: "dst_domain", label: "Destination Domain" },
          { key: "dst_ip", label: "Destination IP" },
          { key: "dst_port", label: "Port" },
          { key: "protocol", label: "Protocol" },
          { key: "app_name", label: "Application" },
          { key: "policy_name", label: "Policy" },
          { key: "dst_region", label: "Region" },
          { key: "rx_bytes", label: "RX Bytes" },
          { key: "tx_bytes", label: "TX Bytes" },
        ],
        rows,
      };
    }

    if (type === "firewall_policies") {
      const posture = this.querySecurityPosture({ from, to, siteId, limit, controllerId });
      return {
        columns: [
          { key: "rule_index", label: "Index" },
          { key: "name", label: "Policy Name" },
          { key: "action", label: "Action" },
          { key: "enabled", label: "Enabled (1/0)" },
          { key: "predefined", label: "Predefined (1/0)" },
          { key: "protocol", label: "Protocol" },
          { key: "ip_version", label: "IP Version" },
          { key: "logging", label: "Logging (1/0)" },
          { key: "schedule_mode", label: "Schedule" },
        ],
        rows: posture.policies,
      };
    }

    // Default: wan_summary
    const wanRows = this.queryWanHistory({ from, to, siteId, bucketSeconds: 300, controllerId });
    return {
      columns: [
        { key: "timestamp", label: "Timestamp (UTC)" },
        { key: "rx_bps", label: "Download (Bytes/s)" },
        { key: "tx_bps", label: "Upload (Bytes/s)" },
        { key: "max_rx_bps", label: "Peak RX (Bytes/s)" },
        { key: "max_tx_bps", label: "Peak TX (Bytes/s)" },
        { key: "sample_count", label: "Samples" },
      ],
      rows: wanRows,
    };
  }

  queryAdminOverview({ collector, inventorySync, flowSync, packetCapture, controllerId } = {}) {
    const tables = [
      "sites",
      "devices",
      "wan_metrics",
      "device_metrics",
      "traffic_flows",
      "system_log_events",
      "device_inventory",
      "switch_port_state",
      "firewall_policies",
      "alert_events",
      "packet_capture_sessions",
      "packet_metadata",
      "packet_audit_events",
    ];
    const tableCounts = {};
    for (const t of tables) {
      if (controllerId) {
        tableCounts[t] = Number(
          this.db.prepare(`SELECT COUNT(*) AS c FROM ${t} WHERE controller_id = ?`).get(controllerId).c
        );
      } else {
        tableCounts[t] = Number(this.db.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c);
      }
    }

    let dbSizeBytes = null;
    if (this.dbPath && this.dbPath !== ":memory:" && fs.existsSync(this.dbPath)) {
      dbSizeBytes = fs.statSync(this.dbPath).size;
    }

    const captureBytes = this.queryTotalCaptureFileBytes();
    const auditEvents = this.queryPacketAuditEvents({ limit: 50, controllerId });
    const managedDevices = this.registry.listDevices({ includeDisabled: true });

    return {
      controller_id: controllerId || null,
      db_size_bytes: dbSizeBytes,
      capture_storage_bytes: captureBytes,
      managed_devices_count: managedDevices.length,
      managed_devices_enabled: managedDevices.filter((d) => d.enabled).length,
      table_counts: tableCounts,
      collectors: [
        {
          id: "collector_wan",
          name: "WAN Throughput Collector (Phase 3)",
          interval_sec: collector?.intervals?.wanSec ?? 15,
          running: Boolean(collector?.running),
        },
        {
          id: "collector_metrics",
          name: "Device & Client Metrics Collector (Phase 3)",
          interval_sec: collector?.intervals?.metricsSec ?? 30,
          running: Boolean(collector?.running),
        },
        {
          id: "inventory_sync",
          name: "Local Controller Inventory & LLDP Sync (Phase 5)",
          interval_sec: inventorySync?.intervalSec ?? 300,
          running: Boolean(inventorySync?.running),
        },
        {
          id: "flow_sync",
          name: "v2 Traffic Flows, Syslog, Policies & Alerts (Phases 6 & 8)",
          interval_sec: flowSync?.intervalSec ?? 60,
          running: Boolean(flowSync?.running),
        },
      ],
      retention_policies: {
        traffic_flows_days: flowSync?.retentionDays ?? 7,
        traffic_flows_max_rows: flowSync?.maxRows ?? 250000,
        packet_captures_days: packetCapture?.retentionDays ?? 14,
        packet_captures_max_bytes: packetCapture?.maxTotalBytes ?? 500 * 1024 * 1024,
        packet_captures_max_file_bytes: packetCapture?.maxFileBytes ?? 50 * 1024 * 1024,
      },
      audit_events: auditEvents,
    };
  }
}
