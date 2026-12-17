import crypto from "node:crypto";

const GENESIS_HASH = crypto
  .createHash("sha256")
  .update("UNIFI_MONITOR_AUDIT_GENESIS_V1")
  .digest("hex");

const SECRET_KEY_PATTERN =
  /(password|pass|secret|token|api_?key|ciphertext|auth_?tag|totp|cookie|recovery_code|session_id|csrf)/i;

export function scrubAuditDetail(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 6) return "[TRUNCATED]";
  if (Array.isArray(value)) {
    return value.map((item) => scrubAuditDetail(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = scrubAuditDetail(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === "string" && value.length > 1000) {
    return `${value.slice(0, 1000)}…`;
  }
  return value;
}

function computeAuditRowHash(prevHash, row) {
  const canonical = JSON.stringify({
    ts: row.ts,
    user_id: row.user_id ?? null,
    username: row.username,
    role: row.role,
    action: row.action,
    target_type: row.target_type ?? null,
    target_id: row.target_id ?? null,
    device_id: row.device_id ?? null,
    result: row.result,
    reason_code: row.reason_code ?? null,
    change_id: row.change_id ?? null,
    detail: row.detail ?? null,
    source_ip: row.source_ip ?? null,
    user_agent: row.user_agent ?? null,
    request_id: row.request_id ?? null,
  });
  return crypto
    .createHash("sha256")
    .update(`${prevHash}|${canonical}`)
    .digest("hex");
}

function sanitizeCsvCell(val) {
  const raw = String(val ?? "");
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export class AuditLogService {
  constructor(store, { retentionDays = Number(process.env.AUDIT_RETENTION_DAYS || 365) } = {}) {
    this.store = store;
    this.db = store.db;
    this.retentionDays = Number.isFinite(retentionDays) && retentionDays >= 1 ? Math.round(retentionDays) : 365;
  }

  record({
    ts = new Date().toISOString(),
    userId = null,
    username = "system",
    role = "system",
    action,
    targetType = null,
    targetId = null,
    deviceId = null,
    result = "success",
    reasonCode = null,
    changeId = null,
    detail = null,
    sourceIp = null,
    userAgent = null,
    requestId = null,
  }) {
    if (!action) {
      throw new Error("AuditLogService.record requires action");
    }
    const cleanDetail = detail !== null && detail !== undefined ? JSON.stringify(scrubAuditDetail(detail)) : null;
    const prevRow = this.db
      .prepare("SELECT row_hash FROM audit_log ORDER BY id DESC LIMIT 1")
      .get();
    const prevHash = prevRow?.row_hash || GENESIS_HASH;
    const payload = {
      ts,
      user_id: userId,
      username: String(username || "system").slice(0, 64),
      role: String(role || "system").slice(0, 32),
      action: String(action).slice(0, 96),
      target_type: targetType ? String(targetType).slice(0, 64) : null,
      target_id: targetId ? String(targetId).slice(0, 128) : null,
      device_id: deviceId ? String(deviceId).slice(0, 64) : null,
      result,
      reason_code: reasonCode ? String(reasonCode).slice(0, 64) : null,
      change_id: changeId ? String(changeId).slice(0, 64) : null,
      detail: cleanDetail,
      source_ip: sourceIp ? String(sourceIp).slice(0, 64) : null,
      user_agent: userAgent ? String(userAgent).slice(0, 256) : null,
      request_id: requestId ? String(requestId).slice(0, 64) : null,
    };
    const rowHash = computeAuditRowHash(prevHash, payload);

    const info = this.db
      .prepare(
        `INSERT INTO audit_log
           (ts, user_id, username, role, action, target_type, target_id, device_id,
            result, reason_code, change_id, detail, source_ip, user_agent, request_id, prev_hash, row_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        payload.ts,
        payload.user_id,
        payload.username,
        payload.role,
        payload.action,
        payload.target_type,
        payload.target_id,
        payload.device_id,
        payload.result,
        payload.reason_code,
        payload.change_id,
        payload.detail,
        payload.source_ip,
        payload.user_agent,
        payload.request_id,
        prevHash,
        rowHash
      );

    return {
      id: Number(info.lastInsertRowid),
      ...payload,
      detail: payload.detail ? JSON.parse(payload.detail) : null,
      prev_hash: prevHash,
      row_hash: rowHash,
    };
  }

  queryLogs({
    callerRole,
    callerUserId,
    userId = null,
    action = null,
    result = null,
    deviceId = null,
    from = null,
    to = null,
    search = null,
    limit = 100,
    offset = 0,
  } = {}) {
    if (callerRole === "viewer") {
      const err = new Error("Forbidden: viewer role cannot view audit logs");
      err.statusCode = 403;
      throw err;
    }

    const where = [];
    const params = [];
    if (callerRole === "network_engineer") {
      where.push("user_id = ?");
      params.push(callerUserId || "__none__");
    } else if (userId) {
      where.push("(user_id = ? OR username = ?)");
      params.push(userId, userId);
    }

    if (action) {
      where.push("action = ?");
      params.push(action);
    }
    if (result) {
      where.push("result = ?");
      params.push(result);
    }
    if (deviceId) {
      where.push("device_id = ?");
      params.push(deviceId);
    }
    if (from) {
      where.push("ts >= ?");
      params.push(from);
    }
    if (to) {
      where.push("ts <= ?");
      params.push(to);
    }
    if (search) {
      where.push("(LOWER(COALESCE(target_id,'')) LIKE ? OR LOWER(COALESCE(action,'')) LIKE ? OR LOWER(COALESCE(username,'')) LIKE ?)");
      const q = `%${String(search).toLowerCase()}%`;
      params.push(q, q, q);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const total = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_log ${whereSql}`)
      .get(...params).cnt;

    const cleanLimit = Math.min(500, Math.max(1, Number(limit) || 100));
    const cleanOffset = Math.max(0, Number(offset) || 0);
    const rows = this.db
      .prepare(
        `SELECT id, ts, user_id, username, role, action, target_type, target_id, device_id,
                result, reason_code, change_id, detail, source_ip, user_agent, request_id, prev_hash, row_hash
         FROM audit_log
         ${whereSql}
         ORDER BY id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, cleanLimit, cleanOffset)
      .map((r) => ({
        ...r,
        detail: r.detail ? JSON.parse(r.detail) : null,
      }));

    return {
      total: Number(total),
      limit: cleanLimit,
      offset: cleanOffset,
      entries: rows,
    };
  }

  exportCsv(filters = {}) {
    const res = this.queryLogs({ ...filters, limit: 500, offset: 0 });
    const header = [
      "id",
      "ts",
      "user_id",
      "username",
      "role",
      "action",
      "target_type",
      "target_id",
      "device_id",
      "result",
      "reason_code",
      "change_id",
      "source_ip",
      "row_hash",
    ].join(",");
    const lines = res.entries.map((e) =>
      [
        e.id,
        e.ts,
        e.user_id ?? "",
        e.username,
        e.role,
        e.action,
        e.target_type ?? "",
        e.target_id ?? "",
        e.device_id ?? "",
        e.result,
        e.reason_code ?? "",
        e.change_id ?? "",
        e.source_ip ?? "",
        e.row_hash,
      ]
        .map(sanitizeCsvCell)
        .join(",")
    );
    return `${header}\n${lines.join("\n")}\n`;
  }

  verifyChain() {
    const rows = this.db
      .prepare(
        `SELECT id, ts, user_id, username, role, action, target_type, target_id, device_id,
                result, reason_code, change_id, detail, source_ip, user_agent, request_id, prev_hash, row_hash
         FROM audit_log
         ORDER BY id ASC`
      )
      .all();
    let expectedPrev = GENESIS_HASH;
    for (const row of rows) {
      if (row.prev_hash !== expectedPrev) {
        return {
          ok: false,
          checked_rows: rows.length,
          broken_at_id: row.id,
          reason: "prev_hash_mismatch",
        };
      }
      const computed = computeAuditRowHash(expectedPrev, row);
      if (row.row_hash !== computed) {
        return {
          ok: false,
          checked_rows: rows.length,
          broken_at_id: row.id,
          reason: "row_hash_mismatch",
        };
      }
      expectedPrev = row.row_hash;
    }
    return {
      ok: true,
      checked_rows: rows.length,
      broken_at_id: null,
      reason: null,
      head_hash: expectedPrev,
    };
  }
}
