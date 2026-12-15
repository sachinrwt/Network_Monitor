import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useGlobalFilters } from "@/hooks/useGlobalFilters";
import { apiClient } from "@/lib/api-client";
import { useAuth } from "@/lib/auth";
import {
  isItemPermitted,
  NAV_GROUPS,
  resolveActiveNavItem,
  type NavItem,
} from "@/lib/navigation";
import { ROLE_LABELS } from "@/lib/permissions";

interface FloatingTooltip {
  label: string;
  left: number;
  top: number;
}

function SidebarNavContent({
  collapsed,
  activeItem,
  expandedGroups,
  onToggleGroup,
  onNavigate,
  scrollRegionName,
}: {
  collapsed: boolean;
  activeItem: NavItem | null;
  expandedGroups: Record<string, boolean>;
  onToggleGroup: (groupId: string) => void;
  onNavigate?: () => void;
  scrollRegionName?: "sidebar" | "mobile-sidebar";
}) {
  const { user, can } = useAuth();
  const { range, siteId, managedDeviceId } = useGlobalFilters();
  const queryClient = useQueryClient();
  const activeItemRef = useRef<HTMLAnchorElement | null>(null);
  const [tooltip, setTooltip] = useState<FloatingTooltip | null>(null);

  useEffect(() => {
    const el = activeItemRef.current;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeItem?.id, collapsed]);

  const prefetchRoute = (to: string) => {
    if (!managedDeviceId) return;
    const histRange = range === "live" ? "1h" : range;
    if (to === "/") {
      void queryClient.prefetchQuery({
        queryKey: ["overview", managedDeviceId, range, siteId],
        queryFn: () => apiClient.getOverview(range, siteId),
      });
    } else if (to === "/overview/top-usage") {
      void queryClient.prefetchQuery({
        queryKey: ["overview-top-usage", managedDeviceId, "24h", "", "", "total", "", "", "", siteId, user.role],
        queryFn: () => apiClient.getOverviewTopUsage({ range: "24h", metric: "total", siteId, limit: 10 }),
      });
    } else if (to === "/inventory/devices") {
      void queryClient.prefetchQuery({
        queryKey: ["inventory-devices", managedDeviceId, siteId],
        queryFn: () => apiClient.getInventoryDevices({ site: siteId }),
      });
    } else if (to === "/network/clients") {
      void queryClient.prefetchQuery({
        queryKey: ["clients", managedDeviceId, siteId],
        queryFn: () => apiClient.getClients(siteId),
      });
    } else if (to === "/traffic") {
      void queryClient.prefetchQuery({
        queryKey: ["traffic-overview", managedDeviceId, histRange, siteId],
        queryFn: () => apiClient.getTrafficOverview(histRange, siteId),
      });
    } else if (to === "/traffic/applications") {
      void queryClient.prefetchQuery({
        queryKey: ["traffic-applications", managedDeviceId, histRange, siteId, ""],
        queryFn: () => apiClient.getApplicationTraffic(histRange, siteId, ""),
      });
    } else if (to === "/diagnostics") {
      void queryClient.prefetchQuery({
        queryKey: ["diagnostics-validation", managedDeviceId, siteId],
        queryFn: () => apiClient.getValidation(siteId),
      });
    }
  };

  return (
    <>
      <nav
        data-scroll-region={scrollRegionName}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-2 py-3 [scrollbar-gutter:stable]"
        aria-label="Primary navigation"
      >
        {NAV_GROUPS.map((group, groupIdx) => {
          const visibleItems = group.items.filter((item) => isItemPermitted(item, can));
          if (visibleItems.length === 0) return null;

          const isExpanded = expandedGroups[group.id] ?? true;
          const panelId = `nav-group-${group.id}`;

          return (
            <div
              key={group.id}
              className={
                collapsed && groupIdx > 0
                  ? "border-t border-slate-100 pt-2 dark:border-slate-800/80"
                  : undefined
              }
            >
              {!collapsed ? (
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  aria-controls={panelId}
                  onClick={() => onToggleGroup(group.id)}
                  className="mb-1 flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wider text-[#667085] transition-colors hover:bg-slate-50 hover:text-[#172B4D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-200"
                >
                  <span className="truncate">{group.title}</span>
                  {isExpanded ? (
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  )}
                </button>
              ) : null}

              {collapsed || isExpanded ? (
                <ul id={panelId} className="space-y-0.5">
                  {visibleItems.map((item) => {
                    const Icon = item.icon;
                    const isActive = activeItem?.id === item.id;
                    return (
                      <li key={item.id}>
                        <Link
                          ref={isActive ? activeItemRef : undefined}
                          to={item.to}
                          onClick={onNavigate}
                          onMouseEnter={(e) => {
                            prefetchRoute(item.to);
                            if (collapsed) {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setTooltip({
                                label: item.label,
                                left: rect.right + 10,
                                top: rect.top + rect.height / 2,
                              });
                            }
                          }}
                          onMouseLeave={() => setTooltip(null)}
                          onFocus={(e) => {
                            prefetchRoute(item.to);
                            if (collapsed) {
                              const rect = e.currentTarget.getBoundingClientRect();
                              setTooltip({
                                label: item.label,
                                left: rect.right + 10,
                                top: rect.top + rect.height / 2,
                              });
                            }
                          }}
                          onBlur={() => setTooltip(null)}
                          title={item.label}
                          aria-label={collapsed ? item.label : undefined}
                          aria-current={isActive ? "page" : undefined}
                          className={`group relative flex items-center rounded-md text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] ${
                            collapsed ? "justify-center px-2 py-2" : "gap-2.5 px-2.5 py-2"
                          } ${
                            isActive
                              ? "bg-[#155EEF]/10 font-semibold text-[#155EEF] dark:bg-[#155EEF]/20 dark:text-blue-400"
                              : "font-medium text-[#344054] hover:bg-slate-100 hover:text-[#172B4D] dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                          }`}
                        >
                          {isActive && !collapsed ? (
                            <span
                              aria-hidden="true"
                              className="absolute bottom-1.5 left-0 top-1.5 w-0.5 rounded-r bg-[#155EEF] dark:bg-blue-400"
                            />
                          ) : null}
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              isActive
                                ? "text-[#155EEF] dark:text-blue-400"
                                : "text-[#667085] group-hover:text-[#172B4D] dark:text-slate-400 dark:group-hover:text-slate-200"
                            }`}
                          />
                          {!collapsed ? <span className="truncate">{item.label}</span> : null}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </nav>
      {collapsed && tooltip && typeof document !== "undefined"
        ? createPortal(
            <div
              role="tooltip"
              style={{
                position: "fixed",
                left: tooltip.left,
                top: tooltip.top,
                transform: "translateY(-50%)",
                zIndex: 80,
              }}
              className="pointer-events-none rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium text-white shadow-lg dark:bg-slate-800"
            >
              {tooltip.label}
            </div>,
            document.body
          )
        : null}
    </>
  );
}

export function Sidebar({
  mobileOpen = false,
  onCloseMobile,
  returnFocusRef,
}: {
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  returnFocusRef?: RefObject<HTMLButtonElement>;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(NAV_GROUPS.map((g) => [g.id, true]))
  );
  const { pathname } = useLocation();
  const { user, can } = useAuth();
  const mobileDrawerRef = useRef<HTMLElement | null>(null);
  const prevMobileOpenRef = useRef(mobileOpen);

  const activeItem = resolveActiveNavItem(pathname, can);

  useEffect(() => {
    if (activeItem?.groupId) {
      setExpandedGroups((prev) =>
        prev[activeItem.groupId] ? prev : { ...prev, [activeItem.groupId]: true }
      );
    }
  }, [activeItem?.groupId]);

  useEffect(() => {
    const wasOpen = prevMobileOpenRef.current;
    prevMobileOpenRef.current = mobileOpen;

    if (!mobileOpen) {
      if (wasOpen) {
        returnFocusRef?.current?.focus?.();
      }
      return;
    }

    const drawer = mobileDrawerRef.current;
    const focusables = drawer
      ? Array.from(
          drawer.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        )
      : [];
    focusables[0]?.focus();

    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseMobile?.();
        return;
      }
      if (e.key === "Tab" && drawer && focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [mobileOpen, onCloseMobile, returnFocusRef]);

  const toggleGroup = (groupId: string) => {
    setExpandedGroups((prev) => ({ ...prev, [groupId]: !(prev[groupId] ?? true) }));
  };

  return (
    <>
      {/* Desktop & Tablet persistent sidebar: fixed header, independent scrollable nav, fixed footer */}
      <aside
        className={`hidden md:flex h-full min-h-0 shrink-0 flex-col overflow-hidden border-r border-[#D0D5DD] bg-white transition-[width] duration-150 dark:border-slate-800 dark:bg-slate-900 ${
          collapsed ? "w-16" : "w-64"
        }`}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#D0D5DD] px-3 dark:border-slate-800">
          <Link
            to="/"
            title="UniFi Monitor Dashboard"
            className={`flex items-center gap-2 overflow-hidden rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] ${
              collapsed ? "mx-auto" : ""
            }`}
          >
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#155EEF] text-xs font-bold text-white">
              UN
            </div>
            {!collapsed ? (
              <span className="truncate text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                UniFi Monitor
              </span>
            ) : null}
          </Link>

          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="rounded p-1 text-[#667085] hover:bg-slate-100 hover:text-[#172B4D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </button>
        </div>

        <SidebarNavContent
          collapsed={collapsed}
          activeItem={activeItem}
          expandedGroups={expandedGroups}
          onToggleGroup={toggleGroup}
          scrollRegionName="sidebar"
        />

        <div className="flex shrink-0 items-center justify-between border-t border-[#D0D5DD] px-3 py-2 text-[11px] text-[#667085] dark:border-slate-800 dark:text-slate-400">
          {!collapsed ? (
            <span className="truncate font-medium">Session: {ROLE_LABELS[user.role]}</span>
          ) : (
            <span className="mx-auto font-semibold" title={ROLE_LABELS[user.role]}>
              {ROLE_LABELS[user.role].slice(0, 2).toUpperCase()}
            </span>
          )}
        </div>
      </aside>

      {/* Mobile navigation drawer */}
      {mobileOpen ? (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            aria-hidden="true"
            onClick={onCloseMobile}
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
          />
          <aside
            ref={mobileDrawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Mobile navigation"
            className="relative z-10 flex h-full min-h-0 w-72 max-w-[85vw] flex-col overflow-hidden border-r border-[#D0D5DD] bg-white shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#D0D5DD] px-3 dark:border-slate-800">
              <Link
                to="/"
                onClick={onCloseMobile}
                className="flex items-center gap-2 overflow-hidden"
              >
                <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[#155EEF] text-xs font-bold text-white">
                  UN
                </div>
                <span className="truncate text-sm font-semibold text-[#172B4D] dark:text-slate-100">
                  UniFi Monitor
                </span>
              </Link>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Close navigation menu"
                className="rounded p-1.5 text-[#667085] hover:bg-slate-100 hover:text-[#172B4D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] dark:text-slate-400 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <SidebarNavContent
              collapsed={false}
              activeItem={activeItem}
              expandedGroups={expandedGroups}
              onToggleGroup={toggleGroup}
              onNavigate={onCloseMobile}
              scrollRegionName="mobile-sidebar"
            />
          </aside>
        </div>
      ) : null}
    </>
  );
}
