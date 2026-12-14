-- Phase 8: Firewall Policies, Security Posture & Governance (SQLite)

CREATE TABLE IF NOT EXISTS firewall_policies (
  policy_id             TEXT PRIMARY KEY,
  site_id               TEXT NOT NULL,
  name                  TEXT NOT NULL,
  action                TEXT NOT NULL,
  enabled               INTEGER NOT NULL DEFAULT 1,
  predefined            INTEGER NOT NULL DEFAULT 0,
  rule_index            INTEGER,
  ip_version            TEXT,
  protocol              TEXT,
  connection_state_type TEXT,
  logging               INTEGER NOT NULL DEFAULT 0,
  src_zone_id           TEXT,
  src_target            TEXT,
  dst_zone_id           TEXT,
  dst_target            TEXT,
  schedule_mode         TEXT,
  raw_json              TEXT,
  updated_at_utc        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_firewall_policies_order
  ON firewall_policies(site_id, predefined ASC, rule_index ASC);

CREATE TABLE IF NOT EXISTS security_sync_runs (
  run_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at_utc    TEXT NOT NULL,
  finished_at_utc   TEXT,
  status            TEXT NOT NULL, -- ok | failed
  policies_upserted INTEGER NOT NULL DEFAULT 0,
  errors            TEXT
);
