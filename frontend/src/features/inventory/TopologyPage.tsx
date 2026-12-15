import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import * as echarts from "echarts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import type { TopologyNodeTree, TopologyResponse } from "@/types/network";

function TreeNode({ node, depth = 0 }: { node: TopologyNodeTree; depth?: number }) {
  const [expanded, setExpanded] = useState(true);
  const hasChildren = node.children.length > 0;

  return (
    <div className={depth > 0 ? "ml-5 border-l border-slate-200 pl-3 dark:border-slate-700" : ""}>
      <div className="my-1.5 flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#D0D5DD] bg-white px-3 py-2 text-xs shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          {hasChildren ? (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-label={expanded ? "Collapse branch" : "Expand branch"}
              className="rounded p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            </button>
          ) : (
            <span className="inline-block w-4" />
          )}
          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase dark:bg-slate-800">
            {node.role}
          </span>
          <Link
            to={`/inventory/devices/${encodeURIComponent(node.device_id)}`}
            className="font-semibold text-[#155EEF] hover:underline"
          >
            {node.name}
          </Link>
          <span className="font-mono text-[11px] text-[#667085]">{node.ip_address ?? node.mac}</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {node.edge ? (
            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-[#667085] dark:border-slate-700 dark:bg-slate-950">
              {node.edge.source.toUpperCase()}
              {node.edge.port !== null ? ` · Port ${node.edge.port}` : ""}
              {node.edge.speedMbps !== null ? ` · ${node.edge.speedMbps} Mbps` : ""}
              {node.edge.uplinkType === "wireless" || node.edge.uplinkType === "mesh" ? " (wireless)" : ""}
            </span>
          ) : null}
          <span className="text-[11px] tabular-nums text-[#667085]">
            {node.client_count} clients
          </span>
          <StatusBadge
            status={
              node.is_online === 1 ? "online" : node.is_online === 0 ? "offline" : "degraded"
            }
          />
        </div>
      </div>

      {hasChildren && expanded ? (
        <div>
          {node.children.map((ch) => (
            <TreeNode key={ch.device_id} node={ch} depth={depth + 1} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TopologyGraphView({
  topology,
  darkMode,
}: {
  topology: TopologyResponse;
  darkMode: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let instance: echarts.ECharts | null = null;
    try {
      instance = echarts.init(el);
      instance.setOption({
        tooltip: { trigger: "item" },
        series: [
          {
            type: "graph",
            layout: "force",
            roam: true,
            draggable: true,
            force: { repulsion: 260, edgeLength: 110 },
            label: {
              show: true,
              position: "bottom",
              color: darkMode ? "#E2E8F0" : "#172B4D",
              fontSize: 11,
            },
            edgeSymbol: ["none", "arrow"],
            edgeSymbolSize: 7,
            edgeLabel: { show: true, fontSize: 10, formatter: "{c}" },
            data: topology.nodes.map((n) => ({
              id: n.device_id,
              name: n.name,
              symbolSize: Math.min(48, 20 + n.client_count * 0.5),
              itemStyle: {
                color: n.is_online === 1 ? "#12B76A" : n.is_online === 0 ? "#F04438" : "#F79009",
              },
            })),
            links: topology.edges.map((e) => ({
              source: e.from,
              target: e.to,
              value: `${e.source}${e.port !== null ? ` P${e.port}` : ""}${e.speed_mbps ? ` ${e.speed_mbps}M` : ""}`,
              lineStyle: {
                type: e.uplink_type === "wireless" || e.uplink_type === "mesh" ? "dashed" : "solid",
                width: 2,
                color: "#667085",
              },
            })),
          },
        ],
      });
    } catch {
      // ignore in non-canvas tests
    }
    return () => {
      try {
        instance?.dispose();
      } catch {
        // ignore
      }
    };
  }, [topology, darkMode]);

  return (
    <div
      ref={ref}
      style={{ height: 420 }}
      className="w-full rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900"
      aria-label="Network topology graph"
    />
  );
}

export function TopologyPage() {
  const { darkMode, managedDeviceId } = useGlobalFilters();
  const [mode, setMode] = useState<"tree" | "graph">("tree");

  const query = useQuery({
    queryKey: ["inventory-topology", managedDeviceId],
    queryFn: () => apiClient.getInventoryTopology("all"),
    enabled: Boolean(managedDeviceId),
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Topology" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load topology."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const topo = query.data?.data;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Network Topology"
        description="Derived from LLDP neighbors first, falling back to stat/device uplink mapping with cycle protection."
        actions={
          <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950">
            <button
              type="button"
              onClick={() => setMode("tree")}
              className={`rounded px-3 py-1 text-xs font-medium ${
                mode === "tree" ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800" : "text-[#667085]"
              }`}
            >
              Tree Mode
            </button>
            <button
              type="button"
              onClick={() => setMode("graph")}
              className={`rounded px-3 py-1 text-xs font-medium ${
                mode === "graph" ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800" : "text-[#667085]"
              }`}
            >
              Graph Mode
            </button>
          </div>
        }
      />

      {topo && topo.cycles_detected.length > 0 ? (
        <DataQualityBanner
          state="partial"
          detail={`Detected and broke ${topo.cycles_detected.length} topology cycle(s).`}
        />
      ) : null}

      {!topo || topo.nodes.length === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="No inventory devices synced yet. Configure UNIFI_LOCAL_USER & UNIFI_LOCAL_PASS in .env."
        />
      ) : mode === "tree" ? (
        <div className="space-y-4">
          <div>
            {topo.roots.map((root) => (
              <TreeNode key={root.device_id} node={root} />
            ))}
          </div>

          {topo.orphans.length > 0 ? (
            <section className="rounded-lg border border-dashed border-[#D0D5DD] p-4 dark:border-slate-700">
              <h2 className="mb-2 text-xs font-semibold uppercase text-[#667085]">
                Orphaned Devices ({topo.orphans.length})
              </h2>
              {topo.orphans.map((o) => (
                <TreeNode key={o.device_id} node={o} />
              ))}
            </section>
          ) : null}
        </div>
      ) : (
        <TopologyGraphView topology={topo} darkMode={darkMode} />
      )}
    </div>
  );
}
