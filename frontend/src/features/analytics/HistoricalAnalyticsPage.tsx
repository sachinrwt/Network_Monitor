import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DualMetricChart } from "@/components/charts/DualMetricChart";
import { MetricCard } from "@/components/charts/MetricCard";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataFreshnessBadge,
  DataQualityBanner,
  EmptyState,
  ErrorState,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec } from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const HISTORY_RANGES: Array<{ value: HistoryRange; label: string }> = [
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
];

export function HistoricalAnalyticsPage() {
  const { siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("1h");
  const [gatewayId, setGatewayId] = useState<string>("");

  const devicesQuery = useQuery({
    queryKey: ["history-devices-list", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getDeviceHistory(range, siteId),
    enabled: Boolean(managedDeviceId),
  });

  const historyQuery = useQuery({
    queryKey: ["history-overview", managedDeviceId, range, siteId, gatewayId],
    queryFn: () => apiClient.getHistoryOverview(range, siteId, gatewayId || undefined),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (historyQuery.isError) {
    const msg =
      historyQuery.error instanceof Error
        ? historyQuery.error.message
        : "Failed to load historical analytics.";
    return (
      <div>
        <PageHeader title="Historical Analytics" />
        <ErrorState message={msg} onRetry={() => historyQuery.refetch()} />
      </div>
    );
  }

  const payload = historyQuery.data?.data;
  const meta = historyQuery.data?.meta;
  const gateways = (devicesQuery.data?.data.devices ?? []).filter((d) => d.role === "gateway");
  const wanSeries = (payload?.wan_series ?? []).map((p) => ({
    timestamp: p.timestamp,
    rx_bps: p.rx_bps ?? 0,
    tx_bps: p.tx_bps ?? 0,
  }));
  const clientSeries = payload?.client_series ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Historical Analytics"
        description="Persistent WAN RX/TX throughput and connected-client trends from stored Official Integration API samples."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950"
              role="group"
              aria-label="History time range"
            >
              {HISTORY_RANGES.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setRange(opt.value)}
                  className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                    range === opt.value
                      ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                      : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {gateways.length > 0 ? (
              <select
                aria-label="Gateway filter"
                value={gatewayId}
                onChange={(e) => setGatewayId(e.target.value)}
                className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Gateways</option>
                {gateways.map((gw) => (
                  <option key={gw.id} value={gw.id}>
                    {gw.name} ({gw.model})
                  </option>
                ))}
              </select>
            ) : null}

            {meta ? (
              <DataFreshnessBadge
                source={meta.source}
                observedAt={meta.observed_at}
                stale={meta.stale}
                useUtc={useUtc}
              />
            ) : null}
          </div>
        }
      />

      {meta?.stale ? (
        <DataQualityBanner
          state="stale"
          detail="Stored history exceeds expected freshness threshold. Check Collector Health."
        />
      ) : null}

      {historyQuery.isLoading || !payload ? (
        <div className="h-40 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="WAN Download (Avg / Peak)"
              value={formatBitsPerSec(payload.summary.wan.avg_rx_bps)}
              subtitle={`Peak: ${formatBitsPerSec(payload.summary.wan.max_rx_bps)} · Min: ${formatBitsPerSec(payload.summary.wan.min_rx_bps)}`}
              source="sqlite_history"
              observedAt={meta?.observed_at}
              quality={payload.summary.wan.samples > 0 ? "ok" : "no_data"}
              useUtc={useUtc}
            />
            <MetricCard
              title="WAN Upload (Avg / Peak)"
              value={formatBitsPerSec(payload.summary.wan.avg_tx_bps)}
              subtitle={`Peak: ${formatBitsPerSec(payload.summary.wan.max_tx_bps)} · Min: ${formatBitsPerSec(payload.summary.wan.min_tx_bps)}`}
              source="sqlite_history"
              observedAt={meta?.observed_at}
              quality={payload.summary.wan.samples > 0 ? "ok" : "no_data"}
              useUtc={useUtc}
            />
            <MetricCard
              title="Connected Clients (Avg)"
              value={
                payload.summary.clients.avg_clients !== null
                  ? String(payload.summary.clients.avg_clients)
                  : "No data"
              }
              subtitle={`Peak: ${payload.summary.clients.max_clients ?? "—"} · Min: ${payload.summary.clients.min_clients ?? "—"}`}
              source="sqlite_history"
              observedAt={meta?.observed_at}
              quality={payload.summary.clients.samples > 0 ? "ok" : "no_data"}
              useUtc={useUtc}
            />
            <MetricCard
              title="Stored Samples in Window"
              value={String(payload.summary.wan.samples)}
              subtitle={`Client snapshots: ${payload.summary.clients.samples} · Timezone: ${useUtc ? "UTC" : "Local"}`}
              source="sqlite_history"
              observedAt={meta?.observed_at}
              useUtc={useUtc}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                  WAN Download & Upload History
                </h2>
                <p className="text-xs text-[#667085] dark:text-slate-400">
                  Normalized from Integration API bits/s (÷ 8 to B/s, rendered in Mbps/Kbps) ·{" "}
                  {useUtc ? "UTC" : "Local time"}
                </p>
              </div>
            </div>
            {wanSeries.length === 0 ? (
              <EmptyState
                title="No WAN history samples in this window"
                description="The scheduled collector stores samples every 15 seconds. No zero-valued points are fabricated."
              />
            ) : (
              <TimeSeriesChart data={wanSeries} useUtc={useUtc} darkMode={darkMode} />
            )}
          </section>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-1 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Connected Clients Over Time
            </h2>
            <p className="mb-3 text-xs text-[#667085] dark:text-slate-400">
              Site-wide active client count snapshots (`client_snapshots`)
            </p>
            {clientSeries.length === 0 ? (
              <EmptyState
                title="No client snapshots in this window"
                description="Client snapshots are persisted every 30 seconds by the scheduled collector."
              />
            ) : (
              <DualMetricChart
                timestamps={clientSeries.map((c) => c.timestamp)}
                series={[
                  {
                    name: "Connected Clients",
                    color: "#155EEF",
                    data: clientSeries.map((c) => c.connected_clients),
                  },
                ]}
                useUtc={useUtc}
                darkMode={darkMode}
              />
            )}
          </section>
        </>
      )}
    </div>
  );
}
