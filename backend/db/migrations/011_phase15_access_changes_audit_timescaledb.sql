-- Phase 15 TimescaleDB/PostgreSQL Reference Mirror: Access Control, Controlled Changes & Audit

CREATE TABLE IF NOT EXISTS app_users (
  id                   TEXT PRIMARY KEY,
  username             TEXT NOT NULL UNIQUE,
  display_name         TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('admin', 'network_engineer', 'viewer')),
  password_hash        TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret_enc      TEXT,
  totp_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
  recovery_codes_hash  TEXT,
  failed_logins        INTEGER NOT NULL DEFAULT 0,
  locked_until         TIMESTAMPTZ,
  disabled             BOOLEAN NOT NULL DEFAULT FALSE,
  migrated_from_role   TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_sessions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  csrf_token      TEXT NOT NULL,
  source_ip       TEXT,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  idle_expires_at TIMESTAMPTZ NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_device_assignments (
  id          BIGSERIAL PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  device_id   TEXT NOT NULL REFERENCES managed_devices(id) ON DELETE CASCADE,
  level       TEXT NOT NULL CHECK (level IN ('view', 'manage')),
  assigned_by TEXT,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, device_id)
);

ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS change_api_key_secret_ref TEXT;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS change_local_user TEXT;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS change_local_secret_ref TEXT;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS writes_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS display_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE managed_devices ADD COLUMN IF NOT EXISTS credentials_updated_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS change_requests (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL,
  username         TEXT NOT NULL,
  role             TEXT NOT NULL,
  device_id        TEXT,
  action           TEXT NOT NULL,
  target_type      TEXT,
  target_id        TEXT,
  params_redacted  JSONB,
  plan_json        JSONB NOT NULL,
  plan_hash        TEXT NOT NULL,
  risk             TEXT NOT NULL CHECK (risk IN ('low', 'medium', 'high')),
  status           TEXT NOT NULL CHECK (status IN ('pending', 'confirmed', 'applied', 'partial', 'failed', 'cancelled', 'expired', 'rejected')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL,
  confirmed_at     TIMESTAMPTZ,
  applied_at       TIMESTAMPTZ,
  before_json      JSONB,
  after_json       JSONB,
  result_json      JSONB,
  parent_change_id TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL,
  ts          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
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
  detail      JSONB,
  source_ip   TEXT,
  user_agent  TEXT,
  request_id  TEXT,
  prev_hash   TEXT NOT NULL,
  row_hash    TEXT NOT NULL,
  PRIMARY KEY (ts, id)
);

CREATE TABLE IF NOT EXISTS system_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
