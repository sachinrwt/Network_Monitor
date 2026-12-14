-- Phase 11: Unknown Application Analysis & Website Visibility (SQLite)

CREATE TABLE IF NOT EXISTS client_ip_history (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id      TEXT NOT NULL,
  mac            TEXT,
  ip_address     TEXT NOT NULL,
  site_id        TEXT NOT NULL DEFAULT 'default',
  vlan_id        INTEGER,
  network_name   TEXT,
  source         TEXT NOT NULL, -- unifi_flow | client_association | inventory
  first_seen_utc TEXT NOT NULL,
  last_seen_utc  TEXT NOT NULL,
  UNIQUE (ip_address, client_id, site_id, first_seen_utc)
);
CREATE INDEX IF NOT EXISTS idx_client_ip_hist_lookup
  ON client_ip_history(ip_address, site_id, first_seen_utc, last_seen_utc DESC);
CREATE INDEX IF NOT EXISTS idx_client_ip_hist_client
  ON client_ip_history(client_id, last_seen_utc DESC);

CREATE TABLE IF NOT EXISTS domain_observations (
  observation_id         TEXT PRIMARY KEY,
  normalized_domain      TEXT NOT NULL,
  raw_domain             TEXT,
  evidence_type          TEXT NOT NULL, -- DNS_OBSERVED | FLOW_CONFIRMED | TLS_SNI_OBSERVED | HTTP_HOST_OBSERVED | IP_ONLY | ENCRYPTED_OR_UNOBSERVED | AMBIGUOUS
  evidence_source        TEXT NOT NULL, -- unifi_flow_domain | unifi_dns_flow | dns_resolver_adapter | pcap_dns | pcap_tls_sni | pcap_http_host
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
  confidence             TEXT NOT NULL, -- HIGH | MEDIUM | LOW | UNKNOWN
  is_ambiguous           INTEGER NOT NULL DEFAULT 0,
  ambiguity_domains_json TEXT,
  rx_bytes               INTEGER DEFAULT 0,
  tx_bytes               INTEGER DEFAULT 0,
  decoder_version        TEXT,
  created_at_utc         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dom_obs_domain_time
  ON domain_observations(normalized_domain, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_client_time
  ON domain_observations(client_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_mac_time
  ON domain_observations(client_mac, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_dstip_time
  ON domain_observations(dst_ip, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_evidence_time
  ON domain_observations(evidence_type, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_flow
  ON domain_observations(flow_id);
CREATE INDEX IF NOT EXISTS idx_dom_obs_site_vlan_time
  ON domain_observations(site_id, vlan_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_dom_obs_time
  ON domain_observations(observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS domain_aggregates (
  domain                 TEXT NOT NULL,
  site_id                TEXT NOT NULL DEFAULT 'default',
  first_seen_utc         TEXT NOT NULL,
  last_seen_utc          TEXT NOT NULL,
  observation_count      INTEGER NOT NULL DEFAULT 0,
  confirmed_flow_count   INTEGER NOT NULL DEFAULT 0,
  dns_only_count         INTEGER NOT NULL DEFAULT 0,
  distinct_client_count  INTEGER NOT NULL DEFAULT 0,
  correlated_rx_bytes    INTEGER NOT NULL DEFAULT 0,
  correlated_tx_bytes    INTEGER NOT NULL DEFAULT 0,
  app_id                 INTEGER,
  app_name               TEXT,
  category_id            INTEGER,
  category_name          TEXT,
  strongest_evidence     TEXT NOT NULL,
  confidence             TEXT NOT NULL,
  is_ambiguous           INTEGER NOT NULL DEFAULT 0,
  rule_id                INTEGER,
  updated_at_utc         TEXT NOT NULL,
  PRIMARY KEY (domain, site_id)
);
CREATE INDEX IF NOT EXISTS idx_dom_agg_bytes
  ON domain_aggregates(site_id, (correlated_rx_bytes + correlated_tx_bytes) DESC);
CREATE INDEX IF NOT EXISTS idx_dom_agg_last_seen
  ON domain_aggregates(site_id, last_seen_utc DESC);

CREATE TABLE IF NOT EXISTS unknown_flow_classifications (
  flow_id             TEXT PRIMARY KEY,
  observed_at_utc     TEXT NOT NULL,
  site_id             TEXT NOT NULL DEFAULT 'default',
  client_id           TEXT,
  client_mac          TEXT,
  client_ip           TEXT,
  client_name         TEXT,
  vlan_id             INTEGER,
  network_name        TEXT,
  reason_code         TEXT NOT NULL, -- UNKNOWN_APPLICATION_DOMAIN_KNOWN | UNKNOWN_DOMAIN_FLOW_ONLY | UNKNOWN_DPI_SIGNATURE | ENCRYPTED_OR_UNOBSERVED | AMBIGUOUS_DOMAIN_MATCH | INSUFFICIENT_CLIENT_ATTRIBUTION
  dst_ip              TEXT,
  dst_port            INTEGER,
  protocol            TEXT,
  app_id              INTEGER,
  app_name            TEXT,
  normalized_domain   TEXT,
  evidence_type       TEXT NOT NULL,
  confidence          TEXT NOT NULL,
  rx_bytes            INTEGER NOT NULL DEFAULT 0,
  tx_bytes            INTEGER NOT NULL DEFAULT 0,
  updated_at_utc      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_reason_time
  ON unknown_flow_classifications(reason_code, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_site_time
  ON unknown_flow_classifications(site_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_client_time
  ON unknown_flow_classifications(client_id, observed_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_unknown_flows_time
  ON unknown_flow_classifications(observed_at_utc DESC);

CREATE TABLE IF NOT EXISTS dns_ingestion_runs (
  run_id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source_name         TEXT NOT NULL,
  started_at_utc      TEXT NOT NULL,
  finished_at_utc     TEXT,
  status              TEXT NOT NULL, -- ok | partial | failed | not_configured
  events_received     INTEGER NOT NULL DEFAULT 0,
  events_deduplicated INTEGER NOT NULL DEFAULT 0,
  events_rejected     INTEGER NOT NULL DEFAULT 0,
  error_message       TEXT
);
CREATE INDEX IF NOT EXISTS idx_dns_runs_time
  ON dns_ingestion_runs(started_at_utc DESC);

CREATE TABLE IF NOT EXISTS rule_audit_log (
  audit_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  actor           TEXT NOT NULL,
  action          TEXT NOT NULL, -- rule_promoted | rule_updated | rule_deleted | rule_rejected
  domain_pattern  TEXT NOT NULL,
  before_json     TEXT,
  after_json      TEXT,
  reason          TEXT,
  created_at_utc  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rule_audit_time
  ON rule_audit_log(created_at_utc DESC);

CREATE TRIGGER IF NOT EXISTS trg_rule_audit_no_update
BEFORE UPDATE ON rule_audit_log
BEGIN
  SELECT RAISE(ABORT, 'rule_audit_log is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_rule_audit_no_delete
BEFORE DELETE ON rule_audit_log
BEGIN
  SELECT RAISE(ABORT, 'rule_audit_log is append-only');
END;
