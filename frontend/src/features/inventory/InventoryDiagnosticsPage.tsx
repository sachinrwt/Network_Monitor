import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play, RefreshCw } from "lucide-react";
import { MetricCard } from "@/components/charts/MetricCard";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import {
  DataQualityBanner,
  ErrorState,
  StatusBadge,
} from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";
import { DIAGNOSTICS_SECTION_TABS } from "@/lib/navigation";

export function InventoryDiagnosticsPage() {
  const { useUtc, managedDeviceId } = useGlobalFilters();
  const [probing, setProbing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const diagQuery = useQuery({
    queryKey: ["inventory-diagnostics", managedDeviceId],
    queryFn: () => apiClient.getInventoryDiagnostics(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 30_000,
  });

  const capQuery = useQuery({
    queryKey: ["inventory-capabilities", managedDeviceId],
    queryFn: () => apiClient.probeInventoryCapabilities(),
    enabled: Boolean(managedDeviceId),
  });

  const handleProbe = async () => {
    setProbing(true);
    try {
      await capQuery.refetch();
      await diagQuery.refetch();
    } finally {
      setProbing(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      await apiClient.triggerInventorySync();
      await diagQuery.refetch();
    } finally {
      setSyncing(false);
    }
  };

  if (diagQuery.isError) {
    const msg =
      diagQuery.error instanceof Error
        ? diagQuery.error.message
        : "Failed to load inventory diagnostics.";
    return (
      <div>
        <PageHeader title="Inventory Diagnostics" />
        <ErrorState message={msg} onRetry={() => diagQuery.refetch()} />
      </div>
    );
  }

  const data = diagQuery.data?.data;
  const capabilities = capQuery.data?.data.capabilities ?? data?.capabilities ?? [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Inventory Diagnostics"
        description="Local controller capability probe (stat/*), Integration vs Local API reconciliation, sync runs, and change-log volume."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleProbe}
              disabled={probing}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${probing ? "animate-spin" : ""}`} />
              Probe stat/* Capabilities
            </button>
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing || !data?.local_configured}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" />
              {syncing ? "Syncing..." : "Run Inventory Sync"}
            </button>
          </div>
        }
      />
      <PageTabs tabs={DIAGNOSTICS_SECTION_TABS} ariaLabel="Diagnostics views" />

      {data && !data.local_configured ? (
        <DataQualityBanner
          state="not_collected"
          detail={
            data.local_error ??
            "Set UNIFI_LOCAL_USER and UNIFI_LOCAL_PASS in .env to enable local controller stat/* discovery."
          }
        />
      ) : null}

      {diagQuery.isLoading || !data ? (
        <div className="h-32 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard
              title="Local Controller Auth"
              value={data.local_configured ? "Configured" : "Not configured"}
              subtitle="Session cookie + X-CSRF-Token"
              badge={
                <StatusBadge
                  status={data.local_configured ? "healthy" : "not_configured"}
                  label={data.local_configured ? "Active" : "Missing env"}
                />
              }
            />
            <MetricCard
              title="Device Reconciliation"
              value={`${data.reconciliation.inventory_devices} / ${data.reconciliation.integration_devices}`}
              subtitle={`Local stat/device vs Integration · Delta: ${data.reconciliation.device_delta}`}
            />
            <MetricCard
              title="Client Reconciliation"
              value={`${data.reconciliation.inventory_clients} / ${data.reconciliation.integration_clients ?? "—"}`}
              subtitle={`Local stat/sta vs Integration · Delta: ${data.reconciliation.client_delta ?? "—"}`}
            />
            <MetricCard
              title="Change Log & Stale"
              value={`${data.change_log_count} events`}
              subtitle={`Stale device records (>15m): ${data.stale_device_records}`}
            />
          </div>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Local Controller `stat/*` Capability Matrix
            </h2>
            {capabilities.length === 0 ? (
              <p className="text-xs text-[#667085]">
                No capability probe results yet. Configure `UNIFI_LOCAL_USER` & `UNIFI_LOCAL_PASS` in `.env` and click Probe.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Capability</th>
                      <th className="py-2 pr-3">Endpoint</th>
                      <th className="py-2 pr-3">HTTP</th>
                      <th className="py-2 pr-3">Records</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Sample Keys / Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {capabilities.map((c) => (
                      <tr key={c.endpoint}>
                        <td className="py-2 pr-3 font-medium">{c.capability}</td>
                        <td className="py-2 pr-3 font-mono">{c.endpoint}</td>
                        <td className="py-2 pr-3 tabular-nums">{c.http_status ?? "—"}</td>
                        <td className="py-2 pr-3 tabular-nums">{c.record_count ?? "Not collected"}</td>
                        <td className="py-2 pr-3">
                          <StatusBadge
                            status={c.available ? "healthy" : "not_configured"}
                            label={c.available ? "Available" : "Not available"}
                          />
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-[#667085]">
                          {c.sample_keys.length > 0 ? c.sample_keys.slice(0, 8).join(", ") : c.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold">
              Inventory Sync Runs ({data.sync_runs.length})
            </h2>
            {data.sync_runs.length === 0 ? (
              <p className="text-xs text-[#667085]">No inventory sync runs recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-3">Run #</th>
                      <th className="py-2 pr-3">Started</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Devices</th>
                      <th className="py-2 pr-3">Ports</th>
                      <th className="py-2 pr-3">Networks</th>
                      <th className="py-2 pr-3">Clients</th>
                      <th className="py-2 pr-3">Errors</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.sync_runs.map((r) => (
                      <tr key={r.run_id}>
                        <td className="py-2 pr-3 font-mono">#{r.run_id}</td>
                        <td className="py-2 pr-3 tabular-nums">{formatTimestamp(r.started_at_utc, useUtc)}</td>
                        <td className="py-2 pr-3">
                          <StatusBadge
                            status={r.status === "ok" ? "healthy" : r.status === "partial" ? "degraded" : "offline"}
                            label={r.status}
                          />
                        </td>
                        <td className="py-2 pr-3 tabular-nums">{r.devices_upserted}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.ports_upserted}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.networks_upserted}</td>
                        <td className="py-2 pr-3 tabular-nums">{r.clients_upserted}</td>
                        <td className="py-2 pr-3 text-[11px] text-red-600">
                          {r.errors ? r.errors.join("; ") : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
