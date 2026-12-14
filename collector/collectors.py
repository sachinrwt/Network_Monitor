"""Metric normalization functions converting UniFi JSON payloads to InfluxDB points."""

from __future__ import annotations

import logging
import time
from typing import Any, Callable

from influxdb_client import Point

log = logging.getLogger("collector.collectors")


def _safe_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _safe_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


class RateTracker:
    """Computes per-second rates from cumulative byte counters across polls."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._previous: dict[str, tuple[float, int, int]] = {}

    def compute_rates(
        self, key: str, rx_bytes: int, tx_bytes: int
    ) -> tuple[float | None, float | None]:
        """Return (rx_rate, tx_rate) in bytes/sec, or (None, None) on first sample/reset."""
        now = self._clock()
        prev = self._previous.get(key)
        self._previous[key] = (now, rx_bytes, tx_bytes)
        if prev is None:
            return None, None

        prev_time, prev_rx, prev_tx = prev
        dt = now - prev_time
        if dt <= 0:
            return None, None

        rx_delta = rx_bytes - prev_rx
        tx_delta = tx_bytes - prev_tx
        if rx_delta < 0 or tx_delta < 0:
            log.debug("Counter reset detected for %s; skipping rate for this sample", key)
            return None, None

        return round(rx_delta / dt, 2), round(tx_delta / dt, 2)


def collect_clients(
    clients: list[dict[str, Any]],
    rate_tracker: RateTracker | None = None,
) -> list[Point]:
    """Build client_traffic points from stat/sta client records."""
    points: list[Point] = []
    for client in clients:
        mac = str(client.get("mac", "")).strip().lower()
        if not mac:
            continue

        hostname = (
            client.get("hostname")
            or client.get("name")
            or client.get("oui")
            or "unknown"
        )
        network = client.get("network") or "unknown"
        ap_mac = str(client.get("ap_mac") or client.get("sw_mac") or "wired").lower()

        rx_bytes = _safe_int(client.get("rx_bytes")) or 0
        tx_bytes = _safe_int(client.get("tx_bytes")) or 0

        point = (
            Point("client_traffic")
            .tag("mac", mac)
            .tag("hostname", str(hostname))
            .tag("network", str(network))
            .tag("ap_mac", ap_mac)
            .field("rx_bytes", rx_bytes)
            .field("tx_bytes", tx_bytes)
        )

        if rate_tracker is not None:
            rx_rate, tx_rate = rate_tracker.compute_rates(mac, rx_bytes, tx_bytes)
            if rx_rate is not None and tx_rate is not None:
                point = point.field("rx_rate", rx_rate).field("tx_rate", tx_rate)

        signal = _safe_int(client.get("signal"))
        if signal is not None:
            point = point.field("signal", signal)

        satisfaction = _safe_int(client.get("satisfaction"))
        if satisfaction is not None and satisfaction >= 0:
            point = point.field("satisfaction", satisfaction)

        points.append(point)
    return points


def _extract_wan_latency(wan_sub: dict[str, Any]) -> float | None:
    direct = _safe_float(wan_sub.get("latency"))
    if direct is not None:
        return direct
    uptime_stats = wan_sub.get("uptime_stats")
    if isinstance(uptime_stats, dict):
        wan_stats = uptime_stats.get("WAN")
        if isinstance(wan_stats, dict):
            return _safe_float(wan_stats.get("latency_average"))
    return None


def collect_health(
    health_subsystems: list[dict[str, Any]],
    active_client_count: int | None = None,
) -> list[Point]:
    """Build site_load points from stat/health subsystem records."""
    wan_sub: dict[str, Any] | None = None
    total_sta = 0
    saw_sta_count = False

    for sub in health_subsystems:
        name = sub.get("subsystem")
        if name == "wan":
            wan_sub = sub
        if name in {"wlan", "lan"}:
            sta = _safe_int(sub.get("num_sta"))
            if sta is not None:
                total_sta += sta
                saw_sta_count = True

    if wan_sub is None:
        return []

    wan_rx_rate = _safe_float(wan_sub.get("rx_bytes-r")) or 0.0
    wan_tx_rate = _safe_float(wan_sub.get("tx_bytes-r")) or 0.0
    wan_sta = _safe_int(wan_sub.get("num_sta"))
    if wan_sta is not None and wan_sta > 0:
        num_sta = wan_sta
    elif saw_sta_count:
        num_sta = total_sta
    else:
        num_sta = active_client_count or 0

    point = (
        Point("site_load")
        .field("wan_rx_rate", wan_rx_rate)
        .field("wan_tx_rate", wan_tx_rate)
        .field("num_sta", num_sta)
    )
    latency = _extract_wan_latency(wan_sub)
    if latency is not None:
        point = point.field("latency", latency)

    return [point]


def collect_devices(devices: list[dict[str, Any]]) -> list[Point]:
    """Build device_health points from stat/device records."""
    points: list[Point] = []
    for dev in devices:
        mac = str(dev.get("mac", "")).strip().lower()
        if not mac:
            continue

        name = dev.get("name") or dev.get("hostname") or mac
        model = dev.get("model") or "unknown"
        sys_stats = dev.get("system-stats")
        if not isinstance(sys_stats, dict):
            sys_stats = {}

        cpu = _safe_float(sys_stats.get("cpu"))
        if cpu is None:
            cpu = _safe_float(dev.get("cpu"))

        mem = _safe_float(sys_stats.get("mem"))
        if mem is None:
            mem = _safe_float(dev.get("mem"))

        uptime = _safe_int(dev.get("uptime"))
        num_sta = _safe_int(dev.get("num_sta"))
        state = _safe_int(dev.get("state"))

        point = (
            Point("device_health")
            .tag("device_mac", mac)
            .tag("name", str(name))
            .tag("model", str(model))
        )

        has_field = False
        for field_name, val in (
            ("cpu", cpu),
            ("mem", mem),
            ("uptime", uptime),
            ("num_sta", num_sta),
            ("state", state),
        ):
            if val is not None:
                point = point.field(field_name, val)
                has_field = True

        if has_field:
            points.append(point)
    return points
