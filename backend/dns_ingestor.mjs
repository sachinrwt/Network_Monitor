import { retryWithBackoff } from "./collector.mjs";
import {
  CONFIDENCE_LEVELS,
  deterministicObservationId,
  EVIDENCE_TYPES,
  resolveClientByIpAtTime,
} from "./domain_visibility.mjs";
import { normalizeDomain } from "./traffic.mjs";

function parseDnsAnswers(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((a) => (typeof a === "string" ? a : a?.value ?? a?.ip ?? null))
      .filter((v) => typeof v === "string" && /^[0-9a-fA-F:.]+$/.test(v));
  }
  return [];
}

/**
 * Normalize query log items from AdGuard Home (/control/querylog) or generic JSON DNS log adapters.
 */
export function normalizeDnsQueryRecord(raw, { sourceName = "dns_resolver_adapter", siteId = "default" } = {}) {
  const qnameRaw = raw?.question?.name ?? raw?.qname ?? raw?.domain ?? raw?.query_name;
  const normalizedDomain = normalizeDomain(qnameRaw);
  if (!normalizedDomain) return null;

  const tsRaw = raw?.time ?? raw?.timestamp ?? raw?.observed_at_utc;
  const tsDate = tsRaw ? new Date(tsRaw) : null;
  if (!tsDate || Number.isNaN(tsDate.getTime())) return null;
  const observedAtUtc = tsDate.toISOString();

  const srcIp = raw?.client ?? raw?.client_ip ?? raw?.src_ip ? String(raw?.client ?? raw?.client_ip ?? raw?.src_ip) : null;
  const qtype = raw?.question?.type ?? raw?.qtype ?? "A";
  const rcodeRaw = raw?.status ?? raw?.rcode ?? null;
  const rcode = typeof rcodeRaw === "number" ? rcodeRaw : rcodeRaw === "NOERROR" ? 0 : null;
  const answers = parseDnsAnswers(raw?.answer ?? raw?.answers);
  const ttlCandidates = Array.isArray(raw?.answer)
    ? raw.answer.map((a) => Number(a?.ttl)).filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const ttlSec =
    ttlCandidates.length > 0
      ? Math.min(...ttlCandidates)
      : Number.isFinite(Number(raw?.ttl))
        ? Number(raw.ttl)
        : null;

  const eventKey = raw?.id ?? `${observedAtUtc}|${srcIp || ""}|${normalizedDomain}|${qtype}`;
  return {
    observation_id: deterministicObservationId([sourceName, eventKey]),
    normalized_domain: normalizedDomain,
    raw_domain: String(qnameRaw),
    evidence_type: EVIDENCE_TYPES.DNS_OBSERVED,
    evidence_source: sourceName,
    observed_at_utc: observedAtUtc,
    src_ip: srcIp,
    site_id: raw?.site_id || siteId,
    dns_qtype: String(qtype).slice(0, 16),
    dns_rcode: rcode,
    dns_answers: answers,
    dns_ttl_sec: ttlSec,
    decoder_version: "dns_adapter_v1",
  };
}

export class DnsResolverIngestor {
  constructor({
    store,
    controllerId = "ctrl-primary",
    resolverUrl = "",
    resolverType = "adguard",
    username = "",
    password = "",
    token = "",
    siteId = "default",
    fetchFn = fetch,
    intervalSec = 60,
    now = () => new Date(),
  }) {
    this.store = store;
    this.controllerId = controllerId;
    this.resolverUrl = String(resolverUrl || "").trim();
    this.resolverType = String(resolverType || "adguard").toLowerCase();
    this.username = String(username || "");
    this.password = String(password || "");
    this.token = String(token || "");
    this.siteId = siteId || "default";
    this.fetchFn = fetchFn;
    this.intervalSec = intervalSec;
    this.now = now;
    this.timer = null;
    this.running = false;
    this.lastRun = null;
  }

  isConfigured() {
    return Boolean(this.resolverUrl);
  }

  start() {
    if (this.running || !this.isConfigured()) return;
    this.running = true;
    void this.syncOnce();
    this.timer = setInterval(() => void this.syncOnce(), this.intervalSec * 1000);
  }

  stop() {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async syncOnce() {
    const startedAt = this.now().toISOString();
    if (!this.isConfigured()) {
      const summary = {
        status: "not_configured",
        source_name: this.resolverType,
        started_at_utc: startedAt,
        finished_at_utc: startedAt,
        events_received: 0,
        events_deduplicated: 0,
        events_rejected: 0,
        error_message: null,
      };
      this.lastRun = summary;
      return summary;
    }

    const runId = this.store.db
      .prepare(
        "INSERT INTO dns_ingestion_runs (controller_id, source_name, started_at_utc, status) VALUES (?, ?, ?, 'running')"
      )
      .run(this.controllerId, this.resolverType, startedAt).lastInsertRowid;

    try {
      const headers = { Accept: "application/json" };
      if (this.token) {
        headers.Authorization = `Bearer ${this.token}`;
      } else if (this.username) {
        headers.Authorization = `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`;
      }

      const { value: rawItems } = await retryWithBackoff(
        async () => {
          const res = await this.fetchFn(this.resolverUrl, { headers });
          if (!res.ok) {
            const err = new Error(`DNS resolver endpoint returned HTTP ${res.status}`);
            err.statusCode = res.status;
            throw err;
          }
          const body = await res.json();
          if (Array.isArray(body)) return body;
          if (Array.isArray(body?.data)) return body.data;
          if (Array.isArray(body?.queries)) return body.queries;
          return [];
        },
        { maxRetries: 2, baseDelayMs: 250 }
      );

      let received = rawItems.length;
      let inserted = 0;
      let deduplicated = 0;
      let rejected = 0;

      const insertStmt = this.store.db.prepare(`
        INSERT OR IGNORE INTO domain_observations
          (controller_id, observation_id, normalized_domain, raw_domain, evidence_type, evidence_source,
           observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol,
           site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json,
           dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json,
           rx_bytes, tx_bytes, decoder_version, created_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 53, 'DNS', ?, NULL, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 0, 0, ?, ?)
      `);

      const nowIso = this.now().toISOString();
      this.store.db.exec("BEGIN IMMEDIATE;");
      try {
        for (const item of rawItems) {
          const norm = normalizeDnsQueryRecord(item, {
            sourceName: this.resolverType,
            siteId: this.siteId,
          });
          if (!norm) {
            rejected += 1;
            continue;
          }
          const resolvedClient = resolveClientByIpAtTime(this.store.db, {
            ip: norm.src_ip,
            siteId: norm.site_id,
            controllerId: this.controllerId,
            observedAtIso: norm.observed_at_utc,
          });
          const res = insertStmt.run(
            this.controllerId,
            norm.observation_id,
            norm.normalized_domain,
            norm.raw_domain,
            norm.evidence_type,
            norm.evidence_source,
            norm.observed_at_utc,
            resolvedClient.clientId,
            resolvedClient.mac,
            norm.src_ip,
            norm.dns_answers[0] ?? null,
            norm.site_id,
            norm.dns_qtype,
            norm.dns_rcode,
            norm.dns_answers.length > 0 ? JSON.stringify(norm.dns_answers) : null,
            norm.dns_ttl_sec,
            resolvedClient.clientId ? CONFIDENCE_LEVELS.MEDIUM : CONFIDENCE_LEVELS.LOW,
            resolvedClient.ambiguous ? 1 : 0,
            norm.decoder_version,
            nowIso
          );
          if (res.changes > 0) inserted += 1;
          else deduplicated += 1;
        }
        this.store.db.exec("COMMIT;");
      } catch (err) {
        this.store.db.exec("ROLLBACK;");
        throw err;
      }

      const finishedAt = this.now().toISOString();
      this.store.db
        .prepare(
          `UPDATE dns_ingestion_runs
           SET finished_at_utc = ?, status = 'ok', events_received = ?,
               events_deduplicated = ?, events_rejected = ?
           WHERE run_id = ?`
        )
        .run(finishedAt, received, deduplicated, rejected, runId);

      const summary = {
        status: "ok",
        source_name: this.resolverType,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        events_received: received,
        events_inserted: inserted,
        events_deduplicated: deduplicated,
        events_rejected: rejected,
        error_message: null,
      };
      this.lastRun = summary;
      return summary;
    } catch (err) {
      const finishedAt = this.now().toISOString();
      const errMsg = err?.message || "DNS resolver sync failed";
      this.store.db
        .prepare(
          `UPDATE dns_ingestion_runs
           SET finished_at_utc = ?, status = 'failed', error_message = ?
           WHERE run_id = ?`
        )
        .run(finishedAt, errMsg, runId);
      const summary = {
        status: "failed",
        source_name: this.resolverType,
        started_at_utc: startedAt,
        finished_at_utc: finishedAt,
        events_received: 0,
        events_deduplicated: 0,
        events_rejected: 0,
        error_message: errMsg,
      };
      this.lastRun = summary;
      return summary;
    }
  }
}
