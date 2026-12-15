import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { X } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes, formatDuration, formatTimestamp } from "@/lib/formatters";
import type { ConversationRecord } from "@/types/network";

export function ConversationsPage() {
  const { siteId, range, useUtc, managedDeviceId } = useGlobalFilters();
  const [selected, setSelected] = useState<ConversationRecord | null>(null);

  const query = useQuery({
    queryKey: ["conversations", managedDeviceId, siteId, range],
    queryFn: () => apiClient.getConversations(siteId, range),
    enabled: Boolean(managedDeviceId),
  });

  const columns: ColumnDef<ConversationRecord, unknown>[] = [
    {
      accessorKey: "src_ip",
      header: "Source",
      cell: ({ row }) => (
        <span className="font-mono">
          {row.original.src_ip}:{row.original.src_port}
        </span>
      ),
    },
    {
      accessorKey: "dst_ip",
      header: "Destination",
      cell: ({ row }) => (
        <div>
          <div className="font-mono">
            {row.original.dst_ip}:{row.original.dst_port}
          </div>
          {row.original.domain_hint ? (
            <div className="text-[11px] text-[#667085]">{row.original.domain_hint}</div>
          ) : null}
        </div>
      ),
    },
    {
      accessorKey: "app_protocol",
      header: "Protocol",
      cell: ({ row }) => `${row.original.transport} / ${row.original.app_protocol}`,
    },
    {
      accessorKey: "evidence_source",
      header: "Source",
      cell: ({ row }) => (
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium dark:bg-slate-800">
          {row.original.evidence_source}
        </span>
      ),
    },
    {
      accessorKey: "bytes_in",
      header: "Bytes In / Out",
      cell: ({ row }) =>
        `${formatBytes(row.original.bytes_in)} / ${formatBytes(row.original.bytes_out)}`,
    },
    {
      accessorKey: "duration_seconds",
      header: "Duration",
      cell: ({ row }) => formatDuration(row.original.duration_seconds),
    },
    { accessorKey: "tcp_state", header: "State" },
    {
      accessorKey: "vlan_id",
      header: "VLAN",
      cell: ({ row }) => `VLAN ${row.original.vlan_id}`,
    },
    {
      accessorKey: "pcap_available",
      header: "PCAP",
      cell: ({ row }) => (
        <StatusBadge
          status={row.original.pcap_available ? "online" : "not_configured"}
          label={row.original.pcap_available ? "Retained" : "Not retained"}
        />
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Conversations"
        description="Searchable session & flow metadata from UniFi v2 traffic flows correlated with VLAN inventory and PCAP retention."
      />

      <DataTable
        data={query.data?.data ?? []}
        columns={columns}
        searchPlaceholder="Search IP, protocol, domain hint, or VLAN..."
        onRowClick={(c) => setSelected(c)}
        selectedRowId={selected?.id}
        getRowId={(c) => c.id}
      />

      {selected ? (
        <div className="fixed inset-y-0 right-0 z-30 w-full max-w-md overflow-y-auto border-l border-[#D0D5DD] bg-white p-5 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold">Conversation Detail</h2>
              <p className="font-mono text-xs text-[#667085]">
                {selected.src_ip}:{selected.src_port} → {selected.dst_ip}:{selected.dst_port}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelected(null)}
              aria-label="Close conversation drawer"
              className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 space-y-3 text-xs">
            <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
              <div className="font-semibold text-[#172B4D] dark:text-slate-200">
                Directional Traffic
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 tabular-nums">
                <div>
                  <div className="text-[#667085]">Inbound</div>
                  <div className="font-semibold">
                    {formatBytes(selected.bytes_in)} ({selected.packets_in.toLocaleString()} pkts)
                  </div>
                </div>
                <div>
                  <div className="text-[#667085]">Outbound</div>
                  <div className="font-semibold">
                    {formatBytes(selected.bytes_out)} ({selected.packets_out.toLocaleString()} pkts)
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex justify-between">
                <span className="text-[#667085]">Protocol / Source</span>
                <span>
                  {selected.transport} / {selected.app_protocol} ({selected.evidence_source})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Domain Evidence</span>
                <span>{selected.domain_hint ?? "None observed"}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Sensor / VLAN</span>
                <span>
                  {selected.sensor_id} · VLAN {selected.vlan_id}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Start Time</span>
                <span className="tabular-nums">{formatTimestamp(selected.start_time, useUtc)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#667085]">Last Seen</span>
                <span className="tabular-nums">{formatTimestamp(selected.last_seen, useUtc)}</span>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
