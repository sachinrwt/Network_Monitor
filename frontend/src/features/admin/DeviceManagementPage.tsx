import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  History,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import { PageHeader } from "@/components/layout/AppShell";
import { PageTabs } from "@/components/layout/PageTabs";
import { ErrorState, StatusBadge } from "@/components/status/StatusBadges";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { formatTimestamp } from "@/lib/formatters";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";
import type {
  ManagedDevice,
  ManagedDeviceConnectionTestResult,
  ManagedDeviceStatus,
} from "@/types/network";

function mapConnectionStatusToBadge(
  status: ManagedDeviceStatus
): "healthy" | "degraded" | "offline" | "not_configured" {
  switch (status) {
    case "healthy":
      return "healthy";
    case "degraded":
      return "degraded";
    case "auth_failed":
    case "unreachable":
      return "offline";
    default:
      return "not_configured";
  }
}

export function DeviceManagementPage() {
  const queryClient = useQueryClient();
  const {
    useUtc,
    managedDeviceId,
    setManagedDeviceId,
    refetchManagedDevices,
  } = useGlobalFilters();

  const devicesQuery = useQuery({
    queryKey: ["managed-devices"],
    queryFn: () => apiClient.getManagedDevices(true),
    staleTime: 15_000,
  });

  const [banner, setBanner] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add Device modal/form state
  const [showAddForm, setShowAddForm] = useState(false);
  const [addForm, setAddForm] = useState({
    name: "",
    description: "",
    base_url: "",
    api_key: "",
    site_id: "default",
    local_base_url: "",
    local_user: "",
    local_pass: "",
    verify_tls: false,
    is_default: false,
  });
  const [addTestResult, setAddTestResult] = useState<ManagedDeviceConnectionTestResult | null>(null);
  const [testingNew, setTestingNew] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  // Edit Device state
  const [editingDevice, setEditingDevice] = useState<ManagedDevice | null>(null);
  const [editForm, setEditForm] = useState({
    name: "",
    description: "",
    base_url: "",
    site_id: "default",
    local_base_url: "",
    local_user: "",
    verify_tls: "false",
    is_default: false,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  // Rotate Credential state (explicitly always empty — never prefilled)
  const [rotatingDevice, setRotatingDevice] = useState<ManagedDevice | null>(null);
  const [rotateForm, setRotateForm] = useState({
    api_key: "",
    local_user: "",
    local_pass: "",
  });
  const [savingRotate, setSavingRotate] = useState(false);

  // Soft-remove confirmation state
  const [deletingDevice, setDeletingDevice] = useState<ManagedDevice | null>(null);
  const [savingDelete, setSavingDelete] = useState(false);

  // Audit Log drawer state
  const [auditDevice, setAuditDevice] = useState<ManagedDevice | null>(null);
  const auditQuery = useQuery({
    queryKey: ["managed-device-audit", auditDevice?.id],
    queryFn: () => apiClient.getManagedDeviceAudit(auditDevice!.id, 50),
    enabled: Boolean(auditDevice?.id),
  });

  const devices = devicesQuery.data?.data ?? [];
  const enabledCount = devices.filter((d) => d.enabled).length;
  const healthyCount = devices.filter((d) => d.enabled && d.connection_status === "healthy").length;
  const degradedCount = devices.filter(
    (d) =>
      d.enabled &&
      (d.connection_status === "degraded" ||
        d.connection_status === "unreachable" ||
        d.connection_status === "auth_failed")
  ).length;

  async function refreshAllDevices() {
    await queryClient.invalidateQueries({ queryKey: ["managed-devices"] });
    await refetchManagedDevices();
  }

  async function handleTestNewConnection() {
    setBanner(null);
    setAddTestResult(null);
    setTestingNew(true);
    try {
      const res = await apiClient.testManagedDeviceConnection({
        base_url: addForm.base_url.trim(),
        api_key: addForm.api_key.trim(),
        verify_tls: addForm.verify_tls,
      });
      setAddTestResult(res.data);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Connection probe failed.",
      });
    } finally {
      setTestingNew(false);
    }
  }

  async function handleCreateDevice(e: React.FormEvent) {
    e.preventDefault();
    setBanner(null);
    setSavingNew(true);
    try {
      const res = await apiClient.createManagedDevice({
        name: addForm.name.trim(),
        description: addForm.description.trim() || null,
        base_url: addForm.base_url.trim(),
        api_key: addForm.api_key.trim(),
        site_id: addForm.site_id.trim() || "default",
        local_base_url: addForm.local_base_url.trim() || null,
        local_user: addForm.local_user.trim() || null,
        local_pass: addForm.local_pass || null,
        verify_tls: addForm.verify_tls,
        enabled: true,
        is_default: addForm.is_default,
      });
      await refreshAllDevices();
      setShowAddForm(false);
      setAddTestResult(null);
      setAddForm({
        name: "",
        description: "",
        base_url: "",
        api_key: "",
        site_id: "default",
        local_base_url: "",
        local_user: "",
        local_pass: "",
        verify_tls: false,
        is_default: false,
      });
      setBanner({
        kind: "ok",
        text: `Added managed controller "${res.data.name}" (${res.data.id}). Credentials encrypted at rest.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to create controller.",
      });
    } finally {
      setSavingNew(false);
    }
  }

  async function handleTestExisting(dev: ManagedDevice) {
    setBusyId(dev.id);
    setBanner(null);
    try {
      const res = await apiClient.testManagedDeviceConnection({ id: dev.id });
      await refreshAllDevices();
      setBanner({
        kind: res.data.ok ? "ok" : "error",
        text: res.data.ok
          ? `${dev.name}: Connection test succeeded (${res.data.latency_ms}ms, ${res.data.sites_detected} site(s)).`
          : `${dev.name}: Connection test failed (${res.data.error_category || res.data.status}): ${res.data.error_summary || "Check URL/credentials."}`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to test connection.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSyncNow(dev: ManagedDevice) {
    setBusyId(dev.id);
    setBanner(null);
    try {
      const res = await apiClient.syncManagedDevice(dev.id);
      await refreshAllDevices();
      await queryClient.invalidateQueries({ queryKey: ["admin-overview"] });
      setBanner({
        kind: res.data.ok ? "ok" : "error",
        text: res.data.ok
          ? `${dev.name}: Full sync completed in ${res.data.duration_ms}ms.`
          : `${dev.name}: Sync completed with issues: ${res.data.errors.join("; ")}`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Sync trigger failed.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleEnabled(dev: ManagedDevice) {
    setBusyId(dev.id);
    setBanner(null);
    try {
      const nextEnabled = !dev.enabled;
      await apiClient.updateManagedDevice(dev.id, { enabled: nextEnabled });
      await refreshAllDevices();
      setBanner({
        kind: "ok",
        text: `${dev.name} ${nextEnabled ? "enabled and resumed in orchestrator" : "disabled (historical telemetry preserved)"}.`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to update controller state.",
      });
    } finally {
      setBusyId(null);
    }
  }

  function openEditModal(dev: ManagedDevice) {
    setEditingDevice(dev);
    setEditForm({
      name: dev.name,
      description: dev.description ?? "",
      base_url: dev.base_url,
      site_id: dev.site_id,
      local_base_url: dev.local_base_url ?? "",
      local_user: dev.local_user ?? "",
      verify_tls: dev.verify_tls,
      is_default: dev.is_default,
    });
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingDevice) return;
    setSavingEdit(true);
    setBanner(null);
    try {
      const updated = await apiClient.updateManagedDevice(editingDevice.id, {
        name: editForm.name.trim(),
        description: editForm.description.trim() || null,
        base_url: editForm.base_url.trim(),
        site_id: editForm.site_id.trim() || "default",
        local_base_url: editForm.local_base_url.trim() || null,
        local_user: editForm.local_user.trim() || null,
        verify_tls: editForm.verify_tls,
        is_default: editForm.is_default,
      });
      await refreshAllDevices();
      setEditingDevice(null);
      setBanner({
        kind: "ok",
        text: `Updated "${updated.data.name}".`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to update device.",
      });
    } finally {
      setSavingEdit(false);
    }
  }

  function openRotateModal(dev: ManagedDevice) {
    setRotatingDevice(dev);
    setRotateForm({
      api_key: "",
      local_user: dev.local_user ?? "",
      local_pass: "",
    });
  }

  async function handleSaveRotate(e: React.FormEvent) {
    e.preventDefault();
    if (!rotatingDevice) return;
    setSavingRotate(true);
    setBanner(null);
    try {
      await apiClient.replaceManagedDeviceCredential(rotatingDevice.id, {
        ...(rotateForm.api_key.trim() ? { api_key: rotateForm.api_key.trim() } : {}),
        ...(rotateForm.local_pass
          ? {
              local_pass: rotateForm.local_pass,
              local_user: rotateForm.local_user.trim() || null,
            }
          : {}),
      });
      await refreshAllDevices();
      setRotatingDevice(null);
      setBanner({
        kind: "ok",
        text: `Rotated encrypted credentials for "${rotatingDevice.name}".`,
      });
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to replace credentials.",
      });
    } finally {
      setSavingRotate(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingDevice) return;
    setSavingDelete(true);
    setBanner(null);
    try {
      const replacement =
        deletingDevice.id === managedDeviceId
          ? devices.find((d) => d.id !== deletingDevice.id && d.enabled)?.id
          : undefined;
      await apiClient.deactivateManagedDevice(deletingDevice.id, replacement);
      if (replacement) {
        await setManagedDeviceId(replacement);
      }
      await refreshAllDevices();
      setBanner({
        kind: "ok",
        text: `Deactivated "${deletingDevice.name}". All collected historical telemetry remains preserved under ${deletingDevice.id}.`,
      });
      setDeletingDevice(null);
    } catch (err) {
      setBanner({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to deactivate controller.",
      });
    } finally {
      setSavingDelete(false);
    }
  }

  if (devicesQuery.isError) {
    return (
      <div className="space-y-4">
        <PageTabs tabs={ADMIN_SECTION_TABS} />
        <PageHeader title="Device Management" />
        <ErrorState
          message={
            devicesQuery.error instanceof Error
              ? devicesQuery.error.message
              : "Failed to load managed controllers."
          }
          onRetry={() => devicesQuery.refetch()}
        />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageTabs tabs={ADMIN_SECTION_TABS} />
      <PageHeader
        title="Device Management"
        description="Register, validate, rotate credentials, and orchestrate multiple UniFi controllers with strict per-device data isolation."
        actions={
          <button
            type="button"
            onClick={() => {
              setShowAddForm((prev) => !prev);
              setAddTestResult(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#124EC9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF]"
          >
            <Plus className="h-3.5 w-3.5" />
            Add UniFi Controller
          </button>
        }
      />

      {/* Summary KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Registered Controllers</div>
          <div className="mt-1 text-2xl font-bold tabular-nums">{devices.length}</div>
          <div className="mt-1 text-[11px] text-[#667085]">
            {enabledCount} active · {devices.length - enabledCount} disabled
          </div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Healthy Links</div>
          <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums dark:text-emerald-400">
            {healthyCount}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">Latest probe / poll succeeded</div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Degraded / Offline</div>
          <div className="mt-1 text-2xl font-bold text-amber-600 tabular-nums dark:text-amber-400">
            {degradedCount}
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">Isolated failures never halt healthy peers</div>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-medium text-[#667085]">Secret Encryption & SSRF Guard</div>
          <div className="mt-1 flex items-center gap-1.5 text-sm font-bold text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="h-4 w-4" /> AES-256-GCM Server-Only
          </div>
          <div className="mt-1 text-[11px] text-[#667085]">
            Secrets stay encrypted at rest; never sent to browser
          </div>
        </div>
      </div>

      {banner ? (
        <div
          role="status"
          className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs ${
            banner.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-200"
              : "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            aria-label="Dismiss notification"
            className="ml-3 rounded p-0.5 hover:bg-black/5"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}

      {/* Add Device Form */}
      {showAddForm ? (
        <form
          onSubmit={handleCreateDevice}
          className="space-y-4 rounded-lg border border-blue-200 bg-white p-5 shadow-sm dark:border-blue-900 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3 dark:border-slate-800">
            <div>
              <h2 className="text-sm font-semibold">Add New Managed UniFi Controller</h2>
              <p className="text-[11px] text-[#667085]">
                Only approved HTTPS controller endpoints (private RFC1918 CIDRs or verified hosts) are permitted.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded p-1 text-[#667085] hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 text-xs">
              <span className="font-medium">Controller Name *</span>
              <input
                required
                value={addForm.name}
                onChange={(e) => setAddForm((s) => ({ ...s, name: e.target.value }))}
                placeholder="Branch Office UDM Pro"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium">Controller Base URL *</span>
              <input
                required
                type="url"
                value={addForm.base_url}
                onChange={(e) => setAddForm((s) => ({ ...s, base_url: e.target.value }))}
                placeholder="https://172.18.10.1"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium">Official Integration API Key *</span>
              <input
                required
                type="password"
                autoComplete="new-password"
                value={addForm.api_key}
                onChange={(e) => setAddForm((s) => ({ ...s, api_key: e.target.value }))}
                placeholder="Paste X-API-Key"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium">Site Reference</span>
              <input
                value={addForm.site_id}
                onChange={(e) => setAddForm((s) => ({ ...s, site_id: e.target.value }))}
                placeholder="default"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium">Local Controller Username (optional)</span>
              <input
                value={addForm.local_user}
                onChange={(e) => setAddForm((s) => ({ ...s, local_user: e.target.value }))}
                placeholder="monitor"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>

            <label className="space-y-1 text-xs">
              <span className="font-medium">Local Controller Password (optional)</span>
              <input
                type="password"
                autoComplete="new-password"
                value={addForm.local_pass}
                onChange={(e) => setAddForm((s) => ({ ...s, local_pass: e.target.value }))}
                placeholder="Local read-only account password"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs">
              <span className="font-medium">Description (optional)</span>
              <input
                value={addForm.description}
                onChange={(e) => setAddForm((s) => ({ ...s, description: e.target.value }))}
                placeholder="Notes on location, uplink ISP, or VLAN scope"
                className="w-full rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <div className="flex flex-wrap items-end gap-4 pb-1 text-xs">
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={addForm.verify_tls}
                  onChange={(e) => setAddForm((s) => ({ ...s, verify_tls: e.target.checked }))}
                />
                Strict TLS Certificate Verification
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={addForm.is_default}
                  onChange={(e) => setAddForm((s) => ({ ...s, is_default: e.target.checked }))}
                />
                Set as Default Controller
              </label>
            </div>
          </div>

          {addTestResult ? (
            <div
              className={`rounded border px-3 py-2 text-xs ${
                addTestResult.ok
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
                  : "border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200"
              }`}
            >
              {addTestResult.ok
                ? `Probe succeeded in ${addTestResult.latency_ms}ms (${addTestResult.sites_detected} site(s) detected).`
                : `Probe failed (${addTestResult.error_category || addTestResult.status}): ${addTestResult.error_summary}`}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
            <button
              type="button"
              disabled={testingNew || !addForm.base_url || !addForm.api_key}
              onClick={handleTestNewConnection}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <Wifi className="h-3.5 w-3.5" />
              {testingNew ? "Testing…" : "Test Connection"}
            </button>
            <button
              type="submit"
              disabled={savingNew}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#155EEF] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#124EC9] disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {savingNew ? "Saving…" : "Save Controller"}
            </button>
          </div>
        </form>
      ) : null}

      {/* Registered Controllers Table */}
      <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold">
          <Server className="h-4 w-4 text-[#155EEF]" /> Managed UniFi Controllers ({devices.length})
        </h2>

        {devices.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#667085]">
            No managed UniFi controllers found. Click "Add UniFi Controller" to register one.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Controller</th>
                  <th className="py-2 pr-3">Endpoint & Site</th>
                  <th className="py-2 pr-3">Credentials</th>
                  <th className="py-2 pr-3">Health Status</th>
                  <th className="py-2 pr-3">Latency / Last Poll</th>
                  <th className="py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {devices.map((dev) => {
                  const isActive = dev.id === managedDeviceId;
                  const isBusy = busyId === dev.id;
                  return (
                    <tr
                      key={dev.id}
                      className={!dev.enabled ? "opacity-65" : undefined}
                    >
                      <td className="py-2.5 pr-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[#172B4D] dark:text-slate-100">
                          <span>{dev.name}</span>
                          {dev.is_default ? (
                            <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#155EEF] dark:bg-blue-950 dark:text-blue-300">
                              Default
                            </span>
                          ) : null}
                          {isActive ? (
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                              Selected
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-[#667085]">{dev.id}</div>
                        {dev.description ? (
                          <div className="mt-0.5 text-[11px] text-[#667085]">{dev.description}</div>
                        ) : null}
                      </td>

                      <td className="py-2.5 pr-3 align-top font-mono text-[11px]">
                        <div>{dev.base_url}</div>
                        <div className="text-[#667085]">
                          site: {dev.site_id} · TLS: {dev.verify_tls}
                        </div>
                      </td>

                      <td className="py-2.5 pr-3 align-top">
                        <div className="flex flex-wrap gap-1">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              dev.has_api_key
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {dev.has_api_key ? "API Key Stored" : "No API Key"}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              dev.has_local_credentials
                                ? "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300"
                                : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                            }`}
                          >
                            {dev.has_local_credentials ? "Local Auth Stored" : "API-Only"}
                          </span>
                        </div>
                      </td>

                      <td className="py-2.5 pr-3 align-top">
                        <StatusBadge
                          status={
                            dev.enabled
                              ? mapConnectionStatusToBadge(dev.connection_status)
                              : "offline"
                          }
                          label={dev.enabled ? dev.connection_status : "disabled"}
                        />
                        {dev.last_error_summary ? (
                          <div className="mt-1 max-w-xs text-[11px] text-rose-600 dark:text-rose-400">
                            {dev.last_error_summary}
                          </div>
                        ) : null}
                      </td>

                      <td className="py-2.5 pr-3 align-top text-[11px] text-[#667085] tabular-nums">
                        <div>
                          Latency:{" "}
                          <span className="font-mono font-medium text-[#172B4D] dark:text-slate-200">
                            {dev.last_latency_ms !== null ? `${dev.last_latency_ms}ms` : "Not collected"}
                          </span>
                        </div>
                        <div>
                          Success:{" "}
                          {dev.last_successful_connection_at
                            ? formatTimestamp(dev.last_successful_connection_at, useUtc)
                            : "Never"}
                        </div>
                      </td>

                      <td className="py-2.5 align-top text-right">
                        <div className="flex flex-wrap justify-end gap-1">
                          {dev.enabled && !isActive ? (
                            <button
                              type="button"
                              onClick={() => void setManagedDeviceId(dev.id)}
                              className="rounded border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-medium text-[#155EEF] hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300"
                            >
                              Switch To
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleTestExisting(dev)}
                            title="Test connection"
                            className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Wifi className="h-3 w-3" /> Test
                          </button>
                          {dev.enabled ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleSyncNow(dev)}
                              title="Sync telemetry now"
                              className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                            >
                              <RefreshCw className="h-3 w-3" /> Sync
                            </button>
                          ) : null}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openEditModal(dev)}
                            title="Edit controller"
                            className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Pencil className="h-3 w-3" /> Edit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openRotateModal(dev)}
                            title="Replace encrypted credentials"
                            className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <KeyRound className="h-3 w-3" /> Keys
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleToggleEnabled(dev)}
                            className="rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            {dev.enabled ? "Disable" : "Enable"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setAuditDevice(dev)}
                            title="View audit log"
                            className="inline-flex items-center gap-1 rounded border border-[#D0D5DD] px-2 py-1 text-[11px] hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <History className="h-3 w-3" /> Audit
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setDeletingDevice(dev)}
                            title="Deactivate controller (retains historical telemetry)"
                            className="inline-flex items-center gap-1 rounded border border-rose-200 px-2 py-1 text-[11px] text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3 w-3" /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Edit Modal */}
      {editingDevice ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Edit ${editingDevice.name}`}
        >
          <form
            onSubmit={handleSaveEdit}
            className="w-full max-w-lg space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
              <h3 className="text-sm font-semibold">Edit Controller: {editingDevice.name}</h3>
              <button
                type="button"
                onClick={() => setEditingDevice(null)}
                className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs">
                <span className="font-medium">Name *</span>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm((s) => ({ ...s, name: e.target.value }))}
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium">Base URL *</span>
                <input
                  required
                  type="url"
                  value={editForm.base_url}
                  onChange={(e) => setEditForm((s) => ({ ...s, base_url: e.target.value }))}
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium">Site Reference</span>
                <input
                  value={editForm.site_id}
                  onChange={(e) => setEditForm((s) => ({ ...s, site_id: e.target.value }))}
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1 text-xs">
                <span className="font-medium">Local Username</span>
                <input
                  value={editForm.local_user}
                  onChange={(e) => setEditForm((s) => ({ ...s, local_user: e.target.value }))}
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="space-y-1 text-xs sm:col-span-2">
                <span className="font-medium">Description</span>
                <input
                  value={editForm.description}
                  onChange={(e) => setEditForm((s) => ({ ...s, description: e.target.value }))}
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editForm.verify_tls === "true"}
                  onChange={(e) =>
                    setEditForm((s) => ({ ...s, verify_tls: e.target.checked ? "true" : "false" }))
                  }
                />
                Verify TLS certificates strictly
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editForm.is_default}
                  onChange={(e) => setEditForm((s) => ({ ...s, is_default: e.target.checked }))}
                />
                Default Controller
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setEditingDevice(null)}
                className="rounded border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingEdit}
                className="rounded bg-[#155EEF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#124EC9] disabled:opacity-50"
              >
                {savingEdit ? "Saving…" : "Save Changes"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Rotate Credentials Modal (never prefilled) */}
      {rotatingDevice ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Replace credentials for ${rotatingDevice.name}`}
        >
          <form
            onSubmit={handleSaveRotate}
            className="w-full max-w-md space-y-4 rounded-lg border border-[#D0D5DD] bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
              <h3 className="text-sm font-semibold">Replace Encrypted Credentials</h3>
              <button
                type="button"
                onClick={() => setRotatingDevice(null)}
                className="rounded p-1 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-[11px] text-[#667085]">
              Existing keys for <strong>{rotatingDevice.name}</strong> are stored encrypted and never displayed. Enter new values below only for the credentials you wish to replace.
            </p>
            <div className="space-y-3 text-xs">
              <label className="block space-y-1">
                <span className="font-medium">New Official Integration API Key</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={rotateForm.api_key}
                  onChange={(e) => setRotateForm((s) => ({ ...s, api_key: e.target.value }))}
                  placeholder="Leave blank to keep existing API key"
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium">Local Username</span>
                <input
                  value={rotateForm.local_user}
                  onChange={(e) => setRotateForm((s) => ({ ...s, local_user: e.target.value }))}
                  placeholder="monitor"
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
              <label className="block space-y-1">
                <span className="font-medium">New Local Controller Password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={rotateForm.local_pass}
                  onChange={(e) => setRotateForm((s) => ({ ...s, local_pass: e.target.value }))}
                  placeholder="Leave blank to keep existing local password"
                  className="w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setRotatingDevice(null)}
                className="rounded border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRotate || (!rotateForm.api_key.trim() && !rotateForm.local_pass)}
                className="rounded bg-[#155EEF] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#124EC9] disabled:opacity-50"
              >
                {savingRotate ? "Rotating…" : "Replace Credentials"}
              </button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Soft Deactivate Confirmation Modal */}
      {deletingDevice ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Remove ${deletingDevice.name}`}
        >
          <div className="w-full max-w-md space-y-4 rounded-lg border border-rose-200 bg-white p-5 shadow-xl dark:border-rose-900 dark:bg-slate-900">
            <h3 className="text-sm font-semibold text-rose-700 dark:text-rose-400">
              Remove Managed Controller?
            </h3>
            <p className="text-xs text-[#667085]">
              Removing <strong>{deletingDevice.name}</strong> ({deletingDevice.id}) stops active background collection and removes it from the device selector. Previously collected metrics, flows, and domain observations remain preserved in SQLite under <code className="font-mono">{deletingDevice.id}</code>.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingDevice(null)}
                className="rounded border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingDelete}
                onClick={() => void handleConfirmDelete()}
                className="rounded bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {savingDelete ? "Removing…" : "Confirm Removal"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Immutable Audit Log Panel */}
      {auditDevice ? (
        <section className="rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-sm font-semibold">
              <History className="h-4 w-4 text-[#155EEF]" /> Audit Log: {auditDevice.name}
            </h2>
            <button
              type="button"
              onClick={() => setAuditDevice(null)}
              className="rounded border border-[#D0D5DD] px-2 py-0.5 text-[11px] dark:border-slate-700"
            >
              Close
            </button>
          </div>
          {auditQuery.isLoading ? (
            <p className="text-xs text-[#667085]">Loading audit trail…</p>
          ) : (auditQuery.data?.data ?? []).length === 0 ? (
            <p className="text-xs text-[#667085]">No audit events recorded for this device.</p>
          ) : (
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
                  <tr>
                    <th className="py-1.5 pr-3">Timestamp</th>
                    <th className="py-1.5 pr-3">Action</th>
                    <th className="py-1.5 pr-3">Actor</th>
                    <th className="py-1.5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {auditQuery.data?.data.map((ev) => (
                    <tr key={ev.audit_id}>
                      <td className="py-1.5 pr-3 font-mono text-[11px] text-[#667085]">
                        {formatTimestamp(ev.created_at_utc, useUtc)}
                      </td>
                      <td className="py-1.5 pr-3 font-semibold">{ev.action}</td>
                      <td className="py-1.5 pr-3">{ev.actor}</td>
                      <td className="py-1.5 text-[#667085]">{ev.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </div>
  );
}
