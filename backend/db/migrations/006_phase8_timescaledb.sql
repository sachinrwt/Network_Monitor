-- Phase 8: Firewall Policies & Security Sync (TimescaleDB / PostgreSQL)

CREATE TABLE IF NOT EXISTS firewall_policies (
  policy_id             TEXT PRIMARY KEY,
  site_id               TEXT NOT NULL,
  name                  TEXT NOT NULL,
  action                TEXT NOT NULL,
  enabled               BOOLEAN NOT NULL DEFAULT TRUE,
  predefined            BOOLEAN NOT NULL DEFAULT FALSE,
  rule_index            INTEGER,
  ip_version            TEXT,
  protocol              TEXT,
  connection_state_type TEXT,
  logging               BOOLEAN NOT NULL DEFAULT FALSE,
  src_zone_id           TEXT,
  src_target            TEXT,
  dst_zone_id           TEXT,
  dst_target            TEXT,
  schedule_mode         TEXT,
  raw_json              JSONB,
  updated_at_utc        TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS security_sync_runs (
  run_id            BIGSERIAL PRIMARY KEY,
  started_at_utc    TIMESTAMPTZ NOT NULL,
  finished_at_utc   TIMESTAMPTZ,
  status            TEXT NOT NULL,
  policies_upserted INTEGER NOT NULL DEFAULT 0,
  errors            TEXT
);
