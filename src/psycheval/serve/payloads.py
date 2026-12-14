from __future__ import annotations

import json
import os
import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import unquote

from psycheval.adapters import adapter_for, available_adapter_ids, normalize_adapter_id
from psycheval.inputs import infer_adapter_from_path, validate_selected_adapter
from psycheval.metric_contract import selected_metric_ids, validate_metric_id_syntax
from psycheval.serve.constants import (
    WINDOWS_DRIVE_MOUNT_ROOT,
    WINDOWS_DRIVE_PATH_RE,
)
from psycheval.serve.errors import HttpError
from psycheval.serve.path_inputs import (
    source_path_lines,
    unquote_path_token,
    validate_path_token,
)
from psycheval.state import CatalogQuery, ServeStateStore
from psycheval.state.catalog_queries import parse_numeric_filters, parse_review_filters
from psycheval.state.catalog_summaries import grouping_fields
from psycheval.state.numeric_filters import NumericFilter
from psycheval.workspace_views import (
    BROWSER_VIEW_LIMIT,
    WorkspaceView,
    browser_views_from_payload,
)

SUMMARY_STATISTIC_VALUES = frozenset({"mean", "min", "q1", "p50", "q3", "p95", "max"})


@dataclass(frozen=True)
class SummaryExportPayload:
    scope: str
    aggregate_filters: dict = field(default_factory=dict)
    comparison_groups: tuple[str | None, ...] | None = None
    metrics: tuple[str, ...] = ()
    query: CatalogQuery | None = None
    query_views: tuple[str, ...] = ()
    views: tuple[str, ...] = ()
    group_by: tuple[str, ...] = ("agent",)
    statistic: str = "mean"
    browser_views: tuple[WorkspaceView, ...] = ()
    inline_views: tuple[CatalogQuery, ...] = ()


@dataclass(frozen=True)
class CatalogSummaryPayload:
    query: CatalogQuery
    views: tuple[str, ...]
    browser_views: tuple[WorkspaceView, ...]
    group_by: tuple[str, ...]
    inline_views: tuple[CatalogQuery, ...] = ()


_CATALOG_SUMMARY_QUERY_FIELDS = frozenset(
    {
        "state",
        "search",
        "categories",
        "tags",
        "agents",
        "models",
        "tasks",
        "jobs",
        "providers",
        "datasets",
        "results",
        "views",
        "browser_views",
    }
)


def catalog_post_query_payload(
    value: Any,
) -> tuple[CatalogQuery, tuple[str, ...], Any, tuple[CatalogQuery, ...]]:
    if not isinstance(value, dict):
        raise HttpError(400, "catalog query must be an object")
    required_fields = {
        "state",
        "page",
        "page_size",
        "search",
        "sort",
        "direction",
        "categories",
        "tags",
        "agents",
        "models",
        "results",
        "views",
        "browser_views",
    }
    optional_fields = {
        "numeric",
        "review_filters",
        "flattened",
        "tasks",
        "jobs",
        "providers",
        "datasets",
        "review_comments",
        "inline_views",
        "metric_scope",
    }
    if not required_fields.issubset(value) or not set(value).issubset(
        required_fields | optional_fields
    ):
        raise HttpError(400, "catalog query fields are invalid")
    page = value.get("page")
    page_size = value.get("page_size")
    if isinstance(page, bool) or not isinstance(page, int):
        raise HttpError(400, "query page must be an integer")
    if isinstance(page_size, bool) or not isinstance(page_size, int):
        raise HttpError(400, "query page_size must be an integer")
    try:
        query = CatalogQuery(
            state=_required_text(value.get("state"), "query state"),
            flattened=value.get("flattened", False),
            review_filters=parse_review_filters(value.get("review_filters", {})),
            numeric=parse_numeric_filters(value.get("numeric", {})),
            metric_scope=_required_text(
                value.get("metric_scope", "family"), "metric scope"
            ),
            page=page,
            page_size=page_size,
            search=_string_value(value.get("search"), "query search"),
            sort=_required_text(value.get("sort"), "query sort"),
            direction=_required_text(value.get("direction"), "query direction"),
            categories=tuple(
                _string_array(value.get("categories"), "query categories")
            ),
            tags=tuple(_string_array(value.get("tags"), "query tags")),
            agents=tuple(_string_array(value.get("agents"), "query agents")),
            models=tuple(_string_array(value.get("models"), "query models")),
            results=tuple(_string_array(value.get("results"), "query results")),
            tasks=tuple(_string_array(value.get("tasks", []), "query tasks")),
            datasets=tuple(_string_array(value.get("datasets", []), "query datasets")),
            jobs=tuple(_string_array(value.get("jobs", []), "query jobs")),
            providers=tuple(
                _string_array(value.get("providers", []), "query providers")
            ),
            review_comments=tuple(
                _string_array(value.get("review_comments", []), "query review_comments")
            ),
        ).normalized()
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc
    return (
        query,
        tuple(_string_array(value.get("views"), "query views")),
        value.get("browser_views"),
        inline_view_queries(value.get("inline_views", [])),
    )


def _strict_catalog_summary_query_payload(
    query_value: object,
) -> tuple[
    CatalogQuery, tuple[str, ...], tuple[WorkspaceView, ...], tuple[CatalogQuery, ...]
]:
    if not isinstance(query_value, dict):
        raise HttpError(400, "query must be an object")
    if (
        set(query_value)
        - {
            "inline_views",
            "metric_scope",
            "review_comments",
            "numeric",
            "review_filters",
            "flattened",
        }
        != _CATALOG_SUMMARY_QUERY_FIELDS
    ):
        raise HttpError(400, "catalog query fields are invalid")
    try:
        query = CatalogQuery(
            state=_required_text(query_value.get("state"), "query state"),
            flattened=query_value.get("flattened", False),
            review_filters=parse_review_filters(query_value.get("review_filters", {})),
            numeric=parse_numeric_filters(query_value.get("numeric", {})),
            metric_scope=_required_text(
                query_value.get("metric_scope", "family"), "metric scope"
            ),
            page=1,
            page_size=100,
            search=_string_value(query_value.get("search"), "query search"),
            categories=tuple(
                _string_array(query_value.get("categories"), "query categories")
            ),
            tags=tuple(_string_array(query_value.get("tags"), "query tags")),
            agents=tuple(_string_array(query_value.get("agents"), "query agents")),
            models=tuple(_string_array(query_value.get("models"), "query models")),
            results=tuple(_string_array(query_value.get("results"), "query results")),
            tasks=tuple(_string_array(query_value.get("tasks"), "query tasks")),
            datasets=tuple(
                _string_array(query_value.get("datasets"), "query datasets")
            ),
            jobs=tuple(_string_array(query_value.get("jobs"), "query jobs")),
            providers=tuple(
                _string_array(query_value.get("providers"), "query providers")
            ),
            review_comments=tuple(
                _string_array(
                    query_value.get("review_comments", []), "query review_comments"
                )
            ),
        ).normalized()
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc
    view_names = tuple(_string_array(query_value.get("views"), "query views"))
    return (
        query,
        view_names,
        _browser_views(query_value.get("browser_views")),
        inline_view_queries(query_value.get("inline_views", [])),
    )


def catalog_summary_payload(value: Any) -> CatalogSummaryPayload:
    if not isinstance(value, dict):
        raise HttpError(400, "catalog summary must be an object")
    if set(value) - {
        "inline_views",
        "metric_scope",
        "review_comments",
        "numeric",
        "review_filters",
        "flattened",
    } != _CATALOG_SUMMARY_QUERY_FIELDS | {"group_by"}:
        raise HttpError(400, "catalog summary fields are invalid")
    group_by = _summary_group_by(value.get("group_by"))
    query, views, browser_views, inline_views = _strict_catalog_summary_query_payload(
        {key: item for key, item in value.items() if key != "group_by"}
    )
    return CatalogSummaryPayload(
        query=query,
        views=views,
        browser_views=browser_views,
        group_by=group_by,
        inline_views=inline_views,
    )


def _browser_views(value: Any) -> tuple[WorkspaceView, ...]:
    try:
        return tuple(browser_views_from_payload(value))
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc


def inline_view_queries(value: Any) -> tuple[CatalogQuery, ...]:
    """Validate anonymous predicates without entering the Saved View namespace."""
    if not isinstance(value, list) or len(value) > BROWSER_VIEW_LIMIT:
        raise HttpError(400, "inline_views must be a bounded filter array")
    if len(json.dumps(value, ensure_ascii=False).encode("utf-8")) > 64 * 1024:
        raise HttpError(400, "inline_views exceeds the sharing byte limit")
    fields = (_CATALOG_SUMMARY_QUERY_FIELDS - {"views", "browser_views"}) | {
        "review_comments",
        "numeric",
        "review_filters",
        "flattened",
    }
    queries = []
    for filters in value:
        if not isinstance(filters, dict) or not set(filters).issubset(fields):
            raise HttpError(400, "inline view filter fields are invalid")
        payload = {
            **{
                key: []
                for key in fields
                - {"state", "search", "numeric", "review_filters", "flattened"}
            },
            "state": "active",
            "search": "",
            **filters,
            "views": [],
            "browser_views": [],
        }
        query, _, _, _ = _strict_catalog_summary_query_payload(payload)
        queries.append(query)
    return tuple(queries)


def _string_array(value: Any, field: str) -> list[str]:
    if not isinstance(value, list) or any(not isinstance(item, str) for item in value):
        raise HttpError(400, f"{field} must be a string array")
    return list(dict.fromkeys(item.strip() for item in value if item.strip()))


def _string_value(value: Any, field: str) -> str:
    if not isinstance(value, str):
        raise HttpError(400, f"{field} must be a string")
    return value


def _required_text(value: Any, field: str) -> str:
    text = _string_value(value, field).strip()
    if not text:
        raise HttpError(400, f"{field} must be a non-empty string")
    return text


def summary_export_payload(value: Any) -> SummaryExportPayload:
    if not isinstance(value, dict):
        raise HttpError(400, "summary must be an object")
    value = dict(value)
    aggregate_filters = value.pop("aggregate_filters", {})
    try:
        if not isinstance(aggregate_filters, dict) or len(aggregate_filters) > 100:
            raise ValueError("Invalid summary filters")
        for filters in aggregate_filters.values():
            if not isinstance(filters, dict) or set(filters) - (
                set(SUMMARY_STATISTIC_VALUES) | {"count"}
            ):
                raise ValueError("Unknown summary statistic")
            for predicate in filters.values():
                if (
                    not isinstance(predicate, dict)
                    or set(predicate) != {"metric", "condition"}
                    or not isinstance(predicate["metric"], str)
                ):
                    raise ValueError("Select a summary metric")
                validate_metric_id_syntax(predicate["metric"])
                NumericFilter.parse(predicate["condition"])
            if len({item["metric"] for item in filters.values()}) > 1:
                raise ValueError(
                    "Summary filters must reference one selected metric per worksheet"
                )
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc
    scope = value.get("scope")
    if scope == "leaderboard":
        expected = {
            "scope",
            "query",
            "group_by",
            "statistic",
            "metrics",
            "comparison_groups",
        }
        if set(value) != expected:
            raise HttpError(
                400,
                "leaderboard summary fields must be scope, query, group_by, statistic, metrics, and comparison_groups",
            )
        group_by = _summary_group_by(value.get("group_by"))
        groups = value["comparison_groups"]
        if groups is not None and (
            not isinstance(groups, list)
            or any(
                key is not None and (not isinstance(key, str) or not key or "\0" in key)
                for key in groups
            )
        ):
            raise HttpError(
                400,
                "comparison_groups must be null or an array of string/null group keys",
            )
        statistic = value.get("statistic")
        if not isinstance(statistic, str) or statistic not in SUMMARY_STATISTIC_VALUES:
            raise HttpError(
                400,
                "statistic must be mean, min, q1, p50, q3, p95, or max",
            )
        query, query_views, browser_views, inline_views = (
            _strict_catalog_summary_query_payload(value.get("query"))
        )
        try:
            metrics = tuple(selected_metric_ids(value.get("metrics")))
            if aggregate_filters.keys() - {"leaderboard"}:
                raise ValueError("Unknown summary filter worksheet")
            if any(
                item["metric"] not in metrics
                for item in aggregate_filters.get("leaderboard", {}).values()
            ):
                raise ValueError(
                    "Summary filters must reference one selected metric per worksheet"
                )
        except ValueError as exc:
            raise HttpError(400, str(exc)) from exc
        return SummaryExportPayload(
            scope=scope,
            aggregate_filters=aggregate_filters,
            comparison_groups=None if groups is None else tuple(dict.fromkeys(groups)),
            query=query,
            query_views=query_views,
            group_by=group_by,
            statistic=statistic,
            metrics=metrics,
            browser_views=browser_views,
            inline_views=inline_views,
        )
    if scope == "saved_views":
        if not {"scope", "views"}.issubset(value) or not set(value).issubset(
            {"scope", "views", "browser_views"}
        ):
            raise HttpError(
                400,
                "saved views summary fields must be scope, views, and browser_views",
            )
        browser_views = _browser_views(value.get("browser_views", []))
        views = tuple(
            _ordered_string_values(value.get("views"), "views", allow_empty=True)
        )
        if (
            aggregate_filters.keys()
            - set(views)
            - {view.name for view in browser_views}
        ):
            raise HttpError(400, "Unknown summary filter worksheet")
        if not views and not browser_views:
            raise HttpError(400, "saved views summary must include at least one view")
        return SummaryExportPayload(
            scope=scope,
            aggregate_filters=aggregate_filters,
            views=views,
            browser_views=browser_views,
        )
    raise HttpError(400, "summary scope must be leaderboard or saved_views")


def _summary_group_by(value: object) -> tuple[str, ...]:
    try:
        return grouping_fields(value)
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc


def _ordered_string_values(
    value: Any, field: str, *, allow_empty: bool = False
) -> list[str]:
    if not isinstance(value, list) or (not value and not allow_empty):
        raise HttpError(400, f"{field} must include at least one value")
    if any(not isinstance(item, str) or not item.strip() for item in value):
        raise HttpError(400, f"{field} must be a non-empty string array")
    return list(dict.fromkeys(value))


def adapter_default_db_payload(payload: dict[str, Any]) -> tuple[str, str | None]:
    try:
        adapter_id = validate_selected_adapter(
            normalize_adapter_id(required_string(payload, "adapter")),
            set(available_adapter_ids()),
            "adapter default DB",
        )
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc
    return adapter_id, optional_string(payload.get("default_db_path"))


def adapter_for_session_inspect(path: str, raw_adapter: str | None) -> tuple[str, bool]:
    available = set(available_adapter_ids())
    if raw_adapter:
        try:
            adapter_id = validate_selected_adapter(
                normalize_adapter_id(raw_adapter),
                available,
                "session inspect",
            )
        except ValueError as exc:
            raise HttpError(400, str(exc)) from exc
        return adapter_id, False
    adapter_id = infer_adapter_from_path(path, available)
    if adapter_id is None:
        options = ", ".join(sorted(available)) or "<none>"
        raise HttpError(
            400,
            f"could not infer adapter for {path}; choose adapter "
            f"(available adapters: {options})",
        )
    return adapter_id, True


def source_args_from_payload(
    store: ServeStateStore,
    payload: dict[str, Any],
) -> SimpleNamespace:
    paths = source_path_values(store, payload, "path")
    dbs = source_path_values(store, payload, "db")
    session_id = optional_string(payload.get("session_id"))
    session_ids = session_ids_payload(payload)
    if session_id and session_ids:
        raise HttpError(400, "provide either session_id or session_ids, not both")
    if paths and dbs:
        raise HttpError(400, "provide exactly one source: path or db")
    if (session_id or session_ids) and len(paths or dbs) > 1:
        raise HttpError(
            400,
            "multiple paths require exactly one source; session_id and session_ids "
            "cannot select across them",
        )
    if len(paths) == 1 and not dbs and not Path(paths[0]).exists():
        raw = split_source_path_lines(payload["path"])[0]
        adapter_id = adapter_override_payload(payload)
        if adapter_id:
            adapter_id = validate_selected_adapter(
                adapter_id, set(available_adapter_ids()), "session input"
            )
            identify = getattr(adapter_for(adapter_id), "is_session_id", None)
            is_id = callable(identify) and identify(raw)
        else:
            is_id = bool(re.fullmatch(r"[A-Za-z0-9_-]+", raw))
        if is_id:
            if not adapter_id:
                raise HttpError(400, "session ID import requires an explicit adapter")
            selected = [session_id] if session_id else session_ids
            if selected and selected != [raw]:
                raise HttpError(
                    400, "session selection does not match the input Session ID"
                )
            session_id, session_ids, paths = raw, None, []
    if not paths and not dbs and not (session_id or session_ids):
        raise HttpError(400, "provide a Session ID, path, or db")
    return SimpleNamespace(
        path=paths or None,
        db=dbs or None,
        session_id=[session_id] if session_id else session_ids,
        adapter=[],
        note=[],
    )


def source_path_values(
    store: ServeStateStore,
    payload: dict[str, Any],
    key: str,
) -> list[str]:
    value = payload.get(key)
    if value is None:
        return []
    raw = _string_value(value, key)
    if not raw.strip(" "):
        return []
    try:
        parts = (
            split_source_path_lines(raw)
            if key == "path"
            else split_source_path_list(raw, key)
        )
        if not parts:
            raise HttpError(400, f"{key} path list is empty")
        return [
            workspace_relative_path(store, validate_path_token(part)) for part in parts
        ]
    except ValueError as exc:
        raise HttpError(400, str(exc)) from exc


def split_source_path_lines(raw: str) -> list[str]:
    """Decode the one-path-per-line input without interpreting spaces or escapes."""
    return [unquote_path_token(line) for line in source_path_lines(raw)]


def split_source_path_list(raw: str, key: str) -> list[str]:
    """Decode legacy db lists using non-POSIX shell tokenization."""
    try:
        validate_path_token(raw)
        raw_parts = shlex.split(raw, posix=False)
    except ValueError as exc:
        raise HttpError(400, f"{key} path list is invalid: {exc}") from exc
    return [text for part in raw_parts if (text := unquote_path_token(part)).strip()]


def adapter_override_payload(payload: dict[str, Any]) -> str | None:
    adapter = optional_string(payload.get("adapter"))
    if adapter is None or adapter.lower() == "auto":
        return None
    return adapter


def session_ids_payload(payload: dict[str, Any]) -> list[str] | None:
    raw = payload.get("session_ids")
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise HttpError(400, "session_ids must be an array")
    session_ids: list[str] = []
    for value in raw:
        text = optional_string(value)
        if text is not None:
            session_ids.append(text)
    if not session_ids:
        raise HttpError(400, "session_ids must include at least one session id")
    return session_ids


def workspace_relative_path(
    store: ServeStateStore,
    raw_path: str | None,
    *,
    windows_mount_root: Path | None = None,
) -> str | None:
    """Resolve one already-normalized path token relative to the workspace."""
    if raw_path is None:
        return None
    text = raw_path
    if not text:
        return None
    if is_windows_absolute_like_path(text):
        return resolve_windows_absolute_like_path(text, windows_mount_root)
    path = Path(text).expanduser()
    if not path.is_absolute():
        path = store.paths.root / path
    return str(path)


def is_windows_absolute_like_path(path: str) -> bool:
    return (
        bool(WINDOWS_DRIVE_PATH_RE.match(path))
        or path.startswith("\\\\")
        or path.startswith("//")
    )


def resolve_windows_absolute_like_path(
    raw_path: str,
    windows_mount_root: Path | None = None,
) -> str:
    original = Path(raw_path).expanduser()
    if original.is_absolute() and original.exists():
        return os.path.abspath(original) if os.name == "nt" else str(original)
    mapped = windows_drive_mount_path(
        raw_path,
        windows_mount_root or patched_windows_drive_mount_root(),
    )
    if mapped is not None and mapped.exists():
        return str(mapped)
    return os.path.abspath(original) if os.name == "nt" else raw_path


def patched_windows_drive_mount_root() -> Path:
    try:
        from psycheval import serve as serve_facade

        return Path(getattr(serve_facade, "WINDOWS_DRIVE_MOUNT_ROOT"))
    except Exception:  # noqa: BLE001 - optional patch compatibility only.
        return WINDOWS_DRIVE_MOUNT_ROOT


def windows_drive_mount_path(raw_path: str, mount_root: Path) -> Path | None:
    if not WINDOWS_DRIVE_PATH_RE.match(raw_path):
        return None
    drive = raw_path[0].lower()
    rest = raw_path[2:].lstrip("\\/")
    parts = [part for part in re.split(r"[\\/]+", rest) if part]
    return Path(mount_root) / drive / Path(*parts)


def source_keys_payload(payload: dict[str, Any]) -> list[str] | None:
    raw_keys = payload.get("source_keys")
    if raw_keys is None and payload.get("source_key") is not None:
        raw_keys = [payload["source_key"]]
    if raw_keys is None:
        return None
    if not isinstance(raw_keys, list):
        raise HttpError(400, "source_keys must be an array")
    return [str(key) for key in raw_keys]


def required_bool(payload: dict[str, Any], key: str) -> bool:
    value = payload.get(key)
    if not isinstance(value, bool):
        raise HttpError(400, f"{key} must be true or false")
    return value


def source_state_payload(
    value: Any,
    *,
    default: str = "active",
    field: str = "source_state",
    allow_all: bool = False,
) -> str:
    text = str(value if value is not None else default).strip().lower()
    if not text:
        text = default
    allowed = {"active", "archived", "all"} if allow_all else {"active", "archived"}
    if text not in allowed:
        expected = "active, archived, or all" if allow_all else "active or archived"
        raise HttpError(400, f"{field} must be {expected}")
    return text


def source_action_path(path: str) -> tuple[str, str] | None:
    prefix = "/api/sources/"
    if not path.startswith(prefix):
        return None
    parts = path[len(prefix) :].split("/")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise HttpError(404, "unknown source action")
    return unquote(parts[0]), parts[1]


def required_string(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value:
        raise HttpError(400, f"{key} is required")
    return value


def markdown_payload(payload: dict[str, Any]) -> str:
    value = payload.get("markdown")
    if not isinstance(value, str):
        raise HttpError(400, "markdown is required")
    return value


def alias_payload(payload: dict[str, Any]) -> str | None:
    value = payload.get("alias")
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def category_payload(payload: dict[str, Any]) -> str | None:
    value = payload.get("category")
    if not isinstance(value, str):
        raise HttpError(400, "category must be a string")
    return value.strip() or None


def optional_string(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None
