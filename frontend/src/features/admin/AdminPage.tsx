import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Database, Server, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes, formatTimestamp } from "@/lib/formatters";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";
import { ROLE_LABELS, ROLE_PERMISSIONS, type Role } from "@/lib/permissions";

export function AdminPage() {
  const { useUtc, managedDevices } = useGlobalFilters();

  const query = useQuery({
    queryKey: ["admin-overview"],
    queryFn: () => apiClient.getAdminOverview(),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Administration & Governance" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load governance overview."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;

  return (
    <div className="space-y-5">
      <PageTabs tabs={ADMIN_SECTION_TABS} />
      <PageHeader
        title="Administration & Governance"
        description="Collector cadences, storage & retention quotas, RBAC permission boundaries, and packet capture audit events."
        actions={
          <Link
            to="/admin/devices"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Server className="h-3.5 w-3.5 text-[#155EEF]" /> Manage Controllers ({managedDevices.length})
          </Link>
        }
      />

      {/* Retention & Storage KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">SQLite Database Size</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {data?.db_size_bytes !== null && data?.db_size_bytes !== undefined
              ? formatBytes(data.db_size_bytes)
              : "In-Memory"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">WAL/SQLite local history store</div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Flow Retention Policy</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {data ? `${data.retention_policies.traffic_flows_days} days` : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            Max rows: {data ? data.retention_policies.traffic_flows_max_rows.toLocaleString() : "—"}
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">PCAP Storage Usage</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">
            {data ? formatBytes(data.capture_storage_bytes) : "—"}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            Quota: {data ? formatBytes(data.retention_policies.packet_captures_max_bytes) : "—"} (
            {data?.retention_policies.packet_captures_days ?? 14}d)
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Credential Trust Boundary</div>
          <div className="mt-1 text-base font-bold text-emerald-700 dark:text-emerald-400">
            Server-Side Only
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            API keys & local passwords never sent to browser
          </div>
        </div>
      </div>

      {/* Collectors & Table Counts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 text-sm font-semibold">Scheduled Background Collectors</h2>
          <div className="space-y-2 text-xs">
            {(data?.collectors ?? []).map((c) => (
              <div key={c.id} className="flex items-center justify-between rounded border border-slate-100 p-2.5 dark:border-slate-800">
                <div>
                  <div className="font-medium">{c.name}</div>
                  <div className="font-mono text-[11px] text-[#667085]">Cadence: every {c.interval_sec}s</div>
                </div>
                <StatusBadge status={c.running ? "healthy" : "offline"} label={c.running ? "Running" : "Stopped"} />
              </div>
            ))}
          </div>
        </section>

        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
            <Database className="h-4 w-4 text-[#155EEF]" /> Persisted SQLite Table Volumes
          </h2>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {Object.entries(data?.table_counts ?? {}).map(([table, count]) => (
              <div key={table} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1.5 dark:bg-slate-950">
                <span className="font-mono text-[11px]">{table}</span>
                <span className="font-semibold tabular-nums">{count.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      {/* Role Permission Matrix */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
          <ShieldCheck className="h-4 w-4 text-[#155EEF]" /> RBAC Separation of Duties Matrix
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-1.5 pr-3">Role</th>
                <th className="py-1.5">Granted Permissions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(Object.keys(ROLE_PERMISSIONS) as Role[]).map((role) => (
                <tr key={role}>
                  <td className="py-2 pr-3 font-medium">{ROLE_LABELS[role]}</td>
                  <td className="py-2 font-mono text-[11px] text-[#667085]">
                    {ROLE_PERMISSIONS[role].join(", ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Capture & Governance Audit Log */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">Packet Capture & Governance Audit Log</h2>
        {(data?.audit_events ?? []).length === 0 ? (
          <p className="py-3 text-xs text-[#667085]">No packet capture audit events recorded yet.</p>
        ) : (
          <div className="max-h-64 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-1.5 pr-3">Timestamp</th>
                  <th className="py-1.5 pr-3">Action</th>
                  <th className="py-1.5 pr-3">Actor</th>
                  <th className="py-1.5 pr-3">Session</th>
                  <th className="py-1.5">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data?.audit_events.map((ev) => (
                  <tr key={ev.audit_id}>
                    <td className="py-1.5 pr-3 font-mono text-[11px] text-[#667085]">
                      {formatTimestamp(ev.created_at_utc, useUtc)}
                    </td>
                    <td className="py-1.5 pr-3 font-semibold">{ev.action}</td>
                    <td className="py-1.5 pr-3">{ev.actor}</td>
                    <td className="py-1.5 pr-3 font-mono text-[11px]">{ev.session_id ?? "—"}</td>
                    <td className="py-1.5 text-[#667085]">{ev.detail ?? "—"}</td>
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
