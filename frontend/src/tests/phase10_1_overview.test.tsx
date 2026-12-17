import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import type { Role } from "@/lib/permissions";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname + loc.search}</div>;
}

function renderTopUsage(initialEntries: string[] = ["/overview/top-usage"], role: Role = "network_engineer") {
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

describe("Phase 10.1 Overview: Top Applications & Users", () => {
  it("renders summary strip, Top 10 Applications, Top 10 Users, heatmap, and coverage for Investigator", async () => {
    renderTopUsage(["/overview/top-usage"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Top Applications & Users" })).toBeInTheDocument();
      expect(screen.getByText("87.1%")).toBeInTheDocument();
      expect(screen.getByText("Raw Flows")).toBeInTheDocument();
    });

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    const activeLinks = primaryNav.querySelectorAll('a[aria-current="page"]');
    expect(activeLinks).toHaveLength(1);
    expect(activeLinks[0]).toHaveTextContent("Top Applications & Users");

    const appsSection = screen.getByRole("region", { name: "Top 10 Applications" });
    expect(within(appsSection).getByRole("link", { name: "Google Services" })).toHaveAttribute(
      "href",
      "/traffic/applications?app=Google%20Services"
    );

    const usersSection = screen.getByRole("region", { name: "Top 10 Users" });
    expect(within(usersSection).getByRole("link", { name: "pacs-archive-01" })).toHaveAttribute(
      "href",
      "/traffic/clients/00%3A1b%3A21%3Aaa%3A44%3A10"
    );
    expect(
      within(usersSection).getByRole("button", { name: /pacs-archive-01 using Google Services/i })
    ).toBeInTheDocument();
  });

  it("cross-filters Users by application, selects user panel, updates URL, and supports View as table toggle", async () => {
    renderTopUsage(["/overview/top-usage"], "admin");

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Filter by application Google Services/i })
      ).toBeInTheDocument();
    });

    // Click application ranking bar -> sets ?app=Google Services
    fireEvent.click(screen.getByRole("button", { name: /Filter by application Google Services/i }));
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("app=Google+Services");
      expect(screen.getByRole("button", { name: /App: Google Services/i })).toBeInTheDocument();
    });

    // Click user ranking bar -> opens Selected User panel and sets ?client=...
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Select user pacs-archive-01/i })).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole("button", { name: /Select user pacs-archive-01/i }));
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "client=00%3A1b%3A21%3Aaa%3A44%3A10"
      );
      const panel = screen.getByRole("region", { name: "Selected user panel" });
      expect(within(panel).getByText("Selected User (Client)")).toBeInTheDocument();
      expect(within(panel).getByText("ssl.gstatic.com")).toBeInTheDocument();
    });

    // View as table toggle on Applications section
    const appsSection = screen.getByRole("region", { name: "Top 10 Applications" });
    const toggleBtn = within(appsSection).getByRole("button", { name: "View as table" });
    fireEvent.click(toggleBtn);
    expect(within(appsSection).getByRole("button", { name: "View charts" })).toBeInTheDocument();
  });

  it("hides per-user analytics for Viewer role while keeping Applications visible", async () => {
    renderTopUsage(["/overview/top-usage"], "viewer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Top Applications & Users" })).toBeInTheDocument();
      expect(screen.getByText("Per-user analytics restricted")).toBeInTheDocument();
    });

    const appsSection = screen.getByRole("region", { name: "Top 10 Applications" });
    expect(within(appsSection).getByText("Google Services")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Selected user panel" })).not.toBeInTheDocument();
  });

  it("displays Not collected state cleanly when branch site has unavailable flow metrics and rollup state on 30d", async () => {
    renderTopUsage(["/overview/top-usage?range=30d"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByText("Hourly Rollups")).toBeInTheDocument();
      expect(screen.getByText(/Showing 90-day Hourly Rollups/i)).toBeInTheDocument();
    });

    const siteSelect = screen.getByLabelText("UniFi Site");
    fireEvent.change(siteSelect, { target: { value: "branch-west" } });

    await waitFor(() => {
      expect(screen.getByText("Top Applications & Users: Not collected")).toBeInTheDocument();
    });
  });

  it("links Dashboard Top Applications and Top Clients View all links directly to /overview/top-usage", async () => {
    renderTopUsage(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getAllByRole("link", { name: "View all" }).length).toBeGreaterThanOrEqual(2);
    });

    const topUsageLinks = screen
      .getAllByRole("link", { name: "View all" })
      .filter((el) => el.getAttribute("href") === "/overview/top-usage");
    expect(topUsageLinks.length).toBe(2);
  });
});
