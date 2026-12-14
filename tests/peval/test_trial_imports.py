import io
import json
import shutil
import zipfile
from unittest.mock import Mock

import pytest
from fastapi.testclient import TestClient

from psycheval.cli import main
from psycheval.config import ToolConfig
from psycheval.serve import ServeAccess, ServeRuntime
from psycheval.serve.api import create_app
from psycheval.serve.exports import build_serve_export
from psycheval.state import CatalogQuery, open_workspace_state
from psycheval.state.trial_imports import import_trials
from psycheval.trial_importers import (
    ImportedTrial,
    ImportIssue,
    ScoringResult,
    TrialBatch,
    imported_agent,
    importer_entries,
)
from tests.peval.serve_state_support import wait_catalog_operation
from tests.peval.trial_import_fixture import install_fixture_plugin


@pytest.fixture(autouse=True)
def isolated_importer_discovery():
    importer_entries.cache_clear()
    yield
    importer_entries.cache_clear()


def trial(identifier, *, score=None, results=None):
    return ImportedTrial(
        id=str(identifier),
        status="completed",
        score=score,
        results=results
        or [
            ScoringResult(id="accuracy", score=-2, status="failed", reason="incorrect")
        ],
        trajectory={
            "schema_version": "ATIF-v1.8",
            "agent": {"name": "Sample", "version": "1"},
            "steps": [{"step_id": 1, "source": "user", "message": "test"}],
        },
    )


@pytest.fixture
def run_batch(tmp_path, monkeypatch):
    stub = Mock(name="importer")
    stub.name = "sample"
    monkeypatch.setattr(
        "psycheval.trial_importers.entry_points", lambda **kwargs: [stub]
    )
    path = tmp_path / "data.json"
    path.touch()

    def run(items, batch="one", **kwargs):
        stub.load.return_value.return_value = TrialBatch(items)
        return import_trials(tmp_path, ToolConfig(), path, "sample", batch, **kwargs)

    return run


def test_declarations_only_fill_missing_fields_and_format_is_descriptive(
    tmp_path, run_batch
):
    record = trial("a").model_copy(update={"dialect": "turns"})
    record.trajectory["agent"] = imported_agent(name="unknown")
    record.trajectory["agent"]["extra"] = {"psycheval_missing": "producer extension"}
    original = json.loads(json.dumps(record.trajectory))
    defaults = {"agent_name": "Ignored", "agent_version": "v1", "model": "model-a"}
    report = run_batch([record], **defaults)
    assert report["counts"]["added"] == 1
    assert report["counts"]["warning"] == 1
    assert "Ignored declared name" in report["diagnostics"][0]["message"]
    cell = next(tmp_path.rglob("evaluation.json")).parent
    stored = json.loads((cell / "evaluation.json").read_bytes())
    assert stored["declared_agent"] == {"version": "v1", "model_name": "model-a"}
    assert stored["missing_agent_fields"] == ["version"]
    assert record.trajectory == original
    original["agent"]["version"] = "unknown"
    assert json.loads((cell / "agent/trajectory.json").read_bytes()) == original
    changed_format = record.model_copy(update={"dialect": "messages"})
    assert (
        run_batch([changed_format], **{**defaults, "agent_name": "Other"})["counts"][
            "skipped"
        ]
        == 1
    )
    assert (
        run_batch([record], **{**defaults, "model": "model-b"})["counts"]["conflict"]
        == 1
    )
    assert run_batch([record])["counts"]["conflict"] == 1
    assert json.loads((cell / "evaluation.json").read_bytes()) == stored
    assert run_batch([record], "two", model="model-b")["counts"]["added"] == 1
    record.trajectory["agent"]["version"] = "real"
    assert run_batch([record], "three")["counts"]["added"] == 1


def test_missing_agent_is_distinct_from_literal_unknown_and_adapter(
    tmp_path, run_batch
):
    absent, literal = trial("absent"), trial("literal")
    absent.trajectory["agent"] = imported_agent()
    literal.trajectory["agent"] = imported_agent("unknown", "unknown", "recorded-model")
    run_batch([absent, literal], model="declared-model")
    (tmp_path / "peval.toml").touch()
    runtime = ServeRuntime(
        open_workspace_state(str(tmp_path)), ToolConfig(workspace_root=str(tmp_path))
    )
    try:
        runtime.catalog.reconcile()
        query = runtime.catalog.query
        assert query(CatalogQuery(agents=("unknown",))).total == 1
        assert query(CatalogQuery(agents=("import:sample",))).total == 0
        assert query(CatalogQuery(models=("declared-model",))).total == 1
        result = runtime.catalog.summarize_query(
            CatalogQuery(), name="agents", group_by=["agent", "model"]
        )
        assert {tuple(group["values"]) for group in result["summary"]["groups"]} == {
            (None, "declared-model"),
            ("unknown", "recorded-model"),
        }
    finally:
        runtime.close()


def test_cli_lists_duplicate_entry_points_without_loading(monkeypatch, capsys):
    entries = [Mock(value=f"{package}:load") for package in ("a", "b")]
    for entry in entries:
        entry.name = "Platform"
    monkeypatch.setattr(
        "psycheval.trial_importers.entry_points", lambda **kwargs: entries
    )
    assert main(["import", "list", "--json"]) == 0
    assert json.loads(capsys.readouterr().out) == [
        {
            "platform": "platform",
            "entry_points": ["a:load", "b:load"],
            "duplicate": True,
        }
    ]
    for entry in entries:
        entry.load.assert_not_called()


def test_cli_import_without_server_and_retry(tmp_path, monkeypatch, capsys):
    root = tmp_path / "workspace"
    root.mkdir()
    (root / "peval.toml").touch()
    install_fixture_plugin(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    monkeypatch.chdir(tmp_path)
    path = tmp_path / "export.json"
    items = json.loads(path.read_bytes())
    path.write_text(json.dumps([items[0], {"id": "bad", "error": "bad trial"}]))
    args = [
        "import",
        "trials",
        "-r",
        str(root),
        "--platform",
        "fixture",
        "-p",
        "export.json",
        "--batch",
        "cli",
        "--agent-name",
        "Chat",
        "--agent-version",
        "ignored",
        "--model",
        "test-model",
        "--json",
    ]
    assert main(args) == 1
    result = json.loads(capsys.readouterr().out)
    assert result["counts"]["added"] == result["counts"]["failed"] == 1
    assert result["diagnostics"][0]["message"] == "bad trial"
    path.write_text(json.dumps(items))
    assert main(args) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["counts"]["added"] == result["counts"]["skipped"] == 1
    assert result["batch_id"] == "cli"
    assert main([*args[:-2], "changed", "--json"]) == 1
    assert json.loads(capsys.readouterr().out)["counts"]["conflict"] == 2
    assert main(args[:-1]) == 0
    assert "skipped=2" in capsys.readouterr().out
    assert main(["import", "trials"]) == 2
    capsys.readouterr()
    assert main([*args[:-2], "invalid\nmodel", "--json"]) == 2
    assert "--model" in capsys.readouterr().err
    path.unlink()
    assert main(args) == 1
    assert "regular" in capsys.readouterr().err
    runtime = ServeRuntime(
        open_workspace_state(str(root)), ToolConfig(workspace_root=str(root))
    )
    try:
        assert (
            runtime.catalog.query(
                CatalogQuery(agents=("Chat",), models=("test-model",))
            ).total
            == 2
        )
    finally:
        runtime.close()


def test_batch_1000_partial_success_reorder_conflict_and_retry(tmp_path, run_batch):
    run_batch([trial(1), trial(2)])
    records = (
        ImportIssue("bad record")
        if i == 0
        else trial(i).model_copy(update={"trajectory": {}})
        if i in (3, 4)
        else trial(i, score=85)
        for i in range(1000)
    )
    report = run_batch(records)
    assert report["counts"] == dict(
        added=995, skipped=0, conflict=2, failed=3, warning=0
    )
    assert {item["position"] for item in report["diagnostics"]} == {1, 2, 3, 4, 5}
    assert len(list(tmp_path.rglob("evaluation.json"))) == 997
    assert run_batch([trial(8, score=85), trial(0), trial(1)])["counts"] == dict(
        added=1, skipped=2, conflict=0, failed=0, warning=0
    )
    assert run_batch([trial(1, score=85)], "two")["counts"]["added"] == 1


def test_retry_preserves_semantic_identity_without_reparsing_identical_staging(
    tmp_path, run_batch, monkeypatch
):
    from psycheval.state import trial_imports

    results = [ScoringResult(id=k, status="pass") for k in ("a", "b")]
    record = trial("one", results=results)
    assert run_batch([record])["counts"]["added"] == 1
    with monkeypatch.context() as patch:
        patch.setattr(
            trial_imports, "read_evaluation", Mock(side_effect=AssertionError)
        )
        assert run_batch([record])["counts"]["skipped"] == 1
    trajectory = next(tmp_path.rglob("trajectory.json"))
    trajectory.write_text(json.dumps(record.trajectory, indent=2))
    reordered = trial("one", results=results[::-1])
    assert run_batch([reordered])["counts"]["skipped"] == 1
    trajectory.write_text("{}")
    assert run_batch([record])["counts"]["conflict"] == 1


def test_invalid_file_discards_staging_and_duplicate_ids_are_rejected(
    tmp_path, run_batch
):
    def broken():
        yield trial(1)
        raise ValueError("file truncated")

    with pytest.raises(ValueError, match="truncated"):
        run_batch(broken())
    assert not list(tmp_path.rglob("evaluation.json"))
    assert run_batch([trial(1), trial(1, score=0)])["counts"]["failed"] == 2
    invalid = ImportIssue("invalid result", id="1")
    assert run_batch([trial(1), invalid])["counts"]["failed"] == 2
    assert run_batch([invalid, trial(1)])["counts"]["failed"] == 2
    assert not list(tmp_path.rglob("evaluation.json"))
    assert not list(tmp_path.glob(".trial-import-*"))


def test_import_limits_discard_unpublished_batches(tmp_path, run_batch, monkeypatch):
    from psycheval import trial_importers
    from psycheval.state import trial_imports

    with monkeypatch.context() as patch:
        patch.setattr(trial_importers, "MAX_EXPORT_BYTES", 1)
        (tmp_path / "data.json").write_bytes(b"[]")
        with pytest.raises(ValueError, match="export exceeds"):
            run_batch([trial(1)])
    with monkeypatch.context() as patch:
        patch.setattr(trial_imports, "MAX_RECORDS", 1)
        with pytest.raises(ValueError, match="records"):
            run_batch([trial(1), ImportIssue("bad")])
    with monkeypatch.context() as patch:
        patch.setattr(trial_imports, "STAGING_BYTES", 1)
        with pytest.raises(ValueError, match="staging budget"):
            run_batch([trial(1)])
    monkeypatch.setattr(trial_imports, "TRAJECTORY_BYTES", 1)
    assert run_batch([trial(1)])["counts"]["failed"] == 1
    assert not list(tmp_path.rglob("evaluation.json"))
    assert not list(tmp_path.glob(".trial-import-*"))


def test_bad_issue_id_and_unwritable_record_do_not_discard_good_trials(
    run_batch, monkeypatch
):
    from psycheval.state import trial_imports

    stage = trial_imports._stage

    def stage_one(directory, evaluation, *args, **kwargs):
        if evaluation.id == "bad":
            directory.mkdir()
            raise OSError("staging failure")
        return stage(directory, evaluation, *args, **kwargs)

    monkeypatch.setattr(trial_imports, "_stage", stage_one)
    report = run_batch([trial(1), ImportIssue("bad", id=[]), trial("bad"), trial(2)])
    assert report["counts"]["added"] == report["counts"]["failed"] == 2
    assert [d["position"] for d in report["diagnostics"]] == [2, 3]


def test_stable_keys_missing_scores_and_ambiguous_items(tmp_path, run_batch):
    item = ScoringResult(status="未评分", id="a/b")
    items = [
        item,
        item,
        ScoringResult(status="未知"),
        ScoringResult(id="正确性", status="ok", score=0),
    ]
    assert run_batch([trial("../case", results=items)])["counts"]["warning"] == 1
    assert run_batch([trial("../case", results=items[::-1])])["counts"]["skipped"] == 1
    with pytest.raises(ValueError):
        ScoringResult(status="ok", score=float("inf"))
    (tmp_path / "peval.toml").touch()
    runtime = ServeRuntime(
        open_workspace_state(str(tmp_path)), ToolConfig(workspace_root=str(tmp_path))
    )
    try:
        runtime.catalog.reconcile()
        row = runtime.catalog.query(CatalogQuery()).items[0].to_dict()
        assert row["trial_name"] == "../case" and row["score"] is None
        with runtime.catalog._connect(readonly=True) as connection:
            stored = json.loads(
                connection.execute("SELECT row_json FROM cells").fetchone()[0]
            )
        assert "imported_evaluation" not in stored
        assert "scoring_results" not in stored
        assert "scoring_results" not in stored.get("verifier_evidence", {})
        results = runtime.catalog.sources.scoring_results(row["source_ref"])
        assert [bool(r["key"]) for r in results] == [False, False, False, True]
        assert results[-1]["score"] == 0
        assert results[-1]["status"] == "ok"
    finally:
        runtime.close()


def test_independent_batches_and_retained_progress_snapshots(tmp_path):
    from threading import Event

    from psycheval.state.catalog import CatalogBusyError

    (tmp_path / "peval.toml").touch()
    runtime = ServeRuntime(
        open_workspace_state(str(tmp_path)), ToolConfig(workspace_root=str(tmp_path))
    )
    ready = Event()
    resume = Event()

    def prepare(progress):
        progress("reading", 1, None)
        ready.set()
        assert resume.wait(10)
        return {"nested": {"value": 7}}

    catalog = runtime.catalog
    try:
        first = catalog.start_batched_operation("trial-import", prepare)
        assert ready.wait(5)
        initial = catalog.operation(first.operation_id)
        with pytest.raises(CatalogBusyError):
            catalog.start_batched_operation("trial-import", prepare)
        for _ in range(3):
            other = catalog.start_batched_operation("review-fill", lambda progress: {})
            wait_catalog_operation(catalog, other.operation_id)
        resume.set()
        done = wait_catalog_operation(catalog, first.operation_id)
        assert initial.successes == [] and initial.state == "running"
        done.successes[0]["nested"]["value"] = 0
        assert (
            catalog.operation(first.operation_id).successes[0]["nested"]["value"] == 7
        )
        assert catalog.operation(other.operation_id).state == "completed"
    finally:
        resume.set()
        runtime.close()


def test_shutdown_stops_publication_at_the_next_progress_boundary(
    tmp_path, monkeypatch
):
    (tmp_path / "peval.toml").touch()
    runtime = ServeRuntime(
        open_workspace_state(str(tmp_path)), ToolConfig(workspace_root=str(tmp_path))
    )
    operations = runtime.catalog

    def records():
        yield trial(1)
        operations.close()
        yield trial(2)

    monkeypatch.setattr(
        "psycheval.state.trial_imports.open_batch", lambda *_: TrialBatch(records())
    )

    def prepare(progress):
        return import_trials(
            tmp_path, ToolConfig(), tmp_path / "file.json", "test", "batch", progress
        )

    operation = operations.start_batched_operation("trial-import", prepare)
    status = wait_catalog_operation(operations, operation.operation_id)
    assert status.state == "failed" and "shutting down" in status.failures[0]["error"]
    assert not list(tmp_path.rglob("evaluation.json"))
    assert not list(tmp_path.glob(".trial-import-*"))
    with pytest.raises(RuntimeError, match="shutting down"):
        operations.start_batched_operation("trial-import", prepare)
    runtime.close()


def test_import_stages_without_blocking_writers_and_only_reprojects_its_batches(
    tmp_path, monkeypatch
):
    from threading import Event

    (tmp_path / "peval.toml").touch()
    cfg = ToolConfig(workspace_root=str(tmp_path))
    runtime = ServeRuntime(open_workspace_state(str(tmp_path)), cfg)
    catalog = runtime.catalog
    ready, resume = Event(), Event()

    def records():
        for i in range(204):
            yield ImportIssue("bad record", str(i))
        yield trial("A")
        ready.set()
        assert resume.wait(10)
        yield trial("B")

    monkeypatch.setattr(
        "psycheval.state.trial_imports.open_batch", lambda *_: TrialBatch(records())
    )
    monkeypatch.setattr("psycheval.state.trial_imports.PUBLISH_BATCH_SIZE", 1)
    try:
        catalog.reconcile()
        full = Mock(side_effect=AssertionError("unexpected full scan"))
        monkeypatch.setattr(catalog, "_reconcile_locked", full)
        project = Mock(wraps=catalog._reproject_sources_locked)
        monkeypatch.setattr(catalog, "_reproject_sources_locked", project)
        with TestClient(
            create_app(runtime, ServeAccess(None)),
            headers={"Origin": "http://testserver"},
        ) as client:
            started = client.post(
                "/api/trial-import-operations",
                json={"platform": "test", "path": "records.json", "batch_id": "b"},
            )
            assert started.status_code == 202
            assert ready.wait(5)
            assert not catalog.writer_busy
            catalog.mutate_sources([], lambda: None)
            project.reset_mock()
            polling = client.get(started.headers["location"]).json()
            assert polling["successes"] == []
            assert polling["item_progress"] == dict(
                phase="reading", completed=205, total=None
            )
            resume.set()
            done = wait_catalog_operation(catalog, started.json()["id"])
            assert done.state == "completed", done.failures
            assert done.item_progress == dict(phase="publishing", completed=2, total=2)
            report = done.successes[0]
            assert report["counts"]["failed"] == 204
            assert (
                len(report["diagnostics"]) == 200 and report["diagnostics_omitted"] == 4
            )
            assert catalog.query(CatalogQuery()).total == 2
            full.assert_not_called()
            assert [len(call.args[0]) for call in project.call_args_list] == [1, 1]
    finally:
        resume.set()
        runtime.close()


@pytest.fixture
def import_clients(tmp_path, monkeypatch):
    install_fixture_plugin(tmp_path)
    monkeypatch.syspath_prepend(str(tmp_path))
    (tmp_path / "peval.toml").touch()
    config = ToolConfig(workspace_root=str(tmp_path))
    runtime = ServeRuntime(open_workspace_state(str(tmp_path)), config)
    origin = {"Origin": "http://testserver"}
    app = create_app(runtime, ServeAccess("secret", annotator_password="review"))
    try:
        runtime.catalog.reconcile()
        with (
            TestClient(app, headers=origin) as admin,
            TestClient(app, headers=origin) as ann,
        ):
            assert ann.post(
                "/api/session",
                json={"role": "annotator", "password": "review", "user_id": "alice"},
            ).is_success
            yield runtime, admin, ann
    finally:
        runtime.close()


def test_cli_shares_workspace_writer_and_catalog_with_server(
    tmp_path, import_clients, capsys
):
    runtime, _, _ = import_clients
    args = [
        "import",
        "trials",
        "-r",
        str(tmp_path),
        "--platform",
        "fixture",
        "--path",
        str(tmp_path / "export.json"),
        "--json",
    ]
    with runtime.catalog.source_batch():
        assert main(args) == 1
        assert "busy" in capsys.readouterr().err
        assert not list(tmp_path.rglob("evaluation.json"))
    assert main(args) == 0
    assert json.loads(capsys.readouterr().out)["batch_id"] == "fixture-default"
    page = runtime.catalog.query(CatalogQuery())
    assert page.total == 2
    assert page.column_presence["import_dialect"] == 2


def test_import_requires_admin_and_rejects_multiline_paths(import_clients):
    _, admin, ann = import_clients
    url = "/api/trial-import-operations"
    input_data = {"platform": "fixture", "path": '"export.json"'}
    assert admin.post(url, json=input_data).status_code == 403
    assert ann.post(url, json=input_data).status_code == 403
    assert admin.post("/api/session", json={"password": "secret"}).is_success
    assert admin.post(url, json={**input_data, "path": "x\ny"}).status_code == 422


@pytest.fixture
def imported_trial(import_clients, tmp_path):
    runtime, admin, ann = import_clients
    url = "/api/trial-import-operations"
    input_data = {
        "platform": "fixture",
        "path": '"export.json"',
        "agent_name": "Declared",
        "model": "Model",
    }
    assert admin.post("/api/session", json={"password": "secret"}).is_success

    def submit():
        result = admin.post(url, json=input_data)
        assert result.status_code == 202, result.text
        wait_catalog_operation(runtime.catalog, result.json()["id"])
        operation = admin.get(result.headers["location"]).json()
        assert operation["state"] == "succeeded", operation
        return operation["successes"][0]

    assert submit()["counts"]["added"] == 2
    rows = admin.get(
        "/api/catalog", params={"job": "fixture / fixture-default"}
    ).json()["items"]
    assert len(rows) == 2
    assert {r["score"] for r in rows} == {0, 100}
    row = next(r for r in rows if r["trial_name"] == "chat-1")
    key = row["source_key"]
    evidence = tmp_path / row["source_ref"] / "evaluation.json"
    base = f"/api/result-annotations/{key}"
    items = ann.get(base).json()["scoring_results"]
    target = items[0]["key"]
    comment = f"{base}/items/{target}/comments"
    assert ann.post(comment, json={"body": "double check"}).is_success
    assert admin.patch(f"/api/sources/{key}", json={"notes": "reviewed"}).is_success
    return key, evidence, comment, submit


def test_imported_trial_column_fill_and_export(import_clients, imported_trial):
    runtime, admin, ann = import_clients
    config = runtime.config
    key, _, _, _ = imported_trial
    base = f"/api/result-annotations/{key}"
    items = ann.get(base).json()["scoring_results"]
    target = items[0]["key"]
    definition = {
        "key": "Review",
        "granularity": "item",
        "type": "enum",
        "options": ["ok", "miss"],
        "annotator_editable": True,
    }
    column = admin.patch(
        "/api/trial-columns", json={"previous": None, "column": definition}
    ).json()["trial_columns"][0]
    cell = {
        "column": column["id"],
        "target": target,
        "previous": None,
        "value": "miss",
    }
    assert ann.patch(base + "/cell", json=cell).is_success
    assert ann.patch(base + "/cell", json=cell).status_code == 412
    scope = {"query": {"flattened": True}, "selected": []}
    counts = admin.post("/api/trial-columns/targets", json=scope).json()
    filled = admin.post(
        "/api/trial-columns/fill",
        json={
            **scope,
            "column": column["id"],
            "value": "ok",
            "granularity": "item",
            "selection_only": False,
            "generation": counts["generation"],
        },
    )
    assert filled.json() == {
        "generation": runtime.catalog.generation,
        "result": {"changed": 2, "failures": []},
    }
    exported = build_serve_export(
        runtime.catalog,
        runtime.store,
        config,
        kind="json",
        source_keys=[key],
        audience="guest",
    )
    report = json.loads(exported.content)
    assert report["trajectory_meta"][0]["imported_evaluation"]["dialect"] == "messages"
    assert report["trajectory_meta"][0]["imported_agent"] == {
        "name": "Declared",
        "version": "1",
        "model_name": "Model",
        "sources": {"name": "declared", "version": "source", "model_name": "declared"},
    }
    values = report["annotations"]["trial_reviews"][0]["scoring_results"]
    assert values[0]["comments"][0]["body"] == "double check"
    assert values[0]["values"][column["id"]] == "miss"
    assert (
        report["trajectory_meta"][0]["imported_evaluation"]["results"][0]["reason"]
        == "The sum is four."
    )
    xlsx = build_serve_export(
        runtime.catalog,
        runtime.store,
        config,
        kind="xlsx",
        query=CatalogQuery(flattened=True),
    )
    with zipfile.ZipFile(io.BytesIO(xlsx.content)) as book:
        content = b"".join(book.read(name) for name in book.namelist())
        for text in (
            b"Import platform",
            b"Import format",
            b"messages",
            b"turns",
            b"Agent source",
            b"Declared",
            b"declared",
            b"fixture-default",
            b"chat-1",
            b"correct",
            b"double check",
            b"miss",
        ):
            assert text in content


def test_retry_checks_evidence_and_rejects_removed_targets(
    import_clients, imported_trial
):
    _, _, ann = import_clients
    _, evidence, comment, submit = imported_trial
    original = evidence.read_bytes()
    assert submit()["counts"]["skipped"] == 2
    assert evidence.read_bytes() == original
    changed = json.loads(original)
    changed["results"] = []
    evidence.write_text(json.dumps(changed))
    assert ann.post(comment, json={"body": "invalid"}).status_code == 404
    evidence.write_bytes(original)


def test_offline_rebuild_preserves_reviews_without_plugin_or_export(
    tmp_path, import_clients, imported_trial
):
    runtime, _, _ = import_clients
    key, _, _, _ = imported_trial
    config = runtime.config
    runtime.close()
    (tmp_path / "export.json").unlink()
    shutil.rmtree(tmp_path / "fixture_trials-1.dist-info")
    runtime.catalog.path.unlink()
    reopened = ServeRuntime(open_workspace_state(str(tmp_path)), config)
    try:
        reopened.catalog.reconcile()
        assert reopened.catalog.query(CatalogQuery()).total == 2
        restored = reopened.catalog.row_for_key(key, include_results=True)
        assert restored["import_dialect"] == "messages"
        assert restored["agent_name"] == "Declared"
        assert restored["agent_version"] == "1"
        assert restored["model"] == "Model"
        assert restored["scoring_results"][0]["comments"][0]["body"] == "double check"
        assert restored["notes_markdown"] == "reviewed"
        assert (
            reopened.catalog.load_detail(key).report["trajectory"][0]["steps"][0][
                "message"
            ]
            == "2 + 2?"
        )
    finally:
        reopened.close()


def test_entry_points_are_lazy_and_require_an_unambiguous_versioned_plugin(
    tmp_path, monkeypatch
):
    from psycheval.trial_importers import (
        ENTRY_POINT_GROUP,
        ImportOptions,
        open_batch,
    )

    path = tmp_path / "export.json"
    path.touch()
    entry = Mock()
    entry.name = "Platform"
    other = Mock()
    other.name = "platform"
    discovery = Mock(return_value=[entry, other])
    monkeypatch.setattr("psycheval.trial_importers.entry_points", discovery)
    assert list(importer_entries()) == ["platform"]
    with pytest.raises(ValueError, match="Duplicate"):
        open_batch("platform", path, ImportOptions())
    with pytest.raises(ValueError, match="Unknown"):
        open_batch("other", path, ImportOptions())
    entry.load.assert_not_called()
    other.load.assert_not_called()
    discovery.assert_called_once_with(group=ENTRY_POINT_GROUP)
    discovery.return_value = [entry]
    importer_entries.cache_clear()
    entry.load.return_value.return_value = TrialBatch([], version=2)
    with pytest.raises(ValueError, match="v1"):
        open_batch("platform", path, ImportOptions())


def test_offline_copy_preserves_native_identity_and_refuses_changed_evidence(
    tmp_path, run_batch
):
    from psycheval.state.trial_cells import loaded_trial_cell_import_session
    from psycheval.state.trial_imports import read_evaluation

    run_batch([trial("opaque/id", score=-1)])
    original = next(tmp_path.rglob("evaluation.json"))
    target = tmp_path / "destination"
    target.mkdir()
    (target / "peval.toml").touch()
    config = ToolConfig(workspace_root=str(target))
    runtime = ServeRuntime(open_workspace_state(str(target)), config)
    try:

        def copy():
            return runtime.store.upsert_loaded_source(
                loaded_trial_cell_import_session(original.parent, config), config
            )

        key = copy()
        runtime.catalog.reconcile()
        row = runtime.catalog.row_for_key(key, include_results=True)
        assert row["score"] == -1
        assert row["trial_name"] == "opaque/id"
        assert read_evaluation(target / row["source_ref"]) == read_evaluation(
            original.parent
        )
        assert row["scoring_results"][0]["id"] == "accuracy"
        original.write_text(
            json.dumps({**json.loads(original.read_bytes()), "score": 3})
        )
        with pytest.raises(ValueError, match="Conflicting"):
            copy()
        assert (
            runtime.catalog.load_detail(key).report["trajectory_meta"][0]["score"] == -1
        )
        runtime.store.delete_source_row(row)
        assert not (target / row["source_ref"]).exists()
        assert original.exists()
    finally:
        runtime.close()
