import json
import sqlite3
from unittest.mock import patch

import pytest

from psycheval.config import HarborDataset, HarborMount, ToolConfig
from psycheval.serve.collections import WorkspaceCollections
from psycheval.serve.runtime import ServeRuntime
from psycheval.state import CatalogQuery, open_workspace_state
from psycheval.state.catalog_queries import parse_numeric_filters
from psycheval.state.collections import NOTE_LIMIT, CollectionConflict, CollectionStore
from psycheval.state.job_visibility import evaluate_job_rule
from tests.peval.serve_state_support import peval_workspace
from tests.peval.test_harbor_trials import completed_result, write_trial


def test_notes_preserve_markdown_and_reject_stale_edits(tmp_path):
    store = CollectionStore(tmp_path)
    source = tmp_path / "outside"
    before = store.read("dataset", source)
    note = "# 中文\n\n- first\n- second\n"
    saved = store.save_note("dataset", source, note, before["revision"])
    assert (store.root("dataset", source) / "notes.md").read_bytes() == note.encode()
    with pytest.raises(CollectionConflict):
        store.save_note("dataset", source, "stale", before["revision"])
    assert store.read("dataset", source) == saved
    with pytest.raises(ValueError, match="64 KiB"):
        store.save_note("dataset", source, "文" * NOTE_LIMIT, saved["revision"])
    store.save_note("dataset", source, "", saved["revision"])
    assert not (store.root("dataset", source) / "notes.md").exists()
    assert not source.exists()


def test_archive_and_note_share_revision_without_overwriting_each_other(tmp_path):
    store = CollectionStore(tmp_path)
    source = tmp_path / "job"
    old = store.read("job", source)
    archived = store.set_archived(source, True, 4, old["revision"])
    with pytest.raises(CollectionConflict):
        store.save_note("job", source, "stale", old["revision"])
    saved = store.save_note("job", source, "note", archived["revision"])
    assert saved["archived"] and saved["trial_count"] == 4
    assert store.set_archived(source, False, None, saved["revision"])["note"] == "note"


@pytest.fixture
def collection_runtime(tmp_path):
    workspace = peval_workspace(tmp_path)
    jobs = workspace / "external"
    trial = jobs / "ended" / "trial"
    write_trial(trial, result=completed_result())
    (trial.parent / "result.json").write_text(
        json.dumps({"finished_at": "2026-11-07T00:00:00Z"})
    )
    dataset = workspace / "dataset"
    dataset.mkdir()
    config = ToolConfig(
        workspace_root=str(workspace),
        harbor_mounts=(HarborMount(id="external", path=str(jobs)),),
        harbor_datasets=(HarborDataset(id="dataset", path=str(dataset)),),
    )
    store = open_workspace_state(str(workspace))
    runtime = ServeRuntime(store, config)
    runtime.ensure_ready()
    try:
        yield runtime, trial
    finally:
        runtime.close()
        store.close()


def test_note_fill_uses_each_collection_revision(collection_runtime):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app

    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    row = service.jobs("admin")["items"][0]
    item = {"id": row["id"], "revision": row["collection_revision"]}
    url = "/api/collections/job/notes"
    body = {"items": [item], "note": "**saved**"}
    guest = TestClient(create_app(runtime, ServeAccess("secret")))
    admin = TestClient(create_app(runtime, ServeAccess(None)))
    assert guest.patch(url, json=body).status_code == 403
    saved = admin.patch(url, json=body)
    assert saved.status_code == 200, saved.text
    assert saved.json()["saved"] == [
        service.store.read("job", trial.parent)["revision"]
    ]
    assert admin.patch(url, json=body).status_code == 409
    assert service.store.read("job", trial.parent)["note"] == "**saved**"


def test_collection_jobs_counts_and_guest_projection(collection_runtime):
    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    admin = service.jobs("admin")["items"][0]
    guest = service.jobs("guest")["items"][0]
    assert admin["trial_count"] == 1 and admin["can_archive"]
    assert admin["path"] == str(trial.parent)
    assert (
        not {"path", "mount_ids", "collection_revision", "archived", "can_archive"}
        & guest.keys()
    )
    assert service.detail(admin["id"], "guest", 0)["result_count"] == 1
    assert service.detail(admin["id"], "guest", 0)["results"][0]["score"] == 0.75


def test_mounted_job_names_and_execution_times(collection_runtime, monkeypatch):
    from psycheval.harbor.atif import iso_timestamp_ms

    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    native = trial.parent / "result.json"
    native.write_text('{"status":{"updated_at":"2026-08-08T01:00:04Z"}}')
    (trial.parent / "config.json").write_text(
        json.dumps(
            {
                "agents": [{"name": "opencode", "model_name": "other-model"}],
                "datasets": [
                    {"path": runtime.config.harbor_datasets[0].path},
                    {"name": "remote"},
                    {"path": "/unregistered"},
                    {"name": "remote"},
                ],
            }
        )
    )
    runtime.catalog.reconcile()
    job = service.jobs("guest")["items"][0]
    assert job["datasets"] == ["dataset", "remote"]
    with monkeypatch.context() as patch:
        patch.setattr(
            "psycheval.serve.collections._native_job_record",
            lambda *_: pytest.fail("unchanged mounted Job reread"),
        )
        assert service.jobs("guest")["items"][0] == job
    assert job["agents"] == ["opencode"]
    assert job["models"] == ["other-model", "test-model"]
    assert job["created_at_ms"] == iso_timestamp_ms("2026-08-08T01:00:00Z")
    assert job["updated_at_ms"] == iso_timestamp_ms("2026-08-08T01:00:04Z")
    native.write_text('{"started_at":"2026-08-07T22:00:00Z","updated_at":"invalid"}')
    job = service.jobs("admin")["items"][0]
    assert job["created_at_ms"] == iso_timestamp_ms("2026-08-07T22:00:00Z")
    assert job["updated_at_ms"] == iso_timestamp_ms("2026-08-08T01:00:02Z")
    service.store.save_note("job", trial.parent, "new note", job["collection_revision"])
    assert service.jobs("guest")["items"][0]["updated_at_ms"] == job["updated_at_ms"]
    native.unlink()
    (trial / "result.json").unlink()
    runtime.catalog.reconcile()
    job = service.jobs("guest")["items"][0]
    assert job["created_at_ms"] == iso_timestamp_ms("2026-08-08T01:00:00Z")
    assert job["updated_at_ms"] == iso_timestamp_ms("2026-08-08T01:00:01Z")


def test_pending_harbor_job_summary_uses_submission_not_directory_or_clock(
    collection_runtime,
):
    runtime, _trial = collection_runtime
    run = {
        "id": "pending",
        "harness": "harbor",
        "state": "preparing",
        "submitted_at": "1970-01-01T00:00:01+00:00",
        "heartbeat": 2.125,
        "request": {
            "tasks": ["d1/task", "d2/task", "d1/another"],
            "variants": [
                {"agent": "agent", "model": "b"},
                {"agent": "agent", "model": "a"},
            ],
        },
    }
    rows = WorkspaceCollections(runtime).jobs("guest", runs=[run])["items"]
    job = next(row for row in rows if row["run_id"] == "pending")
    assert job["datasets"] == ["d1", "d2"]
    assert job["agents"] == ["agent"]
    assert job["models"] == ["b", "a"]
    assert job["created_at_ms"] == 1000
    assert job["updated_at_ms"] == 2125


def test_archive_skips_trial_reads_and_retained_overlays_then_restores(
    collection_runtime,
):
    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    item = service.jobs("admin")["items"][0]
    overlay = runtime.catalog.sources.overlay_dir("harbor/external/ended/trial")
    overlay.mkdir(parents=True, exist_ok=True)
    (overlay / "notes.md").write_text("retained note")
    state = service.store.set_archived(
        trial.parent, True, 1, item["collection_revision"]
    )
    from psycheval.state.workspace_sources import _child_dirs

    def no_trials(path):
        assert path != trial.parent, "archived Job was scanned"
        return _child_dirs(path)

    with patch("psycheval.state.workspace_sources._child_dirs", side_effect=no_trials):
        runtime.catalog.reconcile()
    assert runtime.catalog.query(CatalogQuery(state="all")).total == 0
    assert (
        runtime.catalog.summarize_query(CatalogQuery(), name="All", group_by=[])[
            "summary"
        ]["matched_count"]
        == 0
    )
    assert service.jobs("guest", "all")["items"] == []
    archived = service.jobs("admin", "archived")["items"][0]
    assert archived["trial_count"] == 1 and archived["count_retained"]
    service.store.set_archived(trial.parent, False, None, state["revision"])
    runtime.catalog.reconcile()
    assert runtime.catalog.query(CatalogQuery()).total == 1
    assert (overlay / "notes.md").read_text() == "retained note"


def test_task_columns_publish_empty_definitions_and_reject_stale_edits(
    collection_runtime,
    monkeypatch,
):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app

    runtime, _ = collection_runtime
    admin = TestClient(create_app(runtime, ServeAccess(None)))
    guest = TestClient(create_app(runtime, ServeAccess("secret")))
    url = "/api/harbor/task-columns"
    datasets = "/api/collections/datasets"
    before = guest.get(datasets + "/status").json()
    col = {
        "key": "qa",
        "type": "enum",
        "options": ["OK", "NOK"],
        "granularity": "task",
        "annotator_editable": False,
    }
    item_col = {**col, "granularity": "item"}
    create = {"previous": None, "column": col}
    assert guest.patch(url, json=create).status_code == 403
    assert admin.patch(url, json=create).status_code == 200
    assert admin.patch(url, json={**create, "column": item_col}).status_code == 200
    view = guest.get(datasets).json()
    assert view["task_columns"] == [col, item_col]
    status = guest.get(datasets + "/status").json()
    with monkeypatch.context() as patch:
        patch.setattr(
            "psycheval.state.task_columns.read_bytes",
            lambda *_: pytest.fail("unchanged Task columns reread"),
        )
        assert (
            guest.get(datasets + "/status").json()["task_columns_revision"]
            == status["task_columns_revision"]
        )
    assert (
        before["task_columns_revision"]
        != status["task_columns_revision"]
        == view["task_columns_revision"]
    )
    changed = {**col, "options": ["YES", "NO"], "annotator_editable": True}
    assert (
        admin.patch(url, json={"previous": col, "column": changed}).status_code == 200
    )
    assert guest.get(datasets).json()["task_columns"][0]["annotator_editable"] is True
    assert admin.patch(url, json={"previous": col, "column": None}).status_code == 409
    assert admin.patch(url, json={"previous": changed, "column": None}).json()[
        "task_columns"
    ] == [item_col]
    # Legacy task-columns.json entries without annotator_editable normalize to False and stay editable without spurious 409.
    legacy_path = (
        runtime.store.paths.root / ".peval" / "collections" / "task-columns.json"
    )
    legacy_path.write_text(
        json.dumps(
            [{"key": "legacy", "granularity": "task", "type": "text", "options": []}]
        )
        + "\n",
        encoding="utf-8",
    )
    legacy_before = {
        "key": "legacy",
        "granularity": "task",
        "type": "text",
        "options": [],
        "annotator_editable": False,
    }
    legacy_after = {**legacy_before, "annotator_editable": True}
    assert guest.get(datasets).json()["task_columns"] == [legacy_before]
    assert (
        admin.patch(
            url, json={"previous": legacy_before, "column": legacy_after}
        ).status_code
        == 200
    )
    assert guest.get(datasets).json()["task_columns"] == [legacy_after]
    assert (
        admin.patch(
            url, json={"previous": None, "column": {**col, "key": "category"}}
        ).status_code
        == 422
    )


def test_shared_rule_preview_permissions_and_leaderboard_scope(
    collection_runtime, monkeypatch
):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app

    runtime, trial = collection_runtime
    write_trial(trial.parent / "zero", result=completed_result(reward=0))
    write_trial(
        trial.parent.parent / "other" / "zero", result=completed_result(reward=0)
    )
    runtime.catalog.reconcile()
    admin = TestClient(create_app(runtime, ServeAccess(None)))
    guest = TestClient(create_app(runtime, ServeAccess("secret")))
    service = WorkspaceCollections(runtime)
    job = next(j for j in service.jobs("guest")["items"] if j["name"] == "ended")
    url = f"/api/collections/jobs/{job['id']}/leaderboard-rule"
    all_keys = [
        item.payload["source_key"]
        for item in runtime.catalog.query(CatalogQuery()).items
    ]
    initial = guest.get(url).json()
    assert initial["visible"] == initial["total"] == 2
    rule = {
        "mode": "include",
        "conditions": {
            "score": {"op": "eq", "value": 0},
            "model": initial["options"]["model"],
        },
    }

    def unexpected_read(*_args, **_kwargs):
        pytest.fail("Repeated workspace discovery during a targeted read")

    with monkeypatch.context() as patch:
        patch.setattr(runtime.jobs, "list", unexpected_read)
        patch.setattr("psycheval.serve.collections._mounted_summary", unexpected_read)
        preview = guest.post(url + "/preview", json={"rule": rule}).json()
    assert preview == {"visible": 1, "total": 2}
    body = {"rule": rule, "revision": initial["revision"]}
    assert guest.put(url, json=body).status_code == 403
    saved = admin.put(url, json=body)
    assert saved.status_code == 200, saved.text
    assert admin.put(url, json=body).status_code == 409

    def unavailable_index(*args):
        raise OSError("Index unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(runtime.catalog, "_project_job_visibility", unavailable_index)
        result = admin.put(
            url, json={"revision": saved.json()["revision"], "rule": None}
        )
        assert result.status_code == 422
    assert guest.get(url).json()["rule"] == rule
    assert service.detail(job["id"], "guest", 0)["result_count"] == 2
    with monkeypatch.context() as patch:
        patch.setattr("psycheval.state.catalog.evaluate_job_rule", unexpected_read)
        from psycheval.state.comments import ResultAnnotations

        refs = runtime.catalog.review_source_refs(all_keys)

        def annotate():
            for ref in refs.values():
                ResultAnnotations(runtime.store.paths.root, ref).cell(
                    "trial", "confidence", 1, None
                )

        runtime.catalog.mutate_sources(list(refs.values()), annotate)
    with monkeypatch.context() as patch:
        patch.setattr(runtime.catalog.job_visibility, "scopes", unexpected_read)
        patch.setattr("psycheval.state.catalog.evaluate_job_rule", unexpected_read)
        page = runtime.catalog.query(CatalogQuery())
    assert page.total == 2 and all(item.payload["score"] == 0 for item in page.items)
    visible_keys = [item.payload["source_key"] for item in page.items]
    (missing_key,) = set(all_keys) - set(visible_keys)
    export = admin.post("/api/exports", json={"kind": "json", "source_keys": all_keys})
    assert export.status_code == 400 and missing_key in export.text
    with runtime.catalog.workspace_write_guard():
        export = admin.post(
            "/api/exports", json={"kind": "json", "source_keys": visible_keys}
        )
        assert export.status_code == 200, export.text
    query = CatalogQuery(
        numeric=parse_numeric_filters(
            {"score": {"op": "between", "value": 0, "max": 0}}
        )
    )
    assert (
        runtime.catalog.summarize_query(query, name="test", group_by=[])["summary"][
            "matched_count"
        ]
        == 2
    )
    with runtime.catalog.read_snapshot_rows(query) as (_, rows):
        assert len(rows) == 2
    assert (
        admin.put(
            url, json={"rule": None, "revision": saved.json()["revision"]}
        ).status_code
        == 200
    )
    assert runtime.catalog.query(CatalogQuery()).total == 3


def test_job_rule_uses_the_resolved_dataset_across_mount_aliases():
    prefixes = ["harbor/alias/job/", "harbor/resolved/job/"]
    rule = {"mode": "exclude", "conditions": {"dataset": ["bench"]}}
    with sqlite3.connect(":memory:") as db:
        db.row_factory = sqlite3.Row
        db.execute(
            "CREATE TABLE cells (source_key, source_ref, dataset, row_json, last_status)"
        )
        db.executemany(
            "INSERT INTO cells VALUES (?,?,?, '{}', 'ready')",
            [
                ("first", prefixes[0] + "trial/step", None),
                ("second", prefixes[1] + "trial/step", "bench"),
                ("other", prefixes[0] + "other", None),
            ],
        )
        _, preview = evaluate_job_rule(db, prefixes, rule, preview=True)
        excluded, _ = evaluate_job_rule(db, prefixes, rule)
    assert preview["total"] == 2 and preview["visible"] == 1
    assert preview["options"]["dataset"] == ["bench"]
    assert set(excluded) == {"first", "second"}


def test_multistep_rule_uses_root_score_and_applies_to_future_trials(
    collection_runtime,
):
    from psycheval.serve.collections import RuleWrite

    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    job = service.jobs("admin")["items"][0]
    initial = service.leaderboard_rule(job["id"], "admin")
    rule = {"mode": "exclude", "conditions": {"score": {"op": "lt", "value": 0.5}}}
    service.leaderboard_rule(
        job["id"],
        "admin",
        RuleWrite(rule=rule, revision=initial["revision"]),
        save=True,
    )
    multi = trial.parent / "multi"
    result = completed_result(reward=0.2)
    result["step_results"] = [
        {"step_name": name, "verifier_result": {"rewards": {"reward": 1}}}
        for name in ("one", "two")
    ]
    write_trial(multi, result=result)
    (multi / "agent" / "trajectory.json").unlink()
    for name in ("one", "two"):
        write_trial(multi / "steps" / name)
    runtime.catalog.reconcile()
    preview = service.leaderboard_rule(job["id"], "guest")
    assert (preview["visible"], preview["total"]) == (1, 2)
    assert [
        item.payload["source_ref"]
        for item in runtime.catalog.query(CatalogQuery()).items
    ] == ["harbor/external/ended/trial"]
    assert service.jobs("guest")["items"][0]["trial_count"] == 2


def test_unknown_completion_is_not_archivable(collection_runtime):
    runtime, trial = collection_runtime
    (trial.parent / "result.json").unlink()
    assert not WorkspaceCollections(runtime).jobs("admin")["items"][0]["can_archive"]


@pytest.mark.parametrize(
    "content", [b"{bad", b'{"archived": true, "trial_count": 1.5}']
)
def test_corrupt_job_state_is_isolated_and_explicitly_repairable(
    collection_runtime, content
):
    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    state = service.store.root("job", trial.parent) / "state.json"
    state.parent.mkdir(parents=True)
    state.write_bytes(content)
    write_trial(trial.parent.parent / "healthy" / "trial", result=completed_result())
    runtime.catalog.reconcile()
    assert runtime.catalog.query(CatalogQuery()).total == 1
    assert [row["name"] for row in service.jobs("guest")["items"]] == ["healthy"]
    row = service.jobs("admin", "archived")["items"][0]
    assert row["state_error"] and row["trial_count"] is None
    assert state.read_bytes() == content
    service.store.set_archived(trial.parent, False, None, row["collection_revision"])
    runtime.catalog.reconcile()
    assert runtime.catalog.query(CatalogQuery()).total == 2


def test_notes_coordinate_concurrent_writers(tmp_path):
    from concurrent.futures import ThreadPoolExecutor

    store = CollectionStore(tmp_path)
    source = tmp_path / "source"
    revision = store.read("dataset", source)["revision"]

    def save(note):
        try:
            return store.save_note("dataset", source, note, revision)["note"]
        except CollectionConflict:
            return "conflict"

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(save, ["one", "two"]))
    assert results.count("conflict") == 1
    assert store.read("dataset", source)["note"] in {"one", "two"}


def test_notes_reject_linked_overlay_directory(tmp_path):
    import os

    store = CollectionStore(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    link = tmp_path / ".peval" / "collections" / "dataset"
    link.parent.mkdir(parents=True)
    if os.name == "nt":
        import _winapi

        _winapi.CreateJunction(str(outside), str(link))
    else:
        link.symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError):
        store.read("dataset", tmp_path / "source")
    assert not list(outside.iterdir())


def test_archived_plugin_job_does_not_read_retained_results(tmp_path):
    from psycheval.state.jobs import plugin_candidates

    store = CollectionStore(tmp_path)
    path = tmp_path / "jobs" / "2026-11-07__01-00-00"
    state = {"id": "a" * 32, "harness": "fixture", "job_name": path.name}
    store.set_archived(path, True, 3, store.read("job", path)["revision"])
    with (
        patch("psycheval.state.jobs.records", return_value=[(tmp_path, state)]),
        patch("psycheval.jobs.service.JobsService") as service,
    ):
        assert plugin_candidates(tmp_path) == []
        service.return_value.detail.assert_not_called()


def test_count_deduplicates_mount_aliases_and_step_projections(collection_runtime):
    runtime, trial = collection_runtime
    service = WorkspaceCollections(runtime)
    job = service._jobs()[0]
    job["job_refs"].append("harbor/alias/ended/")
    rows = [
        {"source_ref": ref}
        for ref in (
            "harbor/external/ended/trial",
            "harbor/external/ended/trial/step-1",
            "harbor/alias/ended/trial",
            "harbor/external/ended/second/step-1",
            "harbor/external/ended/second/step-2",
            "runs/jobs/fixture/run/first",
            "runs/jobs/fixture/run/second",
            "runs/jobs/fixture/other/third",
        )
    ]
    groups = service._trial_groups(rows)
    assert len(service._trials(job, groups)) == 2
    assert service._trials(job, groups)[0]["source_ref"].endswith("/trial")
    assert (
        len(
            service._trials(
                {"job_refs": [], "run_id": "run", "harness": "fixture"}, groups
            )
        )
        == 2
    )


def test_http_permissions_revisions_archive_and_restore(collection_runtime):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from tests.peval.serve_state_support import wait_catalog_operation

    runtime, trial = collection_runtime
    admin = TestClient(create_app(runtime, ServeAccess(None)))
    guest = TestClient(create_app(runtime, ServeAccess("secret")))
    job = admin.get("/api/collections/jobs").json()["items"][0]
    identity = job["id"]
    note_url = f"/api/collections/job/{identity}/note"
    body = {"note": "中文\n\nline two", "revision": job["collection_revision"]}
    assert guest.put(note_url, json=body).status_code == 403
    assert (
        guest.post("/api/collections/job-state-operations", json={}).status_code == 403
    )
    assert admin.put(note_url, json=body).status_code == 200
    assert admin.put(note_url, json=body).status_code == 409
    assert admin.put("/api/collections/job/unknown/note", json=body).status_code == 404
    latest = admin.get("/api/collections/jobs").json()["items"][0]
    assert latest["note"] == body["note"]
    before = runtime.catalog.generation

    def archive(value):
        response = admin.post(
            "/api/collections/job-state-operations",
            json={
                "archived": value,
                "items": [{"id": identity, "revision": latest["collection_revision"]}],
            },
        )
        assert response.status_code == 202, response.text
        return wait_catalog_operation(runtime.catalog, response.json()["id"])

    # A failed task is not evidence that its Job ended.
    (trial.parent / "result.json").write_text(json.dumps({"started_at": "2026-11-07"}))
    assert (
        admin.get("/api/collections/jobs").json()["items"][0]["state"] == "unfinished"
    )
    assert archive(True).failures
    assert runtime.catalog.query(CatalogQuery()).total == 1
    (trial.parent / "result.json").write_text(
        json.dumps({"finished_at": "2026-11-07T01:00:00Z"})
    )
    assert not archive(True).failures
    assert runtime.catalog.generation > before
    assert admin.get("/api/catalog").json()["total"] == 0
    from io import BytesIO
    from zipfile import ZipFile

    exported = admin.post("/api/exports", json={"kind": "xlsx", "query": {}})
    assert exported.status_code == 200
    with ZipFile(BytesIO(exported.content)) as workbook:
        assert workbook.read("xl/worksheets/sheet1.xml").count(b"<row ") == 1
    assert guest.get(f"/api/collections/jobs/{identity}").status_code == 404
    assert guest.get("/api/collections/jobs?state=all").json()["items"] == []
    latest = admin.get("/api/collections/jobs?state=archived").json()["items"][0]
    assert latest["trial_count"] == 1 and latest["count_retained"]
    assert not archive(False).failures
    assert admin.get("/api/catalog").json()["total"] == 1


def test_dataset_missing_retains_last_count_with_error_and_public_fields_are_trimmed(
    collection_runtime,
):
    runtime, _trial = collection_runtime
    service = WorkspaceCollections(runtime)
    from pathlib import Path

    from tests.harbor.test_task_scoring import task

    dataset = Path(runtime.config.harbor_datasets[0].path)
    task(dataset / "retained")
    runtime.task_inventory.reconcile()
    public = service.datasets("guest")["datasets"][0]
    assert public["task_count"] == 1
    assert not {"path", "mount_ids", "collection_revision"} & public.keys()

    dataset.rename(dataset.with_name("temporarily-unavailable"))
    runtime.task_inventory.reconcile()
    public = service.datasets("guest")["datasets"][0]
    assert public["task_count"] == 1 and public["error"] == "Dataset unavailable"
    assert service.datasets("guest")["stale"]


def test_reports_count_matches_filtered_library_and_deduplicates_associations(
    collection_runtime,
):
    runtime, trial = collection_runtime
    canonical = trial / "analysis.md"
    canonical.write_bytes(b"# Native report\n")
    runtime.catalog.reconcile()
    source = runtime.catalog.query(CatalogQuery()).items[0].to_dict()["source_key"]
    report = trial.parent / "report.md"
    report.write_text("# Report")
    report_id = runtime.workspace_reports.import_file(
        report, [source], dataset_ids=["dataset"], job_refs=["harbor:external/ended"]
    )
    service = WorkspaceCollections(runtime)
    # Only the imported report has a Dataset binding in this fixture.
    assert service.datasets("admin")["datasets"][0]["report_count"] == 1
    job = service.jobs("admin")["items"][0]
    assert (
        job["report_count"]
        == runtime.report_library.query(jobs=[job["report_ref"]])["total"]
        == 2
    )
    saved = service.store.set_archived(
        trial.parent, True, 1, job["collection_revision"]
    )
    runtime.catalog.reconcile()
    assert service.jobs("admin", "archived")["items"][0]["report_count"] == 1
    assert runtime.report_library.query(datasets=["dataset"])["total"] == 1
    assert canonical.read_bytes() == b"# Native report\n"
    assert saved["archived"]
    runtime.report_library.set_archived("package:" + report_id, True)
    assert service.jobs("admin", "archived")["items"][0]["report_count"] == 0
    assert service.datasets("admin")["datasets"][0]["report_count"] == 0


def test_pending_runs_are_listed_without_inventing_directory_identity(
    collection_runtime,
):
    runtime, _trial = collection_runtime
    row = WorkspaceCollections(runtime).jobs(
        "admin",
        runs=[
            {
                "id": "pending",
                "state": "preparing",
                "harness": "fixture",
            }
        ],
    )["items"][0]
    assert row["run_id"] == "pending" and row["path"] is None
    assert row["collection_revision"] is None and not row["can_archive"]
    assert row["trial_count"] == 0


def test_managed_and_mounted_results_share_job_and_report_associations(
    collection_runtime,
):
    from psycheval.jobs.storage import write_json

    runtime, _trial = collection_runtime
    root = runtime.store.paths.root
    name, run_id = "2026-11-07__01-00-00", "a" * 32
    trial = root / "jobs" / name / "trial"
    write_trial(trial, result=completed_result())
    (root / ".peval" / "jobs" / run_id).mkdir(parents=True)
    write_json(
        root / ".peval" / "jobs" / run_id / "state.json",
        {
            "id": run_id,
            "harness": "harbor",
            "state": "completed",
            "submitted_at": "2026-11-07T01:00:00Z",
            "job_name": name,
        },
    )
    runtime.set_config(
        runtime.config.validated_update(
            harbor_mounts=(
                *runtime.config.harbor_mounts,
                HarborMount(id="managed", path=str(root / "jobs")),
            )
        )
    )
    runtime.catalog.reconcile()
    report = trial.parent / "report.md"
    report.write_text("# Report")
    runtime.workspace_reports.import_file(
        report, [], job_refs=[f"harbor:managed/{name}", f"managed:{run_id}"]
    )
    items = WorkspaceCollections(runtime).jobs("admin")["items"]
    assert len(items) == 2
    job = next(row for row in items if row["run_id"] == run_id)
    assert job["trial_count"] == 1 and job["report_count"] == 1
    assert runtime.report_library.query(jobs=[job["report_ref"]])["total"] == 1
