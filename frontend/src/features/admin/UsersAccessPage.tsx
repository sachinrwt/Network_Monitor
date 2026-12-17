import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageTabs } from "@/components/layout/PageTabs";
import { apiClient } from "@/lib/api-client";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";
import { ROLE_LABELS, type Role } from "@/lib/permissions";
import { validateLabel, validateUsername } from "@shared/validation";

export function UsersAccessPage() {
  const queryClient = useQueryClient();
  const usersQuery = useQuery({ queryKey: ["admin-users"], queryFn: () => apiClient.getUsers() });
  const devicesQuery = useQuery({ queryKey: ["managed-devices"], queryFn: () => apiClient.getManagedDevices() });
  const settingsQuery = useQuery({ queryKey: ["admin-settings"], queryFn: () => apiClient.getAdminSettings() });

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [password, setPassword] = useState("");
  const [formErr, setFormErr] = useState<string | null>(null);

  const [assignUser, setAssignUser] = useState<any | null>(null);
  const [assignMap, setAssignMap] = useState<Record<string, "none" | "view" | "manage">>({});

  const devices = devicesQuery.data?.data ?? [];

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    const u = validateUsername(username);
    if (!u.ok) return setFormErr(u.error.message);
    const d = validateLabel(displayName || u.value, { field: "display_name" });
    if (!d.ok) return setFormErr(d.error.message);
    if (password.length < 12) return setFormErr("Password must be at least 12 characters.");
    try {
      await apiClient.createUser({
        username: u.value,
        displayName: d.value,
        role,
        password,
        mustChangePassword: true,
      });
      setUsername("");
      setDisplayName("");
      setPassword("");
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
    } catch (err: unknown) {
      setFormErr(err instanceof Error ? err.message : "Failed to create user");
    }
  };

  const openAssignments = (u: any) => {
    const map: Record<string, "none" | "view" | "manage"> = {};
    for (const dev of devices) map[dev.id] = "none";
    for (const a of u.assignments ?? []) {
      map[a.device_id] = a.level === "manage" ? "manage" : "view";
    }
    setAssignMap(map);
    setAssignUser(u);
  };

  const saveAssignments = async () => {
    if (!assignUser) return;
    const assignments = Object.entries(assignMap)
      .filter(([, level]) => level !== "none")
      .map(([device_id, level]) => ({
        device_id,
        level: (assignUser.role === "viewer" ? "view" : level) as "view" | "manage",
      }));
    await apiClient.setUserAssignments(assignUser.id, assignments);
    setAssignUser(null);
    await queryClient.invalidateQueries({ queryKey: ["admin-users"] });
  };

  const toggleSetting = async (key: string, currentVal: boolean) => {
    await apiClient.updateAdminSettings({ [key]: !currentVal });
    await queryClient.invalidateQueries({ queryKey: ["admin-settings"] });
  };

  const settings = settingsQuery.data?.data ?? {};

  return (
    <div className="space-y-6">
      <PageTabs tabs={ADMIN_SECTION_TABS} />

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
          Users & Device Access Control
        </h1>
        <p className="mt-1 text-xs text-[#667085] dark:text-slate-400">
          Assign Admin, Network Engineer, or Viewer roles and per-controller View/Manage permissions.
        </p>

        {formErr ? <p className="mt-3 text-xs text-red-600">{formErr}</p> : null}

        <form onSubmit={handleCreateUser} className="mt-4 grid gap-3 sm:grid-cols-5">
          <input
            type="text"
            placeholder="Username (e.g. r.sharma)"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <input
            type="text"
            placeholder="Display name"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as Role)}
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          >
            <option value="viewer">Viewer</option>
            <option value="network_engineer">Network Engineer</option>
            <option value="admin">Admin</option>
          </select>
          <input
            type="password"
            placeholder="Initial password (min 12)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="rounded-md border border-[#D0D5DD] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          <button
            type="submit"
            className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
          >
            Create User
          </button>
        </form>

        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#D0D5DD] text-[#667085] dark:border-slate-800">
              <tr>
                <th className="py-2 pr-4">Username</th>
                <th className="py-2 pr-4">Name</th>
                <th className="py-2 pr-4">Role</th>
                <th className="py-2 pr-4">2FA</th>
                <th className="py-2 pr-4">Assignments</th>
                <th className="py-2">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(usersQuery.data?.data ?? []).map((u: any) => (
                <tr key={u.id}>
                  <td className="py-2 pr-4 font-medium text-[#172B4D] dark:text-slate-100">{u.username}</td>
                  <td className="py-2 pr-4">{u.display_name}</td>
                  <td className="py-2 pr-4">{ROLE_LABELS[u.role as Role] ?? u.role}</td>
                  <td className="py-2 pr-4">{u.totp_enabled ? "Enabled" : "Off"}</td>
                  <td className="py-2 pr-4">
                    {u.role === "admin"
                      ? "All devices (Manage)"
                      : (u.assignments ?? []).length === 0
                        ? "None"
                        : u.assignments.map((a: any) => `${a.device_id}:${a.level}`).join(", ")}
                  </td>
                  <td className="py-2">
                    {u.role !== "admin" ? (
                      <button
                        type="button"
                        onClick={() => openAssignments(u)}
                        className="text-xs font-medium text-[#155EEF] hover:underline"
                      >
                        Assign Devices
                      </button>
                    ) : (
                      <span className="text-[#667085]">Implicit Admin</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {assignUser ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-4 dark:border-blue-900 dark:bg-blue-950/20">
          <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
            Device Assignments for {assignUser.username} ({ROLE_LABELS[assignUser.role as Role]})
          </h2>
          <div className="mt-3 space-y-2">
            {devices.map((d) => (
              <div key={d.id} className="flex items-center justify-between text-xs">
                <span>{d.name} ({d.id})</span>
                <select
                  value={assignMap[d.id] || "none"}
                  onChange={(e) =>
                    setAssignMap((prev) => ({
                      ...prev,
                      [d.id]: e.target.value as "none" | "view" | "manage",
                    }))
                  }
                  className="rounded border border-[#D0D5DD] bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="none">No access</option>
                  <option value="view">View only</option>
                  {assignUser.role === "network_engineer" ? (
                    <option value="manage">Manage (View + Controlled Changes)</option>
                  ) : null}
                </select>
              </div>
            ))}
          </div>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void saveAssignments()}
              className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
            >
              Save Assignments
            </button>
            <button
              type="button"
              onClick={() => setAssignUser(null)}
              className="rounded-md border border-[#D0D5DD] bg-white px-3 py-1.5 text-xs font-medium text-[#172B4D]"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">
          Security & Privacy Guardrails
        </h2>
        <div className="mt-3 space-y-2.5 text-xs">
          <label className="flex items-center justify-between">
            <span>Global Controller Writes Enabled (`CONTROLLER_WRITES_ENABLED`)</span>
            <input
              type="checkbox"
              checked={Boolean(settings.CONTROLLER_WRITES_ENABLED)}
              onChange={() => void toggleSetting("CONTROLLER_WRITES_ENABLED", Boolean(settings.CONTROLLER_WRITES_ENABLED))}
            />
          </label>
          <label className="flex items-center justify-between">
            <span>Allow Viewer role to see per-client names (`VIEWER_SEES_CLIENT_NAMES`)</span>
            <input
              type="checkbox"
              checked={Boolean(settings.VIEWER_SEES_CLIENT_NAMES)}
              onChange={() => void toggleSetting("VIEWER_SEES_CLIENT_NAMES", Boolean(settings.VIEWER_SEES_CLIENT_NAMES))}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
