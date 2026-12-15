import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DualMetricChart } from "@/components/charts/DualMetricChart";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import {
  DataFreshnessBadge,
  EmptyState,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatDuration, formatTimestamp } from "@/lib/formatters";
import { DEVICE_SECTION_TABS } from "@/lib/navigation";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function DeviceHistoryPage() {
  const { siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("1h");
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");

  useEffect(() => {
    setSelectedDeviceId("");
  }, [managedDeviceId]);

  const historyQuery = useQuery({
    queryKey: ["device-history", managedDeviceId, range, siteId, selectedDeviceId],
    queryFn: () => apiClient.getDeviceHistory(range, siteId, selectedDeviceId || undefined),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const activeDeviceId =
    selectedDeviceId || historyQuery.data?.data.devices[0]?.id || "";

  const statusQuery = useQuery({
    queryKey: ["device-status-history", managedDeviceId, range, siteId, activeDeviceId],
    queryFn: () =>
      apiClient.getDeviceStatusHistory(range, siteId, activeDeviceId || undefined),
    enabled: Boolean(managedDeviceId) && Boolean(activeDeviceId),
    refetchInterval: 30_000,
  });

  if (historyQuery.isError) {
    const msg =
      historyQuery.error instanceof Error
        ? historyQuery.error.message
        : "Failed to load device history.";
    return (
      <div>
        <PageHeader title="Device History" />
        <ErrorState message={msg} onRetry={() => historyQuery.refetch()} />
      </div>
    );
  }

  const devices = historyQuery.data?.data.devices ?? [];
  const activeDevice = devices.find((d) => d.id === activeDeviceId) ?? devices[0];
  const points = (historyQuery.data?.data.points ?? []).filter(
    (p) => !activeDeviceId || p.device_id === activeDeviceId
  );
  const latestPoint = points[points.length - 1];
  const transitions = statusQuery.data?.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Device History"
        description="Stored CPU %, memory %, uptime, and online/offline transitions per UniFi device."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Select device"
              value={activeDeviceId}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs font-medium dark:border-slate-700 dark:bg-slate-950"
            >
              {devices.length === 0 ? (
                <option value="">No stored devices</option>
              ) : (
                devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.model}) — {d.state}
                  </option>
                ))
              )}
            </select>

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

            {historyQuery.data?.meta ? (
              <DataFreshnessBadge
                source={historyQuery.data.meta.source}
                observedAt={latestPoint?.timestamp ?? historyQuery.data.meta.observed_at}
                useUtc={useUtc}
              />
            ) : null}
          </div>
        }
      />
      <PageTabs tabs={DEVICE_SECTION_TABS} ariaLabel="Device views" />

      {activeDevice ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            title="Device State"
            value={activeDevice.state.toUpperCase()}
            subtitle={`${activeDevice.model} · ${activeDevice.ip ?? "Not collected"}`}
            badge={<StatusBadge status={activeDevice.state} />}
            observedAt={latestPoint?.timestamp ?? activeDevice.last_seen}
            useUtc={useUtc}
          />
          <MetricCard
            title="Latest CPU %"
            value={
              latestPoint?.cpu_percent !== null && latestPoint?.cpu_percent !== undefined
                ? `${latestPoint.cpu_percent}%`
                : "Not collected"
            }
            quality={
              latestPoint?.cpu_percent !== null && latestPoint?.cpu_percent !== undefined
                ? "ok"
                : "not_collected"
            }
            source="device_metrics"
            observedAt={latestPoint?.timestamp}
            useUtc={useUtc}
          />
          <MetricCard
            title="Latest Memory %"
            value={
              latestPoint?.memory_percent !== null && latestPoint?.memory_percent !== undefined
                ? `${latestPoint.memory_percent}%`
                : "Not collected"
            }
            quality={
              latestPoint?.memory_percent !== null && latestPoint?.memory_percent !== undefined
                ? "ok"
                : "not_collected"
            }
            source="device_metrics"
            observedAt={latestPoint?.timestamp}
            useUtc={useUtc}
          />
          <MetricCard
            title="Latest Uptime"
            value={formatDuration(latestPoint?.uptime_seconds)}
            quality={
              latestPoint?.uptime_seconds !== null && latestPoint?.uptime_seconds !== undefined
                ? "ok"
                : "not_collected"
            }
            source="device_metrics"
            observedAt={latestPoint?.timestamp}
            useUtc={useUtc}
          />
        </div>
      ) : null}

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-1 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
          CPU & Memory Utilization Trend
        </h2>
        <p className="mb-3 text-xs text-[#667085] dark:text-slate-400">
          Metrics for offline devices are not collected (gaps remain blank rather than zero).
        </p>
        {points.length === 0 ? (
          <EmptyState
            title="Not collected for this device in the selected window"
            description="Offline devices do not emit statistics/latest payloads, or no samples have been stored yet."
          />
        ) : (
          <DualMetricChart
            timestamps={points.map((p) => p.timestamp)}
            series={[
              { name: "CPU %", color: "#155EEF", data: points.map((p) => p.cpu_percent) },
              { name: "Memory %", color: "#F79009", data: points.map((p) => p.memory_percent) },
            ]}
            unitSuffix="%"
            yMax={100}
            useUtc={useUtc}
            darkMode={darkMode}
          />
        )}
      </section>

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
          Online / Offline Status Transitions
        </h2>
        {transitions.length === 0 ? (
          <p className="text-xs text-[#667085] dark:text-slate-400">
            No status transitions recorded in this window.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Device</th>
                  <th className="py-2 pr-3">Previous Status</th>
                  <th className="py-2 pr-3">New Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {transitions.map((t, idx) => (
                  <tr key={`${t.device_id}-${t.time}-${idx}`}>
                    <td className="py-2 pr-3 tabular-nums">{formatTimestamp(t.time, useUtc)}</td>
                    <td className="py-2 pr-3 font-medium">
                      {t.device_name} ({t.model})
                    </td>
                    <td className="py-2 pr-3">
                      {t.previous_status ? t.previous_status : "First observation"}
                    </td>
                    <td className="py-2 pr-3">
                      <StatusBadge
                        status={
                          t.status === "online"
                            ? "online"
                            : t.status === "offline"
                              ? "offline"
                              : "degraded"
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
