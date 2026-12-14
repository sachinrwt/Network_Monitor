"""Unit tests for UniFiClient session authentication and 401 refresh behavior."""

from __future__ import annotations

from pathlib import Path
import sys
from unittest.mock import MagicMock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from unifi_client import UniFiClient


def _mock_response(status_code: int, payload: dict, headers: dict | None = None) -> MagicMock:
    resp = MagicMock()
    resp.status_code = status_code
    resp.headers = headers or {}
    resp.json.return_value = payload
    resp.raise_for_status.return_value = None
    return resp


def test_client_logs_in_and_reauthenticates_on_401() -> None:
    client = UniFiClient("https://192.168.1.1/", "monitor", "secret", verify_tls=False)

    login_resp_1 = _mock_response(200, {"unique_id": "1"}, {"X-CSRF-Token": "csrf-1"})
    expired_resp = _mock_response(401, {"meta": {"rc": "error"}})
    login_resp_2 = _mock_response(200, {"unique_id": "1"}, {"X-CSRF-Token": "csrf-2"})
    ok_resp = _mock_response(200, {"data": [{"mac": "aa:bb:cc:dd:ee:01"}]})

    client.session.post = MagicMock(side_effect=[login_resp_1, login_resp_2])
    client.session.request = MagicMock(side_effect=[expired_resp, ok_resp])

    result = client.clients()

    assert result == [{"mac": "aa:bb:cc:dd:ee:01"}]
    assert client.session.post.call_count == 2
    assert client.session.request.call_count == 2
    assert client.csrf_token == "csrf-2"
    # Verify the second request sent the refreshed CSRF token
    _, second_kwargs = client.session.request.call_args_list[1]
    assert second_kwargs["headers"] == {"X-CSRF-Token": "csrf-2"}
