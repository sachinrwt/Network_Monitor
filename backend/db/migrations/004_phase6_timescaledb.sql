-- Phase 6 Production Proposal: PostgreSQL + TimescaleDB Mirror

CREATE TABLE IF NOT EXISTS traffic_flows (
  flow_id          TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  observed_at_utc  TIMESTAMPTZ NOT NULL,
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
  rx_bytes         BIGINT,
  tx_bytes         BIGINT,
  packets_rx       BIGINT,
  packets_tx       BIGINT
);

CREATE TABLE IF NOT EXISTS traffic_flow_stats_snapshots (
  id               BIGSERIAL PRIMARY KEY,
  observed_at_utc  TIMESTAMPTZ NOT NULL,
  site_id          TEXT NOT NULL,
  period           TEXT NOT NULL,
  stats_json       JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS subsystem_health_samples (
  time             TIMESTAMPTZ NOT NULL,
  site_id          TEXT NOT NULL,
  subsystem        TEXT NOT NULL,
  status           TEXT,
  rx_bytes_per_sec DOUBLE PRECISION,
  tx_bytes_per_sec DOUBLE PRECISION,
  num_user         INTEGER,
  num_guest        INTEGER,
  num_iot          INTEGER,
  PRIMARY KEY (time, site_id, subsystem)
);
SELECT create_hypertable('subsystem_health_samples', 'time', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS system_log_events (
  event_id         TEXT PRIMARY KEY,
  site_id          TEXT NOT NULL,
  occurred_at_utc  TIMESTAMPTZ NOT NULL,
  category         TEXT,
  subcategory      TEXT,
  event_type       TEXT,
  severity         TEXT,
  title            TEXT,
  message          TEXT,
  parameters_json  JSONB
);

CREATE TABLE IF NOT EXISTS alert_rules (
  rule_id          TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  metric_type      TEXT NOT NULL,
  threshold_value  DOUBLE PRECISION NOT NULL,
  window_minutes   INTEGER NOT NULL DEFAULT 5,
  severity         TEXT NOT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at_utc   TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_events (
  id               BIGSERIAL PRIMARY KEY,
  rule_id          TEXT NOT NULL REFERENCES alert_rules(rule_id) ON DELETE CASCADE,
  site_id          TEXT NOT NULL,
  severity         TEXT NOT NULL,
  title            TEXT NOT NULL,
  target           TEXT,
  detail_json      JSONB,
  status           TEXT NOT NULL DEFAULT 'open',
  owner            TEXT,
  first_seen_utc   TIMESTAMPTZ NOT NULL,
  last_seen_utc    TIMESTAMPTZ NOT NULL
);
