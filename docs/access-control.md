# Access Control & Authentication Architecture

## Roles

The monitor enforces three backend-authoritative roles:

| Role | Key | Intended User |
| --- | --- | --- |
| Admin | `admin` | Owns users, roles, managed device connections, assignments, system settings, and audit verification. |
| Network Engineer | `network_engineer` | Investigates traffic, packet captures, and alerts on assigned devices; applies controlled changes on devices with `manage` assignment. |
| Viewer | `viewer` | Read-only aggregate dashboards and aggregate report exports for assigned devices. |

## Authentication & Session Security

- **Password hashing**: `node:crypto` `scrypt` with per-user random salt, minimum length 12, and common-password rejection.
- **First-run setup**: When zero active Admins exist, the backend prints a one-time setup token to the server startup log for `/login` to create the primary Admin.
- **Sessions**: `HttpOnly`, `SameSite=Lax` cookie (`unifi_session`), `Secure` over HTTPS, idle timeout (`SESSION_IDLE_MINUTES`, default 30), absolute timeout (`SESSION_ABSOLUTE_HOURS`, default 12), and session ID rotation on login.
- **CSRF**: `X-CSRF-Token` required and verified with `crypto.timingSafeEqual` on all authenticated non-GET requests.
- **Brute-force protection**: Rate-limited and locked out after `LOGIN_MAX_ATTEMPTS` (default 5) for `LOGIN_LOCKOUT_MINUTES` (default 15), returning a generic credential error.
- **Two-factor authentication (TOTP)**: RFC 6238 SHA-1 TOTP with `node:crypto` and single-use recovery codes (required for `AUTH_TOTP_REQUIRED_ROLES`, default `admin`).
- **Last-Admin safeguard**: The sole remaining active Admin cannot be disabled, deleted, or demoted.

## Device Assignments

- Non-Admin users must be explicitly assigned to each managed controller (`view` or `manage`).
- Only `network_engineer` may hold `manage`; `viewer` is restricted to `view`.
- Authorization is checked on the backend before cache lookups; unassigned devices return `404` identically to non-existent devices.

## Viewer Scope & Public `/display` Exposure

- By default (`VIEWER_SEES_CLIENT_NAMES=false`), `viewer` is denied per-client flow, domain, and packet endpoints and receives redacted user lists in `/api/v1/overview/top-usage`.
- The Phase 13 `/display` route remains unauthenticated, GET-only, and strictly isolated to `PUBLIC_ROUTE_ALLOWLIST` (`/display`, `/api/public/display/config`, `/api/public/display/access-points`, `/api/public/display/summary`), exposing only aggregate or privacy-mode summary metrics for controllers with `display_enabled` / `DISPLAY_ALLOWED_DEVICE_IDS`.
