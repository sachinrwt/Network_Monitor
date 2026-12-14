-- Phase 7: Packet Capture, Processing Metadata & Audit Storage (SQLite)

CREATE TABLE IF NOT EXISTS packet_capture_sources (
  source_id         TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  source_type       TEXT NOT NULL, -- udm_ssh_tcpdump | remote_sensor_ssh | pcap_import
  host              TEXT,
  status            TEXT NOT NULL, -- available | unavailable | degraded
  capabilities_json TEXT,
  reason            TEXT,
  last_probed_utc   TEXT NOT NULL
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
  max_bytes          INTEGER,
  status             TEXT NOT NULL, -- created | running | stopping | completed | stopped | incomplete | failed
  started_at_utc     TEXT,
  stopped_at_utc     TEXT,
  packets_captured   INTEGER,
  bytes_captured     INTEGER,
  dropped_packets    INTEGER,
  file_id            TEXT,
  error_message      TEXT,
  created_by         TEXT NOT NULL,
  created_at_utc     TEXT NOT NULL,
  updated_at_utc     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_capture_sessions_time
  ON packet_capture_sessions(site_id, started_at_utc DESC, stopped_at_utc DESC);

CREATE TABLE IF NOT EXISTS packet_capture_files (
  file_id          TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  relative_name    TEXT NOT NULL,
  format           TEXT NOT NULL, -- pcap | pcapng
  size_bytes       INTEGER NOT NULL,
  sha256           TEXT,
  active_downloads INTEGER NOT NULL DEFAULT 0,
  deleted_at_utc   TEXT,
  created_at_utc   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS packet_capture_stats (
  stat_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id       TEXT NOT NULL,
  recorded_at_utc  TEXT NOT NULL,
  packets_captured INTEGER,
  bytes_captured   INTEGER,
  dropped_packets  INTEGER,
  parse_status     TEXT
);

CREATE INDEX IF NOT EXISTS idx_capture_stats_session
  ON packet_capture_stats(session_id, recorded_at_utc DESC);

-- Decoded packet metadata only; raw bytes remain in the PCAP/PCAPNG file on disk.
CREATE TABLE IF NOT EXISTS packet_metadata (
  packet_id        TEXT PRIMARY KEY,
  session_id       TEXT NOT NULL,
  frame_no         INTEGER NOT NULL,
  timestamp_utc    TEXT NOT NULL,
  src_ip           TEXT,
  dst_ip           TEXT,
  src_port         INTEGER,
  dst_port         INTEGER,
  protocol         TEXT NOT NULL,
  length_bytes     INTEGER NOT NULL,
  orig_length_bytes INTEGER,
  truncated        INTEGER NOT NULL DEFAULT 0,
  vlan_id          INTEGER,
  info             TEXT NOT NULL,
  layers_json      TEXT NOT NULL,
  byte_offset      INTEGER NOT NULL,
  captured_len     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_packet_meta_session_frame
  ON packet_metadata(session_id, frame_no ASC);

CREATE INDEX IF NOT EXISTS idx_packet_meta_session_proto
  ON packet_metadata(session_id, protocol, src_ip, dst_ip);

CREATE TABLE IF NOT EXISTS packet_processing_runs (
  run_id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id      TEXT NOT NULL,
  started_at_utc  TEXT NOT NULL,
  finished_at_utc TEXT,
  status          TEXT NOT NULL, -- running | ok | failed
  packets_indexed INTEGER NOT NULL DEFAULT 0,
  errors          TEXT
);

CREATE TABLE IF NOT EXISTS packet_audit_events (
  audit_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id     TEXT,
  action         TEXT NOT NULL, -- created | started | stopped | imported | viewed | downloaded | deleted | failed
  actor          TEXT NOT NULL,
  detail         TEXT,
  created_at_utc TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_packet_audit_time
  ON packet_audit_events(created_at_utc DESC);
