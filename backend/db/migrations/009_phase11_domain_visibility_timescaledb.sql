-- Phase 11: Unknown Application Analysis & Website Visibility (TimescaleDB / PostgreSQL mirror)

CREATE TABLE IF NOT EXISTS client_ip_history (
  id             BIGSERIAL PRIMARY KEY,
  client_id      TEXT NOT NULL,
  mac            TEXT,
  ip_address     TEXT NOT NULL,
  site_id        TEXT NOT NULL DEFAULT 'default',
  vlan_id        INTEGER,
  network_name   TEXT,
  source         TEXT NOT NULL,
  first_seen_utc TIMESTAMPTZ NOT NULL,
  last_seen_utc  TIMESTAMPTZ NOT NULL,
  UNIQUE (ip_address, client_id, site_id, first_seen_utc)
);
CREATE INDEX IF NOT EXISTS idx_client_ip_hist_lookup
  ON client_ip_history (ip_address, site_id, first_seen_utc, last_seen_utc DESC);

CREATE TABLE IF NOT EXISTS domain_observations (
  observation_id         TEXT PRIMARY KEY,
  normalized_domain      TEXT NOT NULL,
  raw_domain             TEXT,
  evidence_type          TEXT NOT NULL,
  evidence_source        TEXT NOT NULL,
  observed_at_utc        TIMESTAMPTZ NOT NULL,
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
  dns_answers_json       JSONB,
  dns_ttl_sec            INTEGER,
  tls_version            TEXT,
  flow_id                TEXT,
  confidence             TEXT NOT NULL,
  is_ambiguous           BOOLEAN NOT NULL DEFAULT FALSE,
  ambiguity_domains_json JSONB,
  rx_bytes               BIGINT DEFAULT 0,
  tx_bytes               BIGINT DEFAULT 0,
  decoder_version        TEXT,
  created_at_utc         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dom_obs_domain_time
  ON domain_observations (normalized_domain, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_client_time
  ON domain_observations (client_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_dstip_time
  ON domain_observations (dst_ip, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS domain_aggregates (
  domain                 TEXT NOT NULL,
  site_id                TEXT NOT NULL DEFAULT 'default',
  first_seen_utc         TIMESTAMPTZ NOT NULL,
  last_seen_utc          TIMESTAMPTZ NOT NULL,
  observation_count      INTEGER NOT NULL DEFAULT 0,
  confirmed_flow_count   INTEGER NOT NULL DEFAULT 0,
  dns_only_count         INTEGER NOT NULL DEFAULT 0,
  distinct_client_count  INTEGER NOT NULL DEFAULT 0,
  correlated_rx_bytes    BIGINT NOT NULL DEFAULT 0,
  correlated_tx_bytes    BIGINT NOT NULL DEFAULT 0,
  app_id                 INTEGER,
  app_name               TEXT,
  category_id            INTEGER,
  category_name          TEXT,
  strongest_evidence     TEXT NOT NULL,
  confidence             TEXT NOT NULL,
  is_ambiguous           BOOLEAN NOT NULL DEFAULT FALSE,
  rule_id                INTEGER,
  updated_at_utc         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (domain, site_id)
);

CREATE TABLE IF NOT EXISTS unknown_flow_classifications (
  flow_id             TEXT PRIMARY KEY,
  observed_at_utc     TIMESTAMPTZ NOT NULL,
  site_id             TEXT NOT NULL DEFAULT 'default',
  client_id           TEXT,
  client_mac          TEXT,
  client_ip           TEXT,
  client_name         TEXT,
  vlan_id             INTEGER,
  network_name        TEXT,
  reason_code         TEXT NOT NULL,
  dst_ip              TEXT,
  dst_port            INTEGER,
  protocol            TEXT,
  app_id              INTEGER,
  app_name            TEXT,
  normalized_domain   TEXT,
  evidence_type       TEXT NOT NULL,
  confidence          TEXT NOT NULL,
  rx_bytes            BIGINT NOT NULL DEFAULT 0,
  tx_bytes            BIGINT NOT NULL DEFAULT 0,
  updated_at_utc      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_reason_time
  ON unknown_flow_classifications (reason_code, observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS dns_ingestion_runs (
  run_id              BIGSERIAL PRIMARY KEY,
  source_name         TEXT NOT NULL,
  started_at_utc      TIMESTAMPTZ NOT NULL,
  finished_at_utc     TIMESTAMPTZ,
  status              TEXT NOT NULL,
  events_received     INTEGER NOT NULL DEFAULT 0,
  events_deduplicated INTEGER NOT NULL DEFAULT 0,
  events_rejected     INTEGER NOT NULL DEFAULT 0,
  error_message       TEXT
);

CREATE TABLE IF NOT EXISTS rule_audit_log (
  audit_id        BIGSERIAL PRIMARY KEY,
  actor           TEXT NOT NULL,
  action          TEXT NOT NULL,
  domain_pattern  TEXT NOT NULL,
  before_json     JSONB,
  after_json      JSONB,
  reason          TEXT,
  created_at_utc  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
