import { Link } from "react-router-dom";
import { PageTabs } from "@/components/layout/PageTabs";
import { ADMIN_SECTION_TABS } from "@/lib/navigation";

export function ConnectUniFiGuidePage() {
  return (
    <div className="space-y-5">
      <PageTabs tabs={ADMIN_SECTION_TABS} />

      <div className="rounded-lg border border-[#D0D5DD] bg-white p-6 text-xs leading-relaxed text-[#172B4D] dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-base font-semibold">Connecting & Configuring UniFi Controllers</h1>
          <Link
            to="/admin/devices/new"
            className="rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9]"
          >
            Launch Onboarding Wizard
          </Link>
        </div>

        <ol className="mt-4 list-decimal space-y-3 pl-5">
          <li>
            <strong>Prerequisites:</strong> Confirm the monitor server can reach the controller over HTTPS (port 443) and that NTP clocks match.
          </li>
          <li>
            <strong>Create Credentials on the Controller:</strong> Generate a read-only Integration API key under Settings → Control Plane → Integrations. Create a dedicated local view-only account for inventory/flows, and optionally a separate change credential if controlled changes will be enabled.
          </li>
          <li>
            <strong>Enable Telemetry:</strong> Ensure Traffic Identification (DPI) and Traffic Flows / System Logs are enabled on the UniFi Network console.
          </li>
          <li>
            <strong>Verify TLS Fingerprint:</strong> Compare the SHA-256 certificate fingerprint shown in your browser with the fingerprint fetched in Step 4 of the wizard.
          </li>
          <li>
            <strong>Add & Assign Users:</strong> Complete the 9-step wizard at <code>/admin/devices/new</code>, then assign View or Manage access to Network Engineers and Viewers under Users & Access.
          </li>
        </ol>
      </div>
    </div>
  );
}
