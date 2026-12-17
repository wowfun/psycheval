import json
import os
import ssl
import subprocess
import sys
import threading

import httpx
import pytest
from typer.testing import CliRunner

from psycheval.cli import app
from psycheval.config import HarborDataset, load_config, write_workspace_harbor_config
from psycheval.harbor.task_metadata import custom_column_id
from psycheval.serve.access import ServeAccess
from psycheval.serve.task_rows import ITEM_COLUMNS
from psycheval.state import open_workspace_state
from psycheval.state.comments import TaskCommentStore
from psycheval.state.task_columns import TaskColumns
from tests.fixtures.judge_task import YAML
from tests.harbor.test_task_scoring import task, write
from tests.peval.asgi_server import LocalHTTPServer, make_handler
from tests.peval.serve_state_support import peval_workspace
from tests.peval.test_workbuddy_datasets import _write_workbuddy_bundle

PASSWORD = "secret-${UNSET} #!"


def invoke(*args):
    return CliRunner().invoke(app, ["view", "dataset", *map(str, args)])


def query(*args):
    result = invoke(*args)
    assert result.exit_code == 0, (result.output, result.exception)
    assert not result.stderr
    return json.loads(result.stdout)


@pytest.fixture
def workspace(tmp_path):
    root = peval_workspace(tmp_path / "workspace")
    native = root / "native"
    scored = native / "alpha"
    task(scored, ("first", "second"))
    write(scored, "tests/grader.json", '{"custom_checks":["answer"]}')
    write(scored, "tests/judge.yaml", YAML)
    item_key = '["second","rubric","fidelity"]'
    with (scored / "task.toml").open("a", encoding="utf-8") as stream:
        stream.write(
            '\n[metadata]\n"状态" = "null"\npriority = 2.5\nreviewed = false\n'
            'labels = ["A","B"]\n"键=值" = "a=b"\n'
            f"[metadata.psycheval_scoring_items.'{item_key}']\n"
            '"状态" = "待审"\npriority = 0\n'
        )
    task(native / "empty")
    write(native / "empty", "environment/prepare.py", "raise AssertionError()")
    write(native / "empty", "environment/data/input.txt", "example")
    bundle = _write_workbuddy_bundle(root / "bundle")
    write(bundle, "tasks/office-one/tests/judge.yaml", YAML)
    write_workspace_harbor_config(
        root / "peval.toml",
        (
            HarborDataset(id="native", path=str(native)),
            HarborDataset(id="office", path=str(bundle), format="workbuddy.v1"),
        ),
        (),
    )
    TaskColumns(root).update(None, {"key": "unused", "type": "number"})
    comments = TaskCommentStore(root)
    comments.add_comment("native", "alpha", None, "Task note", author_id="admin")
    comments.add_comment("native", "alpha", item_key, "Item note", author_id="alice")
    return root


def configure(root, url):
    write(
        root,
        ".env",
        f"PEVAL_REMOTE_URL={url}\n"
        "PEVAL_REMOTE_ANNOTATOR_USER_ID=alice\n"
        f"PEVAL_REMOTE_ANNOTATOR_PASSWORD='{PASSWORD}'\n",
    )


def test_local_remote_and_workbench_export_agree(workspace, tmp_path, monkeypatch):
    before = set(workspace.rglob("*"))
    local = query("-r", workspace)
    assert before == set(workspace.rglob("*"))
    assert [(r["step"], r["type"]) for r in local[:4]] == [
        ("first", "rule"),
        ("first", "rubric"),
        ("second", "rule"),
        ("second", "rubric"),
    ]
    assert len(local) == 6
    assert local[4]["task"] == "empty" and local[4]["id"] is None
    assert local[4]["scoring_comments"] == []
    assert local[5]["dataset"] == "office" and local[5]["type"] == "rubric"
    assert local[3]["task_comments"][0]["body"] == "Task note"
    assert local[3]["scoring_comments"][0]["body"] == "Item note"
    assert local[3]["meta:状态"] == "null" and local[3]["item-meta:状态"] == "待审"
    assert all(row["meta:unused"] is None for row in local)
    assert not {"path", "revision", "package_name", "rule_count"} & local[0].keys()

    client_root = peval_workspace(tmp_path / "client")
    monkeypatch.setenv("PEVAL_REMOTE_URL", "https://ignored.invalid")
    monkeypatch.setenv("SSL_CERT_FILE", str(tmp_path / "missing-private-ca.pem"))
    monkeypatch.setenv("UNSET", "must not expand")
    access = ServeAccess(
        "admin-pass", annotator_password=PASSWORD, token_factory=lambda: "cli-token"
    )
    store = open_workspace_state(str(workspace))
    server = LocalHTTPServer(
        ("127.0.0.1", 0),
        make_handler(store, load_config(workspace_root=workspace), access=access),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        configure(client_root, base + "/")
        invalid_ca = invoke("-r", client_root, "--remote", "--trust-env")
        assert invalid_ca.exit_code == 1 and not invalid_ca.stdout
        assert (
            "TLS" in invalid_ca.stderr and "missing-private-ca" not in invalid_ca.stderr
        )
        remote = query("-r", client_root, "--remote")
        assert remote == local
        assert access.role("peval_session=cli-token") == "guest"
        assert query(
            "-r", client_root, "--remote", "--filter", "item-meta:状态=待审"
        ) == [local[3]]
        assert query(
            "-r",
            client_root,
            "--remote",
            "--filter",
            "item-meta:状态=待审",
            "--include",
            "task,id,item-meta:状态",
            "--exclude",
            "item-meta:状态",
        ) == [{"task": "alpha", "id": "fidelity"}]
        assert access.role("peval_session=cli-token") == "guest"
        with httpx.Client(base_url=base, trust_env=False) as browser:
            view = browser.get("/api/collections/datasets").json()
            refs = [
                {
                    "dataset_id": d["id"],
                    "task": t["directory"],
                    "item_key": item.get("key"),
                }
                for d in view["datasets"]
                for t in d["tasks"]
                for item in t["scoring_items"] or [{}]
            ]
            columns = [
                *ITEM_COLUMNS,
                *(
                    custom_column_id(key)
                    for key in (
                        "priority",
                        "reviewed",
                        "labels",
                        "状态",
                        "键=值",
                        "unused",
                    )
                ),
                "item-meta:priority",
                "item-" + custom_column_id("状态"),
            ]
            response = browser.post(
                "/api/harbor/task-exports",
                json={
                    "kind": "json",
                    "mode": "items",
                    "rows": refs,
                    "columns": columns,
                },
            )
            assert response.status_code == 200, response.text
            assert response.json() == local
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()
        store.close()


def test_filters_match_one_row_and_preserve_column_set(workspace, monkeypatch):
    monkeypatch.chdir(workspace / "native")
    monkeypatch.delenv("PEVAL_ROOT", raising=False)
    rows = query()

    def select(*expressions):
        return query(*(arg for expr in expressions for arg in ("--filter", expr)))

    assert select(
        "dataset=native",
        "tags=office",
        "tags=中文",
        "type=rubric",
        "step=second",
        'meta:状态="null"',
        "item-meta:状态=待审",
        "meta:labels=B",
        "meta:reviewed=false",
        "2.5<=meta:priority<3",
        "item-meta:priority=0",
        "item-meta:priority!=null",
        "task_comments=commented",
        "scoring_comments=commented",
        "artifact_refs=report",
        '"meta:键=值"=a=b',
        "meta:unused=null",
    ) == [rows[3]]
    assert select("step=first", "scoring_comments=commented") == []
    assert select("tags=office", "tags=missing") == []
    assert select("meta:priority>=2", "meta:priority<=2.5") == rows[:4]
    assert select("meta:priority!=2.5") == []
    assert select("2.5<meta:priority<=5") == []
    assert select("type=null") == [rows[4]]
    assert select("has_prepare=true", "0 < input_file_count <= 1") == [rows[4]]
    assert select("task=empty", "scoring_comments=uncommented") == [rows[4]]
    assert select("type=Rubric") == []
    assert select("dataset=office") == [rows[5]]
    assert select("meta:reviewed=null") == rows[4:]


def test_column_selection_controls_only_output(workspace):
    args = ("-r", workspace)
    rows = query(*args)
    selected = query(
        *args,
        "--exclude",
        "step",
        "--include",
        "id, task,step,meta:状态",
        "--include",
        "task,item-meta:状态,meta:unused",
        "--filter",
        "item-meta:priority=0",
    )
    assert selected == [
        {
            "id": "fidelity",
            "task": "alpha",
            "meta:状态": "null",
            "item-meta:状态": "待审",
            "meta:unused": None,
        }
    ]
    assert list(selected[0]) == [
        "id",
        "task",
        "meta:状态",
        "item-meta:状态",
        "meta:unused",
    ]
    excluded = query(
        *args,
        "--exclude",
        "task_comments,scoring_comments",
        "--exclude",
        "meta:状态",
        "--filter",
        "scoring_comments=commented",
    )
    assert excluded == [
        {
            key: value
            for key, value in rows[3].items()
            if key not in {"task_comments", "scoring_comments", "meta:状态"}
        }
    ]
    assert query(*args, "--include", "task") == [{"task": row["task"]} for row in rows]
    assert query(*args, "--include", "id", "--filter", "task=missing") == []


def test_json_quoted_custom_column(workspace):
    name = 'meta:he said "hi",a=b'
    quoted = json.dumps(name)
    with (workspace / "native/empty/task.toml").open("a", encoding="utf-8") as stream:
        stream.write('\n[metadata]\n\'he said "hi",a=b\' = "yes"\n')
    args = ("-r", workspace, "--include", f"task,{quoted}", "--filter", f"{quoted}=yes")
    assert query(*args) == [{"task": "empty", name: "yes"}]
    assert query(*args, "--exclude", quoted) == [{"task": "empty"}]


def test_complex_and_mixed_metadata_filter_types(workspace):
    with (workspace / "native/empty/task.toml").open("a", encoding="utf-8") as stream:
        stream.write('\n[metadata]\npriority = "high"\ncomplex = [1, 2]\n')
    args = ("-r", workspace, "--include", "task,meta:complex")
    assert query(*args, "--filter", "meta:complex!=null") == [
        {"task": "empty", "meta:complex": [1, 2]}
    ]
    for expression, kind in [
        ("meta:priority>=2", "text"),
        ("meta:complex=1", "readonly"),
    ]:
        error = invoke(*args, "--filter", expression)
        assert error.exit_code == 2 and not error.stdout
        assert kind in error.stderr


def test_uninitialized_workspace_is_not_created(tmp_path, monkeypatch):
    root = tmp_path / "uninitialized"
    monkeypatch.setenv("PEVAL_ROOT", str(root))
    for args in [(), ("-r", root)]:
        result = invoke(*args)
        assert result.exit_code == 1 and "peval init" in result.stderr
        assert not result.stdout and not root.exists()


def test_redirected_output_always_uses_utf8(workspace):
    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "psycheval.cli",
            "view",
            "dataset",
            "-r",
            str(workspace),
        ],
        capture_output=True,
        env={**os.environ, "PYTHONIOENCODING": "cp1252"},
    )
    assert result.returncode == 0, result.stderr
    assert not result.stderr
    assert json.loads(result.stdout.decode("utf-8"))[3]["item-meta:状态"] == "待审"


@pytest.mark.parametrize(
    "options",
    [
        ("--filter", "task"),
        ("--filter", "type==rule"),
        ("--filter", "has_prepare=yes"),
        ("--include", 'task,"meta:he said ""hi"""'),
        ("--exclude", "unknown"),
    ],
)
def test_usage_errors_precede_remote_login(tmp_path, options):
    result = invoke("-r", peval_workspace(tmp_path), "--remote", *options)
    assert result.exit_code == 2
    assert not result.stdout and options[0] in result.stderr


@pytest.mark.parametrize(
    "options",
    [
        ("--include", "unknown"),
        ("--exclude", "meta:unknown"),
        ("--include", "task,,id"),
        ("--exclude", ""),
        ("--include", '"unterminated'),
        ("--include", "task", "--exclude", "task"),
    ],
)
def test_invalid_column_selection_on_empty_table(tmp_path, options):
    result = invoke("-r", peval_workspace(tmp_path), *options)
    assert result.exit_code == 2
    assert not result.stdout and options[0] in result.stderr


@pytest.mark.parametrize(
    "expression",
    [
        "task",
        "unknown=x",
        "item-meta:missing=1",
        "rule_count=2",
        "type>=x",
        "skill_count>nan",
        "input_file_count=1e500",
        "5<=skill_count<1",
        "has_prepare=yes",
        "task_comments=text",
        "dataset=",
        "type==rule",
        'dataset="oops',
    ],
)
def test_filter_usage_errors_on_empty_table(tmp_path, expression):
    result = invoke("-r", peval_workspace(tmp_path), "--filter", expression)
    assert result.exit_code == 2
    assert not result.stdout and "--filter" in result.stderr


def test_explicit_columns_beyond_table_discovery_limit(workspace):
    for i in range(2):
        path = workspace / "native" / f"extra-{i}"
        task(path, ("step",))
        write(path, "tests/judge.yaml", YAML)
        fields = "".join(f"k{k:02} = {k}\n" for k in range(i * 35, (i + 1) * 35))
        with (path / "task.toml").open("a", encoding="utf-8") as stream:
            stream.write("\n[metadata]\n" + fields)
            stream.write(
                """[metadata.psycheval_scoring_items.'["step","rubric","fidelity"]']\n"""
                + fields
            )
    TaskColumns(workspace).update(None, {"key": "k68", "type": "number"})
    args = ("-r", workspace, "--filter", "task=extra-1")
    (row,) = query(*args)
    assert row["meta:k68"] == 68 and row["meta:unused"] is None
    assert "item-meta:k68" not in row
    assert "meta:k69" not in row and "item-meta:k69" not in row
    assert query(*args, "--filter", "item-meta:k69>68", "--exclude", "meta:k69") == [
        row
    ]
    assert query(
        *args, "--filter", "meta:k69=69", "--include", "item-meta:k69,meta:k69"
    ) == [{"item-meta:k69": 69, "meta:k69": 69}]


def test_local_query_detects_a_concurrent_change_without_a_catalog(
    workspace, monkeypatch
):
    from psycheval.serve import harbor_workspace

    def unexpected_catalog(*args, **kwargs):
        pytest.fail("one-shot reads must not create a catalog")

    monkeypatch.setattr(harbor_workspace, "TaskCatalog", unexpected_catalog)
    assert query("-r", workspace)
    read = harbor_workspace.task_scoring_inventory

    def change_after_read(path, **kwargs):
        result = read(path, **kwargs)
        write(path, "instruction.md", "updated during scan")
        return result

    monkeypatch.setattr(harbor_workspace, "task_scoring_inventory", change_after_read)
    failure = invoke("-r", workspace)
    assert failure.exit_code == 1 and not failure.stdout
    assert "changed" in failure.stderr


def test_missing_or_unsafe_remote_settings_do_not_fall_back(tmp_path, monkeypatch):
    root = peval_workspace(tmp_path)
    monkeypatch.setenv("PEVAL_ROOT", str(root))
    monkeypatch.setenv("PEVAL_REMOTE_ANNOTATOR_PASSWORD", PASSWORD)

    def no_network(*args, **kwargs):
        pytest.fail("unexpected network request")

    monkeypatch.setattr(httpx.Client, "request", no_network)
    assert query() == []
    assert invoke("--trust-env").exit_code == 2
    missing_file = invoke("--remote")
    assert (
        missing_file.exit_code == 1 and "missing workspace .env" in missing_file.stderr
    )
    write(
        root,
        ".env",
        "PEVAL_REMOTE_URL=https://example.test\nPEVAL_REMOTE_ANNOTATOR_USER_ID=alice\n",
    )
    missing = invoke("--remote")
    assert (
        missing.exit_code == 1 and "PEVAL_REMOTE_ANNOTATOR_PASSWORD" in missing.stderr
    )
    for url in (
        "file:///x",
        "https://sensitive@example.test",
        "http://example.test?token=sensitive",
    ):
        configure(root, url)
        failure = invoke("--remote")
        assert failure.exit_code == 1 and not failure.stdout
        assert "sensitive" not in failure.stderr and PASSWORD not in failure.stderr
    configure(root, "https://example.test")
    env = root / ".env"
    other = env.rename(root / "outside")
    try:
        env.symlink_to(other)
    except OSError:
        pytest.skip("links unavailable")
    assert invoke("--remote").exit_code == 1
    assert query() == []


@pytest.mark.parametrize(
    "mode",
    [
        "unauthorized",
        "disabled",
        "tls",
        "proxy",
        "additive",
        "redirect",
        "missing-cookie",
        "wrong-user",
        "expired",
        "network",
        "invalid-json",
        "invalid-column",
        "invalid-count",
        "missing-rows",
        "unavailable",
        "stale",
        "timeout",
        "refresh",
    ],
)
def test_remote_protocol(tmp_path, monkeypatch, mode):
    import psycheval.cli.remote_dataset as remote

    root = peval_workspace(tmp_path)
    configure(root, "https://example.test/workbench")
    session = {"role": "annotator", "user_id": "alice"}
    calls = []
    status = {"generation": 7, "checking": False, "stale": False, "error": None}
    marker = "private-response"

    def respond(request):
        assert request.url.host == "example.test"
        assert request.url.path.startswith("/workbench/api/")
        path = request.url.path.removeprefix("/workbench/api/")
        calls.append((request.method, path))
        if request.method == "POST":
            assert path == "session"
            assert json.loads(request.content) == {**session, "password": PASSWORD}
            if mode == "disabled":
                return httpx.Response(409, json={"detail": marker + PASSWORD})
            if mode == "unauthorized":
                return httpx.Response(401, json={"detail": marker + PASSWORD})
            if mode == "redirect":
                return httpx.Response(307, headers={"Location": "https://other.test/"})
            headers = (
                {}
                if mode == "missing-cookie"
                else {"Set-Cookie": "peval_session=cookie-secret; Path=/"}
            )
            return httpx.Response(
                200,
                headers=headers,
                json=(
                    {**session, "user_id": marker} if mode == "wrong-user" else session
                ),
            )
        assert request.headers["Cookie"] == "peval_session=cookie-secret"
        if request.method == "DELETE":
            return httpx.Response(200, json={})
        if path == "session":
            return httpx.Response(
                200, json={"role": "guest"} if mode == "expired" else session
            )
        if path == "collections/datasets/status":
            return httpx.Response(200, json=status)
        assert path == "collections/datasets"
        if mode == "tls":
            raise httpx.ConnectError(marker) from ssl.SSLCertVerificationError(PASSWORD)
        if mode == "proxy":
            raise httpx.ProxyError(marker)
        if mode == "network":
            raise httpx.ConnectError(marker)
        if mode == "invalid-json":
            return httpx.Response(200, text=marker)
        data = {**status, "datasets": [], "task_columns": []}
        if mode == "additive":
            data["task_columns"] = [
                {"key": "status", "type": "text", "future_option": marker}
            ]
            data["datasets"] = [
                {
                    "id": "new",
                    "task_count": 1,
                    "tasks": [
                        {
                            "directory": "a",
                            "task_comments": [],
                            "scoring_items": [],
                            "custom_metadata": {"status": "ready"},
                            "extra": marker,
                        }
                    ],
                }
            ]
        if mode == "invalid-column":
            data["task_columns"] = [{"key": marker, "type": "missing"}]
        if mode == "invalid-count":
            data["datasets"] = [{"id": "d", "task_count": False, "tasks": []}]
        if mode == "missing-rows":
            data["datasets"] = [{"id": "d", "task_count": 1, "tasks": []}]
        if mode == "unavailable":
            data["datasets"] = [{"error": marker}]
        if mode == "stale":
            data.update(stale=True, error=marker)
        if (
            mode in {"timeout", "refresh"}
            and ("GET", "collections/datasets/status") not in calls
        ):
            data.update(checking=True, stale=True, generation=0)
        return httpx.Response(200, json=data)

    real_client = httpx.Client

    def mock_client(**kwargs):
        assert kwargs["trust_env"] is (mode == "proxy")
        return real_client(transport=httpx.MockTransport(respond), **kwargs)

    monkeypatch.setattr(httpx, "Client", mock_client)
    if mode == "timeout":
        monkeypatch.setattr(remote, "_REFRESH_TIMEOUT", 0.01)
    options = ["--trust-env"] if mode == "proxy" else []
    result = invoke("-r", root, "--remote", *options)
    if mode == "refresh":
        assert result.exit_code == 0 and json.loads(result.stdout) == []
    elif mode == "additive":
        assert result.exit_code == 0
        assert json.loads(result.stdout)[0]["meta:status"] == "ready"
        assert marker not in result.stdout
    else:
        assert result.exit_code == 1 and result.stderr and not result.stdout
        assert all(
            secret not in result.stderr
            for secret in (marker, PASSWORD, "cookie-secret")
        )
        expected = {
            "disabled": "login is disabled",
            "tls": "certificate verification",
            "proxy": "proxy connection",
        }
        if mode in expected:
            assert expected[mode] in result.stderr
    if mode in {"unauthorized", "disabled", "redirect", "missing-cookie"}:
        assert ("GET", "collections/datasets") not in calls
    else:
        assert ("DELETE", "session") in calls


def test_failed_local_dataset_never_prints_partial_rows(workspace):
    (workspace / "bundle").rename(workspace / "gone")
    result = invoke("-r", workspace)
    assert result.exit_code == 1 and result.stderr and not result.stdout
