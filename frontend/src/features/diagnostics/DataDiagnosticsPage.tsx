import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import {
  DataFreshnessBadge,
  DataQualityBanner,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatDuration, formatTimestamp } from "@/lib/formatters";
import { DIAGNOSTICS_SECTION_TABS } from "@/lib/navigation";

export function DataDiagnosticsPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();

  const query = useQuery({
    queryKey: ["diagnostics-validation", managedDeviceId, siteId],
    queryFn: () => apiClient.getValidation(siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    const msg =
      query.error instanceof Error
        ? query.error.message
        : "Failed to run UniFi API validation.";
    return (
      <div>
        <PageHeader title="Data Diagnostics & Validation" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const report = query.data?.data;
  const meta = query.data?.meta;

  const clientRec = report?.reconciliation.find((r) => r.resource === "clients");
  const hasMismatch = report?.reconciliation.some((r) => r.status === "mismatch") ?? false;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Data Diagnostics & Validation"
        description="Phase 2 reconciliation between Official UniFi Integration API totals, pagination pages, numeric units, and device heartbeat freshness."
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
              Re-validate now
            </button>
          </div>
        }
      />
      <PageTabs tabs={DIAGNOSTICS_SECTION_TABS} ariaLabel="Diagnostics views" />

      {report?.collection.last_error ? (
        <DataQualityBanner
          state="unavailable"
          detail={`Last collection error: ${report.collection.last_error}`}
        />
      ) : null}

      {hasMismatch ? (
        <DataQualityBanner
          state="partial"
          detail="One or more resources show a count delta or duplicate IDs across paginated responses."
        />
      ) : null}

      {query.isLoading || !report ? (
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
          {/* Summary KPI row */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Clients (API vs Normalized)"
              value={
                clientRec
                  ? `${clientRec.api_total_count} / ${clientRec.unique_normalized_count}`
                  : "No data"
              }
              subtitle={
                clientRec
                  ? `Delta: ${clientRec.delta} · Pages: ${clientRec.pages_processed} · Dupes: ${clientRec.duplicate_ids.length}`
                  : undefined
              }
              source="unifi_integration_v1"
              observedAt={report.validated_at}
              useUtc={useUtc}
              badge={
                clientRec ? (
                  <StatusBadge
                    status={clientRec.status === "match" ? "healthy" : "degraded"}
                    label={clientRec.status === "match" ? "Exact match" : "Mismatch"}
                  />
                ) : null
              }
            />

            <MetricCard
              title="Devices (Online / Offline)"
              value={`${report.summary.online_devices} / ${report.summary.offline_devices}`}
              subtitle={`Total: ${report.summary.online_devices + report.summary.offline_devices}`}
              source="unifi_integration_v1"
              observedAt={report.validated_at}
              useUtc={useUtc}
            />

            <MetricCard
              title="Device Stats Validation"
              value={`${report.summary.devices_with_issues} issue(s)`}
              subtitle={`Stale heartbeats: ${report.summary.stale_device_stats}`}
              source="statistics/latest"
              observedAt={report.validated_at}
              useUtc={useUtc}
              badge={
                <StatusBadge
                  status={report.summary.devices_with_issues === 0 ? "healthy" : "degraded"}
                  label={report.summary.devices_with_issues === 0 ? "Valid" : "Attention"}
                />
              }
            />

            <MetricCard
              title="Last Successful Collection"
              value={
                report.collection.last_successful_collection_at
                  ? formatTimestamp(report.collection.last_successful_collection_at, useUtc)
                  : "Never"
              }
              subtitle={`Consecutive failures: ${report.collection.consecutive_failures}`}
              source="collector_state"
              observedAt={report.collection.last_successful_collection_at}
              useUtc={useUtc}
            />
          </div>

          {/* Pagination & Count Reconciliation */}
          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              API vs Normalized Count & Pagination Reconciliation
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Resource</th>
                    <th className="py-2 pr-3">API totalCount</th>
                    <th className="py-2 pr-3">Raw Fetched</th>
                    <th className="py-2 pr-3">Unique Normalized</th>
                    <th className="py-2 pr-3">Duplicates</th>
                    <th className="py-2 pr-3">Delta</th>
                    <th className="py-2 pr-3">Pages</th>
                    <th className="py-2 pr-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.reconciliation.map((row) => (
                    <tr key={row.resource}>
                      <td className="py-2 pr-3 font-semibold capitalize">{row.resource}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.api_total_count}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.raw_fetched_count}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.unique_normalized_count}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.duplicate_ids.length}</td>
                      <td className="py-2 pr-3 tabular-nums">{row.delta}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {row.pages_processed}
                        {row.pages.length > 0 ? (
                          <span className="ml-1.5 text-[11px] text-[#667085]">
                            ({row.pages.map((p) => p.received).join("+")})
                          </span>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge
                          status={
                            row.status === "match"
                              ? "healthy"
                              : row.status === "not_collected"
                                ? "not_configured"
                                : "degraded"
                          }
                          label={
                            row.status === "match"
                              ? "Match"
                              : row.status === "not_collected"
                                ? "Not collected"
                                : "Mismatch"
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Device Statistics Validation */}
          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Device Statistics & Unit Validation ({report.device_validation.length} devices)
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Device</th>
                    <th className="py-2 pr-3">Model / Role</th>
                    <th className="py-2 pr-3">State</th>
                    <th className="py-2 pr-3">CPU</th>
                    <th className="py-2 pr-3">Mem</th>
                    <th className="py-2 pr-3">Uptime</th>
                    <th className="py-2 pr-3">Clients</th>
                    <th className="py-2 pr-3">Uplink RX / TX</th>
                    <th className="py-2 pr-3">Heartbeat Age</th>
                    <th className="py-2 pr-3">Validation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.device_validation.map((dev) => (
                    <tr key={dev.id}>
                      <td className="py-2 pr-3 font-medium">{dev.name}</td>
                      <td className="py-2 pr-3">
                        {dev.model} · <span className="uppercase text-[#667085]">{dev.role}</span>
                      </td>
                      <td className="py-2 pr-3">
                        <StatusBadge status={dev.state} />
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {dev.cpu_pct !== null ? `${dev.cpu_pct}%` : "Not collected"}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {dev.mem_pct !== null ? `${dev.mem_pct}%` : "Not collected"}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{formatDuration(dev.uptime_seconds)}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {dev.num_clients !== null ? dev.num_clients : "Not collected"}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {dev.uplink_rx_bytes_ps !== null
                          ? `${formatBitsPerSec(dev.uplink_rx_bytes_ps)} / ${formatBitsPerSec(dev.uplink_tx_bytes_ps)}`
                          : "Not collected"}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {dev.heartbeat_age_seconds !== null
                          ? `${dev.heartbeat_age_seconds}s`
                          : "Not collected"}
                      </td>
                      <td className="py-2 pr-3">
                        {dev.valid ? (
                          <StatusBadge status="healthy" label="Valid" />
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300">
                            {dev.issues.join("; ")}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* Field Coverage Matrix */}
          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Telemetry Field Coverage (Official Integration API v1)
            </h2>
            <div className="space-y-2 text-xs">
              {report.field_coverage.map((item) => (
                <div
                  key={item.field}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 px-3 py-2 dark:border-slate-800"
                >
                  <div>
                    <div className="font-semibold">{item.field}</div>
                    <div className="text-[11px] text-[#667085] dark:text-slate-400">
                      {item.source} — {item.note}
                    </div>
                  </div>
                  <StatusBadge
                    status={item.status === "collected" ? "healthy" : "not_configured"}
                    label={item.status === "collected" ? "Collected" : "Not collected"}
                  />
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
