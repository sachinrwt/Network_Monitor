import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { HistoryStore } from "../db/sqlite_store.mjs";
import { DnsResolverIngestor, normalizeDnsQueryRecord } from "../dns_ingestor.mjs";
import {
  classifyFlowWithEvidence,
  CONFIDENCE_LEVELS,
  EVIDENCE_TYPES,
  resolveClientByIpAtTime,
  UNKNOWN_REASONS,
  upsertClientIpHistoryBatch,
} from "../domain_visibility.mjs";
import { createRequestHandler } from "../server.mjs";
import {
  detectCustomAppRuleConflicts,
  matchCustomAppRule,
  normalizeDomain,
} from "../traffic.mjs";

function startTestServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

test("Domain normalization, rule precedence (exact > specific > wildcard), and conflict checks", () => {
  assert.equal(normalizeDomain("  Sub.Example.COM. "), "sub.example.com");
  assert.equal(normalizeDomain("*.CDN.Example.com."), "*.cdn.example.com");
  assert.equal(normalizeDomain("bücher.example"), "xn--bcher-kva.example");
  assert.equal(normalizeDomain("https://example.com/path"), null);
  assert.equal(normalizeDomain("example.com/login"), null);
  assert.equal(normalizeDomain("172.17.30.1"), null);

  const rules = [
    { rule_id: 2, domain_pattern: "api.example.com", app_name: "Specific Prefix App", enabled: 1 },
    { rule_id: 3, domain_pattern: "v2.api.example.com", app_name: "Exact Host App", enabled: 1 },
  ];
  assert.equal(matchCustomAppRule("v2.api.example.com", rules)?.rule_id, 3);
  assert.equal(matchCustomAppRule("sub.api.example.com", rules)?.rule_id, 2);

  assert.equal(detectCustomAppRuleConflicts("api.example.com", rules).conflict, "duplicate");
  assert.equal(
    detectCustomAppRuleConflicts("new.api.example.com", rules).conflict,
    "covered_by_broader_rule"
  );
  assert.equal(
    detectCustomAppRuleConflicts("example.com", rules).conflict,
    "overlaps_more_specific_rule"
  );
  assert.equal(detectCustomAppRuleConflicts("fresh-app.org", rules).conflict, null);
  assert.equal(
    matchCustomAppRule("other.example.org", [
      { rule_id: 4, domain_pattern: "*.example.org", app_name: "Wildcard", enabled: 1 },
      { rule_id: 5, domain_pattern: "app.example.org", app_name: "Specific", enabled: 1 },
    ])?.rule_id,
    4
  );
});

test("Client IP history resolves DHCP reassignments over time and flags overlapping ambiguity", () => {
  const store = new HistoryStore(":memory:");
  try {
    upsertClientIpHistoryBatch(store.db, [
      {
        client_id: "aa:bb:cc:dd:ee:01",
        mac: "aa:bb:cc:dd:ee:01",
        ip_address: "10.10.20.50",
        site_id: "default",
        observed_at_utc: "2026-12-14T08:00:00.000Z",
      },
      {
        client_id: "aa:bb:cc:dd:ee:01",
        mac: "aa:bb:cc:dd:ee:01",
        ip_address: "10.10.20.50",
        site_id: "default",
        observed_at_utc: "2026-12-14T09:45:00.000Z",
      },
      {
        client_id: "aa:bb:cc:dd:ee:02",
        mac: "aa:bb:cc:dd:ee:02",
        ip_address: "10.10.20.50",
        site_id: "default",
        observed_at_utc: "2026-12-14T10:00:00.000Z",
      },
    ]);

    // At 08:30 before client 02 leased the IP, only client 01 existed -> resolves uniquely
    const early = resolveClientByIpAtTime(store.db, {
      ip: "10.10.20.50",
      siteId: "default",
      observedAtIso: "2026-12-14T08:30:00.000Z",
    });
    assert.equal(early.clientId, "aa:bb:cc:dd:ee:01");
    assert.equal(early.ambiguous, false);

    // At 10:15 both leases (09:45 and 10:00) fall within grace -> flags ambiguity rather than guessing
    const overlap = resolveClientByIpAtTime(store.db, {
      ip: "10.10.20.50",
      siteId: "default",
      observedAtIso: "2026-12-14T10:15:00.000Z",
    });
    assert.equal(overlap.ambiguous, true);
    assert.equal(overlap.clientId, null);

    // At 12:30 after client 01 aged past grace window -> client 02 resolves cleanly if updated
    upsertClientIpHistoryBatch(store.db, [
      {
        client_id: "aa:bb:cc:dd:ee:02",
        mac: "aa:bb:cc:dd:ee:02",
        ip_address: "10.10.20.50",
        site_id: "default",
        observed_at_utc: "2026-12-14T12:15:00.000Z",
      },
    ]);
    const late = resolveClientByIpAtTime(store.db, {
      ip: "10.10.20.50",
      siteId: "default",
      observedAtIso: "2026-12-14T12:30:00.000Z",
    });
    assert.equal(late.clientId, "aa:bb:cc:dd:ee:02");
    assert.equal(late.ambiguous, false);
  } finally {
    store.close();
  }
});

test("Evidence precedence, DNS-to-flow correlation, shared-CDN ambiguity, unknown taxonomy, retention, and immutable audit triggers", async () => {
  const store = new HistoryStore(":memory:");
  try {
    const baseMs = Date.now() - 600_000;
    const ts = (offsetSec) => new Date(baseMs + offsetSec * 1000).toISOString();

    upsertClientIpHistoryBatch(store.db, [
      {
        client_id: "11:22:33:44:55:01",
        mac: "11:22:33:44:55:01",
        ip_address: "172.17.28.10",
        site_id: "default",
        observed_at_utc: ts(0),
      },
      {
        client_id: "11:22:33:44:55:02",
        mac: "11:22:33:44:55:02",
        ip_address: "172.17.28.11",
        site_id: "default",
        observed_at_utc: ts(0),
      },
    ]);

    // 1. Modular DNS resolver ingestor (deterministic fixtures: AdGuard payload + dedup + failure/recovery)
    let failDns = true;
    const dnsPayload = {
      data: [
        {
          id: "q-1",
          time: ts(60),
          client: "172.17.28.10",
          question: { name: "portal.hospital.org", type: "A" },
          answer: [{ type: "A", value: "203.0.113.10", ttl: 300 }],
          status: "NOERROR",
        },
        // Two domains returning same CDN IP 198.51.100.77 for client .11 -> AMBIGUOUS
        {
          id: "q-2",
          time: ts(65),
          client: "172.17.28.11",
          question: { name: "cdn-alpha.example.net", type: "A" },
          answer: [{ type: "A", value: "198.51.100.77", ttl: 300 }],
          status: "NOERROR",
        },
        {
          id: "q-3",
          time: ts(70),
          client: "172.17.28.11",
          question: { name: "cdn-beta.example.net", type: "A" },
          answer: [{ type: "A", value: "198.51.100.77", ttl: 300 }],
          status: "NOERROR",
        },
        // DNS-only domain without any flow
        {
          id: "q-4",
          time: ts(120),
          client: "172.17.28.10",
          question: { name: "lookup-only.example.org", type: "A" },
          answer: [{ type: "A", value: "203.0.113.99", ttl: 300 }],
          status: "NOERROR",
        },
      ],
    };

    const ingestor = new DnsResolverIngestor({
      store,
      resolverUrl: "http://dns.local/control/querylog",
      resolverType: "adguard",
      fetchFn: async () => {
        if (failDns) return { ok: false, status: 502 };
        return { ok: true, status: 200, json: async () => dnsPayload };
      },
    });

    const failedRun = await ingestor.syncOnce();
    assert.equal(failedRun.status, "failed");

    failDns = false;
    const okRun = await ingestor.syncOnce();
    assert.equal(okRun.status, "ok");
    assert.equal(okRun.events_inserted, 4);

    // Second run deduplicates identically
    const dedupRun = await ingestor.syncOnce();
    assert.equal(dedupRun.events_deduplicated, 4);

    // Verify record normalization standalone
    const badNorm = normalizeDnsQueryRecord({ question: { name: "https://bad/path" } });
    assert.equal(badNorm, null);

    // 2. Insert representative flows exercising all 6 unknown reasons + DNS correlation
    store.insertTrafficFlows([
      // Correlated unambiguous DNS A match (203.0.113.10 within 300s TTL) -> FLOW_CONFIRMED / HIGH
      {
        flow_id: "f-dns-corr",
        site_id: "default",
        observed_at_utc: ts(90),
        protocol: "TCP",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.28.10",
        dst_ip: "203.0.113.10",
        dst_port: 443,
        dst_domain: null,
        app_id: null,
        app_name: null,
        rx_bytes: 5_000_000,
        tx_bytes: 500_000,
      },
      // Shared CDN IP (198.51.100.77) without SNI -> AMBIGUOUS_DOMAIN_MATCH / LOW
      {
        flow_id: "f-ambiguous",
        site_id: "default",
        observed_at_utc: ts(100),
        protocol: "TCP",
        client_mac: "11:22:33:44:55:02",
        client_ip: "172.17.28.11",
        dst_ip: "198.51.100.77",
        dst_port: 443,
        dst_domain: null,
        app_id: null,
        app_name: null,
        rx_bytes: 2_000_000,
        tx_bytes: 200_000,
      },
      // Direct UniFi domain hint with no DPI app -> UNKNOWN_APPLICATION_DOMAIN_KNOWN / HIGH
      {
        flow_id: "f-dom-known",
        site_id: "default",
        observed_at_utc: ts(180),
        protocol: "UDP",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.28.10",
        dst_ip: "198.51.100.12",
        dst_port: 443,
        dst_domain: "pacs.clinic.org",
        app_id: null,
        app_name: null,
        rx_bytes: 12_000_000,
        tx_bytes: 1_000_000,
      },
      // Generic TLS with ECH/no SNI -> ENCRYPTED_OR_UNOBSERVED / UNKNOWN
      {
        flow_id: "f-encrypted",
        site_id: "default",
        observed_at_utc: ts(190),
        protocol: "TCP",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.28.10",
        dst_ip: "203.0.113.55",
        dst_port: 443,
        dst_domain: null,
        app_id: 185,
        app_name: "SSL/TLS",
        rx_bytes: 3_000_000,
        tx_bytes: 300_000,
      },
      // IP-only flow without domain/app -> UNKNOWN_DOMAIN_FLOW_ONLY
      {
        flow_id: "f-ip-only",
        site_id: "default",
        observed_at_utc: ts(200),
        protocol: "TCP",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.28.10",
        dst_ip: "203.0.113.88",
        dst_port: 7680,
        dst_domain: null,
        app_id: null,
        app_name: null,
        rx_bytes: 4_000_000,
        tx_bytes: 100_000,
      },
      // Unresolved DPI App #999 -> UNKNOWN_DPI_SIGNATURE
      {
        flow_id: "f-dpi-unres",
        site_id: "default",
        observed_at_utc: ts(210),
        protocol: "TCP",
        client_mac: "11:22:33:44:55:01",
        client_ip: "172.17.28.10",
        dst_ip: "203.0.113.44",
        dst_port: 8443,
        dst_domain: null,
        app_id: 999,
        app_name: "App #999",
        rx_bytes: 1_000_000,
        tx_bytes: 50_000,
      },
      // No MAC & unknown IP history -> INSUFFICIENT_CLIENT_ATTRIBUTION
      {
        flow_id: "f-no-client",
        site_id: "default",
        observed_at_utc: ts(220),
        protocol: "TCP",
        client_mac: null,
        client_ip: "10.99.99.99",
        dst_ip: "203.0.113.200",
        dst_port: 8080,
        dst_domain: null,
        app_id: null,
        app_name: null,
        rx_bytes: 800_000,
        tx_bytes: 40_000,
      },
    ]);

    const summary = store.queryWebsitesSummary({
      from: ts(-60),
      to: ts(600),
      siteId: "all",
    });
    assert.equal(summary.observed_domains, 5); // portal, cdn-alpha, cdn-beta, lookup-only, pacs.clinic.org
    assert.equal(summary.flow_confirmed_domains, 2); // portal.hospital.org + pacs.clinic.org
    assert.equal(summary.dns_only_domains, 3); // cdn-alpha, cdn-beta, lookup-only (never flow-confirmed!)

    const unknownSum = store.queryUnknownTrafficSummary({
      from: ts(-60),
      to: ts(600),
      siteId: "all",
      includeClients: true,
    });
    const reasonSet = new Set(unknownSum.reasons.map((r) => r.reason_code));
    assert.equal(reasonSet.has(UNKNOWN_REASONS.UNKNOWN_APPLICATION_DOMAIN_KNOWN), true);
    assert.equal(reasonSet.has(UNKNOWN_REASONS.AMBIGUOUS_DOMAIN_MATCH), true);
    assert.equal(reasonSet.has(UNKNOWN_REASONS.ENCRYPTED_OR_UNOBSERVED), true);
    assert.equal(reasonSet.has(UNKNOWN_REASONS.UNKNOWN_DOMAIN_FLOW_ONLY), true);
    assert.equal(reasonSet.has(UNKNOWN_REASONS.UNKNOWN_DPI_SIGNATURE), true);
    assert.equal(reasonSet.has(UNKNOWN_REASONS.INSUFFICIENT_CLIENT_ATTRIBUTION), true);

    // HTTP API & RBAC checks
    const handler = createRequestHandler({ store, collector: null, dnsIngestor: ingestor, allowLegacyHeaderAuthForTests: true });
    const { server, baseUrl } = await startTestServer(handler);
    try {
      // Viewer blocked from per-client and promotion routes, and masked in unknown flows
      const rViewerClient = await fetch(`${baseUrl}/api/v1/clients/11:22:33:44:55:01/websites?range=24h`, {
        headers: { "X-User-Role": "viewer" },
      });
      assert.equal(rViewerClient.status, 403);

      const rViewerDomClients = await fetch(`${baseUrl}/api/v1/websites/portal.hospital.org/clients?range=24h`, {
        headers: { "X-User-Role": "viewer" },
      });
      assert.equal(rViewerDomClients.status, 403);

      const rViewerPromote = await fetch(`${baseUrl}/api/v1/websites/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Role": "viewer" },
        body: JSON.stringify({ domain: "pacs.clinic.org", app_name: "PACS Portal" }),
      });
      assert.equal(rViewerPromote.status, 403);

      const rViewerUnknown = await fetch(`${baseUrl}/api/v1/traffic/unknown?range=24h`, {
        headers: { "X-User-Role": "viewer" },
      });
      assert.equal(rViewerUnknown.status, 200);
      const viewerUnknownJson = await rViewerUnknown.json();
      assert.equal(viewerUnknownJson.data.rows.every((r) => r.client_id === null && r.client_name === "Restricted"), true);

      // Investigator can promote HIGH confidence domain pacs.clinic.org, fails LOW lookup/ambiguous
      const rLowPromote = await fetch(`${baseUrl}/api/v1/websites/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Role": "investigator" },
        body: JSON.stringify({ domain: "lookup-only.example.org", app_name: "Should Require Confirm" }),
      });
      assert.equal(rLowPromote.status, 400); // MEDIUM DNS-only requires explicit confirmMedium=true

      const rPromoteOk = await fetch(`${baseUrl}/api/v1/websites/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Role": "investigator", "X-Actor-Name": "alice" },
        body: JSON.stringify({ domain: "pacs.clinic.org", app_name: "Clinic PACS", category_name: "Healthcare" }),
      });
      assert.equal(rPromoteOk.status, 201);
      const promoJson = await rPromoteOk.json();
      assert.equal(promoJson.data.reclassified_flows >= 1, true);

      // Duplicate promotion blocked with 409
      const rDup = await fetch(`${baseUrl}/api/v1/websites/rules`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-User-Role": "investigator" },
        body: JSON.stringify({ domain: "pacs.clinic.org", app_name: "Clinic PACS" }),
      });
      assert.equal(rDup.status, 409);

      // Audit trigger prevents UPDATE or DELETE on rule_audit_log
      assert.throws(() => {
        store.db.prepare("UPDATE rule_audit_log SET actor = 'tamper'").run();
      }, /append-only/);
      assert.throws(() => {
        store.db.prepare("DELETE FROM rule_audit_log").run();
      }, /append-only/);

      // Precedence test helper direct check: HTTP_HOST > TLS_SNI > FLOW
      const prec = classifyFlowWithEvidence(
        { dst_domain: "lower.example.com", app_id: null, client_mac: "11:22:33:44:55:01" },
        {
          httpHostObs: { normalized_domain: "http-winner.example.com", evidence_source: "pcap_http_host" },
          tlsSniObs: { normalized_domain: "sni.example.com", evidence_source: "pcap_tls_sni" },
        }
      );
      assert.equal(prec.normalizedDomain, "http-winner.example.com");
      assert.equal(prec.evidenceType, EVIDENCE_TYPES.HTTP_HOST_OBSERVED);
      assert.equal(prec.confidence, CONFIDENCE_LEVELS.HIGH);

      // Client history distinguishes DNS-only from Flow-confirmed
      const rClientWeb = await fetch(`${baseUrl}/api/v1/clients/11:22:33:44:55:01/websites?range=24h`, {
        headers: { "X-User-Role": "investigator" },
      });
      assert.equal(rClientWeb.status, 200);
      const clientWebJson = await rClientWeb.json();
      const lookupRow = clientWebJson.data.rows.find((r) => r.domain === "lookup-only.example.org");
      assert.equal(lookupRow.confirmed_flow_count, 0);
      assert.equal(lookupRow.dns_only_count, 1);

      // Diagnostics reflects health & unmatched DNS count
      const rDiag = await fetch(`${baseUrl}/api/v1/diagnostics/domain-visibility`, {
        headers: { "X-User-Role": "investigator" },
      });
      assert.equal(rDiag.status, 200);
      const diagJson = await rDiag.json();
      assert.equal(diagJson.data.dns_source.resolver_type, "adguard");
      assert.equal(diagJson.data.counts.unmatched_dns_observations >= 1, true);
    } finally {
      server.close();
    }

    // Retention prune clears old observations and rebuilds aggregates cleanly
    const pruned = store.pruneDomainVisibility({ observationRetentionDays: 0, nowMs: Date.now() + 86400_000 });
    assert.equal(pruned.obsDeleted >= 1, true);
    assert.equal(store.db.prepare("SELECT COUNT(*) c FROM domain_aggregates").get().c, 0);
  } finally {
    store.close();
  }
});

test("Populated DB migration upgrade from 008 to 009 preserves rows and backfills domain visibility", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "unifi-p11-mig-"));
  const dbPath = path.join(tmpDir, "legacy.db");
  const migDir = path.resolve(import.meta.dirname, "../db/migrations");
  const nowIso = new Date().toISOString();

  try {
    // 1. Seed a legacy DB with migrations 001..008 only + realistic populated flow/client data
    const legacyDb = new DatabaseSync(dbPath);
    const legacyFiles = [
      "001_sqlite_schema.sql",
      "002_phase4_traffic_schema.sql",
      "003_phase5_inventory.sql",
      "004_phase6_flows_alerts.sql",
      "005_phase7_packets.sql",
      "006_phase8_security.sql",
      "007_custom_app_rules.sql",
      "008_phase10_1_rollups_and_indexes.sql",
    ];
    for (const f of legacyFiles) {
      legacyDb.exec(fs.readFileSync(path.join(migDir, f), "utf8"));
      legacyDb
        .prepare("INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)")
        .run(f.replace(".sql", ""), nowIso);
    }

    legacyDb
      .prepare(
        `INSERT INTO traffic_flows (
          flow_id, site_id, observed_at_utc, client_mac, client_ip, dst_ip, dst_domain,
          rx_bytes, tx_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run("mig-flow-1", "default", nowIso, "aa:11:22:33:44:55", "10.10.0.50", "198.51.100.10", "legacy-portal.hospital.org", 500000, 120000);
    legacyDb
      .prepare(
        `INSERT INTO traffic_flows (
          flow_id, site_id, observed_at_utc, client_mac, client_ip, dst_ip, dst_port,
          rx_bytes, tx_bytes
        ) VALUES (?, ?, ?, ?, ?, ?, 7680, ?, ?)`
      )
      .run("mig-flow-2", "default", nowIso, "aa:11:22:33:44:55", "10.10.0.50", "10.10.0.51", 400000, 50000);
    legacyDb.close();

    // 2. Open with full HistoryStore -> runs 009 migration safely on populated tables
    const store = new HistoryStore(dbPath);
    try {
      const applied009 = store.db
        .prepare("SELECT version FROM schema_migrations WHERE version = '009_phase11_domain_visibility'")
        .get();
      assert.ok(applied009);

      // Existing flows remain untouched and backfill builds observations, aggregates, and unknown classifications
      assert.equal(store.db.prepare("SELECT COUNT(*) c FROM traffic_flows").get().c, 2);
      const syncResult = store.syncDomainVisibility({ maxFlows: 100 });
      assert.equal(syncResult.processedFlows, 2);
      assert.equal(store.db.prepare("SELECT COUNT(*) c FROM domain_aggregates WHERE domain = 'legacy-portal.hospital.org'").get().c, 1);
      assert.equal(store.db.prepare("SELECT COUNT(*) c FROM unknown_flow_classifications").get().c, 2);
    } finally {
      store.close();
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows SQLite WAL handle release may lag briefly in temp dirs
    }
  }
});
