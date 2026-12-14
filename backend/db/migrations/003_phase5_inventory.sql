-- Phase 5 Network Inventory, VLAN & Device Intelligence Schema (SQLite)

CREATE TABLE IF NOT EXISTS device_inventory (
  device_id       TEXT PRIMARY KEY,
  mac             TEXT NOT NULL,
  site_id         TEXT NOT NULL,
  model           TEXT,
  model_name      TEXT,
  serial          TEXT,
  firmware        TEXT,
  role            TEXT,
  name            TEXT,
  ip_address      TEXT,
  is_online       INTEGER,
  adopt_time_utc  TEXT,
  first_seen_utc  TEXT NOT NULL,
  last_seen_utc   TEXT NOT NULL,
  updated_at_utc  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_inv_site_mac ON device_inventory(site_id, mac);

CREATE TABLE IF NOT EXISTS device_uplink_map (
  device_id         TEXT PRIMARY KEY REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  upstream_device   TEXT,
  upstream_port     INTEGER,
  uplink_type       TEXT,
  uplink_speed_mbps INTEGER,
  depth             INTEGER,
  updated_at_utc    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS switch_port_state (
  device_id      TEXT NOT NULL REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  port_idx       INTEGER NOT NULL,
  port_name      TEXT,
  is_up          INTEGER,
  speed_mbps     INTEGER,
  poe_enabled    INTEGER,
  poe_state      TEXT,
  poe_power_w    REAL,
  vlan_id        INTEGER,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (device_id, port_idx)
);

CREATE TABLE IF NOT EXISTS lldp_neighbors (
  device_id      TEXT NOT NULL REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  local_port     INTEGER NOT NULL DEFAULT -1,
  neighbor_mac   TEXT NOT NULL,
  neighbor_name  TEXT,
  neighbor_model TEXT,
  neighbor_ip    TEXT,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (device_id, local_port, neighbor_mac)
);

CREATE TABLE IF NOT EXISTS network_inventory (
  network_id     TEXT PRIMARY KEY,
  site_id        TEXT NOT NULL,
  name           TEXT,
  purpose        TEXT,
  vlan_id        INTEGER,
  subnet_cidr    TEXT,
  gateway_ip     TEXT,
  dhcp_enabled   INTEGER,
  dhcp_start     TEXT,
  dhcp_stop      TEXT,
  updated_at_utc TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS client_association (
  client_id      TEXT PRIMARY KEY,
  mac            TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  hostname       TEXT,
  ap_mac         TEXT,
  switch_mac     TEXT,
  switch_port    INTEGER,
  vlan_id        INTEGER,
  network_id     TEXT,
  is_wired       INTEGER,
  signal_dbm     INTEGER,
  tx_rate_mbps   INTEGER,
  rx_rate_mbps   INTEGER,
  assoc_time_utc TEXT,
  first_seen_utc TEXT NOT NULL,
  last_seen_utc  TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_client_assoc_site_vlan ON client_association(site_id, vlan_id);
CREATE INDEX IF NOT EXISTS idx_client_assoc_ap_mac ON client_association(ap_mac);

CREATE TABLE IF NOT EXISTS inventory_change_log (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type     TEXT NOT NULL,
  entity_id       TEXT NOT NULL,
  change_type     TEXT NOT NULL,
  field           TEXT,
  old_value       TEXT,
  new_value       TEXT,
  observed_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inv_change_entity ON inventory_change_log(entity_type, entity_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_inv_change_time ON inventory_change_log(observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS inventory_sync_runs (
  run_id            INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at_utc    TEXT NOT NULL,
  finished_at_utc   TEXT,
  status            TEXT NOT NULL,
  devices_upserted  INTEGER DEFAULT 0,
  clients_upserted  INTEGER DEFAULT 0,
  networks_upserted INTEGER DEFAULT 0,
  ports_upserted    INTEGER DEFAULT 0,
  errors            TEXT
);
