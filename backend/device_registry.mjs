import crypto from "node:crypto";
import tls from "node:tls";
import { sanitizeSecretString } from "./credentials.mjs";
import { assertSafeControllerUrl, ConnectionTestRateLimiter } from "./ssrf_policy.mjs";
import { UniFiIntegrationClient } from "./unifi_integration.mjs";

function slugifyId(name) {
  const base = String(name || "ctrl")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "ctrl";
  return `ctrl-${base}-${crypto.randomUUID().slice(0, 6)}`;
}

function classifyConnectionError(err) {
  if (err?.category) return err.category;
  const code = err?.code || "";
  const msg = String(err?.message || "").toLowerCase();
  if (err?.statusCode === 401 || err?.statusCode === 403 || msg.includes("401") || msg.includes("403")) {
    return "auth_failed";
  }
  if (msg.includes("timed out") || code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") {
    return "timeout";
  }
  if (msg.includes("certificate") || msg.includes("tls") || msg.includes("ssl") || code?.startsWith("ERR_TLS")) {
    return "tls_error";
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return "dns_failed";
  }
  if (code === "ECONNREFUSED" || code === "EHOSTUNREACH" || code === "ENETUNREACH") {
    return "unreachable";
  }
  return "connection_error";
}

function sanitizeDeviceRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? null,
    base_url: row.base_url,
    api_type: row.api_type,
    site_id: row.site_id,
    local_base_url: row.local_base_url ?? null,
    local_user: row.local_user ?? null,
    verify_tls: row.verify_tls,
    cert_fingerprint: row.cert_fingerprint ?? null,
    has_api_key: Boolean(row.api_key_secret_ref),
    has_local_credentials: Boolean(row.local_secret_ref),
    has_change_credentials: Boolean(row.change_api_key_secret_ref || row.change_local_secret_ref),
    credentials_updated_at: row.credentials_updated_at ?? row.updated_at ?? null,
    writes_enabled: Boolean(row.writes_enabled),
    display_enabled: Boolean(row.display_enabled),
    disabled: Boolean(row.disabled),
    enabled: Boolean(row.enabled),
    is_default: Boolean(row.is_default),
    connection_status: row.connection_status || (row.enabled ? "unknown" : "disabled"),
    last_successful_connection_at: row.last_successful_connection_at ?? null,
    last_tested_at: row.last_tested_at ?? null,
    last_latency_ms: row.last_latency_ms !== null && row.last_latency_ms !== undefined ? Number(row.last_latency_ms) : null,
    last_error_at: row.last_error_at ?? null,
    last_error_summary: row.last_error_summary ?? null,
    last_error_category: row.last_error_category ?? null,
    deleted_at: row.deleted_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class DeviceRegistryService {
  constructor(store, { cipher, testClientFactory = null, urlPolicyOpts = {} } = {}) {
    this.store = store;
    this.db = store.db;
    this.cipher = cipher;
    this.testClientFactory = testClientFactory;
    this.urlPolicyOpts = urlPolicyOpts;
    this.rateLimiter = new ConnectionTestRateLimiter({ maxAttempts: 12, windowMs: 60_000 });
  }

  _saveSecret(secretRef, plaintext, nowIso) {
    const enc = this.cipher.encrypt(plaintext);
    this.db
      .prepare(
        `INSERT INTO managed_device_secrets (secret_ref, ciphertext, iv, auth_tag, key_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(secret_ref) DO UPDATE SET
           ciphertext = excluded.ciphertext,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           key_version = excluded.key_version,
           updated_at = excluded.updated_at`
      )
      .run(secretRef, enc.ciphertext, enc.iv, enc.authTag, enc.keyVersion, nowIso, nowIso);
  }

  _readSecret(secretRef) {
    if (!secretRef) return "";
    const row = this.db
      .prepare("SELECT ciphertext, iv, auth_tag FROM managed_device_secrets WHERE secret_ref = ?")
      .get(secretRef);
    if (!row) return "";
    return this.cipher.decrypt({
      ciphertext: row.ciphertext,
      iv: row.iv,
      authTag: row.auth_tag,
    });
  }

  _appendAudit({ controllerId, actor = "system", action, summary, before = null, after = null, nowIso = new Date().toISOString() }) {
    this.db
      .prepare(
        `INSERT INTO managed_device_audit_log (controller_id, actor, action, summary, before_json, after_json, created_at_utc)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        controllerId,
        actor,
        action,
        summary,
        before ? JSON.stringify(before) : null,
        after ? JSON.stringify(after) : null,
        nowIso
      );
  }

  bootstrapFromEnv(env = {}) {
    const existingCount = this.db
      .prepare("SELECT COUNT(*) AS c FROM managed_devices")
      .get().c;
    const nowIso = new Date().toISOString();

    const entries = [];
    const primaryHost = (env.UNIFI_HOST || env.UNIFI_LOCAL_BASE_URL || "").trim();
    if (primaryHost) {
      entries.push({
        id: env.UNIFI_PRIMARY_DEVICE_ID || "ctrl-primary",
        name: env.UNIFI_DEVICE_NAME || "Primary UniFi Controller",
        description: env.UNIFI_DEVICE_DESCRIPTION || "Bootstrapped from environment configuration",
        base_url: primaryHost.replace(/\/+$/, ""),
        api_type: "official_integration",
        api_key: env.UNIFI_API_KEY || "",
        site_id: env.UNIFI_LOCAL_SITE || "default",
        local_base_url: (env.UNIFI_LOCAL_BASE_URL || primaryHost).replace(/\/+$/, ""),
        local_user: env.UNIFI_LOCAL_USER || null,
        local_pass: env.UNIFI_LOCAL_PASS || "",
        verify_tls: String(env.UNIFI_VERIFY_TLS ?? "true"),
        cert_fingerprint: env.UNIFI_CERT_FINGERPRINT || null,
        is_default: 1,
        enabled: 1,
      });
    }

    // Optional JSON array of extra controllers in UNIFI_MANAGED_DEVICES
    if (env.UNIFI_MANAGED_DEVICES) {
      try {
        const parsed = JSON.parse(env.UNIFI_MANAGED_DEVICES);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item?.base_url && item?.name) {
              entries.push({
                id: item.id || slugifyId(item.name),
                name: item.name,
                description: item.description || null,
                base_url: String(item.base_url).replace(/\/+$/, ""),
                api_type: item.api_type || "official_integration",
                api_key: item.api_key || "",
                site_id: item.site_id || "default",
                local_base_url: item.local_base_url ? String(item.local_base_url).replace(/\/+$/, "") : null,
                local_user: item.local_user || null,
                local_pass: item.local_pass || "",
                verify_tls: String(item.verify_tls ?? "true"),
                cert_fingerprint: item.cert_fingerprint || null,
                is_default: item.is_default ? 1 : 0,
                enabled: item.enabled === false ? 0 : 1,
              });
            }
          }
        }
      } catch {
        // Ignore malformed optional JSON without crashing startup
      }
    }

    // Optional UNIFI_DEVICE_2_*, UNIFI_DEVICE_3_*, ... entries (no upper limit)
    for (let i = 2; i <= 50; i += 1) {
      const host = (env[`UNIFI_DEVICE_${i}_HOST`] || "").trim();
      const name = (env[`UNIFI_DEVICE_${i}_NAME`] || "").trim();
      if (!host && !name) continue;
      if (!host) continue;
      entries.push({
        id: env[`UNIFI_DEVICE_${i}_ID`] || `ctrl-device-${i}`,
        name: name || `UniFi Controller ${i}`,
        description: env[`UNIFI_DEVICE_${i}_DESCRIPTION`] || null,
        base_url: host.replace(/\/+$/, ""),
        api_type: "official_integration",
        api_key: env[`UNIFI_DEVICE_${i}_API_KEY`] || "",
        site_id: env[`UNIFI_DEVICE_${i}_SITE`] || "default",
        local_base_url: (env[`UNIFI_DEVICE_${i}_LOCAL_BASE_URL`] || host).replace(/\/+$/, ""),
        local_user: env[`UNIFI_DEVICE_${i}_LOCAL_USER`] || null,
        local_pass: env[`UNIFI_DEVICE_${i}_LOCAL_PASS`] || "",
        verify_tls: String(env[`UNIFI_DEVICE_${i}_VERIFY_TLS`] ?? "true"),
        cert_fingerprint: env[`UNIFI_DEVICE_${i}_CERT_FINGERPRINT`] || null,
        is_default: 0,
        enabled: 1,
      });
    }

    let inserted = 0;
    for (const e of entries) {
      const exists = this.db
        .prepare("SELECT id FROM managed_devices WHERE id = ?")
        .get(e.id);
      if (exists) continue;
      // Preserve admin edits if already initialized & default exists
      const hasDefault = this.db
        .prepare("SELECT id FROM managed_devices WHERE is_default = 1 AND deleted_at IS NULL")
        .get();
      const isDefault = !hasDefault && (e.is_default || existingCount === 0 && inserted === 0) ? 1 : 0;

      const apiRef = e.api_key ? `secret:${e.id}:api_key` : null;
      const localRef = e.local_pass ? `secret:${e.id}:local_pass` : null;
      this.db.exec("BEGIN IMMEDIATE;");
      try {
        if (apiRef) this._saveSecret(apiRef, e.api_key, nowIso);
        if (localRef) this._saveSecret(localRef, e.local_pass, nowIso);
        this.db
          .prepare(
            `INSERT INTO managed_devices (
               id, name, description, base_url, api_type, api_key_secret_ref,
               site_id, local_base_url, local_user, local_secret_ref,
               verify_tls, cert_fingerprint, enabled, is_default, connection_status,
               created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            e.id,
            e.name,
            e.description,
            e.base_url,
            e.api_type,
            apiRef,
            e.site_id,
            e.local_base_url,
            e.local_user,
            localRef,
            e.verify_tls,
            e.cert_fingerprint,
            e.enabled,
            isDefault,
            "unknown",
            nowIso,
            nowIso
          );
        this._appendAudit({
          controllerId: e.id,
          actor: "env_bootstrap",
          action: "created",
          summary: `Bootstrapped managed device '${e.name}' from environment config`,
          after: sanitizeDeviceRow(this.db.prepare("SELECT * FROM managed_devices WHERE id = ?").get(e.id)),
          nowIso,
        });
        this.db.exec("COMMIT;");
        inserted += 1;
      } catch (err) {
        this.db.exec("ROLLBACK;");
        throw err;
      }
    }
    return { bootstrapped: inserted };
  }

  listDevices({ includeDisabled = false } = {}) {
    const clause = includeDisabled
      ? "WHERE deleted_at IS NULL"
      : "WHERE deleted_at IS NULL AND enabled = 1";
    const rows = this.db
      .prepare(
        `SELECT * FROM managed_devices ${clause}
         ORDER BY is_default DESC, enabled DESC, LOWER(name) ASC`
      )
      .all();
    return rows.map(sanitizeDeviceRow);
  }

  getDevice(id, { includeSecrets = false, includeDeleted = false } = {}) {
    if (!id) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM managed_devices WHERE id = ?${includeDeleted ? "" : " AND deleted_at IS NULL"}`
      )
      .get(id);
    if (!row) return null;
    const safe = sanitizeDeviceRow(row);
    if (!includeSecrets) return safe;
    return {
      ...safe,
      api_key: this._readSecret(row.api_key_secret_ref),
      local_pass: this._readSecret(row.local_secret_ref),
    };
  }

  getDefaultEnabledDevice() {
    const row = this.db
      .prepare(
        `SELECT * FROM managed_devices
         WHERE deleted_at IS NULL AND enabled = 1
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`
      )
      .get();
    return sanitizeDeviceRow(row);
  }

  async createDevice(payload, { actor = "admin", allowPrivateOpts = {} } = {}) {
    const name = String(payload?.name || "").trim();
    const rawUrl = String(payload?.base_url || "").trim();
    const apiKey = String(payload?.api_key || "").trim();
    if (!name) {
      const err = new Error("Device name is required");
      err.statusCode = 400;
      throw err;
    }
    if (!rawUrl) {
      const err = new Error("Controller base URL is required");
      err.statusCode = 400;
      throw err;
    }
    if (!apiKey) {
      const err = new Error("API key is required for a new controller");
      err.statusCode = 400;
      throw err;
    }

    const cleanUrl = await assertSafeControllerUrl(rawUrl, {
      ...this.urlPolicyOpts,
      ...allowPrivateOpts,
    });

    let cleanLocalUrl = null;
    if (payload?.local_base_url) {
      cleanLocalUrl = await assertSafeControllerUrl(String(payload.local_base_url), {
        ...this.urlPolicyOpts,
        ...allowPrivateOpts,
      });
    }

    const id = payload?.id ? String(payload.id).trim() : slugifyId(name);
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      const err = new Error("Invalid device id format (3-64 alphanumeric, dash, underscore chars)");
      err.statusCode = 400;
      throw err;
    }
    if (this.db.prepare("SELECT id FROM managed_devices WHERE id = ?").get(id)) {
      const err = new Error(`Managed device '${id}' already exists`);
      err.statusCode = 409;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const apiRef = `secret:${id}:api_key`;
    const localPass = payload?.local_pass ? String(payload.local_pass) : "";
    const localRef = localPass ? `secret:${id}:local_pass` : null;
    const enabled = payload?.enabled === false ? 0 : 1;
    const hasDefault = this.db
      .prepare("SELECT id FROM managed_devices WHERE is_default = 1 AND deleted_at IS NULL AND enabled = 1")
      .get();
    const isDefault = enabled && (!hasDefault || payload?.is_default) ? 1 : 0;

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (isDefault) {
        this.db.prepare("UPDATE managed_devices SET is_default = 0").run();
      }
      this._saveSecret(apiRef, apiKey, nowIso);
      if (localRef) this._saveSecret(localRef, localPass, nowIso);

      this.db
        .prepare(
          `INSERT INTO managed_devices (
             id, name, description, base_url, api_type, api_key_secret_ref,
             site_id, local_base_url, local_user, local_secret_ref,
             verify_tls, cert_fingerprint, enabled, is_default, connection_status,
             created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          name,
          payload?.description ? String(payload.description).trim() : null,
          cleanUrl,
          payload?.api_type ? String(payload.api_type).trim() : "official_integration",
          apiRef,
          payload?.site_id ? String(payload.site_id).trim() : "default",
          cleanLocalUrl,
          payload?.local_user ? String(payload.local_user).trim() : null,
          localRef,
          String(payload?.verify_tls ?? "true"),
          payload?.cert_fingerprint ? String(payload.cert_fingerprint).trim() : null,
          enabled,
          isDefault,
          enabled ? "unknown" : "disabled",
          nowIso,
          nowIso
        );

      const created = this.getDevice(id);
      this._appendAudit({
        controllerId: id,
        actor,
        action: "created",
        summary: `Added managed device '${name}'`,
        after: created,
        nowIso,
      });
      this.db.exec("COMMIT;");
      return created;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  async updateDevice(id, patch, { actor = "admin", allowPrivateOpts = {} } = {}) {
    const existingRow = this.db
      .prepare("SELECT * FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
      .get(id);
    if (!existingRow) return null;

    if (patch?.api_key !== undefined || patch?.local_pass !== undefined) {
      const err = new Error("Use credential replacement endpoint to rotate credentials");
      err.statusCode = 400;
      throw err;
    }

    const before = sanitizeDeviceRow(existingRow);
    let cleanUrl = existingRow.base_url;
    if (patch?.base_url !== undefined) {
      cleanUrl = await assertSafeControllerUrl(String(patch.base_url), {
        ...this.urlPolicyOpts,
        ...allowPrivateOpts,
      });
    }
    let cleanLocalUrl = existingRow.local_base_url;
    if (patch?.local_base_url !== undefined) {
      cleanLocalUrl = patch.local_base_url
        ? await assertSafeControllerUrl(String(patch.local_base_url), {
            ...this.urlPolicyOpts,
            ...allowPrivateOpts,
          })
        : null;
    }

    const nextName = patch?.name !== undefined ? String(patch.name).trim() : existingRow.name;
    if (!nextName) {
      const err = new Error("Device name cannot be empty");
      err.statusCode = 400;
      throw err;
    }

    const nextEnabled = patch?.enabled !== undefined ? (patch.enabled ? 1 : 0) : existingRow.enabled;
    const nextDefault =
      patch?.is_default !== undefined ? (patch.is_default ? 1 : 0) : existingRow.is_default;

    if (!nextEnabled && existingRow.is_default && !nextDefault) {
      // Auto-promote another enabled device if disabling current default, or block if none left
      const replacement = this.db
        .prepare("SELECT id FROM managed_devices WHERE id != ? AND enabled = 1 AND deleted_at IS NULL LIMIT 1")
        .get(id);
      if (!replacement) {
        const err = new Error("Cannot disable the last enabled controller device");
        err.statusCode = 409;
        throw err;
      }
    }

    const nowIso = new Date().toISOString();
    const nextStatus = !nextEnabled
      ? "disabled"
      : existingRow.connection_status === "disabled"
        ? "unknown"
        : existingRow.connection_status;

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (nextDefault && nextEnabled) {
        this.db.prepare("UPDATE managed_devices SET is_default = 0 WHERE id != ?").run(id);
      } else if (!nextEnabled && existingRow.is_default) {
        const rep = this.db
          .prepare("SELECT id FROM managed_devices WHERE id != ? AND enabled = 1 AND deleted_at IS NULL LIMIT 1")
          .get(id);
        if (rep) {
          this.db.prepare("UPDATE managed_devices SET is_default = 1 WHERE id = ?").run(rep.id);
        }
      }

      this.db
        .prepare(
          `UPDATE managed_devices SET
             name = ?,
             description = ?,
             base_url = ?,
             api_type = ?,
             site_id = ?,
             local_base_url = ?,
             local_user = ?,
             verify_tls = ?,
             cert_fingerprint = ?,
             enabled = ?,
             is_default = ?,
             writes_enabled = ?,
             display_enabled = ?,
             disabled = ?,
             connection_status = ?,
             updated_at = ?
           WHERE id = ?`
        )
        .run(
          nextName,
          patch?.description !== undefined ? (patch.description ? String(patch.description).trim() : null) : existingRow.description,
          cleanUrl,
          patch?.api_type !== undefined ? String(patch.api_type).trim() : existingRow.api_type,
          patch?.site_id !== undefined ? String(patch.site_id).trim() || "default" : existingRow.site_id,
          cleanLocalUrl,
          patch?.local_user !== undefined ? (patch.local_user ? String(patch.local_user).trim() : null) : existingRow.local_user,
          patch?.verify_tls !== undefined ? String(patch.verify_tls) : existingRow.verify_tls,
          patch?.cert_fingerprint !== undefined ? (patch.cert_fingerprint ? String(patch.cert_fingerprint).trim() : null) : existingRow.cert_fingerprint,
          nextEnabled,
          nextEnabled ? nextDefault : 0,
          patch?.writes_enabled !== undefined ? (patch.writes_enabled ? 1 : 0) : Number(existingRow.writes_enabled || 0),
          patch?.display_enabled !== undefined ? (patch.display_enabled ? 1 : 0) : Number(existingRow.display_enabled || 0),
          patch?.disabled !== undefined ? (patch.disabled ? 1 : 0) : Number(existingRow.disabled || 0),
          nextStatus,
          nowIso,
          id
        );

      const after = this.getDevice(id);
      const action =
        before.enabled && !after.enabled
          ? "disabled"
          : !before.enabled && after.enabled
            ? "enabled"
            : "updated";
      this._appendAudit({
        controllerId: id,
        actor,
        action,
        summary: `${action} managed device '${after.name}'`,
        before,
        after,
        nowIso,
      });
      this.db.exec("COMMIT;");
      return after;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  replaceCredential(id, { api_key, local_user, local_pass }, { actor = "admin" } = {}) {
    const existingRow = this.db
      .prepare("SELECT * FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
      .get(id);
    if (!existingRow) return null;

    const cleanApiKey = api_key !== undefined ? String(api_key).trim() : "";
    const cleanLocalPass = local_pass !== undefined ? String(local_pass).trim() : "";
    if (!cleanApiKey && !cleanLocalPass) {
      const err = new Error("Provide api_key or local_pass to update credentials");
      err.statusCode = 400;
      throw err;
    }

    const nowIso = new Date().toISOString();
    const apiRef = cleanApiKey ? existingRow.api_key_secret_ref || `secret:${id}:api_key` : existingRow.api_key_secret_ref;
    const localRef = cleanLocalPass ? existingRow.local_secret_ref || `secret:${id}:local_pass` : existingRow.local_secret_ref;

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (cleanApiKey) this._saveSecret(apiRef, cleanApiKey, nowIso);
      if (cleanLocalPass) this._saveSecret(localRef, cleanLocalPass, nowIso);

      this.db
        .prepare(
          `UPDATE managed_devices SET
             api_key_secret_ref = ?,
             local_user = COALESCE(?, local_user),
             local_secret_ref = ?,
             connection_status = CASE WHEN enabled = 1 THEN 'unknown' ELSE 'disabled' END,
             updated_at = ?
           WHERE id = ?`
        )
        .run(
          apiRef,
          local_user !== undefined ? (String(local_user).trim() || null) : null,
          localRef,
          nowIso,
          id
        );

      const updated = this.getDevice(id);
      this._appendAudit({
        controllerId: id,
        actor,
        action: "credential_rotated",
        summary: `Replaced encrypted credentials for '${updated.name}'`,
        after: updated,
        nowIso,
      });
      this.db.exec("COMMIT;");
      return updated;
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  deactivateDevice(id, { actor = "admin", activeDeviceId = null, replacementDeviceId = null } = {}) {
    const existingRow = this.db
      .prepare("SELECT * FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
      .get(id);
    if (!existingRow) return null;

    if (activeDeviceId && activeDeviceId === id && !replacementDeviceId) {
      const err = new Error("Cannot remove the currently active device without selecting a replacement");
      err.statusCode = 409;
      throw err;
    }

    const others = this.db
      .prepare("SELECT id, name FROM managed_devices WHERE id != ? AND enabled = 1 AND deleted_at IS NULL")
      .all(id);
    if (existingRow.enabled && others.length === 0) {
      const err = new Error("Cannot deactivate the only remaining enabled UniFi controller");
      err.statusCode = 409;
      throw err;
    }

    const before = sanitizeDeviceRow(existingRow);
    const nowIso = new Date().toISOString();
    const nextDefaultId =
      replacementDeviceId && others.some((o) => o.id === replacementDeviceId)
        ? replacementDeviceId
        : existingRow.is_default
          ? others[0]?.id ?? null
          : null;

    this.db.exec("BEGIN IMMEDIATE;");
    try {
      if (nextDefaultId) {
        this.db.prepare("UPDATE managed_devices SET is_default = 0").run();
        this.db.prepare("UPDATE managed_devices SET is_default = 1 WHERE id = ?").run(nextDefaultId);
      }

      this.db
        .prepare(
          `UPDATE managed_devices SET
             enabled = 0,
             is_default = 0,
             writes_enabled = 0,
             display_enabled = 0,
             disabled = 1,
             api_key_secret_ref = NULL,
             local_secret_ref = NULL,
             change_api_key_secret_ref = NULL,
             change_local_secret_ref = NULL,
             connection_status = 'disabled',
             deleted_at = ?,
             updated_at = ?
           WHERE id = ?`
        )
        .run(nowIso, nowIso, id);

      for (const ref of [
        existingRow.api_key_secret_ref,
        existingRow.local_secret_ref,
        existingRow.change_api_key_secret_ref,
        existingRow.change_local_secret_ref,
      ]) {
        if (ref) {
          this.db.prepare("DELETE FROM managed_device_secrets WHERE secret_ref = ?").run(ref);
        }
      }

      this._appendAudit({
        controllerId: id,
        actor,
        action: "deactivated",
        summary: `Soft-deactivated managed device '${existingRow.name}' (historical telemetry retained)`,
        before,
        after: { ...before, enabled: false, connection_status: "disabled", deleted_at: nowIso },
        nowIso,
      });
      this.db.exec("COMMIT;");
      return {
        deactivated: true,
        id,
        history_retained: true,
        replacement_default_id: nextDefaultId,
      };
    } catch (err) {
      this.db.exec("ROLLBACK;");
      throw err;
    }
  }

  async testConnection({ id = null, base_url = null, api_key = null, verify_tls = "true", actor = "admin", allowPrivateOpts = {} } = {}) {
    this.rateLimiter.check(`${actor}:${id || base_url || "draft"}`);

    let targetRow = null;
    if (id) {
      targetRow = this.db
        .prepare("SELECT * FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
        .get(id);
      if (!targetRow) {
        const err = new Error(`Managed device '${id}' not found`);
        err.statusCode = 404;
        throw err;
      }
    }

    const rawUrl = base_url || targetRow?.base_url;
    const effectiveApiKey = api_key ? String(api_key).trim() : this._readSecret(targetRow?.api_key_secret_ref);
    const effectiveVerifyTls =
      targetRow?.verify_tls === "false" || verify_tls === false || String(verify_tls).toLowerCase() === "false"
        ? false
        : targetRow?.verify_tls && targetRow.verify_tls !== "true"
          ? targetRow.verify_tls
          : true;

    const cleanUrl = await assertSafeControllerUrl(rawUrl, {
      ...this.urlPolicyOpts,
      ...allowPrivateOpts,
    });

    if (!effectiveApiKey) {
      const err = new Error("API key is missing for connection test");
      err.statusCode = 400;
      err.category = "auth_failed";
      throw err;
    }

    const client = this.testClientFactory
      ? this.testClientFactory({ id, base_url: cleanUrl, api_key: effectiveApiKey, verify_tls: effectiveVerifyTls })
      : new UniFiIntegrationClient({
          host: cleanUrl,
          apiKey: effectiveApiKey,
          verifyTls: effectiveVerifyTls,
          timeoutMs: 5000,
        });

    const t0 = performance.now();
    const nowIso = new Date().toISOString();
    try {
      const page = await client.getPage("sites", { offset: 0, limit: 10 });
      const latencyMs = Number((performance.now() - t0).toFixed(2));
      const siteCount = Array.isArray(page?.data) ? page.data.length : Number(page?.totalCount ?? 0);

      if (targetRow) {
        this.db
          .prepare(
            `UPDATE managed_devices SET
               connection_status = CASE WHEN enabled = 1 THEN 'healthy' ELSE 'disabled' END,
               last_successful_connection_at = ?,
               last_tested_at = ?,
               last_latency_ms = ?,
               last_error_at = NULL,
               last_error_summary = NULL,
               last_error_category = NULL,
               updated_at = ?
             WHERE id = ?`
          )
          .run(nowIso, nowIso, latencyMs, nowIso, targetRow.id);
        this._appendAudit({
          controllerId: targetRow.id,
          actor,
          action: "tested",
          summary: `Connection test succeeded in ${latencyMs}ms (${siteCount} sites)`,
          nowIso,
        });
      }

      return {
        ok: true,
        status: "healthy",
        latency_ms: latencyMs,
        sites_detected: siteCount,
        tested_at: nowIso,
        error_category: null,
        error_summary: null,
      };
    } catch (err) {
      const latencyMs = Number((performance.now() - t0).toFixed(2));
      const category = classifyConnectionError(err);
      const summary = sanitizeSecretString(err.message || "Connection test failed", [effectiveApiKey]);
      const status = category === "auth_failed" ? "auth_failed" : category === "ssrf_blocked" ? "degraded" : "unreachable";

      if (targetRow) {
        this.db
          .prepare(
            `UPDATE managed_devices SET
               connection_status = CASE WHEN enabled = 1 THEN ? ELSE 'disabled' END,
               last_tested_at = ?,
               last_latency_ms = ?,
               last_error_at = ?,
               last_error_summary = ?,
               last_error_category = ?,
               updated_at = ?
             WHERE id = ?`
          )
          .run(status, nowIso, latencyMs, nowIso, summary, category, nowIso, targetRow.id);
        this._appendAudit({
          controllerId: targetRow.id,
          actor,
          action: "tested",
          summary: `Connection test failed (${category}): ${summary}`,
          nowIso,
        });
      }

      return {
        ok: false,
        status,
        latency_ms: latencyMs,
        sites_detected: 0,
        tested_at: nowIso,
        error_category: category,
        error_summary: summary,
      };
    }
  }

  recordCollectorStatus(id, { ok, latencyMs = null, error = null }) {
    if (!id) return;
    const row = this.db.prepare("SELECT id, enabled FROM managed_devices WHERE id = ?").get(id);
    if (!row || !row.enabled) return;
    const nowIso = new Date().toISOString();
    if (ok) {
      this.db
        .prepare(
          `UPDATE managed_devices SET
             connection_status = 'healthy',
             last_successful_connection_at = ?,
             last_latency_ms = COALESCE(?, last_latency_ms),
             last_error_summary = NULL,
             last_error_category = NULL,
             updated_at = ?
           WHERE id = ?`
        )
        .run(nowIso, latencyMs, nowIso, id);
    } else {
      const category = typeof error === "object" ? classifyConnectionError(error) : "connection_error";
      const secret = this._readSecret(
        this.db.prepare("SELECT api_key_secret_ref FROM managed_devices WHERE id = ?").get(id)?.api_key_secret_ref
      );
      const msg = sanitizeSecretString(typeof error === "string" ? error : error?.message || "Collection failed", [secret]);
      const status = category === "auth_failed" ? "auth_failed" : "degraded";
      this.db
        .prepare(
          `UPDATE managed_devices SET
             connection_status = ?,
             last_error_at = ?,
             last_error_summary = ?,
             last_error_category = ?,
             updated_at = ?
           WHERE id = ?`
        )
        .run(status, nowIso, msg, category, nowIso, id);
    }
  }

  getAuditLog({ controllerId = null, limit = 100 } = {}) {
    const cleanLimit = Math.min(250, Math.max(1, Number(limit) || 100));
    if (controllerId) {
      return this.db
        .prepare(
          `SELECT * FROM managed_device_audit_log
           WHERE controller_id = ?
           ORDER BY audit_id DESC
           LIMIT ?`
        )
        .all(controllerId, cleanLimit);
    }
    return this.db
      .prepare(
        `SELECT * FROM managed_device_audit_log
         ORDER BY audit_id DESC
         LIMIT ?`
      )
      .all(cleanLimit);
  }

  getSelectedDevicePreference(userId) {
    if (!userId) return null;
    const pref = this.db
      .prepare("SELECT selected_controller_id, updated_at FROM user_preferences WHERE user_id = ?")
      .get(userId);
    if (!pref?.selected_controller_id) return null;
    const valid = this.getDevice(pref.selected_controller_id);
    if (!valid || !valid.enabled) return null;
    return { selected_controller_id: valid.id, updated_at: pref.updated_at };
  }

  setSelectedDevicePreference(userId, controllerId) {
    if (!userId) {
      const err = new Error("User identity is required");
      err.statusCode = 400;
      throw err;
    }
    const target = this.getDevice(controllerId);
    if (!target) {
      const err = new Error(`Managed device '${controllerId}' not found`);
      err.statusCode = 404;
      throw err;
    }
    if (!target.enabled) {
      const err = new Error(`Managed device '${controllerId}' is disabled`);
      err.statusCode = 409;
      throw err;
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_preferences (user_id, selected_controller_id, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           selected_controller_id = excluded.selected_controller_id,
           updated_at = excluded.updated_at`
      )
      .run(userId, target.id, nowIso);
    return { selected_controller_id: target.id, updated_at: nowIso };
  }

  async inspectTlsFingerprint(rawUrl, timeoutMs = 4000) {
    const { parsed, resolvedIp } = await assertSafeControllerUrl(rawUrl, this.urlPolicyOpts);
    const port = Number(parsed.port || 443);
    return new Promise((resolve, reject) => {
      const socket = tls.connect(
        {
          host: resolvedIp,
          port,
          servername: parsed.hostname,
          rejectUnauthorized: false,
          timeout: timeoutMs,
        },
        () => {
          try {
            const cert = socket.getPeerCertificate();
            socket.end();
            if (!cert || !cert.fingerprint256) {
              reject(new Error("Controller presented no TLS certificate"));
              return;
            }
            resolve({
              host: parsed.hostname,
              resolved_ip: resolvedIp,
              port,
              fingerprint_sha256: cert.fingerprint256,
              subject: cert.subject?.CN || parsed.hostname,
              issuer: cert.issuer?.CN || null,
              valid_to: cert.valid_to || null,
            });
          } catch (err) {
            socket.destroy();
            reject(err);
          }
        }
      );
      socket.on("timeout", () => {
        socket.destroy();
        reject(new Error("TLS fingerprint inspection timed out"));
      });
      socket.on("error", (err) => {
        reject(err);
      });
    });
  }

  async probeCapabilities(id) {
    const dev = this.getDevice(id);
    if (!dev) {
      const err = new Error(`Managed device '${id}' not found`);
      err.statusCode = 404;
      throw err;
    }
    const creds = this.getDecryptedCredentials(id);
    const connTest = await this.testConnection({ deviceId: id, actor: "probe" });
    const hasDevices =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM device_inventory WHERE controller_id = ?").get(id).cnt > 0;
    const hasClients =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM clients WHERE controller_id = ?").get(id).cnt > 0;
    const hasNetworks =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM network_inventory WHERE controller_id = ?").get(id).cnt > 0;
    const hasFlows =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM traffic_flows WHERE controller_id = ?").get(id).cnt > 0;
    const hasSyslog =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM system_log_events WHERE controller_id = ?").get(id).cnt > 0;
    const hasPorts =
      this.db.prepare("SELECT COUNT(*) AS cnt FROM switch_port_state WHERE controller_id = ?").get(id).cnt > 0;

    return {
      device_id: id,
      connection: connTest,
      checks: [
        { key: "connectivity", label: "Controller Reachability & Integration API", status: connTest.ok ? "pass" : "fail", detail: connTest.ok ? `${connTest.sites_detected} site(s)` : connTest.error_summary },
        { key: "local_auth", label: "Local Controller Session Credentials", status: creds?.localUser && creds?.localPass ? "pass" : "warn", detail: creds?.localUser ? `Configured (${creds.localUser})` : "Not configured (Integration API only)" },
        { key: "health", label: "Device & Gateway Health", status: hasDevices ? "pass" : "warn", detail: hasDevices ? "Device inventory synced" : "Awaiting first sync" },
        { key: "clients", label: "Client Inventory & Associations", status: hasClients ? "pass" : "warn", detail: hasClients ? "Clients collected" : "Awaiting first sync" },
        { key: "networks", label: "Networks & VLANs", status: hasNetworks ? "pass" : "warn", detail: hasNetworks ? "Networks collected" : "Awaiting first sync" },
        { key: "dpi_flows", label: "Traffic Flows & DPI Visibility", status: hasFlows ? "pass" : "warn", detail: hasFlows ? "Flow telemetry active" : "No flows synced yet" },
        { key: "system_log", label: "Security & System Log Events", status: hasSyslog ? "pass" : "warn", detail: hasSyslog ? "System log active" : "No syslog events synced yet" },
        { key: "switch_ports", label: "Switch Port Inventory", status: hasPorts ? "pass" : "warn", detail: hasPorts ? "Switch ports available" : "No switches synced yet" },
        { key: "writes", label: "Controlled Change Actions", status: dev.writes_enabled ? "pass" : "warn", detail: dev.writes_enabled ? "Enabled on device" : "Disabled (default safe)" },
      ],
    };
  }
}
