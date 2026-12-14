-- Phase 3 Production Proposal: PostgreSQL + TimescaleDB Schema
-- Subject to deployment compatibility and operational approval.

CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  internal_reference TEXT,
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  model TEXT NOT NULL,
  role TEXT NOT NULL,
  ip TEXT,
  mac TEXT,
  firmware TEXT,
  state TEXT NOT NULL,
  first_seen_at TIMESTAMPTZ NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS networks (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  vlan_id INTEGER,
  subnet TEXT,
  gateway_ip TEXT,
  dhcp_enabled BOOLEAN,
  last_seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  hostname TEXT NOT NULL,
  mac TEXT,
  ip TEXT,
  connection_type TEXT NOT NULL,
  uplink_device_id TEXT,
  last_seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_runs (
  id BIGSERIAL PRIMARY KEY,
  job_name TEXT NOT NULL,
  site_id TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  duration_ms INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'partial', 'failed')),
  records_received INTEGER NOT NULL DEFAULT 0,
  records_normalized INTEGER NOT NULL DEFAULT 0,
  records_inserted INTEGER NOT NULL DEFAULT 0,
  records_skipped INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  resource_status_json JSONB
);

CREATE TABLE IF NOT EXISTS device_metrics (
  time TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  cpu_percent DOUBLE PRECISION,
  memory_percent DOUBLE PRECISION,
  uptime_seconds BIGINT,
  source TEXT NOT NULL,
  collection_run_id BIGINT REFERENCES collection_runs(id) ON DELETE SET NULL,
  PRIMARY KEY (time, device_id, source)
);
SELECT create_hypertable('device_metrics', 'time', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS wan_metrics (
  time TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  gateway_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  rx_bits_per_second DOUBLE PRECISION,
  tx_bits_per_second DOUBLE PRECISION,
  rx_bytes_per_second DOUBLE PRECISION,
  tx_bytes_per_second DOUBLE PRECISION,
  source TEXT NOT NULL,
  collection_run_id BIGINT REFERENCES collection_runs(id) ON DELETE SET NULL,
  PRIMARY KEY (time, site_id, gateway_device_id, source)
);
SELECT create_hypertable('wan_metrics', 'time', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS client_snapshots (
  time TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  connected_client_count INTEGER NOT NULL,
  api_total_count INTEGER,
  normalized_count INTEGER NOT NULL,
  collection_run_id BIGINT REFERENCES collection_runs(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_snapshots_uniq
  ON client_snapshots(time, site_id, COALESCE(device_id, '__SITE__'));
SELECT create_hypertable('client_snapshots', 'time', if_not_exists => TRUE);

CREATE TABLE IF NOT EXISTS device_status_history (
  time TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  previous_status TEXT,
  collection_run_id BIGINT REFERENCES collection_runs(id) ON DELETE SET NULL,
  PRIMARY KEY (time, device_id)
);

CREATE TABLE IF NOT EXISTS validation_history (
  id BIGSERIAL PRIMARY KEY,
  time TIMESTAMPTZ NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  report_json JSONB NOT NULL,
  collection_run_id BIGINT REFERENCES collection_runs(id) ON DELETE SET NULL
);

-- Example TimescaleDB retention policies (enable only after operational policy approval):
-- SELECT add_retention_policy('wan_metrics', INTERVAL '30 days');
-- SELECT add_retention_policy('device_metrics', INTERVAL '30 days');
-- SELECT add_retention_policy('client_snapshots', INTERVAL '30 days');
