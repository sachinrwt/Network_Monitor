# Unknown Application & Domain Visibility Baseline Audit (Phase 11 Step A)

*Method: Read-only SQLite audit against `data/unifi_history.db` (`{ readOnly: true }`, zero mutations) plus codebase inspection.*

## 1. Existing Implementation & Reusable Capabilities

- **UniFi v2 Flow Ingestion (`backend/flow_sync.mjs`):** `normalizeTrafficFlow` polls `/proxy/network/integration/...` and local `v2/api/site/{site}/traffic-flows`, persisting `flow_id`, `site_id`, `observed_at_utc`, `action`, `direction`, `protocol`, `service`, `risk`, `client_mac`, `client_ip`, `client_name`, `dst_ip`, `dst_port`, `dst_domain` (from `destination.domains[0]`), `dst_region`, `dst_zone`, `wan_network`, `app_id`, `app_name`, `category_id`, `category_name`, `policy_name`, `flow_count`, `duration_ms`, `rx_bytes`, `tx_bytes`, `packets_rx`, `packets_tx` into `traffic_flows`.
- **Flow Storage & Rollups (`backend/db/sqlite_store.mjs`, `004_phase6_flows_alerts.sql`, `008_phase10_1_rollups_and_indexes.sql`):** Retained in `traffic_flows` (`FLOW_RETENTION_DAYS=7`, `FLOW_MAX_ROWS=250000`) and summarized into `traffic_flow_rollups_hourly` and `client_traffic_hourly` (90 days).
- **DPI Reference Catalog (`dpi_applications`, `dpi_categories`) & Resolution (`backend/traffic.mjs`):** `resolveDpiAppName` maps `(category_id << 16) | app_id`; `backfillDpiNames` resolves stored catalog labels (`2,127` apps, `35` categories loaded) and falls back to `App #<id>` when unresolved.
- **Custom Domain Rules (`007_custom_app_rules.sql`, `matchCustomAppRule`, `upsertCustomAppRule`):** Matches lowercase `domain_pattern` (exact or subdomain suffix `*.domain`), currently holds `1` enabled rule (`sceh.eyesmartemr.in` -> `EyeSmart EMR (sceh.eyesmartemr.in)`).
- **DNS/TLS Endpoint & PCAP Decoder (`queryDnsTlsMetadata`, `backend/pcap_parser.mjs`, `005_phase7_packets.sql`):** Decodes PCAP/PCAPNG DNS queries, TLS `ClientHello` SNI, and HTTP `Host` headers into `packet_metadata`. Currently `0` capture sessions are stored in `packet_capture_sessions`.
- **Client Inventory (`client_association`, `clients`):** `client_association` holds `1,304` client-site records keyed by MAC/site, but no dedicated time-bounded IP transition table (`client_ip_history`) existed prior to Phase 11.
- **Permissions & Audit (`backend/server.mjs`, `packet_audit_events`):** Role-based checks restrict packet/client drill-downs to `investigator` / `administrator` roles. No general immutable rule-promotion audit log existed outside `packet_audit_events`.

---

## 2. Quantitative Unknown Traffic & Evidence Audit

- **Retained dataset:** `250,000` flows (`39,209,538,384` total bytes: `34,389,807,537` RX + `4,819,730,847` TX)
- **Window:** `2026-12-12T08:16:52.837Z` through `2026-12-14T04:58:39.946Z`

### Field & Metadata Coverage Across All Retained Flows
| Field | Flow Count | Share (%) |
|---|---:|---:|
| `dst_ip` | 250,000 | 100.00% |
| `client_ip` | 250,000 | 100.00% |
| `protocol` | 250,000 | 100.00% |
| `dst_port` | 249,999 | 99.99% |
| `client_mac` | 223,980 | 89.59% |
| `dst_domain` (UniFi flow hint) | 172,858 | 69.14% |
| `app_id` & `category_id` | 168,866 | 67.55% |
| External DNS log / PCAP SNI / PCAP HTTP | 0 | 0.00% |

### Classification Buckets
| Bucket | Flows | RX Bytes | TX Bytes | Flows with `dst_domain` | Domain Rate (%) |
|---|---:|---:|---:|---:|---:|
| Classified (non-generic app) | 120,387 | 25,822,958,455 | 2,624,341,000 | 106,140 | 88.17% |
| `null` `app_id` / Unknown | 81,134 | 2,790,049,444 | 825,336,300 | 23,685 | 29.19% |
| `SSL/TLS` (`app_id=185`) | 31,795 | 3,899,224,183 | 1,195,938,262 | 26,564 | 83.55% |
| `QUIC` | 6,572 | 1,877,574,259 | 174,114,793 | 6,358 | 96.74% |
| `DNS` (`app_name='DNS'`) | 10,112 | 1,196 | 492 | 10,111 | 99.99% |
| Unresolved `App #N` signatures | 0 | 0 | 0 | 0 | N/A |

### Unknown & Encrypted Traffic Gap Analysis
1. **`UNKNOWN_APPLICATION_DOMAIN_KNOWN` (`23,685` Unknown flows + `32,922` `SSL/TLS`/`QUIC` flows with domains):** `56,607` flows carry a valid `dst_domain` hint from UniFi v2 (e.g. `instagram.fdel72-1.fna.fbcdn.net`, `rr3---sn-u1qxac-ch.googlevideo.com`) while having either `app_id = null` or generic encrypted-protocol classification (`SSL/TLS`/`QUIC`).
2. **`INSUFFICIENT_CLIENT_ATTRIBUTION` (`21,243` Unknown flows, `405,061,269` bytes):** Lack `client_mac` (`null`), mostly gateway/internal transfers (`client_ip` is still populated on `100%` of flows, enabling time-bounded IP history checks where non-ambiguous). Only `159` (`0.75%`) carry `dst_domain`.
3. **`UNKNOWN_DOMAIN_FLOW_ONLY` & Encrypted/P2P Ports (`57,449` Unknown flows without `dst_domain`):**
   - Port `7680` TCP (Windows Delivery Optimization / LAN distribution): `30,862` flows, `416,940,804` bytes, `0` with domain.
   - Port `443` UDP & TCP without SNI/domain hint (`SSL/TLS`/`QUIC` + null `app_id`): `5,445` generic TLS/QUIC flows plus unlabeled `443` flows (`~9,073` flows combined).
   - Port `8080` TCP (`5,419` flows, `101.57 MB`), Port `8009` TCP (`2,432` flows, `49.91 MB`), Port `62128` TCP (`444` flows, `8.86 MB`), Port `5057` TCP (`867` flows, `8.24 MB`).
4. **Shared CDN/Cloud Multi-Domain Destination IPs (`AMBIGUOUS_DOMAIN_MATCH` risk):** Multiple unrelated domains map to shared IPs in retained flows (e.g. `17.242.13.6`: `35` Apple push hostnames; `172.217.119.4` / `172.217.117.4` / `172.217.116.4`: `34` Google API hostnames each). Reverse-mapping destination IPs blindly would cause false attribution.

### Top Affected Clients (Unknown / Null `app_id`)
| Client MAC | Observed Name | Unknown Flows | Total Bytes | With `dst_domain` |
|---|---|---:|---:|---:|
| *(null)* | *(null)* | 21,243 | 405,061,269 | 159 |
| `70:a6:cc:d9:7b:23` | `Dhananjau Laptop` | 93 | 223,494,940 | 77 |
| `b6:1d:56:c7:f5:e2` | `iPhone f5:e2` | 21 | 200,414,843 | 10 |
| `5a:7b:17:9b:4f:30` | `Dr-Prakriti 4f:30` | 32 | 132,546,381 | 28 |
| `58:d6:1f:1f:2a:37` | *(null)* | 909 | 128,793,247 | 29 |
| `0e:75:c9:73:6e:0d` | `realme-9-Pro 6e:0d` | 63 | 120,532,360 | 48 |

### Sanitized Representative Flow Samples
- **`UNKNOWN_APPLICATION_DOMAIN_KNOWN`:** `proto=UDP dst_port=443 client_mac=b6:1d:56:c7:f5:e2 client_ip=172.17.28.50 dst_ip=49.249.42.224 dst_domain=instagram.fdel72-1.fna.fbcdn.net app_id=null rx_bytes=195483349 tx_bytes=1477229`
- **`UNKNOWN_DOMAIN_FLOW_ONLY`:** `proto=UDP dst_port=443 client_mac=e6:ac:d9:ef:99:e1 client_ip=172.17.26.73 dst_ip=173.194.9.164 dst_domain=null app_id=null rx_bytes=13434182 tx_bytes=152090`
- **`ENCRYPTED_OR_UNOBSERVED`:** `proto=TCP dst_port=443 client_mac=e4:1f:d5:45:cd:42 client_ip=172.17.26.178 dst_ip=18.164.246.7 dst_domain=null app_id=185 (SSL/TLS) rx_bytes=358037552 tx_bytes=4097811`
- **`INSUFFICIENT_CLIENT_ATTRIBUTION`:** `proto=TCP dst_port=7680 client_mac=null client_ip=172.16.27.132 dst_ip=172.17.30.106 dst_domain=null app_id=null rx_bytes=179613336 tx_bytes=539889`

---

## 3. Gaps, Recommendations & Query Performance Notes

1. **Pre-aggregated Storage Required:** Scanning `250,000` raw `traffic_flows` rows on-demand for UI filters violates Phase 9.1 `< 300ms` p95 targets; Phase 11 must materialize `domain_observations`, `domain_aggregates`, `client_ip_history`, and `unknown_flow_summary` incrementally during sync/backfill so normal page loads query indexed aggregates in `< 25ms`.
2. **Native DNS Flows + Modular External Resolver:** UniFi v2 flows already emit `10,112` `DNS` events carrying `dst_domain`, while lacking A/AAAA answers/TTLs. Phase 11 should ingest UniFi `dst_domain` / `DNS` flows natively AND add a modular optional resolver adapter (e.g. AdGuard Home query log when configured) plus enhanced PCAP DNS A/AAAA + TLS SNI + HTTP Host indexing when packet captures exist.
3. **Honest Visibility Boundaries:** Reverse DNS and IP ownership are excluded from attribution proof. Shared CDN IPs and encrypted DoH/DoT/ECH/VPN traffic remain explicitly surfaced as ambiguity or visibility gaps rather than guesses.
