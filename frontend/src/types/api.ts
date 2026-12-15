export type TimeRangePreset = "live" | "15m" | "1h" | "6h" | "24h" | "7d";

export type DataQualityState =
  | "ok"
  | "no_data"
  | "unavailable"
  | "stale"
  | "partial"
  | "not_collected"
  | "permission_denied";

export interface ApiMeta {
  from: string;
  to: string;
  interval?: string;
  controller_id?: string;
  default_device_id?: string | null;
  selected_device_id?: string | null;
  source: string;
  observed_at: string | null;
  ingested_at?: string | null;
  stale: boolean;
  coverage?: "full" | "partial" | "unavailable";
  next_cursor: string | null;
  has_more?: boolean;
}

export interface ApiResponse<T> {
  data: T;
  meta: ApiMeta;
}

export interface GlobalFilterParams {
  range: TimeRangePreset;
  siteId: string;
  managedDeviceId?: string | null;
}
