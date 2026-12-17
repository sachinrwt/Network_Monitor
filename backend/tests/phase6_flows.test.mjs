import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ScheduledCollector } from "../collector.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import {
  FlowSyncManager,
  formatSystemLogMessage,
  normalizeTrafficFlow,
} from "../flow_sync.mjs";
import { createRequestHandler } from "../server.mjs";

test("normalizeTrafficFlow and formatSystemLogMessage map v2 payloads accurately", () => {
  const apps = new Map([[195, "Google Services"]]);
  const cats = new Map([[20, "Web / Cloud"]]);

  const flow = normalizeTrafficFlow(
    {
      id: "flow-abc",
      action: "allowed",
      direction: "outgoing",
      protocol: "UDP",
      service: "HTTPS",
      risk: "low",
      count: 1,
      duration_milliseconds: 5000,
      time: 1796719573811,
      application: { app: 195, cat: 20 },
      destination: { ip: "142.251.153.120", port: 443, domains: ["ssl.gstatic.com"], region: "US", zone_name: "External" },
      source: { mac: "74:27:EA:00:4F:50", ip: "172.17.24.249", client_name: "Hrish-HR" },
      out: { network_name: "TATA" },
      policies: [{ name: "Allow All Traffic" }],
      traffic_data: { bytes_rx: 6372, bytes_tx: 5190, packets_rx: 15, packets_tx: 12 },
    },
    "default",
    { appNames: apps, catNames: cats, fallbackIso: "2026-12-08T00:00:00Z" }
  );

  assert.equal(flow.flow_id, "flow-abc");
  assert.equal(flow.app_name, "Google Services");
  assert.equal(flow.category_name, "Web / Cloud");
  assert.equal(flow.dst_domain, "ssl.gstatic.com");
  assert.equal(flow.wan_network, "TATA");
  assert.equal(flow.rx_bytes, 6372);
  assert.equal(flow.tx_bytes, 5190);

  // Flow missing traffic_data keeps rx_bytes/tx_bytes as null (Not collected)
  const noBytes = normalizeTrafficFlow(
    { id: "flow-nb", action: "blocked", source: { mac: "aa:bb:cc:dd:ee:ff" }, destination: { ip: "1.1.1.1" } },
    "default",
    { appNames: apps, catNames: cats, fallbackIso: "2026-12-08T00:00:00Z" }
  );
  assert.equal(noBytes.rx_bytes, null);
  assert.equal(noBytes.tx_bytes, null);

  const msg = formatSystemLogMessage({
    message_raw: "{CLIENT} connected to {WLAN} on {DEVICE}. IP: {IP}",
    parameters: {
      CLIENT: { name: "iPhone" },
      WLAN: { name: "SCEH 2.0" },
      DEVICE: { name: "Peads F1" },
      IP: { name: "172.17.24.226" },
    },
  });
  assert.equal(msg, "iPhone connected to SCEH 2.0 on Peads F1. IP: 172.17.24.226");

  // Verify UniFi 24-bit shifted DPI ID resolution ((category_id << 16) | app_id) prevents App #N & collisions
  const shiftedApps = new Map([
    [3, "ICQ"],
    [(24 << 16) | 3, "Facebook"],
    [(17 << 16) | 140, "Sharepoint"],
    [(4 << 16) | 112, "Youtube"],
    [(9 << 16) | 2, "NTP"],
  ]);
  const fb = normalizeTrafficFlow(
    { id: "flow-fb", application: { cat: 24, app: 3 }, source: { mac: "aa:bb:cc:00:00:01" }, destination: { ip: "1.2.3.4" } },
    "default",
    { appNames: shiftedApps, catNames: new Map([[24, "Social networks"]]), fallbackIso: "2026-12-08T00:00:00Z" }
  );
  assert.equal(fb.app_name, "Facebook");
  const sp = normalizeTrafficFlow(
    { id: "flow-sp", application: { cat: 17, app: 140 }, source: { mac: "aa:bb:cc:00:00:01" }, destination: { ip: "1.2.3.4" } },
    "default",
    { appNames: shiftedApps, catNames: new Map([[17, "Business tools"]]), fallbackIso: "2026-12-08T00:00:00Z" }
  );
  assert.equal(sp.app_name, "Sharepoint");
});

test("backfillDpiNames resolves historical App #N rows via (category_id << 16) | app_id", () => {
  const store = new HistoryStore(":memory:");
  try {
    store.insertTrafficFlows([
      {
        flow_id: "hist-140",
        site_id: "default",
        observed_at_utc: new Date().toISOString(),
        app_id: 140,
        app_name: "App #140",
        category_id: 17,
        category_name: "Category #17",
        dst_domain: "onedrive.cloud.microsoft",
        rx_bytes: 5000,
        tx_bytes: 1000,
      },
      {
        flow_id: "hist-2",
        site_id: "default",
        observed_at_utc: new Date().toISOString(),
        app_id: 2,
        app_name: "App #2",
        category_id: 9,
        category_name: "Category #9",
        dst_domain: "pool.ntp.org",
        rx_bytes: 1200,
        tx_bytes: 400,
      },
    ]);
    store.upsertDpiCatalog({
      categories: [
        { id: 17, name: "Business tools" },
        { id: 9, name: "Management tools and protocols" },
      ],
      applications: [
        { id: (17 << 16) | 140, name: "Sharepoint" },
        { id: (9 << 16) | 2, name: "NTP" },
      ],
    });
    const res = store.queryFlowApplications({
      from: new Date(Date.now() - 3600_000).toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
    });
    assert.equal(res.apps.find((a) => a.app_id === 140)?.app_name, "Sharepoint");
    assert.equal(res.apps.find((a) => a.app_id === 2)?.app_name, "NTP");
    assert.equal(res.websites[0].domain, "onedrive.cloud.microsoft");

    // Verify sceh.eyesmartemr.in is promoted out of SSL/TLS into its own separate application without double-counting
    store.insertTrafficFlows([
      {
        flow_id: "emr-1",
        site_id: "default",
        observed_at_utc: new Date().toISOString(),
        app_id: 185,
        app_name: "SSL/TLS",
        category_id: 20,
        category_name: "Network protocols",
        dst_domain: "sceh.eyesmartemr.in",
        rx_bytes: 90000,
        tx_bytes: 10000,
      },
      {
        flow_id: "ssl-other",
        site_id: "default",
        observed_at_utc: new Date().toISOString(),
        app_id: 185,
        app_name: "SSL/TLS",
        category_id: 20,
        category_name: "Network protocols",
        dst_domain: "yandex.com",
        rx_bytes: 5000,
        tx_bytes: 1000,
      },
    ]);
    store.upsertDpiCatalog({
      categories: [{ id: 20, name: "Network protocols" }],
      applications: [{ id: (20 << 16) | 185, name: "SSL/TLS" }],
    });
    const res2 = store.queryFlowApplications({
      from: new Date(Date.now() - 3600_000).toISOString(),
      to: new Date(Date.now() + 60_000).toISOString(),
    });
    const emrApp = res2.apps.find((a) => a.app_name === "EyeSmart EMR (sceh.eyesmartemr.in)");
    const sslApp = res2.apps.find((a) => a.app_name === "SSL/TLS");
    assert.equal(emrApp.total_bytes, 100000);
    assert.equal(sslApp.total_bytes, 6000);
    assert.equal(res2.categories.find((c) => c.category_name === "Healthcare / Clinical")?.total_bytes, 100000);
  } finally {
    store.close();
  }
});

test("FlowSyncManager deduplicates flows, enforces retention/maxRows cap, evaluates alert rules, and serves Phase 6 HTTP routes", async () => {
  const store = new HistoryStore(":memory:");
  const nowMs = Date.now();
  const oldMs = nowMs - 10 * 86400 * 1000; // 10 days old (beyond 7d retention)

  store.upsertDpiCatalog({
    categories: [{ id: 20, name: "Web / Cloud" }],
    applications: [{ id: 195, name: "Google Services" }],
    syncedAt: new Date(nowMs).toISOString(),
  });

  // Seed an offline device so device_offline rule fires
  store.upsertSites([{ id: "default", name: "Default" }], new Date(nowMs).toISOString());
  store.upsertDevices(
    [{ id: "dev-off", name: "B-Block", model: "U6 LR", role: "ap", ip: "172.17.24.99", state: "offline" }],
    "default",
    new Date(nowMs).toISOString()
  );

  // Lower blocked_flow_spike threshold to 2 for test
  store.updateAlertRule({ rule_id: "blocked_flow_spike", threshold_value: 2 });

  const mockLocal = {
    getHealth: async () => [{ subsystem: "wan", status: "ok", "rx_bytes-r": 5000000, "tx_bytes-r": 800000, num_user: 100 }],
    getTrafficFlowStats: async () => ({
      top_all_traffic_by_application: [{ application_id: 195, category_id: 20, bytes: 900000 }],
      top_all_count_by_client: [{ client_mac: "aa:bb:cc:00:00:01", client_name: "Host1", count: 12 }],
      top_all_count_by_destination: [{ destination: "ssl.gstatic.com", count: 12, mostFrequentRegion: "US" }],
      top_blocked_count_by_client: [],
      top_blocked_count_by_policy: [],
      all_count_by_region: { US: 12 },
    }),
    getTrafficFlows: async ({ timestampFrom }) =>
      [
        {
          id: "f-old",
          action: "allowed",
          time: oldMs,
          application: { app: 195, cat: 20 },
          source: { mac: "aa:bb:cc:00:00:01", ip: "172.17.24.10", client_name: "Host1" },
          destination: { ip: "142.251.153.120", port: 443 },
          traffic_data: { bytes_rx: 100, bytes_tx: 50 },
        },
        {
          id: "f-blk-1",
          action: "blocked",
          time: nowMs - 10_000,
          application: { app: 195, cat: 20 },
          source: { mac: "aa:bb:cc:00:00:02", ip: "172.17.24.11", client_name: "BlockedHost" },
          destination: { ip: "1.2.3.4", port: 443 },
          traffic_data: { bytes_rx: 500, bytes_tx: 300 },
        },
        {
          id: "f-blk-2",
          action: "blocked",
          time: nowMs - 5_000,
          application: { app: 195, cat: 20 },
          source: { mac: "aa:bb:cc:00:00:02", ip: "172.17.24.11", client_name: "BlockedHost" },
          destination: { ip: "1.2.3.5", port: 443 },
          traffic_data: { bytes_rx: 700, bytes_tx: 400 },
        },
        {
          id: "f-ok-1",
          action: "allowed",
          time: nowMs - 2_000,
          application: { app: 195, cat: 20 },
          source: { mac: "aa:bb:cc:00:00:01", ip: "172.17.24.10", client_name: "Host1" },
          destination: { ip: "8.8.8.8", port: 443, domains: ["dns.google"] },
          traffic_data: { bytes_rx: 4000, bytes_tx: 1000 },
        },
      ].filter((f) => f.time >= timestampFrom || f.id === "f-old" && timestampFrom < nowMs - 120_000),
    getSystemLog: async () => [
      {
        id: "sys-1",
        timestamp: nowMs - 3_000,
        category: "CLIENT_DEVICES",
        event: "CLIENT_CONNECTED_WIRELESS",
        severity: "LOW",
        title_raw: "WiFi Client Connected",
        message_raw: "{CLIENT} connected",
        parameters: { CLIENT: { name: "Host1" } },
      },
    ],
  };

  const flowSync = new FlowSyncManager({
    getLocalClient: () => ({ client: mockLocal, siteId: "default" }),
    store,
    retentionDays: 7,
    maxRows: 100,
    maxRetries: 0,
    now: () => new Date(nowMs),
  });

  try {
    const r1 = await flowSync.syncOnce();
    assert.equal(r1.status, "ok");
    assert.equal(r1.flowsInserted, 4);
    assert.equal(r1.flowsPruned, 1); // f-old (10d) pruned by 7d retention!
    assert.equal(r1.syslogInserted, 1);
    assert.equal(r1.alertsTriggered, 2); // device_offline + blocked_flow_spike

    // Second sync with same IDs inserts 0 duplicate flows
    const r2 = await flowSync.syncOnce();
    assert.equal(r2.flowsInserted, 0);

    const collector = new ScheduledCollector({ getClient: () => { throw new Error("Unused"); }, store });
    const handler = createRequestHandler({ store, collector, flowSync, allowLegacyHeaderAuthForTests: true });
    const srv = http.createServer(handler);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${srv.address().port}`;

    const authHeaders = { "X-User-Role": "administrator" };
    try {
      const flowsRes = await (await fetch(`${base}/api/v1/traffic/flows?range=1h&action=blocked`, { headers: authHeaders })).json();
      assert.equal(flowsRes.data.length, 2);

      const ttRes = await (await fetch(`${base}/api/v1/traffic/top-talkers?range=1h`, { headers: authHeaders })).json();
      assert.equal(ttRes.data.client_traffic_available, true);
      assert.equal(ttRes.data.clients[0].hostname, "Host1");
      assert.equal(ttRes.data.clients[0].rx_bytes, 4000);

      const appsRes = await (await fetch(`${base}/api/v1/traffic/applications?range=1h`, { headers: authHeaders })).json();
      assert.equal(appsRes.data.usage_available, true);
      assert.equal(appsRes.data.applications[0].app_name, "Google Services");

      const sysRes = await (await fetch(`${base}/api/v1/security/system-log?range=24h`, { headers: authHeaders })).json();
      assert.equal(sysRes.data.length, 1);
      assert.equal(sysRes.data[0].message, "Host1 connected");

      const alertsRes = await (await fetch(`${base}/api/v1/alerts`, { headers: authHeaders })).json();
      assert.equal(alertsRes.data.length, 2);

      const ackRes = await (
        await fetch(`${base}/api/v1/alerts`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...authHeaders },
          body: JSON.stringify({ id: alertsRes.data[0].id, status: "acknowledged", owner: "NetOps" }),
        })
      ).json();
      assert.equal(ackRes.data.find((a) => a.id === alertsRes.data[0].id).status, "acknowledged");
    } finally {
      srv.close();
    }
  } finally {
    store.close();
  }
});
