import { useEffect, useRef } from "react";
import * as echarts from "echarts";
import { bytesToMb, formatBytesToMb, formatTimestamp } from "@/lib/formatters";
import type { OverviewTopUsageApp, OverviewTopUsageUser } from "@/types/network";

// Color-blind-safe Okabe-Ito extended palette + muted slate for "Other"
export const TOP_USAGE_PALETTE = [
  "#0072B2",
  "#E69F00",
  "#009E73",
  "#CC79A7",
  "#56B4E9",
  "#D55E00",
  "#F0E442",
  "#332288",
  "#882255",
  "#44AA99",
];
export const OTHER_SERIES_COLOR = "#94A3B8";

export function CategoryShareDonut({
  applications,
  otherAppBytes,
  metric,
  darkMode = false,
  selectedCategory,
  onSelectCategory,
}: {
  applications: OverviewTopUsageApp[];
  otherAppBytes: number;
  metric: "total" | "rx" | "tx";
  darkMode?: boolean;
  selectedCategory?: string;
  onSelectCategory?: (category: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  const catTotals = new Map<string, number>();
  for (const a of applications) {
    const val = metric === "rx" ? a.bytes_rx : metric === "tx" ? a.bytes_tx : a.bytes_rx + a.bytes_tx;
    catTotals.set(a.category || "Uncategorized", (catTotals.get(a.category || "Uncategorized") ?? 0) + val);
  }
  const catEntries = [...catTotals.entries()]
    .map(([name, bytes]) => ({ name, bytes }))
    .sort((a, b) => b.bytes - a.bytes);
  if (otherAppBytes > 0) {
    catEntries.push({ name: "Other", bytes: otherAppBytes });
  }

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    try {
      const inst = echarts.init(el);
      chartRef.current = inst;
      const ro = new ResizeObserver(() => inst.resize());
      ro.observe(el);
      return () => {
        ro.disconnect();
        try {
          inst.dispose();
        } catch {
          // ignore
        }
        chartRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.setOption({
        animation: false,
        tooltip: {
          trigger: "item",
          formatter: (p: { name: string; value: number; percent: number }) =>
            `${p.name}: ${Number(p.value).toFixed(2)} MB (${p.percent}%)`,
        },
        series: [
          {
            type: "pie",
            radius: ["45%", "72%"],
            center: ["50%", "48%"],
            label: { show: false },
            data: catEntries.map((c, idx) => ({
              name: c.name,
              value: Number((bytesToMb(c.bytes) ?? 0).toFixed(2)),
              itemStyle: {
                color: c.name === "Other" ? OTHER_SERIES_COLOR : TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length],
              },
            })),
          },
        ],
      });
    } catch {
      // ignore in jsdom
    }
  }, [catEntries, darkMode]);

  const totalBytes = catEntries.reduce((s, c) => s + c.bytes, 0);

  return (
    <div className="space-y-3">
      <div ref={containerRef} style={{ height: 190 }} className="w-full" aria-label="Category share donut chart" />
      <div className="space-y-1 text-xs">
        {catEntries.map((c, idx) => {
          const share = totalBytes > 0 ? ((c.bytes / totalBytes) * 100).toFixed(1) : "0.0";
          const isOther = c.name === "Other";
          const isSelected = selectedCategory && selectedCategory === c.name;
          return (
            <button
              key={c.name}
              type="button"
              disabled={isOther || !onSelectCategory}
              onClick={() => !isOther && onSelectCategory?.(c.name)}
              aria-pressed={Boolean(isSelected)}
              className={`flex w-full items-center justify-between rounded px-2 py-1 text-left transition-colors ${
                isSelected
                  ? "bg-blue-50 font-semibold text-[#155EEF] dark:bg-blue-950/40 dark:text-blue-300"
                  : isOther
                    ? "cursor-default text-[#667085] dark:text-slate-400"
                    : "hover:bg-slate-50 dark:hover:bg-slate-800/60"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{
                    backgroundColor: isOther ? OTHER_SERIES_COLOR : TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length],
                  }}
                />
                <span className="truncate">{c.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {formatBytesToMb(c.bytes)} ({share}%)
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function StackedAppTimeSeriesChart({
  buckets,
  series,
  useUtc = false,
  darkMode = false,
  height = 240,
}: {
  buckets: string[];
  series: Array<{ app_id: number | null; name: string; bytes: number[] }>;
  useUtc?: boolean;
  darkMode?: boolean;
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    try {
      const inst = echarts.init(el);
      chartRef.current = inst;
      const ro = new ResizeObserver(() => inst.resize());
      ro.observe(el);
      return () => {
        ro.disconnect();
        try {
          inst.dispose();
        } catch {
          // ignore
        }
        chartRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    const textColor = darkMode ? "#CBD5E1" : "#667085";
    const splitLineColor = darkMode ? "#1E293B" : "#EEF2F6";

    try {
      chart.setOption({
        animation: false,
        tooltip: {
          trigger: "axis",
          valueFormatter: (val: unknown) =>
            typeof val === "number" ? `${val.toFixed(2)} MB` : "0.00 MB",
        },
        legend: {
          type: "scroll",
          top: 0,
          textStyle: { color: textColor, fontSize: 11 },
        },
        grid: { left: 58, right: 16, top: 38, bottom: 26 },
        xAxis: {
          type: "category",
          boundaryGap: false,
          data: buckets.map((b) => formatTimestamp(b, useUtc)),
          axisLabel: { color: textColor, fontSize: 10 },
          axisLine: { lineStyle: { color: splitLineColor } },
        },
        yAxis: {
          type: "value",
          axisLabel: {
            color: textColor,
            fontSize: 10,
            formatter: (v: number) => `${v} MB`,
          },
          splitLine: { lineStyle: { color: splitLineColor } },
        },
        series: series.map((s, idx) => {
          const color =
            s.name === "Other"
              ? OTHER_SERIES_COLOR
              : TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length];
          return {
            name: s.name,
            type: "line",
            stack: "apps",
            areaStyle: { opacity: 0.35 },
            showSymbol: false,
            lineStyle: { width: 1.5, color },
            itemStyle: { color },
            data: s.bytes.map((b) => Number((bytesToMb(b) ?? 0).toFixed(2))),
          };
        }),
      });
    } catch {
      // ignore in jsdom
    }
  }, [buckets, series, useUtc, darkMode]);

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className="w-full"
      aria-label="Application usage over time chart"
    />
  );
}

export function UserAppMixDonut({
  appMix,
  metric,
  onSelectApp,
}: {
  appMix: Array<{
    app_id: number | null;
    name: string;
    category: string;
    bytes_rx: number;
    bytes_tx: number;
    share_pct: number;
  }>;
  metric: "total" | "rx" | "tx";
  onSelectApp?: (appName: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    try {
      const inst = echarts.init(el);
      chartRef.current = inst;
      const ro = new ResizeObserver(() => inst.resize());
      ro.observe(el);
      return () => {
        ro.disconnect();
        try {
          inst.dispose();
        } catch {
          // ignore
        }
        chartRef.current = null;
      };
    } catch {
      return undefined;
    }
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    try {
      chart.setOption({
        animation: false,
        tooltip: {
          trigger: "item",
          formatter: (p: { name: string; value: number; percent: number }) =>
            `${p.name}: ${Number(p.value).toFixed(2)} MB (${p.percent}%)`,
        },
        series: [
          {
            type: "pie",
            radius: ["45%", "74%"],
            label: { show: false },
            data: appMix.map((a, idx) => ({
              name: a.name,
              value: Number(
                (
                  bytesToMb(
                    metric === "rx"
                      ? a.bytes_rx
                      : metric === "tx"
                        ? a.bytes_tx
                        : a.bytes_rx + a.bytes_tx
                  ) ?? 0
                ).toFixed(2)
              ),
              itemStyle: { color: TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length] },
            })),
          },
        ],
      });
    } catch {
      // ignore
    }
  }, [appMix, metric]);

  return (
    <div className="space-y-2">
      <div ref={containerRef} style={{ height: 150 }} className="w-full" aria-label="Selected user application mix chart" />
      <div className="space-y-1 text-xs">
        {appMix.map((a, idx) => {
          const val = metric === "rx" ? a.bytes_rx : metric === "tx" ? a.bytes_tx : a.bytes_rx + a.bytes_tx;
          return (
            <button
              key={`${a.app_id ?? a.name}-${idx}`}
              type="button"
              onClick={() => onSelectApp?.(a.name)}
              className="flex w-full items-center justify-between rounded px-2 py-1 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 shrink-0 rounded-sm"
                  style={{ backgroundColor: TOP_USAGE_PALETTE[idx % TOP_USAGE_PALETTE.length] }}
                />
                <span className="truncate font-medium text-[#155EEF]">{a.name}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {formatBytesToMb(val)} ({a.share_pct}%)
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function UserSparklineBar({
  values,
  color = "#0072B2",
}: {
  values: number[];
  color?: string;
}) {
  const maxVal = Math.max(1, ...values);
  return (
    <div className="flex h-8 items-end gap-0.5" aria-hidden="true">
      {values.map((v, i) => {
        const pct = Math.round((v / maxVal) * 100);
        return (
          <div
            key={i}
            className="flex-1 rounded-t-sm transition-all"
            style={{
              height: `${Math.max(v > 0 ? 12 : 4, pct)}%`,
              backgroundColor: v > 0 ? color : "#E2E8F0",
            }}
          />
        );
      })}
    </div>
  );
}

export function TopUserHorizontalBars({
  users,
  selectedClientId,
  onSelectUser,
}: {
  users: OverviewTopUsageUser[];
  selectedClientId?: string;
  onSelectUser: (clientId: string) => void;
}) {
  const maxBytes = Math.max(1, ...users.map((u) => u.bytes_rx + u.bytes_tx));

  return (
    <div className="space-y-2" role="list" aria-label="Top 10 users horizontal stacked bars">
      {users.map((u, idx) => {
        const rxPct = (u.bytes_rx / maxBytes) * 100;
        const txPct = (u.bytes_tx / maxBytes) * 100;
        const selected = selectedClientId === u.client_id;
        return (
          <button
            key={u.client_id}
            type="button"
            onClick={() => onSelectUser(u.client_id)}
            aria-pressed={selected}
            aria-label={`Select user ${u.name}: ${formatBytesToMb(u.bytes_rx + u.bytes_tx)} (${u.share_pct}%)`}
            className={`w-full rounded-md border p-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] ${
              selected
                ? "border-[#155EEF] bg-blue-50/70 dark:bg-blue-950/30"
                : "border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
            }`}
          >
            <div className="mb-1 flex items-center justify-between gap-2">
              <span className="truncate font-medium text-[#172B4D] dark:text-slate-100">
                #{idx + 1} {u.name}
                {u.network ? (
                  <span className="ml-1.5 text-[10px] font-normal text-[#667085]">
                    {u.network}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">
                {formatBytesToMb(u.bytes_rx + u.bytes_tx)} ({u.share_pct}%)
              </span>
            </div>
            <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
              <div
                style={{ width: `${rxPct}%`, backgroundColor: "#0072B2" }}
                title={`Download: ${formatBytesToMb(u.bytes_rx)}`}
              />
              <div
                style={{ width: `${txPct}%`, backgroundColor: "#009E73" }}
                title={`Upload: ${formatBytesToMb(u.bytes_tx)}`}
              />
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-[#667085] tabular-nums">
              <span>↓ {formatBytesToMb(u.bytes_rx)} · ↑ {formatBytesToMb(u.bytes_tx)}</span>
              <span>{u.top_app || "—"}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
