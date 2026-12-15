import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataFreshnessBadge,
  DataQualityBanner,
  EmptyState,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatTimestamp } from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function TrafficOverviewPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("1h");

  const query = useQuery({
    queryKey: ["traffic-overview", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getTrafficOverview(range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    const msg =
      query.error instanceof Error ? query.error.message : "Failed to load traffic overview.";
    return (
      <div>
        <PageHeader title="Traffic Overview" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const data = query.data?.data;
  const meta = query.data?.meta;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Traffic Overview"
        description="Site-wide WAN summary metrics, per-AP uplink traffic, and DPI/client availability status."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setRange(r)}
                  className={`rounded px-2 py-1 text-xs font-medium ${
                    range === r
                      ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                      : "text-[#667085] dark:text-slate-400"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>

            {meta ? (
              <DataFreshnessBadge
                source={meta.source}
                observedAt={meta.observed_at}
                useUtc={useUtc}
              />
            ) : null}
          </div>
        }
      />

      {data && !data.availability.dpi_usage ? (
        <DataQualityBanner
          state="not_collected"
          detail="Application DPI and per-client byte counters are not available through the Official Integration API. Gateway & AP uplink throughput is collected below."
        />
      ) : null}

      {query.isLoading || !data ? (
        <div className="h-36 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="WAN Download (Avg / Peak)"
              value={formatBitsPerSec(data.summary.avg_rx_bps)}
              subtitle={`Peak: ${formatBitsPerSec(data.summary.max_rx_bps)}`}
              quality={data.availability.wan_uplink ? "ok" : "not_collected"}
              observedAt={meta?.observed_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="WAN Upload (Avg / Peak)"
              value={formatBitsPerSec(data.summary.avg_tx_bps)}
              subtitle={`Peak: ${formatBitsPerSec(data.summary.max_tx_bps)}`}
              quality={data.availability.wan_uplink ? "ok" : "not_collected"}
              observedAt={meta?.observed_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="Configured WAN Circuits"
              value={String(data.wan_interfaces.length)}
              subtitle={
                data.wan_interfaces.map((w) => w.name).join(" · ") || "No WAN circuits synced"
              }
              quality={data.wan_interfaces.length > 0 ? "ok" : "not_collected"}
              observedAt={meta?.observed_at}
              useUtc={useUtc}
            />
            <MetricCard
              title="Application DPI Usage"
              value={data.availability.dpi_usage ? `${data.applications.length} apps` : "Not collected"}
              subtitle={
                data.availability.dpi_usage
                  ? "Collected from UniFi"
                  : "Not available through current API"
              }
              quality={data.availability.dpi_usage ? "ok" : "not_collected"}
              observedAt={meta?.observed_at}
              useUtc={useUtc}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold">Gateway & Access Point Uplink Traffic</h2>
                <p className="text-xs text-[#667085] dark:text-slate-400">
                  Real per-device uplink throughput collected from Integration API `/devices/{"{id}"}/statistics/latest`
                </p>
              </div>
              <Link to="/traffic/top-talkers" className="text-xs font-medium text-[#155EEF] hover:underline">
                View Top Talkers →
              </Link>
            </div>
            {data.ap_uplinks.length === 0 ? (
              <EmptyState
                title="No device uplink samples yet"
                description="Device uplink metrics are recorded every 30 seconds."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Device</th>
                      <th className="py-2 pr-3">Role</th>
                      <th className="py-2 pr-3">State</th>
                      <th className="py-2 pr-3">Avg Download</th>
                      <th className="py-2 pr-3">Avg Upload</th>
                      <th className="py-2 pr-3">Peak RX</th>
                      <th className="py-2 pr-3">Samples</th>
                      <th className="py-2 pr-3">Last Sample</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.ap_uplinks.map((row) => (
                      <tr key={row.device_id}>
                        <td className="py-2 pr-3 font-medium">
                          {row.name} <span className="text-[#667085]">({row.model})</span>
                        </td>
                        <td className="py-2 pr-3 uppercase text-[#667085]">{row.role}</td>
                        <td className="py-2 pr-3">
                          <StatusBadge
                            status={
                              row.state === "online"
                                ? "online"
                                : row.state === "offline"
                                  ? "offline"
                                  : "degraded"
                            }
                          />
                        </td>
                        <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(row.avg_rx_bps)}</td>
                        <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(row.avg_tx_bps)}</td>
                        <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(row.peak_rx_bps)}</td>
                        <td className="py-2 pr-3 tabular-nums">{row.samples}</td>
                        <td className="py-2 pr-3 tabular-nums">
                          {row.last_sample_at ? formatTimestamp(row.last_sample_at, useUtc) : "Not collected"}
                        </td>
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
