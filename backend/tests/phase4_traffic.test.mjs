import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ScheduledCollector } from "../collector.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { createRequestHandler } from "../server.mjs";
import { computeCounterDelta } from "../traffic.mjs";

test("computeCounterDelta handles first sample, cumulative growth, and counter resets", () => {
  // First observation has no baseline -> delta is null
  assert.deepEqual(
    computeCounterDelta(null, { rx_bytes: 5000, tx_bytes: 1000 }),
    { rxDelta: null, txDelta: null, counterReset: false }
  );

  // Normal growth
  assert.deepEqual(
    computeCounterDelta({ rx_bytes: 5000, tx_bytes: 1000 }, { rx_bytes: 8500, tx_bytes: 1400 }),
    { rxDelta: 3500, txDelta: 400, counterReset: false }
  );

  // Counter reset on rx while tx increases -> rxDelta null, counterReset true (no negative spike)
  assert.deepEqual(
    computeCounterDelta({ rx_bytes: 8500, tx_bytes: 1400 }, { rx_bytes: 200, tx_bytes: 1900 }),
    { rxDelta: null, txDelta: 500, counterReset: true }
  );
});

test("HistoryStore tracks traffic deltas, counter resets, top talkers, DPI usage, and uplink traffic", () => {
  const store = new HistoryStore(":memory:");
  try {
    const t0 = new Date(Date.now() - 180_000).toISOString();
    const t1 = new Date(Date.now() - 120_000).toISOString();
    const t2 = new Date(Date.now() - 60_000).toISOString();

    store.upsertSites([{ id: "s1", name: "Default", internalReference: "default" }], t0);
    store.upsertDevices(
      [{ id: "ap1", name: "AP-Ward", model: "U6 LR", role: "ap", state: "online" }],
      "s1",
      t0
    );
    store.upsertClients(
      [
        { id: "c1", hostname: "client-high", ip: "10.0.0.10", mac: "aa:bb:cc:00:00:01", connection_type: "wired" },
        { id: "c2", hostname: "client-low", ip: "10.0.0.11", mac: "aa:bb:cc:00:00:02", connection_type: "wireless" },
      ],
      "s1",
      t0
    );

    const runId = store.startCollectionRun({ jobName: "test", startedAt: t0 });

    // c1: 1000 -> 6000 (+5000) -> 500 (reset!)
    store.insertTrafficSnapshotWithDelta({ timestamp: t0, siteId: "s1", clientId: "c1", rxBytes: 1000, txBytes: 500, collectionRunId: runId });
    const d1 = store.insertTrafficSnapshotWithDelta({ timestamp: t1, siteId: "s1", clientId: "c1", rxBytes: 6000, txBytes: 1500, collectionRunId: runId });
    assert.equal(d1.rxDelta, 5000);
    assert.equal(d1.txDelta, 1000);
    assert.equal(d1.counterReset, false);

    const d2 = store.insertTrafficSnapshotWithDelta({ timestamp: t2, siteId: "s1", clientId: "c1", rxBytes: 500, txBytes: 200, collectionRunId: runId });
    assert.equal(d2.counterReset, true);
    assert.equal(d2.rxDelta, null);

    // c2: 100 -> 1100 (+1000 rx, +2000 tx)
    store.insertTrafficSnapshotWithDelta({ timestamp: t0, siteId: "s1", clientId: "c2", rxBytes: 100, txBytes: 100, collectionRunId: runId });
    store.insertTrafficSnapshotWithDelta({ timestamp: t1, siteId: "s1", clientId: "c2", rxBytes: 1100, txBytes: 2100, collectionRunId: runId });

    const from = new Date(Date.now() - 300_000).toISOString();
    const to = new Date().toISOString();

    const byTotal = store.queryTopTalkers({ from, to, siteId: "s1", direction: "both" });
    assert.equal(byTotal.length, 2);
    assert.equal(byTotal[0].client_id, "c1");
    assert.equal(byTotal[0].rx_bytes, 5000);
    assert.equal(byTotal[0].counter_resets, 1);

    const byTx = store.queryTopTalkers({ from, to, siteId: "s1", direction: "tx" });
    assert.equal(byTx[0].client_id, "c2");
    assert.equal(byTx[0].tx_bytes, 2000);

    // Application & Category traffic deltas
    store.insertApplicationTrafficWithDelta({ timestamp: t0, siteId: "s1", clientId: "c1", appId: 10, appName: "YouTube", rxBytes: 1000, txBytes: 100 });
    store.insertApplicationTrafficWithDelta({ timestamp: t1, siteId: "s1", clientId: "c1", appId: 10, appName: "YouTube", rxBytes: 4500, txBytes: 300 });
    const apps = store.queryApplicationTraffic({ from, to, siteId: "s1" });
    assert.equal(apps.length, 1);
    assert.equal(apps[0].app_name, "YouTube");
    assert.equal(apps[0].rx_bytes, 3500);

    store.insertCategoryTrafficWithDelta({ timestamp: t0, siteId: "s1", clientId: "c1", categoryId: 4, categoryName: "Media streaming services", rxBytes: 1000, txBytes: 100 });
    store.insertCategoryTrafficWithDelta({ timestamp: t1, siteId: "s1", clientId: "c1", categoryId: 4, categoryName: "Media streaming services", rxBytes: 4500, txBytes: 300 });
    const cats = store.queryCategoryTraffic({ from, to, siteId: "s1" });
    assert.equal(cats[0].total_bytes, 3700);

    // DPI catalog + AP uplink traffic
    store.upsertDpiCatalog({
      categories: [{ id: 4, name: "Media streaming services" }],
      applications: [{ id: 10, name: "YouTube" }],
      syncedAt: t1,
    });
    const catalog = store.queryDpiCatalogSummary({ search: "You" });
    assert.equal(catalog.category_count, 1);
    assert.equal(catalog.applications[0].name, "YouTube");

    store.insertDeviceUplinkMetrics(
      [{ time: t1, site_id: "s1", device_id: "ap1", rx_bits_per_second: 8_000_000, tx_bits_per_second: 1_600_000, rx_bytes_per_second: 1_000_000, tx_bytes_per_second: 200_000 }],
      runId
    );
    const uplinks = store.queryDeviceUplinkTraffic({ from, to, siteId: "s1" });
    assert.equal(uplinks.length, 1);
    assert.equal(uplinks[0].avg_rx_bps, 1_000_000);
  } finally {
    store.close();
  }
});

test("Phase 4 HTTP endpoints report unavailable API metrics honestly and return stored data", async () => {
  const store = new HistoryStore(":memory:");
  const collector = new ScheduledCollector({
    getClient: () => {
      throw new Error("Offline");
    },
    store,
  });
  const handler = createRequestHandler({
    store,
    collector,
    allowLegacyHeaderAuthForTests: true,
    getClient: () => {
      throw new Error("Offline");
    },
  });

  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const base = `http://127.0.0.1:${addr.port}`;

  const authHeaders = { "X-User-Role": "administrator" };
  try {
    const ttRes = await (await fetch(`${base}/api/v1/traffic/top-talkers?range=1h`, { headers: authHeaders })).json();
    assert.equal(ttRes.data.client_traffic_available, false);
    assert.equal(ttRes.meta.source, "not_collected");

    const appsRes = await (await fetch(`${base}/api/v1/traffic/applications?range=1h`, { headers: authHeaders })).json();
    assert.equal(appsRes.data.usage_available, false);

    const cliRes = await (await fetch(`${base}/api/v1/traffic/clients/c1?range=1h`, { headers: authHeaders })).json();
    assert.equal(cliRes.data.available, false);

    const diagRes = await (await fetch(`${base}/api/v1/diagnostics/traffic`, { headers: authHeaders })).json();
    assert.ok(Array.isArray(diagRes.data.capabilities));
    assert.ok(diagRes.data.capabilities.some((c) => c.supported === false));
  } finally {
    srv.close();
    store.close();
  }
});
