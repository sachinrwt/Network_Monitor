import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useInRouterContext, useLocation } from "react-router-dom";
import {
  apiClient,
  setClientManagedDeviceId,
} from "@/lib/api-client";
import type { TimeRangePreset } from "@/types/api";
import type { ManagedDevice } from "@/types/network";

const STORAGE_KEY = "unifi_selected_managed_device_v1";
const GLOBAL_QUERY_KEYS = new Set([
  "managed-devices",
  "selected-device-preference",
  "admin-overview",
  "diagnostics-performance",
]);

interface GlobalFiltersContextValue {
  range: TimeRangePreset;
  setRange: (range: TimeRangePreset) => void;
  siteId: string;
  setSiteId: (siteId: string) => void;
  useUtc: boolean;
  setUseUtc: (utc: boolean) => void;
  darkMode: boolean;
  setDarkMode: (dark: boolean) => void;
  managedDeviceId: string | null;
  setManagedDeviceId: (id: string) => Promise<void>;
  managedDevices: ManagedDevice[];
  enabledDevices: ManagedDevice[];
  selectedDevice: ManagedDevice | null;
  managedDevicesLoading: boolean;
  managedDevicesError: string | null;
  isSwitchingDevice: boolean;
  refetchManagedDevices: () => Promise<void>;
}

const GlobalFiltersContext = createContext<GlobalFiltersContextValue | null>(null);

function readStoredDeviceId(): string | null {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeStoredDeviceId(id: string | null) {
  try {
    if (id) {
      window.localStorage.setItem(STORAGE_KEY, id);
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore storage failures cleanly
  }
}

export function GlobalFiltersProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const inRouter = useInRouterContext();
  const routerLocation = inRouter ? useLocation() : null;
  const isPublicDisplay =
    (routerLocation ? routerLocation.pathname.replace(/\/+$/, "") : typeof window !== "undefined" ? window.location.pathname.replace(/\/+$/, "") : "") ===
    "/display";
  const [range, setRange] = useState<TimeRangePreset>("1h");
  const [siteId, setSiteId] = useState<string>("default");
  const [useUtc, setUseUtc] = useState<boolean>(false);
  const [darkMode, setDarkMode] = useState<boolean>(false);
  const [overrideDeviceId, setOverrideDeviceId] = useState<string | null>(() => readStoredDeviceId());
  const [isSwitchingDevice, setIsSwitchingDevice] = useState<boolean>(false);

  const devicesQuery = useQuery({
    queryKey: ["managed-devices"],
    queryFn: () => apiClient.getManagedDevices(true),
    enabled: !isPublicDisplay,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const managedDevices = devicesQuery.data?.data ?? [];
  const enabledDevices = useMemo(
    () => managedDevices.filter((d) => d.enabled && !d.deleted_at),
    [managedDevices]
  );

  const resolvedDeviceId = useMemo(() => {
    if (managedDevices.length === 0) {
      return overrideDeviceId ?? "ctrl-primary";
    }
    if (overrideDeviceId && enabledDevices.some((d) => d.id === overrideDeviceId)) {
      return overrideDeviceId;
    }
    const metaSelected = devicesQuery.data?.meta?.selected_device_id;
    if (metaSelected && enabledDevices.some((d) => d.id === metaSelected)) {
      return metaSelected;
    }
    const metaDefault = devicesQuery.data?.meta?.default_device_id;
    if (metaDefault && enabledDevices.some((d) => d.id === metaDefault)) {
      return metaDefault;
    }
    return enabledDevices[0]?.id ?? null;
  }, [
    managedDevices.length,
    enabledDevices,
    overrideDeviceId,
    devicesQuery.data?.meta?.selected_device_id,
    devicesQuery.data?.meta?.default_device_id,
  ]);

  // Synchronize before child queries run in the same render pass (skip on public /display)
  if (!isPublicDisplay) {
    setClientManagedDeviceId(resolvedDeviceId);
  }

  useEffect(() => {
    if (isPublicDisplay) return;
    setClientManagedDeviceId(resolvedDeviceId);
    if (devicesQuery.isSuccess && overrideDeviceId && resolvedDeviceId !== overrideDeviceId) {
      // Stale/disabled device ID was purged cleanly; keep storage consistent
      setOverrideDeviceId(resolvedDeviceId);
      writeStoredDeviceId(resolvedDeviceId);
    }
  }, [isPublicDisplay, devicesQuery.isSuccess, overrideDeviceId, resolvedDeviceId]);

  const selectedDevice = useMemo(
    () => enabledDevices.find((d) => d.id === resolvedDeviceId) ?? null,
    [enabledDevices, resolvedDeviceId]
  );

  const setManagedDeviceId = useCallback(
    async (nextId: string) => {
      const target = enabledDevices.find((d) => d.id === nextId);
      if (!target || target.id === resolvedDeviceId) return;

      setIsSwitchingDevice(true);
      try {
        await queryClient.cancelQueries({
          predicate: (q) => !GLOBAL_QUERY_KEYS.has(String(q.queryKey[0])),
        });
        queryClient.removeQueries({
          predicate: (q) => !GLOBAL_QUERY_KEYS.has(String(q.queryKey[0])),
        });
        setClientManagedDeviceId(target.id);
        setOverrideDeviceId(target.id);
        setSiteId("default");
        writeStoredDeviceId(target.id);
        try {
          await apiClient.setSelectedDevicePreference(target.id);
        } catch {
          // Local storage fallback keeps switch smooth even if preference write fails transiently
        }
        await queryClient.invalidateQueries({
          predicate: (q) => !GLOBAL_QUERY_KEYS.has(String(q.queryKey[0])),
        });
      } finally {
        setIsSwitchingDevice(false);
      }
    },
    [enabledDevices, resolvedDeviceId, queryClient]
  );

  const refetchManagedDevices = useCallback(async () => {
    await devicesQuery.refetch();
  }, [devicesQuery]);

  return (
    <GlobalFiltersContext.Provider
      value={{
        range,
        setRange,
        siteId,
        setSiteId,
        useUtc,
        setUseUtc,
        darkMode,
        setDarkMode,
        managedDeviceId: resolvedDeviceId,
        setManagedDeviceId,
        managedDevices,
        enabledDevices,
        selectedDevice,
        managedDevicesLoading: devicesQuery.isLoading,
        managedDevicesError:
          devicesQuery.isError && devicesQuery.error instanceof Error
            ? devicesQuery.error.message
            : null,
        isSwitchingDevice,
        refetchManagedDevices,
      }}
    >
      <div className={darkMode ? "dark" : ""}>{children}</div>
    </GlobalFiltersContext.Provider>
  );
}

export function useGlobalFilters(): GlobalFiltersContextValue {
  const ctx = useContext(GlobalFiltersContext);
  if (!ctx) {
    throw new Error("useGlobalFilters must be used inside GlobalFiltersProvider");
  }
  return ctx;
}
