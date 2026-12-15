import crypto from "node:crypto";
import zlib from "node:zlib";

export const CACHE_TTL_POLICY_MS = {
  live: 5_000,
  dashboard: 15_000,
  topUsage: 30_000,
  traffic: 30_000,
  inventory: 60_000,
  reports: 300_000,
};

const GZIP_THRESHOLD_BYTES = 1024;

export function computeEtag(textOrBuf) {
  const hash = crypto.createHash("sha1").update(textOrBuf).digest("hex").slice(0, 16);
  return `"${hash}"`;
}

export class ResponseCache {
  constructor({ maxEntries = 256, now = () => Date.now() } = {}) {
    this.maxEntries = maxEntries;
    this.now = now;
    this.entries = new Map();
    this.inFlight = new Map();
    this.stats = {
      hits: 0,
      misses: 0,
      coalesced: 0,
      errors_skipped: 0,
    };
  }

  get(key) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (this.now() - entry.createdAt > entry.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set(key, { statusCode = 200, payload, ttlMs }) {
    if (statusCode < 200 || statusCode >= 300 || ttlMs <= 0) {
      this.stats.errors_skipped += 1;
      return null;
    }
    const jsonText = typeof payload === "string" ? payload : JSON.stringify(payload);
    const jsonBuf = Buffer.from(jsonText, "utf8");
    const etag = computeEtag(jsonBuf);
    const gzipBuf =
      jsonBuf.length >= GZIP_THRESHOLD_BYTES ? zlib.gzipSync(jsonBuf, { level: 6 }) : null;

    if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) this.entries.delete(oldestKey);
    }

    const entry = {
      statusCode,
      jsonBuf,
      gzipBuf,
      etag,
      ttlMs,
      createdAt: this.now(),
      byteLength: jsonBuf.length,
    };
    this.entries.set(key, entry);
    return entry;
  }

  invalidatePrefix(prefix) {
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  invalidateMatching(substring) {
    for (const key of this.entries.keys()) {
      if (key.includes(substring)) {
        this.entries.delete(key);
      }
    }
  }

  clear() {
    this.entries.clear();
  }

  /**
   * Single-flight read-through helper. Ensures concurrent identical misses execute
   * compute() only once, caches only successful 2xx responses, and returns cached status.
   */
  async getOrCompute(key, { ttlMs, compute }) {
    const cached = this.get(key);
    if (cached) {
      this.stats.hits += 1;
      return { entry: cached, cacheStatus: "HIT" };
    }

    const existingFlight = this.inFlight.get(key);
    if (existingFlight) {
      this.stats.coalesced += 1;
      const entry = await existingFlight;
      return { entry, cacheStatus: "COALESCED" };
    }

    this.stats.misses += 1;
    const promise = (async () => {
      const result = await compute();
      const statusCode = result?.statusCode ?? 200;
      const payload = result?.payload !== undefined ? result.payload : result;
      if (statusCode < 200 || statusCode >= 300) {
        this.stats.errors_skipped += 1;
        const jsonBuf = Buffer.from(
          typeof payload === "string" ? payload : JSON.stringify(payload),
          "utf8"
        );
        return {
          statusCode,
          jsonBuf,
          gzipBuf: null,
          etag: computeEtag(jsonBuf),
          ttlMs: 0,
          createdAt: this.now(),
          byteLength: jsonBuf.length,
        };
      }
      return this.set(key, { statusCode, payload, ttlMs });
    })();

    this.inFlight.set(key, promise);
    try {
      const entry = await promise;
      return { entry, cacheStatus: "MISS" };
    } finally {
      this.inFlight.delete(key);
    }
  }

  getStats() {
    const totalLookups = this.stats.hits + this.stats.misses + this.stats.coalesced;
    const hitRatePct =
      totalLookups > 0
        ? Number((((this.stats.hits + this.stats.coalesced) / totalLookups) * 100).toFixed(1))
        : 0;
    return {
      entries: this.entries.size,
      max_entries: this.maxEntries,
      in_flight: this.inFlight.size,
      hits: this.stats.hits,
      misses: this.stats.misses,
      coalesced: this.stats.coalesced,
      errors_skipped: this.stats.errors_skipped,
      hit_rate_pct: hitRatePct,
    };
  }
}
