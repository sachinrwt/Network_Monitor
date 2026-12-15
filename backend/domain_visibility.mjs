import crypto from "node:crypto";
import { matchCustomAppRule, normalizeDomain } from "./traffic.mjs";

export const UNKNOWN_REASONS = Object.freeze({
  UNKNOWN_APPLICATION_DOMAIN_KNOWN: "UNKNOWN_APPLICATION_DOMAIN_KNOWN",
  UNKNOWN_DOMAIN_FLOW_ONLY: "UNKNOWN_DOMAIN_FLOW_ONLY",
  UNKNOWN_DPI_SIGNATURE: "UNKNOWN_DPI_SIGNATURE",
  ENCRYPTED_OR_UNOBSERVED: "ENCRYPTED_OR_UNOBSERVED",
  AMBIGUOUS_DOMAIN_MATCH: "AMBIGUOUS_DOMAIN_MATCH",
  INSUFFICIENT_CLIENT_ATTRIBUTION: "INSUFFICIENT_CLIENT_ATTRIBUTION",
});

export const EVIDENCE_TYPES = Object.freeze({
  HTTP_HOST_OBSERVED: "HTTP_HOST_OBSERVED",
  TLS_SNI_OBSERVED: "TLS_SNI_OBSERVED",
  FLOW_CONFIRMED: "FLOW_CONFIRMED",
  DNS_OBSERVED: "DNS_OBSERVED",
  AMBIGUOUS: "AMBIGUOUS",
  ENCRYPTED_OR_UNOBSERVED: "ENCRYPTED_OR_UNOBSERVED",
  IP_ONLY: "IP_ONLY",
});

export const EVIDENCE_PRECEDENCE = Object.freeze({
  HTTP_HOST_OBSERVED: 6,
  TLS_SNI_OBSERVED: 5,
  FLOW_CONFIRMED: 4,
  DNS_OBSERVED: 3,
  AMBIGUOUS: 2,
  ENCRYPTED_OR_UNOBSERVED: 1,
  IP_ONLY: 0,
});

export const CONFIDENCE_LEVELS = Object.freeze({
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW",
  UNKNOWN: "UNKNOWN",
});

export const CORRELATION_WINDOW_DEFAULTS = Object.freeze({
  minTtlSec: 60,
  maxTtlSec: 1800,
  clockSkewSec: 30,
  ipHistoryGraceSec: 3600,
});

const ENCRYPTED_GENERIC_APPS = new Set([
  "ssl/tls",
  "quic",
  "https",
  "dns over https",
  "dot",
  "vpn",
  "wireguard",
  "openvpn",
]);

export function deterministicObservationId(parts) {
  return crypto
    .createHash("sha1")
    .update(parts.map((p) => (p === null || p === undefined ? "" : String(p))).join("|"))
    .digest("hex");
}

export function isEncryptedGenericApp(appName) {
  if (!appName) return false;
  return ENCRYPTED_GENERIC_APPS.has(String(appName).trim().toLowerCase());
}

export function isUnresolvedDpiSignature(appId, appName) {
  if (appId === null || appId === undefined) return false;
  if (!appName) return true;
  return /^App #\d+$/i.test(String(appName).trim());
}

export function isFlowClassifiedUnknown(flow) {
  if (flow.app_id === null || flow.app_id === undefined) return true;
  if (isUnresolvedDpiSignature(flow.app_id, flow.app_name)) return true;
  if (isEncryptedGenericApp(flow.app_name)) return true;
  return false;
}

export function resolveClientByIpAtTime(db, { ip, siteId = "default", controllerId = "ctrl-primary", observedAtIso }) {
  if (!ip) return { clientId: null, mac: null, ambiguous: false, candidates: [] };
  const ts = observedAtIso || new Date().toISOString();
  const minBound = new Date(Date.parse(ts) - CORRELATION_WINDOW_DEFAULTS.ipHistoryGraceSec * 1000).toISOString();
  const siteFilter = siteId && siteId !== "all" ? " AND site_id = ?" : "";
  const params = siteFilter ? [controllerId, ip, ts, minBound, siteId] : [controllerId, ip, ts, minBound];

  const rows = db
    .prepare(
      `SELECT DISTINCT client_id, mac
       FROM client_ip_history
       WHERE controller_id = ?
         AND ip_address = ?
         AND first_seen_utc <= ?
         AND last_seen_utc >= ?${siteFilter}`
    )
    .all(...params);

  const uniqueClients = [...new Map(rows.map((r) => [r.client_id, r])).values()];
  if (uniqueClients.length === 1) {
    return {
      clientId: uniqueClients[0].client_id,
      mac: uniqueClients[0].mac,
      ambiguous: false,
      candidates: uniqueClients,
    };
  }
  if (uniqueClients.length > 1) {
    return {
      clientId: null,
      mac: null,
      ambiguous: true,
      candidates: uniqueClients,
    };
  }
  return { clientId: null, mac: null, ambiguous: false, candidates: [] };
}

export function upsertClientIpHistoryBatch(db, entries = [], { controllerId = "ctrl-primary" } = {}) {
  if (!Array.isArray(entries) || entries.length === 0) return { upserted: 0 };
  const selectLatest = db.prepare(`
    SELECT id, last_seen_utc, first_seen_utc
    FROM client_ip_history
    WHERE controller_id = ? AND ip_address = ? AND client_id = ? AND site_id = ?
    ORDER BY last_seen_utc DESC
    LIMIT 1
  `);
  const insertStmt = db.prepare(`
    INSERT INTO client_ip_history
      (controller_id, client_id, mac, ip_address, site_id, vlan_id, network_name, source, first_seen_utc, last_seen_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(controller_id, ip_address, client_id, site_id, first_seen_utc) DO UPDATE SET
      last_seen_utc = MAX(client_ip_history.last_seen_utc, excluded.last_seen_utc),
      mac = COALESCE(excluded.mac, client_ip_history.mac),
      vlan_id = COALESCE(excluded.vlan_id, client_ip_history.vlan_id),
      network_name = COALESCE(excluded.network_name, client_ip_history.network_name)
  `);
  const updateLastStmt = db.prepare(`
    UPDATE client_ip_history
    SET last_seen_utc = MAX(last_seen_utc, ?),
        mac = COALESCE(?, mac),
        vlan_id = COALESCE(?, vlan_id),
        network_name = COALESCE(?, network_name)
    WHERE id = ?
  `);

  let upserted = 0;
  for (const e of entries) {
    if (!e?.client_id || !e?.ip_address || !e?.observed_at_utc) continue;
    const ctrlId = e.controller_id || controllerId;
    const siteId = e.site_id || "default";
    const ts = e.observed_at_utc;
    const latest = selectLatest.get(ctrlId, e.ip_address, e.client_id, siteId);
    if (latest) {
      const gapMs = Math.abs(Date.parse(ts) - Date.parse(latest.last_seen_utc));
      if (Number.isFinite(gapMs) && gapMs <= 24 * 3600_000) {
        updateLastStmt.run(ts, e.mac ?? null, e.vlan_id ?? null, e.network_name ?? null, latest.id);
        upserted += 1;
        continue;
      }
    }
    insertStmt.run(
      ctrlId,
      e.client_id,
      e.mac ?? null,
      e.ip_address,
      siteId,
      e.vlan_id ?? null,
      e.network_name ?? null,
      e.source || "unifi_flow",
      ts,
      ts
    );
    upserted += 1;
  }
  return { upserted };
}

/**
 * Determine strongest evidence + unknown reason for a single flow given context.
 * Strictly avoids guessing domains from destination IP alone when ambiguous.
 */
export function classifyFlowWithEvidence(
  flow,
  {
    httpHostObs = null,
    tlsSniObs = null,
    dnsMatches = [],
    sharedIpDomains = null,
    resolvedClient = null,
  } = {}
) {
  const clientId = flow.client_mac
    ? String(flow.client_mac).toLowerCase()
    : resolvedClient && !resolvedClient.ambiguous
      ? resolvedClient.clientId
      : null;
  const clientMac = flow.client_mac
    ? String(flow.client_mac).toLowerCase()
    : resolvedClient && !resolvedClient.ambiguous
      ? resolvedClient.mac
      : null;

  const flowDomain = normalizeDomain(flow.dst_domain);
  let normalizedDomain = null;
  let evidenceType = EVIDENCE_TYPES.IP_ONLY;
  let evidenceSource = "unifi_flow";
  let confidence = CONFIDENCE_LEVELS.UNKNOWN;
  let isAmbiguous = false;
  let ambiguityDomains = [];

  if (httpHostObs?.normalized_domain) {
    normalizedDomain = httpHostObs.normalized_domain;
    evidenceType = EVIDENCE_TYPES.HTTP_HOST_OBSERVED;
    evidenceSource = httpHostObs.evidence_source || "pcap_http_host";
    confidence = clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW;
  } else if (tlsSniObs?.normalized_domain) {
    normalizedDomain = tlsSniObs.normalized_domain;
    evidenceType = EVIDENCE_TYPES.TLS_SNI_OBSERVED;
    evidenceSource = tlsSniObs.evidence_source || "pcap_tls_sni";
    confidence = clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW;
  } else if (flowDomain) {
    normalizedDomain = flowDomain;
    evidenceType = EVIDENCE_TYPES.FLOW_CONFIRMED;
    evidenceSource =
      String(flow.app_name || "").toUpperCase() === "DNS" ? "unifi_dns_flow" : "unifi_flow_domain";
    if (!clientId) {
      confidence = CONFIDENCE_LEVELS.LOW;
    } else if (sharedIpDomains && sharedIpDomains.size > 1) {
      // Gateway DPI gave a domain hint, though destination IP is shared across multiple hostnames
      confidence = CONFIDENCE_LEVELS.MEDIUM;
    } else {
      confidence = CONFIDENCE_LEVELS.HIGH;
    }
  } else if (dnsMatches.length === 1) {
    normalizedDomain = dnsMatches[0].normalized_domain;
    evidenceType = EVIDENCE_TYPES.FLOW_CONFIRMED;
    evidenceSource = dnsMatches[0].evidence_source || "dns_resolver_adapter";
    confidence = clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW;
  } else if (dnsMatches.length > 1) {
    ambiguityDomains = [...new Set(dnsMatches.map((d) => d.normalized_domain))];
    if (ambiguityDomains.length === 1) {
      normalizedDomain = ambiguityDomains[0];
      evidenceType = EVIDENCE_TYPES.FLOW_CONFIRMED;
      evidenceSource = dnsMatches[0].evidence_source || "dns_resolver_adapter";
      confidence = clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW;
      ambiguityDomains = [];
    } else {
      isAmbiguous = true;
      evidenceType = EVIDENCE_TYPES.AMBIGUOUS;
      evidenceSource = "dns_correlation_multi_match";
      confidence = CONFIDENCE_LEVELS.LOW;
    }
  } else if (isEncryptedGenericApp(flow.app_name)) {
    evidenceType = EVIDENCE_TYPES.ENCRYPTED_OR_UNOBSERVED;
    evidenceSource = "unifi_flow";
    confidence = CONFIDENCE_LEVELS.UNKNOWN;
  }

  let reasonCode = null;
  if (!clientId) {
    reasonCode = UNKNOWN_REASONS.INSUFFICIENT_CLIENT_ATTRIBUTION;
  } else if (isAmbiguous) {
    reasonCode = UNKNOWN_REASONS.AMBIGUOUS_DOMAIN_MATCH;
  } else if (isUnresolvedDpiSignature(flow.app_id, flow.app_name)) {
    reasonCode = UNKNOWN_REASONS.UNKNOWN_DPI_SIGNATURE;
  } else if (normalizedDomain && (flow.app_id === null || flow.app_id === undefined || isEncryptedGenericApp(flow.app_name))) {
    reasonCode = UNKNOWN_REASONS.UNKNOWN_APPLICATION_DOMAIN_KNOWN;
  } else if (isEncryptedGenericApp(flow.app_name) && !normalizedDomain) {
    reasonCode = UNKNOWN_REASONS.ENCRYPTED_OR_UNOBSERVED;
  } else if ((flow.app_id === null || flow.app_id === undefined) && !normalizedDomain) {
    reasonCode = UNKNOWN_REASONS.UNKNOWN_DOMAIN_FLOW_ONLY;
  }

  return {
    clientId,
    clientMac,
    normalizedDomain,
    evidenceType,
    evidenceSource,
    confidence,
    isAmbiguous,
    ambiguityDomains,
    reasonCode,
  };
}

/**
 * Ingest packet_metadata DNS A/AAAA answers, TLS SNI, and HTTP Host records into domain_observations.
 */
export function extractPcapDomainObservations(db, { controllerId = "ctrl-primary", nowIso = new Date().toISOString() } = {}) {
  const rows = db
    .prepare(
      `SELECT pm.packet_id, pm.session_id, pm.timestamp_utc, pm.src_ip, pm.dst_ip,
              pm.dst_port, pm.protocol, pm.layers_json, ps.site_id, COALESCE(pm.controller_id, ps.controller_id, ?) AS controller_id
       FROM packet_metadata pm
       LEFT JOIN packet_capture_sessions ps ON ps.session_id = pm.session_id
       WHERE COALESCE(pm.controller_id, ps.controller_id, ?) = ?
         AND (UPPER(pm.protocol) IN ('DNS', 'HTTP') OR UPPER(pm.protocol) LIKE 'TLS%')`
    )
    .all(controllerId, controllerId, controllerId);

  const insertStmt = db.prepare(`
    INSERT OR IGNORE INTO domain_observations
      (controller_id, observation_id, normalized_domain, raw_domain, evidence_type, evidence_source,
       observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol,
       site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json,
       dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json,
       rx_bytes, tx_bytes, decoder_version, created_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let inserted = 0;
  for (const row of rows) {
    let layers = [];
    try {
      layers = JSON.parse(row.layers_json || "[]");
    } catch {
      continue;
    }
    const ctrlId = row.controller_id || controllerId;
    const siteId = row.site_id || "default";
    for (const layer of layers) {
      const children = Array.isArray(layer?.children) ? layer.children : [];
      const findVal = (lbl) =>
        children.find((c) => String(c?.label || "").toLowerCase() === lbl.toLowerCase())?.value;

      if (String(row.protocol).toUpperCase() === "DNS") {
        const qnameRaw = findVal("Query Name");
        const normDom = normalizeDomain(qnameRaw);
        if (!normDom) continue;
        const msgType = String(findVal("Message Type") || "");
        const qtype = findVal("Query Type") || null;
        const rcodeRaw = findVal("Response Code");
        let rcode = null;
        if (rcodeRaw && String(rcodeRaw).includes("NOERROR")) rcode = 0;
        const ansStr = findVal("Answer IPs");
        const answers = ansStr ? String(ansStr).split(",").map((s) => s.trim()).filter(Boolean) : [];
        const ttlRaw = findVal("Min TTL");
        const ttlSec = ttlRaw ? Number.parseInt(String(ttlRaw), 10) : null;
        const clientSrcIp = msgType === "Response" ? row.dst_ip : row.src_ip;
        const clientInfo = resolveClientByIpAtTime(db, {
          ip: clientSrcIp,
          siteId,
          controllerId: ctrlId,
          observedAtIso: row.timestamp_utc,
        });
        const obsId = deterministicObservationId([
          "pcap_dns",
          row.packet_id,
          normDom,
          msgType,
        ]);
        const res = insertStmt.run(
          ctrlId,
          obsId,
          normDom,
          String(qnameRaw),
          EVIDENCE_TYPES.DNS_OBSERVED,
          "pcap_dns",
          row.timestamp_utc,
          clientInfo.clientId,
          clientInfo.mac,
          clientSrcIp ?? null,
          row.dst_ip ?? null,
          row.dst_port ?? 53,
          "DNS",
          siteId,
          null,
          null,
          qtype,
          rcode,
          answers.length > 0 ? JSON.stringify(answers) : null,
          Number.isFinite(ttlSec) ? ttlSec : null,
          null,
          null,
          clientInfo.clientId ? CONFIDENCE_LEVELS.MEDIUM : CONFIDENCE_LEVELS.LOW,
          clientInfo.ambiguous ? 1 : 0,
          null,
          0,
          0,
          "pcap_parser_v1",
          nowIso
        );
        inserted += res.changes;
      } else if (String(row.protocol).toUpperCase().startsWith("TLS")) {
        const sniRaw = findVal("Server Name Indication (SNI)");
        const normDom = normalizeDomain(sniRaw);
        if (!normDom) continue;
        const tlsVer = findVal("Record Version") || null;
        const clientInfo = resolveClientByIpAtTime(db, {
          ip: row.src_ip,
          siteId,
          controllerId: ctrlId,
          observedAtIso: row.timestamp_utc,
        });
        const obsId = deterministicObservationId(["pcap_tls_sni", row.packet_id, normDom]);
        const res = insertStmt.run(
          ctrlId,
          obsId,
          normDom,
          String(sniRaw),
          EVIDENCE_TYPES.TLS_SNI_OBSERVED,
          "pcap_tls_sni",
          row.timestamp_utc,
          clientInfo.clientId,
          clientInfo.mac,
          row.src_ip ?? null,
          row.dst_ip ?? null,
          row.dst_port ?? 443,
          row.protocol,
          siteId,
          null,
          null,
          null,
          null,
          null,
          null,
          tlsVer,
          null,
          clientInfo.clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW,
          clientInfo.ambiguous ? 1 : 0,
          null,
          0,
          0,
          "pcap_parser_v1",
          nowIso
        );
        inserted += res.changes;
      } else if (String(row.protocol).toUpperCase() === "HTTP") {
        const hostRaw = findVal("Host");
        const normDom = normalizeDomain(hostRaw);
        if (!normDom) continue;
        const clientInfo = resolveClientByIpAtTime(db, {
          ip: row.src_ip,
          siteId,
          controllerId: ctrlId,
          observedAtIso: row.timestamp_utc,
        });
        const obsId = deterministicObservationId(["pcap_http_host", row.packet_id, normDom]);
        const res = insertStmt.run(
          ctrlId,
          obsId,
          normDom,
          String(hostRaw),
          EVIDENCE_TYPES.HTTP_HOST_OBSERVED,
          "pcap_http_host",
          row.timestamp_utc,
          clientInfo.clientId,
          clientInfo.mac,
          row.src_ip ?? null,
          row.dst_ip ?? null,
          row.dst_port ?? 80,
          "HTTP",
          siteId,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          clientInfo.clientId ? CONFIDENCE_LEVELS.HIGH : CONFIDENCE_LEVELS.LOW,
          clientInfo.ambiguous ? 1 : 0,
          null,
          0,
          0,
          "pcap_parser_v1",
          nowIso
        );
        inserted += res.changes;
      }
    }
  }
  return { inserted };
}

/**
 * Synchronize client_ip_history, DNS-to-flow correlations, domain_observations,
 * and unknown_flow_classifications from retained traffic_flows safely in one transaction.
 */
export function processFlowsIntoDomainVisibility(
  db,
  flows,
  { controllerId = "ctrl-primary", updatedAtIso = new Date().toISOString() } = {}
) {
  if (!Array.isArray(flows) || flows.length === 0) {
    return { observationsInserted: 0, unknownClassified: 0, ipHistoryUpserted: 0 };
  }

  // Load small lookup maps once for O(1) enrichment
  const netNameById = new Map();
  for (const n of db.prepare("SELECT network_id, name FROM network_inventory WHERE controller_id = ?").all(controllerId)) {
    if (n.network_id) netNameById.set(n.network_id, n.name || null);
  }
  const assocByKey = new Map();
  for (const ca of db
    .prepare("SELECT site_id, LOWER(mac) AS mac, hostname, vlan_id, network_id FROM client_association WHERE controller_id = ?")
    .all(controllerId)) {
    if (ca.mac) {
      assocByKey.set(`${ca.site_id}|${ca.mac}`, {
        hostname: ca.hostname || null,
        vlan_id: ca.vlan_id !== null && ca.vlan_id !== undefined ? Number(ca.vlan_id) : null,
        network_name: ca.network_id ? netNameById.get(ca.network_id) || null : null,
      });
    }
  }

  // Track candidate domains observed per dst_ip within this batch + DB hints to detect shared CDN IPs
  const domainsPerDstIp = new Map();
  for (const f of flows) {
    const dom = normalizeDomain(f.dst_domain);
    if (dom && f.dst_ip) {
      let set = domainsPerDstIp.get(f.dst_ip);
      if (!set) {
        set = new Set();
        domainsPerDstIp.set(f.dst_ip, set);
      }
      set.add(dom);
    }
  }

  // Build DNS lookup index from stored DNS_OBSERVED records overlapping this flow batch window
  let minFlowMs = Infinity;
  let maxFlowMs = -Infinity;
  for (const f of flows) {
    const ms = Date.parse(f.observed_at_utc);
    if (Number.isFinite(ms)) {
      if (ms < minFlowMs) minFlowMs = ms;
      if (ms > maxFlowMs) maxFlowMs = ms;
    }
  }
  const dnsWindowFrom = Number.isFinite(minFlowMs)
    ? new Date(minFlowMs - CORRELATION_WINDOW_DEFAULTS.maxTtlSec * 1000).toISOString()
    : new Date(Date.now() - 86400_000).toISOString();
  const dnsWindowTo = Number.isFinite(maxFlowMs)
    ? new Date(maxFlowMs + CORRELATION_WINDOW_DEFAULTS.clockSkewSec * 1000).toISOString()
    : new Date().toISOString();

  const dnsObsRows = db
    .prepare(
      `SELECT normalized_domain, evidence_source, observed_at_utc, client_id, client_mac,
              src_ip, dns_answers_json, dns_ttl_sec
       FROM domain_observations
       WHERE controller_id = ?
         AND evidence_type = 'DNS_OBSERVED'
         AND dns_answers_json IS NOT NULL
         AND observed_at_utc >= ?
         AND observed_at_utc <= ?`
    )
    .all(controllerId, dnsWindowFrom, dnsWindowTo);

  const dnsByAnswerIp = new Map();
  for (const d of dnsObsRows) {
    let answers = [];
    try {
      answers = JSON.parse(d.dns_answers_json || "[]");
    } catch {
      continue;
    }
    const dnsMs = Date.parse(d.observed_at_utc);
    const boundedTtlSec = Math.min(
      CORRELATION_WINDOW_DEFAULTS.maxTtlSec,
      Math.max(CORRELATION_WINDOW_DEFAULTS.minTtlSec, Number(d.dns_ttl_sec) || 300)
    );
    const entry = {
      normalized_domain: d.normalized_domain,
      evidence_source: d.evidence_source,
      client_id: d.client_id,
      client_mac: d.client_mac,
      src_ip: d.src_ip,
      winStartMs: dnsMs - CORRELATION_WINDOW_DEFAULTS.clockSkewSec * 1000,
      winEndMs: dnsMs + boundedTtlSec * 1000,
    };
    for (const ansIp of answers) {
      let arr = dnsByAnswerIp.get(ansIp);
      if (!arr) {
        arr = [];
        dnsByAnswerIp.set(ansIp, arr);
      }
      arr.push(entry);
    }
  }

  // Also index TLS SNI & HTTP Host observations from PCAP in the same time window
  const pktStrongObs = db
    .prepare(
      `SELECT normalized_domain, evidence_type, evidence_source, observed_at_utc,
              client_id, src_ip, dst_ip, dst_port
       FROM domain_observations
       WHERE controller_id = ?
         AND evidence_type IN ('HTTP_HOST_OBSERVED', 'TLS_SNI_OBSERVED')
         AND observed_at_utc >= ?
         AND observed_at_utc <= ?`
    )
    .all(controllerId, dnsWindowFrom, dnsWindowTo);

  const pktObsByTuple = new Map();
  for (const p of pktStrongObs) {
    if (!p.dst_ip) continue;
    const key = `${p.src_ip || ""}|${p.dst_ip}|${p.dst_port ?? ""}`;
    let arr = pktObsByTuple.get(key);
    if (!arr) {
      arr = [];
      pktObsByTuple.set(key, arr);
    }
    arr.push({ ...p, obsMs: Date.parse(p.observed_at_utc) });
  }

  const ipHistEntries = [];
  for (const f of flows) {
    if (f.client_mac && f.client_ip) {
      const mac = String(f.client_mac).toLowerCase();
      const assoc = assocByKey.get(`${f.site_id || "default"}|${mac}`);
      ipHistEntries.push({
        client_id: mac,
        mac,
        ip_address: f.client_ip,
        site_id: f.site_id || "default",
        vlan_id: assoc?.vlan_id ?? null,
        network_name: assoc?.network_name || f.wan_network || null,
        source: "unifi_flow",
        observed_at_utc: f.observed_at_utc,
      });
    }
  }
  const { upserted: ipHistoryUpserted } = upsertClientIpHistoryBatch(db, ipHistEntries, { controllerId });

  const insertObsStmt = db.prepare(`
    INSERT INTO domain_observations
      (controller_id, observation_id, normalized_domain, raw_domain, evidence_type, evidence_source,
       observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol,
       site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json,
       dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json,
       rx_bytes, tx_bytes, decoder_version, created_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(controller_id, observation_id) DO UPDATE SET
      rx_bytes = MAX(domain_observations.rx_bytes, excluded.rx_bytes),
      tx_bytes = MAX(domain_observations.tx_bytes, excluded.tx_bytes)
  `);

  const upsertUnknownStmt = db.prepare(`
    INSERT INTO unknown_flow_classifications
      (controller_id, flow_id, observed_at_utc, site_id, client_id, client_mac, client_ip, client_name,
       vlan_id, network_name, reason_code, dst_ip, dst_port, protocol, app_id, app_name,
       normalized_domain, evidence_type, confidence, rx_bytes, tx_bytes, updated_at_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(controller_id, flow_id) DO UPDATE SET
      reason_code = excluded.reason_code,
      normalized_domain = excluded.normalized_domain,
      evidence_type = excluded.evidence_type,
      confidence = excluded.confidence,
      rx_bytes = excluded.rx_bytes,
      tx_bytes = excluded.tx_bytes,
      updated_at_utc = excluded.updated_at_utc
  `);

  const deleteResolvedUnknownStmt = db.prepare(
    "DELETE FROM unknown_flow_classifications WHERE controller_id = ? AND flow_id = ?"
  );

  let observationsInserted = 0;
  let unknownClassified = 0;

  for (const f of flows) {
    const ctrlId = f.controller_id || controllerId;
    const siteId = f.site_id || "default";
    const flowMs = Date.parse(f.observed_at_utc);
    const mac = f.client_mac ? String(f.client_mac).toLowerCase() : null;
    const assoc = mac ? assocByKey.get(`${siteId}|${mac}`) : null;
    const resolvedClient = !mac
      ? resolveClientByIpAtTime(db, { ip: f.client_ip, siteId, controllerId: ctrlId, observedAtIso: f.observed_at_utc })
      : null;

    const effectiveClientId = mac || (resolvedClient && !resolvedClient.ambiguous ? resolvedClient.clientId : null);

    // Match PCAP HTTP/TLS strongest evidence
    const pktCandidates =
      f.client_ip && f.dst_ip
        ? pktObsByTuple.get(`${f.client_ip}|${f.dst_ip}|${f.dst_port ?? ""}`) || []
        : [];
    const windowPkt = pktCandidates.filter((p) => Math.abs(p.obsMs - flowMs) <= 120_000);
    const httpHostObs = windowPkt.find((p) => p.evidence_type === EVIDENCE_TYPES.HTTP_HOST_OBSERVED) || null;
    const tlsSniObs = windowPkt.find((p) => p.evidence_type === EVIDENCE_TYPES.TLS_SNI_OBSERVED) || null;

    // Match DNS_OBSERVED answers within bounded TTL window for this client
    const answerCandidates = f.dst_ip ? dnsByAnswerIp.get(f.dst_ip) || [] : [];
    const dnsMatches = answerCandidates.filter((d) => {
      if (flowMs < d.winStartMs || flowMs > d.winEndMs) return false;
      if (effectiveClientId && d.client_id) return effectiveClientId === d.client_id;
      if (f.client_ip && d.src_ip) return f.client_ip === d.src_ip;
      return false;
    });

    const classification = classifyFlowWithEvidence(f, {
      httpHostObs,
      tlsSniObs,
      dnsMatches,
      sharedIpDomains: f.dst_ip ? domainsPerDstIp.get(f.dst_ip) : null,
      resolvedClient,
    });

    const isDnsFlow = String(f.app_name || "").toUpperCase() === "DNS" && classification.normalizedDomain;
    if (classification.normalizedDomain || classification.isAmbiguous) {
      const obsType = isDnsFlow ? EVIDENCE_TYPES.DNS_OBSERVED : classification.evidenceType;
      const obsDomain = classification.normalizedDomain || classification.ambiguityDomains[0] || "ambiguous";
      const obsId = deterministicObservationId([
        "flow",
        f.flow_id,
        obsType,
        obsDomain,
      ]);
      const r = insertObsStmt.run(
        ctrlId,
        obsId,
        obsDomain,
        f.dst_domain || obsDomain,
        obsType,
        isDnsFlow ? "unifi_dns_flow" : classification.evidenceSource,
        f.observed_at_utc,
        classification.clientId,
        classification.clientMac,
        f.client_ip ?? null,
        f.dst_ip ?? null,
        f.dst_port ?? null,
        f.protocol ?? null,
        siteId,
        assoc?.vlan_id ?? null,
        assoc?.network_name || f.wan_network || null,
        isDnsFlow ? "A/AAAA" : null,
        null,
        null,
        null,
        null,
        isDnsFlow ? null : f.flow_id,
        isDnsFlow ? CONFIDENCE_LEVELS.MEDIUM : classification.confidence,
        classification.isAmbiguous ? 1 : 0,
        classification.ambiguityDomains.length > 0
          ? JSON.stringify(classification.ambiguityDomains)
          : null,
        isDnsFlow ? 0 : Number(f.rx_bytes ?? 0),
        isDnsFlow ? 0 : Number(f.tx_bytes ?? 0),
        "phase11_flow_v1",
        updatedAtIso
      );
      observationsInserted += r.changes;
    }

    if (isFlowClassifiedUnknown(f) && classification.reasonCode) {
      upsertUnknownStmt.run(
        ctrlId,
        f.flow_id,
        f.observed_at_utc,
        siteId,
        classification.clientId,
        classification.clientMac,
        f.client_ip ?? null,
        assoc?.hostname || f.client_name || f.client_ip || classification.clientMac || null,
        assoc?.vlan_id ?? null,
        assoc?.network_name || f.wan_network || null,
        classification.reasonCode,
        f.dst_ip ?? null,
        f.dst_port ?? null,
        f.protocol ?? null,
        f.app_id ?? null,
        f.app_name ?? null,
        classification.normalizedDomain,
        classification.evidenceType,
        classification.confidence,
        Number(f.rx_bytes ?? 0),
        Number(f.tx_bytes ?? 0),
        updatedAtIso
      );
      unknownClassified += 1;
    } else {
      deleteResolvedUnknownStmt.run(ctrlId, f.flow_id);
    }
  }

  return { observationsInserted, unknownClassified, ipHistoryUpserted };
}

/**
 * Rebuild domain_aggregates deterministically from domain_observations and custom rules.
 */
export function rebuildDomainAggregates(db, { controllerId = "ctrl-primary", updatedAtIso = new Date().toISOString() } = {}) {
  const customRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1")
    .all(controllerId);

  const rows = db
    .prepare(
      `SELECT
         do.normalized_domain AS domain,
         do.site_id,
         MIN(do.observed_at_utc) AS first_seen_utc,
         MAX(do.observed_at_utc) AS last_seen_utc,
         COUNT(*) AS observation_count,
         SUM(CASE WHEN do.evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN 1 ELSE 0 END) AS confirmed_flow_count,
         SUM(CASE WHEN do.evidence_type = 'DNS_OBSERVED' THEN 1 ELSE 0 END) AS dns_only_count,
         COUNT(DISTINCT COALESCE(do.client_id, do.client_mac, do.src_ip)) AS distinct_client_count,
         SUM(COALESCE(do.rx_bytes, 0)) AS correlated_rx_bytes,
         SUM(COALESCE(do.tx_bytes, 0)) AS correlated_tx_bytes,
         MAX(do.is_ambiguous) AS is_ambiguous,
         MAX(tf.app_id) AS flow_app_id,
         MAX(tf.app_name) AS flow_app_name,
         MAX(tf.category_id) AS flow_cat_id,
         MAX(tf.category_name) AS flow_cat_name,
         GROUP_CONCAT(DISTINCT do.evidence_type) AS evidence_types_csv,
         GROUP_CONCAT(DISTINCT do.confidence) AS confidences_csv
       FROM domain_observations do
       LEFT JOIN traffic_flows tf
         ON tf.controller_id = do.controller_id AND tf.flow_id = do.flow_id
       WHERE do.controller_id = ?
         AND do.normalized_domain != 'ambiguous'
       GROUP BY do.normalized_domain, do.site_id`
    )
    .all(controllerId);

  db.exec("BEGIN IMMEDIATE;");
  try {
    db.prepare("DELETE FROM domain_aggregates WHERE controller_id = ?").run(controllerId);
    const insStmt = db.prepare(`
      INSERT INTO domain_aggregates
        (controller_id, domain, site_id, first_seen_utc, last_seen_utc, observation_count, confirmed_flow_count,
         dns_only_count, distinct_client_count, correlated_rx_bytes, correlated_tx_bytes,
         app_id, app_name, category_id, category_name, strongest_evidence, confidence,
         is_ambiguous, rule_id, updated_at_utc)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const confRank = { HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };

    for (const r of rows) {
      const evTypes = String(r.evidence_types_csv || "").split(",").filter(Boolean);
      let strongestEv = EVIDENCE_TYPES.IP_ONLY;
      let strongestRank = -1;
      for (const ev of evTypes) {
        const rank = EVIDENCE_PRECEDENCE[ev] ?? -1;
        if (rank > strongestRank) {
          strongestRank = rank;
          strongestEv = ev;
        }
      }

      const confs = String(r.confidences_csv || "").split(",").filter(Boolean);
      let bestConf = CONFIDENCE_LEVELS.UNKNOWN;
      let bestConfRank = -1;
      for (const c of confs) {
        const rank = confRank[c] ?? -1;
        if (rank > bestConfRank) {
          bestConfRank = rank;
          bestConf = c;
        }
      }

      const matchedRule = matchCustomAppRule(r.domain, customRules);
      const appId = matchedRule ? matchedRule.app_id : r.flow_app_id ?? null;
      const appName = matchedRule ? matchedRule.app_name : r.flow_app_name ?? null;
      const catId = matchedRule ? matchedRule.category_id : r.flow_cat_id ?? null;
      const catName = matchedRule ? matchedRule.category_name : r.flow_cat_name ?? null;

      insStmt.run(
        controllerId,
        r.domain,
        r.site_id,
        r.first_seen_utc,
        r.last_seen_utc,
        r.observation_count,
        r.confirmed_flow_count,
        r.dns_only_count,
        r.distinct_client_count,
        r.correlated_rx_bytes,
        r.correlated_tx_bytes,
        appId,
        appName,
        catId,
        catName,
        strongestEv,
        bestConf,
        r.is_ambiguous ? 1 : 0,
        matchedRule ? matchedRule.rule_id : null,
        updatedAtIso
      );
    }
    db.exec("COMMIT;");
  } catch (err) {
    db.exec("ROLLBACK;");
    throw err;
  }
  return { aggregates: rows.length };
}

export function backfillDomainVisibilityBatch(
  db,
  { maxFlows = 5000, controllerId = "ctrl-primary", updatedAtIso = new Date().toISOString() } = {}
) {
  const pcapRes = extractPcapDomainObservations(db, { controllerId, nowIso: updatedAtIso });

  const missingFlows = db
    .prepare(
      `SELECT tf.*
       FROM traffic_flows tf
       LEFT JOIN unknown_flow_classifications u ON u.controller_id = tf.controller_id AND u.flow_id = tf.flow_id
       LEFT JOIN domain_observations do ON do.controller_id = tf.controller_id AND do.flow_id = tf.flow_id
       WHERE tf.controller_id = ?
         AND u.flow_id IS NULL AND do.flow_id IS NULL
       ORDER BY tf.observed_at_utc DESC
       LIMIT ?`
    )
    .all(controllerId, maxFlows);

  let flowStats = { observationsInserted: 0, unknownClassified: 0, ipHistoryUpserted: 0 };
  if (missingFlows.length > 0) {
    db.exec("BEGIN IMMEDIATE;");
    try {
      flowStats = processFlowsIntoDomainVisibility(db, missingFlows, { controllerId, updatedAtIso });
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }
  }

  const aggStats = rebuildDomainAggregates(db, { controllerId, updatedAtIso });
  return {
    pcapObservations: pcapRes.inserted,
    processedFlows: missingFlows.length,
    ...flowStats,
    ...aggStats,
  };
}

export function pruneDomainVisibility(
  db,
  {
    controllerId = null,
    observationRetentionDays = 30,
    ipHistoryRetentionDays = 90,
    nowMs = Date.now(),
  } = {}
) {
  const obsCutoff = new Date(nowMs - observationRetentionDays * 86400_000).toISOString();
  const ipCutoff = new Date(nowMs - ipHistoryRetentionDays * 86400_000).toISOString();
  const ctrlClause = controllerId ? "controller_id = ? AND " : "";
  const obsArgs = controllerId ? [controllerId, obsCutoff] : [obsCutoff];
  const ipArgs = controllerId ? [controllerId, ipCutoff] : [ipCutoff];

  const obsDeleted = db
    .prepare(`DELETE FROM domain_observations WHERE ${ctrlClause}observed_at_utc < ?`)
    .run(...obsArgs).changes;
  const ipDeleted = db
    .prepare(`DELETE FROM client_ip_history WHERE ${ctrlClause}last_seen_utc < ?`)
    .run(...ipArgs).changes;
  const runsDeleted = db
    .prepare(`DELETE FROM dns_ingestion_runs WHERE ${ctrlClause}started_at_utc < ?`)
    .run(...obsArgs).changes;
  const orphanUnknown = db
    .prepare(
      `DELETE FROM unknown_flow_classifications
       WHERE ${controllerId ? "controller_id = ? AND " : ""}NOT EXISTS (
         SELECT 1 FROM traffic_flows tf
         WHERE tf.controller_id = unknown_flow_classifications.controller_id
           AND tf.flow_id = unknown_flow_classifications.flow_id
       )`
    )
    .run(...(controllerId ? [controllerId] : [])).changes;

  if (obsDeleted > 0) {
    if (controllerId) {
      rebuildDomainAggregates(db, { controllerId });
    } else {
      const ctrls = db.prepare("SELECT DISTINCT controller_id FROM domain_observations UNION SELECT DISTINCT controller_id FROM domain_aggregates").all();
      for (const r of ctrls) {
        rebuildDomainAggregates(db, { controllerId: r.controller_id });
      }
    }
  }
  return { obsDeleted, ipDeleted, runsDeleted, orphanUnknown };
}
