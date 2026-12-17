# Connecting and Configuring UniFi Devices

## 1. Prerequisites

- The monitor server can reach the controller on HTTPS (normally port 443).
- The controller runs a compatible UniFi Network version.
- Server and controller clocks are synchronised via NTP.
- You have controller administrative access to create API keys and local-only accounts.

## 2. Create Credentials on the Controller

1. **Integration API Key (Read-Only):** In UniFi Network, open **Settings → Control Plane → Integrations** and create an API key. Copy it immediately.
2. **Local Read-Only Account:** In **Admins & Users**, create a local-only user with view-only permission on the Network application.
3. **Separate Change Credential (Optional):** Only if controlled write actions will be enabled, create a separate local-only account with the minimum privileges needed for the supported change catalog.

## 3. Enable Telemetry on the Controller

- Enable **Traffic Identification (DPI)** so application names appear instead of raw numeric IDs.
- Enable **Traffic Flows** and **System Logs** where exposed by your UniFi Network version.

## 4. Verify the Certificate Fingerprint

Inspect the controller's HTTPS certificate SHA-256 fingerprint in your browser and compare it with Step 4 of the onboarding wizard (`/admin/devices/new`). Connections presenting a different certificate fail.

## 5. Run the In-App Onboarding Wizard

Sign in as **Admin**, open **Administration → Device Management**, and launch `/admin/devices/new`:

1. Confirm prerequisites.
2. Enter controller name, HTTPS URL, and site reference (validated against private RFC 1918 host rules unless `ALLOW_PUBLIC_CONTROLLER_HOSTS=true`).
3. Enter read-only API key and optional local/change credentials (stored AES-256-GCM encrypted, write-only).
4. Fetch and confirm the SHA-256 certificate fingerprint.
5. Run the connection test and capability probe.
6. Assign `View` or `Manage` access to non-Admin users.
7. Keep public `/display` and controller writes off unless explicitly needed.
8. Review and confirm with your Admin password.
9. Verify first sync counts in Diagnostics and check the Audit Log entries.
