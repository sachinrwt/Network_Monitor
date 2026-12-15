import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { DataQualityBanner, StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { CLIENT_SECTION_TABS } from "@/lib/navigation";
import type { InventoryClientRow } from "@/types/network";

export function ClientInventoryPage() {
  const { managedDeviceId } = useGlobalFilters();
  const [searchParams, setSearchParams] = useSearchParams();
  const vlanFilter = searchParams.get("vlan") || "";

  const query = useQuery({
    queryKey: ["inventory-clients", managedDeviceId, vlanFilter],
    queryFn: () => apiClient.getInventoryClients({ vlan: vlanFilter || undefined }),
    enabled: Boolean(managedDeviceId),
  });

  const rows = query.data?.data ?? [];

  const columns: ColumnDef<InventoryClientRow, unknown>[] = [
    {
      accessorKey: "hostname",
      header: "Hostname",
      cell: ({ row }) => {
        const stableId = row.original.client_id || row.original.mac;
        const displayName =
          row.original.hostname?.trim() ||
          row.original.mac ||
          row.original.client_id ||
          "Unnamed client";
        return stableId ? (
          <Link
            to={`/traffic/clients/${encodeURIComponent(stableId)}`}
            aria-label={`Open traffic details for ${displayName}`}
            className="font-semibold text-[#155EEF] hover:underline"
          >
            {displayName}
          </Link>
        ) : (
          <span className="font-semibold">{displayName}</span>
        );
      },
    },
    {
      accessorKey: "mac",
      header: "MAC",
      cell: ({ row }) => <span className="font-mono">{row.original.mac}</span>,
    },
    {
      accessorKey: "is_wired",
      header: "Type",
      cell: ({ row }) => (
        <StatusBadge
          status={row.original.is_wired === 1 ? "online" : "healthy"}
          label={row.original.is_wired === 1 ? "Wired" : row.original.is_wired === 0 ? "Wireless" : "Unknown"}
        />
      ),
    },
    {
      accessorKey: "vlan_id",
      header: "VLAN",
      cell: ({ row }) =>
        row.original.vlan_id !== null
          ? `VLAN ${row.original.vlan_id}${row.original.network_name ? ` (${row.original.network_name})` : ""}`
          : "Not collected",
    },
    {
      accessorKey: "ap_name",
      header: "AP / Switch Port",
      cell: ({ row }) => {
        if (row.original.is_wired === 1) {
          const sw = row.original.switch_name ?? row.original.switch_mac ?? "Not collected";
          return row.original.switch_port !== null ? `${sw} · Port ${row.original.switch_port}` : sw;
        }
        return row.original.ap_name ?? row.original.ap_mac ?? "Not collected";
      },
    },
    {
      accessorKey: "signal_dbm",
      header: "Signal",
      cell: ({ row }) =>
        row.original.signal_dbm !== null
          ? `${row.original.signal_dbm} dBm`
          : row.original.is_wired === 1
            ? "Wired"
            : "Not collected",
    },
    {
      accessorKey: "rx_rate_mbps",
      header: "PHY RX / TX",
      cell: ({ row }) =>
        row.original.rx_rate_mbps !== null || row.original.tx_rate_mbps !== null
          ? `${row.original.rx_rate_mbps ?? "—"} / ${row.original.tx_rate_mbps ?? "—"} Mbps`
          : "Not collected",
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Client Associations (stat/sta)"
        description="Client-to-AP, switch port, and VLAN associations from local controller endpoints."
        actions={
          vlanFilter ? (
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className="rounded border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
            >
              Clear VLAN {vlanFilter} filter
            </button>
          ) : null
        }
      />
      <PageTabs tabs={CLIENT_SECTION_TABS} ariaLabel="Client views" />

      {!query.isLoading && rows.length === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="No stat/sta client association records synced yet."
        />
      ) : null}

      <DataTable
        data={rows}
        columns={columns}
        searchPlaceholder="Search by hostname, MAC, AP, switch, or VLAN..."
      />
    </div>
  );
}
