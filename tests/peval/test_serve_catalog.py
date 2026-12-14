from __future__ import annotations

import io
import json
import os
import shutil
import sqlite3
import tempfile
import threading
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from psycheval.config import ToolConfig
from psycheval.serve.exports import (
    MAX_REPORT_EXPORT_INPUT_BYTES,
    build_serve_export,
)
from psycheval.state import (
    CatalogBusyError,
    CatalogQuery,
    WorkspaceCatalog,
    catalog_summaries,
    open_workspace_state,
)
from psycheval.state.catalog import (
    CATALOG_PROJECTION_VERSION,
    CATALOG_SCHEMA_VERSION,
    CatalogSummaryCapacityError,
)
from psycheval.state.catalog_queries import count_matching_source_refs
from psycheval.state.catalog_summaries import SUMMARY_GROUP_LIMIT
from psycheval.state.workspace_source_models import SourceDocument
from tests.peval.cli_inputs_support import write_trial_cell_artifacts
from tests.peval.serve_state_support import wait_catalog_operation
from tests.peval.test_atif_contract import valid_trajectory


def test_summary_groups_use_observed_raw_tuples_and_per_metric_counts():
    rows = [
        {"task_name": task, "model": model, "agent_name": agent, "score": score}
        for task, model, agent, score in [
            ("a · b", "c", "X", 0),
            ("a · b", "c", "X", 1),
            ("a · b", "c", "Y", None),
            ("a", "b · c", "X", 1),
            (None, "c", "X", None),
            ("-", "c", "X", 0),
        ]
    ]

    def groups(fields):
        return catalog_summaries.summarize_rows("Home", fields, rows, ["score"])[
            "groups"
        ]

    grouped = groups(["task", "model"])
    assert len(grouped) == len({group["key"] for group in grouped}) == 4
    assert len({group["label"] for group in grouped}) == 4
    by_pair = {tuple(group["values"]): group for group in grouped}
    assert (None, "c") in by_pair and ("-", "c") in by_pair
    group = by_pair[("a · b", "c")]
    score = group["metrics"][0]
    assert (group["count"], score["count"], score["mean"]) == (3, 2, 0.5)
    assert score["distribution"]["p95"] == 0.95
    for group in groups(["model", "task"]):
        original = by_pair[tuple(reversed(group["values"]))]
        assert (group["count"], group["metrics"]) == (
            original["count"],
            original["metrics"],
        )
    assert len(groups(["task", "model", "agent"])) == 5


def test_composite_capacity_is_observed_group_count():
    import pytest

    limit = catalog_summaries.COMPOSITE_GROUP_LIMIT
    rows = [{"task_name": str(i // 64), "model": str(i % 64)} for i in range(limit + 1)]
    fields = ["task", "model"]
    assert (
        len(
            catalog_summaries.summarize_rows("Home", fields, rows[:limit], [])["groups"]
        )
        == limit
    )
    with pytest.raises(CatalogSummaryCapacityError):
        catalog_summaries.summarize_rows("Home", fields, rows, [])
    with pytest.raises(CatalogSummaryCapacityError):
        catalog_summaries.summarize_rows(
            "Home", fields, rows[:limit], [f"m{i}" for i in range(32)]
        )


class WorkspaceCatalogTests(unittest.TestCase):
    def test_score_pages_stream_from_ordered_verdict_indexes(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, catalog = self.catalog(Path(tmp))
            self.addCleanup(store.close)
            with catalog._connect(readonly=True) as connection:
                for direction in ("ASC", "DESC"):
                    queries = []
                    connection.set_trace_callback(queries.append)
                    catalog._result_rows(
                        connection,
                        "active=1 AND readable=1",
                        [],
                        "",
                        "verdict.result_score",
                        [],
                        direction,
                        limit=(10, 0),
                    ).fetchall()
                    connection.set_trace_callback(None)
                    plan = [
                        row["detail"]
                        for row in connection.execute(
                            "EXPLAIN QUERY PLAN " + queries[0]
                        )
                    ]
                    self.assertTrue(
                        any("result_scores_" in item for item in plan), plan
                    )
                    self.assertFalse(any("TEMP B-TREE" in item for item in plan), plan)

    def test_scope_changes_indexed_sort_summary_and_export_values(self):
        from copy import deepcopy

        from psycheval.harbor.family import retain

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index, prompt, child_prompt in [(1, 10, 100), (2, 20, 0)]:
                cell = self.write_cell(root, index)
                path = cell / "agent/trajectory.json"
                body = json.loads(path.read_text(encoding="utf-8"))
                body["trajectory_id"] = f"root-{index}"
                body["steps"][0]["message"] = "scope-search-fixture"
                body["final_metrics"] = {
                    "total_prompt_tokens": prompt,
                    "total_completion_tokens": 2,
                }
                child = deepcopy(body)
                child.update(
                    trajectory_id=f"child-{index}", session_id=f"child-{index}"
                )
                child["final_metrics"]["total_prompt_tokens"] = child_prompt
                body["subagent_trajectories"] = [child]
                path.write_text(json.dumps(retain(body)), encoding="utf-8")
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                root_rows = catalog.query(
                    CatalogQuery(
                        metric_scope="root", sort="metric:tokens", direction="asc"
                    )
                ).items
                family_rows = catalog.query(
                    CatalogQuery(
                        metric_scope="family", sort="metric:tokens", direction="asc"
                    )
                ).items
                self.assertEqual([r.payload["tokens"] for r in root_rows], [12, 22])
                self.assertEqual([r.payload["tokens"] for r in family_rows], [24, 114])
                for selection, expected in [("root", 17), ("family", 69), ("root", 17)]:
                    summary = catalog.summarize_query(
                        CatalogQuery(
                            metric_scope=selection, search="scope-search-fixture"
                        ),
                        name="All",
                        group_by=[],
                    )["summary"]
                    self.assertEqual(summary["matched_count"], 2)
                    metric = next(
                        m
                        for m in summary["groups"][0]["metrics"]
                        if m["key"] == "tokens"
                    )
                    self.assertEqual(metric["mean"], expected)
            finally:
                store.close()

    def test_database_rebuild_does_not_reuse_same_generation_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                before = catalog.query(CatalogQuery())
                self.assertEqual(
                    catalog.summarize_query(CatalogQuery(), name="All", group_by=[])[
                        "summary"
                    ]["matched_count"],
                    1,
                )
                catalog._delete_database_files()
                catalog._prepare_database()
                self.write_cell(root, 2)
                catalog.reconcile()
                after = catalog.query(CatalogQuery())
                self.assertEqual(after.generation, before.generation)
                self.assertEqual(after.total, 2)
                self.assertEqual(
                    catalog.summarize_query(CatalogQuery(), name="All", group_by=[])[
                        "summary"
                    ]["matched_count"],
                    2,
                )
            finally:
                store.close()

    def test_tool_success_sort_and_presence_use_valid_measurements(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index, (calls, errors) in enumerate(
                ((4, 0), (4, 1), (4, 4), (4, None), ("4", "1")), start=1
            ):
                cell = self.write_cell(root, index)
                path = cell / "agent" / "trajectory.json"
                trajectory = json.loads(path.read_text(encoding="utf-8"))
                trajectory["final_metrics"].setdefault("extra", {}).update(
                    total_tool_calls=calls, total_tool_errors=errors
                )
                path.write_text(json.dumps(trajectory), encoding="utf-8")
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                for direction, expected in (
                    ("desc", [1, 2, 3]),
                    ("asc", [3, 2, 1]),
                ):
                    page = catalog.query(
                        CatalogQuery(
                            sort="metric:tool_success_rate", direction=direction
                        )
                    )
                    self.assertEqual(
                        [row.payload["trial_key"] for row in page.items[:3]],
                        [f"trial-{index:04d}" for index in expected],
                    )
                    self.assertCountEqual(
                        [row.payload["trial_key"] for row in page.items[3:]],
                        ["trial-0004", "trial-0005"],
                    )
                    self.assertEqual(page.column_presence["tool_success_rate"], 3)
            finally:
                store.close()

    def test_unreadable_rows_keep_only_independent_harbor_finish_approximations(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, catalog = self.catalog(Path(tmp))
            try:
                for meta, timestamp, source in (
                    (
                        {
                            "evaluation": {
                                "phase_timing": {
                                    "agent_execution": {
                                        "finished_at": "1970-01-01T00:00:01Z"
                                    }
                                }
                            }
                        },
                        1000,
                        "harbor_agent_execution",
                    ),
                    (
                        {
                            "evaluation": {
                                "phase_timing": {
                                    "overall": {"finished_at": "1970-01-01T00:00:02Z"}
                                }
                            }
                        },
                        2000,
                        "harbor_trial",
                    ),
                    ({"finished_at_ms": 7}, None, None),
                ):
                    document = SourceDocument(
                        source_ref="harbor/mount/job/trial",
                        source_key="cell-unreadable",
                        source={"kind": "harbor-trial"},
                        trajectory=None,
                        meta={"adapter": "harbor", **meta},
                        fingerprint="revision",
                        updated_at_ms=999999,
                        input_bytes=0,
                        readable=False,
                        refreshable=False,
                        snapshot=False,
                        active=True,
                        last_status="unreadable",
                        last_error="invalid trajectory",
                    )
                    row, readable, _search = catalog._row_for_document(document)
                    self.assertFalse(readable)
                    self.assertEqual(row["last_turn_finished_at_ms"], timestamp)
                    self.assertEqual(row["last_turn_finished_at_source"], source)
                    self.assertNotIn("step_outline", row)
            finally:
                store.close()

    def test_projection_refresh_removes_synthetic_epoch_without_changing_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            trajectory_path = cell / "agent/trajectory.json"
            trajectory_path.write_text(json.dumps(valid_trajectory()), encoding="utf-8")
            meta_path = cell / "agent/trajectory_meta.json"
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            for key in ("started_at_ms", "finished_at_ms", "wall_duration_ms"):
                meta[key] = None
            meta_path.write_text(json.dumps(meta), encoding="utf-8")
            before = {
                path: path.read_bytes() for path in cell.rglob("*") if path.is_file()
            }
            store, catalog = self.catalog(root)
            self.addCleanup(store.close)
            catalog.reconcile()
            with catalog._connect() as connection:
                row = json.loads(
                    connection.execute("SELECT row_json FROM cells").fetchone()[0]
                )
                row["last_turn_finished_at_ms"] = 0
                connection.execute(
                    "UPDATE cells SET last_turn_end = 0, row_json = ?",
                    (json.dumps(row),),
                )
                catalog._set_meta(
                    connection,
                    "projection_version",
                    str(CATALOG_PROJECTION_VERSION - 1),
                )
                connection.commit()
            rebuilt = WorkspaceCatalog(store, catalog.config)
            self.assertFalse(rebuilt.has_generation)
            rebuilt.reconcile()
            fresh = rebuilt.query(CatalogQuery()).items[0].to_dict()
            self.assertIsNone(fresh["last_turn_finished_at_ms"])
            detail = rebuilt.load_detail(fresh["source_key"]).report["trajectory_meta"][
                0
            ]
            self.assertIsNone(detail["started_at_ms"])
            self.assertIsNone(detail["finished_at_ms"])
            self.assertEqual({path: path.read_bytes() for path in before}, before)

    def test_notes_projection_tracks_local_content_and_reuses_unchanged_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            note_path = cell / "notes.md"
            store, catalog = self.catalog(root)
            self.addCleanup(store.close)
            for content, expected in (
                (None, ""),
                ("中文备注\n\n**first**".encode(), "中文备注\n\n**first**"),
                (b"Changed note", "Changed note"),
                (b" \n\t", " \n\t"),
                (b"", ""),
                (b"\xff", ""),
                (b"a" * (1024 * 1024 + 1), ""),
                (None, ""),
            ):
                with self.subTest(content=expected, size=len(content or b"")):
                    if content is None:
                        note_path.unlink(missing_ok=True)
                    else:
                        note_path.write_bytes(content)
                    catalog.reconcile()
                    page = catalog.query(CatalogQuery())
                    row = page.items[0].to_dict()
                    self.assertEqual(row["notes_markdown"], expected)
                    self.assertEqual(row["notes_present"], bool(expected.strip()))
                    self.assertEqual(
                        page.column_presence["notes"], int(bool(expected.strip()))
                    )
                    with patch.object(catalog.sources, "load") as load:
                        catalog.reconcile()
                        load.assert_not_called()
                    self.assertEqual(
                        catalog.query(CatalogQuery()).items[0].to_dict(), row
                    )

    def test_reconcile_reloads_corrupt_cached_rows_and_preserves_local_fast_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            self.addCleanup(store.close)
            catalog.reconcile()
            original = catalog.query(CatalogQuery()).items[0].to_dict()
            with patch.object(
                catalog.sources, "load", wraps=catalog.sources.load
            ) as load:
                catalog.reconcile()
                load.assert_not_called()
            self.assertEqual(catalog.query(CatalogQuery()).items[0].to_dict(), original)
            self.assertIsNone(original["dataset_id"])
            for corrupt in ("{broken", "null", "[]", '"text"', "{}"):
                with self.subTest(corrupt=corrupt):
                    with catalog._connect() as connection:
                        connection.execute("UPDATE cells SET row_json = ?", (corrupt,))
                        connection.commit()
                    with patch.object(
                        catalog.sources, "load", wraps=catalog.sources.load
                    ) as load:
                        catalog.reconcile()
                        self.assertEqual(load.call_count, 1)
                    self.assertEqual(
                        catalog.query(CatalogQuery()).items[0].to_dict(), original
                    )

    def test_failed_connection_initialization_closes_the_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            store, catalog = self.catalog(Path(tmp))
            catalog.path.write_bytes(b"SQLite format 3\x00" + b"broken" * 100)
            connections = []

            class TrackedConnection(sqlite3.Connection):
                closed = False

                def close(self):
                    self.closed = True
                    super().close()

            connect = sqlite3.connect

            def tracked_connect(*args, **kwargs):
                connection = connect(*args, **kwargs, factory=TrackedConnection)
                connections.append(connection)
                return connection

            try:
                with patch("psycheval.state.catalog.sqlite3.connect", tracked_connect):
                    with self.assertRaises(sqlite3.DatabaseError):
                        with catalog._connect():
                            self.fail("damaged database was accepted")
                self.assertTrue(connections)
                self.assertTrue(all(connection.closed for connection in connections))
                rebuilt = WorkspaceCatalog(store, catalog.config)
                self.assertFalse(rebuilt.has_generation)
            finally:
                for connection in connections:
                    connection.close()
                store.close()

    def test_invalid_generation_retains_the_complete_zero_presence_shape(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            store, catalog = self.catalog(root)
            try:
                unavailable = catalog.query(CatalogQuery(), include_facets=False)
                self.write_cell(root, 1)
                catalog.reconcile()
                available = catalog.query(CatalogQuery(), include_facets=False)

                self.assertEqual(
                    set(unavailable.column_presence), set(available.column_presence)
                )
                self.assertTrue(unavailable.column_presence)
                self.assertTrue(
                    all(value == 0 for value in unavailable.column_presence.values())
                )
            finally:
                store.close()

    def test_column_presence_uses_session_value_and_preserves_zero_analysis(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            trajectory_path = cell / "agent" / "trajectory.json"
            trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
            trajectory.pop("session_id", None)
            trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                page = catalog.query(CatalogQuery(), include_facets=False)

                self.assertIsNone(page.items[0].payload["trial_session_id"])
                self.assertEqual(page.column_presence["session_id"], 0)
                self.assertEqual(page.items[0].payload["analysis_count"], 0)
                self.assertEqual(page.column_presence["analysis_count"], 1)
            finally:
                store.close()

    def test_report_binding_count_uses_one_set_valued_query(self) -> None:
        connection = sqlite3.connect(":memory:")
        connection.execute("CREATE TABLE cells (active INTEGER, source_ref TEXT)")
        refs = [f"runs/default/agent/s{index}/c{index}" for index in range(1_205)]
        connection.executemany(
            "INSERT INTO cells (active, source_ref) VALUES (1, ?)",
            [(source_ref,) for source_ref in refs],
        )
        statements: list[str] = []
        connection.set_trace_callback(statements.append)

        self.assertEqual(
            count_matching_source_refs(connection, "active = ?", [1], refs),
            len(refs),
        )
        selects = [
            statement
            for statement in statements
            if statement.lstrip().upper().startswith("SELECT")
        ]
        self.assertEqual(len(selects), 1)
        connection.close()

    def test_metric_presence_covers_the_full_filtered_query(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            first = self.write_cell(root, 1)
            second = self.write_cell(root, 2)
            self.write_cell(root, 3)
            self.write_inference_metrics(
                first,
                ttft_sum=100,
                ttft_count=1,
                decode_ms=100,
                decode_tokens=10,
                cache_prompt=100,
                cache_read=90,
            )
            self.write_inference_metrics(
                second,
                ttft_sum=1800,
                ttft_count=9,
                decode_ms=900,
                decode_tokens=45,
                cache_prompt=900,
                cache_read=90,
            )
            store, catalog = self.catalog(root)
            catalog.reconcile()

            real_json_loads = json.loads
            with patch(
                "psycheval.state.catalog.json.loads", wraps=real_json_loads
            ) as loads:
                page = catalog.query(CatalogQuery(page_size=1), include_facets=False)

            self.assertEqual(page.total, 3)
            self.assertEqual(len(page.items), 1)
            self.assertEqual(loads.call_count, 1)
            self.assertFalse(hasattr(page, "matched_source_keys"))
            self.assertFalse(hasattr(page, "inference_summary"))
            self.assertEqual(page.column_presence["ttft_ms"], 2)
            self.assertEqual(page.column_presence["tps"], 2)
            self.assertEqual(page.column_presence["cache_hit_rate"], 2)
            summary = catalog.summarize_saved_views([("all", CatalogQuery(), [])])[
                "views"
            ][0]
            metrics = {
                metric["key"]: metric for metric in summary["groups"][0]["metrics"]
            }
            self.assertEqual(metrics["ttft_ms"]["count"], 2)
            self.assertEqual(metrics["ttft_ms"]["mean"], 150)
            self.assertEqual(metrics["tps"]["mean"], 75)
            self.assertEqual(metrics["cache_hit_rate"]["mean"], 0.5)
            linked = catalog.query(
                CatalogQuery(page_size=1),
                include_facets=False,
                workspace_report_source_refs=(page.items[0].payload["source_ref"],),
            )
            self.assertEqual(linked.column_presence["workspace_reports"], 1)
            with patch(
                "psycheval.state.catalog.count_matching_source_refs",
                side_effect=AssertionError,
            ):
                again = catalog.query(
                    CatalogQuery(page=2, page_size=1),
                    workspace_report_source_refs=(page.items[0].payload["source_ref"],),
                )
            self.assertEqual(again.column_presence["workspace_reports"], 1)

            sorted_page = catalog.query(
                CatalogQuery(sort="metric:tps", direction="desc", page_size=3)
            )
            self.assertEqual(sorted_page.items[0].payload["trial_key"], "trial-0001")
            self.assertIsNone(sorted_page.items[-1].payload["tps"])
            store.close()

    def test_snapshot_rows_hold_one_generation_validate_selection_and_preserve_sort(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            self.write_cell(root, 2)
            store, catalog = self.catalog(root)
            catalog.reconcile()
            expected = [
                item.source_key
                for item in catalog.query(
                    CatalogQuery(sort="last_turn_end", direction="asc")
                ).items
            ]
            resolver_called = False

            def resolve_view_queries():
                nonlocal resolver_called
                resolver_called = True
                with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                    with catalog.workspace_write_guard():
                        pass
                return ()

            with catalog.read_snapshot_rows(
                CatalogQuery(sort="last_turn_end", direction="asc"),
                any_queries=resolve_view_queries,
            ) as (generation, rows):
                self.assertEqual(generation, catalog.generation)
                self.assertEqual([row["source_key"] for row in rows], expected)
                with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                    catalog.mutate(lambda: None)
                with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                    with catalog.workspace_write_guard():
                        pass
            self.assertTrue(resolver_called)

            with catalog.read_snapshot_rows(
                CatalogQuery(search="session-0001"),
                selected_source_keys=expected,
            ) as (_generation, rows):
                self.assertEqual(
                    [row["trial_session_id"] for row in rows], ["session-0001"]
                )

            with self.assertRaisesRegex(ValueError, "unknown source"):
                with catalog.read_snapshot_rows(
                    CatalogQuery(), selected_source_keys=["unknown"]
                ):
                    pass

            self.assertTrue(catalog._writer_lock.acquire(blocking=False))
            try:
                with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                    with catalog.read_snapshot_rows(CatalogQuery()):
                        pass
            finally:
                catalog._writer_lock.release()
            store.close()

    def test_background_reconcile_reports_lifecycle_contention_and_failure(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            store, catalog = self.catalog(root)
            try:
                self.assertTrue(catalog._writer_lock.acquire(blocking=False))
                try:
                    with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                        catalog.mutate_with_background_reconcile(
                            "blocked", lambda: None
                        )
                finally:
                    catalog._writer_lock.release()

                entered = threading.Event()
                release = threading.Event()

                def reconcile() -> None:
                    entered.set()
                    self.assertTrue(release.wait(timeout=5))

                with patch.object(catalog, "_reconcile_locked", side_effect=reconcile):
                    result, status = catalog.mutate_with_background_reconcile(
                        "harbor-task-reconcile",
                        lambda: {"changed": True},
                    )
                    self.assertEqual(result, {"changed": True})
                    self.assertTrue(entered.wait(timeout=5))
                    running = catalog.operation(status.operation_id)
                    self.assertEqual(running.state, "running")
                    with self.assertRaisesRegex(CatalogBusyError, "writer operation"):
                        catalog.mutate(lambda: None)
                    release.set()
                    completed = wait_catalog_operation(catalog, status.operation_id)
                self.assertEqual(completed.state, "completed")
                self.assertEqual(completed.completed, 1)
                self.assertEqual(completed.failures, [])

                with patch.object(
                    catalog,
                    "_reconcile_locked",
                    side_effect=RuntimeError("reconcile failed"),
                ):
                    committed_file = root / "committed.txt"
                    _result, failed_status = catalog.mutate_with_background_reconcile(
                        "harbor-task-reconcile",
                        lambda: committed_file.write_text("saved", encoding="utf-8"),
                    )
                    self.assertEqual(
                        committed_file.read_text(encoding="utf-8"), "saved"
                    )
                    failed = wait_catalog_operation(catalog, failed_status.operation_id)
                self.assertEqual(failed.state, "failed")
                self.assertEqual(committed_file.read_text(encoding="utf-8"), "saved")
                self.assertIn("reconcile failed", failed.failures[0]["error"])
            finally:
                store.close()

    def catalog(
        self, root: Path, *, slug: str = "default"
    ) -> tuple[object, WorkspaceCatalog]:
        (root / "peval.toml").write_text(
            f'analysis_eval_slug = "{slug}"\n', encoding="utf-8"
        )
        store = open_workspace_state(str(root))
        config = ToolConfig(workspace_root=str(root), analysis_eval_slug=slug)
        return store, WorkspaceCatalog(store, config)

    def write_cell(
        self,
        root: Path,
        index: int,
        *,
        slug: str = "default",
        status: str = "passed",
        text: str | None = None,
    ) -> Path:
        session = f"session-{index:04d}"
        trial_key = f"trial-{index:04d}"
        cell = root / "runs" / slug / "psychevo" / session / trial_key
        write_trial_cell_artifacts(cell, session_id=session, trial_key=trial_key)
        meta_path = cell / "agent" / "trajectory_meta.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        meta["status"] = status
        meta["finished_at_ms"] = 1_000 + index
        meta_path.write_text(json.dumps(meta), encoding="utf-8")
        if text is not None:
            trajectory_path = cell / "agent" / "trajectory.json"
            trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
            trajectory["steps"][0]["message"] = text
            trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
        return cell

    def write_inference_metrics(
        self,
        cell: Path,
        *,
        ttft_sum: int,
        ttft_count: int,
        decode_ms: int,
        decode_tokens: int,
        cache_prompt: int,
        cache_read: int,
    ) -> None:
        trajectory_path = cell / "agent" / "trajectory.json"
        trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
        trajectory["final_metrics"] = {
            **trajectory.get("final_metrics", {}),
            "extra": {
                "model_inference": {
                    "schema_version": 1,
                    "ttft_ms_sum": ttft_sum,
                    "ttft_sample_count": ttft_count,
                    "decode_duration_ms": decode_ms,
                    "decode_token_count": decode_tokens,
                    "decode_sample_count": 1,
                    "cache_prompt_tokens": cache_prompt,
                    "cache_read_tokens": cache_read,
                    "cache_sample_count": 1,
                }
            },
        }
        trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")

    def test_cold_build_warm_zero_parse_change_delete_and_detail_reads(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cells = [self.write_cell(root, index) for index in range(3)]
            store, catalog = self.catalog(root)
            import psycheval.state.workspace_sources as sources_module

            original_read = sources_module.read_json_object
            cold_reads: list[Path] = []

            def count_cold(path: Path):
                cold_reads.append(path)
                return original_read(path)

            with patch.object(
                sources_module, "read_json_object", side_effect=count_cold
            ):
                self.assertEqual(catalog.reconcile(), 1)
            self.assertEqual(len(cold_reads), 6)

            with patch.object(sources_module, "read_json_object") as warm_read:
                self.assertEqual(catalog.reconcile(), 2)
                warm_read.assert_not_called()

            changed_meta = cells[1] / "agent" / "trajectory_meta.json"
            payload = json.loads(changed_meta.read_text(encoding="utf-8"))
            payload["status"] = "failed"
            changed_meta.write_text(json.dumps(payload) + " ", encoding="utf-8")
            changed_reads: list[Path] = []

            def count_changed(path: Path):
                changed_reads.append(path)
                return original_read(path)

            with patch.object(
                sources_module, "read_json_object", side_effect=count_changed
            ):
                catalog.reconcile()
            self.assertEqual(len(changed_reads), 2)

            shutil.rmtree(cells[2])
            catalog.reconcile()
            page = catalog.query(CatalogQuery())
            self.assertEqual(page.total, 2)
            target = page.items[0].source_key
            detail_reads: list[Path] = []
            import psycheval.state.artifacts as artifacts_module

            original_artifact_read = artifacts_module.read_json_object

            def count_detail(path: Path):
                detail_reads.append(path)
                return original_artifact_read(path)

            with patch.object(
                artifacts_module, "read_json_object", side_effect=count_detail
            ):
                detail = catalog.load_detail(target)
            self.assertEqual(detail.source_key, target)
            self.assertEqual(len(detail_reads), 2)
            store.close()

    def test_fixed_slug_symlink_exclusion_and_parse_error_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            good = self.write_cell(root, 1, slug="chosen")
            self.write_cell(root, 2, slug="other")
            broken = root / "runs" / "chosen" / "psychevo" / "broken" / "broken_t001"
            write_trial_cell_artifacts(
                broken, session_id="broken", trial_key="broken_t001"
            )
            (broken / "agent" / "trajectory.json").write_text("{", encoding="utf-8")
            link = root / "runs" / "chosen" / "linked-agent"
            try:
                os.symlink(good.parent.parent, link, target_is_directory=True)
            except OSError:
                link = None
            store, catalog = self.catalog(root, slug="chosen")
            catalog.reconcile()
            source_page = catalog.query(
                CatalogQuery(state="all", include_unreadable=True)
            )
            self.assertEqual(source_page.total, 2)
            self.assertEqual(
                len(
                    [item for item in source_page.items if item.payload.get("readable")]
                ),
                1,
            )
            leaderboard = catalog.query(CatalogQuery(state="all"))
            self.assertEqual(leaderboard.total, 1)
            self.assertEqual(
                leaderboard.items[0].payload["artifact_dir"],
                good.relative_to(root).as_posix(),
            )
            if link is not None:
                self.assertNotIn("linked-agent", json.dumps(source_page.to_dict()))
            store.close()

    def test_catalog_projects_measured_model_duration_for_summary(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            trajectory_path = cell / "agent" / "trajectory.json"
            trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
            trajectory["agent"]["model_name"] = "shared-model"
            trajectory["steps"].extend(
                [
                    {"step_id": 3, "source": "agent", "message": "estimated"},
                    {"step_id": 4, "source": "user", "message": "tool"},
                ]
            )
            trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
            meta_path = cell / "agent" / "trajectory_meta.json"
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            meta["steps"][0]["duration_ms"] = 100
            meta["steps"][1]["duration_ms"] = 250
            meta["steps"][1]["duration_source"] = "measured"
            meta["steps"].extend(
                [
                    {
                        "step_id": 3,
                        "duration_ms": 800,
                        "duration_source": "boundary_estimate",
                    },
                    {"step_id": 4, "duration_ms": 400},
                ]
            )
            meta_path.write_text(json.dumps(meta), encoding="utf-8")

            store, catalog = self.catalog(root)
            catalog.reconcile()
            payload = catalog.query(CatalogQuery()).items[0].payload

            self.assertEqual(payload["model"], "shared-model")
            self.assertEqual(payload["model_duration_ms"], 1_050)
            store.close()

    def test_catalog_projects_compact_step_outline_without_step_bodies(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            trajectory_path = cell / "agent" / "trajectory.json"
            trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
            trajectory["steps"] = [
                {
                    "step_id": 1,
                    "source": "user",
                    "message": "must not enter the catalog",
                },
                {
                    "step_id": 2,
                    "source": "agent",
                    "message": "must not enter either",
                    "tool_calls": [
                        {
                            "tool_call_id": "call-secret",
                            "function_name": "secret",
                            "arguments": {"token": "secret"},
                        }
                    ],
                },
            ]
            trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
            meta_path = cell / "agent" / "trajectory_meta.json"
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            meta["steps"] = [
                {"step_id": 1, "duration_ms": 125},
                {"step_id": 2, "duration_ms": 250},
            ]
            meta_path.write_text(json.dumps(meta), encoding="utf-8")

            store, catalog = self.catalog(root)
            catalog.reconcile()
            payload = catalog.query(CatalogQuery()).items[0].payload

            self.assertEqual(
                payload["step_outline"],
                [
                    {"step_id": 1, "source": "user", "duration_ms": 125},
                    {"step_id": 2, "source": "agent", "duration_ms": 250},
                ],
            )
            self.assertNotIn("must not enter", json.dumps(payload))
            self.assertNotIn("private reasoning", json.dumps(payload))
            self.assertNotIn("secret", json.dumps(payload))
            store.close()

    def test_paging_facets_literal_search_short_search_and_key_resolution(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index in range(125):
                cell = self.write_cell(
                    root,
                    index,
                    status="failed" if index % 10 == 0 else "passed",
                    text="中文检索 needle" if index == 42 else f"message {index}",
                )
                if index % 2 == 0:
                    state_path = cell / ".peval" / "state.json"
                    state_path.parent.mkdir(parents=True, exist_ok=True)
                    state_path.write_text(
                        json.dumps(
                            {
                                "source_category": "even-category",
                                "source_tags": ["even"],
                            }
                        ),
                        encoding="utf-8",
                    )
            store, catalog = self.catalog(root)
            catalog.reconcile()
            first = catalog.query(CatalogQuery(page=1))
            second = catalog.query(CatalogQuery(page=2))
            self.assertEqual(len(first.items), 100)
            self.assertEqual(len(second.items), 25)
            self.assertEqual(first.total, 125)
            self.assertTrue(
                set(item.source_key for item in first.items).isdisjoint(
                    item.source_key for item in second.items
                )
            )
            self.assertEqual(catalog.query(CatalogQuery(search="中文检索")).total, 1)
            self.assertEqual(catalog.query(CatalogQuery(search="42")).total, 1)
            self.assertEqual(catalog.query(CatalogQuery(search="%")).total, 0)
            self.assertEqual(catalog.query(CatalogQuery(search="_")).total, 0)
            self.assertEqual(
                catalog.query(CatalogQuery(categories=("even-category",))).total,
                63,
            )
            self.assertEqual(catalog.query(CatalogQuery(tags=("even",))).total, 63)
            summary = catalog.summarize_query(
                CatalogQuery(),
                name="Leaderboard Summary",
                group_by=["category"],
            )["summary"]
            self.assertEqual(summary["matched_count"], 125)
            self.assertEqual(
                {group["key"]: group["count"] for group in summary["groups"]},
                {None: 62, "even-category": 63},
            )
            self.assertEqual(
                next(
                    item["count"]
                    for item in first.facets["results"]
                    if item["value"] == "failed"
                ),
                13,
            )
            selected = [
                first.items[0].source_key,
                second.items[-1].source_key,
                "missing",
            ]
            self.assertEqual(catalog.resolve_keys(selected), selected[:2])
            store.close()

    def test_query_summary_is_memoized_until_the_catalog_generation_changes(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                with patch(
                    "psycheval.state.catalog_summaries.summary_rows",
                    wraps=catalog_summaries.summary_rows,
                ) as summary_rows:
                    first = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=["agent"]
                    )
                    second = catalog.summarize_query(
                        CatalogQuery(page=2, sort="session", direction="asc"),
                        name="Leaderboard Summary",
                        group_by=["agent"],
                    )
                    self.assertEqual(first, second)
                    self.assertEqual(summary_rows.call_count, 1)

                    catalog.reconcile()
                    third = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=["agent"]
                    )
                    self.assertNotEqual(first["generation"], third["generation"])
                    self.assertEqual(summary_rows.call_count, 2)
            finally:
                store.close()

    def test_query_summary_larger_than_the_byte_budget_is_not_cached(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                with (
                    patch(
                        "psycheval.state.catalog.SUMMARY_CACHE_BYTE_LIMIT",
                        1,
                    ),
                    patch(
                        "psycheval.state.catalog_summaries.summary_rows",
                        wraps=catalog_summaries.summary_rows,
                    ) as summary_rows,
                ):
                    first = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=[]
                    )
                    second = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=[]
                    )

                self.assertEqual(first, second)
                self.assertEqual(summary_rows.call_count, 2)
                self.assertEqual(catalog._query_summary_cache_bytes, 0)
                self.assertFalse(catalog._query_summary_cache)
            finally:
                store.close()

    def test_query_summary_generation_and_rows_share_one_sqlite_snapshot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                first_generation = catalog.reconcile()
                self.write_cell(root, 2)
                reconciled = False
                read_rows = catalog_summaries.summary_rows

                def reconcile_before_rows(
                    connection, where, parameters, metric_scope="family"
                ):
                    nonlocal reconciled
                    if not reconciled:
                        reconciled = True
                        self.assertEqual(catalog.reconcile(), first_generation + 1)
                    return read_rows(connection, where, parameters)

                with patch(
                    "psycheval.state.catalog_summaries.summary_rows",
                    side_effect=reconcile_before_rows,
                ):
                    payload = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=[]
                    )

                self.assertEqual(payload["generation"], first_generation)
                self.assertEqual(payload["summary"]["matched_count"], 1)
                self.assertEqual(catalog.generation, first_generation + 1)
            finally:
                store.close()

    def test_query_summary_rejects_group_cardinality_above_the_renderable_limit(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                rows = (
                    {
                        "job_name": f"job-{index}",
                        "duration_ms": index,
                    }
                    for index in range(SUMMARY_GROUP_LIMIT + 1)
                )
                with (
                    patch(
                        "psycheval.state.catalog_summaries.summary_rows",
                        return_value=rows,
                    ),
                    self.assertRaisesRegex(
                        CatalogSummaryCapacityError,
                        rf"at most {SUMMARY_GROUP_LIMIT} groups",
                    ),
                ):
                    catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=["job"]
                    )

                rows = (
                    {"job_name": f"job-{index}", "duration_ms": index}
                    for index in range(SUMMARY_GROUP_LIMIT + 1)
                )
                with patch(
                    "psycheval.state.catalog_summaries.summary_rows",
                    return_value=rows,
                ):
                    overall = catalog.summarize_query(
                        CatalogQuery(), name="Leaderboard Summary", group_by=[]
                    )
                self.assertEqual(
                    overall["summary"]["matched_count"], SUMMARY_GROUP_LIMIT + 1
                )
                self.assertEqual(len(overall["summary"]["groups"]), 1)
            finally:
                store.close()

    def test_facets_follow_matching_query_rows_across_readable_sources(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            definitions = [
                (0, "alpha", "shared", "passed", "needle active", True),
                (1, "beta", "secondary", "failed", "other active", True),
                (2, "archived", "archive-category", "passed", "other archived", False),
                (3, "ghost", "ghost-category", "passed", "unreadable", True),
            ]
            for index, tag, category, status, text, active in definitions:
                cell = self.write_cell(root, index, status=status, text=text)
                state_path = cell / ".peval" / "state.json"
                state_path.parent.mkdir(parents=True, exist_ok=True)
                state_path.write_text(
                    json.dumps(
                        {
                            "active": active,
                            "source_category": category,
                            "source_tags": [tag],
                        }
                    ),
                    encoding="utf-8",
                )
                if tag == "ghost":
                    (cell / "agent" / "trajectory.json").write_text(
                        "{", encoding="utf-8"
                    )

            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                unfiltered_active = catalog.query(CatalogQuery())
                self.assertEqual(unfiltered_active.total, 2)
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in unfiltered_active.facets["categories"]
                    },
                    {"secondary": 1, "shared": 1},
                )
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in unfiltered_active.facets["tags"]
                    },
                    {"alpha": 1, "beta": 1},
                )
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in unfiltered_active.facets["results"]
                    },
                    {"failed": 1, "passed": 1},
                )

                active = catalog.query(
                    CatalogQuery(
                        search="needle",
                        categories=("shared",),
                        tags=("alpha",),
                        results=("passed",),
                    )
                )
                self.assertEqual(active.total, 1)
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in active.facets["categories"]
                    },
                    {"shared": 1},
                )
                self.assertEqual(
                    {item["value"]: item["count"] for item in active.facets["tags"]},
                    {"alpha": 1},
                )
                self.assertEqual(
                    {item["value"]: item["count"] for item in active.facets["results"]},
                    {"passed": 1},
                )

                cross_filtered = catalog.query(CatalogQuery(results=("passed",)))
                self.assertEqual(cross_filtered.total, 1)
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in cross_filtered.facets["categories"]
                    },
                    {"shared": 1},
                )
                self.assertEqual(
                    {
                        item["value"]: item["count"]
                        for item in cross_filtered.facets["tags"]
                    },
                    {"alpha": 1},
                )

                archived = catalog.query(
                    CatalogQuery(
                        state="archived",
                        categories=("archive-category",),
                        tags=("archived",),
                    )
                )
                self.assertEqual(archived.total, 1)
                self.assertEqual(
                    [item["value"] for item in archived.facets["tags"]],
                    ["archived"],
                )
                self.assertEqual(
                    [item["value"] for item in archived.facets["categories"]],
                    ["archive-category"],
                )

                all_unfiltered = catalog.query(CatalogQuery(state="all"))
                self.assertEqual(all_unfiltered.total, 3)
                self.assertEqual(
                    {item["value"] for item in all_unfiltered.facets["tags"]},
                    {"alpha", "beta", "archived"},
                )
                self.assertNotIn(
                    "ghost",
                    {item["value"] for item in all_unfiltered.facets["tags"]},
                )
                self.assertEqual(
                    {item["value"] for item in all_unfiltered.facets["categories"]},
                    {"shared", "secondary", "archive-category"},
                )

                all_states = catalog.query(
                    CatalogQuery(
                        state="all",
                        search="needle",
                        categories=("shared", "secondary"),
                        tags=("alpha",),
                    )
                )
                self.assertEqual(all_states.total, 1)
                self.assertEqual(
                    {item["value"] for item in all_states.facets["tags"]},
                    {"alpha"},
                )
                self.assertEqual(
                    {item["value"] for item in all_states.facets["categories"]},
                    {"shared"},
                )
                self.assertEqual(
                    catalog.query(
                        CatalogQuery(categories=("shared", "secondary"))
                    ).total,
                    2,
                )
                self.assertEqual(catalog.query(CatalogQuery(search="shared")).total, 1)
            finally:
                store.close()

    def test_saved_view_summaries_cover_entire_matching_query(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index in range(125):
                cell = self.write_cell(root, index)
                trajectory_path = cell / "agent" / "trajectory.json"
                trajectory = json.loads(trajectory_path.read_text(encoding="utf-8"))
                trajectory["agent"]["model_name"] = (
                    "model-a" if index % 4 else "model-b"
                )
                trajectory["steps"][1]["extra"] = {"duration_ms": index}
                trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
                if index % 2 == 0 or index == 1:
                    state_path = cell / ".peval" / "state.json"
                    state_path.parent.mkdir(parents=True, exist_ok=True)
                    state_path.write_text(
                        json.dumps(
                            {
                                "source_category": (
                                    "even-category" if index % 2 == 0 else "-"
                                ),
                                "source_tags": ["even"] if index % 2 == 0 else [],
                            }
                        ),
                        encoding="utf-8",
                    )

            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                self.assertEqual(len(catalog.query(CatalogQuery()).items), 100)
                with patch(
                    "psycheval.state.catalog.json.loads", wraps=json.loads
                ) as loads:
                    payload = catalog.summarize_saved_views(
                        [
                            ("all", CatalogQuery(), []),
                            ("even", CatalogQuery(tags=("even",)), ["model"]),
                            ("category", CatalogQuery(), ["category"]),
                        ]
                    )
                # Contract 1 reads only compact provenance once per matched source;
                # it must not decode full row_json on each metric join row.
                self.assertEqual(loads.call_count, 125 + 63 + 125)
                for call in loads.call_args_list:
                    self.assertNotIn(
                        "trial_key", json.JSONDecoder().decode(call.args[0])
                    )
                all_view, even_view, category_view = payload["views"]
                self.assertEqual(all_view["matched_count"], 125)
                self.assertEqual(all_view["groups"][0]["count"], 125)
                duration = next(
                    item
                    for item in all_view["groups"][0]["metrics"]
                    if item["key"] == "duration_ms"
                )
                self.assertEqual(duration["count"], 125)
                self.assertEqual(duration["mean"], 62)
                self.assertEqual(duration["distribution"]["p50"], 62)
                self.assertEqual(even_view["matched_count"], 63)
                self.assertEqual(
                    [(group["label"], group["count"]) for group in even_view["groups"]],
                    [("model-a", 31), ("model-b", 32)],
                )
                self.assertEqual(
                    [
                        (group["key"], group["label"], group["count"])
                        for group in category_view["groups"]
                    ],
                    [
                        (None, "-", 61),
                        ("-", '"-"', 1),
                        ("even-category", "even-category", 63),
                    ],
                )
            finally:
                store.close()

    def test_saved_view_queries_or_full_predicates_then_apply_and_refinement(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            definitions = [
                (0, "red", "passed", "needle zero", True),
                (1, "red", "failed", "other one", True),
                (2, "blue", "passed", "needle two", False),
                (3, "green", "passed", "needle three", True),
            ]
            for index, tag, status, text, active in definitions:
                cell = self.write_cell(root, index, status=status, text=text)
                state_path = cell / ".peval" / "state.json"
                state_path.parent.mkdir(parents=True, exist_ok=True)
                state_path.write_text(
                    json.dumps({"active": active, "source_tags": [tag]}),
                    encoding="utf-8",
                )

            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                view_queries = [
                    CatalogQuery(state="active", tags=("red",)),
                    CatalogQuery(state="all", search="needle"),
                ]
                union = catalog.query(
                    CatalogQuery(state="all", sort="last_turn_end", direction="asc"),
                    any_queries=view_queries,
                )
                self.assertEqual(union.total, 4)
                self.assertEqual(len({item.source_key for item in union.items}), 4)
                self.assertEqual(
                    {item["value"]: item["count"] for item in union.facets["tags"]},
                    {"red": 2, "blue": 1, "green": 1},
                )

                refined = catalog.query(
                    CatalogQuery(
                        state="all",
                        sort="last_turn_end",
                        direction="asc",
                        results=("passed",),
                    ),
                    any_queries=view_queries,
                )
                self.assertEqual(refined.total, 3)
                self.assertEqual(
                    [item.payload["session_id"] for item in refined.items],
                    ["session-0000", "session-0002", "session-0003"],
                )

                exported = build_serve_export(
                    catalog,
                    store,
                    catalog.config,
                    kind="xlsx",
                    query=CatalogQuery(state="all", results=("passed",)),
                    view_queries=view_queries,
                )
                with zipfile.ZipFile(io.BytesIO(exported.content)) as archive:
                    worksheet = archive.read("xl/worksheets/sheet1.xml").decode("utf-8")
                self.assertEqual(worksheet.count("<row "), 4)
                self.assertLess(worksheet.index("Category"), worksheet.index("Tags"))
                self.assertIn("#Analysis", worksheet)
                self.assertIn("Decode Samples", worksheet)
                self.assertIn("Cache Samples", worksheet)
            finally:
                store.close()

    def test_corrupt_and_version_mismatched_cache_rebuild(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            (cell / "notes.md").write_text("Existing note", encoding="utf-8")
            store, catalog = self.catalog(root)
            catalog.reconcile()
            cache_path = catalog.path
            with catalog._connect(readonly=True) as connection:
                columns = {
                    str(row["name"])
                    for row in connection.execute("PRAGMA table_info(cells)")
                }
                indexes = {
                    str(row["name"])
                    for row in connection.execute("PRAGMA index_list(cells)")
                }
                self.assertEqual(
                    catalog._meta_int(connection, "schema_version", -1),
                    CATALOG_SCHEMA_VERSION,
                )
            self.assertIn("category", columns)
            self.assertIn("cells_category", indexes)
            self.assertTrue(
                {
                    "ttft_ms_sum",
                    "ttft_sample_count",
                    "decode_duration_ms",
                    "decode_token_count",
                    "decode_sample_count",
                    "cache_prompt_tokens",
                    "cache_read_tokens",
                    "cache_sample_count",
                }.isdisjoint(columns),
                columns,
            )
            cache_path.write_bytes(b"not sqlite")
            rebuilt = WorkspaceCatalog(catalog.store, catalog.config)
            self.assertFalse(rebuilt.has_generation)
            rebuilt.reconcile()
            self.assertEqual(rebuilt.query(CatalogQuery()).total, 1)
            with rebuilt._connect() as connection:
                rebuilt._set_meta(
                    connection, "schema_version", str(CATALOG_SCHEMA_VERSION - 1)
                )
                connection.commit()
            version_rebuilt = WorkspaceCatalog(catalog.store, catalog.config)
            self.assertFalse(version_rebuilt.has_generation)
            version_rebuilt.reconcile()
            self.assertEqual(version_rebuilt.query(CatalogQuery()).total, 1)
            self.assertEqual(
                version_rebuilt.query(CatalogQuery())
                .items[0]
                .payload["notes_markdown"],
                "Existing note",
            )
            store.close()

    def test_projection_refresh_reprojects_tool_timing_without_source_changes(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cell = self.write_cell(root, 1)
            trajectory = valid_trajectory()
            trajectory["steps"][0].update(
                source="agent",
                timestamp="2026-01-01T00:00:00Z",
                extra={"duration_ms": 1000},
                tool_calls=[
                    {
                        "tool_call_id": "call-1",
                        "function_name": "read_file",
                        "arguments": {},
                        "extra": {"execution_duration_ms": 420},
                    }
                ],
                observation={
                    "results": [{"source_call_id": "call-1", "content": "ok"}]
                },
            )
            trajectory_path = cell / "agent/trajectory.json"
            trajectory_path.write_text(json.dumps(trajectory), encoding="utf-8")
            before = {
                path: path.read_bytes() for path in cell.rglob("*") if path.is_file()
            }
            store, catalog = self.catalog(root)
            self.addCleanup(store.close)
            catalog.reconcile()
            with catalog._connect() as connection:
                row = connection.execute(
                    "SELECT row_json, fingerprint FROM cells"
                ).fetchone()
                old_row = json.loads(row["row_json"])
                old_row["duration_ms"] = 1000
                connection.execute(
                    "UPDATE cells SET duration_ms = ?, row_json = ?",
                    (1000, json.dumps(old_row)),
                )
                catalog._set_meta(
                    connection,
                    "projection_version",
                    str(CATALOG_PROJECTION_VERSION - 1),
                )
                connection.commit()
            generation = catalog.generation
            with patch.object(
                WorkspaceCatalog,
                "_delete_database_files",
                side_effect=AssertionError("projection refresh must not wipe storage"),
            ):
                rebuilt = WorkspaceCatalog(store, catalog.config)
            self.assertFalse(rebuilt.has_generation)
            with rebuilt._connect(readonly=True) as connection:
                self.assertEqual(
                    connection.execute("SELECT count(*) FROM cells").fetchone()[0], 1
                )
            rebuilt.reconcile()
            self.assertEqual(rebuilt.generation, generation + 1)
            fresh = rebuilt.query(CatalogQuery()).items[0].to_dict()
            self.assertEqual(fresh["duration_ms"], 1420)
            self.assertEqual(
                rebuilt.load_detail(fresh["source_key"]).report["trajectory_meta"][0][
                    "duration_ms"
                ],
                1420,
            )
            with rebuilt._connect(readonly=True) as connection:
                self.assertEqual(
                    connection.execute("SELECT fingerprint FROM cells").fetchone()[0],
                    row["fingerprint"],
                )
            self.assertEqual({path: path.read_bytes() for path in before}, before)

    def test_next_generation_is_not_visible_until_commit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            catalog.reconcile()
            self.write_cell(root, 2)
            entered = threading.Event()
            release = threading.Event()
            original_parse = catalog._row_for_document

            def blocked_parse(document, *, columns):
                if document.source_ref.endswith("/trial-0002"):
                    entered.set()
                    release.wait(timeout=5)
                return original_parse(document, columns=columns)

            with patch.object(catalog, "_row_for_document", side_effect=blocked_parse):
                thread = threading.Thread(target=catalog.reconcile)
                thread.start()
                self.assertTrue(entered.wait(timeout=5))
                stale = catalog.query(CatalogQuery())
                self.assertEqual(stale.generation, 1)
                self.assertEqual(stale.total, 1)
                self.assertTrue(stale.checking)
                release.set()
                thread.join(timeout=5)
            fresh = catalog.query(CatalogQuery())
            self.assertEqual(fresh.generation, 2)
            self.assertEqual(fresh.total, 2)
            store.close()

    def test_json_export_limits_are_checked_before_report_build(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index in range(101):
                self.write_cell(root, index)
            store, catalog = self.catalog(root)
            catalog.reconcile()
            first_page = catalog.query(CatalogQuery(page=1))
            second_page = catalog.query(CatalogQuery(page=2))
            hundred_keys = [item.source_key for item in first_page.items]
            export = build_serve_export(
                catalog,
                store,
                catalog.config,
                kind="json",
                source_keys=hundred_keys,
            )
            from psycheval.report.builder import VIEW_SCHEMA_VERSION

            self.assertEqual(
                export.filename, f"peval-report-v{VIEW_SCHEMA_VERSION}.json"
            )
            self.assertEqual(
                json.loads(export.content)["schema_version"], VIEW_SCHEMA_VERSION
            )
            self.assertEqual(
                len(
                    json.loads(export.content)["trajectory_meta"][0][
                        "metric_provenance"
                    ]
                ),
                20,
            )
            self.assertEqual(
                len(json.loads(export.content)["trajectory"]),
                100,
            )
            with patch.object(store, "report_for_rows") as report_builder:
                with self.assertRaisesRegex(ValueError, "limited to 100"):
                    build_serve_export(
                        catalog,
                        store,
                        catalog.config,
                        kind="json",
                        source_keys=[*hundred_keys, second_page.items[0].source_key],
                    )
                report_builder.assert_not_called()

            source_key = first_page.items[0].source_key
            with catalog._connect() as connection:
                record = connection.execute(
                    "SELECT row_json FROM cells WHERE source_key = ?", (source_key,)
                ).fetchone()
                row = json.loads(record[0])
                row["input_bytes"] = MAX_REPORT_EXPORT_INPUT_BYTES
                connection.execute(
                    "UPDATE cells SET row_json = ? WHERE source_key = ?",
                    (json.dumps(row), source_key),
                )
                connection.commit()
            exact = build_serve_export(
                catalog,
                store,
                catalog.config,
                kind="json",
                source_keys=[source_key],
            )
            self.assertEqual(len(json.loads(exact.content)["trajectory"]), 1)
            row["input_bytes"] = MAX_REPORT_EXPORT_INPUT_BYTES + 1
            with catalog._connect() as connection:
                connection.execute(
                    "UPDATE cells SET row_json = ? WHERE source_key = ?",
                    (json.dumps(row), source_key),
                )
                connection.commit()
            with patch.object(store, "report_for_rows") as report_builder:
                with self.assertRaisesRegex(ValueError, "exceeds 50 MiB"):
                    build_serve_export(
                        catalog,
                        store,
                        catalog.config,
                        kind="json",
                        source_keys=[source_key],
                    )
                report_builder.assert_not_called()
            store.close()

    def test_prepare_database_is_readonly_when_healthy_and_never_deletes_on_lock(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                self.assertEqual(catalog.query(CatalogQuery()).total, 1)

                connect_modes: list[bool] = []
                original_connect = WorkspaceCatalog._connect

                def record_connect(inst, *, readonly: bool = False):
                    connect_modes.append(readonly)
                    return original_connect(inst, readonly=readonly)

                with patch.object(WorkspaceCatalog, "_connect", record_connect):
                    reopened = WorkspaceCatalog(store, catalog.config)
                self.assertEqual(connect_modes, [True])
                self.assertEqual(reopened.query(CatalogQuery()).total, 1)

                with (
                    patch.object(
                        WorkspaceCatalog,
                        "_connect",
                        side_effect=sqlite3.OperationalError("database is locked"),
                    ),
                    patch.object(
                        WorkspaceCatalog, "_delete_database_files"
                    ) as delete_files,
                ):
                    with self.assertRaises(CatalogBusyError):
                        WorkspaceCatalog(store, catalog.config)
                    delete_files.assert_not_called()
                self.assertEqual(catalog.query(CatalogQuery()).total, 1)
            finally:
                catalog.close()
                store.close()

    def test_concurrent_reconcile_external_init_and_row_for_key_never_lock(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for idx in range(12):
                self.write_cell(root, idx, text=f"concurrent-trial-{idx}")
            store, catalog = self.catalog(root)
            catalog.open_keeper()
            try:
                catalog.reconcile()
                items = catalog.query(CatalogQuery()).items
                source_keys = [item.source_key for item in items]
                source_refs = [str(item.payload["source_ref"]) for item in items]
                stop = threading.Event()
                errors: list[BaseException] = []

                def reader(worker_id: int) -> None:
                    try:
                        step = 0
                        while not stop.is_set():
                            key = source_keys[(worker_id + step) % len(source_keys)]
                            row = catalog.row_for_key(key)
                            self.assertEqual(row["source_key"], key)
                            if step % 3 == 0:
                                self.assertEqual(
                                    catalog.query(CatalogQuery()).total,
                                    len(source_keys),
                                )
                            if step % 5 == 0:
                                ext = WorkspaceCatalog(store, catalog.config)
                                self.assertEqual(
                                    ext.row_for_key(key)["source_key"], key
                                )
                            step += 1
                    except BaseException as exc:  # noqa: BLE001
                        errors.append(exc)
                        stop.set()

                threads = [
                    threading.Thread(target=reader, args=(i,), daemon=True)
                    for i in range(4)
                ]
                for thread in threads:
                    thread.start()
                try:
                    for round_idx in range(8):
                        if stop.is_set():
                            break
                        if round_idx % 2 == 0:
                            catalog.reconcile()
                        else:
                            ref = source_refs[round_idx % len(source_refs)]
                            catalog.mutate_sources([ref], lambda: None)
                finally:
                    stop.set()
                    for thread in threads:
                        thread.join(timeout=5)
                self.assertEqual(errors, [])
            finally:
                catalog.close()
                store.close()

    def test_concurrent_catalog_initializers_serialize_rebuild_without_clobbering_valid_db(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.write_cell(root, 1)
            store, catalog = self.catalog(root)
            try:
                catalog.reconcile()
                with catalog._connect() as connection:
                    connection.execute(
                        "UPDATE catalog_meta SET value = '0' WHERE key = 'schema_version'"
                    )
                    connection.commit()
                catalog.close()

                barrier = threading.Barrier(2)
                delete_count = 0
                original_delete = WorkspaceCatalog._delete_database_files
                original_inspect = WorkspaceCatalog._inspect_database_state
                entered = threading.Event()

                def counting_delete(inst: WorkspaceCatalog) -> None:
                    nonlocal delete_count
                    delete_count += 1
                    original_delete(inst)

                def synchronized_inspect(inst: WorkspaceCatalog) -> tuple[bool, bool]:
                    result = original_inspect(inst)
                    if not entered.is_set() and result == (False, True):
                        try:
                            barrier.wait(timeout=5)
                        except threading.BrokenBarrierError:
                            pass
                        entered.set()
                    return result

                errors: list[BaseException] = []
                instances: list[WorkspaceCatalog] = []

                def init_worker() -> None:
                    try:
                        instances.append(WorkspaceCatalog(store, catalog.config))
                    except BaseException as exc:  # noqa: BLE001
                        errors.append(exc)

                with (
                    patch.object(
                        WorkspaceCatalog, "_delete_database_files", counting_delete
                    ),
                    patch.object(
                        WorkspaceCatalog,
                        "_inspect_database_state",
                        synchronized_inspect,
                    ),
                ):
                    threads = [threading.Thread(target=init_worker) for _ in range(2)]
                    for thread in threads:
                        thread.start()
                    for thread in threads:
                        thread.join(timeout=10)

                self.assertEqual(errors, [])
                self.assertEqual(len(instances), 2)
                self.assertEqual(delete_count, 1)
                for inst in instances:
                    inst.close()
            finally:
                store.close()

    def test_scoped_reprojection_reuses_unchanged_trial_fingerprints_and_skips_metric_rewrite_on_overlay(
        self,
    ) -> None:
        from psycheval.config import HarborDataset, HarborMount
        from psycheval.state import WorkspaceSources
        from psycheval.state.catalog import ReconcileScope
        from tests.harbor.test_task_scoring import task as write_harbor_task
        from tests.peval.test_harbor_evidence import write_evidence_trial

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ds_dir = root / "datasets/ds"
            write_harbor_task(ds_dir / "t1")
            jobs_dir = root / "jobs"
            trials: list[Path] = []
            for idx in range(3):
                trial_dir = jobs_dir / "job-1" / f"trial-{idx}"
                write_evidence_trial(
                    trial_dir,
                    config_task={"path": str(ds_dir / "t1")},
                    result={
                        "task_name": "local/t1",
                        "verifier_result": {"rewards": {"reward": 1.0}},
                    },
                )
                trials.append(trial_dir)

            store = open_workspace_state(str(root / "workspace"))
            config = ToolConfig(
                workspace_root=str(root / "workspace"),
                harbor_datasets=(HarborDataset(id="ds", path=str(ds_dir)),),
                harbor_mounts=(
                    HarborMount(id="jobs", path=str(jobs_dir), dataset_ids=("ds",)),
                ),
            )
            catalog = WorkspaceCatalog(store, config)
            try:
                catalog.reconcile()
                items = catalog.query(CatalogQuery()).items
                self.assertEqual(len(items), 3)

                # Touch only trial-0's result.json; trial-1 and trial-2 keep identical fingerprints.
                result_path = trials[0] / "result.json"
                before_stat = result_path.stat()
                payload = json.loads(result_path.read_text(encoding="utf-8"))
                payload["verifier_result"]["rewards"]["reward"] = 0.125
                result_path.write_text(json.dumps(payload), encoding="utf-8")
                os.utime(
                    result_path,
                    ns=(
                        before_stat.st_atime_ns,
                        before_stat.st_mtime_ns + 1_000_000_000,
                    ),
                )

                loaded_refs: list[str] = []
                original_load = WorkspaceSources.load

                def spy_load(inst, candidate):
                    loaded_refs.append(candidate.source_ref)
                    return original_load(inst, candidate)

                progress_updates: list[tuple[str, int, int | None]] = []
                original_scan_update = catalog._scan_update

                def spy_scan_update(
                    phase: str, completed: int, total: int | None
                ) -> None:
                    progress_updates.append((phase, completed, total))
                    original_scan_update(phase, completed, total)

                with (
                    patch.object(WorkspaceSources, "load", spy_load),
                    patch.object(catalog, "_scan_update", spy_scan_update),
                ):
                    op = catalog.start_operation(
                        "harbor-config",
                        (),
                        lambda _: None,
                        reconcile_scope=ReconcileScope.datasets(["ds"]),
                    )
                    finished_op = wait_catalog_operation(catalog, op.operation_id)
                    self.assertEqual(finished_op.state, "completed")

                self.assertEqual(loaded_refs, ["harbor/jobs/job-1/trial-0"])
                self.assertIn(("checking", 3, 3), progress_updates)

                # Overlay-only mutation does not rewrite metric_registry when numeric metrics are unchanged.
                target_ref = "harbor/jobs/job-1/trial-1"
                trial1_row = next(
                    item.payload
                    for item in catalog.query(CatalogQuery()).items
                    if item.payload["source_ref"] == target_ref
                )
                with patch.object(
                    WorkspaceCatalog,
                    "_refresh_metric_registry",
                    wraps=WorkspaceCatalog._refresh_metric_registry,
                ) as metric_spy:
                    catalog.mutate_sources(
                        [target_ref],
                        lambda: store.set_source_alias_row(trial1_row, "Overlay-Only"),
                    )
                metric_spy.assert_not_called()
            finally:
                catalog.close()
                store.close()


if __name__ == "__main__":
    unittest.main()
