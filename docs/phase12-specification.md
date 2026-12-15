# Phase 12 Specification — Multi-Device UniFi Management & Global Device Selector

**Status:** Approved Architecture Blueprint (Step A Gate Complete)  
**Target Release:** Phase 12

---

## 1. Repository & Single-Controller Audit Findings

Before Phase 12, the platform assumed a single UniFi console configured via `.env`:
1. **`backend/server.mjs` (`getClientFromEnv`, `getLocalClientFromEnv`, `main()`):** Constructed one `ScheduledCollector`, one `InventorySyncManager`, one `FlowSyncManager`, and one `DnsResolverIngestor` bound globally to `UNIFI_HOST`, `UNIFI_API_KEY`, and `UNIFI_LOCAL_*`.
2. **Database Schema (`001`–`009`):** Tables used raw UniFi upstream IDs as standalone primary keys (`sites.id`, `devices.id`, `clients.id`, `networks.id`, `traffic_flows.flow_id`, `client_association.client_id`, `firewall_policies.policy_id`, `domain_observations.observation_id`, `unknown_flow_classifications.flow_id`, `domain_aggregates(domain, site_id)`). Two separate controllers both having site `"default"` or overlapping MAC/UUIDs would overwrite or mix records.
3. **API & Cache (`backend/server.mjs`, `backend/overview_top_usage.mjs`):** Cache keys (`live:*`, `topUsage:*`, `traffic:*`, `websites:*`, `unknown:*`, `overview:history:*`) did not include a controller identifier.
4. **Frontend (`GlobalFiltersProvider`, `TopBar.tsx`, `api-client.ts`, `AdminPage.tsx`):** `GlobalFiltersContext` tracked `range`, `siteId`, `useUtc`, and `darkMode` without a selected managed UniFi device/controller (`managedDeviceId`), React Query keys omitted controller scope, and no Device Management workflow existed.

### Canonical Terminology Separation (`managedDeviceId` vs hardware `deviceId`)
- Existing UniFi tables and routes already use `device_id` / `?deviceId=` to identify **adopted UniFi hardware inside a site** (gateway, switch, AP, e.g. `GET /api/v1/history/devices?deviceId=<switch-uuid>`).
- To prevent parameter collisions and preserve 100% compatibility:
  - **Registry Table & Database Ownership Column:** `managed_devices.id` and `controller_id TEXT NOT NULL` on all controller-derived tables.
  - **Canonical Request Contract:** Query parameter `managedDeviceId` (or `X-Managed-Device-Id` HTTP header) across all controller-scoped endpoints. When querying routes that do *not* also accept a hardware switch/AP ID, callers should still send `managedDeviceId` uniformly; `controllerId` is accepted as an alias for compatibility.
  - **Controller vs. Site Separation:** Each record in `managed_devices` represents **one UniFi Controller/Console** (e.g. a UDM Pro / Pro Max / Cloud Key), which may contain one or more `sites`. The TopBar **Managed Device** selector picks the controller (`managedDeviceId`), and the **UniFi Site** dropdown (`siteId`) filters sites *within that selected controller*.

---

## 2. Complete Data-Scope Classification Matrix

| Scope Class | Description | Tables | HTTP Endpoints & UI Areas |
|---|---|---|---|
| **Configuration (Admin-Managed Registry)** | Configured UniFi controllers, encrypted credentials, private CIDR allow-list, and admin audit history | `managed_devices`, `managed_device_secrets`, `managed_device_audit_log` | `GET/POST /api/v1/devices/managed`, `GET/PATCH/DELETE /api/v1/devices/managed/:id`, `POST /api/v1/devices/managed/:id/{test,credential,sync}`, `/admin/devices` |
| **User / Account Preferences** | Signed-in user UI state & persisted selected device | `user_preferences` | `GET /api/v1/users/me/preferences`, `PUT /api/v1/users/me/preferences/selected-device`, TopBar preference persistence |
| **Global Application Data** | Intentionally shared dictionary catalogs, process runtime telemetry, and app schema version | `schema_migrations`, `dpi_categories`, `dpi_applications` | `/api/v1/diagnostics/performance`, global runtime process metrics |
| **Device-Scoped (Controller Telemetry)** | All data collected from or scoped to a single managed UniFi device/controller (`controller_id`) | `sites`, `devices`, `networks`, `clients`, `wan_interfaces`, `collection_runs`, `device_metrics`, `wan_metrics`, `client_snapshots`, `device_status_history`, `validation_history`, `device_uplink_metrics`, `traffic_snapshots`, `application_traffic`, `category_traffic`, `traffic_collection_runs`, `device_inventory`, `device_uplink_map`, `switch_port_state`, `lldp_neighbors`, `network_inventory`, `client_association`, `inventory_change_log`, `inventory_sync_runs`, `traffic_flows`, `traffic_flow_stats_snapshots`, `subsystem_health_samples`, `system_log_events`, `alert_rules`, `alert_events`, `flow_sync_runs`, `packet_capture_sources`, `packet_capture_sessions`, `packet_capture_files`, `packet_capture_stats`, `packet_metadata`, `packet_processing_runs`, `packet_audit_events`, `firewall_policies`, `security_sync_runs`, `custom_application_rules`, `traffic_flow_rollups_hourly`, `client_traffic_hourly`, `client_ip_history`, `domain_observations`, `domain_aggregates`, `unknown_flow_classifications`, `dns_ingestion_runs`, `rule_audit_log` | `/api/v1/overview`, `/networks/sites`, `/devices`, `/clients`, `/networks`, `/history/*`, `/analytics/*`, `/metrics/timeseries`, `/traffic/*`, `/overview/top-usage*`, `/dashboard/*`, `/websites*`, `/clients/:id/websites`, `/investigation/*`, `/security/*`, `/alerts*`, `/reports/generate`, `/inventory/*`, `/packets/*`, `/diagnostics/{validation,unifi,collector,collection-history,traffic,flows,inventory,domain-visibility}`, `/admin/overview` (storage/collector stats filterable or per-device) |

### Explicit Backend Request Resolution Rule
- Every device-scoped route resolves `controllerContext` centrally via `resolveManagedDeviceContext(req, url, ctx)`:
  1. Inspects `url.searchParams.get("managedDeviceId")` (or `controllerId`, or `X-Managed-Device-Id` header).
  2. If omitted (legacy call), falls back to the user's saved `user_preferences.selected_controller_id` if valid & enabled, else the default enabled device (`is_default = 1`), instrumenting `legacyDefaultUsed` in diagnostics counters. **Never falls back to querying all controllers.**
  3. Validates existence (`404` if unknown), enabled state (`409` or `403` if disabled/unavailable for normal telemetry access), and role authorization (`403` if outside role scope).
  4. Re-computes cache keys and ETag prefixes with `ctrl=${controllerId}` to guarantee zero cross-controller cache leakage.

---

## 3. Credential Encryption & Security Architecture

### Encryption at Rest (`backend/credentials.mjs`)
- Algorithm: **AES-256-GCM** using Node built-in `node:crypto`, random 12-byte IV, 16-byte auth tag, stored in `managed_device_secrets(secret_ref, ciphertext, iv, auth_tag, key_version)`.
- Key source precedence:
  1. `UNIFI_SECRET_KEY` (or `CREDENTIAL_ENCRYPTION_KEY`) env var (recommended for production: 64 hex chars / 32 bytes base64, or passphrase hashed via SHA-256).
  2. Persistent local auto-generated key file (`<dbDir>/.unifi_master_key`, mode `0600`, inside gitignored `data/`) when `STRICT_SECRET_KEY` is not enabled. Startup validates key availability & decryption readiness.
- Secret hygiene:
  - API responses only include `has_api_key: boolean` / `has_local_credentials: boolean` and masked hints (never plaintext or secret lengths/prefixes beyond safe masked UI placeholder).
  - Replacing a credential overwrites `managed_device_secrets` in a transaction + appends an audit row in `managed_device_audit_log` without ever reading back the old plaintext to the client.

### SSRF & Connection Test Guardrails (`POST /api/v1/devices/managed/:id/test`)
- Validated URL scheme: `https:` by default (`http:` blocked unless `ALLOW_INSECURE_CONTROLLER_HTTP=true`).
- Blocked unconditionally: link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`), multicast, unspecified (`0.0.0.0`, `::`), and loopback (`127.0.0.0/8`, `::1`, `localhost`) unless explicitly enabled for test harnesses (`UNIFI_ALLOW_LOOPBACK_TEST=true`).
- Private LAN allow-list (`UNIFI_ALLOWED_CIDRS`, defaulting to RFC1918 private LAN `10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`): allows configured campus/clinic private IPs while allowing admins to tighten to exact controller subnets in production.
- Rate limit: sliding window per `(actor, controllerId)` (e.g. max `10` tests / `60s`), `5000ms` timeout, sanitized error category (`auth_failed`, `tls_error`, `timeout`, `dns_failed`, `unreachable`, `ssrf_blocked`).

---

## 4. Database Migration, Bootstrap & Recovery (`010_phase12_multi_device.sql`)

### Migration Mechanics
- `HistoryStore.migrate()` tracks applied versions in `schema_migrations` so table-rebuilding migrations run atomically **once**.
- `010_phase12_multi_device.sql` creates `managed_devices`, `managed_device_secrets`, `managed_device_audit_log` (with append-only `UPDATE`/`DELETE` triggers), and `user_preferences`, inserts the default bootstrap record `'ctrl-primary'`, and upgrades all controller-derived tables to include `controller_id TEXT NOT NULL DEFAULT 'ctrl-primary'` alongside composite `(controller_id, ...)` primary/unique keys and indexes — preserving 100% of existing timestamps, IDs, and telemetry rows.
- Corresponding PostgreSQL + TimescaleDB schema update is supplied in `010_phase12_multi_device_timescaledb.sql`.

### Backup, Restore & Rollback Guidance
- **Encrypted Credential Backup:** Back up **both** `data/unifi_history.db` (plus `-wal`/`-shm` via `sqlite3 .backup` or stopped server) **and** your `UNIFI_SECRET_KEY` (or `data/.unifi_master_key`). Without the encryption key, ciphertext in `managed_device_secrets` cannot be decrypted after restore and admins must re-enter API keys via `POST /api/v1/devices/managed/:id/credential`.
- **Rollback:** Before running migration `010`, back up `data/unifi_history.db`. Rolling back restores the pre-`010` SQLite file cleanly.

---

## 5. Multi-Device Collector & Failure Isolation

- `MultiDeviceOrchestrator` (`backend/multi_device_orchestrator.mjs`) manages independent per-controller runtimes:
  - Per-device `UniFiIntegrationClient` and optional `UniFiLocalClient` instances cached safely by `(controllerId, configHash)` and invalidated cleanly on edit/credential change/disable.
  - Per-device `ScheduledCollector`, `InventorySyncManager`, and `FlowSyncManager` runners with bounded concurrency (`MAX_CONCURRENT_CONTROLLER_SYNCS`, default `3`), single-flight locks per device, isolated backoff/error counters, and isolated cache prefixes.
  - Disabled devices stop collection immediately while preserving all stored history.

---

## 6. Role-Based Access Control (RBAC) Matrix

| Action / Endpoint | Viewer | Network Operator | Investigator | Security Analyst | Administrator | Auditor |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| List enabled managed devices (`GET /devices/managed`) | Yes (safe fields) | Yes | Yes | Yes | Yes (incl. disabled) | Yes |
| Switch global active device / save preference | Yes | Yes | Yes | Yes | Yes | Yes |
| Inspect device-scoped telemetry within role perms | Overview only | Network/Traffic/Inventory | Full investigation (masked no payload) | Network/Alerts/Security | Full + Governance | Overview + Audit |
| View device audit log | No | No | No | No | Yes | Yes |
| Create / Edit / Test / Rotate Credential / Sync / Disable / Soft-Delete Device | **No (403)** | **No (403)** | **No (403)** | **No (403)** | **Yes** | **No (403)** |
