import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AuditLogService, scrubAuditDetail } from "../audit_log.mjs";
import {
  AuthService,
  generateTotpCode,
  hashPassword,
  verifyPassword,
} from "../auth_service.mjs";
import { ChangeManagementService } from "../change_service.mjs";
import { CredentialCipher } from "../credentials.mjs";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { createRequestHandler } from "../server.mjs";
import {
  validateCidr,
  validateControllerUrl,
  validateHostname,
  validateIpv4,
  validateLabel,
  validateMac,
  validatePort,
  validateSubnetMembership,
  validateSwitchPort,
  validateUsername,
  validateVlanId,
} from "../../shared/validation.mjs";

function makeTempDbPath(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return path.join(dir, "test.db");
}

function parseSetCookie(res) {
  const raw = res.headers.get("set-cookie") || "";
  const first = raw.split(";")[0] || "";
  return first;
}

async function startServer(handler) {
  const srv = http.createServer(handler);
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  return {
    server: srv,
    baseUrl: `http://127.0.0.1:${srv.address().port}`,
  };
}

test("Shared validation module passes all validation_vectors.json cases", () => {
  const vectorsPath = path.resolve(process.cwd(), "shared", "validation_vectors.json");
  const vectors = JSON.parse(fs.readFileSync(vectorsPath, "utf8"));

  const fns = {
    ipv4: (c) => validateIpv4(c.input),
    ipv4Host: (c) => validateIpv4(c.input, { hostOnly: true }),
    cidr: (c) => validateCidr(c.input),
    hostname: (c) => validateHostname(c.input),
    mac: (c) => validateMac(c.input),
    macDevice: (c) => validateMac(c.input, { deviceOnly: true }),
    vlan: (c) => validateVlanId(c.input),
    port: (c) => validatePort(c.input),
    controllerUrl: (c) => validateControllerUrl(c.input),
    label: (c) => validateLabel(c.input),
    username: (c) => validateUsername(c.input),
    subnetMembership: (c) => validateSubnetMembership(c.ip, c.subnet),
  };

  for (const [group, cases] of Object.entries(vectors)) {
    const fn = fns[group];
    assert.ok(fn, `Missing validator for vector group ${group}`);
    for (const c of cases) {
      const res = fn(c);
      assert.equal(
        res.ok,
        c.ok,
        `Vector ${group} failed for case ${JSON.stringify(c)}: got ${JSON.stringify(res)}`
      );
      if (c.ok && c.expected !== undefined) {
        assert.equal(res.value, c.expected);
      }
    }
  }
});

test("Phase 15 Auth, Sessions, TOTP, RBAC, Assignments, Two-Step Changes, Lockout, and Audit Chain", async () => {
  const dbPath = makeTempDbPath("unifi-p15-");
  const store = new HistoryStore(dbPath);
  const cipher = new CredentialCipher({
    env: { APP_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" },
  });
  let nowMs = Date.parse("2026-12-17T06:00:00.000Z");
  const nowFn = () => new Date(nowMs);
  const auditLog = new AuditLogService(store, { retentionDays: 365 });
  const authService = new AuthService(store, {
    cipher,
    auditLog,
    env: {
      LOGIN_MAX_ATTEMPTS: "3",
      LOGIN_LOCKOUT_MINUTES: "15",
      SESSION_IDLE_MINUTES: "30",
      SESSION_ABSOLUTE_HOURS: "12",
      AUTH_TOTP_REQUIRED_ROLES: "admin",
    },
    now: nowFn,
  });

  // Seed two managed devices
  await store.registry.createDevice(
    {
      id: "ctrl-a",
      name: "Block A Controller",
      base_url: "https://10.0.10.1",
      site_reference: "default",
      api_key: "secret-ro-key-a",
      enabled: true,
      is_default: true,
    },
    { actor: "system" }
  );
  await store.registry.createDevice(
    {
      id: "ctrl-b",
      name: "Block B Controller",
      base_url: "https://10.0.20.1",
      site_reference: "default",
      api_key: "secret-ro-key-b",
      enabled: true,
    },
    { actor: "system" }
  );

  // Seed device_inventory rows for ctrl-a (AP + Gateway)
  const invTs = nowFn().toISOString();
  store.db
    .prepare(
      `INSERT INTO device_inventory (device_id, controller_id, mac, site_id, model, role, name, is_online, first_seen_utc, last_seen_utc, updated_at_utc)
       VALUES (?, 'ctrl-a', ?, 'default', ?, ?, ?, 1, ?, ?, ?)`
    )
    .run("ap-1", "04:ec:d8:51:a7:01", "U6-Pro", "ap", "AP-Old", invTs, invTs, invTs);
  store.db
    .prepare(
      `INSERT INTO device_inventory (device_id, controller_id, mac, site_id, model, role, name, is_online, first_seen_utc, last_seen_utc, updated_at_utc)
       VALUES (?, 'ctrl-a', ?, 'default', ?, ?, ?, 1, ?, ?, ?)`
    )
    .run("gw-main", "04:ec:d8:51:a7:02", "UDM-Pro-Max", "gateway", "Main-GW", invTs, invTs, invTs);

  const appliedControllerCalls = [];
  const fakeExecutor = async ({ plan, deviceId }) => {
    appliedControllerCalls.push({ deviceId, action: plan.action, targetId: plan.target_id, after: plan.after });
    return { status: "applied", observed: plan.after, verified: true };
  };

  const changeService = new ChangeManagementService(store, {
    authService,
    auditLog,
    deviceRegistry: store.registry,
    controllerActionExecutor: fakeExecutor,
    env: { CONTROLLER_WRITES_ENABLED: "false" },
    now: nowFn,
  });

  const handler = createRequestHandler({
    store,
    auditLog,
    authService,
    changeService,
    allowPrivateControllerTests: true,
    allowLegacyHeaderAuthForTests: false,
    collector: {
      running: true,
      getHealth: () => ({ running: true, last_successful_collection_at: nowFn().toISOString() }),
    },
    getClient: () => {
      throw new Error("Should not hit live UniFi");
    },
  });

  const { server, baseUrl } = await startServer(handler);
  try {
    // 1. Spoofed X-User-Role header is strictly rejected with 401 when allowLegacyHeaderAuthForTests=false
    const spoofRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { "X-User-Role": "admin" },
    });
    assert.equal(spoofRes.status, 401);

    // 2. First-run setup status & token
    const setupStatus = await (await fetch(`${baseUrl}/api/v1/auth/setup-status`)).json();
    assert.equal(setupStatus.data.needs_initial_setup, true);
    const setupToken = authService.getPendingSetupToken();
    assert.ok(setupToken && setupToken.length >= 16);

    // Weak password rejected
    const weakSetup = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setup_token: setupToken,
        username: "admin.one",
        password: "password1234",
      }),
    });
    assert.equal(weakSetup.status, 400);

    // Valid Admin setup succeeds & sets HttpOnly cookie
    const adminPass = "S3cureAdminPass!2026";
    const okSetup = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setup_token: setupToken,
        username: "admin.one",
        display_name: "Primary Admin",
        password: adminPass,
      }),
    });
    assert.equal(okSetup.status, 201);
    const setCookieHeader = okSetup.headers.get("set-cookie") || "";
    assert.match(setCookieHeader, /HttpOnly/i);
    assert.match(setCookieHeader, /SameSite=Lax/i);
    const adminCookie = parseSetCookie(okSetup);
    const okSetupJson = await okSetup.json();
    const adminCsrf = okSetupJson.data.csrf_token;
    assert.equal(okSetupJson.data.user.role, "admin");

    // Setup token cannot be reused
    const reuseSetup = await fetch(`${baseUrl}/api/v1/auth/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        setup_token: setupToken,
        username: "admin.two",
        password: adminPass,
      }),
    });
    assert.equal(reuseSetup.status, 409);

    // 3. CSRF enforcement on non-GET
    const noCsrf = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    assert.equal(noCsrf.status, 403);

    // 4. Create Network Engineer & Viewer users + assign ctrl-a only
    const engPass = "EngineerPass!2026";
    const engRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({
        username: "r.sharma",
        display_name: "R. Sharma",
        role: "network_engineer",
        password: engPass,
      }),
    });
    assert.equal(engRes.status, 201);
    const engUser = (await engRes.json()).data;

    const viewerPass = "ViewerUserPass!2026";
    const viewerRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({
        username: "v.patel",
        display_name: "V. Patel",
        role: "viewer",
        password: viewerPass,
      }),
    });
    assert.equal(viewerRes.status, 201);
    const viewerUser = (await viewerRes.json()).data;

    // Viewer cannot be granted 'manage' assignment
    const badAssign = await fetch(`${baseUrl}/api/v1/admin/users/${viewerUser.id}/assignments`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ assignments: [{ device_id: "ctrl-a", level: "manage" }] }),
    });
    assert.equal(badAssign.status, 400);

    // Assign ctrl-a (manage) to engineer, ctrl-a (view) to viewer
    const okEngAssign = await fetch(`${baseUrl}/api/v1/admin/users/${engUser.id}/assignments`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ assignments: [{ device_id: "ctrl-a", level: "manage" }] }),
    });
    assert.equal(okEngAssign.status, 200);

    const okViewerAssign = await fetch(`${baseUrl}/api/v1/admin/users/${viewerUser.id}/assignments`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ assignments: [{ device_id: "ctrl-a", level: "view" }] }),
    });
    assert.equal(okViewerAssign.status, 200);

    // Last-admin safeguard: cannot demote or delete sole admin
    const demoteSelf = await fetch(`${baseUrl}/api/v1/admin/users/${okSetupJson.data.user.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ role: "viewer" }),
    });
    assert.equal(demoteSelf.status, 409);

    // 5. Brute-force lockout + generic error
    for (let i = 0; i < 3; i += 1) {
      const badLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "r.sharma", password: "WrongPassword123!" }),
      });
      assert.equal(badLogin.status, 401);
    }
    const lockedLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "r.sharma", password: engPass }),
    });
    assert.equal(lockedLogin.status, 429);

    // Advance clock 16 minutes -> lockout expires
    nowMs += 16 * 60 * 1000;
    const engLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "r.sharma", password: engPass }),
    });
    assert.equal(engLogin.status, 200);
    const engCookie = parseSetCookie(engLogin);
    const engLoginJson = await engLogin.json();
    const engCsrf = engLoginJson.data.csrf_token;

    // Viewer login
    const viewerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "v.patel", password: viewerPass }),
    });
    assert.equal(viewerLogin.status, 200);
    const viewerCookie = parseSetCookie(viewerLogin);

    // 6. Device isolation: Engineer sees ctrl-a only; ctrl-b returns 404 (indistinguishable from non-existent)
    const engDevices = await (
      await fetch(`${baseUrl}/api/v1/devices?scope=assigned`, { headers: { Cookie: engCookie } })
    ).json();
    assert.deepEqual(engDevices.data.map((d) => d.id), ["ctrl-a"]);

    const engUnassigned = await fetch(
      `${baseUrl}/api/v1/history/wan?managedDeviceId=ctrl-b&range=1h`,
      { headers: { Cookie: engCookie } }
    );
    assert.equal(engUnassigned.status, 404);
    const engNonExistent = await fetch(
      `${baseUrl}/api/v1/history/wan?managedDeviceId=ctrl-nope&range=1h`,
      { headers: { Cookie: engCookie } }
    );
    assert.equal(engNonExistent.status, 404);

    // Viewer cannot access per-client details or admin routes or packet analyzer
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/traffic/flows?managedDeviceId=ctrl-a`, { headers: { Cookie: viewerCookie } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/packets/sessions?managedDeviceId=ctrl-a`, { headers: { Cookie: viewerCookie } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/admin/users`, { headers: { Cookie: viewerCookie } })).status,
      403
    );
    assert.equal(
      (await fetch(`${baseUrl}/api/v1/audit`, { headers: { Cookie: viewerCookie } })).status,
      403
    );

    // 7. TOTP enrolment & verification for Admin
    const enrolRes = await fetch(`${baseUrl}/api/v1/auth/totp/enrol`, {
      method: "POST",
      headers: { Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    });
    assert.equal(enrolRes.status, 200);
    const enrolData = (await enrolRes.json()).data;
    const code = generateTotpCode(enrolData.secret, nowMs);
    const verifyTotpRes = await fetch(`${baseUrl}/api/v1/auth/totp/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ code }),
    });
    assert.equal(verifyTotpRes.status, 200);
    const recoveryCodes = (await verifyTotpRes.json()).data.recovery_codes;
    assert.equal(recoveryCodes.length, 8);

    // Login with TOTP required
    const adminT2 = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin.one", password: adminPass }),
    });
    assert.equal((await adminT2.json()).data.requires_totp, true);

    const adminT2Ok = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin.one", password: adminPass, recovery_code: recoveryCodes[0] }),
    });
    assert.equal(adminT2Ok.status, 200);

    // 8. Controller Write Guardrails + Two-Step Confirmation + Lockout Protection
    // Blocked while global CONTROLLER_WRITES_ENABLED=false
    const blockedWrite = await fetch(`${baseUrl}/api/v1/changes/preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: engCookie,
        "X-CSRF-Token": engCsrf,
      },
      body: JSON.stringify({
        device_id: "ctrl-a",
        action: "unifi_device_rename",
        params: { target_id: "ap-1", name: "AP-Lobby" },
      }),
    });
    assert.equal(blockedWrite.status, 403);

    // Enable global & per-device writes as Admin
    const settingsRes = await fetch(`${baseUrl}/api/v1/admin/settings`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({ CONTROLLER_WRITES_ENABLED: true }),
    });
    assert.equal(settingsRes.status, 200);
    store.db.prepare("UPDATE managed_devices SET writes_enabled = 1 WHERE id = 'ctrl-a'").run();

    // Lockout protection: gateway restart refused even for Admin
    const gwRestart = await fetch(`${baseUrl}/api/v1/changes/preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: adminCookie,
        "X-CSRF-Token": adminCsrf,
      },
      body: JSON.stringify({
        device_id: "ctrl-a",
        action: "unifi_device_restart",
        params: { unifi_device_id: "gw-main" },
      }),
    });
    assert.equal(gwRestart.status, 409);

    // Valid rename preview -> confirm
    const previewRes = await fetch(`${baseUrl}/api/v1/changes/preview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: engCookie,
        "X-CSRF-Token": engCsrf,
      },
      body: JSON.stringify({
        device_id: "ctrl-a",
        action: "unifi_device_rename",
        params: { unifi_device_id: "ap-1", name: "AP-Lobby" },
      }),
    });
    assert.equal(previewRes.status, 200);
    const previewJson = (await previewRes.json()).data;
    assert.ok(previewJson.change_id);
    assert.equal(appliedControllerCalls.length, 0);

    const confirmRes = await fetch(`${baseUrl}/api/v1/changes/${previewJson.change_id}/confirm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: engCookie,
        "X-CSRF-Token": engCsrf,
      },
      body: JSON.stringify({}),
    });
    assert.equal(confirmRes.status, 200);
    assert.equal(appliedControllerCalls.length, 1);

    // Single-use: second confirm rejected
    const secondConfirm = await fetch(`${baseUrl}/api/v1/changes/${previewJson.change_id}/confirm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: engCookie,
        "X-CSRF-Token": engCsrf,
      },
      body: JSON.stringify({}),
    });
    assert.equal(secondConfirm.status, 409);

    // 9. Audit Log integrity, append-only trigger, secret scrubbing, role scoping
    const verifyRes = await fetch(`${baseUrl}/api/v1/audit/verify`, {
      method: "POST",
      headers: { Cookie: adminCookie, "X-CSRF-Token": adminCsrf },
    });
    assert.equal(verifyRes.status, 200);
    assert.equal((await verifyRes.json()).data.ok, true);

    // Append-only triggers block UPDATE/DELETE
    assert.throws(() => {
      store.db.prepare("UPDATE audit_log SET action = 'tampered' WHERE id = 1").run();
    });
    assert.throws(() => {
      store.db.prepare("DELETE FROM audit_log WHERE id = 1").run();
    });

    // Engineer only sees own audit entries
    const engAudit = await (
      await fetch(`${baseUrl}/api/v1/audit`, { headers: { Cookie: engCookie } })
    ).json();
    assert.ok(engAudit.data.entries.every((r) => r.user_id === engUser.id));

    // Secret scrubbing ensures no raw passwords or API keys in audit_log
    const scrubbed = scrubAuditDetail({ password: "abc", api_key: "xyz", safe: "ok" });
    assert.equal(scrubbed.password, "[REDACTED]");
    assert.equal(scrubbed.api_key, "[REDACTED]");
    assert.equal(scrubbed.safe, "ok");

    // 10. Idle timeout expires session after 31 minutes
    nowMs += 31 * 60 * 1000;
    const expiredRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Cookie: engCookie },
    });
    assert.equal(expiredRes.status, 401);

    // 11. Legacy role migration
    const mig = authService.migrateLegacyRoles([
      { id: "leg-1", username: "legacy.inv", role: "investigator", password: "LegacyPassword!2026" },
    ]);
    assert.equal(mig.length, 1);
    assert.equal(mig[0].new_role, "network_engineer");
    assert.equal(mig[0].assignments.every((a) => a.level === "view"), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
});

test("Password hashing and verification use per-user scrypt salt", () => {
  const h1 = hashPassword("CorrectHorseBatteryStaple!");
  const h2 = hashPassword("CorrectHorseBatteryStaple!");
  assert.notEqual(h1, h2);
  assert.equal(verifyPassword("CorrectHorseBatteryStaple!", h1), true);
  assert.equal(verifyPassword("WrongPassword!2026", h1), false);
});
