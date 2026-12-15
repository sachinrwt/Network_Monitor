import { useQuery } from "@tanstack/react-query";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytesToMb, formatTimestamp } from "@/lib/formatters";
import { DIAGNOSTICS_SECTION_TABS } from "@/lib/navigation";

export function TrafficDiagnosticsPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();

  const query = useQuery({
    queryKey: ["traffic-diagnostics", managedDeviceId, siteId],
    queryFn: () => apiClient.getTrafficDiagnostics(siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const flowDiagQuery = useQuery({
    queryKey: ["flow-diagnostics", managedDeviceId],
    queryFn: () => apiClient.getFlowDiagnostics(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    const msg =
      query.error instanceof Error ? query.error.message : "Failed to load traffic diagnostics.";
    return (
      <div>
        <PageHeader title="Traffic Diagnostics" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const data = query.data?.data;
  const flowDiag = flowDiagQuery.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Traffic Diagnostics"
        description="API capability discovery, DPI catalog sync status, counter resets, and traffic collection runs."
      />
      <PageTabs tabs={DIAGNOSTICS_SECTION_TABS} ariaLabel="Diagnostics views" />

      {query.isLoading || !data ? (
        <div className="h-32 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="UniFi Network Version"
              value={data.application_version ?? "Unknown"}
              subtitle="Official Integration API v1 (X-API-Key)"
            />
            <MetricCard
              title="Device Uplink Samples"
              value={String(data.stored_counts.device_uplink_metrics)}
              subtitle="Gateway + AP uplink rates"
            />
            <MetricCard
              title="DPI Catalog Synced"
              value={`${data.stored_counts.dpi_categories} cats / ${data.stored_counts.dpi_applications} apps`}
              subtitle="Reference ID-to-name definitions"
            />
            <MetricCard
              title="Counter Resets Detected"
              value={String(data.stored_counts.counter_resets_detected)}
              subtitle={`Client traffic snapshots: ${data.stored_counts.traffic_snapshots}`}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Flow Coverage, Retention &amp; Hourly Rollups
            </h2>
            {!flowDiag ? (
              <p className="text-xs text-[#667085]">Loading flow diagnostics...</p>
            ) : (
              <div className="grid gap-3 text-xs sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded border border-slate-100 p-3 dark:border-slate-800">
                  <div className="text-[#667085]">24h WAN Flow Coverage</div>
                  <div className="mt-1 text-lg font-semibold tabular-nums">
                    {flowDiag.flow_coverage_24h?.flow_coverage_pct !== null &&
                    flowDiag.flow_coverage_24h?.flow_coverage_pct !== undefined
                      ? `${flowDiag.flow_coverage_24h.flow_coverage_pct}%`
                      : "Not collected"}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#667085] tabular-nums">
                    {flowDiag.flow_coverage_24h?.flow_bytes !== null &&
                    flowDiag.flow_coverage_24h?.wan_bytes !== null
                      ? `${formatBytesToMb(flowDiag.flow_coverage_24h?.flow_bytes)} / ${formatBytesToMb(flowDiag.flow_coverage_24h?.wan_bytes)}`
                      : "Awaiting flow + WAN data"}
                  </div>
                </div>
                <div className="rounded border border-slate-100 p-3 dark:border-slate-800">
                  <div className="text-[#667085]">Ingest Rate &amp; Effective Retention</div>
                  <div className="mt-1 text-lg font-semibold tabular-nums">
                    {flowDiag.ingest_rate_per_hour !== null && flowDiag.ingest_rate_per_hour !== undefined
                      ? `${flowDiag.ingest_rate_per_hour} flows/hr`
                      : "Not collected"}
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#667085] tabular-nums">
                    Effective: {flowDiag.effective_retention_hours ?? "—"}h · Pruned by: {flowDiag.pruned_by ?? "none"}
                  </div>
                </div>
                <div className="rounded border border-slate-100 p-3 dark:border-slate-800">
                  <div className="text-[#667085]">Hourly Rollup Store</div>
                  <div className="mt-1 text-lg font-semibold tabular-nums">
                    {(flowDiag.hourly_rollup_rows ?? 0).toLocaleString()} rows
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#667085] tabular-nums">
                    Client hourly: {(flowDiag.client_hourly_rows ?? 0).toLocaleString()} · {flowDiag.rollup_retention_days ?? 90}d retention
                  </div>
                </div>
                <div className="rounded border border-slate-100 p-3 dark:border-slate-800">
                  <div className="text-[#667085]">Raw Flow Bounds</div>
                  <div className="mt-1 font-mono text-xs tabular-nums">
                    {flowDiag.total_flows.toLocaleString()} / {flowDiag.flow_max_rows.toLocaleString()} rows
                  </div>
                  <div className="mt-0.5 text-[11px] text-[#667085] tabular-nums">
                    Oldest: {flowDiag.oldest_flow_at ? formatTimestamp(flowDiag.oldest_flow_at, useUtc) : "None"}
                  </div>
                </div>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Official Integration API Capability Matrix
            </h2>
            <div className="space-y-2 text-xs">
              {data.capabilities.map((cap) => (
                <div
                  key={cap.capability}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2 dark:border-slate-800"
                >
                  <div>
                    <div className="font-semibold">{cap.capability}</div>
                    <div className="font-mono text-[11px] text-[#667085]">{cap.endpoint}</div>
                    <div className="text-[11px] text-[#667085] dark:text-slate-400">{cap.note}</div>
                  </div>
                  <StatusBadge
                    status={cap.supported ? "healthy" : "not_configured"}
                    label={cap.supported ? "Supported" : "Not available"}
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Traffic Collection Runs ({data.recent_runs.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Run #</th>
                    <th className="py-2 pr-3">Start Time</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Collected</th>
                    <th className="py-2 pr-3">Resets</th>
                    <th className="py-2 pr-3">Notes / Limitations</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.recent_runs.map((r) => (
                    <tr key={r.id}>
                      <td className="py-2 pr-3 font-mono">#{r.id}</td>
                      <td className="py-2 pr-3 tabular-nums">{formatTimestamp(r.start_time, useUtc)}</td>
                      <td className="py-2 pr-3">
                        <StatusBadge
                          status={
                            r.status === "success"
                              ? "healthy"
                              : r.status === "partial"
                                ? "degraded"
                                : "offline"
                          }
                          label={r.status}
                        />
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{r.records_collected}</td>
                      <td className="py-2 pr-3 tabular-nums">{r.counter_resets_detected}</td>
                      <td className="py-2 pr-3 text-[11px] text-[#667085]">
                        {r.errors ? r.errors.join("; ") : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
