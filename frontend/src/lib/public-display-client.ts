import type {
  PublicDisplayAccessPointsResponse,
  PublicDisplayConfigResponse,
  PublicDisplayRange,
  PublicDisplaySummaryResponse,
} from "@/types/display";
import {
  getMockPublicAccessPoints,
  getMockPublicDisplayConfig,
  getMockPublicDisplaySummary,
} from "./mock-data";

const USE_MOCKS = (import.meta.env.VITE_USE_MOCKS ?? "true") !== "false";

export class PublicDisplayApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "PublicDisplayApiError";
    this.status = status;
  }
}

async function fetchPublicJson<T>(
  path: string,
  { signal }: { signal?: AbortSignal } = {}
): Promise<T> {
  const res = await fetch(path, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    let msg = res.status === 404 ? "Display unavailable" : "Display request failed";
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      // ignore non-JSON body
    }
    throw new PublicDisplayApiError(res.status, msg);
  }
  return (await res.json()) as T;
}

function buildPublicQuery(params: Record<string, string | null | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v && v.trim()) {
      qs.set(k, v.trim());
    }
  }
  const str = qs.toString();
  return str ? `?${str}` : "";
}

export const publicDisplayClient = {
  async getConfig(
    { deviceId, accessKey, signal }: { deviceId?: string | null; accessKey?: string | null; signal?: AbortSignal } = {}
  ): Promise<PublicDisplayConfigResponse> {
    if (USE_MOCKS) {
      return getMockPublicDisplayConfig({ deviceId, accessKey });
    }
    const q = buildPublicQuery({ device: deviceId, key: accessKey });
    return fetchPublicJson<PublicDisplayConfigResponse>(`/api/public/display/config${q}`, { signal });
  },

  async getAccessPoints(
    { deviceId, accessKey, signal }: { deviceId?: string | null; accessKey?: string | null; signal?: AbortSignal } = {}
  ): Promise<PublicDisplayAccessPointsResponse> {
    if (USE_MOCKS) {
      return getMockPublicAccessPoints({ deviceId, accessKey });
    }
    const q = buildPublicQuery({ device: deviceId, key: accessKey });
    return fetchPublicJson<PublicDisplayAccessPointsResponse>(
      `/api/public/display/access-points${q}`,
      { signal }
    );
  },

  async getSummary({
    deviceId,
    apId,
    range,
    accessKey,
    signal,
  }: {
    deviceId?: string | null;
    apId?: string | null;
    range: PublicDisplayRange;
    accessKey?: string | null;
    signal?: AbortSignal;
  }): Promise<PublicDisplaySummaryResponse> {
    if (USE_MOCKS) {
      return getMockPublicDisplaySummary({ deviceId, apId, range, accessKey });
    }
    const q = buildPublicQuery({
      device: deviceId,
      ap: apId,
      range,
      key: accessKey,
    });
    return fetchPublicJson<PublicDisplaySummaryResponse>(`/api/public/display/summary${q}`, {
      signal,
    });
  },
};
