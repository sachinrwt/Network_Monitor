# UniFi Network Monitor — Phase 1 Runbook

This runbook covers **Phase 0** (API verification and fixture capture) and **Phase 1** (core collector, InfluxDB 2.x, and Grafana Overview dashboard).

## 1. Prerequisites on the UDM Pro

1. **Create a dedicated read-only local user** (do not reuse an admin or cloud SSO account):
   - In UniFi OS: **Admins & Users > Admins > Add Admin**
   - Enable **Restrict to Local Access Only**
   - Set **Network** permission to **View Only**
2. **(Recommended for Phase 2)** Enable **Traffic Identification (DPI)** in **Network > Settings > Security / Traffic Management** so data begins accumulating.
3. **(Optional) Export the console TLS certificate** so the collector can verify TLS without disabling certificate checks.

## 2. Configure Environment

Copy `.env.example` to `.env` and fill in your values:

```bash
cp .env.example .env
```

Key variables:
- `UNIFI_HOST`: e.g. `https://192.168.1.1`
- `UNIFI_USER` / `UNIFI_PASS`: the read-only local collector account
- `UNIFI_VERIFY_TLS`: set to `false` only for initial testing; in production set to `true` or the path to a mounted PEM certificate inside the container (e.g. `/app/certs/udm.pem`)
- `INFLUX_TOKEN` / `INFLUX_ADMIN_PASSWORD` / `GRAFANA_ADMIN_PASSWORD`: generate strong random secrets

> If you change `INFLUX_BUCKET` from `unifi`, update the bucket name in `grafana/dashboards/overview.json` to match.

## 3. Phase 0: Smoke Test & Capture Fixtures

Run the smoke test locally (with Python 3.11+ and `collector/requirements.txt` installed) to verify authentication and capture raw JSON responses from your firmware:

```bash
cd collector
pip install -r requirements-dev.txt
set -a && source ../.env && set +a
python smoke_test.py --out-dir ../fixtures_live
```

Inspect the generated files in `fixtures_live/` (`stat_sta.json`, `stat_health.json`, `stat_device.json`, `rest_networkconf.json`) to confirm field names match your UniFi Network version.

## 4. Run Unit Tests

```bash
cd collector
pytest -v
```

## 5. Phase 1: Start the Stack

```bash
docker compose up -d --build
```

Verify the services are running and healthy:

```bash
docker compose ps
docker compose logs -f collector
```

Expected collector output every 60 seconds:
`Poll succeeded; wrote <N> points`

## 6. Access Dashboards

- **Grafana:** `http://<host-ip>:3000` (log in with `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD`)
- Open **Dashboards > UniFi Network > UniFi Network Overview**
- **InfluxDB UI:** `http://<host-ip>:8086`

## 7. Troubleshooting

| Symptom | Likely cause & action |
| --- | --- |
| `401 Unauthorized` on login | Account is a UniFi Cloud/SSO user instead of a local-only user, or credentials are wrong |
| `SSLCertVerificationError` | Self-signed UDM Pro cert; pin the console cert or temporarily set `UNIFI_VERIFY_TLS=false` |
| `WAN Latency` panel is empty | Firmware does not expose `latency` or `uptime_stats.WAN.latency_average` in `stat/health`; inspect `fixtures_live/stat_health.json` |
| `rx_rate` / `tx_rate` missing on first poll | Expected: rates require at least two consecutive polls (`POLL_INTERVAL_SECONDS`) |
| `collector` fails on InfluxDB startup | Check `docker compose logs influxdb` and ensure `INFLUX_ADMIN_PASSWORD` and `INFLUX_TOKEN` are set in `.env` |

---

## 8. Multi-Controller Operations (Node.js + SQLite Stack, Phase 12+)

The active production codebase runs natively via `node backend/server.mjs` and the Vite React UI (`frontend/`), backed by SQLite (`data/unifi_history.db`).

### Encryption Key & SSRF Policy
- **Master Key:** Set `UNIFI_SECRET_KEY` (64 hex chars / 32-byte key or passphrase) in `.env` for production deployments. If unset and `UNIFI_REQUIRE_SECRET_KEY` is not `"true"`, the backend auto-generates and persists a local key in `data/.unifi_master_key`.
- **Allowed Targets:** Controller URLs must use `https://` and resolve to RFC1918 private networks (or explicit entries in `UNIFI_ALLOWED_CONTROLLER_CIDRS` / `UNIFI_ALLOWED_CONTROLLER_HOSTS`). Loopback and cloud metadata IPs (`169.254.169.254`) are blocked.

### Managing Multiple Controllers
1. **Primary Bootstrap:** On first startup after upgrading to migration `010`, `.env` (`UNIFI_HOST`, `UNIFI_API_KEY`, `UNIFI_LOCAL_*`) bootstraps `ctrl-primary` automatically.
2. **Adding Controllers:** Sign in as `administrator`, open **Administration → Device Management** (`/admin/devices`), click **Add UniFi Controller**, run **Test Connection**, and save. Wait or click **Sync** to populate historical metrics immediately.
3. **Rotating Keys:** Click **Keys** on a controller row; credential fields always open blank so existing encrypted secrets never leave the server.
4. **Switching Context:** Any user role (`viewer`, `network_operator`, `investigator`, `auditor`, `administrator`) can switch active controllers using the **Managed UniFi Controller** selector in the Top Bar; selection persists server-side per user/role (`GET/PUT /api/v1/users/me/preferences/selected-device`).
5. **Safe Upgrade Checkpointing:** Before backing up or offline-migrating `data/unifi_history.db`, stop the backend daemon cleanly and run `PRAGMA wal_checkpoint(TRUNCATE);` so `.db-wal` changes are flushed into the main `.db` file.

---

## 9. Public Wall Display Operations (`/display`, Phase 13)

The unauthenticated wall display at `http://localhost:5175/display` (and `/api/public/display/*`) is **disabled by default (`DISPLAY_ENABLED=false`)**, returning `404` until explicitly enabled in `.env`.

### Enabling the Public Display in `.env`
Add the following variables to `.env` and restart `node backend/server.mjs`:
```dotenv
DISPLAY_ENABLED=true
DISPLAY_DEFAULT_DEVICE_ID=ctrl-primary
DISPLAY_ALLOWED_DEVICE_IDS=ctrl-primary
DISPLAY_USER_LABEL_MODE=hostname
DISPLAY_SHOW_USER_IPS=true
DISPLAY_SHOW_USERS=true
# Optional restrictions (leave unset/empty unless needed):
# DISPLAY_ALLOWED_NETWORKS=172.17.0.0/16,127.0.0.1/32
# DISPLAY_ACCESS_TOKEN=your-shared-kiosk-secret
```

### Supported `/display` URL Parameters
- `?device=<controllerId>` — managed controller ID (must be in `DISPLAY_ALLOWED_DEVICE_IDS`; defaults to `DISPLAY_DEFAULT_DEVICE_ID`).
- `?ap=<apDeviceId>` — pins rankings and summary counts to a single Access Point (takes precedence over auto-slideshow; `?ap=all` pins All Access Points).
- `?slideshow=1|0` — explicitly enables or disables automatic rotation between `Ayushman` and `Gen-Reg` Access Points (defaults to enabled when both APs exist and no `?ap=` override is present; persisted locally unless overridden in the URL).
- `?slideInterval=15..300` — seconds spent per AP slide during slideshow rotation (default `30`; UI presets `15s`, `30s`, `60s`, `120s`, `180s`).
- `?range=1h|6h|24h|7d` — default `24h`.
- `?refresh=15..300` — background refresh cadence in seconds (default `30`; never shorter than the `15s` cache TTL).
- `?theme=dark|light` — default `dark`.
- `?kiosk=1` — hides slideshow buttons, filter controls, range buttons, and fullscreen toggle for unattended TVs while still rendering active AP badges, countdowns, and icons.
- `?key=<token>` — required only when `DISPLAY_ACCESS_TOKEN` is configured.

### Visual Icons, Slideshow & Attribution Notes
- **Icons & Full Names:** Application Ranking renders bundled SVG brand/protocol marks and the local EyeSmart EMR PNG asset (`frontend/src/assets/eyesmart-emr.png`) without external CDN calls; User Ranking renders classified `device_type` icons (`desktop`, `laptop`, `smartphone`, `tablet`, `smart_tv`, `printer`, `server`, `network_device`, `unknown`) without guessing opaque/IP labels. Application and device names wrap cleanly without CSS truncation.
- **Label modes (`DISPLAY_USER_LABEL_MODE` & `DISPLAY_SHOW_USER_IPS`):** `masked` (default in code, e.g. `ayu••••top`), `alias` (daily-stable `Device NN`), or `hostname` (full client hostname). Set `DISPLAY_SHOW_USER_IPS=true` to include each client's IP as a sub-heading under the full device name on internal LAN TV displays, or `DISPLAY_SHOW_USERS=false` to hide User Ranking completely.
- **Excluded fields:** Public API responses contain strictly allow-listed metrics (`rank`, `name`/`label`, `category`, `device_type`, `bytes_rx`, `bytes_tx`, `bytes_total`, `share_pct`, totals, counts, scope, `attribution_rule`, `resolution`, `last_updated_at`, `data_age_seconds`). MAC addresses, IPs, URLs, credentials, domains, audit logs, and alerts are never returned.
- **Access Point Attribution:** Traffic is attributed using the controller's latest `client_association` snapshot. Wired clients appear only under **All Access Points**; clients without a determined AP are excluded from single-AP views; roaming clients appear under their latest associated AP.
- **Disabling Instantly:** Set `DISPLAY_ENABLED=false` in `.env` (or remove it) so `/display` and `/api/public/display/*` return `404 Display unavailable`.
