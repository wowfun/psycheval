"""Read the workbench's Dataset collection as a short-lived annotator session."""

from __future__ import annotations

import socket
import ssl
import time
from contextlib import suppress
from pathlib import Path
from typing import get_args

import httpx

from psycheval.harbor.task_metadata import validate_custom_metadata_key
from psycheval.serve.access import (
    ANNOTATOR_ROLE,
    SESSION_COOKIE_NAME,
    read_workspace_dotenv,
    validate_user_id,
)
from psycheval.state.task_columns import TaskColumnType

_SESSION = "api/session"
_DATASETS = "api/collections/datasets"
_REFRESH_TIMEOUT = 30.0


class RemoteError(ValueError):
    """Safe CLI diagnostic, independent of remote response content."""


def _settings(root):
    try:
        values = read_workspace_dotenv(root, interpolate=False)
    except FileNotFoundError:
        raise RemoteError("missing workspace .env file for --remote") from None

    def required(name):
        value = values.get(name)
        if not value:
            raise RemoteError(f"missing {name} in workspace .env")
        return value

    address = required("PEVAL_REMOTE_URL")
    try:
        url = httpx.URL(address)
        if (
            url.scheme not in ("http", "https")
            or not url.host
            or url.userinfo
            or url.query
            or url.fragment
        ):
            raise ValueError
    except (httpx.InvalidURL, ValueError):
        raise RemoteError("invalid PEVAL_REMOTE_URL in workspace .env") from None
    user_id = validate_user_id(required("PEVAL_REMOTE_ANNOTATOR_USER_ID"))
    return url, {
        "role": ANNOTATOR_ROLE,
        "user_id": user_id,
        "password": required("PEVAL_REMOTE_ANNOTATOR_PASSWORD"),
    }


def _request(client, method, path, **kwargs):
    response = client.request(method, path, **kwargs)
    if response.status_code != 200:
        reason = "workbench request failed"
        if path == _SESSION and method == "POST":
            reason = {
                401: "annotator credentials rejected",
                409: "annotator login is disabled",
                429: "annotator login rate limited",
            }.get(response.status_code, "annotator login failed")
        raise RemoteError(f"remote {reason} (HTTP {response.status_code})")
    value = response.json()
    if not isinstance(value, dict):
        raise RemoteError("invalid remote workbench response")
    return value


def _verify_session(value, user_id):
    if value.get("role") != ANNOTATOR_ROLE or value.get("user_id") != user_id:
        raise RemoteError("remote annotator session unavailable or expired")


def _snapshot(client):
    deadline = time.monotonic() + _REFRESH_TIMEOUT
    path = _DATASETS
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise RemoteError("timed out waiting for remote Task inventory")
        value = _request(client, "GET", path, timeout=remaining)
        if value["checking"] is True:
            time.sleep(min(0.5, remaining))
            path = _DATASETS + "/status"
            continue
        if (
            value["checking"] is not False
            or value["stale"] is not False
            or value.get("error")
            or type(value["generation"]) is not int
            or value["generation"] <= 0
        ):
            raise RemoteError("remote Task inventory is stale or unavailable")
        if path == _DATASETS:
            return value
        path = _DATASETS


def _inventory(value):
    # Check the structure needed to distinguish an empty table from a partial
    # or incompatible snapshot without reflecting server-supplied diagnostics.
    datasets, columns = value["datasets"], value["task_columns"]
    if not isinstance(datasets, list) or not isinstance(columns, list):
        raise RemoteError("invalid remote Dataset inventory")
    for column in columns:
        validate_custom_metadata_key(column["key"])
        if column.get("granularity", "task") not in ("task", "item") or column[
            "type"
        ] not in get_args(TaskColumnType):
            raise RemoteError("unsupported remote Task column")
    for dataset in datasets:
        if dataset.get("error") or dataset.get("task_count") is None:
            raise RemoteError("remote Dataset unavailable")
        if (
            not isinstance(dataset["id"], str)
            or type(dataset["task_count"]) is not int
            or not isinstance(dataset["tasks"], list)
            or len(dataset["tasks"]) != dataset["task_count"]
        ):
            raise RemoteError("incomplete remote Dataset inventory")
        for task in dataset["tasks"]:
            if (
                not isinstance(task["directory"], str)
                or not isinstance(task["scoring_items"], list)
                or not isinstance(task["task_comments"], list)
                or not isinstance(task.get("custom_metadata", {}), dict)
            ):
                raise RemoteError("invalid remote Task")
            for item in task["scoring_items"]:
                if (
                    not isinstance(item["id"], str)
                    or not isinstance(item["step"], str)
                    or not isinstance(item["type"], str)
                    or not isinstance(item["comments"], list)
                    or not isinstance(item.get("custom_metadata", {}), dict)
                ):
                    raise RemoteError("invalid remote scoring item")
    return datasets, columns


def _connection_error(exc):
    # Only use exception types. Messages may contain URLs or credentials.
    seen = set()
    while exc is not None and id(exc) not in seen:
        seen.add(id(exc))
        if isinstance(exc, ssl.SSLCertVerificationError):
            return "remote workbench TLS certificate verification failed"
        if isinstance(exc, ssl.SSLError):
            return "remote workbench TLS handshake failed"
        if isinstance(exc, socket.gaierror):
            return "remote workbench hostname resolution failed"
        if isinstance(exc, ConnectionRefusedError):
            return "remote workbench connection refused"
        exc = exc.__cause__ or exc.__context__
    return "remote workbench connection failed"


def remote_inventory(root: Path, *, trust_env: bool = False):
    url, credentials = _settings(root)
    try:
        with httpx.Client(
            base_url=url, timeout=30, follow_redirects=False, trust_env=trust_env
        ) as client:
            try:
                login = _request(client, "POST", _SESSION, json=credentials)
                _verify_session(login, credentials["user_id"])
                if not client.cookies.get(SESSION_COOKIE_NAME):
                    raise RemoteError("missing remote annotator session cookie")
                value = _snapshot(client)
                # The collection also permits guests. Detect a session that
                # expired during the read before accepting the result.
                _verify_session(
                    _request(client, "GET", _SESSION), credentials["user_id"]
                )
                return _inventory(value)
            finally:
                if SESSION_COOKIE_NAME in client.cookies:
                    with suppress(httpx.HTTPError, httpx.InvalidURL):
                        client.delete(_SESSION, timeout=5)
    except RemoteError:
        raise
    except httpx.TimeoutException:
        raise RemoteError("remote workbench request timed out") from None
    except httpx.ProxyError:
        raise RemoteError("remote workbench proxy connection failed") from None
    except httpx.ConnectError as exc:
        raise RemoteError(_connection_error(exc)) from None
    except OSError:
        raise RemoteError("cannot load remote workbench TLS settings") from None
    except (httpx.HTTPError, httpx.InvalidURL, httpx.CookieConflict):
        raise RemoteError("remote workbench connection failed") from None
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        raise RemoteError("invalid remote workbench response") from None
