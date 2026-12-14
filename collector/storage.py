"""InfluxDB 2.x storage wrapper for the UniFi collector."""

from __future__ import annotations

from typing import Sequence

from influxdb_client import InfluxDBClient, Point, WritePrecision
from influxdb_client.client.write_api import SYNCHRONOUS


class InfluxStorage:
    """Writes normalized metric points to an InfluxDB 2.x bucket."""

    def __init__(self, url: str, token: str, org: str, bucket: str) -> None:
        self.bucket = bucket
        self.org = org
        self._client = InfluxDBClient(url=url, token=token, org=org)
        self._write_api = self._client.write_api(write_options=SYNCHRONOUS)

    def write_points(self, points: Sequence[Point]) -> int:
        """Write a sequence of points synchronously and return the count written."""
        if not points:
            return 0
        self._write_api.write(
            bucket=self.bucket,
            org=self.org,
            record=list(points),
            write_precision=WritePrecision.S,
        )
        return len(points)

    def close(self) -> None:
        """Flush and close the InfluxDB client."""
        self._write_api.close()
        self._client.close()
