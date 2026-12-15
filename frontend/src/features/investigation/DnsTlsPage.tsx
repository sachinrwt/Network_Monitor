import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Lock, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes, formatTimestamp } from "@/lib/formatters";

export function DnsTlsPage() {
  const { range, siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");

  const query = useQuery({
    queryKey: ["dns-tls", managedDeviceId, range, siteId, appliedSearch],
    queryFn: () => apiClient.getDnsTlsMetadata(range, siteId, appliedSearch),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="DNS & TLS Metadata" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load DNS/TLS metadata."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="DNS & TLS Metadata Visibility"
        description="Observed destination domains from UniFi v2 traffic flows combined with decoded DNS/TLS SNI frames from captured PCAPs."
      />

      {/* Explicit Encrypted-Traffic Limits Disclosure */}
      <DataQualityBanner
        state="partial"
        detail={(data?.visibility_limits ?? []).join(" ") || "TLS 1.3 encrypts server certificates and application payloads."}
      />

      {/* Search bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setAppliedSearch(search);
        }}
        className="flex flex-wrap items-center gap-2 rounded-lg border border-[#D0D5DD] bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="relative min-w-[240px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#667085]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter domain, SNI, IP, or application..."
            className="w-full rounded border border-[#D0D5DD] py-1.5 pl-8 pr-3 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
          />
        </div>
        <button
          type="submit"
          className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
        >
          Filter Domains
        </button>
      </form>

      {/* Section 1: UniFi v2 Flow Domains */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Observed Domains & Encrypted Endpoints (UniFi v2 Flows)</h2>
            <p className="text-xs text-[#667085]">Ports 53 (DNS), 443 (HTTPS/TLS), 853 (DoT), and DPI-classified destination domains</p>
          </div>
          <StatusBadge
            status={(data?.flow_domains.length ?? 0) > 0 ? "healthy" : "not_configured"}
            label={(data?.flow_domains.length ?? 0) > 0 ? `${data?.flow_domains.length ?? 0} domains` : "Not collected"}
          />
        </div>
        {!data || data.flow_domains.length === 0 ? (
          <p className="py-4 text-xs text-[#667085]">No domain or DNS/TLS flow records found in this window.</p>
        ) : (
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-2 py-1.5">Domain / Host</th>
                  <th className="px-2 py-1.5">Service / Port</th>
                  <th className="px-2 py-1.5">App / Category</th>
                  <th className="px-2 py-1.5">Policy Action</th>
                  <th className="px-2 py-1.5 text-right">Clients</th>
                  <th className="px-2 py-1.5 text-right">Flows</th>
                  <th className="px-2 py-1.5 text-right">Volume</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.flow_domains.map((d) => (
                  <tr key={d.domain_or_host}>
                    <td className="px-2 py-1.5 font-mono font-medium">{d.domain_or_host}</td>
                    <td className="px-2 py-1.5 font-mono text-[11px]">
                      {d.service ?? d.protocol ?? "—"}:{d.dst_port ?? "—"}
                    </td>
                    <td className="px-2 py-1.5 text-[#667085]">
                      {d.app_name ?? "Unknown"} ({d.category_name ?? "Uncategorized"})
                    </td>
                    <td className="px-2 py-1.5">
                      <StatusBadge
                        status={d.action === "blocked" ? "offline" : "healthy"}
                        label={d.action ?? "allowed"}
                      />
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{d.client_count}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{d.flow_count}</td>
                    <td className="px-2 py-1.5 text-right font-semibold tabular-nums">
                      {formatBytes(d.total_bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 2: Packet-level Decoded DNS & TLS SNI */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="flex items-center gap-1.5 text-sm font-semibold">
              <Lock className="h-4 w-4 text-[#155EEF]" /> Decoded PCAP DNS Queries & TLS ClientHello SNI
            </h2>
            <p className="text-xs text-[#667085]">
              Sourced strictly from indexed PCAP/PCAPNG sessions in Packet Analyzer.
            </p>
          </div>
          <Link to="/live/packets" className="text-xs font-medium text-[#155EEF] hover:underline">
            Open Packet Analyzer
          </Link>
        </div>
        {!data || data.packet_dns_tls.length === 0 ? (
          <p className="py-4 text-xs text-[#667085]">
            Not collected: No captured or imported PCAP sessions contain decoded DNS or TLS handshake frames yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Session</th>
                  <th className="py-1.5 pr-3">Timestamp</th>
                  <th className="py-1.5 pr-3">Src → Dst</th>
                  <th className="py-1.5 pr-3">Protocol</th>
                  <th className="py-1.5">Decoded Summary / SNI / Query</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.packet_dns_tls.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 pr-3">
                      <Link
                        to={`/live/packets?sessionId=${encodeURIComponent(p.session_id)}`}
                        className="text-[#155EEF] hover:underline"
                      >
                        {p.session_id} #{p.frame_no}
                      </Link>
                    </td>
                    <td className="py-2 pr-3 text-[#667085]">{formatTimestamp(p.timestamp_utc, useUtc)}</td>
                    <td className="py-2 pr-3">
                      {p.src_ip ?? "—"} → {p.dst_ip ?? "—"}
                    </td>
                    <td className="py-2 pr-3 font-semibold">{p.protocol}</td>
                    <td className="py-2">{p.info}</td>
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
