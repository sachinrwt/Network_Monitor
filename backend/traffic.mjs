import { domainToASCII } from "node:url";

/**
 * Normalize and validate a hostname/domain without path, scheme, or port.
 * Rejects URLs with paths, spaces, IPs, and invalid labels; converts IDNA Unicode hostnames to punycode ASCII.
 */
export function normalizeDomain(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim();
  if (!s || s.includes("/") || s.includes("\\") || /\s/.test(s) || s.includes("://") || s.includes(":")) {
    return null;
  }
  const hasWildcard = s.startsWith("*.");
  const coreRaw = hasWildcard ? s.slice(2) : s;
  const cleaned = coreRaw.replace(/\.+$/, "").toLowerCase();
  if (!cleaned || !cleaned.includes(".")) return null;
  const ascii = domainToASCII(cleaned);
  if (!ascii || ascii.length < 3 || ascii.length > 253) return null;
  // Reject bare IPv4 literals
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ascii)) return null;
  const labels = ascii.split(".");
  if (
    labels.some(
      (lbl) =>
        !lbl ||
        lbl.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(lbl)
    )
  ) {
    return null;
  }
  return hasWildcard ? `*.${ascii}` : ascii;
}

export function isValidDomain(raw) {
  return normalizeDomain(raw) !== null;
}

/**
 * Compute traffic delta from cumulative rx/tx byte counters while safely handling counter resets.
 * Negative deltas (current < previous) are never counted as traffic; instead counterReset is flagged.
 */
export function computeCounterDelta(previous, current) {
  const prevRx = previous?.rx_bytes ?? null;
  const prevTx = previous?.tx_bytes ?? null;
  const currRx = current?.rx_bytes ?? null;
  const currTx = current?.tx_bytes ?? null;

  if (currRx === null && currTx === null) {
    return { rxDelta: null, txDelta: null, counterReset: false };
  }

  if (previous === null || previous === undefined) {
    // First observation: no prior baseline to subtract, so delta is null (not fabricated).
    return { rxDelta: null, txDelta: null, counterReset: false };
  }

  let rxDelta = null;
  let txDelta = null;
  let counterReset = false;

  if (currRx !== null && prevRx !== null) {
    if (currRx < prevRx) {
      counterReset = true;
      rxDelta = null;
    } else {
      rxDelta = currRx - prevRx;
    }
  }

  if (currTx !== null && prevTx !== null) {
    if (currTx < prevTx) {
      counterReset = true;
      txDelta = null;
    } else {
      txDelta = currTx - prevTx;
    }
  }

  return { rxDelta, txDelta, counterReset };
}

/**
 * UniFi Integration /v1/dpi/applications encodes IDs as (category_id << 16) | app_id,
 * whereas v2 traffic-flows splits them into application.cat and application.app.
 */
export function resolveDpiAppName(appNames, catId, appId) {
  if (appId === null || appId === undefined) return null;
  const appNum = Number(appId);
  if (!(appNames instanceof Map)) return `App #${appNum}`;

  if (catId !== null && catId !== undefined) {
    const catNum = Number(catId);
    const combinedId = (catNum << 16) | appNum;
    if (appNames.has(combinedId)) return appNames.get(combinedId);
    if (catNum === 0 && appNames.has(appNum)) return appNames.get(appNum);
    let hasCombinedKeys = false;
    for (const k of appNames.keys()) {
      if (k > 65535) {
        hasCombinedKeys = true;
        break;
      }
    }
    if (!hasCombinedKeys && appNames.has(appNum)) return appNames.get(appNum);
    return `App #${appNum}`;
  }

  return appNames.get(appNum) ?? `App #${appNum}`;
}

export function matchCustomAppRule(dstDomain, customAppRules = []) {
  if (!dstDomain || !Array.isArray(customAppRules) || customAppRules.length === 0) {
    return null;
  }
  const dom = normalizeDomain(dstDomain)?.replace(/^\*\./, "") ?? null;
  if (!dom) return null;

  // Deterministic precedence: exact match > longest specific subdomain > shorter wildcard/suffix
  let bestRule = null;
  let bestScore = -1;

  for (const r of customAppRules) {
    if (r.enabled === 0 || r.enabled === false) continue;
    const rawPat = String(r.domain_pattern || "").trim().toLowerCase().replace(/\.$/, "");
    if (!rawPat) continue;
    const isWildcard = rawPat.startsWith("*.");
    const pat = isWildcard ? rawPat.slice(2) : rawPat;
    if (!pat) continue;

    if (dom === pat && !isWildcard) {
      const score = 10_000 + pat.length;
      if (score > bestScore) {
        bestScore = score;
        bestRule = r;
      }
    } else if (dom === pat || dom.endsWith(`.${pat}`)) {
      const score = (isWildcard ? 1_000 : 5_000) + pat.length;
      if (score > bestScore) {
        bestScore = score;
        bestRule = r;
      }
    }
  }
  return bestRule;
}

export function detectCustomAppRuleConflicts(candidatePattern, existingRules = []) {
  const normCandidate = normalizeDomain(candidatePattern);
  if (!normCandidate) {
    return { valid: false, normalized: null, conflict: "invalid_domain", conflictingRule: null };
  }
  const candCore = normCandidate.replace(/^\*\./, "");
  for (const r of existingRules) {
    const rawExisting = String(r.domain_pattern || "").trim().toLowerCase().replace(/\.$/, "");
    const existingCore = rawExisting.replace(/^\*\./, "");
    if (rawExisting === normCandidate || existingCore === candCore && rawExisting === normCandidate) {
      return { valid: true, normalized: normCandidate, conflict: "duplicate", conflictingRule: r };
    }
  }
  for (const r of existingRules) {
    const rawExisting = String(r.domain_pattern || "").trim().toLowerCase().replace(/\.$/, "");
    const existingCore = rawExisting.replace(/^\*\./, "");
    if (candCore === existingCore) {
      return { valid: true, normalized: normCandidate, conflict: "duplicate", conflictingRule: r };
    }
    if (candCore.endsWith(`.${existingCore}`)) {
      return { valid: true, normalized: normCandidate, conflict: "covered_by_broader_rule", conflictingRule: r };
    }
    if (existingCore.endsWith(`.${candCore}`)) {
      return { valid: true, normalized: normCandidate, conflict: "overlaps_more_specific_rule", conflictingRule: r };
    }
  }
  return { valid: true, normalized: normCandidate, conflict: null, conflictingRule: null };
}

export const PHASE4_API_CAPABILITIES = [
  {
    capability: "Controller / Application Info",
    endpoint: "/integration/v1/info",
    supported: true,
    note: "Returns installed Network application version",
  },
  {
    capability: "WAN Interfaces Inventory",
    endpoint: "/integration/v1/sites/{siteId}/wans",
    supported: true,
    note: "Lists configured WAN links (e.g. ISP circuits)",
  },
  {
    capability: "Gateway & AP Uplink Traffic Rates",
    endpoint: "/integration/v1/sites/{siteId}/devices/{deviceId}/statistics/latest",
    supported: true,
    note: "Provides uplink.rxRateBps and uplink.txRateBps (bits/s, converted ÷8 to B/s)",
  },
  {
    capability: "DPI Application & Category Definitions",
    endpoint: "/integration/v1/dpi/applications & /dpi/categories",
    supported: true,
    note: "Provides ID-to-name reference catalog (no traffic volume counters)",
  },
  {
    capability: "Per-Client RX/TX Byte Counters & Rates",
    endpoint: "/integration/v1/sites/{siteId}/clients (and /clients/{id}/statistics/latest)",
    supported: false,
    note: "Not available through current Official Integration API (404 / fields omitted)",
  },
  {
    capability: "Site & Per-Client DPI Traffic Counters",
    endpoint: "stat/sitedpi, stat/stadpi (internal controller API)",
    supported: false,
    note: "Requires local controller credentials; excluded under API-key-only constraint",
  },
  {
    capability: "Traffic-Flow Latest Statistics & Client History",
    endpoint: "traffic-flow-latest-statistics, stat/report/*.user",
    supported: false,
    note: "Not exposed in Official Integration API v1",
  },
];
