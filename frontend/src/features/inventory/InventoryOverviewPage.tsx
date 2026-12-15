import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, ErrorState } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";

export function InventoryOverviewPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const summaryQuery = useQuery({
    queryKey: ["inventory-summary", managedDeviceId],
    queryFn: () => apiClient.getInventorySummary("all"),
    enabled: Boolean(managedDeviceId),
  });
  const changesQuery = useQuery({
    queryKey: ["inventory-changes", managedDeviceId],
    queryFn: () => apiClient.getInventoryChanges(20),
    enabled: Boolean(managedDeviceId),
  });

  if (summaryQuery.isError) {
    return (
      <div>
        <PageHeader title="Inventory Overview" />
        <ErrorState
          message={summaryQuery.error instanceof Error ? summaryQuery.error.message : "Failed to load inventory."}
          onRetry={() => summaryQuery.refetch()}
        />
      </div>
    );
  }

  const s = summaryQuery.data?.data;
  const changes = changesQuery.data?.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Network Inventory Overview"
        description="Unified hardware, switch port, VLAN, client-to-AP/port association, and change-log summary."
        actions={
          <Link
            to="/diagnostics/inventory"
            className="rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
          >
            Inventory Diagnostics →
          </Link>
        }
      />

      {s && s.devices.total === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="Inventory database is empty. Configure UNIFI_LOCAL_USER & UNIFI_LOCAL_PASS in .env and run Inventory Sync."
        />
      ) : null}

      {s ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Managed Devices"
              value={String(s.devices.total)}
              subtitle={`Online: ${s.devices.online} · Offline: ${s.devices.offline}`}
            />
            <MetricCard
              title="Roles Breakdown"
              value={`${s.devices.by_role.gateway ?? 0} GW / ${s.devices.by_role.switch ?? 0} SW / ${s.devices.by_role.ap ?? 0} AP`}
              subtitle={`Ports tracked: ${s.ports}`}
            />
            <MetricCard
              title="Networks & VLANs"
              value={`${s.networks} nets / ${s.vlans} VLANs`}
              subtitle="From rest/networkconf"
            />
            <MetricCard
              title="Associated Clients"
              value={String(s.clients)}
              subtitle="Mapped to AP / switch port / VLAN"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6 text-xs">
            {[
              { label: "Device Inventory", to: "/inventory/devices" },
              { label: "Topology Map", to: "/inventory/topology" },
              { label: "Port Intelligence", to: "/inventory/ports" },
              { label: "VLANs", to: "/inventory/vlans" },
              { label: "Networks", to: "/inventory/networks" },
              { label: "Client Associations", to: "/inventory/clients" },
            ].map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="rounded-lg border border-[#D0D5DD] bg-white px-3 py-2.5 text-center font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900"
              >
                {item.label} →
              </Link>
            ))}
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">Recent Inventory Changes ({changes.length})</h2>
            {changes.length === 0 ? (
              <p className="text-xs text-[#667085]">No inventory changes recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Observed (UTC/Local)</th>
                      <th className="py-2 pr-3">Entity</th>
                      <th className="py-2 pr-3">Change</th>
                      <th className="py-2 pr-3">Field</th>
                      <th className="py-2 pr-3">Old → New</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {changes.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2 pr-3 tabular-nums">{formatTimestamp(c.observed_at_utc, useUtc)}</td>
                        <td className="py-2 pr-3 font-mono">
                          {c.entity_type}: {c.entity_id}
                        </td>
                        <td className="py-2 pr-3 font-semibold">{c.change_type}</td>
                        <td className="py-2 pr-3">{c.field ?? "—"}</td>
                        <td className="py-2 pr-3 font-mono">
                          {c.old_value ?? "—"} → {c.new_value ?? "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
