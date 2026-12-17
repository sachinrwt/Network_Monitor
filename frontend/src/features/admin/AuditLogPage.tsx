import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { PageTabs } from "@/components/layout/PageTabs";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";

export function AuditLogPage() {
  const { can } = useAuth();
  const isAdmin = can("view_audit");

  const [actionFilter, setActionFilter] = useState("");
  const [resultFilter, setResultFilter] = useState("");
  const [search, setSearch] = useState("");
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);

  const logsQuery = useQuery({
    queryKey: ["phase15-audit", actionFilter, resultFilter, search],
    queryFn: () =>
      apiClient.getAuditLogs({
        action: actionFilter || undefined,
        result: resultFilter || undefined,
        search: search || undefined,
        limit: 100,
      }),
  });

  const handleVerifyChain = async () => {
    const res = await apiClient.verifyAuditChain();
    setVerifyMsg(
      res.data.ok
        ? `Hash chain verified (${res.data.checked} rows intact).`
        : `Chain break detected at row #${res.data.broken_id}.`
    );
  };

  return (
    <div className="space-y-5">
      {isAdmin ? <PageTabs tabs={ADMIN_SECTION_TABS} /> : null}

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
              {isAdmin ? "Tamper-Evident Audit Log" : "My Activity"}
            </h1>
            <p className="text-xs text-[#667085] dark:text-slate-400">
              {isAdmin
                ? "Append-only SHA-256 hash-chained log of authentication, changes, and access events."
                : "Your recorded actions and change confirmations."}
            </p>
          </div>
          {isAdmin ? (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handleVerifyChain()}
                className="rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                Verify Hash Chain
              </button>
              <a
                href={apiClient.getAuditExportUrl({
                  action: actionFilter || undefined,
                  result: resultFilter || undefined,
                  search: search || undefined,
                })}
                className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
              >
                Export CSV
              </a>
            </div>
          ) : null}
        </div>

        {verifyMsg ? (
          <div className="mt-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            {verifyMsg}
          </div>
        ) : null}

        <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
          <input
            type="text"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder="Filter action (e.g. login_success)"
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <select
            value={resultFilter}
            onChange={(e) => setResultFilter(e.target.value)}
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">All results</option>
            <option value="success">success</option>
            <option value="failure">failure</option>
            <option value="denied">denied</option>
            <option value="cancelled">cancelled</option>
            <option value="expired">expired</option>
          </select>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search target or username"
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Timestamp (UTC)</th>
                <th className="py-2 pr-3">User</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Target</th>
                <th className="py-2 pr-3">Device</th>
                <th className="py-2 pr-3">Result</th>
                <th className="py-2">Hash</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(logsQuery.data?.data?.entries ?? []).map((row: any) => (
                <tr key={row.id}>
                  <td className="py-2 pr-3 tabular-nums">{row.id}</td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{row.ts}</td>
                  <td className="py-2 pr-3">{row.username} ({row.role})</td>
                  <td className="py-2 pr-3 font-medium">{row.action}</td>
                  <td className="py-2 pr-3">{row.target_id || "—"}</td>
                  <td className="py-2 pr-3">{row.device_id || "—"}</td>
                  <td className="py-2 pr-3">{row.result}</td>
                  <td className="py-2 font-mono text-[10px] text-[#667085]">
                    {String(row.row_hash || "").slice(0, 12)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
