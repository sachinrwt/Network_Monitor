import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw, Search } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataFreshnessBadge,
  EmptyState,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes, formatTimestamp } from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function TrafficFlowsPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("1h");
  const [action, setAction] = useState("");
  const [search, setSearch] = useState("");
  const [syncing, setSyncing] = useState(false);

  const query = useQuery({
    queryKey: ["traffic-flows", managedDeviceId, range, action, search],
    queryFn: () => apiClient.getTrafficFlows({ range, action: action || undefined, search, limit: 150 }),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const handleSync = async () => {
    setSyncing(true);
    try {
      await apiClient.triggerFlowSync();
      await query.refetch();
    } finally {
      setSyncing(false);
    }
  };

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Traffic Flows" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load traffic flows."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const rows = query.data?.data ?? [];
  const total = query.data?.total ?? rows.length;
  const meta = query.data?.meta;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Traffic Flows (v2)"
        description="Per-flow session log from UniFi Network v2 traffic-flows with app/category resolution, WAN exit circuit, and RX/TX bytes."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {meta ? (
              <DataFreshnessBadge
                source={meta.source}
                observedAt={meta.observed_at}
                useUtc={useUtc}
              />
            ) : null}
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Syncing..." : "Sync Flows"}
            </button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-[#D0D5DD] bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`rounded px-2 py-1 font-medium ${
                range === r
                  ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                  : "text-[#667085] dark:text-slate-400"
              }`}
            >
              {r}
            </button>
          ))}
        </div>

        <select
          aria-label="Filter by action"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          className="rounded border border-[#D0D5DD] bg-white px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950"
        >
          <option value="">All Actions</option>
          <option value="allowed">Allowed</option>
          <option value="blocked">Blocked</option>
        </select>

        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#667085]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by client, domain, IP, app, or category..."
            className="w-full rounded border border-[#D0D5DD] bg-white py-1 pl-8 pr-3 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <span className="ml-auto text-[#667085] tabular-nums">
          Showing {rows.length} of {total.toLocaleString()} flows
        </span>
      </div>

      <div className="rounded-lg border border-[#D0D5DD] bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {rows.length === 0 ? (
          <EmptyState
            title="No traffic flows in this window"
            description="Flows are polled every 60s from v2/traffic-flows. Click Sync Flows or adjust filters."
          />
        ) : (
          <div className="max-h-[580px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[#667085] dark:bg-slate-950">
                <tr className="border-b border-[#D0D5DD] dark:border-slate-800">
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Action</th>
                  <th className="px-3 py-2">Client</th>
                  <th className="px-3 py-2">Destination</th>
                  <th className="px-3 py-2">Application / Category</th>
                  <th className="px-3 py-2">Proto / WAN</th>
                  <th className="px-3 py-2">RX / TX Bytes</th>
                  <th className="px-3 py-2">Policy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((f) => (
                  <tr key={f.flow_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      {formatTimestamp(f.observed_at_utc, useUtc)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusBadge
                        status={f.action === "blocked" ? "offline" : "healthy"}
                        label={f.action ?? "unknown"}
                      />
                    </td>
                    <td className="px-3 py-2">
                      {f.client_mac ? (
                        <Link
                          to={`/traffic/clients/${encodeURIComponent(f.client_mac)}`}
                          className="font-medium text-[#155EEF] hover:underline"
                        >
                          {f.client_name ?? f.client_mac}
                        </Link>
                      ) : (
                        "Not collected"
                      )}
                      <div className="font-mono text-[11px] text-[#667085]">
                        {f.client_ip ?? f.client_mac ?? "—"}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{f.dst_domain ?? f.dst_ip ?? "—"}</div>
                      <div className="font-mono text-[11px] text-[#667085]">
                        {f.dst_ip ?? "—"}
                        {f.dst_port !== null ? `:${f.dst_port}` : ""}
                        {f.dst_region ? ` (${f.dst_region})` : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{f.app_name ?? "Not collected"}</div>
                      <div className="text-[11px] text-[#667085]">
                        {f.category_name ?? "—"}
                      </div>
                    </td>
                    <td className="px-3 py-2">
                      <div>
                        {f.protocol ?? "—"} {f.service ? `(${f.service})` : ""}
                      </div>
                      <div className="text-[11px] text-[#667085]">
                        {f.wan_network ?? f.dst_zone ?? "—"}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                      {formatBytes(f.rx_bytes)} / {formatBytes(f.tx_bytes)}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-[#667085]">
                      {f.policy_name ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
