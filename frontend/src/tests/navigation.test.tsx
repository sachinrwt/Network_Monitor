import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import {
  NAV_GROUPS,
  normalizePathname,
  resolveActiveNavItem,
  validateNavigationConfig,
} from "@/lib/navigation";
import type { Role } from "@/lib/permissions";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname + loc.search}</div>;
}

function renderWithRouter(initialEntries: string[], role: Role = "network_engineer") {
  const queryClient = createQueryClient();
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppProviders initialRole={role} queryClient={queryClient}>
        <LocationProbe />
        <AppRoutes />
      </AppProviders>
    </MemoryRouter>
  );
}

describe("Phase 9 Navigation Architecture & Active State", () => {
  it("validates single centralized navigation config with zero duplicates or overlaps", () => {
    expect(validateNavigationConfig(NAV_GROUPS)).toEqual([]);

    const labels = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.label));
    expect(new Set(labels).size).toBe(labels.length);

    const destinations = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.to));
    expect(new Set(destinations).size).toBe(destinations.length);
  });

  it("resolves exact, parameterized, trailing-slash, query-string, retired, and unknown routes to at most one item", () => {
    expect(normalizePathname("/traffic/clients/?foo=bar#sec")).toBe("/traffic/clients");
    expect(normalizePathname("/")).toBe("/");

    expect(resolveActiveNavItem("/")?.id).toBe("dashboard");
    expect(resolveActiveNavItem("/overview/top-usage")?.id).toBe("top-usage");
    expect(resolveActiveNavItem("/traffic")?.id).toBe("traffic-overview");
    expect(resolveActiveNavItem("/traffic/clients")?.id).toBe("clients");
    expect(resolveActiveNavItem("/traffic/clients/11:22:33:44:55:66")?.id).toBe("clients");
    expect(resolveActiveNavItem("/traffic/applications/?app=Google%20Services")?.id).toBe("traffic-applications");
    expect(resolveActiveNavItem("/traffic/top-talkers/")?.id).toBe("top-talkers");
    expect(resolveActiveNavItem("/inventory/devices/dev-udm")?.id).toBe("devices");
    expect(resolveActiveNavItem("/inventory/devices/dev-udm/ports")?.id).toBe("devices");
    expect(resolveActiveNavItem("/network/devices")?.id).toBe("devices");
    expect(resolveActiveNavItem("/devices/history")?.id).toBe("devices");
    expect(resolveActiveNavItem("/analytics/history")).toBeNull();
    expect(resolveActiveNavItem("/inventory")).toBeNull();
    expect(resolveActiveNavItem("/inventory/ports")).toBeNull();
    expect(resolveActiveNavItem("/inventory/topology")).toBeNull();
    expect(resolveActiveNavItem("/network/topology")).toBeNull();
    expect(resolveActiveNavItem("/live/packets?sessionId=cap-demo-01")?.id).toBe("packet-analyzer");
    expect(resolveActiveNavItem("/investigation/traffic?timestamp=123")?.id).toBe("traffic-investigation");
    expect(resolveActiveNavItem("/investigation/dns-tls")?.id).toBe("dns-tls");
    expect(resolveActiveNavItem("/investigation/websites")?.id).toBe("websites");
    expect(resolveActiveNavItem("/investigation/websites/pacs.clinic.org")?.id).toBe("websites");
    expect(resolveActiveNavItem("/clients/00:1b:21:aa:44:10/websites")?.id).toBe("websites");
    expect(resolveActiveNavItem("/diagnostics/performance")?.id).toBe("diagnostics");
    expect(resolveActiveNavItem("/does-not-exist")).toBeNull();
  });

  it("highlights Clients under Network (not Traffic) on parameterized client detail routes without highlighting parent", async () => {
    renderWithRouter(["/traffic/clients/first"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Client Traffic Details" })).toBeInTheDocument();
    });

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    const activeLinks = primaryNav.querySelectorAll('a[aria-current="page"]');
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks[0]).toHaveTextContent("Clients");

    // Client Traffic Details, Historical Analytics, Inventory Overview, Port Intelligence & Topology are absent
    expect(within(primaryNav).queryByText("Client Traffic Details")).not.toBeInTheDocument();
    expect(within(primaryNav).queryByText("Historical Analytics")).not.toBeInTheDocument();
    expect(within(primaryNav).queryByText("Inventory Overview")).not.toBeInTheDocument();
    expect(within(primaryNav).queryByText("Port Intelligence")).not.toBeInTheDocument();
    expect(within(primaryNav).queryByText("Topology")).not.toBeInTheDocument();

    // Parent group toggle button uses aria-expanded cleanly and never carries aria-current or selected highlight
    const networkGroupBtn = within(primaryNav).getByRole("button", { name: "Network" });
    expect(networkGroupBtn).toHaveAttribute("aria-expanded", "true");
    expect(networkGroupBtn.className).not.toContain("bg-[#155EEF]");

    // Clicking Network group header collapses it without changing route
    fireEvent.click(networkGroupBtn);
    expect(networkGroupBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("location-probe")).toHaveTextContent("/traffic/clients/first");
  });

  it("keeps unknown routes unselected with zero active sidebar links and renders NotFoundPage", async () => {
    renderWithRouter(["/non-existent-route"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    });

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(primaryNav.querySelectorAll('a[aria-current="page"]')).toHaveLength(0);
  });

  it("preserves all permitted destinations and tooltips when sidebar is collapsed", async () => {
    renderWithRouter(["/network/protocols"], "admin");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Protocols & Service Ports" })).toBeInTheDocument();
    });

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    const expandedCount = primaryNav.querySelectorAll("a").length;
    expect(expandedCount).toBeGreaterThan(12);

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    const collapsedLinks = primaryNav.querySelectorAll("a");
    expect(collapsedLinks.length).toBe(expandedCount);
    const activeLinks = primaryNav.querySelectorAll('a[aria-current="page"]');
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks[0]).toHaveAttribute("title", "Protocols & Services");
    expect(activeLinks[0]).toHaveAttribute("aria-label", "Protocols & Services");
  });

  it("opens and closes mobile drawer and shows contextual tabs across consolidated pages", async () => {
    renderWithRouter(["/inventory/devices"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Device Inventory/i })).toBeInTheDocument();
    });

    const sectionTabs = screen.getByRole("navigation", { name: "Device views" });
    expect(within(sectionTabs).getByRole("link", { name: "All Devices" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expect(within(sectionTabs).getByRole("link", { name: "Live Stats" })).toBeInTheDocument();
    expect(within(sectionTabs).getByRole("link", { name: "Health History" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open navigation menu" }));
    const mobileDialog = screen.getByRole("dialog", { name: "Mobile navigation" });
    expect(mobileDialog).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Mobile navigation" })).not.toBeInTheDocument();
  });

  it("enforces role permissions cleanly for viewer, investigator, and administrator", async () => {
    const { unmount } = renderWithRouter(["/"], "viewer");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Overview" })).toBeInTheDocument();
    });
    const viewerNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(viewerNav).getByText("Devices")).toBeInTheDocument();
    expect(within(viewerNav).queryByText("Clients")).not.toBeInTheDocument();
    expect(within(viewerNav).queryByText("Packet Analyzer")).not.toBeInTheDocument();
    expect(within(viewerNav).queryByText("Administration & Governance")).not.toBeInTheDocument();
    expect(within(viewerNav).getByText("Diagnostics")).toBeInTheDocument();
    unmount();

    const inv = renderWithRouter(["/admin"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByText("Permission denied")).toBeInTheDocument();
    });
    const invNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(invNav).getByText("Packet Analyzer")).toBeInTheDocument();
    expect(within(invNav).queryByText("Administration & Governance")).not.toBeInTheDocument();
    inv.unmount();

    renderWithRouter(["/admin"], "admin");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Administration & Governance" })).toBeInTheDocument();
    });
    const adminNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(adminNav.querySelectorAll('a[aria-current="page"]')).toHaveLength(1);
    expect(adminNav.querySelector('a[aria-current="page"]')).toHaveTextContent(
      "Administration & Governance"
    );
  });
});
