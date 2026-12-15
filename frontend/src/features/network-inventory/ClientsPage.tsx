import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { X } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatBytes, formatTimestamp } from "@/lib/formatters";
import { CLIENT_SECTION_TABS } from "@/lib/navigation";
import type { NetworkClient } from "@/types/network";

const DETAIL_TABS = [
  "Summary",
  "Traffic",
  "Connections",
  "DNS/TLS",
  "Endpoint",
  "Alerts",
  "History",
] as const;

export function ClientsPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [selected, setSelected] = useState<NetworkClient | null>(null);
  const [activeTab, setActiveTab] = useState<(typeof DETAIL_TABS)[number]>("Summary");

  useEffect(() => {
    setSelected(null);
  }, [managedDeviceId]);

  const query = useQuery({
    queryKey: ["clients", managedDeviceId, siteId],
    queryFn: () => apiClient.getClients(siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 20_000,
  });

  const columns: ColumnDef<NetworkClient, unknown>[] = [
    {
      accessorKey: "hostname",
      header: "Hostname",
      cell: ({ row }) => {
        const stableId = row.original.id || row.original.mac;
        const displayName =
          row.original.hostname?.trim() || row.original.mac || row.original.id || "Unnamed client";
        return (
          <div>
            {stableId ? (
              <Link
                to={`/traffic/clients/${encodeURIComponent(stableId)}`}
                onClick={(e) => e.stopPropagation()}
                aria-label={`Open traffic details for ${displayName}`}
                className="font-semibold text-[#155EEF] hover:underline"
              >
                {displayName}
              </Link>
            ) : (
              <span className="font-semibold">{displayName}</span>
            )}
            {row.original.owner_label ? (
              <div className="text-[11px] text-[#667085]">{row.original.owner_label}</div>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "ip",
      header: "IP Address",
      cell: ({ row }) => <span className="font-mono">{row.original.ip ?? "Not collected"}</span>,
    },
    {
      accessorKey: "mac",
      header: "MAC",
      cell: ({ row }) => <span className="font-mono">{row.original.mac ?? "Not collected"}</span>,
    },
    {
      accessorKey: "network_name",
      header: "Network / VLAN",
      cell: ({ row }) =>
        row.original.network_name || row.original.vlan_id !== null
          ? `${row.original.network_name ?? "Network"} (VLAN ${row.original.vlan_id ?? "?"})`
          : "Not collected",
    },
    {
      accessorKey: "uplink_port_or_ssid",
      header: "AP / Switch Port",
      cell: ({ row }) =>
        `${row.original.uplink_device ?? "Not collected"} · ${row.original.uplink_port_or_ssid ?? "Not collected"}`,
    },
    {
      accessorKey: "rx_bps",
      header: "RX Rate",
      cell: ({ row }) => formatBitsPerSec(row.original.rx_bps),
    },
    {
      accessorKey: "tx_bps",
      header: "TX Rate",
      cell: ({ row }) => formatBitsPerSec(row.original.tx_bps),
    },
    {
      accessorKey: "total_bytes",
      header: "Total Bytes",
      cell: ({ row }) => formatBytes(row.original.total_bytes),
    },
    {
      accessorKey: "has_endpoint_agent",
      header: "Agent",
      cell: ({ row }) => (
        <StatusBadge
          status={row.original.has_endpoint_agent ? "online" : "agent_missing"}
          label={row.original.has_endpoint_agent ? "Managed" : "Network-only"}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Network Clients"
        description="Active wireless and wired clients with uplink location, rates, and endpoint correlation status."
      />
      <PageTabs tabs={CLIENT_SECTION_TABS} ariaLabel="Client views" />

      <DataTable
        data={query.data?.data ?? []}
        columns={columns}
        searchPlaceholder="Search clients by hostname, IP, MAC, or VLAN..."
        onRowClick={(c) => {
          setSelected(c);
          setActiveTab("Summary");
        }}
        selectedRowId={selected?.id}
        getRowId={(c) => c.id}
      />

      {selected ? (
        <div className="fixed inset-y-0 right-0 z-30 w-full max-w-lg overflow-y-auto border-l border-[#D0D5DD] bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold">{selected.hostname}</h2>
              <p className="font-mono text-xs text-[#667085]">
                {selected.ip} · {selected.mac}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelected(null)}
              aria-label="Close client drawer"
              className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 text-xs dark:border-slate-800">
            {DETAIL_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`rounded px-2 py-1 font-medium ${
                  activeTab === tab
                    ? "bg-[#155EEF] text-white"
                    : "text-[#667085] hover:bg-slate-100 dark:hover:bg-slate-800"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="mt-4 space-y-2.5 text-xs">
            {activeTab === "Summary" ? (
              <>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Internal ID</span>
                  <span className="font-mono">{selected.id}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Network / VLAN</span>
                  <span>
                    {selected.network_name || selected.vlan_id !== null
                      ? `${selected.network_name ?? "Network"} (VLAN ${selected.vlan_id ?? "?"})`
                      : "Not collected"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Uplink</span>
                  <span>
                    {selected.uplink_device ?? "Not collected"} ({selected.uplink_port_or_ssid ?? "Not collected"})
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Signal</span>
                  <span>
                    {selected.signal_dbm !== null
                      ? `${selected.signal_dbm} dBm`
                      : selected.connection_type === "wired"
                        ? "Wired"
                        : "Not collected"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Current RX / TX</span>
                  <span className="tabular-nums">
                    {formatBitsPerSec(selected.rx_bps)} / {formatBitsPerSec(selected.tx_bps)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Last Seen</span>
                  <span className="tabular-nums">
                    {selected.last_seen ? formatTimestamp(selected.last_seen, useUtc) : "Not collected"}
                  </span>
                </div>
                <div className="pt-2">
                  <Link
                    to={`/traffic/clients/${encodeURIComponent(selected.id)}`}
                    className="inline-flex rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-700"
                  >
                    Open Client Traffic Details →
                  </Link>
                </div>
              </>
            ) : (
              <p className="text-[#667085]">
                {activeTab} view queries `/clients/{selected.id}` and joins matching backend telemetry when enabled.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
