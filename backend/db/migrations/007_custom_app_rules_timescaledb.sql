-- Custom Domain-to-Application Promotion Rules (TimescaleDB / PostgreSQL)

CREATE INDEX IF NOT EXISTS idx_traffic_flows_domain
  ON traffic_flows(dst_domain);

CREATE TABLE IF NOT EXISTS custom_application_rules (
  rule_id         BIGSERIAL PRIMARY KEY,
  domain_pattern  TEXT NOT NULL UNIQUE,
  app_id          INTEGER NOT NULL,
  app_name        TEXT NOT NULL,
  category_id     INTEGER NOT NULL,
  category_name   TEXT NOT NULL,
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at_utc  TIMESTAMPTZ NOT NULL
);
