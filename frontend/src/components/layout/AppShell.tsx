import React, { useEffect, useRef, useState } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";

export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: React.ReactNode;
}) {
  return (
    <div className="sticky -top-4 z-20 -mx-4 mb-5 flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/70 bg-[#F5F7FA]/95 px-4 pb-3 pt-4 backdrop-blur-sm md:-top-6 md:-mx-6 md:px-6 md:pt-5 dark:border-slate-800/70 dark:bg-slate-950/95">
      <div className="min-w-0">
        <h1
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight text-[#172B4D] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] dark:text-slate-100"
        >
          {title}
        </h1>
        {description ? (
          <p className="mt-0.5 text-xs text-[#667085] dark:text-slate-400">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const location = useLocation();
  const navType = useNavigationType();
  const prevPathnameRef = useRef(location.pathname);

  useEffect(() => {
    const mainEl = mainRef.current;
    if (!mainEl) return;

    if (navType === "POP") {
      mainEl.scrollTop = scrollPositionsRef.current.get(location.key) ?? 0;
    } else {
      mainEl.scrollTop = 0;
    }

    if (prevPathnameRef.current !== location.pathname) {
      prevPathnameRef.current = location.pathname;
      const focusHeading = () => {
        const heading = mainEl.querySelector<HTMLElement>("h1");
        if (heading) {
          heading.setAttribute("tabindex", "-1");
          heading.focus({ preventScroll: true });
        }
      };
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(focusHeading);
      } else {
        focusHeading();
      }
    }
  }, [location.key, location.pathname, navType]);

  return (
    <div className="flex h-screen [height:100dvh] w-full overflow-hidden bg-[#F5F7FA] text-[#172B4D] dark:bg-slate-950 dark:text-slate-100">
      <Sidebar
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        returnFocusRef={mobileMenuTriggerRef}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          mobileNavOpen={mobileNavOpen}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          menuButtonRef={mobileMenuTriggerRef}
        />
        <main
          ref={mainRef}
          data-scroll-region="main"
          onScroll={(e) => {
            scrollPositionsRef.current.set(location.key, e.currentTarget.scrollTop);
          }}
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 md:p-6 [scrollbar-gutter:stable]"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
