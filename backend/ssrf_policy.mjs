import dns from "node:dns/promises";
import net from "node:net";
import { URL } from "node:url";

export const DEFAULT_ALLOWED_PRIVATE_CIDRS = "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16";

export class SsrfBlockedError extends Error {
  constructor(message, category = "ssrf_blocked") {
    super(message);
    this.name = "SsrfBlockedError";
    this.statusCode = 400;
    this.category = category;
  }
}

function ipv4ToInt(ip) {
  const parts = ip.split(".").map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function normalizeIpAddress(rawIp) {
  const s = String(rawIp || "").trim().toLowerCase();
  if (!s) return "";
  if (s.startsWith("::ffff:")) {
    const v4 = s.slice("::ffff:".length);
    if (net.isIPv4(v4)) return v4;
  }
  return s;
}

export function ipInCidrV4(ip, cidr) {
  const cleanIp = normalizeIpAddress(ip);
  const [netStr, prefixStr] = String(cidr).trim().split("/");
  const ipInt = ipv4ToInt(cleanIp);
  const netInt = ipv4ToInt(netStr);
  const prefix = prefixStr === undefined ? 32 : Number(prefixStr);
  if (ipInt === null || netInt === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) {
    return false;
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

export function ipMatchesAllowlist(rawIp, allowlist = []) {
  const cleanIp = normalizeIpAddress(rawIp);
  if (!cleanIp || !Array.isArray(allowlist) || allowlist.length === 0) return false;
  for (const entry of allowlist) {
    const cleanEntry = normalizeIpAddress(entry);
    if (!cleanEntry) continue;
    if (cleanEntry.includes("/")) {
      if (net.isIPv4(cleanIp) && ipInCidrV4(cleanIp, cleanEntry)) return true;
      if (cleanIp === "::1" && cleanEntry === "::1/128") return true;
    } else if (cleanIp === cleanEntry) {
      return true;
    }
  }
  return false;
}

function isLoopbackIp(ip) {
  if (ip === "::1" || ip === "::ffff:127.0.0.1") return true;
  if (net.isIPv4(ip)) return ipInCidrV4(ip, "127.0.0.0/8");
  return false;
}

function isLinkLocalOrMetadataIp(ip) {
  const lower = String(ip || "").toLowerCase();
  if (lower.startsWith("fe80:") || lower === "fd00:ec2::254" || lower === "::" || lower === "0.0.0.0") {
    return true;
  }
  if (lower.startsWith("::ffff:")) {
    const v4 = lower.slice("::ffff:".length);
    if (net.isIPv4(v4)) return isLinkLocalOrMetadataIp(v4);
  }
  if (net.isIPv4(lower)) {
    return (
      ipInCidrV4(lower, "169.254.0.0/16") ||
      ipInCidrV4(lower, "0.0.0.0/8") ||
      ipInCidrV4(lower, "224.0.0.0/4") ||
      ipInCidrV4(lower, "240.0.0.0/4")
    );
  }
  return lower.startsWith("ff");
}

function isPrivateRfc1918(ip) {
  const lower = String(ip || "").toLowerCase();
  const cleanV4 = lower.startsWith("::ffff:") ? lower.slice("::ffff:".length) : lower;
  if (net.isIPv4(cleanV4)) {
    return (
      ipInCidrV4(cleanV4, "10.0.0.0/8") ||
      ipInCidrV4(cleanV4, "172.16.0.0/12") ||
      ipInCidrV4(cleanV4, "192.168.0.0/16") ||
      ipInCidrV4(cleanV4, "100.64.0.0/10")
    );
  }
  return lower.startsWith("fc") || lower.startsWith("fd");
}

export function parseAllowedCidrs(raw = process.env.UNIFI_ALLOWED_CIDRS ?? DEFAULT_ALLOWED_PRIVATE_CIDRS) {
  const s = String(raw || "").trim();
  if (!s || s.toLowerCase() === "none") return [];
  return s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
}

export function validateControllerIp(ip, { allowedCidrs = parseAllowedCidrs(), allowLoopback = false } = {}) {
  if (!ip) {
    throw new SsrfBlockedError("Empty IP resolution for controller URL");
  }
  if (isLinkLocalOrMetadataIp(ip)) {
    throw new SsrfBlockedError(`Blocked link-local, multicast, or metadata destination (${ip})`);
  }
  if (isLoopbackIp(ip) && !allowLoopback) {
    throw new SsrfBlockedError(`Blocked loopback destination (${ip})`);
  }
  if (isPrivateRfc1918(ip) && !isLoopbackIp(ip)) {
    const cleanV4 = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;
    const allowed = net.isIPv4(cleanV4) && allowedCidrs.some((cidr) => ipInCidrV4(cleanV4, cidr));
    if (!allowed) {
      throw new SsrfBlockedError(
        `Private network address ${ip} is not in UNIFI_ALLOWED_CIDRS allow-list`
      );
    }
  }
}

export async function assertSafeControllerUrl(
  rawUrl,
  {
    allowInsecureHttp = String(process.env.ALLOW_INSECURE_CONTROLLER_HTTP || "").toLowerCase() === "true",
    allowLoopback = String(process.env.UNIFI_ALLOW_LOOPBACK_TEST || "").toLowerCase() === "true",
    allowedCidrs = parseAllowedCidrs(),
    lookup = (hostname) => dns.lookup(hostname, { all: true }),
  } = {}
) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new SsrfBlockedError("Invalid controller URL syntax", "invalid_url");
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError("URL must not embed credentials", "invalid_url");
  }

  if (parsed.protocol !== "https:" && !(allowInsecureHttp && parsed.protocol === "http:")) {
    throw new SsrfBlockedError(
      `Unsupported protocol '${parsed.protocol}'. HTTPS is required unless ALLOW_INSECURE_CONTROLLER_HTTP=true`,
      "ssrf_blocked"
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "metadata.google.internal" ||
    host === "metadata.goog" ||
    host.endsWith(".internal")
  ) {
    throw new SsrfBlockedError(`Blocked metadata hostname '${host}'`);
  }

  if (host === "localhost" || host.endsWith(".localhost")) {
    if (!allowLoopback) {
      throw new SsrfBlockedError(`Blocked loopback hostname '${host}'`);
    }
    return parsed.toString().replace(/\/+$/, "");
  }

  if (net.isIP(host)) {
    validateControllerIp(host, { allowedCidrs, allowLoopback });
    return parsed.toString().replace(/\/+$/, "");
  }

  let resolved;
  try {
    resolved = await lookup(host);
  } catch (err) {
    const dnsErr = new Error(`DNS resolution failed for '${host}': ${err.message}`);
    dnsErr.statusCode = 400;
    dnsErr.category = "dns_failed";
    throw dnsErr;
  }

  const records = Array.isArray(resolved) ? resolved : [resolved];
  if (records.length === 0) {
    const dnsErr = new Error(`DNS returned no addresses for '${host}'`);
    dnsErr.statusCode = 400;
    dnsErr.category = "dns_failed";
    throw dnsErr;
  }

  for (const rec of records) {
    validateControllerIp(rec.address, { allowedCidrs, allowLoopback });
  }

  return parsed.toString().replace(/\/+$/, "");
}

export class ConnectionTestRateLimiter {
  constructor({ maxAttempts = 10, windowMs = 60_000, now = () => Date.now() } = {}) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
    this.now = now;
    this.buckets = new Map();
  }

  check(key) {
    const t = this.now();
    const list = (this.buckets.get(key) || []).filter((ts) => t - ts < this.windowMs);
    if (list.length >= this.maxAttempts) {
      const err = new Error("Connection test rate limit exceeded; try again shortly");
      err.statusCode = 429;
      err.category = "rate_limited";
      throw err;
    }
    list.push(t);
    this.buckets.set(key, list);
  }
}
