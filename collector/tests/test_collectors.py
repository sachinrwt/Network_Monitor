"""Unit tests for metric collectors using saved JSON fixtures."""

from __future__ import annotations

import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from collectors import RateTracker, collect_clients, collect_devices, collect_health

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def _load_fixture(name: str) -> list[dict]:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))["data"]


def test_collect_clients_first_and_second_poll_rates() -> None:
    now = 100.0
    tracker = RateTracker(clock=lambda: now)
    raw_clients = _load_fixture("stat_sta.json")

    first_points = collect_clients(raw_clients, rate_tracker=tracker)
    assert len(first_points) == 2
    lp_first = first_points[0].to_line_protocol()
    assert "client_traffic," in lp_first
    assert "mac=aa:bb:cc:dd:ee:01" in lp_first
    assert "hostname=laptop-01" in lp_first
    assert "network=Corporate" in lp_first
    assert "rx_bytes=1000000i" in lp_first
    assert "signal=-58i" in lp_first
    assert "satisfaction=98i" in lp_first
    assert "rx_rate=" not in lp_first

    # Wired client uses sw_mac fallback and omits missing wireless signal/satisfaction
    lp_wired = first_points[1].to_line_protocol()
    assert "hostname=printer-lobby" in lp_wired
    assert "ap_mac=11:22:33:44:55:02" in lp_wired
    assert "signal=" not in lp_wired

    # Second poll 10 seconds later computes bytes/sec rates
    now = 110.0
    updated_clients = [
        {**raw_clients[0], "rx_bytes": 1050000, "tx_bytes": 260000},
        raw_clients[1],
    ]
    second_points = collect_clients(updated_clients, rate_tracker=tracker)
    lp_second = second_points[0].to_line_protocol()
    assert "rx_rate=5000.0" in lp_second
    assert "tx_rate=1000.0" in lp_second


def test_rate_tracker_skips_counter_reset() -> None:
    now = 10.0
    tracker = RateTracker(clock=lambda: now)
    assert tracker.compute_rates("aa:bb", 5000, 1000) == (None, None)

    now = 20.0
    # Counter reset (new value lower than previous)
    assert tracker.compute_rates("aa:bb", 100, 50) == (None, None)

    now = 30.0
    assert tracker.compute_rates("aa:bb", 1100, 550) == (100.0, 50.0)


def test_collect_health_extracts_wan_metrics_and_latency() -> None:
    subsystems = _load_fixture("stat_health.json")
    points = collect_health(subsystems, active_client_count=10)
    assert len(points) == 1
    lp = points[0].to_line_protocol()
    assert "site_load " in lp
    assert "wan_rx_rate=1250000.5" in lp
    assert "wan_tx_rate=320000.25" in lp
    assert "num_sta=42i" in lp
    assert "latency=14.2" in lp


def test_collect_health_falls_back_when_wan_missing_num_sta() -> None:
    points = collect_health([{"subsystem": "wan", "rx_bytes-r": 100, "tx_bytes-r": 50}], 7)
    assert len(points) == 1
    assert "num_sta=7i" in points[0].to_line_protocol()


def test_collect_devices_parses_stringified_system_stats() -> None:
    devices = _load_fixture("stat_device.json")
    points = collect_devices(devices)
    assert len(points) == 2

    lp0 = points[0].to_line_protocol()
    assert "device_health," in lp0
    assert "device_mac=11:22:33:44:55:00" in lp0
    assert "name=UDM\\ Pro" in lp0
    assert "model=UDMPRO" in lp0
    assert "cpu=18.5" in lp0
    assert "mem=62.1" in lp0
    assert "uptime=864000i" in lp0
    assert "state=1i" in lp0

    lp1 = points[1].to_line_protocol()
    assert "name=AP-Floor1" in lp1
    assert "num_sta=19i" in lp1
