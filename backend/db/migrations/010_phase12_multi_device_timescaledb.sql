-- Phase 12: Multi-Device UniFi Registry & Per-Controller Isolation (PostgreSQL + TimescaleDB Mirror)

CREATE TABLE IF NOT EXISTS managed_devices (
  id                              TEXT PRIMARY KEY,
  name                            TEXT NOT NULL,
  description                     TEXT,
  base_url                        TEXT NOT NULL,
  api_type                        TEXT NOT NULL DEFAULT 'official_integration',
  api_key_secret_ref              TEXT,
  site_id                         TEXT NOT NULL DEFAULT 'default',
  local_base_url                  TEXT,
  local_user                      TEXT,
  local_secret_ref                TEXT,
  verify_tls                      TEXT NOT NULL DEFAULT 'true',
  cert_fingerprint                TEXT,
  enabled                         BOOLEAN NOT NULL DEFAULT TRUE,
  is_default                      BOOLEAN NOT NULL DEFAULT FALSE,
  connection_status               TEXT NOT NULL DEFAULT 'unknown',
  last_successful_connection_at   TIMESTAMPTZ,
  last_tested_at                  TIMESTAMPTZ,
  last_latency_ms                 DOUBLE PRECISION,
  last_error_at                   TIMESTAMPTZ,
  last_error_summary              TEXT,
  last_error_category             TEXT,
  deleted_at                      TIMESTAMPTZ,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_managed_devices_enabled ON managed_devices(enabled, deleted_at, name);

CREATE TABLE IF NOT EXISTS managed_device_secrets (
  secret_ref  TEXT PRIMARY KEY,
  ciphertext  TEXT NOT NULL,
  iv          TEXT NOT NULL,
  auth_tag    TEXT NOT NULL,
  key_version TEXT NOT NULL DEFAULT 'v1',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS managed_device_audit_log (
  audit_id        BIGSERIAL PRIMARY KEY,
  controller_id   TEXT NOT NULL,
  actor           TEXT NOT NULL,
  action          TEXT NOT NULL,
  summary         TEXT NOT NULL,
  before_json     JSONB,
  after_json      JSONB,
  created_at_utc  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_md_audit_time ON managed_device_audit_log(controller_id, created_at_utc DESC);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id                TEXT PRIMARY KEY,
  selected_controller_id TEXT,
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add controller_id ownership and composite indexes across TimescaleDB hypertables & dimension tables
ALTER TABLE IF EXISTS sites ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS devices ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS networks ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS clients ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS device_metrics ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS wan_metrics ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS client_snapshots ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS device_status_history ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS traffic_flows ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS traffic_flow_rollups_hourly ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS client_traffic_hourly ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS client_ip_history ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS domain_observations ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS domain_aggregates ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS unknown_flow_classifications ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS custom_application_rules ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS firewall_policies ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE IF EXISTS packet_capture_sessions ADD COLUMN IF NOT EXISTS controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';

CREATE INDEX IF NOT EXISTS idx_ts_flows_ctrl_time ON traffic_flows(controller_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_ts_dom_obs_ctrl_time ON domain_observations(controller_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_ts_unk_ctrl_time ON unknown_flow_classifications(controller_id, observed_at_utc DESC);
