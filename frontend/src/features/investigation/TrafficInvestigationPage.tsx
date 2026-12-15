import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Clock, ExternalLink, FileSearch } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatBytes, formatTimestamp } from "@/lib/formatters";

export function TrafficInvestigationPage() {
  const { siteId: globalSiteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [searchParams] = useSearchParams();

  const siteId = searchParams.get("siteId") || globalSiteId;
  const gatewayDeviceId = searchParams.get("gatewayDeviceId") || undefined;
  const timestamp = searchParams.get("timestamp") || new Date().toISOString();
  const from = searchParams.get("from") || undefined;
  const to = searchParams.get("to") || undefined;
  const interval = searchParams.get("interval") || "30s";

  const query = useQuery({
    queryKey: ["traffic-investigation", managedDeviceId, siteId, gatewayDeviceId, timestamp, from, to, interval],
    queryFn: () =>
      apiClient.getTrafficInvestigation({
        siteId,
        gatewayDeviceId,
        timestamp,
        from,
        to,
        interval,
      }),
    enabled: Boolean(managedDeviceId),
  });

  if (query.isError) {
    return (
      <div className="space-y-4">
        <PageHeader title="Time-Bucket Traffic Investigation" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load traffic investigation."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const inv = query.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Time-Bucket Traffic Investigation"
        description="Correlate WAN Bandwidth Utilization points against stored UniFi v2 traffic flows and overlapping packet captures."
        actions={
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Overview
          </Link>
        }
      />

      {inv?.resolution_disclosure ? (
        <DataQualityBanner state="partial" detail={inv.resolution_disclosure} />
      ) : null}

      {/* Selected Time Bucket Header Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[#667085]">
            <Clock className="h-3.5 w-3.5" /> Selected Time Bucket
          </div>
          <div className="mt-1 font-mono text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            {inv ? formatTimestamp(inv.selected_timestamp, useUtc) : "Loading..."}
          </div>
          {inv ? (
            <div className="mt-1 font-mono text-[11px] text-[#667085]">
              Window: {formatTimestamp(inv.bucket_start, useUtc)} → {formatTimestamp(inv.bucket_end, useUtc)} ({inv.interval_sec}s · {useUtc ? "UTC" : "Local"})
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">WAN Throughput in Bucket</div>
          <div className="mt-1 text-base font-bold tabular-nums text-[#172B4D] dark:text-slate-100">
            {inv?.wan_metrics.has_samples
              ? `${formatBitsPerSec((inv.wan_metrics.rx_bps ?? 0) * 8)} ↓ / ${formatBitsPerSec((inv.wan_metrics.tx_bps ?? 0) * 8)} ↑`
              : "Not collected"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {inv ? `${inv.wan_metrics.sample_count} WAN metric sample(s)` : "—"}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Flow Records Matched</div>
          <div className="mt-1 text-base font-bold tabular-nums text-[#172B4D] dark:text-slate-100">
            {inv ? inv.flows_summary.total_flows.toLocaleString() : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {inv?.flows_summary.available
              ? `Observed flow volume: ${formatBytes(inv.flows_summary.total_observed_bytes)}`
              : "No matching flow records collected in this window"}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Packet Capture Overlap</div>
          <div className="mt-1.5">
            {inv?.packet_captures.available ? (
              <StatusBadge
                status="healthy"
                label={`${inv.packet_captures.sessions.length} Matching Capture(s)`}
              />
            ) : (
              <StatusBadge status="not_configured" label="No Capture Active" />
            )}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {inv?.packet_captures.available
              ? "Click a session below to inspect PCAP frames"
              : "No authorized PCAP session overlapped this window."}
          </div>
        </div>
      </div>

      {/* Top Applications & Top Clients in Bucket */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Top Applications in Bucket
            </h2>
            <Link to="/traffic/applications" className="text-xs font-medium text-[#155EEF] hover:underline">
              All Applications
            </Link>
          </div>
          {!inv || inv.top_applications.length === 0 ? (
            <p className="py-4 text-xs text-[#667085]">
              Not collected: No traffic flow records matched this time bucket.
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-2">#</th>
                  <th className="py-1.5 pr-2">Application</th>
                  <th className="py-1.5 pr-2">Category</th>
                  <th className="py-1.5 pr-2 text-right">RX / TX</th>
                  <th className="py-1.5 text-right">Total (%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {inv.top_applications.map((app) => (
                  <tr key={app.app_name}>
                    <td className="py-2 pr-2 tabular-nums text-[#667085]">{app.rank}</td>
                    <td className="py-2 pr-2 font-medium">{app.app_name}</td>
                    <td className="py-2 pr-2 text-[#667085]">{app.category_name}</td>
                    <td className="py-2 pr-2 text-right font-mono text-[11px] tabular-nums">
                      {formatBytes(app.rx_bytes)} / {formatBytes(app.tx_bytes)}
                    </td>
                    <td className="py-2 text-right font-semibold tabular-nums">
                      {formatBytes(app.total_bytes)} ({app.share_pct}%)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
              Top Clients in Bucket
            </h2>
            <Link to="/traffic/top-talkers" className="text-xs font-medium text-[#155EEF] hover:underline">
              All Clients
            </Link>
          </div>
          {!inv || inv.top_clients.length === 0 ? (
            <p className="py-4 text-xs text-[#667085]">
              Not collected: No client traffic flows matched this time bucket.
            </p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-2">#</th>
                  <th className="py-1.5 pr-2">Client</th>
                  <th className="py-1.5 pr-2">AP / VLAN</th>
                  <th className="py-1.5 pr-2 text-right">RX / TX</th>
                  <th className="py-1.5 text-right">Total (%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {inv.top_clients.map((c) => (
                  <tr key={c.client_id}>
                    <td className="py-2 pr-2 tabular-nums text-[#667085]">{c.rank}</td>
                    <td className="py-2 pr-2">
                      <Link
                        to={`/traffic/clients/${encodeURIComponent(c.client_id)}`}
                        className="font-medium text-[#155EEF] hover:underline"
                      >
                        {c.hostname}
                      </Link>
                      <div className="font-mono text-[10px] text-[#667085]">{c.ip ?? "—"}</div>
                    </td>
                    <td className="py-2 pr-2 text-[#667085]">
                      {c.associated_device ?? "—"}
                      {c.vlan_id !== null ? ` · VLAN ${c.vlan_id}` : ""}
                    </td>
                    <td className="py-2 pr-2 text-right font-mono text-[11px] tabular-nums">
                      {formatBytes(c.rx_bytes)} / {formatBytes(c.tx_bytes)}
                    </td>
                    <td className="py-2 text-right font-semibold tabular-nums">
                      {formatBytes(c.total_bytes)} ({c.share_pct}%)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {/* Matching Packet Captures */}
      {inv?.packet_captures.available ? (
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            <FileSearch className="h-4 w-4 text-[#155EEF]" /> Overlapping Packet Capture Sessions
          </h2>
          <div className="grid gap-2 md:grid-cols-2">
            {inv.packet_captures.sessions.map((cap) => (
              <Link
                key={cap.session_id}
                to={`/live/packets?sessionId=${encodeURIComponent(cap.session_id)}`}
                className="flex items-center justify-between rounded-md border border-slate-200 p-3 text-xs hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
              >
                <div>
                  <div className="font-mono font-semibold text-[#155EEF]">{cap.session_id}</div>
                  <div className="text-[11px] text-[#667085]">
                    {cap.source_id} ({cap.interface_name ?? "—"}) · {cap.packets_captured ?? "Not collected"} pkts
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 font-medium text-[#155EEF]">
                  Inspect <ExternalLink className="h-3.5 w-3.5" />
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* Related Flows Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            Related Traffic Flows in Time Bucket
          </h2>
          <Link to="/traffic/flows" className="text-xs font-medium text-[#155EEF] hover:underline">
            Explore All Flows
          </Link>
        </div>
        {!inv || inv.related_flows.length === 0 ? (
          <p className="py-4 text-xs text-[#667085]">
            No stored traffic flows matched this exact bucket window.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Observed</th>
                  <th className="py-1.5 pr-3">Client</th>
                  <th className="py-1.5 pr-3">Destination</th>
                  <th className="py-1.5 pr-3">Proto / Port</th>
                  <th className="py-1.5 pr-3">Application</th>
                  <th className="py-1.5 pr-3">WAN</th>
                  <th className="py-1.5 text-right">RX / TX</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {inv.related_flows.map((f) => (
                  <tr key={f.flow_id}>
                    <td className="py-2 pr-3 font-mono text-[11px] text-[#667085]">
                      {formatTimestamp(f.observed_at_utc, useUtc)}
                    </td>
                    <td className="py-2 pr-3">
                      <span className="font-medium">{f.client_name || f.client_ip || "—"}</span>
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      {f.dst_domain || f.dst_ip || "—"}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      {f.protocol ?? "—"}:{f.dst_port ?? "—"}
                    </td>
                    <td className="py-2 pr-3">{f.app_name || "Unknown"}</td>
                    <td className="py-2 pr-3">{f.wan_network ?? "—"}</td>
                    <td className="py-2 text-right font-mono text-[11px] tabular-nums">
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
