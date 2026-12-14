"""Environment-based configuration for the UniFi collector."""

from __future__ import annotations

import os
from dataclasses import dataclass


def _require_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise ValueError(f"Missing required environment variable: {name}")
    return value


def _parse_verify_tls(raw: str | None) -> bool | str:
    """Parse UNIFI_VERIFY_TLS into bool or a CA/cert file path."""
    if raw is None or raw.strip() == "":
        return True
    cleaned = raw.strip()
    lowered = cleaned.lower()
    if lowered in {"1", "true", "yes"}:
        return True
    if lowered in {"0", "false", "no"}:
        return False
    return cleaned


@dataclass(frozen=True)
class Settings:
    """Validated runtime settings loaded from environment variables."""

    unifi_host: str
    unifi_user: str
    unifi_pass: str
    unifi_site: str
    unifi_verify_tls: bool | str
    poll_interval_seconds: int
    log_level: str
    influx_url: str
    influx_token: str
    influx_org: str
    influx_bucket: str

    @classmethod
    def from_env(cls) -> "Settings":
        """Load and validate configuration from process environment variables."""
        interval = int(os.getenv("POLL_INTERVAL_SECONDS", "60"))
        if interval <= 0:
            raise ValueError("POLL_INTERVAL_SECONDS must be greater than 0")

        return cls(
            unifi_host=_require_env("UNIFI_HOST").rstrip("/"),
            unifi_user=_require_env("UNIFI_USER"),
            unifi_pass=_require_env("UNIFI_PASS"),
            unifi_site=os.getenv("UNIFI_SITE", "default").strip() or "default",
            unifi_verify_tls=_parse_verify_tls(os.getenv("UNIFI_VERIFY_TLS")),
            poll_interval_seconds=interval,
            log_level=os.getenv("LOG_LEVEL", "INFO").strip().upper() or "INFO",
            influx_url=_require_env("INFLUX_URL").rstrip("/"),
            influx_token=_require_env("INFLUX_TOKEN"),
            influx_org=_require_env("INFLUX_ORG"),
            influx_bucket=_require_env("INFLUX_BUCKET"),
        )
