-- Phase 5 Production Proposal: PostgreSQL + TimescaleDB Mirror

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
  is_online       BOOLEAN,
  adopt_time_utc  TIMESTAMPTZ,
  first_seen_utc  TIMESTAMPTZ NOT NULL,
  last_seen_utc   TIMESTAMPTZ NOT NULL,
  updated_at_utc  TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS device_uplink_map (
  device_id         TEXT PRIMARY KEY REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  upstream_device   TEXT,
  upstream_port     INTEGER,
  uplink_type       TEXT,
  uplink_speed_mbps INTEGER,
  depth             INTEGER,
  updated_at_utc    TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS switch_port_state (
  device_id      TEXT NOT NULL REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  port_idx       INTEGER NOT NULL,
  port_name      TEXT,
  is_up          BOOLEAN,
  speed_mbps     INTEGER,
  poe_enabled    BOOLEAN,
  poe_state      TEXT,
  poe_power_w    DOUBLE PRECISION,
  vlan_id        INTEGER,
  updated_at_utc TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (device_id, port_idx)
);

CREATE TABLE IF NOT EXISTS lldp_neighbors (
  device_id      TEXT NOT NULL REFERENCES device_inventory(device_id) ON DELETE CASCADE,
  local_port     INTEGER NOT NULL DEFAULT -1,
  neighbor_mac   TEXT NOT NULL,
  neighbor_name  TEXT,
  neighbor_model TEXT,
  neighbor_ip    TEXT,
  updated_at_utc TIMESTAMPTZ NOT NULL,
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
  dhcp_enabled   BOOLEAN,
  dhcp_start     TEXT,
  dhcp_stop      TEXT,
  updated_at_utc TIMESTAMPTZ NOT NULL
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
  is_wired       BOOLEAN,
  signal_dbm     INTEGER,
  tx_rate_mbps   INTEGER,
  rx_rate_mbps   INTEGER,
  assoc_time_utc TIMESTAMPTZ,
  first_seen_utc TIMESTAMPTZ NOT NULL,
  last_seen_utc  TIMESTAMPTZ NOT NULL,
  updated_at_utc TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_change_log (
  id              BIGSERIAL PRIMARY KEY,
  entity_type     TEXT NOT NULL,
  entity_id       TEXT NOT NULL,
  change_type     TEXT NOT NULL,
  field           TEXT,
  old_value       TEXT,
  new_value       TEXT,
  observed_at_utc TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS inventory_sync_runs (
  run_id            BIGSERIAL PRIMARY KEY,
  started_at_utc    TIMESTAMPTZ NOT NULL,
  finished_at_utc   TIMESTAMPTZ,
  status            TEXT NOT NULL,
  devices_upserted  INTEGER DEFAULT 0,
  clients_upserted  INTEGER DEFAULT 0,
  networks_upserted INTEGER DEFAULT 0,
  ports_upserted    INTEGER DEFAULT 0,
  errors            TEXT
);
