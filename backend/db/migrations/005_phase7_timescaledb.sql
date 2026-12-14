-- Phase 7: Packet Capture, Processing Metadata & Audit Storage (TimescaleDB / PostgreSQL)

CREATE TABLE IF NOT EXISTS packet_capture_sources (
  source_id         TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  source_type       TEXT NOT NULL,
  host              TEXT,
  status            TEXT NOT NULL,
  capabilities_json JSONB,
  reason            TEXT,
  last_probed_utc   TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS packet_capture_sessions (
  session_id         TEXT PRIMARY KEY,
  site_id            TEXT NOT NULL,
  source_id          TEXT NOT NULL,
  interface_name     TEXT,
  capture_filter     TEXT,
  snaplen            INTEGER,
  duration_limit_sec INTEGER,
  max_packets        INTEGER,
  max_bytes          BIGINT,
  status             TEXT NOT NULL,
  started_at_utc     TIMESTAMPTZ,
  stopped_at_utc     TIMESTAMPTZ,
  packets_captured   BIGINT,
  bytes_captured     BIGINT,
  dropped_packets    BIGINT,
  file_id            TEXT,
  error_message      TEXT,
  created_by         TEXT NOT NULL,
  created_at_utc     TIMESTAMPTZ NOT NULL,
  updated_at_utc     TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS packet_capture_files (
  file_id          TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  relative_name    TEXT NOT NULL,
  format           TEXT NOT NULL,
  size_bytes       BIGINT NOT NULL,
  sha256           TEXT,
  active_downloads INTEGER NOT NULL DEFAULT 0,
  deleted_at_utc   TIMESTAMPTZ,
  created_at_utc   TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS packet_capture_stats (
  stat_id          BIGSERIAL,
  session_id       TEXT NOT NULL,
  recorded_at_utc  TIMESTAMPTZ NOT NULL,
  packets_captured BIGINT,
  bytes_captured   BIGINT,
  dropped_packets  BIGINT,
  parse_status     TEXT,
  PRIMARY KEY (stat_id, recorded_at_utc)
);

CREATE TABLE IF NOT EXISTS packet_metadata (
  packet_id         TEXT NOT NULL,
  session_id        TEXT NOT NULL,
  frame_no          INTEGER NOT NULL,
  timestamp_utc     TIMESTAMPTZ NOT NULL,
  src_ip            TEXT,
  dst_ip            TEXT,
  src_port          INTEGER,
  dst_port          INTEGER,
  protocol          TEXT NOT NULL,
  length_bytes      INTEGER NOT NULL,
  orig_length_bytes INTEGER,
  truncated         BOOLEAN NOT NULL DEFAULT FALSE,
  vlan_id           INTEGER,
  info              TEXT NOT NULL,
  layers_json       JSONB NOT NULL,
  byte_offset       BIGINT NOT NULL,
  captured_len      INTEGER NOT NULL,
  PRIMARY KEY (packet_id, timestamp_utc)
);

CREATE TABLE IF NOT EXISTS packet_processing_runs (
  run_id          BIGSERIAL PRIMARY KEY,
  session_id      TEXT NOT NULL,
  started_at_utc  TIMESTAMPTZ NOT NULL,
  finished_at_utc TIMESTAMPTZ,
  status          TEXT NOT NULL,
  packets_indexed INTEGER NOT NULL DEFAULT 0,
  errors          TEXT
);

CREATE TABLE IF NOT EXISTS packet_audit_events (
  audit_id       BIGSERIAL PRIMARY KEY,
  session_id     TEXT,
  action         TEXT NOT NULL,
  actor          TEXT NOT NULL,
  detail         TEXT,
  created_at_utc TIMESTAMPTZ NOT NULL
);
