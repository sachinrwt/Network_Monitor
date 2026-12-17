import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { validateLabel, validateUsername } from "@shared/validation";

export function LoginPage() {
  const { needsInitialSetup, login, setupInitialAdmin } = useAuth();
  const navigate = useNavigate();

  const [setupToken, setSetupToken] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [requiresTotp, setRequiresTotp] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const u = validateUsername(username);
    if (!u.ok) return setError(u.error.message);
    const d = validateLabel(displayName || u.value, { field: "display_name" });
    if (!d.ok) return setError(d.error.message);
    if (password.length < 12) return setError("Password must be at least 12 characters.");

    setSubmitting(true);
    try {
      await setupInitialAdmin({
        setupToken: setupToken.trim(),
        username: u.value,
        displayName: d.value,
        password,
      });
      navigate("/", { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Initial setup failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      return setError("Username and password are required.");
    }
    setSubmitting(true);
    try {
      const res = await login({
        username: username.trim(),
        password,
        totpCode: requiresTotp && !useRecovery ? totpCode.trim() : undefined,
        recoveryCode: requiresTotp && useRecovery ? recoveryCode.trim() : undefined,
      });
      if (res.requires_totp) {
        setRequiresTotp(true);
        return;
      }
      if (res.must_change_password) {
        navigate("/account", { replace: true });
        return;
      }
      navigate("/", { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#F5F7FA] px-4 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-xl border border-[#D0D5DD] bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#155EEF] text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
              {needsInitialSetup ? "First-Run Admin Setup" : "UniFi Network Monitor"}
            </h1>
            <p className="text-xs text-[#667085] dark:text-slate-400">
              {needsInitialSetup
                ? "Enter the one-time setup token from the server log to create the primary Admin."
                : "Sign in with your monitor account."}
            </p>
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
          >
            {error}
          </div>
        ) : null}

        {needsInitialSetup ? (
          <form onSubmit={handleSetup} className="mt-5 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                One-time setup token
              </label>
              <input
                type="password"
                required
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                placeholder="Paste token from server startup log"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Admin username
              </label>
              <input
                type="text"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                placeholder="e.g. admin.primary"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Display name
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                placeholder="Primary Administrator"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Password (min 12 chars)
              </label>
              <input
                type="password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-[#155EEF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#124EC9] disabled:opacity-50"
            >
              {submitting ? "Creating Admin..." : "Create Primary Admin"}
            </button>
          </form>
        ) : (
          <form onSubmit={handleLogin} className="mt-5 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Username
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#172B4D] dark:text-slate-200">
                Password
              </label>
              <input
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-md border border-[#D0D5DD] px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
            {requiresTotp ? (
              <div className="rounded-md border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900 dark:bg-blue-950/30">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[#172B4D] dark:text-slate-200">
                    {useRecovery ? "Recovery Code" : "6-digit Authenticator Code"}
                  </label>
                  <button
                    type="button"
                    onClick={() => setUseRecovery((v) => !v)}
                    className="text-[11px] font-medium text-[#155EEF] hover:underline"
                  >
                    {useRecovery ? "Use authenticator code" : "Use recovery code"}
                  </button>
                </div>
                {useRecovery ? (
                  <input
                    type="text"
                    required
                    value={recoveryCode}
                    onChange={(e) => setRecoveryCode(e.target.value)}
                    placeholder="XXXX-XXXX"
                    className="mt-1.5 w-full rounded-md border border-[#D0D5DD] bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                ) : (
                  <input
                    type="text"
                    required
                    inputMode="numeric"
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    placeholder="123456"
                    className="mt-1.5 w-full rounded-md border border-[#D0D5DD] bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                )}
              </div>
            ) : null}
            <button
              type="submit"
              disabled={submitting}
              className="w-full rounded-md bg-[#155EEF] px-4 py-2 text-xs font-semibold text-white hover:bg-[#124EC9] disabled:opacity-50"
            >
              {submitting ? "Signing in..." : requiresTotp ? "Verify & Sign in" : "Sign in"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
