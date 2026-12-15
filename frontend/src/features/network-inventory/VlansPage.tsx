import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec } from "@/lib/formatters";
import { VLAN_SECTION_TABS } from "@/lib/navigation";
import type { NetworkVlan } from "@/types/network";

export function VlansPage() {
  const { siteId, managedDeviceId } = useGlobalFilters();
  const query = useQuery({
    queryKey: ["vlans", managedDeviceId, siteId],
    queryFn: () => apiClient.getVlans(siteId),
    enabled: Boolean(managedDeviceId),
  });

  const columns: ColumnDef<NetworkVlan, unknown>[] = [
    {
      accessorKey: "vlan_id",
      header: "VLAN ID",
      cell: ({ row }) => (
        <span className="font-semibold">
          {row.original.vlan_id !== null ? `VLAN ${row.original.vlan_id}` : "Not collected"}
        </span>
      ),
    },
    { accessorKey: "name", header: "Network Name" },
    {
      accessorKey: "subnet",
      header: "Subnet",
      cell: ({ row }) => <span className="font-mono">{row.original.subnet ?? "Not collected"}</span>,
    },
    {
      accessorKey: "gateway_ip",
      header: "Gateway",
      cell: ({ row }) => (
        <span className="font-mono">{row.original.gateway_ip ?? "Not collected"}</span>
      ),
    },
    {
      accessorKey: "dhcp_enabled",
      header: "DHCP",
      cell: ({ row }) =>
        row.original.dhcp_enabled === null ? (
          <StatusBadge status="not_configured" label="Not collected" />
        ) : (
          <StatusBadge
            status={row.original.dhcp_enabled ? "online" : "not_configured"}
            label={row.original.dhcp_enabled ? "Enabled" : "Static"}
          />
        ),
    },
    {
      accessorKey: "active_clients",
      header: "Active Clients",
      cell: ({ row }) =>
        row.original.active_clients !== null ? row.original.active_clients : "Not collected",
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
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="VLANs & Networks"
        description="Configured subnets, gateways, client counts, and VLAN throughput."
      />
      <PageTabs tabs={VLAN_SECTION_TABS} ariaLabel="VLAN and network views" />
      <DataTable
        data={query.data?.data ?? []}
        columns={columns}
        searchPlaceholder="Search VLANs by name or subnet..."
      />
    </div>
  );
}
