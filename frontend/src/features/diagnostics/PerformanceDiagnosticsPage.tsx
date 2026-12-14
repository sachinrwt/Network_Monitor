import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { DataFreshnessBadge, ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes } from "@/lib/formatters";
import { DIAGNOSTICS_SECTION_TABS } from "@/lib/navigation";

export function PerformanceDiagnosticsPage() {
  const { useUtc } = useGlobalFilters();

  const query = useQuery({
    queryKey: ["diagnostics-performance"],
    queryFn: () => apiClient.getPerformanceDiagnostics(),
    refetchInterval: 15_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Performance Diagnostics" />
        <ErrorState
          message={
            query.error instanceof Error ? query.error.message : "Failed to load performance metrics."
          }
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;
  const meta = query.data?.meta;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Performance Diagnostics"
        description="Endpoint p50/p95 Server-Timing breakdown, response cache efficiency, slow request log, and Node event-loop lag."
        actions={
          <div className="flex items-center gap-2">
            {meta ? (
              <DataFreshnessBadge
                source={meta.source}
                observedAt={meta.observed_at}
                stale={meta.stale}
                useUtc={useUtc}
              />
            ) : null}
            <button
              type="button"
              onClick={() => query.refetch()}
              disabled={query.isFetching}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
              Refresh metrics
            </button>
          </div>
        }
      />

      <PageTabs tabs={DIAGNOSTICS_SECTION_TABS} ariaLabel="Diagnostics views" />

      {!data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-28 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <MetricCard
              title="Cache Hit Rate"
              value={data.cache ? `${data.cache.hit_rate_pct}%` : "Not collected"}
              subtitle={
                data.cache
                  ? `${data.cache.hits} hits · ${data.cache.coalesced} coalesced · ${data.cache.misses} misses`
                  : undefined
              }
              quality={data.cache ? "ok" : "not_collected"}
            />
            <MetricCard
              title="Slow Requests"
              value={`${data.slow_requests.length}`}
              subtitle={`Threshold > ${data.slow_threshold_ms} ms`}
              badge={
                <StatusBadge
                  status={data.slow_requests.length === 0 ? "healthy" : "degraded"}
                  label={data.slow_requests.length === 0 ? "Within budget" : "Slow logged"}
                />
              }
            />
            <MetricCard
              title="Event-Loop Lag (p95)"
              value={
                data.event_loop.p95_ms !== null ? `${data.event_loop.p95_ms} ms` : "Not collected"
              }
              subtitle={
                data.event_loop.mean_ms !== null
                  ? `Mean: ${data.event_loop.mean_ms} ms · Max: ${data.event_loop.max_ms} ms`
                  : undefined
              }
              quality={data.event_loop.p95_ms !== null ? "ok" : "not_collected"}
            />
            <MetricCard
              title="SQLite Engine"
              value={data.sqlite.journal_mode ? data.sqlite.journal_mode.toUpperCase() : "Not collected"}
              subtitle={
                data.sqlite.synchronous !== null
                  ? `synchronous=${data.sqlite.synchronous} (${data.sqlite.synchronous === 1 ? "NORMAL" : data.sqlite.synchronous})`
                  : undefined
              }
              quality={data.sqlite.journal_mode ? "ok" : "not_collected"}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Endpoint Latency & Server-Timing Breakdown
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                  <tr>
                    <th className="py-2 pr-3">Route</th>
                    <th className="py-2 pr-3">Requests</th>
                    <th className="py-2 pr-3">p50 (ms)</th>
                    <th className="py-2 pr-3">p95 (ms)</th>
                    <th className="py-2 pr-3">Avg DB (ms)</th>
                    <th className="py-2 pr-3">Avg UniFi (ms)</th>
                    <th className="py-2 pr-3">Avg Serialize (ms)</th>
                    <th className="py-2 pr-3">Cache Hit %</th>
                    <th className="py-2 pr-3">Last Payload</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.routes.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-4 text-center text-[#667085]">
                        No API requests recorded yet since server startup.
                      </td>
                    </tr>
                  ) : (
                    data.routes.map((r) => (
                      <tr key={r.route}>
                        <td className="py-2 pr-3 font-mono text-[11px] font-medium">{r.route}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.count}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.p50_ms}</td>
                        <td className="py-2 pr-3 font-semibold tabular-nums">{r.p95_ms}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.avg_db_ms}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.avg_unifi_ms}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.avg_serialize_ms}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.cache_hit_pct}%</td>
                        <td className="py-2 pr-3 tabular-nums">{formatBytes(r.last_bytes)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Recent Slow Requests (&gt; {data.slow_threshold_ms} ms)
            </h2>
            {data.slow_requests.length === 0 ? (
              <p className="text-xs text-[#667085] dark:text-slate-400">
                No slow requests recorded since startup.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Timestamp</th>
                      <th className="py-2 pr-3">Route</th>
                      <th className="py-2 pr-3">Total (ms)</th>
                      <th className="py-2 pr-3">DB / UniFi / Serialize</th>
                      <th className="py-2 pr-3">Cache</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.slow_requests.map((s, idx) => (
                      <tr key={`${s.recorded_at}-${idx}`}>
                        <td className="py-2 pr-3 font-mono text-[11px]">{s.recorded_at}</td>
                        <td className="py-2 pr-3 font-mono text-[11px]">{s.route}</td>
                        <td className="py-2 pr-3 font-semibold text-amber-700 tabular-nums dark:text-amber-400">
                          {s.total_ms}
                        </td>
                        <td className="py-2 pr-3 tabular-nums">
                          {s.db_ms} / {s.unifi_ms} / {s.serialize_ms}
                        </td>
                        <td className="py-2 pr-3">{s.cache_status}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
