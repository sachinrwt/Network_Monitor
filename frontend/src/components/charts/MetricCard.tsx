import React from "react";
import { Link } from "react-router-dom";
import { DataFreshnessBadge } from "@/components/status/StatusBadges";
import type { DataQualityState } from "@/types/api";

export function MetricCard({
  title,
  value,
  subtitle,
  source,
  observedAt,
  quality = "ok",
  useUtc = false,
  badge,
  actionTo,
  actionLabel,
}: {
  title: string;
  value: string;
  subtitle?: string;
  source?: string;
  observedAt?: string | null;
  quality?: DataQualityState;
  useUtc?: boolean;
  badge?: React.ReactNode;
  actionTo?: string;
  actionLabel?: string;
}) {
  const unavailable = quality === "unavailable" || quality === "not_collected" || quality === "no_data";

  return (
    <div className="flex flex-col justify-between rounded-lg border border-[#D0D5DD] bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-[#667085] dark:text-slate-400">
          {title}
        </span>
        {badge}
      </div>

      <div className="my-2">
        {unavailable ? (
          <p className="text-lg font-semibold text-[#667085] dark:text-slate-400">
            {quality === "not_collected"
              ? "Not collected"
              : quality === "unavailable"
                ? "Source unavailable"
                : "No data"}
          </p>
        ) : actionTo ? (
          <Link
            to={actionTo}
            aria-label={actionLabel ? `${actionLabel}: ${value}` : `Open ${title}: ${value}`}
            className="inline-block text-2xl font-semibold text-[#155EEF] tabular-nums hover:underline dark:text-blue-400"
          >
            {value}
          </Link>
        ) : (
          <p className="text-2xl font-semibold text-[#172B4D] tabular-nums dark:text-slate-100">
            {value}
          </p>
        )}
        {subtitle ? (
          <p className="mt-1 text-xs text-[#667085] tabular-nums dark:text-slate-400">{subtitle}</p>
        ) : null}
      </div>

      {(source || observedAt !== undefined) && (
        <div className="mt-1 pt-2 border-t border-slate-100 dark:border-slate-800">
          <DataFreshnessBadge
            source={source}
            observedAt={observedAt}
            stale={quality === "stale"}
            useUtc={useUtc}
          />
        </div>
      )}
    </div>
  );
}
