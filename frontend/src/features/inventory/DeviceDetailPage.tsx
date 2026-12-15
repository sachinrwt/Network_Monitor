import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/layout/AppShell";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";

type TabKey = "Clients" | "Ports" | "Uplink" | "Neighbors" | "Lifecycle";

const DEVICE_DETAIL_TABS: TabKey[] = ["Clients", "Ports", "Uplink", "Neighbors", "Lifecycle"];

function parseDeviceTab(raw: string | null, fallback: TabKey): TabKey {
  if (!raw) return fallback;
  const matched = DEVICE_DETAIL_TABS.find((t) => t.toLowerCase() === raw.trim().toLowerCase());
  return matched ?? fallback;
}

export function DeviceDetailPage({ initialTab = "Clients" }: { initialTab?: TabKey } = {}) {
  const { id = "" } = useParams<{ id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const tab = parseDeviceTab(searchParams.get("tab"), initialTab);

  const setTab = (nextTab: TabKey) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("tab", nextTab);
      return next;
    });
  };

  const query = useQuery({
    queryKey: ["inventory-device-detail", managedDeviceId, id],
    queryFn: () => apiClient.getInventoryDeviceDetail(id),
    enabled: Boolean(id && managedDeviceId),
  });

  if (query.isError) {
    return (
      <div>
        <PageHeader title="Device Detail" />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Failed to load device."}
          onRetry={() => query.refetch()}
        />
      </div>
    );
  }

  const data = query.data?.data;
  if (!data) {
    return <div className="p-4 text-xs text-[#667085]">Loading device detail...</div>;
  }

  const { device, uplink, ports, neighbors, clients, lifecycle } = data;

  return (
    <div className="space-y-5">
      <PageHeader
        title={device.name ?? device.mac}
        description={`${device.model_name ?? device.model ?? "Unknown"} · IP: ${device.ip_address ?? "Not collected"} · MAC: ${device.mac} · Firmware: ${device.firmware ?? "Not collected"}`}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge
              status={
                device.is_online === 1
                  ? "online"
                  : device.is_online === 0
                    ? "offline"
                    : "degraded"
              }
            />
            <Link
              to="/inventory/devices"
              className="rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
            >
              ← All Devices
            </Link>
          </div>
        }
      />

      <div className="flex flex-wrap gap-1.5 border-b border-[#D0D5DD] pb-2 dark:border-slate-800" role="tablist" aria-label="Device detail views">
        {DEVICE_DETAIL_TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              tab === t
                ? "bg-[#155EEF] text-white"
                : "bg-white text-[#667085] hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 text-xs">
        {tab === "Ports" ? (
          ports.length === 0 ? (
            <p className="text-[#667085]">No port_table entries reported for this device.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Port</th>
                    <th className="py-2 pr-3">Name</th>
                    <th className="py-2 pr-3">Link</th>
                    <th className="py-2 pr-3">Speed</th>
                    <th className="py-2 pr-3">PoE</th>
                    <th className="py-2 pr-3">PoE Power</th>
                    <th className="py-2 pr-3">VLAN</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {ports.map((p) => (
                    <tr key={p.port_idx}>
                      <td className="py-2 pr-3 font-mono">#{p.port_idx}</td>
                      <td className="py-2 pr-3">{p.port_name ?? "Not collected"}</td>
                      <td className="py-2 pr-3">
                        <StatusBadge
                          status={p.is_up === 1 ? "up" : p.is_up === 0 ? "offline" : "not_configured"}
                          label={p.is_up === 1 ? "Up" : p.is_up === 0 ? "Down" : "Not collected"}
                        />
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {p.speed_mbps !== null ? `${p.speed_mbps} Mbps` : "Not collected"}
                      </td>
                      <td className="py-2 pr-3">{p.poe_state ?? (p.poe_enabled === 1 ? "enabled" : p.poe_enabled === 0 ? "off" : "Not collected")}</td>
                      <td className="py-2 pr-3 tabular-nums">
                        {p.poe_power_w !== null ? `${p.poe_power_w} W` : "Not collected"}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{p.vlan_id ?? "Not collected"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : null}

        {tab === "Uplink" ? (
          !uplink ? (
            <p className="text-[#667085]">No upstream uplink metadata (gateway root or Not collected).</p>
          ) : (
            <pre className="overflow-x-auto rounded bg-slate-50 p-3 font-mono dark:bg-slate-950">
              {JSON.stringify(uplink, null, 2)}
            </pre>
          )
        ) : null}

        {tab === "Neighbors" ? (
          neighbors.length === 0 ? (
            <p className="text-[#667085]">No LLDP neighbors reported for this device.</p>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Local Port</th>
                  <th className="py-2 pr-3">Neighbor</th>
                  <th className="py-2 pr-3">MAC</th>
                  <th className="py-2 pr-3">Port Desc</th>
                  <th className="py-2 pr-3">Mgmt IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {neighbors.map((n, idx) => (
                  <tr key={`${n.neighbor_mac}-${idx}`}>
                    <td className="py-2 pr-3 font-mono">{n.local_port >= 0 ? `#${n.local_port}` : "—"}</td>
                    <td className="py-2 pr-3">{n.neighbor_name ?? "Unknown"}</td>
                    <td className="py-2 pr-3 font-mono">{n.neighbor_mac}</td>
                    <td className="py-2 pr-3">{n.neighbor_model ?? "—"}</td>
                    <td className="py-2 pr-3 font-mono">{n.neighbor_ip ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : null}

        {tab === "Clients" ? (
          clients.length === 0 ? (
            <p className="text-[#667085]">No associated clients currently mapped to this device.</p>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Hostname</th>
                  <th className="py-2 pr-3">MAC</th>
                  <th className="py-2 pr-3">VLAN</th>
                  <th className="py-2 pr-3">Port / Signal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {clients.map((c) => {
                  const stableId = c.client_id || c.mac;
                  const label = c.hostname?.trim() || c.mac;
                  return (
                    <tr key={c.client_id}>
                      <td className="py-2 pr-3 font-medium">
                        {stableId ? (
                          <Link
                            to={`/traffic/clients/${encodeURIComponent(stableId)}`}
                            aria-label={`Open traffic details for ${label}`}
                            className="text-[#155EEF] hover:underline"
                          >
                            {label}
                          </Link>
                        ) : (
                          label
                        )}
                      </td>
                      <td className="py-2 pr-3 font-mono">{c.mac}</td>
                      <td className="py-2 pr-3 tabular-nums">{c.vlan_id ?? "Not collected"}</td>
                      <td className="py-2 pr-3">
                        {c.is_wired === 1
                          ? `Port ${c.switch_port ?? "?"}`
                          : c.signal_dbm !== null
                            ? `${c.signal_dbm} dBm`
                            : "Wireless"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : null}

        {tab === "Lifecycle" ? (
          lifecycle.length === 0 ? (
            <p className="text-[#667085]">No lifecycle events recorded yet.</p>
          ) : (
            <table className="w-full text-left">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 pr-3">Event</th>
                  <th className="py-2 pr-3">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {lifecycle.map((ev, i) => (
                  <tr key={i}>
                    <td className="py-2 pr-3 tabular-nums">{formatTimestamp(ev.time, useUtc)}</td>
                    <td className="py-2 pr-3">{ev.source}</td>
                    <td className="py-2 pr-3 font-semibold">{ev.event}</td>
                    <td className="py-2 pr-3 font-mono">
                      {ev.field ? `${ev.field}: ${ev.old_value ?? "—"} → ${ev.new_value ?? "—"}` : ev.new_value ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : null}
      </section>
    </div>
  );
}
