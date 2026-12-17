import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import { apiClient } from "@/lib/api-client";
import {
  bytesToMb,
  formatBytesToMb,
  formatReportColumnLabel,
  sumRawReportBytes,
} from "@/lib/formatters";
import type { Role } from "@/lib/permissions";

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname + loc.search}</div>;
}

function renderPhase10App(initialEntries: string[] = ["/"], role: Role = "network_engineer") {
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Phase 10 Dashboard, Network, Traffic & Reports Workflows", () => {
  it("Dashboard Top Applications navigates to focused Application & Categories state and supports clearing", async () => {
    renderPhase10App(["/"], "network_engineer");

    await waitFor(
      () => {
        expect(screen.getByRole("link", { name: "Inspect application Google Services" })).toBeInTheDocument();
      },
      { timeout: 4000 }
    );

    fireEvent.click(screen.getByRole("link", { name: "Inspect application Google Services" }));

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/traffic/applications?app=Google%20Services"
      );
      expect(screen.getByRole("region", { name: "Selected application filter" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "Google Services" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: /Clear filter/i }));

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/traffic/applications");
      expect(
        screen.queryByRole("region", { name: "Selected application filter" })
      ).not.toBeInTheDocument();
    });
  });

  it("Dashboard Top Clients navigates using stable client_id and shows safe fallback for missing ID", async () => {
    const view = renderPhase10App(["/"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Inspect client traffic for pacs-archive-01" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("link", { name: "Inspect client traffic for pacs-archive-01" }));

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/traffic/clients/00%3A1b%3A21%3Aaa%3A44%3A10"
      );
      expect(screen.getByRole("heading", { name: "Client Traffic Details" })).toBeInTheDocument();
    });
    view.unmount();

    vi.spyOn(apiClient, "getClientTrafficDetail").mockResolvedValue({
      data: {
        client: null,
        clients_list: [],
        available: false,
        reason: "No client found",
        summary: {
          has_counter_deltas: false,
          counter_samples: 0,
          counter_rx_bytes: null,
          counter_tx_bytes: null,
          counter_resets: 0,
          flow_rx_bytes: 0,
          flow_tx_bytes: 0,
          flow_count: 0,
        },
        series: [],
        flow_series: [],
        applications: [],
        recent_flows: [],
      },
      meta: { observed_at: new Date().toISOString(), stale: false, source: "test", from: new Date().toISOString(), to: new Date().toISOString(), next_cursor: null },
    });

    renderPhase10App(["/traffic/clients/missing-client-xyz"], "network_engineer");
    await waitFor(() => {
      expect(
        screen.getByText(/Client not found or stale \(missing-client-xyz\)/i)
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /Back to Clients/i })).toBeInTheDocument();
    });
  });

  it("Devices detail opens Clients tab by default while preserving Ports tab URL support", async () => {
    vi.spyOn(apiClient, "getInventoryDeviceDetail").mockResolvedValue({
      data: {
        device: {
          device_id: "dev-udm",
          mac: "aa:bb:cc:dd:ee:01",
          site_id: "default",
          model: "UDM-Pro-Max",
          model_name: "Dream Machine Pro Max",
          serial: "SER1",
          firmware: "4.0.21",
          role: "gateway",
          name: "Core-UDM-Pro",
          ip_address: "172.17.30.1",
          is_online: 1,
          adopt_time_utc: null,
          first_seen_utc: new Date().toISOString(),
          last_seen_utc: new Date().toISOString(),
          updated_at_utc: new Date().toISOString(),
          upstream_device: null,
          upstream_port: null,
          uplink_type: null,
          uplink_speed_mbps: null,
          port_count: 1,
          client_count: 1,
        },
        uplink: null,
        ports: [
          {
            device_id: "dev-udm",
            port_idx: 1,
            port_name: "LAN 1",
            is_up: 1,
            speed_mbps: 1000,
            poe_enabled: 0,
            poe_state: null,
            poe_power_w: null,
            vlan_id: 1,
            updated_at_utc: new Date().toISOString(),
          },
        ],
        neighbors: [],
        clients: [
          {
            client_id: "11:22:33:44:55:66",
            mac: "11:22:33:44:55:66",
            site_id: "default",
            hostname: "clinical-ws-01",
            ap_mac: null,
            switch_mac: "aa:bb:cc:dd:ee:01",
            switch_port: 1,
            vlan_id: 20,
            network_id: null,
            is_wired: 1,
            signal_dbm: null,
            tx_rate_mbps: null,
            rx_rate_mbps: null,
            assoc_time_utc: null,
            first_seen_utc: new Date().toISOString(),
            last_seen_utc: new Date().toISOString(),
            ap_name: null,
            switch_name: "Core-USW-Pro-48",
            network_name: "Clinical",
          },
        ],
        lifecycle: [],
      },
      meta: { observed_at: new Date().toISOString(), stale: false, source: "test", from: new Date().toISOString(), to: new Date().toISOString(), next_cursor: null },
    });

    const firstRender = renderPhase10App(["/inventory/devices/dev-udm"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Core-UDM-Pro" })).toBeInTheDocument();
    });

    const clientsTab = screen.getByRole("tab", { name: "Clients" });
    const portsTab = screen.getByRole("tab", { name: "Ports" });
    expect(clientsTab).toHaveAttribute("aria-selected", "true");
    expect(portsTab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("link", { name: "Open traffic details for clinical-ws-01" })).toHaveAttribute(
      "href",
      "/traffic/clients/11%3A22%3A33%3A44%3A55%3A66"
    );

    fireEvent.click(portsTab);
    expect(portsTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("#1")).toBeInTheDocument();
    firstRender.unmount();

    // Direct /ports bookmark route remains supported
    renderPhase10App(["/inventory/devices/dev-udm/ports"], "network_engineer");
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "Ports" })).toHaveAttribute("aria-selected", "true");
    });
  });

  it("Clients table Hostname links open Client Traffic Details via stable ID and handle missing hostnames", async () => {
    vi.spyOn(apiClient, "getClients").mockResolvedValue({
      data: [
        {
          id: "mac-stable-01",
          site_id: "default",
          hostname: "reception-pc",
          ip: "172.17.28.50",
          mac: "aa:11:22:33:44:55",
          vlan_id: 28,
          network_name: "Admin",
          connection_type: "wired",
          uplink_device: "SW-1",
          uplink_port_or_ssid: "Port 4",
          signal_dbm: null,
          rx_bps: 1000,
          tx_bps: 500,
          total_bytes: 50000,
          has_endpoint_agent: false,
          owner_label: null,
          last_seen: new Date().toISOString(),
        },
        {
          id: "mac-nohost-02",
          site_id: "default",
          hostname: "",
          ip: "172.17.28.51",
          mac: "bb:11:22:33:44:66",
          vlan_id: 28,
          network_name: "Admin",
          connection_type: "wired",
          uplink_device: "SW-1",
          uplink_port_or_ssid: "Port 5",
          signal_dbm: null,
          rx_bps: 1000,
          tx_bps: 500,
          total_bytes: 40000,
          has_endpoint_agent: false,
          owner_label: null,
          last_seen: new Date().toISOString(),
        },
      ],
      meta: { observed_at: new Date().toISOString(), stale: false, source: "test", from: new Date().toISOString(), to: new Date().toISOString(), next_cursor: null },
    });

    renderPhase10App(["/network/clients"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Open traffic details for reception-pc" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open traffic details for bb:11:22:33:44:66" })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("link", { name: "Open traffic details for reception-pc" }));
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent(
        "/traffic/clients/mac-stable-01"
      );
      expect(screen.getByRole("heading", { name: "Client Traffic Details" })).toBeInTheDocument();
    });
  });

  it("Traffic Overview removes WAN Upload & Download Trend while retaining WAN summary & AP uplinks", async () => {
    renderPhase10App(["/traffic"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Traffic Overview" })).toBeInTheDocument();
      expect(screen.getByText("Gateway & Access Point Uplink Traffic")).toBeInTheDocument();
    });

    expect(screen.queryByText("WAN Upload & Download Trend")).not.toBeInTheDocument();
    expect(screen.queryByText("WAN Upload Trend")).not.toBeInTheDocument();
    expect(screen.queryByText("WAN Download Trend")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Traffic direction")).not.toBeInTheDocument();
  });

  it("Application & Categories renders Custom Domain Rules first and paginates both tables to 15 rows independently", async () => {
    const apps = Array.from({ length: 22 }, (_, i) => ({
      app_id: i + 1,
      app_name: `App-${String(i + 1).padStart(2, "0")}`,
      category_id: (i % 5) + 1,
      category_name: `Cat-${(i % 5) + 1}`,
      rx_bytes: (100 - i) * 1_000_000,
      tx_bytes: 100_000,
      total_bytes: (100 - i) * 1_000_000 + 100_000,
      client_count: 5,
    }));
    const cats = Array.from({ length: 18 }, (_, i) => ({
      category_id: i + 1,
      category_name: `Category-${String(i + 1).padStart(2, "0")}`,
      rx_bytes: (50 - i) * 1_000_000,
      tx_bytes: 50_000,
      total_bytes: (50 - i) * 1_000_000 + 50_000,
    }));

    vi.spyOn(apiClient, "getApplicationTraffic").mockResolvedValue({
      data: {
        applications: apps,
        categories: cats,
        websites: [],
        custom_apps: [
          {
            rule_id: 1,
            domain_pattern: "sceh.eyesmartemr.in",
            app_id: 9001,
            app_name: "EyeSmart EMR",
            category_id: 900,
            category_name: "Healthcare / Clinical",
            enabled: 1,
          },
        ],
        usage_available: true,
        reason: null,
        catalog: { category_count: 1, application_count: 1, categories: [], applications: [] },
      },
      meta: { observed_at: new Date().toISOString(), stale: false, source: "test", from: new Date().toISOString(), to: new Date().toISOString(), next_cursor: null },
    });

    renderPhase10App(["/traffic/applications"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByText("App-01")).toBeInTheDocument();
      expect(screen.getByText("Category-01")).toBeInTheDocument();
    });

    const rulesRegion = screen.getByRole("region", { name: "Custom Domain Application Rules" });
    const appUsageRegion = screen.getByRole("region", { name: "Application Traffic Usage" });
    const catUsageRegion = screen.getByRole("region", { name: "Category Traffic Usage" });

    // Custom Domain Rules appears BEFORE both traffic usage tables
    expect(rulesRegion.compareDocumentPosition(appUsageRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rulesRegion.compareDocumentPosition(catUsageRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // Application Traffic Usage shows 15 rows on page 1 (App-01..App-15), NOT App-16
    expect(within(appUsageRegion).getByText("Page 1 of 2")).toBeInTheDocument();
    expect(within(appUsageRegion).getByText("App-15")).toBeInTheDocument();
    expect(within(appUsageRegion).queryByText("App-16")).not.toBeInTheDocument();

    // Category Traffic Usage shows 15 rows on page 1 (Category-01..Category-15), NOT Category-16
    expect(within(catUsageRegion).getByText("Page 1 of 2")).toBeInTheDocument();
    expect(within(catUsageRegion).getByText("Category-15")).toBeInTheDocument();
    expect(within(catUsageRegion).queryByText("Category-16")).not.toBeInTheDocument();

    // Paginate Applications independently to Page 2 without affecting Categories Page 1
    fireEvent.click(within(appUsageRegion).getByRole("button", { name: "Next table page" }));
    expect(within(appUsageRegion).getByText("Page 2 of 2")).toBeInTheDocument();
    expect(within(appUsageRegion).getByText("App-16")).toBeInTheDocument();
    expect(within(catUsageRegion).getByText("Page 1 of 2")).toBeInTheDocument();
  });

  it("Operational Reports converts raw bytes cleanly to decimal MB (1 MB = 1,000,000 B) and renders MB summary + cells", async () => {
    expect(bytesToMb(830_000_000)).toBe(830);
    expect(bytesToMb(0)).toBe(0);
    expect(bytesToMb(null)).toBeNull();
    expect(bytesToMb(Number.NaN)).toBeNull();
    expect(formatBytesToMb(1_500_000)).toBe("1.50 MB");
    expect(formatBytesToMb(0)).toBe("0.00 MB");
    expect(formatBytesToMb(null)).toBe("Not collected");

    // Sums raw bytes BEFORE rounding to MB (500,004 + 500,004 = 1,000,008 -> 1.00 MB)
    const summedRaw = sumRawReportBytes(
      [{ rx_bytes: 500_004 }, { rx_bytes: 500_004 }, { rx_bytes: null }],
      "rx_bytes"
    );
    expect(summedRaw).toBe(1_000_008);
    expect(formatBytesToMb(summedRaw)).toBe("1.00 MB");

    expect(formatReportColumnLabel({ key: "rx_bytes", label: "Download Bytes" })).toBe("Download (MB)");
    expect(formatReportColumnLabel({ key: "rx_bps", label: "Download (Bytes/s)" })).toBe("Download (Bytes/s)");

    renderPhase10App(["/reports"], "network_engineer");

    await waitFor(() => {
      expect(screen.getByText("Download (MB)")).toBeInTheDocument();
      expect(screen.getByText("Upload (MB)")).toBeInTheDocument();
      expect(screen.getByText("Total (MB)")).toBeInTheDocument();
      expect(screen.getByText("830.00 MB")).toBeInTheDocument();
      expect(screen.getByText("1,350.00 MB")).toBeInTheDocument();
    });
  });
});
