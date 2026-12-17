import crypto from "node:crypto";
import { scrubAuditDetail } from "./audit_log.mjs";
import {
  validateControllerUrl,
  validateLabel,
  validateMac,
  validatePort,
  validateSubnetMembership,
  validateSwitchPort,
  validateVlanId,
} from "../shared/validation.mjs";

const CONTROLLER_WRITE_ACTIONS = new Set([
  "unifi_device_rename",
  "client_alias_set",
  "client_fixed_ip_set",
  "switch_port_profile_set",
  "switch_port_state_set",
  "unifi_device_restart",
]);

const REVERSIBLE_ACTIONS = new Set([
  "unifi_device_rename",
  "client_alias_set",
  "client_fixed_ip_set",
  "switch_port_profile_set",
  "switch_port_state_set",
  "settings_update",
  "alert_rules_update",
]);

function computePlanHash(plan) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        user_id: plan.user_id,
        device_id: plan.device_id ?? null,
        action: plan.action,
        target_id: plan.target_id ?? null,
        before: plan.before ?? null,
        after: plan.after ?? null,
        risk: plan.risk,
      })
    )
    .digest("hex");
}

function makeError(message, statusCode = 400, fields = null, reasonCode = null) {
  const err = new Error(message);
  err.statusCode = statusCode;
  if (fields) err.fields = fields;
  if (reasonCode) err.reasonCode = reasonCode;
  return err;
}

export class ChangeManagementService {
  constructor(
    store,
    {
      authService,
      auditLog,
      deviceRegistry,
      controllerActionExecutor = null,
      env = process.env,
      now = () => new Date(),
    } = {}
  ) {
    this.store = store;
    this.db = store.db;
    this.authService = authService;
    this.auditLog = auditLog;
    this.deviceRegistry = deviceRegistry;
    this.controllerActionExecutor = controllerActionExecutor;
    this.env = env;
    this.now = now;
    this.activeDeviceLocks = new Set();
  }

  isGlobalControllerWritesEnabled() {
    const row = this.db
      .prepare("SELECT value FROM system_settings WHERE key = 'CONTROLLER_WRITES_ENABLED'")
      .get();
    if (row) return String(row.value).toLowerCase() === "true";
    return String(this.env.CONTROLLER_WRITES_ENABLED || "false").trim().toLowerCase() === "true";
  }

  getSetting(key, fallback = null) {
    const row = this.db.prepare("SELECT value FROM system_settings WHERE key = ?").get(key);
    return row ? row.value : fallback;
  }

  getCatalog({ user, deviceId = null } = {}) {
    const globalWrites = this.isGlobalControllerWritesEnabled();
    const device = deviceId ? this.store.registry.getDevice(deviceId) : null;
    const deviceWrites = Boolean(device?.writes_enabled);
    const hasManage =
      user?.role === "admin" ||
      (deviceId ? this.authService.canAccessDevice(user, deviceId, "manage") : false);

    const controllerEnabled = globalWrites && deviceWrites && hasManage;
    let disabledReason = null;
    if (!globalWrites) disabledReason = "Disabled globally (CONTROLLER_WRITES_ENABLED=false)";
    else if (deviceId && !deviceWrites) disabledReason = "Disabled on this managed device (writes_enabled=false)";
    else if (deviceId && !hasManage) disabledReason = "Requires Manage access on this device";

    return {
      global_writes_enabled: globalWrites,
      device_writes_enabled: deviceWrites,
      controller_actions: [
        { action: "unifi_device_rename", label: "Rename UniFi Device", risk: "low", reversible: true, enabled: controllerEnabled, disabled_reason: disabledReason },
        { action: "client_alias_set", label: "Set Client Alias", risk: "low", reversible: true, enabled: controllerEnabled, disabled_reason: disabledReason },
        { action: "client_fixed_ip_set", label: "Set Client Fixed IP", risk: "medium", reversible: true, enabled: controllerEnabled, disabled_reason: disabledReason },
        { action: "switch_port_profile_set", label: "Set Switch Port VLAN / Profile", risk: "high", reversible: true, enabled: controllerEnabled, disabled_reason: disabledReason },
        { action: "switch_port_state_set", label: "Enable / Disable Switch Port", risk: "high", reversible: true, enabled: controllerEnabled, disabled_reason: disabledReason },
        { action: "unifi_device_restart", label: "Restart Adopted UniFi Device", risk: "high", reversible: false, enabled: controllerEnabled, disabled_reason: disabledReason },
      ],
    };
  }

  _checkActionRoleAndAssignment(user, action, deviceId) {
    if (!user) throw makeError("Authentication required", 401);
    const isAdminOnly =
      action.startsWith("user_") ||
      action.startsWith("device_") ||
      action === "settings_update";
    if (isAdminOnly && user.role !== "admin") {
      throw makeError("Forbidden: Admin role required", 403, null, "role_denied");
    }

    if (CONTROLLER_WRITE_ACTIONS.has(action)) {
      if (user.role === "viewer") {
        throw makeError("Forbidden: Viewer role cannot apply controller changes", 403, null, "role_denied");
      }
      if (!deviceId || !this.authService.canAccessDevice(user, deviceId, "manage")) {
        throw makeError("Managed device not found", 404, null, "assignment_denied");
      }
      if (!this.isGlobalControllerWritesEnabled()) {
        throw makeError("Controller write actions are globally disabled", 403, null, "writes_disabled_globally");
      }
      const dev = this.db
        .prepare("SELECT * FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
        .get(deviceId);
      if (!dev || !dev.writes_enabled) {
        throw makeError("Controller write actions are disabled for this device", 403, null, "writes_disabled_device");
      }
      return dev;
    }

    if (action === "alert_rules_update") {
      if (user.role === "viewer") {
        throw makeError("Forbidden: Viewer role cannot edit alert rules", 403, null, "role_denied");
      }
      if (deviceId && !this.authService.canAccessDevice(user, deviceId, "view")) {
        throw makeError("Managed device not found", 404, null, "assignment_denied");
      }
    }
    return null;
  }

  _assertPortNotProtected({ controllerId, deviceRow, portIdx, warnings }) {
    const portNum = Number(portIdx);
    const uplink = this.db
      .prepare("SELECT upstream_port FROM device_uplink_map WHERE controller_id = ? AND device_id = ?")
      .get(controllerId, deviceRow.device_id);
    if (uplink && Number(uplink.upstream_port) === portNum) {
      throw makeError(
        `Lockout protection: Port ${portNum} on ${deviceRow.name || deviceRow.device_id} is an uplink port and cannot be modified`,
        409,
        [{ field: "port_idx", code: "lockout_uplink_port", message: "Uplink ports cannot be disabled or re-tagged" }],
        "lockout_protection"
      );
    }

    const portState = this.db
      .prepare("SELECT * FROM switch_port_state WHERE controller_id = ? AND device_id = ? AND port_idx = ?")
      .get(controllerId, deviceRow.device_id, portNum);
    if (!portState) {
      throw makeError(
        `Port ${portNum} does not exist on switch '${deviceRow.name || deviceRow.device_id}'`,
        400,
        [{ field: "port_idx", code: "switch_port_missing", message: `Port ${portNum} not found in switch inventory` }]
      );
    }
    if (/uplink|trunk|wan|monitor/i.test(String(portState.port_name || ""))) {
      throw makeError(
        `Lockout protection: Port ${portNum} (${portState.port_name}) is a protected uplink/trunk/monitor path`,
        409,
        [{ field: "port_idx", code: "lockout_protected_port", message: "Protected uplink/trunk/monitor port cannot be modified" }],
        "lockout_protection"
      );
    }
    if (portState.poe_enabled) {
      warnings.push(`Port ${portNum} has PoE enabled (${portState.poe_power_w ?? 0} W).`);
    }
    const clients = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM client_association WHERE controller_id = ? AND LOWER(switch_mac) = LOWER(?) AND switch_port = ?")
      .get(controllerId, deviceRow.mac, portNum).cnt;
    if (clients > 0) {
      warnings.push(`${clients} client(s) are currently associated on port ${portNum}.`);
    }
    return { portState, affectedClients: Number(clients) };
  }

  _buildPlan({ user, deviceId, action, params = {} }) {
    const warnings = [];
    let risk = "low";
    let targetType = "system";
    let targetId = deviceId || "global";
    let before = {};
    let after = {};
    let affected = {};
    let confirmation = { type: "button", expected: null };

    if (action === "unifi_device_rename") {
      risk = "low";
      const nameRes = validateLabel(params.name, { field: "name" });
      if (!nameRes.ok) throw makeError(nameRes.error.message, 400, [nameRes.error]);
      const dev = this.db
        .prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND device_id = ?")
        .get(deviceId, params.unifi_device_id);
      if (!dev) throw makeError("UniFi device not found in inventory", 404);
      targetType = "unifi_device";
      targetId = dev.device_id;
      before = { name: dev.name ?? null, mac: dev.mac };
      after = { name: nameRes.value, mac: dev.mac };
    } else if (action === "client_alias_set") {
      risk = "low";
      const macRes = validateMac(params.mac, { deviceOnly: true });
      const aliasRes = validateLabel(params.alias, { field: "alias" });
      const errs = [];
      if (!macRes.ok) errs.push(macRes.error);
      if (!aliasRes.ok) errs.push(aliasRes.error);
      if (errs.length > 0) throw makeError(errs[0].message, 400, errs);
      const client = this.db
        .prepare("SELECT hostname FROM client_association WHERE controller_id = ? AND LOWER(mac) = LOWER(?) LIMIT 1")
        .get(deviceId, macRes.value);
      targetType = "client";
      targetId = macRes.value;
      before = { mac: macRes.value, alias: client?.hostname ?? null };
      after = { mac: macRes.value, alias: aliasRes.value };
    } else if (action === "client_fixed_ip_set") {
      risk = "medium";
      const macRes = validateMac(params.mac, { deviceOnly: true });
      const vlanRes = validateVlanId(params.vlan_id);
      const errs = [];
      if (!macRes.ok) errs.push(macRes.error);
      if (!vlanRes.ok) errs.push(vlanRes.error);
      if (errs.length > 0) throw makeError(errs[0].message, 400, errs);

      const netRow = this.db
        .prepare("SELECT * FROM network_inventory WHERE controller_id = ? AND vlan_id = ? LIMIT 1")
        .get(deviceId, vlanRes.value);
      if (!netRow || !netRow.subnet_cidr) {
        throw makeError(`VLAN ${vlanRes.value} subnet not found on controller`, 400, [
          { field: "vlan_id", code: "vlan_not_found", message: `VLAN ${vlanRes.value} does not exist on this controller` },
        ]);
      }
      const subRes = validateSubnetMembership(params.ip, netRow.subnet_cidr);
      if (!subRes.ok) throw makeError(subRes.error.message, 400, [subRes.error]);
      if (netRow.gateway_ip && netRow.gateway_ip === subRes.value) {
        throw makeError("IP collides with the VLAN gateway address", 400, [
          { field: "ip", code: "ip_gateway_collision", message: `${subRes.value} is the gateway IP` },
        ]);
      }
      const existingClient = this.db
        .prepare("SELECT mac, ip FROM clients WHERE controller_id = ? AND ip = ? AND LOWER(mac) != LOWER(?) LIMIT 1")
        .get(deviceId, subRes.value, macRes.value);
      if (existingClient) {
        throw makeError(`IP ${subRes.value} is already in use by ${existingClient.mac}`, 409, [
          { field: "ip", code: "ip_conflict", message: `${subRes.value} is already assigned to another client` },
        ]);
      }
      const curClient = this.db
        .prepare("SELECT ip FROM clients WHERE controller_id = ? AND LOWER(mac) = LOWER(?) LIMIT 1")
        .get(deviceId, macRes.value);
      targetType = "client";
      targetId = macRes.value;
      before = { mac: macRes.value, vlan_id: vlanRes.value, ip: curClient?.ip ?? null };
      after = { mac: macRes.value, vlan_id: vlanRes.value, ip: subRes.value };
    } else if (action === "switch_port_profile_set") {
      risk = "high";
      const sw = this.db
        .prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND device_id = ? AND role = 'switch'")
        .get(deviceId, params.switch_id);
      if (!sw) throw makeError("Switch not found in inventory", 404);
      const portRes = validatePort(params.port_idx, { field: "port_idx" });
      const vlanRes = validateVlanId(params.native_vlan, { field: "native_vlan" });
      const errs = [];
      if (!portRes.ok) errs.push(portRes.error);
      if (!vlanRes.ok) errs.push(vlanRes.error);
      if (errs.length > 0) throw makeError(errs[0].message, 400, errs);
      const netRow = this.db
        .prepare("SELECT * FROM network_inventory WHERE controller_id = ? AND vlan_id = ? LIMIT 1")
        .get(deviceId, vlanRes.value);
      if (!netRow) {
        throw makeError(`VLAN ${vlanRes.value} does not exist on controller`, 400, [
          { field: "native_vlan", code: "vlan_not_found", message: `VLAN ${vlanRes.value} not found on controller` },
        ]);
      }
      if (netRow.purpose === "management" || /mgmt|management/i.test(String(netRow.name || ""))) {
        throw makeError("Lockout protection: Cannot re-assign management VLAN", 409, null, "lockout_protection");
      }
      const { portState, affectedClients } = this._assertPortNotProtected({
        controllerId: deviceId,
        deviceRow: sw,
        portIdx: portRes.value,
        warnings,
      });
      targetType = "switch_port";
      targetId = `${sw.name || sw.device_id}/${portRes.value}`;
      before = { switch_id: sw.device_id, port_idx: portRes.value, native_vlan: portState.vlan_id ?? null };
      after = { switch_id: sw.device_id, port_idx: portRes.value, native_vlan: vlanRes.value, network_name: netRow.name };
      affected = { connected_clients: affectedClients, poe_devices: portState.poe_enabled ? 1 : 0 };
      confirmation = { type: "typed", expected: `${sw.name || sw.device_id} port ${portRes.value}`, requires_password: true };
    } else if (action === "switch_port_state_set") {
      risk = "high";
      const sw = this.db
        .prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND device_id = ? AND role = 'switch'")
        .get(deviceId, params.switch_id);
      if (!sw) throw makeError("Switch not found in inventory", 404);
      const portRes = validatePort(params.port_idx, { field: "port_idx" });
      if (!portRes.ok) throw makeError(portRes.error.message, 400, [portRes.error]);
      const { portState, affectedClients } = this._assertPortNotProtected({
        controllerId: deviceId,
        deviceRow: sw,
        portIdx: portRes.value,
        warnings,
      });
      const nextEnabled = Boolean(params.enabled);
      targetType = "switch_port";
      targetId = `${sw.name || sw.device_id}/${portRes.value}`;
      before = { switch_id: sw.device_id, port_idx: portRes.value, enabled: Boolean(portState.is_up) };
      after = { switch_id: sw.device_id, port_idx: portRes.value, enabled: nextEnabled };
      affected = { connected_clients: affectedClients };
      confirmation = { type: "typed", expected: `${sw.name || sw.device_id} port ${portRes.value}`, requires_password: true };
    } else if (action === "unifi_device_restart") {
      risk = "high";
      const dev = this.db
        .prepare("SELECT * FROM device_inventory WHERE controller_id = ? AND device_id = ?")
        .get(deviceId, params.unifi_device_id);
      if (!dev) throw makeError("Adopted UniFi device not found", 404);
      if (dev.role === "gateway") {
        throw makeError("Lockout protection: Restarting the gateway/controller is not permitted", 409, null, "lockout_protection");
      }
      targetType = "unifi_device";
      targetId = dev.name || dev.device_id;
      before = { device_id: dev.device_id, name: dev.name, role: dev.role, is_online: Boolean(dev.is_online) };
      after = { device_id: dev.device_id, action: "restart" };
      warnings.push("Restarting this device will temporarily disconnect its downstream clients.");
      confirmation = { type: "typed", expected: dev.name || dev.device_id, requires_password: true };
    } else if (action === "settings_update") {
      risk = "medium";
      targetType = "settings";
      targetId = String(params.key || "system_settings");
      const key = String(params.key || "").trim();
      const allowedKeys = new Set([
        "VIEWER_SEES_CLIENT_NAMES",
        "CONTROLLER_WRITES_ENABLED",
        "DISPLAY_USER_LABEL_MODE",
        "DISPLAY_SHOW_USER_IPS",
        "DISPLAY_SHOW_USERS",
        "AUDIT_RETENTION_DAYS",
      ]);
      if (!allowedKeys.has(key)) throw makeError(`Unsupported setting '${key}'`, 400);
      before = { key, value: this.getSetting(key, null) };
      after = { key, value: String(params.value ?? "") };
    } else if (action === "device_rotate_credentials" || action === "device_remove") {
      risk = "high";
      const dev = this.store.registry.getDevice(deviceId || params.device_id);
      if (!dev) throw makeError("Managed device not found", 404);
      targetType = "managed_device";
      targetId = dev.id;
      before = { id: dev.id, name: dev.name, enabled: dev.enabled };
      after = action === "device_remove" ? { removed: true, keep_history: params.keep_history !== false } : { credentials_rotated: true };
      confirmation = { type: "typed", expected: dev.name, requires_password: true };
    } else if (action === "user_role_change" || action === "user_password_reset") {
      risk = "high";
      const targetUser = this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(params.target_user_id);
      if (!targetUser) throw makeError("User not found", 404);
      targetType = "user";
      targetId = targetUser.id;
      before = { username: targetUser.username, role: targetUser.role };
      after = action === "user_role_change" ? { username: targetUser.username, role: params.role } : { username: targetUser.username, password_reset: true };
      confirmation = { type: "typed", expected: targetUser.username, requires_password: true };
    } else if (action === "alert_rules_update") {
      risk = "medium";
      targetType = "alert_rules";
      targetId = deviceId || "ctrl-primary";
      before = { rules_count: Array.isArray(params.rules) ? params.rules.length : 0 };
      after = { rules: params.rules || [] };
    } else if (action === "device_add") {
      risk = "medium";
      const urlRes = validateControllerUrl(params.base_url, {
        allowPublic: String(this.env.ALLOW_PUBLIC_CONTROLLER_HOSTS || "false").toLowerCase() === "true",
      });
      const nameRes = validateLabel(params.name, { field: "name" });
      const errs = [];
      if (!nameRes.ok) errs.push(nameRes.error);
      if (!urlRes.ok) errs.push(urlRes.error);
      if (errs.length > 0) throw makeError(errs[0].message, 400, errs);
      targetType = "managed_device";
      targetId = nameRes.value;
      before = { exists: false };
      after = { name: nameRes.value, base_url: urlRes.value, site_id: params.site_id || "default" };
    } else {
      throw makeError(`Unsupported change action '${action}'`, 400);
    }

    return {
      user_id: user.id,
      device_id: deviceId || null,
      action,
      target_type: targetType,
      target_id: targetId,
      before,
      after,
      affected,
      risk,
      warnings,
      confirmation,
      reversible: REVERSIBLE_ACTIONS.has(action),
    };
  }

  previewChange({ user, deviceId = null, action, params = {}, parentChangeId = null }, ctx = {}) {
    try {
      this._checkActionRoleAndAssignment(user, action, deviceId);
      const plan = this._buildPlan({ user, deviceId, action, params });
      const nowDate = this.now();
      const nowIso = nowDate.toISOString();
      const expiresAt = new Date(nowDate.getTime() + 5 * 60_000).toISOString();
      const changeId = `chg_${crypto.randomBytes(8).toString("hex")}`;
      const planHash = computePlanHash(plan);

      this.db
        .prepare(
          `INSERT INTO change_requests
             (id, user_id, username, role, device_id, action, target_type, target_id,
              params_redacted, plan_json, plan_hash, risk, status, created_at, expires_at, before_json, parent_change_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
        )
        .run(
          changeId,
          user.id,
          user.username,
          user.role,
          plan.device_id,
          plan.action,
          plan.target_type,
          plan.target_id,
          JSON.stringify(scrubAuditDetail(params)),
          JSON.stringify(plan),
          planHash,
          plan.risk,
          nowIso,
          expiresAt,
          JSON.stringify(plan.before),
          parentChangeId
        );

      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: "change_preview",
        targetType: plan.target_type,
        targetId: plan.target_id,
        deviceId: plan.device_id,
        changeId,
        result: "success",
        detail: { change_action: action, risk: plan.risk, before: plan.before, after: plan.after },
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });

      return {
        change_id: changeId,
        ...plan,
        plan_hash: planHash,
        expires_at: expiresAt,
      };
    } catch (err) {
      this.auditLog.record({
        userId: user?.id ?? null,
        username: user?.username || "unknown",
        role: user?.role || "anonymous",
        action: "change_preview",
        targetId: params?.target_id || deviceId || action,
        deviceId,
        result: err.statusCode === 403 || err.statusCode === 404 ? "denied" : "failure",
        reason_code: err.reasonCode || (err.fields ? "validation_failed" : "preview_error"),
        detail: { change_action: action, error: err.message, fields: err.fields || null },
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      throw err;
    }
  }

  async confirmChange({ user, changeId, typedConfirmation = "", password = "" }, ctx = {}) {
    const reqRow = this.db.prepare("SELECT * FROM change_requests WHERE id = ?").get(changeId);
    if (!reqRow) {
      throw makeError("Change request not found", 404);
    }
    if (reqRow.user_id !== user.id) {
      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: "change_confirm",
        targetType: reqRow.target_type,
        targetId: reqRow.target_id,
        deviceId: reqRow.device_id,
        changeId,
        result: "denied",
        reason_code: "wrong_user",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      throw makeError("Forbidden: change belongs to another user", 403);
    }
    if (reqRow.status !== "pending") {
      throw makeError(`Change request already ${reqRow.status}`, 409);
    }
    if (Date.parse(reqRow.expires_at) <= this.now().getTime()) {
      this.db.prepare("UPDATE change_requests SET status = 'expired' WHERE id = ?").run(changeId);
      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: "change_expired",
        targetType: reqRow.target_type,
        targetId: reqRow.target_id,
        deviceId: reqRow.device_id,
        changeId,
        result: "expired",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      throw makeError("Change preview has expired. Please preview again.", 410);
    }

    const plan = JSON.parse(reqRow.plan_json);
    if (computePlanHash(plan) !== reqRow.plan_hash) {
      throw makeError("Plan integrity mismatch", 409);
    }

    // Re-check role & assignment right before confirming
    this._checkActionRoleAndAssignment(user, plan.action, plan.device_id);

    if (plan.risk === "high") {
      const expectedText = String(plan.confirmation?.expected || "").trim();
      if (String(typedConfirmation || "").trim() !== expectedText) {
        this.auditLog.record({
          userId: user.id,
          username: user.username,
          role: user.role,
          action: "change_confirm",
          targetType: reqRow.target_type,
          targetId: reqRow.target_id,
          deviceId: reqRow.device_id,
          changeId,
          result: "failure",
          reason_code: "typed_confirmation_mismatch",
          sourceIp: ctx.sourceIp,
          userAgent: ctx.userAgent,
          requestId: ctx.requestId,
        });
        throw makeError(`Typed confirmation must exactly match '${expectedText}'`, 400);
      }
      if (!this.authService.verifyUserPassword(user.id, password)) {
        this.auditLog.record({
          userId: user.id,
          username: user.username,
          role: user.role,
          action: "change_confirm",
          targetType: reqRow.target_type,
          targetId: reqRow.target_id,
          deviceId: reqRow.device_id,
          changeId,
          result: "failure",
          reason_code: "reauth_failed",
          sourceIp: ctx.sourceIp,
          userAgent: ctx.userAgent,
          requestId: ctx.requestId,
        });
        throw makeError("Password re-authentication failed", 401);
      }
    }

    const lockKey = plan.device_id || "__global__";
    if (this.activeDeviceLocks.has(lockKey)) {
      throw makeError("Another change is already in progress for this device", 409);
    }
    this.activeDeviceLocks.add(lockKey);

    try {
      // Re-verify live "before" state matches stored plan.before where applicable
      if (plan.action === "unifi_device_rename") {
        const cur = this.db
          .prepare("SELECT name FROM device_inventory WHERE controller_id = ? AND device_id = ?")
          .get(plan.device_id, plan.after ? plan.target_id : plan.target_id);
        if ((cur?.name ?? null) !== (plan.before?.name ?? null)) {
          this.db.prepare("UPDATE change_requests SET status = 'rejected' WHERE id = ?").run(changeId);
          throw makeError("Device state changed since preview. Request a new preview.", 409);
        }
      }

      const nowIso = this.now().toISOString();
      this.db
        .prepare("UPDATE change_requests SET status = 'confirmed', confirmed_at = ? WHERE id = ?")
        .run(nowIso, changeId);

      let outcome = { status: "applied", observed: plan.after, verified: true };
      if (CONTROLLER_WRITE_ACTIONS.has(plan.action)) {
        if (typeof this.controllerActionExecutor === "function") {
          outcome = await this.controllerActionExecutor({ plan, deviceId: plan.device_id });
        } else {
          // Local inventory reflection fallback when no controller executor is injected
          this._applyControllerStateLocal(plan);
        }
      } else if (plan.action === "settings_update") {
        this.db
          .prepare(
            `INSERT INTO system_settings (key, value, updated_by, updated_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
          )
          .run(plan.after.key, plan.after.value, user.username, nowIso);
      } else if (plan.action === "user_role_change") {
        this.authService.updateUser(plan.target_id, { role: plan.after.role }, user, ctx);
      } else if (plan.action === "device_remove") {
        this.store.registry.softDeleteDevice(plan.target_id, user.username);
      }

      const finalStatus =
        outcome.status === "failed"
          ? "failed"
          : outcome.status === "partial"
            ? "partial"
            : "applied";
      const appliedAt = this.now().toISOString();
      this.db
        .prepare(
          `UPDATE change_requests
           SET status = ?, applied_at = ?, after_json = ?, result_json = ?
           WHERE id = ?`
        )
        .run(finalStatus, appliedAt, JSON.stringify(outcome.observed ?? plan.after), JSON.stringify(outcome), changeId);

      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: `change_apply_${plan.action}`,
        targetType: reqRow.target_type,
        targetId: reqRow.target_id,
        deviceId: reqRow.device_id,
        changeId,
        result: finalStatus === "failed" ? "failure" : "success",
        detail: { before: plan.before, after: plan.after, observed: outcome.observed ?? null, verified: Boolean(outcome.verified) },
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });

      return {
        change_id: changeId,
        status: finalStatus,
        action: plan.action,
        before: plan.before,
        after: plan.after,
        observed: outcome.observed ?? plan.after,
        verified: Boolean(outcome.verified),
        reversible: plan.reversible,
      };
    } finally {
      this.activeDeviceLocks.delete(lockKey);
    }
  }

  _applyControllerStateLocal(plan) {
    if (plan.action === "unifi_device_rename") {
      this.db
        .prepare("UPDATE device_inventory SET name = ? WHERE controller_id = ? AND device_id = ?")
        .run(plan.after.name, plan.device_id, plan.target_id);
      const readBack = this.db
        .prepare("SELECT name FROM device_inventory WHERE controller_id = ? AND device_id = ?")
        .get(plan.device_id, plan.target_id);
      return { status: "applied", observed: { name: readBack?.name }, verified: readBack?.name === plan.after.name };
    }
    if (plan.action === "switch_port_profile_set") {
      this.db
        .prepare("UPDATE switch_port_state SET vlan_id = ? WHERE controller_id = ? AND device_id = ? AND port_idx = ?")
        .run(plan.after.native_vlan, plan.device_id, plan.after.switch_id, plan.after.port_idx);
      const readBack = this.db
        .prepare("SELECT vlan_id FROM switch_port_state WHERE controller_id = ? AND device_id = ? AND port_idx = ?")
        .get(plan.device_id, plan.after.switch_id, plan.after.port_idx);
      return { status: "applied", observed: { native_vlan: readBack?.vlan_id }, verified: readBack?.vlan_id === plan.after.native_vlan };
    }
    if (plan.action === "switch_port_state_set") {
      this.db
        .prepare("UPDATE switch_port_state SET is_up = ? WHERE controller_id = ? AND device_id = ? AND port_idx = ?")
        .run(plan.after.enabled ? 1 : 0, plan.device_id, plan.after.switch_id, plan.after.port_idx);
      const readBack = this.db
        .prepare("SELECT is_up FROM switch_port_state WHERE controller_id = ? AND device_id = ? AND port_idx = ?")
        .get(plan.device_id, plan.after.switch_id, plan.after.port_idx);
      return { status: "applied", observed: { enabled: Boolean(readBack?.is_up) }, verified: Boolean(readBack?.is_up) === plan.after.enabled };
    }
    return { status: "applied", observed: plan.after, verified: true };
  }

  cancelChange({ user, changeId }, ctx = {}) {
    const reqRow = this.db.prepare("SELECT * FROM change_requests WHERE id = ?").get(changeId);
    if (!reqRow) throw makeError("Change request not found", 404);
    if (reqRow.user_id !== user.id && user.role !== "admin") {
      throw makeError("Forbidden", 403);
    }
    if (reqRow.status !== "pending") {
      throw makeError(`Cannot cancel change with status '${reqRow.status}'`, 409);
    }
    this.db.prepare("UPDATE change_requests SET status = 'cancelled' WHERE id = ?").run(changeId);
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "change_cancelled",
      targetType: reqRow.target_type,
      targetId: reqRow.target_id,
      deviceId: reqRow.device_id,
      changeId,
      result: "cancelled",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return { change_id: changeId, status: "cancelled" };
  }

  listChanges({ user, deviceId = null, limit = 50 } = {}) {
    const where = [];
    const params = [];
    if (user.role !== "admin") {
      where.push("user_id = ?");
      params.push(user.id);
    }
    if (deviceId) {
      where.push("device_id = ?");
      params.push(deviceId);
    }
    const sqlWhere = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    return this.db
      .prepare(
        `SELECT id, user_id, username, role, device_id, action, target_type, target_id,
                risk, status, created_at, expires_at, confirmed_at, applied_at,
                before_json, after_json, result_json, parent_change_id
         FROM change_requests
         ${sqlWhere}
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(...params, Math.min(200, Math.max(1, Number(limit) || 50)))
      .map((r) => ({
        ...r,
        before: r.before_json ? JSON.parse(r.before_json) : null,
        after: r.after_json ? JSON.parse(r.after_json) : null,
        result: r.result_json ? JSON.parse(r.result_json) : null,
      }));
  }
}
