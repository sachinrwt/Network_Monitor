# Phase 11 Specification — Unknown Application Analysis & Website Visibility

**Project:** UniFi Network Monitor  
**Primary Areas:** Evidence & Attribution Engine, Domain & DNS Ingestion, Unknown Flow Classification, Websites & Domains UI, Rule Promotion Governance

---

## 1. Objective & Explicit Limitations

Provide evidence-based, per-client domain visibility and explain why retained traffic remains **Unknown** or **Unclassified**, while surfacing visibility gaps and allowing authorized promotion of high-confidence domains into `custom_application_rules`.

**Explicit limitation:** Complete identification of all visited websites or full URL paths is technically impossible without payload/TLS interception (explicitly excluded). HTTPS URL paths and content remain encrypted; DoH, DoT, ECH, VPNs, hardware offload, and external resolvers prevent domain attribution in affected flows and are displayed honestly as visibility gaps (`ENCRYPTED_OR_UNOBSERVED` / `IP_ONLY` / `AMBIGUOUS`).

---

## 2. Unknown Reason & Evidence Taxonomy

### 2.1 Unknown Reason Taxonomy
| Code | Definition |
|---|---|
| `UNKNOWN_APPLICATION_DOMAIN_KNOWN` | Valid domain observed/correlated, but gateway DPI returned `app_id = null` or generic `SSL/TLS`/`QUIC`. |
| `UNKNOWN_DOMAIN_FLOW_ONLY` | Unclassified flow (`app_id = null`) with destination IP/port/protocol only and no defensible domain evidence. |
| `UNKNOWN_DPI_SIGNATURE` | Flow carries an `app_id`, but local `dpi_applications` lacks a resolved name (`App #<id>`). |
| `ENCRYPTED_OR_UNOBSERVED` | Generic encrypted protocol (`SSL/TLS`, `QUIC`, `HTTPS`, `DNS over HTTPS`, `DoT`) with no observed SNI or DNS match. |
| `AMBIGUOUS_DOMAIN_MATCH` | Multiple candidate domains plausibly map to the same client/destination IP/TTL window without stronger SNI/Host disambiguation. |
| `INSUFFICIENT_CLIENT_ATTRIBUTION` | Observation lacks `client_mac` and cannot be assigned unambiguously via time-bounded `client_ip_history`. |

### 2.2 Evidence Types & Precedence
Precedence (highest to lowest while preserving all supporting rows):
1. `HTTP_HOST_OBSERVED` — Direct unencrypted HTTP `Host` metadata (`pcap_http_host`).
2. `TLS_SNI_OBSERVED` — Direct TLS `ClientHello` Server Name Indication (`pcap_tls_sni`).
3. `FLOW_CONFIRMED` — Flow correlated with an unambiguous `DNS_OBSERVED` A/AAAA response inside `[dns_ts - 30s, dns_ts + min(max(ttl, 60), 1800)s]` (and `±30s` skew), or UniFi v2 gateway-reported flow `dst_domain` (`unifi_flow_domain`).
4. `DNS_OBSERVED` — DNS query/response observed without an overlapping/matching flow. Never labeled as a confirmed website visit.
5. `IP_ONLY` / `ENCRYPTED_OR_UNOBSERVED` / `AMBIGUOUS` — Defensible domain cannot be established.

### 2.3 Confidence Levels
- `HIGH`: Direct HTTP Host or TLS SNI tied to one stable client, unambiguous DNS-to-flow A/AAAA match, or verified unambiguous UniFi v2 `dst_domain` matched to one client.
- `MEDIUM`: Indirect UniFi v2 `dst_domain` hint on a known shared CDN/multi-domain IP or DNS-only observation without flow confirmation.
- `LOW`: Ambiguous candidate domain match (`AMBIGUOUS`) or weak IP attribution; blocked from automatic rule promotion.
- `UNKNOWN`: IP-only or encrypted traffic with zero domain evidence.

---

## 3. Data Model (`009_phase11_domain_visibility.sql` + TimescaleDB Mirror)

Additive, idempotent tables preserving all historical `traffic_flows` rows:
- `client_ip_history`: `(id, client_id, mac, ip_address, site_id, vlan_id, network_name, source, first_seen_utc, last_seen_utc)` with unique index `(ip_address, client_id, site_id, first_seen_utc)` and lookup indexes `(ip_address, site_id, first_seen_utc, last_seen_utc)` and `(client_id, last_seen_utc DESC)`.
- `domain_observations`: `(observation_id PRIMARY KEY, normalized_domain, raw_domain, evidence_type, evidence_source, observed_at_utc, client_id, client_mac, src_ip, dst_ip, dst_port, protocol, site_id, vlan_id, network_name, dns_qtype, dns_rcode, dns_answers_json, dns_ttl_sec, tls_version, flow_id, confidence, is_ambiguous, ambiguity_domains_json, rx_bytes, tx_bytes, decoder_version, created_at_utc)` with indexes on domain/time, client/time, mac/time, dst_ip/time, evidence/time, flow_id, and site/vlan/time.
- `domain_aggregates`: Rebuildable table `(domain, site_id)` tracking `first_seen_utc`, `last_seen_utc`, `observation_count`, `confirmed_flow_count`, `dns_only_count`, `distinct_client_count`, `correlated_rx_bytes`, `correlated_tx_bytes`, `app_id`, `app_name`, `category_id`, `category_name`, `strongest_evidence`, `confidence`, `is_ambiguous`, `rule_id`, `updated_at_utc`.
- `unknown_flow_classifications`: Precomputed classification index `(flow_id PRIMARY KEY, observed_at_utc, site_id, client_id, client_mac, reason_code, dst_ip, dst_port, protocol, app_id, app_name, normalized_domain, evidence_type, confidence, rx_bytes, tx_bytes)` enabling sub-50ms pagination and reason aggregation without scanning 250k `traffic_flows`.
- `dns_ingestion_runs`: Tracks health, counts (`events_received`, `events_deduplicated`, `events_rejected`), and errors independently of core UniFi collection.
- `rule_audit_log`: Append-only table (`BEFORE UPDATE` & `BEFORE DELETE` triggers calling `RAISE(ABORT, ...)`) recording `actor`, `action`, `domain_pattern`, `before_json`, `after_json`, `reason`, `created_at_utc`.

Retention (documented in `docs/retention.md`):
- `domain_observations`: default `30` days (`DOMAIN_OBSERVATION_RETENTION_DAYS`, configurable), triggering `domain_aggregates` rebuild on prune.
- `client_ip_history`: default `90` days (`IP_HISTORY_RETENTION_DAYS`, configurable).
- `unknown_flow_classifications`: pruned synchronously with `traffic_flows` retention.

---

## 4. Correlation, Modular DNS & PCAP Extraction

- **Domain Normalization (`normalizeDomain`, `isValidDomain`):** Lowercase, strip trailing `.` and port, convert Unicode IDNA hostnames using `node:url` (`domainToASCII`), reject URL paths/schemes/spaces/invalid labels.
- **UniFi Native Ingestion:** Extract existing `traffic_flows` (`dst_domain`, `app_name = 'DNS'`) and increment `client_ip_history` + `domain_observations` + `unknown_flow_classifications` during `FlowSyncManager` and controlled bounded startup backfill.
- **Optional Modular DNS Resolver Adapter (`backend/dns_ingestor.mjs`):** Configured via server-side `.env` (`DNS_RESOLVER_URL`, `DNS_RESOLVER_TYPE=adguard|generic`, optional basic auth / bearer token, `DNS_POLL_INTERVAL_SEC=60`). Supports bounded retries, deduplicated `observation_id`, and health reporting (`dns_ingestion_runs`). Outages never mark core UniFi collection unhealthy.
- **Enhanced PCAP Metadata (`backend/pcap_parser.mjs`):** Extend `tryParseDns` cleanly to extract A/AAAA answer IPs and minimum answer TTL while leaving payload persistence excluded. Feed PCAP DNS, TLS SNI, and HTTP Host rows into `domain_observations`.

---

## 5. Backend APIs & Authorization

| Endpoint | Role Requirement | Notes |
|---|---|---|
| `GET /api/v1/websites/summary` | `view_overview` | Denominator explicitly documented: eligible external/non-multicast flows with `dst_ip`. |
| `GET /api/v1/websites` | `view_overview` | Server-side pagination (`page`, `pageSize <= 100`), allow-listed sorting, filters (`range`, `search`, `site`, `vlan`, `evidenceType`, `confidence`, `classification`, `minBytes`, `minFlows`). `client` filter requires `investigator`/`administrator`. |
| `GET /api/v1/websites/:domain` | `view_overview` | Evidence timeline, confidence explanation, ambiguity list, endpoint IPs, matching rule status. Client list redacted unless `investigator`/`administrator`. |
| `GET /api/v1/websites/:domain/clients` | `investigator`, `administrator` | Returns `403` for lower roles. |
| `GET /api/v1/clients/:clientId/websites` | `investigator`, `administrator` | Per-client website/DNS history by stable `client_id`/`mac`. Returns `403` for lower roles. |
| `GET /api/v1/traffic/unknown/summary` | `view_overview` | Unknown reason counts, bytes, domain coverage, top ports/DPI gaps; client breakdown omitted for `viewer`. |
| `GET /api/v1/traffic/unknown` | `view_overview` | Paginated unknown classified flows with reason filter; `client_mac`/`client_ip`/`client_name` masked for `viewer`. |
| `GET /api/v1/diagnostics/domain-visibility` | `view_overview` | Source health, DNS ingestion metrics, capture metadata stats, correlation & IP-history miss counters. |
| `POST /api/v1/websites/rules` | `investigator`, `administrator` | Promotes verified domain into `custom_application_rules`. Blocks `LOW`/`UNKNOWN` or ambiguous matches unless explicitly confirmed via admin override workflow; rejects conflicting duplicate patterns; logs to immutable `rule_audit_log`. |

*(All read endpoints reuse Phase 9.1 `ResponseCache`, `Server-Timing`, `ETag`/`304`, `?fresh=1` bypass, and invalidation on sync/promotion.)*

---

## 6. Frontend Pages (`Investigation` Group)

- Add **Websites & Domains** (`/investigation/websites`) to `NAV_GROUPS` (`navigation.ts`).
- Routes:
  - `/investigation/websites`: Summary cards (Observed Domains, Flow-Confirmed Domains, Unclassified Domains, Eligible Domain Coverage %, Clients Observed), filters, paginated Websites & Domains table, and Unknown/Unclassified Reason Breakdown section with drill-down.
  - `/investigation/websites/:domain`: Domain Detail view (evidence precedence timeline, confidence & ambiguity disclosure, observed endpoint IPs, associated clients for Investigator/Admin, **Promote to Application** action with conflict/precedence check).
  - `/clients/:clientId/websites`: Dedicated Client Website History view (linked from Clients, Client Traffic Details, and Domain Client lists) distinguishing `DNS_OBSERVED` lookups from `FLOW_CONFIRMED` connections, never rendering URL paths.
