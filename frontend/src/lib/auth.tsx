import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiClient, setClientAuthHeaders, setClientCsrfToken } from "./api-client";
import { hasPermission, normalizeLegacyRole, type Permission, type Role } from "./permissions";

export interface AuthUser {
  id: string;
  username: string;
  name: string;
  email: string;
  role: Role;
  totp_enabled?: boolean;
  must_change_password?: boolean;
}

interface AuthContextValue {
  user: AuthUser;
  authenticated: boolean;
  loading: boolean;
  needsInitialSetup: boolean;
  viewerSeesClientNames: boolean;
  csrfToken: string | null;
  setRole: (role: Role) => void;
  can: (permission: Permission) => boolean;
  refreshSession: () => Promise<void>;
  login: (payload: {
    username: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
  }) => Promise<{ requires_totp?: boolean; must_change_password?: boolean }>;
  setupInitialAdmin: (payload: {
    setupToken: string;
    username: string;
    displayName: string;
    password: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const USE_MOCKS = (import.meta.env.VITE_USE_MOCKS ?? "true") !== "false";

function makeDefaultUser(role: Role): AuthUser {
  return {
    id: "usr-01",
    username: role === "admin" ? "admin" : role === "viewer" ? "viewer" : "netops",
    name: role === "admin" ? "Primary Admin" : role === "viewer" ? "Dashboard Viewer" : "NetOps Engineer",
    email: `${role}@hospital.local`,
    role,
  };
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  initialRole,
}: {
  children: React.ReactNode;
  initialRole?: Role | string;
}) {
  const resolvedInitialRole: Role = initialRole
    ? normalizeLegacyRole(initialRole)
    : "network_engineer";

  const isMockOrTest = USE_MOCKS || Boolean(initialRole);
  const [user, setUser] = useState<AuthUser>(() => makeDefaultUser(resolvedInitialRole));
  const [authenticated, setAuthenticated] = useState<boolean>(isMockOrTest);
  const [loading, setLoading] = useState<boolean>(!isMockOrTest);
  const [needsInitialSetup, setNeedsInitialSetup] = useState<boolean>(false);
  const [viewerSeesClientNames, setViewerSeesClientNames] = useState<boolean>(false);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);

  setClientAuthHeaders(user.role, user.username || user.email);
  setClientCsrfToken(csrfToken);

  useEffect(() => {
    setClientAuthHeaders(user.role, user.username || user.email);
  }, [user.role, user.username, user.email]);

  useEffect(() => {
    setClientCsrfToken(csrfToken);
  }, [csrfToken]);

  const refreshSession = useCallback(async () => {
    if (isMockOrTest) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const me = await apiClient.getAuthMe();
      const u = me.data.user;
      setUser({
        id: u.id,
        username: u.username,
        name: u.display_name || u.username,
        email: u.username,
        role: normalizeLegacyRole(u.role),
        totp_enabled: Boolean(u.totp_enabled),
        must_change_password: Boolean(u.must_change_password),
      });
      setCsrfToken(me.data.csrf_token ?? null);
      setViewerSeesClientNames(Boolean(me.data.viewer_sees_client_names));
      setAuthenticated(true);
      setNeedsInitialSetup(false);
    } catch {
      setAuthenticated(false);
      setCsrfToken(null);
      try {
        const st = await apiClient.getSetupStatus();
        setNeedsInitialSetup(Boolean(st.data.needs_initial_setup));
      } catch {
        setNeedsInitialSetup(false);
      }
    } finally {
      setLoading(false);
    }
  }, [isMockOrTest]);

  useEffect(() => {
    if (!isMockOrTest) {
      void refreshSession();
    }
  }, [isMockOrTest, refreshSession]);

  const setRole = (role: Role) => {
    if (!isMockOrTest) return;
    setUser((prev) => ({ ...prev, role }));
  };

  const login = async (payload: {
    username: string;
    password: string;
    totpCode?: string;
    recoveryCode?: string;
  }) => {
    if (isMockOrTest) {
      setAuthenticated(true);
      return { requires_totp: false };
    }
    const res = await apiClient.login(payload);
    if (res.data.requires_totp) {
      return { requires_totp: true };
    }
    if (res.data.user) {
      const u = res.data.user;
      setUser({
        id: u.id,
        username: u.username,
        name: u.display_name || u.username,
        email: u.username,
        role: normalizeLegacyRole(u.role),
        totp_enabled: Boolean(u.totp_enabled),
        must_change_password: Boolean(u.must_change_password),
      });
    }
    setCsrfToken(res.data.csrf_token ?? null);
    setAuthenticated(true);
    setNeedsInitialSetup(false);
    return {
      requires_totp: false,
      must_change_password: Boolean(res.data.must_change_password),
    };
  };

  const setupInitialAdmin = async (payload: {
    setupToken: string;
    username: string;
    displayName: string;
    password: string;
  }) => {
    if (isMockOrTest) {
      setAuthenticated(true);
      setNeedsInitialSetup(false);
      return;
    }
    const res = await apiClient.setupInitialAdmin(payload);
    const u = res.data.user;
    setUser({
      id: u.id,
      username: u.username,
      name: u.display_name || u.username,
      email: u.username,
      role: normalizeLegacyRole(u.role),
      totp_enabled: Boolean(u.totp_enabled),
      must_change_password: false,
    });
    setCsrfToken(res.data.csrf_token ?? null);
    setAuthenticated(true);
    setNeedsInitialSetup(false);
  };

  const logout = async () => {
    if (!isMockOrTest) {
      try {
        await apiClient.logout();
      } catch {
        // ignore network error on logout
      }
    }
    setCsrfToken(null);
    setAuthenticated(false);
  };

  const can = (permission: Permission) => hasPermission(user.role, permission);

  return (
    <AuthContext.Provider
      value={{
        user,
        authenticated,
        loading,
        needsInitialSetup,
        viewerSeesClientNames,
        csrfToken,
        setRole,
        can,
        refreshSession,
        login,
        setupInitialAdmin,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
