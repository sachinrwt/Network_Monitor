-- Phase 6: v2 Traffic Flows, Top Statistics, System Log & Alerting (SQLite)

CREATE TABLE IF NOT EXISTS traffic_flows (
  flow_id          TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  observed_at_utc  TEXT NOT NULL,
  action           TEXT,
  direction        TEXT,
  protocol         TEXT,
  service          TEXT,
  risk             TEXT,
  client_mac       TEXT,
  client_ip        TEXT,
  client_name      TEXT,
  dst_ip           TEXT,
  dst_port         INTEGER,
  dst_domain       TEXT,
  dst_region       TEXT,
  dst_zone         TEXT,
  wan_network      TEXT,
  app_id           INTEGER,
  app_name         TEXT,
  category_id      INTEGER,
  category_name    TEXT,
  policy_name      TEXT,
  flow_count       INTEGER,
  duration_ms      INTEGER,
  rx_bytes         INTEGER,
  tx_bytes         INTEGER,
  packets_rx       INTEGER,
  packets_tx       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_time ON traffic_flows(observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_client ON traffic_flows(client_mac, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_app ON traffic_flows(app_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_action ON traffic_flows(action, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS traffic_flow_stats_snapshots (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  observed_at_utc  TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  period           TEXT NOT NULL,
  stats_json       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_flow_stats_site_time ON traffic_flow_stats_snapshots(site_id, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS subsystem_health_samples (
  time             TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  subsystem        TEXT NOT NULL,
  status           TEXT,
  rx_bytes_per_sec REAL,
  tx_bytes_per_sec REAL,
  num_user         INTEGER,
  num_guest        INTEGER,
  num_iot          INTEGER,
  PRIMARY KEY (time, site_id, subsystem)
);

CREATE TABLE IF NOT EXISTS system_log_events (
  event_id         TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  occurred_at_utc  TEXT NOT NULL,
  category         TEXT,
  subcategory      TEXT,
  event_type       TEXT,
  severity         TEXT,
  title            TEXT,
  message          TEXT,
  parameters_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_syslog_time ON system_log_events(occurred_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_syslog_cat ON system_log_events(category, occurred_at_utc DESC);

CREATE TABLE IF NOT EXISTS alert_rules (
  rule_id          TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  metric_type      TEXT NOT NULL,
  threshold_value  REAL NOT NULL,
  window_minutes   INTEGER NOT NULL DEFAULT 5,
  severity         TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  enabled          INTEGER NOT NULL DEFAULT 1,
  updated_at_utc   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id          TEXT NOT NULL REFERENCES alert_rules(rule_id) ON DELETE CASCADE,
  site_id          TEXT NOT NULL,
  severity         TEXT NOT NULL,
  title            TEXT NOT NULL,
  target           TEXT,
  detail_json      TEXT,
  status           TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  owner            TEXT,
  first_seen_utc   TEXT NOT NULL,
  last_seen_utc    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_events_status ON alert_events(status, last_seen_utc DESC);

CREATE TABLE IF NOT EXISTS flow_sync_runs (
  run_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at_utc    TEXT NOT NULL,
  finished_at_utc   TEXT,
  status            TEXT NOT NULL,
  flows_inserted    INTEGER DEFAULT 0,
  flows_pruned      INTEGER DEFAULT 0,
  syslog_inserted   INTEGER DEFAULT 0,
  alerts_triggered  INTEGER DEFAULT 0,
  errors            TEXT
);
