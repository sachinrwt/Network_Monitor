import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { parseDotEnv, parseVerifyTls } from "../env.mjs";
import {
  bitsPerSecToBytesPerSec,
  buildOverviewFromIntegration,
  buildValidationReport,
  normalizeClients,
  normalizeDevices,
  normalizeSites,
  UniFiIntegrationClient,
  validateDeviceStatistics,
} from "../unifi_integration.mjs";

test("parseDotEnv parses comments, quotes, and keys", () => {
  const parsed = parseDotEnv(`
# comment
UNIFI_HOST=https://192.168.1.1
UNIFI_API_KEY="abc-123"
UNIFI_VERIFY_TLS=false
`);
  assert.equal(parsed.UNIFI_HOST, "https://192.168.1.1");
  assert.equal(parsed.UNIFI_API_KEY, "abc-123");
  assert.equal(parseVerifyTls(parsed.UNIFI_VERIFY_TLS), false);
});

test("missing telemetry fields normalize to null (Not collected), never zero", () => {
  const clients = normalizeClients(
    [
      {
        id: "cli-1",
        name: "workstation-1",
        macAddress: "AA:BB:CC:DD:EE:FF",
        ipAddress: "192.168.1.50",
        type: "WIRED",
      },
    ],
    "site-1"
  );
  assert.equal(clients[0].rx_bps, null);
  assert.equal(clients[0].tx_bps, null);
  assert.equal(clients[0].total_bytes, null);
  assert.equal(clients[0].vlan_id, null);
  assert.equal(clients[0].network_name, null);
  assert.equal(clients[0].uplink_device, null);

  const devices = normalizeDevices(
    [
      {
        id: "dev-off",
        name: "Offline AP",
        model: "U6 LR",
        state: "OFFLINE",
      },
    ],
    "site-1"
  );
  assert.equal(devices[0].cpu_pct, null);
  assert.equal(devices[0].mem_pct, null);
  assert.equal(devices[0].uptime_seconds, null);
  assert.equal(devices[0].num_clients, null);
});

test("validates numeric fields and converts uplink bits/sec to bytes/sec", () => {
  assert.equal(bitsPerSecToBytesPerSec(8_000_000), 1_000_000);
  assert.equal(bitsPerSecToBytesPerSec(-10), null);
  assert.equal(bitsPerSecToBytesPerSec(null), null);

  const nowMs = Date.parse("2026-12-08T06:00:00Z");
  const devices = normalizeDevices(
    [
      {
        id: "gw-1",
        name: "Core Gateway",
        model: "UDM Pro Max",
        features: ["gateway"],
        state: "ONLINE",
        statistics: {
          cpuUtilizationPct: 145, // invalid > 100
          memoryUtilizationPct: 59.1,
          uptimeSec: 1200,
          lastHeartbeatAt: "2026-12-08T05:59:30Z",
          uplink: { rxRateBps: 55_410_792, txRateBps: 6_467_992 },
        },
      },
    ],
    "site-1"
  );

  assert.equal(devices[0]._uplink_rx_bps, Math.round(55_410_792 / 8));
  const validation = validateDeviceStatistics(devices, { nowMs, staleThresholdSeconds: 180 });
  assert.equal(validation[0].valid, false);
  assert.match(validation[0].issues[0], /cpu_pct \(145\) is outside expected range/);
});

test("detects stale device statistics and missing stats on ONLINE devices", () => {
  const nowMs = Date.parse("2026-12-08T06:10:00Z");
  const devices = normalizeDevices(
    [
      {
        id: "ap-stale",
        name: "Stale AP",
        model: "U6 LR",
        state: "ONLINE",
        statistics: {
          cpuUtilizationPct: 10,
          memoryUtilizationPct: 40,
          uptimeSec: 500,
          lastHeartbeatAt: "2026-12-08T06:00:00Z", // 600s old
        },
      },
      {
        id: "ap-nostats",
        name: "Missing Stats AP",
        model: "U6 Pro",
        state: "ONLINE",
      },
    ],
    "site-1"
  );

  const report = validateDeviceStatistics(devices, { nowMs, staleThresholdSeconds: 180 });
  assert.equal(report[0].stale, true);
  assert.equal(report[0].heartbeat_age_seconds, 600);
  assert.equal(report[1].stale, true);
  assert.match(report[1].issues[0], /missing lastHeartbeatAt/);
});

test("processes all pagination pages, detects duplicate IDs, reconciles totals, and handles API failures", async () => {
  // Mock UniFi Integration API server with 3 pages and 1 duplicate ID across page boundary
  const pageData = {
    0: {
      count: 2,
      totalCount: 5,
      offset: 0,
      limit: 2,
      data: [
        { id: "c1", name: "host-1", type: "WIRED" },
        { id: "c2", name: "host-2", type: "WIRELESS" },
      ],
    },
    2: {
      count: 2,
      totalCount: 5,
      offset: 2,
      limit: 2,
      data: [
        { id: "c2", name: "host-2-dup", type: "WIRELESS" }, // duplicate ID!
        { id: "c3", name: "host-3", type: "WIRED" },
      ],
    },
    4: {
      count: 1,
      totalCount: 5,
      offset: 4,
      limit: 2,
      data: [{ id: "c4", name: "host-4", type: "WIRED" }],
    },
  };

  let failMode = false;
  const mockServer = http.createServer((req, res) => {
    if (failMode) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ message: "Invalid API key" }));
      return;
    }
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname.endsWith("/sites")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          totalCount: 1,
          data: [{ id: "site-uuid", name: "Default", internalReference: "default" }],
        })
      );
      return;
    }
    if (u.pathname.endsWith("/clients")) {
      const offset = Number(u.searchParams.get("offset") || "0");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(pageData[offset] || { totalCount: 5, data: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
  const addr = mockServer.address();

  try {
    const client = new UniFiIntegrationClient({
      host: `http://127.0.0.1:${addr.port}`,
      apiKey: "test-key",
      pageSize: 2,
    });

    const sitesMeta = await client.getSitesWithMeta();
    const clientsMeta = await client.getClientsWithMeta("site-uuid");

    assert.equal(clientsMeta.pages.length, 3);
    assert.equal(clientsMeta.items.length, 5);
    assert.equal(clientsMeta.uniqueItems.length, 4);
    assert.deepEqual(clientsMeta.duplicateIds, ["c2"]);

    const normalizedClients = normalizeClients(clientsMeta.uniqueItems, "site-uuid");
    const collectionState = {
      last_successful_collection_at: "2026-12-08T06:15:00Z",
      last_attempt_at: "2026-12-08T06:15:00Z",
      last_error_at: null,
      last_error: null,
      consecutive_failures: 0,
    };

    const validation = buildValidationReport({
      siteId: "site-uuid",
      sitesMeta,
      devicesMeta: { items: [], uniqueItems: [], duplicateIds: [], apiTotalCount: 0, pages: [], truncated: false },
      clientsMeta,
      networksMeta: { supported: false, items: [], uniqueItems: [], duplicateIds: [], apiTotalCount: 0, pages: [], truncated: false },
      normalizedDevices: [],
      normalizedClients,
      collectionState,
    });

    const clientRec = validation.reconciliation.find((r) => r.resource === "clients");
    assert.equal(clientRec.api_total_count, 5);
    assert.equal(clientRec.unique_normalized_count, 4);
    assert.equal(clientRec.delta, 1);
    assert.equal(clientRec.status, "mismatch");
    assert.equal(validation.collection.last_successful_collection_at, "2026-12-08T06:15:00Z");

    // Verify API failure surfaces HTTP status
    failMode = true;
    await assert.rejects(() => client.getClients("site-uuid"), /UniFi API 401/);
  } finally {
    mockServer.close();
  }
});

test("buildOverviewFromIntegration sets unavailable fields to null / not_collected", () => {
  const sites = normalizeSites([{ id: "s1", name: "Default", internalReference: "default" }]);
  const devices = normalizeDevices([{ id: "d1", name: "AP1", model: "U6 LR", state: "ONLINE" }], sites[0].id);
  const clients = normalizeClients([{ id: "c1", name: "laptop", type: "WIRED" }], sites[0].id, devices);
  const overview = buildOverviewFromIntegration({
    clients,
    devices,
    observedAt: "2026-12-08T06:15:00Z",
    networksSupported: true,
  });

  assert.equal(overview.connected_clients, 1);
  assert.equal(overview.wan_rx_bps, null);
  assert.equal(overview.wan_latency_ms, null);
  assert.equal(overview.top_talkers.length, 0);
  assert.equal(overview.widget_quality.top_talkers.state, "not_collected");
});
