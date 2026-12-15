-- Phase 12: Multi-Device UniFi Registry, Encrypted Secrets, User Preferences & Per-Controller Isolation
-- NOTE: Executed inside an atomic migration with PRAGMA foreign_keys = OFF handled by HistoryStore.migrate()
-- (or run directly in sqlite3 CLI, where PRAGMA foreign_keys = OFF precedes BEGIN IMMEDIATE).

PRAGMA foreign_keys = OFF;

BEGIN IMMEDIATE;

-- 1. Persistent Device / Controller Registry & Encrypted Secrets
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
  enabled                         INTEGER NOT NULL DEFAULT 1,
  is_default                      INTEGER NOT NULL DEFAULT 0,
  connection_status               TEXT NOT NULL DEFAULT 'unknown', -- unknown | healthy | degraded | unreachable | auth_failed | disabled
  last_successful_connection_at   TEXT,
  last_tested_at                  TEXT,
  last_latency_ms                 REAL,
  last_error_at                   TEXT,
  last_error_summary              TEXT,
  last_error_category             TEXT,
  deleted_at                      TEXT,
  created_at                      TEXT NOT NULL,
  updated_at                      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_managed_devices_enabled ON managed_devices(enabled, deleted_at, name);

CREATE TABLE IF NOT EXISTS managed_device_secrets (
  secret_ref  TEXT PRIMARY KEY,
  ciphertext  TEXT NOT NULL,
  iv          TEXT NOT NULL,
  auth_tag    TEXT NOT NULL,
  key_version TEXT NOT NULL DEFAULT 'v1',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS managed_device_audit_log (
  audit_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id   TEXT NOT NULL,
  actor           TEXT NOT NULL,
  action          TEXT NOT NULL, -- created | updated | credential_rotated | tested | enabled | disabled | synced | deactivated | deleted
  summary         TEXT NOT NULL,
  before_json     TEXT,
  after_json      TEXT,
  created_at_utc  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_md_audit_time ON managed_device_audit_log(controller_id, created_at_utc DESC);

CREATE TRIGGER IF NOT EXISTS trg_md_audit_no_update
BEFORE UPDATE ON managed_device_audit_log
BEGIN
  SELECT RAISE(ABORT, 'managed_device_audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_md_audit_no_delete
BEFORE DELETE ON managed_device_audit_log
BEGIN
  SELECT RAISE(ABORT, 'managed_device_audit_log is append-only');
END;

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id                 TEXT PRIMARY KEY,
  selected_controller_id  TEXT,
  updated_at              TEXT NOT NULL
);

-- 2. Rebuild / Migrate Core & Telemetry Tables with controller_id Ownership + Composite Keys

-- sites
CREATE TABLE sites_p12 (
  controller_id      TEXT NOT NULL DEFAULT 'ctrl-primary',
  id                 TEXT NOT NULL,
  name               TEXT NOT NULL,
  internal_reference TEXT,
  first_seen_at      TEXT NOT NULL,
  last_seen_at       TEXT NOT NULL,
  PRIMARY KEY (controller_id, id)
);
INSERT INTO sites_p12 (controller_id, id, name, internal_reference, first_seen_at, last_seen_at)
SELECT 'ctrl-primary', id, name, internal_reference, first_seen_at, last_seen_at FROM sites;
DROP TABLE sites;
ALTER TABLE sites_p12 RENAME TO sites;

-- devices
CREATE TABLE devices_p12 (
  controller_id TEXT NOT NULL DEFAULT 'ctrl-primary',
  id            TEXT NOT NULL,
  site_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  model         TEXT NOT NULL,
  role          TEXT NOT NULL,
  ip            TEXT,
  mac           TEXT,
  firmware      TEXT,
  state         TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (controller_id, id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO devices_p12 (controller_id, id, site_id, name, model, role, ip, mac, firmware, state, first_seen_at, last_seen_at)
SELECT 'ctrl-primary', id, site_id, name, model, role, ip, mac, firmware, state, first_seen_at, last_seen_at FROM devices;
DROP TABLE devices;
ALTER TABLE devices_p12 RENAME TO devices;
CREATE INDEX IF NOT EXISTS idx_devices_ctrl_site ON devices(controller_id, site_id);

-- networks
CREATE TABLE networks_p12 (
  controller_id TEXT NOT NULL DEFAULT 'ctrl-primary',
  id            TEXT NOT NULL,
  site_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  vlan_id       INTEGER,
  subnet        TEXT,
  gateway_ip    TEXT,
  dhcp_enabled  INTEGER,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (controller_id, id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO networks_p12 (controller_id, id, site_id, name, vlan_id, subnet, gateway_ip, dhcp_enabled, last_seen_at)
SELECT 'ctrl-primary', id, site_id, name, vlan_id, subnet, gateway_ip, dhcp_enabled, last_seen_at FROM networks;
DROP TABLE networks;
ALTER TABLE networks_p12 RENAME TO networks;

-- clients
CREATE TABLE clients_p12 (
  controller_id    TEXT NOT NULL DEFAULT 'ctrl-primary',
  id               TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  hostname         TEXT NOT NULL,
  mac              TEXT,
  ip               TEXT,
  connection_type  TEXT NOT NULL,
  uplink_device_id TEXT,
  last_seen_at     TEXT NOT NULL,
  PRIMARY KEY (controller_id, id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO clients_p12 (controller_id, id, site_id, hostname, mac, ip, connection_type, uplink_device_id, last_seen_at)
SELECT 'ctrl-primary', id, site_id, hostname, mac, ip, connection_type, uplink_device_id, last_seen_at FROM clients;
DROP TABLE clients;
ALTER TABLE clients_p12 RENAME TO clients;
CREATE INDEX IF NOT EXISTS idx_clients_ctrl_site ON clients(controller_id, site_id);

-- collection_runs
ALTER TABLE collection_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_collection_runs_ctrl ON collection_runs(controller_id, job_name, started_at DESC);

-- device_metrics
CREATE TABLE device_metrics_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  time              TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  device_id         TEXT NOT NULL,
  cpu_percent       REAL,
  memory_percent    REAL,
  uptime_seconds    INTEGER,
  source            TEXT NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (controller_id, time, device_id, source),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE,
  FOREIGN KEY (controller_id, device_id) REFERENCES devices(controller_id, id) ON DELETE CASCADE
);
INSERT INTO device_metrics_p12 (id, controller_id, time, site_id, device_id, cpu_percent, memory_percent, uptime_seconds, source, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, device_id, cpu_percent, memory_percent, uptime_seconds, source, collection_run_id FROM device_metrics;
DROP TABLE device_metrics;
ALTER TABLE device_metrics_p12 RENAME TO device_metrics;
CREATE INDEX IF NOT EXISTS idx_device_metrics_device_time ON device_metrics(controller_id, device_id, time DESC);
CREATE INDEX IF NOT EXISTS idx_device_metrics_site_time ON device_metrics(controller_id, site_id, time DESC);

-- wan_metrics
CREATE TABLE wan_metrics_p12 (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id       TEXT NOT NULL DEFAULT 'ctrl-primary',
  time                TEXT NOT NULL,
  site_id             TEXT NOT NULL,
  gateway_device_id   TEXT NOT NULL,
  rx_bits_per_second  REAL,
  tx_bits_per_second  REAL,
  rx_bytes_per_second REAL,
  tx_bytes_per_second REAL,
  source              TEXT NOT NULL,
  collection_run_id   INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (controller_id, time, site_id, gateway_device_id, source),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE,
  FOREIGN KEY (controller_id, gateway_device_id) REFERENCES devices(controller_id, id) ON DELETE CASCADE
);
INSERT INTO wan_metrics_p12 (id, controller_id, time, site_id, gateway_device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, source, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, gateway_device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, source, collection_run_id FROM wan_metrics;
DROP TABLE wan_metrics;
ALTER TABLE wan_metrics_p12 RENAME TO wan_metrics;
CREATE INDEX IF NOT EXISTS idx_wan_metrics_site_time ON wan_metrics(controller_id, site_id, time DESC);

-- client_snapshots
CREATE TABLE client_snapshots_p12 (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id          TEXT NOT NULL DEFAULT 'ctrl-primary',
  time                   TEXT NOT NULL,
  site_id                TEXT NOT NULL,
  device_id              TEXT,
  connected_client_count INTEGER NOT NULL,
  api_total_count        INTEGER,
  normalized_count       INTEGER NOT NULL,
  collection_run_id      INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO client_snapshots_p12 (id, controller_id, time, site_id, device_id, connected_client_count, api_total_count, normalized_count, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, device_id, connected_client_count, api_total_count, normalized_count, collection_run_id FROM client_snapshots;
DROP TABLE client_snapshots;
ALTER TABLE client_snapshots_p12 RENAME TO client_snapshots;
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_snapshots_unique
  ON client_snapshots(controller_id, time, site_id, COALESCE(device_id, '__SITE__'));
CREATE INDEX IF NOT EXISTS idx_client_snapshots_site_time ON client_snapshots(controller_id, site_id, time DESC);

-- device_status_history
CREATE TABLE device_status_history_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  time              TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  device_id         TEXT NOT NULL,
  status            TEXT NOT NULL,
  previous_status   TEXT,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (controller_id, time, device_id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE,
  FOREIGN KEY (controller_id, device_id) REFERENCES devices(controller_id, id) ON DELETE CASCADE
);
INSERT INTO device_status_history_p12 (id, controller_id, time, site_id, device_id, status, previous_status, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, device_id, status, previous_status, collection_run_id FROM device_status_history;
DROP TABLE device_status_history;
ALTER TABLE device_status_history_p12 RENAME TO device_status_history;
CREATE INDEX IF NOT EXISTS idx_device_status_device_time ON device_status_history(controller_id, device_id, time DESC);

-- validation_history
CREATE TABLE validation_history_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  time              TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  status            TEXT NOT NULL,
  report_json       TEXT NOT NULL,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO validation_history_p12 (id, controller_id, time, site_id, status, report_json, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, status, report_json, collection_run_id FROM validation_history;
DROP TABLE validation_history;
ALTER TABLE validation_history_p12 RENAME TO validation_history;
CREATE INDEX IF NOT EXISTS idx_validation_history_site_time ON validation_history(controller_id, site_id, time DESC);

-- wan_interfaces
CREATE TABLE wan_interfaces_p12 (
  controller_id TEXT NOT NULL DEFAULT 'ctrl-primary',
  id            TEXT NOT NULL,
  site_id       TEXT NOT NULL,
  name          TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  PRIMARY KEY (controller_id, id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO wan_interfaces_p12 (controller_id, id, site_id, name, last_seen_at)
SELECT 'ctrl-primary', id, site_id, name, last_seen_at FROM wan_interfaces;
DROP TABLE wan_interfaces;
ALTER TABLE wan_interfaces_p12 RENAME TO wan_interfaces;

-- device_uplink_metrics
CREATE TABLE device_uplink_metrics_p12 (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id       TEXT NOT NULL DEFAULT 'ctrl-primary',
  time                TEXT NOT NULL,
  site_id             TEXT NOT NULL,
  device_id           TEXT NOT NULL,
  rx_bits_per_second  REAL,
  tx_bits_per_second  REAL,
  rx_bytes_per_second REAL,
  tx_bytes_per_second REAL,
  collection_run_id   INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (controller_id, time, device_id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE,
  FOREIGN KEY (controller_id, device_id) REFERENCES devices(controller_id, id) ON DELETE CASCADE
);
INSERT INTO device_uplink_metrics_p12 (id, controller_id, time, site_id, device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, collection_run_id)
SELECT id, 'ctrl-primary', time, site_id, device_id, rx_bits_per_second, tx_bits_per_second, rx_bytes_per_second, tx_bytes_per_second, collection_run_id FROM device_uplink_metrics;
DROP TABLE device_uplink_metrics;
ALTER TABLE device_uplink_metrics_p12 RENAME TO device_uplink_metrics;
CREATE INDEX IF NOT EXISTS idx_device_uplink_site_time ON device_uplink_metrics(controller_id, site_id, time DESC);

-- traffic_snapshots
CREATE TABLE traffic_snapshots_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  timestamp         TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  client_id         TEXT NOT NULL,
  rx_bytes          INTEGER,
  tx_bytes          INTEGER,
  rx_delta_bytes    INTEGER,
  tx_delta_bytes    INTEGER,
  counter_reset     INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  UNIQUE (controller_id, timestamp, client_id),
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE,
  FOREIGN KEY (controller_id, client_id) REFERENCES clients(controller_id, id) ON DELETE CASCADE
);
INSERT INTO traffic_snapshots_p12 (id, controller_id, timestamp, site_id, client_id, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
SELECT id, 'ctrl-primary', timestamp, site_id, client_id, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id FROM traffic_snapshots;
DROP TABLE traffic_snapshots;
ALTER TABLE traffic_snapshots_p12 RENAME TO traffic_snapshots;
CREATE INDEX IF NOT EXISTS idx_traffic_snapshots_client_time ON traffic_snapshots(controller_id, client_id, timestamp DESC);

-- application_traffic
CREATE TABLE application_traffic_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  timestamp         TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  client_id         TEXT,
  app_id            INTEGER NOT NULL,
  app_name          TEXT NOT NULL,
  rx_bytes          INTEGER,
  tx_bytes          INTEGER,
  rx_delta_bytes    INTEGER,
  tx_delta_bytes    INTEGER,
  counter_reset     INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO application_traffic_p12 (id, controller_id, timestamp, site_id, client_id, app_id, app_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
SELECT id, 'ctrl-primary', timestamp, site_id, client_id, app_id, app_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id FROM application_traffic;
DROP TABLE application_traffic;
ALTER TABLE application_traffic_p12 RENAME TO application_traffic;
CREATE UNIQUE INDEX IF NOT EXISTS idx_app_traffic_unique
  ON application_traffic(controller_id, timestamp, site_id, COALESCE(client_id, '__SITE__'), app_id);

-- category_traffic
CREATE TABLE category_traffic_p12 (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  timestamp         TEXT NOT NULL,
  site_id           TEXT NOT NULL,
  client_id         TEXT,
  category_id       INTEGER NOT NULL,
  category_name     TEXT NOT NULL,
  rx_bytes          INTEGER,
  tx_bytes          INTEGER,
  rx_delta_bytes    INTEGER,
  tx_delta_bytes    INTEGER,
  counter_reset     INTEGER NOT NULL DEFAULT 0,
  collection_run_id INTEGER REFERENCES collection_runs(id) ON DELETE SET NULL,
  FOREIGN KEY (controller_id, site_id) REFERENCES sites(controller_id, id) ON DELETE CASCADE
);
INSERT INTO category_traffic_p12 (id, controller_id, timestamp, site_id, client_id, category_id, category_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id)
SELECT id, 'ctrl-primary', timestamp, site_id, client_id, category_id, category_name, rx_bytes, tx_bytes, rx_delta_bytes, tx_delta_bytes, counter_reset, collection_run_id FROM category_traffic;
DROP TABLE category_traffic;
ALTER TABLE category_traffic_p12 RENAME TO category_traffic;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cat_traffic_unique
  ON category_traffic(controller_id, timestamp, site_id, COALESCE(client_id, '__SITE__'), category_id);

-- traffic_collection_runs
ALTER TABLE traffic_collection_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_traffic_runs_ctrl ON traffic_collection_runs(controller_id, start_time DESC);

-- device_inventory (Phase 5)
CREATE TABLE device_inventory_p12 (
  controller_id   TEXT NOT NULL DEFAULT 'ctrl-primary',
  device_id       TEXT NOT NULL,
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
  updated_at_utc  TEXT NOT NULL,
  PRIMARY KEY (controller_id, device_id)
);
INSERT INTO device_inventory_p12 (controller_id, device_id, mac, site_id, model, model_name, serial, firmware, role, name, ip_address, is_online, adopt_time_utc, first_seen_utc, last_seen_utc, updated_at_utc)
SELECT 'ctrl-primary', device_id, mac, site_id, model, model_name, serial, firmware, role, name, ip_address, is_online, adopt_time_utc, first_seen_utc, last_seen_utc, updated_at_utc FROM device_inventory;
DROP TABLE device_inventory;
ALTER TABLE device_inventory_p12 RENAME TO device_inventory;
CREATE INDEX IF NOT EXISTS idx_device_inv_site_mac ON device_inventory(controller_id, site_id, mac);

-- device_uplink_map
CREATE TABLE device_uplink_map_p12 (
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  device_id         TEXT NOT NULL,
  upstream_device   TEXT,
  upstream_port     INTEGER,
  uplink_type       TEXT,
  uplink_speed_mbps INTEGER,
  depth             INTEGER,
  updated_at_utc    TEXT NOT NULL,
  PRIMARY KEY (controller_id, device_id),
  FOREIGN KEY (controller_id, device_id) REFERENCES device_inventory(controller_id, device_id) ON DELETE CASCADE
);
INSERT INTO device_uplink_map_p12 (controller_id, device_id, upstream_device, upstream_port, uplink_type, uplink_speed_mbps, depth, updated_at_utc)
SELECT 'ctrl-primary', device_id, upstream_device, upstream_port, uplink_type, uplink_speed_mbps, depth, updated_at_utc FROM device_uplink_map;
DROP TABLE device_uplink_map;
ALTER TABLE device_uplink_map_p12 RENAME TO device_uplink_map;

-- switch_port_state
CREATE TABLE switch_port_state_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  device_id      TEXT NOT NULL,
  port_idx       INTEGER NOT NULL,
  port_name      TEXT,
  is_up          INTEGER,
  speed_mbps     INTEGER,
  poe_enabled    INTEGER,
  poe_state      TEXT,
  poe_power_w    REAL,
  vlan_id        INTEGER,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, device_id, port_idx),
  FOREIGN KEY (controller_id, device_id) REFERENCES device_inventory(controller_id, device_id) ON DELETE CASCADE
);
INSERT INTO switch_port_state_p12 (controller_id, device_id, port_idx, port_name, is_up, speed_mbps, poe_enabled, poe_state, poe_power_w, vlan_id, updated_at_utc)
SELECT 'ctrl-primary', device_id, port_idx, port_name, is_up, speed_mbps, poe_enabled, poe_state, poe_power_w, vlan_id, updated_at_utc FROM switch_port_state;
DROP TABLE switch_port_state;
ALTER TABLE switch_port_state_p12 RENAME TO switch_port_state;

-- lldp_neighbors
CREATE TABLE lldp_neighbors_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  device_id      TEXT NOT NULL,
  local_port     INTEGER NOT NULL DEFAULT -1,
  neighbor_mac   TEXT NOT NULL,
  neighbor_name  TEXT,
  neighbor_model TEXT,
  neighbor_ip    TEXT,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, device_id, local_port, neighbor_mac),
  FOREIGN KEY (controller_id, device_id) REFERENCES device_inventory(controller_id, device_id) ON DELETE CASCADE
);
INSERT INTO lldp_neighbors_p12 (controller_id, device_id, local_port, neighbor_mac, neighbor_name, neighbor_model, neighbor_ip, updated_at_utc)
SELECT 'ctrl-primary', device_id, local_port, neighbor_mac, neighbor_name, neighbor_model, neighbor_ip, updated_at_utc FROM lldp_neighbors;
DROP TABLE lldp_neighbors;
ALTER TABLE lldp_neighbors_p12 RENAME TO lldp_neighbors;

-- network_inventory
CREATE TABLE network_inventory_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  network_id     TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  name           TEXT,
  purpose        TEXT,
  vlan_id        INTEGER,
  subnet_cidr    TEXT,
  gateway_ip     TEXT,
  dhcp_enabled   INTEGER,
  dhcp_start     TEXT,
  dhcp_stop      TEXT,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, network_id)
);
INSERT INTO network_inventory_p12 (controller_id, network_id, site_id, name, purpose, vlan_id, subnet_cidr, gateway_ip, dhcp_enabled, dhcp_start, dhcp_stop, updated_at_utc)
SELECT 'ctrl-primary', network_id, site_id, name, purpose, vlan_id, subnet_cidr, gateway_ip, dhcp_enabled, dhcp_start, dhcp_stop, updated_at_utc FROM network_inventory;
DROP TABLE network_inventory;
ALTER TABLE network_inventory_p12 RENAME TO network_inventory;
CREATE INDEX IF NOT EXISTS idx_net_inv_ctrl_site ON network_inventory(controller_id, site_id);

-- client_association
CREATE TABLE client_association_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  client_id      TEXT NOT NULL,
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
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, client_id)
);
INSERT INTO client_association_p12 (controller_id, client_id, mac, site_id, hostname, ap_mac, switch_mac, switch_port, vlan_id, network_id, is_wired, signal_dbm, tx_rate_mbps, rx_rate_mbps, assoc_time_utc, first_seen_utc, last_seen_utc, updated_at_utc)
SELECT 'ctrl-primary', client_id, mac, site_id, hostname, ap_mac, switch_mac, switch_port, vlan_id, network_id, is_wired, signal_dbm, tx_rate_mbps, rx_rate_mbps, assoc_time_utc, first_seen_utc, last_seen_utc, updated_at_utc FROM client_association;
DROP TABLE client_association;
ALTER TABLE client_association_p12 RENAME TO client_association;
CREATE INDEX IF NOT EXISTS idx_client_assoc_site_vlan ON client_association(controller_id, site_id, vlan_id);
CREATE INDEX IF NOT EXISTS idx_client_assoc_ap_mac ON client_association(controller_id, ap_mac);
CREATE INDEX IF NOT EXISTS idx_client_assoc_mac ON client_association(controller_id, mac);

ALTER TABLE inventory_change_log ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_inv_change_entity ON inventory_change_log(controller_id, entity_type, entity_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_inv_change_ctrl_time ON inventory_change_log(controller_id, observed_at_utc DESC);

ALTER TABLE inventory_sync_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_inv_runs_ctrl ON inventory_sync_runs(controller_id, started_at_utc DESC);

-- traffic_flows (Phase 6)
CREATE TABLE traffic_flows_p12 (
  controller_id   TEXT NOT NULL DEFAULT 'ctrl-primary',
  flow_id         TEXT NOT NULL,
  site_id         TEXT NOT NULL,
  observed_at_utc TEXT NOT NULL,
  action          TEXT,
  direction       TEXT,
  protocol        TEXT,
  service         TEXT,
  risk            TEXT,
  client_mac      TEXT,
  client_ip       TEXT,
  client_name     TEXT,
  dst_ip          TEXT,
  dst_port        INTEGER,
  dst_domain      TEXT,
  dst_region      TEXT,
  dst_zone        TEXT,
  wan_network     TEXT,
  app_id          INTEGER,
  app_name        TEXT,
  category_id     INTEGER,
  category_name   TEXT,
  policy_name     TEXT,
  flow_count      INTEGER,
  duration_ms     INTEGER,
  rx_bytes        INTEGER,
  tx_bytes        INTEGER,
  packets_rx      INTEGER,
  packets_tx      INTEGER,
  PRIMARY KEY (controller_id, flow_id)
);
INSERT INTO traffic_flows_p12 (controller_id, flow_id, site_id, observed_at_utc, action, direction, protocol, service, risk, client_mac, client_ip, client_name, dst_ip, dst_port, dst_domain, dst_region, dst_zone, wan_network, app_id, app_name, category_id, category_name, policy_name, flow_count, duration_ms, rx_bytes, tx_bytes, packets_rx, packets_tx)
SELECT 'ctrl-primary', flow_id, site_id, observed_at_utc, action, direction, protocol, service, risk, client_mac, client_ip, client_name, dst_ip, dst_port, dst_domain, dst_region, dst_zone, wan_network, app_id, app_name, category_id, category_name, policy_name, flow_count, duration_ms, rx_bytes, tx_bytes, packets_rx, packets_tx FROM traffic_flows;
DROP TABLE traffic_flows;
ALTER TABLE traffic_flows_p12 RENAME TO traffic_flows;
CREATE INDEX IF NOT EXISTS idx_traffic_flows_time ON traffic_flows(controller_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_site_time ON traffic_flows(controller_id, site_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_client ON traffic_flows(controller_id, client_mac, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_app ON traffic_flows(controller_id, app_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_action ON traffic_flows(controller_id, action, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_domain ON traffic_flows(controller_id, dst_domain);
CREATE INDEX IF NOT EXISTS idx_traffic_flows_cat_app_time ON traffic_flows(controller_id, category_id, app_id, observed_at_utc DESC);

ALTER TABLE traffic_flow_stats_snapshots ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_flow_stats_ctrl_site_time ON traffic_flow_stats_snapshots(controller_id, site_id, observed_at_utc DESC);

CREATE TABLE subsystem_health_samples_p12 (
  controller_id    TEXT NOT NULL DEFAULT 'ctrl-primary',
  time             TEXT NOT NULL,
  site_id          TEXT NOT NULL,
  subsystem        TEXT NOT NULL,
  status           TEXT,
  rx_bytes_per_sec REAL,
  tx_bytes_per_sec REAL,
  num_user         INTEGER,
  num_guest        INTEGER,
  num_iot          INTEGER,
  PRIMARY KEY (controller_id, time, site_id, subsystem)
);
INSERT INTO subsystem_health_samples_p12 (controller_id, time, site_id, subsystem, status, rx_bytes_per_sec, tx_bytes_per_sec, num_user, num_guest, num_iot)
SELECT 'ctrl-primary', time, site_id, subsystem, status, rx_bytes_per_sec, tx_bytes_per_sec, num_user, num_guest, num_iot FROM subsystem_health_samples;
DROP TABLE subsystem_health_samples;
ALTER TABLE subsystem_health_samples_p12 RENAME TO subsystem_health_samples;

CREATE TABLE system_log_events_p12 (
  controller_id   TEXT NOT NULL DEFAULT 'ctrl-primary',
  event_id        TEXT NOT NULL,
  site_id         TEXT NOT NULL,
  occurred_at_utc TEXT NOT NULL,
  category        TEXT,
  subcategory     TEXT,
  event_type      TEXT,
  severity        TEXT,
  title           TEXT,
  message         TEXT,
  parameters_json TEXT,
  PRIMARY KEY (controller_id, event_id)
);
INSERT INTO system_log_events_p12 (controller_id, event_id, site_id, occurred_at_utc, category, subcategory, event_type, severity, title, message, parameters_json)
SELECT 'ctrl-primary', event_id, site_id, occurred_at_utc, category, subcategory, event_type, severity, title, message, parameters_json FROM system_log_events;
DROP TABLE system_log_events;
ALTER TABLE system_log_events_p12 RENAME TO system_log_events;
CREATE INDEX IF NOT EXISTS idx_syslog_time ON system_log_events(controller_id, occurred_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_syslog_cat ON system_log_events(controller_id, category, occurred_at_utc DESC);

CREATE TABLE alert_rules_p12 (
  controller_id   TEXT NOT NULL DEFAULT 'ctrl-primary',
  rule_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  metric_type     TEXT NOT NULL,
  threshold_value REAL NOT NULL,
  window_minutes  INTEGER NOT NULL DEFAULT 5,
  severity        TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  enabled         INTEGER NOT NULL DEFAULT 1,
  updated_at_utc  TEXT NOT NULL,
  PRIMARY KEY (controller_id, rule_id)
);
INSERT INTO alert_rules_p12 (controller_id, rule_id, name, metric_type, threshold_value, window_minutes, severity, enabled, updated_at_utc)
SELECT 'ctrl-primary', rule_id, name, metric_type, threshold_value, window_minutes, severity, enabled, updated_at_utc FROM alert_rules;
DROP TABLE alert_rules;
ALTER TABLE alert_rules_p12 RENAME TO alert_rules;

CREATE TABLE alert_events_p12 (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  rule_id        TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  severity       TEXT NOT NULL,
  title          TEXT NOT NULL,
  target         TEXT,
  detail_json    TEXT,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
  owner          TEXT,
  first_seen_utc TEXT NOT NULL,
  last_seen_utc  TEXT NOT NULL,
  FOREIGN KEY (controller_id, rule_id) REFERENCES alert_rules(controller_id, rule_id) ON DELETE CASCADE
);
INSERT INTO alert_events_p12 (id, controller_id, rule_id, site_id, severity, title, target, detail_json, status, owner, first_seen_utc, last_seen_utc)
SELECT id, 'ctrl-primary', rule_id, site_id, severity, title, target, detail_json, status, owner, first_seen_utc, last_seen_utc FROM alert_events;
DROP TABLE alert_events;
ALTER TABLE alert_events_p12 RENAME TO alert_events;
CREATE INDEX IF NOT EXISTS idx_alert_events_status ON alert_events(controller_id, status, last_seen_utc DESC);

ALTER TABLE flow_sync_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_flow_runs_ctrl ON flow_sync_runs(controller_id, started_at_utc DESC);

-- packet capture tables (Phase 7)
CREATE TABLE packet_capture_sources_p12 (
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  source_id         TEXT NOT NULL,
  name              TEXT NOT NULL,
  source_type       TEXT NOT NULL,
  host              TEXT,
  status            TEXT NOT NULL,
  capabilities_json TEXT,
  reason            TEXT,
  last_probed_utc   TEXT NOT NULL,
  PRIMARY KEY (controller_id, source_id)
);
INSERT INTO packet_capture_sources_p12 (controller_id, source_id, name, source_type, host, status, capabilities_json, reason, last_probed_utc)
SELECT 'ctrl-primary', source_id, name, source_type, host, status, capabilities_json, reason, last_probed_utc FROM packet_capture_sources;
DROP TABLE packet_capture_sources;
ALTER TABLE packet_capture_sources_p12 RENAME TO packet_capture_sources;

ALTER TABLE packet_capture_sessions ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_capture_sessions_ctrl ON packet_capture_sessions(controller_id, site_id, started_at_utc DESC);
ALTER TABLE packet_capture_files ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE packet_capture_stats ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE packet_metadata ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_packet_meta_ctrl_session ON packet_metadata(controller_id, session_id, frame_no ASC);
ALTER TABLE packet_processing_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
ALTER TABLE packet_audit_events ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_packet_audit_ctrl ON packet_audit_events(controller_id, created_at_utc DESC);

-- firewall_policies & security_sync_runs (Phase 8)
CREATE TABLE firewall_policies_p12 (
  controller_id         TEXT NOT NULL DEFAULT 'ctrl-primary',
  policy_id             TEXT NOT NULL,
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
  updated_at_utc        TEXT NOT NULL,
  PRIMARY KEY (controller_id, policy_id)
);
INSERT INTO firewall_policies_p12 (controller_id, policy_id, site_id, name, action, enabled, predefined, rule_index, ip_version, protocol, connection_state_type, logging, src_zone_id, src_target, dst_zone_id, dst_target, schedule_mode, raw_json, updated_at_utc)
SELECT 'ctrl-primary', policy_id, site_id, name, action, enabled, predefined, rule_index, ip_version, protocol, connection_state_type, logging, src_zone_id, src_target, dst_zone_id, dst_target, schedule_mode, raw_json, updated_at_utc FROM firewall_policies;
DROP TABLE firewall_policies;
ALTER TABLE firewall_policies_p12 RENAME TO firewall_policies;
CREATE INDEX IF NOT EXISTS idx_firewall_policies_order ON firewall_policies(controller_id, site_id, predefined ASC, rule_index ASC);

ALTER TABLE security_sync_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_sec_runs_ctrl ON security_sync_runs(controller_id, started_at_utc DESC);

-- custom_application_rules (Phase 8/11)
CREATE TABLE custom_application_rules_p12 (
  rule_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id   TEXT NOT NULL DEFAULT 'ctrl-primary',
  domain_pattern  TEXT NOT NULL,
  app_id          INTEGER NOT NULL,
  app_name        TEXT NOT NULL,
  category_id     INTEGER NOT NULL,
  category_name   TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at_utc  TEXT NOT NULL,
  UNIQUE (controller_id, domain_pattern)
);
INSERT INTO custom_application_rules_p12 (rule_id, controller_id, domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc)
SELECT rule_id, 'ctrl-primary', domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc FROM custom_application_rules;
DROP TABLE custom_application_rules;
ALTER TABLE custom_application_rules_p12 RENAME TO custom_application_rules;
CREATE INDEX IF NOT EXISTS idx_custom_rules_ctrl ON custom_application_rules(controller_id, enabled);

-- hourly rollups (Phase 10.1)
CREATE TABLE traffic_flow_rollups_hourly_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  hour_utc       TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  client_mac     TEXT NOT NULL DEFAULT '',
  category_key   INTEGER NOT NULL DEFAULT -1,
  app_key        INTEGER NOT NULL DEFAULT -1,
  vlan_id        INTEGER NOT NULL DEFAULT -1,
  app_name       TEXT,
  category_name  TEXT,
  network_name   TEXT,
  rx_bytes       INTEGER NOT NULL DEFAULT 0,
  tx_bytes       INTEGER NOT NULL DEFAULT 0,
  flow_count     INTEGER NOT NULL DEFAULT 0,
  blocked_flows  INTEGER NOT NULL DEFAULT 0,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, hour_utc, site_id, client_mac, category_key, app_key, vlan_id)
);
INSERT INTO traffic_flow_rollups_hourly_p12 (controller_id, hour_utc, site_id, client_mac, category_key, app_key, vlan_id, app_name, category_name, network_name, rx_bytes, tx_bytes, flow_count, blocked_flows, updated_at_utc)
SELECT 'ctrl-primary', hour_utc, site_id, client_mac, category_key, app_key, vlan_id, app_name, category_name, network_name, rx_bytes, tx_bytes, flow_count, blocked_flows, updated_at_utc FROM traffic_flow_rollups_hourly;
DROP TABLE traffic_flow_rollups_hourly;
ALTER TABLE traffic_flow_rollups_hourly_p12 RENAME TO traffic_flow_rollups_hourly;
CREATE INDEX IF NOT EXISTS idx_flow_rollups_hourly_time ON traffic_flow_rollups_hourly(controller_id, hour_utc DESC);
CREATE INDEX IF NOT EXISTS idx_flow_rollups_hourly_site_time ON traffic_flow_rollups_hourly(controller_id, site_id, hour_utc DESC);

CREATE TABLE client_traffic_hourly_p12 (
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  hour_utc       TEXT NOT NULL,
  site_id        TEXT NOT NULL,
  client_mac     TEXT NOT NULL,
  client_name    TEXT,
  client_ip      TEXT,
  vlan_id        INTEGER,
  network_name   TEXT,
  rx_bytes       INTEGER NOT NULL DEFAULT 0,
  tx_bytes       INTEGER NOT NULL DEFAULT 0,
  flow_count     INTEGER NOT NULL DEFAULT 0,
  blocked_flows  INTEGER NOT NULL DEFAULT 0,
  top_app_name   TEXT,
  updated_at_utc TEXT NOT NULL,
  PRIMARY KEY (controller_id, hour_utc, site_id, client_mac)
);
INSERT INTO client_traffic_hourly_p12 (controller_id, hour_utc, site_id, client_mac, client_name, client_ip, vlan_id, network_name, rx_bytes, tx_bytes, flow_count, blocked_flows, top_app_name, updated_at_utc)
SELECT 'ctrl-primary', hour_utc, site_id, client_mac, client_name, client_ip, vlan_id, network_name, rx_bytes, tx_bytes, flow_count, blocked_flows, top_app_name, updated_at_utc FROM client_traffic_hourly;
DROP TABLE client_traffic_hourly;
ALTER TABLE client_traffic_hourly_p12 RENAME TO client_traffic_hourly;
CREATE INDEX IF NOT EXISTS idx_client_hourly_time ON client_traffic_hourly(controller_id, hour_utc DESC);
CREATE INDEX IF NOT EXISTS idx_client_hourly_mac_time ON client_traffic_hourly(controller_id, client_mac, hour_utc DESC);

-- Phase 11 domain visibility tables
CREATE TABLE client_ip_history_p12 (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  controller_id  TEXT NOT NULL DEFAULT 'ctrl-primary',
  client_id      TEXT NOT NULL,
  mac            TEXT,
  ip_address     TEXT NOT NULL,
  site_id        TEXT NOT NULL DEFAULT 'default',
  vlan_id        INTEGER,
  network_name   TEXT,
  source         TEXT NOT NULL,
  first_seen_utc TEXT NOT NULL,
  last_seen_utc  TEXT NOT NULL,
  UNIQUE (controller_id, ip_address, client_id, site_id, first_seen_utc)
);
INSERT INTO client_ip_history_p12 (id, controller_id, client_id, mac, ip_address, site_id, vlan_id, network_name, source, first_seen_utc, last_seen_utc)
SELECT id, 'ctrl-primary', client_id, mac, ip_address, site_id, vlan_id, network_name, source, first_seen_utc, last_seen_utc FROM client_ip_history;
DROP TABLE client_ip_history;
ALTER TABLE client_ip_history_p12 RENAME TO client_ip_history;
CREATE INDEX IF NOT EXISTS idx_client_ip_hist_lookup ON client_ip_history(controller_id, ip_address, site_id, first_seen_utc, last_seen_utc DESC);
CREATE INDEX IF NOT EXISTS idx_client_ip_hist_client ON client_ip_history(controller_id, client_id, last_seen_utc DESC);

CREATE TABLE domain_observations_p12 (
  controller_id          TEXT NOT NULL DEFAULT 'ctrl-primary',
  observation_id         TEXT NOT NULL,
  normalized_domain      TEXT NOT NULL,
  raw_domain             TEXT,
  evidence_type          TEXT NOT NULL,
  evidence_source        TEXT NOT NULL,
  observed_at_utc        TEXT NOT NULL,
  client_id              TEXT,
  client_mac             TEXT,
  src_ip                 TEXT,
  dst_ip                 TEXT,
  dst_port               INTEGER,
  protocol               TEXT,
  site_id                TEXT NOT NULL DEFAULT 'default',
  vlan_id                INTEGER,
  network_name           TEXT,
  dns_qtype              TEXT,
  dns_rcode              INTEGER,
  dns_answers_json       TEXT,
  dns_ttl_sec            INTEGER,
  tls_version            TEXT,
  flow_id                TEXT,
  confidence             TEXT NOT NULL,
  is_ambiguous           INTEGER NOT NULL DEFAULT 0,
  ambiguity_domains_json TEXT,
  rx_bytes               INTEGER DEFAULT 0,
  tx_bytes               INTEGER DEFAULT 0,
  decoder_version        TEXT,
  created_at_utc         TEXT NOT NULL,
  PRIMARY KEY (controller_id, observation_id)
);
INSERT INTO domain_observations_p12 (controller_id, observation_id, normalized_domain, raw_domain, evidence_type, evidence_source, observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol, site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json, dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json, rx_bytes, tx_bytes, decoder_version, created_at_utc)
SELECT 'ctrl-primary', observation_id, normalized_domain, raw_domain, evidence_type, evidence_source, observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol, site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json, dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json, rx_bytes, tx_bytes, decoder_version, created_at_utc FROM domain_observations;
DROP TABLE domain_observations;
ALTER TABLE domain_observations_p12 RENAME TO domain_observations;
CREATE INDEX IF NOT EXISTS idx_dom_obs_domain_time ON domain_observations(controller_id, normalized_domain, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_client_time ON domain_observations(controller_id, client_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_mac_time ON domain_observations(controller_id, client_mac, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_dstip_time ON domain_observations(controller_id, dst_ip, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_evidence_time ON domain_observations(controller_id, evidence_type, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_flow ON domain_observations(controller_id, flow_id);
CREATE INDEX IF NOT EXISTS idx_dom_obs_site_vlan_time ON domain_observations(controller_id, site_id, vlan_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_time ON domain_observations(controller_id, observed_at_utc DESC);

CREATE TABLE domain_aggregates_p12 (
  controller_id         TEXT NOT NULL DEFAULT 'ctrl-primary',
  domain                TEXT NOT NULL,
  site_id               TEXT NOT NULL DEFAULT 'default',
  first_seen_utc        TEXT NOT NULL,
  last_seen_utc         TEXT NOT NULL,
  observation_count     INTEGER NOT NULL DEFAULT 0,
  confirmed_flow_count  INTEGER NOT NULL DEFAULT 0,
  dns_only_count        INTEGER NOT NULL DEFAULT 0,
  distinct_client_count INTEGER NOT NULL DEFAULT 0,
  correlated_rx_bytes   INTEGER NOT NULL DEFAULT 0,
  correlated_tx_bytes   INTEGER NOT NULL DEFAULT 0,
  app_id                INTEGER,
  app_name              TEXT,
  category_id           INTEGER,
  category_name         TEXT,
  strongest_evidence    TEXT NOT NULL,
  confidence            TEXT NOT NULL,
  is_ambiguous          INTEGER NOT NULL DEFAULT 0,
  rule_id               INTEGER,
  updated_at_utc        TEXT NOT NULL,
  PRIMARY KEY (controller_id, domain, site_id)
);
INSERT INTO domain_aggregates_p12 (controller_id, domain, site_id, first_seen_utc, last_seen_utc, observation_count, confirmed_flow_count, dns_only_count, distinct_client_count, correlated_rx_bytes, correlated_tx_bytes, app_id, app_name, category_id, category_name, strongest_evidence, confidence, is_ambiguous, rule_id, updated_at_utc)
SELECT 'ctrl-primary', domain, site_id, first_seen_utc, last_seen_utc, observation_count, confirmed_flow_count, dns_only_count, distinct_client_count, correlated_rx_bytes, correlated_tx_bytes, app_id, app_name, category_id, category_name, strongest_evidence, confidence, is_ambiguous, rule_id, updated_at_utc FROM domain_aggregates;
DROP TABLE domain_aggregates;
ALTER TABLE domain_aggregates_p12 RENAME TO domain_aggregates;
CREATE INDEX IF NOT EXISTS idx_dom_agg_bytes ON domain_aggregates(controller_id, site_id, (correlated_rx_bytes + correlated_tx_bytes) DESC);
CREATE INDEX IF NOT EXISTS idx_dom_agg_last_seen ON domain_aggregates(controller_id, site_id, last_seen_utc DESC);

CREATE TABLE unknown_flow_classifications_p12 (
  controller_id     TEXT NOT NULL DEFAULT 'ctrl-primary',
  flow_id           TEXT NOT NULL,
  observed_at_utc   TEXT NOT NULL,
  site_id           TEXT NOT NULL DEFAULT 'default',
  client_id         TEXT,
  client_mac        TEXT,
  client_ip         TEXT,
  client_name       TEXT,
  vlan_id           INTEGER,
  network_name      TEXT,
  reason_code       TEXT NOT NULL,
  dst_ip            TEXT,
  dst_port          INTEGER,
  protocol          TEXT,
  app_id            INTEGER,
  app_name          TEXT,
  normalized_domain TEXT,
  evidence_type     TEXT NOT NULL,
  confidence        TEXT NOT NULL,
  rx_bytes          INTEGER NOT NULL DEFAULT 0,
  tx_bytes          INTEGER NOT NULL DEFAULT 0,
  updated_at_utc    TEXT NOT NULL,
  PRIMARY KEY (controller_id, flow_id)
);
INSERT INTO unknown_flow_classifications_p12 (controller_id, flow_id, observed_at_utc, site_id, client_id, client_mac, client_ip, client_name, vlan_id, network_name, reason_code, dst_ip, dst_port, protocol, app_id, app_name, normalized_domain, evidence_type, confidence, rx_bytes, tx_bytes, updated_at_utc)
SELECT 'ctrl-primary', flow_id, observed_at_utc, site_id, client_id, client_mac, client_ip, client_name, vlan_id, network_name, reason_code, dst_ip, dst_port, protocol, app_id, app_name, normalized_domain, evidence_type, confidence, rx_bytes, tx_bytes, updated_at_utc FROM unknown_flow_classifications;
DROP TABLE unknown_flow_classifications;
ALTER TABLE unknown_flow_classifications_p12 RENAME TO unknown_flow_classifications;
CREATE INDEX IF NOT EXISTS idx_unknown_flows_reason_time ON unknown_flow_classifications(controller_id, reason_code, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_site_time ON unknown_flow_classifications(controller_id, site_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_client_time ON unknown_flow_classifications(controller_id, client_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_time ON unknown_flow_classifications(controller_id, observed_at_utc DESC);

ALTER TABLE dns_ingestion_runs ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_dns_runs_ctrl ON dns_ingestion_runs(controller_id, started_at_utc DESC);
ALTER TABLE rule_audit_log ADD COLUMN controller_id TEXT NOT NULL DEFAULT 'ctrl-primary';
CREATE INDEX IF NOT EXISTS idx_rule_audit_ctrl ON rule_audit_log(controller_id, created_at_utc DESC);

COMMIT;

PRAGMA foreign_keys = ON;
