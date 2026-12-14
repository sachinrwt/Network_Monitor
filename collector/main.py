"""Entry point and polling scheduler for the UniFi Network Monitor collector."""

from __future__ import annotations

import logging
import signal
import threading

from influxdb_client import Point

from collectors import RateTracker, collect_clients, collect_devices, collect_health
from config import Settings
from storage import InfluxStorage
from unifi_client import UniFiClient

log = logging.getLogger("collector")


def run_once(
    unifi: UniFiClient,
    storage: InfluxStorage,
    rate_tracker: RateTracker,
) -> int:
    """Execute one poll cycle across clients, health, and devices."""
    clients = unifi.clients()
    health = unifi.health()
    devices = unifi.devices()

    points = (
        collect_clients(clients, rate_tracker=rate_tracker)
        + collect_health(health, active_client_count=len(clients))
        + collect_devices(devices)
    )
    points.append(
        Point("collector_heartbeat")
        .field("ok", 1)
        .field("points_written", len(points))
    )
    return storage.write_points(points)


def main() -> None:
    settings = Settings.from_env()
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.INFO),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

    unifi = UniFiClient(
        host=settings.unifi_host,
        user=settings.unifi_user,
        password=settings.unifi_pass,
        site=settings.unifi_site,
        verify_tls=settings.unifi_verify_tls,
    )
    storage = InfluxStorage(
        url=settings.influx_url,
        token=settings.influx_token,
        org=settings.influx_org,
        bucket=settings.influx_bucket,
    )
    rate_tracker = RateTracker()

    stop_event = threading.Event()

    def _handle_signal(signum: int, _frame: object) -> None:
        log.info("Received signal %s; shutting down", signum)
        stop_event.set()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    log.info(
        "Starting UniFi collector for %s (site=%s, interval=%ss)",
        settings.unifi_host,
        settings.unifi_site,
        settings.poll_interval_seconds,
    )

    try:
        while not stop_event.is_set():
            try:
                written = run_once(unifi, storage, rate_tracker)
                log.info("Poll succeeded; wrote %d points", written)
            except Exception:
                # Reset auth state so the next cycle performs a fresh login if needed.
                unifi.authenticated = False
                log.exception("Poll failed; will retry on next interval")

            stop_event.wait(settings.poll_interval_seconds)
    finally:
        unifi.close()
        storage.close()
        log.info("Collector stopped cleanly")


if __name__ == "__main__":
    main()
