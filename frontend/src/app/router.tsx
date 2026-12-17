import React, { Suspense } from "react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import { AppShell } from "@/components/layout/AppShell";
import { PermissionDeniedState } from "@/components/status/StatusBadges";
import { useAuth } from "@/lib/auth";
import { normalizePathname } from "@/lib/navigation";
import type { Permission } from "@/lib/permissions";

function lazyNamed<T extends Record<string, React.ComponentType<any>>>(
  loader: () => Promise<T>,
  key: keyof T
) {
  return React.lazy(() => loader().then((m) => ({ default: m[key] })));
}

const AlertsPage = lazyNamed(() => import("@/features/alerts/AlertsPage"), "AlertsPage");
const SecurityPosturePage = lazyNamed(() => import("@/features/alerts/SecurityPosturePage"), "SecurityPosturePage");
const SystemLogPage = lazyNamed(() => import("@/features/alerts/SystemLogPage"), "SystemLogPage");
const AdminPage = lazyNamed(() => import("@/features/admin/AdminPage"), "AdminPage");
const AuditLogPage = lazyNamed(() => import("@/features/admin/AuditLogPage"), "AuditLogPage");
const ControllerOnboardingWizardPage = lazyNamed(() => import("@/features/admin/ControllerOnboardingWizardPage"), "ControllerOnboardingWizardPage");
const DeviceManagementPage = lazyNamed(() => import("@/features/admin/DeviceManagementPage"), "DeviceManagementPage");
const UsersAccessPage = lazyNamed(() => import("@/features/admin/UsersAccessPage"), "UsersAccessPage");
const AccountPage = lazyNamed(() => import("@/features/auth/AccountPage"), "AccountPage");
const LoginPage = lazyNamed(() => import("@/features/auth/LoginPage"), "LoginPage");
const ConnectUniFiGuidePage = lazyNamed(() => import("@/features/help/ConnectUniFiGuidePage"), "ConnectUniFiGuidePage");
const ControlledChangesPage = lazyNamed(() => import("@/features/network/ControlledChangesPage"), "ControlledChangesPage");
const PublicDisplayPage = lazyNamed(() => import("@/features/display/PublicDisplayPage"), "PublicDisplayPage");
const SectionPlaceholderPage = lazyNamed(() => import("@/features/common/SectionPlaceholderPage"), "SectionPlaceholderPage");
const ConversationsPage = lazyNamed(() => import("@/features/conversations/ConversationsPage"), "ConversationsPage");
const DeviceHistoryPage = lazyNamed(() => import("@/features/devices/DeviceHistoryPage"), "DeviceHistoryPage");
const CollectorHealthPage = lazyNamed(() => import("@/features/diagnostics/CollectorHealthPage"), "CollectorHealthPage");
const DataDiagnosticsPage = lazyNamed(() => import("@/features/diagnostics/DataDiagnosticsPage"), "DataDiagnosticsPage");
const PerformanceDiagnosticsPage = lazyNamed(() => import("@/features/diagnostics/PerformanceDiagnosticsPage"), "PerformanceDiagnosticsPage");
const ClientInventoryPage = lazyNamed(() => import("@/features/inventory/ClientInventoryPage"), "ClientInventoryPage");
const DeviceDetailPage = lazyNamed(() => import("@/features/inventory/DeviceDetailPage"), "DeviceDetailPage");
const DeviceInventoryPage = lazyNamed(() => import("@/features/inventory/DeviceInventoryPage"), "DeviceInventoryPage");
const InventoryDiagnosticsPage = lazyNamed(() => import("@/features/inventory/InventoryDiagnosticsPage"), "InventoryDiagnosticsPage");
const NetworkInventoryPage = lazyNamed(() => import("@/features/inventory/NetworkAndVlanPages"), "NetworkInventoryPage");
const VlanPage = lazyNamed(() => import("@/features/inventory/NetworkAndVlanPages"), "VlanPage");
const LiveMonitorPage = lazyNamed(() => import("@/features/live-monitor/LiveMonitorPage"), "LiveMonitorPage");
const ApplicationsPage = lazyNamed(() => import("@/features/traffic/ApplicationsPage"), "ApplicationsPage");
const ClientTrafficDetailsPage = lazyNamed(() => import("@/features/traffic/ClientTrafficDetailsPage"), "ClientTrafficDetailsPage");
const TopTalkersPage = lazyNamed(() => import("@/features/traffic/TopTalkersPage"), "TopTalkersPage");
const TrafficDiagnosticsPage = lazyNamed(() => import("@/features/traffic/TrafficDiagnosticsPage"), "TrafficDiagnosticsPage");
const TrafficFlowsPage = lazyNamed(() => import("@/features/traffic/TrafficFlowsPage"), "TrafficFlowsPage");
const TrafficOverviewPage = lazyNamed(() => import("@/features/traffic/TrafficOverviewPage"), "TrafficOverviewPage");
const ClientsPage = lazyNamed(() => import("@/features/network-inventory/ClientsPage"), "ClientsPage");
const DevicesPage = lazyNamed(() => import("@/features/network-inventory/DevicesPage"), "DevicesPage");
const VlansPage = lazyNamed(() => import("@/features/network-inventory/VlansPage"), "VlansPage");
const OverviewPage = lazyNamed(() => import("@/features/overview/OverviewPage"), "OverviewPage");
const TopUsagePage = lazyNamed(() => import("@/features/overview/TopUsagePage"), "TopUsagePage");
const DnsTlsPage = lazyNamed(() => import("@/features/investigation/DnsTlsPage"), "DnsTlsPage");
const WebsitesDomainsPage = lazyNamed(
  () => import("@/features/investigation/WebsitesDomainsPage"),
  "WebsitesDomainsPage",
);
const DomainDetailPage = lazyNamed(
  () => import("@/features/investigation/DomainDetailPage"),
  "DomainDetailPage",
);
const ClientWebsitesPage = lazyNamed(
  () => import("@/features/investigation/ClientWebsitesPage"),
  "ClientWebsitesPage",
);
const TrafficInvestigationPage = lazyNamed(() => import("@/features/investigation/TrafficInvestigationPage"), "TrafficInvestigationPage");
const PacketAnalyzerPage = lazyNamed(() => import("@/features/packet-analyzer/PacketAnalyzerPage"), "PacketAnalyzerPage");
const ReportsPage = lazyNamed(() => import("@/features/reports/ReportsPage"), "ReportsPage");
const ProtocolsPage = lazyNamed(() => import("@/features/traffic/ProtocolsPage"), "ProtocolsPage");

function RouteSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Loading view">
      <div className="h-8 w-56 animate-pulse rounded bg-slate-200 dark:bg-slate-800" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="h-24 animate-pulse rounded-lg border border-[#D0D5DD] bg-white dark:border-slate-800 dark:bg-slate-900"
          />
        ))}
      </div>
    </div>
  );
}

function NotFoundPage() {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#D0D5DD] bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
      <h1 className="text-lg font-semibold text-[#172B4D] dark:text-slate-100">Page not found</h1>
      <p className="mt-1 max-w-md text-xs text-[#667085] dark:text-slate-400">
        The requested view does not exist. Select a destination from the sidebar or return to the dashboard.
      </p>
      <Link
        to="/"
        className="mt-4 inline-flex items-center rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF]"
      >
        Return to Dashboard
      </Link>
    </div>
  );
}

function RetiredFeaturePage({
  title,
  description,
  destinationLabel,
  destinationTo,
}: {
  title: string;
  description: string;
  destinationLabel: string;
  destinationTo: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#D0D5DD] bg-white px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-900">
      <h1 className="text-lg font-semibold text-[#172B4D] dark:text-slate-100">
        {title} Retired
      </h1>
      <p className="mt-1 max-w-md text-xs text-[#667085] dark:text-slate-400">{description}</p>
      <Link
        to={destinationTo}
        className="mt-4 inline-flex items-center rounded-md bg-[#155EEF] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#124EC9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF]"
      >
        Open {destinationLabel}
      </Link>
    </div>
  );
}

function RouteGuard({
  permission,
  children,
}: {
  permission: Permission | Permission[];
  children: React.ReactNode;
}) {
  const { can } = useAuth();
  const perms = Array.isArray(permission) ? permission : [permission];
  if (!perms.some((p) => can(p))) {
    return <PermissionDeniedState requiredPermission={perms[0]} />;
  }
  return <>{children}</>;
}

export function AppRoutes() {
  const location = useLocation();
  const { authenticated, loading } = useAuth();
  const normalizedPath = normalizePathname(location.pathname);

  if (normalizedPath === "/display") {
    return (
      <Suspense
        fallback={
          <div className="flex min-h-[100dvh] w-full items-center justify-center bg-[#0B1220] text-sm text-slate-300">
            Loading display…
          </div>
        }
      >
        <PublicDisplayPage />
      </Suspense>
    );
  }

  if (normalizedPath === "/login" || (!authenticated && !loading)) {
    return (
      <Suspense fallback={<RouteSkeleton />}>
        <LoginPage />
      </Suspense>
    );
  }

  if (loading) {
    return (
      <div className="p-8">
        <RouteSkeleton />
      </div>
    );
  }

  return (
    <AppShell>
      <Suspense fallback={<RouteSkeleton />}>
        <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/overview/top-usage" element={<TopUsagePage />} />
        <Route path="/diagnostics" element={<DataDiagnosticsPage />} />
        <Route path="/diagnostics/collector" element={<CollectorHealthPage />} />
        <Route
          path="/diagnostics/traffic"
          element={
            <RouteGuard permission="view_network">
              <TrafficDiagnosticsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/diagnostics/inventory"
          element={
            <RouteGuard permission="view_network">
              <InventoryDiagnosticsPage />
            </RouteGuard>
          }
        />
        <Route path="/diagnostics/performance" element={<PerformanceDiagnosticsPage />} />
        <Route
          path="/inventory"
          element={
            <RetiredFeaturePage
              title="Inventory Overview"
              description="Inventory Overview has been consolidated into the Devices, Clients, and VLANs & Networks workflows."
              destinationLabel="Devices"
              destinationTo="/inventory/devices"
            />
          }
        />
        <Route
          path="/inventory/devices"
          element={
            <RouteGuard permission="view_network">
              <DeviceInventoryPage />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/devices/:id"
          element={
            <RouteGuard permission="view_network">
              <DeviceDetailPage />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/devices/:id/ports"
          element={
            <RouteGuard permission="view_network">
              <DeviceDetailPage initialTab="Ports" />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/networks"
          element={
            <RouteGuard permission="view_network">
              <NetworkInventoryPage />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/vlans"
          element={
            <RouteGuard permission="view_network">
              <VlanPage />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/topology"
          element={
            <RetiredFeaturePage
              title="Topology"
              description="Topology has been removed from the Network experience. Device relationships remain accessible through Devices."
              destinationLabel="Devices"
              destinationTo="/inventory/devices"
            />
          }
        />
        <Route
          path="/inventory/clients"
          element={
            <RouteGuard permission="view_network">
              <ClientInventoryPage />
            </RouteGuard>
          }
        />
        <Route
          path="/inventory/ports"
          element={
            <RetiredFeaturePage
              title="Port Intelligence"
              description="Standalone Port Intelligence has been retired. Per-device port tables remain available under each device's Ports tab."
              destinationLabel="Devices"
              destinationTo="/inventory/devices"
            />
          }
        />
        <Route
          path="/traffic"
          element={
            <RouteGuard permission="view_network">
              <TrafficOverviewPage />
            </RouteGuard>
          }
        />
        <Route
          path="/traffic/flows"
          element={
            <RouteGuard permission="view_network">
              <TrafficFlowsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/traffic/top-talkers"
          element={
            <RouteGuard permission="view_network">
              <TopTalkersPage />
            </RouteGuard>
          }
        />
        <Route
          path="/traffic/applications"
          element={
            <RouteGuard permission="view_network">
              <ApplicationsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/traffic/clients"
          element={
            <RouteGuard permission="view_network">
              <ClientTrafficDetailsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/traffic/clients/:id"
          element={
            <RouteGuard permission="view_network">
              <ClientTrafficDetailsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/analytics/history"
          element={
            <RetiredFeaturePage
              title="Historical Analytics"
              description="Historical Analytics has been removed from the Overview navigation. Use WAN Bandwidth Utilization on the Dashboard or Traffic Overview for historical metrics."
              destinationLabel="Dashboard"
              destinationTo="/"
            />
          }
        />
        <Route
          path="/devices/history"
          element={
            <RouteGuard permission="view_network">
              <DeviceHistoryPage />
            </RouteGuard>
          }
        />
        <Route path="/live" element={<LiveMonitorPage />} />
        <Route
          path="/live/packets"
          element={
            <RouteGuard permission={["view_packet_headers", "manage_capture_policy"]}>
              <PacketAnalyzerPage />
            </RouteGuard>
          }
        />

        <Route
          path="/network/devices"
          element={
            <RouteGuard permission="view_network">
              <DevicesPage />
            </RouteGuard>
          }
        />
        <Route
          path="/network/clients"
          element={
            <RouteGuard permission="view_network">
              <ClientsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/network/vlans"
          element={
            <RouteGuard permission="view_network">
              <VlansPage />
            </RouteGuard>
          }
        />
        <Route
          path="/network/topology"
          element={
            <RetiredFeaturePage
              title="Topology"
              description="Topology has been removed from the Network experience. Device relationships remain accessible through Devices."
              destinationLabel="Devices"
              destinationTo="/inventory/devices"
            />
          }
        />
        <Route
          path="/network/protocols"
          element={
            <RouteGuard permission="view_network">
              <ProtocolsPage />
            </RouteGuard>
          }
        />

        <Route
          path="/investigation/conversations"
          element={
            <RouteGuard permission="view_network">
              <ConversationsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/investigation/traffic"
          element={
            <RouteGuard permission="view_network">
              <TrafficInvestigationPage />
            </RouteGuard>
          }
        />
        <Route
          path="/investigation/dns-tls"
          element={
            <RouteGuard permission="view_dns_metadata">
              <DnsTlsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/investigation/websites"
          element={
            <RouteGuard permission="view_overview">
              <WebsitesDomainsPage />
            </RouteGuard>
          }
        />
        <Route
          path="/investigation/websites/:domain"
          element={
            <RouteGuard permission="view_overview">
              <DomainDetailPage />
            </RouteGuard>
          }
        />
        <Route path="/clients/:clientId/websites" element={<ClientWebsitesPage />} />

        <Route
          path="/endpoints"
          element={
            <RouteGuard permission="view_endpoint">
              <SectionPlaceholderPage
                title="Endpoint Inventory"
                phase="Endpoint Agent Integration (Deferred)"
                description="Endpoint telemetry requires installing approved endpoint agents on workstations; UniFi controller and flow telemetry remain cleanly separated."
              />
            </RouteGuard>
          }
        />
        <Route path="/security/alerts" element={<AlertsPage />} />
        <Route path="/security/audit" element={<SystemLogPage />} />
        <Route
          path="/security/firewall"
          element={
            <RouteGuard permission="view_network">
              <SecurityPosturePage />
            </RouteGuard>
          }
        />
        <Route path="/reports" element={<ReportsPage />} />
        <Route
          path="/admin"
          element={
            <RouteGuard permission="manage_users">
              <AdminPage />
            </RouteGuard>
          }
        />
        <Route
          path="/admin/devices"
          element={
            <RouteGuard permission="manage_devices">
              <DeviceManagementPage />
            </RouteGuard>
          }
        />
        <Route
          path="/admin/devices/new"
          element={
            <RouteGuard permission="manage_devices">
              <ControllerOnboardingWizardPage />
            </RouteGuard>
          }
        />
        <Route
          path="/admin/users"
          element={
            <RouteGuard permission="manage_users">
              <UsersAccessPage />
            </RouteGuard>
          }
        />
        <Route
          path="/admin/audit"
          element={
            <RouteGuard permission={["view_audit", "view_own_audit"]}>
              <AuditLogPage />
            </RouteGuard>
          }
        />
        <Route
          path="/network/changes"
          element={
            <RouteGuard permission="apply_changes">
              <ControlledChangesPage />
            </RouteGuard>
          }
        />
        <Route
          path="/help/connect-unifi"
          element={
            <RouteGuard permission="manage_devices">
              <ConnectUniFiGuidePage />
            </RouteGuard>
          }
        />
        <Route path="/account" element={<AccountPage />} />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
      </Suspense>
    </AppShell>
  );
}
