import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import {
  AppBrandIcon,
  DeviceTypeIcon,
  resolveAppBrandKey,
} from "@/components/display/DisplayIcons";
import { resetMockPublicDisplay, setMockPublicDisplayOverrides } from "@/lib/mock-data";
import { publicDisplayClient } from "@/lib/public-display-client";

const SLIDESHOW_STORAGE_KEY = "unifi_display_slideshow_pref_v1";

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

describe("Phase 14 — Display Dashboard Visual Enhancement & Access Point Slideshow", () => {
  beforeEach(() => {
    resetMockPublicDisplay();
    try {
      window.localStorage?.removeItem?.(SLIDESHOW_STORAGE_KEY);
    } catch {
      // Ignore storage unavailable in non-browser harnesses
    }
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("renders bundled EyeSmart EMR PNG asset, distinct local app brand icons, fallback icons, and zero external icon CDN requests", () => {
    expect(resolveAppBrandKey("EyeSmart EMR")).toBe("eyesmart_emr");
    expect(resolveAppBrandKey("EyeSmart EMR (sceh.eyesmartemr.in)")).toBe("eyesmart_emr");
    expect(resolveAppBrandKey("Youtube")).toBe("youtube");
    expect(resolveAppBrandKey("Microsoft.com")).toBe("microsoft_365");
    expect(resolveAppBrandKey("Google Play")).toBe("google_play");
    expect(resolveAppBrandKey("Unknown")).toBe("unknown");
    expect(resolveAppBrandKey("Unclassified-Local-Service")).toBe("unknown");

    const { container } = render(
      <div>
        <AppBrandIcon appName="EyeSmart EMR (sceh.eyesmartemr.in)" isLightTheme={false} />
        <AppBrandIcon appName="YouTube" isLightTheme={false} />
        <AppBrandIcon appName="Microsoft 365" isLightTheme={true} />
        <AppBrandIcon appName="Unknown" isLightTheme={false} />
        <DeviceTypeIcon deviceType="desktop" isLightTheme={false} />
        <DeviceTypeIcon deviceType="laptop" isLightTheme={false} />
        <DeviceTypeIcon deviceType="smartphone" isLightTheme={false} />
        <DeviceTypeIcon deviceType="tablet" isLightTheme={false} />
        <DeviceTypeIcon deviceType="smart_tv" isLightTheme={true} />
        <DeviceTypeIcon deviceType="printer" isLightTheme={true} />
        <DeviceTypeIcon deviceType="server" isLightTheme={false} />
        <DeviceTypeIcon deviceType="network_device" isLightTheme={false} />
        <DeviceTypeIcon deviceType="unknown" isLightTheme={false} />
      </div>
    );

    const emrBadge = container.querySelector('[data-app-icon="eyesmart_emr"]');
    expect(emrBadge).not.toBeNull();
    const emrImg = emrBadge?.querySelector("img") as HTMLImageElement | null;
    expect(emrImg).not.toBeNull();
    expect(emrImg?.getAttribute("src")).toBeTruthy();
    expect(emrImg?.getAttribute("src")).not.toMatch(/^https?:\/\//i);

    expect(container.querySelector('[data-app-icon="youtube"]')).not.toBeNull();
    expect(container.querySelector('[data-app-icon="microsoft_365"]')).not.toBeNull();
    expect(container.querySelector('[data-app-icon="unknown"]')).not.toBeNull();

    for (const dt of [
      "desktop",
      "laptop",
      "smartphone",
      "tablet",
      "smart_tv",
      "printer",
      "server",
      "network_device",
      "unknown",
    ]) {
      expect(container.querySelector(`[data-device-type="${dt}"]`)).not.toBeNull();
    }
  });

  it("displays full unwrapped application and device names with real device icons and tooltips", async () => {
    setMockPublicDisplayOverrides({ userLabelMode: "hostname" });
    renderDisplay("/display?ap=ap-gen-reg");

    await waitFor(() => {
      expect(screen.getByText("EyeSmart EMR")).toBeInTheDocument();
      expect(screen.getByText("genreg-registration-desk-workstation")).toBeInTheDocument();
    });

    const appLabel = screen.getByText("EyeSmart EMR");
    expect(appLabel.className).not.toContain("truncate");
    expect(appLabel.className).toContain("whitespace-normal");
    expect(appLabel).toHaveAttribute("title", "EyeSmart EMR");

    const userLabel = screen.getByText("genreg-registration-desk-workstation");
    expect(userLabel.className).not.toContain("truncate");
    expect(userLabel.className).toContain("break-words");
    expect(userLabel).toHaveAttribute("title", "genreg-registration-desk-workstation");
    expect(screen.getByTestId("user-ip-subheading-1")).toHaveTextContent("172.17.26.101");

    const userPanel = screen.getByLabelText("User Ranking Download vs Upload");
    expect(userPanel.querySelector('[data-device-type="desktop"]')).not.toBeNull();
    expect(userPanel.querySelector('[data-device-type="printer"]')).not.toBeNull();
    expect(userPanel.querySelector('[data-device-type="smart_tv"]')).not.toBeNull();
    expect(userPanel.querySelector('[data-device-type="smartphone"]')).not.toBeNull();

    // Local image for EyeSmart EMR appears directly inside Application Ranking without HTTP CDN calls
    const appPanel = screen.getByLabelText("Application Ranking");
    const emrLogo = appPanel.querySelector('[data-app-icon="eyesmart_emr"] img') as HTMLImageElement | null;
    expect(emrLogo).not.toBeNull();
    expect(emrLogo?.getAttribute("src")).toBeTruthy();
    expect(emrLogo?.getAttribute("src")).not.toMatch(/^https?:\/\//i);

    // Rankings render without internal scrollbars and attribution footer is omitted
    expect(screen.getByTestId("app-ranking-list").className).toContain("overflow-visible");
    expect(screen.getByTestId("app-ranking-list").className).not.toContain("overflow-y-auto");
    expect(screen.getByTestId("user-ranking-list").className).toContain("overflow-visible");
    expect(screen.getByTestId("user-ranking-list").className).not.toContain("overflow-y-auto");
    expect(screen.queryByText(/Wired clients appear under All Access Points only/i)).not.toBeInTheDocument();
  });

  it("auto-rotates Ayushman <-> Gen-Reg slideshow, supports Pause/Resume/Prev/Next/Interval controls, and avoids overlapping fetches", async () => {
    let activeCalls = 0;
    let maxConcurrentCalls = 0;
    const origGetSummary = publicDisplayClient.getSummary.bind(publicDisplayClient);
    const summarySpy = vi
      .spyOn(publicDisplayClient, "getSummary")
      .mockImplementation(async (params) => {
        activeCalls += 1;
        maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
        try {
          return await origGetSummary(params);
        } finally {
          activeCalls -= 1;
        }
      });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderDisplay("/display?slideInterval=15");

    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Ayushman");
      expect(screen.getByTestId("slideshow-slide-indicator")).toHaveTextContent("Slide 1/2");
    });
    expect(screen.getByTestId("current-ap-summary-card")).toHaveTextContent("Ayushman");
    expect(screen.getByTestId("slideshow-progress")).toBeInTheDocument();

    // Advance 15 seconds -> automatically advances from Ayushman to Gen-Reg
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_200);
    });

    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Gen-Reg");
      expect(screen.getByTestId("slideshow-slide-indicator")).toHaveTextContent("Slide 2/2");
    });

    // Pause prevents advancing when another 15s passes
    fireEvent.click(screen.getByRole("button", { name: "Pause slideshow" }));
    expect(screen.getByTestId("slideshow-slide-indicator")).toHaveTextContent("Paused");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Gen-Reg");

    // Previous steps back cleanly to Ayushman even while paused
    fireEvent.click(screen.getByRole("button", { name: "Previous Access Point slide" }));
    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Ayushman");
      expect(screen.getByTestId("slideshow-slide-indicator")).toHaveTextContent("Slide 1/2");
    });

    // Next advances back to Gen-Reg
    fireEvent.click(screen.getByRole("button", { name: "Next Access Point slide" }));
    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Gen-Reg");
    });

    // Changing interval updates URL param
    fireEvent.change(screen.getByLabelText("Slideshow interval"), { target: { value: "60" } });
    expect(screen.getByTestId("display-location").textContent).toContain("slideInterval=60");

    // Turn Auto-Rotate off -> falls back cleanly to All Access Points with slideshow=0
    fireEvent.click(screen.getByRole("button", { name: /Auto: On/i }));
    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("All Access Points");
      expect(screen.getByTestId("display-location").textContent).toContain("slideshow=0");
    });

    expect(summarySpy).toHaveBeenCalled();
    expect(maxConcurrentCalls).toBe(1);
  });

  it("handles missing slideshow APs gracefully and gives manual ?ap= precedence over slideshow", async () => {
    // Only Ayushman exists (Gen-Reg missing)
    setMockPublicDisplayOverrides({
      accessPointsByDevice: {
        "ctrl-primary": [{ id: "ap-ayushman", label: "Ayushman" }],
      },
    });
    const first = renderDisplay("/display");
    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("Ayushman");
      expect(
        screen.getByText("Gen-Reg is currently unavailable. Staying on Ayushman.")
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Next Access Point slide" })).toBeDisabled();
    first.unmount();

    // Explicit ?ap= overrides slideshow and keeps Auto: Off
    resetMockPublicDisplay();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderDisplay("/display?ap=ap-general-counsel&slideInterval=15");
    await waitFor(() => {
      expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("General Counsel");
      expect(screen.getByTestId("current-ap-summary-card")).toHaveTextContent("Manual AP selection");
    });
    expect(screen.queryByTestId("slideshow-slide-indicator")).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(screen.getByTestId("current-ap-badge")).toHaveTextContent("General Counsel");
  });
});
