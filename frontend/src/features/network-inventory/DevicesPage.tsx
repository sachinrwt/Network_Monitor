import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { X } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatDuration, formatTimestamp } from "@/lib/formatters";
import { DEVICE_SECTION_TABS } from "@/lib/navigation";
import type { UniFiDevice } from "@/types/network";

export function DevicesPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [selected, setSelected] = useState<UniFiDevice | null>(null);
  const [activeTab, setActiveTab] = useState<"Summary" | "Traffic" | "History">("Summary");

  useEffect(() => {
    setSelected(null);
  }, [managedDeviceId]);

  const query = useQuery({
    queryKey: ["devices", managedDeviceId, siteId],
    queryFn: () => apiClient.getDevices(siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const columns: ColumnDef<UniFiDevice, unknown>[] = [
    {
      accessorKey: "name",
      header: "Device Name",
      cell: ({ row }) => <span className="font-semibold">{row.original.name}</span>,
    },
    { accessorKey: "model", header: "Model" },
    { accessorKey: "role", header: "Role" },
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
      accessorKey: "firmware",
      header: "Firmware",
      cell: ({ row }) => row.original.firmware ?? "Not collected",
    },
    {
      accessorKey: "state",
      header: "State",
      cell: ({ row }) => <StatusBadge status={row.original.state} />,
    },
    {
      accessorKey: "cpu_pct",
      header: "CPU %",
      cell: ({ row }) => (row.original.cpu_pct !== null ? `${row.original.cpu_pct}%` : "Not collected"),
    },
    {
      accessorKey: "mem_pct",
      header: "Mem %",
      cell: ({ row }) => (row.original.mem_pct !== null ? `${row.original.mem_pct}%` : "Not collected"),
    },
    {
      accessorKey: "uptime_seconds",
      header: "Uptime",
      cell: ({ row }) => formatDuration(row.original.uptime_seconds),
    },
    {
      accessorKey: "num_clients",
      header: "Clients",
      cell: ({ row }) =>
        row.original.num_clients !== null ? row.original.num_clients : "Not collected",
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="UniFi Devices"
        description="Gateways, switches, and access points reported by the UniFi controller."
      />
      <PageTabs tabs={DEVICE_SECTION_TABS} ariaLabel="Device views" />

      <DataTable
        data={query.data?.data ?? []}
        columns={columns}
        searchPlaceholder="Search devices by name, IP, MAC, or model..."
        onRowClick={(dev) => setSelected(dev)}
        selectedRowId={selected?.id}
        getRowId={(d) => d.id}
      />

      {selected ? (
        <div className="fixed inset-y-0 right-0 z-30 w-full max-w-md border-l border-[#D0D5DD] bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold">{selected.name}</h2>
              <p className="font-mono text-xs text-[#667085]">
                {selected.model} · {selected.ip} · {selected.mac}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelected(null)}
              aria-label="Close device drawer"
              className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3 flex gap-2 border-b border-slate-200 pb-2 text-xs dark:border-slate-800">
            {(["Summary", "Traffic", "History"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setActiveTab(tab)}
                className={`rounded px-2.5 py-1 font-medium ${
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
                  <span className="text-[#667085]">Status</span>
                  <StatusBadge status={selected.state} />
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Firmware</span>
                  <span>{selected.firmware ?? "Not collected"}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">CPU / Memory</span>
                  <span className="tabular-nums">
                    {selected.cpu_pct !== null ? `${selected.cpu_pct}%` : "Not collected"} /{" "}
                    {selected.mem_pct !== null ? `${selected.mem_pct}%` : "Not collected"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Connected Clients</span>
                  <span className="tabular-nums">
                    {selected.num_clients !== null ? selected.num_clients : "Not collected"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#667085]">Last Seen</span>
                  <span className="tabular-nums">
                    {selected.last_seen ? formatTimestamp(selected.last_seen, useUtc) : "Not collected"}
                  </span>
                </div>
              </>
            ) : (
              <p className="text-[#667085]">
                Detailed {activeTab.toLowerCase()} telemetry binds to `/devices/{selected.id}` when historical rollups are enabled.
              </p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
