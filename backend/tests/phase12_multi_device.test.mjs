import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ResponseCache } from "../cache.mjs";
import { CredentialCipher, sanitizeSecretString } from "../credentials.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { MultiDeviceOrchestrator } from "../multi_device_orchestrator.mjs";
import { createRequestHandler } from "../server.mjs";
import { assertSafeControllerUrl, ConnectionTestRateLimiter, SsrfBlockedError } from "../ssrf_policy.mjs";

function startTestServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test("CredentialCipher encrypts/decrypts with AES-256-GCM, rejects tampering, and enforces strict key mode", () => {
  const cipher = new CredentialCipher({
    env: { UNIFI_SECRET_KEY: "super-secret-phase12-key-material" },
  });
  const blob = cipher.encrypt("udm-api-secret-xyz");
  assert.ok(blob.ciphertext && blob.iv && blob.authTag);
  assert.equal(cipher.decrypt(blob), "udm-api-secret-xyz");
  assert.ok(!blob.ciphertext.includes("udm-api-secret-xyz"));

  // Tampering with auth tag fails authentication cleanly
  assert.throws(
    () => cipher.decrypt({ ...blob, authTag: Buffer.alloc(16, 0xff).toString("base64") }),
    /Unsupported state|unable to authenticate/i
  );

  // Strict mode rejects missing UNIFI_SECRET_KEY
  assert.throws(
    () => new CredentialCipher({ strict: true, env: {}, dbPath: ":memory:" }),
    /UNIFI_SECRET_KEY/
  );

  // Redaction removes secret fragments
  assert.equal(sanitizeSecretString("failed with key supersecret123", ["supersecret123"]), "failed with key [REDACTED]");
});

test("SSRF policy blocks metadata/loopback/unapproved hosts and rate limiter caps probes", async () => {
  await assert.rejects(
    () => assertSafeControllerUrl("http://169.254.169.254/latest/meta-data"),
    SsrfBlockedError
  );
  await assert.rejects(() => assertSafeControllerUrl("file:///etc/passwd"), SsrfBlockedError);
  await assert.rejects(() => assertSafeControllerUrl("https://127.0.0.1:8443"), SsrfBlockedError);
  await assert.rejects(
    () => assertSafeControllerUrl("https://192.168.1.50", { allowedCidrs: ["10.0.0.0/8"], allowInsecureHttp: false }),
    /allow-list|Private network/i
  );

  const safe = await assertSafeControllerUrl("https://172.17.30.1", {
    allowedCidrs: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
  });
  assert.equal(safe, "https://172.17.30.1");

  const limiter = new ConnectionTestRateLimiter({ maxAttempts: 2, windowMs: 60_000 });
  limiter.check("admin");
  limiter.check("admin");
  assert.throws(() => limiter.check("admin"), /rate limit/i);
});

test("DeviceRegistryService handles .env bootstrap, CRUD, rotation, soft deletion, and immutable audit triggers", async () => {
  const store = new HistoryStore(":memory:", {
    secretKey: "test-registry-key",
  });
  store.registry.testClientFactory = ({ base_url, api_key }) => ({
    getPage: async () => {
      if (base_url.includes("192.168.10.99")) {
        const err = new Error("Unauthorized (HTTP 401)");
        err.statusCode = 401;
        throw err;
      }
      if (api_key === "good-key") {
        return { data: [{ id: "site-1", name: "Default" }] };
      }
      throw new Error("ETIMEDOUT");
    },
  });

  try {
    const boot = store.bootstrapManagedDevices({
      UNIFI_HOST: "https://172.17.30.1",
      UNIFI_API_KEY: "primary-key-secret",
      UNIFI_LOCAL_USER: "monitor",
      UNIFI_LOCAL_PASS: "local-pass-secret",
    });
    assert.equal(boot.bootstrapped, 1);
    // Re-running bootstrap is idempotent
    const boot2 = store.bootstrapManagedDevices({
      UNIFI_HOST: "https://172.17.30.1",
      UNIFI_API_KEY: "primary-key-secret",
    });
    assert.equal(boot2.bootstrapped, 0);

    const created = await store.registry.createDevice(
      {
        id: "ctrl-branch-east",
        name: "Branch East UDM Pro",
        base_url: "https://192.168.10.1",
        api_key: "good-key",
        site_id: "default",
        verify_tls: false,
      },
      { actor: "admin-alice" }
    );
    assert.equal(created.id, "ctrl-branch-east");
    assert.equal(created.has_api_key, true);
    assert.equal("api_key" in created, false);

    // Test connection success & 401
    const okProbe = await store.registry.testConnection({
      id: "ctrl-branch-east",
      actor: "admin-alice",
    });
    assert.equal(okProbe.ok, true);
    assert.equal(okProbe.status, "healthy");
    assert.equal(okProbe.sites_detected, 1);

    const errProbe = await store.registry.testConnection({
      base_url: "https://192.168.10.99",
      api_key: "bad",
      actor: "admin-alice",
    });
    assert.equal(errProbe.ok, false);
    assert.equal(errProbe.status, "auth_failed");

    // Credential rotation does not leak secret and updates fingerprint
    const rotated = store.registry.replaceCredential(
      "ctrl-branch-east",
      { api_key: "new-rotated-secret", local_user: "svc", local_pass: "p2" },
      { actor: "admin-alice" }
    );
    assert.equal(rotated.has_api_key, true);
    assert.equal(rotated.has_local_credentials, true);
    assert.equal(JSON.stringify(rotated).includes("new-rotated-secret"), false);
    assert.equal(JSON.stringify(rotated).includes("p2"), false);

    // Historical row under ctrl-branch-east survives soft deactivation
    store.db
      .prepare(
        "INSERT INTO sites (controller_id, id, name, internal_reference, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run("ctrl-branch-east", "default", "Branch East", "default", "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z");

    const delRes = store.registry.deactivateDevice("ctrl-branch-east", { actor: "admin-alice" });
    assert.equal(delRes.deactivated, true);
    assert.equal(store.queryStoredSites("ctrl-branch-east").length, 1);

    // Cannot deactivate the last active controller
    assert.throws(
      () => store.registry.deactivateDevice("ctrl-primary", { actor: "admin-alice" }),
      /only remaining enabled/i
    );

    // Audit log is append-only (triggers reject UPDATE/DELETE)
    const auditRows = store.registry.getAuditLog({ controllerId: "ctrl-branch-east" });
    assert.ok(auditRows.length >= 3);
    assert.throws(
      () => store.db.prepare("DELETE FROM managed_device_audit_log WHERE audit_id = ?").run(auditRows[0].audit_id),
      /append-only/i
    );
  } finally {
    store.close();
  }
});

import { DatabaseSync } from "node:sqlite";

test("Populated 001..009 SQLite database upgrades cleanly to 010 preserving all rows and FK integrity", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unifi-p12-mig-"));
  const dbPath = path.join(tmpDir, "legacy_009.db");

  // Create and populate a pre-Phase-12 database at migration 009
  const preDb = new DatabaseSync(dbPath);
  const migDir = path.resolve(process.cwd(), "backend", "db", "migrations");
  const preMigrations = [
    "001_sqlite_schema.sql",
    "002_phase4_traffic_schema.sql",
    "003_phase5_inventory.sql",
    "004_phase6_flows_alerts.sql",
    "005_phase7_packets.sql",
    "006_phase8_security.sql",
    "007_custom_app_rules.sql",
    "008_phase10_1_rollups_and_indexes.sql",
    "009_phase11_domain_visibility.sql",
  ];
  preDb.exec("PRAGMA foreign_keys = ON;");
  for (const fn of preMigrations) {
    preDb.exec(fs.readFileSync(path.join(migDir, fn), "utf8"));
    preDb
      .prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
      .run(fn.replace(".sql", ""), "2026-12-10T00:00:00.000Z");
  }
  preDb.prepare("INSERT INTO sites (id, name, internal_reference, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)").run("site-1", "Default", "default", "2026-12-10T00:00:00Z", "2026-12-10T00:00:00Z");
  preDb.prepare("INSERT INTO devices (id, site_id, name, model, role, state, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("dev-1", "site-1", "UDM", "UDM Pro Max", "gateway", "online", "2026-12-10T00:00:00Z", "2026-12-10T00:00:00Z");
  preDb.prepare("INSERT INTO clients (id, site_id, hostname, mac, connection_type, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)").run("cli-1", "site-1", "workstation", "aa:bb:cc:dd:ee:01", "WIRED", "2026-12-10T00:00:00Z");
  preDb.prepare("INSERT INTO wan_metrics (time, site_id, gateway_device_id, rx_bytes_per_second, tx_bytes_per_second, source) VALUES (?, ?, ?, ?, ?, ?)").run("2026-12-10T01:00:00Z", "site-1", "dev-1", 1000, 500, "unifi_integration_v1");
  preDb.prepare("INSERT INTO device_metrics (time, site_id, device_id, cpu_percent, memory_percent, uptime_seconds, source) VALUES (?, ?, ?, ?, ?, ?, ?)").run("2026-12-10T01:00:00Z", "site-1", "dev-1", 15, 42, 999, "unifi_integration_v1");
  preDb.prepare("INSERT INTO validation_history (time, site_id, status, report_json) VALUES (?, ?, ?, ?)").run("2026-12-10T01:00:00Z", "site-1", "ok", "{}");
  preDb.prepare("INSERT INTO traffic_flows (flow_id, site_id, observed_at_utc, client_mac, dst_domain, rx_bytes, tx_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)").run("flow-legacy-1", "default", "2026-12-10T01:00:00Z", "aa:bb:cc:dd:ee:01", "his.hospital.org", 12345, 6789);
  preDb.prepare("INSERT INTO domain_aggregates (domain, site_id, first_seen_utc, last_seen_utc, observation_count, strongest_evidence, confidence, updated_at_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("his.hospital.org", "default", "2026-12-10T01:00:00Z", "2026-12-10T01:00:00Z", 1, "flow_domain", "medium", "2026-12-10T01:00:00Z");
  preDb.prepare("INSERT INTO custom_application_rules (domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc) VALUES (?, ?, ?, ?, ?, ?, ?)").run("his.hospital.org", 990001, "HIS Portal", 990, "Hospital Systems", 1, "2026-12-10T01:00:00Z");
  preDb.close();

  const store = new HistoryStore(dbPath, { secretKey: "mig-test-key" });
  try {
    const migratedVer = store.db
      .prepare("SELECT version FROM schema_migrations WHERE version = '010_phase12_multi_device'")
      .get();
    assert.ok(migratedVer, "010_phase12_multi_device should be recorded in schema_migrations");

    const tablesToCheck = [
      "sites",
      "devices",
      "clients",
      "wan_metrics",
      "device_metrics",
      "validation_history",
      "traffic_flows",
      "domain_aggregates",
      "custom_application_rules",
    ];
    for (const t of tablesToCheck) {
      const counts = store.db
        .prepare(
          `SELECT COUNT(*) AS total,
                  SUM(CASE WHEN controller_id = 'ctrl-primary' THEN 1 ELSE 0 END) AS primary_cnt
           FROM ${t}`
        )
        .get();
      assert.ok(counts.total >= 1, `Expected rows in ${t}`);
      assert.equal(counts.total, counts.primary_cnt, `All rows in ${t} must default to ctrl-primary`);
    }

    const fkCheck = store.db.prepare("PRAGMA foreign_key_check").all();
    assert.equal(fkCheck.length, 0, "PRAGMA foreign_key_check must return 0 violations after migration");
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("3-controller orchestrator + HTTP handler isolate overlapping upstream IDs, handle failures, enforce RBAC, and persist preferences", async () => {
  const store = new HistoryStore(":memory:", {
    secretKey: "test-3ctrl-key",
  });
  store.bootstrapManagedDevices({
    UNIFI_HOST: "https://10.10.1.1",
    UNIFI_API_KEY: "key-a",
    UNIFI_LOCAL_USER: "u1",
    UNIFI_LOCAL_PASS: "p1",
  });
  await store.registry.createDevice(
    {
      id: "ctrl-west",
      name: "West Branch UDM",
      base_url: "https://10.10.2.1",
      api_key: "key-b",
      local_user: "u2",
      local_pass: "p2",
      site_id: "default",
    },
    { actor: "admin" }
  );
  await store.registry.createDevice(
    {
      id: "ctrl-cloud",
      name: "Cloud Campus UDM",
      base_url: "https://10.10.3.1",
      api_key: "key-c",
      local_user: "u3",
      local_pass: "p3",
      site_id: "default",
    },
    { actor: "admin" }
  );

  // Overlapping upstream IDs across ctrl-primary & ctrl-cloud, while ctrl-west fails
  const fixedNow = "2026-12-14T10:00:00.000Z";
  const makeMockIntegration = (controllerName, clientCount, rxBps) => ({
    client: {
      getSitesWithMeta: async () => ({
        items: [{ id: "site-shared", name: `${controllerName} Site`, internalReference: "default" }],
        uniqueItems: [{ id: "site-shared", name: `${controllerName} Site`, internalReference: "default" }],
        duplicateIds: [],
        apiTotalCount: 1,
        pages: [],
        truncated: false,
      }),
      getDevicesWithStatsMeta: async () => ({
        items: [
          {
            id: "dev-gw-shared",
            name: `${controllerName} UDM`,
            model: "UDM Pro Max",
            features: ["gateway"],
            state: "ONLINE",
            statistics: {
              cpuUtilizationPct: 22,
              memoryUtilizationPct: 48,
              uptimeSec: 3600,
              lastHeartbeatAt: fixedNow,
              uplink: { rxRateBps: rxBps * 8, txRateBps: 8_000_000 },
            },
          },
        ],
        uniqueItems: [
          {
            id: "dev-gw-shared",
            name: `${controllerName} UDM`,
            model: "UDM Pro Max",
            features: ["gateway"],
            state: "ONLINE",
            statistics: {
              cpuUtilizationPct: 22,
              memoryUtilizationPct: 48,
              uptimeSec: 3600,
              lastHeartbeatAt: fixedNow,
              uplink: { rxRateBps: rxBps * 8, txRateBps: 8_000_000 },
            },
          },
        ],
        duplicateIds: [],
        apiTotalCount: 1,
        pages: [],
        truncated: false,
      }),
      getClientsWithMeta: async () => {
        const items = Array.from({ length: clientCount }, (_, idx) => ({
          id: `client-shared-${idx + 1}`,
          name: `${controllerName}-host-${idx + 1}`,
          mac: `aa:bb:cc:00:00:0${idx + 1}`,
          ipAddress: `192.168.1.${idx + 10}`,
          type: "WIRED",
        }));
        return { items, uniqueItems: items, duplicateIds: [], apiTotalCount: clientCount, pages: [], truncated: false };
      },
      getNetworksOptional: async () => ({ supported: true, items: [], uniqueItems: [], duplicateIds: [], apiTotalCount: 0, pages: [], truncated: false }),
    },
  });

  const makeMockLocal = (domainName, rxBytes) => ({
    siteId: "default",
    baseUrl: "https://mock.local",
    client: {
      probeCapabilities: async () => [{ key: "stat/device", supported: true, status: 200 }],
      getDevices: async () => [
        {
          _id: "dev-gw-shared",
          mac: "00:11:22:33:44:55",
          model: "UDMPROMAX",
          name: `${domainName}-gw`,
          type: "udm",
          ip: "10.0.0.1",
          state: 1,
        },
      ],
      getSysInfo: async () => [],
      getNetworks: async () => [],
      getActiveClients: async () => [
        {
          _id: "client-shared-1",
          mac: "aa:bb:cc:00:00:01",
          hostname: `${domainName}-client`,
          ip: "192.168.1.10",
          is_wired: true,
          vlan: 10,
        },
      ],
      getAllKnownClients: async () => [],
      getV2ActiveClients: async () => [],
      getDpiCatalog: async () => ({ applications: [], categories: [] }),
      getTrafficFlows: async () => [
        {
          id: "flow-shared-99",
          time: Date.parse("2026-12-14T09:58:00.000Z"),
          action: "allowed",
          protocol: "TCP",
          source: { mac: "aa:bb:cc:00:00:01", ip: "192.168.1.10", client_name: `${domainName}-pc` },
          destination: { ip: "93.184.216.34", port: 443, domains: [domainName] },
          traffic_data: { rx_bytes: rxBytes, tx_bytes: 1000 },
          application: { app: 1, cat: 1 },
        },
      ],
      getTrafficFlowStats: async () => ({}),
      getFirewallPolicies: async () => [],
      getSystemLog: async () => [],
      getHealth: async () => [],
    },
  });

  const responseCache = new ResponseCache();
  const orchestrator = new MultiDeviceOrchestrator({
    store,
    responseCache,
    now: () => new Date(fixedNow),
    maxRetries: 0,
    baseDelayMs: 1,
    integrationClientFactory: (dev) => {
      if (dev.id === "ctrl-west") {
        return {
          client: {
            getSitesWithMeta: async () => {
              throw new Error("Controller ctrl-west timeout");
            },
          },
        };
      }
      if (dev.id === "ctrl-cloud") return makeMockIntegration("Cloud", 5, 50_000_000);
      return makeMockIntegration("Primary", 2, 10_000_000);
    },
    localClientFactory: (dev) => {
      if (dev.id === "ctrl-west") {
        return {
          siteId: "default",
          baseUrl: dev.base_url,
          client: {
            probeCapabilities: async () => {
              throw new Error("Local West offline");
            },
            getDeviceInventory: async () => {
              throw new Error("Local West offline");
            },
            getTrafficFlows: async () => {
              throw new Error("Local West offline");
            },
          },
        };
      }
      if (dev.id === "ctrl-cloud") return makeMockLocal("cloud.example.org", 9_000_000);
      return makeMockLocal("primary.example.org", 2_000_000);
    },
  });

  orchestrator.syncRegistry();
  const syncA = await orchestrator.triggerSync("ctrl-primary");
  const syncB = await orchestrator.triggerSync("ctrl-west");
  const syncC = await orchestrator.triggerSync("ctrl-cloud");

  assert.equal(syncA.ok, true, JSON.stringify(syncA.errors));
  assert.equal(syncB.ok, false);
  assert.equal(syncC.ok, true, JSON.stringify(syncC.errors));
  assert.match(syncB.errors.join(";"), /West offline|timeout/i);

  // Add distinct custom app rule per controller to verify rule isolation
  store.upsertCustomAppRule({
    controllerId: "ctrl-primary",
    domainPattern: "primary.example.org",
    appName: "Primary ERP",
    categoryName: "Custom",
  });

  const handler = createRequestHandler({
    store,
    orchestrator,
    responseCache,
    allowPrivateControllerTests: true,
    allowLegacyHeaderAuthForTests: true,
  });
  const { server, baseUrl } = await startTestServer(handler);

  const opHeaders = { "X-User-Role": "network_operator" };
  try {
    // 1. Overview isolates client counts + WAN rx_bps strictly per controller
    const ovA = await (await fetch(`${baseUrl}/api/v1/overview?managedDeviceId=ctrl-primary&siteId=site-shared`, { headers: opHeaders })).json();
    const ovC = await (await fetch(`${baseUrl}/api/v1/overview?managedDeviceId=ctrl-cloud&siteId=site-shared`, { headers: opHeaders })).json();
    assert.equal(ovA.meta.controller_id, "ctrl-primary");
    assert.equal(ovC.meta.controller_id, "ctrl-cloud");
    assert.equal(ovA.data.connected_clients, 2);
    assert.equal(ovC.data.connected_clients, 5);
    assert.equal(ovA.data.wan_rx_bps, 10_000_000);
    assert.equal(ovC.data.wan_rx_bps, 50_000_000);

    // 2. Same cache path /websites?managedDeviceId=... serves isolated websites & custom apps
    const webA = await (
      await fetch(`${baseUrl}/api/v1/websites?managedDeviceId=ctrl-primary&from=2026-12-14T00:00:00Z&to=2026-12-14T11:00:00Z`, { headers: opHeaders })
    ).json();
    const webC = await (
      await fetch(`${baseUrl}/api/v1/websites?managedDeviceId=ctrl-cloud&from=2026-12-14T00:00:00Z&to=2026-12-14T11:00:00Z`, { headers: opHeaders })
    ).json();
    assert.deepEqual(webA.data.rows.map((r) => r.domain), ["primary.example.org"]);
    assert.deepEqual(webC.data.rows.map((r) => r.domain), ["cloud.example.org"]);
    assert.equal(webA.data.rows[0].app_name, "Primary ERP");
    assert.notEqual(webC.data.rows[0].app_name, "Primary ERP");

    // 3. Invalid or disabled managedDeviceId NEVER falls back to querying all controllers
    const notFound = await fetch(`${baseUrl}/api/v1/overview?managedDeviceId=ctrl-missing`, { headers: opHeaders });
    assert.equal(notFound.status, 404);

    // Disable ctrl-west via admin PATCH -> explicit query fails cleanly with 409
    const disableRes = await fetch(`${baseUrl}/api/v1/devices/managed/ctrl-west`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "X-User-Role": "administrator" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableRes.status, 200);
    const disabledQuery = await fetch(`${baseUrl}/api/v1/overview?managedDeviceId=ctrl-west`, { headers: opHeaders });
    assert.equal(disabledQuery.status, 409);

    // 4. User preference persistence & default fallback
    const prefPut = await fetch(`${baseUrl}/api/v1/users/me/preferences/selected-device`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-User-Role": "viewer",
        "X-Actor-Name": "viewer-bob",
      },
      body: JSON.stringify({ controller_id: "ctrl-cloud" }),
    });
    assert.equal(prefPut.status, 200);
    const defaultViaPref = await (
      await fetch(`${baseUrl}/api/v1/overview?siteId=site-shared`, {
        headers: { "X-User-Role": "viewer", "X-Actor-Name": "viewer-bob" },
      })
    ).json();
    assert.equal(defaultViaPref.meta.controller_id, "ctrl-cloud");
    assert.equal(defaultViaPref.data.connected_clients, 5);

    // 5. RBAC blocks non-admins from mutations while allowing device listing
    const listViewer = await fetch(`${baseUrl}/api/v1/devices/managed`, {
      headers: { "X-User-Role": "viewer" },
    });
    assert.equal(listViewer.status, 200);
    const listViewerJson = await listViewer.json();
    assert.equal(listViewerJson.data.length, 3);
    assert.equal(JSON.stringify(listViewerJson).includes("key-a"), false);
    assert.equal(JSON.stringify(listViewerJson).includes("key-c"), false);

    for (const [method, urlPath, body] of [
      ["POST", "/api/v1/devices/managed", { name: "X", base_url: "https://192.168.5.1", api_key: "k" }],
      ["PATCH", "/api/v1/devices/managed/ctrl-cloud", { name: "Renamed" }],
      ["PUT", "/api/v1/devices/managed/ctrl-cloud/credential", { api_key: "rot" }],
      ["POST", "/api/v1/devices/managed/ctrl-cloud/test", {}],
      ["POST", "/api/v1/devices/managed/ctrl-cloud/sync", {}],
      ["DELETE", "/api/v1/devices/managed/ctrl-cloud", null],
    ]) {
      const denied = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          "X-User-Role": "investigator",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      assert.equal(denied.status, 403, `Expected 403 on ${method} ${urlPath} for investigator`);
    }
  } finally {
    await new Promise((r) => server.close(r));
    orchestrator.stop();
    store.close();
  }
});
