import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Lock, ShieldCheck } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataFreshnessBadge,
  DataQualityBanner,
  ErrorState,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatBytesToMb, formatTimestamp } from "@/lib/formatters";
import { canViewTopUsageUsers } from "@/lib/permissions";

export function DomainDetailPage() {
  const { domain = "" } = useParams<{ domain: string }>();
  const decodedDomain = decodeURIComponent(domain);
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const canSeeClients = canViewTopUsageUsers(user.role);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [appName, setAppName] = useState(decodedDomain);
  const [categoryName, setCategoryName] = useState("Custom Applications");
  const [reason, setReason] = useState("");
  const [confirmMedium, setConfirmMedium] = useState(false);

  const query = useQuery({
    queryKey: ["website-detail", managedDeviceId, decodedDomain, siteId, user.role],
    queryFn: () => apiClient.getWebsiteDetail(decodedDomain, { range: "7d", siteId }),
    enabled: Boolean(managedDeviceId) && Boolean(decodedDomain),
  });

  const promoteMut = useMutation({
    mutationFn: () =>
      apiClient.promoteWebsiteRule({
        domain: decodedDomain,
        app_name: appName,
        category_name: categoryName,
        reason,
        confirm_medium: confirmMedium,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["website-detail", managedDeviceId, decodedDomain] });
      void queryClient.invalidateQueries({ queryKey: ["websites-list", managedDeviceId] });
      setPromoteOpen(false);
    },
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title={`Domain: ${decodedDomain}`} />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load domain details."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const detail = query.data?.data;
  const meta = query.data?.meta;
  const agg = detail?.aggregate;

  const promoBlockedReason = agg
    ? agg.is_ambiguous
      ? "Cannot promote an ambiguous domain match."
      : agg.confidence === "LOW" || agg.confidence === "UNKNOWN"
        ? `Promotion disabled for ${agg.confidence} confidence evidence.`
        : null
    : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title={decodedDomain}
        description={
          detail?.visibility_note ||
          "Hostname-level evidence only; HTTPS paths and payloads remain encrypted."
        }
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
            <Link
              to="/investigation/websites"
              className="inline-flex items-center gap-1 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to Websites
            </Link>
            {canSeeClients && agg && !detail?.matched_rule ? (
              <button
                type="button"
                disabled={Boolean(promoBlockedReason)}
                onClick={() => {
                  setAppName(decodedDomain);
                  setPromoteOpen((v) => !v);
                }}
                title={promoBlockedReason || "Promote verified domain to Custom Application"}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                Promote to Application
              </button>
            ) : null}
          </div>
        }
      />

      {detail?.ambiguity_domains && detail.ambiguity_domains.length > 1 ? (
        <DataQualityBanner
          state="partial"
          detail={`Shared IP ambiguity detected: ${detail.ambiguity_domains.join(", ")}. Domain attribution is kept as ambiguous where stronger SNI/Host evidence is absent.`}
        />
      ) : null}

      {detail?.matched_rule ? (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>
            Classified by rule <strong>{detail.matched_rule.domain_pattern}</strong> as{" "}
            <strong>{detail.matched_rule.app_name}</strong> ({detail.matched_rule.category_name}).
          </span>
        </div>
      ) : null}

      {promoteOpen && agg ? (
        <section className="rounded-lg border border-blue-200 bg-white p-4 shadow-sm dark:border-blue-900 dark:bg-slate-900">
          <h2 className="mb-2 text-sm font-semibold">Promote Verified Domain to Application Rule</h2>
          <p className="mb-3 text-xs text-[#667085]">
            Strongest evidence: <strong>{agg.strongest_evidence}</strong> · Confidence:{" "}
            <strong>{agg.confidence}</strong>. Exact matches override broader suffix rules.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              promoteMut.mutate();
            }}
            className="grid gap-3 sm:grid-cols-3"
          >
            <label className="text-xs">
              <span className="mb-1 block font-medium">Application Name</span>
              <input
                type="text"
                required
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-medium">Category</span>
              <input
                type="text"
                value={categoryName}
                onChange={(e) => setCategoryName(e.target.value)}
                className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label className="text-xs">
              <span className="mb-1 block font-medium">Justification / Audit Note</span>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Verified internal clinical web portal"
                className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            {agg.confidence === "MEDIUM" ? (
              <label className="col-span-full flex items-center gap-2 text-xs text-amber-800 dark:text-amber-300">
                <input
                  type="checkbox"
                  checked={confirmMedium}
                  onChange={(e) => setConfirmMedium(e.target.checked)}
                />
                Confirm manual promotion of MEDIUM confidence domain evidence
              </label>
            ) : null}

            {promoteMut.isError ? (
              <p className="col-span-full text-xs text-red-600">
                {promoteMut.error instanceof Error ? promoteMut.error.message : "Promotion failed"}
              </p>
            ) : null}

            <div className="col-span-full flex items-center gap-2">
              <button
                type="submit"
                disabled={promoteMut.isPending || (agg.confidence === "MEDIUM" && !confirmMedium)}
                className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:opacity-50"
              >
                {promoteMut.isPending ? "Promoting..." : "Confirm Rule Promotion"}
              </button>
              <button
                type="button"
                onClick={() => setPromoteOpen(false)}
                className="rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs font-medium"
              >
                Cancel
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {agg ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <MetricCard
            title="Strongest Evidence"
            value={agg.strongest_evidence}
            subtitle={`Confidence: ${agg.confidence}`}
          />
          <MetricCard
            title="Flow-Confirmed"
            value={String(agg.confirmed_flow_count)}
            subtitle={`DNS-only lookups: ${agg.dns_only_count}`}
          />
          <MetricCard
            title="Correlated Volume"
            value={formatBytesToMb(agg.total_bytes)}
            subtitle={`RX ${formatBytesToMb(agg.correlated_rx_bytes)} · TX ${formatBytesToMb(agg.correlated_tx_bytes)}`}
          />
          <MetricCard
            title="Distinct Clients"
            value={canSeeClients ? String(agg.distinct_client_count) : "Restricted"}
            quality={canSeeClients ? "ok" : "permission_denied"}
          />
          <MetricCard
            title="Observed Endpoint IPs"
            value={String(detail?.endpoint_ips.length ?? 0)}
            subtitle="Context only (not visit proof)"
          />
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">Associated Clients</h2>
          {!canSeeClients ? (
            <div className="flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-[#667085] dark:border-slate-700 dark:bg-slate-800">
              <Lock className="h-3.5 w-3.5" />
              Per-client website attribution requires Investigator or Administrator permissions.
            </div>
          ) : !detail?.clients || detail.clients.length === 0 ? (
            <p className="text-xs text-[#667085]">No attributed client records in this range.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Client</th>
                    <th className="py-2 pr-3">Evidence</th>
                    <th className="py-2 pr-3 text-right">Confirmed / DNS</th>
                    <th className="py-2 pr-3 text-right">Volume (MB)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {detail.clients.map((c) => (
                    <tr key={c.client_id}>
                      <td className="py-2 pr-3">
                        <Link
                          to={`/clients/${encodeURIComponent(c.client_id)}/websites`}
                          className="font-medium text-[#155EEF] hover:underline dark:text-blue-400"
                        >
                          {c.client_name}
                        </Link>
                      </td>
                      <td className="py-2 pr-3">
                        {c.strongest_evidence} ({c.confidence})
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {c.confirmed_flow_count} / {c.dns_only_count}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono tabular-nums">
                        {formatBytesToMb(c.total_bytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">Evidence & Observation Timeline</h2>
          {!detail?.timeline || detail.timeline.length === 0 ? (
            <p className="text-xs text-[#667085]">No observation events found.</p>
          ) : (
            <div className="max-h-80 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                  <tr>
                    <th className="py-1.5 pr-3">Timestamp</th>
                    <th className="py-1.5 pr-3">Evidence / Source</th>
                    <th className="py-1.5 pr-3">Endpoint</th>
                    <th className="py-1.5 pr-3 text-right">Volume (MB)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {detail.timeline.slice(0, 40).map((t) => (
                    <tr key={t.observation_id}>
                      <td className="py-1.5 pr-3 text-[11px] text-[#667085]">
                        {formatTimestamp(t.observed_at_utc, useUtc)}
                      </td>
                      <td className="py-1.5 pr-3">
                        <span className="font-medium">{t.evidence_type}</span>{" "}
                        <span className="text-[#667085]">({t.evidence_source})</span>
                      </td>
                      <td className="py-1.5 pr-3 font-mono text-[11px]">
                        {t.dst_ip ?? "—"}:{t.dst_port ?? "—"}
                      </td>
                      <td className="py-1.5 pr-3 text-right font-mono tabular-nums">
                        {formatBytesToMb(t.rx_bytes + t.tx_bytes)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
