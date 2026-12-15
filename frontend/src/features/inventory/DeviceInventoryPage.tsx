import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { DataQualityBanner, StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { DEVICE_SECTION_TABS } from "@/lib/navigation";
import type { InventoryDeviceRow } from "@/types/network";

export function DeviceInventoryPage() {
  const navigate = useNavigate();
  const { managedDeviceId } = useGlobalFilters();
  const [roleFilter, setRoleFilter] = useState("");
  const [onlineFilter, setOnlineFilter] = useState("");

  const query = useQuery({
    queryKey: ["inventory-devices", managedDeviceId, roleFilter, onlineFilter],
    queryFn: () =>
      apiClient.getInventoryDevices({
        role: roleFilter || undefined,
        online: onlineFilter || undefined,
      }),
    enabled: Boolean(managedDeviceId),
  });

  const rows = query.data?.data ?? [];

  const columns: ColumnDef<InventoryDeviceRow, unknown>[] = [
    {
      accessorKey: "name",
      header: "Device",
      cell: ({ row }) => (
        <div>
          <div className="font-semibold text-[#155EEF]">{row.original.name ?? row.original.mac}</div>
          <div className="text-[11px] text-[#667085]">{row.original.model_name ?? row.original.model ?? "Not collected"}</div>
        </div>
      ),
    },
    { accessorKey: "role", header: "Role" },
    {
      accessorKey: "ip_address",
      header: "IP Address",
      cell: ({ row }) => <span className="font-mono">{row.original.ip_address ?? "Not collected"}</span>,
    },
    {
      accessorKey: "mac",
      header: "MAC",
      cell: ({ row }) => <span className="font-mono">{row.original.mac}</span>,
    },
    {
      accessorKey: "firmware",
      header: "Firmware",
      cell: ({ row }) => row.original.firmware ?? "Not collected",
    },
    {
      accessorKey: "is_online",
      header: "State",
      cell: ({ row }) => (
        <StatusBadge
          status={
            row.original.is_online === 1
              ? "online"
              : row.original.is_online === 0
                ? "offline"
                : "degraded"
          }
        />
      ),
    },
    {
      accessorKey: "uplink_type",
      header: "Uplink",
      cell: ({ row }) =>
        row.original.uplink_type
          ? `${row.original.uplink_type} (${row.original.uplink_speed_mbps ?? "?"} Mbps)`
          : "Root / Not collected",
    },
    { accessorKey: "port_count", header: "Ports" },
    { accessorKey: "client_count", header: "Clients" },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Device Inventory (stat/device)"
        description="Full UniFi device inventory with ports, uplink mapping, and drill-down lifecycle."
        actions={
          <div className="flex gap-2 text-xs">
            <select
              aria-label="Filter by role"
              value={roleFilter}
              onChange={(e) => setRoleFilter(e.target.value)}
              className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Roles</option>
              <option value="gateway">Gateway</option>
              <option value="switch">Switch</option>
              <option value="ap">Access Point</option>
            </select>
            <select
              aria-label="Filter by state"
              value={onlineFilter}
              onChange={(e) => setOnlineFilter(e.target.value)}
              className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All States</option>
              <option value="true">Online</option>
              <option value="false">Offline</option>
            </select>
          </div>
        }
      />
      <PageTabs tabs={DEVICE_SECTION_TABS} ariaLabel="Device views" />

      {!query.isLoading && rows.length === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="No stat/device records synced yet. Configure UNIFI_LOCAL_USER & UNIFI_LOCAL_PASS in .env."
        />
      ) : null}

      <DataTable
        data={rows}
        columns={columns}
        searchPlaceholder="Search inventory devices by name, IP, MAC, or serial..."
        onRowClick={(d) => navigate(`/inventory/devices/${encodeURIComponent(d.device_id)}`)}
        getRowId={(d) => d.device_id}
      />
    </div>
  );
}
