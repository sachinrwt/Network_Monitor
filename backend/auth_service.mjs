import crypto from "node:crypto";
import { validateLabel, validateUsername } from "../shared/validation.mjs";

export const PHASE15_ROLES = new Set(["admin", "network_engineer", "viewer"]);

const COMMON_WEAK_PASSWORDS = new Set([
  "password1234",
  "123456789012",
  "admin1234567",
  "qwertyuiop12",
  "letmein12345",
  "welcome12345",
  "unifimonitor",
  "changeme1234",
  "administrator",
]);

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

function base32Decode(str) {
  const clean = String(str || "").toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function generateTotpCode(secretBase32, timestampMs = Date.now(), stepSec = 30) {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(timestampMs / 1000 / stepSec);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export function verifyTotpCode(secretBase32, codeRaw, { nowMs = Date.now(), window = 1 } = {}) {
  const code = String(codeRaw || "").trim();
  if (!/^\d{6}$/.test(code)) return false;
  for (let w = -window; w <= window; w += 1) {
    const expected = generateTotpCode(secretBase32, nowMs + w * 30_000);
    if (crypto.timingSafeEqual(Buffer.from(code, "utf8"), Buffer.from(expected, "utf8"))) {
      return true;
    }
  }
  return false;
}

export function hashPassword(password) {
  const raw = String(password || "");
  const salt = crypto.randomBytes(16).toString("hex");
  const N = 16384;
  const r = 8;
  const p = 1;
  const derived = crypto.scryptSync(raw, salt, 64, { N, r, p }).toString("hex");
  return `scrypt$${N}$${r}$${p}$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = parts[4];
  const expectedHex = parts[5];
  if (!N || !r || !p || !salt || !expectedHex) return false;
  try {
    const actual = crypto.scryptSync(String(password || ""), salt, 64, { N, r, p });
    const expected = Buffer.from(expectedHex, "hex");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(password, username = "") {
  const raw = String(password || "");
  if (raw.length < 12) {
    return { ok: false, message: "Password must be at least 12 characters long" };
  }
  if (raw.length > 128) {
    return { ok: false, message: "Password exceeds 128 characters" };
  }
  const lower = raw.toLowerCase();
  if (COMMON_WEAK_PASSWORDS.has(lower)) {
    return { ok: false, message: "Choose a stronger password not on the common password list" };
  }
  if (username && lower.includes(String(username).toLowerCase()) && String(username).length >= 3) {
    return { ok: false, message: "Password cannot contain your username" };
  }
  return { ok: true };
}

export function mapLegacyRole(roleRaw) {
  const r = String(roleRaw || "").trim().toLowerCase();
  if (r === "admin" || r === "administrator") return "admin";
  if (r === "network_engineer" || r === "investigator" || r === "network_operator" || r === "security_analyst" || r === "auditor") {
    return "network_engineer";
  }
  if (r === "viewer") return "viewer";
  return null;
}

export class AuthService {
  constructor(store, { cipher, auditLog, env = process.env, now = () => new Date() } = {}) {
    this.store = store;
    this.db = store.db;
    this.cipher = cipher;
    this.auditLog = auditLog;
    this.env = env;
    this.now = now;
    this.idleMinutes = Math.max(1, Number(env.SESSION_IDLE_MINUTES || 30) || 30);
    this.absoluteHours = Math.max(1, Number(env.SESSION_ABSOLUTE_HOURS || 12) || 12);
    this.maxAttempts = Math.max(1, Number(env.LOGIN_MAX_ATTEMPTS || 5) || 5);
    this.lockoutMinutes = Math.max(1, Number(env.LOGIN_LOCKOUT_MINUTES || 15) || 15);
    this.totpRequiredRoles = new Set(
      String(env.AUTH_TOTP_REQUIRED_ROLES ?? "admin")
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    this._pendingSetupToken = null;
    this._ensureInitialSetupToken();
  }

  _ensureInitialSetupToken() {
    const activeAdmins = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM app_users WHERE role = 'admin' AND disabled = 0")
      .get().cnt;
    if (activeAdmins === 0) {
      if (!this._pendingSetupToken) {
        this._pendingSetupToken = crypto.randomBytes(24).toString("hex");
      }
      return this._pendingSetupToken;
    }
    this._pendingSetupToken = null;
    return null;
  }

  getSetupStatus() {
    const activeAdmins = this.db
      .prepare("SELECT COUNT(*) AS cnt FROM app_users WHERE role = 'admin' AND disabled = 0")
      .get().cnt;
    return {
      needs_initial_setup: activeAdmins === 0,
      has_active_admin: activeAdmins > 0,
    };
  }

  getPendingSetupToken() {
    return this._ensureInitialSetupToken();
  }

  sanitizeUserRow(row) {
    if (!row) return null;
    const assignments = this.getUserAssignments(row.id);
    return {
      id: row.id,
      username: row.username,
      display_name: row.display_name,
      role: row.role,
      must_change_password: Boolean(row.must_change_password),
      totp_enabled: Boolean(row.totp_enabled),
      totp_required: this.totpRequiredRoles.has(row.role),
      disabled: Boolean(row.disabled),
      locked_until: row.locked_until ?? null,
      assignments,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  countActiveAdmins() {
    return Number(
      this.db
        .prepare("SELECT COUNT(*) AS cnt FROM app_users WHERE role = 'admin' AND disabled = 0")
        .get().cnt
    );
  }

  createInitialAdmin({ setupToken, username, displayName, password }, ctx = {}) {
    const expected = this._ensureInitialSetupToken();
    if (!expected) {
      const err = new Error("Initial setup is already completed");
      err.statusCode = 409;
      throw err;
    }
    const provided = String(setupToken || "").trim();
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      this.auditLog.record({
        username: username || "setup",
        role: "system",
        action: "initial_admin_setup",
        result: "denied",
        reason_code: "invalid_setup_token",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      const err = new Error("Invalid setup token");
      err.statusCode = 403;
      throw err;
    }

    const user = this._insertUser({
      username,
      displayName: displayName || username,
      role: "admin",
      password,
      mustChangePassword: false,
    });
    this._pendingSetupToken = null;
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "initial_admin_setup",
      targetType: "user",
      targetId: user.id,
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return this.sanitizeUserRow(user);
  }

  _insertUser({ username, displayName, role, password, mustChangePassword = false, migratedFromRole = null }) {
    const uCheck = validateUsername(username);
    if (!uCheck.ok) {
      const err = new Error(uCheck.error.message);
      err.statusCode = 400;
      err.fields = [uCheck.error];
      throw err;
    }
    const dCheck = validateLabel(displayName || uCheck.value, { field: "display_name" });
    if (!dCheck.ok) {
      const err = new Error(dCheck.error.message);
      err.statusCode = 400;
      err.fields = [dCheck.error];
      throw err;
    }
    if (!PHASE15_ROLES.has(role)) {
      const err = new Error(`Invalid role '${role}'`);
      err.statusCode = 400;
      throw err;
    }
    const pwCheck = validatePasswordStrength(password, uCheck.value);
    if (!pwCheck.ok) {
      const err = new Error(pwCheck.message);
      err.statusCode = 400;
      err.fields = [{ field: "password", code: "password_weak", message: pwCheck.message }];
      throw err;
    }

    const dup = this.db.prepare("SELECT id FROM app_users WHERE LOWER(username) = LOWER(?)").get(uCheck.value);
    if (dup) {
      const err = new Error(`Username '${uCheck.value}' already exists`);
      err.statusCode = 409;
      throw err;
    }

    const nowIso = this.now().toISOString();
    const id = `usr_${crypto.randomBytes(6).toString("hex")}`;
    const hash = hashPassword(password);
    this.db
      .prepare(
        `INSERT INTO app_users
           (id, username, display_name, role, password_hash, must_change_password, migrated_from_role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, uCheck.value, dCheck.value, role, hash, mustChangePassword ? 1 : 0, migratedFromRole, nowIso, nowIso);
    return this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(id);
  }

  _checkRateLimit(key) {
    const row = this.db.prepare("SELECT * FROM login_rate_limits WHERE key = ?").get(key);
    if (!row) return;
    if (row.locked_until && Date.parse(row.locked_until) > this.now().getTime()) {
      const err = new Error("Too many login attempts. Try again later.");
      err.statusCode = 429;
      err.reasonCode = "login_locked_out";
      throw err;
    }
  }

  _recordLoginFailure(key) {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const row = this.db.prepare("SELECT * FROM login_rate_limits WHERE key = ?").get(key);
    const windowMs = this.lockoutMinutes * 60_000;
    let count = 1;
    let windowStart = nowIso;
    if (row && Date.parse(row.window_started_at) + windowMs > nowDate.getTime()) {
      count = Number(row.failed_count || 0) + 1;
      windowStart = row.window_started_at;
    }
    const lockedUntil =
      count >= this.maxAttempts
        ? new Date(nowDate.getTime() + this.lockoutMinutes * 60_000).toISOString()
        : null;
    this.db
      .prepare(
        `INSERT INTO login_rate_limits (key, failed_count, window_started_at, locked_until)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           failed_count = excluded.failed_count,
           window_started_at = excluded.window_started_at,
           locked_until = excluded.locked_until`
      )
      .run(key, count, windowStart, lockedUntil);
    return Boolean(lockedUntil);
  }

  _clearRateLimit(key) {
    this.db.prepare("DELETE FROM login_rate_limits WHERE key = ?").run(key);
  }

  login({ username, password, totpCode = null, recoveryCode = null }, ctx = {}) {
    const cleanUser = String(username || "").trim();
    const ipKey = `ip:${ctx.sourceIp || "unknown"}`;
    const userKey = `user:${cleanUser.toLowerCase()}`;

    this._checkRateLimit(ipKey);
    if (cleanUser) this._checkRateLimit(userKey);

    const user = this.db
      .prepare("SELECT * FROM app_users WHERE LOWER(username) = LOWER(?)")
      .get(cleanUser);

    if (!user || user.disabled || !verifyPassword(password, user.password_hash)) {
      const locked = this._recordLoginFailure(ipKey) || (cleanUser ? this._recordLoginFailure(userKey) : false);
      this.auditLog.record({
        userId: user?.id ?? null,
        username: cleanUser || "unknown",
        role: user?.role || "anonymous",
        action: locked ? "login_lockout" : "login_failure",
        result: "failure",
        reason_code: user?.disabled ? "user_disabled" : "invalid_credentials",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      const err = new Error("Invalid username or password");
      err.statusCode = 401;
      throw err;
    }

    if (user.totp_enabled) {
      let totpOk = false;
      const secret = this._decryptTotpSecret(user.totp_secret_enc);
      if (totpCode && verifyTotpCode(secret, totpCode, { nowMs: this.now().getTime() })) {
        totpOk = true;
      } else if (recoveryCode) {
        totpOk = this._consumeRecoveryCode(user, recoveryCode);
      }

      if (!totpOk) {
        if (!totpCode && !recoveryCode) {
          return { requires_totp: true };
        }
        this._recordLoginFailure(userKey);
        this.auditLog.record({
          userId: user.id,
          username: user.username,
          role: user.role,
          action: "login_totp_failure",
          result: "failure",
          reason_code: "invalid_totp",
          sourceIp: ctx.sourceIp,
          userAgent: ctx.userAgent,
          requestId: ctx.requestId,
        });
        const err = new Error("Invalid verification code");
        err.statusCode = 401;
        throw err;
      }
    }

    this._clearRateLimit(ipKey);
    this._clearRateLimit(userKey);

    const session = this.createSession(user, ctx);
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "login_success",
      targetType: "session",
      targetId: session.id.slice(0, 12),
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });

    return {
      requires_totp: false,
      session,
      user: this.sanitizeUserRow(user),
    };
  }

  createSession(user, ctx = {}) {
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const sid = crypto.randomBytes(32).toString("hex");
    const csrfToken = crypto.randomBytes(24).toString("hex");
    const idleExpiresAt = new Date(nowDate.getTime() + this.idleMinutes * 60_000).toISOString();
    const expiresAt = new Date(nowDate.getTime() + this.absoluteHours * 3600_000).toISOString();
    this.db
      .prepare(
        `INSERT INTO app_sessions (id, user_id, csrf_token, source_ip, user_agent, created_at, last_seen_at, idle_expires_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        sid,
        user.id,
        csrfToken,
        ctx.sourceIp || null,
        ctx.userAgent ? String(ctx.userAgent).slice(0, 256) : null,
        nowIso,
        nowIso,
        idleExpiresAt,
        expiresAt
      );
    return {
      id: sid,
      csrf_token: csrfToken,
      idle_expires_at: idleExpiresAt,
      expires_at: expiresAt,
    };
  }

  authenticateSession(sessionId, ctx = {}) {
    if (!sessionId) return null;
    const row = this.db
      .prepare(
        `SELECT s.*, u.username, u.display_name, u.role, u.must_change_password, u.totp_enabled, u.disabled, u.locked_until, u.created_at AS u_created, u.updated_at AS u_updated
         FROM app_sessions s
         JOIN app_users u ON u.id = s.user_id
         WHERE s.id = ?`
      )
      .get(sessionId);
    if (!row || row.revoked_at || row.disabled) {
      return null;
    }

    const nowMs = this.now().getTime();
    if (Date.parse(row.expires_at) <= nowMs || Date.parse(row.idle_expires_at) <= nowMs) {
      this.db
        .prepare("UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
        .run(this.now().toISOString(), row.id);
      this.auditLog.record({
        userId: row.user_id,
        username: row.username,
        role: row.role,
        action: "session_expired",
        targetType: "session",
        targetId: row.id.slice(0, 12),
        result: "expired",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      return null;
    }

    const nowIso = this.now().toISOString();
    const nextIdle = new Date(nowMs + this.idleMinutes * 60_000).toISOString();
    this.db
      .prepare("UPDATE app_sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?")
      .run(nowIso, nextIdle, row.id);

    return {
      session: {
        id: row.id,
        csrf_token: row.csrf_token,
        idle_expires_at: nextIdle,
        expires_at: row.expires_at,
      },
      user: this.sanitizeUserRow({
        id: row.user_id,
        username: row.username,
        display_name: row.display_name,
        role: row.role,
        must_change_password: row.must_change_password,
        totp_enabled: row.totp_enabled,
        disabled: row.disabled,
        locked_until: row.locked_until,
        created_at: row.u_created,
        updated_at: row.u_updated,
      }),
    };
  }

  logout(sessionId, ctx = {}) {
    if (!sessionId) return;
    const row = this.db
      .prepare(
        `SELECT s.id, s.user_id, u.username, u.role
         FROM app_sessions s JOIN app_users u ON u.id = s.user_id
         WHERE s.id = ?`
      )
      .get(sessionId);
    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE app_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL")
      .run(nowIso, sessionId);
    if (row) {
      this.auditLog.record({
        userId: row.user_id,
        username: row.username,
        role: row.role,
        action: "logout",
        targetType: "session",
        targetId: row.id.slice(0, 12),
        result: "success",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
    }
  }

  listSessions(targetUserId) {
    return this.db
      .prepare(
        `SELECT id, user_id, source_ip, user_agent, created_at, last_seen_at, idle_expires_at, expires_at, revoked_at
         FROM app_sessions
         WHERE user_id = ?
         ORDER BY created_at DESC
         LIMIT 50`
      )
      .all(targetUserId)
      .map((r) => ({
        id: r.id.slice(0, 12),
        session_prefix: r.id.slice(0, 12),
        source_ip: r.source_ip,
        user_agent: r.user_agent,
        created_at: r.created_at,
        last_seen_at: r.last_seen_at,
        idle_expires_at: r.idle_expires_at,
        expires_at: r.expires_at,
        revoked: Boolean(r.revoked_at),
      }));
  }

  revokeSessionByPrefix(prefix, { actor, targetUserId = null }, ctx = {}) {
    const clean = String(prefix || "").trim();
    const rows = this.db
      .prepare("SELECT * FROM app_sessions WHERE id LIKE ? AND revoked_at IS NULL")
      .all(`${clean}%`);
    const match = rows.find((r) => !targetUserId || r.user_id === targetUserId);
    if (!match) {
      const err = new Error("Session not found");
      err.statusCode = 404;
      throw err;
    }
    this.db
      .prepare("UPDATE app_sessions SET revoked_at = ? WHERE id = ?")
      .run(this.now().toISOString(), match.id);
    this.auditLog.record({
      userId: actor.id,
      username: actor.username,
      role: actor.role,
      action: "session_revoked",
      targetType: "session",
      targetId: match.id.slice(0, 12),
      result: "success",
      detail: { owner_user_id: match.user_id },
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  revokeAllUserSessions(userId) {
    this.db
      .prepare("UPDATE app_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
      .run(this.now().toISOString(), userId);
  }

  verifyUserPassword(userId, password) {
    const row = this.db.prepare("SELECT password_hash FROM app_users WHERE id = ?").get(userId);
    if (!row) return false;
    return verifyPassword(password, row.password_hash);
  }

  changeOwnPassword({ user, currentPassword, newPassword }, ctx = {}) {
    if (!this.verifyUserPassword(user.id, currentPassword)) {
      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: "password_change",
        targetType: "user",
        targetId: user.id,
        result: "failure",
        reason_code: "wrong_current_password",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      const err = new Error("Current password is incorrect");
      err.statusCode = 401;
      throw err;
    }
    const check = validatePasswordStrength(newPassword, user.username);
    if (!check.ok) {
      const err = new Error(check.message);
      err.statusCode = 400;
      err.fields = [{ field: "new_password", code: "password_weak", message: check.message }];
      throw err;
    }
    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE app_users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?")
      .run(hashPassword(newPassword), nowIso, user.id);
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "password_change",
      targetType: "user",
      targetId: user.id,
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  enrolTotp(user, ctx = {}) {
    const secretBase32 = base32Encode(crypto.randomBytes(20));
    const enc = JSON.stringify(this.cipher.encrypt(secretBase32));
    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE app_users SET totp_secret_enc = ?, totp_enabled = 0, updated_at = ? WHERE id = ?")
      .run(enc, nowIso, user.id);
    const otpauthUri = `otpauth://totp/UniFi%20Monitor:${encodeURIComponent(user.username)}?secret=${secretBase32}&issuer=UniFi%20Monitor`;
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "totp_enrol_started",
      targetType: "user",
      targetId: user.id,
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return { secret: secretBase32, otpauth_uri: otpauthUri };
  }

  verifyAndEnableTotp(user, code, ctx = {}) {
    const row = this.db.prepare("SELECT totp_secret_enc FROM app_users WHERE id = ?").get(user.id);
    const secret = this._decryptTotpSecret(row?.totp_secret_enc);
    if (!secret || !verifyTotpCode(secret, code, { nowMs: this.now().getTime() })) {
      this.auditLog.record({
        userId: user.id,
        username: user.username,
        role: user.role,
        action: "totp_verify",
        targetType: "user",
        targetId: user.id,
        result: "failure",
        reason_code: "invalid_totp_code",
        sourceIp: ctx.sourceIp,
        userAgent: ctx.userAgent,
        requestId: ctx.requestId,
      });
      const err = new Error("Invalid TOTP verification code");
      err.statusCode = 400;
      throw err;
    }
    const recoveryCodes = Array.from({ length: 8 }, () =>
      `${crypto.randomBytes(2).toString("hex")}-${crypto.randomBytes(2).toString("hex")}`.toUpperCase()
    );
    const hashedCodes = recoveryCodes.map((c) =>
      crypto.createHash("sha256").update(c).digest("hex")
    );
    this.db
      .prepare("UPDATE app_users SET totp_enabled = 1, recovery_codes_hash = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(hashedCodes), this.now().toISOString(), user.id);
    this.auditLog.record({
      userId: user.id,
      username: user.username,
      role: user.role,
      action: "totp_enabled",
      targetType: "user",
      targetId: user.id,
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return { enabled: true, recovery_codes: recoveryCodes };
  }

  _decryptTotpSecret(encJson) {
    if (!encJson) return "";
    try {
      return this.cipher.decrypt(JSON.parse(encJson));
    } catch {
      return "";
    }
  }

  _consumeRecoveryCode(user, code) {
    if (!user.recovery_codes_hash) return false;
    try {
      const list = JSON.parse(user.recovery_codes_hash);
      const targetHash = crypto
        .createHash("sha256")
        .update(String(code || "").trim().toUpperCase())
        .digest("hex");
      const idx = list.indexOf(targetHash);
      if (idx === -1) return false;
      list.splice(idx, 1);
      this.db
        .prepare("UPDATE app_users SET recovery_codes_hash = ? WHERE id = ?")
        .run(JSON.stringify(list), user.id);
      return true;
    } catch {
      return false;
    }
  }

  // --- Admin User & Assignment Operations ---

  listUsers() {
    return this.db
      .prepare("SELECT * FROM app_users ORDER BY role ASC, username ASC")
      .all()
      .map((r) => this.sanitizeUserRow(r));
  }

  createUser({ username, displayName, role, password, mustChangePassword = false }, actor, ctx = {}) {
    const row = this._insertUser({ username, displayName, role, password, mustChangePassword });
    this.auditLog.record({
      userId: actor.id,
      username: actor.username,
      role: actor.role,
      action: "user_create",
      targetType: "user",
      targetId: row.id,
      result: "success",
      detail: { created_username: row.username, role: row.role },
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return this.sanitizeUserRow(row);
  }

  updateUser(targetUserId, { role, displayName, disabled }, actor, ctx = {}) {
    const existing = this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(targetUserId);
    if (!existing) {
      const err = new Error("User not found");
      err.statusCode = 404;
      throw err;
    }

    const nextRole = role !== undefined ? role : existing.role;
    const nextDisabled = disabled !== undefined ? (disabled ? 1 : 0) : existing.disabled;
    if (!PHASE15_ROLES.has(nextRole)) {
      const err = new Error(`Invalid role '${nextRole}'`);
      err.statusCode = 400;
      throw err;
    }

    // Last-Admin Safeguard
    const wasActiveAdmin = existing.role === "admin" && !existing.disabled;
    const staysActiveAdmin = nextRole === "admin" && !nextDisabled;
    if (wasActiveAdmin && !staysActiveAdmin && this.countActiveAdmins() <= 1) {
      const err = new Error("Cannot disable or demote the last active Admin");
      err.statusCode = 409;
      throw err;
    }

    const nextDisplay = displayName !== undefined
      ? (() => {
          const c = validateLabel(displayName, { field: "display_name" });
          if (!c.ok) {
            const err = new Error(c.error.message);
            err.statusCode = 400;
            throw err;
          }
          return c.value;
        })()
      : existing.display_name;

    const nowIso = this.now().toISOString();
    this.db
      .prepare("UPDATE app_users SET role = ?, display_name = ?, disabled = ?, updated_at = ? WHERE id = ?")
      .run(nextRole, nextDisplay, nextDisabled, nowIso, targetUserId);

    if (nextDisabled) {
      this.revokeAllUserSessions(targetUserId);
    }
    // Viewers cannot retain Manage assignments
    if (nextRole === "viewer") {
      this.db
        .prepare("UPDATE user_device_assignments SET level = 'view' WHERE user_id = ? AND level = 'manage'")
        .run(targetUserId);
    }

    this.auditLog.record({
      userId: actor.id,
      username: actor.username,
      role: actor.role,
      action: role !== existing.role ? "user_role_change" : nextDisabled ? "user_disable" : "user_update",
      targetType: "user",
      targetId: targetUserId,
      result: "success",
      detail: {
        before: { role: existing.role, display_name: existing.display_name, disabled: Boolean(existing.disabled) },
        after: { role: nextRole, display_name: nextDisplay, disabled: Boolean(nextDisabled) },
      },
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return this.sanitizeUserRow(this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(targetUserId));
  }

  deleteUser(targetUserId, actor, ctx = {}) {
    const existing = this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(targetUserId);
    if (!existing) {
      const err = new Error("User not found");
      err.statusCode = 404;
      throw err;
    }
    if (existing.role === "admin" && !existing.disabled && this.countActiveAdmins() <= 1) {
      const err = new Error("Cannot delete the last active Admin");
      err.statusCode = 409;
      throw err;
    }
    this.revokeAllUserSessions(targetUserId);
    this.db.prepare("DELETE FROM app_users WHERE id = ?").run(targetUserId);
    this.auditLog.record({
      userId: actor.id,
      username: actor.username,
      role: actor.role,
      action: "user_delete",
      targetType: "user",
      targetId: targetUserId,
      result: "success",
      detail: { deleted_username: existing.username, role: existing.role },
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  resetUserPassword(targetUserId, tempPassword, actor, ctx = {}) {
    const existing = this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(targetUserId);
    if (!existing) {
      const err = new Error("User not found");
      err.statusCode = 404;
      throw err;
    }
    const check = validatePasswordStrength(tempPassword, existing.username);
    if (!check.ok) {
      const err = new Error(check.message);
      err.statusCode = 400;
      throw err;
    }
    this.db
      .prepare("UPDATE app_users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?")
      .run(hashPassword(tempPassword), this.now().toISOString(), targetUserId);
    this.revokeAllUserSessions(targetUserId);
    this.auditLog.record({
      userId: actor.id,
      username: actor.username,
      role: actor.role,
      action: "user_password_reset",
      targetType: "user",
      targetId: targetUserId,
      result: "success",
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  getUserAssignments(userId) {
    return this.db
      .prepare(
        `SELECT a.device_id, a.level, a.assigned_by, a.assigned_at, m.name AS device_name
         FROM user_device_assignments a
         JOIN managed_devices m ON m.id = a.device_id
         WHERE a.user_id = ? AND m.deleted_at IS NULL
         ORDER BY m.name ASC`
      )
      .all(userId);
  }

  setUserAssignments(targetUserId, assignments = [], actor, ctx = {}) {
    const targetUser = this.db.prepare("SELECT * FROM app_users WHERE id = ?").get(targetUserId);
    if (!targetUser) {
      const err = new Error("User not found");
      err.statusCode = 404;
      throw err;
    }
    const normalized = [];
    for (const item of assignments) {
      const dev = this.db
        .prepare("SELECT id, name FROM managed_devices WHERE id = ? AND deleted_at IS NULL")
        .get(item.device_id);
      if (!dev) {
        const err = new Error(`Managed device '${item.device_id}' not found`);
        err.statusCode = 404;
        throw err;
      }
      const level = String(item.level || "view").toLowerCase();
      if (level !== "view" && level !== "manage") {
        const err = new Error(`Invalid assignment level '${level}'`);
        err.statusCode = 400;
        throw err;
      }
      if (targetUser.role === "viewer" && level === "manage") {
        const err = new Error("Viewer role cannot hold Manage access");
        err.statusCode = 400;
        throw err;
      }
      normalized.push({ device_id: dev.id, level });
    }

    const before = this.getUserAssignments(targetUserId);
    const nowIso = this.now().toISOString();
    this.db.prepare("DELETE FROM user_device_assignments WHERE user_id = ?").run(targetUserId);
    const insert = this.db.prepare(
      `INSERT INTO user_device_assignments (user_id, device_id, level, assigned_by, assigned_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const row of normalized) {
      insert.run(targetUserId, row.device_id, row.level, actor?.username || "system", nowIso);
    }
    const after = this.getUserAssignments(targetUserId);
    this.auditLog.record({
      userId: actor?.id ?? null,
      username: actor?.username || "system",
      role: actor?.role || "admin",
      action: "user_assignments_updated",
      targetType: "user",
      targetId: targetUserId,
      result: "success",
      detail: { before, after },
      sourceIp: ctx.sourceIp,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    return after;
  }

  // --- Device Access & Migration ---

  getDeviceAssignmentLevel(user, deviceId) {
    if (!user) return null;
    if (user.role === "admin") return "manage";
    const row = this.db
      .prepare("SELECT level FROM user_device_assignments WHERE user_id = ? AND device_id = ?")
      .get(user.id, deviceId);
    if (!row) return null;
    if (user.role === "viewer" && row.level !== "view") return "view";
    return row.level;
  }

  canAccessDevice(user, deviceId, requiredLevel = "view") {
    const level = this.getDeviceAssignmentLevel(user, deviceId);
    if (!level) return false;
    if (requiredLevel === "manage") {
      return level === "manage" && (user.role === "admin" || user.role === "network_engineer");
    }
    return true;
  }

  migrateLegacyRoles(legacyUsers = [], actor = null) {
    const devices = this.db
      .prepare("SELECT id, name FROM managed_devices WHERE deleted_at IS NULL")
      .all();
    const report = [];
    const nowIso = this.now().toISOString();

    for (const entry of legacyUsers) {
      const mappedRole = mapLegacyRole(entry.role);
      if (!mappedRole) continue;
      let user = this.db
        .prepare("SELECT * FROM app_users WHERE LOWER(username) = LOWER(?)")
        .get(entry.username);
      if (!user && entry.password) {
        user = this._insertUser({
          username: entry.username,
          displayName: entry.displayName || entry.username,
          role: mappedRole,
          password: entry.password,
          mustChangePassword: Boolean(entry.mustChangePassword),
          migratedFromRole: entry.role,
        });
      }
      if (!user) continue;

      const assigned = [];
      if (mappedRole !== "admin") {
        for (const dev of devices) {
          this.db
            .prepare(
              `INSERT OR IGNORE INTO user_device_assignments (user_id, device_id, level, assigned_by, assigned_at)
               VALUES (?, ?, 'view', ?, ?)`
            )
            .run(user.id, dev.id, actor?.username || "migration", nowIso);
          assigned.push({ device_id: dev.id, level: "view" });
        }
      }
      report.push({
        user_id: user.id,
        username: user.username,
        previous_role: entry.role,
        new_role: mappedRole,
        assignments: mappedRole === "admin" ? "implicit_all_manage" : assigned,
      });
    }

    this.auditLog.record({
      userId: actor?.id ?? null,
      username: actor?.username || "migration",
      role: actor?.role || "system",
      action: "role_migration",
      result: "success",
      detail: { migrated_count: report.length, report },
    });
    return report;
  }
}
