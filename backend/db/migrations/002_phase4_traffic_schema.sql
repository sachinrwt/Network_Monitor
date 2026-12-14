-- Phase 4 Network Traffic Analysis & Application Visibility Schema (SQLite)

CREATE TABLE IF NOT EXISTS dpi_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dpi_applications (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  synced_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wan_interfaces (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device_uplink_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  time TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  rx_bits_per_second REAL,
  tx_bits_per_second REAL,
  rx_bytes_per_second REAL,
  tx_bytes_per_second REAL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (time, device_id)
);
CREATE INDEX IF NOT EXISTS idx_device_uplink_site_time ON device_uplink_metrics(site_id, time DESC);

CREATE TABLE IF NOT EXISTS traffic_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  rx_bytes INTEGER,
  tx_bytes INTEGER,
  rx_delta_bytes INTEGER,
  tx_delta_bytes INTEGER,
  counter_reset INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (timestamp, client_id)
);
CREATE INDEX IF NOT EXISTS idx_traffic_snapshots_client_time ON traffic_snapshots(client_id, timestamp DESC);

CREATE TABLE IF NOT EXISTS application_traffic (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  app_id INTEGER NOT NULL,
  app_name TEXT NOT NULL,
  rx_bytes INTEGER,
  tx_bytes INTEGER,
  rx_delta_bytes INTEGER,
  tx_delta_bytes INTEGER,
  counter_reset INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_traffic_unique
  ON application_traffic(timestamp, site_id, COALESCE(client_id, '__SITE__'), app_id);

CREATE TABLE IF NOT EXISTS category_traffic (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TEXT NOT NULL,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES clients(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL,
  category_name TEXT NOT NULL,
  rx_bytes INTEGER,
  tx_bytes INTEGER,
  rx_delta_bytes INTEGER,
  tx_delta_bytes INTEGER,
  counter_reset INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cat_traffic_unique
  ON category_traffic(timestamp, site_id, COALESCE(client_id, '__SITE__'), category_id);

CREATE TABLE IF NOT EXISTS traffic_collection_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'partial', 'failed')),
  records_collected INTEGER NOT NULL DEFAULT 0,
  counter_resets_detected INTEGER NOT NULL DEFAULT 0,
  errors_json TEXT
);
