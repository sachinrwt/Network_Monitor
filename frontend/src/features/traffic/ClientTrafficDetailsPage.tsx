import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { DualMetricChart } from "@/components/charts/DualMetricChart";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataQualityBanner,
  EmptyState,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatBytes, formatTimestamp } from "@/lib/formatters";
import { canViewTopUsageUsers } from "@/lib/permissions";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function ClientTrafficDetailsPage() {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const { siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const { user } = useAuth();
  const [range, setRange] = useState<HistoryRange>("1h");
  const [chartSource, setChartSource] = useState<"auto" | "counters" | "flows">("auto");

  const activeId = id || "first";

  const query = useQuery({
    queryKey: ["client-traffic-detail", managedDeviceId, activeId, range, siteId],
    queryFn: () => apiClient.getClientTrafficDetail(activeId, range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    const msg =
      query.error instanceof Error ? query.error.message : "Failed to load client traffic.";
    return (
      <div>
        <PageHeader title="Client Traffic Details" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const data = query.data?.data;
  const client = data?.client;
  const clientsList = data?.clients_list ?? [];
  const counterSeries = data?.series ?? [];
  const flowSeries = data?.flow_series ?? [];
  const applications = data?.applications ?? [];
  const recentFlows = data?.recent_flows ?? [];
  const summary = data?.summary;

  const hasCounterSeries =
    counterSeries.filter((s) => s.rx_delta_bytes !== null || s.tx_delta_bytes !== null).length > 0;
  const hasFlowSeries = flowSeries.length > 0;

  const effectiveSource =
    chartSource === "counters"
      ? "counters"
      : chartSource === "flows"
        ? "flows"
        : hasCounterSeries
          ? "counters"
          : "flows";

  const plottedSeries = effectiveSource === "counters" ? counterSeries : flowSeries;

  const rxTotalWindow = hasCounterSeries
    ? counterSeries.reduce((s, x) => s + (x.rx_delta_bytes ?? 0), 0)
    : flowSeries.reduce((s, x) => s + (x.rx_delta_bytes ?? 0), 0);
  const txTotalWindow = hasCounterSeries
    ? counterSeries.reduce((s, x) => s + (x.tx_delta_bytes ?? 0), 0)
    : flowSeries.reduce((s, x) => s + (x.tx_delta_bytes ?? 0), 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Client Traffic Details"
        description="Per-client cumulative counter delta history (v2/clients/active) and per-application flow usage (v2/traffic-flows)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {clientsList.length > 0 ? (
              <select
                aria-label="Select client"
                value={client?.mac || client?.id || activeId}
                onChange={(e) =>
                  navigate(`/traffic/clients/${encodeURIComponent(e.target.value)}`)
                }
                className="max-w-xs rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {clientsList.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.hostname} ({c.ip ?? "no IP"})
                  </option>
                ))}
              </select>
            ) : null}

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
            {client && canViewTopUsageUsers(user.role) ? (
              <Link
                to={`/clients/${encodeURIComponent(client.mac || client.id)}/websites`}
                className="inline-flex items-center rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
              >
                Website History
              </Link>
            ) : null}
          </div>
        }
      />

      {data && !data.available ? (
        <DataQualityBanner
          state="not_collected"
          detail={
            data.reason ??
            "Per-client byte counters and flow records are not collected yet for this window."
          }
        />
      ) : null}

      {!query.isLoading && !client ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-[#D0D5DD] bg-white p-4 text-xs dark:border-slate-800 dark:bg-slate-900">
          <div>
            <p className="font-semibold text-[#172B4D] dark:text-slate-100">
              Client not found or stale ({activeId})
            </p>
            <p className="mt-0.5 text-[#667085] dark:text-slate-400">
              No active client or flow history matched this client identifier in the {range} window.
            </p>
          </div>
          <Link
            to="/network/clients"
            className="rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
          >
            ← Back to Clients
          </Link>
        </div>
      ) : null}

      {client ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard
            title="Client"
            value={client.hostname}
            subtitle={[
              client.connection_type,
              client.associated_device,
              client.vlan_id !== null && client.vlan_id !== undefined ? `VLAN ${client.vlan_id}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          <MetricCard
            title="IP / MAC"
            value={client.ip ?? "Not collected"}
            subtitle={client.mac ?? "Not collected"}
          />
          <MetricCard
            title="RX Traffic (Window)"
            value={data?.available ? formatBytes(rxTotalWindow) : "Not collected"}
            subtitle={
              hasCounterSeries
                ? `Counter deltas (${summary?.counter_resets ?? 0} resets)`
                : hasFlowSeries
                  ? `From ${summary?.flow_count ?? 0} v2 flows`
                  : "Counter deltas require >= 2 snapshots"
            }
            quality={data?.available ? "ok" : "not_collected"}
          />
          <MetricCard
            title="TX Traffic (Window)"
            value={data?.available ? formatBytes(txTotalWindow) : "Not collected"}
            subtitle={
              hasCounterSeries
                ? `Counter samples: ${summary?.counter_samples ?? counterSeries.length}`
                : hasFlowSeries
                  ? `Applications matched: ${applications.length}`
                  : "Awaiting counter samples"
            }
            quality={data?.available ? "ok" : "not_collected"}
          />
        </div>
      ) : null}

      {/* Client Traffic Delta History Chart */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold">Client Traffic Delta History</h2>
            <p className="text-xs text-[#667085]">
              {effectiveSource === "counters"
                ? "Source: v2/clients/active cumulative counter deltas (with reset guard)"
                : "Source: v2/traffic-flows bucketed flow volume deltas"}
            </p>
          </div>
          {hasCounterSeries || hasFlowSeries ? (
            <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 text-xs dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                disabled={!hasCounterSeries}
                onClick={() => setChartSource("counters")}
                className={`rounded px-2 py-1 font-medium disabled:opacity-40 ${
                  effectiveSource === "counters"
                    ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800"
                    : "text-[#667085]"
                }`}
              >
                Counter Deltas
              </button>
              <button
                type="button"
                disabled={!hasFlowSeries}
                onClick={() => setChartSource("flows")}
                className={`rounded px-2 py-1 font-medium disabled:opacity-40 ${
                  effectiveSource === "flows"
                    ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800"
                    : "text-[#667085]"
                }`}
              >
                Flow Buckets
              </button>
            </div>
          ) : null}
        </div>

        {plottedSeries.length === 0 ? (
          <EmptyState
            title="Per-client traffic history: Not collected"
            description="No counter delta snapshots or traffic flows matched this client and time window yet."
          />
        ) : (
          <DualMetricChart
            timestamps={plottedSeries.map((s) => s.timestamp)}
            series={[
              {
                name: "Download Delta (B)",
                color: "#155EEF",
                data: plottedSeries.map((s) => s.rx_delta_bytes),
              },
              {
                name: "Upload Delta (B)",
                color: "#12B76A",
                data: plottedSeries.map((s) => s.tx_delta_bytes),
              },
            ]}
            unitSuffix=" B"
            useUtc={useUtc}
            darkMode={darkMode}
          />
        )}
      </section>

      {/* Per-Client Application Usage */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Per-Client Application Usage</h2>
            <p className="text-xs text-[#667085]">
              Derived from UniFi v2 traffic-flows grouped by DPI application identifier.
            </p>
          </div>
          <StatusBadge
            status={applications.length > 0 ? "healthy" : "not_configured"}
            label={applications.length > 0 ? `${applications.length} apps` : "Not collected"}
          />
        </div>
        {applications.length === 0 ? (
          <p className="py-4 text-xs text-[#667085]">
            No application usage records matched this client in the selected window.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Application</th>
                  <th className="py-1.5 pr-3 text-right">Download</th>
                  <th className="py-1.5 pr-3 text-right">Upload</th>
                  <th className="py-1.5 pr-3 text-right">Total</th>
                  <th className="py-1.5 pr-3 text-right">Flows</th>
                  <th className="py-1.5 text-right">Share %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {applications.map((app) => (
                  <tr key={`${app.category_id ?? 0}-${app.app_id ?? app.app_name}`}>
                    <td className="py-2 pr-3">
                      <div className="font-medium">
                        {app.app_name}
                        {app.category_name ? (
                          <span className="ml-1.5 text-[10px] font-normal text-[#667085]">
                            {app.category_name}
                          </span>
                        ) : null}
                      </div>
                      {app.sample_domains && app.sample_domains.length > 0 ? (
                        <div className="mt-0.5 font-mono text-[10px] text-[#667085]">
                          {app.sample_domains.slice(0, 3).join(", ")}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums">
                      {formatBytes(app.rx_bytes)}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono tabular-nums">
                      {formatBytes(app.tx_bytes)}
                    </td>
                    <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                      {formatBytes(app.total_bytes)}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">
                      {app.flow_count ?? "—"}
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums">
                      {app.share_pct !== undefined ? `${app.share_pct}%` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Recent Flows Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">
          Recent Client Flows ({recentFlows.length} shown)
        </h2>
        {recentFlows.length === 0 ? (
          <p className="py-4 text-xs text-[#667085]">
            No recent traffic flows recorded for this client in the selected window.
          </p>
        ) : (
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-2 py-1.5">Timestamp</th>
                  <th className="px-2 py-1.5">Destination</th>
                  <th className="px-2 py-1.5">Proto / Port</th>
                  <th className="px-2 py-1.5">Application</th>
                  <th className="px-2 py-1.5">Action</th>
                  <th className="px-2 py-1.5 text-right">RX / TX</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentFlows.map((f) => (
                  <tr key={f.flow_id}>
                    <td className="px-2 py-1.5 font-mono text-[11px] text-[#667085]">
                      {formatTimestamp(f.observed_at_utc, useUtc)}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[11px]">
                      {f.dst_domain || f.dst_ip || "—"}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[11px]">
                      {f.protocol ?? "—"}:{f.dst_port ?? "—"}
                    </td>
                    <td className="px-2 py-1.5">{f.app_name || "Unknown"}</td>
                    <td className="px-2 py-1.5">
                      <StatusBadge
                        status={f.action === "blocked" ? "offline" : "healthy"}
                        label={f.action ?? "allowed"}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono text-[11px] tabular-nums">
                      {f.rx_bytes !== null ? formatBytes(f.rx_bytes) : "Not collected"} /{" "}
                      {f.tx_bytes !== null ? formatBytes(f.tx_bytes) : "Not collected"}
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
