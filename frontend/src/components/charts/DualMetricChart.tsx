import { useEffect, useRef } from "react";
import * as echarts from "echarts";
import { formatTimestamp } from "@/lib/formatters";

export interface DualChartSeries {
  name: string;
  color: string;
  data: Array<number | null>;
}

export function DualMetricChart({
  timestamps,
  series,
  unitSuffix = "",
  height = 250,
  useUtc = false,
  darkMode = false,
  yMax,
}: {
  timestamps: string[];
  series: DualChartSeries[];
  unitSuffix?: string;
  height?: number;
  useUtc?: boolean;
  darkMode?: boolean;
  yMax?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    try {
      const instance = echarts.init(el);
      chartRef.current = instance;
      const observer = new ResizeObserver(() => instance.resize());
      observer.observe(el);
      return () => {
        observer.disconnect();
        try {
          instance.dispose();
        } catch {
          // ignore in non-canvas tests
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
            val === null || val === undefined ? "Not collected" : `${val}${unitSuffix}`,
        },
        legend: {
          data: series.map((s) => s.name),
          top: 0,
          textStyle: { color: textColor, fontSize: 12 },
        },
        grid: { left: 52, right: 20, top: 34, bottom: 28 },
        xAxis: {
          type: "category",
          data: timestamps.map((t) => formatTimestamp(t, useUtc)),
          axisLabel: { color: textColor, fontSize: 11 },
          axisLine: { lineStyle: { color: splitLineColor } },
        },
        yAxis: {
          type: "value",
          max: yMax,
          axisLabel: {
            color: textColor,
            fontSize: 11,
            formatter: (val: number) => `${val}${unitSuffix}`,
          },
          splitLine: { lineStyle: { color: splitLineColor } },
        },
        series: series.map((s) => ({
          name: s.name,
          type: "line",
          showSymbol: timestamps.length <= 2,
          smooth: 0.2,
          connectNulls: false,
          lineStyle: { width: 2, color: s.color },
          itemStyle: { color: s.color },
          data: s.data,
        })),
      });
    } catch {
      // ignore in non-canvas tests
    }
  }, [timestamps, series, unitSuffix, useUtc, darkMode, yMax]);

  return (
    <div
      ref={containerRef}
      style={{ height }}
      className="w-full"
      aria-label="Historical metric trend chart"
    />
  );
}
