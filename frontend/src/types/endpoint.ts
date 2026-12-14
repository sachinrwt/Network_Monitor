export interface EndpointRecord {
  id: string;
  hostname: string;
  os: string;
  os_version: string;
  agent_version: string;
  status: "online" | "stale" | "unhealthy" | "agent_missing";
  last_check_in: string | null;
  cpu_pct: number | null;
  mem_pct: number | null;
  disk_pct: number | null;
  av_enabled: boolean | null;
  patches_pending: number | null;
  mapped_client_id: string | null;
  mapping_confidence: "exact_mac" | "ip_lease" | "unmapped";
}
