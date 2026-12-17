import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { FlowSyncManager } from "../flow_sync.mjs";
import { PacketCaptureManager } from "../packet_capture.mjs";
import { formatCsvReport, formatCsvReportInMb, normalizeFirewallPolicy } from "../security.mjs";
import { createRequestHandler } from "../server.mjs";

test("normalizeFirewallPolicy and formatCsvReport sanitize formulas and map fields", () => {
  const pol = normalizeFirewallPolicy(
    {
      _id: "pol-1",
      name: "Block Guest to LAN",
      action: "block",
      enabled: true,
      predefined: false,
      index: 10001,
      ip_version: "IPV4",
      protocol: "tcp_udp",
      connection_state_type: "ALL",
      logging: true,
      source: { zone_id: "z-guest", matching_target: "NET" },
      destination: { zone_id: "z-lan", matching_target: "ANY" },
      schedule: { mode: "ALWAYS" },
    },
    "default",
    "2026-12-09T10:00:00.000Z"
  );
  assert.equal(pol.policy_id, "pol-1");
  assert.equal(pol.action, "BLOCK");
  assert.equal(pol.logging, 1);
  assert.equal(pol.predefined, 0);

  const csv = formatCsvReport(
    [
      { key: "name", label: "Name" },
      { key: "val", label: "Value" },
    ],
    [
      { name: '=cmd|"evil"', val: 'normal, "quoted"' },
      { name: "+1234", val: "-5" },
    ]
  );
  assert.match(csv, /^Name,Value/);
  assert.match(csv, /"'=cmd\|""evil"""/);
  assert.match(csv, /"normal, ""quoted"""/);
  assert.match(csv, /'\+1234,'-5/);
});

test("Phase 8 HTTP endpoints serve Security Posture, Protocols, DNS/TLS, Conversations, CSV Reports & Admin Governance", async () => {
  const store = new HistoryStore(":memory:");
  const fixedNow = new Date();

  const mockLocalClient = {
    getHealth: async () => [],
    getTrafficFlowStats: async () => ({}),
    getTrafficFlows: async () => [
      {
        id: "fl-allow-1",
        time: fixedNow.getTime() - 10_000,
        action: "ALLOWED",
        direction: "outgoing",
        protocol: "TCP",
        service: "HTTPS",
        risk: "low",
        source: { mac: "aa:11:22:33:44:55", ip: "172.17.25.10", client_name: "OPD-PC" },
        destination: { ip: "142.250.190.4", port: 443, domains: ["mail.google.com"], region: "US" },
        out: { network_name: "TATA" },
        application: { app: 195, cat: 20 },
        policies: [{ name: "Allow All Traffic" }],
        duration_milliseconds: 12000,
        traffic_data: { bytes_rx: 40000, bytes_tx: 8000, packets_rx: 40, packets_tx: 20 },
      },
      {
        id: "fl-block-1",
        time: fixedNow.getTime() - 5_000,
        action: "BLOCKED",
        direction: "outgoing",
        protocol: "UDP",
        service: "DNS",
        risk: "medium",
        source: { mac: "aa:11:22:33:44:55", ip: "172.17.25.10", client_name: "OPD-PC" },
        destination: { ip: "8.8.4.4", port: 53, domains: ["blocked.telemetry.net"], region: "US" },
        out: { network_name: "TATA" },
        policies: [{ name: "Block External DNS" }],
        duration_milliseconds: 1000,
        traffic_data: { bytes_rx: 200, bytes_tx: 150, packets_rx: 1, packets_tx: 1 },
      },
    ],
    getSystemLog: async () => [
      {
        id: "evt-sec-1",
        time: fixedNow.getTime() - 2_000,
        category: "SECURITY",
        subcategory: "FIREWALL",
        key: "FIREWALL_BLOCK",
        severity: "medium",
        title: "Blocked Traffic",
        message_raw: "Traffic blocked by firewall policy.",
      },
    ],
    getFirewallPolicies: async () => [
      {
        _id: "pol-custom-1",
        name: "Block External DNS",
        action: "BLOCK",
        enabled: true,
        predefined: false,
        index: 10000,
        ip_version: "IPV4",
        protocol: "udp",
        logging: true,
        source: { zone_id: "lan", matching_target: "ANY" },
        destination: { zone_id: "wan", matching_target: "ANY" },
        schedule: { mode: "ALWAYS" },
      },
    ],
  };

  const flowSync = new FlowSyncManager({
    getLocalClient: () => ({ client: mockLocalClient, siteId: "default" }),
    store,
    now: () => fixedNow,
  });

  const pcm = new PacketCaptureManager({
    store,
    captureDir: `${process.env.TEMP || "/tmp"}/unifi-phase8-test-${Date.now()}`,
  });

  try {
    await flowSync.syncOnce();

    // Seed packet_metadata DNS & TLS records to verify correlation
    store.replaceSessionPackets("cap-seed-1", [
      {
        frame_no: 1,
        timestamp_utc: new Date(fixedNow.getTime() - 5_000).toISOString(),
        src_ip: "172.17.25.10",
        dst_ip: "172.17.24.5",
        src_port: 54000,
        dst_port: 53,
        protocol: "DNS",
        length_bytes: 72,
        orig_length_bytes: 72,
        truncated: false,
        vlan_id: 20,
        info: "Standard query A mail.google.com",
        layers: [],
        byte_offset: 24,
        captured_len: 72,
      },
    ]);

    const handler = createRequestHandler({
      store,
      collector: { running: false, intervals: { wanSec: 15, metricsSec: 30, inventorySec: 300 }, getHealth: () => ({}) },
      flowSync,
      packetCapture: pcm,
      allowLegacyHeaderAuthForTests: true,
      getLocalClient: () => ({ client: mockLocalClient, siteId: "default" }),
    });
    const srv = http.createServer(handler);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${srv.address().port}`;

    const authHeaders = { "X-User-Role": "administrator" };
    try {
      const posture = await (await fetch(`${base}/api/v1/security/posture?range=24h`, { headers: authHeaders })).json();
      assert.equal(posture.data.summary.total_policies, 1);
      assert.equal(posture.data.summary.blocked_flows, 1);
      assert.equal(posture.data.blocked_by_policy[0].policy_name, "Block External DNS");
      assert.equal(posture.data.security_events.length, 1);

      const protocols = await (await fetch(`${base}/api/v1/traffic/protocols?range=24h`, { headers: authHeaders })).json();
      assert.equal(protocols.data.available, true);
      assert.equal(protocols.data.items.length, 2);

      const dnsTls = await (await fetch(`${base}/api/v1/investigation/dns-tls?range=24h`, { headers: authHeaders })).json();
      assert.equal(dnsTls.data.flow_domains.length, 2);
      assert.equal(dnsTls.data.packet_dns_tls.length, 1);
      assert.match(dnsTls.data.packet_dns_tls[0].info, /mail\.google\.com/);

      const convs = await (await fetch(`${base}/api/v1/conversations?range=24h`, { headers: authHeaders })).json();
      assert.equal(convs.data.length, 2);
      assert.equal(convs.data[0].app_protocol, "App #195");

      const csvRes = await fetch(`${base}/api/v1/reports/generate?type=security_blocked&range=24h&format=csv`, { headers: authHeaders });
      assert.equal(csvRes.status, 200);
      assert.match(csvRes.headers.get("content-type"), /text\/csv/);
      const csvText = await csvRes.text();
      assert.match(csvText, /blocked\.telemetry\.net/);
      assert.match(csvText, /RX \(MB\),TX \(MB\)/);

      const jsonReport = await (await fetch(`${base}/api/v1/reports/generate?type=security_blocked&range=24h&format=json`, { headers: authHeaders })).json();
      assert.equal(jsonReport.data.rows[0].rx_bytes, 200);

      const mbCsv = formatCsvReportInMb(
        [
          { key: "app_name", label: "Application" },
          { key: "rx_bytes", label: "Download Bytes" },
          { key: "total_bytes", label: "Total Bytes" },
        ],
        [{ app_name: "EyeSmart", rx_bytes: 2_500_000, total_bytes: null }]
      );
      assert.match(mbCsv, /Application,Download \(MB\),Total \(MB\)/);
      assert.match(mbCsv, /EyeSmart,2\.50,/);

      const adminDenied = await fetch(`${base}/api/v1/admin/overview`, {
        headers: { "X-User-Role": "viewer" },
      });
      assert.equal(adminDenied.status, 403);

      const adminOk = await (
        await fetch(`${base}/api/v1/admin/overview`, {
          headers: { "X-User-Role": "administrator" },
        })
      ).json();
      assert.equal(adminOk.data.table_counts.firewall_policies, 1);
      assert.equal(adminOk.data.table_counts.traffic_flows, 2);

      // Test v2/clients/active counter delta tracking across 2 sync cycles + /api/v1/traffic/clients/first
      let activeRx = 10000;
      let activeTx = 2000;
      mockLocalClient.getV2ActiveClients = async () => [
        {
          mac: "aa:11:22:33:44:55",
          hostname: "OPD-PC",
          ip: "172.17.25.10",
          is_wired: true,
          rx_bytes: activeRx,
          tx_bytes: activeTx,
        },
      ];
      const t1 = new Date(Date.now() - 120_000);
      flowSync.now = () => t1;
      await flowSync.syncOnce();
      activeRx = 18500;
      activeTx = 3500;
      flowSync.now = () => new Date(t1.getTime() + 60_000);
      await flowSync.syncOnce();

      const clientDetail = await (
        await fetch(`${base}/api/v1/traffic/clients/first?range=1h`, { headers: authHeaders })
      ).json();
      assert.equal(clientDetail.data.available, true);
      assert.equal(clientDetail.data.client.mac, "aa:11:22:33:44:55");
      assert.equal(clientDetail.data.summary.has_counter_deltas, true);
      assert.equal(clientDetail.data.summary.counter_rx_bytes, 8500);
      assert.equal(clientDetail.data.summary.counter_tx_bytes, 1500);
      assert.ok(clientDetail.data.applications.length >= 1);
      assert.ok(clientDetail.data.recent_flows.length >= 1);
    } finally {
      srv.close();
    }
  } finally {
    store.close();
  }
});
