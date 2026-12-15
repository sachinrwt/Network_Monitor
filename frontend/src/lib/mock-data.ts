import type { ApiMeta, TimeRangePreset } from "@/types/api";
import type {
  PublicAccessPointOption,
  PublicDisplayAccessPointsResponse,
  PublicDisplayConfigResponse,
  PublicDisplayRange,
  PublicDisplaySummaryResponse,
  PublicUserLabelMode,
} from "@/types/display";
import type {
  AlertItem,
  CollectionRunRecord,
  CollectorHealth,
  ConversationRecord,
  DeviceHistoryPoint,
  DeviceStatusTransition,
  HistoryOverviewResponse,
  HistoryRange,
  NetworkClient,
  NetworkVlan,
  OverviewSummary,
  SiteInfo,
  SystemLogEventRow,
  ThroughputPoint,
  TopologyResponse,
  TrafficDiagnosticsResponse,
  TrafficFlowRow,
  TrafficOverviewResponse,
  UniFiDevice,
  ValidationReport,
  AlertRuleRow,
  DashboardTopAppsResponse,
  DashboardTopClientsResponse,
  FlowDiagnosticsResponse,
  InventoryChangeRow,
  InventoryClientRow,
  InventoryDeviceRow,
  InventoryDiagnosticsResponse,
  InventoryNetworkRow,
  InventorySummaryResponse,
  SwitchPortRow,
  TrafficInvestigationResponse,
  SecurityPostureResponse,
  ProtocolBreakdownResponse,
  DnsTlsMetadataResponse,
  GeneratedReportResponse,
  AdminOverviewResponse,
  OverviewTopUsageResponse,
  OverviewTopUsageUserDetailResponse,
  PerformanceDiagnosticsResponse,
  WebsitesSummaryResponse,
  WebsitesListResponse,
  WebsiteDetailResponse,
  ClientWebsitesResponse,
  UnknownTrafficSummaryResponse,
  UnknownTrafficFlowsResponse,
  DomainVisibilityDiagnosticsResponse,
  ManagedDevice,
  ManagedDeviceAuditRow,
  ManagedDeviceConnectionTestResult,
  ManagedDeviceSyncResult,
} from "@/types/network";
import type {
  CaptureCapabilitiesResponse,
  CaptureSessionRow,
  PacketAuditEventRow,
  PacketDetail,
  PacketSummary,
} from "@/types/packet";

export const MOCK_SITES: SiteInfo[] = [
  { id: "default", name: "Main Campus (UDM Pro)", description: "Primary campus gateway & core switches" },
  { id: "branch-west", name: "West Clinic", description: "Satellite clinic uplink" },
];

export function buildMeta(source: string, range: TimeRangePreset | string, stale = false): ApiMeta {
  const now = new Date();
  const minutesMap: Record<string, number> = {
    live: 5,
    "15m": 15,
    "1h": 60,
    "6h": 360,
    "24h": 1440,
    "7d": 10080,
    "30d": 43200,
    "90d": 129600,
  };
  const minutes = minutesMap[range] ?? 1440;
  const from = new Date(now.getTime() - minutes * 60_000);
  return {
    from: from.toISOString(),
    to: now.toISOString(),
    source,
    observed_at: new Date(now.getTime() - (stale ? 180_000 : 4_000)).toISOString(),
    ingested_at: now.toISOString(),
    stale,
    coverage: "full",
    next_cursor: null,
    has_more: false,
  };
}

export function getMockOverview(siteId: string, managedDeviceId?: string | null): OverviewSummary {
  const nowIso = new Date(Date.now() - 4_000).toISOString();
  const isMain = siteId === "default";
  const ctrlFactor =
    managedDeviceId === "ctrl-south-wing"
      ? 0.42
      : managedDeviceId === "ctrl-west-clinic"
        ? 0.16
        : managedDeviceId && managedDeviceId !== "ctrl-primary"
          ? 0.31
          : 1;

  return {
    wan_rx_bps: Math.round((isMain ? 48_250_000 : 12_400_000) * ctrlFactor),
    wan_tx_bps: Math.round((isMain ? 11_800_000 : 3_150_000) * ctrlFactor),
    wan_peak_rx_bps: Math.round((isMain ? 96_400_000 : 28_500_000) * ctrlFactor),
    wan_peak_tx_bps: Math.round((isMain ? 24_100_000 : 7_800_000) * ctrlFactor),
    wan_latency_ms: isMain ? Number((11.4 / Math.sqrt(ctrlFactor)).toFixed(1)) : 23.8,
    wan_packet_loss_pct: isMain ? 0.02 : 0.15,
    wan_availability_pct: isMain ? 99.98 : 99.85,
    connected_clients: Math.round((isMain ? 248 : 64) * ctrlFactor),
    clients_joined: isMain ? 19 : 5,
    clients_left: isMain ? 14 : 3,
    sensor_pps: isMain ? 18_420 : null,
    sensor_bps: isMain ? 19_600_000 : null,
    sensor_drops: isMain ? 0 : null,
    sensor_interface_state: isMain ? "up" : "not_configured",
    endpoint_summary: {
      online: isMain ? 118 : 0,
      stale: isMain ? 9 : 0,
      unhealthy: isMain ? 3 : 0,
      agent_missing: isMain ? 14 : 0,
      quality: isMain ? "ok" : "not_collected",
    },
    open_alerts: {
      critical: isMain ? 1 : 0,
      high: isMain ? 2 : 1,
      medium: isMain ? 5 : 2,
      low: isMain ? 7 : 1,
    },
    top_talkers: isMain
      ? [
          { id: "cli-01", label: "pacs-archive-01", ip: "10.10.20.14", bytes: 42_800_000_000, packets: 31_200_000 },
          { id: "cli-02", label: "radiology-ws-04", ip: "10.10.20.42", bytes: 18_400_000_000, packets: 14_100_000 },
          { id: "cli-03", label: "backup-nas-02", ip: "10.10.10.50", bytes: 12_900_000_000, packets: 9_800_000 },
          { id: "cli-04", label: "conf-room-tv", ip: "10.10.40.18", bytes: 5_200_000_000, packets: 4_300_000 },
          { id: "cli-05", label: "nurse-station-02", ip: "10.10.30.11", bytes: 2_650_000_000, packets: 2_900_000 },
        ]
      : [
          { id: "cli-w1", label: "clinic-xray-01", ip: "10.20.10.15", bytes: 6_100_000_000, packets: 4_800_000 },
          { id: "cli-w2", label: "reception-pc-01", ip: "10.20.10.22", bytes: 1_900_000_000, packets: 1_650_000 },
        ],
    top_protocols: [
      { name: "TLS / HTTPS", evidence_type: "packet_parser", bytes: 52_400_000_000, share_pct: 61.2 },
      { name: "DICOM / Medical Imaging", evidence_type: "unifi_dpi", bytes: 18_100_000_000, share_pct: 21.1 },
      { name: "Microsoft 365", evidence_type: "unifi_dpi", bytes: 7_400_000_000, share_pct: 8.6 },
      { name: "DNS", evidence_type: "dns_metadata", bytes: 1_800_000_000, share_pct: 2.1 },
      { name: "QUIC", evidence_type: "packet_parser", bytes: 6_000_000_000, share_pct: 7.0 },
    ],
    sources: [
      {
        id: "src-unifi",
        name: "UniFi Controller Poller",
        status: "healthy",
        last_observed_at: nowIso,
        detail: "UDM Pro API polling every 60s",
      },
      {
        id: "src-sensor",
        name: "Mirror Sensor (Zeek + dumpcap)",
        status: isMain ? "healthy" : "not_configured",
        last_observed_at: isMain ? nowIso : null,
        detail: isMain ? "eth1 mirror active, 0 kernel drops" : "No capture sensor deployed at site",
      },
      {
        id: "src-dns",
        name: "AdGuard DNS Logger",
        status: "healthy",
        last_observed_at: nowIso,
        detail: "DHCP DNS query stream active",
      },
      {
        id: "src-endpoint",
        name: "Endpoint Telemetry (osquery/Fleet)",
        status: isMain ? "degraded" : "not_configured",
        last_observed_at: isMain ? new Date(Date.now() - 240_000).toISOString() : null,
        detail: isMain ? "9 managed hosts stale (>5m)" : "Not enabled for branch site",
      },
    ],
    widget_quality: {
      wan: { state: "ok", source: "unifi_poller", observed_at: nowIso },
      sensor: {
        state: isMain ? "ok" : "not_collected",
        source: "zeek_sensor",
        observed_at: isMain ? nowIso : null,
      },
      endpoints: {
        state: isMain ? "stale" : "not_collected",
        source: "fleet_osquery",
        observed_at: isMain ? new Date(Date.now() - 240_000).toISOString() : null,
      },
    },
  };
}

export function getMockTimeseries(range: TimeRangePreset, siteId: string): ThroughputPoint[] {
  const count = range === "live" ? 30 : 40;
  const stepMs = range === "live" ? 2_000 : range === "15m" ? 22_500 : range === "1h" ? 90_000 : 300_000;
  const scale = siteId === "default" ? 1 : 0.28;
  const now = Date.now();

  return Array.from({ length: count }, (_, idx) => {
    const ts = new Date(now - (count - 1 - idx) * stepMs).toISOString();
    const wave = Math.sin(idx * 0.45) * 14_000_000 + Math.cos(idx * 0.2) * 8_000_000;
    const rx = Math.max(4_000_000, Math.round((46_000_000 + wave) * scale));
    const tx = Math.max(1_500_000, Math.round((11_000_000 + wave * 0.25) * scale));
    const latency = Number((10.5 + Math.abs(Math.sin(idx * 0.35)) * 4.2 + (siteId === "default" ? 0 : 11)).toFixed(1));
    return {
      timestamp: ts,
      rx_bps: rx,
      tx_bps: tx,
      latency_ms: latency,
    };
  });
}

export const MOCK_DEVICES: UniFiDevice[] = [
  {
    id: "dev-udm-01",
    name: "Core-UDM-Pro",
    model: "UDMPRO",
    role: "gateway",
    ip: "10.10.1.1",
    mac: "74:ac:b9:11:22:01",
    firmware: "4.1.13",
    state: "online",
    cpu_pct: 24.5,
    mem_pct: 61.2,
    uptime_seconds: 2_851_200,
    num_clients: 248,
    site_id: "default",
    last_seen: new Date(Date.now() - 8_000).toISOString(),
  },
  {
    id: "dev-sw-core",
    name: "Core-USW-Pro-48-PoE",
    model: "USWPRO48P",
    role: "switch",
    ip: "10.10.1.2",
    mac: "74:ac:b9:11:22:10",
    firmware: "7.1.26",
    state: "online",
    cpu_pct: 14.1,
    mem_pct: 38.4,
    uptime_seconds: 2_850_900,
    num_clients: 92,
    site_id: "default",
    last_seen: new Date(Date.now() - 9_000).toISOString(),
  },
  {
    id: "dev-ap-opd",
    name: "AP-OPD-WingA",
    model: "U6PRO",
    role: "ap",
    ip: "10.10.1.21",
    mac: "74:ac:b9:11:22:41",
    firmware: "6.6.77",
    state: "online",
    cpu_pct: 11.8,
    mem_pct: 44.0,
    uptime_seconds: 1_296_000,
    num_clients: 48,
    site_id: "default",
    last_seen: new Date(Date.now() - 10_000).toISOString(),
  },
  {
    id: "dev-ap-icu",
    name: "AP-ICU-Floor2",
    model: "U6PRO",
    role: "ap",
    ip: "10.10.1.22",
    mac: "74:ac:b9:11:22:42",
    firmware: "6.6.77",
    state: "degraded",
    cpu_pct: 79.4,
    mem_pct: 84.5,
    uptime_seconds: 412_300,
    num_clients: 61,
    site_id: "default",
    last_seen: new Date(Date.now() - 45_000).toISOString(),
  },
  {
    id: "dev-west-gw",
    name: "WestClinic-UDM-SE",
    model: "UDMSE",
    role: "gateway",
    ip: "10.20.1.1",
    mac: "74:ac:b9:99:00:01",
    firmware: "4.1.13",
    state: "online",
    cpu_pct: 18.2,
    mem_pct: 52.0,
    uptime_seconds: 1_728_000,
    num_clients: 64,
    site_id: "branch-west",
    last_seen: new Date(Date.now() - 12_000).toISOString(),
  },
];

export const MOCK_CLIENTS: NetworkClient[] = [
  {
    id: "cli-01",
    hostname: "pacs-archive-01",
    owner_label: "Radiology Infrastructure",
    ip: "10.10.20.14",
    mac: "00:1b:21:aa:44:10",
    site_id: "default",
    network_name: "Clinical-Imaging",
    vlan_id: 20,
    connection_type: "wired",
    uplink_device: "Core-USW-Pro-48-PoE",
    uplink_port_or_ssid: "Port 12 (10G SFP+)",
    rx_bps: 18_200_000,
    tx_bps: 6_450_000,
    total_bytes: 42_800_000_000,
    signal_dbm: null,
    last_seen: new Date(Date.now() - 5_000).toISOString(),
    has_endpoint_agent: true,
  },
  {
    id: "cli-02",
    hostname: "radiology-ws-04",
    owner_label: "Dr. Meera / Reporting",
    ip: "10.10.20.42",
    mac: "b4:2e:99:31:02:88",
    site_id: "default",
    network_name: "Clinical-Imaging",
    vlan_id: 20,
    connection_type: "wired",
    uplink_device: "Core-USW-Pro-48-PoE",
    uplink_port_or_ssid: "Port 18",
    rx_bps: 9_150_000,
    tx_bps: 1_120_000,
    total_bytes: 18_400_000_000,
    signal_dbm: null,
    last_seen: new Date(Date.now() - 6_000).toISOString(),
    has_endpoint_agent: true,
  },
  {
    id: "cli-03",
    hostname: "nurse-station-02",
    owner_label: "Ward 2 Desk",
    ip: "10.10.30.11",
    mac: "a4:83:e7:55:19:04",
    site_id: "default",
    network_name: "Staff-WiFi",
    vlan_id: 30,
    connection_type: "wireless",
    uplink_device: "AP-ICU-Floor2",
    uplink_port_or_ssid: "Hospital-Corp (5GHz)",
    rx_bps: 1_450_000,
    tx_bps: 380_000,
    total_bytes: 2_650_000_000,
    signal_dbm: -56,
    last_seen: new Date(Date.now() - 7_000).toISOString(),
    has_endpoint_agent: true,
  },
  {
    id: "cli-04",
    hostname: "iphone-guest-882",
    owner_label: null,
    ip: "10.10.90.144",
    mac: "f2:19:4c:8a:11:c3",
    site_id: "default",
    network_name: "Guest-WiFi",
    vlan_id: 90,
    connection_type: "wireless",
    uplink_device: "AP-OPD-WingA",
    uplink_port_or_ssid: "Hospital-Guest",
    rx_bps: 640_000,
    tx_bps: 95_000,
    total_bytes: 410_000_000,
    signal_dbm: -68,
    last_seen: new Date(Date.now() - 12_000).toISOString(),
    has_endpoint_agent: false,
  },
  {
    id: "cli-05",
    hostname: "unknown-iot-cam",
    owner_label: null,
    ip: "10.10.40.77",
    mac: "c8:02:8f:77:01:9a",
    site_id: "default",
    network_name: "IoT-Devices",
    vlan_id: 40,
    connection_type: "wired",
    uplink_device: "Core-USW-Pro-48-PoE",
    uplink_port_or_ssid: "Port 31",
    rx_bps: 120_000,
    tx_bps: 2_850_000,
    total_bytes: 5_200_000_000,
    signal_dbm: null,
    last_seen: new Date(Date.now() - 9_000).toISOString(),
    has_endpoint_agent: false,
  },
  {
    id: "cli-w1",
    hostname: "clinic-xray-01",
    owner_label: "West Imaging",
    ip: "10.20.10.15",
    mac: "00:1b:21:cc:11:02",
    site_id: "branch-west",
    network_name: "Clinic-LAN",
    vlan_id: 10,
    connection_type: "wired",
    uplink_device: "WestClinic-UDM-SE",
    uplink_port_or_ssid: "Port 4",
    rx_bps: 4_800_000,
    tx_bps: 1_900_000,
    total_bytes: 6_100_000_000,
    signal_dbm: null,
    last_seen: new Date(Date.now() - 14_000).toISOString(),
    has_endpoint_agent: false,
  },
];

export const MOCK_VLANS: NetworkVlan[] = [
  {
    id: "vlan-10",
    site_id: "default",
    name: "Management",
    vlan_id: 10,
    subnet: "10.10.10.0/24",
    gateway_ip: "10.10.10.1",
    dhcp_enabled: true,
    active_clients: 14,
    rx_bps: 3_100_000,
    tx_bps: 1_200_000,
  },
  {
    id: "vlan-20",
    site_id: "default",
    name: "Clinical-Imaging",
    vlan_id: 20,
    subnet: "10.10.20.0/24",
    gateway_ip: "10.10.20.1",
    dhcp_enabled: true,
    active_clients: 46,
    rx_bps: 28_400_000,
    tx_bps: 7_900_000,
  },
  {
    id: "vlan-30",
    site_id: "default",
    name: "Staff-WiFi",
    vlan_id: 30,
    subnet: "10.10.30.0/23",
    gateway_ip: "10.10.30.1",
    dhcp_enabled: true,
    active_clients: 112,
    rx_bps: 11_200_000,
    tx_bps: 2_100_000,
  },
  {
    id: "vlan-40",
    site_id: "default",
    name: "IoT-Devices",
    vlan_id: 40,
    subnet: "10.10.40.0/24",
    gateway_ip: "10.10.40.1",
    dhcp_enabled: true,
    active_clients: 38,
    rx_bps: 1_900_000,
    tx_bps: 3_400_000,
  },
  {
    id: "vlan-90",
    site_id: "default",
    name: "Guest-WiFi",
    vlan_id: 90,
    subnet: "10.10.90.0/23",
    gateway_ip: "10.10.90.1",
    dhcp_enabled: true,
    active_clients: 38,
    rx_bps: 3_650_000,
    tx_bps: 420_000,
  },
];

export const MOCK_CONVERSATIONS: ConversationRecord[] = [
  {
    id: "conv-1001",
    site_id: "default",
    src_ip: "10.10.20.42",
    src_port: 54218,
    dst_ip: "10.10.20.14",
    dst_port: 104,
    transport: "TCP",
    app_protocol: "DICOM",
    evidence_source: "zeek",
    domain_hint: "pacs-archive-01.hospital.local",
    packets_in: 142_800,
    packets_out: 48_120,
    bytes_in: 204_500_000,
    bytes_out: 3_210_000,
    start_time: new Date(Date.now() - 420_000).toISOString(),
    last_seen: new Date(Date.now() - 2_000).toISOString(),
    duration_seconds: 418,
    tcp_state: "ESTABLISHED",
    vlan_id: 20,
    sensor_id: "sensor-core-01",
    client_id: "cli-02",
    pcap_available: true,
  },
  {
    id: "conv-1002",
    site_id: "default",
    src_ip: "10.10.30.11",
    src_port: 59102,
    dst_ip: "52.96.165.130",
    dst_port: 443,
    transport: "TCP",
    app_protocol: "TLSv1.3",
    evidence_source: "zeek",
    domain_hint: "outlook.office365.com (TLS SNI)",
    packets_in: 2_810,
    packets_out: 2_104,
    bytes_in: 3_420_000,
    bytes_out: 680_000,
    start_time: new Date(Date.now() - 180_000).toISOString(),
    last_seen: new Date(Date.now() - 4_000).toISOString(),
    duration_seconds: 176,
    tcp_state: "ESTABLISHED",
    vlan_id: 30,
    sensor_id: "sensor-core-01",
    client_id: "cli-03",
    pcap_available: true,
  },
  {
    id: "conv-1003",
    site_id: "default",
    src_ip: "10.10.40.77",
    src_port: 41920,
    dst_ip: "185.220.101.4",
    dst_port: 9001,
    transport: "TCP",
    app_protocol: "TLS (Unverified)",
    evidence_source: "suricata",
    domain_hint: null,
    packets_in: 420,
    packets_out: 1_890,
    bytes_in: 98_000,
    bytes_out: 1_450_000,
    start_time: new Date(Date.now() - 95_000).toISOString(),
    last_seen: new Date(Date.now() - 1_500).toISOString(),
    duration_seconds: 93,
    tcp_state: "RST",
    vlan_id: 40,
    sensor_id: "sensor-core-01",
    client_id: "cli-05",
    pcap_available: true,
  },
  {
    id: "conv-1004",
    site_id: "default",
    src_ip: "10.10.90.144",
    src_port: 61883,
    dst_ip: "142.250.193.78",
    dst_port: 443,
    transport: "UDP",
    app_protocol: "QUIC",
    evidence_source: "zeek",
    domain_hint: "youtube.com (DNS query)",
    packets_in: 4_120,
    packets_out: 1_240,
    bytes_in: 5_210_000,
    bytes_out: 310_000,
    start_time: new Date(Date.now() - 240_000).toISOString(),
    last_seen: new Date(Date.now() - 5_000).toISOString(),
    duration_seconds: 235,
    tcp_state: "UDP_ACTIVE",
    vlan_id: 90,
    sensor_id: "sensor-core-01",
    client_id: "cli-04",
    pcap_available: false,
  },
];

export const MOCK_ALERTS: AlertItem[] = [
  {
    id: "alt-901",
    severity: "critical",
    title: "Unapproved MAC connected to IoT VLAN + outbound Tor relay probe",
    source: "Suricata + UniFi Inventory",
    affected_target: "10.10.40.77 (c8:02:8f:77:01:9a)",
    first_seen: new Date(Date.now() - 95_000).toISOString(),
    last_seen: new Date(Date.now() - 5_000).toISOString(),
    status: "open",
    owner: null,
    rule: "unauthorized_mac_and_threat_ip",
  },
  {
    id: "alt-902",
    severity: "high",
    title: "AP-ICU-Floor2 sustained high CPU (79.4%)",
    source: "UniFi Poller",
    affected_target: "AP-ICU-Floor2 (10.10.1.22)",
    first_seen: new Date(Date.now() - 900_000).toISOString(),
    last_seen: new Date(Date.now() - 45_000).toISOString(),
    status: "acknowledged",
    owner: "NetOps Engineer",
    rule: "device_cpu_threshold",
  },
  {
    id: "alt-903",
    severity: "medium",
    title: "Endpoint agent stale (>5m) on 9 managed hosts",
    source: "Fleet / osquery",
    affected_target: "Main Campus",
    first_seen: new Date(Date.now() - 1_800_000).toISOString(),
    last_seen: new Date(Date.now() - 240_000).toISOString(),
    status: "open",
    owner: null,
    rule: "endpoint_heartbeat_stale",
  },
];

export const MOCK_PACKETS: PacketSummary[] = [
  {
    id: "pkt-1",
    frame_no: 10421,
    timestamp: new Date(Date.now() - 14_000).toISOString(),
    src: "10.10.30.11",
    dst: "10.10.10.2",
    protocol: "DNS",
    length: 84,
    info: "Standard query 0x4b12 A outlook.office365.com",
    sensor: "sensor-core-01",
    truncated: false,
    encrypted_payload: false,
  },
  {
    id: "pkt-2",
    frame_no: 10422,
    timestamp: new Date(Date.now() - 13_980).toISOString(),
    src: "10.10.10.2",
    dst: "10.10.30.11",
    protocol: "DNS",
    length: 148,
    info: "Standard query response 0x4b12 A 52.96.165.130",
    sensor: "sensor-core-01",
    truncated: false,
    encrypted_payload: false,
  },
  {
    id: "pkt-3",
    frame_no: 10423,
    timestamp: new Date(Date.now() - 13_950).toISOString(),
    src: "10.10.30.11",
    dst: "52.96.165.130",
    protocol: "TLSv1.3",
    length: 128,
    info: "Client Hello (SNI=outlook.office365.com)",
    sensor: "sensor-core-01",
    truncated: true,
    encrypted_payload: true,
  },
  {
    id: "pkt-4",
    frame_no: 10424,
    timestamp: new Date(Date.now() - 12_100).toISOString(),
    src: "10.10.40.77",
    dst: "185.220.101.4",
    protocol: "TCP",
    length: 74,
    info: "41920 → 9001 [SYN] Seq=0 Win=64240 Len=0",
    sensor: "sensor-core-01",
    truncated: false,
    encrypted_payload: false,
  },
];

export function getMockPacketDetail(packetId: string, canViewPayload: boolean): PacketDetail {
  const pkt = MOCK_PACKETS.find((p) => p.id === packetId) ?? MOCK_PACKETS[0];
  return {
    id: pkt.id,
    frame_no: pkt.frame_no,
    tree: [
      {
        label: `Frame ${pkt.frame_no}: ${pkt.length} bytes on wire`,
        byte_range: [0, 14],
        children: [
          { label: "Interface", value: "eth1 (mirror-core)" },
          { label: "Capture Mode", value: pkt.truncated ? "Headers-only (snaplen 128)" : "Full header" },
        ],
      },
      {
        label: "Ethernet II",
        byte_range: [0, 14],
        children: [
          { label: "Source MAC", value: "a4:83:e7:55:19:04" },
          { label: "Destination MAC", value: "74:ac:b9:11:22:01" },
          { label: "802.1Q VLAN", value: "30" },
        ],
      },
      {
        label: `Internet Protocol Version 4, Src: ${pkt.src}, Dst: ${pkt.dst}`,
        byte_range: [14, 34],
      },
      {
        label: `${pkt.protocol} Payload / Summary`,
        value: pkt.info,
        encrypted: pkt.encrypted_payload,
        byte_range: [34, 64],
      },
    ],
    bytes_hex: canViewPayload
      ? "0000  74 ac b9 11 22 01 a4 83 e7 55 19 04 81 00 00 1e  t...\"....U......\n0010  08 00 45 00 00 54 4b 12 40 00 40 11 9e 1a 0a 0a  ..E..TK.@.@....."
      : null,
    payload_redacted_reason: canViewPayload
      ? null
      : "Payload bytes hidden: requires view_packet_payload permission and incident capture policy approval.",
  };
}

export function getMockValidation(siteId: string): ValidationReport {
  const nowIso = new Date().toISOString();
  const devices = MOCK_DEVICES.filter((d) => d.site_id === siteId);
  const clients = MOCK_CLIENTS.filter((c) => c.site_id === siteId);
  return {
    site_id: siteId,
    validated_at: nowIso,
    collection: {
      last_successful_collection_at: nowIso,
      last_attempt_at: nowIso,
      last_error_at: null,
      last_error: null,
      consecutive_failures: 0,
    },
    reconciliation: [
      {
        resource: "sites",
        api_total_count: 1,
        raw_fetched_count: 1,
        unique_normalized_count: 1,
        duplicate_ids: [],
        delta: 0,
        pages_processed: 1,
        pages: [{ page: 1, offset: 0, limit: 200, count: 1, totalCount: 1, received: 1 }],
        truncated: false,
        status: "match",
      },
      {
        resource: "devices",
        api_total_count: devices.length,
        raw_fetched_count: devices.length,
        unique_normalized_count: devices.length,
        duplicate_ids: [],
        delta: 0,
        pages_processed: 1,
        pages: [
          {
            page: 1,
            offset: 0,
            limit: 200,
            count: devices.length,
            totalCount: devices.length,
            received: devices.length,
          },
        ],
        truncated: false,
        status: "match",
      },
      {
        resource: "clients",
        api_total_count: clients.length,
        raw_fetched_count: clients.length,
        unique_normalized_count: clients.length,
        duplicate_ids: [],
        delta: 0,
        pages_processed: 1,
        pages: [
          {
            page: 1,
            offset: 0,
            limit: 200,
            count: clients.length,
            totalCount: clients.length,
            received: clients.length,
          },
        ],
        truncated: false,
        status: "match",
      },
    ],
    device_validation: devices.map((d) => ({
      id: d.id,
      name: d.name,
      model: d.model,
      role: d.role,
      state: d.state,
      cpu_pct: d.cpu_pct,
      mem_pct: d.mem_pct,
      uptime_seconds: d.uptime_seconds,
      num_clients: d.num_clients,
      uplink_rx_bytes_ps: null,
      uplink_tx_bytes_ps: null,
      raw_uplink_rx_bits_ps: null,
      raw_uplink_tx_bits_ps: null,
      last_heartbeat_at: d.last_seen,
      heartbeat_age_seconds: 8,
      stale: false,
      valid: true,
      issues: [],
    })),
    summary: {
      online_devices: devices.filter((d) => d.state === "online").length,
      offline_devices: devices.filter((d) => d.state === "offline").length,
      stale_device_stats: 0,
      devices_with_issues: 0,
    },
    field_coverage: [
      {
        field: "Sites, Devices & Active Clients Inventory",
        status: "collected",
        source: "Integration API v1",
        note: "Mock validation sample",
      },
    ],
  };
}

export function getMockHistoryOverview(
  range: HistoryRange,
  siteId: string
): HistoryOverviewResponse {
  const wanSeries = getMockTimeseries(range === "30d" ? "7d" : range, siteId);
  const clientSeries = wanSeries.map((pt, i) => ({
    timestamp: pt.timestamp,
    connected_clients: (siteId === "default" ? 240 : 60) + Math.round(Math.sin(i * 0.4) * 15),
    max_clients: siteId === "default" ? 260 : 70,
    min_clients: siteId === "default" ? 220 : 50,
    sample_count: 2,
  }));

  const rxValues = wanSeries.map((p) => p.rx_bps);
  const txValues = wanSeries.map((p) => p.tx_bps);
  const avg = (arr: number[]) => Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);

  return {
    summary: {
      wan: {
        samples: wanSeries.length,
        avg_rx_bps: avg(rxValues),
        max_rx_bps: Math.max(...rxValues),
        min_rx_bps: Math.min(...rxValues),
        avg_tx_bps: avg(txValues),
        max_tx_bps: Math.max(...txValues),
        min_tx_bps: Math.min(...txValues),
      },
      clients: {
        samples: clientSeries.length,
        avg_clients: avg(clientSeries.map((c) => c.connected_clients)),
        max_clients: Math.max(...clientSeries.map((c) => c.max_clients)),
        min_clients: Math.min(...clientSeries.map((c) => c.min_clients)),
      },
    },
    wan_series: wanSeries,
    client_series: clientSeries,
  };
}

export function getMockDeviceHistory(siteId: string, deviceId?: string): {
  points: DeviceHistoryPoint[];
  devices: UniFiDevice[];
  transitions: DeviceStatusTransition[];
} {
  const devices = MOCK_DEVICES.filter((d) => siteId === "all" || d.site_id === siteId);
  const target = devices.find((d) => d.id === deviceId) ?? devices[0];
  const now = Date.now();
  const points: DeviceHistoryPoint[] = target
    ? Array.from({ length: 16 }, (_, idx) => ({
        timestamp: new Date(now - (15 - idx) * 60_000).toISOString(),
        device_id: target.id,
        device_name: target.name,
        cpu_percent:
          target.cpu_pct !== null
            ? Number((target.cpu_pct + Math.sin(idx * 0.5) * 3.5).toFixed(1))
            : null,
        memory_percent:
          target.mem_pct !== null
            ? Number((target.mem_pct + Math.cos(idx * 0.3) * 1.2).toFixed(1))
            : null,
        uptime_seconds: target.uptime_seconds,
        sample_count: 2,
      }))
    : [];

  const transitions: DeviceStatusTransition[] = target
    ? [
        {
          time: new Date(now - 3_600_000).toISOString(),
          site_id: target.site_id,
          device_id: target.id,
          device_name: target.name,
          model: target.model,
          status: target.state,
          previous_status: null,
        },
      ]
    : [];

  return { points, devices, transitions };
}

export function getMockCollectorHealth(): {
  health: CollectorHealth;
  runs: CollectionRunRecord[];
} {
  const nowIso = new Date().toISOString();
  const runs: CollectionRunRecord[] = [
    {
      id: 12,
      job_name: "wan_metrics",
      site_id: null,
      started_at: new Date(Date.now() - 15_000).toISOString(),
      finished_at: nowIso,
      duration_ms: 420,
      status: "success",
      records_received: 1,
      records_normalized: 1,
      records_inserted: 1,
      records_skipped: 0,
      retry_count: 0,
      error_summary: null,
      resource_status: { wan: "ok" },
    },
    {
      id: 11,
      job_name: "devices_and_clients",
      site_id: null,
      started_at: new Date(Date.now() - 30_000).toISOString(),
      finished_at: new Date(Date.now() - 28_500).toISOString(),
      duration_ms: 1480,
      status: "success",
      records_received: 263,
      records_normalized: 263,
      records_inserted: 18,
      records_skipped: 0,
      retry_count: 0,
      error_summary: null,
      resource_status: { sites: "ok", devices: "ok", clients: "ok", networks: "ok" },
    },
  ];
  return {
    health: {
      running: true,
      intervals: { wanSec: 15, metricsSec: 30, inventorySec: 300 },
      active_jobs: [],
      stale: false,
      started_at: new Date(Date.now() - 3_600_000).toISOString(),
      last_attempt_at: nowIso,
      last_successful_collection_at: nowIso,
      last_error_at: null,
      last_error: null,
      last_duration_ms: 420,
      consecutive_failures: 0,
      total_runs: 12,
      total_retries: 0,
      total_inserted: 240,
      total_skipped: 2,
      skipped_overlapping_runs: 0,
      last_resource_status: { wan: "ok" },
      recent_runs: runs,
    },
    runs,
  };
}

export function getMockTrafficOverview(
  range: HistoryRange,
  siteId: string
): TrafficOverviewResponse {
  const hist = getMockHistoryOverview(range, siteId);
  const devices = MOCK_DEVICES.filter((d) => siteId === "all" || d.site_id === siteId);
  return {
    summary: hist.summary.wan,
    wan_series: hist.wan_series,
    wan_interfaces: [{ id: "wan-1", site_id: siteId, name: "Primary WAN", last_seen_at: new Date().toISOString() }],
    ap_uplinks: devices.map((d) => ({
      device_id: d.id,
      name: d.name,
      model: d.model,
      role: d.role,
      state: d.state,
      avg_rx_bps: d.role === "gateway" ? 6_800_000 : 1_250_000,
      avg_tx_bps: d.role === "gateway" ? 850_000 : 280_000,
      peak_rx_bps: d.role === "gateway" ? 9_500_000 : 2_100_000,
      peak_tx_bps: d.role === "gateway" ? 1_200_000 : 450_000,
      total_avg_bps: d.role === "gateway" ? 7_650_000 : 1_530_000,
      samples: 10,
      last_sample_at: new Date().toISOString(),
    })),
    applications: [],
    categories: [],
    top_talkers: [],
    availability: {
      wan_uplink: true,
      ap_uplink: true,
      client_bytes: false,
      dpi_usage: false,
    },
  };
}

export function getMockTrafficDiagnostics(siteId: string): TrafficDiagnosticsResponse {
  return {
    site_id: siteId,
    application_version: "11.1.61",
    stored_counts: {
      device_uplink_metrics: 42,
      traffic_snapshots: 0,
      dpi_categories: 35,
      dpi_applications: 2127,
      counter_resets_detected: 0,
    },
    capabilities: [
      {
        capability: "Gateway & AP Uplink Traffic Rates",
        endpoint: "/integration/v1/sites/{siteId}/devices/{deviceId}/statistics/latest",
        supported: true,
        note: "Collected in bits/s, converted ÷8 to B/s",
      },
      {
        capability: "Per-Client RX/TX Byte Counters",
        endpoint: "/integration/v1/sites/{siteId}/clients",
        supported: false,
        note: "Not available through current Official Integration API",
      },
    ],
    recent_runs: [
      {
        id: 1,
        site_id: siteId,
        start_time: new Date().toISOString(),
        end_time: new Date().toISOString(),
        status: "partial",
        records_collected: 13,
        counter_resets_detected: 0,
        errors: ["Per-client rxBytes/txBytes and DPI counters are not exposed by Official Integration API v1"],
      },
    ],
  };
}

export const MOCK_INVENTORY_DEVICES: InventoryDeviceRow[] = [
  {
    device_id: "dev-udm-01",
    mac: "74:ac:b9:11:22:01",
    site_id: "default",
    model: "UDMPRO",
    model_name: "Dream Machine Pro",
    serial: "UDM0001",
    firmware: "4.1.13",
    role: "gateway",
    name: "Core-UDM-Pro",
    ip_address: "10.10.1.1",
    is_online: 1,
    adopt_time_utc: new Date(Date.now() - 86400_000 * 30).toISOString(),
    first_seen_utc: new Date(Date.now() - 86400_000 * 30).toISOString(),
    last_seen_utc: new Date().toISOString(),
    updated_at_utc: new Date().toISOString(),
    upstream_device: null,
    upstream_port: null,
    uplink_type: null,
    uplink_speed_mbps: null,
    port_count: 11,
    client_count: 14,
  },
  {
    device_id: "dev-sw-core",
    mac: "74:ac:b9:11:22:10",
    site_id: "default",
    model: "USWPRO48P",
    model_name: "Switch Pro 48 PoE",
    serial: "USW0001",
    firmware: "7.1.26",
    role: "switch",
    name: "Core-USW-Pro-48-PoE",
    ip_address: "10.10.1.2",
    is_online: 1,
    adopt_time_utc: new Date(Date.now() - 86400_000 * 30).toISOString(),
    first_seen_utc: new Date(Date.now() - 86400_000 * 30).toISOString(),
    last_seen_utc: new Date().toISOString(),
    updated_at_utc: new Date().toISOString(),
    upstream_device: "dev-udm-01",
    upstream_port: 11,
    uplink_type: "wire",
    uplink_speed_mbps: 10000,
    port_count: 4,
    client_count: 20,
  },
  {
    device_id: "dev-ap-opd",
    mac: "74:ac:b9:11:22:41",
    site_id: "default",
    model: "U6PRO",
    model_name: "U6 Pro",
    serial: "UAP0001",
    firmware: "6.6.77",
    role: "ap",
    name: "AP-OPD-WingA",
    ip_address: "10.10.1.21",
    is_online: 1,
    adopt_time_utc: new Date(Date.now() - 86400_000 * 15).toISOString(),
    first_seen_utc: new Date(Date.now() - 86400_000 * 15).toISOString(),
    last_seen_utc: new Date().toISOString(),
    updated_at_utc: new Date().toISOString(),
    upstream_device: "dev-sw-core",
    upstream_port: 1,
    uplink_type: "wire",
    uplink_speed_mbps: 1000,
    port_count: 1,
    client_count: 48,
  },
];

export const MOCK_INVENTORY_PORTS: SwitchPortRow[] = [
  {
    device_id: "dev-sw-core",
    device_name: "Core-USW-Pro-48-PoE",
    device_mac: "74:ac:b9:11:22:10",
    device_model: "USWPRO48P",
    device_role: "switch",
    port_idx: 1,
    port_name: "Port 1 (OPD AP)",
    is_up: 1,
    speed_mbps: 1000,
    poe_enabled: 1,
    poe_state: "auto",
    poe_power_w: 8.4,
    vlan_id: 10,
    updated_at_utc: new Date().toISOString(),
    connected_clients: [],
  },
  {
    device_id: "dev-sw-core",
    device_name: "Core-USW-Pro-48-PoE",
    device_mac: "74:ac:b9:11:22:10",
    device_model: "USWPRO48P",
    device_role: "switch",
    port_idx: 2,
    port_name: "Port 2 (PACS)",
    is_up: 1,
    speed_mbps: 1000,
    poe_enabled: 0,
    poe_state: "off",
    poe_power_w: null,
    vlan_id: 20,
    updated_at_utc: new Date().toISOString(),
    connected_clients: [
      { client_id: "cli-01", hostname: "pacs-archive-01", mac: "00:1b:21:aa:44:10", vlan_id: 20 },
    ],
  },
  {
    device_id: "dev-sw-core",
    device_name: "Core-USW-Pro-48-PoE",
    device_mac: "74:ac:b9:11:22:10",
    device_model: "USWPRO48P",
    device_role: "switch",
    port_idx: 3,
    port_name: "Port 3 (Spare)",
    is_up: 0,
    speed_mbps: null,
    poe_enabled: 1,
    poe_state: "fault",
    poe_power_w: 0,
    vlan_id: null,
    updated_at_utc: new Date().toISOString(),
    connected_clients: [],
  },
];

export const MOCK_INVENTORY_NETWORKS: InventoryNetworkRow[] = [
  {
    network_id: "net-1",
    site_id: "default",
    name: "Management",
    purpose: "corporate",
    vlan_id: 10,
    subnet_cidr: "10.10.10.1/24",
    gateway_ip: "10.10.10.1",
    dhcp_enabled: 1,
    dhcp_start: "10.10.10.50",
    dhcp_stop: "10.10.10.250",
    updated_at_utc: new Date().toISOString(),
    client_count: 14,
    device_count: 3,
  },
  {
    network_id: "net-2",
    site_id: "default",
    name: "Clinical-Imaging",
    purpose: "corporate",
    vlan_id: 20,
    subnet_cidr: "10.10.20.1/24",
    gateway_ip: "10.10.20.1",
    dhcp_enabled: 1,
    dhcp_start: "10.10.20.50",
    dhcp_stop: "10.10.20.250",
    updated_at_utc: new Date().toISOString(),
    client_count: 46,
    device_count: 1,
  },
];

export const MOCK_INVENTORY_CLIENTS: InventoryClientRow[] = [
  {
    client_id: "00:1b:21:aa:44:10::default",
    mac: "00:1b:21:aa:44:10",
    site_id: "default",
    hostname: "pacs-archive-01",
    ap_mac: null,
    ap_name: null,
    switch_mac: "74:ac:b9:11:22:10",
    switch_name: "Core-USW-Pro-48-PoE",
    switch_port: 2,
    vlan_id: 20,
    network_id: "net-2",
    network_name: "Clinical-Imaging",
    is_wired: 1,
    signal_dbm: null,
    tx_rate_mbps: 1000,
    rx_rate_mbps: 1000,
    assoc_time_utc: new Date().toISOString(),
    first_seen_utc: new Date().toISOString(),
    last_seen_utc: new Date().toISOString(),
  },
];

export const MOCK_INVENTORY_CHANGES: InventoryChangeRow[] = [
  {
    id: 1,
    entity_type: "client",
    entity_id: "a4:83:e7:55:19:04::default",
    change_type: "moved_ap",
    field: "ap_mac",
    old_value: "74:ac:b9:11:22:41",
    new_value: "74:ac:b9:11:22:42",
    observed_at_utc: new Date().toISOString(),
  },
];

export const MOCK_TOPOLOGY: TopologyResponse = {
  nodes: MOCK_INVENTORY_DEVICES.map((d) => ({
    device_id: d.device_id,
    name: d.name ?? d.mac,
    model: d.model,
    role: d.role,
    mac: d.mac,
    ip_address: d.ip_address,
    is_online: d.is_online,
    client_count: d.client_count,
  })),
  edges: [
    { from: "dev-udm-01", to: "dev-sw-core", source: "lldp", port: 11, uplink_type: "wire", speed_mbps: 10000 },
    { from: "dev-sw-core", to: "dev-ap-opd", source: "uplink", port: 1, uplink_type: "wire", speed_mbps: 1000 },
  ],
  roots: [
    {
      device_id: "dev-udm-01",
      name: "Core-UDM-Pro",
      model: "UDMPRO",
      role: "gateway",
      mac: "74:ac:b9:11:22:01",
      ip_address: "10.10.1.1",
      is_online: 1,
      client_count: 14,
      edge: null,
      children: [
        {
          device_id: "dev-sw-core",
          name: "Core-USW-Pro-48-PoE",
          model: "USWPRO48P",
          role: "switch",
          mac: "74:ac:b9:11:22:10",
          ip_address: "10.10.1.2",
          is_online: 1,
          client_count: 20,
          edge: { parentId: "dev-udm-01", source: "lldp", port: 11, uplinkType: "wire", speedMbps: 10000 },
          children: [
            {
              device_id: "dev-ap-opd",
              name: "AP-OPD-WingA",
              model: "U6PRO",
              role: "ap",
              mac: "74:ac:b9:11:22:41",
              ip_address: "10.10.1.21",
              is_online: 1,
              client_count: 48,
              edge: { parentId: "dev-sw-core", source: "uplink", port: 1, uplinkType: "wire", speedMbps: 1000 },
              children: [],
            },
          ],
        },
      ],
    },
  ],
  orphans: [],
  cycles_detected: [],
};

export function getMockInventorySummary(): InventorySummaryResponse {
  return {
    devices: { total: 3, online: 3, offline: 0, by_role: { gateway: 1, switch: 1, ap: 1, unknown: 0 } },
    networks: 2,
    vlans: 2,
    clients: 1,
    ports: 3,
  };
}

export function getMockInventoryDiagnostics(): InventoryDiagnosticsResponse {
  return {
    local_configured: true,
    local_error: null,
    capabilities: [
      { capability: "Device inventory (detailed)", endpoint: "stat/device", http_status: 200, available: true, record_count: 3, sample_keys: ["mac", "port_table"], note: "Available" },
      { capability: "Active clients (full)", endpoint: "stat/sta", http_status: 200, available: true, record_count: 1, sample_keys: ["mac", "vlan"], note: "Available" },
    ],
    reconciliation: {
      inventory_devices: 3,
      integration_devices: 3,
      device_delta: 0,
      inventory_clients: 1,
      integration_clients: 1,
      client_delta: 0,
    },
    summary: getMockInventorySummary(),
    change_log_count: 1,
    stale_device_records: 0,
    sync_runs: [
      {
        run_id: 1,
        started_at_utc: new Date().toISOString(),
        finished_at_utc: new Date().toISOString(),
        status: "ok",
        devices_upserted: 3,
        clients_upserted: 1,
        networks_upserted: 2,
        ports_upserted: 3,
        errors: null,
      },
    ],
  };
}

export const MOCK_TRAFFIC_FLOWS: TrafficFlowRow[] = [
  {
    flow_id: "flow-1",
    site_id: "default",
    observed_at_utc: new Date().toISOString(),
    action: "allowed",
    direction: "outgoing",
    protocol: "UDP",
    service: "HTTPS",
    risk: "low",
    client_mac: "74:27:ea:00:4f:50",
    client_ip: "172.17.24.249",
    client_name: "Hrish-HR",
    dst_ip: "142.251.153.120",
    dst_port: 443,
    dst_domain: "ssl.gstatic.com",
    dst_region: "US",
    dst_zone: "External",
    wan_network: "TATA",
    app_id: 195,
    app_name: "Google Services",
    category_id: 20,
    category_name: "Web / Cloud",
    policy_name: "Allow All Traffic",
    flow_count: 1,
    duration_ms: 205251,
    rx_bytes: 6372,
    tx_bytes: 5190,
  },
];

export const MOCK_SYSLOG_EVENTS: SystemLogEventRow[] = [
  {
    event_id: "evt-1",
    site_id: "default",
    occurred_at_utc: new Date().toISOString(),
    category: "CLIENT_DEVICES",
    subcategory: "MONITORING_WIFI",
    event_type: "CLIENT_CONNECTED_WIRELESS",
    severity: "low",
    title: "WiFi Client Connected",
    message: "Apple iPhone 16 Pro connected to SCEH 2.0 on Peads F1.",
  },
];

export const MOCK_ALERT_RULES: AlertRuleRow[] = [
  {
    rule_id: "device_offline",
    name: "UniFi Device Offline",
    metric_type: "device_offline",
    threshold_value: 1,
    window_minutes: 5,
    severity: "high",
    enabled: 1,
    updated_at_utc: new Date().toISOString(),
  },
  {
    rule_id: "high_cpu",
    name: "Device CPU Sustained High (%)",
    metric_type: "high_cpu",
    threshold_value: 85,
    window_minutes: 5,
    severity: "high",
    enabled: 1,
    updated_at_utc: new Date().toISOString(),
  },
];

export function getMockFlowDiagnostics(): FlowDiagnosticsResponse {
  const now = Date.now();
  return {
    running: true,
    total_flows: 48704,
    blocked_flows: 184,
    flow_max_rows: 250000,
    retention_days: 7,
    oldest_flow_at: new Date(now - 6 * 86400_000).toISOString(),
    newest_flow_at: new Date(now - 30_000).toISOString(),
    ingest_rate_per_hour: 342.5,
    effective_retention_hours: 168,
    pruned_by: "none",
    flow_coverage_24h: {
      flow_bytes: 1_550_000_000,
      wan_bytes: 1_780_000_000,
      flow_coverage_pct: 87.1,
    },
    hourly_rollup_rows: 1420,
    client_hourly_rows: 610,
    oldest_rollup_at: new Date(now - 14 * 86400_000).toISOString(),
    rollup_retention_days: 90,
    syslog_count: 1,
    open_alerts: 1,
    sync_runs: [
      {
        run_id: 1,
        started_at_utc: new Date().toISOString(),
        finished_at_utc: new Date().toISOString(),
        status: "ok",
        flows_inserted: 1,
        flows_pruned: 0,
        syslog_inserted: 1,
        alerts_triggered: 1,
        errors: null,
      },
    ],
  };
}

export function getMockDashboardTopApps(siteId: string): DashboardTopAppsResponse {
  if (siteId === "branch-west") {
    return {
      total_observed_bytes: 0,
      total_flows: 0,
      items: [],
      available: false,
      ranking_metric: "total_bytes",
      reason: "Traffic flow logging is not configured for West Clinic.",
    };
  }
  return {
    total_observed_bytes: 1_550_000_000,
    total_flows: 420,
    available: true,
    ranking_metric: "total_bytes",
    reason: null,
    items: [
      {
        rank: 1,
        app_id: 195,
        app_name: "Google Services",
        category_id: 20,
        category_name: "Web / Cloud",
        rx_bytes: 720_000_000,
        tx_bytes: 110_000_000,
        total_bytes: 830_000_000,
        client_count: 68,
        flow_count: 192,
        share_pct: 53.5,
      },
      {
        rank: 2,
        app_id: 244,
        app_name: "Microsoft 365",
        category_id: 8,
        category_name: "Productivity",
        rx_bytes: 390_000_000,
        tx_bytes: 130_000_000,
        total_bytes: 520_000_000,
        client_count: 42,
        flow_count: 135,
        share_pct: 33.5,
      },
      {
        rank: 3,
        app_id: 112,
        app_name: "YouTube",
        category_id: 4,
        category_name: "Media Streaming",
        rx_bytes: 185_000_000,
        tx_bytes: 15_000_000,
        total_bytes: 200_000_000,
        client_count: 19,
        flow_count: 93,
        share_pct: 12.9,
      },
    ],
  };
}

export function getMockDashboardTopClients(siteId: string): DashboardTopClientsResponse {
  if (siteId === "branch-west") {
    return {
      total_observed_bytes: 0,
      total_flows: 0,
      items: [],
      available: false,
      ranking_metric: "total_bytes",
      reason: "Client flow telemetry is not collected for West Clinic.",
    };
  }
  return {
    total_observed_bytes: 1_550_000_000,
    total_flows: 420,
    available: true,
    ranking_metric: "total_bytes",
    reason: null,
    items: [
      {
        rank: 1,
        client_id: "00:1b:21:aa:44:10",
        hostname: "pacs-archive-01",
        ip: "10.10.20.15",
        mac: "00:1b:21:aa:44:10",
        vlan_id: 20,
        network_name: "Clinical-Imaging",
        associated_device: "Core-USW-Pro-48-PoE",
        is_wired: true,
        rx_bytes: 610_000_000,
        tx_bytes: 210_000_000,
        total_bytes: 820_000_000,
        flow_count: 145,
        share_pct: 52.9,
      },
      {
        rank: 2,
        client_id: "a4:83:e7:55:19:04",
        hostname: "nurse-station-02",
        ip: "10.10.30.42",
        mac: "a4:83:e7:55:19:04",
        vlan_id: 30,
        network_name: "Staff-WiFi",
        associated_device: "AP-OPD-WingA",
        is_wired: false,
        rx_bytes: 420_000_000,
        tx_bytes: 65_000_000,
        total_bytes: 485_000_000,
        flow_count: 112,
        share_pct: 31.3,
      },
    ],
  };
}

export function getMockCaptureCapabilities(): CaptureCapabilitiesResponse {
  return {
    probed_at_utc: new Date().toISOString(),
    decoder: "node-native-pcap-pcapng",
    tshark_installed: false,
    retention_policy: {
      retention_days: 14,
      max_total_bytes: 500 * 1024 * 1024,
      max_file_bytes: 50 * 1024 * 1024,
    },
    sources: [
      {
        source_id: "udm_ssh_tcpdump",
        name: "UDM Pro Max SSH tcpdump",
        source_type: "ssh_tcpdump",
        host: "172.17.30.1",
        status: "unavailable",
        reason: "Gateway SSH is disabled or unreachable on 172.17.30.1:22 (TCP port 22 ECONNREFUSED).",
        interfaces: ["br0", "eth8", "eth9", "eth4"],
        supports_live_capture: false,
        supports_pcap_upload: false,
        formats: ["pcap"],
        filters_supported: ["src_ip", "dst_ip", "src_port", "dst_port", "protocol", "subnet", "bpf"],
        capabilities: { ssh_port_open: false, key_configured: false, full_packet_capable: true },
        last_probed_utc: new Date().toISOString(),
      },
      {
        source_id: "pcap_import",
        name: "Controlled PCAP/PCAPNG File Analyzer",
        source_type: "file_ingest",
        host: "backend-local",
        status: "available",
        reason: "Accepts authorized .pcap/.pcapng files into isolated backend storage for protocol decoding.",
        interfaces: ["pcap-upload"],
        supports_live_capture: false,
        supports_pcap_upload: true,
        formats: ["pcap", "pcapng"],
        filters_supported: ["src_ip", "dst_ip", "src_port", "dst_port", "protocol", "subnet"],
        capabilities: { parser: "node-native-pcap-pcapng" },
        last_probed_utc: new Date().toISOString(),
      },
    ],
  };
}

export const MOCK_CAPTURE_SESSIONS: CaptureSessionRow[] = [
  {
    session_id: "cap-demo-01",
    site_id: "default",
    source_id: "pcap_import",
    interface_name: "pcap-upload",
    capture_filter: null,
    snaplen: 128,
    duration_limit_sec: null,
    max_packets: null,
    max_bytes: 52428800,
    status: "completed",
    started_at_utc: new Date(Date.now() - 120_000).toISOString(),
    stopped_at_utc: new Date(Date.now() - 60_000).toISOString(),
    packets_captured: 3,
    bytes_captured: 1024,
    dropped_packets: null,
    file_id: "file-demo-01",
    format: "pcap",
    file_size_bytes: 1024,
    sha256: "demo-sha256",
    parse_status: "ok",
    parse_errors: null,
    error_message: null,
    created_by: "administrator",
    created_at_utc: new Date(Date.now() - 120_000).toISOString(),
    updated_at_utc: new Date(Date.now() - 60_000).toISOString(),
  },
];

export const MOCK_PACKET_AUDIT: PacketAuditEventRow[] = [
  {
    audit_id: 1,
    session_id: "cap-demo-01",
    action: "imported",
    actor: "administrator",
    detail: "Imported PCAP (1024 bytes)",
    created_at_utc: new Date(Date.now() - 60_000).toISOString(),
  },
];

export function getMockTrafficInvestigation(timestamp: string, siteId: string): TrafficInvestigationResponse {
  const ts = new Date(timestamp || Date.now());
  const start = new Date(Math.floor(ts.getTime() / 30000) * 30000);
  const end = new Date(start.getTime() + 30000);
  const apps = getMockDashboardTopApps(siteId);
  const clients = getMockDashboardTopClients(siteId);
  return {
    selected_timestamp: ts.toISOString(),
    bucket_start: start.toISOString(),
    bucket_end: end.toISOString(),
    interval_sec: 30,
    resolution_disclosure: "WAN metrics are bucketed at 30s resolution while UniFi v2 traffic flows sync every ~60s.",
    wan_metrics: {
      has_samples: true,
      sample_count: 2,
      rx_bps: 28_500_000,
      tx_bps: 7_200_000,
      rx_bits_per_second: 228_000_000,
      tx_bits_per_second: 57_600_000,
      max_rx_bps: 31_000_000,
      max_tx_bps: 8_100_000,
    },
    top_applications: apps.items,
    top_clients: clients.items,
    related_flows: siteId === "branch-west" ? [] : MOCK_TRAFFIC_FLOWS,
    flows_summary: {
      available: apps.available,
      total_flows: apps.total_flows,
      total_observed_bytes: apps.total_observed_bytes,
    },
    packet_captures: {
      available: siteId !== "branch-west",
      sessions:
        siteId === "branch-west"
          ? []
          : [
              {
                session_id: "cap-demo-01",
                source_id: "pcap_import",
                interface_name: "pcap-upload",
                status: "completed",
                started_at_utc: start.toISOString(),
                stopped_at_utc: end.toISOString(),
                packets_captured: 3,
                bytes_captured: 1024,
                format: "pcap",
                file_size_bytes: 1024,
              },
            ],
    },
  };
}

export function getMockSecurityPosture(): SecurityPostureResponse {
  return {
    summary: {
      total_policies: 2,
      enabled_policies: 2,
      custom_policies: 1,
      block_policies: 1,
      logging_enabled: 1,
      blocked_flows: 14,
      blocked_bytes: 48200,
      security_events: 1,
      open_alerts: 2,
    },
    last_sync: {
      run_id: 1,
      started_at_utc: new Date().toISOString(),
      finished_at_utc: new Date().toISOString(),
      status: "ok",
      policies_upserted: 2,
      errors: null,
    },
    policies: [
      {
        policy_id: "pol-custom-1",
        site_id: "default",
        name: "Block External DNS Overridable",
        action: "BLOCK",
        enabled: 1,
        predefined: 0,
        rule_index: 10000,
        ip_version: "IPV4",
        protocol: "udp",
        connection_state_type: "ALL",
        logging: 1,
        src_zone_id: "lan-zone",
        src_target: "ANY",
        dst_zone_id: "wan-zone",
        dst_target: "ANY",
        schedule_mode: "ALWAYS",
        updated_at_utc: new Date().toISOString(),
      },
      {
        policy_id: "pol-predef-1",
        site_id: "default",
        name: "Allow All Traffic",
        action: "ALLOW",
        enabled: 1,
        predefined: 1,
        rule_index: 2147483647,
        ip_version: "BOTH",
        protocol: "all",
        connection_state_type: "ALL",
        logging: 0,
        src_zone_id: "lan-zone",
        src_target: "ANY",
        dst_zone_id: "wan-zone",
        dst_target: "ANY",
        schedule_mode: "ALWAYS",
        updated_at_utc: new Date().toISOString(),
      },
    ],
    blocked_by_policy: [
      { policy_name: "Block External DNS Overridable", flow_count: 14, client_count: 3, total_bytes: 48200 },
    ],
    blocked_destinations: [
      {
        destination: "doh.opendns.com",
        dst_ip: "208.67.222.222",
        dst_port: 443,
        dst_region: "US",
        policy_name: "Block External DNS Overridable",
        flow_count: 9,
        total_bytes: 31200,
      },
    ],
    blocked_clients: [
      { client_mac: "aa:11:22:33:44:55", client_name: "OPD-Kiosk-01", client_ip: "172.17.25.88", flow_count: 9, total_bytes: 31200 },
    ],
    security_events: MOCK_SYSLOG_EVENTS,
    capabilities: [
      { source: "v2/api/site/{site}/firewall-policies", capability: "Zone Firewall Policies", available: true, note: "Exposed on UniFi Network 11.1.61 local v2 API." },
      { source: "stat/ips/event & v2/threats", capability: "Legacy IDS/IPS Event Feed", available: false, note: "Returns HTTP 404 on UniFi Network 11.1.61." },
    ],
  };
}

export function getMockProtocolBreakdown(): ProtocolBreakdownResponse {
  return {
    total_observed_bytes: 1_550_000_000,
    total_flows: 420,
    available: true,
    transports: [
      { protocol: "TCP", flow_count: 290, total_bytes: 1_120_000_000, share_pct: 72.3 },
      { protocol: "UDP", flow_count: 130, total_bytes: 430_000_000, share_pct: 27.7 },
    ],
    items: [
      { protocol: "TCP", service: "HTTPS", dst_port: 443, flow_count: 240, blocked_count: 2, client_count: 52, rx_bytes: 950_000_000, tx_bytes: 120_000_000, total_bytes: 1_070_000_000, share_pct: 69.0 },
      { protocol: "UDP", service: "DNS", dst_port: 53, flow_count: 95, blocked_count: 12, client_count: 68, rx_bytes: 18_000_000, tx_bytes: 6_000_000, total_bytes: 24_000_000, share_pct: 1.5 },
    ],
  };
}

export function getMockDnsTlsMetadata(): DnsTlsMetadataResponse {
  return {
    flow_domains: [
      {
        domain_or_host: "ssl.gstatic.com",
        service: "HTTPS",
        protocol: "UDP",
        dst_port: 443,
        app_name: "Google Services",
        category_name: "Web / Cloud",
        action: "allowed",
        flow_count: 42,
        client_count: 18,
        rx_bytes: 28_000_000,
        tx_bytes: 4_100_000,
        total_bytes: 32_100_000,
        last_seen_utc: new Date().toISOString(),
      },
    ],
    packet_dns_tls: [
      {
        id: "pkt-dns-1",
        session_id: "cap-demo-01",
        frame_no: 1,
        timestamp_utc: new Date().toISOString(),
        src_ip: "10.10.20.15",
        dst_ip: "10.10.1.5",
        src_port: 54120,
        dst_port: 53,
        protocol: "DNS",
        length_bytes: 74,
        info: "Standard query A pacs.hospital.local",
      },
    ],
    visibility_limits: [
      "UniFi v2 traffic flows expose destination domain hints only when classified by gateway DPI.",
      "TLS 1.3 encrypts server certificates and application payloads.",
    ],
  };
}

export function getMockReport(type: string): GeneratedReportResponse {
  if (type === "top_clients") {
    return {
      report_type: type,
      generated_at_utc: new Date().toISOString(),
      from: new Date(Date.now() - 86_400_000).toISOString(),
      to: new Date().toISOString(),
      row_count: 2,
      columns: [
        { key: "rank", label: "Rank" },
        { key: "hostname", label: "Client" },
        { key: "ip", label: "IP Address" },
        { key: "rx_bytes", label: "Download Bytes" },
        { key: "tx_bytes", label: "Upload Bytes" },
        { key: "total_bytes", label: "Total Bytes" },
      ],
      rows: [
        {
          rank: 1,
          hostname: "pacs-archive-01",
          ip: "10.10.20.15",
          rx_bytes: 610_000_000,
          tx_bytes: 210_000_000,
          total_bytes: 820_000_000,
        },
        {
          rank: 2,
          hostname: "nurse-station-02",
          ip: "10.10.30.42",
          rx_bytes: 420_000_000,
          tx_bytes: 180_000_000,
          total_bytes: 600_000_000,
        },
      ],
    };
  }
  return {
    report_type: type,
    generated_at_utc: new Date().toISOString(),
    from: new Date(Date.now() - 86_400_000).toISOString(),
    to: new Date().toISOString(),
    row_count: 2,
    columns: [
      { key: "rank", label: "Rank" },
      { key: "app_name", label: "Application" },
      { key: "category_name", label: "Category" },
      { key: "rx_bytes", label: "Download Bytes" },
      { key: "tx_bytes", label: "Upload Bytes" },
      { key: "total_bytes", label: "Total Bytes" },
      { key: "share_pct", label: "Share %" },
    ],
    rows: [
      {
        rank: 1,
        app_name: "Google Services",
        category_name: "Web / Cloud",
        rx_bytes: 720_000_000,
        tx_bytes: 110_000_000,
        total_bytes: 830_000_000,
        share_pct: 53.5,
      },
      {
        rank: 2,
        app_name: "Microsoft 365",
        category_name: "Productivity",
        rx_bytes: 390_000_000,
        tx_bytes: 130_000_000,
        total_bytes: 520_000_000,
        share_pct: 33.5,
      },
    ],
  };
}

export function getMockAdminOverview(): AdminOverviewResponse {
  return {
    db_size_bytes: 24_500_000,
    capture_storage_bytes: 1024,
    table_counts: {
      traffic_flows: 48704,
      firewall_policies: 161,
      system_log_events: 2415,
      packet_capture_sessions: 1,
      alert_events: 2,
    },
    collectors: [
      { id: "collector_wan", name: "WAN Throughput Collector (Phase 3)", interval_sec: 15, running: true },
      { id: "flow_sync", name: "v2 Traffic Flows, Syslog, Policies & Alerts (Phases 6 & 8)", interval_sec: 60, running: true },
    ],
    retention_policies: {
      traffic_flows_days: 7,
      traffic_flows_max_rows: 250000,
      packet_captures_days: 14,
      packet_captures_max_bytes: 524288000,
      packet_captures_max_file_bytes: 52428800,
    },
    audit_events: MOCK_PACKET_AUDIT,
  };
}

export function getMockOverviewTopUsage(
  siteId: string,
  opts: {
    range?: string;
    metric?: "total" | "rx" | "tx";
    network?: string;
    app?: string;
    client?: string;
    includeUsers?: boolean;
  } = {}
): OverviewTopUsageResponse {
  const now = Date.now();
  const buckets = Array.from({ length: 6 }, (_, i) =>
    new Date(now - (5 - i) * 3600_000).toISOString()
  );

  if (siteId === "branch-west") {
    return {
      from: buckets[0],
      to: new Date(now).toISOString(),
      resolution: "unavailable",
      bucket_seconds: 3600,
      metric: opts.metric || "total",
      coverage: { flow_bytes: null, wan_bytes: null, flow_coverage_pct: null },
      totals: { bytes_rx: null, bytes_tx: null },
      networks: [],
      applications: [],
      other_applications: { bytes_rx: 0, bytes_tx: 0, share_pct: 0 },
      app_series: { buckets, series: [] },
      users_restricted: !opts.includeUsers,
      users: opts.includeUsers ? [] : null,
      other_users: opts.includeUsers ? { bytes_rx: 0, bytes_tx: 0, share_pct: 0 } : null,
      user_series: opts.includeUsers ? { buckets, series: [] } : null,
      user_app_matrix: opts.includeUsers ? { users: [], apps: [], bytes: [] } : null,
    };
  }

  const allApps = [
    { app_id: 195, name: "Google Services", category: "Web / Cloud", bytes_rx: 720_000_000, bytes_tx: 110_000_000, share_pct: 53.5, flows: 192, blocked_flows: 0, clients: 68 },
    { app_id: 244, name: "Microsoft 365", category: "Productivity", bytes_rx: 390_000_000, bytes_tx: 130_000_000, share_pct: 33.5, flows: 135, blocked_flows: 0, clients: 42 },
    { app_id: 112, name: "YouTube", category: "Media Streaming", bytes_rx: 185_000_000, bytes_tx: 15_000_000, share_pct: 12.9, flows: 93, blocked_flows: 2, clients: 19 },
  ];
  const allUsers = [
    { client_id: "00:1b:21:aa:44:10", mac: "00:1b:21:aa:44:10", name: "pacs-archive-01", ip: "10.10.20.15", network: "VLAN 20", bytes_rx: 610_000_000, bytes_tx: 210_000_000, share_pct: 52.9, flows: 145, blocked_flows: 0, top_app: "Google Services" },
    { client_id: "a4:83:e7:55:19:04", mac: "a4:83:e7:55:19:04", name: "nurse-station-02", ip: "10.10.30.42", network: "VLAN 30", bytes_rx: 420_000_000, bytes_tx: 180_000_000, share_pct: 38.7, flows: 110, blocked_flows: 1, top_app: "Microsoft 365" },
  ];

  const includeUsers = opts.includeUsers !== false;
  const filteredApps = opts.client
    ? allApps.slice(0, 2)
    : allApps;
  const filteredUsers = opts.app
    ? allUsers.filter((u) => u.top_app.toLowerCase() === opts.app?.toLowerCase() || allUsers[0].client_id === u.client_id)
    : allUsers;

  return {
    from: buckets[0],
    to: new Date(now).toISOString(),
    resolution: opts.range === "30d" ? "hourly_rollup" : "flow",
    bucket_seconds: 3600,
    metric: opts.metric || "total",
    coverage: { flow_bytes: 1_550_000_000, wan_bytes: 1_780_000_000, flow_coverage_pct: 87.1 },
    totals: { bytes_rx: 1_295_000_000, bytes_tx: 255_000_000 },
    networks: [
      { id: "20", vlan_id: 20, name: "Clinical-Imaging" },
      { id: "30", vlan_id: 30, name: "Staff-WiFi" },
    ],
    applications: filteredApps,
    other_applications: { bytes_rx: 0, bytes_tx: 0, share_pct: 0 },
    app_series: {
      buckets,
      series: filteredApps.map((a, idx) => ({
        app_id: a.app_id,
        name: a.name,
        bytes: buckets.map((_, bi) => Math.round((a.bytes_rx + a.bytes_tx) / 6) + idx * 1000 + bi * 500),
      })),
    },
    users_restricted: !includeUsers,
    users: includeUsers ? filteredUsers : null,
    other_users: includeUsers ? { bytes_rx: 95_000_000, bytes_tx: 35_000_000, share_pct: 8.4 } : null,
    user_series: includeUsers
      ? {
          buckets,
          series: filteredUsers.map((u) => ({
            client_id: u.client_id,
            name: u.name,
            bytes: buckets.map((_, bi) => Math.round((u.bytes_rx + u.bytes_tx) / 6) + bi * 1000),
          })),
        }
      : null,
    user_app_matrix: includeUsers
      ? {
          users: filteredUsers.map((u) => ({ client_id: u.client_id, name: u.name })),
          apps: filteredApps.map((a) => ({ app_id: a.app_id, name: a.name })),
          bytes: filteredUsers.map((u) =>
            filteredApps.map((_, ai) => (ai === 0 ? Math.round(u.bytes_rx * 0.6) : Math.round(u.bytes_rx * 0.2)))
          ),
        }
      : null,
  };
}

export function getMockOverviewTopUsageUserDetail(
  clientId: string,
  _siteId: string
): OverviewTopUsageUserDetailResponse {
  const now = Date.now();
  const buckets = Array.from({ length: 6 }, (_, i) =>
    new Date(now - (5 - i) * 3600_000).toISOString()
  );
  return {
    client_id: clientId,
    resolution: "flow",
    from: buckets[0],
    to: new Date(now).toISOString(),
    user: {
      client_id: clientId,
      mac: clientId,
      name: clientId === "00:1b:21:aa:44:10" ? "pacs-archive-01" : "nurse-station-02",
      ip: clientId === "00:1b:21:aa:44:10" ? "10.10.20.15" : "10.10.30.42",
      network: "Clinical-Imaging",
      vlan_id: 20,
      bytes_rx: 610_000_000,
      bytes_tx: 210_000_000,
      flows: 145,
      blocked_flows: 1,
    },
    buckets,
    series: {
      bytes_rx: buckets.map((_, i) => 90_000_000 + i * 5_000_000),
      bytes_tx: buckets.map((_, i) => 30_000_000 + i * 2_000_000),
    },
    app_mix: [
      { app_id: 195, name: "Google Services", category: "Web / Cloud", bytes_rx: 420_000_000, bytes_tx: 110_000_000, share_pct: 64.6, flows: 90 },
      { app_id: 244, name: "Microsoft 365", category: "Productivity", bytes_rx: 190_000_000, bytes_tx: 100_000_000, share_pct: 35.4, flows: 55 },
    ],
    hour_heatmap: [
      { day: buckets[0].slice(0, 10), hour: 9, bytes_rx: 250_000_000, bytes_tx: 80_000_000, total_bytes: 330_000_000 },
      { day: buckets[0].slice(0, 10), hour: 10, bytes_rx: 360_000_000, bytes_tx: 130_000_000, total_bytes: 490_000_000 },
    ],
    top_destinations: [
      { destination: "ssl.gstatic.com", bytes_rx: 310_000_000, bytes_tx: 45_000_000, flows: 62, blocked_flows: 0 },
      { destination: "doh.opendns.com", bytes_rx: 12_000_000, bytes_tx: 4_000_000, flows: 4, blocked_flows: 1 },
    ],
  };
}

export function getMockPerformanceDiagnostics(): PerformanceDiagnosticsResponse {
  return {
    slow_threshold_ms: 300,
    routes: [
      {
        route: "GET /api/v1/overview",
        count: 14,
        p50_ms: 1.4,
        p95_ms: 3.2,
        avg_db_ms: 0.2,
        avg_unifi_ms: 0,
        avg_serialize_ms: 0.3,
        cache_hit_pct: 85.7,
        last_bytes: 1120,
        last_status: 200,
      },
      {
        route: "GET /api/v1/overview/top-usage",
        count: 6,
        p50_ms: 3.1,
        p95_ms: 142.0,
        avg_db_ms: 21.5,
        avg_unifi_ms: 0,
        avg_serialize_ms: 1.2,
        cache_hit_pct: 83.3,
        last_bytes: 4920,
        last_status: 200,
      },
    ],
    cache: {
      entries: 18,
      max_entries: 256,
      in_flight: 0,
      hits: 42,
      misses: 10,
      coalesced: 4,
      errors_skipped: 0,
      hit_rate_pct: 82.1,
    },
    event_loop: {
      mean_ms: 0.4,
      p95_ms: 1.2,
      max_ms: 4.5,
    },
    slow_requests: [],
    sqlite: {
      journal_mode: "wal",
      synchronous: 1,
    },
  };
}

export function getMockWebsitesSummary(siteId: string): WebsitesSummaryResponse {
  if (siteId === "branch-west") {
    return {
      denominator_definition: "Eligible retained flows in window carrying a non-empty destination IP.",
      observed_domains: 0,
      flow_confirmed_domains: 0,
      dns_only_domains: 0,
      unclassified_domains: 0,
      distinct_clients: 0,
      eligible_flows: 0,
      covered_flows: 0,
      domain_coverage_pct: null,
      eligible_bytes: 0,
      covered_bytes: 0,
      domain_byte_coverage_pct: null,
      unknown_flows_with_domain: 0,
      unknown_flows_without_domain: 0,
      ambiguous_flows: 0,
      encrypted_unobserved_flows: 0,
    };
  }
  return {
    denominator_definition: "Eligible retained flows in window carrying a non-empty destination IP.",
    observed_domains: 4,
    flow_confirmed_domains: 3,
    dns_only_domains: 1,
    unclassified_domains: 2,
    distinct_clients: 28,
    eligible_flows: 1200,
    covered_flows: 840,
    domain_coverage_pct: 70.0,
    eligible_bytes: 4_500_000_000,
    covered_bytes: 3_600_000_000,
    domain_byte_coverage_pct: 80.0,
    unknown_flows_with_domain: 195,
    unknown_flows_without_domain: 165,
    ambiguous_flows: 22,
    encrypted_unobserved_flows: 88,
  };
}

export function getMockWebsitesList(siteId: string, search = "", classification = ""): WebsitesListResponse {
  if (siteId === "branch-west") {
    return { total: 0, page: 1, page_size: 25, rows: [] };
  }
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 4 * 3600_000).toISOString();
  const baseRows = [
    {
      domain: "pacs.clinic.org",
      site_id: "default",
      first_seen_utc: earlier,
      last_seen_utc: now,
      observation_count: 145,
      confirmed_flow_count: 145,
      dns_only_count: 0,
      distinct_client_count: 12,
      correlated_rx_bytes: 1_450_000_000,
      correlated_tx_bytes: 120_000_000,
      total_bytes: 1_570_000_000,
      app_id: null,
      app_name: null,
      category_id: null,
      category_name: null,
      strongest_evidence: "FLOW_CONFIRMED",
      confidence: "HIGH",
      is_ambiguous: false,
      rule_id: null,
      is_classified: false,
    },
    {
      domain: "sceh.eyesmartemr.in",
      site_id: "default",
      first_seen_utc: earlier,
      last_seen_utc: now,
      observation_count: 312,
      confirmed_flow_count: 312,
      dns_only_count: 0,
      distinct_client_count: 38,
      correlated_rx_bytes: 1_042_000_000,
      correlated_tx_bytes: 85_000_000,
      total_bytes: 1_127_000_000,
      app_id: 9001,
      app_name: "EyeSmart EMR (sceh.eyesmartemr.in)",
      category_id: 900,
      category_name: "Healthcare / Clinical",
      strongest_evidence: "FLOW_CONFIRMED",
      confidence: "HIGH",
      is_ambiguous: false,
      rule_id: 1,
      is_classified: true,
    },
    {
      domain: "cdn-shared.example.net",
      site_id: "default",
      first_seen_utc: earlier,
      last_seen_utc: now,
      observation_count: 18,
      confirmed_flow_count: 14,
      dns_only_count: 4,
      distinct_client_count: 5,
      correlated_rx_bytes: 120_000_000,
      correlated_tx_bytes: 10_000_000,
      total_bytes: 130_000_000,
      app_id: 185,
      app_name: "SSL/TLS",
      category_id: 20,
      category_name: "Network protocols",
      strongest_evidence: "FLOW_CONFIRMED",
      confidence: "MEDIUM",
      is_ambiguous: true,
      rule_id: null,
      is_classified: false,
    },
    {
      domain: "lookup-only.example.org",
      site_id: "default",
      first_seen_utc: earlier,
      last_seen_utc: now,
      observation_count: 6,
      confirmed_flow_count: 0,
      dns_only_count: 6,
      distinct_client_count: 2,
      correlated_rx_bytes: 0,
      correlated_tx_bytes: 0,
      total_bytes: 0,
      app_id: null,
      app_name: null,
      category_id: null,
      category_name: null,
      strongest_evidence: "DNS_OBSERVED",
      confidence: "MEDIUM",
      is_ambiguous: false,
      rule_id: null,
      is_classified: false,
    },
  ].filter((r) => {
    if (search && !r.domain.includes(search.toLowerCase())) return false;
    if (classification === "classified" && !r.is_classified) return false;
    if (classification === "unclassified" && r.is_classified) return false;
    return true;
  });

  return { total: baseRows.length, page: 1, page_size: 25, rows: baseRows };
}

export function getMockWebsiteDetail(domain: string, includeClients = true): WebsiteDetailResponse {
  const list = getMockWebsitesList("default");
  const agg = list.rows.find((r) => r.domain === domain) || {
    ...list.rows[0],
    domain,
  };
  const now = new Date().toISOString();
  return {
    domain,
    aggregate: agg,
    matched_rule: agg.rule_id
      ? {
          rule_id: agg.rule_id,
          domain_pattern: domain,
          app_id: agg.app_id || 9001,
          app_name: agg.app_name || domain,
          category_id: 900,
          category_name: agg.category_name || "Custom Applications",
        }
      : null,
    endpoint_ips: [{ dst_ip: "198.51.100.12", observations: agg.observation_count, last_seen_utc: now }],
    ambiguity_domains: agg.is_ambiguous ? ["cdn-shared.example.net", "cdn-alt.example.net"] : [],
    visibility_note:
      "Displays normalized hostname only. HTTPS URL paths and content remain encrypted and are never collected.",
    timeline: [
      {
        observation_id: "obs-1",
        observed_at_utc: now,
        evidence_type: agg.strongest_evidence,
        evidence_source: agg.strongest_evidence === "DNS_OBSERVED" ? "unifi_dns_flow" : "unifi_flow_domain",
        confidence: agg.confidence,
        is_ambiguous: agg.is_ambiguous,
        client_id: includeClients ? "00:1b:21:aa:44:10" : null,
        client_name: includeClients ? "pacs-archive-01" : null,
        src_ip: includeClients ? "10.10.20.15" : null,
        dst_ip: "198.51.100.12",
        dst_port: 443,
        protocol: "TCP",
        dns_qtype: agg.strongest_evidence === "DNS_OBSERVED" ? "A" : null,
        dns_ttl_sec: agg.strongest_evidence === "DNS_OBSERVED" ? 300 : null,
        tls_version: null,
        flow_id: agg.confirmed_flow_count > 0 ? "flow-mock-1" : null,
        rx_bytes: agg.correlated_rx_bytes,
        tx_bytes: agg.correlated_tx_bytes,
      },
    ],
    clients: includeClients
      ? [
          {
            client_id: "00:1b:21:aa:44:10",
            client_mac: "00:1b:21:aa:44:10",
            client_name: "pacs-archive-01",
            client_ip: "10.10.20.15",
            vlan_id: 20,
            network_name: "Clinical-Imaging",
            first_seen_utc: agg.first_seen_utc,
            last_seen_utc: now,
            observation_count: agg.observation_count,
            confirmed_flow_count: agg.confirmed_flow_count,
            dns_only_count: agg.dns_only_count,
            rx_bytes: agg.correlated_rx_bytes,
            tx_bytes: agg.correlated_tx_bytes,
            total_bytes: agg.total_bytes,
            confidence: agg.confidence,
            strongest_evidence: agg.strongest_evidence,
          },
        ]
      : null,
  };
}

export function getMockClientWebsites(clientId: string): ClientWebsitesResponse {
  const list = getMockWebsitesList("default");
  return {
    client: {
      client_id: clientId,
      mac: clientId,
      name: clientId === "00:1b:21:aa:44:10" ? "pacs-archive-01" : clientId,
      vlan_id: 20,
    },
    total: list.rows.length,
    page: 1,
    page_size: 25,
    rows: list.rows,
  };
}

export function getMockUnknownTrafficSummary(siteId: string, includeClients = true): UnknownTrafficSummaryResponse {
  if (siteId === "branch-west") {
    return {
      total_unknown_flows: 0,
      total_unknown_bytes: 0,
      reasons: [],
      top_ports: [],
      unresolved_dpi: [],
      top_clients: includeClients ? [] : null,
    };
  }
  return {
    total_unknown_flows: 360,
    total_unknown_bytes: 1_820_000_000,
    reasons: [
      { reason_code: "UNKNOWN_APPLICATION_DOMAIN_KNOWN", flow_count: 195, rx_bytes: 900_000_000, tx_bytes: 120_000_000, total_bytes: 1_020_000_000, share_pct: 54.2 },
      { reason_code: "ENCRYPTED_OR_UNOBSERVED", flow_count: 88, rx_bytes: 420_000_000, tx_bytes: 60_000_000, total_bytes: 480_000_000, share_pct: 24.4 },
      { reason_code: "UNKNOWN_DOMAIN_FLOW_ONLY", flow_count: 45, rx_bytes: 180_000_000, tx_bytes: 20_000_000, total_bytes: 200_000_000, share_pct: 12.5 },
      { reason_code: "AMBIGUOUS_DOMAIN_MATCH", flow_count: 22, rx_bytes: 70_000_000, tx_bytes: 10_000_000, total_bytes: 80_000_000, share_pct: 6.1 },
      { reason_code: "INSUFFICIENT_CLIENT_ATTRIBUTION", flow_count: 10, rx_bytes: 36_000_000, tx_bytes: 4_000_000, total_bytes: 40_000_000, share_pct: 2.8 },
    ],
    top_ports: [
      { dst_port: 443, protocol: "TCP", flow_count: 240, total_bytes: 1_450_000_000, with_domain: 195 },
      { dst_port: 7680, protocol: "TCP", flow_count: 45, total_bytes: 200_000_000, with_domain: 0 },
    ],
    unresolved_dpi: [],
    top_clients: includeClients
      ? [
          { client_id: "00:1b:21:aa:44:10", client_mac: "00:1b:21:aa:44:10", client_name: "pacs-archive-01", flow_count: 140, total_bytes: 820_000_000, with_domain: 120 },
        ]
      : null,
  };
}

export function getMockUnknownTrafficFlows(siteId: string, reason = "", maskClients = false): UnknownTrafficFlowsResponse {
  if (siteId === "branch-west") {
    return { total: 0, page: 1, page_size: 25, rows: [] };
  }
  const now = new Date().toISOString();
  const rows = [
    {
      flow_id: "unk-1",
      observed_at_utc: now,
      site_id: "default",
      client_id: maskClients ? null : "00:1b:21:aa:44:10",
      client_mac: maskClients ? null : "00:1b:21:aa:44:10",
      client_ip: maskClients ? null : "10.10.20.15",
      client_name: maskClients ? "Restricted" : "pacs-archive-01",
      vlan_id: 20,
      network_name: "Clinical-Imaging",
      reason_code: "UNKNOWN_APPLICATION_DOMAIN_KNOWN",
      dst_ip: "198.51.100.12",
      dst_port: 443,
      protocol: "TCP",
      app_id: null,
      app_name: null,
      normalized_domain: "pacs.clinic.org",
      evidence_type: "FLOW_CONFIRMED",
      confidence: "HIGH",
      rx_bytes: 900_000_000,
      tx_bytes: 120_000_000,
      total_bytes: 1_020_000_000,
    },
    {
      flow_id: "unk-2",
      observed_at_utc: now,
      site_id: "default",
      client_id: maskClients ? null : "a4:83:e7:55:19:04",
      client_mac: maskClients ? null : "a4:83:e7:55:19:04",
      client_ip: maskClients ? null : "10.10.30.42",
      client_name: maskClients ? "Restricted" : "nurse-station-02",
      vlan_id: 30,
      network_name: "Staff-WiFi",
      reason_code: "ENCRYPTED_OR_UNOBSERVED",
      dst_ip: "203.0.113.55",
      dst_port: 443,
      protocol: "TCP",
      app_id: 185,
      app_name: "SSL/TLS",
      normalized_domain: null,
      evidence_type: "ENCRYPTED_OR_UNOBSERVED",
      confidence: "UNKNOWN",
      rx_bytes: 420_000_000,
      tx_bytes: 60_000_000,
      total_bytes: 480_000_000,
    },
  ].filter((r) => !reason || r.reason_code === reason);
  return { total: rows.length, page: 1, page_size: 25, rows };
}

export const MOCK_MANAGED_DEVICES_INITIAL: ManagedDevice[] = [
  {
    id: "ctrl-primary",
    name: "Primary Campus UDM Pro Max",
    description: "Main hospital core gateway & switch fabric",
    base_url: "https://172.17.30.1",
    api_type: "official_integration",
    site_id: "default",
    local_base_url: "https://172.17.30.1",
    local_user: "monitor",
    verify_tls: "false",
    cert_fingerprint: null,
    has_api_key: true,
    has_local_credentials: true,
    enabled: true,
    is_default: true,
    connection_status: "healthy",
    last_successful_connection_at: new Date().toISOString(),
    last_tested_at: new Date().toISOString(),
    last_latency_ms: 14.2,
    last_error_at: null,
    last_error_summary: null,
    last_error_category: null,
    deleted_at: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: new Date().toISOString(),
  },
  {
    id: "ctrl-south-wing",
    name: "South Surgical Wing UDM Pro",
    description: "Surgical theater & ICU isolated controller",
    base_url: "https://172.18.10.1",
    api_type: "official_integration",
    site_id: "default",
    local_base_url: "https://172.18.10.1",
    local_user: "monitor",
    verify_tls: "false",
    cert_fingerprint: null,
    has_api_key: true,
    has_local_credentials: true,
    enabled: true,
    is_default: false,
    connection_status: "healthy",
    last_successful_connection_at: new Date().toISOString(),
    last_tested_at: new Date().toISOString(),
    last_latency_ms: 21.8,
    last_error_at: null,
    last_error_summary: null,
    last_error_category: null,
    deleted_at: null,
    created_at: "2026-12-05T00:00:00.000Z",
    updated_at: new Date().toISOString(),
  },
  {
    id: "ctrl-west-clinic",
    name: "West Outpatient Clinic UCG-Max",
    description: "Satellite clinic controller (degraded test link)",
    base_url: "https://192.168.40.1",
    api_type: "official_integration",
    site_id: "default",
    local_base_url: "https://192.168.40.1",
    local_user: null,
    verify_tls: "false",
    cert_fingerprint: null,
    has_api_key: true,
    has_local_credentials: false,
    enabled: true,
    is_default: false,
    connection_status: "degraded",
    last_successful_connection_at: "2026-12-13T18:00:00.000Z",
    last_tested_at: "2026-12-14T06:00:00.000Z",
    last_latency_ms: 148.5,
    last_error_at: "2026-12-14T06:00:00.000Z",
    last_error_summary: "Upstream timeout polling stat/sta",
    last_error_category: "timeout",
    deleted_at: null,
    created_at: "2026-12-08T00:00:00.000Z",
    updated_at: new Date().toISOString(),
  },
];

let mockManagedDevicesState: ManagedDevice[] = MOCK_MANAGED_DEVICES_INITIAL.map((d) => ({ ...d }));
let mockSelectedDeviceId: string | null = "ctrl-primary";
const mockDeviceAuditState: ManagedDeviceAuditRow[] = [
  {
    audit_id: 1,
    controller_id: "ctrl-primary",
    actor: "env_bootstrap",
    action: "created",
    summary: "Bootstrapped managed device 'Primary Campus UDM Pro Max' from environment config",
    before_json: null,
    after_json: null,
    created_at_utc: "2026-12-01T00:00:00.000Z",
  },
];

export function resetMockManagedDevices() {
  mockManagedDevicesState = MOCK_MANAGED_DEVICES_INITIAL.map((d) => ({ ...d }));
  mockSelectedDeviceId = "ctrl-primary";
}

export function getMockManagedDevices(includeDisabled = true): {
  devices: ManagedDevice[];
  defaultDeviceId: string | null;
  selectedDeviceId: string | null;
} {
  const active = mockManagedDevicesState.filter((d) => !d.deleted_at);
  const filtered = includeDisabled ? active : active.filter((d) => d.enabled);
  const defaultDev = active.find((d) => d.enabled && d.is_default) ?? active.find((d) => d.enabled) ?? null;
  const selectedValid = active.find((d) => d.id === mockSelectedDeviceId && d.enabled);
  return {
    devices: filtered.map((d) => ({ ...d })),
    defaultDeviceId: defaultDev?.id ?? null,
    selectedDeviceId: selectedValid?.id ?? defaultDev?.id ?? null,
  };
}

export function getMockSelectedDevicePreference(): {
  selected_device_id: string | null;
  saved_device_id: string | null;
} {
  const active = mockManagedDevicesState.filter((d) => !d.deleted_at && d.enabled);
  const valid = active.find((d) => d.id === mockSelectedDeviceId);
  const def = active.find((d) => d.is_default) ?? active[0] ?? null;
  return {
    selected_device_id: valid?.id ?? def?.id ?? null,
    saved_device_id: valid?.id ?? null,
  };
}

export function setMockSelectedDevicePreference(controllerId: string): { selected_device_id: string } {
  const target = mockManagedDevicesState.find((d) => d.id === controllerId && !d.deleted_at);
  if (!target) throw new Error(`API 404: Managed device '${controllerId}' not found`);
  if (!target.enabled) throw new Error(`API 409: Managed device '${controllerId}' is disabled`);
  mockSelectedDeviceId = target.id;
  return { selected_device_id: target.id };
}

export function createMockManagedDevice(payload: Record<string, unknown>): ManagedDevice {
  const now = new Date().toISOString();
  const id = String(payload.id || `ctrl-${Math.random().toString(36).slice(2, 8)}`);
  if (payload.is_default) {
    mockManagedDevicesState.forEach((d) => {
      d.is_default = false;
    });
  }
  const dev: ManagedDevice = {
    id,
    name: String(payload.name || "New Controller"),
    description: payload.description ? String(payload.description) : null,
    base_url: String(payload.base_url || "https://192.168.1.1"),
    api_type: "official_integration",
    site_id: String(payload.site_id || "default"),
    local_base_url: payload.local_base_url ? String(payload.local_base_url) : null,
    local_user: payload.local_user ? String(payload.local_user) : null,
    verify_tls: String(payload.verify_tls ?? "false"),
    cert_fingerprint: null,
    has_api_key: Boolean(payload.api_key),
    has_local_credentials: Boolean(payload.local_pass),
    enabled: payload.enabled !== false,
    is_default: Boolean(payload.is_default),
    connection_status: "unknown",
    last_successful_connection_at: null,
    last_tested_at: null,
    last_latency_ms: null,
    last_error_at: null,
    last_error_summary: null,
    last_error_category: null,
    deleted_at: null,
    created_at: now,
    updated_at: now,
  };
  mockManagedDevicesState.push(dev);
  mockDeviceAuditState.unshift({
    audit_id: mockDeviceAuditState.length + 1,
    controller_id: dev.id,
    actor: "administrator",
    action: "created",
    summary: `Created managed device '${dev.name}'`,
    before_json: null,
    after_json: null,
    created_at_utc: now,
  });
  return { ...dev };
}

export function updateMockManagedDevice(id: string, patch: Record<string, unknown>): ManagedDevice {
  const idx = mockManagedDevicesState.findIndex((d) => d.id === id && !d.deleted_at);
  if (idx < 0) throw new Error(`API 404: Managed device '${id}' not found`);
  const prev = mockManagedDevicesState[idx];
  const nextEnabled = patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled;
  if (!nextEnabled && prev.is_default) {
    const rep = mockManagedDevicesState.find((d) => d.id !== id && !d.deleted_at && d.enabled);
    if (!rep) throw new Error("API 409: Cannot disable the last enabled controller device");
    rep.is_default = true;
  }
  if (patch.is_default && nextEnabled) {
    mockManagedDevicesState.forEach((d) => {
      if (d.id !== id) d.is_default = false;
    });
  }
  const now = new Date().toISOString();
  const updated: ManagedDevice = {
    ...prev,
    name: patch.name !== undefined ? String(patch.name) : prev.name,
    description: patch.description !== undefined ? (patch.description ? String(patch.description) : null) : prev.description,
    base_url: patch.base_url !== undefined ? String(patch.base_url) : prev.base_url,
    site_id: patch.site_id !== undefined ? String(patch.site_id) : prev.site_id,
    local_base_url: patch.local_base_url !== undefined ? (patch.local_base_url ? String(patch.local_base_url) : null) : prev.local_base_url,
    local_user: patch.local_user !== undefined ? (patch.local_user ? String(patch.local_user) : null) : prev.local_user,
    verify_tls: patch.verify_tls !== undefined ? String(patch.verify_tls) : prev.verify_tls,
    enabled: nextEnabled,
    is_default: nextEnabled ? (patch.is_default !== undefined ? Boolean(patch.is_default) : prev.is_default) : false,
    connection_status: !nextEnabled ? "disabled" : prev.connection_status === "disabled" ? "unknown" : prev.connection_status,
    updated_at: now,
  };
  mockManagedDevicesState[idx] = updated;
  return { ...updated };
}

export function replaceMockManagedCredential(id: string): ManagedDevice {
  const idx = mockManagedDevicesState.findIndex((d) => d.id === id && !d.deleted_at);
  if (idx < 0) throw new Error(`API 404: Managed device '${id}' not found`);
  const now = new Date().toISOString();
  mockManagedDevicesState[idx] = {
    ...mockManagedDevicesState[idx],
    has_api_key: true,
    connection_status: mockManagedDevicesState[idx].enabled ? "unknown" : "disabled",
    updated_at: now,
  };
  mockDeviceAuditState.unshift({
    audit_id: mockDeviceAuditState.length + 1,
    controller_id: id,
    actor: "administrator",
    action: "credential_rotated",
    summary: `Replaced encrypted credentials for '${mockManagedDevicesState[idx].name}'`,
    before_json: null,
    after_json: null,
    created_at_utc: now,
  });
  return { ...mockManagedDevicesState[idx] };
}

export function testMockManagedConnection(id?: string): ManagedDeviceConnectionTestResult {
  const now = new Date().toISOString();
  const res: ManagedDeviceConnectionTestResult = {
    ok: true,
    status: "healthy",
    latency_ms: 16.4,
    sites_detected: 2,
    tested_at: now,
    error_category: null,
    error_summary: null,
  };
  if (id) {
    const dev = mockManagedDevicesState.find((d) => d.id === id && !d.deleted_at);
    if (dev) {
      dev.connection_status = "healthy";
      dev.last_tested_at = now;
      dev.last_successful_connection_at = now;
      dev.last_latency_ms = 16.4;
      dev.last_error_summary = null;
    }
  }
  return res;
}

export function syncMockManagedDevice(id: string): ManagedDeviceSyncResult {
  const now = new Date().toISOString();
  const dev = mockManagedDevicesState.find((d) => d.id === id && !d.deleted_at);
  if (dev) {
    dev.last_successful_connection_at = now;
    dev.connection_status = "healthy";
    mockDeviceAuditState.unshift({
      audit_id: mockDeviceAuditState.length + 1,
      controller_id: id,
      actor: "administrator",
      action: "sync_triggered",
      summary: `Triggered manual sync for '${dev.name}'`,
      before_json: null,
      after_json: null,
      created_at_utc: now,
    });
  }
  return { controller_id: id, ok: true, duration_ms: 185, errors: [] };
}

export function deactivateMockManagedDevice(id: string): { deactivated: boolean; id: string } {
  const active = mockManagedDevicesState.filter((d) => !d.deleted_at && d.enabled);
  const target = mockManagedDevicesState.find((d) => d.id === id && !d.deleted_at);
  if (!target) throw new Error(`API 404: Managed device '${id}' not found`);
  if (target.enabled && active.length <= 1) {
    throw new Error("API 409: Cannot deactivate the only remaining enabled controller");
  }
  target.enabled = false;
  target.is_default = false;
  target.deleted_at = new Date().toISOString();
  target.connection_status = "disabled";
  if (mockSelectedDeviceId === id) {
    const next = mockManagedDevicesState.find((d) => !d.deleted_at && d.enabled);
    mockSelectedDeviceId = next?.id ?? null;
  }
  return { deactivated: true, id };
}

export function getMockManagedDeviceAudit(id: string): ManagedDeviceAuditRow[] {
  return mockDeviceAuditState.filter((r) => r.controller_id === id);
}

export function getMockDomainVisibilityDiagnostics(): DomainVisibilityDiagnosticsResponse {
  return {
    counts: {
      domain_observations: 1240,
      domain_aggregates: 4,
      unknown_flow_classifications: 360,
      client_ip_history: 48,
      rule_audit_events: 1,
      unmatched_dns_observations: 6,
      ambiguous_flows: 22,
      ip_attribution_misses: 10,
    },
    evidence_breakdown: [
      { evidence_type: "FLOW_CONFIRMED", count: 840 },
      { evidence_type: "DNS_OBSERVED", count: 290 },
      { evidence_type: "ENCRYPTED_OR_UNOBSERVED", count: 88 },
      { evidence_type: "AMBIGUOUS", count: 22 },
    ],
    dns_source: {
      configured: false,
      resolver_type: "none",
      running: false,
      last_run: null,
      recent_runs: [],
    },
    packet_metadata_source: {
      sessions: 0,
      indexed_dns_tls_http_frames: 0,
      capture_dir_configured: true,
    },
    retention: {
      domain_observations_days: 30,
      client_ip_history_days: 90,
    },
    visibility_limitations: [
      "HTTPS URL paths and response payloads are encrypted and not collected.",
      "DoH, DoT, ECH, VPN tunnels, and hardware-offloaded traffic prevent domain visibility when metadata is unavailable.",
      "Shared CDN/cloud IPs hosting multiple domains are classified as ambiguous rather than guessed.",
    ],
  };
}

interface MockPublicDisplayState {
  enabled: boolean;
  allowedDeviceIds: string[];
  defaultDeviceId: string | null;
  accessKey: string;
  userLabelMode: PublicUserLabelMode;
  showUsers: boolean;
  dataAgeSeconds: number | null;
  emptyTraffic: boolean;
  transientError: string | null;
  buildVersion: string;
  accessPointsByDevice: Record<string, PublicAccessPointOption[]>;
}

const DEFAULT_MOCK_APS: Record<string, PublicAccessPointOption[]> = {
  "ctrl-primary": [
    { id: "ap-general-counsel", label: "General Counsel" },
    { id: "ap-ayushman", label: "Ayushman" },
    { id: "ap-gen-reg", label: "Gen-Reg" },
  ],
  "ctrl-south-wing": [
    { id: "ap-icu-north", label: "ICU North" },
    { id: "ap-ot-suite", label: "OT Suite" },
  ],
};

let mockPublicDisplayState: MockPublicDisplayState = {
  enabled: true,
  allowedDeviceIds: ["ctrl-primary", "ctrl-south-wing"],
  defaultDeviceId: "ctrl-primary",
  accessKey: "",
  userLabelMode: "masked",
  showUsers: true,
  dataAgeSeconds: 12,
  emptyTraffic: false,
  transientError: null,
  buildVersion: "dev-1.0.0",
  accessPointsByDevice: {
    "ctrl-primary": [...DEFAULT_MOCK_APS["ctrl-primary"]],
    "ctrl-south-wing": [...DEFAULT_MOCK_APS["ctrl-south-wing"]],
  },
};

export function resetMockPublicDisplay() {
  mockPublicDisplayState = {
    enabled: true,
    allowedDeviceIds: ["ctrl-primary", "ctrl-south-wing"],
    defaultDeviceId: "ctrl-primary",
    accessKey: "",
    userLabelMode: "masked",
    showUsers: true,
    dataAgeSeconds: 12,
    emptyTraffic: false,
    transientError: null,
    buildVersion: "dev-1.0.0",
    accessPointsByDevice: {
      "ctrl-primary": [...DEFAULT_MOCK_APS["ctrl-primary"]],
      "ctrl-south-wing": [...DEFAULT_MOCK_APS["ctrl-south-wing"]],
    },
  };
}

export function setMockPublicDisplayOverrides(patch: Partial<MockPublicDisplayState>) {
  mockPublicDisplayState = {
    ...mockPublicDisplayState,
    ...patch,
    ...(patch.accessPointsByDevice ? { accessPointsByDevice: patch.accessPointsByDevice } : {}),
  };
}

function maskMockUser(raw: string, rank: number, mode: PublicUserLabelMode): string {
  if (mode === "alias") return `Device ${String(rank).padStart(2, "0")}`;
  if (mode === "hostname") return raw;
  return raw.length >= 7 ? `${raw.slice(0, 3)}••••${raw.slice(-3)}` : `${raw.slice(0, 2)}••••`;
}

function resolveMockPublicController(deviceId?: string | null, accessKey?: string | null) {
  if (!mockPublicDisplayState.enabled) {
    throw new Error("Display unavailable");
  }
  if (mockPublicDisplayState.transientError) {
    throw new Error(mockPublicDisplayState.transientError);
  }
  if (mockPublicDisplayState.accessKey && accessKey !== mockPublicDisplayState.accessKey) {
    throw new Error("Display unavailable");
  }
  const targetId = deviceId || mockPublicDisplayState.defaultDeviceId;
  if (!targetId || !mockPublicDisplayState.allowedDeviceIds.includes(targetId)) {
    throw new Error("Display unavailable");
  }
  const dev = mockManagedDevicesState.find((d) => d.id === targetId && d.enabled && !d.deleted_at);
  return {
    id: targetId,
    label: dev?.name || (targetId === "ctrl-south-wing" ? "South Surgical Wing UDM Pro" : "Primary UniFi Controller"),
  };
}

export function getMockPublicDisplayConfig({
  deviceId,
  accessKey,
}: {
  deviceId?: string | null;
  accessKey?: string | null;
} = {}): PublicDisplayConfigResponse {
  const controller = resolveMockPublicController(deviceId, accessKey);
  return {
    enabled: true,
    controller,
    allowed_ranges: ["1h", "6h", "24h", "7d"],
    default_range: "24h",
    refresh_interval_sec: 30,
    min_refresh_sec: 15,
    max_refresh_sec: 300,
    user_label_mode: mockPublicDisplayState.userLabelMode,
    show_users: mockPublicDisplayState.showUsers,
    build_version: mockPublicDisplayState.buildVersion,
  };
}

export function getMockPublicAccessPoints({
  deviceId,
  accessKey,
}: {
  deviceId?: string | null;
  accessKey?: string | null;
} = {}): PublicDisplayAccessPointsResponse {
  const controller = resolveMockPublicController(deviceId, accessKey);
  return {
    controller,
    access_points: mockPublicDisplayState.accessPointsByDevice[controller.id] ?? [],
    generated_at: new Date().toISOString(),
  };
}

export function getMockPublicDisplaySummary({
  deviceId,
  apId,
  range,
  accessKey,
}: {
  deviceId?: string | null;
  apId?: string | null;
  range: PublicDisplayRange;
  accessKey?: string | null;
}): PublicDisplaySummaryResponse {
  const controller = resolveMockPublicController(deviceId, accessKey);
  const aps = mockPublicDisplayState.accessPointsByDevice[controller.id] ?? [];
  const selectedAp = apId ? aps.find((a) => a.id === apId) ?? null : null;
  if (apId && !selectedAp) {
    throw new Error("Access Point unavailable");
  }

  const nowIso = new Date().toISOString();
  const ageSec = mockPublicDisplayState.dataAgeSeconds;
  const lastUpdatedIso =
    ageSec !== null ? new Date(Date.now() - ageSec * 1000).toISOString() : nowIso;

  if (mockPublicDisplayState.emptyTraffic) {
    return {
      applications: [],
      users: mockPublicDisplayState.showUsers ? [] : null,
      totals: { bytes_rx: 0, bytes_tx: 0, bytes_total: 0 },
      counts: { active_users: 0, applications_observed: 0, connected_clients: 0 },
      scope: {
        controller_id: controller.id,
        controller_label: controller.label,
        ap_id: selectedAp?.id ?? null,
        ap_label: selectedAp?.label ?? "All Access Points",
        range,
      },
      attribution_rule:
        "Traffic is attributed to the Access Point recorded in the controller's latest client association snapshot. Wired clients appear under All Access Points only; clients without a known Access Point are excluded from single-Access Point views and never guessed.",
      data_source: "flow_store",
      resolution: range === "7d" ? "hourly_rollup" : "flow",
      generated_at: nowIso,
      last_updated_at: lastUpdatedIso,
      data_age_seconds: ageSec,
      show_users: mockPublicDisplayState.showUsers,
      user_label_mode: mockPublicDisplayState.userLabelMode,
      build_version: mockPublicDisplayState.buildVersion,
    };
  }

  const rangeFactor = range === "1h" ? 0.15 : range === "6h" ? 0.45 : range === "7d" ? 4.2 : 1;
  const apFactor = !selectedAp
    ? 1
    : selectedAp.id === "ap-ayushman"
      ? 0.48
      : selectedAp.id === "ap-general-counsel"
        ? 0.34
        : 0.25;
  const ctrlFactor = controller.id === "ctrl-south-wing" ? 0.55 : 1;
  const f = rangeFactor * apFactor * ctrlFactor;

  const baseApps = [
    { name: "EyeSmart EMR", category: "Clinical Applications", rx: 820_000_000, tx: 290_000_000 },
    { name: "YouTube", category: "Streaming Media", rx: 640_000_000, tx: 42_000_000 },
    { name: "TLS", category: "Encrypted Web", rx: 410_000_000, tx: 165_000_000 },
    { name: "Microsoft 365", category: "Productivity", rx: 280_000_000, tx: 112_000_000 },
    { name: "Google Services", category: "Cloud Services", rx: 215_000_000, tx: 64_000_000 },
    { name: "DICOM PACS Sync", category: "Clinical Applications", rx: 145_000_000, tx: 195_000_000 },
    { name: "WhatsApp", category: "Messaging", rx: 94_000_000, tx: 38_000_000 },
    { name: "Zoom Meetings", category: "Conferencing", rx: 85_000_000, tx: 78_000_000 },
    { name: "Apple Updates", category: "Software Updates", rx: 72_000_000, tx: 9_000_000 },
    { name: "DNS", category: "Network Services", rx: 24_000_000, tx: 18_000_000 },
  ].map((a) => ({
    ...a,
    bytes_rx: Math.round(a.rx * f),
    bytes_tx: Math.round(a.tx * f),
    bytes_total: Math.round((a.rx + a.tx) * f),
  }));

  const rawTotalRx = baseApps.reduce((s, a) => s + a.bytes_rx, 0);
  const rawTotalTx = baseApps.reduce((s, a) => s + a.bytes_tx, 0);
  const rawTotalAll = rawTotalRx + rawTotalTx;

  const applications = baseApps.map((a, i) => ({
    rank: i + 1,
    name: a.name,
    category: a.category,
    bytes_rx: a.bytes_rx,
    bytes_tx: a.bytes_tx,
    bytes_total: a.bytes_total,
    share_pct: rawTotalAll > 0 ? Number(((a.bytes_total / rawTotalAll) * 100).toFixed(1)) : 0,
  }));

  const rawUsers = (selectedAp?.id === "ap-general-counsel"
    ? [
        { raw: "counsel-desktop-01", dt: "desktop" as const, rx: 320_000_000, tx: 95_000_000 },
        { raw: "legal-laptop-04", dt: "laptop" as const, rx: 210_000_000, tx: 72_000_000 },
        { raw: "clerk-workstation", dt: "desktop" as const, rx: 145_000_000, tx: 34_000_000 },
      ]
    : selectedAp?.id === "ap-gen-reg"
      ? [
          { raw: "genreg-registration-desk-workstation", dt: "desktop" as const, rx: 390_000_000, tx: 112_000_000 },
          { raw: "genreg-laser-printer-counter-1", dt: "printer" as const, rx: 215_000_000, tx: 48_000_000 },
          { raw: "patient-token-smart-tv-display", dt: "smart_tv" as const, rx: 165_000_000, tx: 19_000_000 },
          { raw: "Redmi-Note-9-Pro-Max", dt: "smartphone" as const, rx: 120_000_000, tx: 34_000_000 },
        ]
      : [
          { raw: "ayushman-laptop", dt: "laptop" as const, rx: 480_000_000, tx: 140_000_000 },
          { raw: "triage-desk-02", dt: "desktop" as const, rx: 360_000_000, tx: 95_000_000 },
          { raw: "counsel-workstation", dt: "desktop" as const, rx: 290_000_000, tx: 88_000_000 },
          { raw: "opd-imaging-pc", dt: "desktop" as const, rx: 240_000_000, tx: 175_000_000 },
          { raw: "nursing-station-3", dt: "unknown" as const, rx: 195_000_000, tx: 62_000_000 },
          { raw: "genreg-kiosk-01", dt: "desktop" as const, rx: 155_000_000, tx: 41_000_000 },
          { raw: "pharmacy-pos-02", dt: "unknown" as const, rx: 132_000_000, tx: 29_000_000 },
          { raw: "retina-diag-lab", dt: "unknown" as const, rx: 118_000_000, tx: 84_000_000 },
          { raw: "doctor-ipad-pro", dt: "tablet" as const, rx: 94_000_000, tx: 24_000_000 },
          { raw: "reception-server", dt: "server" as const, rx: 78_000_000, tx: 19_000_000 },
        ]
  ).map((u, idx) => ({
    raw: u.raw,
    ip: `172.17.26.${101 + idx}`,
    device_type: u.dt,
    bytes_rx: Math.round(u.rx * f),
    bytes_tx: Math.round(u.tx * f),
    bytes_total: Math.round((u.rx + u.tx) * f),
  }));

  const userSum = rawUsers.reduce((s, u) => s + u.bytes_total, 0);
  const users = mockPublicDisplayState.showUsers
    ? rawUsers.map((u, idx) => ({
        rank: idx + 1,
        label: maskMockUser(u.raw, idx + 1, mockPublicDisplayState.userLabelMode),
        ...(mockPublicDisplayState.userLabelMode === "hostname" ? { ip: u.ip } : {}),
        device_type: u.device_type,
        bytes_rx: u.bytes_rx,
        bytes_tx: u.bytes_tx,
        bytes_total: u.bytes_total,
        share_pct: userSum > 0 ? Number(((u.bytes_total / userSum) * 100).toFixed(1)) : 0,
      }))
    : null;

  return {
    applications,
    users,
    totals: {
      bytes_rx: rawTotalRx,
      bytes_tx: rawTotalTx,
      bytes_total: rawTotalAll,
    },
    counts: {
      active_users: selectedAp ? rawUsers.length * 4 : Math.round(86 * ctrlFactor),
      applications_observed: selectedAp ? 22 : 48,
      connected_clients: selectedAp ? Math.round(28 * apFactor * 2) : Math.round(248 * ctrlFactor),
    },
    scope: {
      controller_id: controller.id,
      controller_label: controller.label,
      ap_id: selectedAp?.id ?? null,
      ap_label: selectedAp?.label ?? "All Access Points",
      range,
    },
    attribution_rule:
      "Traffic is attributed to the Access Point recorded in the controller's latest client association snapshot. Wired clients appear under All Access Points only; clients without a known Access Point are excluded from single-Access Point views and never guessed.",
    data_source: range === "7d" ? "hourly_rollup_store" : "flow_store",
    resolution: range === "7d" ? "hourly_rollup" : "flow",
    generated_at: nowIso,
    last_updated_at: lastUpdatedIso,
    data_age_seconds: ageSec,
    show_users: mockPublicDisplayState.showUsers,
    user_label_mode: mockPublicDisplayState.userLabelMode,
    build_version: mockPublicDisplayState.buildVersion,
  };
}
