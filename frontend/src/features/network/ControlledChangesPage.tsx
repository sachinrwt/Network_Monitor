import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { validateIpv4, validateLabel, validateMac, validateVlanId } from "@shared/validation";

export function ControlledChangesPage() {
  const { managedDeviceId } = useGlobalFilters();
  const queryClient = useQueryClient();

  const catalogQuery = useQuery({
    queryKey: ["change-catalog", managedDeviceId],
    queryFn: () => apiClient.getChangeCatalog(managedDeviceId),
  });
  const historyQuery = useQuery({
    queryKey: ["change-history", managedDeviceId],
    queryFn: () => apiClient.listChanges(managedDeviceId),
  });

  const [action, setAction] = useState("unifi_device_rename");
  const [targetDeviceId, setTargetDeviceId] = useState("");
  const [nameInput, setNameInput] = useState("");
  const [macInput, setMacInput] = useState("");
  const [ipInput, setIpInput] = useState("");
  const [vlanInput, setVlanInput] = useState("");
  const [portInput, setPortInput] = useState("");

  const [previewPlan, setPreviewPlan] = useState<any | null>(null);
  const [typedConfirm, setTypedConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const catalog = catalogQuery.data?.data;

  const handlePreview = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setStatusMsg(null);
    const params: Record<string, unknown> = {};
    if (action === "unifi_device_rename") {
      const n = validateLabel(nameInput, { field: "name" });
      if (!n.ok) return setError(n.error.message);
      params.unifi_device_id = targetDeviceId.trim();
      params.name = n.value;
    } else if (action === "client_alias_set") {
      const m = validateMac(macInput, { deviceOnly: true });
      if (!m.ok) return setError(m.error.message);
      const a = validateLabel(nameInput, { field: "alias" });
      if (!a.ok) return setError(a.error.message);
      params.mac = m.value;
      params.alias = a.value;
    } else if (action === "client_fixed_ip_set") {
      const m = validateMac(macInput, { deviceOnly: true });
      if (!m.ok) return setError(m.error.message);
      const ip = validateIpv4(ipInput, { hostOnly: true });
      if (!ip.ok) return setError(ip.error.message);
      params.mac = m.value;
      params.ip = ip.value;
    } else if (action === "switch_port_profile_set") {
      const v = validateVlanId(vlanInput);
      if (!v.ok) return setError(v.error.message);
      params.switch_id = targetDeviceId.trim();
      params.port_idx = Number(portInput);
      params.native_vlan = v.value;
    } else if (action === "switch_port_state_set") {
      params.switch_id = targetDeviceId.trim();
      params.port_idx = Number(portInput);
      params.enabled = true;
    } else if (action === "unifi_device_restart") {
      params.unifi_device_id = targetDeviceId.trim();
    }

    try {
      const res = await apiClient.previewChange({
        device_id: managedDeviceId,
        action,
        params,
      });
      setPreviewPlan(res.data);
      setTypedConfirm("");
      setPassword("");
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Preview failed");
    }
  };

  const handleConfirm = async () => {
    if (!previewPlan) return;
    setError(null);
    try {
      const res = await apiClient.confirmChange(previewPlan.change_id, {
        typed_confirmation: typedConfirm || undefined,
        password: password || undefined,
      });
      setStatusMsg(`Change ${res.data.status}: ${res.data.action}`);
      setPreviewPlan(null);
      await queryClient.invalidateQueries({ queryKey: ["change-history", managedDeviceId] });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Confirmation failed");
    }
  };

  const handleCancel = async () => {
    if (!previewPlan) return;
    await apiClient.cancelChange(previewPlan.change_id);
    setPreviewPlan(null);
    setStatusMsg("Change cancelled.");
    await queryClient.invalidateQueries({ queryKey: ["change-history", managedDeviceId] });
  };

  return (
    <div className="space-y-5">
      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
          Controlled Controller Changes
        </h1>
        <p className="mt-1 text-xs text-[#667085] dark:text-slate-400">
          Two-step server-verified change workflow. Global writes:{" "}
          <strong>{catalog?.global_writes_enabled ? "Enabled" : "Disabled"}</strong> · Device writes:{" "}
          <strong>{catalog?.device_writes_enabled ? "Enabled" : "Disabled"}</strong>
        </p>

        {error ? (
          <div className="mt-3 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}
        {statusMsg ? (
          <div className="mt-3 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
            {statusMsg}
          </div>
        ) : null}

        <form onSubmit={handlePreview} className="mt-4 grid gap-3 sm:grid-cols-4 text-xs">
          <select
            value={action}
            onChange={(e) => setAction(e.target.value)}
            className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
          >
            {(catalog?.actions ?? []).map((a: any) => (
              <option key={a.action} value={a.action}>
                {a.label} ({a.risk} risk)
              </option>
            ))}
          </select>

          {action === "unifi_device_rename" ||
          action === "unifi_device_restart" ||
          action === "switch_port_profile_set" ||
          action === "switch_port_state_set" ? (
            <input
              type="text"
              placeholder="UniFi Device ID"
              value={targetDeviceId}
              onChange={(e) => setTargetDeviceId(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          {action === "unifi_device_rename" || action === "client_alias_set" ? (
            <input
              type="text"
              placeholder="New name / alias"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          {action === "client_alias_set" || action === "client_fixed_ip_set" ? (
            <input
              type="text"
              placeholder="Client MAC (aa:bb:cc:dd:ee:ff)"
              value={macInput}
              onChange={(e) => setMacInput(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          {action === "client_fixed_ip_set" ? (
            <input
              type="text"
              placeholder="Reserved IPv4"
              value={ipInput}
              onChange={(e) => setIpInput(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          {action === "switch_port_profile_set" || action === "switch_port_state_set" ? (
            <input
              type="number"
              placeholder="Port #"
              value={portInput}
              onChange={(e) => setPortInput(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          {action === "switch_port_profile_set" ? (
            <input
              type="number"
              placeholder="Native VLAN ID"
              value={vlanInput}
              onChange={(e) => setVlanInput(e.target.value)}
              className="rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
            />
          ) : null}

          <button
            type="submit"
            className="rounded bg-[#155EEF] px-3 py-1.5 font-medium text-white hover:bg-[#124EC9]"
          >
            Preview Change
          </button>
        </form>
      </div>

      {previewPlan ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50/70 p-5 text-xs dark:border-amber-900 dark:bg-amber-950/20">
          <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            Confirm Change Plan ({previewPlan.risk} risk)
          </h2>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <div>
              <p className="font-medium">Before:</p>
              <pre className="mt-1 rounded bg-white p-2 text-[11px] dark:bg-slate-950">
                {JSON.stringify(previewPlan.before, null, 2)}
              </pre>
            </div>
            <div>
              <p className="font-medium">After:</p>
              <pre className="mt-1 rounded bg-white p-2 text-[11px] dark:bg-slate-950">
                {JSON.stringify(previewPlan.after, null, 2)}
              </pre>
            </div>
          </div>

          {previewPlan.confirmation?.type === "typed" ? (
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              <input
                type="text"
                placeholder={`Type '${previewPlan.confirmation.expected}' to confirm`}
                value={typedConfirm}
                onChange={(e) => setTypedConfirm(e.target.value)}
                className="rounded border border-[#D0D5DD] bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="password"
                placeholder="Re-enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="rounded border border-[#D0D5DD] bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
          ) : null}

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void handleConfirm()}
              className="rounded bg-[#155EEF] px-3.5 py-1.5 font-semibold text-white"
            >
              Confirm & Apply
            </button>
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="rounded border border-[#D0D5DD] bg-white px-3.5 py-1.5 font-medium text-[#172B4D]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">Recent Changes</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">ID</th>
                <th className="py-2 pr-3">Action</th>
                <th className="py-2 pr-3">Target</th>
                <th className="py-2 pr-3">Risk</th>
                <th className="py-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(historyQuery.data?.data ?? []).map((c: any) => (
                <tr key={c.id}>
                  <td className="py-2 pr-3 font-mono text-[11px]">{c.id}</td>
                  <td className="py-2 pr-3">{c.action}</td>
                  <td className="py-2 pr-3">{c.target_id || "—"}</td>
                  <td className="py-2 pr-3">{c.risk}</td>
                  <td className="py-2">{c.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
