from __future__ import annotations

import functools
import hashlib
import json
import os
import re
import sqlite3
import threading
import uuid
from collections import Counter, OrderedDict
from contextlib import contextmanager, nullcontext
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator, Sequence

from psycheval._harbor_datasets import resolve_harbor_datasets_for_mount
from psycheval._state.annotations import optional_int
from psycheval.analysis import cached_note_report_for_cell
from psycheval.config import ToolConfig
from psycheval.file_access import FileLeaseTimeout, blocking_file_lease
from psycheval.metric_contract import (
    BUILTIN_IDS,
    METRIC_LIMIT,
    finite_number,
    metric_descriptions,
)
from psycheval.state import catalog_summaries
from psycheval.state.catalog_discovery import SharedObservations
from psycheval.state.catalog_operations import BatchOperations
from psycheval.state.catalog_projection import catalog_summary, scoped_row
from psycheval.state.catalog_queries import (
    DEFAULT_PAGE_SIZE as DEFAULT_PAGE_SIZE,
)
from psycheval.state.catalog_queries import (
    MAX_PAGE_SIZE as MAX_PAGE_SIZE,
)
from psycheval.state.catalog_queries import (
    RESULT_ROWS,
    RESULT_SORTS,
    REVIEW_COLUMN,
    REVIEW_OPTION_SQL,
    CatalogPage,
    CatalogQuery,
    CatalogRow,
    DetailEnvelope,
    OperationStatus,
    catalog_query_presence,
    catalog_sort,
    chunks,
    combined_query_where,
    count_matching_source_refs,
    empty_column_presence,
    empty_facets,
    query_facets,
    search_document,
)
from psycheval.state.catalog_summaries import CatalogSummaryCapacityError
from psycheval.state.comments import ResultAnnotations, read_source_comments
from psycheval.state.evaluation_report_catalog import (
    evaluation_report_location,
    replace_evaluation_report_projection,
    replace_evaluation_report_projection_for_refs,
)
from psycheval.state.job_visibility import (
    JobVisibility,
    evaluate_job_rule,
    rule_revision,
    visibility_inputs,
)
from psycheval.state.store import ServeStateStore
from psycheval.state.task_columns import TrialColumns
from psycheval.state.workspace_source_models import SourceReferenceLocation
from psycheval.state.workspace_sources import (
    HARBOR_SOURCE_KIND,
    SourceDocument,
    WorkspaceSources,
)

CATALOG_SCHEMA_VERSION = 26
CATALOG_PROJECTION_VERSION = 21
CATALOG_BUSY_TIMEOUT_SEC = 5.0
_ACTIVE_SCAN_PHASES = frozenset({"discovering", "checking", "committing"})
_REQUIRED_TABLES = frozenset(
    {
        "catalog_meta",
        "source_scans",
        "excluded_job_sources",
        "cells",
        "metric_registry",
        "metric_values",
        "evaluation_reports",
        "cell_search",
        "result_cells",
        "result_values",
    }
)
SUMMARY_CACHE_ENTRY_LIMIT = 128
SUMMARY_CACHE_BYTE_LIMIT = 16 * 1024 * 1024
CATALOG_RELATIVE_PATH = Path(".cache/peval/serve-catalog.sqlite3")
TASK_DIRECTORY_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$")


class MissingReviewColumn(ValueError):
    pass


class ReviewTargetLimit(ValueError):
    pass


class CatalogBusyError(RuntimeError):
    pass


@dataclass(frozen=True)
class ReconcileScope:
    kind: str = "full"
    targets: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.kind not in {"full", "sources", "datasets", "none"}:
            raise ValueError(f"Unsupported catalog reconcile scope: {self.kind}")
        object.__setattr__(
            self,
            "targets",
            tuple(str(item).strip() for item in self.targets if str(item).strip()),
        )

    @classmethod
    def full(cls) -> ReconcileScope:
        return cls("full")

    @classmethod
    def none(cls) -> ReconcileScope:
        return cls("none")

    @classmethod
    def sources(cls, refs: Iterable[str]) -> ReconcileScope:
        return cls("sources", tuple(refs))

    @classmethod
    def datasets(cls, dataset_ids: Iterable[str]) -> ReconcileScope:
        return cls("datasets", tuple(dataset_ids))


@functools.cache
def _ensure_fts5_trigram_supported() -> None:
    try:
        with sqlite3.connect(":memory:") as probe:
            probe.execute(
                "CREATE VIRTUAL TABLE temp.peval_fts_probe "
                "USING fts5(value, tokenize='trigram case_sensitive 0')"
            )
            probe.execute("DROP TABLE temp.peval_fts_probe")
    except sqlite3.Error as exc:
        raise RuntimeError(
            f"SQLite FTS5 with trigram support is required: {exc}"
        ) from exc


def _numeric_metric_map(
    row: dict[str, Any],
) -> dict[tuple[str, str], float]:
    metric_sets = row.get("metric_sets")
    if not isinstance(metric_sets, dict):
        return {}
    values: dict[tuple[str, str], float] = {}
    for scope_key, scope_val in metric_sets.items():
        if not isinstance(scope_val, dict):
            continue
        raw_metrics = scope_val.get("metric_values")
        if not isinstance(raw_metrics, dict):
            continue
        for metric_id, val in raw_metrics.items():
            if isinstance(val, (int, float)) and not isinstance(val, bool):
                values[(str(scope_key), str(metric_id))] = float(val)
    return values


def _is_sqlite_lock_error(exc: BaseException) -> bool:
    if not isinstance(exc, sqlite3.OperationalError):
        return False
    code = getattr(exc, "sqlite_errorcode", None)
    busy_codes = {
        getattr(sqlite3, "SQLITE_BUSY", 5),
        getattr(sqlite3, "SQLITE_LOCKED", 6),
    }
    if isinstance(code, int) and (code & 0xFF) in busy_codes:
        return True
    message = str(exc).lower()
    return "locked" in message or "busy" in message


def _valid_metric_values(row: dict[str, Any]) -> bool:
    metrics = row.get("metric_values", {})
    return isinstance(metrics, dict) and all(
        finite_number(value) is not None for value in metrics.values()
    )


def _cached_row(raw: str, source_key: str) -> dict[str, Any] | None:
    try:
        row = json.loads(raw)
    except (ValueError, RecursionError):
        return None
    if (
        isinstance(row, dict)
        and row.get("source_key") == source_key
        and _valid_metric_values(row)
    ):
        return row
    return None


class WorkspaceCatalog:
    """Serve-only derived index over canonical Trial-cell artifacts."""

    def __init__(self, store: ServeStateStore, config: ToolConfig) -> None:
        self.store = store
        self.config = config
        self.job_visibility = JobVisibility(store.paths.root)
        self.sources = WorkspaceSources(store, config)
        self.path = store.paths.root / CATALOG_RELATIVE_PATH
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._state_lock = threading.RLock()
        self._writer_lock = threading.Lock()
        self._writer_busy = False
        self._scan_progress: dict[str, Any] = {
            "phase": "idle",
            "completed": 0,
            "total": None,
        }
        self._scan_error: str | None = None
        self._scan_operation_id: str | None = None
        self._current_operation: OperationStatus | None = None
        self._recent_operation: OperationStatus | None = None
        self._query_summary_cache: OrderedDict[
            tuple[Any, ...], tuple[dict[str, Any], int]
        ] = OrderedDict()
        self._query_summary_cache_bytes = 0
        self._metric_metadata_cache: tuple[tuple[Any, ...], dict[str, Any]] | None = (
            None
        )
        self._keeper_connection: sqlite3.Connection | None = None
        self._operation_thread: threading.Thread | None = None
        self._batches = BatchOperations()
        self._prepare_database()

    @property
    def writer_busy(self) -> bool:
        with self._state_lock:
            return self._writer_busy

    @property
    def checking(self) -> bool:
        with self._state_lock:
            return self._scan_progress["phase"] in _ACTIVE_SCAN_PHASES

    def scan_status(self) -> dict[str, Any]:
        with self._state_lock:
            status = {
                **self._scan_progress,
                "error": self._scan_error,
                "operation_id": self._scan_operation_id,
            }
        # Read publication after progress so a completed scan includes its generation.
        with self._connect(readonly=True) as connection:
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            generation = self._meta_int(connection, "generation", 0) if valid else 0
        checking = status["phase"] in _ACTIVE_SCAN_PHASES
        return {
            **status,
            "generation": generation,
            "checking": checking,
            "stale": checking and valid,
        }

    def _scan_update(self, phase: str, completed: int, total: int | None) -> None:
        with self._state_lock:
            self._scan_progress = {
                "phase": phase,
                "completed": completed,
                "total": total,
            }

    @property
    def generation(self) -> int:
        with self._connect(readonly=True) as connection:
            return self._meta_int(connection, "generation", 0)

    @property
    def has_generation(self) -> bool:
        with self._connect(readonly=True) as connection:
            return self._meta_int(connection, "valid_generation", 0) == 1

    def reconcile(self) -> int:
        if not self._writer_lock.acquire(blocking=False):
            raise CatalogBusyError(
                "serve catalog is busy with another writer operation"
            )
        with self._state_lock:
            if self._writer_busy:
                self._writer_lock.release()
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            self._writer_busy = True
        try:
            with self._workspace_writer_lease():
                return self._reconcile_locked()
        finally:
            with self._state_lock:
                self._writer_busy = False
            self._writer_lock.release()

    def query(
        self,
        query: CatalogQuery,
        *,
        include_facets: bool = True,
        any_queries: Sequence[CatalogQuery] = (),
        workspace_report_source_refs: Sequence[str] = (),
    ) -> CatalogPage:
        query = query.normalized()
        normalized_any_queries = tuple(item.normalized() for item in any_queries)
        columns = TrialColumns(self.store.paths.root).snapshot()
        checking = self.checking
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            if not valid:
                return CatalogPage(
                    generation=0,
                    checking=checking,
                    stale=checking,
                    total=0,
                    page=query.page,
                    page_size=query.page_size,
                    items=(),
                    facets=empty_facets(),
                    column_presence=empty_column_presence(),
                    metric_metadata={
                        **self.metric_metadata(connection),
                        **columns,
                    },
                )
            where, parameters, visibility = self._leaderboard_where(
                connection, query, normalized_any_queries, columns=columns
            )
            expanded, args = None, []
            if query.flattened:
                expanded, args, _ = self._leaderboard_where(
                    connection,
                    query,
                    normalized_any_queries,
                    expanded=True,
                    columns=columns,
                )
            presence_key = (
                "column_presence",
                query.metric_scope,
                self._meta(connection, "instance_id"),
                generation,
                where,
                tuple(parameters),
                expanded,
                tuple(args),
                hashlib.sha256(
                    json.dumps(sorted(workspace_report_source_refs)).encode()
                ).digest()
                if workspace_report_source_refs
                else None,
            )
            with self._state_lock:
                cached_presence = self._query_summary_cache.get(presence_key)
                if cached_presence is not None:
                    self._query_summary_cache.move_to_end(presence_key)
            if cached_presence is None:
                total, column_presence = catalog_query_presence(
                    connection, where, parameters, query.metric_scope
                )
                if expanded is not None:
                    total = connection.execute(
                        f"SELECT count(*) FROM cells JOIN {RESULT_ROWS} WHERE {expanded}",
                        args,
                    ).fetchone()[0]
                column_presence["workspace_reports"] = count_matching_source_refs(
                    connection, where, parameters, workspace_report_source_refs
                )
                self._cache_query_summary(
                    presence_key, {"total": total, "presence": column_presence}
                )
            else:
                total = cached_presence[0]["total"]
                column_presence = cached_presence[0]["presence"]
            column_presence = dict(column_presence)
            sort_join, sort_expression, sort_parameters, effective_sort = catalog_sort(
                connection, query.sort, query.metric_scope
            )
            metric_metadata = self.metric_metadata(connection)
            metric_metadata.update(columns)
            metric_metadata["effective_sort"] = effective_sort
            metric_metadata["job_visibility_revision"] = visibility
            direction = (
                "ASC"
                if query.direction == "asc"
                and not (
                    query.sort.startswith("metric:")
                    and effective_sort == "last_turn_end"
                )
                else "DESC"
            )
            offset = (query.page - 1) * query.page_size
            if expanded is not None:
                records = self._result_rows(
                    connection,
                    expanded,
                    args,
                    sort_join,
                    sort_expression,
                    sort_parameters,
                    direction,
                    limit=(query.page_size, offset),
                )
            else:
                records = connection.execute(
                    f"""
                    WITH page AS MATERIALIZED (
                        SELECT source_key, {sort_expression} AS ordering
                        FROM cells {sort_join}
                        WHERE {where}
                        ORDER BY ({sort_expression} IS NULL) ASC,
                                 {sort_expression} {direction}, source_key ASC
                        LIMIT ? OFFSET ?
                    )
                    SELECT cells.source_key, cells.artifact_revision, cells.row_json
                    FROM page JOIN cells USING(source_key)
                    ORDER BY (page.ordering IS NULL) ASC,
                             page.ordering {direction}, cells.source_key ASC
                    """,
                    [*sort_parameters, *parameters, query.page_size, offset],
                ).fetchall()
            items = tuple(
                CatalogRow(
                    source_key=str(record["source_key"]),
                    artifact_revision=str(record["artifact_revision"]),
                    payload=scoped_row(
                        self._review_row(record, query.flattened), query.metric_scope
                    ),
                )
                for record in records
            )
            facets = empty_facets()
            if include_facets:
                facet_key = ("facets", presence_key, columns["trial_columns_revision"])
                with self._state_lock:
                    cached = self._query_summary_cache.get(facet_key)
                if cached is not None:
                    facets = cached[0]
                else:
                    facets = query_facets(connection, where, parameters)
                    for level, predicate, params in (
                        ("trial", where, parameters),
                        ("item", expanded, args),
                    ):
                        if predicate is None:
                            continue
                        keys = {
                            f"{level}:{c['id']}"
                            for c in columns["trial_columns"]
                            if c["granularity"] == level
                        }
                        if not keys:
                            continue
                        facets.update({key: [] for key in keys})
                        if level == "item" and expanded == where:
                            # With no verdict predicate, collapse repeated options in index order
                            # before looking up the matching Trials.
                            sql = f"""SELECT rv.column_id, rv.option, count(*)
                                FROM (SELECT DISTINCT column_id, option, parent_key FROM result_values) rv
                                CROSS JOIN cells ON cells.source_key=rv.parent_key
                                WHERE {predicate} GROUP BY rv.column_id, rv.option ORDER BY rv.column_id, rv.option"""
                        elif level == "item":
                            sql = f"""SELECT rv.column_id, rv.option, count(DISTINCT cells.source_key)
                                FROM cells JOIN {RESULT_ROWS}
                                JOIN result_values rv ON rv.parent_key=verdict.parent_key AND rv.position=verdict.position
                                WHERE {predicate} GROUP BY rv.column_id, rv.option ORDER BY rv.column_id, rv.option"""
                        else:
                            sql = f"""SELECT col.key, {REVIEW_OPTION_SQL} AS option, count(DISTINCT cells.source_key)
                                FROM cells, json_each(row_json, '$.trial_values') col,
                                     json_each(row_json, '$.trial_values.' || col.key) v
                                WHERE {predicate} GROUP BY col.key, option ORDER BY col.key, option"""
                        for column_id, option, count in connection.execute(sql, params):
                            key = f"{level}:{column_id}"
                            if key in keys:
                                facets[key].append({"value": option, "count": count})
                    self._cache_query_summary(facet_key, facets)
        return CatalogPage(
            generation=generation,
            checking=checking,
            stale=checking,
            total=total,
            page=query.page,
            page_size=query.page_size,
            items=items,
            facets=facets,
            column_presence=column_presence,
            metric_metadata=metric_metadata,
        )

    @contextmanager
    def read_snapshot_rows(
        self,
        query: CatalogQuery,
        *,
        any_queries: Sequence[CatalogQuery] | Callable[[], Sequence[CatalogQuery]] = (),
        selected_source_keys: Sequence[str] = (),
        guard_writes: bool = True,
        include_reviews: bool = False,
    ) -> Iterator[tuple[int, list[dict[str, Any]]]]:
        """Hold one catalog generation while a read-only export is assembled."""
        with self.workspace_write_guard() if guard_writes else nullcontext():
            normalized = query.normalized()
            resolved_any_queries = (
                any_queries() if callable(any_queries) else any_queries
            )
            normalized_any = tuple(item.normalized() for item in resolved_any_queries)
            selected = list(
                dict.fromkeys(str(key) for key in selected_source_keys if str(key))
            )
            with self._connect(readonly=True) as connection:
                generation = self._meta_int(connection, "generation", 0)
                if self._meta_int(connection, "valid_generation", 0) != 1:
                    raise ValueError("serve catalog has no valid generation")
                if selected:
                    found: set[str] = set()
                    for chunk in chunks(selected, 500):
                        placeholders = ",".join("?" for _ in chunk)
                        found.update(
                            str(record[0])
                            for record in connection.execute(
                                f"SELECT source_key FROM cells WHERE source_key IN ({placeholders})",
                                chunk,
                            )
                        )
                    missing = next((key for key in selected if key not in found), None)
                    if missing is not None:
                        raise ValueError(f"unknown source: {missing}")
                where, parameters, _ = self._leaderboard_where(
                    connection, normalized, normalized_any
                )
                if selected:
                    where += " AND cells.source_key IN (SELECT value FROM json_each(?))"
                    parameters.append(json.dumps(selected))
                sort_join, sort_expression, sort_parameters, _effective = catalog_sort(
                    connection, normalized.sort, normalized.metric_scope
                )
                direction = (
                    "ASC"
                    if normalized.direction == "asc"
                    and not (
                        normalized.sort.startswith("metric:")
                        and _effective == "last_turn_end"
                    )
                    else "DESC"
                )
                if normalized.flattened:
                    expanded, args, _ = self._leaderboard_where(
                        connection, normalized, normalized_any, expanded=True
                    )
                    if selected:
                        expanded += (
                            " AND cells.source_key IN (SELECT value FROM json_each(?))"
                        )
                        args.append(json.dumps(selected))
                    records = self._result_rows(
                        connection,
                        expanded,
                        args,
                        sort_join,
                        sort_expression,
                        sort_parameters,
                        direction,
                    )
                else:
                    records = connection.execute(
                        f"""
                        SELECT source_key, row_json FROM cells {sort_join}
                        WHERE {where}
                        ORDER BY ({sort_expression} IS NULL) ASC,
                                 {sort_expression} {direction}, source_key ASC
                        """,
                        [*sort_parameters, *parameters],
                    ).fetchall()
                rows = [
                    scoped_row(
                        self._review_row(record, normalized.flattened),
                        normalized.metric_scope,
                    )
                    for record in records
                ]
                if include_reviews or not normalized.flattened:
                    by_key = {}
                    for row in rows:
                        if include_reviews or row.get("result_comment_count"):
                            row["scoring_results"] = by_key.setdefault(
                                row["source_key"], []
                            )
                    condition = "" if include_reviews else " AND comment_count > 0"
                    for group in chunks(list(by_key), 500):
                        for key, value in connection.execute(
                            f"""SELECT parent_key, value FROM result_cells
                                WHERE parent_key IN (SELECT value FROM json_each(?))
                                AND value IS NOT NULL{condition} ORDER BY parent_key, position""",
                            (json.dumps(group),),
                        ):
                            by_key[key].append(json.loads(value))
            yield generation, rows

    @staticmethod
    def _result_rows(
        connection,
        where,
        parameters,
        sort_join,
        sort_expression,
        sort_parameters,
        direction,
        *,
        limit=(),
    ):
        paging = "LIMIT ? OFFSET ?" if limit else ""
        # Drive score pages from the ordered verdict index, even before SQLite has statistics.
        sources = (
            "result_cells AS verdict CROSS JOIN cells ON verdict.parent_key=cells.source_key"
            if sort_expression == "verdict.result_score" and limit
            else f"cells {sort_join} JOIN {RESULT_ROWS}"
        )
        return connection.execute(
            f"""SELECT cells.source_key, artifact_revision, row_json, verdict.value AS result
                FROM {sources} WHERE {where}
                ORDER BY ({sort_expression} IS NULL), {sort_expression} {direction}, verdict.parent_key, verdict.position {paging}""",
            [*sort_parameters, *parameters, *limit],
        )

    @staticmethod
    def _review_row(record, flattened):
        row = json.loads(record["row_json"])
        if flattened:
            row["scoring_result"] = (
                json.loads(record["result"]) if record["result"] else None
            )
        return row

    def review_column_sources(self, column_id):
        """Find indexed source overlays affected by deleting a review column."""
        with self._connect(readonly=True) as connection:
            return dict(
                connection.execute(
                    """SELECT source_key, source_ref FROM cells
                       WHERE json_type(row_json, ?) IS NOT NULL OR EXISTS (
                           SELECT 1 FROM result_values WHERE parent_key=cells.source_key
                           AND column_id=?)""",
                    (f"$.trial_values.{column_id}", column_id),
                )
            )

    def review_targets(
        self,
        query,
        views,
        selected,
        *,
        selected_items=None,
        granularity=None,
        counts_only=False,
        limit=None,
    ):
        """Resolve the complete filtered selection under one catalog read snapshot."""
        query = query.normalized()
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            expand = counts_only or granularity == "item" or selected_items is not None
            where, args, _ = self._leaderboard_where(
                connection, query, views, expanded=expand
            )
            join = f" JOIN {RESULT_ROWS}" if expand else ""
            item = "verdict.item_key" if expand else "NULL"
            sql = f"""SELECT cells.source_key, source_ref, {item} AS item
                       FROM cells{join} WHERE {where}"""
            if selected_items is None:
                selection = json.dumps(selected)
                selection_condition = "source_key IN (SELECT value FROM json_each(?))"
            else:
                selection = json.dumps(selected_items)
                selection_condition = """(source_key, coalesce(item, '')) IN (
                    SELECT json_extract(value, '$[0]'), coalesce(json_extract(value, '$[1]'), '') FROM json_each(?))"""
            if counts_only:
                result = connection.execute(
                    f"""WITH targets AS ({sql})
                    SELECT count(DISTINCT source_key), count(item),
                    count(DISTINCT CASE WHEN {selection_condition} THEN source_key END),
                    count(CASE WHEN {selection_condition} THEN item END) FROM targets""",
                    [*args, selection, selection],
                ).fetchone()
                return {
                    "generation": generation,
                    "trial": {"visible": result[0], "selected": result[2]},
                    "item": {"visible": result[1], "selected": result[3]},
                }
            conditions = []
            if granularity == "item":
                conditions.append("item IS NOT NULL")
            if selected is not None:
                conditions.append(selection_condition)
                args.append(selection)
            projection = (
                "DISTINCT source_key, source_ref, NULL"
                if granularity == "trial"
                else "source_key, source_ref, item"
            )
            sql = f"WITH targets AS ({sql}) SELECT {projection} FROM targets"
            if conditions:
                sql += " WHERE " + " AND ".join(conditions)
            targets = {}
            for index, (source, ref, key) in enumerate(connection.execute(sql, args)):
                if limit is not None and index >= limit:
                    raise ReviewTargetLimit("Too many review targets; narrow the query")
                if source not in targets:
                    targets[source] = (ref, set() if key else None)
                if key:
                    targets[source][1].add(key)
            return generation, targets

    @contextmanager
    def workspace_write_guard(self) -> Iterator[None]:
        """Serialize file-backed workspace writes with catalog snapshots."""
        if not self._writer_lock.acquire(blocking=False):
            raise CatalogBusyError(
                "serve catalog is busy with another writer operation"
            )
        try:
            if self.writer_busy:
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            yield
        finally:
            self._writer_lock.release()

    def summarize_saved_views(
        self,
        views: Sequence[tuple[str, CatalogQuery, Sequence[str]]],
    ) -> dict[str, Any]:
        """Return compact full-query metrics for saved view definitions.

        This deliberately bypasses `CatalogQuery` pagination while retaining its
        filtering semantics. All summaries read one committed SQLite generation.
        """
        normalized = [
            (str(name), query.normalized(), tuple(group_by))
            for name, query, group_by in views
        ]
        checking = self.checking
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            if not valid:
                return {
                    "generation": 0,
                    "checking": checking,
                    "stale": checking,
                    "views": [
                        catalog_summaries.summarize_rows(name, group_by, [])
                        for name, _query, group_by in normalized
                    ],
                }
            metadata = self.metric_metadata(connection)
            columns = TrialColumns(self.store.paths.root).snapshot()
            summaries: list[dict[str, Any]] = []
            for name, query, group_by in normalized:
                try:
                    where, parameters, _ = self._leaderboard_where(
                        connection, query, columns=columns
                    )
                except MissingReviewColumn:
                    summaries.append(
                        {
                            **catalog_summaries.summarize_rows(name, group_by, []),
                            "missing_review_column": True,
                        }
                    )
                    continue
                rows = catalog_summaries.summary_rows(
                    connection, where, parameters, query.metric_scope
                )
                summaries.append(catalog_summaries.summarize_rows(name, group_by, rows))
        return {
            "generation": generation,
            "checking": checking,
            "stale": checking,
            "views": summaries,
            **metadata,
        }

    def metric_metadata(
        self, connection: sqlite3.Connection | None = None
    ) -> dict[str, Any]:
        if connection is None:
            with self._connect(readonly=True) as current:
                return self.metric_metadata(current)
        overrides = dict(self.config.metrics)
        key = (
            self._meta(connection, "instance_id"),
            self._meta_int(connection, "generation", 0),
            tuple(
                (key, value.label, value.unit, value.direction)
                for key, value in sorted(overrides.items())
            ),
        )
        with self._state_lock:
            cached = self._metric_metadata_cache
            if cached is None or cached[0] != key:
                custom = [
                    str(row[0])
                    for row in connection.execute(
                        "SELECT metric_id FROM metric_registry ORDER BY metric_id"
                    )
                    if row[0] not in BUILTIN_IDS
                ]
                cached = (key, metric_descriptions([*BUILTIN_IDS, *custom], overrides))
                self._metric_metadata_cache = cached
            return {
                **cached[1],
                "metric_descriptions": [
                    dict(item) for item in cached[1]["metric_descriptions"]
                ],
                "metric_diagnostics": list(cached[1]["metric_diagnostics"]),
            }

    def summarize_query(
        self,
        query: CatalogQuery,
        *,
        any_queries: Sequence[CatalogQuery] = (),
        name: str,
        group_by: Sequence[str],
    ) -> dict[str, Any]:
        """Summarize one complete query from a committed catalog generation."""
        normalized = query.normalized()
        normalized_any = tuple(item.normalized() for item in any_queries)
        checking = self.checking
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            if not valid:
                return {
                    "generation": 0,
                    "checking": checking,
                    "stale": checking,
                    "summary": catalog_summaries.summarize_rows(name, group_by, []),
                }
            where, parameters, visibility = self._leaderboard_where(
                connection, normalized, normalized_any
            )
            cache_key = (
                self._meta(connection, "instance_id"),
                generation,
                where,
                tuple(parameters),
                catalog_summaries.summary_query_scope(normalized),
                tuple(
                    sorted(
                        catalog_summaries.summary_query_scope(item)
                        for item in normalized_any
                    )
                ),
                str(name),
                tuple(group_by),
            )
            with self._state_lock:
                cached_entry = self._query_summary_cache.get(cache_key)
                if cached_entry is not None:
                    self._query_summary_cache.move_to_end(cache_key)
            if cached_entry is not None:
                return {
                    "generation": generation,
                    "checking": checking,
                    "stale": checking,
                    "summary": cached_entry[0],
                    "job_visibility_revision": visibility,
                    **self.metric_metadata(connection),
                }
            rows = catalog_summaries.summary_rows(
                connection, where, parameters, normalized.metric_scope
            )
            metadata = self.metric_metadata(connection)
            summary = catalog_summaries.summarize_rows(
                name,
                group_by,
                rows,
                [item["key"] for item in metadata["metric_descriptions"]],
            )
        self._cache_query_summary(cache_key, summary)
        return {
            "generation": generation,
            "checking": checking,
            "stale": checking,
            "summary": summary,
            "job_visibility_revision": visibility,
            **metadata,
        }

    def _cache_query_summary(
        self,
        cache_key: tuple[Any, ...],
        summary: dict[str, Any],
    ) -> None:
        byte_size = len(
            json.dumps(summary, ensure_ascii=False, separators=(",", ":")).encode(
                "utf-8"
            )
        )
        if byte_size > SUMMARY_CACHE_BYTE_LIMIT:
            return
        with self._state_lock:
            previous = self._query_summary_cache.pop(cache_key, None)
            if previous is not None:
                self._query_summary_cache_bytes -= previous[1]
            while self._query_summary_cache and (
                len(self._query_summary_cache) >= SUMMARY_CACHE_ENTRY_LIMIT
                or self._query_summary_cache_bytes + byte_size
                > SUMMARY_CACHE_BYTE_LIMIT
            ):
                _old_key, (_old_summary, old_size) = self._query_summary_cache.popitem(
                    last=False
                )
                self._query_summary_cache_bytes -= old_size
            self._query_summary_cache[cache_key] = (summary, byte_size)
            self._query_summary_cache_bytes += byte_size

    def load_detail(self, source_key: str) -> DetailEnvelope:
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            record = connection.execute(
                "SELECT artifact_revision, readable, row_json FROM cells WHERE source_key = ?",
                (source_key,),
            ).fetchone()
        if record is None:
            raise ValueError(f"unknown source: {source_key}")
        if not bool(record["readable"]):
            raise ValueError(f"source is not readable: {source_key}")
        row = json.loads(str(record["row_json"]))
        config = self.sources.config
        report = _report_with_live_task_ref(
            self.store.report_for_rows([row], config), config
        )
        return DetailEnvelope(
            generation=generation,
            artifact_revision=str(record["artifact_revision"]),
            source_key=source_key,
            report=report,
        )

    def resolve_key_snapshot(self, keys: Iterable[str]) -> tuple[int, dict[str, str]]:
        ordered = list(dict.fromkeys(str(key) for key in keys if str(key)))
        found: dict[str, str] = {}
        with self._connect(readonly=True) as connection:
            generation = self._meta_int(connection, "generation", 0)
            for chunk in chunks(ordered, 500):
                placeholders = ",".join("?" for _ in chunk)
                for row in connection.execute(
                    f"SELECT source_key, artifact_revision FROM cells WHERE source_key IN ({placeholders})",
                    chunk,
                ):
                    found[str(row[0])] = str(row[1])
        return generation, {key: found[key] for key in ordered if key in found}

    def resolve_key_revisions(self, keys: Iterable[str]) -> dict[str, str]:
        _, revisions = self.resolve_key_snapshot(keys)
        return revisions

    def resolve_keys(self, keys: Iterable[str]) -> list[str]:
        return list(self.resolve_key_revisions(keys))

    @staticmethod
    def _result_items(connection, source_key):
        return [
            json.loads(record[0])
            for record in connection.execute(
                "SELECT value FROM result_cells WHERE parent_key=? AND value IS NOT NULL ORDER BY position",
                (source_key,),
            )
        ]

    def row_for_key(self, source_key: str, *, include_results=False) -> dict[str, Any]:
        with self._connect(readonly=True) as connection:
            record = connection.execute(
                "SELECT row_json FROM cells WHERE source_key = ?", (source_key,)
            ).fetchone()
            if record is None:
                raise ValueError(f"unknown source: {source_key}")
            row = json.loads(str(record[0]))
            if include_results:
                row["generation"] = self._meta_int(connection, "generation", 0)
                row["scoring_results"] = self._result_items(connection, source_key)
            return row

    def reference_locations(
        self, source_keys: Iterable[str]
    ) -> dict[str, SourceReferenceLocation]:
        """Read private locator metadata by identity, independent of UI projections."""
        return {
            row["source_key"]: SourceReferenceLocation(
                source_ref=row["source_ref"],
                job_name=(row.get("_reference_location") or {}).get("job_name"),
                trajectory_path=(row.get("_reference_location") or {}).get(
                    "trajectory_path"
                ),
            )
            for row in self.binding_rows(source_keys=source_keys)
        }

    def review_source_refs(self, keys):
        with self._connect(readonly=True) as connection:
            return dict(
                connection.execute(
                    """SELECT source_key, source_ref FROM cells
                   WHERE source_key IN (SELECT value FROM json_each(?))
                   AND last_status != 'missing'""",
                    (json.dumps(list(keys)),),
                )
            )

    def binding_rows(
        self,
        *,
        source_keys: Iterable[str] | None = None,
        source_refs: Iterable[str] | None = None,
    ) -> list[dict[str, Any]]:
        with self._connect(readonly=True) as connection:
            if source_keys is not None or source_refs is not None:
                rows = {}
                for field, values in (
                    ("source_key", tuple(dict.fromkeys(source_keys or ()))),
                    ("source_ref", tuple(dict.fromkeys(source_refs or ()))),
                ):
                    for start in range(0, len(values), 500):
                        chunk = values[start : start + 500]
                        records = connection.execute(
                            f"SELECT row_json FROM cells WHERE {field} IN ({','.join('?' for _ in chunk)})",
                            chunk,
                        )
                        for record in records:
                            row = json.loads(str(record[0]))
                            rows[row["source_key"]] = row
                return [rows[key] for key in sorted(rows)]
            return [
                json.loads(str(record[0]))
                for record in connection.execute(
                    "SELECT row_json FROM cells ORDER BY source_key"
                )
            ]

    def _leaderboard_where(
        self, connection, query, any_queries=(), *, expanded=False, columns=None
    ):
        referenced = {
            key
            for q in (query, *any_queries)
            for key in [q.sort, *(key for key, _ in q.review_filters)]
            if REVIEW_COLUMN.fullmatch(key)
        }
        if referenced:
            if columns is None:
                columns = TrialColumns(self.store.paths.root).snapshot()
            allowed = {
                f"{c['granularity']}:{c['id']}" for c in columns["trial_columns"]
            }
            if not referenced <= allowed:
                raise MissingReviewColumn("The referenced review column was deleted")
        if not query.flattened and (
            query.sort.startswith("item:") or query.sort in RESULT_SORTS
        ):
            raise ValueError("Result sorting requires flattened scoring items")
        where, params = combined_query_where(query, any_queries, expanded=expanded)
        revision = (
            ""
            if query.include_unreadable
            else self._meta(connection, "job_visibility_revision")
        )
        if revision:
            where = f"({where}) AND NOT EXISTS (SELECT 1 FROM excluded_job_sources AS excluded WHERE excluded.source_key = cells.source_key)"
        return where, params, revision or ""

    def _project_job_visibility(self, connection, entries=None, *, changed_refs=None):
        scopes = self.job_visibility.scopes(self.config, entries)
        revision = rule_revision(scopes) if scopes else ""
        if changed_refs is not None and revision == self._meta(
            connection, "job_visibility_revision"
        ):
            prefixes = tuple(prefix for group, _ in scopes for prefix in group)
            if not any(ref.startswith(prefixes) for ref in changed_refs):
                return
        connection.execute("DELETE FROM excluded_job_sources")
        for prefixes, rule in scopes:
            excluded, _ = evaluate_job_rule(connection, prefixes, rule)
            connection.executemany(
                "INSERT OR IGNORE INTO excluded_job_sources VALUES (?)",
                ((key,) for key in excluded),
            )
        self._set_meta(
            connection,
            "job_visibility_revision",
            revision,
        )

    def save_job_rule(self, job, rule, revision):
        with (
            self.workspace_write_guard(),
            self._workspace_writer_lease(),
            self._connect() as connection,
        ):
            connection.execute("BEGIN IMMEDIATE")
            with self.job_visibility.edit(job, rule, revision) as entries:
                self._project_job_visibility(connection, entries)
                self._set_meta(
                    connection,
                    "generation",
                    str(self._meta_int(connection, "generation", 0) + 1),
                )
            connection.commit()

    def job_rule_preview(self, prefixes, rule, *, options=True):
        with self._connect(readonly=True) as connection:
            key = (
                "job_rule_preview",
                self._meta(connection, "instance_id"),
                self._meta_int(connection, "generation", 0),
                tuple(sorted(prefixes)),
                rule_revision(rule),
                options,
            )
            with self._state_lock:
                cached = self._query_summary_cache.get(key)
            if cached is not None:
                return cached[0]
            _, preview = evaluate_job_rule(
                connection, prefixes, rule, preview=True, include_options=options
            )
            self._cache_query_summary(key, preview)
            return preview

    def collection_rows(self) -> list[dict[str, Any]]:
        """Small collection projection; never load trajectories or provenance."""
        with self._connect(readonly=True) as connection:
            return [
                dict(row)
                for row in connection.execute(
                    "SELECT source_key, source_ref, "
                    "json_extract(row_json, '$.task_name') AS task, "
                    "json_extract(row_json, '$.score') AS score, "
                    "json_extract(row_json, '$.status') AS result, "
                    "json_extract(row_json, '$.dataset_id') AS dataset_id, "
                    "json_extract(row_json, '$.agent_name') AS agent_name, "
                    "json_extract(row_json, '$.model') AS model, "
                    "json_extract(row_json, '$.trial_started_at_ms') AS trial_started_at_ms, "
                    "json_extract(row_json, '$.trial_updated_at_ms') AS trial_updated_at_ms, "
                    "json_extract(row_json, '$.trial_name') AS trial_name "
                    "FROM cells WHERE last_status != 'missing' ORDER BY source_ref"
                )
            ]

    def evaluation_report_rows(
        self, report_ref: str | None = None
    ) -> list[dict[str, Any]]:
        with self._connect(readonly=True) as connection:
            if self._meta_int(connection, "valid_generation", 0) != 1:
                return []
            return [
                {
                    "report_ref": record["report_ref"],
                    "title": record["title"],
                    "filename": record["filename"],
                    "format": record["format"],
                    "source_keys": json.loads(record["source_keys_json"]),
                    "primary_source_key": record["primary_source_key"],
                    "updated_at_ms": record["updated_at_ms"],
                }
                for record in connection.execute(
                    "SELECT * FROM evaluation_reports"
                    + (" WHERE report_ref = ?" if report_ref is not None else ""),
                    (report_ref,) if report_ref is not None else (),
                )
            ]

    def evaluation_report_location(self, report_ref: str) -> dict[str, Any]:
        with self._connect(readonly=True) as connection:
            return evaluation_report_location(connection, report_ref)

    def discard_evaluation_report(self, report_ref: str) -> None:
        """Forget a removed body's projection within an owned catalog mutation."""
        with self._connect() as connection, connection:
            removed = connection.execute(
                "DELETE FROM evaluation_reports WHERE report_ref = ?", (report_ref,)
            )
            if removed.rowcount:
                self._set_meta(
                    connection,
                    "generation",
                    str(self._meta_int(connection, "generation", 0) + 1),
                )

    def start_operation(
        self,
        operation_type: str,
        items: Sequence[Any],
        action: Callable[[Any], Any],
        *,
        on_finished: Callable[[], None] | None = None,
        reconcile_scope: ReconcileScope | None = None,
    ) -> OperationStatus:
        scope = reconcile_scope or ReconcileScope.full()
        with self._state_lock:
            if self._writer_busy or self._writer_lock.locked():
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            status = OperationStatus(
                operation_id=uuid.uuid4().hex,
                operation_type=str(operation_type),
                state="queued",
                completed=0,
                total=len(items),
            )
            self._current_operation = status
            self._writer_busy = True
            worker = threading.Thread(
                target=self._run_operation,
                args=(status, list(items), action, on_finished, scope),
                daemon=True,
            )
            self._operation_thread = worker
        worker.start()
        return status

    def mutate(
        self,
        action: Callable[[], Any],
        *,
        reconcile_scope: ReconcileScope | None = None,
    ) -> tuple[int, Any]:
        return self._mutate_with_scope(action, reconcile_scope or ReconcileScope.full())

    def mutate_sources(
        self,
        source_refs: Sequence[str],
        action: Callable[[], Any],
    ) -> tuple[int, Any]:
        return self._mutate_with_scope(action, ReconcileScope.sources(source_refs))

    def _mutate_with_scope(
        self,
        action: Callable[[], Any],
        reconcile_scope: ReconcileScope,
    ) -> tuple[int, Any]:
        with self._mutation_lease():
            result = action()
            generation = self._reconcile_scope_locked(
                reconcile_scope, bump_when_unchanged=True
            )
            return generation, result

    @contextmanager
    def source_batch(self) -> Iterator[list[str]]:
        """Resolve affected refs under the same lease as writes and projection."""
        with self._mutation_lease():
            refs: list[str] = []
            yield refs
            if refs:
                self._reconcile_scope_locked(ReconcileScope.sources(refs))

    @contextmanager
    def _mutation_lease(self):
        wait = self._batches.is_worker()
        if not self._writer_lock.acquire(
            timeout=CATALOG_BUSY_TIMEOUT_SEC if wait else 0
        ):
            raise CatalogBusyError(
                "serve catalog is busy with another writer operation"
            )
        with self._state_lock:
            if self._writer_busy:
                self._writer_lock.release()
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            self._writer_busy = True
        try:
            with self._workspace_writer_lease(blocking=wait):
                if wait:
                    self._batches.check_running()
                yield
        finally:
            with self._state_lock:
                self._writer_busy = False
            self._writer_lock.release()

    def mutate_with_background_reconcile(
        self,
        operation_type: str,
        action: Callable[[], Any],
        *,
        reconcile_scope: ReconcileScope | None = None,
    ) -> tuple[Any, OperationStatus]:
        """Commit one workspace mutation, then reconcile it in the background."""
        scope = reconcile_scope or ReconcileScope.full()
        if not self._writer_lock.acquire(blocking=False):
            raise CatalogBusyError(
                "serve catalog is busy with another writer operation"
            )
        status: OperationStatus | None = None
        worker: threading.Thread | None = None
        try:
            with self._state_lock:
                if self._writer_busy:
                    raise CatalogBusyError(
                        "serve catalog is busy with another writer operation"
                    )
            with self._workspace_writer_lease():
                result = action()
            if scope.kind == "none":
                status = OperationStatus(
                    operation_id=uuid.uuid4().hex,
                    operation_type=operation_type,
                    state="completed",
                    completed=1,
                    total=1,
                    successes=[{"index": 0, "status": "ok"}],
                )
                with self._state_lock:
                    self._current_operation = status
                    self._recent_operation = status
                return result, OperationStatus(**status.to_dict())
            status = OperationStatus(
                operation_id=uuid.uuid4().hex,
                operation_type=operation_type,
                state="queued",
                completed=0,
                total=1,
            )
            worker = threading.Thread(
                target=self._run_reconcile_operation,
                args=(status, scope),
                daemon=True,
            )
            with self._state_lock:
                self._current_operation = status
                self._writer_busy = True
                self._operation_thread = worker
        finally:
            self._writer_lock.release()
        assert status is not None and worker is not None
        worker.start()
        return result, OperationStatus(**status.to_dict())

    def _run_reconcile_operation(
        self,
        status: OperationStatus,
        reconcile_scope: ReconcileScope,
    ) -> None:
        try:
            if not self._writer_lock.acquire(timeout=1.0):
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            try:
                with self._workspace_writer_lease():
                    with self._state_lock:
                        status.state = "running"
                    self._reconcile_scope_locked(reconcile_scope)
                    with self._state_lock:
                        status.completed = 1
                        status.successes.append({"index": 0, "status": "ok"})
            finally:
                self._writer_lock.release()
            with self._state_lock:
                status.state = "completed"
        except Exception as exc:  # noqa: BLE001 - operation thread boundary.
            with self._state_lock:
                status.state = "failed"
                status.failures.append(
                    {"index": 0, "status": "error", "error": str(exc)}
                )
        finally:
            with self._state_lock:
                self._writer_busy = False
                self._recent_operation = status
                self._current_operation = status
                if self._operation_thread is threading.current_thread():
                    self._operation_thread = None

    def start_batched_operation(self, kind, action) -> OperationStatus:
        """Run preparation without reserving a writer. Each commit takes its own lease."""
        status = self._batches.start(kind, action)
        if status is None:
            raise CatalogBusyError(f"Another {kind} operation is running")
        return status

    def operation(self, operation_id: str) -> OperationStatus:
        with self._state_lock:
            for status in (self._current_operation, self._recent_operation):
                if status is not None and status.operation_id == operation_id:
                    return OperationStatus(**status.to_dict())
        if batch := self._batches.lookup(operation_id):
            return batch
        raise ValueError(f"unknown operation: {operation_id}")

    def open_keeper(self) -> None:
        """Retain an idle WAL connection so request gaps do not tear down -shm/-wal."""
        with self._state_lock:
            if self._keeper_connection is not None:
                return
        try:
            connection = sqlite3.connect(
                f"{self.path.resolve().as_uri()}?mode=rw",
                uri=True,
                timeout=CATALOG_BUSY_TIMEOUT_SEC,
                check_same_thread=False,
            )
            try:
                mode = connection.execute("PRAGMA journal_mode").fetchone()
                if not mode or str(mode[0]).lower() != "wal":
                    connection.execute("PRAGMA journal_mode=WAL")
                connection.execute("PRAGMA query_only = ON")
            except Exception:
                connection.close()
                raise
        except sqlite3.OperationalError as exc:
            if _is_sqlite_lock_error(exc):
                raise CatalogBusyError(
                    "serve catalog is busy with another operation"
                ) from exc
            raise
        with self._state_lock:
            if self._keeper_connection is not None:
                connection.close()
                return
            self._keeper_connection = connection
        self.store.register_closer(self.close)

    def close(self) -> None:
        self._batches.close()
        with self._state_lock:
            thread = self._operation_thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=5.0)
        with self._state_lock:
            keeper = self._keeper_connection
            self._keeper_connection = None
        if keeper is not None:
            keeper.close()

    def _run_operation(
        self,
        status: OperationStatus,
        items: list[Any],
        action: Callable[[Any], Any],
        on_finished: Callable[[], None] | None = None,
        reconcile_scope: ReconcileScope | None = None,
    ) -> None:
        scope = reconcile_scope or ReconcileScope.full()
        final_state = "completed"
        try:
            if not self._writer_lock.acquire(blocking=False):
                raise CatalogBusyError(
                    "serve catalog is busy with another writer operation"
                )
            try:
                with self._workspace_writer_lease():
                    with self._state_lock:
                        status.state = "running"
                    for index, item in enumerate(items):
                        try:
                            value = action(item)
                            result = {"index": index, "status": "ok"}
                            if isinstance(value, dict):
                                result.update(value)
                            elif value is not None:
                                result["result"] = value
                            with self._state_lock:
                                status.successes.append(result)
                        except Exception as exc:  # noqa: BLE001 - per-item operation isolation.
                            with self._state_lock:
                                failure = {
                                    "index": index,
                                    "status": "error",
                                    "error": str(exc),
                                }
                                if (
                                    isinstance(
                                        item, (str, int, float, bool, dict, list)
                                    )
                                    or item is None
                                ):
                                    failure["item"] = item
                                status.failures.append(failure)
                        with self._state_lock:
                            status.completed = index + 1
                    if not items or status.successes:
                        self._reconcile_scope_locked(scope)
            finally:
                self._writer_lock.release()
        except Exception as exc:  # noqa: BLE001 - operation thread boundary.
            final_state = "failed"
            with self._state_lock:
                status.failures.append(
                    {"index": None, "status": "error", "error": str(exc)}
                )
        finally:
            try:
                if on_finished is not None:
                    on_finished()
            except Exception as exc:  # noqa: BLE001 - operation completion boundary.
                final_state = "failed"
                with self._state_lock:
                    status.failures.append(
                        {"index": None, "status": "error", "error": str(exc)}
                    )
            with self._state_lock:
                status.state = final_state
                self._writer_busy = False
                self._recent_operation = status
                self._current_operation = status
                if self._operation_thread is threading.current_thread():
                    self._operation_thread = None

    def _reconcile_scope_locked(
        self,
        reconcile_scope: ReconcileScope | None = None,
        *,
        bump_when_unchanged: bool = False,
    ) -> int:
        scope = reconcile_scope or ReconcileScope.full()
        if scope.kind == "none":
            return self.generation
        if scope.kind == "full":
            return self._reconcile_locked()
        if scope.kind == "sources":
            return self._reproject_sources_locked(
                scope.targets, bump_when_unchanged=bump_when_unchanged
            )
        if scope.kind == "datasets":
            return self._reproject_mounted_datasets_locked(scope.targets)
        raise ValueError(f"Unsupported catalog reconcile scope: {scope.kind}")

    def _reproject_mounted_datasets_locked(self, dataset_ids: Sequence[str]) -> int:
        wanted = {str(item) for item in dataset_ids if str(item)}
        config = self.sources.config
        mount_ids = sorted(
            {
                mount.id
                for mount in config.harbor_mounts
                if wanted.intersection(mount.dataset_ids)
            }
        )
        with self._connect(readonly=True) as connection:
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            projection_current = (
                self._meta_int(connection, "projection_version", -1)
                == CATALOG_PROJECTION_VERSION
            )
            generation = self._meta_int(connection, "generation", 0)
            if not valid or not projection_current:
                need_full = True
                root_refs: list[str] = []
            elif not mount_ids:
                return generation
            else:
                need_full = False
                roots: set[str] = set()
                for mount_id in mount_ids:
                    prefix_start = f"harbor/{mount_id}/"
                    prefix_end = f"harbor/{mount_id}0"
                    for (raw_ref,) in connection.execute(
                        "SELECT source_ref FROM cells WHERE source_ref >= ? AND source_ref < ?",
                        (prefix_start, prefix_end),
                    ):
                        parts = str(raw_ref).split("/")
                        if len(parts) >= 4:
                            roots.add("/".join(parts[:4]))
                root_refs = sorted(roots)
        if need_full:
            return self._reconcile_locked()
        if not root_refs:
            return generation
        return self._reproject_sources_locked(root_refs, bump_when_unchanged=False)

    def _reproject_sources_locked(
        self,
        source_refs: Sequence[str],
        *,
        bump_when_unchanged: bool = False,
    ) -> int:
        with self._connect(readonly=True) as connection:
            valid = self._meta_int(connection, "valid_generation", 0) == 1
            projection_current = (
                self._meta_int(connection, "projection_version", -1)
                == CATALOG_PROJECTION_VERSION
            )
            generation = self._meta_int(connection, "generation", 0)
        if not valid or not projection_current:
            return self._reconcile_locked()

        normalized_targets: list[str] = []
        harbor_roots: list[str] = []
        seen_targets: set[str] = set()
        for raw_ref in source_refs:
            text = str(raw_ref or "").strip()
            if not text:
                continue
            parts = text.split("/")
            target = (
                "/".join(parts[:4])
                if parts[0] == "harbor" and len(parts) >= 4
                else text
            )
            if target in seen_targets:
                continue
            seen_targets.add(target)
            normalized_targets.append(target)
            if target.startswith("harbor/"):
                harbor_roots.append(target)
        if not normalized_targets:
            return generation

        report_progress = len(normalized_targets) > 1
        if report_progress:
            with self._state_lock:
                self._scan_error = None
                operation = self._current_operation
                self._scan_operation_id = (
                    operation.operation_id
                    if operation is not None and operation.state == "running"
                    else None
                )
                self._scan_update("checking", 0, len(normalized_targets))

        try:
            config = self.sources.config
            task_roots: dict[str, tuple[tuple[str, Path], ...]] = {}
            candidates_by_target = self.sources.candidates_for_existing_refs(
                normalized_targets
            )
            with self._connect() as connection:
                connection.isolation_level = None
                existing: dict[str, tuple[str, str, str | None, str]] = {}
                for chunk in chunks(normalized_targets, 500):
                    placeholders = ",".join("?" for _ in chunk)
                    for rec in connection.execute(
                        f"SELECT source_ref, fingerprint, source_key, dataset, row_json FROM cells WHERE source_ref IN ({placeholders})",
                        chunk,
                    ):
                        existing[str(rec["source_ref"])] = (
                            str(rec["fingerprint"]),
                            str(rec["source_key"]),
                            rec["dataset"],
                            str(rec["row_json"]),
                        )
                for root_ref in harbor_roots:
                    for rec in connection.execute(
                        "SELECT source_ref, fingerprint, source_key, dataset, row_json FROM cells WHERE source_ref >= ? AND source_ref < ?",
                        (f"{root_ref}/steps/", f"{root_ref}/steps0"),
                    ):
                        existing[str(rec["source_ref"])] = (
                            str(rec["fingerprint"]),
                            str(rec["source_key"]),
                            rec["dataset"],
                            str(rec["row_json"]),
                        )

                self._create_projection_tables(connection)
                columns = TrialColumns(self.store.paths.root).snapshot()[
                    "trial_columns"
                ]

                seen_refs: set[str] = set()
                dataset_updates: list[tuple[str | None, str, str]] = []
                projected_count = 0
                visibility_changes = set()
                report_changes = set()
                metrics_changed = False

                for idx, target_ref in enumerate(normalized_targets, start=1):
                    for candidate in candidates_by_target.get(target_ref, ()):
                        seen_refs.add(candidate.source_ref)
                        prior = existing.get(candidate.source_ref)
                        if (
                            prior is not None
                            and prior[0] == candidate.fingerprint
                            and (
                                not candidate.source_key
                                or prior[1] == candidate.source_key
                            )
                        ):
                            cached_row = _cached_row(prior[3], prior[1])
                            if cached_row is not None:
                                task_ref = _live_task_ref(
                                    cached_row, config, task_roots=task_roots
                                )
                                dataset_id = (
                                    task_ref["dataset_id"] if task_ref else None
                                )
                                if cached_row.get("dataset_id") != dataset_id:
                                    cached_row["dataset_id"] = dataset_id
                                    dataset_updates.append(
                                        (
                                            dataset_id,
                                            json.dumps(
                                                cached_row,
                                                ensure_ascii=False,
                                                separators=(",", ":"),
                                            ),
                                            candidate.source_ref,
                                        )
                                    )
                                continue

                        document = self.sources.load(candidate)
                        row, readable, search_doc = self._row_for_document(
                            document, columns=columns
                        )
                        if not _valid_metric_values(row):
                            raise ValueError(
                                f"Invalid catalog metric values for {candidate.source_ref}"
                            )
                        task_ref = _live_task_ref(row, config, task_roots=task_roots)
                        row["dataset_id"] = task_ref["dataset_id"] if task_ref else None
                        prior_row = _cached_row(prior[3], prior[1]) if prior else None
                        if (
                            prior_row is None
                            or prior_row["source_key"] != row["source_key"]
                            or _numeric_metric_map(prior_row)
                            != _numeric_metric_map(row)
                        ):
                            metrics_changed = True
                        if prior_row is None or visibility_inputs(
                            row
                        ) != visibility_inputs(prior_row):
                            visibility_changes.add(candidate.source_ref)
                        if row.get("evaluation_report_present") or (
                            prior
                            and (
                                not prior_row
                                or prior_row.get("evaluation_report_present")
                            )
                        ):
                            report_changes.add(target_ref)
                        self._insert_projected_row(
                            connection, document, row, readable, search_doc
                        )
                        projected_count += 1
                    if report_progress:
                        self._scan_update("checking", idx, len(normalized_targets))

                removed_refs = sorted(set(existing) - seen_refs)
                if (
                    projected_count == 0
                    and not dataset_updates
                    and not removed_refs
                    and not bump_when_unchanged
                ):
                    if report_progress:
                        with self._state_lock:
                            self._scan_progress["phase"] = "idle"
                    return generation

                if report_progress:
                    with self._state_lock:
                        self._scan_progress["phase"] = "committing"

                connection.execute("BEGIN IMMEDIATE")
                if dataset_updates:
                    connection.executemany(
                        "UPDATE cells SET dataset = ?, row_json = ? WHERE source_ref = ?",
                        dataset_updates,
                    )
                if projected_count or removed_refs:
                    removed_json = json.dumps(removed_refs)
                    connection.execute(
                        """DELETE FROM cell_search WHERE source_key IN (
                            SELECT source_key FROM projected UNION ALL
                            SELECT source_key FROM cells WHERE source_ref IN (SELECT value FROM json_each(?)) UNION ALL
                            SELECT source_key FROM cells WHERE source_ref IN (SELECT source_ref FROM projected))""",
                        (removed_json,),
                    )
                    if metrics_changed or removed_refs:
                        connection.execute(
                            """DELETE FROM metric_values WHERE source_key IN (
                                SELECT source_key FROM projected UNION ALL
                                SELECT source_key FROM cells WHERE source_ref IN (SELECT value FROM json_each(?)) UNION ALL
                                SELECT source_key FROM cells WHERE source_ref IN (SELECT source_ref FROM projected))""",
                            (removed_json,),
                        )
                    if removed_refs:
                        connection.execute(
                            "DELETE FROM cells WHERE source_ref IN (SELECT value FROM json_each(?))",
                            (removed_json,),
                        )
                    if projected_count:
                        connection.execute(
                            "INSERT OR REPLACE INTO cells SELECT * FROM projected"
                        )
                        if metrics_changed:
                            connection.execute(
                                """INSERT INTO metric_values SELECT p.source_key, s.key, m.key, m.value
                                   FROM projected p, json_each(p.row_json, '$.metric_sets') s,
                                   json_each(s.value, '$.metric_values') m WHERE m.type IN ('integer','real')"""
                            )
                        self._index_projected_results(connection)
                    if harbor_roots:
                        changed_roots = sorted(
                            {
                                "/".join(ref.split("/")[:4])
                                for ref in (
                                    [
                                        str(r[0])
                                        for r in connection.execute(
                                            "SELECT source_ref FROM projected WHERE source_ref LIKE 'harbor/%'"
                                        )
                                    ]
                                    + [
                                        ref
                                        for ref in removed_refs
                                        if ref.startswith("harbor/")
                                    ]
                                )
                            }
                        )
                        if changed_roots:
                            connection.execute(
                                "DELETE FROM source_scans WHERE source_ref IN (SELECT value FROM json_each(?))",
                                (json.dumps(changed_roots),),
                            )
                    if metrics_changed or removed_refs:
                        self._refresh_metric_registry(connection)
                    if report_changes or removed_refs:
                        replace_evaluation_report_projection_for_refs(
                            connection, report_changes.union(removed_refs)
                        )
                visibility_changes.update(removed_refs)
                visibility_changes.update(ref for _, _, ref in dataset_updates)
                self._project_job_visibility(
                    connection, changed_refs=visibility_changes
                )
                generation = self._meta_int(connection, "generation", 0) + 1
                self._set_meta(connection, "generation", str(generation))
                connection.commit()
        except Exception as exc:
            if report_progress:
                with self._state_lock:
                    self._scan_error = str(exc)
                    self._scan_progress["phase"] = "failed"
            raise
        if report_progress:
            with self._state_lock:
                self._scan_progress["phase"] = "idle"
        return generation

    def _reconcile_locked(self) -> int:
        with self._state_lock:
            self._scan_error = None
            operation = self._current_operation
            self._scan_operation_id = (
                operation.operation_id
                if operation is not None and operation.state == "running"
                else None
            )
            self._scan_update("discovering", 0, None)
        try:
            generation = self._build_generation()
        except Exception as exc:
            with self._state_lock:
                self._scan_error = str(exc)
                self._scan_progress["phase"] = "failed"
            raise
        with self._state_lock:
            self._scan_progress["phase"] = "idle"
        return generation

    def _build_generation(self) -> int:
        config = self.sources.config
        task_roots: dict[str, tuple[tuple[str, Path], ...]] = {}
        with self._connect() as connection:
            # Project one root at a time into connection-private, disk-spillable
            # tables. Main-database reads finish before the next filesystem walk.
            connection.isolation_level = None
            self._create_projection_tables(connection)
            columns = TrialColumns(self.store.paths.root).snapshot()["trial_columns"]
            connection.execute(
                "CREATE TEMP TABLE scans AS SELECT * FROM source_scans LIMIT 0"
            )
            projection_current = (
                self._meta_int(connection, "projection_version", -1)
                == CATALOG_PROJECTION_VERSION
            )
            existing = {
                str(row["source_ref"]): (
                    str(row["fingerprint"]),
                    str(row["source_key"]),
                    str(row["row_json"]),
                )
                for row in connection.execute(
                    "SELECT source_ref, fingerprint, source_key, row_json FROM cells"
                )
            }
            source_counts = Counter(
                "/".join(ref.split("/")[:4])
                for ref in existing
                if ref.startswith("harbor/")
            )
            known = {
                row[0]
                for row in connection.execute("SELECT source_ref FROM source_scans")
            }

            def cached_candidates(ref: str, manifest: str) -> tuple[str, int] | None:
                result = connection.execute(
                    "SELECT candidates_json FROM source_scans WHERE source_ref = ? AND dependencies_json = ?",
                    (ref, manifest),
                ).fetchone()
                return (result[0], source_counts[ref]) if result else None

            # The generator checks the whole root before yielding it. Keep its
            # decoded rows only until this iteration has consumed the batch.
            decoded: dict[str, dict[str, Any]] = {}

            def reusable(source_ref: str, fingerprint: str, source_key: str) -> bool:
                prior = existing.get(source_ref)
                if (
                    not projection_current
                    or prior is None
                    or prior[:2] != (fingerprint, source_key)
                ):
                    return False
                row = _cached_row(prior[2], source_key)
                if row is None:
                    return False
                decoded[source_ref] = row
                return True

            seen: set[str] = set()
            scanned: list[str] = []
            dataset_updates = []
            changed = False
            for batch in self.sources.catalog_batches(
                known,
                cached_candidates,
                reusable,
                SharedObservations(),
                self._scan_update,
            ):
                entries = []
                for candidate in batch.candidates:
                    source_ref = candidate.source_ref
                    seen.add(source_ref)
                    prior = existing.get(source_ref)
                    row = decoded.pop(source_ref, None) if batch.reused else None
                    if (
                        row is None
                        and not batch.dependencies_json
                        and projection_current
                        and prior is not None
                        and prior[0] == candidate.fingerprint
                    ):
                        row = _cached_row(prior[2], prior[1])
                    if row is not None:
                        task_ref = _live_task_ref(row, config, task_roots=task_roots)
                        dataset_id = task_ref["dataset_id"] if task_ref else None
                        if row.get("dataset_id") != dataset_id:
                            row["dataset_id"] = dataset_id
                            # Dataset identity is display/query state, not source search evidence.
                            dataset_updates.append(
                                (
                                    dataset_id,
                                    json.dumps(
                                        row, ensure_ascii=False, separators=(",", ":")
                                    ),
                                    source_ref,
                                ),
                            )
                        continue
                    document = self.sources.load(candidate)
                    row, readable, search_doc = self._row_for_document(
                        document, columns=columns
                    )
                    if not _valid_metric_values(row):
                        raise ValueError(
                            f"Invalid catalog metric values for {source_ref}"
                        )
                    task_ref = _live_task_ref(row, config, task_roots=task_roots)
                    row["dataset_id"] = task_ref["dataset_id"] if task_ref else None
                    source_key = str(row["source_key"])
                    changed = True
                    self._insert_projected_row(
                        connection, document, row, readable, search_doc
                    )
                    if batch.dependencies_json:
                        entries.append(
                            {
                                "source_ref": source_ref,
                                "source_key": source_key,
                                "fingerprint": document.fingerprint,
                            }
                        )
                decoded.clear()
                if batch.reused or entries:
                    scanned.append(batch.source_ref)
                if entries:
                    connection.execute(
                        "INSERT INTO scans VALUES (?, ?, ?)",
                        (
                            batch.source_ref,
                            batch.dependencies_json,
                            json.dumps(
                                entries, ensure_ascii=False, separators=(",", ":")
                            ),
                        ),
                    )

            with self._state_lock:
                self._scan_progress["phase"] = "committing"
            connection.execute("BEGIN IMMEDIATE")
            connection.executemany(
                "UPDATE cells SET dataset = ?, row_json = ? WHERE source_ref = ?",
                dataset_updates,
            )
            if changed:
                connection.execute(
                    """DELETE FROM cell_search WHERE source_key IN (
                        SELECT source_key FROM projected UNION ALL
                        SELECT source_key FROM cells WHERE source_ref IN (SELECT source_ref FROM projected))"""
                )
                connection.execute(
                    "INSERT OR REPLACE INTO cells SELECT * FROM projected"
                )
                connection.execute(
                    "DELETE FROM metric_values WHERE source_key IN (SELECT source_key FROM projected)"
                )
                connection.execute(
                    """INSERT INTO metric_values SELECT p.source_key, s.key, m.key, m.value
                       FROM projected p, json_each(p.row_json, '$.metric_sets') s,
                       json_each(s.value, '$.metric_values') m WHERE m.type IN ('integer','real')"""
                )
                self._index_projected_results(connection)
                connection.execute(
                    "INSERT OR REPLACE INTO source_scans SELECT * FROM scans"
                )
            connection.execute(
                "DELETE FROM source_scans WHERE source_ref NOT IN (SELECT value FROM json_each(?))",
                (json.dumps(scanned),),
            )
            removed = [ref for ref in existing if ref not in seen]
            if removed:
                connection.execute(
                    "DELETE FROM cells WHERE source_ref IN (SELECT value FROM json_each(?))",
                    (json.dumps(removed),),
                )
                connection.execute(
                    "DELETE FROM cell_search WHERE source_key NOT IN (SELECT source_key FROM cells)"
                )
            if changed or removed or not projection_current:
                self._refresh_metric_registry(connection)
            replace_evaluation_report_projection(connection)
            self._project_job_visibility(connection)
            generation = self._meta_int(connection, "generation", 0) + 1
            self._set_meta(connection, "generation", str(generation))
            self._set_meta(connection, "valid_generation", "1")
            self._set_meta(
                connection, "projection_version", str(CATALOG_PROJECTION_VERSION)
            )
            connection.commit()
            self._passive_checkpoint(connection)
            return generation

    @staticmethod
    def _create_projection_tables(connection):
        connection.execute("CREATE TEMP TABLE projected AS SELECT * FROM cells LIMIT 0")
        connection.execute(
            "CREATE TEMP TABLE projected_results(parent_key TEXT PRIMARY KEY, items TEXT NOT NULL)"
        )
        connection.execute(
            "CREATE UNIQUE INDEX temp.projected_key ON projected(source_key)"
        )
        connection.execute(
            "CREATE UNIQUE INDEX temp.projected_ref ON projected(source_ref)"
        )

    @staticmethod
    def _index_projected_results(connection):
        # One null result keeps Trials without verdicts visible when flattened.
        connection.execute(
            """INSERT INTO result_cells(parent_key, position, value, search_text)
               SELECT p.source_key, j.key, json_remove(j.value, '$.search_text'),
                      coalesce(json_extract(j.value, '$.search_text'), '')
               FROM projected p JOIN projected_results r ON r.parent_key = p.source_key,
                    json_each(r.items) j"""
        )
        connection.execute(
            f"""INSERT OR IGNORE INTO result_values (parent_key, position, column_id, option)
                SELECT verdict.parent_key, verdict.position, col.key, {REVIEW_OPTION_SQL}
                FROM projected p CROSS JOIN result_cells verdict ON verdict.parent_key=p.source_key,
                     json_each(verdict.value, '$.values') col,
                     json_each(verdict.value, '$.values.' || col.key) v"""
        )
        connection.execute(
            """INSERT INTO cell_search
               SELECT source_key, search_doc,
                      (SELECT group_concat(search_text, char(10)) FROM result_cells
                       WHERE parent_key = p.source_key)
               FROM projected p"""
        )

    @staticmethod
    def _insert_projected_row(
        connection: sqlite3.Connection,
        document: SourceDocument,
        row: dict[str, Any],
        readable: bool,
        search_doc: str,
    ) -> None:
        items = row.pop("scoring_results", [])
        connection.execute(
            "INSERT OR REPLACE INTO projected_results VALUES (?, ?)",
            (
                row["source_key"],
                json.dumps(items or [None], ensure_ascii=False, separators=(",", ":")),
            ),
        )
        connection.execute(
            """
            INSERT OR REPLACE INTO projected (
                source_key, source_ref, fingerprint, artifact_revision,
                readable, active, last_status, search_doc, category, tags_json,
                agent, model, result, task, job, provider, dataset, reward,
                session_id, last_turn_end, duration_ms, agent_steps, tool_calls,
                tool_errors, tokens, cost_usd, ttft_ms, tps, cache_hit_rate,
                created_at_ms, updated_at_ms, row_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(row["source_key"]),
                document.source_ref,
                document.fingerprint,
                document.fingerprint,
                int(readable),
                int(bool(row.get("active", True))),
                str(row.get("last_status") or ""),
                search_doc,
                str(row.get("source_category") or ""),
                json.dumps(
                    row.get("display_tags") or row.get("source_tags") or [],
                    ensure_ascii=False,
                ),
                str(row.get("agent_name") or row.get("adapter") or ""),
                str(row.get("model") or ""),
                str(row.get("status") or row.get("last_status") or ""),
                str(row.get("task_name") or ""),
                str(row.get("job_name") or ""),
                str(row.get("model_provider") or ""),
                row["dataset_id"],
                row.get("score"),
                str(row.get("session_id") or row.get("trial_session_id") or ""),
                optional_int(row.get("last_turn_finished_at_ms")),
                row.get("duration_ms"),
                row.get("agent_steps"),
                row.get("total_tool_calls"),
                row.get("total_tool_errors"),
                row.get("tokens"),
                row.get("cost_usd"),
                row.get("ttft_ms"),
                row.get("tps"),
                row.get("cache_hit_rate"),
                int(row.get("created_at_ms") or 0),
                int(row.get("updated_at_ms") or 0),
                json.dumps(row, ensure_ascii=False, separators=(",", ":")),
            ),
        )

    @staticmethod
    def _refresh_metric_registry(connection: sqlite3.Connection) -> None:
        connection.execute(
            "DELETE FROM metric_values WHERE source_key NOT IN (SELECT source_key FROM cells)"
        )
        ids = set(BUILTIN_IDS) | {
            row[0]
            for row in connection.execute(
                "SELECT DISTINCT metric_id FROM metric_values"
            )
        }
        if len(ids) > METRIC_LIMIT:
            raise CatalogSummaryCapacityError(
                "Workspace exceeds 128 numeric metrics; reduce source metric keys and rescan. Previous catalog retained."
            )
        connection.execute("DELETE FROM metric_registry")
        connection.executemany(
            "INSERT INTO metric_registry(metric_id) VALUES (?)",
            [(key,) for key in sorted(ids)],
        )

    def _row_for_document(
        self, document: SourceDocument, *, columns=None
    ) -> tuple[dict[str, Any], bool, str]:
        trajectory = document.trajectory or {}
        meta = document.meta or {}
        note = cached_note_report_for_cell(
            workspace_root=self.store.paths.root,
            cell_dir=document.source_ref,
            trial_key=str(meta.get("trial_key") or ""),
        )
        notes_markdown = note["markdown"] if note else ""
        review_comments = read_source_comments(
            self.store.paths.root, document.source_ref
        )
        if document.readable or document.meta is not None:
            summary = catalog_summary(
                trajectory,
                meta,
                self._analysis_count(document),
            )
            if not document.readable:
                summary.pop("step_outline", None)
                if summary.get("last_turn_finished_at_source") == "trajectory":
                    summary["last_turn_finished_at_ms"] = None
                    summary["last_turn_finished_at_source"] = None
            if summary.get("model") is None:
                summary["model"] = document.source.get("model")
        else:
            summary = {
                "trial_key": document.source.get("trial_key"),
                "trial_session_id": document.source.get("session_id"),
                "last_turn_finished_at_ms": None,
            }
        row = {
            "source_key": document.source_key,
            "source_ref": document.source_ref,
            **document.source,
            "artifact_updated_at_ms": document.updated_at_ms,
            **summary,
            "artifact_revision": document.fingerprint,
            "refreshable": document.refreshable,
            "active": document.active,
            "snapshot": document.snapshot,
            "readable": document.readable,
            "created_at_ms": document.updated_at_ms,
            "updated_at_ms": document.updated_at_ms,
            "last_status": document.last_status,
            "last_error": document.last_error,
            "last_refreshed_at_ms": None,
            "input_bytes": document.input_bytes,
            "notes_markdown": notes_markdown,
            "notes_present": bool(notes_markdown.strip()),
            **ResultAnnotations(self.store.paths.root, document.source_ref).projection(
                (meta.get("verifier_evidence") or {}).get("scoring_results", []),
                index_search=True,
                columns=columns,
            ),
            "result_step": (meta.get("harbor_step") or {}).get("name"),
            "review_comments": review_comments,
            "review_comment_count": len(review_comments),
            "review_comments_present": bool(review_comments),
        }
        if document.source_ref.startswith("runs/"):
            row["artifact_dir"] = document.source_ref
        if document.reference_location is not None:
            row["_reference_location"] = document.reference_location
        if document.evidence_revision is not None:
            row["evidence_revision"] = document.evidence_revision
        if document.analysis_revision is not None:
            row["analysis_revision"] = document.analysis_revision
        if document.evaluation_report_markdown is not None:
            row["evaluation_report_present"] = True
        return row, document.readable, search_document(row, trajectory)

    def _analysis_count(self, document: SourceDocument) -> int:
        if document.source.get("kind") == HARBOR_SOURCE_KIND:
            return int(bool(document.harbor_analysis_markdown))
        cell_dir = self.store.resolve_artifact_dir(document.source_ref)
        return int(
            any(
                (cell_dir / filename).is_file()
                for filename in ("analysis.json", "analysis.md")
            )
        )

    def _inspect_database_state(self) -> tuple[bool, bool]:
        if not self.path.exists():
            return True, False
        if not self.path.is_file() or self.path.is_symlink():
            return True, True
        try:
            with self._connect(readonly=True) as connection:
                tables = {
                    str(row[0])
                    for row in connection.execute(
                        "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
                    )
                }
                if _REQUIRED_TABLES.issubset(tables):
                    version = self._meta_int(connection, "schema_version", -1)
                    if version != CATALOG_SCHEMA_VERSION:
                        return True, True
                    if all(
                        self._meta(connection, key) is not None
                        for key in ("instance_id", "generation", "valid_generation")
                    ):
                        projection_ok = (
                            self._meta_int(connection, "projection_version", -1)
                            == CATALOG_PROJECTION_VERSION
                            or self._meta_int(connection, "valid_generation", 0) == 0
                        )
                        if projection_ok:
                            return False, False
                    return True, False
                if tables:
                    return True, True
                return True, False
        except CatalogBusyError:
            raise
        except sqlite3.Error as exc:
            if _is_sqlite_lock_error(exc):
                raise CatalogBusyError(
                    "serve catalog is busy with another operation"
                ) from exc
            return True, True

    def _prepare_database(self) -> None:
        _ensure_fts5_trigram_supported()
        needs_write, rebuild = self._inspect_database_state()
        if not needs_write and not rebuild:
            return

        with self._workspace_writer_lease(blocking=True):
            needs_write, rebuild = self._inspect_database_state()
            if not needs_write and not rebuild:
                return
            if rebuild:
                self._delete_database_files()
            try:
                with self._connect() as connection:
                    self._create_schema(connection)
                    self._passive_checkpoint(connection)
            except CatalogBusyError:
                raise
            except sqlite3.Error as exc:
                if _is_sqlite_lock_error(exc):
                    raise CatalogBusyError(
                        "serve catalog is busy with another operation"
                    ) from exc
                raise RuntimeError(
                    f"Failed to initialize serve catalog schema: {exc}"
                ) from exc

    def _create_schema(self, connection: sqlite3.Connection) -> None:
        connection.executescript(
            """
            CREATE TABLE IF NOT EXISTS catalog_meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS excluded_job_sources (source_key TEXT PRIMARY KEY) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS source_scans (
                source_ref TEXT PRIMARY KEY,
                dependencies_json TEXT NOT NULL,
                candidates_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS cells (
                source_key TEXT PRIMARY KEY,
                source_ref TEXT NOT NULL UNIQUE,
                fingerprint TEXT NOT NULL,
                artifact_revision TEXT NOT NULL,
                readable INTEGER NOT NULL,
                active INTEGER NOT NULL,
                last_status TEXT NOT NULL,
                search_doc TEXT NOT NULL,
                category TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                agent TEXT NOT NULL,
                model TEXT NOT NULL,
                result TEXT NOT NULL,
                task TEXT NOT NULL,
                job TEXT NOT NULL,
                provider TEXT NOT NULL,
                dataset TEXT,
                reward REAL,
                session_id TEXT NOT NULL,
                last_turn_end INTEGER,
                duration_ms REAL,
                agent_steps REAL,
                tool_calls REAL,
                tool_errors REAL,
                tokens REAL,
                cost_usd REAL,
                ttft_ms REAL,
                tps REAL,
                cache_hit_rate REAL,
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL,
                row_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS result_cells (
                parent_key TEXT NOT NULL REFERENCES cells(source_key) ON DELETE CASCADE,
                position INTEGER NOT NULL,
                value TEXT,
                search_text TEXT NOT NULL,
                item_key TEXT AS (json_extract(value, '$.key')) STORED,
                result_id TEXT AS (json_extract(value, '$.id')) STORED,
                result_type TEXT AS (json_extract(value, '$.type')) STORED,
                result_status TEXT AS (json_extract(value, '$.status')) STORED,
                result_score REAL AS (json_extract(value, '$.score')) STORED,
                comment_count INTEGER AS (coalesce(json_array_length(value, '$.comments'), 0)) STORED,
                PRIMARY KEY (parent_key, position)
            ) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS result_scores_desc ON result_cells(result_score IS NULL, result_score DESC, parent_key, position);
            CREATE INDEX IF NOT EXISTS result_scores_asc ON result_cells(result_score IS NULL, result_score ASC, parent_key, position);
            CREATE TABLE IF NOT EXISTS result_values (
                parent_key TEXT NOT NULL,
                position INTEGER NOT NULL,
                column_id TEXT NOT NULL,
                option TEXT NOT NULL,
                PRIMARY KEY (parent_key, position, column_id, option),
                FOREIGN KEY (parent_key, position) REFERENCES result_cells(parent_key, position) ON DELETE CASCADE
            ) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS result_options ON result_values(column_id, option, parent_key, position);
            CREATE INDEX IF NOT EXISTS cells_state_end_key
                ON cells(active, readable, last_turn_end DESC, source_key);
            CREATE INDEX IF NOT EXISTS cells_category ON cells(category);
            CREATE INDEX IF NOT EXISTS cells_agent ON cells(agent);
            CREATE INDEX IF NOT EXISTS cells_model ON cells(model);
            CREATE INDEX IF NOT EXISTS cells_result ON cells(result);
            CREATE INDEX IF NOT EXISTS cells_task ON cells(task);
            CREATE INDEX IF NOT EXISTS cells_job ON cells(job);
            CREATE INDEX IF NOT EXISTS cells_provider ON cells(provider);
            CREATE INDEX IF NOT EXISTS cells_dataset ON cells(dataset);
            CREATE TABLE IF NOT EXISTS metric_registry (metric_id TEXT PRIMARY KEY);
            CREATE TABLE IF NOT EXISTS metric_values (
                source_key TEXT NOT NULL, metric_scope TEXT NOT NULL, metric_id TEXT NOT NULL, value REAL NOT NULL,
                PRIMARY KEY (source_key, metric_scope, metric_id)
            );
            CREATE INDEX IF NOT EXISTS metric_values_order ON metric_values(metric_scope, metric_id, value, source_key);
            CREATE TABLE IF NOT EXISTS evaluation_reports (
                report_ref TEXT PRIMARY KEY,
                source_ref TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL,
                source_label TEXT NOT NULL,
                filename TEXT NOT NULL,
                format TEXT NOT NULL,
                source_keys_json TEXT NOT NULL,
                primary_source_key TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS evaluation_reports_updated_ref
                ON evaluation_reports(updated_at_ms DESC, report_ref);
            """
        )
        connection.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS cell_search USING fts5("
            "source_key UNINDEXED, search_doc, item_doc, tokenize='trigram case_sensitive 0')"
        )
        self._set_meta(connection, "schema_version", str(CATALOG_SCHEMA_VERSION))
        if self._meta(connection, "instance_id") is None:
            self._set_meta(connection, "instance_id", uuid.uuid4().hex)
        if self._meta(connection, "generation") is None:
            self._set_meta(connection, "generation", "0")
        if self._meta(connection, "valid_generation") is None:
            self._set_meta(connection, "valid_generation", "0")
        if (
            self._meta_int(connection, "projection_version", -1)
            != CATALOG_PROJECTION_VERSION
        ):
            self._set_meta(connection, "valid_generation", "0")
        connection.commit()

    @staticmethod
    def _passive_checkpoint(connection: sqlite3.Connection) -> None:
        try:
            connection.execute("PRAGMA wal_checkpoint(PASSIVE)")
        except sqlite3.Error:
            pass

    @contextmanager
    def _connect(self, *, readonly: bool = False) -> Iterator[sqlite3.Connection]:
        if readonly:
            resolved_uri = self.path.resolve().as_uri()
            try:
                connection = sqlite3.connect(
                    f"{resolved_uri}?mode=rw",
                    uri=True,
                    timeout=CATALOG_BUSY_TIMEOUT_SEC,
                )
            except sqlite3.OperationalError as exc:
                if _is_sqlite_lock_error(exc):
                    raise CatalogBusyError(
                        "serve catalog is busy with another operation"
                    ) from exc
                if not self.path.exists():
                    raise
                connection = sqlite3.connect(
                    f"{resolved_uri}?mode=ro",
                    uri=True,
                    timeout=CATALOG_BUSY_TIMEOUT_SEC,
                )
        else:
            connection = sqlite3.connect(self.path, timeout=CATALOG_BUSY_TIMEOUT_SEC)
        try:
            if readonly:
                connection.execute("PRAGMA query_only = ON")
            else:
                mode = connection.execute("PRAGMA journal_mode").fetchone()
                if not mode or str(mode[0]).lower() != "wal":
                    connection.execute("PRAGMA journal_mode=WAL")
                connection.execute("PRAGMA synchronous=NORMAL")
                connection.execute("PRAGMA foreign_keys=ON")
            connection.row_factory = sqlite3.Row
            if readonly:
                connection.execute("BEGIN")
            yield connection
        except sqlite3.OperationalError as exc:
            if _is_sqlite_lock_error(exc):
                raise CatalogBusyError(
                    "serve catalog is busy with another operation"
                ) from exc
            raise
        finally:
            connection.close()

    @contextmanager
    def _workspace_writer_lease(self, *, blocking: bool = False) -> Iterator[None]:
        lease_path = self.path.with_suffix(self.path.suffix + ".writer.lock")
        lease_path.parent.mkdir(parents=True, exist_ok=True)
        entered = False
        try:
            with blocking_file_lease(
                lease_path, label="Catalog writer lock", blocking=blocking
            ):
                entered = True
                yield
        except FileLeaseTimeout as exc:
            if entered:
                raise
            raise CatalogBusyError("serve catalog is busy in another process") from exc

    def _delete_database_files(self) -> None:
        for path in (
            self.path,
            self.path.with_name(self.path.name + "-wal"),
            self.path.with_name(self.path.name + "-shm"),
        ):
            try:
                path.unlink()
            except FileNotFoundError:
                pass
            except PermissionError as exc:
                raise CatalogBusyError(
                    "serve catalog is busy with another operation"
                ) from exc

    def _meta(self, connection: sqlite3.Connection, key: str) -> str | None:
        try:
            row = connection.execute(
                "SELECT value FROM catalog_meta WHERE key = ?", (key,)
            ).fetchone()
        except sqlite3.OperationalError as exc:
            if _is_sqlite_lock_error(exc):
                raise
            return None
        return str(row[0]) if row is not None else None

    def _meta_int(self, connection: sqlite3.Connection, key: str, default: int) -> int:
        value = self._meta(connection, key)
        try:
            return int(value) if value is not None else default
        except ValueError:
            return default

    def _set_meta(self, connection: sqlite3.Connection, key: str, value: str) -> None:
        connection.execute(
            "INSERT INTO catalog_meta(key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )


def _report_with_live_task_ref(
    report: dict[str, Any], config: ToolConfig
) -> dict[str, Any]:
    metas = report.get("trajectory_meta")
    if not isinstance(metas, list):
        return report
    projected = list(metas)
    changed = False
    task_roots: dict[str, tuple[tuple[str, Path], ...]] = {}
    for index, original in enumerate(metas):
        if not isinstance(original, dict) or original.get("adapter") != "harbor":
            continue
        task_ref = _live_task_ref(original, config, task_roots=task_roots)
        if task_ref is None:
            continue
        metadata = original.get("task_metadata")
        if not isinstance(metadata, dict):
            continue
        copy = dict(original)
        copy["task_metadata"] = {**metadata, "task_ref": task_ref}
        projected[index] = copy
        changed = True
    if not changed:
        return report
    return {**report, "trajectory_meta": projected}


def _live_task_ref(
    meta: dict[str, Any],
    config: ToolConfig,
    *,
    task_roots: dict[str, tuple[tuple[str, Path], ...]] | None = None,
) -> dict[str, str] | None:
    if meta.get("adapter") != "harbor":
        return None
    metadata = meta.get("task_metadata")
    provenance = meta.get("harbor_provenance")
    if not isinstance(metadata, dict) or not isinstance(provenance, dict):
        return None
    if metadata.get("status") not in {"resolved", "digest_mismatch"}:
        return None
    task_path_value = metadata.get("path")
    mount_id = provenance.get("mount_id")
    if not isinstance(task_path_value, str) or not isinstance(mount_id, str):
        return None
    mount = next((item for item in config.harbor_mounts if item.id == mount_id), None)
    if mount is None:
        return None
    task_path = Path(os.path.abspath(Path(task_path_value).expanduser()))
    task_name = task_path.name
    if not TASK_DIRECTORY_RE.fullmatch(task_name):
        return None
    if task_roots is None:
        task_roots = {}
    if mount_id not in task_roots:
        try:
            task_roots[mount_id] = tuple(
                (dataset.id, dataset.task_root)
                for dataset in resolve_harbor_datasets_for_mount(config, mount)
            )
        except (ValueError, OSError):
            task_roots[mount_id] = ()
    matches = [
        dataset_id
        for dataset_id, root in task_roots[mount_id]
        if task_path.parent == root
    ]
    if len(matches) != 1:
        return None
    return {"dataset_id": matches[0], "task": task_name}
