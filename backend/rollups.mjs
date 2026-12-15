export function toUtcHourStart(isoOrMs) {
  if (isoOrMs === null || isoOrMs === undefined) return null;
  const ms = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

/**
 * Recompute hourly rollup buckets for the exact UTC hours touched by newly ingested flows.
 * Because active raw flows inside those hours are summed fresh into ON CONFLICT DO UPDATE,
 * updating counters on long-running flows never double-counts hourly totals.
 */
export function refreshHourlyRollups(
  db,
  hoursIterable,
  updatedAtIso = new Date().toISOString(),
  controllerId = "ctrl-primary"
) {
  const hours = [...new Set([...hoursIterable].filter(Boolean))].sort();
  if (hours.length === 0) return { hoursUpdated: 0 };

  // Preload small association and network maps once to avoid unindexed LOWER() joins.
  const netNameById = new Map();
  for (const row of db.prepare("SELECT network_id, name FROM network_inventory WHERE controller_id = ?").all(controllerId)) {
    if (row.network_id) netNameById.set(row.network_id, row.name || null);
  }
  const assocByKey = new Map();
  for (const row of db
    .prepare("SELECT site_id, LOWER(mac) AS mac, hostname, vlan_id, network_id FROM client_association WHERE controller_id = ?")
    .all(controllerId)) {
    if (row.mac) {
      assocByKey.set(`${row.site_id}|${row.mac}`, {
        hostname: row.hostname || null,
        vlan_id: row.vlan_id !== null && row.vlan_id !== undefined ? Number(row.vlan_id) : null,
        network_name: row.network_id ? netNameById.get(row.network_id) || null : null,
      });
    }
  }

  const selectHourFlowsStmt = db.prepare(`
    SELECT site_id, client_mac, client_ip, client_name, category_id, app_id,
           app_name, category_name, wan_network, action, rx_bytes, tx_bytes
    FROM traffic_flows
    WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?
  `);

  const deleteFlowRollupStmt = db.prepare(
    "DELETE FROM traffic_flow_rollups_hourly WHERE controller_id = ? AND hour_utc = ?"
  );
  const insertFlowRollupStmt = db.prepare(`
    INSERT INTO traffic_flow_rollups_hourly
      (controller_id, hour_utc, site_id, client_mac, category_key, app_key, vlan_id,
       app_name, category_name, network_name, rx_bytes, tx_bytes, flow_count, blocked_flows, updated_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(controller_id, hour_utc, site_id, client_mac, category_key, app_key, vlan_id) DO UPDATE SET
      app_name = excluded.app_name,
      category_name = excluded.category_name,
      network_name = excluded.network_name,
      rx_bytes = excluded.rx_bytes,
      tx_bytes = excluded.tx_bytes,
      flow_count = excluded.flow_count,
      blocked_flows = excluded.blocked_flows,
      updated_at_utc = excluded.updated_at_utc
  `);

  const deleteClientRollupStmt = db.prepare(
    "DELETE FROM client_traffic_hourly WHERE controller_id = ? AND hour_utc = ?"
  );
  const insertClientRollupStmt = db.prepare(`
    INSERT INTO client_traffic_hourly
      (controller_id, hour_utc, site_id, client_mac, client_name, client_ip, vlan_id, network_name,
       rx_bytes, tx_bytes, flow_count, blocked_flows, top_app_name, updated_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(controller_id, hour_utc, site_id, client_mac) DO UPDATE SET
      client_name = excluded.client_name,
      client_ip = excluded.client_ip,
      vlan_id = excluded.vlan_id,
      network_name = excluded.network_name,
      rx_bytes = excluded.rx_bytes,
      tx_bytes = excluded.tx_bytes,
      flow_count = excluded.flow_count,
      blocked_flows = excluded.blocked_flows,
      top_app_name = excluded.top_app_name,
      updated_at_utc = excluded.updated_at_utc
  `);

  let hoursUpdated = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const hourUtc of hours) {
      const startMs = Date.parse(hourUtc);
      if (!Number.isFinite(startMs)) continue;
      const hourEnd = new Date(startMs + 3600_000).toISOString();
      const flows = selectHourFlowsStmt.all(controllerId, hourUtc, hourEnd);
      if (flows.length === 0) continue;

      const flowRollups = new Map();
      const clientRollups = new Map();

      for (const tf of flows) {
        const siteId = tf.site_id || "default";
        const macLower = tf.client_mac ? String(tf.client_mac).toLowerCase() : "";
        const assoc = macLower ? assocByKey.get(`${siteId}|${macLower}`) : null;
        const categoryKey = tf.category_id !== null && tf.category_id !== undefined ? Number(tf.category_id) : -1;
        const appKey = tf.app_id !== null && tf.app_id !== undefined ? Number(tf.app_id) : -1;
        const vlanId = assoc?.vlan_id !== null && assoc?.vlan_id !== undefined ? assoc.vlan_id : -1;
        const appName =
          tf.app_name ||
          (tf.app_id === null || tf.app_id === undefined ? "Unknown / Unclassified" : `App #${tf.app_id}`);
        const categoryName = tf.category_name || "Uncategorized";
        const networkName = assoc?.network_name || tf.wan_network || null;
        const rx = Number(tf.rx_bytes ?? 0) || 0;
        const tx = Number(tf.tx_bytes ?? 0) || 0;
        const blocked = tf.action === "blocked" ? 1 : 0;

        const fk = `${siteId}|${macLower}|${categoryKey}|${appKey}|${vlanId}`;
        let fAgg = flowRollups.get(fk);
        if (!fAgg) {
          fAgg = {
            siteId,
            macLower,
            categoryKey,
            appKey,
            vlanId,
            appName,
            categoryName,
            networkName,
            rxBytes: 0,
            txBytes: 0,
            flowCount: 0,
            blockedFlows: 0,
          };
          flowRollups.set(fk, fAgg);
        } else {
          if (!fAgg.appName && appName) fAgg.appName = appName;
          if (!fAgg.categoryName && categoryName) fAgg.categoryName = categoryName;
          if (!fAgg.networkName && networkName) fAgg.networkName = networkName;
        }
        fAgg.rxBytes += rx;
        fAgg.txBytes += tx;
        fAgg.flowCount += 1;
        fAgg.blockedFlows += blocked;

        if (macLower) {
          const ck = `${siteId}|${macLower}`;
          let cAgg = clientRollups.get(ck);
          if (!cAgg) {
            cAgg = {
              siteId,
              macLower,
              clientName: assoc?.hostname || tf.client_name || tf.client_ip || macLower,
              clientIp: tf.client_ip || null,
              vlanId: assoc?.vlan_id ?? null,
              networkName,
              rxBytes: 0,
              txBytes: 0,
              flowCount: 0,
              blockedFlows: 0,
              appTotals: new Map(),
            };
            clientRollups.set(ck, cAgg);
          } else {
            if (!cAgg.clientIp && tf.client_ip) cAgg.clientIp = tf.client_ip;
            if (!cAgg.networkName && networkName) cAgg.networkName = networkName;
          }
          cAgg.rxBytes += rx;
          cAgg.txBytes += tx;
          cAgg.flowCount += 1;
          cAgg.blockedFlows += blocked;
          cAgg.appTotals.set(appName, (cAgg.appTotals.get(appName) ?? 0) + rx + tx);
        }
      }

      deleteFlowRollupStmt.run(controllerId, hourUtc);
      for (const f of flowRollups.values()) {
        insertFlowRollupStmt.run(
          controllerId,
          hourUtc,
          f.siteId,
          f.macLower,
          f.categoryKey,
          f.appKey,
          f.vlanId,
          f.appName,
          f.categoryName,
          f.networkName,
          f.rxBytes,
          f.txBytes,
          f.flowCount,
          f.blockedFlows,
          updatedAtIso
        );
      }

      deleteClientRollupStmt.run(controllerId, hourUtc);
      for (const c of clientRollups.values()) {
        let topAppName = null;
        let topAppBytes = -1;
        for (const [name, total] of c.appTotals.entries()) {
          if (total > topAppBytes) {
            topAppBytes = total;
            topAppName = name;
          }
        }
        insertClientRollupStmt.run(
          controllerId,
          hourUtc,
          c.siteId,
          c.macLower,
          c.clientName,
          c.clientIp,
          c.vlanId,
          c.networkName,
          c.rxBytes,
          c.txBytes,
          c.flowCount,
          c.blockedFlows,
          topAppName,
          updatedAtIso
        );
      }
      hoursUpdated += 1;
    }
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  }

  return { hoursUpdated };
}

export function backfillMissingRollupHours(
  db,
  updatedAtIso = new Date().toISOString(),
  maxHours = 168,
  controllerId = "ctrl-primary"
) {
  const minRow = db
    .prepare("SELECT observed_at_utc FROM traffic_flows WHERE controller_id = ? ORDER BY observed_at_utc ASC LIMIT 1")
    .get(controllerId);
  const maxRow = db
    .prepare("SELECT observed_at_utc FROM traffic_flows WHERE controller_id = ? ORDER BY observed_at_utc DESC LIMIT 1")
    .get(controllerId);
  const minHour = toUtcHourStart(minRow?.observed_at_utc);
  const maxHour = toUtcHourStart(maxRow?.observed_at_utc);
  if (!minHour || !maxHour) return { hoursUpdated: 0 };

  const existingHours = new Set(
    db
      .prepare("SELECT DISTINCT hour_utc FROM traffic_flow_rollups_hourly WHERE controller_id = ?")
      .all(controllerId)
      .map((r) => r.hour_utc)
  );

  const minMs = Date.parse(minHour);
  const maxMs = Date.parse(maxHour);
  const missingHours = [];
  for (let ms = maxMs; ms >= minMs && missingHours.length < maxHours; ms -= 3600_000) {
    const h = new Date(ms).toISOString();
    if (!existingHours.has(h)) {
      missingHours.push(h);
    }
  }
  if (missingHours.length === 0) return { hoursUpdated: 0 };
  return refreshHourlyRollups(db, missingHours, updatedAtIso, controllerId);
}

export function pruneHourlyRollups(db, { retentionDays = 90, controllerId = null } = {}) {
  const cutoff = new Date(Date.now() - retentionDays * 86400 * 1000).toISOString();
  if (controllerId) {
    const c1 = db
      .prepare("DELETE FROM traffic_flow_rollups_hourly WHERE controller_id = ? AND hour_utc < ?")
      .run(controllerId, cutoff).changes;
    const c2 = db
      .prepare("DELETE FROM client_traffic_hourly WHERE controller_id = ? AND hour_utc < ?")
      .run(controllerId, cutoff).changes;
    return c1 + c2;
  }
  const c1 = db.prepare("DELETE FROM traffic_flow_rollups_hourly WHERE hour_utc < ?").run(cutoff).changes;
  const c2 = db.prepare("DELETE FROM client_traffic_hourly WHERE hour_utc < ?").run(cutoff).changes;
  return c1 + c2;
}

export function computeFlowCoverage(db, { from, to, siteId, flowSiteId, controllerId = "ctrl-primary" } = {}) {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  const spanSec = Number.isFinite(fromMs) && Number.isFinite(toMs) ? Math.max(1, (toMs - fromMs) / 1000) : 3600;
  const bucketSec = spanSec <= 6 * 3600 ? 60 : 300;

  const flowParams = [controllerId, from, to];
  let flowSiteClause = "";
  if (flowSiteId) {
    flowSiteClause = " AND site_id = ?";
    flowParams.push(flowSiteId);
  }
  const flowRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt,
              SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
       FROM traffic_flows
       WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc < ?${flowSiteClause}`
    )
    .get(...flowParams);

  let flowBytes = Number(flowRow?.cnt ?? 0) > 0 ? Number(flowRow.total_bytes ?? 0) : null;
  if (flowBytes === null) {
    const rollupParams = [controllerId, from, to];
    let rollupSiteClause = "";
    if (flowSiteId) {
      rollupSiteClause = " AND site_id = ?";
      rollupParams.push(flowSiteId);
    }
    const rRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt,
                SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS total_bytes
         FROM traffic_flow_rollups_hourly
         WHERE controller_id = ? AND hour_utc >= ? AND hour_utc < ?${rollupSiteClause}`
      )
      .get(...rollupParams);
    if (Number(rRow?.cnt ?? 0) > 0) {
      flowBytes = Number(rRow.total_bytes ?? 0);
    }
  }

  const wanParams = [bucketSec, controllerId, from, to];
  let wanSiteClause = "";
  if (siteId && siteId !== "all") {
    wanSiteClause = " AND site_id = ?";
    wanParams.push(siteId);
  }

  const wanRow = db
    .prepare(
      `SELECT COUNT(*) AS active_buckets,
              SUM(avg_rate * ?) AS integrated_bytes
       FROM (
         SELECT
           CAST(strftime('%s', time) AS INTEGER) / CAST(? AS INTEGER) AS bucket_idx,
           (AVG(COALESCE(rx_bytes_per_second, 0)) + AVG(COALESCE(tx_bytes_per_second, 0))) AS avg_rate
         FROM wan_metrics
         WHERE controller_id = ? AND time >= ? AND time < ?${wanSiteClause}
         GROUP BY bucket_idx
       )`
    )
    .get(bucketSec, ...wanParams);

  const activeWanBuckets = Number(wanRow?.active_buckets ?? 0);
  const wanBytes = activeWanBuckets > 0 ? Math.round(Number(wanRow.integrated_bytes ?? 0)) : null;

  const flowCoveragePct =
    flowBytes !== null && wanBytes !== null && wanBytes > 0
      ? Number(((flowBytes / wanBytes) * 100).toFixed(1))
      : null;

  return {
    flow_bytes: flowBytes,
    wan_bytes: wanBytes,
    flow_coverage_pct: flowCoveragePct,
  };
}
