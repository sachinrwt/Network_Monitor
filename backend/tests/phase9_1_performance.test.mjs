import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ResponseCache } from "../cache.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { createRequestHandler } from "../server.mjs";
import { PerformanceTracker } from "../server_timing.mjs";

function startTestServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

test("ResponseCache enforces TTL expiry, single-flight coalescing, null preservation, and non-caching of errors", async () => {
  let fakeNow = 1000;
  const cache = new ResponseCache({ maxEntries: 10, now: () => fakeNow });

  let computeCalls = 0;
  const concurrent = await Promise.all(
    Array.from({ length: 10 }, () =>
      cache.getOrCompute("k1", {
        ttlMs: 5000,
        compute: async () => {
          computeCalls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { data: { wan_latency_ms: null, clients: 42 } };
        },
      })
    )
  );
  assert.equal(computeCalls, 1);
  assert.equal(concurrent.filter((r) => r.cacheStatus === "MISS").length, 1);
  assert.equal(concurrent.filter((r) => r.cacheStatus === "COALESCED").length, 9);

  // Subsequent hit preserves null cleanly
  const hit = await cache.getOrCompute("k1", {
    ttlMs: 5000,
    compute: async () => {
      throw new Error("Should not recompute on cache hit");
    },
  });
  assert.equal(hit.cacheStatus, "HIT");
  assert.equal(JSON.parse(hit.entry.jsonBuf.toString("utf8")).data.wan_latency_ms, null);

  // Expiry forces fresh recompute
  fakeNow += 6000;
  const afterExpiry = await cache.getOrCompute("k1", {
    ttlMs: 5000,
    compute: async () => ({ data: { ok: true } }),
  });
  assert.equal(afterExpiry.cacheStatus, "MISS");

  // Errors are never cached
  const errRes = await cache.getOrCompute("err-key", {
    ttlMs: 5000,
    compute: async () => ({ statusCode: 502, payload: { error: "upstream error" } }),
  });
  assert.equal(errRes.entry.statusCode, 502);
  assert.equal(cache.get("err-key"), null);
  assert.equal(cache.getStats().errors_skipped >= 1, true);
});

test("Server HTTP handler serves ETag/304, Server-Timing, collector snapshots without live UniFi calls, and performance diagnostics", async () => {
  const store = new HistoryStore(":memory:");
  const cache = new ResponseCache();
  const tracker = new PerformanceTracker({ slowThresholdMs: 300, enableLoopMonitor: false });

  let liveCalls = 0;
  const fakeCollector = {
    running: true,
    latestSites: {
      observedAt: "2026-12-14T05:00:00.000Z",
      rawSites: [{ id: "site-1", name: "Hospital", internalReference: "default" }],
      sites: [{ id: "site-1", name: "Hospital", description: null }],
    },
    latestSnapshots: new Map([
      [
        "site-1",
        {
          siteId: "site-1",
          observedAt: "2026-12-14T05:00:00.000Z",
          devices: [
            {
              id: "gw-1",
              name: "UDM Pro Max",
              model: "UDM-Pro-Max",
              role: "gateway",
              state: "online",
              cpu_pct: null,
              mem_pct: 48.2,
              uptime_seconds: 12000,
            },
          ],
          clients: [],
          networks: [],
          networksSupported: true,
          overview: {
            wan_rx_bps: 12_500_000,
            wan_tx_bps: 3_200_000,
            wan_latency_ms: null,
            wan_loss_pct: null,
            total_devices: 1,
            online_devices: 1,
            offline_devices: 0,
            connected_clients: 0,
            sensor_rate_pps: null,
            sensor_interface_state: "not_configured",
            observed_at: "2026-12-14T05:00:00.000Z",
            networks_supported: true,
          },
        },
      ],
    ]),
    getHealth: () => ({ running: true, stale: false, last_successful_collection_at: "2026-12-14T05:00:00.000Z" }),
  };

  const handler = createRequestHandler({
    store,
    collector: fakeCollector,
    responseCache: cache,
    perfTracker: tracker,
    allowLegacyHeaderAuthForTests: true,
    getClient: () => {
      liveCalls += 1;
      throw new Error("Should not hit live UniFi API when collector snapshot exists");
    },
  });

  const { server, baseUrl } = await startTestServer(handler);
  const authHeaders = { "X-User-Role": "administrator" };
  try {
    const r1 = await fetch(`${baseUrl}/api/v1/overview?range=1h&site_id=default`, { headers: authHeaders });
    assert.equal(r1.status, 200);
    const serverTiming = r1.headers.get("server-timing") || "";
    assert.match(serverTiming, /db;dur=/);
    assert.match(serverTiming, /unifi;dur=0\.0/);
    assert.match(serverTiming, /total;dur=/);
    const etag = r1.headers.get("etag");
    assert.ok(etag);
    const body1 = await r1.json();
    assert.equal(body1.data.wan_latency_ms, null);
    assert.equal(liveCalls, 0);

    // Conditional request matches ETag -> 304 Not Modified
    const r2 = await fetch(`${baseUrl}/api/v1/overview?range=1h&site_id=default`, {
      headers: { ...authHeaders, "If-None-Match": etag },
    });
    assert.equal(r2.status, 304);
    assert.equal((await r2.text()).length, 0);
    assert.equal(liveCalls, 0);

    // Diagnostics performance endpoint reflects recorded route timings & SQLite PRAGMA
    const perfRes = await fetch(`${baseUrl}/api/v1/diagnostics/performance`, { headers: authHeaders });
    assert.equal(perfRes.status, 200);
    const perfJson = await perfRes.json();
    assert.ok(perfJson.data.routes.some((r) => r.route === "GET /api/v1/overview"));
    assert.ok(["wal", "memory"].includes(perfJson.data.sqlite.journal_mode));
    assert.equal(perfJson.data.cache.hits >= 1, true);
  } finally {
    tracker.close();
    server.close();
    store.close();
  }
});
