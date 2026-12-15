import {
  EVIDENCE_PRECEDENCE,
  UNKNOWN_REASONS,
} from "./domain_visibility.mjs";
import { detectCustomAppRuleConflicts, matchCustomAppRule, normalizeDomain } from "./traffic.mjs";

const SORT_ALLOWLIST = {
  bytes: "(a.correlated_rx_bytes + a.correlated_tx_bytes)",
  rx_bytes: "a.correlated_rx_bytes",
  tx_bytes: "a.correlated_tx_bytes",
  last_seen: "a.last_seen_utc",
  first_seen: "a.first_seen_utc",
  observations: "a.observation_count",
  confirmed_flows: "a.confirmed_flow_count",
  clients: "a.distinct_client_count",
  domain: "a.domain",
};

export function queryWebsitesSummary(db, { from, to, siteId = "all", controllerId = "ctrl-primary" } = {}) {
  const siteFilter = siteId && siteId !== "all" ? " AND site_id = ?" : "";
  const obsParams = [controllerId, from, to];
  if (siteFilter) obsParams.push(siteId);

  const domainCounts = db
    .prepare(
      `SELECT
         COUNT(DISTINCT normalized_domain) AS observed_domains,
         COUNT(DISTINCT CASE WHEN evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN normalized_domain END) AS flow_confirmed_domains,
         COUNT(DISTINCT CASE WHEN evidence_type = 'DNS_OBSERVED' THEN normalized_domain END) AS all_dns_domains,
         COUNT(DISTINCT COALESCE(client_id, client_mac, src_ip)) AS distinct_clients
       FROM domain_observations
       WHERE controller_id = ?
         AND observed_at_utc >= ? AND observed_at_utc <= ?
         AND normalized_domain != 'ambiguous'${siteFilter}`
    )
    .get(...obsParams);

  const dnsOnlyDomainsRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM (
         SELECT normalized_domain
         FROM domain_observations
         WHERE controller_id = ?
           AND observed_at_utc >= ? AND observed_at_utc <= ?
           AND normalized_domain != 'ambiguous'${siteFilter}
         GROUP BY normalized_domain
         HAVING SUM(CASE WHEN evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN 1 ELSE 0 END) = 0
            AND SUM(CASE WHEN evidence_type = 'DNS_OBSERVED' THEN 1 ELSE 0 END) > 0
       )`
    )
    .get(...obsParams);

  const customRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1")
    .all(controllerId);

  const aggSiteFilter = siteId && siteId !== "all" ? " AND site_id = ?" : "";
  const aggParams = [controllerId, from, to];
  if (aggSiteFilter) aggParams.push(siteId);
  const domRowsForRules = db
    .prepare(
      `SELECT DISTINCT domain, app_id, app_name
       FROM domain_aggregates
       WHERE controller_id = ?
         AND last_seen_utc >= ? AND first_seen_utc <= ?${aggSiteFilter}`
    )
    .all(...aggParams);

  let unclassifiedDomains = 0;
  for (const r of domRowsForRules) {
    const hasCustom = matchCustomAppRule(r.domain, customRules);
    const hasApp =
      hasCustom ||
      (r.app_id !== null &&
        r.app_id !== undefined &&
        !["SSL/TLS", "QUIC", "HTTPS"].includes(String(r.app_name || "")));
    if (!hasApp) unclassifiedDomains += 1;
  }

  // Denominator: eligible flows in window with destination IP
  const flowRow = db
    .prepare(
      `SELECT
         COUNT(*) AS eligible_flows,
         SUM(CASE WHEN dst_domain IS NOT NULL AND dst_domain != '' THEN 1 ELSE 0 END) AS direct_domain_flows,
         SUM(COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0)) AS eligible_bytes,
         SUM(CASE WHEN dst_domain IS NOT NULL AND dst_domain != '' THEN COALESCE(rx_bytes, 0) + COALESCE(tx_bytes, 0) ELSE 0 END) AS direct_domain_bytes
       FROM traffic_flows
       WHERE controller_id = ?
         AND observed_at_utc >= ? AND observed_at_utc <= ?
         AND dst_ip IS NOT NULL AND dst_ip != ''${siteFilter}`
    )
    .get(...obsParams);

  const unkRow = db
    .prepare(
      `SELECT
         SUM(CASE WHEN normalized_domain IS NOT NULL THEN 1 ELSE 0 END) AS unknown_with_domain,
         SUM(CASE WHEN normalized_domain IS NULL THEN 1 ELSE 0 END) AS unknown_without_domain,
         SUM(CASE WHEN reason_code = '${UNKNOWN_REASONS.AMBIGUOUS_DOMAIN_MATCH}' THEN 1 ELSE 0 END) AS ambiguous_flows,
         SUM(CASE WHEN reason_code = '${UNKNOWN_REASONS.ENCRYPTED_OR_UNOBSERVED}' THEN 1 ELSE 0 END) AS encrypted_unobserved_flows
       FROM unknown_flow_classifications
       WHERE controller_id = ?
         AND observed_at_utc >= ? AND observed_at_utc <= ?${siteFilter}`
    )
    .get(...obsParams);

  const eligibleFlows = Number(flowRow?.eligible_flows ?? 0);
  const coveredFlows = Number(flowRow?.direct_domain_flows ?? 0);
  const eligibleBytes = Number(flowRow?.eligible_bytes ?? 0);
  const coveredBytes = Number(flowRow?.direct_domain_bytes ?? 0);

  return {
    denominator_definition: "Eligible retained flows in window carrying a non-empty destination IP.",
    observed_domains: Number(domainCounts?.observed_domains ?? 0),
    flow_confirmed_domains: Number(domainCounts?.flow_confirmed_domains ?? 0),
    dns_only_domains: Number(dnsOnlyDomainsRow?.c ?? 0),
    unclassified_domains: unclassifiedDomains,
    distinct_clients: Number(domainCounts?.distinct_clients ?? 0),
    eligible_flows: eligibleFlows,
    covered_flows: coveredFlows,
    domain_coverage_pct:
      eligibleFlows > 0 ? Number(((coveredFlows / eligibleFlows) * 100).toFixed(1)) : null,
    eligible_bytes: eligibleBytes,
    covered_bytes: coveredBytes,
    domain_byte_coverage_pct:
      eligibleBytes > 0 ? Number(((coveredBytes / eligibleBytes) * 100).toFixed(1)) : null,
    unknown_flows_with_domain: Number(unkRow?.unknown_with_domain ?? 0),
    unknown_flows_without_domain: Number(unkRow?.unknown_without_domain ?? 0),
    ambiguous_flows: Number(unkRow?.ambiguous_flows ?? 0),
    encrypted_unobserved_flows: Number(unkRow?.encrypted_unobserved_flows ?? 0),
  };
}

export function queryWebsitesList(
  db,
  {
    from,
    to,
    siteId = "all",
    controllerId = "ctrl-primary",
    search = "",
    client = "",
    vlan = "",
    classification = "",
    evidenceType = "",
    confidence = "",
    minBytes = 0,
    minFlows = 0,
    sortBy = "bytes",
    sortDir = "desc",
    page = 1,
    pageSize = 25,
  } = {}
) {
  const cleanPage = Math.max(1, Number(page) || 1);
  const cleanPageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (cleanPage - 1) * cleanPageSize;

  // Build dynamic filter over domain_observations when fine-grained window/client/vlan filters apply,
  // or fast read over domain_aggregates when general site/domain/classification filters apply.
  const useObservationsFilter = Boolean(client || vlan || (from && to));

  const customRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1")
    .all(controllerId);

  if (useObservationsFilter) {
    const clauses = [
      "do.controller_id = ?",
      "do.observed_at_utc >= ?",
      "do.observed_at_utc <= ?",
      "do.normalized_domain != 'ambiguous'",
    ];
    const params = [controllerId, from, to];

    if (siteId && siteId !== "all") {
      clauses.push("do.site_id = ?");
      params.push(siteId);
    }
    if (search) {
      clauses.push("do.normalized_domain LIKE ?");
      params.push(`%${search.trim().toLowerCase()}%`);
    }
    if (client) {
      const c = client.trim().toLowerCase();
      clauses.push("(LOWER(do.client_id) = ? OR LOWER(do.client_mac) = ? OR do.src_ip = ?)");
      params.push(c, c, client.trim());
    }
    if (vlan !== "" && vlan !== null && vlan !== undefined) {
      clauses.push("do.vlan_id = ?");
      params.push(Number(vlan));
    }
    if (evidenceType) {
      clauses.push("do.evidence_type = ?");
      params.push(evidenceType);
    }
    if (confidence) {
      clauses.push("do.confidence = ?");
      params.push(confidence.toUpperCase());
    }

    const where = clauses.join(" AND ");
    const groupedRows = db
      .prepare(
        `SELECT
           do.normalized_domain AS domain,
           MAX(do.site_id) AS site_id,
           MIN(do.observed_at_utc) AS first_seen_utc,
           MAX(do.observed_at_utc) AS last_seen_utc,
           COUNT(*) AS observation_count,
           SUM(CASE WHEN do.evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN 1 ELSE 0 END) AS confirmed_flow_count,
           SUM(CASE WHEN do.evidence_type = 'DNS_OBSERVED' THEN 1 ELSE 0 END) AS dns_only_count,
           COUNT(DISTINCT COALESCE(do.client_id, do.client_mac, do.src_ip)) AS distinct_client_count,
           SUM(COALESCE(do.rx_bytes, 0)) AS correlated_rx_bytes,
           SUM(COALESCE(do.tx_bytes, 0)) AS correlated_tx_bytes,
           MAX(da.app_id) AS app_id,
           MAX(da.app_name) AS app_name,
           MAX(da.category_id) AS category_id,
           MAX(da.category_name) AS category_name,
           MAX(da.rule_id) AS rule_id,
           MAX(do.is_ambiguous) AS is_ambiguous,
           GROUP_CONCAT(DISTINCT do.evidence_type) AS evidence_types_csv,
           GROUP_CONCAT(DISTINCT do.confidence) AS confidences_csv
         FROM domain_observations do
         LEFT JOIN domain_aggregates da
           ON da.controller_id = do.controller_id AND da.domain = do.normalized_domain AND da.site_id = do.site_id
         WHERE ${where}
         GROUP BY do.normalized_domain`
      )
      .all(...params)
      .map((r) => enrichAggregateRow(r, customRules))
      .filter((r) => filterByPostAgg(r, { classification, minBytes, minFlows }));

    const sorted = sortAggRows(groupedRows, sortBy, sortDir);
    return {
      total: sorted.length,
      page: cleanPage,
      page_size: cleanPageSize,
      rows: sorted.slice(offset, offset + cleanPageSize),
    };
  }

  // Fallback direct scan over domain_aggregates
  const clauses = ["a.controller_id = ?"];
  const params = [controllerId];
  if (siteId && siteId !== "all") {
    clauses.push("a.site_id = ?");
    params.push(siteId);
  }
  if (search) {
    clauses.push("a.domain LIKE ?");
    params.push(`%${search.trim().toLowerCase()}%`);
  }
  if (evidenceType) {
    clauses.push("a.strongest_evidence = ?");
    params.push(evidenceType);
  }
  if (confidence) {
    clauses.push("a.confidence = ?");
    params.push(confidence.toUpperCase());
  }
  if (Number(minBytes) > 0) {
    clauses.push("(a.correlated_rx_bytes + a.correlated_tx_bytes) >= ?");
    params.push(Number(minBytes));
  }
  if (Number(minFlows) > 0) {
    clauses.push("a.confirmed_flow_count >= ?");
    params.push(Number(minFlows));
  }

  const orderExpr = SORT_ALLOWLIST[sortBy] || SORT_ALLOWLIST.bytes;
  const dir = String(sortDir).toLowerCase() === "asc" ? "ASC" : "DESC";

  const rows = db
    .prepare(
      `SELECT a.*
       FROM domain_aggregates a
       WHERE ${clauses.join(" AND ")}
       ORDER BY ${orderExpr} ${dir}, a.domain ASC`
    )
    .all(...params)
    .filter((r) => {
      const hasApp =
        r.rule_id !== null ||
        (r.app_id !== null &&
          r.app_id !== undefined &&
          !["SSL/TLS", "QUIC", "HTTPS"].includes(String(r.app_name || "")));
      if (classification === "classified") return hasApp;
      if (classification === "unclassified") return !hasApp;
      return true;
    })
    .map((r) => ({
      ...r,
      total_bytes: Number(r.correlated_rx_bytes ?? 0) + Number(r.correlated_tx_bytes ?? 0),
      is_classified:
        r.rule_id !== null ||
        (r.app_id !== null &&
          r.app_id !== undefined &&
          !["SSL/TLS", "QUIC", "HTTPS"].includes(String(r.app_name || ""))),
    }));

  return {
    total: rows.length,
    page: cleanPage,
    page_size: cleanPageSize,
    rows: rows.slice(offset, offset + cleanPageSize),
  };
}

function enrichAggregateRow(r, customRules) {
  const evTypes = String(r.evidence_types_csv || "").split(",").filter(Boolean);
  let strongestEv = "IP_ONLY";
  let bestRank = -1;
  for (const ev of evTypes) {
    const rank = EVIDENCE_PRECEDENCE[ev] ?? -1;
    if (rank > bestRank) {
      bestRank = rank;
      strongestEv = ev;
    }
  }
  const confRank = { HIGH: 3, MEDIUM: 2, LOW: 1, UNKNOWN: 0 };
  const confs = String(r.confidences_csv || "").split(",").filter(Boolean);
  let bestConf = "UNKNOWN";
  let bestCRank = -1;
  for (const c of confs) {
    const rank = confRank[c] ?? -1;
    if (rank > bestCRank) {
      bestCRank = rank;
      bestConf = c;
    }
  }
  const rule = matchCustomAppRule(r.domain, customRules);
  const appId = rule ? rule.app_id : r.app_id ?? null;
  const appName = rule ? rule.app_name : r.app_name ?? null;
  const categoryId = rule ? rule.category_id : r.category_id ?? null;
  const categoryName = rule ? rule.category_name : r.category_name ?? null;
  const isClassified =
    rule !== null ||
    (appId !== null &&
      appId !== undefined &&
      !["SSL/TLS", "QUIC", "HTTPS"].includes(String(appName || "")));

  return {
    domain: r.domain,
    site_id: r.site_id,
    first_seen_utc: r.first_seen_utc,
    last_seen_utc: r.last_seen_utc,
    observation_count: Number(r.observation_count ?? 0),
    confirmed_flow_count: Number(r.confirmed_flow_count ?? 0),
    dns_only_count: Number(r.dns_only_count ?? 0),
    distinct_client_count: Number(r.distinct_client_count ?? 0),
    correlated_rx_bytes: Number(r.correlated_rx_bytes ?? 0),
    correlated_tx_bytes: Number(r.correlated_tx_bytes ?? 0),
    total_bytes: Number(r.correlated_rx_bytes ?? 0) + Number(r.correlated_tx_bytes ?? 0),
    app_id: appId,
    app_name: appName,
    category_id: categoryId,
    category_name: categoryName,
    strongest_evidence: strongestEv,
    confidence: bestConf,
    is_ambiguous: Boolean(r.is_ambiguous),
    rule_id: rule ? rule.rule_id : r.rule_id ?? null,
    is_classified: isClassified,
  };
}

function filterByPostAgg(r, { classification, minBytes, minFlows }) {
  if (classification === "classified" && !r.is_classified) return false;
  if (classification === "unclassified" && r.is_classified) return false;
  if (Number(minBytes) > 0 && r.total_bytes < Number(minBytes)) return false;
  if (Number(minFlows) > 0 && r.confirmed_flow_count < Number(minFlows)) return false;
  return true;
}

function sortAggRows(rows, sortBy, sortDir) {
  const dir = String(sortDir).toLowerCase() === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    let cmp = 0;
    if (sortBy === "domain") cmp = a.domain.localeCompare(b.domain);
    else if (sortBy === "last_seen") cmp = a.last_seen_utc.localeCompare(b.last_seen_utc);
    else if (sortBy === "first_seen") cmp = a.first_seen_utc.localeCompare(b.first_seen_utc);
    else if (sortBy === "observations") cmp = a.observation_count - b.observation_count;
    else if (sortBy === "confirmed_flows") cmp = a.confirmed_flow_count - b.confirmed_flow_count;
    else if (sortBy === "clients") cmp = a.distinct_client_count - b.distinct_client_count;
    else if (sortBy === "rx_bytes") cmp = a.correlated_rx_bytes - b.correlated_rx_bytes;
    else if (sortBy === "tx_bytes") cmp = a.correlated_tx_bytes - b.correlated_tx_bytes;
    else cmp = a.total_bytes - b.total_bytes;
    return cmp !== 0 ? cmp * dir : a.domain.localeCompare(b.domain);
  });
}

function loadClientHostnameMap(db, controllerId = "ctrl-primary") {
  const bySiteMac = new Map();
  const byMac = new Map();
  for (const row of db
    .prepare(
      "SELECT site_id, LOWER(mac) AS mac, hostname FROM client_association WHERE controller_id = ? AND hostname IS NOT NULL AND hostname != ''"
    )
    .all(controllerId)) {
    if (!row.mac) continue;
    bySiteMac.set(`${row.site_id || "default"}|${row.mac}`, row.hostname);
    if (!byMac.has(row.mac)) byMac.set(row.mac, row.hostname);
  }
  return {
    get(siteId, mac) {
      if (!mac) return null;
      const lower = String(mac).toLowerCase();
      return bySiteMac.get(`${siteId || "default"}|${lower}`) || byMac.get(lower) || null;
    },
  };
}

export function queryWebsiteDetail(db, rawDomain, { from, to, siteId = "all", controllerId = "ctrl-primary", includeClients = false } = {}) {
  const normDom = normalizeDomain(rawDomain);
  if (!normDom) return null;

  const siteFilter = siteId && siteId !== "all" ? " AND do.site_id = ?" : "";
  const params = [controllerId, normDom, from, to];
  if (siteFilter) params.push(siteId);

  const observations = db
    .prepare(
      `SELECT do.*
       FROM domain_observations do
       WHERE do.controller_id = ?
         AND do.normalized_domain = ?
         AND do.observed_at_utc >= ?
         AND do.observed_at_utc <= ?${siteFilter}
       ORDER BY do.observed_at_utc DESC
       LIMIT 150`
    )
    .all(...params);

  const aggRow = db
    .prepare(
      `SELECT * FROM domain_aggregates
       WHERE controller_id = ? AND domain = ?${siteId && siteId !== "all" ? " AND site_id = ?" : ""}
       ORDER BY updated_at_utc DESC LIMIT 1`
    )
    .get(...(siteId && siteId !== "all" ? [controllerId, normDom, siteId] : [controllerId, normDom]));

  if (!aggRow && observations.length === 0) return null;

  const customRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1")
    .all(controllerId);
  const matchedRule = matchCustomAppRule(normDom, customRules);

  const endpointIps = db
    .prepare(
      `SELECT dst_ip, COUNT(*) AS observations, MAX(observed_at_utc) AS last_seen_utc
       FROM domain_observations
       WHERE controller_id = ?
         AND normalized_domain = ?
         AND dst_ip IS NOT NULL AND dst_ip != ''
         AND observed_at_utc >= ? AND observed_at_utc <= ?${siteId && siteId !== "all" ? " AND site_id = ?" : ""}
       GROUP BY dst_ip
       ORDER BY observations DESC
       LIMIT 25`
    )
    .all(...params);

  const ambiguityDomains = new Set();
  for (const obs of observations) {
    if (obs.ambiguity_domains_json) {
      try {
        for (const d of JSON.parse(obs.ambiguity_domains_json)) ambiguityDomains.add(d);
      } catch {
        // ignore
      }
    }
  }

  const hostnameMap = includeClients ? loadClientHostnameMap(db, controllerId) : null;
  const timeline = observations.map((o) => {
    const resolvedHostname = includeClients
      ? hostnameMap.get(o.site_id, o.client_mac) || o.client_id
      : null;
    return {
      observation_id: o.observation_id,
      observed_at_utc: o.observed_at_utc,
      evidence_type: o.evidence_type,
      evidence_source: o.evidence_source,
      confidence: o.confidence,
      is_ambiguous: Boolean(o.is_ambiguous),
      client_id: includeClients ? o.client_id : null,
      client_name: resolvedHostname,
      src_ip: includeClients ? o.src_ip : null,
      dst_ip: o.dst_ip,
      dst_port: o.dst_port,
      protocol: o.protocol,
      dns_qtype: o.dns_qtype,
      dns_ttl_sec: o.dns_ttl_sec,
      tls_version: o.tls_version,
      flow_id: o.flow_id,
      rx_bytes: Number(o.rx_bytes ?? 0),
      tx_bytes: Number(o.tx_bytes ?? 0),
    };
  });

  const clients = includeClients
    ? queryWebsiteClients(db, normDom, { from, to, siteId, controllerId, page: 1, pageSize: 25 }).rows
    : null;

  return {
    domain: normDom,
    aggregate: aggRow
      ? {
          ...aggRow,
          total_bytes: Number(aggRow.correlated_rx_bytes ?? 0) + Number(aggRow.correlated_tx_bytes ?? 0),
        }
      : {
          domain: normDom,
          site_id: siteId,
          first_seen_utc: observations.at(-1)?.observed_at_utc ?? from,
          last_seen_utc: observations[0]?.observed_at_utc ?? to,
          observation_count: observations.length,
          confirmed_flow_count: observations.filter((o) => o.evidence_type !== "DNS_OBSERVED").length,
          dns_only_count: observations.filter((o) => o.evidence_type === "DNS_OBSERVED").length,
          distinct_client_count: includeClients
            ? new Set(observations.map((o) => o.client_id).filter(Boolean)).size
            : 0,
          correlated_rx_bytes: observations.reduce((s, o) => s + Number(o.rx_bytes ?? 0), 0),
          correlated_tx_bytes: observations.reduce((s, o) => s + Number(o.tx_bytes ?? 0), 0),
          total_bytes: observations.reduce((s, o) => s + Number(o.rx_bytes ?? 0) + Number(o.tx_bytes ?? 0), 0),
          app_id: matchedRule?.app_id ?? null,
          app_name: matchedRule?.app_name ?? null,
          category_id: matchedRule?.category_id ?? null,
          category_name: matchedRule?.category_name ?? null,
          strongest_evidence: observations[0]?.evidence_type ?? "IP_ONLY",
          confidence: observations[0]?.confidence ?? "UNKNOWN",
          is_ambiguous: ambiguityDomains.size > 1,
          rule_id: matchedRule?.rule_id ?? null,
        },
    matched_rule: matchedRule ?? null,
    endpoint_ips: endpointIps,
    ambiguity_domains: [...ambiguityDomains],
    visibility_note:
      "Displays normalized hostname only. HTTPS URL paths and content remain encrypted and are never collected.",
    timeline,
    clients,
  };
}

export function queryWebsiteClients(db, rawDomain, { from, to, siteId = "all", controllerId = "ctrl-primary", page = 1, pageSize = 25 } = {}) {
  const normDom = normalizeDomain(rawDomain);
  if (!normDom) return { total: 0, page: 1, page_size: 25, rows: [] };
  const cleanPage = Math.max(1, Number(page) || 1);
  const cleanPageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (cleanPage - 1) * cleanPageSize;

  const siteFilter = siteId && siteId !== "all" ? " AND do.site_id = ?" : "";
  const params = [controllerId, normDom, from, to];
  if (siteFilter) params.push(siteId);

  const hostnameMap = loadClientHostnameMap(db, controllerId);
  const all = db
    .prepare(
      `SELECT
         COALESCE(do.client_id, do.client_mac, do.src_ip, 'unknown') AS client_id,
         MAX(do.site_id) AS site_id,
         MAX(do.client_mac) AS client_mac,
         COALESCE(MAX(do.src_ip), MAX(do.client_id)) AS fallback_name,
         MAX(do.src_ip) AS client_ip,
         MAX(do.vlan_id) AS vlan_id,
         MAX(do.network_name) AS network_name,
         MIN(do.observed_at_utc) AS first_seen_utc,
         MAX(do.observed_at_utc) AS last_seen_utc,
         COUNT(*) AS observation_count,
         SUM(CASE WHEN do.evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN 1 ELSE 0 END) AS confirmed_flow_count,
         SUM(CASE WHEN do.evidence_type = 'DNS_OBSERVED' THEN 1 ELSE 0 END) AS dns_only_count,
         SUM(COALESCE(do.rx_bytes, 0)) AS rx_bytes,
         SUM(COALESCE(do.tx_bytes, 0)) AS tx_bytes,
         MAX(do.confidence) AS confidence,
         MAX(do.evidence_type) AS strongest_evidence
       FROM domain_observations do
       WHERE do.controller_id = ?
         AND do.normalized_domain = ?
         AND do.observed_at_utc >= ?
         AND do.observed_at_utc <= ?${siteFilter}
       GROUP BY COALESCE(do.client_id, do.client_mac, do.src_ip, 'unknown')
       ORDER BY (SUM(COALESCE(do.rx_bytes, 0)) + SUM(COALESCE(do.tx_bytes, 0))) DESC, observation_count DESC`
    )
    .all(...params)
    .map((r) => ({
      ...r,
      client_name: hostnameMap.get(r.site_id, r.client_mac) || r.fallback_name || r.client_id,
      total_bytes: Number(r.rx_bytes ?? 0) + Number(r.tx_bytes ?? 0),
    }));

  return {
    total: all.length,
    page: cleanPage,
    page_size: cleanPageSize,
    rows: all.slice(offset, offset + cleanPageSize),
  };
}

export function queryClientWebsites(
  db,
  rawClientId,
  { from, to, siteId = "all", controllerId = "ctrl-primary", evidenceType = "", classification = "", page = 1, pageSize = 25 } = {}
) {
  const cleanPage = Math.max(1, Number(page) || 1);
  const cleanPageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (cleanPage - 1) * cleanPageSize;

  const clientNeedle = String(rawClientId || "").trim().toLowerCase();
  if (!clientNeedle) return null;

  // Lookup client identity via client_association or Integration clients table
  const clientRow = db
    .prepare(
      `SELECT client_id, mac, hostname, vlan_id, network_id
       FROM client_association
       WHERE controller_id = ? AND (LOWER(client_id) = ? OR LOWER(mac) = ?)
       LIMIT 1`
    )
    .get(controllerId, clientNeedle, clientNeedle);

  const canonicalMac = (clientRow?.mac || clientNeedle).toLowerCase();
  const siteFilter = siteId && siteId !== "all" ? " AND do.site_id = ?" : "";
  const clauses = [
    "do.controller_id = ?",
    "(LOWER(do.client_id) = ? OR LOWER(do.client_mac) = ?)",
    "do.observed_at_utc >= ?",
    "do.observed_at_utc <= ?",
    "do.normalized_domain != 'ambiguous'",
  ];
  const params = [controllerId, clientNeedle, canonicalMac, from, to];
  if (siteFilter) {
    clauses.push("do.site_id = ?");
    params.push(siteId);
  }
  if (evidenceType) {
    clauses.push("do.evidence_type = ?");
    params.push(evidenceType);
  }

  const customRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? AND enabled = 1")
    .all(controllerId);

  const grouped = db
    .prepare(
      `SELECT
         do.normalized_domain AS domain,
         MAX(do.site_id) AS site_id,
         MIN(do.observed_at_utc) AS first_seen_utc,
         MAX(do.observed_at_utc) AS last_seen_utc,
         COUNT(*) AS observation_count,
         SUM(CASE WHEN do.evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED') THEN 1 ELSE 0 END) AS confirmed_flow_count,
         SUM(CASE WHEN do.evidence_type = 'DNS_OBSERVED' THEN 1 ELSE 0 END) AS dns_only_count,
         SUM(COALESCE(do.rx_bytes, 0)) AS correlated_rx_bytes,
         SUM(COALESCE(do.tx_bytes, 0)) AS correlated_tx_bytes,
         MAX(da.app_id) AS app_id,
         MAX(da.app_name) AS app_name,
         MAX(da.category_id) AS category_id,
         MAX(da.category_name) AS category_name,
         MAX(da.rule_id) AS rule_id,
         MAX(do.is_ambiguous) AS is_ambiguous,
         GROUP_CONCAT(DISTINCT do.evidence_type) AS evidence_types_csv,
         GROUP_CONCAT(DISTINCT do.confidence) AS confidences_csv
       FROM domain_observations do
       LEFT JOIN domain_aggregates da
         ON da.controller_id = do.controller_id AND da.domain = do.normalized_domain AND da.site_id = do.site_id
       WHERE ${clauses.join(" AND ")}
       GROUP BY do.normalized_domain
       ORDER BY last_seen_utc DESC`
    )
    .all(...params)
    .map((r) => enrichAggregateRow(r, customRules))
    .filter((r) => {
      if (classification === "classified") return r.is_classified;
      if (classification === "unclassified") return !r.is_classified;
      return true;
    });

  return {
    client: {
      client_id: clientRow?.client_id || canonicalMac,
      mac: canonicalMac,
      name: clientRow?.hostname || canonicalMac,
      vlan_id: clientRow?.vlan_id ?? null,
    },
    total: grouped.length,
    page: cleanPage,
    page_size: cleanPageSize,
    rows: grouped.slice(offset, offset + cleanPageSize),
  };
}

export function queryUnknownTrafficSummary(db, { from, to, siteId = "all", controllerId = "ctrl-primary", includeClients = false } = {}) {
  const siteFilter = siteId && siteId !== "all" ? " AND site_id = ?" : "";
  const params = [controllerId, from, to];
  if (siteFilter) params.push(siteId);

  const reasons = db
    .prepare(
      `SELECT
         reason_code,
         COUNT(*) AS flow_count,
         SUM(rx_bytes) AS rx_bytes,
         SUM(tx_bytes) AS tx_bytes,
         SUM(rx_bytes + tx_bytes) AS total_bytes
       FROM unknown_flow_classifications
       WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteFilter}
       GROUP BY reason_code
       ORDER BY flow_count DESC`
    )
    .all(...params);

  const totalUnknownFlows = reasons.reduce((s, r) => s + Number(r.flow_count ?? 0), 0);
  const totalUnknownBytes = reasons.reduce((s, r) => s + Number(r.total_bytes ?? 0), 0);

  const topPorts = db
    .prepare(
      `SELECT
         dst_port,
         protocol,
         COUNT(*) AS flow_count,
         SUM(rx_bytes + tx_bytes) AS total_bytes,
         SUM(CASE WHEN normalized_domain IS NOT NULL THEN 1 ELSE 0 END) AS with_domain
       FROM unknown_flow_classifications
       WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteFilter}
       GROUP BY dst_port, protocol
       ORDER BY total_bytes DESC
       LIMIT 10`
    )
    .all(...params);

  const unresolvedDpi = db
    .prepare(
      `SELECT app_id, MAX(app_name) AS app_name, COUNT(*) AS flow_count, SUM(rx_bytes + tx_bytes) AS total_bytes
       FROM unknown_flow_classifications
       WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?
         AND reason_code = '${UNKNOWN_REASONS.UNKNOWN_DPI_SIGNATURE}'${siteFilter}
       GROUP BY app_id
       ORDER BY total_bytes DESC
       LIMIT 10`
    )
    .all(...params);

  const topClients = includeClients
    ? db
        .prepare(
          `SELECT
             COALESCE(client_id, 'unattributed') AS client_id,
             MAX(client_mac) AS client_mac,
             COALESCE(MAX(client_name), MAX(client_ip), 'Unattributed') AS client_name,
             COUNT(*) AS flow_count,
             SUM(rx_bytes + tx_bytes) AS total_bytes,
             SUM(CASE WHEN normalized_domain IS NOT NULL THEN 1 ELSE 0 END) AS with_domain
           FROM unknown_flow_classifications
           WHERE controller_id = ? AND observed_at_utc >= ? AND observed_at_utc <= ?${siteFilter}
           GROUP BY COALESCE(client_id, 'unattributed')
           ORDER BY total_bytes DESC
           LIMIT 10`
        )
        .all(...params)
    : null;

  return {
    total_unknown_flows: totalUnknownFlows,
    total_unknown_bytes: totalUnknownBytes,
    reasons: reasons.map((r) => ({
      ...r,
      share_pct:
        totalUnknownFlows > 0
          ? Number(((Number(r.flow_count) / totalUnknownFlows) * 100).toFixed(1))
          : 0,
    })),
    top_ports: topPorts,
    unresolved_dpi: unresolvedDpi,
    top_clients: topClients,
  };
}

export function queryUnknownTrafficFlows(
  db,
  {
    from,
    to,
    siteId = "all",
    controllerId = "ctrl-primary",
    reason = "",
    search = "",
    port = "",
    client = "",
    vlan = "",
    page = 1,
    pageSize = 25,
    maskClients = false,
  } = {}
) {
  const cleanPage = Math.max(1, Number(page) || 1);
  const cleanPageSize = Math.min(100, Math.max(1, Number(pageSize) || 25));
  const offset = (cleanPage - 1) * cleanPageSize;

  const clauses = ["controller_id = ?", "observed_at_utc >= ?", "observed_at_utc <= ?"];
  const params = [controllerId, from, to];

  if (siteId && siteId !== "all") {
    clauses.push("site_id = ?");
    params.push(siteId);
  }
  if (reason) {
    clauses.push("reason_code = ?");
    params.push(reason);
  }
  if (search) {
    const q = `%${search.trim().toLowerCase()}%`;
    clauses.push("(LOWER(COALESCE(normalized_domain,'')) LIKE ? OR dst_ip LIKE ? OR COALESCE(app_name,'') LIKE ?)");
    params.push(q, q, q);
  }
  if (port !== "" && port !== null && port !== undefined) {
    clauses.push("dst_port = ?");
    params.push(Number(port));
  }
  if (client && !maskClients) {
    const c = client.trim().toLowerCase();
    clauses.push("(LOWER(COALESCE(client_id,'')) = ? OR LOWER(COALESCE(client_mac,'')) = ? OR client_ip = ?)");
    params.push(c, c, client.trim());
  }
  if (vlan !== "" && vlan !== null && vlan !== undefined) {
    clauses.push("vlan_id = ?");
    params.push(Number(vlan));
  }

  const where = clauses.join(" AND ");
  const total = Number(
    db.prepare(`SELECT COUNT(*) AS c FROM unknown_flow_classifications WHERE ${where}`).get(...params)?.c ?? 0
  );
  const rows = db
    .prepare(
      `SELECT *
       FROM unknown_flow_classifications
       WHERE ${where}
       ORDER BY (rx_bytes + tx_bytes) DESC, observed_at_utc DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, cleanPageSize, offset)
    .map((r) => ({
      flow_id: r.flow_id,
      observed_at_utc: r.observed_at_utc,
      site_id: r.site_id,
      client_id: maskClients ? null : r.client_id,
      client_mac: maskClients ? null : r.client_mac,
      client_ip: maskClients ? null : r.client_ip,
      client_name: maskClients ? "Restricted" : r.client_name,
      vlan_id: r.vlan_id,
      network_name: r.network_name,
      reason_code: r.reason_code,
      dst_ip: r.dst_ip,
      dst_port: r.dst_port,
      protocol: r.protocol,
      app_id: r.app_id,
      app_name: r.app_name,
      normalized_domain: r.normalized_domain,
      evidence_type: r.evidence_type,
      confidence: r.confidence,
      rx_bytes: r.rx_bytes,
      tx_bytes: r.tx_bytes,
      total_bytes: Number(r.rx_bytes ?? 0) + Number(r.tx_bytes ?? 0),
    }));

  return { total, page: cleanPage, page_size: cleanPageSize, rows };
}

export function promoteVerifiedDomainRule(
  db,
  { domain, appName, categoryName = "Custom Applications", controllerId = "ctrl-primary", actor = "operator", reason = "", confirmMedium = false, backfillFn }
) {
  const existingRules = db
    .prepare("SELECT * FROM custom_application_rules WHERE controller_id = ? ORDER BY app_id ASC")
    .all(controllerId);
  const conflictCheck = detectCustomAppRuleConflicts(domain, existingRules);
  if (!conflictCheck.valid) {
    const err = new Error("Invalid domain pattern: provide a valid domain without scheme or URL path.");
    err.statusCode = 400;
    throw err;
  }
  const normDom = conflictCheck.normalized;

  if (conflictCheck.conflict === "duplicate") {
    const err = new Error(
      `Rule already exists for '${conflictCheck.conflictingRule.domain_pattern}' (${conflictCheck.conflictingRule.app_name}).`
    );
    err.statusCode = 409;
    throw err;
  }

  // Check evidence/confidence on the target domain before promotion
  const agg = db
    .prepare(
      `SELECT confidence, is_ambiguous, strongest_evidence
       FROM domain_aggregates
       WHERE controller_id = ? AND domain = ?
       ORDER BY updated_at_utc DESC
       LIMIT 1`
    )
    .get(controllerId, normDom.replace(/^\*\./, ""));

  if (agg) {
    if (agg.is_ambiguous) {
      const err = new Error(
        `Cannot promote '${normDom}' because attribution is ambiguous (multiple candidate domains share evidence).`
      );
      err.statusCode = 400;
      throw err;
    }
    if (agg.confidence === "LOW" || agg.confidence === "UNKNOWN") {
      const err = new Error(
        `Cannot auto-promote '${normDom}' with ${agg.confidence} confidence; acquire stronger DNS/TLS/flow evidence first.`
      );
      err.statusCode = 400;
      throw err;
    }
    if (agg.confidence === "MEDIUM" && !confirmMedium) {
      const err = new Error(
        `Domain '${normDom}' has MEDIUM confidence evidence; explicit manual confirmation (confirmMedium=true) is required.`
      );
      err.statusCode = 400;
      throw err;
    }
  }

  const cleanApp = String(appName || normDom).trim().slice(0, 80);
  const cleanCat = String(categoryName || "Custom Applications").trim().slice(0, 64);
  const maxRow = db
    .prepare("SELECT MAX(app_id) AS m FROM custom_application_rules WHERE controller_id = ?")
    .get(controllerId);
  const appId = Math.max(9001, Number(maxRow?.m ?? 9000) + 1);
  const nowIso = new Date().toISOString();

  const insertInfo = db
    .prepare(
      `INSERT INTO custom_application_rules
         (controller_id, domain_pattern, app_id, app_name, category_id, category_name, enabled, created_at_utc)
       VALUES (?, ?, ?, ?, 900, ?, 1, ?)`
    )
    .run(controllerId, normDom, appId, cleanApp, cleanCat, nowIso);

  const createdRule = db
    .prepare("SELECT * FROM custom_application_rules WHERE rule_id = ?")
    .get(insertInfo.lastInsertRowid);

  // Append-only governance audit entry
  db.prepare(
    `INSERT INTO rule_audit_log
       (controller_id, actor, action, domain_pattern, before_json, after_json, reason, created_at_utc)
     VALUES (?, ?, 'rule_promoted', ?, NULL, ?, ?, ?)`
  ).run(
    controllerId,
    String(actor || "operator").slice(0, 64),
    normDom,
    JSON.stringify({
      rule: createdRule,
      evidence_confidence: agg?.confidence ?? null,
      strongest_evidence: agg?.strongest_evidence ?? null,
      conflict_warning: conflictCheck.conflict,
    }),
    String(reason || "Promoted verified domain from Websites & Domains").slice(0, 240),
    nowIso
  );

  const reclassifiedFlows = backfillFn ? backfillFn() : 0;
  return {
    rule: createdRule,
    reclassified_flows: reclassifiedFlows,
    precedence_note:
      "Rules apply prospectively on flow sync and explicitly reclassified matching historical flows via backfill; exact hostnames take precedence over wildcard/subdomain patterns.",
    conflict_warning: conflictCheck.conflict
      ? { type: conflictCheck.conflict, existing_rule: conflictCheck.conflictingRule }
      : null,
  };
}

export function queryDomainVisibilityDiagnostics(
  db,
  { controllerId = "ctrl-primary", dnsIngestor = null, packetCapture = null } = {}
) {
  const obsCount = Number(db.prepare("SELECT COUNT(*) AS c FROM domain_observations WHERE controller_id = ?").get(controllerId)?.c ?? 0);
  const aggCount = Number(db.prepare("SELECT COUNT(*) AS c FROM domain_aggregates WHERE controller_id = ?").get(controllerId)?.c ?? 0);
  const unkCount = Number(db.prepare("SELECT COUNT(*) AS c FROM unknown_flow_classifications WHERE controller_id = ?").get(controllerId)?.c ?? 0);
  const ipHistCount = Number(db.prepare("SELECT COUNT(*) AS c FROM client_ip_history WHERE controller_id = ?").get(controllerId)?.c ?? 0);
  const ruleAuditCount = Number(db.prepare("SELECT COUNT(*) AS c FROM rule_audit_log WHERE controller_id = ?").get(controllerId)?.c ?? 0);

  const obsBreakdown = db
    .prepare(
      `SELECT evidence_type, COUNT(*) AS count
       FROM domain_observations
       WHERE controller_id = ?
       GROUP BY evidence_type`
    )
    .all(controllerId);

  const unmatchedDnsCount = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS c
         FROM domain_observations d
         WHERE d.controller_id = ?
           AND d.evidence_type = 'DNS_OBSERVED'
           AND NOT EXISTS (
             SELECT 1 FROM domain_observations f
             WHERE f.controller_id = d.controller_id
               AND f.normalized_domain = d.normalized_domain
               AND f.evidence_type IN ('FLOW_CONFIRMED', 'TLS_SNI_OBSERVED', 'HTTP_HOST_OBSERVED')
           )`
      )
      .get(controllerId)?.c ?? 0
  );

  const ambiguousCount = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM unknown_flow_classifications
         WHERE controller_id = ? AND reason_code = '${UNKNOWN_REASONS.AMBIGUOUS_DOMAIN_MATCH}'`
      )
      .get(controllerId)?.c ?? 0
  );
  const ipMissCount = Number(
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM unknown_flow_classifications
         WHERE controller_id = ? AND reason_code = '${UNKNOWN_REASONS.INSUFFICIENT_CLIENT_ATTRIBUTION}'`
      )
      .get(controllerId)?.c ?? 0
  );

  const dnsRuns = db
    .prepare("SELECT * FROM dns_ingestion_runs WHERE controller_id = ? ORDER BY started_at_utc DESC LIMIT 10")
    .all(controllerId);

  const pcapSessions = Number(db.prepare("SELECT COUNT(*) AS c FROM packet_capture_sessions WHERE controller_id = ?").get(controllerId)?.c ?? 0);
  const pcapMeta = Number(
    db
      .prepare(
        "SELECT COUNT(*) AS c FROM packet_metadata WHERE controller_id = ? AND (UPPER(protocol) IN ('DNS','HTTP') OR UPPER(protocol) LIKE 'TLS%')"
      )
      .get(controllerId)?.c ?? 0
  );

  return {
    counts: {
      domain_observations: obsCount,
      domain_aggregates: aggCount,
      unknown_flow_classifications: unkCount,
      client_ip_history: ipHistCount,
      rule_audit_events: ruleAuditCount,
      unmatched_dns_observations: unmatchedDnsCount,
      ambiguous_flows: ambiguousCount,
      ip_attribution_misses: ipMissCount,
    },
    evidence_breakdown: obsBreakdown,
    dns_source: {
      configured: Boolean(dnsIngestor?.isConfigured?.()),
      resolver_type: dnsIngestor?.resolverType ?? "none",
      running: Boolean(dnsIngestor?.running),
      last_run: dnsIngestor?.lastRun ?? dnsRuns[0] ?? null,
      recent_runs: dnsRuns,
    },
    packet_metadata_source: {
      sessions: pcapSessions,
      indexed_dns_tls_http_frames: pcapMeta,
      capture_dir_configured: Boolean(packetCapture),
    },
    retention: {
      domain_observations_days: Number(process.env.DOMAIN_OBSERVATION_RETENTION_DAYS || 30),
      client_ip_history_days: Number(process.env.IP_HISTORY_RETENTION_DAYS || 90),
    },
    visibility_limitations: [
      "HTTPS URL paths and response payloads are encrypted and not collected.",
      "DoH (DNS over HTTPS), DoT (DNS over TLS), ECH (Encrypted Client Hello), VPN tunnels, and hardware-offloaded traffic prevent domain visibility when metadata is unavailable.",
      "Shared CDN/cloud IPs hosting multiple domains are classified as ambiguous rather than guessed.",
    ],
  };
}
