-- Phase 3 Historical Monitoring Schema (SQLite / node:sqlite)
-- All timestamps stored as UTC ISO-8601 strings (YYYY-MM-DDTHH:MM:SS.sssZ).

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  internal_reference TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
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
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS networks (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  vlan_id INTEGER,
  subnet TEXT,
  gateway_ip TEXT,
  dhcp_enabled INTEGER,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  hostname TEXT NOT NULL,
  mac TEXT,
  ip TEXT,
  connection_type TEXT NOT NULL,
  uplink_device_id TEXT,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_name TEXT NOT NULL,
  site_id TEXT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'partial', 'failed')),
  records_received INTEGER NOT NULL DEFAULT 0,
  records_normalized INTEGER NOT NULL DEFAULT 0,
  records_inserted INTEGER NOT NULL DEFAULT 0,
  records_skipped INTEGER NOT NULL DEFAULT 0,
  retry_count INTEGER NOT NULL DEFAULT 0,
  error_summary TEXT,
  resource_status_json TEXT
);

CREATE TABLE IF NOT EXISTS device_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  cpu_percent REAL,
  memory_percent REAL,
  uptime_seconds INTEGER,
  source TEXT NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (time, device_id, source)
);
CREATE INDEX IF NOT EXISTS idx_device_metrics_device_time ON device_metrics(device_id, time DESC);
CREATE INDEX IF NOT EXISTS idx_device_metrics_site_time ON device_metrics(site_id, time DESC);

CREATE TABLE IF NOT EXISTS wan_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  gateway_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  rx_bits_per_second REAL,
  tx_bits_per_second REAL,
  rx_bytes_per_second REAL,
  tx_bytes_per_second REAL,
  source TEXT NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (time, site_id, gateway_device_id, source)
);
CREATE INDEX IF NOT EXISTS idx_wan_metrics_site_time ON wan_metrics(site_id, time DESC);

CREATE TABLE IF NOT EXISTS client_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  connected_client_count INTEGER NOT NULL,
  api_total_count INTEGER,
  normalized_count INTEGER NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_snapshots_unique
  ON client_snapshots(time, site_id, COALESCE(device_id, '__SITE__'));
CREATE INDEX IF NOT EXISTS idx_client_snapshots_site_time ON client_snapshots(site_id, time DESC);

CREATE TABLE IF NOT EXISTS device_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  previous_status TEXT,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (time, device_id)
);
CREATE INDEX IF NOT EXISTS idx_device_status_device_time ON device_status_history(device_id, time DESC);

CREATE TABLE IF NOT EXISTS validation_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  report_json TEXT NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_validation_history_site_time ON validation_history(site_id, time DESC);
