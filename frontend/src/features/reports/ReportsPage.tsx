import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText, Printer } from "lucide-react";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { ErrorState } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import {
  formatBytesToMb,
  formatReportColumnLabel,
  formatTimestamp,
  isReportByteKey,
  sumRawReportBytes,
} from "@/lib/formatters";
import type { HistoryRange } from "@/types/network";

const REPORT_TYPES = [
  { value: "wan_summary", label: "WAN Bandwidth History Summary" },
  { value: "top_traffic", label: "Top Applications Traffic Report" },
  { value: "top_clients", label: "Top Clients Traffic & VLAN Report" },
  { value: "device_inventory", label: "Device Inventory & Firmware Health" },
  { value: "security_blocked", label: "Blocked Traffic & Destinations Report" },
  { value: "firewall_policies", label: "Zone Firewall Policies Audit" },
];

export function ReportsPage() {
  const { siteId, useUtc, managedDeviceId } = useGlobalFilters();
  const [reportType, setReportType] = useState("top_traffic");
  const [reportRange, setReportRange] = useState<HistoryRange>("24h");
  const [exportErr, setExportErr] = useState<string | null>(null);

  const query = useQuery({
    queryKey: ["report-preview", managedDeviceId, reportType, reportRange, siteId],
    queryFn: () => apiClient.generateReport(reportType, reportRange, siteId),
    enabled: Boolean(managedDeviceId),
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Reports" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to generate report."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const report = query.data?.data;
  const rows = report?.rows ?? [];
  const columns = report?.columns ?? [];
  const hasByteColumns = columns.some((c) => isReportByteKey(c.key));
  const rawRxSum = hasByteColumns ? sumRawReportBytes(rows, "rx_bytes") : null;
  const rawTxSum = hasByteColumns ? sumRawReportBytes(rows, "tx_bytes") : null;
  const rawTotalColSum = hasByteColumns ? sumRawReportBytes(rows, "total_bytes") : null;
  const rawCombinedTotal =
    rawTotalColSum !== null
      ? rawTotalColSum
      : rawRxSum !== null || rawTxSum !== null
        ? (rawRxSum ?? 0) + (rawTxSum ?? 0)
        : null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Operational & Security Reports"
        description="Generate, preview, print, and export formula-safe CSV reports (byte volumes reported in decimal MB: 1 MB = 1,000,000 bytes)."
        actions={
          <div className="flex items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <Printer className="h-3.5 w-3.5" /> Print / PDF
            </button>
            <button
              type="button"
              onClick={() =>
                apiClient
                  .downloadReportCsv(reportType, reportRange, siteId)
                  .catch((e) => setExportErr(e instanceof Error ? e.message : "Download failed"))
              }
              className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
            >
              <Download className="h-3.5 w-3.5" /> Download CSV
            </button>
          </div>
        }
      />

      {exportErr ? (
        <div className="rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {exportErr}
        </div>
      ) : null}

      {/* Controls */}
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[#D0D5DD] bg-white p-4 dark:border-slate-800 dark:bg-slate-900 print:hidden">
        <label className="text-xs">
          <span className="mb-1 block text-[11px] text-[#667085]">Report Dataset</span>
          <select
            aria-label="Report Dataset"
            value={reportType}
            onChange={(e) => setReportType(e.target.value)}
            className="rounded border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            {REPORT_TYPES.map((rt) => (
              <option key={rt.value} value={rt.value}>
                {rt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="text-xs">
          <span className="mb-1 block text-[11px] text-[#667085]">Time Range</span>
          <select
            aria-label="Report Time Range"
            value={reportRange}
            onChange={(e) => setReportRange(e.target.value as HistoryRange)}
            className="rounded border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="15m">15m</option>
            <option value="1h">1h</option>
            <option value="6h">6h</option>
            <option value="24h">24h</option>
            <option value="7d">7d</option>
            <option value="30d">30d</option>
          </select>
        </label>
      </div>

      {/* Summary KPI Cards (totals computed from raw bytes before rounding to MB) */}
      {report && hasByteColumns ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <MetricCard
            title="Report Rows"
            value={String(report.row_count)}
            subtitle={`Window: ${reportRange}`}
          />
          <MetricCard
            title="Total Download (MB)"
            value={formatBytesToMb(rawRxSum)}
            subtitle="Decimal MB (1 MB = 1,000,000 B)"
            quality={rawRxSum === null ? "not_collected" : "ok"}
          />
          <MetricCard
            title="Total Upload (MB)"
            value={formatBytesToMb(rawTxSum)}
            subtitle="Decimal MB (1 MB = 1,000,000 B)"
            quality={rawTxSum === null ? "not_collected" : "ok"}
          />
          <MetricCard
            title="Total Traffic (MB)"
            value={formatBytesToMb(rawCombinedTotal)}
            subtitle="Summed from raw bytes"
            quality={rawCombinedTotal === null ? "not_collected" : "ok"}
          />
        </div>
      ) : null}

      {/* Report Preview Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#155EEF]" />
            <h2 className="text-sm font-semibold">
              {REPORT_TYPES.find((r) => r.value === reportType)?.label ?? reportType}
            </h2>
          </div>
          {report ? (
            <span className="text-xs text-[#667085] tabular-nums">
              {report.row_count} rows · Generated {formatTimestamp(report.generated_at_utc, useUtc)}
            </span>
          ) : null}
        </div>

        {!report || report.rows.length === 0 ? (
          <p className="py-6 text-xs text-[#667085]">
            No records available in SQLite for this report and time window.
          </p>
        ) : (
          <div className="max-h-[480px] overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 border-b border-[#D0D5DD] bg-slate-50 text-[#667085] dark:border-slate-800 dark:bg-slate-950">
                <tr>
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      className={`px-2.5 py-2 ${isReportByteKey(c.key) ? "text-right" : ""}`}
                    >
                      {formatReportColumnLabel(c)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((row, idx) => (
                  <tr key={idx}>
                    {columns.map((c) => {
                      const rawVal = row[c.key];
                      const isByteCol = isReportByteKey(c.key);
                      return (
                        <td
                          key={c.key}
                          className={`px-2.5 py-1.5 font-mono text-[11px] tabular-nums ${
                            isByteCol ? "text-right" : ""
                          }`}
                        >
                          {isByteCol
                            ? formatBytesToMb(
                                typeof rawVal === "number" ? rawVal : null,
                                2,
                                true
                              )
                            : rawVal === null || rawVal === undefined
                              ? "Not collected"
                              : String(rawVal)}
                        </td>
                      );
                    })}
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
