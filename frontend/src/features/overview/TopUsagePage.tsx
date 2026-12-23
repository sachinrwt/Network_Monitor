import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  FileSearch,
  Info,
  Lock,
  RefreshCw,
  Table2,
  X,
} from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { DualMetricChart } from "@/components/charts/DualMetricChart";
import { MetricCard } from "@/components/charts/MetricCard";
import {
  CategoryShareDonut,
  OTHER_SERIES_COLOR,
  StackedAppTimeSeriesChart,
  TOP_USAGE_PALETTE,
  TopUserHorizontalBars,
  UserAppMixDonut,
  UserSparklineBar,
} from "@/components/charts/TopUsageCharts";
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
import { bytesToMb, formatBytesToMb } from "@/lib/formatters";
import { canViewTopUsageUsers } from "@/lib/permissions";

const PRESET_RANGES = [
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
  { value: "30d", label: "30d" },
] as const;

function getMetricBytes(rx: number | null | undefined, tx: number | null | undefined, metric: "total" | "rx" | "tx") {
  if (metric === "rx") return rx ?? 0;
  if (metric === "tx") return tx ?? 0;
  return (rx ?? 0) + (tx ?? 0);
}

export function TopUsagePage() {
  const { siteId, useUtc, darkMode, managedDeviceId } = useGlobalFilters();
  const { user, can } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();

  const rangeParam = searchParams.get("range") || "24h";
  const fromParam = searchParams.get("from") || "";
  const toParam = searchParams.get("to") || "";
  const metricParam = (searchParams.get("metric") === "rx" || searchParams.get("metric") === "tx"
    ? searchParams.get("metric")
    : "total") as "total" | "rx" | "tx";
  const networkParam = searchParams.get("network") || "";
  const appParam = searchParams.get("app") || "";
  const clientParam = searchParams.get("client") || "";

  const [categoryFilter, setCategoryFilter] = useState("");
  const [appTableMode, setAppTableMode] = useState(false);
  const [userTableMode, setUserTableMode] = useState(false);
  const [customOpen, setCustomOpen] = useState(Boolean(fromParam && toParam));
  const [customFrom, setCustomFrom] = useState(fromParam ? fromParam.slice(0, 16) : "");
  const [customTo, setCustomTo] = useState(toParam ? toParam.slice(0, 16) : "");

  const canSeeUsers = canViewTopUsageUsers(user.role);
  const canInspectPackets = can("view_packet_headers") || can("manage_capture_policy");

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

  useEffect(() => {
    if (!canSeeUsers && clientParam) {
      updateParams({ client: null });
    }
  }, [canSeeUsers, clientParam]);

  const query = useQuery({
    queryKey: [
      "overview-top-usage",
      managedDeviceId,
      rangeParam,
      fromParam,
      toParam,
      metricParam,
      networkParam,
      appParam,
      clientParam,
      siteId,
      user.role,
    ],
    queryFn: () =>
      apiClient.getOverviewTopUsage({
        range: fromParam && toParam ? undefined : rangeParam,
        from: fromParam || undefined,
        to: toParam || undefined,
        metric: metricParam,
        network: networkParam || undefined,
        app: appParam || undefined,
        client: canSeeUsers ? clientParam || undefined : undefined,
        siteId,
        limit: 10,
      }),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const userDetailQuery = useQuery({
    queryKey: [
      "overview-top-usage-user-detail",
      managedDeviceId,
      clientParam,
      rangeParam,
      fromParam,
      toParam,
      metricParam,
      siteId,
    ],
    queryFn: () =>
      apiClient.getOverviewTopUsageUserDetail(clientParam, {
        range: fromParam && toParam ? undefined : rangeParam,
        from: fromParam || undefined,
        to: toParam || undefined,
        metric: metricParam,
        siteId,
      }),
    enabled: Boolean(clientParam && canSeeUsers),
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Top Applications & Users" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load top usage."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;
  const meta = query.data?.meta;

  const visibleApps = (data?.applications ?? []).filter(
    (a) => !categoryFilter || a.category === categoryFilter
  );
  const top10AppsShare = (data?.applications ?? []).reduce((s, a) => s + a.share_pct, 0);
  const top10UsersShare = (data?.users ?? []).reduce((s, u) => s + u.share_pct, 0);
  const totalBytes =
    data?.totals.bytes_rx !== null &&
    data?.totals.bytes_rx !== undefined &&
    data?.totals.bytes_tx !== null &&
    data?.totals.bytes_tx !== undefined
      ? getMetricBytes(data.totals.bytes_rx, data.totals.bytes_tx, metricParam)
      : null;

  const usersList = data?.users ?? [];
  const matrix = data?.user_app_matrix;
  const maxMatrixVal = matrix
    ? Math.max(1, ...matrix.bytes.flat())
    : 1;

  const selectedUserDetail = userDetailQuery.data?.data;
  const hourHeatmapDays = selectedUserDetail
    ? [...new Set(selectedUserDetail.hour_heatmap.map((h) => h.day))]
    : [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Top Applications & Users"
        description="Ten busiest applications and ten most active clients with duration-attributed timelines, category mix, and WAN flow coverage."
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
              onClick={() => query.refetch()}
              disabled={query.isFetching}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
              Refresh
            </button>
          </div>
        }
      />

      {/* 1. Controls Bar */}
      <section
        aria-label="Top usage controls"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D0D5DD] bg-white p-3 shadow-sm dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950"
            role="group"
            aria-label="Top usage time range"
          >
            {PRESET_RANGES.map((r) => {
              const active = !fromParam && !toParam && rangeParam === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => {
                    setCustomOpen(false);
                    updateParams({ range: r.value, from: null, to: null });
                  }}
                  aria-pressed={active}
                  className={`rounded px-2.5 py-1 text-xs font-medium ${
                    active
                      ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                      : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400"
                  }`}
                >
                  {r.label}
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setCustomOpen((v) => !v)}
              aria-pressed={Boolean(fromParam && toParam)}
              className={`rounded px-2.5 py-1 text-xs font-medium ${
                fromParam && toParam
                  ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                  : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400"
              }`}
            >
              Custom
            </button>
          </div>

          <div
            className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950"
            role="group"
            aria-label="Ranking metric"
          >
            {(["total", "rx", "tx"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => updateParams({ metric: m })}
                aria-pressed={metricParam === m}
                className={`rounded px-2.5 py-1 text-xs font-medium ${
                  metricParam === m
                    ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                    : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400"
                }`}
              >
                {m === "total" ? "Total" : m === "rx" ? "Download" : "Upload"}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by network or VLAN"
            value={networkParam}
            onChange={(e) => updateParams({ network: e.target.value || null })}
            className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">All Networks / VLANs</option>
            {(data?.networks ?? []).map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
                {n.vlan_id !== null ? ` (VLAN ${n.vlan_id})` : ""}
              </option>
            ))}
          </select>
        </div>

        {/* Active cross-filter chips */}
        {(appParam || clientParam || categoryFilter) && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {appParam ? (
              <button
                type="button"
                onClick={() => updateParams({ app: null })}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-[#155EEF] hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
              >
                App: {appParam} <X className="h-3 w-3" />
              </button>
            ) : null}
            {categoryFilter ? (
              <button
                type="button"
                onClick={() => setCategoryFilter("")}
                className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-1 font-medium text-[#155EEF] hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
              >
                Category: {categoryFilter} <X className="h-3 w-3" />
              </button>
            ) : null}
            {clientParam ? (
              <button
                type="button"
                onClick={() => updateParams({ client: null })}
                className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 font-medium text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
              >
                User: {usersList.find((u) => u.client_id === clientParam)?.name ?? clientParam}{" "}
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
        )}

        {customOpen ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!customFrom || !customTo) return;
              const isoFrom = new Date(customFrom).toISOString();
              const isoTo = new Date(customTo).toISOString();
              updateParams({ from: isoFrom, to: isoTo, range: null });
            }}
            className="flex w-full flex-wrap items-end gap-2 border-t border-slate-100 pt-2 text-xs dark:border-slate-800"
          >
            <label>
              <span className="mb-1 block text-[11px] text-[#667085]">From</span>
              <input
                type="datetime-local"
                aria-label="Custom start time"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="rounded border border-[#D0D5DD] px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label>
              <span className="mb-1 block text-[11px] text-[#667085]">To</span>
              <input
                type="datetime-local"
                aria-label="Custom end time"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="rounded border border-[#D0D5DD] px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <button
              type="submit"
              className="rounded bg-[#155EEF] px-3 py-1 text-xs font-medium text-white hover:bg-[#124EC9]"
            >
              Apply Custom Range
            </button>
          </form>
        ) : null}
      </section>

      {data?.resolution === "hourly_rollup" ? (
        <DataQualityBanner
          state="partial"
          detail="Showing 90-day Hourly Rollups (hourly resolution) because the selected window extends past raw flow retention."
        />
      ) : null}

      {/* 2. Summary Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <MetricCard
          title={`Total Traffic (${metricParam.toUpperCase()})`}
          value={totalBytes !== null ? formatBytesToMb(totalBytes) : "Not collected"}
          subtitle="Decimal MB (1 MB = 1,000,000 B)"
          quality={totalBytes === null ? "not_collected" : "ok"}
        />
        <MetricCard
          title="Top 10 Apps Share"
          value={data && data.applications.length > 0 ? `${top10AppsShare.toFixed(1)}%` : "Not collected"}
          subtitle={
            data?.other_applications
              ? `Other: ${formatBytesToMb(getMetricBytes(data.other_applications.bytes_rx, data.other_applications.bytes_tx, metricParam))} (${data.other_applications.share_pct}%)`
              : undefined
          }
          quality={data && data.applications.length > 0 ? "ok" : "not_collected"}
        />
        <MetricCard
          title="Top 10 Users Share"
          value={
            !canSeeUsers || data?.users_restricted
              ? "Restricted"
              : data && usersList.length > 0
                ? `${top10UsersShare.toFixed(1)}%`
                : "Not collected"
          }
          subtitle={
            !canSeeUsers || data?.users_restricted
              ? "Requires Investigator / Admin"
              : data?.other_users
                ? `Other: ${formatBytesToMb(getMetricBytes(data.other_users.bytes_rx, data.other_users.bytes_tx, metricParam))} (${data.other_users.share_pct}%)`
                : undefined
          }
          quality={
            !canSeeUsers || data?.users_restricted
              ? "permission_denied"
              : usersList.length > 0
                ? "ok"
                : "not_collected"
          }
        />
        <MetricCard
          title="Flow Coverage"
          value={
            data?.coverage.flow_coverage_pct !== null && data?.coverage.flow_coverage_pct !== undefined
              ? `${data.coverage.flow_coverage_pct}%`
              : "Not collected"
          }
          subtitle={
            data?.coverage.flow_bytes !== null &&
            data?.coverage.flow_bytes !== undefined &&
            data?.coverage.wan_bytes !== null &&
            data?.coverage.wan_bytes !== undefined
              ? `${formatBytesToMb(data.coverage.flow_bytes)} / ${formatBytesToMb(data.coverage.wan_bytes)} WAN`
              : "Awaiting matching WAN & flow samples"
          }
          quality={
            data?.coverage.flow_coverage_pct !== null && data?.coverage.flow_coverage_pct !== undefined
              ? "ok"
              : "not_collected"
          }
        />
        <MetricCard
          title="Data Source"
          value={
            data?.resolution === "flow"
              ? "Raw Flows"
              : data?.resolution === "hourly_rollup"
                ? "Hourly Rollups"
                : "Unavailable"
          }
          subtitle={
            data ? `Bucket: ${Math.round(data.bucket_seconds / 60)}m` : undefined
          }
          quality={data?.resolution === "unavailable" ? "not_collected" : "ok"}
        />
      </div>

      {!data || data.resolution === "unavailable" ? (
        <EmptyState
          title="Top Applications & Users: Not collected"
          description="No traffic flow records or hourly rollups exist for this site and time range."
        />
      ) : (
        <>
          {/* 3. Top 10 Applications Section */}
          <section
            aria-label="Top 10 Applications"
            className="space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
                  Top 10 Applications
                </h2>
                <p className="text-xs text-[#667085] dark:text-slate-400">
                  Click any application bar or category to cross-filter Users (clients) below.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAppTableMode((v) => !v)}
                aria-pressed={appTableMode}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
              >
                <Table2 className="h-3.5 w-3.5" />
                {appTableMode ? "View charts" : "View as table"}
              </button>
            </div>

            {!appTableMode ? (
              <div className="grid gap-4 lg:grid-cols-3">
                {/* Application Ranking Bars */}
                <div className="space-y-2 rounded-md border border-slate-100 p-3 dark:border-slate-800">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#667085]">
                    Application Ranking
                  </h3>
                  <div className="space-y-2">
                    {visibleApps.map((a, idx) => {
                      const val = getMetricBytes(a.bytes_rx, a.bytes_tx, metricParam);
                      const maxAppVal = Math.max(
                        1,
                        ...visibleApps.map((x) => getMetricBytes(x.bytes_rx, x.bytes_tx, metricParam))
                      );
                      const selected = appParam === a.name || appParam === String(a.app_id ?? "");
                      const color = TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length];
                      return (
                        <button
                          key={`${a.app_id ?? a.name}-${idx}`}
                          type="button"
                          onClick={() =>
                            updateParams({ app: selected ? null : a.name })
                          }
                          aria-pressed={selected}
                          aria-label={`Filter by application ${a.name}: ${formatBytesToMb(val)} (${a.share_pct}%)`}
                          className={`w-full rounded p-1.5 text-left text-xs transition-colors ${
                            selected
                              ? "bg-blue-50 ring-1 ring-[#155EEF] dark:bg-blue-950/40"
                              : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                          }`}
                        >
                          <div className="mb-1 flex items-center justify-between gap-2">
                            <span className="truncate font-medium">
                              #{idx + 1} {a.name}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums">
                              {formatBytesToMb(val)} ({a.share_pct}%)
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.max(4, (val / maxAppVal) * 100)}%`,
                                backgroundColor: color,
                              }}
                            />
                          </div>
                          {a.top_sites &&
                          a.top_sites.length > 0 &&
                          /^(ssl\/tls|unknown \/ unclassified|http protocol over tls ssl|quic|tls)$/i.test(
                            a.name
                          ) ? (
                            <div className="mt-1 truncate text-[11px] text-[#667085] dark:text-slate-400">
                              Sites:{" "}
                              {a.top_sites
                                .slice(0, 4)
                                .map((s) => `${s.site} (${formatBytesToMb(s.bytes_total)})`)
                                .join(" · ")}
                            </div>
                          ) : null}
                        </button>
                      );
                    })}
                    {data.other_applications.share_pct > 0 ? (
                      <div className="flex items-center justify-between px-1.5 pt-1 text-[11px] text-[#667085] tabular-nums">
                        <span className="flex items-center gap-1.5">
                          <span
                            className="h-2 w-2 rounded-sm"
                            style={{ backgroundColor: OTHER_SERIES_COLOR }}
                          />
                          Other applications
                        </span>
                        <span>
                          {formatBytesToMb(
                            getMetricBytes(
                              data.other_applications.bytes_rx,
                              data.other_applications.bytes_tx,
                              metricParam
                            )
                          )}{" "}
                          ({data.other_applications.share_pct}%)
                        </span>
                      </div>
                    ) : null}
                  </div>
                </div>

                {/* Category Share Donut */}
                <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                    Category Share
                  </h3>
                  <CategoryShareDonut
                    applications={data.applications}
                    otherAppBytes={getMetricBytes(
                      data.other_applications.bytes_rx,
                      data.other_applications.bytes_tx,
                      metricParam
                    )}
                    metric={metricParam}
                    darkMode={darkMode}
                    selectedCategory={categoryFilter}
                    onSelectCategory={(cat) =>
                      setCategoryFilter((prev) => (prev === cat ? "" : cat))
                    }
                  />
                </div>

                {/* Application Usage Over Time */}
                <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                    Application Usage Over Time (MB)
                  </h3>
                  <StackedAppTimeSeriesChart
                    buckets={data.app_series.buckets}
                    series={data.app_series.series}
                    useUtc={useUtc}
                    darkMode={darkMode}
                  />
                </div>
              </div>
            ) : null}

            {/* Exact Applications Table */}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Rank</th>
                    <th className="py-2 pr-3">Application</th>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 pr-3 text-right">Download</th>
                    <th className="py-2 pr-3 text-right">Upload</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 pr-3 text-right">Share %</th>
                    <th className="py-2 pr-3 text-right">Flows</th>
                    <th className="py-2 pr-3 text-right">Blocked</th>
                    <th className="py-2 text-right">Clients</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {visibleApps.map((app, idx) => (
                    <tr key={`${app.app_id ?? app.name}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="py-2 pr-3 font-mono tabular-nums">#{idx + 1}</td>
                      <td className="py-2 pr-3">
                        <Link
                          to={`/traffic/applications?app=${encodeURIComponent(app.name)}`}
                          className="font-medium text-[#155EEF] hover:underline"
                        >
                          {app.name}
                        </Link>
                      </td>
                      <td className="py-2 pr-3 text-[#667085]">{app.category}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatBytesToMb(app.bytes_rx)}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{formatBytesToMb(app.bytes_tx)}</td>
                      <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                        {formatBytesToMb(app.bytes_rx + app.bytes_tx)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">{app.share_pct}%</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{app.flows.toLocaleString()}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{app.blocked_flows}</td>
                      <td className="py-2 text-right tabular-nums">{app.clients}</td>
                    </tr>
                  ))}
                  {data.other_applications.share_pct > 0 ? (
                    <tr className="bg-slate-50/70 text-[#667085] dark:bg-slate-950/50">
                      <td className="py-2 pr-3">—</td>
                      <td className="py-2 pr-3 font-medium">Other Applications</td>
                      <td className="py-2 pr-3">Remaining</td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatBytesToMb(data.other_applications.bytes_rx)}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {formatBytesToMb(data.other_applications.bytes_tx)}
                      </td>
                      <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                        {formatBytesToMb(
                          data.other_applications.bytes_rx + data.other_applications.bytes_tx
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {data.other_applications.share_pct}%
                      </td>
                      <td className="py-2 pr-3 text-right">—</td>
                      <td className="py-2 pr-3 text-right">—</td>
                      <td className="py-2 text-right">—</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </section>

          {/* 4. Top 10 Users (clients) Section */}
          <section
            aria-label="Top 10 Users"
            className="space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="flex items-center gap-1.5 text-base font-semibold text-[#172B4D] dark:text-slate-100">
                  Users (clients)
                  <span
                    title="A user corresponds to a UniFi client device. A person using a laptop and a phone appears twice until owner grouping is configured."
                    aria-label="Users represent UniFi client devices"
                    className="inline-flex cursor-help text-[#667085]"
                  >
                    <Info className="h-3.5 w-3.5" />
                  </span>
                </h2>
                <p className="text-xs text-[#667085] dark:text-slate-400">
                  Ten most active client devices. Select a user bar, timeline, or heatmap cell to inspect details.
                </p>
              </div>
              {canSeeUsers && !data.users_restricted ? (
                <button
                  type="button"
                  onClick={() => setUserTableMode((v) => !v)}
                  aria-pressed={userTableMode}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
                >
                  <Table2 className="h-3.5 w-3.5" />
                  {userTableMode ? "View charts" : "View as table"}
                </button>
              ) : null}
            </div>

            {!canSeeUsers || data.users_restricted ? (
              <div className="flex items-center gap-3 rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
                <Lock className="h-5 w-5 shrink-0" />
                <div>
                  <p className="font-semibold">Per-user analytics restricted</p>
                  <p className="mt-0.5 opacity-90">
                    Top Applications remain visible for all Overview roles. User (client) rankings, timelines, and matrices require Investigator or Administrator access.
                  </p>
                </div>
              </div>
            ) : usersList.length === 0 ? (
              <EmptyState
                title="Users (clients): Not collected"
                description="No client traffic records matched the active filters in this window."
              />
            ) : (
              <>
                {!userTableMode ? (
                  <div className="space-y-4">
                    <div className="grid gap-4 lg:grid-cols-2">
                      {/* Horizontal Stacked Bars */}
                      <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                          User Ranking (Download vs Upload)
                        </h3>
                        <TopUserHorizontalBars
                          users={usersList}
                          selectedClientId={clientParam}
                          onSelectUser={(cid) =>
                            updateParams({ client: clientParam === cid ? null : cid })
                          }
                        />
                      </div>

                      {/* User Activity Timelines (small multiples) */}
                      <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                          User Activity Timelines (Shared Axis)
                        </h3>
                        <div className="space-y-2">
                          {(data.user_series?.series ?? []).map((us, idx) => {
                            const selected = clientParam === us.client_id;
                            const totalU = us.bytes.reduce((a, b) => a + b, 0);
                            return (
                              <button
                                key={us.client_id}
                                type="button"
                                onClick={() =>
                                  updateParams({ client: selected ? null : us.client_id })
                                }
                                aria-pressed={selected}
                                aria-label={`Inspect timeline for ${us.name ?? us.client_id}`}
                                className={`grid w-full grid-cols-[130px_1fr_76px] items-center gap-2 rounded p-1.5 text-left text-xs transition-colors ${
                                  selected
                                    ? "bg-blue-50 ring-1 ring-[#155EEF] dark:bg-blue-950/40"
                                    : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                                }`}
                              >
                                <span className="truncate font-medium">
                                  {us.name ?? us.client_id}
                                </span>
                                <UserSparklineBar
                                  values={us.bytes}
                                  color={TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length]}
                                />
                                <span className="text-right font-mono text-[11px] tabular-nums">
                                  {formatBytesToMb(totalU)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    {/* User x Application Heatmap */}
                    {matrix && matrix.users.length > 0 && matrix.apps.length > 0 ? (
                      <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                          User × Application Heatmap (Click cell to cross-filter)
                        </h3>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse text-left text-[11px]">
                            <thead>
                              <tr>
                                <th className="sticky left-0 z-10 bg-white py-1.5 pr-3 font-semibold text-[#667085] dark:bg-slate-900">
                                  User (client)
                                </th>
                                {matrix.apps.map((a) => (
                                  <th
                                    key={a.appKey ?? a.name}
                                    className="min-w-[88px] px-1.5 py-1.5 text-center font-medium text-[#667085]"
                                  >
                                    <span className="block truncate max-w-[96px]" title={a.name}>
                                      {a.name}
                                    </span>
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {matrix.users.map((u, ui) => (
                                <tr key={u.client_id}>
                                  <td className="sticky left-0 z-10 bg-white py-1.5 pr-3 font-medium dark:bg-slate-900">
                                    <span className="block truncate max-w-[140px]">{u.name}</span>
                                  </td>
                                  {matrix.apps.map((a, ai) => {
                                    const val = matrix.bytes[ui]?.[ai] ?? 0;
                                    const intensity = val > 0 ? Math.max(0.15, val / maxMatrixVal) : 0;
                                    const cellSelected =
                                      clientParam === u.client_id && appParam === a.name;
                                    return (
                                      <td key={`${u.client_id}-${a.appKey ?? a.name}`} className="p-0.5 text-center">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateParams({
                                              client: u.client_id,
                                              app: a.name,
                                            })
                                          }
                                          aria-label={`${u.name} using ${a.name}: ${formatBytesToMb(val)}`}
                                          title={`${u.name} × ${a.name}: ${formatBytesToMb(val)}`}
                                          style={{
                                            backgroundColor:
                                              intensity > 0
                                                ? `rgba(0, 114, 178, ${intensity.toFixed(2)})`
                                                : undefined,
                                          }}
                                          className={`w-full rounded px-1.5 py-1.5 font-mono text-[10px] tabular-nums transition-colors ${
                                            intensity > 0.55
                                              ? "text-white"
                                              : "text-[#172B4D] dark:text-slate-200"
                                          } ${
                                            cellSelected
                                              ? "ring-2 ring-[#E69F00]"
                                              : "hover:ring-1 hover:ring-[#155EEF]"
                                          } ${intensity === 0 ? "bg-slate-50 dark:bg-slate-950 text-[#667085]" : ""}`}
                                        >
                                          {val > 0 ? `${(bytesToMb(val) ?? 0).toFixed(1)}` : "—"}
                                        </button>
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Exact Users Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                      <tr>
                        <th className="py-2 pr-3">Rank</th>
                        <th className="py-2 pr-3">User (Client)</th>
                        <th className="py-2 pr-3">Network</th>
                        <th className="py-2 pr-3 text-right">Download</th>
                        <th className="py-2 pr-3 text-right">Upload</th>
                        <th className="py-2 pr-3 text-right">Total</th>
                        <th className="py-2 pr-3 text-right">Share %</th>
                        <th className="py-2 pr-3 text-right">Flows</th>
                        <th className="py-2 pr-3 text-right">Blocked</th>
                        <th className="py-2">Top Application</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {usersList.map((u, idx) => (
                        <tr
                          key={u.client_id}
                          className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                            clientParam === u.client_id ? "bg-blue-50/50 dark:bg-blue-950/20" : ""
                          }`}
                        >
                          <td className="py-2 pr-3 font-mono tabular-nums">#{idx + 1}</td>
                          <td className="py-2 pr-3">
                            <Link
                              to={`/traffic/clients/${encodeURIComponent(u.client_id)}`}
                              className="font-medium text-[#155EEF] hover:underline"
                            >
                              {u.name}
                            </Link>
                            {u.ip ? (
                              <span className="ml-1.5 font-mono text-[10px] text-[#667085]">
                                {u.ip}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2 pr-3 text-[#667085]">{u.network ?? "Not collected"}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatBytesToMb(u.bytes_rx)}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{formatBytesToMb(u.bytes_tx)}</td>
                          <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                            {formatBytesToMb(u.bytes_rx + u.bytes_tx)}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">{u.share_pct}%</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{u.flows.toLocaleString()}</td>
                          <td className="py-2 pr-3 text-right tabular-nums">{u.blocked_flows}</td>
                          <td className="py-2">{u.top_app || "—"}</td>
                        </tr>
                      ))}
                      {data.other_users && data.other_users.share_pct > 0 ? (
                        <tr className="bg-slate-50/70 text-[#667085] dark:bg-slate-950/50">
                          <td className="py-2 pr-3">—</td>
                          <td className="py-2 pr-3 font-medium">Other Users</td>
                          <td className="py-2 pr-3">Remaining</td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatBytesToMb(data.other_users.bytes_rx)}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {formatBytesToMb(data.other_users.bytes_tx)}
                          </td>
                          <td className="py-2 pr-3 text-right font-semibold tabular-nums">
                            {formatBytesToMb(
                              data.other_users.bytes_rx + data.other_users.bytes_tx
                            )}
                          </td>
                          <td className="py-2 pr-3 text-right tabular-nums">
                            {data.other_users.share_pct}%
                          </td>
                          <td className="py-2 pr-3 text-right">—</td>
                          <td className="py-2 pr-3 text-right">—</td>
                          <td className="py-2">—</td>
                        </tr>
                      ) : null}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* 5. Selected User Panel (inline on desktop, closeable slide-over on mobile) */}
          {canSeeUsers && clientParam ? (
            <section
              aria-label="Selected user panel"
              className="fixed inset-y-0 right-0 z-40 w-full max-w-2xl overflow-y-auto border-l border-[#D0D5DD] bg-white p-5 shadow-2xl md:static md:max-w-none md:rounded-lg md:border md:shadow-sm dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="mb-4 flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#155EEF]">
                    Selected User (Client)
                  </div>
                  <h2 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
                    {selectedUserDetail?.user?.name ?? clientParam}
                  </h2>
                  {selectedUserDetail?.user ? (
                    <p className="font-mono text-xs text-[#667085]">
                      {selectedUserDetail.user.ip ?? "No IP"} · {selectedUserDetail.user.mac}
                      {selectedUserDetail.user.network ? ` · ${selectedUserDetail.user.network}` : ""}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    to={`/traffic/clients/${encodeURIComponent(clientParam)}`}
                    className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium text-[#155EEF] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950"
                  >
                    Client Traffic Details →
                  </Link>
                  {canInspectPackets ? (
                    <Link
                      to="/live/packets"
                      className="inline-flex items-center gap-1 rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                    >
                      <FileSearch className="h-3.5 w-3.5" /> Analyse traffic
                    </Link>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => updateParams({ client: null })}
                    aria-label="Close selected user panel"
                    className="rounded p-1.5 text-[#667085] hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {userDetailQuery.isLoading ? (
                <p className="py-6 text-xs text-[#667085]">Loading selected user traffic analytics...</p>
              ) : !selectedUserDetail || !selectedUserDetail.user ? (
                <EmptyState
                  title="Selected user unavailable"
                  description="No traffic records matched this client in the active window."
                />
              ) : (
                <div className="space-y-4">
                  <div className="grid gap-4 lg:grid-cols-3">
                    <div className="rounded-md border border-slate-100 p-3 lg:col-span-2 dark:border-slate-800">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                        Selected User Traffic Over Time (MB)
                      </h3>
                      <DualMetricChart
                        timestamps={selectedUserDetail.buckets}
                        series={[
                          {
                            name: "Download (MB)",
                            color: "#0072B2",
                            data: selectedUserDetail.series.bytes_rx.map((b) =>
                              Number((bytesToMb(b) ?? 0).toFixed(2))
                            ),
                          },
                          {
                            name: "Upload (MB)",
                            color: "#009E73",
                            data: selectedUserDetail.series.bytes_tx.map((b) =>
                              Number((bytesToMb(b) ?? 0).toFixed(2))
                            ),
                          },
                        ]}
                        unitSuffix=" MB"
                        height={210}
                        useUtc={useUtc}
                        darkMode={darkMode}
                      />
                    </div>

                    <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                        User Application Mix
                      </h3>
                      <UserAppMixDonut
                        appMix={selectedUserDetail.app_mix}
                        metric={metricParam}
                        onSelectApp={(name) => updateParams({ app: name })}
                      />
                    </div>
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    {/* Hour-of-day activity heatmap */}
                    <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                        Hour-of-Day Activity (UTC)
                      </h3>
                      {hourHeatmapDays.length === 0 ? (
                        <p className="text-xs text-[#667085]">Not collected</p>
                      ) : (
                        <div className="overflow-x-auto space-y-1.5 text-[10px]">
                          {hourHeatmapDays.map((day) => {
                            const maxHourBytes = Math.max(
                              1,
                              ...selectedUserDetail.hour_heatmap.map((h) => h.total_bytes)
                            );
                            return (
                              <div key={day} className="flex items-center gap-1.5">
                                <span className="w-20 shrink-0 font-mono text-[#667085]">{day}</span>
                                <div className="grid flex-1 grid-cols-12 gap-0.5 sm:[grid-template-columns:repeat(24,minmax(0,1fr))]">
                                  {Array.from({ length: 24 }, (_, hr) => {
                                    const entry = selectedUserDetail.hour_heatmap.find(
                                      (h) => h.day === day && h.hour === hr
                                    );
                                    const val = entry?.total_bytes ?? 0;
                                    const alpha = val > 0 ? Math.max(0.2, val / maxHourBytes) : 0;
                                    return (
                                      <div
                                        key={hr}
                                        title={`${day} ${String(hr).padStart(2, "0")}:00 UTC — ${formatBytesToMb(val)}`}
                                        style={{
                                          backgroundColor:
                                            alpha > 0
                                              ? `rgba(0, 158, 115, ${alpha.toFixed(2)})`
                                              : undefined,
                                        }}
                                        className={`h-4 rounded-sm ${
                                          alpha === 0 ? "bg-slate-100 dark:bg-slate-800" : ""
                                        }`}
                                      />
                                    );
                                  })}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Top Destinations */}
                    <div className="rounded-md border border-slate-100 p-3 dark:border-slate-800">
                      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#667085]">
                        Top Destinations ({selectedUserDetail.top_destinations.length})
                      </h3>
                      {selectedUserDetail.top_destinations.length === 0 ? (
                        <p className="text-xs text-[#667085]">
                          {selectedUserDetail.resolution === "hourly_rollup"
                            ? "Destination domains are summarized only in raw flow windows."
                            : "No destination domains recorded for this client."}
                        </p>
                      ) : (
                        <div className="max-h-48 overflow-auto">
                          <table className="w-full text-left text-xs">
                            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                              <tr>
                                <th className="py-1.5 pr-2">Destination</th>
                                <th className="py-1.5 pr-2 text-right">Volume</th>
                                <th className="py-1.5 text-right">Blocked</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                              {selectedUserDetail.top_destinations.map((dest) => (
                                <tr key={dest.destination}>
                                  <td className="py-1.5 pr-2 font-mono text-[11px]">
                                    {dest.destination}
                                  </td>
                                  <td className="py-1.5 pr-2 text-right tabular-nums">
                                    {formatBytesToMb(dest.bytes_rx + dest.bytes_tx)}
                                  </td>
                                  <td className="py-1.5 text-right tabular-nums">
                                    {dest.blocked_flows > 0 ? (
                                      <StatusBadge status="offline" label={String(dest.blocked_flows)} />
                                    ) : (
                                      "0"
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
