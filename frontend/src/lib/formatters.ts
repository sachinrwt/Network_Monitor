export function formatBitsPerSec(bytesPerSec: number | null | undefined): string {
  if (bytesPerSec === null || bytesPerSec === undefined || Number.isNaN(bytesPerSec)) {
    return "Not collected";
  }
  const bits = bytesPerSec * 8;
  if (bits < 1_000) return `${bits.toFixed(0)} bps`;
  if (bits < 1_000_000) return `${(bits / 1_000).toFixed(1)} Kbps`;
  if (bits < 1_000_000_000) return `${(bits / 1_000_000).toFixed(2)} Mbps`;
  return `${(bits / 1_000_000_000).toFixed(2)} Gbps`;
}

export const DECIMAL_BYTES_PER_MB = 1_000_000;

export const REPORT_BYTE_KEYS = new Set(["rx_bytes", "tx_bytes", "total_bytes"]);

export function isReportByteKey(key: string): boolean {
  return REPORT_BYTE_KEYS.has(key);
}

export function bytesToMb(bytes: number | null | undefined): number | null {
  if (bytes === null || bytes === undefined || typeof bytes !== "number" || !Number.isFinite(bytes)) {
    return null;
  }
  return bytes / DECIMAL_BYTES_PER_MB;
}

export function formatBytesToMb(
  bytes: number | null | undefined,
  decimals = 2,
  includeUnit = true
): string {
  const mb = bytesToMb(bytes);
  if (mb === null) return "Not collected";
  const formatted = mb.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return includeUnit ? `${formatted} MB` : formatted;
}

export function formatReportColumnLabel(col: { key: string; label: string }): string {
  if (!isReportByteKey(col.key)) return col.label;
  if (/\bMB\b/i.test(col.label)) return col.label;
  return col.label.replace(/\s*Bytes$/i, " (MB)").includes("(MB)")
    ? col.label.replace(/\s*Bytes$/i, " (MB)")
    : `${col.label} (MB)`;
}

export function sumRawReportBytes(
  rows: Array<Record<string, unknown>>,
  key: string
): number | null {
  let sum = 0;
  let seen = false;
  for (const row of rows) {
    const val = row?.[key];
    if (typeof val === "number" && Number.isFinite(val)) {
      sum += val;
      seen = true;
    }
  }
  return seen ? sum : null;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) {
    return "Not collected";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value >= 100 || unitIdx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIdx]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "Not collected";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function formatTimestamp(iso: string | null | undefined, useUtc = false): string {
  if (!iso) return "Unavailable";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  if (useUtc) {
    return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
  }
  return date.toLocaleString(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatRelativeAge(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return "Just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}
