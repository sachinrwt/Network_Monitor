import { describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AppRoutes } from "@/app/router";
import { GlobalFiltersProvider } from "@/hooks/useGlobalFilters";
import { AuthProvider } from "@/lib/auth";
import { isItemPermitted, NAV_GROUPS } from "@/lib/navigation";
import { hasPermission, type Permission } from "@/lib/permissions";
import {
  validateCidr,
  validateControllerUrl,
  validateHostname,
  validateIpv4,
  validateLabel,
  validateMac,
  validatePort,
  validateSubnetMembership,
  validateUsername,
  validateVlanId,
} from "@shared/validation";
import vectors from "../../../shared/validation_vectors.json";

function renderWithRole(initialEntries: string[], role: "admin" | "network_engineer" | "viewer") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider initialRole={role}>
        <GlobalFiltersProvider>
          <MemoryRouter initialEntries={initialEntries}>
            <AppRoutes />
          </MemoryRouter>
        </GlobalFiltersProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe("Phase 15 Frontend Validation, Access Control, Audit, and Onboarding", () => {
  it("runs all shared validation_vectors.json cases identically to backend", () => {
    const map: Record<string, (c: any) => { ok: boolean; value?: unknown }> = {
      ipv4: (c) => validateIpv4(c.input),
      ipv4Host: (c) => validateIpv4(c.input, { hostOnly: true }),
      cidr: (c) => validateCidr(c.input),
      hostname: (c) => validateHostname(c.input),
      mac: (c) => validateMac(c.input),
      macDevice: (c) => validateMac(c.input, { deviceOnly: true }),
      vlan: (c) => validateVlanId(c.input),
      port: (c) => validatePort(c.input),
      controllerUrl: (c) => validateControllerUrl(c.input),
      label: (c) => validateLabel(c.input),
      username: (c) => validateUsername(c.input),
      subnetMembership: (c) => validateSubnetMembership(c.ip, c.subnet),
    };

    for (const [group, cases] of Object.entries(vectors)) {
      const fn = map[group];
      expect(fn).toBeDefined();
      for (const c of cases as any[]) {
        const res = fn(c);
        expect(res.ok).toBe(c.ok);
        if (c.ok && c.expected !== undefined) {
          expect(res.value).toBe(c.expected);
        }
      }
    }
  });

  it("enforces Phase 15 role permissions and centralized navigation visibility", () => {
    expect(hasPermission("admin", "manage_users")).toBe(true);
    expect(hasPermission("admin", "view_audit")).toBe(true);
    expect(hasPermission("network_engineer", "apply_changes")).toBe(true);
    expect(hasPermission("network_engineer", "manage_users")).toBe(false);
    expect(hasPermission("viewer", "view_client_details")).toBe(false);
    expect(hasPermission("viewer", "apply_changes")).toBe(false);

    const viewerIds = NAV_GROUPS.flatMap((g) =>
      g.items.filter((i) => isItemPermitted(i, (p: Permission) => hasPermission("viewer", p))).map((i) => i.id)
    );
    expect(viewerIds).not.toContain("clients");
    expect(viewerIds).not.toContain("controlled-changes");
    expect(viewerIds).not.toContain("users-access");
    expect(viewerIds).not.toContain("tamper-audit-log");

    const engIds = NAV_GROUPS.flatMap((g) =>
      g.items.filter((i) => isItemPermitted(i, (p: Permission) => hasPermission("network_engineer", p))).map((i) => i.id)
    );
    expect(engIds).toContain("clients");
    expect(engIds).toContain("controlled-changes");
    expect(engIds).toContain("tamper-audit-log");
    expect(engIds).not.toContain("users-access");
  });

  it("renders Users & Access, Controller Wizard, and Audit Log for Admin and denies Viewer", async () => {
    const v1 = renderWithRole(["/admin/users"], "viewer");
    expect(await screen.findByText(/Permission denied/i)).toBeInTheDocument();
    v1.unmount();

    const a1 = renderWithRole(["/admin/devices/new"], "admin");
    expect(await screen.findByText(/Add UniFi Controller Wizard/i)).toBeInTheDocument();
    a1.unmount();

    const a2 = renderWithRole(["/admin/audit"], "admin");
    expect(await screen.findByText(/Tamper-Evident Audit Log/i)).toBeInTheDocument();
    a2.unmount();

    const e1 = renderWithRole(["/network/changes"], "network_engineer");
    expect(await screen.findByText(/Controlled Controller Changes/i)).toBeInTheDocument();
    e1.unmount();
  });
});
