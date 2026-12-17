import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { retryWithBackoff, ScheduledCollector } from "../collector.mjs";
import { HistoryStore, resolveTimeWindow } from "../db/sqlite_store.mjs";
import { createRequestHandler } from "../server.mjs";

test("HistoryStore enforces idempotent inserts, status transitions, aggregation, retention, and persistence across reopen", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unifi-phase3-"));
  const dbPath = path.join(tmpDir, "history.db");

  const t1 = "2026-12-08T06:00:00.000Z";
  const t2 = "2026-12-08T06:00:30.000Z";
  const t3 = "2026-12-08T06:01:00.000Z";

  const store = new HistoryStore(dbPath);
  try {
    store.upsertSites([{ id: "site-1", name: "Default", internalReference: "default" }], t1);
    store.upsertDevices(
      [
        {
          id: "gw-1",
          name: "Core-UDM",
          model: "UDM Pro Max",
          role: "gateway",
          ip: "172.17.30.1",
          mac: "74:ac:b9:00:00:01",
          firmware: "4.1.13",
          state: "online",
        },
        {
          id: "ap-1",
          name: "AP-Ward",
          model: "U6 LR",
          role: "ap",
          ip: "172.17.30.10",
          mac: "74:ac:b9:00:00:02",
          firmware: "6.7.57",
          state: "online",
        },
      ],
      "site-1",
      t1
    );

    const runId = store.startCollectionRun({ jobName: "test_run", siteId: "site-1", startedAt: t1 });

    // Insert WAN metrics + duplicate attempt
    const wanBatch = [
      {
        time: t1,
        site_id: "site-1",
        gateway_device_id: "gw-1",
        rx_bits_per_second: 8_000_000,
        tx_bits_per_second: 2_000_000,
        rx_bytes_per_second: 1_000_000,
        tx_bytes_per_second: 250_000,
        source: "unifi_integration_v1",
      },
      {
        time: t1,
        site_id: "site-1",
        gateway_device_id: "gw-1",
        rx_bits_per_second: 8_000_000,
        tx_bits_per_second: 2_000_000,
        rx_bytes_per_second: 1_000_000,
        tx_bytes_per_second: 250_000,
        source: "unifi_integration_v1",
      },
    ];
    const wRes = store.insertWanMetrics(wanBatch, runId);
    assert.equal(wRes.inserted, 1);
    assert.equal(wRes.skipped, 1);

    // Site-level client snapshots (device_id IS NULL) must also deduplicate
    const cRes = store.insertClientSnapshots(
      [
        {
          time: t1,
          site_id: "site-1",
          device_id: null,
          connected_client_count: 100,
          api_total_count: 100,
          normalized_count: 100,
        },
        {
          time: t1,
          site_id: "site-1",
          device_id: null,
          connected_client_count: 100,
          api_total_count: 100,
          normalized_count: 100,
        },
      ],
      runId
    );
    assert.equal(cRes.inserted, 1);
    assert.equal(cRes.skipped, 1);

    // Device metrics + null preservation
    const dRes = store.insertDeviceMetrics(
      [
        {
          time: t1,
          site_id: "site-1",
          device_id: "gw-1",
          cpu_percent: 45.2,
          memory_percent: 58.0,
          uptime_seconds: 1000,
          source: "unifi_integration_v1",
        },
        {
          time: t2,
          site_id: "site-1",
          device_id: "gw-1",
          cpu_percent: null, // missing metric stays NULL
          memory_percent: 60.0,
          uptime_seconds: 1030,
          source: "unifi_integration_v1",
        },
      ],
      runId
    );
    assert.equal(dRes.inserted, 2);

    // Status transitions: initial -> no change -> change
    const tFirst = store.recordDeviceStatusTransitions(
      [
        { id: "gw-1", state: "online" },
        { id: "ap-1", state: "online" },
      ],
      "site-1",
      t1,
      runId
    );
    assert.equal(tFirst.inserted, 2);

    const tNoChange = store.recordDeviceStatusTransitions(
      [
        { id: "gw-1", state: "online" },
        { id: "ap-1", state: "online" },
      ],
      "site-1",
      t2,
      runId
    );
    assert.equal(tNoChange.inserted, 0);

    const tOffline = store.recordDeviceStatusTransitions(
      [
        { id: "gw-1", state: "online" },
        { id: "ap-1", state: "offline" },
      ],
      "site-1",
      t3,
      runId
    );
    assert.equal(tOffline.inserted, 1);

    store.finishCollectionRun(runId, {
      finishedAt: t1,
      durationMs: 25,
      status: "success",
      recordsReceived: 4,
      recordsNormalized: 4,
      recordsInserted: 6,
      recordsSkipped: 2,
    });
  } finally {
    store.close();
  }

  // Reopen DB to verify persistence across restarts
  const reopened = new HistoryStore(dbPath);
  try {
    const wan = reopened.queryWanHistory({
      from: "2026-12-08T05:55:00.000Z",
      to: "2026-12-08T06:05:00.000Z",
      siteId: "site-1",
      bucketSeconds: 60,
    });
    assert.equal(wan.length, 1);
    assert.equal(wan[0].rx_bps, 1_000_000);

    const devHist = reopened.queryDeviceHistory({
      from: "2026-12-08T05:55:00.000Z",
      to: "2026-12-08T06:05:00.000Z",
      siteId: "site-1",
      deviceId: "gw-1",
      bucketSeconds: 30,
    });
    assert.equal(devHist.length, 2);
    assert.equal(devHist[1].cpu_percent, null); // preserved NULL, not 0

    const transitions = reopened.queryDeviceStatusHistory({
      from: "2026-12-08T05:55:00.000Z",
      to: "2026-12-08T06:05:00.000Z",
      siteId: "site-1",
      deviceId: "ap-1",
    });
    assert.equal(transitions.length, 2);
    assert.equal(transitions[0].status, "offline");
    assert.equal(transitions[0].previous_status, "online");

    // Retention dry-run & delete
    const dry = reopened.applyRetention({ wanDays: 0, dryRun: true });
    assert.equal(dry.eligible.wan_metrics, 1);
    const deleted = reopened.applyRetention({ wanDays: 0, dryRun: false });
    assert.equal(deleted.deleted.wan_metrics, 1);
  } finally {
    reopened.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ScheduledCollector prevents overlapping runs, retries transient failures, and handles API errors", async () => {
  const store = new HistoryStore(":memory:");
  let calls = 0;

  // retryWithBackoff retries 503 then succeeds, but stops immediately on 401
  const res = await retryWithBackoff(
    async () => {
      calls += 1;
      if (calls < 2) {
        const err = new Error("Transient 503");
        err.statusCode = 503;
        throw err;
      }
      return "ok";
    },
    { maxRetries: 2, baseDelayMs: 1, sleep: async () => {} }
  );
  assert.equal(res.value, "ok");
  assert.equal(res.retries, 1);

  await assert.rejects(
    () =>
      retryWithBackoff(
        async () => {
          const err = new Error("Unauthorized");
          err.statusCode = 401;
          throw err;
        },
        { maxRetries: 3, baseDelayMs: 1, sleep: async () => {} }
      ),
    /Unauthorized/
  );

  let releaseSlowJob;
  const slowGate = new Promise((resolve) => {
    releaseSlowJob = resolve;
  });

  const collector = new ScheduledCollector({
    getClient: () => ({
      client: {
        getSitesWithMeta: async () => ({
          items: [{ id: "s1", name: "Default", internalReference: "default" }],
          uniqueItems: [{ id: "s1", name: "Default", internalReference: "default" }],
          duplicateIds: [],
          apiTotalCount: 1,
          pages: [],
          truncated: false,
        }),
        getDevicesWithStatsMeta: async () => ({
          items: [{ id: "d1", name: "UDM", model: "UDM Pro Max", features: ["gateway"], state: "ONLINE", statistics: { cpuUtilizationPct: 30, memoryUtilizationPct: 50, uptimeSec: 900, lastHeartbeatAt: "2026-12-08T06:00:00Z", uplink: { rxRateBps: 8_000_000, txRateBps: 4_000_000 } } }],
          uniqueItems: [{ id: "d1", name: "UDM", model: "UDM Pro Max", features: ["gateway"], state: "ONLINE", statistics: { cpuUtilizationPct: 30, memoryUtilizationPct: 50, uptimeSec: 900, lastHeartbeatAt: "2026-12-08T06:00:00Z", uplink: { rxRateBps: 8_000_000, txRateBps: 4_000_000 } } }],
          duplicateIds: [],
          apiTotalCount: 1,
          pages: [],
          truncated: false,
        }),
        getClientsWithMeta: async () => ({
          items: [{ id: "c1", name: "pc-1", type: "WIRED" }],
          uniqueItems: [{ id: "c1", name: "pc-1", type: "WIRED" }],
          duplicateIds: [],
          apiTotalCount: 1,
          pages: [],
          truncated: false,
        }),
        getNetworksOptional: async () => ({
          supported: true,
          items: [],
          uniqueItems: [],
          duplicateIds: [],
          apiTotalCount: 0,
          pages: [],
          truncated: false,
        }),
      },
    }),
    store,
    maxRetries: 1,
    baseDelayMs: 1,
    now: () => new Date("2026-12-08T06:00:00.000Z"),
  });

  // Overlap guard test
  const p1 = collector.runJob("test_overlap", async () => {
    await slowGate;
    return { ok: true };
  });
  const p2 = await collector.runJob("test_overlap", async () => ({ ok: true }));
  assert.equal(p2.skippedOverlap, true);
  releaseSlowJob();
  await p1;

  // Full collection run test
  const runResult = await collector.collectFullSnapshot();
  assert.equal(runResult.status, "success");
  assert.equal(collector.getHealth().last_successful_collection_at, "2026-12-08T06:00:00.000Z");

  // Failed poll must not overwrite last good sample with zero
  const failingCollector = new ScheduledCollector({
    getClient: () => ({
      client: {
        getSitesWithMeta: async () => {
          throw new Error("UDM unreachable");
        },
      },
    }),
    store,
    maxRetries: 0,
    baseDelayMs: 1,
  });
  const failRes = await failingCollector.collectFullSnapshot();
  assert.equal(failRes.status, "failed");
  const wanAfterFail = store.queryWanHistory({
    from: "2026-12-08T05:59:00.000Z",
    to: "2026-12-08T06:05:00.000Z",
    siteId: "s1",
    bucketSeconds: 30,
  });
  assert.equal(wanAfterFail.length, 1);
  assert.equal(wanAfterFail[0].rx_bps, 1_000_000);

  store.close();
});

test("Historical API endpoints validate ranges, handle empty periods, and return stored units", async () => {
  const store = new HistoryStore(":memory:");
  const collector = new ScheduledCollector({
    getClient: () => {
      throw new Error("Unused");
    },
    store,
  });
  const handler = createRequestHandler({ store, collector, allowLegacyHeaderAuthForTests: true });
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address();
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const authHeaders = { "X-User-Role": "administrator" };
    // Invalid range returns 400
    const badRange = await fetch(`${base}/api/v1/history/wan?range=999d`, { headers: authHeaders });
    assert.equal(badRange.status, 400);

    // Empty period returns empty array and source=not_collected (never zero-filled)
    const emptyWan = await fetch(`${base}/api/v1/history/wan?range=1h`, { headers: authHeaders });
    assert.equal(emptyWan.status, 200);
    const emptyJson = await emptyWan.json();
    assert.deepEqual(emptyJson.data, []);
    assert.equal(emptyJson.meta.source, "not_collected");
    assert.equal(emptyJson.meta.units.rx_bps, "bytes_per_second");

    // Seed data and verify /api/v1/history/overview + /api/v1/diagnostics/collector
    const nowIso = new Date().toISOString();
    store.upsertSites([{ id: "s1", name: "Default", internalReference: "default" }], nowIso);
    store.upsertDevices(
      [{ id: "gw1", name: "UDM", model: "UDM Pro Max", role: "gateway", state: "online" }],
      "s1",
      nowIso
    );
    const runId = store.startCollectionRun({ jobName: "seed", startedAt: nowIso });
    store.insertWanMetrics(
      [
        {
          time: nowIso,
          site_id: "s1",
          gateway_device_id: "gw1",
          rx_bits_per_second: 16_000_000,
          tx_bits_per_second: 8_000_000,
          rx_bytes_per_second: 2_000_000,
          tx_bytes_per_second: 1_000_000,
          source: "unifi_integration_v1",
        },
      ],
      runId
    );
    store.finishCollectionRun(runId, { status: "success", recordsInserted: 1 });

    const ov = await (await fetch(`${base}/api/v1/history/overview?range=1h&siteId=s1`, { headers: authHeaders })).json();
    assert.equal(ov.data.summary.wan.avg_rx_bps, 2_000_000);
    assert.equal(ov.data.wan_series.length, 1);

    const col = await (await fetch(`${base}/api/v1/diagnostics/collector`, { headers: authHeaders })).json();
    assert.equal(col.data.recent_runs.length, 1);

    assert.throws(() => resolveTimeWindow({ from: "not-a-date" }), /Invalid 'from'/);
  } finally {
    srv.close();
    store.close();
  }
});
