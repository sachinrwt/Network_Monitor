import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/AppShell";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes } from "@/lib/formatters";

export function ProtocolsPage() {
  const { range, siteId, managedDeviceId } = useGlobalFilters();

  const query = useQuery({
    queryKey: ["protocol-breakdown", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getProtocolBreakdown(range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Applications & Protocols" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load protocol breakdown."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Network Protocols & Service Ports"
        description="Transport protocol, service classification, and port distribution computed from stored UniFi v2 traffic flows."
      />

      {/* Transport Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {(data?.transports ?? []).map((t) => (
          <div key={t.protocol} className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm font-bold">{t.protocol}</span>
              <span className="text-xs font-semibold text-[#155EEF] tabular-nums">{t.share_pct}%</span>
            </div>
            <div className="mt-1 text-lg font-bold tabular-nums">{formatBytes(t.total_bytes)}</div>
            <div className="mt-0.5 text-[11px] text-[#667085]">{t.flow_count.toLocaleString()} flows</div>
          </div>
        ))}
      </div>

      {/* Detailed Service/Port Breakdown Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Protocol, Service & Destination Port Ranking</h2>
          <StatusBadge
            status={data?.available ? "healthy" : "not_configured"}
            label={data?.available ? `${data.total_flows.toLocaleString()} flows (${range})` : "Not collected"}
          />
        </div>
        {!data?.available ? (
          <p className="py-4 text-xs text-[#667085]">No flow protocol records collected in this window.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Transport</th>
                  <th className="py-1.5 pr-3">Service</th>
                  <th className="py-1.5 pr-3">Dst Port</th>
                  <th className="py-1.5 pr-3 text-right">Flows</th>
                  <th className="py-1.5 pr-3 text-right">Blocked</th>
                  <th className="py-1.5 pr-3 text-right">Clients</th>
                  <th className="py-1.5 pr-3 text-right">RX / TX</th>
                  <th className="py-1.5 text-right">Total (%)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.items.map((row, idx) => (
                  <tr key={`${row.protocol}-${row.service}-${row.dst_port ?? idx}`}>
                    <td className="py-2 pr-3 font-mono font-semibold">{row.protocol}</td>
                    <td className="py-2 pr-3">{row.service}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{row.dst_port ?? "—"}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.flow_count.toLocaleString()}</td>
                    <td className="py-2 pr-3 text-right tabular-nums text-red-600">{row.blocked_count}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.client_count}</td>
                    <td className="py-2 pr-3 text-right font-mono text-[11px] tabular-nums">
                      {formatBytes(row.rx_bytes)} / {formatBytes(row.tx_bytes)}
                    </td>
                    <td className="py-2 text-right font-semibold tabular-nums">
                      {formatBytes(row.total_bytes)} ({row.share_pct}%)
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
