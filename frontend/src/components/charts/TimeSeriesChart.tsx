import { useEffect, useRef } from "react";
import * as echarts from "echarts";
import { formatBitsPerSec, formatTimestamp } from "@/lib/formatters";
import type { ThroughputPoint } from "@/types/network";

export function TimeSeriesChart({
  data,
  height = 260,
  useUtc = false,
  darkMode = false,
  selectedTimestamp = null,
  onSelectPoint,
}: {
  data: ThroughputPoint[];
  height?: number;
  useUtc?: boolean;
  darkMode?: boolean;
  selectedTimestamp?: string | null;
  onSelectPoint?: (point: ThroughputPoint) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const dataRef = useRef<ThroughputPoint[]>(data);
  const onSelectRef = useRef(onSelectPoint);

  dataRef.current = data;
  onSelectRef.current = onSelectPoint;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // jsdom in unit tests does not implement canvas/getContext cleanly; guard initialization.
    try {
      const instance = echarts.init(el);
      chartRef.current = instance;

      instance.on("click", (params: { dataIndex?: number }) => {
        if (typeof params.dataIndex === "number" && onSelectRef.current) {
          const pt = dataRef.current[params.dataIndex];
          if (pt) onSelectRef.current(pt);
        }
      });

      const observer = new ResizeObserver(() => {
        instance.resize();
      });
      observer.observe(el);

      return () => {
        observer.disconnect();
        try {
          instance.dispose();
        } catch {
          // Ignore disposal errors in non-canvas test environments.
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
    const interactive = Boolean(onSelectPoint);

    try {
      chart.setOption({
        animation: false,
        tooltip: {
          trigger: "axis",
          valueFormatter: (val: unknown) => formatBitsPerSec(Number(val)),
        },
        legend: {
          data: ["Download (RX)", "Upload (TX)"],
          top: 0,
          textStyle: { color: textColor, fontSize: 12 },
        },
        grid: { left: 64, right: 20, top: 34, bottom: 28 },
        xAxis: {
          type: "category",
          data: data.map((d) => formatTimestamp(d.timestamp, useUtc)),
          axisLabel: { color: textColor, fontSize: 11 },
          axisLine: { lineStyle: { color: splitLineColor } },
        },
        yAxis: {
          type: "value",
          axisLabel: {
            color: textColor,
            fontSize: 11,
            formatter: (val: number) => formatBitsPerSec(val),
          },
          splitLine: { lineStyle: { color: splitLineColor } },
        },
        series: [
          {
            name: "Download (RX)",
            type: "line",
            showSymbol: interactive,
            symbolSize: (_val: unknown, params: { dataIndex: number }) =>
              data[params.dataIndex]?.timestamp === selectedTimestamp ? 10 : 5,
            smooth: 0.2,
            lineStyle: { width: 2, color: "#155EEF" },
            areaStyle: { color: "rgba(21, 94, 239, 0.12)" },
            data: data.map((d) => d.rx_bps),
          },
          {
            name: "Upload (TX)",
            type: "line",
            showSymbol: interactive,
            symbolSize: (_val: unknown, params: { dataIndex: number }) =>
              data[params.dataIndex]?.timestamp === selectedTimestamp ? 10 : 5,
            smooth: 0.2,
            lineStyle: { width: 2, color: "#12B76A" },
            areaStyle: { color: "rgba(18, 183, 106, 0.08)" },
            data: data.map((d) => d.tx_bps),
          },
        ],
      });
    } catch {
      // Ignore render errors in non-canvas test environments.
    }
  }, [data, useUtc, darkMode, selectedTimestamp, onSelectPoint]);

  const recentBuckets = onSelectPoint && data.length > 0 ? data.slice(-6).reverse() : [];

  return (
    <div>
      <div
        ref={containerRef}
        style={{ height }}
        className={`w-full ${onSelectPoint ? "cursor-pointer" : ""}`}
        aria-label="Network throughput time series chart"
      />
      {recentBuckets.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
          <span className="text-[#667085] dark:text-slate-400">
            Click chart point or quick bucket to investigate:
          </span>
          {recentBuckets.map((pt) => {
            const active = selectedTimestamp === pt.timestamp;
            return (
              <button
                key={pt.timestamp}
                type="button"
                onClick={() => onSelectPoint?.(pt)}
                className={`rounded border px-2 py-0.5 font-mono transition-colors ${
                  active
                    ? "border-[#155EEF] bg-blue-50 text-[#155EEF] dark:border-blue-500 dark:bg-blue-950/40 dark:text-blue-300"
                    : "border-slate-200 bg-slate-50 text-[#667085] hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                }`}
              >
                {formatTimestamp(pt.timestamp, useUtc)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
