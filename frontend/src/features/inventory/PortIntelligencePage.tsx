import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/AppShell";
import { DataQualityBanner, ErrorState } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import type { SwitchPortRow } from "@/types/network";

export function PortIntelligencePage() {
  const { managedDeviceId } = useGlobalFilters();
  const query = useQuery({
    queryKey: ["inventory-ports", managedDeviceId],
    queryFn: () => apiClient.getInventoryPorts(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Port Intelligence" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load switch ports."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const ports = query.data?.data ?? [];

  // Group ports by device
  const grouped = new Map<string, { name: string; model: string; role: string; ports: SwitchPortRow[] }>();
  for (const p of ports) {
    const key = p.device_id;
    const entry = grouped.get(key) ?? {
      name: p.device_name ?? p.device_id,
      model: p.device_model ?? "",
      role: p.device_role ?? "switch",
      ports: [],
    };
    entry.ports.push(p);
    grouped.set(key, entry);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Port Intelligence"
        description="Per-device port grid showing link state, speed, PoE draw/faults, and connected wired clients."
      />

      {!query.isLoading && ports.length === 0 ? (
        <DataQualityBanner
          state="not_collected"
          detail="No port_table records synced yet. Configure UNIFI_LOCAL_USER & UNIFI_LOCAL_PASS in .env."
        />
      ) : null}

      {[...grouped.entries()].map(([deviceId, dev]) => (
        <section
          key={deviceId}
          className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="mb-3 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">{dev.name}</h2>
              <p className="text-xs text-[#667085]">
                {dev.model} · {dev.role.toUpperCase()} · {dev.ports.length} ports
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-[#667085]">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Link Up
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-slate-300 dark:bg-slate-700" /> Link Down
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> PoE Fault
              </span>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-4 lg:grid-cols-6">
            {dev.ports.map((p) => {
              const isFault = p.poe_state === "fault";
              const isUp = p.is_up === 1;
              const borderCls = isFault
                ? "border-amber-400 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30"
                : isUp
                  ? "border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/20"
                  : "border-slate-200 bg-slate-50 opacity-65 dark:border-slate-800 dark:bg-slate-950";

              return (
                <div key={p.port_idx} className={`rounded border p-2.5 text-xs ${borderCls}`}>
                  <div className="flex items-center justify-between font-semibold">
                    <span>#{p.port_idx}</span>
                    <span className="tabular-nums text-[11px]">
                      {p.speed_mbps !== null ? `${p.speed_mbps}M` : isUp ? "Up" : "Down"}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-[#667085]">
                    {p.port_name ?? `Port ${p.port_idx}`}
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px] tabular-nums">
                    <span>
                      {p.poe_power_w !== null
                        ? `${p.poe_power_w}W`
                        : p.poe_enabled === 1
                          ? "PoE on"
                          : "No PoE"}
                    </span>
                    {p.vlan_id !== null ? <span>VLAN {p.vlan_id}</span> : null}
                  </div>
                  {p.connected_clients && p.connected_clients.length > 0 ? (
                    <div className="mt-1.5 border-t border-slate-200/70 pt-1 text-[11px] font-medium text-[#155EEF] truncate dark:border-slate-700">
                      {p.connected_clients.map((c) => c.hostname ?? c.mac).join(", ")}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
