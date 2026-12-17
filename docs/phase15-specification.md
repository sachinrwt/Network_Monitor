# Phase 15 Specification: Access Control, Controlled Changes, Audit & Device Onboarding

## 1. Purpose & Scope

Phase 15 turns UniFi Network Monitor into a multi-user, accountable operational platform with:

1. **Three-role Access Control (`Admin`, `Network Engineer`, `Viewer`)** enforced strictly on the backend for every route and data path.
2. **Real Authentication & Sessions**: scrypt password hashing, `HttpOnly` + `SameSite=Lax` session cookies with idle and absolute timeouts, session rotation, CSRF protection, login lockout, optional TOTP 2FA (mandatory by default for `Admin`), password reset/rotation, and CLI/log first-run Admin setup token.
3. **User-to-Device Assignments**: per-controller `View` and `Manage` access levels checked on the backend before cache lookup, returning generic `404` for unassigned controllers so IDs cannot be enumerated.
4. **Two-Step Server-Enforced Confirmation**: preview (`POST /api/v1/changes/preview`) with parameter hashing, expiry, before/after diff, risk tiering, typed target confirmation + password re-authentication for high-risk actions, single-use confirmation (`POST /api/v1/changes/:id/confirm`), read-back verification, and undo support.
5. **Optional Guarded Controller Write Catalog**: globally disabled (`CONTROLLER_WRITES_ENABLED=false`) and disabled per device (`writes_enabled=false`) by default, using separate optional change credentials and strict lockout protection (refusing uplink/trunk/management/gateway/monitor-path changes).
6. **Tamper-Evident Append-Only Audit Log**: hash-chained (`prev_hash`, `row_hash`) SQLite/TimescaleDB triggers preventing `UPDATE`/`DELETE`, secret scrubbing, fail-closed write semantics, Admin CSV export & verification, and Network Engineer `My activity` view.
7. **Shared Pure Validation Engine**: identical normalized validation rules and shared test vectors (`validation_vectors.json`) across backend and frontend, plus server-side context checks (VLAN subnet bounds, gateway/DHCP collision, port existence).
8. **Managed Controller Onboarding**: 9-step Admin wizard (`/admin/devices/new`) with SHA-256 certificate pinning, capability probing, user assignment, and accompanying step-by-step documentation (`docs/connecting-unifi-devices.md`).
9. **Public Display Exposure Review**: explicit documentation and admin configuration of `/display` exposure (`DISPLAY_USER_LABEL_MODE`, `DISPLAY_SHOW_USER_IPS`, `DISPLAY_ALLOWED_NETWORKS`, `DISPLAY_ACCESS_TOKEN`).

### Explicit Non-Goals
- Firewall rule authoring, WAN/gateway routing changes, management VLAN/network edits, firmware upgrades, factory resets, UniFi OS administrator account edits, or device adoption/unadoption (these stay inside UniFi Network).
- External SSO (OIDC/SAML), multi-site tenancy, or two-person approval workflows.

---

## 2. Route & API Authorization Classification

### Public Routes (Unauthenticated Only)
- `GET /display`
- `GET /api/public/display/config`
- `GET /api/public/display/access-points`
- `GET /api/public/display/summary`
- `POST /api/v1/auth/login` (public login endpoint, rate-limited & locked out on repeated failure)
- `POST /api/v1/auth/setup` (public only when zero Admin accounts exist and valid one-time setup token is provided)
- `GET /login` (frontend sign-in route)

### Signed-In User Routes (Any Authenticated Role: `admin`, `network_engineer`, `viewer`)
- `POST /api/v1/auth/logout`, `GET /api/v1/auth/me`, `POST /api/v1/auth/password`
- `POST /api/v1/auth/totp/enrol`, `POST /api/v1/auth/totp/verify`
- `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`
- `GET /api/v1/devices` (returns only controllers assigned to the caller; all controllers for `admin`)
- `GET/PUT /api/v1/users/me/preferences/selected-device`
- `GET /api/v1/health`, `GET /api/v1/diagnostics/*` (scoped to assigned device where device-scoped)
- Aggregate dashboard & inventory views (`/api/v1/overview`, `/api/v1/history/*`, `/api/v1/traffic/overview`, `/api/v1/traffic/applications`, `/api/v1/alerts`, `/api/v1/inventory/devices`, `/api/v1/inventory/networks`, `/api/v1/inventory/vlans`, `/api/v1/reports/generate` with aggregate-only filtering for `viewer`)
- Shared UI routes: `/`, `/account`, `/traffic`, `/traffic/applications`, `/network/devices`, `/network/vlans`, `/alerts`, `/reports`

### Role-Restricted Routes
- **Admin + Assigned Network Engineer (`network_engineer` scoped to assigned devices):**
  - Per-client flows, top users, domains, client websites, and Client Traffic Details (`/api/v1/overview/top-usage*`, `/api/v1/traffic/top-talkers`, `/api/v1/traffic/flows`, `/api/v1/traffic/clients/*`, `/api/v1/websites*`, `/api/v1/clients/*`, `/api/v1/conversations`, `/api/v1/investigation/*`, `/api/v1/security/*`, `/api/v1/inventory/clients`, `/api/v1/packets/*`)
  - Alert acknowledgements & status updates (`POST /api/v1/alerts`), alert rules (`GET/PUT /api/v1/alerts/rules` with confirmation on write)
  - Audit self-view (`GET /api/v1/audit` filtered strictly to own `user_id` for `network_engineer`)
  - Controlled changes (`/api/v1/changes/catalog`, `/api/v1/changes/preview`, `/api/v1/changes/:id/confirm`, `/api/v1/changes/:id/cancel`, `GET /api/v1/changes`) — controller writes additionally require **Manage** assignment and both global + per-device write switches enabled
- **Admin Only (`admin`):**
  - User management (`/api/v1/admin/users*`, `/admin/users`)
  - Managed device lifecycle, credentials, probes & onboarding wizard (`/api/v1/admin/devices*`, `/api/v1/devices/managed*`, `/admin/devices`, `/admin/devices/new`, `/help/connect-unifi`)
  - Full audit log, CSV export & hash-chain verification (`GET /api/v1/audit`, `GET /api/v1/audit/export`, `POST /api/v1/audit/verify`, `/admin/audit`)
  - System settings (`VIEWER_SEES_CLIENT_NAMES`, `CONTROLLER_WRITES_ENABLED`, `/display` exposure settings, retention settings)
  - Operational sync triggers & capture policy governance (`/api/v1/flows/sync`, `/api/v1/inventory/sync`, `/api/v1/security/sync`, `/api/v1/admin/overview`)

---

## 3. Roles, Role Migration & Safeguards

| Legacy Role | Phase 15 Role | Default Device Assignments on Migration |
|---|---|---|
| `administrator` | `admin` | Implicit `manage` on all devices (no assignment row needed) |
| `investigator`, `network_operator`, `security_analyst`, `auditor` | `network_engineer` | `view` on every existing non-deleted managed device (never `manage` automatically) |
| `viewer` | `viewer` | `view` on every existing non-deleted managed device |

- **Last-Admin Safeguards:** The system rejects disabling, deleting, or demoting the final active `admin` user (including self-demotion).
- **Viewer Scope:** `VIEWER_SEES_CLIENT_NAMES` defaults to `false`; per-client flows, hostnames, domains, and packet captures are hidden from `viewer` unless an `admin` explicitly enables the audited setting.

---

## 4. Security Architecture Summary

- **Passwords & Sessions:** `crypto.scryptSync` per-user random salt, minimum length 12, common-password rejection list, `HttpOnly` + `SameSite=Lax` cookie (`Secure` over HTTPS), idle timeout (`SESSION_IDLE_MINUTES=30`), absolute timeout (`SESSION_ABSOLUTE_HOURS=12`), session rotation on login, per-non-GET `X-CSRF-Token`, brute-force IP/username lockout (`LOGIN_MAX_ATTEMPTS=5`, `LOGIN_LOCKOUT_MINUTES=15`), RFC 6238 TOTP with single-display recovery codes, and first-run one-time setup token logged on server startup when zero admins exist.
- **Credential & Host Safety:** `APP_ENCRYPTION_KEY` / `UNIFI_SECRET_KEY` AES-256-GCM encryption for read-only and separate change credentials, write-only API responses, SHA-256 certificate fingerprint verification, RFC 1918 private host enforcement with DNS pinning (`ALLOW_PUBLIC_CONTROLLER_HOSTS=false` default).
- **Audit Integrity:** Append-only SQLite triggers (`BEFORE UPDATE`, `BEFORE DELETE`) on `audit_log`, SHA-256 hash chain (`prev_hash` -> `row_hash`), fail-closed operation if audit insertion fails, automated secret redaction/scanning, and 365-day default retention (`AUDIT_RETENTION_DAYS=365`).
