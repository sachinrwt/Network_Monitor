export function normalizeFirewallPolicy(raw, siteId = "default", updatedAt = new Date().toISOString()) {
  const src = raw?.source ?? {};
  const dst = raw?.destination ?? {};
  return {
    policy_id: String(raw?._id || `${siteId}-${raw?.name || "policy"}-${raw?.index ?? 0}`),
    site_id: siteId,
    name: String(raw?.name || "Unnamed Policy"),
    action: String(raw?.action || "ALLOW").toUpperCase(),
    enabled: raw?.enabled !== false ? 1 : 0,
    predefined: raw?.predefined === true ? 1 : 0,
    rule_index: Number.isFinite(Number(raw?.index)) ? Number(raw.index) : null,
    ip_version: raw?.ip_version ? String(raw.ip_version) : null,
    protocol: raw?.protocol ? String(raw.protocol) : "all",
    connection_state_type: raw?.connection_state_type ? String(raw.connection_state_type) : null,
    logging: raw?.logging === true ? 1 : 0,
    src_zone_id: src?.zone_id ? String(src.zone_id) : null,
    src_target: src?.matching_target ? String(src.matching_target) : null,
    dst_zone_id: dst?.zone_id ? String(dst.zone_id) : null,
    dst_target: dst?.matching_target ? String(dst.matching_target) : null,
    schedule_mode: raw?.schedule?.mode ? String(raw.schedule.mode) : null,
    raw_json: JSON.stringify(raw ?? {}),
    updated_at_utc: updatedAt,
  };
}

export function escapeCsvCell(val) {
  if (val === null || val === undefined) return "";
  let str = String(val);
  // Prevent CSV spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsvReport(columns, rows) {
  const header = columns.map((c) => escapeCsvCell(c.label)).join(",");
  const lines = rows.map((row) =>
    columns.map((c) => escapeCsvCell(row[c.key])).join(",")
  );
  return [header, ...lines].join("\r\n") + "\r\n";
}

const REPORT_BYTE_KEYS = new Set(["rx_bytes", "tx_bytes", "total_bytes"]);

export function formatCsvReportInMb(columns, rows) {
  const mappedColumns = columns.map((c) => {
    if (!REPORT_BYTE_KEYS.has(c.key)) return c;
    const label = /\bMB\b/i.test(c.label)
      ? c.label
      : c.label.replace(/\s*Bytes$/i, " (MB)").includes("(MB)")
        ? c.label.replace(/\s*Bytes$/i, " (MB)")
        : `${c.label} (MB)`;
    return { ...c, label };
  });
  const mappedRows = rows.map((row) => {
    const out = { ...row };
    for (const c of columns) {
      if (REPORT_BYTE_KEYS.has(c.key)) {
        const val = row?.[c.key];
        out[c.key] =
          typeof val === "number" && Number.isFinite(val)
            ? (val / 1_000_000).toFixed(2)
            : "";
      }
    }
    return out;
  });
  return formatCsvReport(mappedColumns, mappedRows);
}

export const PHASE8_SECURITY_CAPABILITIES = [
  {
    source: "v2/api/site/{site}/firewall-policies",
    capability: "Zone Firewall Policies",
    available: true,
    note: "Exposed on UniFi Network 11.1.61 local v2 API (actions, schedule, logging, zones).",
  },
  {
    source: "v2/api/site/{site}/traffic-flows",
    capability: "Blocked Flow Telemetry & Domain Hints",
    available: true,
    note: "Identifies blocked sessions, client MAC/IP, destination IP/domain/port, policy name, and bytes.",
  },
  {
    source: "v2/api/site/{site}/system-log/all",
    capability: "Security & Admin System Log Events",
    available: true,
    note: "Structured security, internet/WAN, client roaming, and admin change audit events.",
  },
  {
    source: "stat/ips/event & v2/threats",
    capability: "Legacy IDS/IPS Event Feed",
    available: false,
    note: "Returns HTTP 404 on UniFi Network 11.1.61 (consolidated into v2 system-log & blocked flows).",
  },
  {
    source: "pcap_parser (packet_metadata)",
    capability: "DNS Queries & TLS SNI Metadata",
    available: true,
    note: "Extracted from authorized PCAP/PCAPNG files when packet captures exist; TLS 1.3 encrypted payloads remain opaque.",
  },
];
