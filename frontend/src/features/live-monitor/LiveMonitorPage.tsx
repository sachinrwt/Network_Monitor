import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Pause, Play, Wifi, WifiOff } from "lucide-react";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatBytes } from "@/lib/formatters";
import type { ThroughputPoint } from "@/types/network";

export function LiveMonitorPage() {
  const { siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const [paused, setPaused] = useState(false);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  const [vlanFilter, setVlanFilter] = useState<string>("all");
  const [direction, setDirection] = useState<"both" | "rx" | "tx">("both");
  const [liveSeries, setLiveSeries] = useState<ThroughputPoint[]>([]);

  useEffect(() => {
    setLiveSeries([]);
  }, [managedDeviceId]);

  const tsQuery = useQuery({
    queryKey: ["timeseries", managedDeviceId, "live", siteId],
    queryFn: () => apiClient.getTimeseries("live", siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: paused ? false : streamDisconnected ? 15_000 : 2_000,
  });

  const convQuery = useQuery({
    queryKey: ["conversations", managedDeviceId, siteId, "live"],
    queryFn: () => apiClient.getConversations(siteId, "live"),
    enabled: Boolean(managedDeviceId),
    refetchInterval: paused ? false : 4_000,
  });

  const vlansQuery = useQuery({
    queryKey: ["vlans", managedDeviceId, siteId],
    queryFn: () => apiClient.getVlans(siteId),
    enabled: Boolean(managedDeviceId),
  });

  useEffect(() => {
    if (!paused && tsQuery.data?.data) {
      // Bounded buffer of latest 40 points
      setLiveSeries(tsQuery.data.data.slice(-40));
    }
  }, [tsQuery.data, paused]);

  const displayedSeries = liveSeries.map((pt) => ({
    ...pt,
    rx_bps: direction === "tx" ? 0 : pt.rx_bps,
    tx_bps: direction === "rx" ? 0 : pt.tx_bps,
  }));

  const conversations = (convQuery.data?.data ?? []).filter(
    (c) => vlanFilter === "all" || String(c.vlan_id) === vlanFilter
  );

  const latest = liveSeries[liveSeries.length - 1];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Live Monitor"
        description="Real-time operational throughput, active conversations, and sensor stream state."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              status={paused ? "stale" : streamDisconnected ? "offline" : "healthy"}
              label={
                paused
                  ? "Stream Paused"
                  : streamDisconnected
                    ? "Stream Disconnected (15s fallback)"
                    : "Live Stream (2s)"
              }
            />
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
              {paused ? "Resume live updates" : "Pause live updates"}
            </button>
            <button
              type="button"
              onClick={() => setStreamDisconnected((d) => !d)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#667085] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
            >
              {streamDisconnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {streamDisconnected ? "Reconnect stream" : "Test disconnect"}
            </button>
          </div>
        }
      />

      {streamDisconnected ? (
        <DataQualityBanner
          state="stale"
          detail="Live WebSocket stream disconnected. Falling back to 15-second REST polling."
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#D0D5DD] bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
        <label className="flex items-center gap-1.5">
          <span className="font-medium text-[#667085]">VLAN:</span>
          <select
            value={vlanFilter}
            onChange={(e) => setVlanFilter(e.target.value)}
            className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="all">All VLANs</option>
            {(vlansQuery.data?.data ?? []).map((v) => (
              <option key={v.id} value={String(v.vlan_id)}>
                VLAN {v.vlan_id} ({v.name})
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <span className="font-medium text-[#667085]">Direction:</span>
          <select
            value={direction}
            onChange={(e) => setDirection(e.target.value as "both" | "rx" | "tx")}
            className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="both">Both (RX + TX)</option>
            <option value="rx">Inbound (RX) only</option>
            <option value="tx">Outbound (TX) only</option>
          </select>
        </label>

        {latest ? (
          <div className="ml-auto flex items-center gap-4 tabular-nums">
            <span>
              Current RX: <strong>{formatBitsPerSec(latest.rx_bps)}</strong>
            </span>
            <span>
              Current TX: <strong>{formatBitsPerSec(latest.tx_bps)}</strong>
            </span>
          </div>
        ) : null}
      </div>

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-2 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
          Live Interface Throughput (Bounded 40-Sample Buffer)
        </h2>
        <TimeSeriesChart data={displayedSeries} useUtc={useUtc} darkMode={darkMode} />
      </section>

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
          Active Conversations ({conversations.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Source</th>
                <th className="py-2 pr-3">Destination</th>
                <th className="py-2 pr-3">Protocol</th>
                <th className="py-2 pr-3">VLAN</th>
                <th className="py-2 pr-3">State</th>
                <th className="py-2 pr-3">Bytes (In / Out)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {conversations.map((c) => (
                <tr key={c.id}>
                  <td className="py-2 pr-3 font-mono tabular-nums">
                    {c.src_ip}:{c.src_port}
                  </td>
                  <td className="py-2 pr-3 font-mono tabular-nums">
                    {c.dst_ip}:{c.dst_port}
                  </td>
                  <td className="py-2 pr-3">
                    {c.transport} / {c.app_protocol}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">VLAN {c.vlan_id}</td>
                  <td className="py-2 pr-3">{c.tcp_state}</td>
                  <td className="py-2 pr-3 tabular-nums">
                    {formatBytes(c.bytes_in)} / {formatBytes(c.bytes_out)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
