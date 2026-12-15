import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataQualityBanner,
  EmptyState,
  ErrorState,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBitsPerSec, formatBytes } from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];

export function TopTalkersPage() {
  const { siteId, managedDeviceId } = useGlobalFilters();
  const [range, setRange] = useState<HistoryRange>("1h");
  const [direction, setDirection] = useState<"both" | "rx" | "tx">("both");

  const query = useQuery({
    queryKey: ["top-talkers", managedDeviceId, range, siteId, direction],
    queryFn: () => apiClient.getTopTalkers(range, siteId, direction),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    const msg = query.error instanceof Error ? query.error.message : "Failed to load top talkers.";
    return (
      <div>
        <PageHeader title="Top Talkers" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const data = query.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Top Talkers"
        description="Clients ranked by delta upload, download, and total traffic over the selected window."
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
            <select
              aria-label="Rank direction"
              value={direction}
              onChange={(e) => setDirection(e.target.value as "both" | "rx" | "tx")}
              className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="both">Total Traffic</option>
              <option value="rx">Download (RX)</option>
              <option value="tx">Upload (TX)</option>
            </select>
          </div>
        }
      />

      {data && !data.client_traffic_available ? (
        <DataQualityBanner
          state="not_collected"
          detail={data.reason ?? "Not available through current Official Integration API."}
        />
      ) : null}

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">Client Top Talkers</h2>
        {!data || data.clients.length === 0 ? (
          <EmptyState
            title="Per-client traffic ranking: Not collected"
            description="Official Integration API v1 does not expose per-client rxBytes/txBytes counters. No synthetic client rankings are fabricated."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Client</th>
                  <th className="py-2 pr-3">IP</th>
                  <th className="py-2 pr-3">Download</th>
                  <th className="py-2 pr-3">Upload</th>
                  <th className="py-2 pr-3">Total</th>
                  <th className="py-2 pr-3">Counter Resets</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.clients.map((c) => (
                  <tr key={c.client_id}>
                    <td className="py-2 pr-3 font-medium">
                      <Link
                        to={`/traffic/clients/${encodeURIComponent(c.client_id)}`}
                        className="text-[#155EEF] hover:underline"
                      >
                        {c.hostname}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 font-mono">{c.ip ?? "Not collected"}</td>
                    <td className="py-2 pr-3 tabular-nums">{formatBytes(c.rx_bytes)}</td>
                    <td className="py-2 pr-3 tabular-nums">{formatBytes(c.tx_bytes)}</td>
                    <td className="py-2 pr-3 font-semibold tabular-nums">{formatBytes(c.total_bytes)}</td>
                    <td className="py-2 pr-3 tabular-nums">{c.counter_resets}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {data && data.ap_uplinks.length > 0 ? (
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-1 text-sm font-semibold">
            Busiest Access Points & Gateways (Supported Uplink Metric)
          </h2>
          <p className="mb-3 text-xs text-[#667085]">
            Ranked by average observed uplink rate from `device_uplink_metrics`.
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Device</th>
                  <th className="py-2 pr-3">Role</th>
                  <th className="py-2 pr-3">Avg RX</th>
                  <th className="py-2 pr-3">Avg TX</th>
                  <th className="py-2 pr-3">Peak RX</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.ap_uplinks.map((d) => (
                  <tr key={d.device_id}>
                    <td className="py-2 pr-3 font-medium">{d.name}</td>
                    <td className="py-2 pr-3 uppercase text-[#667085]">{d.role}</td>
                    <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(d.avg_rx_bps)}</td>
                    <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(d.avg_tx_bps)}</td>
                    <td className="py-2 pr-3 tabular-nums">{formatBitsPerSec(d.peak_rx_bps)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
