import { Link, useLocation } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { isItemPermitted, normalizePathname, type PageTabItem } from "@/lib/navigation";

export function PageTabs({
  tabs,
  ariaLabel = "Section views",
}: {
  tabs: PageTabItem[];
  ariaLabel?: string;
}) {
  const { pathname } = useLocation();
  const { can } = useAuth();
  const normalized = normalizePathname(pathname);
  const visible = tabs.filter((t) => isItemPermitted(t, can));

  if (visible.length <= 1) return null;

  return (
    <nav
      aria-label={ariaLabel}
      className="flex flex-wrap items-center gap-1 rounded-lg border border-[#D0D5DD] bg-white p-1 shadow-sm dark:border-slate-800 dark:bg-slate-900"
    >
      {visible.map((tab) => {
        const isCurrent = normalizePathname(tab.to) === normalized;
        return (
          <Link
            key={tab.to}
            to={tab.to}
            aria-current={isCurrent ? "page" : undefined}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] ${
              isCurrent
                ? "bg-[#155EEF]/10 text-[#155EEF] font-semibold dark:bg-[#155EEF]/20 dark:text-blue-400"
                : "text-[#667085] hover:bg-slate-100 hover:text-[#172B4D] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
