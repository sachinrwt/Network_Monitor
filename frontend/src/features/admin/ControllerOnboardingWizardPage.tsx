import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageTabs } from "@/components/layout/PageTabs";
import { apiClient } from "@/lib/api-client";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";
import { validateControllerUrl, validateLabel } from "@shared/validation";

const STEPS = [
  "1. Prerequisites",
  "2. Details",
  "3. Credentials",
  "4. Trust",
  "5. Test & Probe",
  "6. Assign Users",
  "7. Display & Writes",
  "8. Review & Confirm",
  "9. First Sync",
];

export function ControllerOnboardingWizardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const usersQuery = useQuery({ queryKey: ["admin-users"], queryFn: () => apiClient.getUsers() });

  const [step, setStep] = useState(0);
  const [prereqHttps, setPrereqHttps] = useState(false);
  const [prereqNtp, setPrereqNtp] = useState(false);
  const [prereqCreds, setPrereqCreds] = useState(false);

  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [siteRef, setSiteRef] = useState("default");
  const [apiKey, setApiKey] = useState("");
  const [localUser, setLocalUser] = useState("");
  const [localPass, setLocalPass] = useState("");
  const [changeApiKey, setChangeApiKey] = useState("");

  const [certInfo, setCertInfo] = useState<{ sha256_fingerprint: string; subject: string } | null>(null);
  const [certConfirmed, setCertConfirmed] = useState(false);
  const [probeResult, setProbeResult] = useState<any | null>(null);
  const [assignments, setAssignments] = useState<Record<string, "none" | "view" | "manage">>({});
  const [displayEnabled, setDisplayEnabled] = useState(false);
  const [writesEnabled, setWritesEnabled] = useState(false);
  const [confirmPassword, setConfirmPassword] = useState("");
  const [syncResult, setSyncResult] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const detailsValid = validateLabel(name).ok && validateControllerUrl(baseUrl).ok;

  const canAdvance = () => {
    if (step === 0) return prereqHttps && prereqNtp && prereqCreds;
    if (step === 1) return detailsValid;
    if (step === 2) return apiKey.trim().length >= 8;
    if (step === 3) return Boolean(certInfo) && certConfirmed;
    if (step === 4) return Boolean(probeResult?.reachable);
    return true;
  };

  const handleInspectCert = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiClient.inspectDeviceCert(baseUrl.trim());
      setCertInfo(res.data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Certificate inspection failed");
    } finally {
      setBusy(false);
    }
  };

  const handleProbe = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiClient.probeDeviceCapabilities({
        base_url: baseUrl.trim(),
        api_key: apiKey.trim(),
        site_reference: siteRef.trim() || "default",
        tls_fingerprint_sha256: certInfo?.sha256_fingerprint,
      });
      setProbeResult(res.data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Capability probe failed");
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCreate = async () => {
    setError(null);
    setBusy(true);
    try {
      const preview = await apiClient.previewChange({
        action: "device_create",
        params: {
          name: name.trim(),
          base_url: baseUrl.trim(),
          site_reference: siteRef.trim() || "default",
          api_key: apiKey.trim(),
          local_user: localUser.trim() || undefined,
          local_password: localPass || undefined,
          change_api_key: changeApiKey.trim() || undefined,
          tls_fingerprint_sha256: certInfo?.sha256_fingerprint,
          display_enabled: displayEnabled,
          writes_enabled: writesEnabled,
          assignments: Object.entries(assignments)
            .filter(([, level]) => level !== "none")
            .map(([user_id, level]) => ({ user_id, level })),
        },
      });
      const confirmed = await apiClient.confirmChange(preview.data.change_id, {
        typed_confirmation: name.trim(),
        password: confirmPassword,
      });
      setSyncResult(confirmed.data);
      setStep(8);
      await queryClient.invalidateQueries({ queryKey: ["managed-devices"] });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save managed controller");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageTabs tabs={ADMIN_SECTION_TABS} />

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
          Add UniFi Controller Wizard
        </h1>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {STEPS.map((label, idx) => (
            <span
              key={label}
              className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                idx === step
                  ? "bg-[#155EEF] text-white"
                  : idx < step
                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                    : "bg-slate-100 text-[#667085] dark:bg-slate-800 dark:text-slate-400"
              }`}
            >
              {label}
            </span>
          ))}
        </div>

        {error ? (
          <div className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        ) : null}

        <div className="mt-5 space-y-3 text-xs">
          {step === 0 ? (
            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prereqHttps} onChange={(e) => setPrereqHttps(e.target.checked)} />
                Monitor server can reach controller over HTTPS (port 443)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prereqNtp} onChange={(e) => setPrereqNtp(e.target.checked)} />
                Clocks on server and controller are synchronised with NTP
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={prereqCreds} onChange={(e) => setPrereqCreds(e.target.checked)} />
                Integration API key and dedicated local read-only account are ready
              </label>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <label className="block font-medium">Display Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Block B Controller"
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium">Controller HTTPS URL</label>
                <input
                  type="text"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://172.17.30.1"
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium">Site Reference</label>
                <input
                  type="text"
                  value={siteRef}
                  onChange={(e) => setSiteRef(e.target.value)}
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block font-medium">Read-Only Integration API Key</label>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium">Optional Change API Key (separate credential)</label>
                <input
                  type="password"
                  value={changeApiKey}
                  onChange={(e) => setChangeApiKey(e.target.value)}
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium">Local Read-Only Username (optional)</label>
                <input
                  type="text"
                  value={localUser}
                  onChange={(e) => setLocalUser(e.target.value)}
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block font-medium">Local Read-Only Password (optional)</label>
                <input
                  type="password"
                  value={localPass}
                  onChange={(e) => setLocalPass(e.target.value)}
                  className="mt-1 w-full rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          ) : null}

          {step === 3 ? (
            <div className="space-y-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleInspectCert()}
                className="rounded bg-[#155EEF] px-3 py-1.5 font-medium text-white"
              >
                {busy ? "Inspecting..." : "Fetch Certificate Fingerprint"}
              </button>
              {certInfo ? (
                <div className="rounded border border-[#D0D5DD] bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                  <p>Subject: {certInfo.subject}</p>
                  <p className="mt-1 break-all font-mono text-[11px]">
                    SHA-256: {certInfo.sha256_fingerprint}
                  </p>
                  <label className="mt-2 flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      checked={certConfirmed}
                      onChange={(e) => setCertConfirmed(e.target.checked)}
                    />
                    I verified this SHA-256 fingerprint matches the controller
                  </label>
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 4 ? (
            <div className="space-y-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleProbe()}
                className="rounded bg-[#155EEF] px-3 py-1.5 font-medium text-white"
              >
                {busy ? "Probing..." : "Test Connection & Capability Probe"}
              </button>
              {probeResult ? (
                <div className="grid gap-2 sm:grid-cols-4">
                  {Object.entries(probeResult.checks || {}).map(([k, v]: [string, any]) => (
                    <div key={k} className="rounded border border-[#D0D5DD] p-2 dark:border-slate-800">
                      <span className="font-semibold uppercase">{k}:</span> {v.status}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {step === 5 ? (
            <div className="space-y-2">
              <p className="text-[#667085]">Choose View or Manage access for non-Admin users:</p>
              {(usersQuery.data?.data ?? [])
                .filter((u: any) => u.role !== "admin")
                .map((u: any) => (
                  <div key={u.id} className="flex items-center justify-between">
                    <span>{u.username} ({u.role})</span>
                    <select
                      value={assignments[u.id] || "none"}
                      onChange={(e) =>
                        setAssignments((prev) => ({
                          ...prev,
                          [u.id]: e.target.value as "none" | "view" | "manage",
                        }))
                      }
                      className="rounded border border-[#D0D5DD] px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="none">No access</option>
                      <option value="view">View</option>
                      {u.role === "network_engineer" ? <option value="manage">Manage</option> : null}
                    </select>
                  </div>
                ))}
            </div>
          ) : null}

          {step === 6 ? (
            <div className="space-y-2">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={displayEnabled} onChange={(e) => setDisplayEnabled(e.target.checked)} />
                Allow this device on public /display (default off)
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={writesEnabled} onChange={(e) => setWritesEnabled(e.target.checked)} />
                Enable controlled write actions for this device (default off)
              </label>
            </div>
          ) : null}

          {step === 7 ? (
            <div className="space-y-3">
              <div className="rounded border border-[#D0D5DD] bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
                <p><strong>Controller:</strong> {name} ({baseUrl})</p>
                <p><strong>Site:</strong> {siteRef}</p>
                <p><strong>Pinned SHA-256:</strong> {certInfo?.sha256_fingerprint || "None"}</p>
                <p><strong>Public /display:</strong> {displayEnabled ? "Enabled" : "Disabled"}</p>
                <p><strong>Controller Writes:</strong> {writesEnabled ? "Enabled" : "Disabled"}</p>
              </div>
              <div>
                <label className="block font-medium">Enter your Admin password to confirm</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="mt-1 w-full max-w-xs rounded border border-[#D0D5DD] px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <button
                type="button"
                disabled={busy || !confirmPassword}
                onClick={() => void handleConfirmCreate()}
                className="rounded bg-[#155EEF] px-4 py-1.5 font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Saving..." : "Confirm & Add Controller"}
              </button>
            </div>
          ) : null}

          {step === 8 ? (
            <div className="space-y-3">
              <p className="font-semibold text-emerald-700">
                Controller saved and ready.
              </p>
              <pre className="rounded bg-slate-50 p-2 text-[11px] dark:bg-slate-950">
                {JSON.stringify(syncResult, null, 2)}
              </pre>
              <button
                type="button"
                onClick={() => navigate("/admin/devices")}
                className="rounded bg-[#155EEF] px-3 py-1.5 font-medium text-white"
              >
                Go to Device Management
              </button>
            </div>
          ) : null}
        </div>

        {step < 8 ? (
          <div className="mt-6 flex justify-between border-t border-[#D0D5DD] pt-4 dark:border-slate-800">
            <button
              type="button"
              disabled={step === 0}
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              className="rounded border border-[#D0D5DD] px-3 py-1.5 text-xs font-medium disabled:opacity-40"
            >
              Back
            </button>
            {step < 7 ? (
              <button
                type="button"
                disabled={!canAdvance()}
                onClick={() => setStep((s) => Math.min(7, s + 1))}
                className="rounded bg-[#155EEF] px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40"
              >
                Next
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
