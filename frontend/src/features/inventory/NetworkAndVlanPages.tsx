import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { DataQualityBanner, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { VLAN_SECTION_TABS } from "@/lib/navigation";

export function NetworkInventoryPage() {
  const { managedDeviceId } = useGlobalFilters();
  const query = useQuery({
    queryKey: ["inventory-networks", managedDeviceId],
    queryFn: () => apiClient.getInventoryNetworks("all"),
    enabled: Boolean(managedDeviceId),
  });
  const rows = query.data?.data ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Network Inventory (rest/networkconf)"
        description="Full controller network configuration including DHCP ranges, gateways, and VLAN tags."
      />
      <PageTabs tabs={VLAN_SECTION_TABS} ariaLabel="VLAN and network views" />
      {!query.isLoading && rows.length === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="No rest/networkconf records synced yet. Configure local controller credentials in .env."
        />
      ) : null}
      <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
            <tr>
              <th className="py-2 pr-3">Name</th>
              <th className="py-2 pr-3">Purpose</th>
              <th className="py-2 pr-3">VLAN ID</th>
              <th className="py-2 pr-3">Subnet CIDR</th>
              <th className="py-2 pr-3">Gateway IP</th>
              <th className="py-2 pr-3">DHCP</th>
              <th className="py-2 pr-3">DHCP Range</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((n) => (
              <tr key={n.network_id}>
                <td className="py-2 pr-3 font-semibold">{n.name ?? "Not collected"}</td>
                <td className="py-2 pr-3">{n.purpose ?? "Not collected"}</td>
                <td className="py-2 pr-3 tabular-nums">{n.vlan_id ?? "Native / None"}</td>
                <td className="py-2 pr-3 font-mono">{n.subnet_cidr ?? "Not collected"}</td>
                <td className="py-2 pr-3 font-mono">{n.gateway_ip ?? "Not collected"}</td>
                <td className="py-2 pr-3">
                  <StatusBadge
                    status={n.dhcp_enabled === 1 ? "online" : "not_configured"}
                    label={n.dhcp_enabled === 1 ? "Enabled" : n.dhcp_enabled === 0 ? "Disabled" : "Not collected"}
                  />
                </td>
                <td className="py-2 pr-3 font-mono">
                  {n.dhcp_start && n.dhcp_stop ? `${n.dhcp_start} – ${n.dhcp_stop}` : "Not collected"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function VlanPage() {
  const { managedDeviceId } = useGlobalFilters();
  const query = useQuery({
    queryKey: ["inventory-vlans", managedDeviceId],
    queryFn: () => apiClient.getInventoryVlans("all"),
    enabled: Boolean(managedDeviceId),
  });
  const rows = query.data?.data ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="VLANs"
        description="Tagged VLAN networks with subnet, DHCP range, associated device/client counts, and per-VLAN traffic notice."
      />
      <PageTabs tabs={VLAN_SECTION_TABS} ariaLabel="VLAN and network views" />
      <DataQualityBanner
        state="not_collected"
        detail="Per-VLAN traffic counters are not collected by the current API; use Phase 3 WAN history for site gateway throughput."
      />
      <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
            <tr>
              <th className="py-2 pr-3">VLAN ID</th>
              <th className="py-2 pr-3">Name</th>
              <th className="py-2 pr-3">Subnet</th>
              <th className="py-2 pr-3">Gateway</th>
              <th className="py-2 pr-3">DHCP Range</th>
              <th className="py-2 pr-3">Devices</th>
              <th className="py-2 pr-3">Clients</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map((v) => (
              <tr key={v.network_id}>
                <td className="py-2 pr-3 font-semibold tabular-nums">VLAN {v.vlan_id}</td>
                <td className="py-2 pr-3">{v.name ?? "Not collected"}</td>
                <td className="py-2 pr-3 font-mono">{v.subnet_cidr ?? "Not collected"}</td>
                <td className="py-2 pr-3 font-mono">{v.gateway_ip ?? "Not collected"}</td>
                <td className="py-2 pr-3 font-mono">
                  {v.dhcp_start && v.dhcp_stop ? `${v.dhcp_start} – ${v.dhcp_stop}` : "Not collected"}
                </td>
                <td className="py-2 pr-3 tabular-nums">{v.device_count ?? 0}</td>
                <td className="py-2 pr-3 tabular-nums">
                  <Link
                    to={`/inventory/clients?vlan=${v.vlan_id}`}
                    className="font-semibold text-[#155EEF] hover:underline"
                  >
                    {v.client_count ?? 0} clients →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
