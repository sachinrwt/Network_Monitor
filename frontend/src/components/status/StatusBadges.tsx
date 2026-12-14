import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  MinusCircle,
  WifiOff,
} from "lucide-react";
import { formatRelativeAge, formatTimestamp } from "@/lib/formatters";
import type { DataQualityState } from "@/types/api";

export function StatusBadge({
  status,
  label,
}: {
  status: "healthy" | "online" | "up" | "degraded" | "stale" | "offline" | "unhealthy" | "not_configured" | "agent_missing";
  label?: string;
}) {
  const styles: Record<string, string> = {
    healthy: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
    online: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
    up: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800",
    degraded: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800",
    stale: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800",
    offline: "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800",
    unhealthy: "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800",
    not_configured: "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
    agent_missing: "bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  };

  const defaultLabels: Record<string, string> = {
    healthy: "Healthy",
    online: "Online",
    up: "Up",
    degraded: "Degraded",
    stale: "Stale",
    offline: "Offline",
    unhealthy: "Unhealthy",
    not_configured: "Not configured",
    agent_missing: "Agent missing",
  };

  const Icon =
    status === "healthy" || status === "online" || status === "up"
      ? CheckCircle2
      : status === "degraded" || status === "stale"
        ? AlertTriangle
        : status === "offline" || status === "unhealthy"
          ? WifiOff
          : MinusCircle;

  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      {label ?? defaultLabels[status]}
    </span>
  );
}

export function SeverityBadge({
  severity,
}: {
  severity: "critical" | "high" | "medium" | "low";
}) {
  const classes: Record<string, string> = {
    critical: "bg-red-600 text-white",
    high: "bg-red-100 text-red-800 border border-red-200 dark:bg-red-950 dark:text-red-300",
    medium: "bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-950 dark:text-amber-300",
    low: "bg-blue-100 text-blue-800 border border-blue-200 dark:bg-blue-950 dark:text-blue-300",
  };
  return (
    <span className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-semibold uppercase ${classes[severity]}`}>
      {severity}
    </span>
  );
}

export function DataFreshnessBadge({
  observedAt,
  source,
  stale,
  useUtc = false,
}: {
  observedAt: string | null | undefined;
  source?: string;
  stale?: boolean;
  useUtc?: boolean;
}) {
  return (
    <span
      title={observedAt ? formatTimestamp(observedAt, useUtc) : "No observation timestamp"}
      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs tabular-nums ${
        stale
          ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
          : "border-[#D0D5DD] bg-white text-[#667085] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
      }`}
    >
      <Clock className="h-3 w-3" />
      <span>{source ? `${source} · ` : ""}{observedAt ? formatRelativeAge(observedAt) : "No data"}</span>
    </span>
  );
}

export function DataQualityBanner({
  state,
  detail,
}: {
  state: DataQualityState;
  detail?: string;
}) {
  if (state === "ok") return null;

  const meta: Record<Exclude<DataQualityState, "ok">, { title: string; tone: string }> = {
    no_data: {
      title: "No data recorded for this time range",
      tone: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
    },
    unavailable: {
      title: "Source unavailable",
      tone: "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300",
    },
    stale: {
      title: "Stale data (exceeds freshness threshold)",
      tone: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
    },
    partial: {
      title: "Partial coverage: some network paths or sensors are not reporting",
      tone: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
    },
    not_collected: {
      title: "Not collected for this site",
      tone: "border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300",
    },
    permission_denied: {
      title: "Permission denied",
      tone: "border-red-200 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300",
    },
  };

  const info = meta[state];
  return (
    <div className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${info.tone}`}>
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <div>
        <span className="font-semibold">{info.title}</span>
        {detail ? <span className="ml-1.5 opacity-90">— {detail}</span> : null}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-[#D0D5DD] bg-white px-6 py-10 text-center dark:border-slate-700 dark:bg-slate-900">
      <MinusCircle className="mb-2 h-6 w-6 text-[#667085]" />
      <p className="text-sm font-semibold text-[#172B4D] dark:text-slate-100">{title}</p>
      <p className="mt-1 max-w-md text-xs text-[#667085] dark:text-slate-400">{description}</p>
    </div>
  );
}

export function ErrorState({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
      <div className="flex items-center gap-2">
        <WifiOff className="h-4 w-4 shrink-0" />
        <span>{message}</span>
      </div>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="rounded border border-red-300 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-700 dark:bg-slate-900 dark:text-red-200"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

export function PermissionDeniedState({ requiredPermission }: { requiredPermission: string }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-red-200 bg-white px-6 py-14 text-center dark:border-red-900/60 dark:bg-slate-900">
      <Lock className="mb-3 h-8 w-8 text-[#F04438]" />
      <h2 className="text-base font-semibold text-[#172B4D] dark:text-slate-100">
        Permission denied
      </h2>
      <p className="mt-1 max-w-md text-sm text-[#667085] dark:text-slate-400">
        Your active role does not hold <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800">{requiredPermission}</code>.
        Switch roles in the top bar (demo) or request access from an Administrator.
      </p>
    </div>
  );
}
