import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Plus, Search, X } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { PageHeader } from "@/components/layout/AppShell";
import {
  DataQualityBanner,
  EmptyState,
  ErrorState,
} from "@/components/status/StatusBadges";
import { DataTable } from "@/components/tables/DataTable";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatBytes } from "@/lib/formatters";
import type { ApplicationTrafficRow, CategoryTrafficRow, HistoryRange } from "@/types/network";

const RANGES: HistoryRange[] = ["15m", "1h", "6h", "24h", "7d", "30d"];
const TABLE_PAGE_SIZE = 15;

export function ApplicationsPage() {
  const { siteId, managedDeviceId } = useGlobalFilters();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedAppQuery = (searchParams.get("app") || searchParams.get("search") || "").trim();

  const [range, setRange] = useState<HistoryRange>("1h");
  const [catalogSearch, setCatalogSearch] = useState(selectedAppQuery);
  const [newDomain, setNewDomain] = useState("");
  const [newAppName, setNewAppName] = useState("");
  const [newCategory, setNewCategory] = useState("Healthcare / Clinical");
  const [formError, setFormError] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["traffic-applications", managedDeviceId, range, siteId, catalogSearch],
    queryFn: () => apiClient.getApplicationTraffic(range, siteId, catalogSearch),
    enabled: Boolean(managedDeviceId),
  });

  const promoteMut = useMutation({
    mutationFn: (payload: { domain_pattern: string; app_name: string; category_name: string }) =>
      apiClient.createCustomAppRule(payload),
    onSuccess: () => {
      setNewDomain("");
      setNewAppName("");
      setFormError(null);
      queryClient.invalidateQueries({ queryKey: ["traffic-applications"] });
      queryClient.invalidateQueries({ queryKey: ["dashboard-top-apps"] });
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "Failed to save custom domain rule.");
    },
  });

  const clearSelectedApp = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("app");
      next.delete("search");
      return next;
    });
  };

  if (query.isError) {
    const msg =
      query.error instanceof Error ? query.error.message : "Failed to load application analysis.";
    return (
      <div>
        <PageHeader title="Application & Category Analysis" />
        <ErrorState message={msg} onRetry={() => query.refetch()} />
      </div>
    );
  }

  const data = query.data?.data;
  const allApplications = data?.applications ?? [];
  const allCategories = data?.categories ?? [];

  const selectedNeedle = selectedAppQuery.toLowerCase();
  const matchedApplications = selectedNeedle
    ? allApplications.filter(
        (app) =>
          app.app_name.toLowerCase().includes(selectedNeedle) ||
          (app.category_name ?? "").toLowerCase().includes(selectedNeedle) ||
          (app.sample_domains ?? []).some((d) => d.toLowerCase().includes(selectedNeedle))
      )
    : allApplications;

  const focusedAppRecord =
    allApplications.find((a) => a.app_name.toLowerCase() === selectedNeedle) ??
    matchedApplications[0] ??
    null;

  const appColumns: ColumnDef<ApplicationTrafficRow, unknown>[] = [
    {
      accessorKey: "app_name",
      header: "Application",
      cell: ({ row }) => {
        const app = row.original;
        return (
          <div className="min-w-0">
            <div className="font-medium text-[#172B4D] dark:text-slate-100">{app.app_name}</div>
            {app.category_name || (app.sample_domains && app.sample_domains.length > 0) ? (
              <div className="mt-0.5 text-[10px] text-[#667085] dark:text-slate-400">
                {app.category_name ? <span>{app.category_name}</span> : null}
                {app.sample_domains && app.sample_domains.length > 0 ? (
                  <span className="ml-1 font-mono">
                    · {app.sample_domains.slice(0, 3).join(", ")}
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      },
    },
    {
      accessorKey: "rx_bytes",
      header: "Download",
      cell: ({ row }) => formatBytes(row.original.rx_bytes),
    },
    {
      accessorKey: "tx_bytes",
      header: "Upload",
      cell: ({ row }) => formatBytes(row.original.tx_bytes),
    },
    {
      accessorKey: "total_bytes",
      header: "Total",
      cell: ({ row }) => (
        <span className="font-semibold">{formatBytes(row.original.total_bytes)}</span>
      ),
    },
  ];

  const categoryColumns: ColumnDef<CategoryTrafficRow, unknown>[] = [
    {
      accessorKey: "category_name",
      header: "Category",
      cell: ({ row }) => (
        <span className="font-medium text-[#172B4D] dark:text-slate-100">
          {row.original.category_name}
        </span>
      ),
    },
    {
      accessorKey: "rx_bytes",
      header: "Download",
      cell: ({ row }) => formatBytes(row.original.rx_bytes),
    },
    {
      accessorKey: "tx_bytes",
      header: "Upload",
      cell: ({ row }) => formatBytes(row.original.tx_bytes),
    },
    {
      accessorKey: "total_bytes",
      header: "Total",
      cell: ({ row }) => (
        <span className="font-semibold">{formatBytes(row.original.total_bytes)}</span>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Application & Category Analysis"
        description="Custom domain rules, application usage (15 per page), category breakdown, and DPI reference catalog."
        actions={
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
        }
      />

      {/* Focused Application State when navigated from Dashboard Top Applications */}
      {selectedAppQuery ? (
        <section
          aria-label="Selected application filter"
          className="rounded-lg border border-blue-200 bg-blue-50/50 p-4 shadow-sm dark:border-blue-900 dark:bg-blue-950/20"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#155EEF]">
                Selected Application Filter
              </div>
              <h2 className="mt-0.5 text-base font-semibold text-[#172B4D] dark:text-slate-100">
                {selectedAppQuery}
              </h2>
              {focusedAppRecord ? (
                <p className="mt-1 text-xs text-[#667085] tabular-nums dark:text-slate-300">
                  {focusedAppRecord.category_name ? `${focusedAppRecord.category_name} · ` : ""}
                  Total: {formatBytes(focusedAppRecord.total_bytes)} (
                  {formatBytes(focusedAppRecord.rx_bytes)} ↓ ·{" "}
                  {formatBytes(focusedAppRecord.tx_bytes)} ↑)
                  {focusedAppRecord.sample_domains?.length
                    ? ` · Domains: ${focusedAppRecord.sample_domains.slice(0, 3).join(", ")}`
                    : ""}
                </p>
              ) : (
                <p className="mt-1 text-xs text-[#667085] dark:text-slate-400">
                  No usage rows matched &ldquo;{selectedAppQuery}&rdquo; in the selected {range} window.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={clearSelectedApp}
              className="inline-flex items-center gap-1 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <X className="h-3.5 w-3.5" /> Clear filter
            </button>
          </div>
        </section>
      ) : null}

      {/* Custom Domain Application Rules — placed prominently first before usage tables */}
      {data ? (
        <section
          aria-label="Custom Domain Application Rules"
          className="rounded-lg border border-[#155EEF]/30 bg-white p-4 shadow-sm dark:border-blue-900/60 dark:bg-slate-900"
        >
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                Custom Domain Application Rules
              </h2>
              <p className="text-xs text-[#667085] dark:text-slate-400">
                Promote internal or clinical domains (such as sceh.eyesmartemr.in) out of generic SSL/TLS into dedicated Applications without double-counting.
              </p>
            </div>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newDomain.trim()) {
                setFormError("Please enter a domain pattern.");
                return;
              }
              promoteMut.mutate({
                domain_pattern: newDomain.trim(),
                app_name: newAppName.trim() || newDomain.trim(),
                category_name: newCategory.trim() || "Custom Applications",
              });
            }}
            className="mb-3 flex flex-wrap items-center gap-2 text-xs"
          >
            <input
              type="text"
              aria-label="Domain pattern"
              value={newDomain}
              onChange={(e) => setNewDomain(e.target.value)}
              placeholder="Domain (e.g. apisprod.nha.gov.in)"
              className="min-w-[180px] flex-1 rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              aria-label="Display App Name"
              value={newAppName}
              onChange={(e) => setNewAppName(e.target.value)}
              placeholder="Display App Name"
              className="min-w-[160px] flex-1 rounded border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <input
              type="text"
              aria-label="Category name"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              placeholder="Category"
              className="w-44 rounded border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <button
              type="submit"
              disabled={promoteMut.isPending}
              className="inline-flex items-center gap-1 rounded bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add App Rule
            </button>
          </form>
          {formError ? (
            <p className="mb-2 text-xs text-red-600 dark:text-red-400">{formError}</p>
          ) : null}
          <div className="flex flex-wrap gap-2 text-xs">
            {(data.custom_apps ?? []).map((c) => (
              <div
                key={c.rule_id}
                className="inline-flex items-center gap-2 rounded border border-slate-200 bg-slate-50 px-2.5 py-1 dark:border-slate-800 dark:bg-slate-950"
              >
                <span className="font-mono font-medium text-[#155EEF]">{c.domain_pattern}</span>
                <span>→</span>
                <span className="font-semibold">{c.app_name}</span>
                <span className="text-[11px] text-[#667085]">({c.category_name})</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {data && !data.usage_available ? (
        <DataQualityBanner
          state="not_collected"
          detail={
            data.reason ??
            "Application and category traffic counters are not available through current Official Integration API."
          }
        />
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section
          aria-label="Application Traffic Usage"
          className="space-y-3 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Application Traffic Usage</h2>
            <span className="text-[11px] text-[#667085] tabular-nums dark:text-slate-400">
              {matchedApplications.length} apps · {TABLE_PAGE_SIZE} per page
            </span>
          </div>
          {!data || allApplications.length === 0 ? (
            <EmptyState
              title="Application traffic: Not collected"
              description="Only collected application counters are displayed. Official Integration API v1 does not expose stat/sitedpi or stat/stadpi counters."
            />
          ) : (
            <DataTable
              data={matchedApplications}
              columns={appColumns}
              pageSize={TABLE_PAGE_SIZE}
              searchPlaceholder="Filter applications..."
              emptyTitle="No matching applications"
              emptyDescription="Try clearing the application filter or widening the time range."
            />
          )}
        </section>

        <section
          aria-label="Category Traffic Usage"
          className="space-y-3 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Category Traffic Usage</h2>
            <span className="text-[11px] text-[#667085] tabular-nums dark:text-slate-400">
              {allCategories.length} categories · {TABLE_PAGE_SIZE} per page
            </span>
          </div>
          {!data || allCategories.length === 0 ? (
            <EmptyState
              title="Category traffic: Not collected"
              description="Only collected category counters are displayed. No synthetic category charts are rendered."
            />
          ) : (
            <DataTable
              data={allCategories}
              columns={categoryColumns}
              pageSize={TABLE_PAGE_SIZE}
              searchPlaceholder="Filter categories..."
              emptyTitle="No matching categories"
              emptyDescription="Try clearing your category filter or widening the time range."
            />
          )}
        </section>
      </div>

      {/* Websites & Domains Usage */}
      {data && data.websites && data.websites.length > 0 ? (
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3">
            <h2 className="text-sm font-semibold">Top Websites & Domains ({data.websites.length})</h2>
            <p className="text-xs text-[#667085]">
              Observed destination hostnames classified across SSL/TLS, QUIC, HTTP, and application flows.
            </p>
          </div>
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  <th className="px-2 py-1.5">Website / Domain</th>
                  <th className="px-2 py-1.5">Application</th>
                  <th className="px-2 py-1.5 text-right">Clients</th>
                  <th className="px-2 py-1.5 text-right">Download</th>
                  <th className="px-2 py-1.5 text-right">Upload</th>
                  <th className="px-2 py-1.5 text-right">Total</th>
                  <th className="px-2 py-1.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {data.websites.map((w) => {
                  const alreadyCustom = (data.custom_apps ?? []).some(
                    (c) => c.domain_pattern.toLowerCase() === w.domain.toLowerCase()
                  );
                  return (
                    <tr key={w.domain}>
                      <td className="px-2 py-1.5 font-mono font-medium">{w.domain}</td>
                      <td className="px-2 py-1.5 text-[#667085]">
                        {w.app_name || "Unknown"}
                        {w.category_name ? ` (${w.category_name})` : ""}
                      </td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{w.client_count}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatBytes(w.rx_bytes)}</td>
                      <td className="px-2 py-1.5 text-right tabular-nums">{formatBytes(w.tx_bytes)}</td>
                      <td className="px-2 py-1.5 text-right font-semibold tabular-nums">
                        {formatBytes(w.total_bytes)}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        {alreadyCustom ? (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                            Tracked as App
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={promoteMut.isPending}
                            onClick={() =>
                              promoteMut.mutate({
                                domain_pattern: w.domain,
                                app_name: w.domain,
                                category_name: "Custom Applications",
                              })
                            }
                            className="rounded border border-[#155EEF]/40 px-2 py-0.5 text-[10px] font-medium text-[#155EEF] hover:bg-blue-50 dark:hover:bg-blue-950/30"
                          >
                            Promote to App
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {/* Synced DPI Reference Catalog from /integration/v1/dpi/* */}
      {data ? (
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">
                UniFi DPI Reference Catalog ({data.catalog.category_count} categories ·{" "}
                {data.catalog.application_count} applications)
              </h2>
              <p className="text-xs text-[#667085]">
                Synced from Official Integration API `/dpi/categories` and `/dpi/applications` (definitions only, no traffic volume).
              </p>
            </div>
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[#667085]" />
              <input
                type="search"
                aria-label="Search DPI applications"
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="Search DPI applications..."
                className="w-full rounded-md border border-[#D0D5DD] bg-white py-1 pl-8 pr-3 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 text-xs">
            <div>
              <h3 className="mb-1.5 font-semibold text-[#667085]">Categories</h3>
              <div className="max-h-56 overflow-y-auto rounded border border-slate-100 p-2 dark:border-slate-800">
                {data.catalog.categories.map((c) => (
                  <div
                    key={c.id}
                    className="flex justify-between border-b border-slate-50 py-1 last:border-0 dark:border-slate-800/60"
                  >
                    <span>{c.name}</span>
                    <span className="font-mono text-[#667085]">#{c.id}</span>
                  </div>
                ))}
              </div>
            </div>
            <div>
              <h3 className="mb-1.5 font-semibold text-[#667085]">Applications (showing up to 100)</h3>
              <div className="max-h-56 overflow-y-auto rounded border border-slate-100 p-2 dark:border-slate-800">
                {data.catalog.applications.map((a) => (
                  <div
                    key={a.id}
                    className="flex justify-between border-b border-slate-50 py-1 last:border-0 dark:border-slate-800/60"
                  >
                    <span>{a.name}</span>
                    <span className="font-mono text-[#667085]">#{a.id}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
