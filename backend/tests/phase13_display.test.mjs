import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { OverviewTopUsageService } from "../overview_top_usage.mjs";
import {
  classifyPublicDeviceType,
  PublicDisplayRateLimiter,
  readDisplayExposureConfig,
} from "../public_display.mjs";
import { ResponseCache } from "../cache.mjs";
import {
  createRequestHandler,
  PUBLIC_ROUTE_ALLOWLIST,
  REGISTERED_PROTECTED_ROUTES,
} from "../server.mjs";

async function startServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function seedTwoControllerDisplayStore(store) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs - 10_000).toISOString();

  store.registry.bootstrapFromEnv({
    UNIFI_HOST: "https://172.17.30.1",
    UNIFI_API_KEY: "secret-primary-api-key",
    UNIFI_LOCAL_BASE_URL: "https://172.17.30.1",
    UNIFI_LOCAL_USER: "monitor",
    UNIFI_LOCAL_PASS: "secret-local-pass",
  });

  // Secondary display-enabled controller + a non-display-enabled controller
  store.db
    .prepare(
      `INSERT INTO managed_devices
         (id, name, base_url, api_type, site_id, verify_tls, enabled, is_default, connection_status, created_at, updated_at)
       VALUES
         ('ctrl-wing', 'Surgical Wing UDM', 'https://172.18.10.1', 'official_integration', 'default', 'false', 1, 0, 'healthy', ?, ?),
         ('ctrl-hidden', 'Hidden Lab UDM', 'https://172.19.20.1', 'official_integration', 'default', 'false', 1, 0, 'healthy', ?, ?)`
    )
    .run(nowIso, nowIso, nowIso, nowIso);

  for (const ctrl of ["ctrl-primary", "ctrl-wing", "ctrl-hidden"]) {
    store.upsertSites([{ id: "default", name: "Default", internalReference: "default" }], nowIso, ctrl);
  }

  // Primary controller APs (including dynamic General Counsel, Ayushman, Gen-Reg)
  store.upsertInventoryDevices(
    [
      { device_id: "ap-gc-uuid", mac: "aa:bb:cc:00:00:01", site_id: "default", model: "UALR6v2", role: "ap", name: "General Counsel", is_online: 1, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { device_id: "ap-ay-uuid", mac: "aa:bb:cc:00:00:02", site_id: "default", model: "UALR6v2", role: "ap", name: "Ayushman", is_online: 1, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { device_id: "ap-gr-uuid", mac: "aa:bb:cc:00:00:03", site_id: "default", model: "UALR6v2", role: "ap", name: "Gen-Reg", is_online: 1, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { device_id: "gw-pri-uuid", mac: "aa:bb:cc:00:00:99", site_id: "default", model: "UDMPROMAX", role: "gateway", name: "Core Gateway", is_online: 1, first_seen_utc: nowIso, last_seen_utc: nowIso },
    ],
    nowIso,
    "ctrl-primary"
  );
  // Secondary controller AP (isolated)
  store.upsertInventoryDevices(
    [
      { device_id: "ap-wing-uuid", mac: "aa:bb:cc:11:00:01", site_id: "default", model: "U6P", role: "ap", name: "Wing Theatre AP", is_online: 1, first_seen_utc: nowIso, last_seen_utc: nowIso },
    ],
    nowIso,
    "ctrl-wing"
  );

  // Client associations: wireless AP clients, wired client, and unknown-AP client
  store.upsertClientAssociations(
    [
      { client_id: "11:22:33:44:55:01::default", mac: "11:22:33:44:55:01", site_id: "default", hostname: "ayushman-laptop", ap_mac: "aa:bb:cc:00:00:02", is_wired: 0, vlan_id: 10, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { client_id: "11:22:33:44:55:02::default", mac: "11:22:33:44:55:02", site_id: "default", hostname: "counsel-desktop-1", ap_mac: "aa:bb:cc:00:00:01", is_wired: 0, vlan_id: 20, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { client_id: "11:22:33:44:55:03::default", mac: "11:22:33:44:55:03", site_id: "default", hostname: "pacs-wired-srv", ap_mac: null, switch_mac: "aa:bb:cc:00:00:99", is_wired: 1, vlan_id: 30, first_seen_utc: nowIso, last_seen_utc: nowIso },
      { client_id: "11:22:33:44:55:04::default", mac: "11:22:33:44:55:04", site_id: "default", hostname: "172.17.30.77", ap_mac: null, is_wired: 0, vlan_id: 10, first_seen_utc: nowIso, last_seen_utc: nowIso },
    ],
    nowIso,
    "ctrl-primary"
  );
  store.upsertClientAssociations(
    [
      { client_id: "22:22:33:44:55:01::default", mac: "22:22:33:44:55:01", site_id: "default", hostname: "wing-surgeon-tab", ap_mac: "aa:bb:cc:11:00:01", is_wired: 0, vlan_id: 40, first_seen_utc: nowIso, last_seen_utc: nowIso },
    ],
    nowIso,
    "ctrl-wing"
  );

  // Connected client snapshots (site + per-AP)
  const runId = store.startCollectionRun({ jobName: "seed", startedAt: nowIso, controllerId: "ctrl-primary" });
  store.upsertDevices(
    [
      { id: "ap-gc-uuid", name: "General Counsel", model: "UALR6v2", role: "ap", state: "online" },
      { id: "ap-ay-uuid", name: "Ayushman", model: "UALR6v2", role: "ap", state: "online" },
      { id: "ap-gr-uuid", name: "Gen-Reg", model: "UALR6v2", role: "ap", state: "online" },
    ],
    "default",
    nowIso,
    "ctrl-primary"
  );
  store.insertClientSnapshots(
    [
      { time: nowIso, site_id: "default", device_id: null, connected_client_count: 140, api_total_count: 140, normalized_count: 140 },
      { time: nowIso, site_id: "default", device_id: "ap-gc-uuid", connected_client_count: 18, api_total_count: 18, normalized_count: 18 },
      { time: nowIso, site_id: "default", device_id: "ap-ay-uuid", connected_client_count: 34, api_total_count: 34, normalized_count: 34 },
    ],
    runId,
    "ctrl-primary"
  );

  // Traffic flows on ctrl-primary & ctrl-wing
  const flowTs = new Date(nowMs - 20_000).toISOString();
  store.insertTrafficFlows(
    [
      {
        flow_id: "fl-ay-1",
        observed_at_utc: flowTs,
        site_id: "default",
        action: "allowed",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.10.21",
        client_name: "ayushman-laptop",
        app_id: 1,
        app_name: "EyeSmart EMR",
        category_id: 10,
        category_name: "Clinical Apps",
        dst_domain: "sceh.eyesmartemr.in",
        dst_ip: "203.0.113.10",
        rx_bytes: 5_000_000,
        tx_bytes: 1_200_000,
        duration_ms: 1000,
      },
      {
        flow_id: "fl-gc-1",
        observed_at_utc: flowTs,
        site_id: "default",
        action: "allowed",
        client_mac: "11:22:33:44:55:02",
        client_ip: "172.17.20.44",
        client_name: "counsel-desktop-1",
        app_id: 2,
        app_name: "Microsoft 365",
        category_id: 11,
        category_name: "Productivity",
        dst_domain: "outlook.office.com",
        dst_ip: "203.0.113.20",
        rx_bytes: 3_000_000,
        tx_bytes: 800_000,
        duration_ms: 1000,
      },
      {
        flow_id: "fl-wired-1",
        observed_at_utc: flowTs,
        site_id: "default",
        action: "allowed",
        client_mac: "11:22:33:44:55:03",
        client_ip: "172.17.30.90",
        client_name: "pacs-wired-srv",
        app_id: 3,
        app_name: "DICOM Sync",
        category_id: 10,
        category_name: "Clinical Apps",
        dst_domain: "pacs.hospital.org",
        dst_ip: "203.0.113.30",
        rx_bytes: 20_000_000,
        tx_bytes: 4_000_000,
        duration_ms: 1000,
      },
      {
        flow_id: "fl-unk-ap-1",
        observed_at_utc: flowTs,
        site_id: "default",
        action: "allowed",
        client_mac: "11:22:33:44:55:04",
        client_ip: "172.17.30.77",
        client_name: "172.17.30.77",
        app_id: 4,
        app_name: "YouTube",
        category_id: 12,
        category_name: "Streaming",
        dst_domain: "youtube.com",
        dst_ip: "203.0.113.40",
        rx_bytes: 2_000_000,
        tx_bytes: 100_000,
        duration_ms: 1000,
      },
    ],
    "ctrl-primary"
  );

  store.insertTrafficFlows(
    [
      {
        flow_id: "fl-wing-1",
        observed_at_utc: flowTs,
        site_id: "default",
        action: "allowed",
        client_mac: "22:22:33:44:55:01",
        client_ip: "172.18.10.50",
        client_name: "wing-surgeon-tab",
        app_id: 99,
        app_name: "Surgery Video Portal",
        category_id: 10,
        category_name: "Clinical Apps",
        rx_bytes: 9_000_000,
        tx_bytes: 2_000_000,
        duration_ms: 1000,
      },
    ],
    { controllerId: "ctrl-wing" }
  );
}

test("Route Isolation Guard: every registered route outside explicit public allow-list rejects unauthenticated requests with 401", async () => {
  const store = new HistoryStore(":memory:");
  store.registry.bootstrapFromEnv({
    UNIFI_HOST: "https://172.17.30.1",
    UNIFI_API_KEY: "secret-primary-api-key",
  });
  let activeDisplayConfig = readDisplayExposureConfig({
    DISPLAY_ENABLED: "true",
    DISPLAY_DEFAULT_DEVICE_ID: "ctrl-primary",
    DISPLAY_ALLOWED_DEVICE_IDS: "ctrl-primary",
  });
  const handler = createRequestHandler({
    store,
    getDisplayConfig: () => activeDisplayConfig,
  });
  const { server, baseUrl } = await startServer(handler);

  try {
    assert.deepEqual(
      [...PUBLIC_ROUTE_ALLOWLIST].sort(),
      [
        "/api/public/display/access-points",
        "/api/public/display/config",
        "/api/public/display/summary",
        "/display",
      ].sort()
    );

    // Every single protected route in REGISTERED_PROTECTED_ROUTES MUST return 401 without credentials
    for (const [method, routePath] of REGISTERED_PROTECTED_ROUTES) {
      assert.equal(PUBLIC_ROUTE_ALLOWLIST.has(routePath), false, `${routePath} must not be public`);
      const res = await fetch(`${baseUrl}${routePath}`, {
        method,
        headers: method === "POST" || method === "PUT" || method === "PATCH" ? { "Content-Type": "application/json" } : {},
        body: method === "POST" || method === "PUT" || method === "PATCH" ? "{}" : undefined,
      });
      assert.equal(
        res.status,
        401,
        `Protected route ${method} ${routePath} returned ${res.status} without authentication`
      );
    }

    // Invalid credential role also rejected cleanly with 401
    const badCred = await fetch(`${baseUrl}/api/v1/overview`, {
      headers: { "X-User-Role": "anonymous_guest" },
    });
    assert.equal(badCred.status, 401);

    // Public endpoints are reachable WITHOUT any authentication headers
    const pubCfg = await fetch(`${baseUrl}/api/public/display/config`);
    assert.equal(pubCfg.status, 200);
  } finally {
    server.close();
    store.close();
  }
});

test("Public display exposure controls, security headers, method/param guards, and response allow-list snapshot", async () => {
  const store = new HistoryStore(":memory:");
  seedTwoControllerDisplayStore(store);

  const overviewTopUsage = new OverviewTopUsageService(store);
  const responseCache = new ResponseCache();
  let envVars = {
    DISPLAY_ENABLED: "false",
    DISPLAY_ALLOWED_DEVICE_IDS: "ctrl-primary,ctrl-wing",
    DISPLAY_DEFAULT_DEVICE_ID: "ctrl-primary",
    DISPLAY_USER_LABEL_MODE: "masked",
    DISPLAY_SHOW_USERS: "true",
  };
  const handler = createRequestHandler({
    store,
    overviewTopUsage,
    responseCache,
    getDisplayConfig: () => readDisplayExposureConfig(envVars),
  });
  const { server, baseUrl } = await startServer(handler);

  try {
    // 1. Kill switch OFF (default) -> 404 everywhere
    for (const p of [
      "/display",
      "/api/public/display/config",
      "/api/public/display/access-points",
      "/api/public/display/summary",
    ]) {
      const rOff = await fetch(`${baseUrl}${p}`);
      assert.equal(rOff.status, 404, `Expected 404 on ${p} when DISPLAY_ENABLED=false`);
      assert.equal(rOff.headers.get("set-cookie"), null);
      assert.equal(rOff.headers.get("access-control-allow-origin"), null);
    }

    // Enable display with token + network check + masked mode
    envVars = {
      ...envVars,
      DISPLAY_ENABLED: "true",
      DISPLAY_ACCESS_TOKEN: "wallboard-secret-42",
      DISPLAY_ALLOWED_NETWORKS: "10.99.0.0/16",
    };

    // 2. Network CIDR restriction blocks 127.0.0.1 with generic 404
    const blockedNet = await fetch(`${baseUrl}/api/public/display/config?key=wallboard-secret-42`);
    assert.equal(blockedNet.status, 404);

    // Permit loopback and verify token requirement
    envVars.DISPLAY_ALLOWED_NETWORKS = "127.0.0.1/32,::1/128";
    const missingKey = await fetch(`${baseUrl}/api/public/display/summary`);
    assert.equal(missingKey.status, 404);
    const wrongKey = await fetch(`${baseUrl}/api/public/display/summary?key=wrong`);
    assert.equal(wrongKey.status, 404);

    // Clear token to simplify remaining tests
    envVars.DISPLAY_ACCESS_TOKEN = "";

    // 3. Reject non-GET with 405 + Allow: GET
    const postAttempt = await fetch(`${baseUrl}/api/public/display/summary`, { method: "POST" });
    assert.equal(postAttempt.status, 405);
    assert.equal(postAttempt.headers.get("allow"), "GET");

    // 4. Reject invalid params without reflecting input
    const badRange = await fetch(`${baseUrl}/api/public/display/summary?range=<script>alert(1)</script>`);
    assert.equal(badRange.status, 400);
    const badRangeBody = await badRange.text();
    assert.equal(badRangeBody.includes("script"), false);

    // 5. Non-display-enabled device (ctrl-hidden) indistinguishable from unknown ID (ctrl-unknown)
    const hiddenRes = await fetch(`${baseUrl}/api/public/display/summary?device=ctrl-hidden`);
    const unknownRes = await fetch(`${baseUrl}/api/public/display/summary?device=ctrl-unknown`);
    assert.equal(hiddenRes.status, 404);
    assert.equal(unknownRes.status, 404);
    assert.equal(await hiddenRes.text(), await unknownRes.text());

    // 6. Security headers + response allow-list + zero sensitive values in serialized payload
    const sumRes = await fetch(`${baseUrl}/api/public/display/summary?range=24h`, {
      headers: {
        Cookie: "session=evil-cookie",
        "X-User-Role": "administrator",
        "X-Managed-Device-Id": "ctrl-wing",
      },
    });
    assert.equal(sumRes.status, 200);
    assert.equal(sumRes.headers.get("x-content-type-options"), "nosniff");
    assert.equal(sumRes.headers.get("referrer-policy"), "no-referrer");
    assert.equal(sumRes.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(sumRes.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(sumRes.headers.get("x-frame-options"), "DENY");
    assert.match(sumRes.headers.get("content-security-policy") || "", /frame-ancestors 'none'/);
    assert.equal(sumRes.headers.get("set-cookie"), null);
    assert.equal(sumRes.headers.get("access-control-allow-origin"), null);

    const rawText = await sumRes.text();
    // Never leaks MAC, IP, URLs, credentials, or domain names; ignores X-Managed-Device-Id header
    assert.equal(/([0-9a-f]{2}:){5}[0-9a-f]{2}/i.test(rawText), false, "MAC address leaked in public summary");
    assert.equal(/172\.17\.|172\.18\.|203\.0\.113\./.test(rawText), false, "IP address leaked in public summary");
    assert.equal(rawText.includes("https://"), false);
    assert.equal(rawText.includes("eyesmartemr.in"), false);
    assert.equal(rawText.includes("secret-primary-api-key"), false);
    assert.equal(rawText.includes("ayushman-laptop"), false, "Full client hostname leaked in masked mode");

    const sumJson = JSON.parse(rawText);
    // Ignored header X-Managed-Device-Id and resolved default ctrl-primary
    assert.equal(sumJson.scope.controller_id, "ctrl-primary");
    assert.deepEqual(
      Object.keys(sumJson).sort(),
      [
        "applications",
        "attribution_rule",
        "build_version",
        "counts",
        "data_age_seconds",
        "data_source",
        "generated_at",
        "last_updated_at",
        "resolution",
        "scope",
        "show_users",
        "totals",
        "user_label_mode",
        "users",
      ].sort()
    );
    assert.deepEqual(
      Object.keys(sumJson.applications[0]).sort(),
      ["bytes_rx", "bytes_total", "bytes_tx", "category", "name", "rank", "share_pct", "top_sites"].sort()
    );
    assert.deepEqual(
      Object.keys(sumJson.users[0]).sort(),
      ["bytes_rx", "bytes_total", "bytes_tx", "device_type", "label", "rank", "share_pct"].sort()
    );
    // Masked label matches section 4.4 pattern: ayushman-laptop -> ayu••••top, with server-side device_type
    const ayUser = sumJson.users.find((u) => u.label === "ayu••••top");
    assert.ok(ayUser);
    assert.equal(ayUser.device_type, "laptop");
    const wiredUser = sumJson.users.find((u) => u.label === "pac••••srv");
    assert.ok(wiredUser);
    assert.equal(wiredUser.device_type, "server");
    // Unnamed client whose raw name was an IP falls back cleanly to "Device NN" with "unknown" device_type
    assert.equal(rawText.includes("172••••"), false);
    const unkUser = sumJson.users.find((u) => /^Device \d{2}$/.test(u.label));
    assert.ok(unkUser);
    assert.equal(unkUser.device_type, "unknown");
  } finally {
    server.close();
    store.close();
  }
});

test("Public display privacy modes (alias, hostname, hidden users), AP attribution, controller isolation, rate limiting & single-flight cache", async () => {
  const store = new HistoryStore(":memory:");
  seedTwoControllerDisplayStore(store);

  const overviewTopUsage = new OverviewTopUsageService(store);
  const responseCache = new ResponseCache();
  let computeCount = 0;
  const origGetTopUsage = overviewTopUsage.getTopUsage.bind(overviewTopUsage);
  overviewTopUsage.getTopUsage = (...args) => {
    computeCount += 1;
    return origGetTopUsage(...args);
  };

  let envVars = {
    DISPLAY_ENABLED: "true",
    DISPLAY_ALLOWED_DEVICE_IDS: "ctrl-primary,ctrl-wing",
    DISPLAY_DEFAULT_DEVICE_ID: "ctrl-primary",
    DISPLAY_USER_LABEL_MODE: "alias",
    DISPLAY_SHOW_USERS: "true",
  };
  const rateLimiter = new PublicDisplayRateLimiter({ maxRequests: 35, windowMs: 60_000 });
  const handler = createRequestHandler({
    store,
    overviewTopUsage,
    responseCache,
    getDisplayConfig: () => readDisplayExposureConfig(envVars),
    publicDisplay: undefined,
  });
  // Inject custom publicDisplay rateLimiter via standalone check too cleanly:
  const { PublicDisplayService } = await import("../public_display.mjs");
  const customService = new PublicDisplayService({
    store,
    overviewTopUsage,
    responseCache,
    rateLimiter,
    getConfig: () => readDisplayExposureConfig(envVars),
  });
  const srvHandler = createRequestHandler({
    store,
    overviewTopUsage,
    responseCache,
    publicDisplay: customService,
  });
  const { server, baseUrl } = await startServer(srvHandler);
  void handler;

  try {
    // 1. Dynamic Access Points include id + label ONLY (General Counsel, Ayushman, Gen-Reg)
    const apsRes = await (await fetch(`${baseUrl}/api/public/display/access-points`)).json();
    assert.deepEqual(
      apsRes.access_points.map((a) => a.label),
      ["Ayushman", "Gen-Reg", "General Counsel"]
    );
    assert.deepEqual(Object.keys(apsRes.access_points[0]).sort(), ["id", "label"]);

    // 2. Rename Access Point -> ID stays stable, label updates dynamically
    store.db
      .prepare("UPDATE device_inventory SET name = 'General Counsel Annex' WHERE device_id = 'ap-gc-uuid'")
      .run();

    // 3. Single-AP filter includes ONLY that AP's wireless clients (excludes wired & unknown-AP clients)
    const gcSum = await (
      await fetch(`${baseUrl}/api/public/display/summary?ap=ap-gc-uuid&range=24h`)
    ).json();
    assert.equal(gcSum.scope.ap_id, "ap-gc-uuid");
    assert.equal(gcSum.scope.ap_label, "General Counsel Annex");
    assert.equal(gcSum.totals.bytes_rx, 3_000_000);
    assert.equal(gcSum.totals.bytes_tx, 800_000);
    assert.equal(gcSum.counts.connected_clients, 18);
    assert.equal(gcSum.counts.active_users, 1);
    assert.equal(gcSum.applications[0].name, "Microsoft 365");
    // Alias mode produces daily-stable Device NN
    assert.match(gcSum.users[0].label, /^Device \d{2}$/);

    // 4. All Access Points includes wired (DICOM Sync 20M/4M) + wireless + unknown-AP clients
    const allSum = await (await fetch(`${baseUrl}/api/public/display/summary?range=24h`)).json();
    assert.equal(allSum.totals.bytes_rx, 30_000_000);
    assert.equal(allSum.applications[0].name, "DICOM Sync");
    assert.equal(allSum.counts.connected_clients, 140);

    // 5. Second controller stays cleanly isolated (Surgery Video Portal)
    const wingSum = await (
      await fetch(`${baseUrl}/api/public/display/summary?device=ctrl-wing&range=24h`)
    ).json();
    assert.equal(wingSum.scope.controller_id, "ctrl-wing");
    assert.equal(wingSum.applications.map((a) => a.name).join(","), "Surgery Video Portal");

    // 6. Hostname mode still hides IP-only client names; DISPLAY_SHOW_USER_IPS adds IP when enabled; DISPLAY_SHOW_USERS=false hides users
    envVars.DISPLAY_USER_LABEL_MODE = "hostname";
    responseCache.clear();
    const hostSum = await (await fetch(`${baseUrl}/api/public/display/summary?range=24h`)).json();
    const wiredNoIp = hostSum.users.find((u) => u.label === "pacs-wired-srv");
    assert.ok(wiredNoIp);
    assert.equal(Object.prototype.hasOwnProperty.call(wiredNoIp, "ip"), false);
    assert.equal(hostSum.users.some((u) => u.label.includes("172.17.30.77")), false);

    envVars.DISPLAY_SHOW_USER_IPS = "true";
    responseCache.clear();
    const hostWithIpSum = await (await fetch(`${baseUrl}/api/public/display/summary?range=24h`)).json();
    const wiredWithIp = hostWithIpSum.users.find((u) => u.label === "pacs-wired-srv");
    assert.ok(wiredWithIp);
    assert.equal(wiredWithIp.ip, "172.17.30.90");
    envVars.DISPLAY_SHOW_USER_IPS = "false";

    envVars.DISPLAY_SHOW_USERS = "false";
    responseCache.clear();
    const noUsersSum = await (await fetch(`${baseUrl}/api/public/display/summary?range=24h`)).json();
    assert.equal(noUsersSum.users, null);
    assert.equal(noUsersSum.show_users, false);

    // 7. Single-flight + cache: 10 concurrent identical requests compute once
    responseCache.clear();
    computeCount = 0;
    const batch = await Promise.all(
      Array.from({ length: 10 }, () =>
        fetch(`${baseUrl}/api/public/display/summary?device=ctrl-primary&ap=ap-ay-uuid&range=6h`)
      )
    );
    for (const r of batch) assert.equal(r.status, 200);
    assert.equal(computeCount, 1);

    // 8. Rate limit returns 429 with Retry-After after 35 requests
    let got429 = null;
    for (let i = 0; i < 30; i += 1) {
      const r = await fetch(`${baseUrl}/api/public/display/config`);
      if (r.status === 429) {
        got429 = r;
        break;
      }
    }
    assert.ok(got429, "Expected 429 from public rate limiter");
    assert.ok(Number(got429.headers.get("retry-after")) >= 1);
  } finally {
    server.close();
    store.close();
  }
});

test("classifyPublicDeviceType maps hostnames and device roles to safe allow-listed device icons without guessing IPs/MACs", () => {
  assert.equal(classifyPublicDeviceType("DESKTOP-OPD12"), "desktop");
  assert.equal(classifyPublicDeviceType("ayushman-laptop"), "laptop");
  assert.equal(classifyPublicDeviceType("Redmi-Note-9-Pro-Max"), "smartphone");
  assert.equal(classifyPublicDeviceType("wing-surgeon-ipad"), "tablet");
  assert.equal(classifyPublicDeviceType("Lobby-Smart-TV"), "smart_tv");
  assert.equal(classifyPublicDeviceType("OPD-LaserJet-Printer"), "printer");
  assert.equal(classifyPublicDeviceType("pacs-wired-srv"), "server");
  assert.equal(classifyPublicDeviceType("GS724TPv3"), "network_device");
  assert.equal(classifyPublicDeviceType("custom-host", { role: "switch" }), "network_device");
  assert.equal(classifyPublicDeviceType("172.17.30.77", { isWired: 0 }), "unknown");
  assert.equal(classifyPublicDeviceType("aa:bb:cc:dd:ee:ff", { isWired: 1 }), "unknown");
  assert.equal(classifyPublicDeviceType("opaque-device-name", { isWired: 1 }), "unknown");
});
