import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import { resetMockPublicDisplay, setMockPublicDisplayOverrides } from "@/lib/mock-data";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="display-location">{loc.pathname + loc.search}</div>;
}

function renderDisplay(initialEntry = "/display") {
  const queryClient = createQueryClient();
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AppProviders initialRole="viewer" queryClient={queryClient}>
        <LocationProbe />
        <AppRoutes />
      </AppProviders>
    </MemoryRouter>
  );
}

describe("Phase 13 — Public Read-Only Display Dashboard", () => {
  beforeEach(() => {
    resetMockPublicDisplay();
    vi.restoreAllMocks();
  });

  it("renders standalone display outside authenticated shell, omits sidebar/time-series charts, and triggers zero /api/v1 requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    renderDisplay("/display");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Usage Display" })).toBeInTheDocument();
      expect(screen.getByText("EyeSmart EMR")).toBeInTheDocument();
    });

    // No sidebar, topbar, login prompt, or admin navigation
    expect(screen.queryByRole("navigation", { name: "Primary navigation" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Managed UniFi Controller")).not.toBeInTheDocument();
    expect(screen.queryByText(/Application Usage Over Time/i)).not.toBeInTheDocument();

    // No /api/v1/* calls initiated by /display
    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("/api/v1/"))).toBe(false);

    // Side-by-side responsive grid present with rankings and footer intentionally removed
    const grid = screen.getByTestId("display-rankings-grid");
    expect(grid.className).toContain("lg:grid-cols-2");
    expect(grid.className).toContain("grid-cols-1");
    const userPanel = screen.getByLabelText("User Ranking Download vs Upload");
    expect(within(userPanel).getByText("Download")).toBeInTheDocument();
    expect(within(userPanel).getByText("Upload")).toBeInTheDocument();
    expect(screen.getByText("ayu••••top")).toBeInTheDocument();
    expect(screen.queryByText(/Wired clients appear under All Access Points only/i)).not.toBeInTheDocument();
  });

  it("populates dynamic Access Points (General Counsel, Ayushman, Gen-Reg), updates metrics & URL, and falls back when AP disappears", async () => {
    renderDisplay("/display");

    const apSelect = (await screen.findByLabelText("Access Point filter")) as HTMLSelectElement;
    await waitFor(() => {
      expect(within(apSelect).getByText("General Counsel")).toBeInTheDocument();
      expect(within(apSelect).getByText("Ayushman")).toBeInTheDocument();
      expect(within(apSelect).getByText("Gen-Reg")).toBeInTheDocument();
    });

    // Switch to Ayushman
    fireEvent.change(apSelect, { target: { value: "ap-ayushman" } });
    await waitFor(() => {
      expect(screen.getByTestId("display-location").textContent).toContain("ap=ap-ayushman");
      expect(screen.getByTestId("current-ap-summary-card")).toHaveTextContent("Ayushman");
    });

    // Switch range to 7d and wait for 7d fetch to settle (panel switches to GB scale)
    fireEvent.click(screen.getByRole("button", { name: "7d" }));
    await waitFor(() => {
      expect(screen.getByTestId("display-location").textContent).toContain("range=7d");
      expect(screen.getByRole("button", { name: "7d" })).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("heading", { name: /Application Ranking \(GB\)/ })).toBeInTheDocument();
    });

    // Simulate selected AP disappearing from controller inventory on next refresh
    setMockPublicDisplayOverrides({
      accessPointsByDevice: {
        "ctrl-primary": [{ id: "ap-gen-reg", label: "Gen-Reg" }],
      },
    });
    // Trigger visibilitychange wake refresh to simulate next poll cleanly
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Selected Access Point is no longer available. Showing All Access Points."
      );
      expect(screen.getByTestId("display-location").textContent).not.toContain("ap=ap-ayushman");
    });
  });

  it("handles disabled (404), empty traffic, stale banner (>3x refresh), transient error retention, hidden users, and kiosk mode", async () => {
    // Disabled state
    setMockPublicDisplayOverrides({ enabled: false });
    const first = renderDisplay("/display");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Display unavailable" })).toBeInTheDocument();
    });
    first.unmount();

    // Empty + stale + kiosk + hidden users
    resetMockPublicDisplay();
    setMockPublicDisplayOverrides({
      emptyTraffic: true,
      dataAgeSeconds: 180,
      showUsers: false,
    });
    const second = renderDisplay("/display?kiosk=1&refresh=30");
    await waitFor(() => {
      expect(screen.getByText("No traffic recorded for this selection")).toBeInTheDocument();
      expect(screen.getByText("Data may be out of date")).toBeInTheDocument();
    });
    expect(screen.queryByLabelText("Access Point filter")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("User Ranking Download vs Upload")).not.toBeInTheDocument();
    second.unmount();

    // Load healthy then suffer transient error -> preserves last good data and shows error alert, recovers on next cycle
    resetMockPublicDisplay();
    renderDisplay("/display?theme=light");
    await waitFor(() => {
      expect(screen.getByText("EyeSmart EMR")).toBeInTheDocument();
    });

    setMockPublicDisplayOverrides({ transientError: "Upstream gateway timeout" });
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => {
      expect(
        screen.getByText("Unable to refresh network telemetry. Showing last known data.")
      ).toBeInTheDocument();
      expect(screen.getByText("EyeSmart EMR")).toBeInTheDocument();
    });

    // Clear transient error and recover cleanly
    setMockPublicDisplayOverrides({ transientError: null });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => {
      expect(
        screen.queryByText("Unable to refresh network telemetry. Showing last known data.")
      ).not.toBeInTheDocument();
    });
  });
});
