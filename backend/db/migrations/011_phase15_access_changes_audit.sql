-- Phase 15: Access Control, Controlled Changes, Tamper-Evident Audit & Device Onboarding

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

-- 1. Users & Real Session Authentication
CREATE TABLE IF NOT EXISTS app_users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name         TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('admin', 'network_engineer', 'viewer')),
  password_hash        TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  totp_secret_enc      TEXT,
  totp_enabled         INTEGER NOT NULL DEFAULT 0,
  recovery_codes_hash  TEXT,
  failed_logins        INTEGER NOT NULL DEFAULT 0,
  locked_until         TEXT,
  disabled             INTEGER NOT NULL DEFAULT 0,
  migrated_from_role   TEXT,
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_users_role ON app_users(role, disabled);

CREATE TABLE IF NOT EXISTS app_sessions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  csrf_token      TEXT NOT NULL,
  source_ip       TEXT,
  user_agent      TEXT,
  created_at      TEXT NOT NULL,
  last_seen_at    TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  expires_at      TEXT NOT NULL,
  revoked_at      TEXT
);
CREATE INDEX IF NOT EXISTS idx_app_sessions_user ON app_sessions(user_id, revoked_at);
CREATE INDEX IF NOT EXISTS idx_app_sessions_exp ON app_sessions(expires_at);

CREATE TABLE IF NOT EXISTS login_rate_limits (
  key               TEXT PRIMARY KEY,
  failed_count      INTEGER NOT NULL DEFAULT 0,
  window_started_at TEXT NOT NULL,
  locked_until      TEXT
);

-- 2. User-to-Device Assignments
CREATE TABLE IF NOT EXISTS user_device_assignments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES managed_devices(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('view', 'manage')),
  assigned_by TEXT,
  assigned_at TEXT NOT NULL,
  UNIQUE (user_id, device_id)
);
CREATE INDEX IF NOT EXISTS idx_uda_user ON user_device_assignments(user_id, device_id);
CREATE INDEX IF NOT EXISTS idx_uda_device ON user_device_assignments(device_id);

-- 3. Extend Managed Devices with Change Credentials & Safety Switches (off by default)
ALTER TABLE managed_devices ADD COLUMN change_api_key_secret_ref TEXT;
ALTER TABLE managed_devices ADD COLUMN change_local_user TEXT;
ALTER TABLE managed_devices ADD COLUMN change_local_secret_ref TEXT;
ALTER TABLE managed_devices ADD COLUMN writes_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_devices ADD COLUMN display_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_devices ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE managed_devices ADD COLUMN credentials_updated_at TEXT;

-- 4. Server-Enforced Two-Step Change Requests
CREATE TABLE IF NOT EXISTS change_requests (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  username         TEXT NOT NULL,
  role             TEXT NOT NULL,
  device_id        TEXT,
  action           TEXT NOT NULL,
  target_type      TEXT,
  target_id        TEXT,
  params_redacted  TEXT,
  plan_json        TEXT NOT NULL,
  plan_hash        TEXT NOT NULL,
  risk             TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
  status           TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'applied', 'partial', 'failed', 'cancelled', 'expired', 'rejected')),
  created_at       TEXT NOT NULL,
  expires_at       TEXT NOT NULL,
  confirmed_at     TEXT,
  applied_at       TEXT,
  before_json      TEXT,
  after_json       TEXT,
  result_json      TEXT,
  parent_change_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_change_requests_user ON change_requests(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_change_requests_device ON change_requests(device_id, status, created_at DESC);

-- 5. Tamper-Evident Append-Only Audit Log
CREATE TABLE IF NOT EXISTS audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          TEXT NOT NULL,
  user_id     TEXT,
  username    TEXT NOT NULL,
  role        TEXT NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  device_id   TEXT,
  result      TEXT NOT NULL CHECK (result IN ('success', 'failure', 'denied', 'cancelled', 'expired')),
  reason_code TEXT,
  change_id   TEXT,
  detail      TEXT,
  source_ip   TEXT,
  user_agent  TEXT,
  request_id  TEXT,
  prev_hash   TEXT NOT NULL,
  row_hash    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_log_ts ON audit_log(ts DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_device ON audit_log(device_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action, result, ts DESC);

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete
BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;

-- 6. Application Security & Exposure Settings
CREATE TABLE IF NOT EXISTS system_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

COMMIT;

PRAGMA foreign_keys = ON;
