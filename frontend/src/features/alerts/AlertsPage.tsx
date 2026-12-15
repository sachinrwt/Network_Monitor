import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { PageHeader } from "@/components/layout/AppShell";
import { SeverityBadge, StatusBadge } from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { formatTimestamp } from "@/lib/formatters";
import type { AlertItem } from "@/types/network";

export function AlertsPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const { user, can } = useAuth();
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const alertsQuery = useQuery({
    queryKey: ["alerts", managedDeviceId],
    queryFn: () => apiClient.getAlerts(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 15_000,
  });

  const rulesQuery = useQuery({
    queryKey: ["alert-rules", managedDeviceId],
    queryFn: () => apiClient.getAlertRules(),
    enabled: Boolean(managedDeviceId),
  });

  const canManage = can("manage_alerts") || can("manage_users");

  const handleStatusChange = async (
    id: string,
    status: "open" | "acknowledged" | "resolved"
  ) => {
    setUpdatingId(id);
    try {
      await apiClient.updateAlertStatus(id, status, user.name);
      await alertsQuery.refetch();
    } finally {
      setUpdatingId(null);
    }
  };

  const handleToggleRule = async (ruleId: string, currentEnabled: number) => {
    await apiClient.updateAlertRule({ rule_id: ruleId, enabled: currentEnabled !== 1 });
    await rulesQuery.refetch();
  };

  const columns: ColumnDef<AlertItem, unknown>[] = [
    {
      accessorKey: "severity",
      header: "Severity",
      cell: ({ row }) => <SeverityBadge severity={row.original.severity} />,
    },
    {
      accessorKey: "title",
      header: "Title",
      cell: ({ row }) => <span className="font-medium">{row.original.title}</span>,
    },
    { accessorKey: "rule", header: "Rule" },
    {
      accessorKey: "affected_target",
      header: "Affected Target",
      cell: ({ row }) => <span className="font-mono">{row.original.affected_target}</span>,
    },
    {
      accessorKey: "status",
      header: "Status",
      cell: ({ row }) => (
        <StatusBadge
          status={
            row.original.status === "resolved"
              ? "healthy"
              : row.original.status === "acknowledged"
                ? "stale"
                : "offline"
          }
          label={row.original.status}
        />
      ),
    },
    {
      accessorKey: "owner",
      header: "Owner",
      cell: ({ row }) => row.original.owner ?? "Unassigned",
    },
    {
      accessorKey: "last_seen",
      header: "Last Seen",
      cell: ({ row }) => formatTimestamp(row.original.last_seen, useUtc),
    },
    {
      id: "actions",
      header: "Actions",
      cell: ({ row }) =>
        canManage ? (
          <div className="flex gap-1.5">
            {row.original.status === "open" ? (
              <button
                type="button"
                disabled={updatingId === row.original.id}
                onClick={() => handleStatusChange(row.original.id, "acknowledged")}
                className="rounded border border-[#D0D5DD] px-2 py-0.5 text-[11px] hover:bg-slate-50 dark:border-slate-700"
              >
                Acknowledge
              </button>
            ) : null}
            {row.original.status !== "resolved" ? (
              <button
                type="button"
                disabled={updatingId === row.original.id}
                onClick={() => handleStatusChange(row.original.id, "resolved")}
                className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                Resolve
              </button>
            ) : null}
          </div>
        ) : (
          <span className="text-[11px] text-[#667085]">Read-only</span>
        ),
    },
  ];

  const rules = rulesQuery.data?.data ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Security & Network Alerts"
        description="Evaluated alert rules (device offline, high CPU, blocked flow spikes) with workflow tracking."
      />

      <DataTable
        data={alertsQuery.data?.data ?? []}
        columns={columns}
        searchPlaceholder="Filter alerts by title, target, rule, or owner..."
      />

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">Alert Detection Rules ({rules.length})</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Rule</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Threshold</th>
                <th className="py-2 pr-3">Window</th>
                <th className="py-2 pr-3">Severity</th>
                <th className="py-2 pr-3">Enabled</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {rules.map((r) => (
                <tr key={r.rule_id}>
                  <td className="py-2 pr-3 font-medium">{r.name}</td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{r.metric_type}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.threshold_value}</td>
                  <td className="py-2 pr-3 tabular-nums">{r.window_minutes}m</td>
                  <td className="py-2 pr-3">
                    <SeverityBadge severity={r.severity} />
                  </td>
                  <td className="py-2 pr-3">
                    <button
                      type="button"
                      disabled={!canManage}
                      onClick={() => handleToggleRule(r.rule_id, r.enabled)}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        r.enabled === 1
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      {r.enabled === 1 ? "Enabled" : "Disabled"}
                    </button>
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
