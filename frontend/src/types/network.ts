import type { DataQualityState } from "./api";

export interface SiteInfo {
  id: string;
  name: string;
  description: string;
}

export interface SourceHealth {
  id: string;
  name: string;
  status: "healthy" | "degraded" | "offline" | "not_configured";
  last_observed_at: string | null;
  detail: string;
}

export interface OverviewSummary {
  wan_rx_bps: number | null;
  wan_tx_bps: number | null;
  wan_peak_rx_bps: number | null;
  wan_peak_tx_bps: number | null;
  wan_latency_ms: number | null;
  wan_packet_loss_pct: number | null;
  wan_availability_pct: number | null;
  connected_clients: number | null;
  clients_joined: number | null;
  clients_left: number | null;
  sensor_pps: number | null;
  sensor_bps: number | null;
  sensor_drops: number | null;
  sensor_interface_state: "up" | "degraded" | "offline" | "not_configured";
  endpoint_summary: {
    online: number;
    stale: number;
    unhealthy: number;
    agent_missing: number;
    quality: DataQualityState;
  };
  open_alerts: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  top_talkers: Array<{
    id: string;
    label: string;
    ip: string;
    bytes: number;
    packets: number | null;
  }>;
  top_protocols: Array<{
    name: string;
    evidence_type: "packet_parser" | "unifi_dpi" | "dns_metadata";
    bytes: number;
    share_pct: number;
  }>;
  sources: SourceHealth[];
  widget_quality: Record<
    string,
    {
      state: DataQualityState;
      source: string;
      observed_at: string | null;
    }
  >;
}

export interface ThroughputPoint {
  timestamp: string;
  rx_bps: number;
  tx_bps: number;
  latency_ms?: number;
}

export interface UniFiDevice {
  id: string;
  name: string;
  model: string;
  role: "gateway" | "switch" | "ap";
  ip: string | null;
  mac: string | null;
  firmware: string | null;
  state: "online" | "offline" | "degraded";
  cpu_pct: number | null;
  mem_pct: number | null;
  uptime_seconds: number | null;
  num_clients: number | null;
  site_id: string;
  last_seen: string | null;
}

export interface NetworkClient {
  id: string;
  hostname: string;
  owner_label: string | null;
  ip: string | null;
  mac: string | null;
  site_id: string;
  network_name: string | null;
  vlan_id: number | null;
  connection_type: "wireless" | "wired";
  uplink_device: string | null;
  uplink_port_or_ssid: string | null;
  rx_bps: number | null;
  tx_bps: number | null;
  total_bytes: number | null;
  signal_dbm: number | null;
  last_seen: string | null;
  has_endpoint_agent: boolean;
}

export interface NetworkVlan {
  id: string;
  site_id: string;
  name: string;
  vlan_id: number | null;
  subnet: string | null;
  gateway_ip: string | null;
  dhcp_enabled: boolean | null;
  active_clients: number | null;
  rx_bps: number | null;
  tx_bps: number | null;
}

export interface ValidationReconciliationRow {
  resource: string;
  api_total_count: number;
  raw_fetched_count: number;
  unique_normalized_count: number;
  duplicate_ids: string[];
  delta: number;
  pages_processed: number;
  pages: Array<{
    page: number;
    offset: number;
    limit: number;
    count: number;
    totalCount: number | null;
    received: number;
  }>;
  truncated: boolean;
  status: "match" | "mismatch" | "not_collected";
}

export interface DeviceValidationRow {
  id: string;
  name: string;
  model: string;
  role: "gateway" | "switch" | "ap";
  state: "online" | "offline" | "degraded";
  cpu_pct: number | null;
  mem_pct: number | null;
  uptime_seconds: number | null;
  num_clients: number | null;
  uplink_rx_bytes_ps: number | null;
  uplink_tx_bytes_ps: number | null;
  raw_uplink_rx_bits_ps: number | null;
  raw_uplink_tx_bits_ps: number | null;
  last_heartbeat_at: string | null;
  heartbeat_age_seconds: number | null;
  stale: boolean;
  valid: boolean;
  issues: string[];
}

export interface ValidationReport {
  site_id: string;
  validated_at: string;
  collection: {
    last_successful_collection_at: string | null;
    last_attempt_at: string | null;
    last_error_at: string | null;
    last_error: string | null;
    consecutive_failures: number;
  };
  reconciliation: ValidationReconciliationRow[];
  device_validation: DeviceValidationRow[];
  summary: {
    online_devices: number;
    offline_devices: number;
    stale_device_stats: number;
    devices_with_issues: number;
  };
  field_coverage: Array<{
    field: string;
    status: "collected" | "not_collected";
    source: string;
    note: string;
  }>;
}

export interface TrafficFlowRow {
  flow_id: string;
  site_id: string;
  observed_at_utc: string;
  action: string | null;
  direction: string | null;
  protocol: string | null;
  service: string | null;
  risk: string | null;
  client_mac: string | null;
  client_ip: string | null;
  client_name: string | null;
  dst_ip: string | null;
  dst_port: number | null;
  dst_domain: string | null;
  dst_region: string | null;
  dst_zone: string | null;
  wan_network: string | null;
  app_id: number | null;
  app_name: string | null;
  category_id: number | null;
  category_name: string | null;
  policy_name: string | null;
  flow_count: number | null;
  duration_ms: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
}

export interface SystemLogEventRow {
  event_id: string;
  site_id: string;
  occurred_at_utc: string;
  category: string | null;
  subcategory: string | null;
  event_type: string | null;
  severity: string | null;
  title: string | null;
  message: string | null;
}

export interface AlertRuleRow {
  rule_id: string;
  name: string;
  metric_type: string;
  threshold_value: number;
  window_minutes: number;
  severity: "critical" | "high" | "medium" | "low";
  enabled: number;
  updated_at_utc: string;
}

export interface FlowDiagnosticsResponse {
  running: boolean;
  total_flows: number;
  blocked_flows: number;
  flow_max_rows: number;
  retention_days: number;
  oldest_flow_at?: string | null;
  newest_flow_at?: string | null;
  ingest_rate_per_hour?: number | null;
  effective_retention_hours?: number | null;
  pruned_by?: "time" | "row_cap" | "none";
  flow_coverage_24h?: {
    flow_bytes: number | null;
    wan_bytes: number | null;
    flow_coverage_pct: number | null;
  };
  hourly_rollup_rows?: number;
  client_hourly_rows?: number;
  oldest_rollup_at?: string | null;
  rollup_retention_days?: number;
  syslog_count: number;
  open_alerts: number;
  sync_runs: Array<{
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    flows_inserted: number;
    flows_pruned: number;
    syslog_inserted: number;
    alerts_triggered: number;
    errors: string[] | null;
  }>;
}

export type HistoryRange = "15m" | "1h" | "6h" | "24h" | "7d" | "30d";

export interface WanHistoryPoint {
  timestamp: string;
  rx_bps: number | null;
  tx_bps: number | null;
  rx_bits_per_second?: number | null;
  tx_bits_per_second?: number | null;
  max_rx_bps?: number | null;
  max_tx_bps?: number | null;
  min_rx_bps?: number | null;
  min_tx_bps?: number | null;
  sample_count?: number;
}

export interface ClientHistoryPoint {
  timestamp: string;
  connected_clients: number;
  max_clients: number;
  min_clients: number;
  sample_count: number;
}

export interface HistoryOverviewResponse {
  summary: {
    wan: {
      samples: number;
      avg_rx_bps: number | null;
      max_rx_bps: number | null;
      min_rx_bps: number | null;
      avg_tx_bps: number | null;
      max_tx_bps: number | null;
      min_tx_bps: number | null;
    };
    clients: {
      samples: number;
      avg_clients: number | null;
      max_clients: number | null;
      min_clients: number | null;
    };
  };
  wan_series: WanHistoryPoint[];
  client_series: ClientHistoryPoint[];
}

export interface DeviceHistoryPoint {
  timestamp: string;
  device_id: string;
  device_name: string;
  cpu_percent: number | null;
  memory_percent: number | null;
  uptime_seconds: number | null;
  sample_count: number;
}

export interface DeviceStatusTransition {
  time: string;
  site_id: string;
  device_id: string;
  device_name: string;
  model: string;
  status: string;
  previous_status: string | null;
}

export interface CollectionRunRecord {
  id: number;
  job_name: string;
  site_id: string | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  status: "running" | "success" | "partial" | "failed";
  records_received: number;
  records_normalized: number;
  records_inserted: number;
  records_skipped: number;
  retry_count: number;
  error_summary: string | null;
  resource_status: Record<string, string> | null;
}

export interface CollectorHealth {
  running: boolean;
  intervals: {
    wanSec: number;
    metricsSec: number;
    inventorySec: number;
  };
  active_jobs: string[];
  stale: boolean;
  started_at: string | null;
  last_attempt_at: string | null;
  last_successful_collection_at: string | null;
  last_error_at: string | null;
  last_error: string | null;
  last_duration_ms: number | null;
  consecutive_failures: number;
  total_runs: number;
  total_retries: number;
  total_inserted: number;
  total_skipped: number;
  skipped_overlapping_runs: number;
  last_resource_status: Record<string, string> | null;
  recent_runs: CollectionRunRecord[];
}

export interface DeviceUplinkTrafficRow {
  device_id: string;
  name: string;
  model: string;
  role: string;
  state: string;
  avg_rx_bps: number | null;
  avg_tx_bps: number | null;
  peak_rx_bps: number | null;
  peak_tx_bps: number | null;
  total_avg_bps: number;
  samples: number;
  last_sample_at: string | null;
}

export interface TopTalkerRow {
  client_id: string;
  hostname: string;
  ip: string | null;
  mac: string | null;
  connection_type: string;
  uplink_device: string | null;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
  counter_resets: number;
  samples: number;
}

export interface ApplicationTrafficRow {
  app_id: number | null;
  category_id?: number | null;
  app_name: string;
  category_name?: string;
  sample_domains?: string[];
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
  client_count: number;
  flow_count?: number;
  share_pct?: number;
}

export interface CategoryTrafficRow {
  category_id: number;
  category_name: string;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
}

export interface TrafficOverviewResponse {
  summary: HistoryOverviewResponse["summary"]["wan"];
  wan_series: WanHistoryPoint[];
  wan_interfaces: Array<{ id: string; site_id: string; name: string; last_seen_at: string }>;
  ap_uplinks: DeviceUplinkTrafficRow[];
  applications: ApplicationTrafficRow[];
  categories: CategoryTrafficRow[];
  top_talkers: TopTalkerRow[];
  availability: {
    wan_uplink: boolean;
    ap_uplink: boolean;
    client_bytes: boolean;
    dpi_usage: boolean;
  };
}

export interface TrafficDiagnosticsResponse {
  site_id: string;
  application_version: string | null;
  stored_counts: {
    device_uplink_metrics: number;
    traffic_snapshots: number;
    dpi_categories: number;
    dpi_applications: number;
    counter_resets_detected: number;
  };
  capabilities: Array<{
    capability: string;
    endpoint: string;
    supported: boolean;
    note: string;
  }>;
  recent_runs: Array<{
    id: number;
    site_id: string | null;
    start_time: string;
    end_time: string | null;
    status: string;
    records_collected: number;
    counter_resets_detected: number;
    errors: string[] | null;
  }>;
}

export interface TrafficFlowRow {
  flow_id: string;
  site_id: string;
  observed_at_utc: string;
  action: string | null;
  direction: string | null;
  protocol: string | null;
  service: string | null;
  risk: string | null;
  client_mac: string | null;
  client_ip: string | null;
  client_name: string | null;
  dst_ip: string | null;
  dst_port: number | null;
  dst_domain: string | null;
  dst_region: string | null;
  dst_zone: string | null;
  wan_network: string | null;
  app_id: number | null;
  app_name: string | null;
  category_id: number | null;
  category_name: string | null;
  policy_name: string | null;
  flow_count: number | null;
  duration_ms: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
}

export interface SystemLogEventRow {
  event_id: string;
  site_id: string;
  occurred_at_utc: string;
  category: string | null;
  subcategory: string | null;
  event_type: string | null;
  severity: string | null;
  title: string | null;
  message: string | null;
}

export interface AlertRuleRow {
  rule_id: string;
  name: string;
  metric_type: string;
  threshold_value: number;
  window_minutes: number;
  severity: "critical" | "high" | "medium" | "low";
  enabled: number;
  updated_at_utc: string;
}

export interface FlowDiagnosticsResponse {
  running: boolean;
  total_flows: number;
  blocked_flows: number;
  flow_max_rows: number;
  retention_days: number;
  oldest_flow_at?: string | null;
  newest_flow_at?: string | null;
  ingest_rate_per_hour?: number | null;
  effective_retention_hours?: number | null;
  pruned_by?: "time" | "row_cap" | "none";
  flow_coverage_24h?: {
    flow_bytes: number | null;
    wan_bytes: number | null;
    flow_coverage_pct: number | null;
  };
  hourly_rollup_rows?: number;
  client_hourly_rows?: number;
  oldest_rollup_at?: string | null;
  rollup_retention_days?: number;
  syslog_count: number;
  open_alerts: number;
  sync_runs: Array<{
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    flows_inserted: number;
    flows_pruned: number;
    syslog_inserted: number;
    alerts_triggered: number;
    errors: string[] | null;
  }>;
}

export interface InventoryDeviceRow {
  device_id: string;
  mac: string;
  site_id: string;
  model: string | null;
  model_name: string | null;
  serial: string | null;
  firmware: string | null;
  role: string;
  name: string | null;
  ip_address: string | null;
  is_online: number | null;
  adopt_time_utc: string | null;
  first_seen_utc: string;
  last_seen_utc: string;
  updated_at_utc: string;
  upstream_device: string | null;
  upstream_port: number | null;
  uplink_type: string | null;
  uplink_speed_mbps: number | null;
  port_count: number;
  client_count: number;
}

export interface SwitchPortRow {
  device_id: string;
  device_name?: string;
  device_mac?: string;
  device_model?: string;
  device_role?: string;
  port_idx: number;
  port_name: string | null;
  is_up: number | null;
  speed_mbps: number | null;
  poe_enabled: number | null;
  poe_state: string | null;
  poe_power_w: number | null;
  vlan_id: number | null;
  updated_at_utc: string;
  connected_clients?: Array<{
    client_id: string;
    hostname: string | null;
    mac: string;
    vlan_id: number | null;
  }>;
}

export interface TrafficFlowRow {
  flow_id: string;
  site_id: string;
  observed_at_utc: string;
  action: string | null;
  direction: string | null;
  protocol: string | null;
  service: string | null;
  risk: string | null;
  client_mac: string | null;
  client_ip: string | null;
  client_name: string | null;
  dst_ip: string | null;
  dst_port: number | null;
  dst_domain: string | null;
  dst_region: string | null;
  dst_zone: string | null;
  wan_network: string | null;
  app_id: number | null;
  app_name: string | null;
  category_id: number | null;
  category_name: string | null;
  policy_name: string | null;
  flow_count: number | null;
  duration_ms: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
}

export interface SystemLogEventRow {
  event_id: string;
  site_id: string;
  occurred_at_utc: string;
  category: string | null;
  subcategory: string | null;
  event_type: string | null;
  severity: string | null;
  title: string | null;
  message: string | null;
}

export interface AlertRuleRow {
  rule_id: string;
  name: string;
  metric_type: string;
  threshold_value: number;
  window_minutes: number;
  severity: "critical" | "high" | "medium" | "low";
  enabled: number;
  updated_at_utc: string;
}

export interface FlowDiagnosticsResponse {
  running: boolean;
  total_flows: number;
  blocked_flows: number;
  flow_max_rows: number;
  retention_days: number;
  oldest_flow_at?: string | null;
  newest_flow_at?: string | null;
  ingest_rate_per_hour?: number | null;
  effective_retention_hours?: number | null;
  pruned_by?: "time" | "row_cap" | "none";
  flow_coverage_24h?: {
    flow_bytes: number | null;
    wan_bytes: number | null;
    flow_coverage_pct: number | null;
  };
  hourly_rollup_rows?: number;
  client_hourly_rows?: number;
  oldest_rollup_at?: string | null;
  rollup_retention_days?: number;
  syslog_count: number;
  open_alerts: number;
  sync_runs: Array<{
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    flows_inserted: number;
    flows_pruned: number;
    syslog_inserted: number;
    alerts_triggered: number;
    errors: string[] | null;
  }>;
}

export interface LldpNeighborRow {
  device_id: string;
  local_port: number;
  neighbor_mac: string;
  neighbor_name: string | null;
  neighbor_model: string | null;
  neighbor_ip: string | null;
  updated_at_utc: string;
}

export interface InventoryNetworkRow {
  network_id: string;
  site_id: string;
  name: string | null;
  purpose: string | null;
  vlan_id: number | null;
  subnet_cidr: string | null;
  gateway_ip: string | null;
  dhcp_enabled: number | null;
  dhcp_start: string | null;
  dhcp_stop: string | null;
  updated_at_utc: string;
  client_count?: number;
  device_count?: number;
}

export interface InventoryClientRow {
  client_id: string;
  mac: string;
  site_id: string;
  hostname: string | null;
  ap_mac: string | null;
  ap_name: string | null;
  switch_mac: string | null;
  switch_name: string | null;
  switch_port: number | null;
  vlan_id: number | null;
  network_id: string | null;
  network_name: string | null;
  is_wired: number | null;
  signal_dbm: number | null;
  tx_rate_mbps: number | null;
  rx_rate_mbps: number | null;
  assoc_time_utc: string | null;
  first_seen_utc: string;
  last_seen_utc: string;
}

export interface InventoryChangeRow {
  id: number;
  entity_type: string;
  entity_id: string;
  change_type: string;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  observed_at_utc: string;
}

export interface TopologyNodeTree {
  device_id: string;
  name: string;
  model: string | null;
  role: string;
  mac: string;
  ip_address: string | null;
  is_online: number | null;
  client_count: number;
  edge: {
    parentId: string;
    source: "lldp" | "uplink";
    port: number | null;
    uplinkType: string | null;
    speedMbps: number | null;
  } | null;
  children: TopologyNodeTree[];
}

export interface TopologyResponse {
  nodes: Array<{
    device_id: string;
    name: string;
    model: string | null;
    role: string;
    mac: string;
    ip_address: string | null;
    is_online: number | null;
    client_count: number;
  }>;
  edges: Array<{
    from: string;
    to: string;
    source: "lldp" | "uplink";
    port: number | null;
    uplink_type: string | null;
    speed_mbps: number | null;
  }>;
  roots: TopologyNodeTree[];
  orphans: TopologyNodeTree[];
  cycles_detected: string[][];
}

export interface InventorySummaryResponse {
  devices: {
    total: number;
    online: number;
    offline: number;
    by_role: Record<string, number>;
  };
  networks: number;
  vlans: number;
  clients: number;
  ports: number;
}

export interface InventoryDiagnosticsResponse {
  local_configured: boolean;
  local_error: string | null;
  capabilities: Array<{
    capability: string;
    endpoint: string;
    http_status: number | null;
    available: boolean;
    record_count: number | null;
    sample_keys: string[];
    note: string;
  }>;
  reconciliation: {
    inventory_devices: number;
    integration_devices: number;
    device_delta: number;
    inventory_clients: number;
    integration_clients: number | null;
    client_delta: number | null;
  };
  summary: InventorySummaryResponse;
  change_log_count: number;
  stale_device_records: number;
  sync_runs: Array<{
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    devices_upserted: number;
    clients_upserted: number;
    networks_upserted: number;
    ports_upserted: number;
    errors: string[] | null;
  }>;
}

export interface TrafficFlowRow {
  flow_id: string;
  site_id: string;
  observed_at_utc: string;
  action: string | null;
  direction: string | null;
  protocol: string | null;
  service: string | null;
  risk: string | null;
  client_mac: string | null;
  client_ip: string | null;
  client_name: string | null;
  dst_ip: string | null;
  dst_port: number | null;
  dst_domain: string | null;
  dst_region: string | null;
  dst_zone: string | null;
  wan_network: string | null;
  app_id: number | null;
  app_name: string | null;
  category_id: number | null;
  category_name: string | null;
  policy_name: string | null;
  flow_count: number | null;
  duration_ms: number | null;
  rx_bytes: number | null;
  tx_bytes: number | null;
}

export interface SystemLogEventRow {
  event_id: string;
  site_id: string;
  occurred_at_utc: string;
  category: string | null;
  subcategory: string | null;
  event_type: string | null;
  severity: string | null;
  title: string | null;
  message: string | null;
}

export interface AlertRuleRow {
  rule_id: string;
  name: string;
  metric_type: string;
  threshold_value: number;
  window_minutes: number;
  severity: "critical" | "high" | "medium" | "low";
  enabled: number;
  updated_at_utc: string;
}

export interface FlowDiagnosticsResponse {
  running: boolean;
  total_flows: number;
  blocked_flows: number;
  flow_max_rows: number;
  retention_days: number;
  oldest_flow_at?: string | null;
  newest_flow_at?: string | null;
  ingest_rate_per_hour?: number | null;
  effective_retention_hours?: number | null;
  pruned_by?: "time" | "row_cap" | "none";
  flow_coverage_24h?: {
    flow_bytes: number | null;
    wan_bytes: number | null;
    flow_coverage_pct: number | null;
  };
  hourly_rollup_rows?: number;
  client_hourly_rows?: number;
  oldest_rollup_at?: string | null;
  rollup_retention_days?: number;
  syslog_count: number;
  open_alerts: number;
  sync_runs: Array<{
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    flows_inserted: number;
    flows_pruned: number;
    syslog_inserted: number;
    alerts_triggered: number;
    errors: string[] | null;
  }>;
}

export interface ConversationRecord {
  id: string;
  site_id: string;
  src_ip: string;
  src_port: number;
  dst_ip: string;
  dst_port: number;
  transport: "TCP" | "UDP" | "ICMP";
  app_protocol: string;
  evidence_source: "zeek" | "suricata" | "unifi_flow";
  domain_hint: string | null;
  packets_in: number;
  packets_out: number;
  bytes_in: number;
  bytes_out: number;
  start_time: string;
  last_seen: string;
  duration_seconds: number;
  tcp_state: string;
  vlan_id: number;
  sensor_id: string;
  client_id: string | null;
  pcap_available: boolean;
}

export interface AlertItem {
  id: string;
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  source: string;
  affected_target: string;
  first_seen: string;
  last_seen: string;
  status: "open" | "acknowledged" | "resolved";
  owner: string | null;
  rule: string;
}

export interface DashboardTopAppRow {
  rank: number;
  app_id: number | null;
  app_name: string;
  category_id: number | null;
  category_name: string;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
  client_count: number;
  flow_count: number;
  share_pct: number;
}

export interface DashboardTopAppsResponse {
  total_observed_bytes: number;
  total_flows: number;
  items: DashboardTopAppRow[];
  available: boolean;
  ranking_metric: string;
  reason: string | null;
}

export interface DashboardTopClientRow {
  rank: number;
  client_id: string;
  hostname: string;
  ip: string | null;
  mac: string | null;
  vlan_id: number | null;
  network_name: string | null;
  associated_device: string | null;
  is_wired: boolean | null;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
  flow_count: number;
  share_pct: number;
}

export interface DashboardTopClientsResponse {
  total_observed_bytes: number;
  total_flows: number;
  items: DashboardTopClientRow[];
  available: boolean;
  ranking_metric: string;
  reason: string | null;
}

export interface TrafficInvestigationResponse {
  selected_timestamp: string;
  bucket_start: string;
  bucket_end: string;
  interval_sec: number;
  resolution_disclosure: string | null;
  wan_metrics: {
    has_samples: boolean;
    sample_count: number;
    rx_bps: number | null;
    tx_bps: number | null;
    rx_bits_per_second: number | null;
    tx_bits_per_second: number | null;
    max_rx_bps: number | null;
    max_tx_bps: number | null;
  };
  top_applications: DashboardTopAppRow[];
  top_clients: DashboardTopClientRow[];
  related_flows: TrafficFlowRow[];
  flows_summary: {
    available: boolean;
    total_flows: number;
    total_observed_bytes: number;
  };
  packet_captures: {
    available: boolean;
    sessions: Array<{
      session_id: string;
      source_id: string;
      interface_name: string | null;
      status: string;
      started_at_utc: string | null;
      stopped_at_utc: string | null;
      packets_captured: number | null;
      bytes_captured: number | null;
      format: string | null;
      file_size_bytes: number | null;
    }>;
  };
}

export interface FirewallPolicyRow {
  policy_id: string;
  site_id: string;
  name: string;
  action: string;
  enabled: number;
  predefined: number;
  rule_index: number | null;
  ip_version: string | null;
  protocol: string | null;
  connection_state_type: string | null;
  logging: number;
  src_zone_id: string | null;
  src_target: string | null;
  dst_zone_id: string | null;
  dst_target: string | null;
  schedule_mode: string | null;
  updated_at_utc: string;
}

export interface SecurityPostureResponse {
  summary: {
    total_policies: number;
    enabled_policies: number;
    custom_policies: number;
    block_policies: number;
    logging_enabled: number;
    blocked_flows: number;
    blocked_bytes: number;
    security_events: number;
    open_alerts: number;
  };
  last_sync: {
    run_id: number;
    started_at_utc: string;
    finished_at_utc: string | null;
    status: string;
    policies_upserted: number;
    errors: string | null;
  } | null;
  policies: FirewallPolicyRow[];
  blocked_by_policy: Array<{
    policy_name: string;
    flow_count: number;
    client_count: number;
    total_bytes: number;
  }>;
  blocked_destinations: Array<{
    destination: string;
    dst_ip: string | null;
    dst_port: number | null;
    dst_region: string | null;
    policy_name: string | null;
    flow_count: number;
    total_bytes: number;
  }>;
  blocked_clients: Array<{
    client_mac: string;
    client_name: string;
    client_ip: string | null;
    flow_count: number;
    total_bytes: number;
  }>;
  security_events: SystemLogEventRow[];
  capabilities: Array<{
    source: string;
    capability: string;
    available: boolean;
    note: string;
  }>;
}

export interface ProtocolBreakdownResponse {
  total_observed_bytes: number;
  total_flows: number;
  available: boolean;
  transports: Array<{
    protocol: string;
    flow_count: number;
    total_bytes: number;
    share_pct: number;
  }>;
  items: Array<{
    protocol: string;
    service: string;
    dst_port: number | null;
    flow_count: number;
    blocked_count: number;
    client_count: number;
    rx_bytes: number;
    tx_bytes: number;
    total_bytes: number;
    share_pct: number;
  }>;
}

export interface DnsTlsMetadataResponse {
  flow_domains: Array<{
    domain_or_host: string;
    service: string | null;
    protocol: string | null;
    dst_port: number | null;
    app_name: string | null;
    category_name: string | null;
    action: string | null;
    flow_count: number;
    client_count: number;
    rx_bytes: number;
    tx_bytes: number;
    total_bytes: number;
    last_seen_utc: string;
  }>;
  packet_dns_tls: Array<{
    id: string;
    session_id: string;
    frame_no: number;
    timestamp_utc: string;
    src_ip: string | null;
    dst_ip: string | null;
    src_port: number | null;
    dst_port: number | null;
    protocol: string;
    length_bytes: number;
    info: string;
  }>;
  visibility_limits: string[];
}

export interface GeneratedReportResponse {
  report_type: string;
  generated_at_utc: string;
  from: string;
  to: string;
  row_count: number;
  columns: Array<{ key: string; label: string }>;
  rows: Array<Record<string, unknown>>;
}

export interface OverviewTopUsageApp {
  app_id: number | null;
  name: string;
  category: string;
  bytes_rx: number;
  bytes_tx: number;
  share_pct: number;
  flows: number;
  blocked_flows: number;
  clients: number;
  top_sites?: Array<{
    site: string;
    bytes_total: number;
    share_pct: number;
  }>;
}

export interface OverviewTopUsageUser {
  client_id: string;
  mac: string;
  name: string;
  ip: string | null;
  network: string | null;
  bytes_rx: number;
  bytes_tx: number;
  share_pct: number;
  flows: number;
  blocked_flows: number;
  top_app: string;
}

export interface OverviewTopUsageResponse {
  from: string;
  to: string;
  resolution: "flow" | "hourly_rollup" | "unavailable";
  bucket_seconds: number;
  metric: "total" | "rx" | "tx";
  coverage: {
    flow_bytes: number | null;
    wan_bytes: number | null;
    flow_coverage_pct: number | null;
  };
  totals: {
    bytes_rx: number | null;
    bytes_tx: number | null;
  };
  networks: Array<{ id: string; vlan_id: number | null; name: string }>;
  applications: OverviewTopUsageApp[];
  other_applications: { bytes_rx: number; bytes_tx: number; share_pct: number };
  app_series: {
    buckets: string[];
    series: Array<{ app_id: number | null; name: string; bytes: number[] }>;
  };
  users_restricted: boolean;
  users: OverviewTopUsageUser[] | null;
  other_users: { bytes_rx: number; bytes_tx: number; share_pct: number } | null;
  user_series: {
    buckets: string[];
    series: Array<{ client_id: string; name?: string; bytes: number[] }>;
  } | null;
  user_app_matrix: {
    users: Array<{ client_id: string; name: string }>;
    apps: Array<{ app_id: number | null; name: string; appKey?: string }>;
    bytes: number[][];
  } | null;
}

export interface OverviewTopUsageUserDetailResponse {
  client_id: string;
  resolution: "flow" | "hourly_rollup" | "unavailable";
  from: string;
  to: string;
  user: {
    client_id: string;
    mac: string;
    name: string;
    ip: string | null;
    network: string | null;
    vlan_id: number | null;
    bytes_rx: number;
    bytes_tx: number;
    flows: number;
    blocked_flows: number;
  } | null;
  buckets: string[];
  series: {
    bytes_rx: number[];
    bytes_tx: number[];
  };
  app_mix: Array<{
    app_id: number | null;
    name: string;
    category: string;
    bytes_rx: number;
    bytes_tx: number;
    share_pct: number;
    flows: number;
  }>;
  hour_heatmap: Array<{
    day: string;
    hour: number;
    bytes_rx: number;
    bytes_tx: number;
    total_bytes: number;
  }>;
  top_destinations: Array<{
    destination: string;
    bytes_rx: number;
    bytes_tx: number;
    flows: number;
    blocked_flows: number;
  }>;
}

export interface AdminOverviewResponse {
  controller_id?: string | null;
  db_size_bytes: number | null;
  capture_storage_bytes: number;
  managed_devices_count?: number;
  managed_devices_enabled?: number;
  managed_devices_health?: Array<ManagedDevice & {
    runtime_active?: boolean;
    collector?: Record<string, unknown> | null;
    inventory?: Record<string, unknown> | null;
    flows?: Record<string, unknown> | null;
  }> | null;
  table_counts: Record<string, number>;
  collectors: Array<{
    id: string;
    name: string;
    interval_sec: number;
    running: boolean;
  }>;
  retention_policies: {
    traffic_flows_days: number;
    traffic_flows_max_rows: number;
    packet_captures_days: number;
    packet_captures_max_bytes: number;
    packet_captures_max_file_bytes: number;
  };
  audit_events: Array<{
    audit_id: number;
    session_id: string | null;
    action: string;
    actor: string;
    detail: string | null;
    created_at_utc: string;
  }>;
}

export interface PerformanceDiagnosticsResponse {
  slow_threshold_ms: number;
  routes: Array<{
    route: string;
    count: number;
    p50_ms: number;
    p95_ms: number;
    avg_db_ms: number;
    avg_unifi_ms: number;
    avg_serialize_ms: number;
    cache_hit_pct: number;
    last_bytes: number;
    last_status: number;
  }>;
  cache: {
    entries: number;
    max_entries: number;
    in_flight: number;
    hits: number;
    misses: number;
    coalesced: number;
    errors_skipped: number;
    hit_rate_pct: number;
  } | null;
  event_loop: {
    mean_ms: number | null;
    p95_ms: number | null;
    max_ms: number | null;
  };
  slow_requests: Array<{
    recorded_at: string;
    route: string;
    total_ms: number;
    db_ms: number;
    unifi_ms: number;
    serialize_ms: number;
    cache_status: string;
    status_code: number;
  }>;
  sqlite: {
    journal_mode: string | null;
    synchronous: number | null;
  };
}

export type DomainConfidenceLevel = "HIGH" | "MEDIUM" | "LOW" | "UNKNOWN";

export type DomainEvidenceType =
  | "HTTP_HOST_OBSERVED"
  | "TLS_SNI_OBSERVED"
  | "FLOW_CONFIRMED"
  | "DNS_OBSERVED"
  | "AMBIGUOUS"
  | "ENCRYPTED_OR_UNOBSERVED"
  | "IP_ONLY";

export type UnknownReasonCode =
  | "UNKNOWN_APPLICATION_DOMAIN_KNOWN"
  | "UNKNOWN_DOMAIN_FLOW_ONLY"
  | "UNKNOWN_DPI_SIGNATURE"
  | "ENCRYPTED_OR_UNOBSERVED"
  | "AMBIGUOUS_DOMAIN_MATCH"
  | "INSUFFICIENT_CLIENT_ATTRIBUTION";

export interface WebsitesSummaryResponse {
  denominator_definition: string;
  observed_domains: number;
  flow_confirmed_domains: number;
  dns_only_domains: number;
  unclassified_domains: number;
  distinct_clients: number;
  eligible_flows: number;
  covered_flows: number;
  domain_coverage_pct: number | null;
  eligible_bytes: number;
  covered_bytes: number;
  domain_byte_coverage_pct: number | null;
  unknown_flows_with_domain: number;
  unknown_flows_without_domain: number;
  ambiguous_flows: number;
  encrypted_unobserved_flows: number;
}

export interface WebsiteAggregateRow {
  domain: string;
  site_id: string;
  first_seen_utc: string;
  last_seen_utc: string;
  observation_count: number;
  confirmed_flow_count: number;
  dns_only_count: number;
  distinct_client_count: number;
  correlated_rx_bytes: number;
  correlated_tx_bytes: number;
  total_bytes: number;
  app_id: number | null;
  app_name: string | null;
  category_id: number | null;
  category_name: string | null;
  strongest_evidence: DomainEvidenceType | string;
  confidence: DomainConfidenceLevel | string;
  is_ambiguous: boolean;
  rule_id: number | null;
  is_classified: boolean;
}

export interface WebsitesListResponse {
  total: number;
  page: number;
  page_size: number;
  rows: WebsiteAggregateRow[];
}

export interface WebsiteDetailResponse {
  domain: string;
  aggregate: WebsiteAggregateRow;
  matched_rule: {
    rule_id: number;
    domain_pattern: string;
    app_id: number;
    app_name: string;
    category_id: number;
    category_name: string;
  } | null;
  endpoint_ips: Array<{
    dst_ip: string;
    observations: number;
    last_seen_utc: string;
  }>;
  ambiguity_domains: string[];
  visibility_note: string;
  timeline: Array<{
    observation_id: string;
    observed_at_utc: string;
    evidence_type: string;
    evidence_source: string;
    confidence: string;
    is_ambiguous: boolean;
    client_id: string | null;
    client_name: string | null;
    src_ip: string | null;
    dst_ip: string | null;
    dst_port: number | null;
    protocol: string | null;
    dns_qtype: string | null;
    dns_ttl_sec: number | null;
    tls_version: string | null;
    flow_id: string | null;
    rx_bytes: number;
    tx_bytes: number;
  }>;
  clients: WebsiteClientsResponse["rows"] | null;
}

export interface WebsiteClientsResponse {
  total: number;
  page: number;
  page_size: number;
  rows: Array<{
    client_id: string;
    client_mac: string | null;
    client_name: string;
    client_ip: string | null;
    vlan_id: number | null;
    network_name: string | null;
    first_seen_utc: string;
    last_seen_utc: string;
    observation_count: number;
    confirmed_flow_count: number;
    dns_only_count: number;
    rx_bytes: number;
    tx_bytes: number;
    total_bytes: number;
    confidence: string;
    strongest_evidence: string;
  }>;
}

export interface ClientWebsitesResponse {
  client: {
    client_id: string;
    mac: string;
    name: string;
    vlan_id: number | null;
  };
  total: number;
  page: number;
  page_size: number;
  rows: WebsiteAggregateRow[];
}

export interface UnknownTrafficSummaryResponse {
  total_unknown_flows: number;
  total_unknown_bytes: number;
  reasons: Array<{
    reason_code: UnknownReasonCode | string;
    flow_count: number;
    rx_bytes: number;
    tx_bytes: number;
    total_bytes: number;
    share_pct: number;
  }>;
  top_ports: Array<{
    dst_port: number | null;
    protocol: string | null;
    flow_count: number;
    total_bytes: number;
    with_domain: number;
  }>;
  unresolved_dpi: Array<{
    app_id: number;
    app_name: string | null;
    flow_count: number;
    total_bytes: number;
  }>;
  top_clients: Array<{
    client_id: string;
    client_mac: string | null;
    client_name: string;
    flow_count: number;
    total_bytes: number;
    with_domain: number;
  }> | null;
}

export interface UnknownFlowRow {
  flow_id: string;
  observed_at_utc: string;
  site_id: string;
  client_id: string | null;
  client_mac: string | null;
  client_ip: string | null;
  client_name: string;
  vlan_id: number | null;
  network_name: string | null;
  reason_code: UnknownReasonCode | string;
  dst_ip: string | null;
  dst_port: number | null;
  protocol: string | null;
  app_id: number | null;
  app_name: string | null;
  normalized_domain: string | null;
  evidence_type: string;
  confidence: string;
  rx_bytes: number;
  tx_bytes: number;
  total_bytes: number;
}

export interface UnknownTrafficFlowsResponse {
  total: number;
  page: number;
  page_size: number;
  rows: UnknownFlowRow[];
}

export interface DomainVisibilityDiagnosticsResponse {
  counts: {
    domain_observations: number;
    domain_aggregates: number;
    unknown_flow_classifications: number;
    client_ip_history: number;
    rule_audit_events: number;
    unmatched_dns_observations: number;
    ambiguous_flows: number;
    ip_attribution_misses: number;
  };
  evidence_breakdown: Array<{ evidence_type: string; count: number }>;
  dns_source: {
    configured: boolean;
    resolver_type: string;
    running: boolean;
    last_run: {
      status: string;
      started_at_utc: string;
      finished_at_utc: string | null;
      events_received: number;
      events_deduplicated: number;
      events_rejected: number;
      error_message: string | null;
    } | null;
    recent_runs: Array<Record<string, unknown>>;
  };
  packet_metadata_source: {
    sessions: number;
    indexed_dns_tls_http_frames: number;
    capture_dir_configured: boolean;
  };
  retention: {
    domain_observations_days: number;
    client_ip_history_days: number;
  };
  visibility_limitations: string[];
}

export interface PromoteDomainRuleResponse {
  rule: {
    rule_id: number;
    domain_pattern: string;
    app_id: number;
    app_name: string;
    category_id: number;
    category_name: string;
  };
  reclassified_flows: number;
  precedence_note: string;
  conflict_warning: { type: string; existing_rule: Record<string, unknown> } | null;
}

export type ManagedDeviceStatus =
  | "healthy"
  | "degraded"
  | "unreachable"
  | "auth_failed"
  | "disabled"
  | "unknown";

export interface ManagedDevice {
  id: string;
  name: string;
  description: string | null;
  base_url: string;
  api_type: string;
  site_id: string;
  local_base_url: string | null;
  local_user: string | null;
  verify_tls: string;
  cert_fingerprint: string | null;
  has_api_key: boolean;
  has_local_credentials: boolean;
  enabled: boolean;
  is_default: boolean;
  connection_status: ManagedDeviceStatus;
  last_successful_connection_at: string | null;
  last_tested_at: string | null;
  last_latency_ms: number | null;
  last_error_at: string | null;
  last_error_summary: string | null;
  last_error_category: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ManagedDeviceConnectionTestResult {
  ok: boolean;
  status: ManagedDeviceStatus;
  latency_ms: number;
  sites_detected: number;
  tested_at: string;
  error_category: string | null;
  error_summary: string | null;
}

export interface ManagedDeviceAuditRow {
  audit_id: number;
  controller_id: string;
  actor: string;
  action: string;
  summary: string;
  before_json: string | null;
  after_json: string | null;
  created_at_utc: string;
}

export interface ManagedDeviceSyncResult {
  controller_id: string;
  ok: boolean;
  duration_ms: number;
  errors: string[];
}
