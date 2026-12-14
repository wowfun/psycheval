import io
import json
import tomllib
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from psycheval.config import (
    HarborDataset,
    load_config,
    write_workspace_harbor_config,
)
from psycheval.serve.harbor_workspace import (
    HarborConflictError,
    HarborWorkspace,
    HarborWorkspaceError,
    config_revision,
)
from psycheval.serve.task_tables import (
    TaskExport,
    TaskRowRef,
    build_task_export,
    task_export_rows,
    task_summary,
)
from tests.fixtures.judge_task import YAML
from tests.peval.test_workbuddy_datasets import _write_workbuddy_bundle


@pytest.fixture
def office(tmp_path):
    bundle = _write_workbuddy_bundle(tmp_path / "bundle")
    task = bundle / "tasks/office-one"
    (task / "tests/judge.yaml").write_text(
        YAML + "\nactivation_policy: {enabled: optional}\n", encoding="utf-8"
    )
    config_path = tmp_path / "peval.toml"
    config_path.write_text('locale = "en"\n', encoding="utf-8")
    dataset = HarborDataset(id="office", path=str(bundle), format="workbuddy.v1")
    write_workspace_harbor_config(config_path, (dataset,), ())
    return config_path, bundle


def library(path):
    return HarborWorkspace(path, load_config(workspace_root=path.parent))


def test_scoring_cache_reuses_reads_and_tracks_changed_inputs(office):
    from psycheval.harbor.task_scoring import task_scoring_inventory

    config_path, bundle = office
    service = library(config_path)
    with patch(
        "psycheval.serve.harbor_workspace.task_scoring_inventory",
        wraps=task_scoring_inventory,
    ) as parse:
        first = service.inventory()["datasets"][0]["tasks"][0]
        first["scoring_items"].clear()
        assert len(service.inventory()["datasets"][0]["tasks"][0]["scoring_items"]) == 1
        assert parse.call_count == 1
        source = bundle / "tasks/office-one/tests/judge.yaml"
        source.write_text(YAML.replace("fidelity", "updated"), encoding="utf-8")
        assert (
            service.inventory()["datasets"][0]["tasks"][0]["scoring_items"][0]["id"]
            == "updated"
        )
        assert parse.call_count == 2
        instruction = bundle / "tasks/office-one/instruction.md"
        instruction.write_text("Changed instruction", encoding="utf-8")
        assert (
            service.inventory()["datasets"][0]["tasks"][0]["instruction"]
            == "Changed instruction"
        )
        assert parse.call_count == 3


def test_counted_office_tasks_cannot_be_renamed(office):
    config_path, bundle = office
    service = library(config_path)
    service.set_task_rule_count(
        "office", "office-one", 7, expected_revision=config_revision(config_path)
    )
    before = config_path.read_bytes()
    with pytest.raises(ValueError, match="read-only"):
        library(config_path).rename_task(
            dataset_id="office",
            task="office-one",
            new_directory="renamed",
            expected_revision="unused",
        )
    with pytest.raises(ValueError, match="read-only"):
        library(config_path).trash_task(
            dataset_id="office", task="office-one", expected_revision="unused"
        )
    with pytest.raises(ValueError, match="read-only"):
        library(config_path).restore_task(
            dataset_id="office",
            entry_id="unused",
            directory="renamed",
            expected_revision="unused",
        )
    assert config_path.read_bytes() == before
    assert (bundle / "tasks/office-one").is_dir()


def test_scoring_cache_tracks_missing_step_overrides_and_config_versions(office):
    from tests.harbor.test_task_scoring import task, write

    config_path, bundle = office
    root = bundle / "tasks/office-one"
    task(root, ("one", "two"))
    service = library(config_path)
    assert service.task_scoring("office", "office-one")["rubric_count"] == 2
    override = root / "steps/one/tests/judge.yaml"
    write(root, "steps/one/tests/judge.yaml", YAML.replace("fidelity", "override"))
    assert (
        service.task_scoring("office", "office-one")["scoring_items"][0]["id"]
        == "override"
    )
    override.unlink()
    assert (
        service.task_scoring("office", "office-one")["scoring_items"][0]["id"]
        == "fidelity"
    )
    service.set_task_rule_count(
        "office", "office-one", 0, expected_revision=config_revision(config_path)
    )
    another = HarborWorkspace(
        config_path,
        load_config(workspace_root=config_path.parent),
        task_catalog=service.task_catalog,
    )
    assert another.task_scoring("office", "office-one")["scoring_item_count"] == 2
    assert service.task_scoring("office", "office-one")["rule_count"] is None
    write(root, "task.toml", 'schema_version = "1.3"\n[task]\nname = "suite/example"\n')
    assert another.task_scoring("office", "office-one")["rubric_count"] == 1


def test_unsaved_scoring_preview_never_creates_files(office):
    config_path, bundle = office
    service = library(config_path)
    preview = service.preview_file("office", "office-one", "new/tests/judge.yaml", YAML)
    assert preview["preview"]["items"][0]["id"] == "fidelity"
    assert not (bundle / "tasks/office-one/new").exists()
    with pytest.raises(ValueError):
        service.preview_file("office", "office-one", "../judge.yaml", YAML)


def test_manual_count_roundtrip_zero_clear_and_conflict_preserves_source(office):
    config_path, bundle = office
    before = {p: p.read_bytes() for p in bundle.rglob("*") if p.is_file()}
    service = library(config_path)
    original = config_revision(config_path)
    with (
        patch(
            "psycheval.serve.harbor_workspace._directory_revision",
            side_effect=AssertionError("inventory must not hash WorkBuddy trees"),
        ),
        patch(
            "psycheval.serve.harbor_workspace._validate_task",
            side_effect=AssertionError("inventory must not validate WorkBuddy trees"),
        ),
    ):
        row = service.inventory()["datasets"][0]["tasks"][0]
    assert row["rule_count"] is None and row["rubric_count"] == 1
    service.set_task_rule_count("office", "office-one", 0, expected_revision=original)
    row = library(config_path).inventory()["datasets"][0]["tasks"][0]
    assert row["rule_count"] == 0 and row["scoring_item_count"] == 1
    assert row["rule_count_source"] == "manual"
    assert tomllib.loads(config_path.read_text())["harbor"]["datasets"][0][
        "task_rule_counts"
    ] == {"office-one": 0}
    with pytest.raises(HarborConflictError):
        library(config_path).set_task_rule_count(
            "office", "office-one", 5, expected_revision=original
        )
    library(config_path).set_task_rule_count(
        "office", "office-one", None, expected_revision=config_revision(config_path)
    )
    assert (
        library(config_path).inventory()["datasets"][0]["tasks"][0]["rule_count"]
        is None
    )
    assert before == {p: p.read_bytes() for p in bundle.rglob("*") if p.is_file()}


@pytest.mark.parametrize("value", [-1, 1.2, True, "2"])
def test_manual_count_config_rejects_invalid_numbers(value):
    with pytest.raises(ValueError):
        HarborDataset(
            id="office",
            path="/tmp",
            format="workbuddy.v1",
            task_rule_counts={"task": value},
        )


def test_rename_preserves_counts_and_source_change_clears_them(office, tmp_path):
    config_path, bundle = office
    library(config_path).set_task_rule_count(
        "office", "office-one", 12, expected_revision=config_revision(config_path)
    )
    library(config_path).update_dataset(
        dataset_id="office",
        new_id="renamed",
        path=str(bundle),
        mount_ids=[],
        expected_revision=config_revision(config_path),
    )
    assert library(config_path).config.harbor_datasets[0].task_rule_counts == {
        "office-one": 12
    }
    other = _write_workbuddy_bundle(tmp_path / "other")
    library(config_path).update_dataset(
        dataset_id="renamed",
        new_id="renamed",
        path=str(other),
        mount_ids=[],
        expected_revision=config_revision(config_path),
    )
    assert library(config_path).config.harbor_datasets[0].task_rule_counts == {}


def test_unrelated_config_writes_preserve_counts_and_unregister_removes_them(office):
    from psycheval.config import (
        write_workspace_harbor_mounts,
        write_workspace_locale,
        write_workspace_timezone,
    )

    config_path, _ = office
    library(config_path).set_task_rule_count(
        "office", "office-one", 9, expected_revision=config_revision(config_path)
    )
    write_workspace_locale(config_path, "zh-CN")
    write_workspace_timezone(config_path, "Asia/Shanghai")
    write_workspace_harbor_mounts(config_path, ())
    assert library(config_path).config.harbor_datasets[0].task_rule_counts == {
        "office-one": 9
    }
    library(config_path).remove_datasets(
        dataset_ids=["office"], expected_revision=config_revision(config_path)
    )
    assert library(config_path).config.harbor_datasets == ()
    assert "task_rule_counts" not in config_path.read_text(encoding="utf-8")


def test_export_uses_declared_items_and_manual_totals_without_synthetic_rules(office):
    config_path, _ = office
    library(config_path).set_task_rule_count(
        "office", "office-one", 12, expected_revision=config_revision(config_path)
    )
    service = library(config_path)
    ref = TaskRowRef(dataset_id="office", task="office-one")
    request = TaskExport(
        kind="json",
        mode="tasks",
        rows=[ref],
        columns=[
            "task",
            "rule_count",
            "rubric_count",
            "scoring_item_count",
            "instruction",
        ],
    )
    rows = task_export_rows(service, request, "guest")
    content, _, _ = build_task_export(rows, request, "en")
    assert json.loads(content)[0]["scoring_item_count"] == 13
    assert "package_name" not in json.loads(content)[0]
    assert task_summary(rows, "overall")[0]["rule_count"] == 12
    item = service.inventory()["datasets"][0]["tasks"][0]["scoring_items"][0]
    flat = TaskExport(
        kind="xlsx",
        mode="items",
        rows=[ref.model_copy(update={"item_key": item["key"]})],
    )
    flat_rows = task_export_rows(service, flat, "guest")
    assert len(flat_rows) == 1 and flat_rows[0]["type"] == "rubric"
    assert flat_rows[0]["artifact_refs"] == ["report"]
    content, _, _ = build_task_export(flat_rows, flat, "zh-CN")
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        text = archive.read("xl/sharedStrings.xml").decode()
        assert "fidelity" in text and "report" in text and "中文" in text


def test_rule_description_refreshes_and_exports_in_the_question_column(tmp_path):
    from tests.harbor.test_task_scoring import task, write

    config_path = tmp_path / "peval.toml"
    config_path.write_text("", encoding="utf-8")
    task_dir = tmp_path / "dataset" / "example"
    task(task_dir)
    config = {"custom_checks": ["values"]}
    path = "tests/grader.json"
    write(task_dir, path, json.dumps(config))
    dataset = HarborDataset(id="native", path=str(task_dir.parent))
    write_workspace_harbor_config(config_path, (dataset,), ())

    service = library(config_path)
    initial = service.task_scoring("native", "example")["scoring_items"][0]
    assert "question" not in initial
    description = "核对值是否与输入一致。"
    config["scoring"] = {"descriptions": {"custom:values": description}}
    write(task_dir, path, json.dumps(config))

    request = TaskExport(
        kind="xlsx",
        mode="items",
        rows=[TaskRowRef(dataset_id="native", task="example", item_key=initial["key"])],
        columns=["question"],
    )
    rows = task_export_rows(service, request, "guest")
    assert rows[0]["question"] == description
    content, _, _ = build_task_export(rows, request, "zh-CN")
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        assert description in archive.read("xl/sharedStrings.xml").decode("utf-8")


def test_unknown_summary_is_not_silently_zero():
    rows = [
        {
            "dataset": "office",
            "rule_count": None,
            "rubric_count": 4,
            "scoring_item_count": None,
        },
        {
            "dataset": "office",
            "rule_count": 2,
            "rubric_count": 3,
            "scoring_item_count": 5,
        },
    ]
    assert task_summary(rows, "dataset") == [
        {
            "group": "office",
            "task_count": 2,
            "rule_count": None,
            "rubric_count": 7,
            "scoring_item_count": None,
            "missing_rule_count": 1,
            "missing_rubric_count": 0,
            "missing_scoring_item_count": 1,
        }
    ]


def test_summary_matches_shared_browser_and_export_contract():
    fixture = json.loads(
        (Path(__file__).parents[1] / "fixtures/task_summary.json").read_text(
            encoding="utf-8"
        )
    )
    for group_by in ("overall", "dataset", "category", "difficulty", "tags"):
        assert task_summary(fixture["tasks"], group_by) == fixture[group_by]


def test_custom_summary_export_counts_options_per_owner_and_reads_item_metadata():
    tasks = [
        {
            "directory": "one",
            "custom_metadata": {
                "cost": 0,
                "ready": False,
                "stage": "A/B",
                "labels": ["a", "a"],
            },
            "scoring_items": [
                {"custom_metadata": {"cost": -1.5, "tags": ["x", "x"]}},
                {"custom_metadata": {"cost": 2, "tags": ["x"]}},
            ],
        },
        {
            "directory": "two",
            "custom_metadata": {"ready": True, "labels": ["a"]},
            "scoring_items": [],
        },
    ]
    lib = SimpleNamespace(
        task_inventory=lambda dataset: {"datasets": [{"tasks": tasks}]}
    )
    columns = [
        "group",
        "task_count",
        "meta:cost/number",
        "meta:ready/boolean",
        "meta:stage/enum/A%2FB",
        "meta:stage/enum/unset",
        "meta:labels/list/a",
        "item-meta:cost/number",
        "item-meta:tags/list/x",
        "meta:empty/number",
    ]
    refs = [TaskRowRef(dataset_id="d", task=task["directory"]) for task in tasks]
    query = TaskExport(
        kind="json", mode="summary", columns=columns, rows=[*refs, refs[0]]
    )
    rows = task_export_rows(lib, query, "admin")
    content = build_task_export(rows, query, "en")[0]
    assert json.loads(content) == [
        dict(zip(columns, ["overall", 2, 0, 1, 1, 0, 2, 0.5, 2, None], strict=True))
    ]
    with pytest.raises(ValueError, match="256 distinct"):
        TaskExport(
            kind="json",
            mode="summary",
            rows=refs,
            columns=[f"meta:k{i}/number" for i in range(257)],
        )
    with pytest.raises(ValueError, match="Invalid Task summary metric"):
        TaskExport(
            kind="json",
            mode="summary",
            rows=refs,
            columns=["meta:stage/enum/A", "meta:stage/enum/%41"],
        )
    wide_columns = [f"meta:stage/enum/option-{i}" for i in range(140)]
    wide_query = TaskExport(
        kind="json", mode="summary", columns=wide_columns, rows=refs
    )
    wide_rows = task_export_rows(lib, wide_query, "guest")
    assert json.loads(build_task_export(wide_rows, wide_query, "en")[0]) == [
        dict.fromkeys(wide_columns, 0)
    ]
    xlsx = build_task_export(rows, query.model_copy(update={"kind": "xlsx"}), "en")[0]
    with zipfile.ZipFile(io.BytesIO(xlsx)) as archive:
        headers = archive.read("xl/sharedStrings.xml").decode()
        assert "stage · A/B" in headers and "tags · Scoring item · x" in headers
        assert b"<v>0.5</v>" in archive.read("xl/worksheets/sheet1.xml")


def test_summary_export_respects_nullable_groups_and_metric_order(office):
    config_path, _ = office
    request = TaskExport(
        kind="json",
        mode="summary",
        group_by="category",
        comparison_groups=[None],
        rows=[TaskRowRef(dataset_id="office", task="office-one")] * 2,
        columns=["group", "rubric_count", "task_count", "missing_rubric_count"],
    )
    service = library(config_path)
    rows = task_export_rows(service, request, "guest")
    assert len(rows) == 1 and rows[0]["task_count"] == 1
    payload = json.loads(build_task_export(rows, request, "en")[0])
    assert list(payload[0]) == request.columns
    assert payload[0] == {
        "group": None,
        "rubric_count": 1,
        "task_count": 1,
        "missing_rubric_count": 0,
    }
    request.comparison_groups = []
    assert task_export_rows(service, request, "guest") == []
    request.comparison_groups = ["outside-current-results"]
    assert task_export_rows(service, request, "guest") == []


def test_flat_export_indexes_items_once_per_task():
    class Items(list):
        visits = 0

        def __iter__(self):
            self.visits += 1
            return super().__iter__()

    items = Items({"key": str(i), "id": str(i), "type": "rubric"} for i in range(300))
    service = SimpleNamespace(
        task_inventory=lambda _: {
            "datasets": [{"tasks": [{"directory": "task", "scoring_items": items}]}]
        }
    )
    request = TaskExport(
        kind="json",
        mode="items",
        rows=[
            TaskRowRef(dataset_id="dataset", task="task", item_key=str(i))
            for i in reversed(range(300))
        ],
    )
    assert [row["id"] for row in task_export_rows(service, request, "admin")] == [
        str(i) for i in reversed(range(300))
    ]
    assert items.visits == 1


def test_http_count_permissions_conflicts_preview_and_exports(office):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.peval.serve_state_support import wait_catalog_operation

    config_path, bundle = office
    store = open_workspace_state(str(config_path.parent))
    runtime = ServeRuntime(store, load_config(workspace_root=config_path.parent))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        guest = TestClient(create_app(runtime, ServeAccess("secret")))
        url = "/api/harbor/datasets/office/tasks/office-one"
        initial = admin.get("/api/config")
        from psycheval.harbor.task_scoring import task_scoring_inventory

        with patch(
            "psycheval.serve.harbor_workspace.task_scoring_inventory",
            wraps=task_scoring_inventory,
        ) as parse:
            assert admin.get("/api/collections/datasets").status_code == 200
            assert guest.get("/api/collections/datasets").status_code == 200
            assert parse.call_count == 0  # Both roles read the published snapshot.
        headers = {"If-Match": initial.headers["ETag"]}
        assert (
            guest.put(
                url + "/rule-count", json={"count": 2}, headers=headers
            ).status_code
            == 403
        )
        for value in (-1, 1.5, True, "2"):
            assert (
                admin.put(
                    url + "/rule-count", json={"count": value}, headers=headers
                ).status_code
                == 422
            )
        assert admin.put(url + "/rule-count", json={"count": 0}).status_code == 428
        saved = admin.put(url + "/rule-count", json={"count": 0}, headers=headers)
        assert saved.status_code == 202, saved.text
        assert saved.json()["task"]["scoring_item_count"] == 1
        assert saved.json()["task"]["rule_count_source"] == "manual"
        wait_catalog_operation(runtime.catalog, saved.json()["id"])
        conflict = admin.put(url + "/rule-count", json={"count": 7}, headers=headers)
        assert conflict.status_code == 412
        assert conflict.headers["ETag"] != headers["If-Match"]
        config = admin.get("/api/config")
        assert config.json()["datasets"][0]["task_rule_counts"] == {"office-one": 0}
        assert guest.get(url).json()["task"]["scoring_item_count"] == 1
        source = bundle / "tasks/office-one/tests/judge.yaml"
        before = source.read_bytes()
        draft = guest.post(
            url + "/preview",
            json={
                "path": "tests/judge.yaml",
                "content": YAML.replace("fidelity", "draft-id"),
            },
        )
        assert (
            draft.status_code == 200
            and draft.json()["preview"]["items"][0]["id"] == "draft-id"
        )
        bad = guest.post(
            url + "/preview", json={"path": "tests/judge.yaml", "content": "[bad"}
        )
        assert bad.json()["preview"] is None and bad.json()["preview_error"]
        assert source.read_bytes() == before
        export = guest.post(
            "/api/harbor/task-exports",
            json={
                "kind": "json",
                "mode": "tasks",
                "rows": [{"dataset_id": "office", "task": "office-one"}],
            },
        )
        assert export.status_code == 200 and export.json()[0]["scoring_item_count"] == 1
        cleared = admin.put(
            url + "/rule-count",
            json={"count": None},
            headers={"If-Match": config.headers["ETag"]},
        )
        assert cleared.status_code == 202, cleared.text
        wait_catalog_operation(runtime.catalog, cleared.json()["id"])
        assert (
            library(config_path).inventory()["datasets"][0]["tasks"][0]["rule_count"]
            is None
        )
    finally:
        runtime.close()
        store.close()


def test_task_metadata_writer_preserves_comments_and_validates_roundtrip():
    from psycheval.serve.task_metadata_writer import update_task_toml_metadata

    original = (
        'schema_version = "1.4"\n\n'
        "# Keep package comment\n"
        "[task]\n"
        'name = "local/demo"\n\n'
        "[metadata]\n"
        'difficulty = "medium" # inline comment\n'
        'category = "coding"\n'
    ).encode("utf-8")

    updated, changed = update_task_toml_metadata(original, "qa_status", "OK")
    assert changed is True
    text = updated.decode("utf-8")
    assert "# Keep package comment" in text
    assert "# inline comment" in text
    assert tomllib.loads(text)["metadata"]["qa_status"] == "OK"

    # Identical value is a no-op; bool vs int are distinct types.
    same, changed = update_task_toml_metadata(updated, "qa_status", "OK")
    assert changed is False and same == updated
    with_int, changed = update_task_toml_metadata(updated, "flag", 1)
    assert changed is True
    with_bool, changed = update_task_toml_metadata(with_int, "flag", True)
    assert changed is True
    assert tomllib.loads(with_bool.decode("utf-8"))["metadata"]["flag"] is True

    # overwrite=False preserves existing key.
    kept, changed = update_task_toml_metadata(
        updated, "qa_status", "NOK", overwrite=False
    )
    assert changed is False and kept == updated

    # Non-ASCII & dotted keys stay single keys under [metadata].
    unicode_toml, changed = update_task_toml_metadata(
        updated, "质检.状态", ["不漏", "不重"]
    )
    assert changed is True
    assert tomllib.loads(unicode_toml.decode("utf-8"))["metadata"]["质检.状态"] == [
        "不漏",
        "不重",
    ]

    # Deleting removes only the target key and preserves comments.
    removed, changed = update_task_toml_metadata(updated, "qa_status", None)
    assert changed is True
    assert "qa_status" not in tomllib.loads(removed.decode("utf-8"))["metadata"]
    assert "# inline comment" in removed.decode("utf-8")

    # Deleting the last key of a comment-free [metadata] table cleans up the header.
    no_meta = b'[task]\nname = "local/clean"\n'
    added, _ = update_task_toml_metadata(no_meta, "owner", "alice")
    assert tomllib.loads(added.decode("utf-8"))["metadata"] == {"owner": "alice"}
    cleaned, changed = update_task_toml_metadata(added, "owner", None)
    assert changed is True
    assert "metadata" not in tomllib.loads(cleaned.decode("utf-8"))

    # Windows CRLF task.toml retains CRLF line endings without introducing bare LF.
    crlf_toml = (
        b'[task]\r\nname = "local/crlf"\r\n\r\n[metadata]\r\ncategory = "coding"\r\n'
    )
    crlf_added, changed = update_task_toml_metadata(crlf_toml, "qa_status", "OK")
    assert changed is True
    assert b"\r\n" in crlf_added
    assert b"\n" not in crlf_added.replace(b"\r\n", b"")
    crlf_removed, changed = update_task_toml_metadata(crlf_added, "qa_status", None)
    assert changed is True
    assert b"\n" not in crlf_removed.replace(b"\r\n", b"")


def _wait_task_inventory(runtime, *, timeout: float = 10.0) -> None:
    import time

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        status = runtime.task_inventory.status()
        if not status.get("checking") and not status.get("stale"):
            return
        time.sleep(0.02)
    raise AssertionError(
        f"Task inventory did not settle: {runtime.task_inventory.status()}"
    )


def test_metadata_batch_normalizes_and_bounds_item_targets():
    from pydantic import ValidationError

    from psycheval.serve.task_tables import TaskMetadataBatchOperation

    target = {"dataset_id": "native", "task": "scored", "etag": '"rev"'}
    request = TaskMetadataBatchOperation(
        key="qa", items=[{**target, "item_keys": ["b", "a", "b"]}]
    )
    assert request.items[0].item_keys == ["b", "a"]
    with pytest.raises(ValidationError):
        TaskMetadataBatchOperation(
            key="qa", items=[{**target, "item_keys": ["x" * 1025]}]
        )
    keys = [str(i) for i in range(50_001)]
    with pytest.raises(ValidationError):
        TaskMetadataBatchOperation(
            key="qa",
            items=[{**target, "task": task, "item_keys": keys} for task in ("a", "b")],
        )


def test_fill_resolves_dataset_once_and_checks_each_task_without_projecting(tmp_path):
    from importlib import import_module

    from tests.harbor.test_task_scoring import task

    harbor = import_module("psycheval.serve.harbor_workspace")

    root = tmp_path / "native"
    for name in ("one", "two"):
        task(root / name)
    config = tmp_path / "peval.toml"
    config.write_text("", encoding="utf-8")
    write_workspace_harbor_config(
        config, (HarborDataset(id="native", path=str(root)),), ()
    )
    service = library(config)
    revisions = {name: service.task_revision("native", name) for name in ("one", "two")}
    fill = HarborWorkspace(config, service.config, task_fill=True)
    with (
        patch.object(
            harbor, "resolve_harbor_dataset", wraps=harbor.resolve_harbor_dataset
        ) as resolve,
        patch.object(
            fill,
            "_task_projection",
            side_effect=AssertionError("unexpected full summary"),
        ),
        patch.object(
            harbor, "_directory_revision", wraps=harbor._directory_revision
        ) as revision,
    ):
        saved = fill.set_task_metadata(
            "native", "one", "quality", 1, expected_revision=revisions["one"]
        )
        (root / "two" / "instruction.md").write_text("edited concurrently")
        with pytest.raises(HarborConflictError):
            fill.set_task_metadata(
                "native", "two", "quality", 2, expected_revision=revisions["two"]
            )
        assert resolve.call_count == 1
        assert [
            call.args[0].name
            for call in revision.call_args_list
            if not call.kwargs.get("cache")
        ] == ["one", "two"]
    assert saved == {"revision": service.task_revision("native", "one")}


def test_scoring_item_metadata_respects_identity_revision_and_task_columns(tmp_path):
    from tests.harbor.test_task_scoring import task, write

    root = tmp_path / "native"
    directory = root / "scored"
    task(directory)
    write(directory, "tests/grader.json", '{"custom_checks":["first","second"]}')
    config = tmp_path / "peval.toml"
    config.write_text("", encoding="utf-8")
    write_workspace_harbor_config(
        config, (HarborDataset(id="native", path=str(root)),), ()
    )
    service = library(config)
    ref = ("native", "scored")
    initial = service.task_detail(*ref)["task"]
    first, second = [item["key"] for item in initial["scoring_items"]]

    def update(keys, value, revision, **options):
        return service.set_task_metadata(
            *ref,
            "quality",
            value,
            item_keys=keys,
            expected_revision=revision,
            **options,
        )

    one = update(None, "whole Task", initial["revision"])
    two = update([first], "checked", one["revision"])
    three = update([first, second], "pending", two["revision"], overwrite=False)
    assert three["custom_metadata"]["quality"] == "whole Task"
    assert [item["custom_metadata"]["quality"] for item in three["scoring_items"]] == [
        "checked",
        "pending",
    ]

    original = (directory / "task.toml").read_bytes()
    with pytest.raises(HarborWorkspaceError, match="Scoring item"):
        update([first, "missing"], False, three["revision"])
    with pytest.raises(HarborConflictError):
        update([first], False, initial["revision"])
    assert (directory / "task.toml").read_bytes() == original
    cleared = update([first], None, three["revision"])
    assert "custom_metadata" not in cleared["scoring_items"][0]
    assert cleared["scoring_items"][1]["custom_metadata"]["quality"] == "pending"
    request = TaskExport(
        kind="xlsx",
        mode="items",
        columns=["meta:quality", "item-meta:quality"],
        rows=[TaskRowRef(dataset_id="native", task="scored", item_key=second)],
    )
    values = task_export_rows(service, request, "guest")
    assert values[0]["meta:quality"] == "whole Task"
    assert values[0]["item-meta:quality"] == "pending"
    with zipfile.ZipFile(
        io.BytesIO(build_task_export(values, request, "en")[0])
    ) as archive:
        text = archive.read("xl/sharedStrings.xml").decode()
        assert "quality · Scoring item" in text
        assert "pending" in text and "whole Task" in text

    # Renaming a scoring item must not strand its source metadata on column deletion.
    write(directory, "tests/grader.json", '{"custom_checks":["first","renamed"]}')
    file = directory / "task.toml"
    import tomlkit

    document = tomlkit.parse(file.read_text(encoding="utf-8"))
    document["metadata"]["psycheval_scoring_items"][first] = "broken"
    file.write_text(tomlkit.dumps(document), encoding="utf-8")
    current = service.task_detail(*ref)["task"]
    assert any(
        "must be a table" in msg and first in msg
        for msg in current["metadata_diagnostics"]
    )
    assert current["orphaned_item_metadata"][0]["key"] == second
    assert any(
        "no matching scoring item" in msg and second in msg
        for msg in current["metadata_diagnostics"]
    )
    updated = update([second], None, current["revision"])
    assert all(
        item["key"] != second for item in updated.get("orphaned_item_metadata", ())
    )
    assert updated["custom_metadata"]["quality"] == "whole Task"


def test_http_custom_metadata_single_batch_exports_and_summary(tmp_path):
    from fastapi.testclient import TestClient

    from psycheval.harbor.task_metadata import custom_column_id
    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.harbor.test_task_scoring import task, write
    from tests.peval.serve_state_support import wait_catalog_operation

    config_path = tmp_path / "peval.toml"
    config_path.write_text('locale = "zh-CN"\n', encoding="utf-8")
    native_root = tmp_path / "native"
    for name in ("alpha", "beta"):
        task(native_root / name)
        write(native_root / name, "tests/grader.json", '{"custom_checks":["ok"]}')
    office_root = _write_workbuddy_bundle(tmp_path / "office")
    write_workspace_harbor_config(
        config_path,
        (
            HarborDataset(id="native", path=str(native_root)),
            HarborDataset(id="office", path=str(office_root), format="workbuddy.v1"),
        ),
        (),
    )
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        guest = TestClient(create_app(runtime, ServeAccess("secret")))

        inv = admin.get("/api/collections/datasets").json()
        native_tasks = {item["directory"]: item for item in inv["datasets"][0]["tasks"]}
        alpha_url = "/api/harbor/datasets/native/tasks/alpha/metadata"
        alpha_etag = f'"{native_tasks["alpha"]["revision"]}"'

        # Permissions, precondition, validation, and read-only enforcement.
        assert (
            guest.patch(
                alpha_url,
                json={"key": "qa_status", "value": "OK"},
                headers={"If-Match": alpha_etag},
            ).status_code
            == 403
        )
        assert (
            admin.patch(alpha_url, json={"key": "qa_status", "value": "OK"}).status_code
            == 428
        )
        assert (
            admin.patch(
                alpha_url,
                json={"key": "category", "value": "blocked"},
                headers={"If-Match": alpha_etag},
            ).status_code
            == 422
        )
        assert (
            admin.patch(
                alpha_url,
                json={"key": "qa_status", "value": ""},
                headers={"If-Match": alpha_etag},
            ).status_code
            == 422
        )
        assert (
            admin.patch(
                alpha_url,
                json={"key": "qa_status", "value": "OK", "overwrite": True},
                headers={"If-Match": alpha_etag},
            ).status_code
            == 422
        )
        assert (
            admin.patch(
                "/api/harbor/datasets/office/tasks/office-one/metadata",
                json={"key": "qa_status", "value": "OK"},
                headers={"If-Match": '"unused"'},
            ).status_code
            == 400
        )

        # Single Task write persists to task.toml and returns fresh ETag + task.
        saved = admin.patch(
            alpha_url,
            json={"key": "qa_status", "value": "OK"},
            headers={"If-Match": alpha_etag},
        )
        assert saved.status_code == 202, saved.text
        assert saved.json()["task"]["custom_metadata"] == {"qa_status": "OK"}
        new_etag = saved.headers["ETag"]
        assert new_etag != alpha_etag
        wait_catalog_operation(runtime.catalog, saved.json()["id"])
        assert (
            tomllib.loads(
                (native_root / "alpha/task.toml").read_text(encoding="utf-8")
            )["metadata"]["qa_status"]
            == "OK"
        )

        # Stale ETag returns 412 with current ETag.
        stale = admin.patch(
            alpha_url,
            json={"key": "qa_status", "value": "NOK"},
            headers={"If-Match": alpha_etag},
        )
        assert stale.status_code == 412
        assert stale.headers["ETag"] == new_etag

        # Batch write with overwrite=False preserves alpha="OK" and sets beta="Pending".
        batch = admin.post(
            "/api/harbor/task-metadata-operations",
            json={
                "key": "qa_status",
                "value": "Pending",
                "overwrite": False,
                "items": [
                    {
                        "dataset_id": "native",
                        "task": "alpha",
                        "etag": new_etag,
                    },
                    {
                        "dataset_id": "native",
                        "task": "beta",
                        "etag": f'"{native_tasks["beta"]["revision"]}"',
                    },
                ],
            },
        )
        assert batch.status_code == 202, batch.text
        wait_catalog_operation(runtime.catalog, batch.json()["id"])
        assert (
            tomllib.loads(
                (native_root / "alpha/task.toml").read_text(encoding="utf-8")
            )["metadata"]["qa_status"]
            == "OK"
        )
        assert (
            tomllib.loads((native_root / "beta/task.toml").read_text(encoding="utf-8"))[
                "metadata"
            ]["qa_status"]
            == "Pending"
        )

        # Guest reads custom_metadata in inventory & exports & summary.
        _wait_task_inventory(runtime)
        guest_inv = guest.get("/api/collections/datasets").json()
        guest_native = {
            item["directory"]: item for item in guest_inv["datasets"][0]["tasks"]
        }
        assert guest_native["alpha"]["custom_metadata"]["qa_status"] == "OK"
        assert guest_native["beta"]["custom_metadata"]["qa_status"] == "Pending"

        # Add Unicode list metadata on alpha for export & overlapping summary test.
        fresh_alpha = admin.get("/api/harbor/datasets/native/tasks/alpha")
        list_write = admin.patch(
            alpha_url,
            json={"key": "质检项", "value": ["不漏", "不重"]},
            headers={"If-Match": f'"{fresh_alpha.json()["task"]["revision"]}"'},
        )
        assert list_write.status_code == 202
        wait_catalog_operation(runtime.catalog, list_write.json()["id"])

        qa_col = custom_column_id("qa_status")
        zh_col = custom_column_id("质检项")
        rows_ref = [
            {"dataset_id": "native", "task": "alpha"},
            {"dataset_id": "native", "task": "beta"},
        ]

        json_export = guest.post(
            "/api/harbor/task-exports",
            json={
                "kind": "json",
                "mode": "tasks",
                "rows": rows_ref,
                "columns": ["task", qa_col, zh_col],
            },
        )
        assert json_export.status_code == 200, json_export.text
        assert json_export.json() == [
            {"task": "alpha", "meta:qa_status": "OK", "meta:质检项": ["不漏", "不重"]},
            {"task": "beta", "meta:qa_status": "Pending", "meta:质检项": None},
        ]

        xlsx_export = guest.post(
            "/api/harbor/task-exports",
            json={
                "kind": "xlsx",
                "mode": "tasks",
                "rows": rows_ref,
                "columns": ["task", qa_col, zh_col],
            },
        )
        assert xlsx_export.status_code == 200, xlsx_export.text
        with zipfile.ZipFile(io.BytesIO(xlsx_export.content)) as archive:
            shared = archive.read("xl/sharedStrings.xml").decode("utf-8")
            assert "qa_status" in shared and "质检项" in shared and "不漏" in shared

        summary_export = guest.post(
            "/api/harbor/task-exports",
            json={
                "kind": "json",
                "mode": "summary",
                "group_by": zh_col,
                "rows": rows_ref,
                "columns": ["group", "task_count", "rule_count"],
            },
        )
        assert summary_export.status_code == 200, summary_export.text
        assert summary_export.json() == [
            {"group": "不漏", "task_count": 1, "rule_count": 1},
            {"group": "不重", "task_count": 1, "rule_count": 1},
            {"group": None, "task_count": 1, "rule_count": 1},
        ]

        # Batch delete removes qa_status from both native task.toml files.
        _wait_task_inventory(runtime)
        latest = admin.get("/api/collections/datasets").json()
        latest_tasks = latest["datasets"][0]["tasks"]
        deleted = admin.post(
            "/api/harbor/task-metadata-operations",
            json={
                "key": "qa_status",
                "value": None,
                "overwrite": True,
                "items": [
                    {
                        "dataset_id": "native",
                        "task": item["directory"],
                        "etag": f'"{item["revision"]}"',
                    }
                    for item in latest_tasks
                ],
            },
        )
        assert deleted.status_code == 202, deleted.text
        wait_catalog_operation(runtime.catalog, deleted.json()["id"])
        for name in ("alpha", "beta"):
            parsed = tomllib.loads(
                (native_root / name / "task.toml").read_text(encoding="utf-8")
            )
            assert "qa_status" not in parsed.get("metadata", {})
    finally:
        runtime.close()
        store.close()


def test_targeted_task_mutations_do_not_discover_new_external_tasks(tmp_path):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.harbor.test_task_scoring import task as write_harbor_task
    from tests.peval.serve_state_support import wait_catalog_operation

    native_root = tmp_path / "native"
    for name in ("alpha", "beta"):
        write_harbor_task(native_root / name)
    config_path = tmp_path / "peval.toml"
    config_path.write_text("", encoding="utf-8")
    write_workspace_harbor_config(
        config_path,
        (HarborDataset(id="native", path=str(native_root)),),
        (),
    )
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        initial = admin.get("/api/collections/datasets").json()
        assert [t["directory"] for t in initial["datasets"][0]["tasks"]] == [
            "alpha",
            "beta",
        ]
        alpha_rev = initial["datasets"][0]["tasks"][0]["revision"]

        # External process writes a new sibling Task directory while serve is running.
        write_harbor_task(native_root / "external-gamma")

        # 1. Single-Task metadata edit only updates alpha without discovering external-gamma.
        patched = admin.patch(
            "/api/harbor/datasets/native/tasks/alpha/metadata",
            json={"key": "qa_status", "value": "OK"},
            headers={"If-Match": f'"{alpha_rev}"'},
        )
        assert patched.status_code == 202, patched.text
        wait_catalog_operation(runtime.catalog, patched.json()["id"])
        _wait_task_inventory(runtime)

        after_meta = admin.get("/api/collections/datasets").json()["datasets"][0]
        assert [t["directory"] for t in after_meta["tasks"]] == ["alpha", "beta"]
        assert after_meta["task_count"] == 2
        assert after_meta["tasks"][0]["custom_metadata"]["qa_status"] == "OK"

        # 2. Single-Task file save also updates only alpha without discovering external-gamma.
        file_read = admin.get(
            "/api/harbor/datasets/native/tasks/alpha/files/instruction.md"
        )
        assert file_read.status_code == 200
        saved = admin.put(
            "/api/harbor/datasets/native/tasks/alpha/files/instruction.md",
            json={"content": "Updated instruction without scanning siblings\n"},
            headers={"If-Match": file_read.headers["ETag"]},
        )
        assert saved.status_code == 202, saved.text
        wait_catalog_operation(runtime.catalog, saved.json()["id"])
        _wait_task_inventory(runtime)

        after_file = admin.get("/api/collections/datasets").json()["datasets"][0]
        assert [t["directory"] for t in after_file["tasks"]] == ["alpha", "beta"]
        assert after_file["task_count"] == 2

        # 3. Explicit Refresh discovers external-gamma.
        refreshed = admin.post("/api/collections/datasets/refresh", json={})
        assert refreshed.status_code == 200
        _wait_task_inventory(runtime)
        after_refresh = admin.get("/api/collections/datasets").json()["datasets"][0]
        assert [t["directory"] for t in after_refresh["tasks"]] == [
            "alpha",
            "beta",
            "external-gamma",
        ]
        assert after_refresh["task_count"] == 3
    finally:
        runtime.close()
        store.close()


def test_targeted_task_mutation_never_walks_siblings_and_recovers_errored_or_coalesced_state(
    tmp_path,
):
    import os

    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.harbor_workspace import _regular_file_hash
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.harbor.test_task_scoring import task as write_harbor_task
    from tests.peval.serve_state_support import wait_catalog_operation

    native_root = tmp_path / "native"
    for name in ("alpha", "beta"):
        write_harbor_task(native_root / name)
    bundle = _write_workbuddy_bundle(tmp_path / "office-bundle")
    config_path = tmp_path / "peval.toml"
    config_path.write_text("", encoding="utf-8")
    write_workspace_harbor_config(
        config_path,
        (
            HarborDataset(id="native", path=str(native_root)),
            HarborDataset(id="office", path=str(bundle), format="workbuddy.v1"),
        ),
        (),
    )
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        initial = admin.get("/api/collections/datasets").json()
        native_ds = next(d for d in initial["datasets"] if d["id"] == "native")
        alpha_rev = native_ds["tasks"][0]["revision"]

        # External process writes external-gamma (plus an unresolvable symlink inside it on POSIX).
        write_harbor_task(native_root / "external-gamma")
        if os.name != "nt":
            (native_root / "external-gamma" / "dangling-link").symlink_to(
                tmp_path / "nonexistent-target"
            )

        hashed_paths: list[Path] = []

        def spy_hash(path: Path, **kwargs):
            hashed_paths.append(Path(path))
            return _regular_file_hash(path, **kwargs)

        import sqlite3 as std_sqlite3

        task_cache = runtime.task_inventory.cache
        original_sqlite_connect = std_sqlite3.connect

        with patch("psycheval.serve.harbor_workspace._regular_file_hash", spy_hash):
            patched = admin.patch(
                "/api/harbor/datasets/native/tasks/alpha/metadata",
                json={"key": "qa_status", "value": "PASS"},
                headers={"If-Match": f'"{alpha_rev}"'},
            )
            assert patched.status_code == 202, patched.text
            wait_catalog_operation(runtime.catalog, patched.json()["id"])
            _wait_task_inventory(runtime)

        # Sibling directories beta and external-gamma were NEVER walked or hashed!
        for hashed in hashed_paths:
            assert not hashed.is_relative_to(native_root / "beta"), hashed
            assert not hashed.is_relative_to(native_root / "external-gamma"), hashed

        # Targeted TaskInventory reconcile opens the SQLite task cache strictly once per pass.
        connect_count = 0

        def spy_connect(*args, **kwargs):
            nonlocal connect_count
            if args and Path(str(args[0])) == task_cache.path:
                connect_count += 1
            return original_sqlite_connect(*args, **kwargs)

        with patch("psycheval.state.task_catalog.sqlite3.connect", spy_connect):
            runtime.task_inventory.record_target("native", dirty=("alpha",))
            runtime.task_inventory._reconcile_targets()
        assert connect_count == 1

        # Read-only rule-count mutation on office updates office-one without scanning native's external-gamma.
        cfg_rev = config_revision(config_path)
        rule_resp = admin.put(
            "/api/harbor/datasets/office/tasks/office-one/rule-count",
            json={"count": 5},
            headers={"If-Match": f'"{cfg_rev}"'},
        )
        assert rule_resp.status_code == 202, rule_resp.text
        wait_catalog_operation(runtime.catalog, rule_resp.json()["id"])
        _wait_task_inventory(runtime)
        after_rule = admin.get("/api/collections/datasets").json()["datasets"]
        office_after = next(d for d in after_rule if d["id"] == "office")
        native_after = next(d for d in after_rule if d["id"] == "native")
        assert office_after["tasks"][0]["rule_count"] == 5
        assert [t["directory"] for t in native_after["tasks"]] == ["alpha", "beta"]

        # Coalesced delete-then-recreate on disk keeps recreated task via unified dirty set.
        import shutil

        runtime.task_inventory.begin_mutation()
        shutil.rmtree(native_root / "alpha")
        runtime.task_inventory.record_target("native", dirty=("alpha",))
        write_harbor_task(native_root / "alpha")
        runtime.task_inventory.record_target("native", dirty=("alpha",))
        runtime.task_inventory.end_mutation()
        _wait_task_inventory(runtime)
        after_recreate = next(
            d
            for d in admin.get("/api/collections/datasets").json()["datasets"]
            if d["id"] == "native"
        )
        assert [t["directory"] for t in after_recreate["tasks"]] == ["alpha", "beta"]

        # Errored cached Dataset stub forces a full rescan instead of patching onto tasks: [].
        if os.name != "nt":
            (native_root / "external-gamma" / "dangling-link").unlink(missing_ok=True)
        with task_cache._connection() as db:
            db.execute(
                "UPDATE dataset_inventory SET value = ? WHERE id = 'native'",
                (
                    json.dumps(
                        {
                            "id": "native",
                            "path": str(native_root),
                            "format": "harbor",
                            "allow_partial": False,
                            "error": "Simulated transient read failure",
                            "task_count": None,
                            "tasks": [],
                            "trash": [],
                        }
                    ),
                ),
            )
        runtime.task_inventory.begin_mutation()
        runtime.task_inventory.record_target("native", dirty=("alpha",))
        runtime.task_inventory.end_mutation()
        _wait_task_inventory(runtime)
        recovered = next(
            d
            for d in admin.get("/api/collections/datasets").json()["datasets"]
            if d["id"] == "native"
        )
        assert recovered.get("error") is None
        assert [t["directory"] for t in recovered["tasks"]] == [
            "alpha",
            "beta",
            "external-gamma",
        ]
    finally:
        runtime.close()
        store.close()


def test_annotator_custom_metadata_permissions_validation_conflicts_and_projection(
    tmp_path,
):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.harbor.test_task_scoring import task, write

    config_path = tmp_path / "peval.toml"
    config_path.write_text('locale = "en"\n', encoding="utf-8")
    native_root = tmp_path / "native"
    task(native_root / "alpha")
    write(
        native_root / "alpha", "tests/grader.json", '{"custom_checks":["ok","other"]}'
    )
    # Seed a discovered key, a string array containing a blank element, and a complex TOML value inside alpha/task.toml.
    alpha_toml = native_root / "alpha" / "task.toml"
    alpha_toml.write_text(
        alpha_toml.read_text(encoding="utf-8")
        + '\n[metadata]\ndiscovered = "initial"\nlabels = ["a", ""]\ncomplex_col = { nested = 1 }\n',
        encoding="utf-8",
    )
    office_root = _write_workbuddy_bundle(tmp_path / "office")
    write_workspace_harbor_config(
        config_path,
        (
            HarborDataset(id="native", path=str(native_root)),
            HarborDataset(id="office", path=str(office_root), format="workbuddy.v1"),
        ),
        (),
    )
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        access = ServeAccess("admin-secret", annotator_password="ann-secret")
        app = create_app(runtime, access)
        admin = TestClient(app)
        annotator = TestClient(app)
        guest = TestClient(app)
        origin = {"Origin": "http://testserver"}

        assert (
            admin.post(
                "/api/session",
                json={"role": "admin", "password": "admin-secret"},
                headers=origin,
            ).status_code
            == 200
        )
        assert (
            annotator.post(
                "/api/session",
                json={
                    "role": "annotator",
                    "user_id": "alice",
                    "password": "ann-secret",
                },
                headers=origin,
            ).status_code
            == 200
        )

        _wait_task_inventory(runtime)
        alpha_url = "/api/harbor/datasets/native/tasks/alpha/metadata"

        # Annotator receives opaque task revision without host paths; guest omits revision.
        ann_inv = annotator.get("/api/collections/datasets").json()
        guest_inv = guest.get("/api/collections/datasets").json()
        assert str(native_root) not in json.dumps(ann_inv)
        assert str(office_root) not in json.dumps(ann_inv)
        ann_alpha = ann_inv["datasets"][0]["tasks"][0]
        guest_alpha = guest_inv["datasets"][0]["tasks"][0]
        assert isinstance(ann_alpha.get("revision"), str) and ann_alpha["revision"]
        assert "revision" not in guest_alpha
        item_key = ann_alpha["scoring_items"][0]["key"]

        # Admin-only column management & batch endpoints reject annotators.
        assert (
            annotator.patch(
                "/api/harbor/task-columns",
                json={
                    "previous": None,
                    "column": {
                        "key": "qa",
                        "type": "text",
                        "options": [],
                        "granularity": "task",
                        "annotator_editable": True,
                    },
                },
                headers=origin,
            ).status_code
            == 403
        )
        assert (
            annotator.post(
                "/api/harbor/task-metadata-operations",
                json={
                    "key": "qa",
                    "value": "OK",
                    "items": [
                        {
                            "dataset_id": "native",
                            "task": "alpha",
                            "etag": f'"{ann_alpha["revision"]}"',
                        }
                    ],
                },
                headers=origin,
            ).status_code
            == 403
        )

        # Undefined / discovered keys reject annotator with 403 metadata-forbidden BEFORE If-Match check.
        denied_undefined = annotator.patch(
            alpha_url,
            json={"key": "discovered", "value": "changed"},
            headers=origin,
        )
        assert denied_undefined.status_code == 403
        assert denied_undefined.json()["type"] == "urn:peval:problem:metadata-forbidden"

        # Admin creates columns: locked (default False), editable enum/number/boolean/text/list, complex_col, and item-level enum.
        def define_column(previous, column):
            resp = admin.patch(
                "/api/harbor/task-columns",
                json={"previous": previous, "column": column},
                headers=origin,
            )
            assert resp.status_code == 200, resp.text
            return resp.json()

        locked_col = {
            "key": "locked",
            "granularity": "task",
            "type": "text",
            "options": [],
            "annotator_editable": False,
        }
        qa_col = {
            "key": "qa",
            "granularity": "task",
            "type": "enum",
            "options": ["Pass", "Fail"],
            "annotator_editable": True,
        }
        score_col = {
            "key": "score_num",
            "granularity": "task",
            "type": "number",
            "options": [],
            "annotator_editable": True,
        }
        flag_col = {
            "key": "reviewed",
            "granularity": "task",
            "type": "boolean",
            "options": [],
            "annotator_editable": True,
        }
        note_col = {
            "key": "reviewer_note",
            "granularity": "task",
            "type": "text",
            "options": [],
            "annotator_editable": True,
        }
        tags_col = {
            "key": "labels",
            "granularity": "task",
            "type": "list",
            "options": [],
            "annotator_editable": True,
        }
        complex_col = {
            "key": "complex_col",
            "granularity": "task",
            "type": "text",
            "options": [],
            "annotator_editable": True,
        }
        item_qa_col = {
            "key": "item_qa",
            "granularity": "item",
            "type": "enum",
            "options": ["Yes", "No"],
            "annotator_editable": True,
        }
        for col in (
            locked_col,
            qa_col,
            score_col,
            flag_col,
            note_col,
            tags_col,
            complex_col,
            item_qa_col,
        ):
            define_column(None, col)

        rev = ann_alpha["revision"]
        etag_header = lambda r: {**origin, "If-Match": f'"{r}"'}  # noqa: E731

        # Guest is ALWAYS rejected even for annotator_editable columns.
        assert (
            guest.patch(
                alpha_url,
                json={"key": "qa", "value": "Pass"},
                headers=etag_header(rev),
            ).status_code
            == 403
        )

        # Locked column (annotator_editable=False) rejects annotator.
        denied_locked = annotator.patch(
            alpha_url,
            json={"key": "locked", "value": "nope"},
            headers=etag_header(rev),
        )
        assert denied_locked.status_code == 403
        assert denied_locked.json()["type"] == "urn:peval:problem:metadata-forbidden"

        # Cross-granularity enforcement: task column cannot be patched with item_key; item column cannot be patched at task level.
        assert (
            annotator.patch(
                alpha_url,
                json={"key": "qa", "item_key": item_key, "value": "Pass"},
                headers=etag_header(rev),
            ).status_code
            == 403
        )
        assert (
            annotator.patch(
                alpha_url,
                json={"key": "item_qa", "value": "Yes"},
                headers=etag_header(rev),
            ).status_code
            == 403
        )

        # Server-side strict type & option validation for annotators (422).
        for bad_payload in (
            {"key": "qa", "value": "UnknownOption"},
            {"key": "qa", "value": 123},
            {"key": "score_num", "value": "42"},
            {"key": "score_num", "value": True},
            {"key": "reviewed", "value": "true"},
            {"key": "reviewed", "value": 1},
            {"key": "reviewer_note", "value": 99},
            {"key": "labels", "value": "not-a-list"},
        ):
            bad = annotator.patch(alpha_url, json=bad_payload, headers=etag_header(rev))
            assert bad.status_code == 422, (bad_payload, bad.status_code, bad.text)

        # Complex TOML values cannot be overwritten or cleared by annotators (400).
        for complex_val in ("overwrite", None):
            blocked = annotator.patch(
                alpha_url,
                json={"key": "complex_col", "value": complex_val},
                headers=etag_header(rev),
            )
            assert blocked.status_code == 400, blocked.text

        # Read-only WorkBuddy dataset rejects annotator even on an annotator_editable column.
        office_rev = ann_inv["datasets"][1]["tasks"][0]["revision"]
        assert (
            annotator.patch(
                "/api/harbor/datasets/office/tasks/office-one/metadata",
                json={"key": "qa", "value": "Pass"},
                headers=etag_header(office_rev),
            ).status_code
            == 400
        )

        # Valid annotator writes succeed with 200, projected task (no admin operation id/Location), and persist to task.toml.
        for payload in (
            {"key": "qa", "value": "Pass"},
            {"key": "score_num", "value": 3.5},
            {"key": "reviewed", "value": True},
            {"key": "reviewer_note", "value": "Looks solid"},
            {"key": "labels", "value": ["clear", "verified"]},
            {"key": "item_qa", "item_key": item_key, "value": "Yes"},
        ):
            resp = annotator.patch(alpha_url, json=payload, headers=etag_header(rev))
            assert resp.status_code == 200, (payload, resp.text)
            body = resp.json()
            assert "id" not in body
            assert "Location" not in resp.headers
            assert str(native_root) not in json.dumps(body)
            assert body["task"]["revision"] != rev
            rev = body["task"]["revision"]
            assert resp.headers["ETag"] == f'"{rev}"'

        persisted = tomllib.loads(alpha_toml.read_text(encoding="utf-8"))["metadata"]
        assert persisted["qa"] == "Pass"
        assert persisted["score_num"] == 3.5
        assert persisted["reviewed"] is True
        assert persisted["reviewer_note"] == "Looks solid"
        assert persisted["labels"] == ["clear", "verified"]
        assert persisted["psycheval_scoring_items"][item_key]["item_qa"] == "Yes"
        assert persisted["complex_col"] == {"nested": 1}

        # Stale revision returns 412 with current ETag; refreshing task detail supplies new revision for retry.
        stale_rev = rev
        cleared = annotator.patch(
            alpha_url,
            json={"key": "qa", "value": None},
            headers=etag_header(rev),
        )
        assert cleared.status_code == 200, cleared.text
        rev = cleared.json()["task"]["revision"]
        assert (
            "qa"
            not in tomllib.loads(alpha_toml.read_text(encoding="utf-8"))["metadata"]
        )

        conflict = annotator.patch(
            alpha_url,
            json={"key": "qa", "value": "Fail"},
            headers=etag_header(stale_rev),
        )
        assert conflict.status_code == 412
        assert conflict.headers["ETag"] == f'"{rev}"'
        fresh_detail = annotator.get("/api/harbor/datasets/native/tasks/alpha").json()
        assert fresh_detail["task"]["revision"] == rev
        retried = annotator.patch(
            alpha_url,
            json={"key": "qa", "value": "Fail"},
            headers=etag_header(fresh_detail["task"]["revision"]),
        )
        assert retried.status_code == 200, retried.text
        rev = retried.json()["task"]["revision"]

        cells_url = "/api/harbor/task-metadata-cells"
        group = {
            "dataset_id": "native",
            "task": "alpha",
            "etag": f'"{rev}"',
            "cells": [
                {"item_key": item["key"], "value": value}
                for item, value in zip(
                    ann_alpha["scoring_items"], ("No", "Yes"), strict=True
                )
            ],
        }
        edits = {"key": "item_qa", "groups": [group]}
        oversized = [{**group, "task": f"task-{i}"} for i in range(129)]
        assert (
            annotator.patch(
                cells_url, json={**edits, "groups": oversized}, headers=origin
            ).status_code
            == 422
        )
        assert guest.patch(cells_url, json=edits, headers=origin).status_code == 403
        assert (
            annotator.patch(
                cells_url, json={**edits, "key": "qa"}, headers=origin
            ).status_code
            == 403
        )
        invalid = {**group, "cells": [{**group["cells"][0], "value": 10}]}
        assert (
            annotator.patch(
                cells_url, json={**edits, "groups": [invalid]}, headers=origin
            ).status_code
            == 422
        )
        from psycheval.serve.harbor_workspace import _atomic_write

        with patch(
            "psycheval.serve.harbor_workspace._atomic_write", wraps=_atomic_write
        ) as write_task:
            saved = annotator.patch(cells_url, json=edits, headers=origin)
            assert saved.status_code == 200, saved.text
            assert write_task.call_count == 1
        assert str(native_root) not in saved.text and "Location" not in saved.headers
        assert set(saved.json()["saved"][0]) == {"revision"}
        rev = saved.json()["saved"][0]["revision"]
        persisted = tomllib.loads(alpha_toml.read_text(encoding="utf-8"))["metadata"][
            "psycheval_scoring_items"
        ]
        assert [persisted[c["item_key"]]["item_qa"] for c in group["cells"]] == [
            "No",
            "Yes",
        ]
        stale_fill = annotator.patch(cells_url, json=edits, headers=origin)
        assert stale_fill.status_code == 412
        assert stale_fill.headers["ETag"] == f'"{rev}"'
        assert stale_fill.headers["X-Peval-Failed-Cells"] == "2"

        # Admin revoking annotator_editable immediately blocks further annotator edits.
        define_column(qa_col, {**qa_col, "annotator_editable": False})
        revoked = annotator.patch(
            alpha_url,
            json={"key": "qa", "value": "Pass"},
            headers=etag_header(rev),
        )
        assert revoked.status_code == 403
        revoked_fill = {
            "key": "qa",
            "groups": [{**group, "etag": f'"{rev}"', "cells": [{"value": "Pass"}]}],
        }
        assert (
            annotator.patch(cells_url, json=revoked_fill, headers=origin).status_code
            == 403
        )
        assert revoked.json()["type"] == "urn:peval:problem:metadata-forbidden"
    finally:
        runtime.close()
        store.close()


def test_registry_cell_writes_check_all_rows_and_commit_one_config(office):
    from fastapi.testclient import TestClient

    from psycheval.config import HarborMount
    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.peval.serve_state_support import wait_catalog_operation

    config, _ = office
    root = config.parent
    for name in ("left", "right", "jobs01", "jobs02"):
        (root / name).mkdir()
    datasets = [
        HarborDataset(id=name, path=str(root / name)) for name in ("left", "right")
    ]
    mounts = [
        HarborMount(id=name, path=str(root / name), dataset_ids=("left",))
        for name in ("jobs01", "jobs02")
    ]
    write_workspace_harbor_config(
        config, (*library(config).config.harbor_datasets, *datasets), tuple(mounts)
    )
    store = open_workspace_state(str(root))
    runtime = ServeRuntime(store, load_config(workspace_root=root))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        guest = TestClient(create_app(runtime, ServeAccess("secret")))
        url = "/api/harbor/registry-cells"

        def version():
            return {"If-Match": admin.get("/api/config").headers["ETag"]}

        edits = [
            {
                "dataset_id": d.id,
                "new_id": f"task-{index}",
                "path": d.path,
                "mount_ids": ["jobs02"],
            }
            for index, d in enumerate(datasets)
        ]
        original = config.read_bytes()
        headers = version()
        assert (
            guest.patch(url, json={"datasets": edits}, headers=headers).status_code
            == 403
        )
        oversized = [{**edits[0], "dataset_id": f"dataset-{i}"} for i in range(129)]
        assert (
            admin.patch(url, json={"datasets": oversized}, headers=headers).status_code
            == 422
        )
        rejected = [edits[0], {**edits[1], "new_id": "task-0"}]
        assert (
            admin.patch(url, json={"datasets": rejected}, headers=headers).status_code
            == 409
        )
        assert config.read_bytes() == original
        for payload in [
            {"datasets": edits},
            {
                "mounts": [
                    {
                        "original_id": m.id,
                        "new_id": f"runs-{i}",
                        "path": m.path,
                        "dataset_ids": ["task-0", "task-1"],
                    }
                    for i, m in enumerate(mounts)
                ]
            },
            {"rules": [{"dataset_id": "office", "task": "office-one", "count": 7}]},
        ]:
            current = version()
            response = admin.patch(url, json=payload, headers=current)
            assert response.status_code == 202, response.text
            wait_catalog_operation(runtime.catalog, response.json()["id"])
            assert admin.patch(url, json=payload, headers=current).status_code == 412
        saved = library(config).config
        assert [m.id for m in saved.harbor_mounts] == ["runs-0", "runs-1"]
        assert all(m.dataset_ids == ("task-0", "task-1") for m in saved.harbor_mounts)
        assert saved.harbor_datasets[0].task_rule_counts == {"office-one": 7}
    finally:
        runtime.close()
        store.close()


def test_task_name_fill_preflights_collisions_and_stops_at_stale_row(tmp_path):
    from fastapi.testclient import TestClient

    from psycheval.serve.access import ServeAccess
    from psycheval.serve.api import create_app
    from psycheval.serve.runtime import ServeRuntime
    from psycheval.state import open_workspace_state
    from tests.harbor.test_task_scoring import task

    root = tmp_path / "native"
    names = ["first", "second", "third"]
    for name in names:
        task(root / name)
    config = tmp_path / "peval.toml"
    config.write_text('locale = "en"\n', encoding="utf-8")
    write_workspace_harbor_config(
        config, (HarborDataset(id="native", path=str(root)),), ()
    )
    service = library(config)
    items = [
        {
            "dataset_id": "native",
            "task": name,
            "directory": f"task-{i}",
            "etag": f'"{service.task_revision("native", name)}"',
        }
        for i, name in enumerate(names)
    ]
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        admin = TestClient(create_app(runtime, ServeAccess(None)))
        url = "/api/harbor/task-names"
        conflict = [items[0], {**items[1], "directory": "third"}]
        assert admin.patch(url, json={"items": conflict}).status_code == 409
        assert (root / "first").is_dir()
        items[1]["etag"] = '"stale"'
        response = admin.patch(url, json={"items": items})
        assert response.status_code == 200, response.text
        assert response.json()["saved"] == ["task-0"]
        assert response.json()["failed"] == 1
        assert (root / "task-0").is_dir()
        assert (root / "second").is_dir()
        assert (root / "third").is_dir()
    finally:
        runtime.close()
        store.close()
