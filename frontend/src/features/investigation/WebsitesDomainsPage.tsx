import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Lock, RefreshCw, Search } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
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
import { useAuth } from "@/lib/auth";
import { formatBytesToMb, formatTimestamp } from "@/lib/formatters";
import { canViewTopUsageUsers } from "@/lib/permissions";

const REASON_LABELS: Record<string, string> = {
  UNKNOWN_APPLICATION_DOMAIN_KNOWN: "Domain Known (No DPI App)",
  UNKNOWN_DOMAIN_FLOW_ONLY: "IP / Port Only (No Domain)",
  UNKNOWN_DPI_SIGNATURE: "Unresolved DPI Signature",
  ENCRYPTED_OR_UNOBSERVED: "Encrypted / Unobserved SNI",
  AMBIGUOUS_DOMAIN_MATCH: "Ambiguous Shared IP",
  INSUFFICIENT_CLIENT_ATTRIBUTION: "Insufficient Client Identity",
};

function EvidenceBadge({ evidenceType }: { evidenceType: string }) {
  if (evidenceType === "DNS_OBSERVED") {
    return (
      <span className="inline-flex rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
        DNS Lookup Only
      </span>
    );
  }
  if (evidenceType === "HTTP_HOST_OBSERVED" || evidenceType === "TLS_SNI_OBSERVED" || evidenceType === "FLOW_CONFIRMED") {
    return (
      <span className="inline-flex rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
        {evidenceType === "HTTP_HOST_OBSERVED"
          ? "HTTP Host"
          : evidenceType === "TLS_SNI_OBSERVED"
            ? "TLS SNI"
            : "Flow Confirmed"}
      </span>
    );
  }
  return (
    <span className="inline-flex rounded border border-slate-300 bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
      {evidenceType}
    </span>
  );
}

function ConfidenceBadge({ confidence }: { confidence: string }) {
  const tone =
    confidence === "HIGH"
      ? "bg-blue-50 text-[#155EEF] border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800"
      : confidence === "MEDIUM"
        ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800"
        : "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700";
  return (
    <span className={`inline-flex rounded border px-1.5 py-0.5 text-[11px] font-semibold ${tone}`}>
      {confidence}
    </span>
  );
}

export function WebsitesDomainsPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const canSeeClients = canViewTopUsageUsers(user.role);

  const tab = (searchParams.get("tab") || "domains") as "domains" | "unknown" | "diagnostics";
  const range = searchParams.get("range") || "24h";
  const search = searchParams.get("search") || "";
  const classification = searchParams.get("classification") || "";
  const evidenceType = searchParams.get("evidenceType") || "";
  const confidence = searchParams.get("confidence") || "";
  const sortBy = searchParams.get("sortBy") || "bytes";
  const reasonFilter = searchParams.get("reason") || "";
  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);
  const [searchInput, setSearchInput] = useState(search);

  const updateParams = (updates: Record<string, string | null>) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(updates)) {
        if (!v) next.delete(k);
        else next.set(k, v);
      }
      return next;
    });
  };

  const summaryQuery = useQuery({
    queryKey: ["websites-summary", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getWebsitesSummary({ range, siteId }),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const listQuery = useQuery({
    queryKey: [
      "websites-list",
      managedDeviceId,
      range,
      siteId,
      search,
      classification,
      evidenceType,
      confidence,
      sortBy,
      page,
    ],
    queryFn: () =>
      apiClient.getWebsitesList({
        range,
        siteId,
        search,
        classification,
        evidenceType,
        confidence,
        sortBy,
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    enabled: Boolean(managedDeviceId) && tab === "domains",
  });

  const unknownSummaryQuery = useQuery({
    queryKey: ["unknown-traffic-summary", managedDeviceId, range, siteId, canSeeClients],
    queryFn: () => apiClient.getUnknownTrafficSummary({ range, siteId }),
    enabled: Boolean(managedDeviceId) && tab === "unknown",
  });

  const unknownFlowsQuery = useQuery({
    queryKey: ["unknown-traffic-flows", managedDeviceId, range, siteId, reasonFilter, search, page, canSeeClients],
    queryFn: () =>
      apiClient.getUnknownTrafficFlows({
        range,
        siteId,
        reason: reasonFilter,
        search,
        page,
        pageSize: 20,
      }),
    placeholderData: keepPreviousData,
    enabled: Boolean(managedDeviceId) && tab === "unknown",
  });

  const diagQuery = useQuery({
    queryKey: ["domain-visibility-diagnostics", managedDeviceId],
    queryFn: () => apiClient.getDomainVisibilityDiagnostics(),
    enabled: Boolean(managedDeviceId) && tab === "diagnostics",
  });

  if (summaryQuery.isError) {
    return (
      <div>
        <PageHeader title="Websites & Domains" />
        <ErrorState
          message={
            summaryQuery.error instanceof Error
              ? summaryQuery.error.message
              : "Failed to load website visibility summary."
          }
          onRetry={() => summaryQuery.refetch()}
        />
      </div>
    );
  }

  const summary = summaryQuery.data?.data;
  const meta = summaryQuery.data?.meta;
  const listData = listQuery.data?.data;
  const unknownSum = unknownSummaryQuery.data?.data;
  const unknownFlows = unknownFlowsQuery.data?.data;
  const diag = diagQuery.data?.data;

  const totalPages = listData ? Math.max(1, Math.ceil(listData.total / listData.page_size)) : 1;
  const unknownTotalPages = unknownFlows
    ? Math.max(1, Math.ceil(unknownFlows.total / unknownFlows.page_size))
    : 1;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Websites & Domains"
        description="Evidence-based domain attribution and Unknown/Unclassified flow breakdown. Hostnames only — URL paths and encrypted HTTPS payloads are never collected."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {meta ? (
              <DataFreshnessBadge
                source={meta.source}
                observedAt={meta.observed_at}
                stale={meta.stale}
                useUtc={useUtc}
              />
            ) : null}
            <button
              type="button"
              onClick={() => {
                void summaryQuery.refetch();
                if (tab === "domains") void listQuery.refetch();
                if (tab === "unknown") {
                  void unknownSummaryQuery.refetch();
                  void unknownFlowsQuery.refetch();
                }
                if (tab === "diagnostics") void diagQuery.refetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        }
      />

      <DataQualityBanner
        state="partial"
        detail="HTTPS URL paths remain encrypted. DoH, DoT, ECH, VPNs, and shared CDN IPs create visibility gaps labeled explicitly below; ambiguous IPs are never guessed."
      />

      {/* Summary Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <MetricCard
          title="Observed Domains"
          value={summary ? String(summary.observed_domains) : "Not collected"}
          subtitle="Unique hostnames seen"
          quality={summary && summary.observed_domains > 0 ? "ok" : "not_collected"}
        />
        <MetricCard
          title="Flow-Confirmed Domains"
          value={summary ? String(summary.flow_confirmed_domains) : "Not collected"}
          subtitle={summary ? `DNS lookups only: ${summary.dns_only_domains}` : undefined}
          quality={summary && summary.flow_confirmed_domains > 0 ? "ok" : "not_collected"}
        />
        <MetricCard
          title="Unclassified Domains"
          value={summary ? String(summary.unclassified_domains) : "Not collected"}
          subtitle="Candidate domains without app rule"
          quality={summary ? "ok" : "not_collected"}
        />
        <MetricCard
          title="Domain Coverage"
          value={
            summary?.domain_coverage_pct !== null && summary?.domain_coverage_pct !== undefined
              ? `${summary.domain_coverage_pct}%`
              : "Not collected"
          }
          subtitle={
            summary
              ? `${summary.covered_flows.toLocaleString()} / ${summary.eligible_flows.toLocaleString()} eligible flows`
              : undefined
          }
          quality={summary?.domain_coverage_pct !== null ? "ok" : "not_collected"}
        />
        <MetricCard
          title="Clients Observed"
          value={summary ? String(summary.distinct_clients) : "Not collected"}
          subtitle={
            summary ? `Unknown flows w/ domain: ${summary.unknown_flows_with_domain}` : undefined
          }
          quality={summary && summary.distinct_clients > 0 ? "ok" : "not_collected"}
        />
      </div>

      {/* Section Switcher + Filters */}
      <section
        aria-label="Websites and domain filters"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D0D5DD] bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 text-xs dark:border-slate-700 dark:bg-slate-950" role="tablist">
          {(
            [
              { id: "domains", label: "Observed Domains" },
              { id: "unknown", label: "Unknown Reason Analysis" },
              { id: "diagnostics", label: "Source Health & Coverage" },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => updateParams({ tab: t.id, page: "1" })}
              className={`rounded px-3 py-1.5 font-medium ${
                tab === t.id
                  ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                  : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Time range"
            value={range}
            onChange={(e) => updateParams({ range: e.target.value, page: "1" })}
            className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="1h">Last 1 hour</option>
            <option value="6h">Last 6 hours</option>
            <option value="24h">Last 24 hours</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateParams({ search: searchInput || null, page: "1" });
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[#667085]" />
              <input
                type="text"
                aria-label="Search domain or IP"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search hostname..."
                className="rounded-md border border-[#D0D5DD] bg-white py-1 pl-7 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-[#155EEF] px-2.5 py-1 text-xs font-medium text-white hover:bg-[#124EC9]"
            >
              Filter
            </button>
          </form>
        </div>
      </section>

      {/* TAB 1: Observed Domains */}
      {tab === "domains" ? (
        <section className="space-y-3 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Observed Domains & Website Visibility</h2>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Filter by classification"
                value={classification}
                onChange={(e) => updateParams({ classification: e.target.value || null, page: "1" })}
                className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Classifications</option>
                <option value="unclassified">Unclassified Only</option>
                <option value="classified">Classified Only</option>
              </select>
              <select
                aria-label="Filter by evidence type"
                value={evidenceType}
                onChange={(e) => updateParams({ evidenceType: e.target.value || null, page: "1" })}
                className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Evidence Types</option>
                <option value="FLOW_CONFIRMED">Flow Confirmed</option>
                <option value="TLS_SNI_OBSERVED">TLS SNI</option>
                <option value="HTTP_HOST_OBSERVED">HTTP Host</option>
                <option value="DNS_OBSERVED">DNS Lookup Only</option>
              </select>
              <select
                aria-label="Filter by confidence"
                value={confidence}
                onChange={(e) => updateParams({ confidence: e.target.value || null, page: "1" })}
                className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All Confidence Levels</option>
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
              <select
                aria-label="Sort domains by"
                value={sortBy}
                onChange={(e) => updateParams({ sortBy: e.target.value, page: "1" })}
                className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="bytes">Sort: Total Traffic (MB)</option>
                <option value="confirmed_flows">Sort: Flow Count</option>
                <option value="clients">Sort: Distinct Clients</option>
                <option value="last_seen">Sort: Last Seen</option>
                <option value="domain">Sort: Hostname</option>
              </select>
            </div>
          </div>

          {!listData || listData.rows.length === 0 ? (
            <EmptyState
              title="No domain evidence available for the selected range"
              description="No DNS, TLS SNI, HTTP Host, or UniFi domain flow records matched your filters in this window."
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                    <tr>
                      <th className="py-2 pr-3">Domain (Hostname)</th>
                      <th className="py-2 pr-3">Application / Category</th>
                      <th className="py-2 pr-3">Evidence</th>
                      <th className="py-2 pr-3">Confidence</th>
                      <th className="py-2 pr-3 text-right">Clients</th>
                      <th className="py-2 pr-3 text-right">Confirmed Flows</th>
                      <th className="py-2 pr-3 text-right">DNS Lookups</th>
                      <th className="py-2 pr-3 text-right">Total (MB)</th>
                      <th className="py-2 pr-3">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {listData.rows.map((r) => (
                      <tr key={r.domain} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 pr-3 font-mono font-medium">
                          <Link
                            to={`/investigation/websites/${encodeURIComponent(r.domain)}`}
                            className="text-[#155EEF] hover:underline dark:text-blue-400"
                          >
                            {r.domain}
                          </Link>
                        </td>
                        <td className="py-2 pr-3">
                          {r.is_classified ? (
                            <span>
                              {r.app_name}{" "}
                              <span className="text-[#667085]">({r.category_name ?? "Custom"})</span>
                            </span>
                          ) : (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                              Unclassified
                            </span>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <EvidenceBadge evidenceType={r.strongest_evidence} />
                        </td>
                        <td className="py-2 pr-3">
                          <ConfidenceBadge confidence={r.confidence} />
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {r.distinct_client_count}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {r.confirmed_flow_count}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{r.dns_only_count}</td>
                        <td className="py-2 pr-3 text-right font-mono tabular-nums">
                          {formatBytesToMb(r.total_bytes)}
                        </td>
                        <td className="py-2 pr-3 text-[11px] text-[#667085]">
                          {formatTimestamp(r.last_seen_utc, useUtc)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between pt-2 text-xs text-[#667085]">
                <span>
                  Page {listData.page} of {totalPages} ({listData.total} domains)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => updateParams({ page: String(page - 1) })}
                    className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => updateParams({ page: String(page + 1) })}
                    className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40 dark:border-slate-700"
                  >
                    Next
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      ) : null}

      {/* TAB 2: Unknown Reason Analysis */}
      {tab === "unknown" ? (
        <div className="space-y-5">
          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-semibold">Unknown Traffic Reason Distribution</h2>
                {reasonFilter ? (
                  <button
                    type="button"
                    onClick={() => updateParams({ reason: null, page: "1" })}
                    className="text-xs font-medium text-[#155EEF] hover:underline"
                  >
                    Clear reason filter
                  </button>
                ) : null}
              </div>
              {!unknownSum || unknownSum.reasons.length === 0 ? (
                <p className="text-xs text-[#667085]">No Unknown or Unclassified flows recorded in this range.</p>
              ) : (
                <div className="space-y-2">
                  {unknownSum.reasons.map((r) => {
                    const active = reasonFilter === r.reason_code;
                    return (
                      <button
                        key={r.reason_code}
                        type="button"
                        onClick={() =>
                          updateParams({
                            reason: active ? null : r.reason_code,
                            page: "1",
                          })
                        }
                        className={`w-full rounded border p-2 text-left text-xs transition-colors ${
                          active
                            ? "border-[#155EEF] bg-blue-50/70 dark:bg-blue-950/30"
                            : "border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
                        }`}
                      >
                        <div className="mb-1 flex items-center justify-between gap-2">
                          <span className="font-semibold">
                            {REASON_LABELS[r.reason_code] ?? r.reason_code}
                          </span>
                          <span className="font-mono tabular-nums">
                            {r.flow_count.toLocaleString()} flows ({r.share_pct}%) ·{" "}
                            {formatBytesToMb(r.total_bytes)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div
                            className="h-full rounded-full bg-[#155EEF]"
                            style={{ width: `${Math.max(3, r.share_pct)}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-sm font-semibold">Top Unclassified Ports & Client Impact</h2>
              {unknownSum && unknownSum.top_ports.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                      <tr>
                        <th className="py-1.5 pr-3">Port / Proto</th>
                        <th className="py-1.5 pr-3 text-right">Flows</th>
                        <th className="py-1.5 pr-3 text-right">With Domain</th>
                        <th className="py-1.5 pr-3 text-right">Total (MB)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {unknownSum.top_ports.slice(0, 6).map((p, i) => (
                        <tr key={`${p.dst_port}-${p.protocol}-${i}`}>
                          <td className="py-1.5 pr-3 font-mono">
                            {p.dst_port ?? "—"} / {p.protocol ?? "—"}
                          </td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{p.flow_count}</td>
                          <td className="py-1.5 pr-3 text-right tabular-nums">{p.with_domain}</td>
                          <td className="py-1.5 pr-3 text-right font-mono tabular-nums">
                            {formatBytesToMb(p.total_bytes)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-xs text-[#667085]">No port telemetry in this window.</p>
              )}

              {!canSeeClients ? (
                <div className="flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-[#667085] dark:border-slate-700 dark:bg-slate-800">
                  <Lock className="h-3.5 w-3.5" />
                  Per-client unknown attribution requires Investigator or Administrator role.
                </div>
              ) : unknownSum?.top_clients && unknownSum.top_clients.length > 0 ? (
                <div>
                  <h3 className="mb-1.5 text-xs font-semibold text-[#667085]">
                    Top Affected Clients
                  </h3>
                  <ul className="space-y-1 text-xs">
                    {unknownSum.top_clients.slice(0, 5).map((c) => (
                      <li key={c.client_id} className="flex items-center justify-between">
                        {c.client_mac ? (
                          <Link
                            to={`/clients/${encodeURIComponent(c.client_id)}/websites`}
                            className="font-medium text-[#155EEF] hover:underline dark:text-blue-400"
                          >
                            {c.client_name}
                          </Link>
                        ) : (
                          <span>{c.client_name}</span>
                        )}
                        <span className="font-mono tabular-nums">
                          {c.flow_count} flows · {formatBytesToMb(c.total_bytes)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Unknown / Unclassified Flow Records {reasonFilter ? `(${reasonFilter})` : ""}
            </h2>
            {!unknownFlows || unknownFlows.rows.length === 0 ? (
              <EmptyState
                title="No unknown flow records matched"
                description="No retained unknown flows matched the current filters."
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                      <tr>
                        <th className="py-2 pr-3">Reason</th>
                        <th className="py-2 pr-3">Domain / Endpoint</th>
                        <th className="py-2 pr-3">Client</th>
                        <th className="py-2 pr-3">Port / Proto</th>
                        <th className="py-2 pr-3">Evidence</th>
                        <th className="py-2 pr-3 text-right">Total (MB)</th>
                        <th className="py-2 pr-3">Observed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {unknownFlows.rows.map((u) => (
                        <tr key={u.flow_id}>
                          <td className="py-2 pr-3 font-medium">
                            {REASON_LABELS[u.reason_code] ?? u.reason_code}
                          </td>
                          <td className="py-2 pr-3 font-mono">
                            {u.normalized_domain ? (
                              <Link
                                to={`/investigation/websites/${encodeURIComponent(u.normalized_domain)}`}
                                className="text-[#155EEF] hover:underline"
                              >
                                {u.normalized_domain}
                              </Link>
                            ) : (
                              u.dst_ip ?? "—"
                            )}
                          </td>
                          <td className="py-2 pr-3">
                            {canSeeClients && u.client_id ? (
                              <Link
                                to={`/clients/${encodeURIComponent(u.client_id)}/websites`}
                                className="text-[#155EEF] hover:underline"
                              >
                                {u.client_name}
                              </Link>
                            ) : (
                              <span className="text-[#667085]">{u.client_name}</span>
                            )}
                          </td>
                          <td className="py-2 pr-3 font-mono">
                            {u.dst_port ?? "—"} / {u.protocol ?? "—"}
                          </td>
                          <td className="py-2 pr-3">
                            <EvidenceBadge evidenceType={u.evidence_type} />
                          </td>
                          <td className="py-2 pr-3 text-right font-mono tabular-nums">
                            {formatBytesToMb(u.total_bytes)}
                          </td>
                          <td className="py-2 pr-3 text-[11px] text-[#667085]">
                            {formatTimestamp(u.observed_at_utc, useUtc)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center justify-between pt-3 text-xs text-[#667085]">
                  <span>
                    Page {unknownFlows.page} of {unknownTotalPages} ({unknownFlows.total} flows)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => updateParams({ page: String(page - 1) })}
                      className="rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <button
                      type="button"
                      disabled={page >= unknownTotalPages}
                      onClick={() => updateParams({ page: String(page + 1) })}
                      className="rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      ) : null}

      {/* TAB 3: Diagnostics */}
      {tab === "diagnostics" ? (
        <section className="space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold">Domain Visibility Source Health & Retention</h2>
          {!diag ? (
            <p className="text-xs text-[#667085]">Loading diagnostics...</p>
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <MetricCard
                  title="DNS Resolver Adapter"
                  value={diag.dns_source.configured ? diag.dns_source.resolver_type : "Not configured"}
                  subtitle={
                    diag.dns_source.last_run
                      ? `Status: ${diag.dns_source.last_run.status} (${diag.dns_source.last_run.events_received} events)`
                      : "Relying on UniFi flow hints & PCAP DNS"
                  }
                  badge={
                    <StatusBadge
                      status={
                        !diag.dns_source.configured
                          ? "not_configured"
                          : diag.dns_source.last_run?.status === "ok"
                            ? "healthy"
                            : "degraded"
                      }
                    />
                  }
                />
                <MetricCard
                  title="Domain Observations"
                  value={diag.counts.domain_observations.toLocaleString()}
                  subtitle={`Retention: ${diag.retention.domain_observations_days} days`}
                />
                <MetricCard
                  title="Ambiguous & IP Misses"
                  value={`${diag.counts.ambiguous_flows} / ${diag.counts.ip_attribution_misses}`}
                  subtitle={`Unmatched DNS: ${diag.counts.unmatched_dns_observations}`}
                />
                <MetricCard
                  title="Client IP History"
                  value={diag.counts.client_ip_history.toLocaleString()}
                  subtitle={`Retention: ${diag.retention.client_ip_history_days} days · Audits: ${diag.counts.rule_audit_events}`}
                />
              </div>

              <div className="rounded border border-slate-200 bg-slate-50 p-3 text-xs text-[#344054] dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                <p className="mb-1 font-semibold">Visibility Limitations:</p>
                <ul className="list-disc space-y-0.5 pl-4">
                  {diag.visibility_limitations.map((lim, idx) => (
                    <li key={idx}>{lim}</li>
                  ))}
                </ul>
              </div>
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
