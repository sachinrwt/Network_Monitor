import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ScheduledCollector } from "../collector.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { FlowSyncManager } from "../flow_sync.mjs";
import { attributeFlowAcrossBuckets, OverviewTopUsageService } from "../overview_top_usage.mjs";
import { createRequestHandler } from "../server.mjs";

test("Phase 10.2 flow accuracy upserts open flows monotonically and refreshes hourly rollups without double counting", () => {
  const store = new HistoryStore(":memory:");
  try {
    const t0 = "2026-12-10T10:15:00.000Z";
    const r1 = store.insertTrafficFlows([
      {
        flow_id: "open-flow-1",
        site_id: "default",
        observed_at_utc: t0,
        action: "allowed",
        client_mac: "aa:bb:cc:11:22:33",
        client_ip: "172.17.20.10",
        client_name: "Doctor-PC",
        app_id: 195,
        app_name: "Google Services",
        category_id: 20,
        category_name: "Web / Cloud",
        flow_count: 1,
        duration_ms: 5000,
        rx_bytes: 1000,
        tx_bytes: 200,
      },
    ]);
    assert.equal(r1.inserted, 1);
    assert.equal(r1.updated, 0);

    // Same flow re-synced with larger counters -> updates in place, no duplicate row or double count
    const r2 = store.insertTrafficFlows([
      {
        flow_id: "open-flow-1",
        site_id: "default",
        observed_at_utc: "2026-12-10T10:18:00.000Z",
        action: "allowed",
        client_mac: "aa:bb:cc:11:22:33",
        client_ip: "172.17.20.10",
        client_name: "Doctor-PC",
        app_id: 195,
        app_name: "Google Services",
        category_id: 20,
        category_name: "Web / Cloud",
        flow_count: 2,
        duration_ms: 185000,
        rx_bytes: 4500,
        tx_bytes: 900,
      },
    ]);
    assert.equal(r2.inserted, 0);
    assert.equal(r2.updated, 1);

    // Smaller/identical re-sync -> skipped
    const r3 = store.insertTrafficFlows([
      {
        flow_id: "open-flow-1",
        site_id: "default",
        observed_at_utc: t0,
        client_mac: "aa:bb:cc:11:22:33",
        app_id: 195,
        app_name: "Google Services",
        category_id: 20,
        rx_bytes: 2000,
        tx_bytes: 500,
      },
    ]);
    assert.equal(r3.skipped, 1);

    const rawRow = store.db.prepare("SELECT rx_bytes, tx_bytes FROM traffic_flows WHERE flow_id = 'open-flow-1'").get();
    assert.equal(rawRow.rx_bytes, 4500);
    assert.equal(rawRow.tx_bytes, 900);

    const rollupRow = store.db
      .prepare("SELECT rx_bytes, tx_bytes FROM traffic_flow_rollups_hourly WHERE hour_utc = '2026-12-10T10:00:00.000Z'")
      .get();
    assert.equal(rollupRow.rx_bytes, 4500);
    assert.equal(rollupRow.tx_bytes, 900);
  } finally {
    store.close();
  }
});

test("Phase 10.1 attribution splits flow duration across buckets accurately and preserves total sums", () => {
  const fromMs = Date.parse("2026-12-10T10:00:00.000Z");
  const toMs = Date.parse("2026-12-10T11:00:00.000Z");
  const bucketMs = 15 * 60_000; // 15m buckets -> 4 buckets
  const res = attributeFlowAcrossBuckets(
    {
      observed_at_utc: "2026-12-10T10:30:00.000Z",
      duration_ms: 30 * 60_000, // spans 10:00..10:30 (two buckets equally)
      rx_bytes: 10_000,
      tx_bytes: 2_000,
    },
    fromMs,
    toMs,
    bucketMs,
    4
  );
  assert.equal(res.rxTotal, 10_000);
  assert.equal(res.txTotal, 2_000);
  assert.equal(res.buckets.length, 2);
  assert.deepEqual(res.buckets[0], { idx: 0, rx: 5000, tx: 1000 });
  assert.deepEqual(res.buckets[1], { idx: 1, rx: 5000, tx: 1000 });
});

test("Phase 10.1 Overview Top Usage serves rankings, Other rollup, RBAC enforcement, fallback rollups, and diagnostics coverage", async () => {
  const store = new HistoryStore(":memory:");
  const nowMs = Date.parse("2026-12-14T09:00:00.000Z");

  try {
    // Seed site, WAN metrics, inventory associations, and flows across 12 apps & 4 clients
    store.upsertSites([{ id: "default", name: "Main Hospital", internal_reference: "default" }], new Date(nowMs).toISOString());
    store.upsertDevices(
      [{ id: "gw-1", name: "UDM-Pro-Max", model: "UDM-Pro-Max", role: "gateway", state: "online" }],
      "default",
      new Date(nowMs).toISOString()
    );
    store.insertWanMetrics([
      {
        time: new Date(nowMs - 1800_000).toISOString(),
        site_id: "default",
        gateway_device_id: "gw-1",
        rx_bytes_per_second: 100_000,
        tx_bytes_per_second: 50_000,
        source: "test",
      },
    ]);
    const nowIso = new Date(nowMs).toISOString();
    store.upsertInventoryNetworks(
      [{ network_id: "net-20", site_id: "default", name: "Clinical", vlan_id: 20, purpose: "corporate" }],
      nowIso
    );
    store.upsertClientAssociations(
      [
        {
          client_id: "default-aa:00:00:00:00:01",
          mac: "aa:00:00:00:00:01",
          site_id: "default",
          hostname: "EyeSmart-Kiosk",
          vlan_id: 20,
          network_id: "net-20",
          first_seen_utc: nowIso,
          last_seen_utc: nowIso,
        },
      ],
      nowIso
    );

    const flows = [];
    for (let i = 1; i <= 12; i += 1) {
      flows.push({
        flow_id: `flow-app-${i}`,
        site_id: "default",
        observed_at_utc: new Date(nowMs - 600_000).toISOString(),
        action: i === 12 ? "blocked" : "allowed",
        client_mac: i <= 6 ? "aa:00:00:00:00:01" : `aa:00:00:00:00:0${(i % 4) + 1}`,
        client_ip: `172.17.20.${10 + i}`,
        client_name: i <= 6 ? "EyeSmart-Kiosk" : `Workstation-${(i % 4) + 1}`,
        dst_domain: `app${i}.example.org`,
        app_id: 100 + i,
        app_name: `App-${i}`,
        category_id: (i % 3) + 1,
        category_name: `Category-${(i % 3) + 1}`,
        duration_ms: 120_000,
        rx_bytes: (15 - i) * 1_000_000,
        tx_bytes: (15 - i) * 200_000,
      });
    }
    // Also insert an older 20-day flow to verify 90d hourly_rollup fallback after 7d raw prune
    const oldFlowIso = new Date(nowMs - 20 * 86400_000).toISOString();
    flows.push({
      flow_id: "flow-20d-old",
      site_id: "default",
      observed_at_utc: oldFlowIso,
      action: "allowed",
      client_mac: "aa:00:00:00:00:01",
      client_ip: "172.17.20.11",
      client_name: "EyeSmart-Kiosk",
      app_id: 9001,
      app_name: "EyeSmart EMR",
      category_id: 900,
      category_name: "Healthcare / Clinical",
      rx_bytes: 50_000_000,
      tx_bytes: 1_000_000,
    });
    store.insertTrafficFlows(flows);
    // Prune 7d raw flows cleanly; 20d rollup must persist
    const pruned = store.pruneTrafficFlows({ retentionDays: 7, maxRows: 250000 });
    assert.equal(pruned, 1);

    const collector = new ScheduledCollector({ getClient: () => { throw new Error("Unused"); }, store });
    const flowSync = new FlowSyncManager({ getLocalClient: () => { throw new Error("Unused"); }, store });
    const overviewTopUsage = new OverviewTopUsageService(store, { now: () => new Date(nowMs) });
    const handler = createRequestHandler({ store, collector, flowSync, overviewTopUsage, allowLegacyHeaderAuthForTests: true });

    const srv = http.createServer(handler);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${srv.address().port}`;

    try {
      const from24h = new Date(nowMs - 86400_000).toISOString();
      const toNow = new Date(nowMs + 60_000).toISOString();

      // 1. Investigator gets full Top 10 + Other + Matrix + Coverage
      const invRes = await (
        await fetch(
          `${base}/api/v1/overview/top-usage?from=${encodeURIComponent(from24h)}&to=${encodeURIComponent(toNow)}&limit=10`,
          { headers: { "X-User-Role": "investigator" } }
        )
      ).json();
      const d = invRes.data;
      assert.equal(d.resolution, "flow");
      assert.equal(d.applications.length, 10);
      assert.ok(d.other_applications.bytes_rx > 0);
      assert.equal(d.users_restricted, false);
      assert.ok(d.users.length >= 2);
      assert.equal(d.users[0].client_id, "aa:00:00:00:00:01");
      assert.ok(d.coverage.wan_bytes > 0);
      assert.ok(d.coverage.flow_bytes > 0);
      assert.ok(d.coverage.flow_coverage_pct > 0);

      // Verify series sums match totals
      const seriesSum = d.app_series.series.reduce(
        (acc, s) => acc + s.bytes.reduce((a, b) => a + b, 0),
        0
      );
      assert.equal(seriesSum, d.totals.bytes_rx + d.totals.bytes_tx);

      // 2. Viewer is blocked from per-user fields & user detail endpoint
      const viewerOverview = await (
        await fetch(
          `${base}/api/v1/overview/top-usage?from=${encodeURIComponent(from24h)}&to=${encodeURIComponent(toNow)}`,
          { headers: { "X-User-Role": "viewer" } }
        )
      ).json();
      assert.equal(viewerOverview.data.applications.length, 10);
      assert.equal(viewerOverview.data.users_restricted, true);
      assert.equal(viewerOverview.data.users, null);
      assert.equal(viewerOverview.data.user_series, null);
      assert.equal(viewerOverview.data.user_app_matrix, null);

      const viewerUserDeny = await fetch(
        `${base}/api/v1/overview/top-usage/users/aa%3A00%3A00%3A00%3A00%3A01?from=${encodeURIComponent(from24h)}&to=${encodeURIComponent(toNow)}`,
        { headers: { "X-User-Role": "viewer" } }
      );
      assert.equal(viewerUserDeny.status, 403);

      // 3. Per-user detail endpoint for investigator & administrator
      const userDetail = await (
        await fetch(
          `${base}/api/v1/overview/top-usage/users/aa%3A00%3A00%3A00%3A00%3A01?from=${encodeURIComponent(from24h)}&to=${encodeURIComponent(toNow)}`,
          { headers: { "X-User-Role": "administrator" } }
        )
      ).json();
      assert.equal(userDetail.data.user.name, "EyeSmart-Kiosk");
      assert.ok(userDetail.data.app_mix.length >= 1);
      assert.ok(userDetail.data.top_destinations.length >= 1);
      assert.ok(userDetail.data.hour_heatmap.length >= 1);

      // 4. 30-day window falls back to hourly_rollup when older flows were pruned
      const from30d = new Date(nowMs - 30 * 86400_000).toISOString();
      const rollupRes = await (
        await fetch(
          `${base}/api/v1/overview/top-usage?from=${encodeURIComponent(from30d)}&to=${encodeURIComponent(toNow)}`,
          { headers: { "X-User-Role": "investigator" } }
        )
      ).json();
      assert.equal(rollupRes.data.resolution, "hourly_rollup");
      assert.ok(rollupRes.data.applications.some((a) => a.name === "EyeSmart EMR"));

      // 5. Validation on out-of-range limit
      const badLimit = await fetch(
        `${base}/api/v1/overview/top-usage?limit=50`,
        { headers: { "X-User-Role": "investigator" } }
      );
      assert.equal(badLimit.status, 400);

      // 6. Diagnostics exposes flow coverage, ingest rate, retention math, and rollup counts
      const diag = await (
        await fetch(`${base}/api/v1/diagnostics/flows`, {
          headers: { "X-User-Role": "investigator" },
        })
      ).json();
      assert.equal(diag.data.total_flows, 12);
      assert.ok(diag.data.hourly_rollup_rows >= 2);
      assert.ok(diag.data.client_hourly_rows >= 2);
      assert.equal(diag.data.rollup_retention_days, 90);
      assert.ok(diag.data.flow_coverage_24h.wan_bytes > 0);
    } finally {
      srv.close();
    }
  } finally {
    store.close();
  }
});
