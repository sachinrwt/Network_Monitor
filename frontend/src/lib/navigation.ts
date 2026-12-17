import type React from "react";
import {
  Activity,
  ArrowLeftRight,
  BarChart3,
  Compass,
  Cpu,
  FileSearch,
  FileSpreadsheet,
  Gauge,
  Globe,
  HelpCircle,
  KeyRound,
  Laptop,
  LayoutDashboard,
  LayoutGrid,
  MessagesSquare,
  Network,
  PieChart,
  Radio,
  Router,
  ScrollText,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  Users,
} from "lucide-react";
import type { Permission } from "@/lib/permissions";

export interface NavItem {
  id: string;
  label: string;
  to: string;
  groupId: string;
  icon: React.ComponentType<{ className?: string }>;
  permission?: Permission | Permission[];
  /** Explicit exact paths and `:param` patterns owned exclusively by this destination. */
  matchPatterns: string[];
}

export interface NavGroup {
  id: string;
  title: string;
  items: NavItem[];
}

export interface PageTabItem {
  label: string;
  to: string;
  permission?: Permission | Permission[];
}

/**
 * Single centralized navigation architecture (Phase 9).
 * - Consolidates overlapping Phase 1-8 entries into canonical destinations.
 * - Eliminates duplicate labels ("Topology" appeared twice) and phase tags.
 * - Preserves all direct routes/bookmarks via explicit `matchPatterns`.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: "overview",
    title: "Overview",
    items: [
      {
        id: "dashboard",
        label: "Dashboard",
        to: "/",
        groupId: "overview",
        icon: LayoutDashboard,
        permission: "view_overview",
        matchPatterns: ["/"],
      },
      {
        id: "live-monitor",
        label: "Live Monitor",
        to: "/live",
        groupId: "overview",
        icon: Activity,
        permission: "view_overview",
        matchPatterns: ["/live"],
      },
      {
        id: "top-usage",
        label: "Top Applications & Users",
        to: "/overview/top-usage",
        groupId: "overview",
        icon: PieChart,
        permission: "view_overview",
        matchPatterns: ["/overview/top-usage"],
      },
    ],
  },
  {
    id: "network",
    title: "Network",
    items: [
      {
        id: "devices",
        label: "Devices",
        to: "/inventory/devices",
        groupId: "network",
        icon: Router,
        permission: "view_network",
        matchPatterns: [
          "/inventory/devices",
          "/inventory/devices/:id",
          "/inventory/devices/:id/ports",
          "/network/devices",
          "/devices/history",
        ],
      },
      {
        id: "clients",
        label: "Clients",
        to: "/network/clients",
        groupId: "network",
        icon: Laptop,
        permission: "view_client_details",
        matchPatterns: [
          "/network/clients",
          "/inventory/clients",
          "/traffic/clients",
          "/traffic/clients/:id",
        ],
      },
      {
        id: "vlans-networks",
        label: "VLANs & Networks",
        to: "/inventory/vlans",
        groupId: "network",
        icon: Network,
        permission: "view_network",
        matchPatterns: ["/inventory/vlans", "/inventory/networks", "/network/vlans"],
      },
      {
        id: "protocols",
        label: "Protocols & Services",
        to: "/network/protocols",
        groupId: "network",
        icon: Radio,
        permission: "view_network",
        matchPatterns: ["/network/protocols"],
      },
      {
        id: "controlled-changes",
        label: "Controlled Changes",
        to: "/network/changes",
        groupId: "network",
        icon: SlidersHorizontal,
        permission: "apply_changes",
        matchPatterns: ["/network/changes"],
      },
    ],
  },
  {
    id: "traffic",
    title: "Traffic",
    items: [
      {
        id: "traffic-overview",
        label: "Traffic Overview",
        to: "/traffic",
        groupId: "traffic",
        icon: Gauge,
        permission: "view_network",
        matchPatterns: ["/traffic"],
      },
      {
        id: "traffic-applications",
        label: "Applications & Categories",
        to: "/traffic/applications",
        groupId: "traffic",
        icon: LayoutGrid,
        permission: "view_network",
        matchPatterns: ["/traffic/applications"],
      },
      {
        id: "top-talkers",
        label: "Top Talkers",
        to: "/traffic/top-talkers",
        groupId: "traffic",
        icon: BarChart3,
        permission: "view_network",
        matchPatterns: ["/traffic/top-talkers"],
      },
      {
        id: "traffic-flows",
        label: "Traffic Flows",
        to: "/traffic/flows",
        groupId: "traffic",
        icon: ArrowLeftRight,
        permission: "view_network",
        matchPatterns: ["/traffic/flows"],
      },
    ],
  },
  {
    id: "investigation",
    title: "Investigation",
    items: [
      {
        id: "packet-analyzer",
        label: "Packet Analyzer",
        to: "/live/packets",
        groupId: "investigation",
        icon: FileSearch,
        permission: ["view_packet_headers", "manage_capture_policy"],
        matchPatterns: ["/live/packets"],
      },
      {
        id: "traffic-investigation",
        label: "WAN Investigation",
        to: "/investigation/traffic",
        groupId: "investigation",
        icon: SlidersHorizontal,
        permission: "view_network",
        matchPatterns: ["/investigation/traffic"],
      },
      {
        id: "dns-tls",
        label: "DNS & TLS",
        to: "/investigation/dns-tls",
        groupId: "investigation",
        icon: Globe,
        permission: "view_dns_metadata",
        matchPatterns: ["/investigation/dns-tls"],
      },
      {
        id: "websites",
        label: "Websites & Domains",
        to: "/investigation/websites",
        groupId: "investigation",
        icon: Compass,
        permission: "view_overview",
        matchPatterns: [
          "/investigation/websites",
          "/investigation/websites/:domain",
          "/clients/:clientId/websites",
        ],
      },
      {
        id: "conversations",
        label: "Conversations",
        to: "/investigation/conversations",
        groupId: "investigation",
        icon: MessagesSquare,
        permission: "view_network",
        matchPatterns: ["/investigation/conversations"],
      },
    ],
  },
  {
    id: "security",
    title: "Security",
    items: [
      {
        id: "firewall",
        label: "Firewall & Posture",
        to: "/security/firewall",
        groupId: "security",
        icon: ShieldCheck,
        permission: "view_network",
        matchPatterns: ["/security/firewall"],
      },
      {
        id: "alerts",
        label: "Security Alerts",
        to: "/security/alerts",
        groupId: "security",
        icon: ShieldAlert,
        permission: "view_overview",
        matchPatterns: ["/security/alerts"],
      },
      {
        id: "audit-log",
        label: "System & Audit Log",
        to: "/security/audit",
        groupId: "security",
        icon: ScrollText,
        permission: "view_overview",
        matchPatterns: ["/security/audit"],
      },
      {
        id: "endpoints",
        label: "Endpoint Inventory",
        to: "/endpoints",
        groupId: "security",
        icon: Cpu,
        permission: "view_endpoint",
        matchPatterns: ["/endpoints"],
      },
    ],
  },
  {
    id: "reports",
    title: "Reports",
    items: [
      {
        id: "reports",
        label: "Operational Reports",
        to: "/reports",
        groupId: "reports",
        icon: FileSpreadsheet,
        permission: "view_overview",
        matchPatterns: ["/reports"],
      },
    ],
  },
  {
    id: "administration",
    title: "Administration",
    items: [
      {
        id: "admin",
        label: "Administration & Governance",
        to: "/admin",
        groupId: "administration",
        icon: Settings,
        permission: "manage_users",
        matchPatterns: ["/admin"],
      },
      {
        id: "users-access",
        label: "Users & Access",
        to: "/admin/users",
        groupId: "administration",
        icon: Users,
        permission: "manage_users",
        matchPatterns: ["/admin/users"],
      },
      {
        id: "managed-devices",
        label: "Device Management",
        to: "/admin/devices",
        groupId: "administration",
        icon: Server,
        permission: "manage_devices",
        matchPatterns: ["/admin/devices", "/admin/devices/new"],
      },
      {
        id: "tamper-audit-log",
        label: "Audit Log",
        to: "/admin/audit",
        groupId: "administration",
        icon: ScrollText,
        permission: ["view_audit", "view_own_audit"],
        matchPatterns: ["/admin/audit"],
      },
      {
        id: "connect-unifi-guide",
        label: "Connect UniFi Guide",
        to: "/help/connect-unifi",
        groupId: "administration",
        icon: HelpCircle,
        permission: "manage_devices",
        matchPatterns: ["/help/connect-unifi"],
      },
      {
        id: "account-security",
        label: "Account & Security",
        to: "/account",
        groupId: "administration",
        icon: KeyRound,
        permission: "view_overview",
        matchPatterns: ["/account"],
      },
      {
        id: "diagnostics",
        label: "Diagnostics",
        to: "/diagnostics",
        groupId: "administration",
        icon: Stethoscope,
        permission: "view_overview",
        matchPatterns: [
          "/diagnostics",
          "/diagnostics/collector",
          "/diagnostics/traffic",
          "/diagnostics/inventory",
          "/diagnostics/performance",
        ],
      },
    ],
  },
];

export const DEVICE_SECTION_TABS: PageTabItem[] = [
  { label: "All Devices", to: "/inventory/devices", permission: "view_network" },
  { label: "Live Stats", to: "/network/devices", permission: "view_network" },
  { label: "Health History", to: "/devices/history", permission: "view_network" },
];

export const CLIENT_SECTION_TABS: PageTabItem[] = [
  { label: "Connected Clients", to: "/network/clients", permission: "view_client_details" },
  { label: "Port & AP Associations", to: "/inventory/clients", permission: "view_client_details" },
];

export const VLAN_SECTION_TABS: PageTabItem[] = [
  { label: "Tagged VLANs", to: "/inventory/vlans", permission: "view_network" },
  { label: "Controller Networks", to: "/inventory/networks", permission: "view_network" },
  { label: "Live VLAN Summary", to: "/network/vlans", permission: "view_network" },
];

export const DIAGNOSTICS_SECTION_TABS: PageTabItem[] = [
  { label: "Data Validation", to: "/diagnostics", permission: "view_overview" },
  { label: "Collector Health", to: "/diagnostics/collector", permission: "view_overview" },
  { label: "Traffic Diagnostics", to: "/diagnostics/traffic", permission: "view_network" },
  { label: "Inventory Diagnostics", to: "/diagnostics/inventory", permission: "view_network" },
  { label: "Performance", to: "/diagnostics/performance", permission: "view_overview" },
];

export const ADMIN_SECTION_TABS: PageTabItem[] = [
  { label: "Governance & Storage", to: "/admin", permission: "manage_users" },
  { label: "Users & Access", to: "/admin/users", permission: "manage_users" },
  { label: "Device Management", to: "/admin/devices", permission: "manage_devices" },
  { label: "Audit Log", to: "/admin/audit", permission: ["view_audit", "view_own_audit"] },
  { label: "Connect UniFi Guide", to: "/help/connect-unifi", permission: "manage_devices" },
];

export function normalizePathname(rawPath: string): string {
  const withoutQueryOrHash = (rawPath || "/").split("?")[0].split("#")[0];
  const collapsed = withoutQueryOrHash.replace(/\/{2,}/g, "/");
  if (collapsed.length > 1 && collapsed.endsWith("/")) {
    return collapsed.slice(0, -1);
  }
  return collapsed || "/";
}

export function isItemPermitted(
  item: Pick<NavItem, "permission">,
  can?: (permission: Permission) => boolean
): boolean {
  if (!can || !item.permission) return true;
  return Array.isArray(item.permission)
    ? item.permission.some((p) => can(p))
    : can(item.permission);
}

function matchPattern(pattern: string, normalizedPath: string): boolean {
  const normPattern = normalizePathname(pattern);
  if (!normPattern.includes(":")) {
    return normPattern === normalizedPath;
  }
  const patSegs = normPattern.split("/").filter(Boolean);
  const pathSegs = normalizedPath.split("/").filter(Boolean);
  if (patSegs.length !== pathSegs.length) return false;
  return patSegs.every((seg, idx) => seg.startsWith(":") || seg === pathSegs[idx]);
}

/**
 * Deterministic single-item route resolver:
 * 1. Exact matches run first across all items.
 * 2. Parameterized patterns run second.
 * 3. Returns at most one permitted canonical NavItem, or null for unknown/restricted routes.
 */
export function resolveActiveNavItem(
  pathname: string,
  can?: (permission: Permission) => boolean
): NavItem | null {
  const normalized = normalizePathname(pathname);
  const allItems = NAV_GROUPS.flatMap((g) => g.items);

  for (const item of allItems) {
    if (!isItemPermitted(item, can)) continue;
    if (item.matchPatterns.some((pat) => !pat.includes(":") && matchPattern(pat, normalized))) {
      return item;
    }
  }

  for (const item of allItems) {
    if (!isItemPermitted(item, can)) continue;
    if (item.matchPatterns.some((pat) => pat.includes(":") && matchPattern(pat, normalized))) {
      return item;
    }
  }

  return null;
}

export function validateNavigationConfig(groups: NavGroup[] = NAV_GROUPS): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const seenDestinations = new Set<string>();
  const seenPatterns = new Map<string, string>();

  for (const group of groups) {
    for (const item of group.items) {
      if (seenIds.has(item.id)) {
        errors.push(`Duplicate nav item id: ${item.id}`);
      }
      seenIds.add(item.id);

      const dest = normalizePathname(item.to);
      if (seenDestinations.has(dest)) {
        errors.push(`Duplicate canonical destination: ${dest}`);
      }
      seenDestinations.add(dest);

      if (item.groupId !== group.id) {
        errors.push(`Item ${item.id} groupId (${item.groupId}) mismatches group ${group.id}`);
      }

      if (!item.matchPatterns.some((pat) => matchPattern(pat, dest))) {
        errors.push(`Item ${item.id} destination ${dest} is not matched by its own matchPatterns`);
      }

      for (const pat of item.matchPatterns) {
        const normPat = normalizePathname(pat);
        const owner = seenPatterns.get(normPat);
        if (owner && owner !== item.id) {
          errors.push(`Overlapping matchPattern ${normPat} claimed by ${owner} and ${item.id}`);
        }
        seenPatterns.set(normPat, item.id);
      }
    }
  }

  return errors;
}
