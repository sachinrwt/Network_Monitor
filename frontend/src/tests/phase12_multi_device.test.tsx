import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { AppProviders, createQueryClient } from "@/app/providers";
import { AppRoutes } from "@/app/router";
import { getClientManagedDeviceId } from "@/lib/api-client";
import { resetMockManagedDevices } from "@/lib/mock-data";
import { resolveActiveNavItem } from "@/lib/navigation";
import type { Role } from "@/lib/permissions";

function renderApp(initialEntries: string[] = ["/"], role: Role = "administrator") {
  const queryClient = createQueryClient();
  return {
    queryClient,
    ...render(
      <MemoryRouter initialEntries={initialEntries}>
        <AppProviders initialRole={role} queryClient={queryClient}>
          <AppRoutes />
        </AppProviders>
      </MemoryRouter>
    ),
  };
}

describe("Phase 12 — Multi-Device Management & Global Device Selector", () => {
  beforeEach(() => {
    resetMockManagedDevices();
    try {
      window.localStorage.removeItem("unifi-monitor-managed-device-id");
    } catch {
      // Ignore if localStorage isn't backed cleanly in vitest jsdom
    }
  });

  it("renders Global Managed UniFi Controller selector in TopBar and scopes Overview metrics on switch", async () => {
    renderApp(["/"], "network_operator");

    const controllerSelect = await screen.findByLabelText("Managed UniFi Controller");
    expect(controllerSelect).toBeInTheDocument();

    // Wait for primary controller overview (248 connected clients)
    await waitFor(() => {
      expect(screen.getByText("248")).toBeInTheDocument();
      expect((controllerSelect as HTMLSelectElement).value).toBe("ctrl-primary");
    });
    expect(getClientManagedDeviceId()).toBe("ctrl-primary");

    // Non-admin does NOT get "Manage" link to /admin/devices
    expect(screen.queryByRole("link", { name: "Manage" })).not.toBeInTheDocument();

    // Switch to South Surgical Wing (ctrlFactor = 0.42 -> 104 connected clients)
    fireEvent.change(controllerSelect, { target: { value: "ctrl-south-wing" } });

    await waitFor(() => {
      expect(getClientManagedDeviceId()).toBe("ctrl-south-wing");
      expect(screen.getByText("104")).toBeInTheDocument();
    });

    // Switch to West Outpatient Clinic (ctrlFactor = 0.16 -> 40 connected clients)
    fireEvent.change(controllerSelect, { target: { value: "ctrl-west-clinic" } });

    await waitFor(() => {
      expect(getClientManagedDeviceId()).toBe("ctrl-west-clinic");
      expect(screen.getByText("40")).toBeInTheDocument();
    });
  });

  it("recovers cleanly when persisted localStorage managedDeviceId points to a stale or disabled ID", async () => {
    try {
      window.localStorage.setItem("unifi-monitor-managed-device-id", "ctrl-nonexistent-999");
    } catch {
      // ignore
    }

    renderApp(["/"], "viewer");

    const controllerSelect = (await screen.findByLabelText(
      "Managed UniFi Controller"
    )) as HTMLSelectElement;

    await waitFor(() => {
      expect(controllerSelect.value).toBe("ctrl-primary");
      expect(screen.getByText("248")).toBeInTheDocument();
    });
  });

  it("enforces admin-only RBAC on Device Management route & sidebar navigation", async () => {
    expect(resolveActiveNavItem("/admin/devices")?.id).toBe("managed-devices");

    const { unmount } = renderApp(["/admin/devices"], "network_operator");
    await waitFor(() => {
      expect(screen.getByText("Permission denied")).toBeInTheDocument();
    });
    const opNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(opNav).queryByText("Device Management")).not.toBeInTheDocument();
    unmount();

    renderApp(["/admin/devices"], "administrator");
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Device Management" })).toBeInTheDocument();
    });
    const adminNav = screen.getByRole("navigation", { name: "Primary navigation" });
    expect(within(adminNav).getByRole("link", { name: "Device Management" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // TopBar Manage link is visible to administrator
    expect(screen.getByRole("link", { name: "Manage" })).toBeInTheDocument();
  });

  it("supports dynamic Add (4+ devices), pre-save Test Connection, empty-input Key Rotation, Sync, Audit Log, and Soft Remove", async () => {
    renderApp(["/admin/devices"], "administrator");

    await waitFor(() => {
      expect(screen.getByText("Managed UniFi Controllers (3)")).toBeInTheDocument();
      expect(screen.getByText("South Surgical Wing UDM Pro")).toBeInTheDocument();
    });

    // Open Add UniFi Controller form
    fireEvent.click(screen.getByRole("button", { name: /Add UniFi Controller/i }));

    fireEvent.change(screen.getByPlaceholderText("Branch Office UDM Pro"), {
      target: { value: "Radiology Annex UDM" },
    });
    fireEvent.change(screen.getByPlaceholderText("https://172.18.10.1"), {
      target: { value: "https://172.19.5.1" },
    });
    fireEvent.change(screen.getByPlaceholderText("Paste X-API-Key"), {
      target: { value: "super-secret-radiology-key-123" },
    });

    // Run pre-save Test Connection
    fireEvent.click(screen.getByRole("button", { name: /Test Connection/i }));
    await waitFor(() => {
      expect(screen.getByText(/Probe succeeded/i)).toBeInTheDocument();
    });

    // Save 4th controller
    fireEvent.click(screen.getByRole("button", { name: /Save Controller/i }));

    await waitFor(() => {
      expect(screen.getByText("Managed UniFi Controllers (4)")).toBeInTheDocument();
      expect(screen.getByText("Radiology Annex UDM")).toBeInTheDocument();
    });

    // Verify TopBar dropdown dynamically reflects the 4th controller
    const controllerSelect = screen.getByLabelText("Managed UniFi Controller") as HTMLSelectElement;
    expect(within(controllerSelect).getByText(/Radiology Annex UDM/)).toBeInTheDocument();

    // Verify returned notification & table do not expose secret material
    expect(document.body.textContent).not.toContain("super-secret-radiology-key-123");

    // Open Rotate Keys modal for Radiology Annex UDM and verify secret inputs start empty
    const radRow = screen.getByText("Radiology Annex UDM").closest("tr")!;
    fireEvent.click(within(radRow).getByRole("button", { name: /Keys/i }));

    const rotateDialog = await screen.findByRole("dialog", {
      name: /Replace credentials for Radiology Annex UDM/i,
    });
    const newApiInput = within(rotateDialog).getByPlaceholderText(
      /Leave blank to keep existing API key/i
    ) as HTMLInputElement;
    const newPassInput = within(rotateDialog).getByPlaceholderText(
      /Leave blank to keep existing local password/i
    ) as HTMLInputElement;
    expect(newApiInput.value).toBe("");
    expect(newPassInput.value).toBe("");

    fireEvent.change(newApiInput, { target: { value: "rotated-radiology-key-456" } });
    fireEvent.click(within(rotateDialog).getByRole("button", { name: /Replace Credentials/i }));
    await waitFor(() => {
      expect(screen.getByText(/Rotated encrypted credentials/i)).toBeInTheDocument();
    });
    expect(document.body.textContent).not.toContain("rotated-radiology-key-456");

    // Trigger manual Sync and open Audit Log
    const radRowAfterRotate = screen.getByText("Radiology Annex UDM").closest("tr")!;
    fireEvent.click(within(radRowAfterRotate).getByRole("button", { name: /Sync/i }));
    await waitFor(() => {
      expect(screen.getByText(/Full sync completed/i)).toBeInTheDocument();
    });

    fireEvent.click(within(radRowAfterRotate).getByRole("button", { name: /Audit/i }));
    await waitFor(() => {
      expect(screen.getByText(/Audit Log: Radiology Annex UDM/i)).toBeInTheDocument();
      expect(screen.getByText("credential_rotated")).toBeInTheDocument();
      expect(screen.getByText("sync_triggered")).toBeInTheDocument();
    });

    // Soft-remove controller via confirmation modal
    fireEvent.click(within(radRowAfterRotate).getByRole("button", { name: /Remove/i }));
    const deleteDialog = await screen.findByRole("dialog", {
      name: /Remove Radiology Annex UDM/i,
    });
    fireEvent.click(within(deleteDialog).getByRole("button", { name: /Confirm Removal/i }));

    await waitFor(() => {
      expect(screen.getByText("Managed UniFi Controllers (3)")).toBeInTheDocument();
      expect(within(controllerSelect).queryByText(/Radiology Annex UDM/)).not.toBeInTheDocument();
    });
  });
});
