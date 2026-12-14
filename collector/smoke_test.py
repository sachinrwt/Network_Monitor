"""Phase 0 smoke test: verify UDM Pro login and save raw JSON fixtures."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

from config import _parse_verify_tls, _require_env
from unifi_client import UniFiClient

ENDPOINTS = ("stat/sta", "stat/health", "stat/device", "rest/networkconf")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Smoke test UDM Pro internal API and capture raw JSON fixtures."
    )
    parser.add_argument(
        "--out-dir",
        default="fixtures_live",
        help="Directory where captured JSON files will be written (default: fixtures_live)",
    )
    args = parser.parse_args()

    host = _require_env("UNIFI_HOST")
    user = _require_env("UNIFI_USER")
    password = _require_env("UNIFI_PASS")
    site = os.getenv("UNIFI_SITE", "default").strip() or "default"
    verify_tls = _parse_verify_tls(os.getenv("UNIFI_VERIFY_TLS"))

    out_path = Path(args.out_dir)
    out_path.mkdir(parents=True, exist_ok=True)

    client = UniFiClient(
        host=host,
        user=user,
        password=password,
        site=site,
        verify_tls=verify_tls,
    )
    try:
        client.login()
        print(f"Login succeeded against {host} (site={site})")
        for endpoint in ENDPOINTS:
            payload = client.get_raw(endpoint)
            records = payload.get("data", [])
            filename = endpoint.replace("/", "_") + ".json"
            target = out_path / filename
            target.write_text(json.dumps(payload, indent=2), encoding="utf-8")
            count = len(records) if isinstance(records, list) else 1
            print(f"  {endpoint}: {count} record(s) -> {target}")
    finally:
        client.close()


if __name__ == "__main__":
    main()
