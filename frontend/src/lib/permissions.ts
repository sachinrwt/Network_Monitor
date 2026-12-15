export type Role =
  | "viewer"
  | "network_operator"
  | "investigator"
  | "security_analyst"
  | "administrator"
  | "auditor";

export type Permission =
  | "view_overview"
  | "view_network"
  | "view_endpoint"
  | "view_dns_metadata"
  | "view_packet_headers"
  | "view_packet_payload"
  | "export_pcap"
  | "manage_alerts"
  | "manage_capture_policy"
  | "manage_users"
  | "manage_devices"
  | "view_audit";

export const ROLE_LABELS: Record<Role, string> = {
  viewer: "Viewer",
  network_operator: "Network Operator",
  investigator: "Investigator",
  security_analyst: "Security Analyst",
  administrator: "Administrator",
  auditor: "Auditor",
};

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: ["view_overview"],
  network_operator: ["view_overview", "view_network", "view_dns_metadata"],
  investigator: [
    "view_overview",
    "view_network",
    "view_dns_metadata",
    "view_packet_headers",
    "export_pcap",
  ],
  security_analyst: [
    "view_overview",
    "view_network",
    "view_endpoint",
    "view_dns_metadata",
    "view_packet_headers",
    "manage_alerts",
  ],
  administrator: [
    "view_overview",
    "view_network",
    "view_endpoint",
    "view_dns_metadata",
    "manage_capture_policy",
    "manage_users",
    "manage_devices",
    "view_audit",
    // Note: per spec Sec. 9, Administrator has no automatic blanket permission to inspect packet payloads.
  ],
  auditor: ["view_overview", "view_audit"],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function canViewTopUsageUsers(role: Role): boolean {
  return role === "investigator" || role === "administrator";
}
