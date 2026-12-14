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
