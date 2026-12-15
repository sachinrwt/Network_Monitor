import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronLeft, ChevronRight } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataQualityBanner,
  EmptyState,
  ErrorState,
  PermissionDeniedState,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatBytesToMb, formatTimestamp } from "@/lib/formatters";
import { canViewTopUsageUsers } from "@/lib/permissions";

export function ClientWebsitesPage() {
  const { clientId = "" } = useParams<{ clientId: string }>();
  const decodedId = decodeURIComponent(clientId);
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const canView = canViewTopUsageUsers(user.role);
  const range = searchParams.get("range") || "24h";
  const evidenceType = searchParams.get("evidenceType") || "";
  const page = Math.max(1, Number(searchParams.get("page") || "1") || 1);

  const query = useQuery({
    queryKey: ["client-websites", managedDeviceId, decodedId, range, siteId, evidenceType, page],
    queryFn: () =>
      apiClient.getClientWebsites(decodedId, {
        range,
        siteId,
        evidenceType,
        page,
        pageSize: 25,
      }),
    placeholderData: keepPreviousData,
    enabled: canView && Boolean(managedDeviceId) && Boolean(decodedId),
  });

  if (!canView) {
    return (
      <div>
        <PageHeader title="Client Website & Domain History" />
        <PermissionDeniedState requiredPermission="view_packet_headers (Investigator / Administrator)" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Client Website & Domain History" />
        <ErrorState
          message={
            query.error instanceof Error ? query.error.message : "Failed to load client website history."
          }
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;
  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  return (
    <div className="space-y-5">
      <PageHeader
        title={`Client Website History: ${data?.client.name || decodedId}`}
        description="Time-ordered domains attributed by stable MAC / time-aware IP history. DNS lookups are explicitly separated from flow-confirmed connections."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={`/traffic/clients/${encodeURIComponent(decodedId)}`}
              className="inline-flex items-center gap-1 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Client Traffic Details
            </Link>
            <Link
              to="/investigation/websites"
              className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
            >
              All Websites & Domains
            </Link>
          </div>
        }
      />

      <DataQualityBanner
        state="partial"
        detail="Only normalized hostnames are displayed. DNS Lookups without matching flows do not confirm connections; HTTPS URL paths and encrypted traffic are never guessed."
      />

      {data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard title="Client Identity" value={data.client.name} subtitle={`MAC: ${data.client.mac}`} />
          <MetricCard title="Observed Domains" value={String(data.total)} />
          <MetricCard
            title="Flow-Confirmed"
            value={String(data.rows.filter((r) => r.confirmed_flow_count > 0).length)}
            subtitle="Domains with confirmed flow bytes"
          />
          <MetricCard
            title="DNS-Only Lookups"
            value={String(data.rows.filter((r) => r.confirmed_flow_count === 0 && r.dns_only_count > 0).length)}
            subtitle="Resolution observed without confirmed flow"
          />
        </div>
      ) : null}

      <section className="space-y-3 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Observed Domains for Client</h2>
          <div className="flex items-center gap-2 text-xs">
            <select
              aria-label="Filter client domain evidence"
              value={evidenceType}
              onChange={(e) => {
                const next = new URLSearchParams(searchParams);
                if (!e.target.value) next.delete("evidenceType");
                else next.set("evidenceType", e.target.value);
                next.set("page", "1");
                setSearchParams(next);
              }}
              className="rounded border border-[#D0D5DD] bg-white px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Evidence Types</option>
              <option value="FLOW_CONFIRMED">Flow Confirmed</option>
              <option value="TLS_SNI_OBSERVED">TLS SNI</option>
              <option value="HTTP_HOST_OBSERVED">HTTP Host</option>
              <option value="DNS_OBSERVED">DNS Lookup Only</option>
            </select>
          </div>
        </div>

        {!data || data.rows.length === 0 ? (
          <EmptyState
            title="No domain evidence available for this client"
            description="No DNS, TLS SNI, HTTP Host, or UniFi domain flow observations matched this client in the selected range."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                  <tr>
                    <th className="py-2 pr-3">Domain</th>
                    <th className="py-2 pr-3">Classification</th>
                    <th className="py-2 pr-3">Evidence / Confidence</th>
                    <th className="py-2 pr-3 text-right">Confirmed Flows</th>
                    <th className="py-2 pr-3 text-right">DNS Lookups</th>
                    <th className="py-2 pr-3 text-right">RX (MB)</th>
                    <th className="py-2 pr-3 text-right">TX (MB)</th>
                    <th className="py-2 pr-3">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.rows.map((r) => (
                    <tr key={r.domain}>
                      <td className="py-2 pr-3 font-mono font-medium">
                        <Link
                          to={`/investigation/websites/${encodeURIComponent(r.domain)}`}
                          className="text-[#155EEF] hover:underline dark:text-blue-400"
                        >
                          {r.domain}
                        </Link>
                      </td>
                      <td className="py-2 pr-3">{r.app_name ?? "Unclassified"}</td>
                      <td className="py-2 pr-3">
                        {r.strongest_evidence === "DNS_OBSERVED" ? "DNS Lookup Only" : r.strongest_evidence}{" "}
                        <span className="text-[#667085]">({r.confidence})</span>
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.confirmed_flow_count}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{r.dns_only_count}</td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">
                        {formatBytesToMb(r.correlated_rx_bytes)}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">
                        {formatBytesToMb(r.correlated_tx_bytes)}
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
                Page {data.page} of {totalPages} ({data.total} domains)
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => {
                    const next = new URLSearchParams(searchParams);
                    next.set("page", String(page - 1));
                    setSearchParams(next);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => {
                    const next = new URLSearchParams(searchParams);
                    next.set("page", String(page + 1));
                    setSearchParams(next);
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
