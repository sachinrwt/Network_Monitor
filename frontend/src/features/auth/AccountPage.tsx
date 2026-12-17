import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/permissions";

export function AccountPage() {
  const { user, refreshSession } = useAuth();
  const queryClient = useQueryClient();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);

  const [enrolSecret, setEnrolSecret] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [totpErr, setTotpErr] = useState<string | null>(null);

  const sessionsQuery = useQuery({
    queryKey: ["auth-sessions"],
    queryFn: () => apiClient.getSessions(),
  });

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwMsg(null);
    setPwErr(null);
    try {
      await apiClient.changePassword({ currentPassword, newPassword });
      setCurrentPassword("");
      setNewPassword("");
      setPwMsg("Password updated.");
      await refreshSession();
    } catch (err: unknown) {
      setPwErr(err instanceof Error ? err.message : "Failed to update password");
    }
  };

  const handleStartTotp = async () => {
    setTotpErr(null);
    try {
      const res = await apiClient.enrolTotp();
      setEnrolSecret(res.data);
    } catch (err: unknown) {
      setTotpErr(err instanceof Error ? err.message : "Failed to start TOTP enrolment");
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setTotpErr(null);
    try {
      const res = await apiClient.verifyTotp(totpCode.trim());
      setRecoveryCodes(res.data.recovery_codes);
      setEnrolSecret(null);
      setTotpCode("");
      await refreshSession();
    } catch (err: unknown) {
      setTotpErr(err instanceof Error ? err.message : "Invalid TOTP code");
    }
  };

  const handleRevoke = async (prefix: string) => {
    await apiClient.revokeSession(prefix);
    await queryClient.invalidateQueries({ queryKey: ["auth-sessions"] });
  };

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
          Account & Security
        </h1>
        <p className="mt-1 text-xs text-[#667085] dark:text-slate-400">
          Signed in as <span className="font-medium text-[#172B4D] dark:text-slate-200">{user.username}</span> · Role:{" "}
          <span className="font-medium">{ROLE_LABELS[user.role]}</span>
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">Change Password</h2>
          {pwMsg ? <p className="mt-2 text-xs text-emerald-600">{pwMsg}</p> : null}
          {pwErr ? <p className="mt-2 text-xs text-red-600">{pwErr}</p> : null}
          <form onSubmit={handlePasswordChange} className="mt-3 space-y-3">
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Current password
              </label>
              <input
                type="password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                New password (min 12 chars)
              </label>
              <input
                type="password"
                required
                minLength={12}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <button
              type="submit"
              className="rounded-md bg-[#155EEF] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
            >
              Update password
            </button>
          </form>
        </div>

        <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            Two-Factor Authentication (TOTP)
          </h2>
          <p className="mt-1 text-xs text-[#667085] dark:text-slate-400">
            Status: {user.totp_enabled ? "Enabled" : "Not enabled"}
          </p>
          {totpErr ? <p className="mt-2 text-xs text-red-600">{totpErr}</p> : null}
          {!enrolSecret && !recoveryCodes ? (
            <button
              type="button"
              onClick={handleStartTotp}
              className="mt-3 rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D] hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              {user.totp_enabled ? "Re-enrol TOTP secret" : "Enrol Authenticator App"}
            </button>
          ) : null}

          {enrolSecret ? (
            <form onSubmit={handleVerifyTotp} className="mt-3 space-y-2.5">
              <div className="rounded bg-slate-50 p-2.5 text-xs dark:bg-slate-950">
                <p className="font-medium text-[#172B4D] dark:text-slate-200">Secret key:</p>
                <code className="mt-0.5 block break-all text-[11px] text-[#155EEF]">
                  {enrolSecret.secret}
                </code>
              </div>
              <input
                type="text"
                required
                inputMode="numeric"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder="Enter 6-digit code to verify"
                className="w-full rounded-md border border-[#D0D5DD] px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
              <button
                type="submit"
                className="rounded-md bg-[#155EEF] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
              >
                Verify & Enable 2FA
              </button>
            </form>
          ) : null}

          {recoveryCodes ? (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs dark:border-amber-900 dark:bg-amber-950/30">
              <p className="font-semibold text-amber-900 dark:text-amber-200">
                Save these single-use recovery codes (shown once):
              </p>
              <div className="mt-2 grid grid-cols-2 gap-1 font-mono text-[11px]">
                {recoveryCodes.map((c) => (
                  <span key={c}>{c}</span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">Active Sessions</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-4">Session</th>
                <th className="py-2 pr-4">Source IP</th>
                <th className="py-2 pr-4">Last Seen</th>
                <th className="py-2 pr-4">Expires</th>
                <th className="py-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(sessionsQuery.data?.data ?? []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-3 text-[#667085]">
                    No active server sessions recorded.
                  </td>
                </tr>
              ) : (
                (sessionsQuery.data?.data ?? []).map((s: any) => (
                  <tr key={s.id_prefix}>
                    <td className="py-2 pr-4 font-mono">{s.id_prefix}</td>
                    <td className="py-2 pr-4">{s.source_ip || "—"}</td>
                    <td className="py-2 pr-4">{s.last_seen_at}</td>
                    <td className="py-2 pr-4">{s.expires_at}</td>
                    <td className="py-2">
                      <button
                        type="button"
                        onClick={() => void handleRevoke(s.id_prefix)}
                        className="text-xs font-medium text-red-600 hover:underline"
                      >
                        Revoke
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
