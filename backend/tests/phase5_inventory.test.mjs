import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ScheduledCollector } from "../collector.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import {
  buildTopologyGraph,
  normalizeLocalClients,
  normalizeLocalDevices,
  normalizeLocalNetworks,
} from "../inventory.mjs";
import { InventorySyncManager } from "../inventory_sync.mjs";
import { createRequestHandler } from "../server.mjs";
import { UniFiLocalClient } from "../unifi_local.mjs";

test("UniFiLocalClient logs in, mutex-guards concurrent 401 re-auth, and probes capabilities", async () => {
  let loginCount = 0;
  let force401Once = true;

  const mockController = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");

    if (u.pathname === "/api/auth/login") {
      loginCount += 1;
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": `TOKEN=sess-${loginCount}; Path=/; HttpOnly`,
        "X-CSRF-Token": `csrf-${loginCount}`,
      });
      res.end(JSON.stringify({ unique_id: "local-1" }));
      return;
    }

    if (force401Once && u.pathname.includes("stat/device")) {
      force401Once = false;
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ meta: { rc: "error", msg: "api.err.LoginRequired" } }));
      return;
    }

    if (u.pathname.endsWith("/stat/device")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              _id: "d1",
              mac: "74:ac:b9:11:22:01",
              type: "udm",
              model: "UDMPROMAX",
              name: "Core-UDM",
              state: 1,
              port_table: [{ port_idx: 1, up: true, speed: 1000 }],
              lldp_table: [],
            },
          ],
        })
      );
      return;
    }

    if (u.pathname.endsWith("/stat/topology")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ meta: { rc: "error" } }));
      return;
    }

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [] }));
  });

  await new Promise((resolve) => mockController.listen(0, "127.0.0.1", resolve));
  const port = mockController.address().port;

  try {
    const client = new UniFiLocalClient({
      baseUrl: `http://127.0.0.1:${port}`,
      username: "monitor",
      password: "secret",
      site: "default",
    });

    await client.login();
    assert.equal(loginCount, 1);

    // Concurrent calls hitting 401 should trigger only ONE re-login via mutex
    const results = await Promise.all([
      client.getDevices(),
      client.getDevices(),
      client.getDevices(),
    ]);
    assert.equal(results.length, 3);
    assert.equal(loginCount, 2);

    const caps = await client.probeCapabilities();
    const devCap = caps.find((c) => c.endpoint === "stat/device");
    const topoCap = caps.find((c) => c.endpoint === "stat/topology");
    assert.equal(devCap.available, true);
    assert.equal(devCap.has_port_table, true);
    assert.equal(topoCap.available, false);
    assert.equal(topoCap.http_status, 404);
  } finally {
    mockController.close();
  }
});

test("buildTopologyGraph supports uplink fallback without LLDP and handles cycles safely", () => {
  const devices = [
    { device_id: "gw", mac: "00:00:00:00:00:01", role: "gateway", name: "GW", is_online: 1 },
    { device_id: "sw", mac: "00:00:00:00:00:02", role: "switch", name: "SW", is_online: 1 },
    { device_id: "ap", mac: "00:00:00:00:00:03", role: "ap", name: "AP", is_online: 1 },
  ];
  const uplinks = [
    { device_id: "sw", upstream_device: "gw", upstream_port: 11, uplink_type: "wire", uplink_speed_mbps: 10000 },
    { device_id: "ap", upstream_device: "sw", upstream_port: 4, uplink_type: "wire", uplink_speed_mbps: 1000 },
  ];

  // Zero LLDP data -> falls back cleanly to uplinks
  const topo = buildTopologyGraph({ devices, uplinks, lldpNeighbors: [], clientCountsByMac: { "00:00:00:00:00:03": 12 } });
  assert.equal(topo.roots.length, 1);
  assert.equal(topo.roots[0].children[0].children[0].client_count, 12);
  assert.equal(topo.cycles_detected.length, 0);

  // Disconnected cycle: c1 <-> c2
  const cyclic = buildTopologyGraph({
    devices: [
      { device_id: "c1", mac: "aa:01", role: "switch", name: "C1", is_online: 1 },
      { device_id: "c2", mac: "aa:02", role: "switch", name: "C2", is_online: 1 },
    ],
    uplinks: [
      { device_id: "c1", upstream_device: "c2" },
      { device_id: "c2", upstream_device: "c1" },
    ],
    lldpNeighbors: [],
  });
  assert.equal(cyclic.orphans.length, 2);
});

test("InventorySyncManager is idempotent, tracks AP/VLAN moves, and preserves networks on partial failure", async () => {
  const store = new HistoryStore(":memory:");
  let failNetworks = false;
  let clientApMac = "74:ac:b9:11:22:41";
  let clientVlan = 10;
  let tick = 0;

  const mockLocal = {
    getDevices: async () => [
      {
        _id: "gw-1",
        mac: "74:ac:b9:11:22:01",
        type: "udm",
        model: "UDMPROMAX",
        name: "Core-UDM",
        ip: "172.17.30.1",
        state: 1,
        version: "4.1.13",
        port_table: [{ port_idx: 1, name: "Port 1", up: true, speed: 1000 }],
        lldp_table: [],
      },
      {
        _id: "ap-1",
        mac: "74:ac:b9:11:22:41",
        type: "uap",
        model: "U6LR",
        name: "AP-1",
        ip: "172.17.30.21",
        state: 1,
        uplink: { uplink_mac: "74:ac:b9:11:22:01", uplink_remote_port: 1, type: "wire", speed: 1000 },
      },
      {
        _id: "ap-2",
        mac: "74:ac:b9:11:22:42",
        type: "uap",
        model: "U6LR",
        name: "AP-2",
        ip: "172.17.30.22",
        state: 1,
        uplink: { uplink_mac: "74:ac:b9:11:22:01", uplink_remote_port: 2, type: "wire", speed: 1000 },
      },
    ],
    getSysInfo: async () => [],
    getNetworks: async () => {
      if (failNetworks) throw new Error("Simulated rest/networkconf 500");
      return [
        {
          _id: "net-10",
          name: "Staff",
          purpose: "corporate",
          vlan_enabled: true,
          vlan: 10,
          ip_subnet: "10.10.10.1/24",
          dhcpd_enabled: true,
          dhcpd_start: "10.10.10.50",
          dhcpd_stop: "10.10.10.200",
        },
      ];
    },
    getActiveClients: async () => [
      {
        mac: "aa:bb:cc:dd:ee:01",
        hostname: "nurse-tab",
        ap_mac: clientApMac,
        vlan: clientVlan,
        network_id: "net-10",
        is_wired: false,
        signal: -58,
      },
    ],
    getAllKnownClients: async () => [],
  };

  const sync = new InventorySyncManager({
    getLocalClient: () => ({ client: mockLocal, siteId: "default" }),
    store,
    maxRetries: 0,
    now: () => new Date(Date.parse("2026-12-08T08:00:00Z") + tick++ * 60_000),
  });

  try {
    // Run 1 & Run 2 with identical data -> zero duplicate rows & no extra changes
    const r1 = await sync.syncOnce();
    assert.equal(r1.status, "ok");
    const changeCountAfterR1 = store.queryInventoryChanges().length;

    const r2 = await sync.syncOnce();
    assert.equal(r2.status, "ok");
    assert.equal(store.queryInventoryChanges().length, changeCountAfterR1);

    // Client moves AP and changes VLAN -> change log records moved_ap and vlan_changed
    clientApMac = "74:ac:b9:11:22:42";
    clientVlan = 20;
    const r3 = await sync.syncOnce();
    assert.equal(r3.status, "ok");

    const changes = store.queryInventoryChanges();
    assert.ok(changes.some((c) => c.change_type === "moved_ap"));
    assert.ok(changes.some((c) => c.change_type === "vlan_changed"));

    // Partial failure on networks preserves previously stored network_inventory
    failNetworks = true;
    const r4 = await sync.syncOnce();
    assert.equal(r4.status, "partial");
    assert.equal(store.queryInventoryNetworks("default").length, 1);

    // HTTP endpoints check
    const collector = new ScheduledCollector({ getClient: () => { throw new Error("Unused"); }, store });
    const handler = createRequestHandler({ store, collector, inventorySync: sync, allowLegacyHeaderAuthForTests: true });
    const srv = http.createServer(handler);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${srv.address().port}`;
    const authHeaders = { "X-User-Role": "administrator" };
    try {
      const summary = await (await fetch(`${base}/api/v1/inventory/summary`, { headers: authHeaders })).json();
      assert.equal(summary.data.devices.total, 3);
      assert.equal(summary.data.vlans, 1);

      const topo = await (await fetch(`${base}/api/v1/inventory/topology`, { headers: authHeaders })).json();
      assert.equal(topo.data.roots.length, 1);
      assert.equal(topo.data.roots[0].children.length, 2);

      const detail = await (await fetch(`${base}/api/v1/inventory/devices/gw-1`, { headers: authHeaders })).json();
      assert.equal(detail.data.ports.length, 1);
    } finally {
      srv.close();
    }
  } finally {
    store.close();
  }
});
