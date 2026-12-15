import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileSearch, X } from "lucide-react";
import { Link } from "react-router-dom";
import { MetricCard } from "@/components/charts/MetricCard";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataFreshnessBadge,
  DataQualityBanner,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatBitsPerSec, formatBytes, formatTimestamp } from "@/lib/formatters";
import type { ThroughputPoint } from "@/types/network";

export function OverviewPage() {
  const { range, siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const { can } = useAuth();
  const [selectedPoint, setSelectedPoint] = useState<ThroughputPoint | null>(null);

  useEffect(() => {
    setSelectedPoint(null);
  }, [managedDeviceId]);

  const overviewQuery = useQuery({
    queryKey: ["overview", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getOverview(range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: range === "live" ? 5_000 : 30_000,
  });

  const tsQuery = useQuery({
    queryKey: ["timeseries", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getTimeseries(range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: range === "live" ? 2_000 : 30_000,
  });

  const topAppsQuery = useQuery({
    queryKey: ["dashboard-top-apps", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getDashboardTopApplications(range, siteId, "total_bytes", 5),
    enabled: Boolean(managedDeviceId),
    refetchInterval: range === "live" ? 15_000 : 30_000,
  });

  const topClientsQuery = useQuery({
    queryKey: ["dashboard-top-clients", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getDashboardTopClients(range, siteId, "total_bytes", 5),
    enabled: Boolean(managedDeviceId),
    refetchInterval: range === "live" ? 15_000 : 30_000,
  });

  const tsInterval = tsQuery.data?.meta.interval ?? "30s";
  const investigationQuery = useQuery({
    queryKey: ["overview-bucket-investigation", managedDeviceId, siteId, selectedPoint?.timestamp, tsInterval],
    queryFn: () =>
      apiClient.getTrafficInvestigation({
        siteId,
        timestamp: selectedPoint!.timestamp,
        interval: tsInterval,
      }),
    enabled: Boolean(selectedPoint),
  });

  if (overviewQuery.isError) {
    const errMsg =
      overviewQuery.error instanceof Error
        ? overviewQuery.error.message
        : "Failed to load overview metrics from backend.";
    return (
      <div>
        <PageHeader title="Network Overview" />
        <ErrorState message={errMsg} onRetry={() => overviewQuery.refetch()} />
      </div>
    );
  }

  const data = overviewQuery.data?.data;
  const meta = overviewQuery.data?.meta;
  const topApps = topAppsQuery.data?.data;
  const topClients = topClientsQuery.data?.data;
  const bucketInv = investigationQuery.data?.data;
  const canInspectClients = can("view_network");

  return (
    <div className="space-y-5">
      <PageHeader
        title="Network Overview"
        description="Unified health, WAN throughput investigation, Top Applications, Top Clients, and active alerts."
        actions={
          meta ? (
            <DataFreshnessBadge
              source={meta.source}
              observedAt={meta.observed_at}
              stale={meta.stale}
              useUtc={useUtc}
            />
          ) : null
        }
      />

      {data?.widget_quality.endpoints?.state === "stale" ? (
        <DataQualityBanner
          state="stale"
          detail="Some endpoint agents have not checked in within the 5-minute threshold."
        />
      ) : null}

      {overviewQuery.isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-32 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900"
            />
          ))}
        </div>
      ) : (
        <>
          {/* Row 1: Core KPI cards + Traffic Leader Summary cards (replacing removed unavailable widgets) */}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="WAN Throughput"
              value={`${formatBitsPerSec(data.wan_rx_bps)} ↓ / ${formatBitsPerSec(data.wan_tx_bps)} ↑`}
              subtitle={`Peak: ${formatBitsPerSec(data.wan_peak_rx_bps)} ↓ · ${formatBitsPerSec(data.wan_peak_tx_bps)} ↑`}
              source="unifi_poller"
              observedAt={data.widget_quality.wan?.observed_at}
              quality={data.widget_quality.wan?.state ?? "ok"}
              useUtc={useUtc}
            />

            <MetricCard
              title="Connected Clients"
              value={data.connected_clients !== null ? String(data.connected_clients) : "No data"}
              subtitle={
                data.clients_joined !== null && data.clients_left !== null
                  ? `+${data.clients_joined} joined · -${data.clients_left} left`
                  : undefined
              }
              source="unifi_poller"
              observedAt={data.widget_quality.wan?.observed_at}
              quality={data.connected_clients !== null ? "ok" : "no_data"}
              useUtc={useUtc}
            />

            <MetricCard
              title="Top Application"
              value={
                topApps?.available && topApps.items[0]
                  ? topApps.items[0].app_name
                  : "Not collected"
              }
              subtitle={
                topApps?.available && topApps.items[0]
                  ? `${formatBytes(topApps.items[0].total_bytes)} (${topApps.items[0].share_pct}%) · ${topApps.total_flows.toLocaleString()} flows`
                  : topApps?.reason ?? "No traffic flows in window"
              }
              source="unifi_v2_flows"
              observedAt={topAppsQuery.data?.meta.observed_at}
              quality={topApps?.available ? "ok" : "not_collected"}
              useUtc={useUtc}
              actionTo={
                topApps?.available && topApps.items[0]
                  ? `/traffic/applications?app=${encodeURIComponent(topApps.items[0].app_name)}`
                  : undefined
              }
              actionLabel="Inspect Top Application"
            />

            <MetricCard
              title="Top Client"
              value={
                topClients?.available && topClients.items[0]
                  ? topClients.items[0].hostname
                  : "Not collected"
              }
              subtitle={
                topClients?.available && topClients.items[0]
                  ? `${formatBytes(topClients.items[0].total_bytes)} (${topClients.items[0].share_pct}%)${topClients.items[0].associated_device ? ` · ${topClients.items[0].associated_device}` : ""}`
                  : topClients?.reason ?? "No client flow usage in window"
              }
              source="unifi_v2_flows"
              observedAt={topClientsQuery.data?.meta.observed_at}
              quality={topClients?.available ? "ok" : "not_collected"}
              useUtc={useUtc}
              actionTo={
                topClients?.available && topClients.items[0] && (topClients.items[0].client_id || topClients.items[0].mac)
                  ? `/traffic/clients/${encodeURIComponent(topClients.items[0].client_id || topClients.items[0].mac || "")}`
                  : undefined
              }
              actionLabel="Inspect Top Client"
            />
          </div>

          {/* Row 2: Interactive WAN Bandwidth Utilization + Alerts & Endpoint Summary */}
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-2">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                    WAN Bandwidth Utilization
                  </h2>
                  <p className="text-xs text-[#667085] dark:text-slate-400">
                    Source: SQLite history (`wan_metrics`) · Window: {range} · Select any point to investigate
                  </p>
                </div>
                {tsQuery.data?.meta ? (
                  <DataFreshnessBadge
                    observedAt={tsQuery.data.meta.observed_at}
                    useUtc={useUtc}
                  />
                ) : null}
              </div>
              {tsQuery.data?.data && tsQuery.data.data.length > 0 ? (
                <TimeSeriesChart
                  data={tsQuery.data.data}
                  useUtc={useUtc}
                  darkMode={darkMode}
                  selectedTimestamp={selectedPoint?.timestamp ?? null}
                  onSelectPoint={(pt) => setSelectedPoint(pt)}
                />
              ) : (
                <div className="flex h-[260px] items-center justify-center rounded border border-dashed border-[#D0D5DD] text-xs text-[#667085] dark:border-slate-700 dark:text-slate-400">
                  No stored WAN samples in this window yet — the scheduled collector polls every 15s.
                </div>
              )}

              {/* Contextual Selected Time-Bucket Investigation Drawer */}
              {selectedPoint ? (
                <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/40 p-3 text-xs dark:border-blue-900 dark:bg-blue-950/20">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[#172B4D] dark:text-slate-100">
                        Selected Bucket Investigation:{" "}
                      </span>
                      <span className="font-mono text-[#155EEF]">
                        {formatTimestamp(selectedPoint.timestamp, useUtc)}
                      </span>
                      {bucketInv ? (
                        <span className="ml-2 text-[11px] text-[#667085]">
                          ({formatTimestamp(bucketInv.bucket_start, useUtc)} →{" "}
                          {formatTimestamp(bucketInv.bucket_end, useUtc)})
                        </span>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <Link
                        to={`/investigation/traffic?siteId=${encodeURIComponent(siteId)}&timestamp=${encodeURIComponent(selectedPoint.timestamp)}&interval=${encodeURIComponent(tsInterval)}`}
                        className="inline-flex items-center gap-1 rounded bg-[#155EEF] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#124EC9]"
                      >
                        Open Full Investigation <ExternalLink className="h-3 w-3" />
                      </Link>
                      <button
                        type="button"
                        onClick={() => setSelectedPoint(null)}
                        aria-label="Close bucket investigation"
                        className="rounded border border-slate-200 bg-white p-1 text-[#667085] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {investigationQuery.isLoading ? (
                    <p className="text-[#667085]">Loading flows and top talkers for selected time bucket...</p>
                  ) : investigationQuery.isError ? (
                    <p className="text-red-600">Failed to query traffic for selected bucket.</p>
                  ) : bucketInv ? (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div className="rounded border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
                        <div className="mb-1.5 flex items-center justify-between font-semibold">
                          <span>Top Applications in Bucket</span>
                          {bucketInv.packet_captures.available ? (
                            <Link
                              to={`/live/packets?sessionId=${encodeURIComponent(bucketInv.packet_captures.sessions[0].session_id)}`}
                              className="inline-flex items-center gap-1 text-[11px] text-[#155EEF] hover:underline"
                            >
                              <FileSearch className="h-3 w-3" /> Matching PCAP
                            </Link>
                          ) : (
                            <span className="text-[10px] font-normal text-[#667085]">No overlapping PCAP</span>
                          )}
                        </div>
                        {bucketInv.top_applications.length === 0 ? (
                          <p className="text-[11px] text-[#667085]">
                            No flow records collected inside this bucket.
                          </p>
                        ) : (
                          <ul className="space-y-1">
                            {bucketInv.top_applications.slice(0, 4).map((app) => (
                              <li key={app.app_name} className="flex items-center justify-between text-[11px]">
                                <Link
                                  to={`/traffic/applications?app=${encodeURIComponent(app.app_name)}`}
                                  className="truncate font-medium text-[#155EEF] hover:underline"
                                >
                                  {app.app_name}
                                </Link>
                                <span className="font-mono tabular-nums">
                                  {formatBytes(app.total_bytes)} ({app.share_pct}%)
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="rounded border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
                        <div className="mb-1.5 font-semibold">Top Clients in Bucket</div>
                        {bucketInv.top_clients.length === 0 ? (
                          <p className="text-[11px] text-[#667085]">
                            No client flow records matched this bucket.
                          </p>
                        ) : (
                          <ul className="space-y-1">
                            {bucketInv.top_clients.slice(0, 4).map((c) => (
                              <li key={c.client_id} className="flex items-center justify-between text-[11px]">
                                <Link
                                  to={`/traffic/clients/${encodeURIComponent(c.client_id)}`}
                                  className="truncate font-medium text-[#155EEF] hover:underline"
                                >
                                  {c.hostname}
                                </Link>
                                <span className="font-mono tabular-nums">
                                  {formatBytes(c.total_bytes)} ({c.share_pct}%)
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>

            <div className="space-y-4">
              {/* Open Alerts Widget */}
              <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                    Open Alerts by Severity
                  </h2>
                  <Link to="/security/alerts" className="text-xs font-medium text-[#155EEF] hover:underline">
                    View all
                  </Link>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded border border-red-200 bg-red-50 p-2.5 dark:border-red-900 dark:bg-red-950/40">
                    <div className="text-[#667085] dark:text-red-300">Critical</div>
                    <div className="mt-0.5 text-xl font-bold text-red-700 tabular-nums dark:text-red-200">
                      {data.open_alerts.critical}
                    </div>
                  </div>
                  <div className="rounded border border-amber-200 bg-amber-50 p-2.5 dark:border-amber-900 dark:bg-amber-950/40">
                    <div className="text-[#667085] dark:text-amber-300">High</div>
                    <div className="mt-0.5 text-xl font-bold text-amber-700 tabular-nums dark:text-amber-200">
                      {data.open_alerts.high}
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <div className="text-[#667085] dark:text-slate-400">Medium</div>
                    <div className="mt-0.5 text-xl font-bold tabular-nums">{data.open_alerts.medium}</div>
                  </div>
                  <div className="rounded border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950">
                    <div className="text-[#667085] dark:text-slate-400">Low</div>
                    <div className="mt-0.5 text-xl font-bold tabular-nums">{data.open_alerts.low}</div>
                  </div>
                </div>
              </section>

              {/* Endpoint Health Widget */}
              <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                    Endpoint Health Summary
                  </h2>
                  <StatusBadge
                    status={
                      data.endpoint_summary.quality === "not_collected"
                        ? "not_configured"
                        : data.endpoint_summary.quality === "stale"
                          ? "stale"
                          : "healthy"
                    }
                  />
                </div>
                {data.endpoint_summary.quality === "not_collected" ? (
                  <p className="py-3 text-xs text-[#667085] dark:text-slate-400">
                    Endpoint telemetry is not collected for this site.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950">
                      <span>Online</span>
                      <span className="font-semibold text-emerald-600 tabular-nums">
                        {data.endpoint_summary.online}
                      </span>
                    </div>
                    <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950">
                      <span>Stale</span>
                      <span className="font-semibold text-amber-600 tabular-nums">
                        {data.endpoint_summary.stale}
                      </span>
                    </div>
                    <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950">
                      <span>Unhealthy</span>
                      <span className="font-semibold text-red-600 tabular-nums">
                        {data.endpoint_summary.unhealthy}
                      </span>
                    </div>
                    <div className="flex justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950">
                      <span>Agent Missing</span>
                      <span className="font-semibold text-[#667085] tabular-nums">
                        {data.endpoint_summary.agent_missing}
                      </span>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>

          {/* Row 3: Top Applications, Top Clients, and Collector & Data-Source Status */}
          <div className="grid gap-4 lg:grid-cols-3">
            <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                  Top Applications
                </h2>
                <Link to="/overview/top-usage" className="text-xs font-medium text-[#155EEF] hover:underline">
                  View all
                </Link>
              </div>
              <p className="mb-3 text-[11px] text-[#667085] dark:text-slate-400">
                Source: UniFi v2 traffic flows · Window: {range} · Ranked by Total Bytes
              </p>
              <div className="space-y-2.5 text-xs">
                {topAppsQuery.isLoading ? (
                  <p className="py-4 text-[#667085]">Loading top applications...</p>
                ) : !topApps?.available || topApps.items.length === 0 ? (
                  <p className="py-4 text-xs text-[#667085] dark:text-slate-400">
                    Not collected: {topApps?.reason ?? "No traffic flow records available."}
                  </p>
                ) : (
                  topApps.items.map((app) => (
                    <Link
                      key={app.app_name}
                      to={`/traffic/applications?app=${encodeURIComponent(app.app_name)}`}
                      aria-label={`Inspect application ${app.app_name}`}
                      className="block space-y-1 rounded-md p-1.5 -mx-1.5 transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-medium text-[#155EEF]">
                            #{app.rank} {app.app_name}
                          </span>
                          <span className="ml-1.5 text-[10px] text-[#667085] dark:text-slate-400">
                            {app.category_name}
                          </span>
                        </div>
                        <div className="text-right tabular-nums">
                          <span className="font-semibold text-[#172B4D] dark:text-slate-100">
                            {formatBytes(app.total_bytes)} ({app.share_pct}%)
                          </span>
                          <div className="text-[10px] text-[#667085] dark:text-slate-400">
                            {formatBytes(app.rx_bytes)} ↓ · {formatBytes(app.tx_bytes)} ↑
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                        <div
                          className="h-full rounded-full bg-[#155EEF]"
                          style={{ width: `${Math.min(100, app.share_pct)}%` }}
                        />
                      </div>
                    </Link>
                  ))
                )}
              </div>
            </section>

            <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-1 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                  Top Clients
                </h2>
                <Link to="/overview/top-usage" className="text-xs font-medium text-[#155EEF] hover:underline">
                  View all
                </Link>
              </div>
              <p className="mb-3 text-[11px] text-[#667085] dark:text-slate-400">
                Source: Flows + Phase 5 associations · Window: {range} · Ranked by Total Bytes
              </p>
              <div className="space-y-2 text-xs">
                {topClientsQuery.isLoading ? (
                  <p className="py-4 text-[#667085]">Loading top clients...</p>
                ) : !topClients?.available || topClients.items.length === 0 ? (
                  <p className="py-4 text-xs text-[#667085] dark:text-slate-400">
                    Not collected: {topClients?.reason ?? "No client flow telemetry collected."}
                  </p>
                ) : (
                  topClients.items.map((c) => {
                    const stableId = c.client_id || c.mac;
                    const displayLabel = c.hostname || c.ip || c.mac || stableId;
                    const rowInner = (
                      <>
                        <div className="min-w-0">
                          <span className="block truncate font-medium text-[#155EEF]">
                            #{c.rank} {displayLabel}
                          </span>
                          <div className="font-mono text-[10px] text-[#667085] dark:text-slate-400">
                            {c.ip ?? "No IP"}
                            {canInspectClients && c.mac ? ` · ${c.mac}` : ""}
                            {c.associated_device ? ` · ${c.associated_device}` : ""}
                            {c.vlan_id !== null ? ` · VLAN ${c.vlan_id}` : ""}
                          </div>
                        </div>
                        <div className="text-right tabular-nums">
                          <div className="font-semibold text-[#172B4D] dark:text-slate-100">
                            {formatBytes(c.total_bytes)} ({c.share_pct}%)
                          </div>
                          <div className="text-[10px] text-[#667085] dark:text-slate-400">
                            {formatBytes(c.rx_bytes)} ↓ · {formatBytes(c.tx_bytes)} ↑
                          </div>
                        </div>
                      </>
                    );
                    if (!stableId) {
                      return (
                        <div
                          key={displayLabel}
                          className="flex items-center justify-between border-b border-slate-100 pb-1.5 last:border-0 dark:border-slate-800"
                        >
                          {rowInner}
                        </div>
                      );
                    }
                    return (
                      <Link
                        key={stableId}
                        to={`/traffic/clients/${encodeURIComponent(stableId)}`}
                        aria-label={`Inspect client traffic for ${displayLabel}`}
                        className="-mx-1.5 flex items-center justify-between rounded-md border-b border-slate-100 p-1.5 last:border-0 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/60"
                      >
                        {rowInner}
                      </Link>
                    );
                  })
                )}
              </div>
            </section>

            <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h2 className="mb-3 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                Collector & Data-Source Status
              </h2>
              <div className="space-y-2.5 text-xs">
                {data.sources.map((src) => (
                  <div
                    key={src.id}
                    className="rounded-md border border-slate-100 p-2.5 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#172B4D] dark:text-slate-100">{src.name}</span>
                      <StatusBadge status={src.status} />
                    </div>
                    <p className="mt-1 text-[11px] text-[#667085] dark:text-slate-400">{src.detail}</p>
                    <p className="mt-0.5 text-[11px] text-[#667085] tabular-nums dark:text-slate-500">
                      Last observed: {src.last_observed_at ? formatTimestamp(src.last_observed_at, useUtc) : "Never"}
                    </p>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </>
      )}
    </div>
  );
}
