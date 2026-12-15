import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Shield } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes, formatTimestamp } from "@/lib/formatters";

export function SecurityPosturePage() {
  const { range, siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const queryClient = useQueryClient();
  const [actionFilter, setActionFilter] = useState("");
  const [search, setSearch] = useState("");

  const query = useQuery({
    queryKey: ["security-posture", managedDeviceId, range, siteId, actionFilter, search],
    queryFn: () => apiClient.getSecurityPosture(range, siteId, { action: actionFilter, search }),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const syncMut = useMutation({
    mutationFn: () => apiClient.triggerSecuritySync(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["security-posture", managedDeviceId] }),
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Firewall & Security Posture" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load security posture."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Firewall & Security Posture"
        description="UDM Pro Max zone firewall policies, blocked traffic analytics, security system events, and honest capability disclosure."
        actions={
          <button
            type="button"
            disabled={syncMut.isPending}
            onClick={() => syncMut.mutate()}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncMut.isPending ? "animate-spin" : ""}`} />
            Sync Firewall Policies
          </button>
        }
      />

      {/* Summary KPI cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Firewall Policies</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {data ? data.summary.total_policies.toLocaleString() : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {data
              ? `${data.summary.enabled_policies} enabled · ${data.summary.custom_policies} custom`
              : "Loading..."}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Block / Reject Policies</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-600">
            {data ? data.summary.block_policies : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {data ? `${data.summary.logging_enabled} with logging enabled` : "—"}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Blocked Flows ({range})</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-red-600">
            {data ? data.summary.blocked_flows.toLocaleString() : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {data ? `${formatBytes(data.summary.blocked_bytes)} dropped` : "—"}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Security Events / Open Alerts</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {data ? `${data.summary.security_events} / ${data.summary.open_alerts}` : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            Last policy sync: {data?.last_sync?.finished_at_utc ? formatTimestamp(data.last_sync.finished_at_utc, useUtc) : "Pending"}
          </div>
        </div>
      </div>

      {/* Blocked Flows Breakdown */}
      <div className="grid gap-4 lg:grid-cols-3">
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 text-sm font-semibold">Blocked Flows by Policy</h2>
          {!data || data.blocked_by_policy.length === 0 ? (
            <p className="py-3 text-xs text-[#667085]">No blocked flows recorded in this window.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.blocked_by_policy.slice(0, 8).map((row) => (
                <div key={row.policy_name} className="flex items-center justify-between border-b border-slate-100 pb-1.5 last:border-0 dark:border-slate-800">
                  <div>
                    <div className="font-medium">{row.policy_name}</div>
                    <div className="text-[11px] text-[#667085]">{row.client_count} client(s)</div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-semibold text-red-600">{row.flow_count} flows</div>
                    <div className="text-[11px] text-[#667085]">{formatBytes(row.total_bytes)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 text-sm font-semibold">Top Blocked Destinations</h2>
          {!data || data.blocked_destinations.length === 0 ? (
            <p className="py-3 text-xs text-[#667085]">No blocked destinations recorded.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.blocked_destinations.slice(0, 8).map((d) => (
                <div key={`${d.destination}-${d.dst_port}`} className="flex items-center justify-between border-b border-slate-100 pb-1.5 last:border-0 dark:border-slate-800">
                  <div className="min-w-0">
                    <div className="truncate font-mono font-medium">{d.destination}</div>
                    <div className="text-[11px] text-[#667085]">
                      Port {d.dst_port ?? "—"} · {d.dst_region ?? "—"}
                    </div>
                  </div>
                  <div className="text-right font-semibold text-red-600 tabular-nums">
                    {d.flow_count}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 text-sm font-semibold">Security Telemetry Capabilities</h2>
          <div className="space-y-2 text-xs">
            {(data?.capabilities ?? []).map((cap) => (
              <div key={cap.source} className="rounded border border-slate-100 p-2 dark:border-slate-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{cap.capability}</span>
                  <StatusBadge
                    status={cap.available ? "healthy" : "not_configured"}
                    label={cap.available ? "Available" : "Not collected"}
                  />
                </div>
                <p className="mt-1 text-[11px] text-[#667085]">{cap.note}</p>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Firewall Policies Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold">
            <Shield className="h-4 w-4 text-[#155EEF]" /> Configured Zone Firewall Policies ({data?.policies.length ?? 0})
          </h2>
          <div className="flex flex-wrap gap-2">
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="rounded border border-[#D0D5DD] bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Actions</option>
              <option value="ALLOW">ALLOW</option>
              <option value="BLOCK">BLOCK</option>
              <option value="REJECT">REJECT</option>
            </select>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search firewall policy..."
              className="rounded border border-[#D0D5DD] px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
              <tr>
                <th className="px-2 py-1.5">Index</th>
                <th className="px-2 py-1.5">Name</th>
                <th className="px-2 py-1.5">Type</th>
                <th className="px-2 py-1.5">Action</th>
                <th className="px-2 py-1.5">Proto / IP</th>
                <th className="px-2 py-1.5">Logging</th>
                <th className="px-2 py-1.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(data?.policies ?? []).map((p) => (
                <tr key={p.policy_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-2 py-1.5 font-mono tabular-nums text-[#667085]">
                    {p.rule_index ?? "—"}
                  </td>
                  <td className="px-2 py-1.5 font-medium">{p.name}</td>
                  <td className="px-2 py-1.5 text-[#667085]">
                    {p.predefined ? "Predefined" : "Custom"}
                  </td>
                  <td className="px-2 py-1.5">
                    <StatusBadge
                      status={p.action === "ALLOW" ? "healthy" : "offline"}
                      label={p.action}
                    />
                  </td>
                  <td className="px-2 py-1.5 font-mono text-[11px]">
                    {p.protocol ?? "all"} · {p.ip_version ?? "BOTH"}
                  </td>
                  <td className="px-2 py-1.5">{p.logging ? "Enabled" : "Off"}</td>
                  <td className="px-2 py-1.5">
                    <StatusBadge status={p.enabled ? "up" : "not_configured"} label={p.enabled ? "Active" : "Disabled"} />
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
