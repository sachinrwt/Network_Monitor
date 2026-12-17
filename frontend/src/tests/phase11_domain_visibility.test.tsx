import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import type { Role } from "@/lib/permissions";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname + loc.search}</div>;
}

function renderPhase11(initialEntries: string[], role: Role = "network_engineer") {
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

describe("Phase 11 Unknown Application Analysis & Website Visibility", () => {
  it("renders Websites & Domains overview, distinguishes DNS Lookup Only from Flow Confirmed, and drills into Unknown Reasons", async () => {
    const { container } = renderPhase11(["/investigation/websites"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Websites & Domains" })).toBeInTheDocument();
      expect(screen.getByText("pacs.clinic.org")).toBeInTheDocument();
      expect(screen.getByText("lookup-only.example.org")).toBeInTheDocument();
    });

    // Evidence distinction badges visible simultaneously
    expect(screen.getAllByText("Flow Confirmed").length).toBeGreaterThan(0);
    expect(screen.getAllByText("DNS Lookup Only").length).toBeGreaterThan(0);

    // Privacy boundary note stays explicit
    expect(screen.getByText(/URL paths and encrypted HTTPS payloads are never collected/i)).toBeInTheDocument();

    // Independent scroll containers preserved
    expect(container.querySelector('[data-scroll-region="sidebar"]')).not.toBeNull();
    expect(container.querySelector('[data-scroll-region="main"]')).not.toBeNull();

    // Unknown Reason Analysis tab works
    fireEvent.click(screen.getByRole("tab", { name: "Unknown Reason Analysis" }));
    await waitFor(() => {
      expect(screen.getByText(/Top Unclassified Ports & Client Impact/i)).toBeInTheDocument();
      expect(screen.getAllByText("Domain Known (No DPI App)").length).toBeGreaterThan(0);
    });

    // Source Health & Coverage tab works
    fireEvent.click(screen.getByRole("tab", { name: "Source Health & Coverage" }));
    await waitFor(() => {
      expect(screen.getByText(/Domain Visibility Source Health & Retention/i)).toBeInTheDocument();
      expect(screen.getByText(/Visibility Limitations:/i)).toBeInTheDocument();
    });
  });

  it("shows explicit empty state when switching to a site with no domain evidence", async () => {
    renderPhase11(["/investigation/websites"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByText("pacs.clinic.org")).toBeInTheDocument();
    });

    const siteSelect = screen.getByLabelText("UniFi Site");
    fireEvent.change(siteSelect, { target: { value: "branch-west" } });

    await waitFor(() => {
      expect(screen.getByText(/No domain evidence available/i)).toBeInTheDocument();
    });
  });

  it("loads DomainDetailPage and blocks manual promotion for ambiguous matches", async () => {
    const view1 = renderPhase11(["/investigation/websites/pacs.clinic.org"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "pacs.clinic.org" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Promote to Application/i })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Promote to Application/i }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Confirm Rule Promotion" })).toBeInTheDocument();
    });
    view1.unmount();

    // Ambiguous domain disables promotion cleanly
    renderPhase11(["/investigation/websites/cdn-shared.example.net"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "cdn-shared.example.net" })).toBeInTheDocument();
      expect(screen.getByText(/Shared IP ambiguity detected/i)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Promote to Application/i })).toBeDisabled();
    });
  });

  it("enforces client website RBAC (investigator allowed vs viewer blocked) and links from Client Traffic Details", async () => {
    const viewerView = renderPhase11(["/clients/00:1b:21:aa:44:10/websites"], "viewer");
    await waitFor(() => {
      expect(screen.getByText("Permission denied")).toBeInTheDocument();
    });
    viewerView.unmount();

    const invView = renderPhase11(["/clients/00:1b:21:aa:44:10/websites"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: /Client Website History/i })).toBeInTheDocument();
      expect(screen.getByText("pacs.clinic.org")).toBeInTheDocument();
      expect(screen.getByText("lookup-only.example.org")).toBeInTheDocument();
    });
    invView.unmount();

    // Client Traffic Details exposes Website History link for investigator
    renderPhase11(["/traffic/clients/first"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Client Traffic Details" })).toBeInTheDocument();
      const link = screen.getByRole("link", { name: "Website History" });
      expect(link).toHaveAttribute("href", expect.stringMatching(/^\/clients\/.+\/websites$/));
    });
  });
});
