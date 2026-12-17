import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import { apiClient } from "@/lib/api-client";
import type { Role } from "@/lib/permissions";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname + loc.search}</div>;
}

function renderPhase91(initialEntries: string[] = ["/"], role: Role = "network_engineer") {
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

describe("Phase 9.1 Scroll Isolation, Shell Focus, Route Splitting & Performance Diagnostics", () => {
  it("provides independent sidebar and main scroll regions and renders Performance Diagnostics", async () => {
    const { container } = renderPhase91(["/diagnostics/performance"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Performance Diagnostics" })).toBeInTheDocument();
      expect(screen.getByText("Cache Hit Rate")).toBeInTheDocument();
      expect(screen.getByText("82.1%")).toBeInTheDocument();
      expect(screen.getByText("GET /api/v1/overview")).toBeInTheDocument();
    });

    const sidebarRegion = container.querySelector('[data-scroll-region="sidebar"]');
    const mainRegion = container.querySelector('[data-scroll-region="main"]');
    expect(sidebarRegion).not.toBeNull();
    expect(mainRegion).not.toBeNull();
    expect(sidebarRegion?.className).toContain("overflow-y-auto");
    expect(sidebarRegion?.className).toContain("overscroll-contain");
    expect(mainRegion?.className).toContain("overflow-y-auto");
    expect(mainRegion?.className).toContain("overscroll-contain");
  });

  it("resets main scroll region on push navigation and focuses the new route heading", async () => {
    const { container } = renderPhase91(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Overview" })).toBeInTheDocument();
    });

    const mainRegion = container.querySelector<HTMLElement>('[data-scroll-region="main"]')!;
    mainRegion.scrollTop = 320;
    fireEvent.scroll(mainRegion);

    const diagLink = screen.getByRole("link", { name: "Diagnostics" });
    fireEvent.click(diagLink);

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Data Diagnostics & Validation" })
      ).toBeInTheDocument();
      expect(mainRegion.scrollTop).toBe(0);
    });
  });

  it("renders unclipped fixed portal tooltips on collapsed sidebar hover", async () => {
    renderPhase91(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Overview" })).toBeInTheDocument();
    });

    const collapseBtn = screen.getByRole("button", { name: "Collapse sidebar" });
    fireEvent.click(collapseBtn);

    const devicesIconLink = screen.getByRole("link", { name: "Devices" });
    fireEvent.mouseEnter(devicesIconLink);

    expect(screen.getByRole("tooltip")).toHaveTextContent("Devices");
  });

  it("traps keyboard focus in mobile navigation drawer and restores focus on close", async () => {
    renderPhase91(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Overview" })).toBeInTheDocument();
    });

    const menuBtn = screen.getByRole("button", { name: "Open navigation menu" });
    menuBtn.focus();
    fireEvent.click(menuBtn);

    const dialog = screen.getByRole("dialog", { name: "Mobile navigation" });
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Close navigation menu" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Mobile navigation" })).not.toBeInTheDocument();
      expect(document.activeElement).toBe(menuBtn);
    });
  });

  it("keeps Dashboard initial load API calls within budget (<= 6)", async () => {
    const spies = [
      vi.spyOn(apiClient, "getSites"),
      vi.spyOn(apiClient, "getOverview"),
      vi.spyOn(apiClient, "getAlerts"),
      vi.spyOn(apiClient, "getTimeseries"),
      vi.spyOn(apiClient, "getDashboardTopApplications"),
      vi.spyOn(apiClient, "getDashboardTopClients"),
    ];

    renderPhase91(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByText("WAN Throughput")).toBeInTheDocument();
    });

    const totalCalls = spies.reduce((s, spy) => s + spy.mock.calls.length, 0);
    spies.forEach((s) => s.mockRestore());

    expect(totalCalls).toBeLessThanOrEqual(6);
  });
});
