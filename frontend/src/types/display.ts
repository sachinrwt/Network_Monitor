export type PublicDisplayRange = "1h" | "6h" | "24h" | "7d";
export type PublicUserLabelMode = "masked" | "alias" | "hostname";
export type PublicDeviceType =
  | "desktop"
  | "laptop"
  | "smartphone"
  | "tablet"
  | "smart_tv"
  | "printer"
  | "server"
  | "network_device"
  | "unknown";

export interface PublicControllerRef {
  id: string;
  label: string;
}

export interface PublicDisplayConfigResponse {
  enabled: boolean;
  controller: PublicControllerRef;
  allowed_ranges: PublicDisplayRange[];
  default_range: PublicDisplayRange;
  refresh_interval_sec: number;
  min_refresh_sec: number;
  max_refresh_sec: number;
  user_label_mode: PublicUserLabelMode;
  show_users: boolean;
  build_version: string;
}

export interface PublicAccessPointOption {
  id: string;
  label: string;
}

export interface PublicDisplayAccessPointsResponse {
  controller: PublicControllerRef;
  access_points: PublicAccessPointOption[];
  generated_at: string;
}

export interface PublicDisplayTopSite {
  site: string;
  bytes_total: number;
  share_pct: number;
}

export interface PublicDisplayAppRow {
  rank: number;
  name: string;
  category: string;
  bytes_rx: number;
  bytes_tx: number;
  bytes_total: number;
  share_pct: number;
  top_sites?: PublicDisplayTopSite[];
}

export interface PublicDisplayUserRow {
  rank: number;
  label: string;
  ip?: string | null;
  device_type: PublicDeviceType;
  bytes_rx: number;
  bytes_tx: number;
  bytes_total: number;
  share_pct: number;
}

export interface PublicDisplaySummaryResponse {
  applications: PublicDisplayAppRow[];
  users: PublicDisplayUserRow[] | null;
  totals: {
    bytes_rx: number | null;
    bytes_tx: number | null;
    bytes_total: number | null;
  };
  counts: {
    active_users: number | null;
    applications_observed: number | null;
    connected_clients: number | null;
  };
  scope: {
    controller_id: string;
    controller_label: string;
    ap_id: string | null;
    ap_label: string;
    range: PublicDisplayRange;
  };
  attribution_rule: string;
  data_source: string;
  resolution: string;
  generated_at: string;
  last_updated_at: string;
  data_age_seconds: number | null;
  show_users: boolean;
  user_label_mode: PublicUserLabelMode;
  build_version: string;
}
