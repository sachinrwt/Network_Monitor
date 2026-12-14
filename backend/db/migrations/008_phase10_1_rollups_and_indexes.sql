-- Phase 10.1 / 10.2: Flow Indexes & 90-Day Hourly Rollups (SQLite)

CREATE INDEX IF NOT EXISTS idx_traffic_flows_site_time
  ON traffic_flows(site_id, observed_at_utc DESC);

CREATE INDEX IF NOT EXISTS idx_traffic_flows_cat_app_time
  ON traffic_flows(category_id, app_id, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS traffic_flow_rollups_hourly (
  hour_utc        TEXT NOT NULL,
  site_id         TEXT NOT NULL,
  client_mac      TEXT NOT NULL DEFAULT '',
  category_key    INTEGER NOT NULL DEFAULT -1,
  app_key         INTEGER NOT NULL DEFAULT -1,
  vlan_id         INTEGER NOT NULL DEFAULT -1,
  app_name        TEXT,
  category_name   TEXT,
  network_name    TEXT,
  rx_bytes        INTEGER NOT NULL DEFAULT 0,
  tx_bytes        INTEGER NOT NULL DEFAULT 0,
  flow_count      INTEGER NOT NULL DEFAULT 0,
  blocked_flows   INTEGER NOT NULL DEFAULT 0,
  updated_at_utc  TEXT NOT NULL,
  PRIMARY KEY (hour_utc, site_id, client_mac, category_key, app_key, vlan_id)
);

CREATE INDEX IF NOT EXISTS idx_flow_rollups_hourly_time
  ON traffic_flow_rollups_hourly(hour_utc DESC);

CREATE INDEX IF NOT EXISTS idx_flow_rollups_hourly_site_time
  ON traffic_flow_rollups_hourly(site_id, hour_utc DESC);

CREATE TABLE IF NOT EXISTS client_traffic_hourly (
  hour_utc        TEXT NOT NULL,
  site_id         TEXT NOT NULL,
  client_mac      TEXT NOT NULL,
  client_name     TEXT,
  client_ip       TEXT,
  vlan_id         INTEGER,
  network_name    TEXT,
  rx_bytes        INTEGER NOT NULL DEFAULT 0,
  tx_bytes        INTEGER NOT NULL DEFAULT 0,
  flow_count      INTEGER NOT NULL DEFAULT 0,
  blocked_flows   INTEGER NOT NULL DEFAULT 0,
  top_app_name    TEXT,
  updated_at_utc  TEXT NOT NULL,
  PRIMARY KEY (hour_utc, site_id, client_mac)
);

CREATE INDEX IF NOT EXISTS idx_client_hourly_time
  ON client_traffic_hourly(hour_utc DESC);

CREATE INDEX IF NOT EXISTS idx_client_hourly_mac_time
  ON client_traffic_hourly(client_mac, hour_utc DESC);
