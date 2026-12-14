export interface PacketSummary {
  id: string;
  frame_no: number;
  timestamp: string;
  src: string | null;
  dst: string | null;
  src_port?: number | null;
  dst_port?: number | null;
  vlan_id?: number | null;
  protocol: string;
  length: number;
  info: string;
  sensor?: string;
  truncated: boolean;
  encrypted_payload?: boolean;
}

export interface ProtocolFieldNode {
  label: string;
  value?: string;
  byte_range?: [number, number];
  encrypted?: boolean;
  children?: ProtocolFieldNode[];
}

export interface PacketDetail {
  id: string;
  frame_no: number;
  timestamp?: string;
  protocol?: string;
  length?: number;
  tree: ProtocolFieldNode[];
  bytes_hex: string | null;
  payload_redacted_reason: string | null;
}

export interface CaptureSourceInfo {
  source_id: string;
  name: string;
  source_type: string;
  host: string | null;
  status: "available" | "unavailable" | "degraded";
  reason: string | null;
  interfaces: string[];
  supports_live_capture: boolean;
  supports_pcap_upload: boolean;
  formats: string[];
  filters_supported: string[];
  capabilities: Record<string, unknown>;
  last_probed_utc: string;
}

export interface CaptureCapabilitiesResponse {
  probed_at_utc: string;
  decoder: string;
  tshark_installed: boolean;
  retention_policy: {
    retention_days: number;
    max_total_bytes: number;
    max_file_bytes: number;
  };
  sources: CaptureSourceInfo[];
}

export interface CaptureSessionRow {
  session_id: string;
  site_id: string;
  source_id: string;
  interface_name: string | null;
  capture_filter: string | null;
  snaplen: number | null;
  duration_limit_sec: number | null;
  max_packets: number | null;
  max_bytes: number | null;
  status: "created" | "running" | "stopping" | "completed" | "stopped" | "incomplete" | "failed";
  started_at_utc: string | null;
  stopped_at_utc: string | null;
  packets_captured: number | null;
  bytes_captured: number | null;
  dropped_packets: number | null;
  file_id: string | null;
  format?: string | null;
  file_size_bytes?: number | null;
  sha256?: string | null;
  parse_status?: string | null;
  parse_errors?: string | null;
  error_message: string | null;
  created_by: string;
  created_at_utc: string;
  updated_at_utc: string;
}

export interface PacketAuditEventRow {
  audit_id: number;
  session_id: string | null;
  action: string;
  actor: string;
  detail: string | null;
  created_at_utc: string;
}
