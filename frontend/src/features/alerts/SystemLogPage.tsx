import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { EmptyState, ErrorState, SeverityBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function SystemLogPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("24h");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");

  const query = useQuery({
    queryKey: ["system-log", managedDeviceId, range, category, search],
    queryFn: () =>
      apiClient.getSystemLog({
        range,
        category: category || undefined,
        search,
        limit: 150,
      }),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Controller System & Audit Log" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load system log."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const events = query.data?.data ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Controller System & Audit Log"
        description="Events synced from UniFi v2 system-log/all (client connections, admin changes, security events)."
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
          aria-label="Filter by category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="rounded border border-[#D0D5DD] bg-white px-2.5 py-1 dark:border-slate-700 dark:bg-slate-950"
        >
          <option value="">All Categories</option>
          <option value="CLIENT_DEVICES">Client Devices</option>
          <option value="SECURITY">Security</option>
          <option value="SYSTEM">System</option>
          <option value="ADMIN">Admin</option>
        </select>

        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#667085]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search event title, message, or type..."
            className="w-full rounded border border-[#D0D5DD] bg-white py-1 pl-8 pr-3 dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
      </div>

      <div className="rounded-lg border border-[#D0D5DD] bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        {events.length === 0 ? (
          <EmptyState
            title="No system log events in this window"
            description="Controller events are synced every 60 seconds."
          />
        ) : (
          <div className="max-h-[580px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-50 text-[#667085] dark:bg-slate-950">
                <tr className="border-b border-[#D0D5DD] dark:border-slate-800">
                  <th className="px-3 py-2">Time</th>
                  <th className="px-3 py-2">Severity</th>
                  <th className="px-3 py-2">Category</th>
                  <th className="px-3 py-2">Title</th>
                  <th className="px-3 py-2">Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {events.map((ev) => {
                  const sev =
                    ev.severity === "critical" ||
                    ev.severity === "high" ||
                    ev.severity === "medium" ||
                    ev.severity === "low"
                      ? ev.severity
                      : "low";
                  return (
                    <tr key={ev.event_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                      <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                        {formatTimestamp(ev.occurred_at_utc, useUtc)}
                      </td>
                      <td className="px-3 py-2">
                        <SeverityBadge severity={sev} />
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">{ev.category ?? "—"}</td>
                      <td className="px-3 py-2 font-medium">{ev.title ?? ev.event_type ?? "—"}</td>
                      <td className="px-3 py-2 text-[#667085] dark:text-slate-300">
                        {ev.message ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
