import React, { createContext, useContext, useEffect, useState } from "react";
import { setClientAuthHeaders } from "./api-client";
import { hasPermission, type Permission, type Role } from "./permissions";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

interface AuthContextValue {
  user: AuthUser;
  setRole: (role: Role) => void;
  can: (permission: Permission) => boolean;
}

const DEFAULT_USER: AuthUser = {
  id: "usr-01",
  name: "NetOps Engineer",
  email: "netops@hospital.local",
  role: "investigator",
};

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({
  children,
  initialRole = DEFAULT_USER.role,
}: {
  children: React.ReactNode;
  initialRole?: Role;
}) {
  const [user, setUser] = useState<AuthUser>({ ...DEFAULT_USER, role: initialRole });
  setClientAuthHeaders(user.role, user.email);

  useEffect(() => {
    setClientAuthHeaders(user.role, user.email);
  }, [user.role, user.email]);

  const setRole = (role: Role) => {
    setUser((prev) => ({ ...prev, role }));
  };

  const can = (permission: Permission) => hasPermission(user.role, permission);

  return (
    <AuthContext.Provider value={{ user, setRole, can }}>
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
