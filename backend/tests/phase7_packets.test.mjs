import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PassThrough } from "node:stream";
import { HistoryStore } from "../db/sqlite_store.mjs";
import {
  PacketCaptureManager,
  validateCaptureFilter,
  validateInterfaceName,
} from "../packet_capture.mjs";
import { parsePcapBuffer } from "../pcap_parser.mjs";
import { createRequestHandler } from "../server.mjs";

function buildIpv4Packet({ srcIp, dstIp, proto, payload, srcMac = [0, 1, 2, 3, 4, 5], dstMac = [6, 7, 8, 9, 10, 11], vlanId = null }) {
  const ethHdr = Buffer.alloc(vlanId !== null ? 18 : 14);
  Buffer.from(dstMac).copy(ethHdr, 0);
  Buffer.from(srcMac).copy(ethHdr, 6);
  if (vlanId !== null) {
    ethHdr.writeUInt16BE(0x8100, 12);
    ethHdr.writeUInt16BE(vlanId & 0x0fff, 14);
    ethHdr.writeUInt16BE(0x0800, 16);
  } else {
    ethHdr.writeUInt16BE(0x0800, 12);
  }

  const ipHdr = Buffer.alloc(20);
  ipHdr[0] = 0x45;
  ipHdr.writeUInt16BE(20 + payload.length, 2);
  ipHdr[8] = 64;
  ipHdr[9] = proto;
  srcIp.split(".").map(Number).forEach((b, i) => { ipHdr[12 + i] = b; });
  dstIp.split(".").map(Number).forEach((b, i) => { ipHdr[16 + i] = b; });

  return Buffer.concat([ethHdr, ipHdr, payload]);
}

function buildUdpSegment(srcPort, dstPort, appPayload) {
  const hdr = Buffer.alloc(8);
  hdr.writeUInt16BE(srcPort, 0);
  hdr.writeUInt16BE(dstPort, 2);
  hdr.writeUInt16BE(8 + appPayload.length, 4);
  return Buffer.concat([hdr, appPayload]);
}

function buildTcpSegment(srcPort, dstPort, appPayload, flags = 0x18) {
  const hdr = Buffer.alloc(20);
  hdr.writeUInt16BE(srcPort, 0);
  hdr.writeUInt16BE(dstPort, 2);
  hdr.writeUInt32BE(100, 4);
  hdr.writeUInt32BE(200, 8);
  hdr[12] = 0x50;
  hdr[13] = flags;
  hdr.writeUInt16BE(4096, 14);
  return Buffer.concat([hdr, appPayload]);
}

function buildDnsQuery(name) {
  const hdr = Buffer.alloc(12);
  hdr.writeUInt16BE(0xabcd, 0);
  hdr.writeUInt16BE(0x0100, 2);
  hdr.writeUInt16BE(1, 4);
  const labelBufs = [];
  for (const label of name.split(".")) {
    const b = Buffer.from(label, "utf8");
    labelBufs.push(Buffer.from([b.length]), b);
  }
  const trailer = Buffer.from([0, 0, 1, 0, 1]);
  return Buffer.concat([hdr, ...labelBufs, trailer]);
}

function buildTlsClientHelloSni(host) {
  const hostBuf = Buffer.from(host, "utf8");
  const sniExt = Buffer.alloc(9 + hostBuf.length);
  sniExt.writeUInt16BE(0, 0); // server_name ext
  sniExt.writeUInt16BE(5 + hostBuf.length, 2);
  sniExt.writeUInt16BE(3 + hostBuf.length, 4);
  sniExt[6] = 0;
  sniExt.writeUInt16BE(hostBuf.length, 7);
  hostBuf.copy(sniExt, 9);

  const hs = Buffer.alloc(46);
  hs[0] = 1; // ClientHello
  hs.writeUInt16BE(0x0303, 4); // TLS 1.2
  hs[38] = 0; // session id len = 0
  hs.writeUInt16BE(2, 39); // cipher suites len = 2
  hs.writeUInt16BE(0x1301, 41);
  hs[43] = 1; // compression len = 1
  hs[44] = 0; // null comp
  // Overwrite ext total length cleanly at bytes 44..45 wait -> reconstruct clean ClientHello:
  const bodyBeforeExt = Buffer.alloc(41);
  bodyBeforeExt.writeUInt16BE(0x0303, 0); // client version
  // 32 bytes random: [2..33]
  bodyBeforeExt[34] = 0; // sid len
  bodyBeforeExt.writeUInt16BE(2, 35); // cs len
  bodyBeforeExt.writeUInt16BE(0x1301, 37);
  bodyBeforeExt[39] = 1; // comp len
  bodyBeforeExt[40] = 0;
  const extTotal = Buffer.alloc(2);
  extTotal.writeUInt16BE(sniExt.length, 0);
  const hsPayload = Buffer.concat([bodyBeforeExt, extTotal, sniExt]);
  const hsHdr = Buffer.from([1, 0, (hsPayload.length >> 8) & 0xff, hsPayload.length & 0xff]);
  const recPayload = Buffer.concat([hsHdr, hsPayload]);
  const recHdr = Buffer.from([22, 3, 1, (recPayload.length >> 8) & 0xff, recPayload.length & 0xff]);
  return Buffer.concat([recHdr, recPayload]);
}

function buildPcapFile(packetsWithTs) {
  const gh = Buffer.alloc(24);
  gh.writeUInt32LE(0xa1b2c3d4, 0);
  gh.writeUInt16LE(2, 4);
  gh.writeUInt16LE(4, 6);
  gh.writeUInt32LE(65535, 16);
  gh.writeUInt32LE(1, 20); // Ethernet

  const chunks = [gh];
  for (const item of packetsWithTs) {
    const rec = Buffer.alloc(16);
    rec.writeUInt32LE(item.sec, 0);
    rec.writeUInt32LE(item.usec ?? 0, 4);
    rec.writeUInt32LE(item.frame.length, 8);
    rec.writeUInt32LE(item.origLen ?? item.frame.length, 12);
    chunks.push(rec, item.frame);
  }
  return Buffer.concat(chunks);
}

function buildPcapNgArpSample() {
  const shb = Buffer.alloc(28);
  shb.writeUInt32LE(0x0a0d0d0a, 0);
  shb.writeUInt32LE(28, 4);
  shb.writeUInt32LE(0x1a2b3c4d, 8);
  shb.writeUInt16LE(1, 12);
  shb.writeUInt32LE(28, 24);

  const idb = Buffer.alloc(20);
  idb.writeUInt32LE(0x00000001, 0);
  idb.writeUInt32LE(20, 4);
  idb.writeUInt16LE(1, 8);
  idb.writeUInt32LE(65535, 12);
  idb.writeUInt32LE(20, 16);

  const ethArp = Buffer.alloc(42);
  ethArp.fill(0xff, 0, 6);
  ethArp.writeUInt16BE(0x0806, 12);
  ethArp.writeUInt16BE(1, 20); // Request
  Buffer.from([172, 17, 25, 10]).copy(ethArp, 28);
  Buffer.from([172, 17, 24, 1]).copy(ethArp, 38);

  const paddedLen = (ethArp.length + 3) & ~3;
  const epbLen = 32 + paddedLen;
  const epb = Buffer.alloc(epbLen);
  epb.writeUInt32LE(0x00000006, 0);
  epb.writeUInt32LE(epbLen, 4);
  epb.writeUInt32LE(0, 8); // interface 0
  epb.writeUInt32LE(ethArp.length, 20);
  epb.writeUInt32LE(ethArp.length, 24);
  ethArp.copy(epb, 28);
  epb.writeUInt32LE(epbLen, epbLen - 4);

  return Buffer.concat([shb, idb, epb]);
}

test("parsePcapBuffer decodes PCAP (VLAN/DNS/HTTP/TLS SNI) and PCAPNG (ARP)", () => {
  const f1 = buildIpv4Packet({
    srcIp: "172.17.25.10",
    dstIp: "172.17.24.5",
    proto: 17,
    vlanId: 20,
    payload: buildUdpSegment(51000, 53, buildDnsQuery("pacs.hospital.org")),
  });
  const f2 = buildIpv4Packet({
    srcIp: "172.17.25.11",
    dstIp: "10.10.20.5",
    proto: 6,
    payload: buildTcpSegment(52000, 80, Buffer.from("GET /api/status HTTP/1.1\r\nHost: core.local\r\n\r\n")),
  });
  const f3 = buildIpv4Packet({
    srcIp: "172.17.25.12",
    dstIp: "142.250.190.4",
    proto: 6,
    payload: buildTcpSegment(53000, 443, buildTlsClientHelloSni("portal.hospital.org")),
  });

  const pcap = buildPcapFile([
    { sec: 1796800000, frame: f1 },
    { sec: 1796800001, frame: f2 },
    { sec: 1796800002, frame: f3 },
  ]);

  const parsed = parsePcapBuffer(pcap);
  assert.equal(parsed.format, "pcap");
  assert.equal(parsed.packets.length, 3);
  assert.equal(parsed.packets[0].protocol, "DNS");
  assert.equal(parsed.packets[0].vlan_id, 20);
  assert.match(parsed.packets[0].info, /pacs\.hospital\.org/);
  assert.equal(parsed.packets[1].protocol, "HTTP");
  assert.match(parsed.packets[1].info, /GET \/api\/status/);
  assert.equal(parsed.packets[2].protocol, "TLS");
  assert.match(parsed.packets[2].info, /portal\.hospital\.org/);

  const ngParsed = parsePcapBuffer(buildPcapNgArpSample());
  assert.equal(ngParsed.format, "pcapng");
  assert.equal(ngParsed.packets.length, 1);
  assert.equal(ngParsed.packets[0].protocol, "ARP");
  assert.match(ngParsed.packets[0].info, /172\.17\.24\.1/);

  assert.throws(() => parsePcapBuffer(Buffer.from("NOT_A_PCAP_FILE_HEADER_LONG_ENOUGH")), /Unsupported capture magic/);
});

test("validateCaptureFilter & validateInterfaceName block unsafe shell injection", () => {
  assert.equal(validateInterfaceName("br0.20"), "br0.20");
  assert.throws(() => validateInterfaceName("br0; rm -rf /"), /Invalid network interface/);

  const built = validateCaptureFilter({
    protocol: "tcp",
    srcIp: "172.17.25.0/24",
    dstPort: 443,
  });
  assert.equal(built, "tcp and src net 172.17.25.0/24 and dst port 443");

  assert.throws(() => validateCaptureFilter("tcp port 443; id"), /forbidden characters/);
  assert.throws(() => validateCaptureFilter("tcp port 99999"), /Disallowed BPF/);
});

test("PacketCaptureManager manages lifecycle, RBAC, download lock, dashboard Top Apps/Clients, and WAN bucket investigation", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unifi-phase7-test-"));
  const store = new HistoryStore(":memory:");

  // Seed fake interrupted session before creating manager to test restart recovery
  store.insertCaptureSession({
    session_id: "cap-orphan01",
    site_id: "default",
    source_id: "udm_ssh_tcpdump",
    interface_name: "br0",
    capture_filter: null,
    snaplen: 128,
    duration_limit_sec: 60,
    max_packets: 1000,
    max_bytes: 1000000,
    status: "running",
    started_at_utc: "2026-12-09T09:00:00.000Z",
    created_by: "admin",
    created_at_utc: "2026-12-09T09:00:00.000Z",
    updated_at_utc: "2026-12-09T09:00:00.000Z",
  });

  // Create dummy SSH key file so mock SSH source validates creds
  const dummyKeyPath = path.join(tmpDir, "id_ed25519");
  fs.writeFileSync(dummyKeyPath, "MOCK_KEY");
  const envFile = path.join(tmpDir, ".env");
  fs.writeFileSync(
    envFile,
    `UNIFI_HOST=https://172.17.30.1\nCAPTURE_SSH_HOST=172.17.30.1\nCAPTURE_SSH_USER=monitor\nCAPTURE_SSH_KEY_PATH=${dummyKeyPath}\n`
  );

  let sshReachable = false;
  const mockPcapBuf = buildPcapFile([
    {
      sec: 1796800000,
      frame: buildIpv4Packet({
        srcIp: "172.17.27.4",
        dstIp: "8.8.8.8",
        proto: 17,
        payload: buildUdpSegment(55000, 53, buildDnsQuery("example.org")),
      }),
    },
  ]);

  const mockSpawn = () => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.kill = () => {
      proc.emit("close", 0);
    };
    setImmediate(() => {
      proc.stdout.write(mockPcapBuf);
      proc.stdout.end();
      proc.emit("close", 0);
    });
    return proc;
  };

  const pcm = new PacketCaptureManager({
    store,
    captureDir: path.join(tmpDir, "captures"),
    envPath: envFile,
    tcpProbe: async () => ({ reachable: sshReachable, reason: sshReachable ? null : "ECONNREFUSED" }),
    spawnProcess: mockSpawn,
  });

  try {
    // 1. Orphan session marked incomplete on boot
    assert.equal(store.queryCaptureSession("cap-orphan01").status, "incomplete");

    // 2. Capabilities reflect refused SSH port honestly
    const capsUnavailable = await pcm.probeCapabilities();
    assert.equal(capsUnavailable.sources.find((s) => s.source_id === "udm_ssh_tcpdump").status, "unavailable");
    assert.equal(capsUnavailable.sources.find((s) => s.source_id === "pcap_import").status, "available");

    // 3. Starting live capture while SSH unavailable fails cleanly
    const sFail = pcm.createSession({ sourceId: "udm_ssh_tcpdump", interfaceName: "br0" });
    await assert.rejects(() => pcm.startSession(sFail.session_id), { statusCode: 503 });
    assert.equal(store.queryCaptureSession(sFail.session_id).status, "failed");

    // 4. Enable mock SSH, start capture -> streams PCAP, indexes packet
    sshReachable = true;
    const sLive = pcm.createSession({ sourceId: "udm_ssh_tcpdump", interfaceName: "br0", filterInput: { protocol: "udp", dstPort: 53 } });
    await pcm.startSession(sLive.session_id);
    await new Promise((r) => setTimeout(r, 80));
    const finished = store.queryCaptureSession(sLive.session_id);
    assert.equal(finished.status, "completed");
    assert.equal(finished.packets_captured, 1);

    // 5. Payload access redaction vs authorized payload inspection
    const listPkts = store.querySessionPackets(sLive.session_id);
    assert.equal(listPkts.total, 1);
    const pktId = listPkts.rows[0].id;
    const redacted = pcm.getPacketDetailWithPayload(sLive.session_id, pktId, { includePayload: false });
    assert.equal(redacted.bytes_hex, null);
    assert.match(redacted.payload_redacted_reason, /requires view_packet_payload/);
    const withPayload = pcm.getPacketDetailWithPayload(sLive.session_id, pktId, { includePayload: true });
    assert.match(withPayload.bytes_hex, /0000/);

    // 6. Seed WAN metrics + flows + Phase 5 client association in exact bucket [10:00:00, 10:00:30) and outside bucket [10:01:00, 10:01:30)
    store.upsertSites([{ id: "site-1", name: "Default", internalReference: "default" }], "2026-12-09T10:00:00.000Z");
    store.upsertDevices(
      [{ id: "gw-1", name: "UDM Pro Max", model: "UDM-Pro-Max", role: "gateway", ip: "172.17.30.1", mac: "aa:bb:cc:00:00:01", firmware: "11.1.61", state: "online" }],
      "site-1",
      "2026-12-09T10:00:00.000Z"
    );
    const wanRunId = store.startCollectionRun({ jobName: "wan", siteId: "site-1", startedAt: "2026-12-09T10:00:15.000Z" });
    store.insertWanMetrics(
      [
        {
          time: "2026-12-09T10:00:15.000Z",
          site_id: "site-1",
          gateway_device_id: "gw-1",
          rx_bytes_per_second: 125000,
          tx_bytes_per_second: 25000,
          rx_bits_per_second: 1000000,
          tx_bits_per_second: 200000,
          source: "unifi_integration_v1",
        },
      ],
      wanRunId
    );
    store.upsertInventoryDevices(
      [
        {
          device_id: "ap-1",
          mac: "aa:bb:cc:11:22:33",
          site_id: "default",
          name: "OPD-AP",
          role: "ap",
          is_online: 1,
          first_seen_utc: "2026-12-09T09:00:00.000Z",
          last_seen_utc: "2026-12-09T10:00:00.000Z",
        },
      ],
      "2026-12-09T10:00:00.000Z"
    );
    store.upsertInventoryNetworks(
      [
        {
          network_id: "net-20",
          site_id: "default",
          name: "Staff-WiFi",
          vlan_id: 20,
        },
      ],
      "2026-12-09T10:00:00.000Z"
    );
    store.upsertClientAssociations(
      [
        {
          client_id: "default:11:22:33:44:55:66",
          mac: "11:22:33:44:55:66",
          site_id: "default",
          hostname: "Doctor-Tab",
          ap_mac: "aa:bb:cc:11:22:33",
          vlan_id: 20,
          network_id: "net-20",
          is_wired: 0,
          first_seen_utc: "2026-12-09T09:00:00.000Z",
          last_seen_utc: "2026-12-09T10:00:00.000Z",
        },
      ],
      "2026-12-09T10:00:00.000Z"
    );
    store.insertTrafficFlows([
      {
        flow_id: "fl-bucket-1",
        site_id: "default",
        observed_at_utc: "2026-12-09T10:00:10.000Z",
        action: "allowed",
        direction: "outgoing",
        protocol: "TCP",
        client_mac: "11:22:33:44:55:66",
        client_ip: "172.17.20.15",
        client_name: "Doctor-Tab",
        dst_ip: "142.250.190.4",
        dst_port: 443,
        app_id: 112,
        app_name: "YouTube",
        category_id: 4,
        category_name: "Streaming",
        rx_bytes: 9000,
        tx_bytes: 1000,
      },
      {
        flow_id: "fl-outside-bucket",
        site_id: "default",
        observed_at_utc: "2026-12-09T10:01:10.000Z",
        action: "allowed",
        direction: "outgoing",
        protocol: "TCP",
        client_mac: "11:22:33:44:55:66",
        client_ip: "172.17.20.15",
        client_name: "Doctor-Tab",
        dst_ip: "1.1.1.1",
        dst_port: 443,
        app_id: 200,
        app_name: "Cloudflare",
        category_id: 1,
        category_name: "Infrastructure",
        rx_bytes: 50000,
        tx_bytes: 50000,
      },
    ]);

    // Seed an imported capture whose packet timestamp overlaps [10:00:00, 10:00:30)
    const overlapPcap = buildPcapFile([
      {
        sec: Math.floor(Date.parse("2026-12-09T10:00:12.000Z") / 1000),
        frame: buildIpv4Packet({
          srcIp: "172.17.20.15",
          dstIp: "8.8.8.8",
          proto: 17,
          payload: buildUdpSegment(40000, 53, buildDnsQuery("overlap.test")),
        }),
      },
    ]);
    const imp = pcm.importCaptureBuffer({ buffer: overlapPcap, originalFilename: "overlap.pcap", siteId: "site-1" });
    assert.equal(imp.packets_captured, 1);

    // 7. Test HTTP endpoints including RBAC
    const handler = createRequestHandler({
      store,
      collector: { running: false, getHealth: () => ({}) },
      packetCapture: pcm,
      allowLegacyHeaderAuthForTests: true,
    });
    const srv = http.createServer(handler);
    await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${srv.address().port}`;

    try {
      const invRes = await (
        await fetch(
          `${base}/api/v1/investigation/traffic?siteId=site-1&timestamp=${encodeURIComponent("2026-12-09T10:00:15.000Z")}&interval=30s`,
          { headers: { "X-User-Role": "administrator" } }
        )
      ).json();
      assert.equal(invRes.data.bucket_start, "2026-12-09T10:00:00.000Z");
      assert.equal(invRes.data.bucket_end, "2026-12-09T10:00:30.000Z");
      assert.equal(invRes.data.wan_metrics.rx_bps, 125000);
      assert.equal(invRes.data.top_applications.length, 1);
      assert.equal(invRes.data.top_applications[0].app_name, "YouTube");
      assert.equal(invRes.data.top_clients[0].hostname, "Doctor-Tab");
      assert.equal(invRes.data.top_clients[0].associated_device, "OPD-AP");
      assert.equal(invRes.data.top_clients[0].vlan_id, 20);
      assert.equal(invRes.data.related_flows.length, 1); // fl-outside-bucket NOT double-counted
      assert.equal(invRes.data.packet_captures.available, true);

      const topAppsRes = await (
        await fetch(
          `${base}/api/v1/dashboard/top-applications?siteId=site-1&from=2026-12-09T09:59:00.000Z&to=2026-12-09T10:05:00.000Z`,
          { headers: { "X-User-Role": "administrator" } }
        )
      ).json();
      assert.equal(topAppsRes.data.items.length, 2);

      // Viewer role denied packet endpoint
      const viewerDeny = await fetch(`${base}/api/v1/packets/sessions`, {
        headers: { "X-User-Role": "viewer" },
      });
      assert.equal(viewerDeny.status, 403);

      // Investigator cannot create capture session, but CAN download PCAP
      const invCreate = await fetch(`${base}/api/v1/packets/sessions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Role": "investigator" },
        body: JSON.stringify({ source_id: "pcap_import" }),
      });
      assert.equal(invCreate.status, 403);

      const dlRes = await fetch(`${base}/api/v1/packets/sessions/${imp.session_id}/download`, {
        headers: { "X-User-Role": "investigator" },
      });
      assert.equal(dlRes.status, 200);
      const dlBuf = Buffer.from(await dlRes.arrayBuffer());
      assert.equal(dlBuf.length, overlapPcap.length);

      // Active download lock prevents deletion
      store.adjustFileActiveDownloads(imp.file_id, 1);
      const lockRes = await fetch(`${base}/api/v1/packets/sessions/${imp.session_id}`, {
        method: "DELETE",
        headers: { "X-User-Role": "administrator" },
      });
      assert.equal(lockRes.status, 409);
      store.adjustFileActiveDownloads(imp.file_id, -1);
    } finally {
      srv.close();
      await new Promise((r) => setTimeout(r, 30));
    }
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("packet capture SSH password auth and invalid key-path diagnostics", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unifi-ssh-auth-"));
  const envFile = path.join(tmpDir, ".env");
  const captureDir = path.join(tmpDir, "captures");
  const store = new HistoryStore(":memory:");

  try {
    // 1. Key path does not exist and no password -> clearly points user to CAPTURE_SSH_PASS
    fs.writeFileSync(
      envFile,
      "CAPTURE_SSH_HOST=172.17.30.1\nCAPTURE_SSH_USER=root\nCAPTURE_SSH_KEY_PATH=not-a-file-secret\n",
      "utf8"
    );
    const pcmInvalidKey = new PacketCaptureManager({
      store,
      envPath: envFile,
      captureDir,
      tcpProbe: async () => ({ reachable: true, reason: null }),
    });
    const capInvalid = await pcmInvalidKey.probeCapabilities();
    const udmInvalid = capInvalid.sources.find((s) => s.source_id === "udm_ssh_tcpdump");
    assert.equal(udmInvalid.status, "unavailable");
    assert.equal(udmInvalid.capabilities.auth_configured, false);
    assert.match(udmInvalid.reason, /CAPTURE_SSH_PASS/);

    // 2. Explicit CAPTURE_SSH_PASS -> source is available and live session uses SSH_ASKPASS without BatchMode
    fs.writeFileSync(
      envFile,
      "CAPTURE_SSH_HOST=172.17.30.1\nCAPTURE_SSH_USER=root\nCAPTURE_SSH_PASS=unit-test-pass\nCAPTURE_SSH_IFACES=br0,eth8\n",
      "utf8"
    );
    let spawnedArgs = null;
    let spawnedOpts = null;
    let fakeProc = null;
    const pcmPass = new PacketCaptureManager({
      store,
      envPath: envFile,
      captureDir,
      tcpProbe: async () => ({ reachable: true, reason: null }),
      spawnProcess: (_cmd, args, opts) => {
        spawnedArgs = args;
        spawnedOpts = opts;
        fakeProc = new EventEmitter();
        fakeProc.stdout = new PassThrough();
        fakeProc.stderr = new PassThrough();
        fakeProc.kill = () => {};
        return fakeProc;
      },
    });

    const capPass = await pcmPass.probeCapabilities();
    const udmPass = capPass.sources.find((s) => s.source_id === "udm_ssh_tcpdump");
    assert.equal(udmPass.status, "available");
    assert.equal(udmPass.capabilities.password_configured, true);
    assert.equal(udmPass.capabilities.auth_mode, "password");

    const session = pcmPass.createSession({ sourceId: "udm_ssh_tcpdump", iface: "br0", durationLimitSec: 5 }, { actor: "administrator" });
    await pcmPass.startSession(session.session_id, { actor: "administrator" });
    assert.ok(spawnedArgs.includes("PubkeyAuthentication=no"));
    assert.ok(!spawnedArgs.includes("BatchMode=yes"));
    assert.equal(spawnedOpts.env.SSH_ASKPASS_REQUIRE, "force");
    assert.equal(spawnedOpts.env.UNIFI_SSH_ASKPASS_SECRET, "unit-test-pass");
    const askPassFile = spawnedOpts.env.SSH_ASKPASS;
    assert.ok(fs.existsSync(askPassFile));

    fakeProc.stdout.end();
    fakeProc.emit("close", 0);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(fs.existsSync(askPassFile), false);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
