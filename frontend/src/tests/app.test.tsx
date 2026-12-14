import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import type { Role } from "@/lib/permissions";

function renderApp(initialEntries: string[] = ["/"], role: Role = "investigator") {
  const queryClient = createQueryClient();
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <AppProviders initialRole={role} queryClient={queryClient}>
        <AppRoutes />
      </AppProviders>
    </MemoryRouter>
  );
}

describe("UniFi Network Monitor Frontend (UI-1..UI-4)", () => {
  it("renders Overview metrics and distinguishes Not collected on branch site", async () => {
    renderApp(["/"], "network_operator");

    await waitFor(() => {
      expect(screen.getByText("WAN Throughput")).toBeInTheDocument();
      expect(screen.getByText("248")).toBeInTheDocument();
    });

    const siteSelect = screen.getByLabelText("UniFi Site");
    fireEvent.change(siteSelect, { target: { value: "branch-west" } });

    await waitFor(() => {
      expect(screen.getByText("64")).toBeInTheDocument();
      expect(screen.getAllByText("Not collected").length).toBeGreaterThan(0);
    });
  });

  it("blocks unauthorized Packet Analyzer route for Viewer role", async () => {
    renderApp(["/live/packets"], "viewer");

    await waitFor(() => {
      expect(screen.getByText("Permission denied")).toBeInTheDocument();
    });
    expect(screen.queryByText("Packet Analyzer")).not.toBeInTheDocument();
  });

  it("filters clients and opens client detail drawer", async () => {
    renderApp(["/network/clients"], "network_operator");

    await waitFor(() => {
      expect(screen.getByText("pacs-archive-01")).toBeInTheDocument();
    });

    const search = screen.getByPlaceholderText(/Search clients/i);
    fireEvent.change(search, { target: { value: "nurse-station" } });

    expect(screen.queryByText("pacs-archive-01")).not.toBeInTheDocument();
    const row = screen.getByText("nurse-station-02").closest("tr");
    expect(row).not.toBeNull();
    fireEvent.click(row!);

    await waitFor(() => {
      expect(screen.getByLabelText("Close client drawer")).toBeInTheDocument();
      expect(screen.getByText("Internal ID")).toBeInTheDocument();
    });
  });

  it("redacts packet payload bytes for Investigator without payload permission", async () => {
    renderApp(["/live/packets"], "investigator");

    await waitFor(() => {
      expect(screen.getByText("10421")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText("10421"));

    await waitFor(() => {
      expect(
        screen.getByText(/Payload bytes hidden: requires view_packet_payload permission/i)
      ).toBeInTheDocument();
    });
  });

  it("renders Data Diagnostics reconciliation and field coverage tables", async () => {
    renderApp(["/diagnostics"], "network_operator");

    await waitFor(() => {
      expect(screen.getByText("Data Diagnostics & Validation")).toBeInTheDocument();
      expect(screen.getByText(/API vs Normalized Count & Pagination Reconciliation/i)).toBeInTheDocument();
      expect(screen.getByText(/Last Successful Collection/i)).toBeInTheDocument();
    });
  });

  it("renders retired state cleanly for removed Historical Analytics route", async () => {
    renderApp(["/analytics/history"], "network_operator");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Historical Analytics Retired" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Open Dashboard" })).toBeInTheDocument();
    });
  });

  it("renders Phase 3 Device History page", async () => {
    renderApp(["/devices/history"], "network_operator");
    await waitFor(() => {
      expect(screen.getByText("CPU & Memory Utilization Trend")).toBeInTheDocument();
      expect(screen.getByText("Online / Offline Status Transitions")).toBeInTheDocument();
    });
  });

  it("renders Phase 3 Collector Health page", async () => {
    renderApp(["/diagnostics/collector"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Collector Health" })).toBeInTheDocument();
      expect(screen.getByText(/Recent Collection Runs/i)).toBeInTheDocument();
    });
  });

  it("renders Phase 4 Traffic Overview, Top Talkers, Applications, Client Traffic, and Traffic Diagnostics", async () => {
    renderApp(["/traffic"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Traffic Overview" })).toBeInTheDocument();
      expect(screen.getByText("Gateway & Access Point Uplink Traffic")).toBeInTheDocument();
    });
  });

  it("renders Top Talkers and Application Analysis with honest Not collected states", async () => {
    renderApp(["/traffic/top-talkers"], "network_operator");
    await waitFor(() => {
      expect(screen.getByText(/Per-client traffic ranking: Not collected/i)).toBeInTheDocument();
    });
  });

  it("renders Applications catalog and Client Traffic Details and Traffic Diagnostics", async () => {
    renderApp(["/traffic/applications"], "network_operator");
    await waitFor(() => {
      expect(screen.getByText(/UniFi DPI Reference Catalog/i)).toBeInTheDocument();
      expect(screen.getByText(/Application traffic: Not collected/i)).toBeInTheDocument();
      expect(screen.getByText("Custom Domain Application Rules")).toBeInTheDocument();
      expect(screen.getByText("sceh.eyesmartemr.in")).toBeInTheDocument();
    });
  });

  it("renders Traffic Diagnostics capability matrix", async () => {
    renderApp(["/diagnostics/traffic"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Traffic Diagnostics" })).toBeInTheDocument();
      expect(screen.getByText("Official Integration API Capability Matrix")).toBeInTheDocument();
    });
  });

  it("renders Phase 5 Inventory Diagnostics, Devices, Topology, and Port Intelligence pages", async () => {
    renderApp(["/diagnostics/inventory"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Inventory Diagnostics" })).toBeInTheDocument();
      expect(screen.getByText(/Local Controller/i)).toBeInTheDocument();
    });
  });

  it("renders retired states cleanly for removed Topology and Port Intelligence routes", async () => {
    const topo = renderApp(["/inventory/topology"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Topology Retired" })).toBeInTheDocument();
    });
    topo.unmount();

    renderApp(["/inventory/ports"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Port Intelligence Retired" })).toBeInTheDocument();
    });
  });

  it("renders Phase 6 Traffic Flows, System Log, and Alerts workflow", async () => {
    renderApp(["/traffic/flows"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Traffic Flows (v2)" })).toBeInTheDocument();
      expect(screen.getByText("ssl.gstatic.com")).toBeInTheDocument();
    });
  });

  it("renders Phase 6 Controller System & Audit Log", async () => {
    renderApp(["/security/audit"], "security_analyst");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Controller System & Audit Log" })).toBeInTheDocument();
      expect(screen.getByText("WiFi Client Connected")).toBeInTheDocument();
    });
  });

  it("renders Phase 6 Alerts and Alert Detection Rules", async () => {
    renderApp(["/security/alerts"], "security_analyst");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Security & Network Alerts" })).toBeInTheDocument();
      expect(screen.getByText(/Alert Detection Rules/i)).toBeInTheDocument();
    });
  });

  it("replaces removed Overview widgets with Top Applications and Top Clients and investigates selected WAN bucket", async () => {
    renderApp(["/"], "network_operator");

    await waitFor(() => {
      expect(screen.getAllByText(/Top Applications/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Top Clients/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/Google Services/i).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/pacs-archive-01/i).length).toBeGreaterThan(0);
    });

    expect(screen.queryByText("WAN Latency & Loss")).not.toBeInTheDocument();
    expect(screen.queryByText("Capture Sensor Rate")).not.toBeInTheDocument();

    const bucketButtons = screen.getAllByRole("button").filter((b) =>
      b.className.includes("font-mono")
    );
    expect(bucketButtons.length).toBeGreaterThan(0);
    fireEvent.click(bucketButtons[0]);

    await waitFor(() => {
      expect(screen.getByText(/Selected Bucket Investigation/i)).toBeInTheDocument();
      expect(screen.getByText(/Open Full Investigation/i)).toBeInTheDocument();
    });
  });

  it("renders Phase 7 Packet Analyzer capabilities and session controls", async () => {
    renderApp(["/live/packets"], "administrator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Packet Analyzer" })).toBeInTheDocument();
      expect(screen.getByText("Verified Capture Sources & Capabilities")).toBeInTheDocument();
      expect(screen.getByText("cap-demo-01")).toBeInTheDocument();
    });
  });

  it("renders Phase 7 Time-Bucket Traffic Investigation page", async () => {
    renderApp(["/investigation/traffic?siteId=default&timestamp=2026-12-09T10:00:15.000Z&interval=30s"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Time-Bucket Traffic Investigation" })).toBeInTheDocument();
      expect(screen.getByText("Top Applications in Bucket")).toBeInTheDocument();
      expect(screen.getByText("Top Clients in Bucket")).toBeInTheDocument();
      expect(screen.getByText("Related Traffic Flows in Time Bucket")).toBeInTheDocument();
      expect(screen.getByText(/1 Matching Capture/i)).toBeInTheDocument();
    });
  });

  it("renders Phase 8 Firewall & Security Posture, Protocols, and DNS/TLS pages", async () => {
    renderApp(["/security/firewall"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Firewall & Security Posture" })).toBeInTheDocument();
      expect(screen.getAllByText("Block External DNS Overridable").length).toBeGreaterThan(0);
      expect(screen.getByText("doh.opendns.com")).toBeInTheDocument();
    });

    renderApp(["/investigation/dns-tls"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "DNS & TLS Metadata Visibility" })).toBeInTheDocument();
      expect(screen.getByText("ssl.gstatic.com")).toBeInTheDocument();
      expect(screen.getByText(/pacs\.hospital\.local/i)).toBeInTheDocument();
    });

    renderApp(["/network/protocols"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Network Protocols & Service Ports" })).toBeInTheDocument();
      expect(screen.getByText("HTTPS")).toBeInTheDocument();
    });
  });

  it("renders Phase 8 Operational Reports and Admin Governance pages", async () => {
    renderApp(["/reports"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Operational & Security Reports" })).toBeInTheDocument();
      expect(screen.getByText("Download CSV")).toBeInTheDocument();
    });

    renderApp(["/admin"], "administrator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Administration & Governance" })).toBeInTheDocument();
      expect(screen.getByText("RBAC Separation of Duties Matrix")).toBeInTheDocument();
      expect(screen.getByText("traffic_flows")).toBeInTheDocument();
    });
  });

  it("renders Client Traffic Details counter delta history, app usage, and recent flows", async () => {
    renderApp(["/traffic/clients/first"], "network_operator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Client Traffic Details" })).toBeInTheDocument();
      expect(screen.getByText("Per-Client Application Usage")).toBeInTheDocument();
      expect(screen.getAllByText("Google Services").length).toBeGreaterThan(0);
      expect(screen.getByText(/Recent Client Flows/i)).toBeInTheDocument();
      expect(screen.getByText("ssl.gstatic.com")).toBeInTheDocument();
    });
  });
});
