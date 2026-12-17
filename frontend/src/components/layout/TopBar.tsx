import type { RefObject } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Bell, Menu, Moon, Server, Sun } from "lucide-react";
import { DataFreshnessBadge, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS, type Role } from "@/lib/permissions";
import type { TimeRangePreset } from "@/types/api";

const TIME_RANGES: Array<{ value: TimeRangePreset; label: string }> = [
  { value: "live", label: "Live" },
  { value: "15m", label: "15m" },
  { value: "1h", label: "1h" },
  { value: "6h", label: "6h" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7d" },
];

export function TopBar({
  mobileNavOpen = false,
  onOpenMobileNav,
  menuButtonRef,
}: {
  mobileNavOpen?: boolean;
  onOpenMobileNav?: () => void;
  menuButtonRef?: RefObject<HTMLButtonElement>;
} = {}) {
  const {
    range,
    setRange,
    siteId,
    setSiteId,
    useUtc,
    setUseUtc,
    darkMode,
    setDarkMode,
    managedDeviceId,
    setManagedDeviceId,
    enabledDevices,
    selectedDevice,
    managedDevicesLoading,
    managedDevicesError,
    isSwitchingDevice,
  } = useGlobalFilters();
  const { user, can, setRole, logout } = useAuth();
  const isMocks = (import.meta.env.VITE_USE_MOCKS ?? "true") !== "false";

  const sitesQuery = useQuery({
    queryKey: ["sites", managedDeviceId],
    queryFn: () => apiClient.getSites(),
    enabled: Boolean(managedDeviceId),
    staleTime: 60_000,
  });

  const overviewQuery = useQuery({
    queryKey: ["overview", managedDeviceId, range, siteId],
    queryFn: () => apiClient.getOverview(range, siteId),
    enabled: Boolean(managedDeviceId),
    refetchInterval: range === "live" ? 5_000 : 30_000,
  });

  const alertsQuery = useQuery({
    queryKey: ["alerts", managedDeviceId],
    queryFn: () => apiClient.getAlerts(),
    enabled: Boolean(managedDeviceId),
    refetchInterval: 15_000,
  });

  const envLabel = import.meta.env.VITE_ENV_LABEL ?? "Production";
  const sites = sitesQuery.data?.data ?? [];
  const overview = overviewQuery.data?.data;
  const openAlertCount =
    alertsQuery.data?.data.filter((a) => a.status !== "resolved").length ?? 0;

  const sensorStatus =
    overview?.sensor_interface_state === "up"
      ? "healthy"
      : overview?.sensor_interface_state === "degraded"
        ? "degraded"
        : overview?.sensor_interface_state === "offline"
          ? "offline"
          : "not_configured";

  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#D0D5DD] bg-white px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center gap-2.5">
        {onOpenMobileNav ? (
          <button
            ref={menuButtonRef}
            type="button"
            onClick={onOpenMobileNav}
            aria-label="Open navigation menu"
            aria-expanded={mobileNavOpen}
            className="inline-flex items-center justify-center rounded-md border border-[#D0D5DD] bg-white p-1.5 text-[#172B4D] hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] md:hidden dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <Menu className="h-4 w-4" />
          </button>
        ) : null}
        <span className="rounded bg-blue-50 px-2 py-0.5 text-xs font-semibold text-[#155EEF] dark:bg-blue-950 dark:text-blue-300">
          {envLabel}
        </span>

        <div className="inline-flex rounded-md border border-[#D0D5DD] bg-[#F5F7FA] p-0.5 dark:border-slate-700 dark:bg-slate-950" role="group" aria-label="Time range">
          {TIME_RANGES.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setRange(opt.value)}
              className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                range === opt.value
                  ? "bg-white text-[#155EEF] shadow-sm dark:bg-slate-800 dark:text-blue-400"
                  : "text-[#667085] hover:text-[#172B4D] dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 rounded-md border border-[#D0D5DD] bg-[#F8FAFC] px-2 py-0.5 dark:border-slate-700 dark:bg-slate-950">
          <Server
            className={`h-3.5 w-3.5 shrink-0 ${
              selectedDevice?.connection_status === "healthy"
                ? "text-emerald-600 dark:text-emerald-400"
                : selectedDevice?.connection_status === "degraded"
                  ? "text-amber-500"
                  : selectedDevice?.connection_status === "unreachable" ||
                      selectedDevice?.connection_status === "auth_failed"
                    ? "text-rose-600"
                    : "text-slate-400"
            }`}
          />
          <select
            aria-label="Managed UniFi Controller"
            value={managedDeviceId ?? ""}
            disabled={managedDevicesLoading || isSwitchingDevice || enabledDevices.length === 0}
            onChange={(e) => {
              if (e.target.value) void setManagedDeviceId(e.target.value);
            }}
            className="max-w-[240px] truncate bg-transparent py-0.5 text-xs font-semibold text-[#172B4D] focus:outline-none disabled:opacity-60 dark:text-slate-100"
          >
            {enabledDevices.length === 0 ? (
              <option value="">
                {managedDevicesLoading
                  ? "Loading controllers…"
                  : managedDevicesError
                    ? "Controllers unavailable"
                    : "No enabled controller"}
              </option>
            ) : (
              enabledDevices.map((dev) => {
                let hostLabel = dev.base_url;
                try {
                  hostLabel = new URL(dev.base_url).hostname;
                } catch {
                  // fallback raw url
                }
                const statusTag =
                  dev.connection_status && dev.connection_status !== "healthy"
                    ? ` · ${dev.connection_status}`
                    : "";
                return (
                  <option key={dev.id} value={dev.id}>
                    {dev.name} ({hostLabel}{statusTag})
                  </option>
                );
              })
            )}
          </select>
          {can("manage_devices") ? (
            <Link
              to="/admin/devices"
              title="Manage UniFi controllers"
              className="rounded px-1.5 py-0.5 text-[10px] font-medium text-[#155EEF] hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950"
            >
              Manage
            </Link>
          ) : null}
        </div>

        <select
          aria-label="UniFi Site"
          value={siteId}
          onChange={(e) => setSiteId(e.target.value)}
          className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs font-medium text-[#172B4D] focus:border-[#155EEF] focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          {sites.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <DataFreshnessBadge
          observedAt={overviewQuery.data?.meta.observed_at}
          stale={overviewQuery.data?.meta.stale}
          useUtc={useUtc}
        />

        <StatusBadge status={sensorStatus} label={`Sensor: ${sensorStatus === "healthy" ? "Healthy" : sensorStatus === "not_configured" ? "Not configured" : sensorStatus}`} />

        <Link
          to="/security/alerts"
          aria-label="Open alerts"
          className="relative inline-flex items-center rounded-md border border-[#D0D5DD] bg-white p-1.5 text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          <Bell className="h-4 w-4" />
          {openAlertCount > 0 ? (
            <span className="ml-1 rounded-full bg-[#F04438] px-1.5 text-[10px] font-bold text-white tabular-nums">
              {openAlertCount}
            </span>
          ) : null}
        </Link>

        <button
          type="button"
          onClick={() => setUseUtc(!useUtc)}
          className="rounded-md border border-[#D0D5DD] bg-white px-2 py-1 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          title="Toggle Local / UTC timestamps"
        >
          {useUtc ? "UTC" : "Local"}
        </button>

        <button
          type="button"
          onClick={() => setDarkMode(!darkMode)}
          aria-label="Toggle dark theme"
          className="rounded-md border border-[#D0D5DD] bg-white p-1.5 text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
        >
          {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>

        <Link
          to="/account"
          className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          title="Account & Security"
        >
          {user.name} · {ROLE_LABELS[user.role]}
        </Link>

        {isMocks ? (
          <select
            aria-label="Active role"
            value={user.role}
            onChange={(e) => setRole(e.target.value as Role)}
            className="rounded-md border border-[#D0D5DD] bg-white px-2 py-1 text-xs font-medium text-[#172B4D] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
              <option key={r} value={r}>
                Role: {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        ) : (
          <button
            type="button"
            onClick={() => void logout()}
            className="rounded-md border border-[#D0D5DD] bg-white px-2.5 py-1 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            Sign out
          </button>
        )}
      </div>
    </header>
  );
}
