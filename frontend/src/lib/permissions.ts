export type Role = "admin" | "network_engineer" | "viewer";

export type Permission =
  | "view_overview"
  | "view_network"
  | "view_client_details"
  | "view_endpoint"
  | "view_dns_metadata"
  | "view_packet_headers"
  | "view_packet_payload"
  | "export_pcap"
  | "manage_alerts"
  | "apply_changes"
  | "manage_capture_policy"
  | "manage_users"
  | "manage_devices"
  | "view_audit"
  | "view_own_audit"
  | "manage_settings"
  | "export_reports"
  | "export_aggregate";

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Admin",
  network_engineer: "Network Engineer",
  viewer: "Viewer",
};

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  viewer: ["view_overview", "view_network", "export_aggregate"],
  network_engineer: [
    "view_overview",
    "view_network",
    "view_client_details",
    "view_endpoint",
    "view_dns_metadata",
    "view_packet_headers",
    "export_pcap",
    "manage_alerts",
    "apply_changes",
    "view_own_audit",
    "export_reports",
  ],
  admin: [
    "view_overview",
    "view_network",
    "view_client_details",
    "view_endpoint",
    "view_dns_metadata",
    "view_packet_headers",
    "export_pcap",
    "manage_alerts",
    "apply_changes",
    "manage_capture_policy",
    "manage_users",
    "manage_devices",
    "view_audit",
    "view_own_audit",
    "manage_settings",
    "export_reports",
  ],
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return (ROLE_PERMISSIONS[role] ?? []).includes(permission);
}

export function canViewTopUsageUsers(role: Role, viewerSeesClientNames = false): boolean {
  return role === "network_engineer" || role === "admin" || (role === "viewer" && viewerSeesClientNames);
}

export function normalizeLegacyRole(raw: string): Role {
  const lower = String(raw || "").trim().toLowerCase();
  if (lower === "admin" || lower === "administrator") return "admin";
  if (
    lower === "network_engineer" ||
    lower === "investigator" ||
    lower === "network_operator" ||
    lower === "security_analyst" ||
    lower === "auditor"
  ) {
    return "network_engineer";
  }
  return "viewer";
}
