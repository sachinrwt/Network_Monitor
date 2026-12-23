import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Sun,
  Wifi,
} from "lucide-react";
import { TOP_USAGE_PALETTE } from "@/components/charts/TopUsageCharts";
import { AppBrandIcon, DeviceTypeIcon } from "@/components/display/DisplayIcons";
import { DECIMAL_BYTES_PER_MB } from "@/lib/formatters";
import { PublicDisplayApiError, publicDisplayClient } from "@/lib/public-display-client";
import type {
  PublicAccessPointOption,
  PublicDisplayRange,
  PublicDisplaySummaryResponse,
} from "@/types/display";

const ALLOWED_RANGES: PublicDisplayRange[] = ["1h", "6h", "24h", "7d"];
const ALLOWED_RANGE_SET = new Set<string>(ALLOWED_RANGES);
const DECIMAL_BYTES_PER_GB = 1_000_000_000;
const STALE_MULTIPLIER = 3;
const MAX_BACKOFF_MS = 300_000;
const QUIET_HOUR_RELOAD = 3; // 03:00 local time soft daily reload

const SLIDESHOW_STORAGE_KEY = "unifi_display_slideshow_pref_v1";
const SLIDESHOW_DEFAULT_INTERVAL_SEC = 30;
const SLIDESHOW_INTERVAL_PRESETS = [15, 30, 60, 120] as const;
const SLIDESHOW_TARGET_NAMES = ["Ayushman", "Gen-Reg"] as const;

type PanelUnit = "MB" | "GB";

interface SlideshowStoredPrefs {
  enabled?: boolean;
  intervalSec?: number;
}

function readSlideshowPrefs(): SlideshowStoredPrefs {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(SLIDESHOW_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const obj = parsed as Record<string, unknown>;
    return {
      enabled: typeof obj.enabled === "boolean" ? obj.enabled : undefined,
      intervalSec:
        typeof obj.intervalSec === "number" && Number.isFinite(obj.intervalSec)
          ? Math.min(300, Math.max(15, Math.round(obj.intervalSec)))
          : undefined,
    };
  } catch {
    return {};
  }
}

function writeSlideshowPrefs(patch: SlideshowStoredPrefs): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const prev = readSlideshowPrefs();
    const merged: SlideshowStoredPrefs = {
      enabled: patch.enabled !== undefined ? patch.enabled : prev.enabled,
      intervalSec: patch.intervalSec !== undefined ? patch.intervalSec : prev.intervalSec,
    };
    window.localStorage.setItem(SLIDESHOW_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage unavailability in private/restricted kiosk profiles
  }
}

function choosePanelUnit(maxBytes: number): PanelUnit {
  return maxBytes >= DECIMAL_BYTES_PER_GB ? "GB" : "MB";
}

function formatPanelValue(bytes: number | null | undefined, unit: PanelUnit): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "Not available";
  const divisor = unit === "GB" ? DECIMAL_BYTES_PER_GB : DECIMAL_BYTES_PER_MB;
  return `${(bytes / divisor).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${unit}`;
}

function formatCompactTraffic(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "Not available";
  if (bytes >= DECIMAL_BYTES_PER_GB) {
    return `${(bytes / DECIMAL_BYTES_PER_GB).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} GB`;
  }
  return `${(bytes / DECIMAL_BYTES_PER_MB).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} MB`;
}

function formatAgeText(ageSeconds: number | null | undefined): string {
  if (ageSeconds === null || ageSeconds === undefined || !Number.isFinite(ageSeconds)) {
    return "Age unknown";
  }
  const s = Math.max(0, Math.round(ageSeconds));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s ago`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m ago`;
}

function sanitizeParamId(raw: string | null, pattern: RegExp): string | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > 64 || !pattern.test(cleaned)) return null;
  return cleaned;
}

function sanitizeRange(raw: string | null): PublicDisplayRange {
  const cleaned = String(raw || "").trim().toLowerCase();
  return ALLOWED_RANGE_SET.has(cleaned) ? (cleaned as PublicDisplayRange) : "24h";
}

function sanitizeSeconds(raw: string | null, fallbackSec: number): number {
  if (!raw) return fallbackSec;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallbackSec;
  return Math.min(300, Math.max(15, Math.round(n)));
}

function categoryColor(category: string): string {
  let hash = 0;
  for (let i = 0; i < category.length; i += 1) {
    hash = (hash * 31 + category.charCodeAt(i)) >>> 0;
  }
  return TOP_USAGE_PALETTE[hash % TOP_USAGE_PALETTE.length];
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function isDisplayUnavailableError(err: unknown): boolean {
  if (err instanceof PublicDisplayApiError) {
    return err.status === 404 && !/Access Point unavailable/i.test(err.message);
  }
  return /Display unavailable/i.test(err instanceof Error ? err.message : "");
}

function isMissingApError(err: unknown): boolean {
  if (err instanceof PublicDisplayApiError) {
    return err.status === 404 && /Access Point unavailable/i.test(err.message);
  }
  return /Access Point unavailable/i.test(err instanceof Error ? err.message : "");
}

function resolveSlideshowAccessPoints(
  accessPoints: PublicAccessPointOption[]
): { targets: PublicAccessPointOption[]; missingNames: string[] } {
  const byLowerLabel = new Map<string, PublicAccessPointOption>();
  for (const ap of accessPoints) {
    const key = ap.label.trim().toLowerCase();
    if (!byLowerLabel.has(key)) {
      byLowerLabel.set(key, ap);
    }
  }
  const targets: PublicAccessPointOption[] = [];
  const missingNames: string[] = [];
  for (const label of SLIDESHOW_TARGET_NAMES) {
    const match = byLowerLabel.get(label.toLowerCase());
    if (match) targets.push(match);
    else missingNames.push(label);
  }
  return { targets, missingNames };
}

export function PublicDisplayPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialStoredPrefs = useMemo(() => readSlideshowPrefs(), []);

  const deviceId = useMemo(
    () => sanitizeParamId(searchParams.get("device"), /^[a-z0-9][a-z0-9._-]{0,63}$/i),
    [searchParams]
  );
  const rawApParam = searchParams.get("ap");
  const hasExplicitApParam = rawApParam !== null && rawApParam.trim() !== "";
  const apId = useMemo(() => {
    const cleaned = sanitizeParamId(rawApParam, /^[a-z0-9][a-z0-9:._-]{0,63}$/i);
    return cleaned && cleaned.toLowerCase() !== "all" ? cleaned : null;
  }, [rawApParam]);
  const range = useMemo(() => sanitizeRange(searchParams.get("range")), [searchParams]);
  const urlTheme = searchParams.get("theme");
  const isLightTheme = urlTheme === "light";
  const isKiosk = searchParams.get("kiosk") === "1";
  const accessKey = useMemo(() => {
    const k = searchParams.get("key");
    return k && k.length <= 128 ? k : null;
  }, [searchParams]);

  const rawSlideshowParam = useMemo(() => {
    const raw = searchParams.get("slideshow");
    if (!raw) return null;
    const clean = raw.trim().toLowerCase();
    if (clean === "1" || clean === "true") return true;
    if (clean === "0" || clean === "false") return false;
    return null;
  }, [searchParams]);

  // Manual ?ap= parameter takes precedence over slideshow preference unless explicit ?slideshow=1 clears ?ap=.
  const slideshowWanted = useMemo(() => {
    if (hasExplicitApParam) return false;
    if (rawSlideshowParam !== null) return rawSlideshowParam;
    if (initialStoredPrefs.enabled !== undefined) return initialStoredPrefs.enabled;
    return true;
  }, [hasExplicitApParam, rawSlideshowParam, initialStoredPrefs.enabled]);

  const slideIntervalSec = useMemo(
    () =>
      sanitizeSeconds(
        searchParams.get("slideInterval"),
        initialStoredPrefs.intervalSec ?? SLIDESHOW_DEFAULT_INTERVAL_SEC
      ),
    [searchParams, initialStoredPrefs.intervalSec]
  );

  const [slideIndex, setSlideIndex] = useState<number>(0);
  const [isPaused, setIsPaused] = useState<boolean>(false);
  const [slideRemainingSec, setSlideRemainingSec] = useState<number>(slideIntervalSec);
  const [disabledState, setDisabledState] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [apFallbackNotice, setApFallbackNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>("");
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [fullscreenHint, setFullscreenHint] = useState<string | null>(null);
  const [cursorIdle, setCursorIdle] = useState<boolean>(false);
  const [elapsedSinceFetchSec, setElapsedSinceFetchSec] = useState<number>(0);
  const [burnInShift, setBurnInShift] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  const errorCountRef = useRef<number>(0);
  const lastFetchedMsRef = useRef<number>(0);
  const refreshTimerRef = useRef<number | null>(null);
  const initialBuildRef = useRef<string | null>(null);
  const pageStartMsRef = useRef<number>(Date.now());
  const lastGoodSummaryRef = useRef<PublicDisplaySummaryResponse | null>(null);
  const hasLoadedOnceRef = useRef<boolean>(false);

  const updateUrlParams = useCallback(
    (updates: Record<string, string | null>) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(updates)) {
            if (!v) next.delete(k);
            else next.set(k, v);
          }
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  // Sync remaining timer when interval configuration changes
  useEffect(() => {
    setSlideRemainingSec(slideIntervalSec);
  }, [slideIntervalSec]);

  // 1. Metadata Query (display config + dynamic Access Point inventory)
  const metaQuery = useQuery({
    queryKey: ["public-display-meta", deviceId ?? "default", accessKey ?? ""],
    queryFn: async ({ signal }) => {
      const [cfg, apsRes] = await Promise.all([
        publicDisplayClient.getConfig({ deviceId, accessKey, signal }),
        publicDisplayClient.getAccessPoints({ deviceId, accessKey, signal }),
      ]);
      return { cfg, accessPoints: apsRes.access_points };
    },
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });

  const config = metaQuery.data?.cfg ?? null;
  const accessPoints = metaQuery.data?.accessPoints ?? [];

  const refreshSec = useMemo(
    () => sanitizeSeconds(searchParams.get("refresh"), config?.refresh_interval_sec ?? 30),
    [searchParams, config?.refresh_interval_sec]
  );

  // Reload cleanly on deployed frontend build update during 24/7 operation
  useEffect(() => {
    const seenBuild = config?.build_version;
    if (!seenBuild) return;
    if (initialBuildRef.current === null) {
      initialBuildRef.current = seenBuild;
      return;
    }
    if (seenBuild !== initialBuildRef.current) {
      try {
        const guardKey = `display_reloaded_${seenBuild}`;
        if (!window.sessionStorage.getItem(guardKey)) {
          window.sessionStorage.setItem(guardKey, "1");
          window.location.reload();
        }
      } catch {
        // Ignore sessionStorage restrictions
      }
    }
  }, [config?.build_version]);

  const { targets: slideshowTargets, missingNames: missingSlideshowNames } = useMemo(
    () => resolveSlideshowAccessPoints(accessPoints),
    [accessPoints]
  );

  // Validate manual ?ap= against latest AP inventory; clear & fall back safely if removed
  const apIsValidInInventory =
    !apId || !metaQuery.isSuccess || accessPoints.some((ap) => ap.id === apId);

  useEffect(() => {
    if (metaQuery.isSuccess && apId && !apIsValidInInventory) {
      const notice = "Selected Access Point is no longer available. Showing All Access Points.";
      setApFallbackNotice(notice);
      setAnnouncement(notice);
      updateUrlParams({ ap: null, slideshow: "0" });
    }
  }, [metaQuery.isSuccess, apId, apIsValidInInventory, updateUrlParams]);

  // Keep slideIndex bounded when AP list changes
  const boundedSlideIndex =
    slideshowTargets.length > 0 ? slideIndex % slideshowTargets.length : 0;
  const isSlideshowMode =
    slideshowWanted && !hasExplicitApParam && slideshowTargets.length > 0;
  const isSlideshowRotating = isSlideshowMode && slideshowTargets.length > 1;
  const activeSlideAp = isSlideshowMode ? slideshowTargets[boundedSlideIndex] ?? null : null;

  const effectiveApId = useMemo(() => {
    if (apId && apIsValidInInventory) return apId;
    if (isSlideshowMode && activeSlideAp) return activeSlideAp.id;
    return null;
  }, [apId, apIsValidInInventory, isSlideshowMode, activeSlideAp]);

  const slideshowAvailabilityNotice = useMemo(() => {
    if (apFallbackNotice) return null; // Explicit manual fallback alert takes precedence
    if (!slideshowWanted || hasExplicitApParam || !metaQuery.isSuccess) return null;
    if (slideshowTargets.length === 1 && missingSlideshowNames.length > 0) {
      return `${missingSlideshowNames.join(", ")} is currently unavailable. Staying on ${slideshowTargets[0].label}.`;
    }
    if (slideshowTargets.length === 0 && rawSlideshowParam === true) {
      return "Ayushman and Gen-Reg are unavailable on this controller. Showing All Access Points.";
    }
    return null;
  }, [
    apFallbackNotice,
    slideshowWanted,
    hasExplicitApParam,
    metaQuery.isSuccess,
    slideshowTargets,
    missingSlideshowNames,
    rawSlideshowParam,
  ]);

  // 2. Summary Query keyed cleanly by controller, AP, range, and access token
  const summaryQuery = useQuery({
    queryKey: [
      "public-display-summary",
      deviceId ?? "default",
      effectiveApId ?? "all",
      range,
      accessKey ?? "",
    ],
    enabled: metaQuery.isSuccess && !disabledState,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      try {
        return await publicDisplayClient.getSummary({
          deviceId,
          apId: effectiveApId,
          range,
          accessKey,
          signal,
        });
      } catch (err) {
        if (effectiveApId && isMissingApError(err)) {
          const notice =
            "Selected Access Point is no longer available. Showing All Access Points.";
          setApFallbackNotice(notice);
          setAnnouncement(notice);
          if (apId) {
            updateUrlParams({ ap: null, slideshow: "0" });
          }
          void metaQuery.refetch();
          return await publicDisplayClient.getSummary({
            deviceId,
            apId: null,
            range,
            accessKey,
            signal,
          });
        }
        throw err;
      }
    },
  });

  // Track disabled (404), transient error retention, and successful update timestamps cleanly
  useEffect(() => {
    if (metaQuery.isError) {
      if (isDisplayUnavailableError(metaQuery.error)) {
        setDisabledState(true);
        setErrorMsg(null);
        setAnnouncement("Display unavailable");
      } else {
        errorCountRef.current += 1;
        setErrorMsg("Unable to refresh network telemetry. Showing last known data.");
        if (errorCountRef.current === 1) {
          setAnnouncement("Unable to refresh display telemetry");
        }
      }
      return;
    }

    if (summaryQuery.isError) {
      if (isDisplayUnavailableError(summaryQuery.error)) {
        setDisabledState(true);
        setErrorMsg(null);
        setAnnouncement("Display unavailable");
      } else {
        errorCountRef.current += 1;
        setErrorMsg("Unable to refresh network telemetry. Showing last known data.");
        if (errorCountRef.current === 1) {
          setAnnouncement("Unable to refresh display telemetry");
        }
      }
      return;
    }

    if (metaQuery.isSuccess && summaryQuery.isSuccess && !summaryQuery.isPlaceholderData) {
      setDisabledState(false);
      if (summaryQuery.data) {
        lastGoodSummaryRef.current = summaryQuery.data;
      }
      if (errorCountRef.current > 0) {
        setAnnouncement("Connection restored");
      } else if (!hasLoadedOnceRef.current) {
        hasLoadedOnceRef.current = true;
        setAnnouncement("Display loaded");
      }
      errorCountRef.current = 0;
      setErrorMsg(null);
      lastFetchedMsRef.current = summaryQuery.dataUpdatedAt || Date.now();
      setElapsedSinceFetchSec(0);
    }
  }, [
    metaQuery.isError,
    metaQuery.error,
    metaQuery.isSuccess,
    summaryQuery.isError,
    summaryQuery.error,
    summaryQuery.isSuccess,
    summaryQuery.isPlaceholderData,
    summaryQuery.data,
    summaryQuery.dataUpdatedAt,
  ]);

  const summary = summaryQuery.data ?? lastGoodSummaryRef.current;
  const initialLoading =
    !disabledState &&
    !summary &&
    (metaQuery.isPending || (metaQuery.isSuccess && summaryQuery.isPending));
  const isFetchingRef = useRef<boolean>(false);
  isFetchingRef.current = metaQuery.isFetching || summaryQuery.isFetching;

  const refetchAllNonOverlapping = useCallback(async () => {
    if (isFetchingRef.current) return;
    const metaRes = await metaQuery.refetch();
    if (metaRes.isSuccess) {
      await summaryQuery.refetch();
    }
  }, [metaQuery, summaryQuery]);

  // Coordinated background polling loop: non-overlapping, jittered, pause when hidden, exponential backoff
  useEffect(() => {
    let active = true;
    const computeNextDelay = (): number => {
      const baseMs = Math.max(15_000, refreshSec * 1000);
      const jitter = Math.floor(Math.random() * 4000) - 2000;
      if (errorCountRef.current > 0) {
        const exp = Math.min(MAX_BACKOFF_MS, baseMs * 2 ** Math.min(5, errorCountRef.current));
        return Math.max(15_000, exp + jitter);
      }
      return Math.max(15_000, baseMs + jitter);
    };

    const scheduleNext = () => {
      if (!active) return;
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
      refreshTimerRef.current = window.setTimeout(async () => {
        if (!active) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          return;
        }
        await refetchAllNonOverlapping();
        if (active) scheduleNext();
      }, computeNextDelay());
    };

    scheduleNext();

    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (refreshTimerRef.current !== null) {
          window.clearTimeout(refreshTimerRef.current);
          refreshTimerRef.current = null;
        }
      } else {
        void refetchAllNonOverlapping().then(() => {
          if (active) scheduleNext();
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      active = false;
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [refreshSec, refetchAllNonOverlapping]);

  const slideshowTargetsRef = useRef<PublicAccessPointOption[]>(slideshowTargets);
  slideshowTargetsRef.current = slideshowTargets;
  const isSlideshowRotatingRef = useRef<boolean>(isSlideshowRotating);
  isSlideshowRotatingRef.current = isSlideshowRotating;
  const isPausedRef = useRef<boolean>(isPaused);
  isPausedRef.current = isPaused;
  const slideIntervalSecRef = useRef<number>(slideIntervalSec);
  slideIntervalSecRef.current = slideIntervalSec;

  // Unified 1-second coordinator: data age ticker, slideshow countdown & advance, quiet-hour reload
  useEffect(() => {
    const id = window.setInterval(() => {
      if (lastFetchedMsRef.current > 0) {
        setElapsedSinceFetchSec(Math.floor((Date.now() - lastFetchedMsRef.current) / 1000));
      }

      const now = new Date();
      if (
        now.getHours() === QUIET_HOUR_RELOAD &&
        Date.now() - pageStartMsRef.current > 3600_000
      ) {
        window.location.reload();
        return;
      }

      const pageHidden =
        typeof document !== "undefined" && document.visibilityState === "hidden";
      if (
        isSlideshowRotatingRef.current &&
        !isPausedRef.current &&
        !pageHidden &&
        !isFetchingRef.current
      ) {
        setSlideRemainingSec((prev) => {
          if (prev <= 1) {
            const count = slideshowTargetsRef.current.length;
            if (count > 1) {
              setSlideIndex((idx) => {
                const nextIdx = (idx + 1) % count;
                const nextTarget = slideshowTargetsRef.current[nextIdx];
                if (nextTarget) {
                  setAnnouncement(`Showing ${nextTarget.label}`);
                }
                return nextIdx;
              });
            }
            return slideIntervalSecRef.current;
          }
          return prev - 1;
        });
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Subtle anti-burn-in pixel shift every 5 minutes in dark mode
  useEffect(() => {
    if (isLightTheme || prefersReducedMotion()) {
      setBurnInShift({ x: 0, y: 0 });
      return;
    }
    const offsets = [
      { x: 0, y: 0 },
      { x: 2, y: 1 },
      { x: 1, y: 2 },
      { x: -1, y: 1 },
      { x: -2, y: 0 },
    ];
    let idx = 0;
    const id = window.setInterval(() => {
      idx = (idx + 1) % offsets.length;
      setBurnInShift(offsets[idx]);
    }, 300_000);
    return () => window.clearInterval(id);
  }, [isLightTheme]);

  // Screen Wake Lock (fail silently if unsupported/rejected)
  useEffect(() => {
    let sentinel: { release?: () => Promise<void> } | null = null;
    let released = false;
    const requestLock = async () => {
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock && typeof nav.wakeLock.request === "function") {
          sentinel = await nav.wakeLock.request("screen");
          if (released && sentinel?.release) {
            await sentinel.release();
          }
        }
      } catch {
        // Ignore browser Wake Lock denials
      }
    };
    void requestLock();
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void requestLock();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisible);
      if (sentinel?.release) {
        void sentinel.release().catch(() => undefined);
      }
    };
  }, []);

  // Fullscreen change listener, auto-enter fullscreen on open/first interaction, & idle cursor auto-hide
  useEffect(() => {
    const syncFs = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (active) setFullscreenHint(null);
    };
    document.addEventListener("fullscreenchange", syncFs);

    let cleanupInteraction: (() => void) | null = null;
    const tryAutoFullscreen = async () => {
      if (document.fullscreenElement) return true;
      if (typeof document.documentElement?.requestFullscreen !== "function") return false;
      try {
        await document.documentElement.requestFullscreen();
        setFullscreenHint(null);
        return true;
      } catch {
        return false;
      }
    };

    void tryAutoFullscreen().then((entered) => {
      if (entered || document.fullscreenElement) return;
      if (typeof document.documentElement?.requestFullscreen !== "function") return;
      setFullscreenHint("Click anywhere or press F11 for full-screen display.");
      const onFirstInteraction = () => {
        cleanupInteraction?.();
        cleanupInteraction = null;
        void tryAutoFullscreen();
      };
      window.addEventListener("pointerdown", onFirstInteraction, { once: true });
      window.addEventListener("keydown", onFirstInteraction, { once: true });
      cleanupInteraction = () => {
        window.removeEventListener("pointerdown", onFirstInteraction);
        window.removeEventListener("keydown", onFirstInteraction);
      };
    });

    let idleTimer: number | null = null;
    const resetIdle = () => {
      setCursorIdle(false);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => setCursorIdle(true), 5000);
    };
    resetIdle();
    window.addEventListener("mousemove", resetIdle, { passive: true });
    window.addEventListener("touchstart", resetIdle, { passive: true });
    return () => {
      document.removeEventListener("fullscreenchange", syncFs);
      cleanupInteraction?.();
      window.removeEventListener("mousemove", resetIdle);
      window.removeEventListener("touchstart", resetIdle);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
    };
  }, []);

  const handleToggleFullscreen = async () => {
    setFullscreenHint(null);
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
        return;
      }
      if (typeof document.documentElement.requestFullscreen === "function") {
        await document.documentElement.requestFullscreen();
        return;
      }
      setFullscreenHint("Fullscreen API unavailable in this browser — press F11.");
    } catch {
      setFullscreenHint("Browser blocked fullscreen — press F11 for full-screen display.");
    }
  };

  const handleStepSlide = useCallback(
    (delta: number) => {
      if (slideshowTargets.length <= 1) return;
      const nextIdx =
        (boundedSlideIndex + delta + slideshowTargets.length) % slideshowTargets.length;
      setSlideIndex(nextIdx);
      setSlideRemainingSec(slideIntervalSec);
      const target = slideshowTargets[nextIdx];
      if (target) setAnnouncement(`Showing ${target.label}`);
    },
    [slideshowTargets, boundedSlideIndex, slideIntervalSec]
  );

  const handleToggleAutoRotate = useCallback(() => {
    setApFallbackNotice(null);
    if (slideshowWanted && !hasExplicitApParam) {
      writeSlideshowPrefs({ enabled: false });
      updateUrlParams({ ap: null, slideshow: "0" });
      setAnnouncement("Slideshow auto-rotate off. Showing All Access Points.");
    } else {
      writeSlideshowPrefs({ enabled: true });
      setIsPaused(false);
      setSlideIndex(0);
      setSlideRemainingSec(slideIntervalSec);
      updateUrlParams({ ap: null, slideshow: "1" });
      setAnnouncement("Slideshow auto-rotate enabled.");
    }
  }, [slideshowWanted, hasExplicitApParam, slideIntervalSec, updateUrlParams]);

  const handleSelectSlideInterval = useCallback(
    (seconds: number) => {
      const clamped = Math.min(300, Math.max(15, Math.round(seconds)));
      writeSlideshowPrefs({ intervalSec: clamped });
      setSlideRemainingSec(clamped);
      updateUrlParams({ slideInterval: String(clamped) });
    },
    [updateUrlParams]
  );

  const baseDataAgeSec = summary?.data_age_seconds;
  const effectiveAgeSec =
    baseDataAgeSec !== null && baseDataAgeSec !== undefined
      ? baseDataAgeSec + elapsedSinceFetchSec
      : lastFetchedMsRef.current > 0
        ? elapsedSinceFetchSec
        : null;
  const isStale =
    effectiveAgeSec !== null && effectiveAgeSec > STALE_MULTIPLIER * refreshSec;

  const themeRootClass = isLightTheme
    ? "bg-[#F4F6FA] text-[#172B4D]"
    : "bg-[#0B1220] text-slate-100";
  const panelClass = isLightTheme
    ? "border-[#D0D5DD] bg-white shadow-sm"
    : "border-slate-800/90 bg-[#111A2E]/90";
  const mutedTextClass = isLightTheme ? "text-[#475467]" : "text-slate-400";
  const trackBgClass = isLightTheme ? "bg-slate-200" : "bg-slate-800";

  // Standalone Disabled / 404 View
  if (disabledState) {
    return (
      <div
        className={`flex min-h-[100dvh] w-full flex-col items-center justify-center px-6 text-center ${themeRootClass}`}
      >
        <div role="status" aria-live="polite" className="sr-only">
          {announcement}
        </div>
        <div className={`max-w-lg rounded-xl border p-8 ${panelClass}`}>
          <h1 className="text-2xl font-bold tracking-tight">Display unavailable</h1>
          <p className={`mt-2 text-sm ${mutedTextClass}`}>
            The public network display is not enabled for this host or requested controller.
          </p>
        </div>
      </div>
    );
  }

  // Standalone Initial Error View (when no cached snapshot exists)
  if (!initialLoading && !summary && errorMsg) {
    return (
      <div
        className={`flex min-h-[100dvh] w-full flex-col items-center justify-center px-6 text-center ${themeRootClass}`}
      >
        <div role="status" aria-live="polite" className="sr-only">
          {announcement}
        </div>
        <div className={`max-w-lg rounded-xl border p-8 ${panelClass}`}>
          <h1 className="text-2xl font-bold tracking-tight">Display telemetry unavailable</h1>
          <p className={`mt-2 text-sm ${mutedTextClass}`}>{errorMsg}</p>
        </div>
      </div>
    );
  }

  const apps = summary?.applications ?? [];
  const users = summary?.users ?? null;
  const showUsersPanel = summary ? summary.show_users && users !== null : true;

  const maxAppBytes = apps.reduce((m, a) => Math.max(m, a.bytes_total), 0);
  const appUnit = choosePanelUnit(maxAppBytes);

  const maxUserMetricBytes = (users ?? []).reduce(
    (m, u) => Math.max(m, u.bytes_rx, u.bytes_tx, u.bytes_total),
    0
  );
  const userUnit = choosePanelUnit(maxUserMetricBytes);

  const dlBarColor = isLightTheme ? "#0072B2" : "#38BDF8";
  const ulBarColor = isLightTheme ? "#D55E00" : "#F59E0B";

  const hasEmptyTraffic =
    !initialLoading &&
    summary !== null &&
    apps.length === 0 &&
    (!users || users.length === 0);

  const currentApLabel =
    summary?.scope.ap_label ??
    activeSlideAp?.label ??
    accessPoints.find((ap) => ap.id === effectiveApId)?.label ??
    "All Access Points";

  const nextSlideAp =
    isSlideshowRotating && slideshowTargets.length > 1
      ? slideshowTargets[(boundedSlideIndex + 1) % slideshowTargets.length]
      : null;

  const slideProgressPct =
    isSlideshowRotating && slideIntervalSec > 0
      ? Math.max(0, Math.min(100, Math.round((slideRemainingSec / slideIntervalSec) * 100)))
      : 0;

  const isSlideTransitioning = summaryQuery.isPlaceholderData && summaryQuery.isFetching;

  const intervalOptions = Array.from(
    new Set([...SLIDESHOW_INTERVAL_PRESETS, slideIntervalSec])
  ).sort((a, b) => a - b);

  return (
    <div
      data-testid="public-display-root"
      className={`flex min-h-[100dvh] w-full flex-col overflow-x-hidden overflow-y-auto ${themeRootClass} ${
        cursorIdle ? "cursor-none" : ""
      }`}
    >
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>

      <div
        style={{ transform: `translate(${burnInShift.x}px, ${burnInShift.y}px)` }}
        className="mx-auto flex w-full max-w-[3840px] flex-1 flex-col gap-2.5 px-4 py-2.5 transition-transform duration-700 motion-reduce:transition-none sm:px-6 lg:gap-3 lg:px-8 lg:py-3"
      >
        {/* 1. Compact Display Header with Prominent Current Access Point & Slideshow Controls */}
        <header className="flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#155EEF]/15 text-[#3B82F6]">
                <Wifi className="h-4 w-4" aria-hidden="true" />
              </span>
              <h1 className="text-[clamp(1.25rem,1.8vw,2.4rem)] font-bold tracking-tight">
                Network Usage Display
              </h1>
              <span
                data-testid="current-ap-badge"
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-[clamp(0.8rem,0.98vw,1.15rem)] font-semibold ${
                  isLightTheme
                    ? "border-[#84ADFF] bg-[#EFF4FF] text-[#155EEF]"
                    : "border-sky-500/40 bg-sky-500/15 text-sky-300"
                }`}
              >
                <Radio className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{currentApLabel}</span>
                {isSlideshowRotating ? (
                  <span
                    data-testid="slideshow-slide-indicator"
                    className={`ml-1 rounded px-1.5 py-0.5 text-[0.72em] font-bold tabular-nums ${
                      isLightTheme
                        ? "bg-white/90 text-[#175CD3]"
                        : "bg-slate-900/80 text-sky-200"
                    }`}
                  >
                    Slide {boundedSlideIndex + 1}/{slideshowTargets.length}
                    {isPaused ? " · Paused" : ` · ${slideRemainingSec}s`}
                  </span>
                ) : null}
              </span>
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[clamp(0.75rem,0.9vw,1.05rem)] font-medium ${
                  isLightTheme
                    ? "border-[#D0D5DD] bg-white text-[#344054]"
                    : "border-slate-700 bg-slate-800/80 text-slate-200"
                }`}
              >
                {summary?.scope.controller_label ?? config?.controller.label ?? "Controller"}
              </span>
            </div>
            <div
              className={`mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[clamp(0.75rem,0.9vw,1.15rem)] ${mutedTextClass}`}
            >
              <span>
                Last updated:{" "}
                <strong className={isLightTheme ? "text-[#172B4D]" : "text-slate-200"}>
                  {summary?.last_updated_at
                    ? new Date(summary.last_updated_at).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })
                    : "—"}
                </strong>{" "}
                ({formatAgeText(effectiveAgeSec)})
              </span>
              <span>Auto-refresh: {refreshSec}s</span>
              {isSlideshowRotating ? (
                <span>
                  Slideshow:{" "}
                  <strong className={isLightTheme ? "text-[#172B4D]" : "text-slate-200"}>
                    {slideshowTargets.map((a) => a.label).join(" ↔ ")}
                  </strong>{" "}
                  ({slideIntervalSec}s)
                </span>
              ) : null}
            </div>
          </div>

          {!isKiosk ? (
            <div className="flex flex-wrap items-center gap-2">
              {/* Slideshow Controls */}
              <div
                role="group"
                aria-label="Slideshow controls"
                className={`inline-flex items-center gap-1 rounded-lg border p-0.5 ${
                  isLightTheme ? "border-[#D0D5DD] bg-white" : "border-slate-700 bg-slate-900"
                }`}
              >
                <button
                  type="button"
                  aria-label="Previous Access Point slide"
                  disabled={!isSlideshowRotating}
                  onClick={() => handleStepSlide(-1)}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-xs font-medium disabled:opacity-40 ${
                    isLightTheme
                      ? "text-[#344054] hover:bg-slate-100"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={isPaused ? "Resume slideshow" : "Pause slideshow"}
                  disabled={!isSlideshowRotating}
                  onClick={() => {
                    setIsPaused((prev) => {
                      const next = !prev;
                      setAnnouncement(next ? "Slideshow paused" : "Slideshow resumed");
                      return next;
                    });
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold disabled:opacity-40 ${
                    isLightTheme
                      ? "text-[#344054] hover:bg-slate-100"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  {isPaused ? (
                    <>
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Pause</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  aria-label="Next Access Point slide"
                  disabled={!isSlideshowRotating}
                  onClick={() => handleStepSlide(1)}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-md text-xs font-medium disabled:opacity-40 ${
                    isLightTheme
                      ? "text-[#344054] hover:bg-slate-100"
                      : "text-slate-200 hover:bg-slate-800"
                  }`}
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-pressed={slideshowWanted && !hasExplicitApParam}
                  onClick={handleToggleAutoRotate}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold transition-colors ${
                    slideshowWanted && !hasExplicitApParam
                      ? "bg-[#155EEF] text-white"
                      : isLightTheme
                        ? "text-[#475467] hover:bg-slate-100"
                        : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  <Radio className="h-3 w-3" aria-hidden="true" />
                  <span>Auto: {slideshowWanted && !hasExplicitApParam ? "On" : "Off"}</span>
                </button>
                <select
                  aria-label="Slideshow interval"
                  value={String(slideIntervalSec)}
                  onChange={(e) => handleSelectSlideInterval(Number(e.target.value))}
                  className={`rounded-md bg-transparent px-1.5 py-1 text-xs font-medium ${
                    isLightTheme ? "text-[#172B4D]" : "text-slate-200"
                  }`}
                >
                  {intervalOptions.map((sec) => (
                    <option
                      key={sec}
                      value={String(sec)}
                      className={isLightTheme ? "bg-white text-[#172B4D]" : "bg-slate-900 text-slate-100"}
                    >
                      {sec}s
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-1.5 text-xs font-medium">
                <span className={mutedTextClass}>Access Point</span>
                <select
                  aria-label="Access Point filter"
                  value={isSlideshowMode ? "__slideshow__" : apId ?? ""}
                  onChange={(e) => {
                    const chosen = e.target.value;
                    setApFallbackNotice(null);
                    if (chosen === "__slideshow__") {
                      writeSlideshowPrefs({ enabled: true });
                      setIsPaused(false);
                      setSlideIndex(0);
                      setSlideRemainingSec(slideIntervalSec);
                      updateUrlParams({ ap: null, slideshow: "1" });
                    } else if (chosen === "") {
                      writeSlideshowPrefs({ enabled: false });
                      updateUrlParams({ ap: null, slideshow: "0" });
                    } else {
                      updateUrlParams({ ap: chosen, slideshow: null });
                    }
                  }}
                  className={`rounded-lg border px-2.5 py-1.5 text-[clamp(0.8rem,0.95vw,1.1rem)] font-medium ${
                    isLightTheme
                      ? "border-[#D0D5DD] bg-white text-[#172B4D]"
                      : "border-slate-700 bg-slate-900 text-slate-100"
                  }`}
                >
                  {isSlideshowMode ? (
                    <option value="__slideshow__">
                      Auto: {slideshowTargets.map((a) => a.label).join(" ↔ ")}
                    </option>
                  ) : null}
                  <option value="">All Access Points</option>
                  {accessPoints.map((ap) => (
                    <option key={ap.id} value={ap.id}>
                      {ap.label}
                    </option>
                  ))}
                </select>
              </label>

              <div
                role="group"
                aria-label="Time range"
                className={`inline-flex rounded-lg border p-0.5 ${
                  isLightTheme ? "border-[#D0D5DD] bg-white" : "border-slate-700 bg-slate-900"
                }`}
              >
                {ALLOWED_RANGES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={range === r}
                    onClick={() => updateUrlParams({ range: r })}
                    className={`rounded-md px-2.5 py-1 text-[clamp(0.75rem,0.9vw,1.05rem)] font-semibold transition-colors ${
                      range === r
                        ? "bg-[#155EEF] text-white"
                        : isLightTheme
                          ? "text-[#475467] hover:bg-slate-100"
                          : "text-slate-300 hover:bg-slate-800"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>

              <button
                type="button"
                aria-label={isLightTheme ? "Switch to dark theme" : "Switch to light theme"}
                onClick={() => updateUrlParams({ theme: isLightTheme ? "dark" : "light" })}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  isLightTheme
                    ? "border-[#D0D5DD] bg-white text-[#344054] hover:bg-slate-50"
                    : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
                }`}
              >
                {isLightTheme ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
                {isLightTheme ? "Dark" : "Light"}
              </button>

              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                  isLightTheme
                    ? "border-[#D0D5DD] bg-white text-[#172B4D] hover:bg-slate-50"
                    : "border-slate-700 bg-slate-900 text-slate-100 hover:bg-slate-800"
                }`}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-3.5 w-3.5" /> Exit
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-3.5 w-3.5" /> Fullscreen
                  </>
                )}
              </button>
            </div>
          ) : null}
        </header>

        {/* Subtle Slideshow Progress Bar */}
        {isSlideshowRotating ? (
          <div
            data-testid="slideshow-progress"
            aria-hidden="true"
            className={`h-1 w-full overflow-hidden rounded-full shrink-0 ${trackBgClass}`}
          >
            <div
              className="h-full rounded-full bg-[#155EEF] transition-[width] duration-700 motion-reduce:transition-none"
              style={{ width: `${slideProgressPct}%` }}
            />
          </div>
        ) : null}

        {/* Notice Banners (AP fallback, slideshow availability, stale data, transient error, fullscreen hint) */}
        {(apFallbackNotice || slideshowAvailabilityNotice || isStale || errorMsg || fullscreenHint) ? (
          <div className="flex flex-wrap gap-2 shrink-0">
            {apFallbackNotice ? (
              <div
                role="alert"
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-300"
              >
                {apFallbackNotice}
              </div>
            ) : null}
            {slideshowAvailabilityNotice ? (
              <div
                role="status"
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  isLightTheme
                    ? "border-amber-300 bg-amber-50 text-amber-900"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-200"
                }`}
              >
                {slideshowAvailabilityNotice}
              </div>
            ) : null}
            {isStale ? (
              <div
                role="status"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  isLightTheme
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-200"
                }`}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Data may be out of date
              </div>
            ) : null}
            {errorMsg ? (
              <div
                role="alert"
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  isLightTheme
                    ? "border-rose-300 bg-rose-50 text-rose-800"
                    : "border-rose-500/40 bg-rose-500/15 text-rose-200"
                }`}
              >
                {errorMsg}
              </div>
            ) : null}
            {fullscreenHint ? (
              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                className={`rounded-lg border px-3 py-1.5 text-xs font-medium hover:opacity-90 ${panelClass} ${mutedTextClass}`}
              >
                {fullscreenHint}
              </button>
            ) : null}
          </div>
        ) : null}

        {/* 2. Summary Strip with Prominent Current Access Point Card */}
        <section
          aria-label="Network summary metrics"
          className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 xl:grid-cols-7 shrink-0"
        >
          <div
            data-testid="current-ap-summary-card"
            className={`rounded-xl border px-3 py-2 ${
              isLightTheme
                ? "border-[#84ADFF] bg-[#EFF4FF] shadow-sm"
                : "border-sky-500/40 bg-sky-950/35"
            }`}
          >
            <div
              className={`text-[clamp(0.7rem,0.82vw,1rem)] font-semibold ${
                isLightTheme ? "text-[#175CD3]" : "text-sky-300"
              }`}
            >
              Current Access Point
            </div>
            <div
              title={currentApLabel}
              className="mt-0.5 break-words whitespace-normal text-[clamp(1rem,1.35vw,1.9rem)] font-bold tracking-tight"
            >
              {initialLoading && !summary ? "…" : currentApLabel}
            </div>
            <div className={`mt-0.5 text-[clamp(0.65rem,0.75vw,0.9rem)] ${mutedTextClass}`}>
              {isSlideshowRotating
                ? isPaused
                  ? `Paused · Slide ${boundedSlideIndex + 1} of ${slideshowTargets.length}`
                  : `Next: ${nextSlideAp?.label ?? "—"} in ${slideRemainingSec}s`
                : effectiveApId
                  ? "Manual AP selection"
                  : "Site-wide overview"}
            </div>
          </div>

          {[
            {
              label: "Total Download",
              value: formatCompactTraffic(summary?.totals.bytes_rx),
            },
            {
              label: "Total Upload",
              value: formatCompactTraffic(summary?.totals.bytes_tx),
            },
            {
              label: "Combined Traffic",
              value: formatCompactTraffic(summary?.totals.bytes_total),
            },
            {
              label: "Active Users",
              value:
                summary?.counts.active_users !== null && summary?.counts.active_users !== undefined
                  ? String(summary.counts.active_users)
                  : "Not available",
            },
            {
              label: "Apps Observed",
              value:
                summary?.counts.applications_observed !== null &&
                summary?.counts.applications_observed !== undefined
                  ? String(summary.counts.applications_observed)
                  : "Not available",
            },
            {
              label: "Connected Clients",
              value:
                summary?.counts.connected_clients !== null &&
                summary?.counts.connected_clients !== undefined
                  ? String(summary.counts.connected_clients)
                  : "Not available",
            },
          ].map((card) => (
            <div key={card.label} className={`rounded-xl border px-3 py-2 ${panelClass}`}>
              <div className={`text-[clamp(0.7rem,0.85vw,1.05rem)] font-medium ${mutedTextClass}`}>
                {card.label}
              </div>
              <div className="mt-0.5 text-[clamp(1.05rem,1.45vw,2.05rem)] font-bold tabular-nums tracking-tight">
                {initialLoading && !summary ? "…" : card.value}
              </div>
            </div>
          ))}
        </section>

        {/* 3. Side-by-Side Ranking Panels (Top 10 Applications & Top 10 Users — NO time-series chart) */}
        {initialLoading && !summary ? (
          <div className="grid flex-1 min-h-0 grid-cols-1 gap-4 lg:grid-cols-2" aria-busy="true">
            <div className={`animate-pulse rounded-xl border p-4 ${panelClass}`} />
            <div className={`animate-pulse rounded-xl border p-4 ${panelClass}`} />
          </div>
        ) : hasEmptyTraffic ? (
          <div
            className={`flex flex-1 min-h-[240px] flex-col items-center justify-center rounded-xl border p-8 text-center transition-opacity duration-300 motion-reduce:transition-none ${panelClass} ${
              isSlideTransitioning ? "opacity-80" : "opacity-100"
            }`}
          >
            <p className="text-[clamp(1.1rem,1.5vw,1.8rem)] font-semibold">
              No traffic recorded for this selection
            </p>
            <p className={`mt-1 text-sm ${mutedTextClass}`}>
              Scope: {summary?.scope.ap_label ?? "All Access Points"} · Range: {range}
            </p>
          </div>
        ) : (
          <div
            data-testid="display-rankings-grid"
            className={`grid flex-1 grid-cols-1 gap-4 transition-opacity duration-300 motion-reduce:transition-none ${
              showUsersPanel ? "lg:grid-cols-2" : "lg:grid-cols-1"
            } ${isSlideTransitioning ? "opacity-80" : "opacity-100"}`}
          >
            {/* Panel A: Application Ranking with Brand Icons & Complete Wrapped Names */}
            <section
              aria-label="Application Ranking"
              className={`flex min-w-0 flex-col rounded-xl border p-3.5 ${panelClass}`}
            >
              <div className="mb-2 flex items-baseline justify-between gap-2 shrink-0">
                <h2 className="text-[clamp(1rem,1.3vw,1.8rem)] font-bold tracking-tight">
                  Application Ranking ({appUnit})
                </h2>
                <span className={`text-[clamp(0.75rem,0.9vw,1.1rem)] ${mutedTextClass}`}>
                  Top {apps.length} by total volume
                </span>
              </div>

              <div
                data-testid="app-ranking-list"
                className="flex flex-1 flex-col justify-between gap-1.5 overflow-visible"
              >
                {apps.map((app) => {
                  const widthPct =
                    maxAppBytes > 0
                      ? Math.max(4, Math.round((app.bytes_total / maxAppBytes) * 100))
                      : 0;
                  const barColor = categoryColor(app.category);
                  return (
                    <div
                      key={`${app.rank}-${app.name}`}
                      className="flex flex-col gap-0.5"
                      aria-label={`Rank ${app.rank} ${app.name}, ${app.category}, ${formatPanelValue(app.bytes_total, appUnit)}, ${app.share_pct}%`}
                    >
                      <div className="flex items-start justify-between gap-3 text-[clamp(0.82rem,0.98vw,1.35rem)] leading-tight">
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className={`w-5 shrink-0 font-bold tabular-nums ${mutedTextClass}`}>
                            {app.rank}.
                          </span>
                          <AppBrandIcon
                            appName={app.name}
                            isLightTheme={isLightTheme}
                            sizeClass="h-6 w-6 sm:h-6 sm:w-6"
                          />
                          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span
                              title={app.name}
                              className="break-words whitespace-normal font-semibold"
                            >
                              {app.name}
                            </span>
                            <span
                              className={`hidden sm:inline-block shrink-0 rounded px-1.5 py-0.5 text-[clamp(0.65rem,0.72vw,0.92rem)] ${
                                isLightTheme
                                  ? "bg-slate-100 text-slate-600"
                                  : "bg-slate-800 text-slate-300"
                              }`}
                            >
                              {app.category}
                            </span>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-baseline gap-2 pt-0.5 font-mono text-[clamp(0.78rem,0.94vw,1.25rem)] tabular-nums">
                          <span className="font-bold">{formatPanelValue(app.bytes_total, appUnit)}</span>
                          <span className={mutedTextClass}>({app.share_pct}%)</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 pl-7">
                        <div className={`h-2 flex-1 overflow-hidden rounded-full ${trackBgClass}`}>
                          <div
                            className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                            style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                          />
                        </div>
                        <span
                          className={`hidden xl:inline-block shrink-0 font-mono text-[clamp(0.65rem,0.72vw,0.88rem)] tabular-nums ${mutedTextClass}`}
                        >
                          DL {formatPanelValue(app.bytes_rx, appUnit)} · UL{" "}
                          {formatPanelValue(app.bytes_tx, appUnit)}
                        </span>
                      </div>
                      {app.top_sites &&
                      app.top_sites.length > 0 &&
                      /^(ssl\/tls|unknown \/ unclassified|http protocol over tls ssl|quic|tls)$/i.test(
                        app.name
                      ) ? (
                        <div
                          className={`pl-7 text-[clamp(0.65rem,0.74vw,0.92rem)] leading-snug break-words ${mutedTextClass}`}
                          title={app.top_sites
                            .map((s) => `${s.site} (${formatPanelValue(s.bytes_total, appUnit)})`)
                            .join(" · ")}
                        >
                          <span className="font-medium">Sites:</span>{" "}
                          {app.top_sites
                            .slice(0, 3)
                            .map((s) => `${s.site} (${formatPanelValue(s.bytes_total, appUnit)})`)
                            .join(" · ")}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Panel B: User Ranking with Device Icons & Complete Wrapped Labels */}
            {showUsersPanel ? (
              <section
                aria-label="User Ranking Download vs Upload"
                className={`flex min-w-0 flex-col rounded-xl border p-3.5 ${panelClass}`}
              >
                <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 shrink-0">
                  <h2 className="text-[clamp(1rem,1.3vw,1.8rem)] font-bold tracking-tight">
                    User Ranking — Download vs Upload ({userUnit})
                  </h2>
                  <div className="flex items-center gap-3 text-[clamp(0.75rem,0.9vw,1.05rem)] font-medium">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: dlBarColor }}
                        aria-hidden="true"
                      />
                      Download
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="inline-block h-2.5 w-2.5 rounded-sm"
                        style={{ backgroundColor: ulBarColor }}
                        aria-hidden="true"
                      />
                      Upload
                    </span>
                  </div>
                </div>

                {!users || users.length === 0 ? (
                  <div className={`flex flex-1 items-center justify-center text-sm ${mutedTextClass}`}>
                    No user traffic recorded for this selection
                  </div>
                ) : (
                  <div
                    data-testid="user-ranking-list"
                    className="flex flex-1 flex-col justify-between gap-1.5 overflow-visible"
                  >
                    {users.map((usr) => {
                      const dlWidth =
                        maxUserMetricBytes > 0 && usr.bytes_rx > 0
                          ? Math.max(3, Math.round((usr.bytes_rx / maxUserMetricBytes) * 100))
                          : 0;
                      const ulWidth =
                        maxUserMetricBytes > 0 && usr.bytes_tx > 0
                          ? Math.max(3, Math.round((usr.bytes_tx / maxUserMetricBytes) * 100))
                          : 0;
                      return (
                        <div
                          key={`${usr.rank}-${usr.label}`}
                          className="flex flex-col gap-0.5"
                          aria-label={`Rank ${usr.rank} ${usr.label}${usr.ip ? `, IP ${usr.ip}` : ""}, Download ${formatPanelValue(usr.bytes_rx, userUnit)}, Upload ${formatPanelValue(usr.bytes_tx, userUnit)}, Total ${formatPanelValue(usr.bytes_total, userUnit)}`}
                        >
                          <div className="flex items-start justify-between gap-3 text-[clamp(0.82rem,0.98vw,1.35rem)] leading-tight">
                            <div className="flex min-w-0 flex-1 items-center gap-2">
                              <span className={`w-5 shrink-0 font-bold tabular-nums ${mutedTextClass}`}>
                                {usr.rank}.
                              </span>
                              <DeviceTypeIcon
                                deviceType={usr.device_type}
                                isLightTheme={isLightTheme}
                                sizeClass="h-6 w-6 sm:h-6 sm:w-6"
                              />
                              <div className="min-w-0 flex-1">
                                <div
                                  title={usr.label}
                                  className="break-words whitespace-normal font-semibold leading-tight"
                                >
                                  {usr.label}
                                </div>
                                {usr.ip ? (
                                  <div
                                    data-testid={`user-ip-subheading-${usr.rank}`}
                                    className={`font-mono text-[clamp(0.68rem,0.75vw,0.95rem)] leading-none mt-0.5 tabular-nums ${mutedTextClass}`}
                                  >
                                    {usr.ip}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-baseline gap-2 pt-0.5 font-mono text-[clamp(0.74rem,0.88vw,1.18rem)] tabular-nums">
                              <span>
                                DL <strong>{formatPanelValue(usr.bytes_rx, userUnit)}</strong>
                              </span>
                              <span>·</span>
                              <span>
                                UL <strong>{formatPanelValue(usr.bytes_tx, userUnit)}</strong>
                              </span>
                              <span className={`hidden sm:inline ${mutedTextClass}`}>
                                ({usr.share_pct}%)
                              </span>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-0.5 pl-7">
                            <div className={`h-1.5 w-full overflow-hidden rounded-full ${trackBgClass}`}>
                              <div
                                className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                                style={{ width: `${dlWidth}%`, backgroundColor: dlBarColor }}
                              />
                            </div>
                            <div className={`h-1.5 w-full overflow-hidden rounded-full ${trackBgClass}`}>
                              <div
                                className="h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none"
                                style={{ width: `${ulWidth}%`, backgroundColor: ulBarColor }}
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
