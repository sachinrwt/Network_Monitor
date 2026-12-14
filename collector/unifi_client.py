"""HTTP client for the UniFi Dream Machine Pro internal controller API."""

from __future__ import annotations

from typing import Any

import requests
import urllib3


class UniFiClient:
    """Session-authenticated client for the UniFi OS Network internal API."""

    def __init__(
        self,
        host: str,
        user: str,
        password: str,
        site: str = "default",
        verify_tls: bool | str = True,
        timeout: int = 20,
    ) -> None:
        self.host = host.rstrip("/")
        self.user = user
        self.password = password
        self.site = site
        self.timeout = timeout
        self.session = requests.Session()
        self.session.verify = verify_tls
        if verify_tls is False:
            urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)
        self.csrf_token: str | None = None
        self.authenticated = False

    def login(self) -> None:
        """Authenticate using a local-only account and store the CSRF token."""
        response = self.session.post(
            f"{self.host}/api/auth/login",
            json={"username": self.user, "password": self.password, "remember": True},
            timeout=min(self.timeout, 15),
        )
        response.raise_for_status()
        self.csrf_token = response.headers.get("X-CSRF-Token")
        self.authenticated = True

    def _site_url(self, path: str) -> str:
        clean_path = path.lstrip("/")
        return f"{self.host}/proxy/network/api/s/{self.site}/{clean_path}"

    def _request_raw(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        if not self.authenticated:
            self.login()

        headers = {"X-CSRF-Token": self.csrf_token} if self.csrf_token else {}
        url = self._site_url(path)
        response = self.session.request(
            method, url, headers=headers, timeout=self.timeout, **kwargs
        )
        if response.status_code == 401:
            # Session expired; re-authenticate once and retry the request.
            self.login()
            headers = {"X-CSRF-Token": self.csrf_token} if self.csrf_token else {}
            response = self.session.request(
                method, url, headers=headers, timeout=self.timeout, **kwargs
            )
        response.raise_for_status()
        payload = response.json()
        if isinstance(payload, dict):
            return payload
        return {"data": payload}

    def get(self, path: str) -> list[dict[str, Any]]:
        """Execute a GET request and return the controller response 'data' list."""
        data = self._request_raw("GET", path).get("data", [])
        return data if isinstance(data, list) else []

    def get_raw(self, path: str) -> dict[str, Any]:
        """Execute a GET request and return the full JSON envelope."""
        return self._request_raw("GET", path)

    def post(self, path: str, body: dict[str, Any]) -> list[dict[str, Any]]:
        """Execute a POST request and return the controller response 'data' list."""
        data = self._request_raw("POST", path, json=body).get("data", [])
        return data if isinstance(data, list) else []

    def clients(self) -> list[dict[str, Any]]:
        """Return currently active clients from stat/sta."""
        return self.get("stat/sta")

    def health(self) -> list[dict[str, Any]]:
        """Return subsystem health summary from stat/health."""
        return self.get("stat/health")

    def devices(self) -> list[dict[str, Any]]:
        """Return adopted UniFi devices from stat/device."""
        return self.get("stat/device")

    def networks(self) -> list[dict[str, Any]]:
        """Return configured networks and VLANs from rest/networkconf."""
        return self.get("rest/networkconf")

    def site_dpi(self, group_by: str = "by_app") -> list[dict[str, Any]]:
        """Return site-wide DPI statistics."""
        return self.post("stat/sitedpi", {"type": group_by})

    def client_dpi(self, macs: list[str], group_by: str = "by_app") -> list[dict[str, Any]]:
        """Return per-client DPI statistics for the given MAC addresses."""
        return self.post("stat/stadpi", {"type": group_by, "macs": macs})

    def close(self) -> None:
        """Close underlying HTTP connections."""
        self.session.close()
