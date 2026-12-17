import type { ApiResponse, TimeRangePreset } from "@/types/api";
import type {
  AdminOverviewResponse,
  AlertItem,
  AlertRuleRow,
  ApplicationTrafficRow,
  CategoryTrafficRow,
  CollectionRunRecord,
  CollectorHealth,
  ConversationRecord,
  DashboardTopAppsResponse,
  DashboardTopClientsResponse,
  DeviceHistoryPoint,
  DeviceStatusTransition,
  DeviceUplinkTrafficRow,
  DnsTlsMetadataResponse,
  FlowDiagnosticsResponse,
  GeneratedReportResponse,
  HistoryOverviewResponse,
  HistoryRange,
  InventoryChangeRow,
  InventoryClientRow,
  InventoryDeviceRow,
  InventoryDiagnosticsResponse,
  InventoryNetworkRow,
  InventorySummaryResponse,
  LldpNeighborRow,
  NetworkClient,
  NetworkVlan,
  OverviewSummary,
  OverviewTopUsageResponse,
  OverviewTopUsageUserDetailResponse,
  PerformanceDiagnosticsResponse,
  PromoteDomainRuleResponse,
  ProtocolBreakdownResponse,
  ManagedDevice,
  ManagedDeviceAuditRow,
  ManagedDeviceConnectionTestResult,
  ManagedDeviceSyncResult,
  UnknownTrafficFlowsResponse,
  UnknownTrafficSummaryResponse,
  WebsiteClientsResponse,
  WebsiteDetailResponse,
  WebsitesListResponse,
  WebsitesSummaryResponse,
  ClientWebsitesResponse,
  DomainVisibilityDiagnosticsResponse,
  SecurityPostureResponse,
  SiteInfo,
  SwitchPortRow,
  SystemLogEventRow,
  ThroughputPoint,
  TopTalkerRow,
  TopologyResponse,
  TrafficDiagnosticsResponse,
  TrafficFlowRow,
  TrafficInvestigationResponse,
  TrafficOverviewResponse,
  UniFiDevice,
  ValidationReport,
} from "@/types/network";
import type {
  CaptureCapabilitiesResponse,
  CaptureSessionRow,
  PacketAuditEventRow,
  PacketDetail,
  PacketSummary,
} from "@/types/packet";
import {
  buildMeta,
  getMockAdminOverview,
  getMockCaptureCapabilities,
  getMockCollectorHealth,
  getMockDashboardTopApps,
  getMockDashboardTopClients,
  getMockDeviceHistory,
  getMockDnsTlsMetadata,
  getMockFlowDiagnostics,
  getMockHistoryOverview,
  getMockInventoryDiagnostics,
  getMockInventorySummary,
  getMockOverview,
  getMockOverviewTopUsage,
  getMockOverviewTopUsageUserDetail,
  getMockPacketDetail,
  getMockPerformanceDiagnostics,
  getMockWebsitesSummary,
  getMockWebsitesList,
  getMockWebsiteDetail,
  getMockClientWebsites,
  getMockUnknownTrafficSummary,
  getMockUnknownTrafficFlows,
  getMockDomainVisibilityDiagnostics,
  getMockManagedDevices,
  getMockSelectedDevicePreference,
  setMockSelectedDevicePreference,
  createMockManagedDevice,
  updateMockManagedDevice,
  replaceMockManagedCredential,
  testMockManagedConnection,
  syncMockManagedDevice,
  deactivateMockManagedDevice,
  getMockManagedDeviceAudit,
  getMockProtocolBreakdown,
  getMockReport,
  getMockSecurityPosture,
  getMockTimeseries,
  getMockTrafficDiagnostics,
  getMockTrafficInvestigation,
  getMockTrafficOverview,
  getMockValidation,
  MOCK_ALERT_RULES,
  MOCK_ALERTS,
  MOCK_CAPTURE_SESSIONS,
  MOCK_CLIENTS,
  MOCK_CONVERSATIONS,
  MOCK_DEVICES,
  MOCK_INVENTORY_CHANGES,
  MOCK_INVENTORY_CLIENTS,
  MOCK_INVENTORY_DEVICES,
  MOCK_INVENTORY_NETWORKS,
  MOCK_INVENTORY_PORTS,
  MOCK_PACKET_AUDIT,
  MOCK_PACKETS,
  MOCK_SITES,
  MOCK_SYSLOG_EVENTS,
  MOCK_TOPOLOGY,
  MOCK_TRAFFIC_FLOWS,
  MOCK_VLANS,
} from "./mock-data";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";
const USE_MOCKS = (import.meta.env.VITE_USE_MOCKS ?? "true") !== "false";

let currentAuthHeaders: { role: string; actor: string } = {
  role: "network_engineer",
  actor: "netops",
};

let currentCsrfToken: string | null = null;

let currentManagedDeviceId: string | null = null;

export function setClientAuthHeaders(role: string, actor: string) {
  currentAuthHeaders = { role, actor };
}

export function setClientCsrfToken(token: string | null) {
  currentCsrfToken = token && token.trim() ? token.trim() : null;
}

export function setClientManagedDeviceId(id: string | null) {
  currentManagedDeviceId = id && id.trim() ? id.trim() : null;
}

export function getClientManagedDeviceId(): string | null {
  return currentManagedDeviceId;
}

function appendManagedDeviceQuery(path: string, deviceId: string | null): string {
  if (!deviceId) return path;
  const [pathname, rawQuery = ""] = path.split("?");
  const qs = new URLSearchParams(rawQuery);
  if (!qs.has("managedDeviceId")) {
    qs.set("managedDeviceId", deviceId);
  }
  const queryStr = qs.toString();
  return queryStr ? `${pathname}?${queryStr}` : pathname;
}

async function fetchJson<T>(
  path: string,
  init?: RequestInit,
  options: { scope?: "device" | "global"; managedDeviceId?: string | null } = {}
): Promise<T> {
  const scope = options.scope ?? "device";
  const effectiveDeviceId =
    scope === "device" ? (options.managedDeviceId ?? currentManagedDeviceId) : null;
  const targetPath =
    scope === "device" ? appendManagedDeviceQuery(path, effectiveDeviceId) : path;

  const method = String(init?.method || "GET").toUpperCase();
  const res = await fetch(`${API_BASE}${targetPath}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "X-User-Role": currentAuthHeaders.role,
      "X-Actor-Name": currentAuthHeaders.actor,
      ...(method !== "GET" && currentCsrfToken ? { "X-CSRF-Token": currentCsrfToken } : {}),
      ...(effectiveDeviceId ? { "X-Managed-Device-Id": effectiveDeviceId } : {}),
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) detail = errBody.error;
    } catch {
      // ignore non-JSON error body
    }
    throw new Error(`API ${res.status}: ${detail}`);
  }
  return (await res.json()) as T;
}

export const apiClient = {
  async getSites(): Promise<ApiResponse<SiteInfo[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_SITES, meta: buildMeta("unifi_poller", "1h") };
    }
    return fetchJson<ApiResponse<SiteInfo[]>>("/networks/sites");
  },

  async getOverview(range: TimeRangePreset, siteId: string): Promise<ApiResponse<OverviewSummary>> {
    if (USE_MOCKS) {
      return {
        data: getMockOverview(siteId, currentManagedDeviceId),
        meta: buildMeta("unifi_poller + zeek", range),
      };
    }
    const qs = new URLSearchParams({ range, site_id: siteId });
    return fetchJson<ApiResponse<OverviewSummary>>(`/overview?${qs.toString()}`);
  },

  async getTimeseries(
    range: TimeRangePreset,
    siteId: string
  ): Promise<ApiResponse<ThroughputPoint[]>> {
    if (USE_MOCKS) {
      return {
        data: getMockTimeseries(range, siteId),
        meta: buildMeta("influxdb", range),
      };
    }
    const qs = new URLSearchParams({ range, site_id: siteId });
    return fetchJson<ApiResponse<ThroughputPoint[]>>(`/metrics/timeseries?${qs.toString()}`);
  },

  async getDevices(siteId: string): Promise<ApiResponse<UniFiDevice[]>> {
    if (USE_MOCKS) {
      const filtered = MOCK_DEVICES.filter((d) => siteId === "all" || d.site_id === siteId);
      return { data: filtered, meta: buildMeta("unifi_poller", "1h") };
    }
    const qs = new URLSearchParams({ site_id: siteId });
    return fetchJson<ApiResponse<UniFiDevice[]>>(`/devices?${qs.toString()}`);
  },

  async getClients(siteId: string): Promise<ApiResponse<NetworkClient[]>> {
    if (USE_MOCKS) {
      const filtered = MOCK_CLIENTS.filter((c) => siteId === "all" || c.site_id === siteId);
      return { data: filtered, meta: buildMeta("unifi_poller", "1h") };
    }
    const qs = new URLSearchParams({ site_id: siteId });
    return fetchJson<ApiResponse<NetworkClient[]>>(`/clients?${qs.toString()}`);
  },

  async getVlans(siteId: string): Promise<ApiResponse<NetworkVlan[]>> {
    if (USE_MOCKS) {
      const filtered = MOCK_VLANS.filter((v) => siteId === "all" || v.site_id === siteId);
      return { data: filtered, meta: buildMeta("unifi_poller", "1h") };
    }
    const qs = new URLSearchParams({ site_id: siteId });
    return fetchJson<ApiResponse<NetworkVlan[]>>(`/networks?${qs.toString()}`);
  },

  async getConversations(
    siteId: string,
    range: TimeRangePreset
  ): Promise<ApiResponse<ConversationRecord[]>> {
    if (USE_MOCKS) {
      const filtered = MOCK_CONVERSATIONS.filter((c) => siteId === "all" || c.site_id === siteId);
      return { data: filtered, meta: buildMeta("zeek", range) };
    }
    const qs = new URLSearchParams({ site_id: siteId, range });
    return fetchJson<ApiResponse<ConversationRecord[]>>(`/conversations?${qs.toString()}`);
  },

  async getAlerts(): Promise<ApiResponse<AlertItem[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_ALERTS, meta: buildMeta("alert_engine", "24h") };
    }
    return fetchJson<ApiResponse<AlertItem[]>>("/alerts");
  },

  async getPackets(displayFilter: string): Promise<ApiResponse<PacketSummary[]>> {
    if (USE_MOCKS) {
      const q = displayFilter.trim().toLowerCase();
      const filtered = !q
        ? MOCK_PACKETS
        : MOCK_PACKETS.filter(
            (p) =>
              (p.src ?? "").toLowerCase().includes(q) ||
              (p.dst ?? "").toLowerCase().includes(q) ||
              p.protocol.toLowerCase().includes(q) ||
              p.info.toLowerCase().includes(q)
          );
      return { data: filtered, meta: buildMeta("dumpcap_sensor", "live") };
    }
    const qs = new URLSearchParams({ filter: displayFilter });
    return fetchJson<ApiResponse<PacketSummary[]>>(`/captures/packets?${qs.toString()}`);
  },

  async getPacketDetail(packetId: string, canViewPayload: boolean): Promise<PacketDetail> {
    if (USE_MOCKS) {
      return getMockPacketDetail(packetId, canViewPayload);
    }
    return fetchJson<PacketDetail>(`/captures/packets/${encodeURIComponent(packetId)}`);
  },

  async getValidation(siteId: string): Promise<ApiResponse<ValidationReport>> {
    if (USE_MOCKS) {
      return {
        data: getMockValidation(siteId),
        meta: buildMeta("unifi_integration_v1", "1h"),
      };
    }
    const qs = new URLSearchParams({ site_id: siteId });
    return fetchJson<ApiResponse<ValidationReport>>(`/diagnostics/validation?${qs.toString()}`);
  },

  async getHistoryOverview(
    range: HistoryRange,
    siteId: string,
    deviceId?: string
  ): Promise<ApiResponse<HistoryOverviewResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockHistoryOverview(range, siteId),
        meta: buildMeta("sqlite_history", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId });
    if (deviceId) qs.set("deviceId", deviceId);
    return fetchJson<ApiResponse<HistoryOverviewResponse>>(`/history/overview?${qs.toString()}`);
  },

  async getDeviceHistory(
    range: HistoryRange,
    siteId: string,
    deviceId?: string
  ): Promise<ApiResponse<{ points: DeviceHistoryPoint[]; devices: UniFiDevice[] }>> {
    if (USE_MOCKS) {
      const mock = getMockDeviceHistory(siteId, deviceId);
      return {
        data: { points: mock.points, devices: mock.devices },
        meta: buildMeta("sqlite_history", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId });
    if (deviceId) qs.set("deviceId", deviceId);
    return fetchJson<ApiResponse<{ points: DeviceHistoryPoint[]; devices: UniFiDevice[] }>>(
      `/history/devices?${qs.toString()}`
    );
  },

  async getDeviceStatusHistory(
    range: HistoryRange,
    siteId: string,
    deviceId?: string
  ): Promise<ApiResponse<DeviceStatusTransition[]>> {
    if (USE_MOCKS) {
      const mock = getMockDeviceHistory(siteId, deviceId);
      return {
        data: mock.transitions,
        meta: buildMeta("sqlite_history", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId });
    if (deviceId) qs.set("deviceId", deviceId);
    return fetchJson<ApiResponse<DeviceStatusTransition[]>>(
      `/history/device-status?${qs.toString()}`
    );
  },

  async getCollectorHealth(): Promise<ApiResponse<CollectorHealth>> {
    if (USE_MOCKS) {
      return {
        data: getMockCollectorHealth().health,
        meta: buildMeta("collector_scheduler", "1h"),
      };
    }
    return fetchJson<ApiResponse<CollectorHealth>>("/diagnostics/collector");
  },

  async getCollectionHistory(limit = 50): Promise<ApiResponse<CollectionRunRecord[]>> {
    if (USE_MOCKS) {
      return {
        data: getMockCollectorHealth().runs,
        meta: buildMeta("sqlite_history", "1h"),
      };
    }
    return fetchJson<ApiResponse<CollectionRunRecord[]>>(
      `/diagnostics/collection-history?limit=${limit}`
    );
  },

  async getTrafficOverview(
    range: HistoryRange,
    siteId: string
  ): Promise<ApiResponse<TrafficOverviewResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockTrafficOverview(range, siteId),
        meta: buildMeta("sqlite_history", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId });
    return fetchJson<ApiResponse<TrafficOverviewResponse>>(`/traffic/overview?${qs.toString()}`);
  },

  async getTopTalkers(
    range: HistoryRange,
    siteId: string,
    direction: "both" | "rx" | "tx"
  ): Promise<
    ApiResponse<{
      clients: TopTalkerRow[];
      ap_uplinks: DeviceUplinkTrafficRow[];
      client_traffic_available: boolean;
      reason: string | null;
    }>
  > {
    if (USE_MOCKS) {
      const ov = getMockTrafficOverview(range, siteId);
      return {
        data: {
          clients: [],
          ap_uplinks: ov.ap_uplinks,
          client_traffic_available: false,
          reason: "Not available through current Official Integration API.",
        },
        meta: buildMeta("not_collected", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId, direction });
    return fetchJson(`/traffic/top-talkers?${qs.toString()}`);
  },

  async getApplicationTraffic(
    range: HistoryRange,
    siteId: string,
    search = ""
  ): Promise<
    ApiResponse<{
      applications: ApplicationTrafficRow[];
      categories: CategoryTrafficRow[];
      websites?: Array<{
        domain: string;
        app_name: string | null;
        category_name: string | null;
        rx_bytes: number;
        tx_bytes: number;
        total_bytes: number;
        client_count: number;
        flow_count: number;
      }>;
      custom_apps?: Array<{
        rule_id: number;
        domain_pattern: string;
        app_id: number;
        app_name: string;
        category_id: number;
        category_name: string;
        enabled: number;
      }>;
      usage_available: boolean;
      reason: string | null;
      catalog: {
        category_count: number;
        application_count: number;
        categories: Array<{ id: number; name: string; synced_at: string }>;
        applications: Array<{ id: number; name: string; synced_at: string }>;
      };
    }>
  > {
    if (USE_MOCKS) {
      return {
        data: {
          applications: [],
          categories: [],
          websites: [],
          custom_apps: [
            {
              rule_id: 1,
              domain_pattern: "sceh.eyesmartemr.in",
              app_id: 9001,
              app_name: "EyeSmart EMR (sceh.eyesmartemr.in)",
              category_id: 900,
              category_name: "Healthcare / Clinical",
              enabled: 1,
            },
          ],
          usage_available: false,
          reason:
            "DPI usage counters (stat/sitedpi, stat/stadpi) are not available through the Official Integration API.",
          catalog: {
            category_count: 2,
            application_count: 2,
            categories: [
              { id: 4, name: "Media streaming services", synced_at: new Date().toISOString() },
              { id: 6, name: "VoIP services", synced_at: new Date().toISOString() },
            ],
            applications: [
              { id: 100, name: "YouTube", synced_at: new Date().toISOString() },
              { id: 101, name: "Microsoft Teams", synced_at: new Date().toISOString() },
            ],
          },
        },
        meta: buildMeta("not_collected", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId, search });
    return fetchJson(`/traffic/applications?${qs.toString()}`);
  },

  async createCustomAppRule(payload: {
    domain_pattern: string;
    app_name: string;
    category_name: string;
  }): Promise<ApiResponse<Record<string, unknown>>> {
    if (USE_MOCKS) {
      return { data: { updated_flows: 0 }, meta: buildMeta("custom_application_rules", "1h") };
    }
    return fetchJson("/traffic/custom-apps", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async getClientTrafficDetail(
    clientId: string,
    range: HistoryRange,
    siteId: string
  ): Promise<
    ApiResponse<{
      client: {
        id: string;
        hostname: string;
        ip: string | null;
        mac: string | null;
        connection_type: string;
        vlan_id?: number | null;
        network_name?: string | null;
        associated_device?: string | null;
      } | null;
      series: Array<{
        timestamp: string;
        rx_bytes: number | null;
        tx_bytes: number | null;
        rx_delta_bytes: number | null;
        tx_delta_bytes: number | null;
        counter_reset: number;
      }>;
      flow_series?: Array<{
        timestamp: string;
        rx_delta_bytes: number;
        tx_delta_bytes: number;
        flow_count: number;
      }>;
      applications: ApplicationTrafficRow[];
      categories?: CategoryTrafficRow[];
      recent_flows?: TrafficFlowRow[];
      summary?: {
        has_counter_deltas: boolean;
        counter_samples: number;
        counter_rx_bytes: number | null;
        counter_tx_bytes: number | null;
        counter_resets: number;
        flow_rx_bytes: number;
        flow_tx_bytes: number;
        flow_count: number;
      };
      available: boolean;
      reason: string | null;
      clients_list: Array<{ id: string; hostname: string; ip: string | null }>;
    }>
  > {
    if (USE_MOCKS) {
      if (siteId === "branch-west") {
        return {
          data: {
            client: {
              id: clientId,
              hostname: "pacs-archive-01",
              ip: "10.10.20.14",
              mac: "00:1b:21:aa:44:10",
              connection_type: "wired",
            },
            series: [],
            flow_series: [],
            applications: [],
            categories: [],
            recent_flows: [],
            available: false,
            reason: "Per-client byte counters and DPI usage are not collected for this site.",
            clients_list: [{ id: "cli-01", hostname: "pacs-archive-01", ip: "10.10.20.14" }],
          },
          meta: buildMeta("not_collected", range === "30d" ? "7d" : range),
        };
      }
      const now = Date.now();
      return {
        data: {
          client: {
            id: clientId === "first" ? "00:1b:21:aa:44:10" : clientId,
            hostname: "pacs-archive-01",
            ip: "10.10.20.14",
            mac: "00:1b:21:aa:44:10",
            connection_type: "wired",
            vlan_id: 20,
            network_name: "Clinical-Imaging",
            associated_device: "Core-USW-Pro-48-PoE",
          },
          series: [
            {
              timestamp: new Date(now - 120_000).toISOString(),
              rx_bytes: 5_000_000,
              tx_bytes: 1_000_000,
              rx_delta_bytes: 250_000,
              tx_delta_bytes: 50_000,
              counter_reset: 0,
            },
            {
              timestamp: new Date(now - 60_000).toISOString(),
              rx_bytes: 5_420_000,
              tx_bytes: 1_120_000,
              rx_delta_bytes: 420_000,
              tx_delta_bytes: 120_000,
              counter_reset: 0,
            },
          ],
          flow_series: [
            {
              timestamp: new Date(now - 60_000).toISOString(),
              rx_delta_bytes: 390_000,
              tx_delta_bytes: 95_000,
              flow_count: 14,
            },
          ],
          applications: [
            {
              app_id: 195,
              app_name: "Google Services",
              category_name: "Web / Cloud",
              rx_bytes: 400_000,
              tx_bytes: 90_000,
              total_bytes: 490_000,
              client_count: 1,
              flow_count: 12,
              share_pct: 80.0,
            },
          ],
          categories: [
            { category_id: 20, category_name: "Web / Cloud", rx_bytes: 400_000, tx_bytes: 90_000, total_bytes: 490_000 },
          ],
          recent_flows: MOCK_TRAFFIC_FLOWS,
          summary: {
            has_counter_deltas: true,
            counter_samples: 2,
            counter_rx_bytes: 670_000,
            counter_tx_bytes: 170_000,
            counter_resets: 0,
            flow_rx_bytes: 390_000,
            flow_tx_bytes: 95_000,
            flow_count: 14,
          },
          available: true,
          reason: null,
          clients_list: [{ id: "00:1b:21:aa:44:10", hostname: "pacs-archive-01", ip: "10.10.20.14" }],
        },
        meta: buildMeta("v2_clients_active_counters + unifi_v2_traffic_flows", range === "30d" ? "7d" : range),
      };
    }
    const qs = new URLSearchParams({ range, siteId });
    return fetchJson(`/traffic/clients/${encodeURIComponent(clientId)}?${qs.toString()}`);
  },

  async getTrafficDiagnostics(
    siteId: string
  ): Promise<ApiResponse<TrafficDiagnosticsResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockTrafficDiagnostics(siteId),
        meta: buildMeta("unifi_integration_v1", "1h"),
      };
    }
    const qs = new URLSearchParams({ siteId });
    return fetchJson<ApiResponse<TrafficDiagnosticsResponse>>(
      `/diagnostics/traffic?${qs.toString()}`
    );
  },

  // ---- Phase 5 Inventory APIs ----

  async getInventorySummary(site = "all"): Promise<ApiResponse<InventorySummaryResponse>> {
    if (USE_MOCKS) {
      return { data: getMockInventorySummary(), meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson(`/inventory/summary?site=${encodeURIComponent(site)}`);
  },

  async getInventoryDevices(filters: {
    site?: string;
    role?: string;
    online?: string;
    vlan?: string;
  } = {}): Promise<ApiResponse<InventoryDeviceRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_INVENTORY_DEVICES, meta: buildMeta("unifi_local_controller", "1h") };
    }
    const qs = new URLSearchParams();
    if (filters.site) qs.set("site", filters.site);
    if (filters.role) qs.set("role", filters.role);
    if (filters.online) qs.set("online", filters.online);
    if (filters.vlan) qs.set("vlan", filters.vlan);
    return fetchJson(`/inventory/devices?${qs.toString()}`);
  },

  async getInventoryDeviceDetail(deviceId: string): Promise<
    ApiResponse<{
      device: InventoryDeviceRow;
      uplink: Record<string, unknown> | null;
      ports: SwitchPortRow[];
      neighbors: LldpNeighborRow[];
      clients: InventoryClientRow[];
      lifecycle: Array<{
        time: string;
        source: string;
        event: string;
        field: string | null;
        old_value: string | null;
        new_value: string | null;
      }>;
    }>
  > {
    if (USE_MOCKS) {
      const dev = MOCK_INVENTORY_DEVICES.find((d) => d.device_id === deviceId) ?? MOCK_INVENTORY_DEVICES[0];
      return {
        data: {
          device: dev,
          uplink: dev.upstream_device ? { upstream_device: dev.upstream_device, upstream_port: dev.upstream_port, uplink_type: dev.uplink_type, uplink_speed_mbps: dev.uplink_speed_mbps } : null,
          ports: MOCK_INVENTORY_PORTS.filter((p) => p.device_id === dev.device_id),
          neighbors: [],
          clients: MOCK_INVENTORY_CLIENTS,
          lifecycle: [{ time: new Date().toISOString(), source: "change_log", event: "created", field: null, old_value: null, new_value: dev.name }],
        },
        meta: buildMeta("unifi_local_controller", "1h"),
      };
    }
    return fetchJson(`/inventory/devices/${encodeURIComponent(deviceId)}`);
  },

  async getInventoryNetworks(site = "all"): Promise<ApiResponse<InventoryNetworkRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_INVENTORY_NETWORKS, meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson(`/inventory/networks?site=${encodeURIComponent(site)}`);
  },

  async getInventoryVlans(site = "all"): Promise<ApiResponse<InventoryNetworkRow[]>> {
    if (USE_MOCKS) {
      return {
        data: MOCK_INVENTORY_NETWORKS.filter((n) => n.vlan_id !== null),
        meta: buildMeta("unifi_local_controller", "1h"),
      };
    }
    return fetchJson(`/inventory/vlans?site=${encodeURIComponent(site)}`);
  },

  async getInventoryTopology(site = "all"): Promise<ApiResponse<TopologyResponse>> {
    if (USE_MOCKS) {
      return { data: MOCK_TOPOLOGY, meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson(`/inventory/topology?site=${encodeURIComponent(site)}`);
  },

  async getInventoryClients(filters: {
    site?: string;
    vlan?: string;
    apMac?: string;
    switchMac?: string;
  } = {}): Promise<ApiResponse<InventoryClientRow[]>> {
    if (USE_MOCKS) {
      const filtered = MOCK_INVENTORY_CLIENTS.filter(
        (c) => !filters.vlan || String(c.vlan_id) === filters.vlan
      );
      return { data: filtered, meta: buildMeta("unifi_local_controller", "1h") };
    }
    const qs = new URLSearchParams();
    if (filters.site) qs.set("site", filters.site);
    if (filters.vlan) qs.set("vlan", filters.vlan);
    if (filters.apMac) qs.set("ap_mac", filters.apMac);
    if (filters.switchMac) qs.set("switch_mac", filters.switchMac);
    return fetchJson(`/inventory/clients?${qs.toString()}`);
  },

  async getInventoryPorts(deviceId?: string): Promise<ApiResponse<SwitchPortRow[]>> {
    if (USE_MOCKS) {
      return {
        data: MOCK_INVENTORY_PORTS.filter((p) => !deviceId || p.device_id === deviceId),
        meta: buildMeta("unifi_local_controller", "1h"),
      };
    }
    const qs = new URLSearchParams();
    if (deviceId) qs.set("device_id", deviceId);
    return fetchJson(`/inventory/ports?${qs.toString()}`);
  },

  async getInventoryChanges(limit = 100): Promise<ApiResponse<InventoryChangeRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_INVENTORY_CHANGES, meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson(`/inventory/changes?limit=${limit}`);
  },

  async getInventoryDiagnostics(): Promise<ApiResponse<InventoryDiagnosticsResponse>> {
    if (USE_MOCKS) {
      return { data: getMockInventoryDiagnostics(), meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson("/diagnostics/inventory");
  },

  async probeInventoryCapabilities(): Promise<
    ApiResponse<{
      configured: boolean;
      error?: string;
      capabilities: InventoryDiagnosticsResponse["capabilities"];
    }>
  > {
    if (USE_MOCKS) {
      return {
        data: { configured: true, capabilities: getMockInventoryDiagnostics().capabilities },
        meta: buildMeta("unifi_local_controller", "1h"),
      };
    }
    return fetchJson("/diagnostics/inventory/capabilities");
  },

  async triggerInventorySync(): Promise<ApiResponse<Record<string, unknown>>> {
    if (USE_MOCKS) {
      return { data: { status: "ok" }, meta: buildMeta("unifi_local_controller", "1h") };
    }
    return fetchJson("/inventory/sync", { method: "POST" });
  },

  // ---- Phase 6 Flows, System Log & Alerting APIs ----

  async getTrafficFlows(filters: {
    range?: HistoryRange;
    action?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}): Promise<ApiResponse<TrafficFlowRow[]> & { total?: number }> {
    if (USE_MOCKS) {
      return {
        data: MOCK_TRAFFIC_FLOWS,
        total: MOCK_TRAFFIC_FLOWS.length,
        meta: buildMeta("unifi_v2_traffic_flows", "1h"),
      };
    }
    const qs = new URLSearchParams();
    if (filters.range) qs.set("range", filters.range);
    if (filters.action) qs.set("action", filters.action);
    if (filters.search) qs.set("search", filters.search);
    if (filters.limit !== undefined) qs.set("limit", String(filters.limit));
    if (filters.offset !== undefined) qs.set("offset", String(filters.offset));
    return fetchJson(`/traffic/flows?${qs.toString()}`);
  },

  async triggerFlowSync(): Promise<ApiResponse<Record<string, unknown>>> {
    if (USE_MOCKS) {
      return { data: { status: "ok" }, meta: buildMeta("unifi_v2_traffic_flows", "1h") };
    }
    return fetchJson("/flows/sync", { method: "POST" });
  },

  async getFlowDiagnostics(): Promise<ApiResponse<FlowDiagnosticsResponse>> {
    if (USE_MOCKS) {
      return { data: getMockFlowDiagnostics(), meta: buildMeta("unifi_v2_traffic_flows", "1h") };
    }
    return fetchJson("/diagnostics/flows");
  },

  async getSystemLog(filters: {
    range?: HistoryRange;
    category?: string;
    search?: string;
    limit?: number;
  } = {}): Promise<ApiResponse<SystemLogEventRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_SYSLOG_EVENTS, meta: buildMeta("unifi_v2_system_log", "24h") };
    }
    const qs = new URLSearchParams();
    if (filters.range) qs.set("range", filters.range);
    if (filters.category) qs.set("category", filters.category);
    if (filters.search) qs.set("search", filters.search);
    if (filters.limit !== undefined) qs.set("limit", String(filters.limit));
    return fetchJson(`/security/system-log?${qs.toString()}`);
  },

  async updateAlertStatus(
    id: string,
    status: "open" | "acknowledged" | "resolved",
    owner?: string
  ): Promise<ApiResponse<AlertItem[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_ALERTS, meta: buildMeta("alert_engine", "24h") };
    }
    return fetchJson("/alerts", {
      method: "POST",
      body: JSON.stringify({ id, status, owner }),
    });
  },

  async getAlertRules(): Promise<ApiResponse<AlertRuleRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_ALERT_RULES, meta: buildMeta("alert_engine", "24h") };
    }
    return fetchJson("/alerts/rules");
  },

  async updateAlertRule(payload: {
    rule_id: string;
    threshold_value?: number;
    enabled?: boolean;
  }): Promise<ApiResponse<AlertRuleRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_ALERT_RULES, meta: buildMeta("alert_engine", "24h") };
    }
    return fetchJson("/alerts/rules", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  // ---- Phase 7 Dashboard Rankings, Investigation & Packet Analyzer ----

  async getDashboardTopApplications(
    range: TimeRangePreset,
    siteId: string,
    sortBy = "total_bytes",
    limit = 8
  ): Promise<ApiResponse<DashboardTopAppsResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockDashboardTopApps(siteId),
        meta: buildMeta("unifi_v2_traffic_flows", range),
      };
    }
    const qs = new URLSearchParams({ range, siteId, sortBy, limit: String(limit) });
    return fetchJson(`/dashboard/top-applications?${qs.toString()}`);
  },

  async getDashboardTopClients(
    range: TimeRangePreset,
    siteId: string,
    sortBy = "total_bytes",
    limit = 8
  ): Promise<ApiResponse<DashboardTopClientsResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockDashboardTopClients(siteId),
        meta: buildMeta("unifi_v2_traffic_flows", range),
      };
    }
    const qs = new URLSearchParams({ range, siteId, sortBy, limit: String(limit) });
    return fetchJson(`/dashboard/top-clients?${qs.toString()}`);
  },

  async getTrafficInvestigation(params: {
    siteId: string;
    timestamp?: string;
    from?: string;
    to?: string;
    interval?: string;
    gatewayDeviceId?: string;
  }): Promise<ApiResponse<TrafficInvestigationResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockTrafficInvestigation(params.timestamp || new Date().toISOString(), params.siteId),
        meta: buildMeta("wan_metrics + unifi_v2_traffic_flows", "15m"),
      };
    }
    const qs = new URLSearchParams({ siteId: params.siteId });
    if (params.timestamp) qs.set("timestamp", params.timestamp);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.interval) qs.set("interval", params.interval);
    if (params.gatewayDeviceId) qs.set("gatewayDeviceId", params.gatewayDeviceId);
    return fetchJson(`/investigation/traffic?${qs.toString()}`);
  },

  async getPacketCapabilities(): Promise<ApiResponse<CaptureCapabilitiesResponse>> {
    if (USE_MOCKS) {
      return { data: getMockCaptureCapabilities(), meta: buildMeta("packet_capture_adapter", "15m") };
    }
    return fetchJson("/packets/capabilities");
  },

  async getPacketSessions(siteId?: string): Promise<ApiResponse<CaptureSessionRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_CAPTURE_SESSIONS, meta: buildMeta("packet_capture_sessions", "15m") };
    }
    const qs = siteId ? `?siteId=${encodeURIComponent(siteId)}` : "";
    return fetchJson(`/packets/sessions${qs}`);
  },

  async createPacketSession(body: {
    siteId: string;
    source_id: string;
    interface_name: string;
    filter?: Record<string, unknown>;
    snaplen?: number;
    duration_limit_sec?: number;
    max_packets?: number;
  }): Promise<ApiResponse<CaptureSessionRow>> {
    if (USE_MOCKS) {
      return { data: MOCK_CAPTURE_SESSIONS[0], meta: buildMeta(body.source_id, "15m") };
    }
    return fetchJson("/packets/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async startPacketSession(sessionId: string): Promise<ApiResponse<CaptureSessionRow>> {
    if (USE_MOCKS) {
      return { data: MOCK_CAPTURE_SESSIONS[0], meta: buildMeta("pcap_import", "15m") };
    }
    return fetchJson(`/packets/sessions/${encodeURIComponent(sessionId)}/start`, { method: "POST" });
  },

  async stopPacketSession(sessionId: string): Promise<ApiResponse<CaptureSessionRow>> {
    if (USE_MOCKS) {
      return { data: MOCK_CAPTURE_SESSIONS[0], meta: buildMeta("pcap_import", "15m") };
    }
    return fetchJson(`/packets/sessions/${encodeURIComponent(sessionId)}/stop`, { method: "POST" });
  },

  async deletePacketSession(sessionId: string): Promise<ApiResponse<{ deleted: boolean }>> {
    if (USE_MOCKS) {
      return { data: { deleted: true }, meta: buildMeta("packet_capture_sessions", "15m") };
    }
    return fetchJson(`/packets/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  },

  async importPacketFile(file: File, siteId: string): Promise<ApiResponse<CaptureSessionRow>> {
    if (USE_MOCKS) {
      return { data: MOCK_CAPTURE_SESSIONS[0], meta: buildMeta("pcap_import", "15m") };
    }
    const qs = new URLSearchParams({ siteId, filename: file.name });
    if (currentManagedDeviceId) qs.set("managedDeviceId", currentManagedDeviceId);
    const res = await fetch(`${API_BASE}/packets/import?${qs.toString()}`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-User-Role": currentAuthHeaders.role,
        "X-Actor-Name": currentAuthHeaders.actor,
        "X-Capture-Filename": file.name,
        ...(currentManagedDeviceId ? { "X-Managed-Device-Id": currentManagedDeviceId } : {}),
      },
      body: await file.arrayBuffer(),
    });
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) detail = j.error;
      } catch {
        // ignore
      }
      throw new Error(`API ${res.status}: ${detail}`);
    }
    return (await res.json()) as ApiResponse<CaptureSessionRow>;
  },

  async getSessionPackets(
    sessionId: string,
    filters: {
      protocol?: string;
      srcIp?: string;
      dstIp?: string;
      port?: string;
      search?: string;
      sortBy?: string;
      sortDir?: string;
      limit?: number;
      offset?: number;
    } = {}
  ): Promise<ApiResponse<PacketSummary[]> & { total?: number }> {
    if (USE_MOCKS) {
      const f = (filters.search || "").trim().toLowerCase();
      const rows = f
        ? MOCK_PACKETS.filter(
            (p) =>
              p.protocol.toLowerCase().includes(f) ||
              (p.src ?? "").toLowerCase().includes(f) ||
              (p.dst ?? "").toLowerCase().includes(f) ||
              p.info.toLowerCase().includes(f)
          )
        : MOCK_PACKETS;
      return { data: rows, total: rows.length, meta: buildMeta("pcap_decoder", "15m") };
    }
    const qs = new URLSearchParams();
    if (filters.protocol) qs.set("protocol", filters.protocol);
    if (filters.srcIp) qs.set("srcIp", filters.srcIp);
    if (filters.dstIp) qs.set("dstIp", filters.dstIp);
    if (filters.port) qs.set("port", filters.port);
    if (filters.search) qs.set("search", filters.search);
    if (filters.sortBy) qs.set("sortBy", filters.sortBy);
    if (filters.sortDir) qs.set("sortDir", filters.sortDir);
    if (filters.limit !== undefined) qs.set("limit", String(filters.limit));
    if (filters.offset !== undefined) qs.set("offset", String(filters.offset));
    return fetchJson(`/packets/sessions/${encodeURIComponent(sessionId)}/packets?${qs.toString()}`);
  },

  async getSessionPacketDetail(
    sessionId: string,
    packetId: string,
    includePayload: boolean
  ): Promise<ApiResponse<PacketDetail>> {
    if (USE_MOCKS) {
      return {
        data: getMockPacketDetail(packetId, includePayload),
        meta: buildMeta("pcap_decoder", "15m"),
      };
    }
    const qs = new URLSearchParams({ includePayload: String(includePayload) });
    return fetchJson(
      `/packets/sessions/${encodeURIComponent(sessionId)}/packets/${encodeURIComponent(packetId)}?${qs.toString()}`
    );
  },

  async downloadSessionCapture(sessionId: string, filename = `${sessionId}.pcap`): Promise<void> {
    if (USE_MOCKS) return;
    const qs = new URLSearchParams();
    if (currentManagedDeviceId) qs.set("managedDeviceId", currentManagedDeviceId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    const res = await fetch(`${API_BASE}/packets/sessions/${encodeURIComponent(sessionId)}/download${suffix}`, {
      credentials: "include",
      headers: {
        "X-User-Role": currentAuthHeaders.role,
        "X-Actor-Name": currentAuthHeaders.actor,
        ...(currentManagedDeviceId ? { "X-Managed-Device-Id": currentManagedDeviceId } : {}),
      },
    });
    if (!res.ok) {
      let detail = res.statusText;
      try {
        const j = (await res.json()) as { error?: string };
        if (j?.error) detail = j.error;
      } catch {
        // ignore
      }
      throw new Error(`API ${res.status}: ${detail}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async getPacketAudit(sessionId?: string): Promise<ApiResponse<PacketAuditEventRow[]>> {
    if (USE_MOCKS) {
      return { data: MOCK_PACKET_AUDIT, meta: buildMeta("packet_audit_events", "24h") };
    }
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
    return fetchJson(`/packets/audit${qs}`);
  },

  // ---- Phase 8 Security Posture, Protocols, DNS/TLS, Reports & Governance ----

  async getSecurityPosture(
    range: TimeRangePreset,
    siteId: string,
    filters: { action?: string; search?: string } = {}
  ): Promise<ApiResponse<SecurityPostureResponse>> {
    if (USE_MOCKS) {
      return { data: getMockSecurityPosture(), meta: buildMeta("unifi_v2_firewall_policies", range) };
    }
    const qs = new URLSearchParams({ range, siteId });
    if (filters.action) qs.set("action", filters.action);
    if (filters.search) qs.set("search", filters.search);
    return fetchJson(`/security/posture?${qs.toString()}`);
  },

  async triggerSecuritySync(): Promise<ApiResponse<{ status: string; policies_upserted: number }>> {
    if (USE_MOCKS) {
      return { data: { status: "ok", policies_upserted: 2 }, meta: buildMeta("unifi_v2_firewall_policies", "24h") };
    }
    return fetchJson("/security/sync", { method: "POST" });
  },

  async getProtocolBreakdown(
    range: TimeRangePreset,
    siteId: string
  ): Promise<ApiResponse<ProtocolBreakdownResponse>> {
    if (USE_MOCKS) {
      return { data: getMockProtocolBreakdown(), meta: buildMeta("unifi_v2_traffic_flows", range) };
    }
    const qs = new URLSearchParams({ range, siteId });
    return fetchJson(`/traffic/protocols?${qs.toString()}`);
  },

  async getDnsTlsMetadata(
    range: TimeRangePreset,
    siteId: string,
    search?: string
  ): Promise<ApiResponse<DnsTlsMetadataResponse>> {
    if (USE_MOCKS) {
      return { data: getMockDnsTlsMetadata(), meta: buildMeta("unifi_v2_flows + pcap_metadata", range) };
    }
    const qs = new URLSearchParams({ range, siteId });
    if (search) qs.set("search", search);
    return fetchJson(`/investigation/dns-tls?${qs.toString()}`);
  },

  async generateReport(
    type: string,
    range: HistoryRange,
    siteId: string
  ): Promise<ApiResponse<GeneratedReportResponse>> {
    if (USE_MOCKS) {
      return { data: getMockReport(type), meta: buildMeta("sqlite_history", "24h") };
    }
    const qs = new URLSearchParams({ type, range, siteId, format: "json" });
    return fetchJson(`/reports/generate?${qs.toString()}`);
  },

  async downloadReportCsv(type: string, range: HistoryRange, siteId: string): Promise<void> {
    if (USE_MOCKS) return;
    const qs = new URLSearchParams({ type, range, siteId, format: "csv" });
    if (currentManagedDeviceId) qs.set("managedDeviceId", currentManagedDeviceId);
    const res = await fetch(`${API_BASE}/reports/generate?${qs.toString()}`, {
      credentials: "include",
      headers: {
        "X-User-Role": currentAuthHeaders.role,
        "X-Actor-Name": currentAuthHeaders.actor,
        ...(currentManagedDeviceId ? { "X-Managed-Device-Id": currentManagedDeviceId } : {}),
      },
    });
    if (!res.ok) throw new Error(`API ${res.status}: Failed to generate CSV report`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `unifi_${type}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },

  async getAdminOverview(): Promise<ApiResponse<AdminOverviewResponse>> {
    if (USE_MOCKS) {
      return { data: getMockAdminOverview(), meta: buildMeta("system_governance", "24h") };
    }
    return fetchJson("/admin/overview", undefined, { scope: "global" });
  },

  async getOverviewTopUsage(params: {
    range?: string;
    from?: string;
    to?: string;
    metric?: "total" | "rx" | "tx";
    network?: string;
    app?: string;
    client?: string;
    siteId?: string;
    limit?: number;
  }): Promise<ApiResponse<OverviewTopUsageResponse>> {
    if (USE_MOCKS) {
      const data = getMockOverviewTopUsage(params.siteId || "default", {
        ...params,
        includeUsers:
          currentAuthHeaders.role === "network_engineer" ||
          currentAuthHeaders.role === "admin",
      });
      return {
        data,
        meta: buildMeta(
          data.resolution === "unavailable"
            ? "not_collected"
            : data.resolution === "hourly_rollup"
              ? "hourly_rollup"
              : "unifi_v2_traffic_flows",
          (params.range || "24h") as TimeRangePreset
        ),
      };
    }
    const qs = new URLSearchParams();
    if (params.range) qs.set("range", params.range);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.metric) qs.set("metric", params.metric);
    if (params.network) qs.set("network", params.network);
    if (params.app) qs.set("app", params.app);
    if (params.client) qs.set("client", params.client);
    if (params.siteId) qs.set("siteId", params.siteId);
    if (params.limit) qs.set("limit", String(params.limit));
    return fetchJson(`/overview/top-usage?${qs.toString()}`);
  },

  async getOverviewTopUsageUserDetail(
    clientId: string,
    params: {
      range?: string;
      from?: string;
      to?: string;
      metric?: "total" | "rx" | "tx";
      siteId?: string;
    }
  ): Promise<ApiResponse<OverviewTopUsageUserDetailResponse>> {
    if (USE_MOCKS) {
      if (
        currentAuthHeaders.role !== "network_engineer" &&
        currentAuthHeaders.role !== "admin"
      ) {
        throw new Error("API 403: Forbidden");
      }
      return {
        data: getMockOverviewTopUsageUserDetail(clientId, params.siteId || "default"),
        meta: buildMeta("unifi_v2_traffic_flows", (params.range || "24h") as TimeRangePreset),
      };
    }
    const qs = new URLSearchParams();
    if (params.range) qs.set("range", params.range);
    if (params.from) qs.set("from", params.from);
    if (params.to) qs.set("to", params.to);
    if (params.metric) qs.set("metric", params.metric);
    if (params.siteId) qs.set("siteId", params.siteId);
    return fetchJson(
      `/overview/top-usage/users/${encodeURIComponent(clientId)}?${qs.toString()}`
    );
  },

  async getPerformanceDiagnostics(): Promise<ApiResponse<PerformanceDiagnosticsResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockPerformanceDiagnostics(),
        meta: buildMeta("server_timing", "1h"),
      };
    }
    return fetchJson<ApiResponse<PerformanceDiagnosticsResponse>>("/diagnostics/performance", undefined, {
      scope: "global",
    });
  },

  // ---- Phase 12: Multi-Device Registry & Preference APIs (Global Scope) ----

  async getManagedDevices(includeDisabled = true): Promise<ApiResponse<ManagedDevice[]>> {
    if (USE_MOCKS) {
      const m = getMockManagedDevices(includeDisabled);
      return {
        data: m.devices,
        meta: {
          ...buildMeta("managed_devices", "1h"),
          default_device_id: m.defaultDeviceId,
          selected_device_id: m.selectedDeviceId,
        },
      };
    }
    return fetchJson<ApiResponse<ManagedDevice[]>>(
      `/devices/managed?includeDisabled=${includeDisabled ? "true" : "false"}`,
      undefined,
      { scope: "global" }
    );
  },

  async createManagedDevice(payload: {
    id?: string;
    name: string;
    description?: string | null;
    base_url: string;
    api_key: string;
    site_id?: string;
    local_base_url?: string | null;
    local_user?: string | null;
    local_pass?: string | null;
    verify_tls?: boolean | string;
    enabled?: boolean;
    is_default?: boolean;
  }): Promise<ApiResponse<ManagedDevice>> {
    if (USE_MOCKS) {
      return {
        data: createMockManagedDevice(payload),
        meta: buildMeta("managed_devices", "1h"),
      };
    }
    return fetchJson<ApiResponse<ManagedDevice>>(
      "/devices/managed",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      { scope: "global" }
    );
  },

  async updateManagedDevice(
    id: string,
    patch: Partial<{
      name: string;
      description: string | null;
      base_url: string;
      site_id: string;
      local_base_url: string | null;
      local_user: string | null;
      verify_tls: boolean | string;
      enabled: boolean;
      is_default: boolean;
    }>
  ): Promise<ApiResponse<ManagedDevice>> {
    if (USE_MOCKS) {
      return {
        data: updateMockManagedDevice(id, patch),
        meta: buildMeta("managed_devices", "1h"),
      };
    }
    return fetchJson<ApiResponse<ManagedDevice>>(
      `/devices/managed/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
      { scope: "global" }
    );
  },

  async replaceManagedDeviceCredential(
    id: string,
    creds: { api_key?: string; local_user?: string | null; local_pass?: string }
  ): Promise<ApiResponse<ManagedDevice>> {
    if (USE_MOCKS) {
      return {
        data: replaceMockManagedCredential(id),
        meta: buildMeta("managed_devices", "1h"),
      };
    }
    return fetchJson<ApiResponse<ManagedDevice>>(
      `/devices/managed/${encodeURIComponent(id)}/credential`,
      {
        method: "PUT",
        body: JSON.stringify(creds),
      },
      { scope: "global" }
    );
  },

  async testManagedDeviceConnection(params: {
    id?: string;
    base_url?: string;
    api_key?: string;
    verify_tls?: boolean | string;
  }): Promise<ApiResponse<ManagedDeviceConnectionTestResult>> {
    if (USE_MOCKS) {
      return {
        data: testMockManagedConnection(params.id),
        meta: buildMeta("managed_device_probe", "1h"),
      };
    }
    if (params.id) {
      return fetchJson<ApiResponse<ManagedDeviceConnectionTestResult>>(
        `/devices/managed/${encodeURIComponent(params.id)}/test`,
        { method: "POST", body: JSON.stringify({}) },
        { scope: "global" }
      );
    }
    return fetchJson<ApiResponse<ManagedDeviceConnectionTestResult>>(
      "/devices/managed/test",
      { method: "POST", body: JSON.stringify(params) },
      { scope: "global" }
    );
  },

  async syncManagedDevice(id: string): Promise<ApiResponse<ManagedDeviceSyncResult>> {
    if (USE_MOCKS) {
      return {
        data: syncMockManagedDevice(id),
        meta: buildMeta("multi_device_orchestrator", "1h"),
      };
    }
    return fetchJson<ApiResponse<ManagedDeviceSyncResult>>(
      `/devices/managed/${encodeURIComponent(id)}/sync`,
      { method: "POST", body: JSON.stringify({}) },
      { scope: "global" }
    );
  },

  async deactivateManagedDevice(
    id: string,
    replacementDeviceId?: string
  ): Promise<ApiResponse<{ deactivated: boolean; id: string }>> {
    if (USE_MOCKS) {
      return {
        data: deactivateMockManagedDevice(id),
        meta: buildMeta("managed_devices", "1h"),
      };
    }
    const qs = replacementDeviceId
      ? `?replacementDeviceId=${encodeURIComponent(replacementDeviceId)}`
      : "";
    return fetchJson<ApiResponse<{ deactivated: boolean; id: string }>>(
      `/devices/managed/${encodeURIComponent(id)}${qs}`,
      { method: "DELETE" },
      { scope: "global" }
    );
  },

  async getManagedDeviceAudit(id: string, limit = 50): Promise<ApiResponse<ManagedDeviceAuditRow[]>> {
    if (USE_MOCKS) {
      return {
        data: getMockManagedDeviceAudit(id),
        meta: buildMeta("managed_device_audit_log", "1h"),
      };
    }
    return fetchJson<ApiResponse<ManagedDeviceAuditRow[]>>(
      `/devices/managed/${encodeURIComponent(id)}/audit?limit=${limit}`,
      undefined,
      { scope: "global" }
    );
  },

  async getSelectedDevicePreference(): Promise<
    ApiResponse<{ selected_device_id: string | null; saved_device_id: string | null }>
  > {
    if (USE_MOCKS) {
      return {
        data: getMockSelectedDevicePreference(),
        meta: buildMeta("user_preferences", "1h"),
      };
    }
    return fetchJson(
      "/users/me/preferences/selected-device",
      undefined,
      { scope: "global" }
    );
  },

  async setSelectedDevicePreference(
    controllerId: string
  ): Promise<ApiResponse<{ selected_device_id: string }>> {
    if (USE_MOCKS) {
      return {
        data: setMockSelectedDevicePreference(controllerId),
        meta: buildMeta("user_preferences", "1h"),
      };
    }
    return fetchJson(
      "/users/me/preferences/selected-device",
      {
        method: "PUT",
        body: JSON.stringify({ controller_id: controllerId }),
      },
      { scope: "global" }
    );
  },

  async getWebsitesSummary(params: { range?: string; siteId?: string }): Promise<ApiResponse<WebsitesSummaryResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockWebsitesSummary(params.siteId || "default"),
        meta: buildMeta("domain_visibility", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    if (params.range) qs.set("range", params.range);
    if (params.siteId) qs.set("siteId", params.siteId);
    return fetchJson(`/websites/summary?${qs.toString()}`);
  },

  async getWebsitesList(params: {
    range?: string;
    siteId?: string;
    search?: string;
    client?: string;
    vlan?: string;
    classification?: string;
    evidenceType?: string;
    confidence?: string;
    sortBy?: string;
    sortDir?: string;
    page?: number;
    pageSize?: number;
  }): Promise<ApiResponse<WebsitesListResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockWebsitesList(params.siteId || "default", params.search || "", params.classification || ""),
        meta: buildMeta("domain_visibility", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    return fetchJson(`/websites?${qs.toString()}`);
  },

  async getWebsiteDetail(domain: string, params: { range?: string; siteId?: string } = {}): Promise<ApiResponse<WebsiteDetailResponse>> {
    if (USE_MOCKS) {
      const includeClients =
        currentAuthHeaders.role === "network_engineer" || currentAuthHeaders.role === "admin";
      return {
        data: getMockWebsiteDetail(domain, includeClients),
        meta: buildMeta("domain_visibility", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    if (params.range) qs.set("range", params.range);
    if (params.siteId) qs.set("siteId", params.siteId);
    return fetchJson(`/websites/${encodeURIComponent(domain)}?${qs.toString()}`);
  },

  async getWebsiteClients(domain: string, params: { range?: string; siteId?: string; page?: number; pageSize?: number } = {}): Promise<ApiResponse<WebsiteClientsResponse>> {
    if (USE_MOCKS) {
      const detail = getMockWebsiteDetail(domain, true);
      return {
        data: { total: detail.clients?.length ?? 0, page: 1, page_size: 25, rows: detail.clients ?? [] },
        meta: buildMeta("domain_visibility", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    return fetchJson(`/websites/${encodeURIComponent(domain)}/clients?${qs.toString()}`);
  },

  async getClientWebsites(clientId: string, params: {
    range?: string;
    siteId?: string;
    evidenceType?: string;
    classification?: string;
    page?: number;
    pageSize?: number;
  } = {}): Promise<ApiResponse<ClientWebsitesResponse>> {
    if (USE_MOCKS) {
      if (
        currentAuthHeaders.role !== "network_engineer" &&
        currentAuthHeaders.role !== "admin"
      ) {
        throw new Error("API 403: Forbidden");
      }
      return {
        data: getMockClientWebsites(clientId),
        meta: buildMeta("domain_visibility", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    return fetchJson(`/clients/${encodeURIComponent(clientId)}/websites?${qs.toString()}`);
  },

  async getUnknownTrafficSummary(params: { range?: string; siteId?: string } = {}): Promise<ApiResponse<UnknownTrafficSummaryResponse>> {
    if (USE_MOCKS) {
      const includeClients =
        currentAuthHeaders.role === "network_engineer" || currentAuthHeaders.role === "admin";
      return {
        data: getMockUnknownTrafficSummary(params.siteId || "default", includeClients),
        meta: buildMeta("unknown_flow_classifications", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    if (params.range) qs.set("range", params.range);
    if (params.siteId) qs.set("siteId", params.siteId);
    return fetchJson(`/traffic/unknown/summary?${qs.toString()}`);
  },

  async getUnknownTrafficFlows(params: {
    range?: string;
    siteId?: string;
    reason?: string;
    search?: string;
    port?: string;
    page?: number;
    pageSize?: number;
  } = {}): Promise<ApiResponse<UnknownTrafficFlowsResponse>> {
    if (USE_MOCKS) {
      const maskClients =
        currentAuthHeaders.role !== "network_engineer" && currentAuthHeaders.role !== "admin";
      return {
        data: getMockUnknownTrafficFlows(params.siteId || "default", params.reason || "", maskClients),
        meta: buildMeta("unknown_flow_classifications", params.range || "24h"),
      };
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    }
    return fetchJson(`/traffic/unknown?${qs.toString()}`);
  },

  async getDomainVisibilityDiagnostics(): Promise<ApiResponse<DomainVisibilityDiagnosticsResponse>> {
    if (USE_MOCKS) {
      return {
        data: getMockDomainVisibilityDiagnostics(),
        meta: buildMeta("domain_visibility", "24h"),
      };
    }
    return fetchJson("/diagnostics/domain-visibility");
  },

  async promoteWebsiteRule(body: {
    domain: string;
    app_name: string;
    category_name?: string;
    reason?: string;
    confirm_medium?: boolean;
  }): Promise<ApiResponse<PromoteDomainRuleResponse>> {
    if (USE_MOCKS) {
      return {
        data: {
          rule: {
            rule_id: 99,
            domain_pattern: body.domain,
            app_id: 9099,
            app_name: body.app_name,
            category_id: 900,
            category_name: body.category_name || "Custom Applications",
          },
          reclassified_flows: 145,
          precedence_note: "Mock promoted rule.",
          conflict_warning: null,
        },
        meta: buildMeta("custom_application_rules", "1h"),
      };
    }
    return fetchJson("/websites/rules", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // ---- Phase 15 Auth, Users, Changes, Onboarding & Audit APIs ----

  async getSetupStatus(): Promise<ApiResponse<{ needs_initial_setup: boolean; has_active_admin: boolean }>> {
    if (USE_MOCKS) {
      return {
        data: { needs_initial_setup: false, has_active_admin: true },
        meta: buildMeta("auth_service", "live"),
      };
    }
    return fetchJson("/auth/setup-status", undefined, { scope: "global" });
  },

  async setupInitialAdmin(payload: {
    setupToken: string;
    username: string;
    displayName: string;
    password: string;
  }): Promise<ApiResponse<{ user: any; csrf_token: string; permissions: string[] }>> {
    return fetchJson(
      "/auth/setup",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async login(payload: {
    username: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
  }): Promise<ApiResponse<{ requires_totp?: boolean; user?: any; csrf_token?: string; must_change_password?: boolean }>> {
    return fetchJson(
      "/auth/login",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async logout(): Promise<ApiResponse<{ ok: boolean }>> {
    return fetchJson("/auth/logout", { method: "POST" }, { scope: "global" });
  },

  async getAuthMe(): Promise<
    ApiResponse<{
      user: any;
      csrf_token: string | null;
      permissions: string[];
      viewer_sees_client_names: boolean;
    }>
  > {
    return fetchJson("/auth/me", undefined, { scope: "global" });
  },

  async changePassword(payload: {
    currentPassword: string;
    newPassword: string;
  }): Promise<ApiResponse<{ ok: boolean }>> {
    if (USE_MOCKS) return { data: { ok: true }, meta: buildMeta("auth_service", "live") };
    return fetchJson(
      "/auth/change-password",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async getSessions(): Promise<ApiResponse<any[]>> {
    if (USE_MOCKS) return { data: [], meta: buildMeta("auth_service", "live") };
    return fetchJson("/auth/sessions", undefined, { scope: "global" });
  },

  async revokeSession(prefix: string): Promise<ApiResponse<{ ok: boolean }>> {
    if (USE_MOCKS) return { data: { ok: true }, meta: buildMeta("auth_service", "live") };
    return fetchJson(
      `/auth/sessions/${encodeURIComponent(prefix)}`,
      { method: "DELETE" },
      { scope: "global" }
    );
  },

  async enrolTotp(): Promise<ApiResponse<{ secret: string; otpauth_uri: string }>> {
    if (USE_MOCKS) {
      return {
        data: { secret: "JBSWY3DPEHPK3PXP", otpauth_uri: "otpauth://totp/UniFi:admin?secret=JBSWY3DPEHPK3PXP" },
        meta: buildMeta("auth_service", "live"),
      };
    }
    return fetchJson("/auth/totp/enrol", { method: "POST" }, { scope: "global" });
  },

  async verifyTotp(code: string): Promise<ApiResponse<{ recovery_codes: string[] }>> {
    if (USE_MOCKS) {
      return { data: { recovery_codes: ["ABCD-1234", "EFGH-5678"] }, meta: buildMeta("auth_service", "live") };
    }
    return fetchJson(
      "/auth/totp/verify",
      { method: "POST", body: JSON.stringify({ code }) },
      { scope: "global" }
    );
  },

  async getUsers(): Promise<ApiResponse<any[]>> {
    if (USE_MOCKS) {
      return {
        data: [
          { id: "usr-01", username: "admin.one", display_name: "Primary Admin", role: "admin", disabled: 0, totp_enabled: 1, assignments: [] },
          { id: "usr-02", username: "r.sharma", display_name: "R. Sharma", role: "network_engineer", disabled: 0, totp_enabled: 0, assignments: [{ device_id: "ctrl-primary", level: "manage" }] },
          { id: "usr-03", username: "v.patel", display_name: "V. Patel", role: "viewer", disabled: 0, totp_enabled: 0, assignments: [{ device_id: "ctrl-primary", level: "view" }] },
        ],
        meta: buildMeta("user_management", "live"),
      };
    }
    return fetchJson("/admin/users", undefined, { scope: "global" });
  },

  async createUser(payload: {
    username: string;
    displayName: string;
    role: string;
    password: string;
    mustChangePassword?: boolean;
  }): Promise<ApiResponse<any>> {
    return fetchJson(
      "/admin/users",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async updateUser(
    id: string,
    payload: { role?: string; displayName?: string; disabled?: boolean }
  ): Promise<ApiResponse<any>> {
    return fetchJson(
      `/admin/users/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async resetUserPassword(id: string, tempPassword: string): Promise<ApiResponse<any>> {
    return fetchJson(
      `/admin/users/${encodeURIComponent(id)}/reset-password`,
      { method: "POST", body: JSON.stringify({ tempPassword }) },
      { scope: "global" }
    );
  },

  async setUserAssignments(
    id: string,
    assignments: Array<{ device_id: string; level: "view" | "manage" }>
  ): Promise<ApiResponse<any>> {
    return fetchJson(
      `/admin/users/${encodeURIComponent(id)}/assignments`,
      { method: "PUT", body: JSON.stringify({ assignments }) },
      { scope: "global" }
    );
  },

  async getAdminSettings(): Promise<ApiResponse<Record<string, unknown>>> {
    if (USE_MOCKS) {
      return {
        data: {
          CONTROLLER_WRITES_ENABLED: false,
          VIEWER_SEES_CLIENT_NAMES: false,
          ALLOW_PUBLIC_CONTROLLER_HOSTS: false,
          AUDIT_RETENTION_DAYS: 365,
        },
        meta: buildMeta("system_settings", "live"),
      };
    }
    return fetchJson("/admin/settings", undefined, { scope: "global" });
  },

  async updateAdminSettings(payload: Record<string, unknown>): Promise<ApiResponse<Record<string, unknown>>> {
    return fetchJson(
      "/admin/settings",
      { method: "PUT", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async inspectDeviceCert(base_url: string): Promise<ApiResponse<{ sha256_fingerprint: string; subject: string; issuer: string; valid_to: string }>> {
    if (USE_MOCKS) {
      return {
        data: {
          sha256_fingerprint: "AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99",
          subject: "CN=unifi.local",
          issuer: "CN=unifi.local",
          valid_to: "2027-12-31T23:59:59Z",
        },
        meta: buildMeta("tls_inspect", "live"),
      };
    }
    return fetchJson(
      "/admin/devices/inspect-cert",
      { method: "POST", body: JSON.stringify({ base_url }) },
      { scope: "global" }
    );
  },

  async probeDeviceCapabilities(payload: Record<string, unknown>): Promise<ApiResponse<any>> {
    if (USE_MOCKS) {
      return {
        data: {
          reachable: true,
          checks: {
            health: { status: "pass" },
            clients: { status: "pass" },
            networks: { status: "pass" },
            dpi: { status: "pass" },
            flows: { status: "pass" },
            syslog: { status: "pass" },
            ports: { status: "pass" },
            writes: { status: "warning", reason: "Disabled until enabled by Admin" },
          },
        },
        meta: buildMeta("capability_probe", "live"),
      };
    }
    return fetchJson(
      "/admin/devices/probe",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async getChangeCatalog(deviceId?: string | null): Promise<ApiResponse<any>> {
    if (USE_MOCKS) {
      return {
        data: {
          global_writes_enabled: false,
          device_writes_enabled: false,
          actions: [
            { action: "unifi_device_rename", label: "Rename UniFi Device", risk: "low", reversible: true, enabled: false, disabled_reason: "Controller writes disabled" },
            { action: "client_alias_set", label: "Set Client Alias", risk: "low", reversible: true, enabled: false, disabled_reason: "Controller writes disabled" },
            { action: "client_fixed_ip_set", label: "Set Client Fixed IP", risk: "medium", reversible: true, enabled: false, disabled_reason: "Controller writes disabled" },
            { action: "switch_port_profile_set", label: "Set Switch Port VLAN / Profile", risk: "high", reversible: true, enabled: false, disabled_reason: "Controller writes disabled" },
            { action: "switch_port_state_set", label: "Enable / Disable Switch Port", risk: "high", reversible: true, enabled: false, disabled_reason: "Controller writes disabled" },
            { action: "unifi_device_restart", label: "Restart Adopted UniFi Device", risk: "high", reversible: false, enabled: false, disabled_reason: "Controller writes disabled" },
          ],
        },
        meta: buildMeta("change_management", "live"),
      };
    }
    const qs = deviceId ? `?managedDeviceId=${encodeURIComponent(deviceId)}` : "";
    return fetchJson(`/changes/catalog${qs}`, undefined, { scope: "global" });
  },

  async previewChange(payload: {
    device_id?: string | null;
    action: string;
    params: Record<string, unknown>;
  }): Promise<ApiResponse<any>> {
    return fetchJson(
      "/changes/preview",
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async confirmChange(
    changeId: string,
    payload: { typed_confirmation?: string; password?: string } = {}
  ): Promise<ApiResponse<any>> {
    return fetchJson(
      `/changes/${encodeURIComponent(changeId)}/confirm`,
      { method: "POST", body: JSON.stringify(payload) },
      { scope: "global" }
    );
  },

  async cancelChange(changeId: string): Promise<ApiResponse<any>> {
    return fetchJson(
      `/changes/${encodeURIComponent(changeId)}/cancel`,
      { method: "POST", body: JSON.stringify({}) },
      { scope: "global" }
    );
  },

  async listChanges(deviceId?: string | null): Promise<ApiResponse<any[]>> {
    if (USE_MOCKS) return { data: [], meta: buildMeta("change_management", "live") };
    const qs = deviceId ? `?managedDeviceId=${encodeURIComponent(deviceId)}` : "";
    return fetchJson(`/changes${qs}`, undefined, { scope: "global" });
  },

  async getAuditLogs(params: Record<string, string | number | undefined> = {}): Promise<ApiResponse<{ total: number; entries: any[] }>> {
    if (USE_MOCKS) {
      return {
        data: {
          total: 1,
          entries: [
            {
              id: 1,
              ts: "2026-12-17T06:00:00.000Z",
              user_id: "usr-01",
              username: "admin.one",
              role: "admin",
              action: "login_success",
              target_type: "session",
              target_id: "sess-1",
              device_id: null,
              result: "success",
              reason_code: null,
              change_id: null,
              detail: {},
              source_ip: "127.0.0.1",
              row_hash: "mockhash",
            },
          ],
        },
        meta: buildMeta("audit_log", "live"),
      };
    }
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    const q = qs.toString();
    return fetchJson(`/audit${q ? `?${q}` : ""}`, undefined, { scope: "global" });
  },

  async verifyAuditChain(): Promise<ApiResponse<{ ok: boolean; checked: number; broken_id?: number | null }>> {
    if (USE_MOCKS) {
      return { data: { ok: true, checked: 1 }, meta: buildMeta("audit_log", "live") };
    }
    return fetchJson("/audit/verify", { method: "POST" }, { scope: "global" });
  },

  getAuditExportUrl(params: Record<string, string | undefined> = {}): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v) qs.set(k, v);
    }
    const q = qs.toString();
    return `${API_BASE}/audit/export${q ? `?${q}` : ""}`;
  },
};
