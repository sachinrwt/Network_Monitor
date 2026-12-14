-- Custom Domain-to-Application Promotion Rules (SQLite)

CREATE INDEX IF NOT EXISTS idx_traffic_flows_domain
  ON traffic_flows(dst_domain);

CREATE TABLE IF NOT EXISTS custom_application_rules (
  rule_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  domain_pattern  TEXT NOT NULL UNIQUE,
  app_id          INTEGER NOT NULL,
  app_name        TEXT NOT NULL,
  category_id     INTEGER NOT NULL,
  category_name   TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 1,
  created_at_utc  TEXT NOT NULL
);
