import { useQuery } from "@tanstack/react-query";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import {
  DataQualityBanner,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";
import { DIAGNOSTICS_SECTION_TABS } from "@/lib/navigation";

export function CollectorHealthPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();

  const healthQuery = useQuery({
    queryKey: ["collector-health", managedDeviceId],
    queryFn: () => apiClient.getCollectorHealth(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 10_000,
  });

  const historyQuery = useQuery({
    queryKey: ["collection-history", managedDeviceId],
    queryFn: () => apiClient.getCollectionHistory(30),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 15_000,
  });

  if (healthQuery.isError) {
    const msg =
      healthQuery.error instanceof Error
        ? healthQuery.error.message
        : "Failed to load collector health.";
    return (
      <div>
        <PageHeader title="Collector Health" />
        <ErrorState message={msg} onRetry={() => healthQuery.refetch()} />
      </div>
    );
  }

  const health = healthQuery.data?.data;
  const runs = historyQuery.data?.data ?? health?.recent_runs ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Collector Health"
        description="Scheduled Integration API collector status, duplicate-prevention counts, retries, and recent collection runs."
      />
      <PageTabs tabs={DIAGNOSTICS_SECTION_TABS} ariaLabel="Diagnostics views" />

      {health?.last_error ? (
        <DataQualityBanner
          state="unavailable"
          detail={`Last collector error: ${health.last_error}`}
        />
      ) : null}

      {health?.stale && !health.last_error ? (
        <DataQualityBanner
          state="stale"
          detail="No recent successful collection sample within expected schedule interval."
        />
      ) : null}

      {healthQuery.isLoading || !health ? (
        <div className="h-32 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Collector Status"
              value={health.running ? "Running" : "Stopped"}
              subtitle={`WAN ${health.intervals.wanSec}s · Metrics ${health.intervals.metricsSec}s · Inventory ${health.intervals.inventorySec}s`}
              badge={
                <StatusBadge
                  status={!health.running ? "offline" : health.stale ? "stale" : "healthy"}
                  label={!health.running ? "Stopped" : health.stale ? "Stale" : "Healthy"}
                />
              }
              observedAt={health.last_successful_collection_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="Last Duration & Runs"
              value={health.last_duration_ms !== null ? `${health.last_duration_ms} ms` : "—"}
              subtitle={`Total runs: ${health.total_runs} · Retries: ${health.total_retries}`}
              observedAt={health.last_attempt_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="Records Inserted / Skipped"
              value={`${health.total_inserted} / ${health.total_skipped}`}
              subtitle={`Overlap skips: ${health.skipped_overlapping_runs} · Failures: ${health.consecutive_failures}`}
              observedAt={health.last_successful_collection_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="Last Successful Collection"
              value={
                health.last_successful_collection_at
                  ? formatTimestamp(health.last_successful_collection_at, useUtc)
                  : "Never"
              }
              subtitle={
                health.last_attempt_at
                  ? `Last attempt: ${formatTimestamp(health.last_attempt_at, useUtc)}`
                  : undefined
              }
              observedAt={health.last_successful_collection_at}
              useUtc={useUtc}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Recent Collection Runs ({runs.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Run #</th>
                    <th className="py-2 pr-3">Job</th>
                    <th className="py-2 pr-3">Started</th>
                    <th className="py-2 pr-3">Duration</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Received</th>
                    <th className="py-2 pr-3">Normalized</th>
                    <th className="py-2 pr-3">Inserted</th>
                    <th className="py-2 pr-3">Dupes Skipped</th>
                    <th className="py-2 pr-3">Retries</th>
                    <th className="py-2 pr-3">Error / Resources</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="py-2 pr-3 font-mono tabular-nums">#{run.id}</td>
                      <td className="py-2 pr-3 font-medium">{run.job_name}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {formatTimestamp(run.started_at, useUtc)}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {run.duration_ms !== null ? `${run.duration_ms} ms` : "—"}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge
                          status={
                            run.status === "success"
                              ? "healthy"
                              : run.status === "partial"
                                ? "degraded"
                                : run.status === "running"
                                  ? "stale"
                                  : "offline"
                          }
                          label={run.status}
                        />
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{run.records_received}</td>
                      <td className="py-2 pr-3 tabular-nums">{run.records_normalized}</td>
                      <td className="py-2 pr-3 tabular-nums">{run.records_inserted}</td>
                      <td className="py-2 pr-3 tabular-nums">{run.records_skipped}</td>
                      <td className="py-2 pr-3 tabular-nums">{run.retry_count}</td>
                      <td className="py-2 pr-3 text-[11px] text-[#667085]">
                        {run.error_summary ? (
                          <span className="text-red-600 dark:text-red-400">{run.error_summary}</span>
                        ) : run.resource_status ? (
                          Object.entries(run.resource_status)
                            .map(([k, v]) => `${k}:${v}`)
                            .join(", ")
                        ) : (
                          "—"
                        )}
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
