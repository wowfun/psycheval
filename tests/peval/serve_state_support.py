from __future__ import annotations

import http.client
import os as os
import threading as threading
import time

from psycheval.inputs import (
    parse_adapter_assignments as parse_adapter_assignments,
)
from psycheval.serve import DEFAULT_PORT_END as DEFAULT_PORT_END
from psycheval.serve import DEFAULT_PORT_START as DEFAULT_PORT_START
from psycheval.serve import ECHARTS_ASSET_PATH as ECHARTS_ASSET_PATH
from psycheval.serve import HttpError as HttpError
from psycheval.serve import ServeRuntime as ServeRuntime
from psycheval.serve import cached_echarts_asset as cached_echarts_asset
from psycheval.serve import echarts_cache_path as echarts_cache_path
from psycheval.serve import load_serve_inputs as load_serve_inputs
from psycheval.serve import source_path_values as source_path_values
from psycheval.serve import workspace_relative_path as workspace_relative_path
from psycheval.state import REFRESH_LOG_LIMIT as REFRESH_LOG_LIMIT
from psycheval.state import (
    discover_complete_trial_cell_dirs as discover_complete_trial_cell_dirs,
)
from psycheval.state import (
    loaded_trial_cell_import_session as loaded_trial_cell_import_session,
)
from psycheval.state import open_workspace_state as open_workspace_state
from psycheval.state import resolve_workspace_root as resolve_workspace_root
from tests.peval.asgi_server import LocalHTTPServer as LocalHTTPServer
from tests.peval.asgi_server import bind_server as bind_server
from tests.peval.asgi_server import make_handler as make_handler
from tests.peval.cli_inputs_support import (
    write_trial_cell_artifacts as write_trial_cell_artifacts,
)
from tests.peval.peval_test_support import FIXTURES as FIXTURES
from tests.peval.peval_test_support import CustomPathAdapter as CustomPathAdapter
from tests.peval.peval_test_support import FakeEntryPoint as FakeEntryPoint
from tests.peval.peval_test_support import FakeEntryPoints as FakeEntryPoints
from tests.peval.peval_test_support import LoadedInputs as LoadedInputs
from tests.peval.peval_test_support import Path as Path
from tests.peval.peval_test_support import SimpleNamespace as SimpleNamespace
from tests.peval.peval_test_support import ToolConfig as ToolConfig
from tests.peval.peval_test_support import build_report as build_report
from tests.peval.peval_test_support import convert_records as convert_records
from tests.peval.peval_test_support import create_hermes_db as create_hermes_db
from tests.peval.peval_test_support import create_messages_db as create_messages_db
from tests.peval.peval_test_support import create_opencode_db as create_opencode_db
from tests.peval.peval_test_support import json as json
from tests.peval.peval_test_support import patch as patch
from tests.peval.peval_test_support import read_jsonl as read_jsonl
from tests.peval.peval_test_support import script_json as script_json
from tests.peval.peval_test_support import shutil as shutil
from tests.peval.peval_test_support import tempfile as tempfile
from tests.peval.peval_test_support import unittest as unittest


def peval_workspace(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "peval.toml").write_text("", encoding="utf-8")
    return root


def write_cached_analysis(
    root: Path,
    *,
    agent_id: str,
    session_id: str,
    summary: str,
    eval_slug: str = "default",
    cell_key: str = "session_t001",
) -> Path:
    path = (
        root / "runs" / eval_slug / agent_id / session_id / cell_key / "analysis.json"
    )
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"summary": summary, "checks": {}}),
        encoding="utf-8",
    )
    return path


def write_cached_markdown(
    root: Path,
    *,
    agent_id: str,
    session_id: str,
    markdown: str,
    eval_slug: str = "default",
    cell_key: str = "session_t001",
) -> Path:
    path = root / "runs" / eval_slug / agent_id / session_id / cell_key / "analysis.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(markdown, encoding="utf-8")
    return path


def write_cached_note(
    root: Path,
    *,
    agent_id: str,
    session_id: str,
    markdown: str,
    eval_slug: str = "default",
    cell_key: str = "session_t001",
) -> Path:
    path = root / "runs" / eval_slug / agent_id / session_id / cell_key / "notes.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(markdown, encoding="utf-8")
    return path


def serve_args(**overrides):
    values = {
        "path": None,
        "db": None,
        "session_id": None,
        "adapter": None,
        "note": [],
    }
    values.update(overrides)
    return SimpleNamespace(**values)


def sample_report(config: ToolConfig) -> dict:
    result = convert_records(
        read_jsonl(str(FIXTURES / "common_session.jsonl")),
        config,
    )
    return build_report(result, config, "common_session.jsonl")


def request_json(
    port: int,
    method: str,
    path: str,
    payload: dict,
    *,
    origin: str,
    request_headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], dict]:
    body = json.dumps(payload)
    headers = {
        "Content-Type": "application/json",
        "Origin": origin,
    }
    headers.update(request_headers or {})
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request(method, path, body=body, headers=headers)
    response = conn.getresponse()
    raw = response.read().decode("utf-8")
    result = json.loads(raw)
    response_headers = {key.lower(): value for key, value in response.getheaders()}
    conn.close()
    if response.status in {200, 202} and isinstance(result, dict):
        original_status = response.status
        operation_id = result.get("id") or result.get("operation_id")
        if operation_id:
            result = wait_for_catalog_operation(port, str(operation_id))
        if operation_id or (
            method in {"PATCH", "POST"}
            and path.startswith("/api/sources/")
            and result.get("generation")
        ):
            result = hydrate_legacy_catalog_response(port, result, payload)
        if original_status == 202:
            return 200, response_headers, result
    return response.status, response_headers, result


def raw_get_json(port: int, path: str) -> tuple[int, dict]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", path)
    response = conn.getresponse()
    raw = response.read().decode("utf-8")
    conn.close()
    return response.status, json.loads(raw)


def _wait_until_settled(read_status):
    deadline = time.monotonic() + 10
    while True:
        state, result = read_status()
        if state not in {"queued", "running"}:
            return result
        if time.monotonic() >= deadline:
            raise AssertionError(f"Catalog operation did not finish: {result}")
        time.sleep(0.01)


def wait_for_catalog_operation(port: int, operation_id: str) -> dict:
    def read_status():
        status, operation = raw_get_json(port, f"/api/operations/{operation_id}")
        return operation.get("state") if status == 200 else None, operation

    return _wait_until_settled(read_status)


def wait_catalog_operation(catalog, operation_id: str):
    def read_status():
        operation = catalog.operation(operation_id)
        return operation.state, operation

    return _wait_until_settled(read_status)


def hydrate_legacy_catalog_response(
    port: int,
    result: dict,
    request_payload: dict,
) -> dict:
    sources: list[dict] = []
    page_number = 1
    while True:
        status, page = raw_get_json(
            port,
            f"/api/catalog?state=all&surface=sources&page={page_number}&page_size=100",
        )
        if status != 200:
            break
        sources.extend(page.get("items") or [])
        if len(sources) >= int(page.get("total") or 0):
            break
        page_number += 1
    hydrated = {**result, "sources": sources, "loading": False}
    report_state = str(request_payload.get("report_source_state") or "active")
    report_sources = [
        source
        for source in sources
        if source.get("readable") is not False
        and (
            report_state == "all"
            or (report_state == "archived" and source.get("active") is False)
            or (report_state == "active" and source.get("active") is not False)
        )
    ]
    hydrated["report"] = legacy_catalog_report(port, report_sources)
    hydrated["report_source_key"] = (
        report_sources[0]["source_key"] if report_sources else None
    )
    hydrated["report_source_state"] = report_state
    status, reports = raw_get_json(port, "/api/reports")
    if status == 200:
        hydrated["reports"] = (
            reports if isinstance(reports, list) else reports.get("reports", [])
        )
    else:
        hydrated["reports"] = []
    if (result.get("id") or result.get("operation_id")) and (
        result.get("kind") or result.get("operation_type")
    ) == "source-import":
        entries: list[dict] = []
        for item in sorted(
            [*(result.get("successes") or []), *(result.get("failures") or [])],
            key=lambda entry: int(entry.get("index") or 0),
        ):
            source = item.get("item") if isinstance(item.get("item"), dict) else {}
            entry = {
                "path": item.get("path") or source.get("path"),
                "status": item.get("status"),
            }
            if item.get("source_keys") is not None:
                entry["source_keys"] = item.get("source_keys")
            if item.get("error"):
                entry["error"] = item["error"]
            entries.append(entry)
        hydrated["import_results"] = entries
    elif isinstance(result.get("result"), dict):
        if result["result"].get("import_results") is not None:
            hydrated["import_results"] = result["result"]["import_results"]
    return hydrated


def legacy_catalog_report(port: int, sources: list[dict]) -> dict:
    combined = {
        "schema_version": 19,
        "includes": ["core"],
        "trajectory": [],
        "trajectory_meta": [],
        "annotations": {"notes": [], "analysis": [], "report_notes": []},
    }
    for source in sources:
        status, envelope = raw_get_json(
            port,
            f"/api/sources/{source['source_key']}",
        )
        if status != 200:
            continue
        report = envelope.get("report") or {}
        combined["trajectory"].extend(report.get("trajectory") or [])
        combined["trajectory_meta"].extend(report.get("trajectory_meta") or [])
        annotations = report.get("annotations") or {}
        for key in ("notes", "analysis", "report_notes"):
            combined["annotations"][key].extend(annotations.get(key) or [])
    return combined


def request_bytes(port: int, path: str) -> tuple[int, dict[str, str], bytes]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    conn.request("GET", path)
    response = conn.getresponse()
    body = response.read()
    response_headers = {key.lower(): value for key, value in response.getheaders()}
    conn.close()
    return response.status, response_headers, body


def request_text(port: int, path: str) -> tuple[int, dict[str, str], str]:
    status, headers, body = request_bytes(port, path)
    return status, headers, body.decode("utf-8")


if __name__ == "__main__":
    unittest.main()
