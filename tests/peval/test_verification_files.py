from __future__ import annotations

import http.client
import io
import json
import os
import threading
import zipfile
from dataclasses import replace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from psycheval.config import (
    FileDownloadPolicy,
    HarborDataset,
    HarborMount,
    ToolConfig,
    load_config,
)
from psycheval.serve import ServeAccess, ServeRuntime
from psycheval.state import CatalogQuery, WorkspaceSources, open_workspace_state
from psycheval.state.harbor_verifier_evidence import ARTIFACT_DOWNLOAD_MAX_BYTES
from psycheval.state.verification_files import (
    TEXT_PREVIEW_LIMIT,
    read_verification_file,
    verification_file_tree,
)
from tests.peval.asgi_server import LocalHTTPServer, make_handler
from tests.peval.test_harbor_evidence import write_evidence_trial, write_task


def test_tree_is_metadata_only_and_reads_are_bounded(tmp_path):
    trial = tmp_path / "trial"
    (trial / "verifier").mkdir(parents=True)
    (trial / "agent").mkdir()
    (trial / "agent/private.txt").write_text("not verification")
    (trial / "config.json").write_text("not verification")
    (trial / "result.json").mkdir()
    (trial / "result.json/private.txt").write_text("not a result file")
    (trial / "verifier/result.xml").write_text("<testsuites/>")
    (trial / "verifier/report.markdown").write_text("# Preview")
    (trial / "verifier/large.txt").write_bytes(
        b"x" * (TEXT_PREVIEW_LIMIT - 1) + "中文".encode()
    )
    (trial / "verifier/unknown.bin").write_bytes(b"\xff")
    with patch(
        "psycheval.state.verification_files._open_regular",
        side_effect=AssertionError("listing read a body"),
    ):
        tree = verification_file_tree(trial, tmp_path)
    entries = {row["path"]: row for row in tree}
    assert "agent/private.txt" not in entries
    assert "config.json" not in entries
    assert "result.json/private.txt" not in entries
    assert entries["verifier/result.xml"]["previewable"]
    assert entries["verifier/report.markdown"]["preview_kind"] == "text"
    assert not entries["verifier/unknown.bin"]["previewable"]
    large = read_verification_file(trial, tmp_path, entries["verifier/large.txt"]["id"])
    assert large["truncated"] is True
    assert large["content"] == "x" * (TEXT_PREVIEW_LIMIT - 1)
    with pytest.raises(ValueError, match="unknown verification file"):
        read_verification_file(trial, tmp_path, "../config.json")
    attachment = read_verification_file(
        trial, tmp_path, entries["verifier/unknown.bin"]["id"], download=True
    )
    with (trial / "verifier/unknown.bin").open("ab") as handle:
        handle.write(b"appended after opening")
    assert attachment.content == b"\xff"


def test_link_replacement_cannot_reuse_a_file_id(tmp_path):
    trial = tmp_path / "trial"
    (trial / "verifier").mkdir(parents=True)
    file = trial / "verifier/log.txt"
    file.write_text("owned")
    file_id = verification_file_tree(trial, tmp_path)[1]["id"]
    external = tmp_path / "secret.txt"
    external.write_text("external")
    file.unlink()
    try:
        file.symlink_to(external)
    except OSError:
        pytest.skip("symlink creation unavailable")
    with pytest.raises(ValueError, match="unknown verification file"):
        read_verification_file(trial, tmp_path, file_id)


def test_raster_previews_and_download_limits_are_explicit(tmp_path):
    trial = tmp_path / "trial"
    (trial / "artifacts").mkdir(parents=True)
    (trial / "artifacts/image.png").write_bytes(b"\x89PNG\r\n")
    (trial / "artifacts/page.svg").write_text('<svg onload="unsafe()"/>')
    with (trial / "artifacts/large.xlsx").open("wb") as handle:
        handle.truncate(ARTIFACT_DOWNLOAD_MAX_BYTES + 1)
    rows = {row["path"]: row for row in verification_file_tree(trial, tmp_path)}
    raster = rows["artifacts/image.png"]
    image = read_verification_file(trial, tmp_path, raster["id"])
    assert image.media_type == "image/png"
    assert image.content == b"\x89PNG\r\n"
    svg = rows["artifacts/page.svg"]
    assert svg["preview_kind"] == "svg"
    assert read_verification_file(trial, tmp_path, svg["id"])["content"].startswith(
        "<svg"
    )
    binary = rows["artifacts/large.xlsx"]
    assert not binary["previewable"] and not binary["downloadable"]
    with pytest.raises(ValueError, match="exceeds"):
        read_verification_file(trial, tmp_path, binary["id"], download=True)


def test_verification_raw_preview_serves_html_svg_and_assets_with_strict_csp(
    tmp_path,
):
    trial = tmp_path / "jobs/job/trial"
    write_evidence_trial(trial, result={"verifier_result": {"rewards": {"reward": 1}}})
    (trial / "artifacts/site").mkdir(parents=True)
    (trial / "artifacts/site/index.html").write_text(
        '<!doctype html><script src="./app.js"></script>', encoding="utf-8"
    )
    (trial / "artifacts/site/opaque.bin").write_bytes(b"opaque")
    (trial / "artifacts/site/app.js").write_text("console.log('ok');", encoding="utf-8")
    (trial / "artifacts/anim.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4"/></svg>',
        encoding="utf-8",
    )
    (trial / "verifier/artifact_images").mkdir(parents=True)
    (trial / "verifier/artifact_images/preview.webp").write_bytes(
        b"RIFF\x10\x00\x00\x00WEBPVP8 \x00\x00\x00\x00"
    )
    store = open_workspace_state(str(tmp_path / "workspace"))
    runtime = ServeRuntime(
        store,
        ToolConfig(
            workspace_root=str(tmp_path / "workspace"),
            harbor_mounts=(HarborMount(id="jobs", path=str(tmp_path / "jobs")),),
        ),
    )
    runtime.catalog.reconcile()
    key = runtime.catalog.query(CatalogQuery()).items[0].source_key
    server = LocalHTTPServer(("127.0.0.1", 0), make_handler(runtime))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
        try:
            conn.request("GET", path, headers=headers or {})
            resp = conn.getresponse()
            return (
                resp.status,
                {k.lower(): v for k, v in resp.getheaders()},
                resp.read(),
            )
        finally:
            conn.close()

    try:
        status, _, body = request(f"/api/verification-files/{key}")
        assert status == 200
        rows = {row["path"]: row for row in json.loads(body)["tree"]}
        assert rows["artifacts/site/index.html"]["preview_kind"] == "html"
        assert rows["artifacts/anim.svg"]["preview_kind"] == "svg"
        assert rows["verifier/artifact_images/preview.webp"]["preview_kind"] == "image"

        status, headers, body = request(
            f"/api/verification-files/{key}/raw/artifacts/site/index.html"
        )
        assert status == 200
        assert headers["content-type"].startswith("text/html")
        assert "sandbox allow-scripts" in headers["content-security-policy"]
        assert "allow-same-origin" not in headers["content-security-policy"]
        assert headers["content-disposition"].startswith("inline")

        status, headers, _ = request(
            f"/api/verification-files/{key}/raw/artifacts/site/app.js"
        )
        assert status == 200
        assert headers["content-type"].startswith("application/javascript")

        status, headers, _ = request(
            f"/api/verification-files/{key}/raw/artifacts/anim.svg"
        )
        assert status == 200
        assert headers["content-type"] == "image/svg+xml"
        assert headers["content-security-policy"].startswith(
            "sandbox; default-src 'none'"
        )

        # Rejects ?download=true, omits CORS on /raw/, and rejects disallowed roots
        status, headers, _ = request(
            f"/api/verification-files/{key}/raw/artifacts/site/app.js",
            headers={"Origin": "null"},
        )
        assert status == 200
        assert "access-control-allow-origin" not in headers

        # HTML items expose directory-scoped capability preview_url
        html_entry = rows["artifacts/site/index.html"]
        preview_url = html_entry["preview_url"]
        assert preview_url.startswith("/api/media-preview/")
        assert preview_url.endswith("/index.html")
        assert "preview_url" not in rows["artifacts/anim.svg"]
        token = preview_url.split("/")[3]

        status, headers, body = request(
            f"/api/media-preview/{token}/app.js", headers={"Origin": "null"}
        )
        assert status == 200
        assert b"console.log('ok')" in body
        assert headers.get("access-control-allow-origin") == "null"
        assert "access-control-allow-credentials" not in headers
        assert headers.get("vary") == "Origin"

        status, headers, _ = request(
            f"/api/media-preview/{token}/app.js",
            headers={"Origin": "https://evil.example"},
        )
        assert status == 200
        assert "access-control-allow-origin" not in headers

        # Scoped token cannot escape artifacts/site/ into sibling or verifier files
        assert (
            request(f"/api/verification-files/{key}/raw/artifacts/site/opaque.bin")[0]
            == 404
        )
        assert request(f"/api/media-preview/{token}/opaque.bin")[0] == 404
        assert request(f"/api/media-preview/{token}/../anim.svg")[0] == 404
        assert request(f"/api/media-preview/{token}/../result.json")[0] == 404
        assert request(f"/api/media-preview/{token}/verifier/score.json")[0] == 404
        assert request("/api/media-preview/invalid-token-000000000000/app.js")[0] == 404
        assert request(f"/api/media-preview/{token}/index.html?download=true")[0] == 400

        assert (
            request(
                f"/api/verification-files/{key}/raw/artifacts/anim.svg?download=true"
            )[0]
            == 400
        )
        assert request(f"/api/verification-files/{key}/raw/result.json")[0] == 404
        assert (
            request(f"/api/verification-files/{key}/raw/verifier/../result.json")[0]
            == 404
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        runtime.close()
        store.close()


def test_task_raw_preview_route_and_guest_visibility_preserve_preview_kind(tmp_path):
    from tests.peval.test_harbor_evidence import write_task

    dataset_dir = tmp_path / "ds"
    task_dir = dataset_dir / "media-task"
    write_task(task_dir, "org/media-task")
    (task_dir / "assets").mkdir()
    (task_dir / "assets/sample.png").write_bytes(
        b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
        b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
        b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
    )
    (task_dir / "assets/anim.svg").write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle r="8"/></svg>',
        encoding="utf-8",
    )
    (task_dir / "assets/page.html").write_text(
        '<!doctype html><script src="./script.js"></script>', encoding="utf-8"
    )
    (task_dir / "assets/script.js").write_text("window.__ok = true;", encoding="utf-8")
    (task_dir / "root.html").write_text(
        "<!doctype html><h1>root</h1>", encoding="utf-8"
    )
    (task_dir / "tests").mkdir(exist_ok=True)
    (task_dir / "tests/secret_gt.json").write_text('{"gt": 1}', encoding="utf-8")

    store = open_workspace_state(str(tmp_path / "workspace"))
    runtime = ServeRuntime(
        store,
        ToolConfig(
            workspace_root=str(tmp_path / "workspace"),
            harbor_datasets=(HarborDataset(id="ds", path=str(dataset_dir)),),
        ),
    )
    server = LocalHTTPServer(
        ("127.0.0.1", 0), make_handler(runtime, access=ServeAccess("secret"))
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
        try:
            conn.request("GET", path, headers=headers or {})
            resp = conn.getresponse()
            return (
                resp.status,
                {k.lower(): v for k, v in resp.getheaders()},
                resp.read(),
            )
        finally:
            conn.close()

    try:
        # Guest visibility retains preview_kind for media files
        status, _, body = request("/api/harbor/datasets/ds/tasks/media-task")
        assert status == 200
        tree = {row["path"]: row for row in json.loads(body)["tree"]}
        assert tree["assets/sample.png"]["preview_kind"] == "image"
        assert tree["assets/sample.png"]["previewable"] is True
        assert tree["assets/sample.png"]["editable"] is False
        assert tree["assets/anim.svg"]["preview_kind"] == "svg"
        assert tree["assets/page.html"]["preview_kind"] == "html"

        # Raw routes serve with strict CSP and reject ?download=true
        status, headers, _ = request(
            "/api/harbor/datasets/ds/tasks/media-task/raw/assets/page.html"
        )
        assert status == 200
        assert "sandbox allow-scripts" in headers["content-security-policy"]
        assert "allow-same-origin" not in headers["content-security-policy"]
        assert headers["content-disposition"].startswith("inline")

        status, headers, _ = request(
            "/api/harbor/datasets/ds/tasks/media-task/raw/assets/anim.svg"
        )
        assert status == 200
        assert headers["content-type"] == "image/svg+xml"
        assert headers["content-security-policy"].startswith(
            "sandbox; default-src 'none'"
        )

        # /raw/ never grants cross-origin reads even for Origin: null
        status, headers, _ = request(
            "/api/harbor/datasets/ds/tasks/media-task/raw/assets/script.js",
            headers={"Origin": "null"},
        )
        assert status == 200
        assert "access-control-allow-origin" not in headers

        # Scoped capability URL grants Origin: null only within the HTML's directory
        assets_preview = tree["assets/page.html"]["preview_url"]
        assert assets_preview.startswith("/api/media-preview/")
        assets_token = assets_preview.split("/")[3]

        status, headers, _ = request(
            f"/api/media-preview/{assets_token}/script.js",
            headers={"Origin": "null"},
        )
        assert status == 200
        assert headers.get("access-control-allow-origin") == "null"
        assert "access-control-allow-credentials" not in headers
        assert headers.get("vary") == "Origin"

        status, headers, _ = request(
            f"/api/media-preview/{assets_token}/script.js",
            headers={"Origin": "https://evil.example"},
        )
        assert status == 200
        assert "access-control-allow-origin" not in headers

        # Task-root HTML preview cannot read tests/ ground truth
        root_preview = tree["root.html"]["preview_url"]
        root_token = root_preview.split("/")[3]
        assert (
            request(f"/api/media-preview/{root_token}/tests/secret_gt.json")[0] == 404
        )
        assert (
            request(f"/api/media-preview/{assets_token}/../tests/secret_gt.json")[0]
            == 404
        )

        status, _, _ = request(
            "/api/harbor/datasets/ds/tasks/media-task/raw/assets/sample.png?download=true"
        )
        assert status == 400
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        runtime.close()
        store.close()


@pytest.mark.skipif(os.name != "nt", reason="Windows junction")
def test_junction_is_not_traversed(tmp_path):
    import subprocess

    trial = tmp_path / "trial"
    trial.mkdir()
    external = tmp_path / "external"
    external.mkdir()
    (external / "secret.txt").write_text("external")
    junction = trial / "verifier"
    subprocess.run(
        ["cmd", "/c", "mklink", "/J", str(junction), str(external)],
        check=True,
        capture_output=True,
    )
    try:
        assert verification_file_tree(trial, tmp_path) == []
    finally:
        junction.rmdir()
    assert (external / "secret.txt").read_text() == "external"


def test_trial_location_does_not_resolve_datasets_and_keeps_step_scope(tmp_path):
    trial = tmp_path / "jobs/job/trial"
    write_evidence_trial(trial)
    step = trial / "steps/collect"
    (step / "verifier").mkdir(parents=True)
    (step / "verifier/reward.txt").write_text("0")
    (trial / "steps/other/verifier").mkdir(parents=True)
    (trial / "steps/other/verifier/reward.txt").write_text("1")
    (trial / "verifier").mkdir()
    (trial / "verifier/reward.txt").write_text("2")
    store = open_workspace_state(str(tmp_path / "workspace"))
    config = ToolConfig(
        harbor_mounts=(
            HarborMount(
                id="jobs", path=str(tmp_path / "jobs"), dataset_ids=("missing",)
            ),
        ),
        harbor_datasets=(
            HarborDataset(
                id="missing", path=str(tmp_path / "deleted"), format="workbuddy.v1"
            ),
        ),
    )
    try:
        with patch(
            "psycheval.state.workspace_sources.resolve_harbor_datasets_for_mount",
            side_effect=AssertionError("resolved a Task"),
        ):
            location = WorkspaceSources(store, config).verification_file_location(
                "harbor/jobs/job/trial/steps/collect"
            )
        assert location == (step, tmp_path / "jobs")
        tree = verification_file_tree(*location)
        assert [row["path"] for row in tree] == ["verifier", "verifier/reward.txt"]
        assert read_verification_file(*location, tree[1]["id"])["content"] == "0"
    finally:
        store.close()


def test_verification_archive_contains_only_the_selected_step(tmp_path):
    from tests.peval.test_harbor_trials import completed_result, write_trial

    jobs = tmp_path / "jobs"
    trial = jobs / "job/multi"
    result = completed_result()
    result["step_results"] = [{"step_name": name} for name in ("collect", "other")]
    write_trial(trial, result=result)
    (trial / "agent/trajectory.json").unlink()
    for name in ("collect", "other"):
        step = trial / "steps" / name
        write_trial(step)
        (step / "verifier").mkdir()
        (step / "verifier/output.txt").write_text(name)
    store = open_workspace_state(str(tmp_path / "workspace"))
    runtime = ServeRuntime(
        store, ToolConfig(harbor_mounts=(HarborMount(id="jobs", path=str(jobs)),))
    )
    try:
        rows = runtime.catalog.query(CatalogQuery(state="all")).items
        selected = next(
            row for row in rows if row.to_dict().get("step_name") == "collect"
        )
        with TestClient(make_handler(runtime)) as client:
            response = client.get(
                f"/api/verification-files/{selected.source_key}/archive.zip"
            )
        assert response.is_success, response.text
        assert (
            "multi-collect-verification.zip" in response.headers["Content-Disposition"]
        )
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            assert archive.namelist() == ["verifier/", "verifier/output.txt"]
            assert archive.read("verifier/output.txt") == b"collect"
    finally:
        runtime.close()
        store.close()


@pytest.mark.parametrize("password", [None, "secret"])
def test_guest_and_admin_http_read_share_the_same_files(
    tmp_path, password, monkeypatch
):
    trial = tmp_path / "jobs/job/trial"
    write_evidence_trial(trial, result={"verifier_result": {"rewards": {"reward": 0}}})
    (trial / "verifier").mkdir()
    (trial / "verifier/reward.json").write_text('{"reward":0}')
    (trial / "exception.txt").write_text("Recorded failure details")
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as zipped:
        zipped.writestr("content", b"plain text" * 100)
    damaged = bytearray(archive.getvalue())
    damaged[30 + len("content")] = 7
    (trial / "verifier/damaged.xlsx").write_bytes(damaged)
    monkeypatch.setenv("FIXTURE_API_KEY", "known-credential-12345")
    secret = "sk-abcdefghijklmnop1234"
    (trial / "verifier/private.json").write_text(
        json.dumps(
            {
                "reward": 0,
                "apiKey": "arbitrary-password",
                "log": f"{secret} Bearer abc-def known-credential-12345",
            }
        )
    )
    store = open_workspace_state(str(tmp_path / "workspace"))
    runtime = ServeRuntime(
        store,
        ToolConfig(
            workspace_root=str(tmp_path / "workspace"),
            harbor_mounts=(HarborMount(id="jobs", path=str(tmp_path / "jobs")),),
        ),
    )
    runtime.catalog.reconcile()
    key = runtime.catalog.query(CatalogQuery()).items[0].source_key
    server = LocalHTTPServer(
        ("127.0.0.1", 0), make_handler(runtime, access=ServeAccess(password))
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    def request(path, method="GET"):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port)
        try:
            connection.request(method, path)
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    try:
        status, _, body = request(f"/api/verification-files/{key}")
        assert status == 200
        tree = json.loads(body)["tree"]
        damaged_row = next(
            row for row in tree if row["path"] == "verifier/damaged.xlsx"
        )
        archive_url = f"/api/verification-files/{key}/archive.zip"
        if password:
            assert request(archive_url)[0] == 403
            assert (
                request(
                    f"/api/verification-files/{key}/{damaged_row['id']}?download=true"
                )[0]
                == 403
            )
            runtime.set_config(
                runtime.config.validated_update(
                    file_downloads=FileDownloadPolicy(guest=True)
                )
            )
        failed, _, message = request(
            f"/api/verification-files/{key}/{damaged_row['id']}?download=true"
        )
        assert failed == 422
        assert b"cannot be inspected" in message
        assert (trial / "verifier/damaged.xlsx").read_bytes() == damaged
        row = next(row for row in tree if row["path"] == "verifier/reward.json")
        path = f"/api/verification-files/{key}/{row['id']}"
        status, _, body = request(path)
        assert status == 200
        assert json.loads(body)["content"] == '{"reward":0}'
        status, headers, body = request(path + "?download=true")
        assert status == 200 and body == b'{"reward":0}'
        assert headers["content-security-policy"] == "sandbox"
        assert headers["content-disposition"].startswith("attachment;")
        assert headers["cache-control"] == "no-store"
        assert headers["x-content-type-options"] == "nosniff"
        from psycheval.serve import verification

        read_file = verification.read_verification_file

        def hostile_filename(*args, **kwargs):
            content = read_file(*args, **kwargs)
            return replace(content, filename='report"\r\nX-Evil.md')

        with monkeypatch.context() as patcher:
            patcher.setattr(verification, "read_verification_file", hostile_filename)
            status, headers, body = request(path + "?download=true")
        assert status == 200 and body == b'{"reward":0}'
        assert 'filename="report___X-Evil.md"' in headers["content-disposition"]
        assert "x-evil" not in headers
        assert request(path, "PUT")[0] == 405
        assert request(f"/api/verification-files/{key}/{'0' * 24}")[0] == 404
        protected = next(row for row in tree if row["path"] == "verifier/private.json")
        for suffix in ("", "?download=true"):
            status, _, body = request(
                f"/api/verification-files/{key}/{protected['id']}{suffix}"
            )
            assert status == 200
            assert all(
                value.encode() not in body
                for value in (
                    secret,
                    "arbitrary-password",
                    "abc-def",
                    "known-credential-12345",
                )
            )
        assert secret in (trial / "verifier/private.json").read_text()
        assert request(archive_url)[0] == 422
        (trial / "verifier/damaged.xlsx").unlink()
        status, headers, body = request(archive_url)
        assert status == 200 and headers["content-type"] == "application/zip"
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            assert (
                archive.read("verifier/private.json")
                == request(
                    f"/api/verification-files/{key}/{protected['id']}?download=true"
                )[2]
            )
            assert archive.read("verifier/reward.json") == b'{"reward":0}'
            assert not any(name.startswith("agent/") for name in archive.namelist())
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
        runtime.close()
        store.close()


def test_task_archive_permissions_apply_to_existing_sessions_and_survive_reload(
    tmp_path,
):
    task = tmp_path / "dataset/one"
    write_task(task, "org/one")
    binary = task / "tests/样例.bin"
    binary.write_bytes(b"\x00\xff\x01")
    (task / " leading.md").write_text("spaced", encoding="utf-8")
    (task / "__pycache__").mkdir()
    (task / "__pycache__/internal.pyc").write_bytes(b"private")
    (task / ".peval-private").mkdir()
    (task / ".peval-private/control").write_bytes(b"private")
    (tmp_path / "peval.toml").write_text(
        '[[harbor.datasets]]\nid="ds"\npath="dataset"\n'
    )
    store = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(store, load_config(workspace_root=tmp_path))
    access = ServeAccess("admin-secret", annotator_password="ann-secret")
    app = make_handler(runtime, access=access)
    base = "/api/harbor/datasets/ds/tasks/one"
    file_url = f"{base}/files/tests/样例.bin?download=true"
    origin = {"Origin": "http://testserver"}
    try:
        with TestClient(app) as guest, TestClient(app) as ann, TestClient(app) as admin:
            for client, identity in (
                (
                    ann,
                    {"role": "annotator", "password": "ann-secret", "user_id": "alice"},
                ),
                (admin, {"password": "admin-secret"}),
            ):
                assert client.post(
                    "/api/session", json=identity, headers=origin
                ).is_success
                assert client.get(base).json()["can_download_files"]
                response = client.get(file_url)
                assert response.content == binary.read_bytes()
                assert (
                    "filename*=UTF-8''%E6%A0%B7%E4%BE%8B.bin"
                    in response.headers["Content-Disposition"]
                )
                package = client.get(base + "/archive.zip")
                with zipfile.ZipFile(io.BytesIO(package.content)) as archive:
                    assert archive.read("tests/样例.bin") == response.content
                    assert (
                        archive.read("task.toml") == (task / "task.toml").read_bytes()
                    )
                    assert not any("__pycache__" in name for name in archive.namelist())
                    assert not any(
                        ".peval-private" in name for name in archive.namelist()
                    )

            for url in (file_url, base + "/archive.zip"):
                assert guest.get(url).status_code == 403
            assert guest.get(base + "/raw/tests/样例.bin").status_code == 404
            assert (
                guest.get("/api/judge/source/prompt/rubric?download=true").status_code
                == 403
            )
            denied_detail = guest.get(base)
            assert denied_detail.json()["can_download_files"] is False
            assert guest.get(base + "/files/instruction.md").is_success
            assert (
                guest.get(base + "/files/%20leading.md").json()["content"] == "spaced"
            )
            revision = admin.get("/api/config").headers["ETag"]
            headers = {**origin, "If-Match": revision}
            policy = {"admin": False, "annotator": False, "guest": True}
            for client in (guest, ann):
                assert (
                    client.patch(
                        "/api/config", headers=headers, json={"file_downloads": policy}
                    ).status_code
                    == 403
                )
            assert (
                admin.patch(
                    "/api/config",
                    headers=headers,
                    json={"file_downloads": {"guest": True}},
                ).status_code
                == 422
            )
            saved = admin.patch(
                "/api/config", headers=headers, json={"file_downloads": policy}
            )
            assert saved.json()["file_downloads"] == policy
            assert guest.get(base).headers["ETag"] != denied_detail.headers["ETag"]
            assert (
                admin.patch(
                    "/api/config", headers=headers, json={"file_downloads": policy}
                ).status_code
                == 412
            )
            assert (
                load_config(workspace_root=tmp_path).file_downloads.model_dump()
                == policy
            )
            for url in (file_url, base + "/archive.zip"):
                assert guest.get(url).is_success
                assert ann.get(url).status_code == admin.get(url).status_code == 403
            assert admin.get("/api/config").is_success

            with binary.open("wb") as handle:
                handle.truncate(ARTIFACT_DOWNLOAD_MAX_BYTES + 1)
            for url in (file_url, base + "/archive.zip"):
                response = guest.get(url)
                assert (
                    response.status_code == 413
                    and "32 MiB" in response.json()["detail"]
                )
                assert "Content-Disposition" not in response.headers
    finally:
        runtime.close()
        store.close()

    store = open_workspace_state(str(tmp_path))
    restarted = ServeRuntime(store, load_config(workspace_root=tmp_path))
    try:
        with TestClient(
            make_handler(restarted, access=ServeAccess("admin-secret"))
        ) as client:
            assert client.get(base).json()["can_download_files"]
            assert client.get(base + "/files/instruction.md?download=true").is_success
    finally:
        restarted.close()
        store.close()


def test_zip_size_boundary_and_failure_close_the_temporary_file(monkeypatch):
    from psycheval.serve import file_downloads
    from psycheval.serve.api_http import ProblemException

    monkeypatch.setattr(file_downloads, "ARCHIVE_MAX_BYTES", 6)
    entries = [{"kind": "file", "path": name, "size": 3} for name in ("one", "two")]

    def read_member(name, size):
        return name.encode()

    def missing_member(name, size):
        raise FileNotFoundError(name)

    buffer = io.BytesIO()
    monkeypatch.setattr(file_downloads.tempfile, "TemporaryFile", lambda: buffer)
    result = file_downloads.zip_download("both.zip", lambda: entries, read_member)
    with zipfile.ZipFile(buffer) as archive:
        assert archive.read("two") == b"two"
    monkeypatch.setattr(file_downloads.tempfile, "TemporaryFile", io.BytesIO)
    second = file_downloads.zip_download("second.zip", lambda: [], read_member)
    with pytest.raises(ProblemException) as busy:
        file_downloads.zip_download("third.zip", lambda: [], read_member)
    assert busy.value.status == 503
    result.close()
    second.close()
    monkeypatch.setattr(file_downloads.tempfile, "TemporaryFile", lambda: buffer)

    def unexpected_read(*args):
        pytest.fail("rejected metadata should not read file contents")

    monkeypatch.setattr(file_downloads, "FILE_TREE_ENTRY_LIMIT", 2)
    for fail_entries, reader, exception in (
        (
            [*entries, {"kind": "directory", "path": "dir"}],
            unexpected_read,
            ProblemException,
        ),
        (
            [{"kind": "file", "path": "large", "size": 7}],
            unexpected_read,
            ProblemException,
        ),
        (
            [*entries, {"kind": "file", "path": "extra", "size": 1}],
            read_member,
            ProblemException,
        ),
        (entries, missing_member, FileNotFoundError),
    ):
        buffer = io.BytesIO()
        with pytest.raises(exception):
            file_downloads.zip_download("failed.zip", lambda: fail_entries, reader)
        assert buffer.closed == (exception is FileNotFoundError)


def test_verification_file_reads_succeed_concurrently_during_catalog_reconciles(
    tmp_path,
):
    from tests.peval.test_harbor_evidence import write_evidence_trial, write_task

    dataset_dir = tmp_path / "ds"
    write_task(dataset_dir / "t1", "org/t1")
    jobs_dir = tmp_path / "jobs"
    trial = jobs_dir / "job-1/trial-1"
    write_evidence_trial(
        trial,
        config_task={"path": str(dataset_dir / "t1")},
        result={"task_name": "org/t1", "verifier_result": {"rewards": {"reward": 1.0}}},
    )
    (trial / "verifier").mkdir(parents=True, exist_ok=True)
    (trial / "verifier/reward.json").write_text('{"reward":1}', encoding="utf-8")
    workspace_dir = tmp_path / "workspace"
    store = open_workspace_state(str(workspace_dir))
    runtime = ServeRuntime(
        store,
        ToolConfig(
            workspace_root=str(workspace_dir),
            harbor_datasets=(HarborDataset(id="ds", path=str(dataset_dir)),),
            harbor_mounts=(
                HarborMount(id="jobs", path=str(jobs_dir), dataset_ids=("ds",)),
            ),
        ),
    )
    assert runtime.catalog._keeper_connection is not None
    server = LocalHTTPServer(
        ("127.0.0.1", 0), make_handler(runtime, access=ServeAccess(None))
    )
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    def request_get(path: str) -> tuple[int, bytes]:
        conn = http.client.HTTPConnection("127.0.0.1", server.server_port)
        try:
            conn.request("GET", path)
            resp = conn.getresponse()
            return resp.status, resp.read()
        finally:
            conn.close()

    try:
        status, body = request_get("/api/catalog")
        assert status == 200
        key = json.loads(body)["items"][0]["source_key"]
        status, tree_body = request_get(f"/api/verification-files/{key}")
        assert status == 200
        tree = json.loads(tree_body)["tree"]
        reward_row = next(row for row in tree if row["path"] == "verifier/reward.json")
        verify_path = f"/api/verification-files/{key}/{reward_row['id']}"
        source_ref = str(runtime.catalog.row_for_key(key)["source_ref"])

        stop = threading.Event()
        failures: list[str] = []

        def http_reader() -> None:
            while not stop.is_set():
                code, raw = request_get(verify_path)
                if code != 200 or json.loads(raw).get("content") != '{"reward":1}':
                    failures.append(f"unexpected {code}: {raw[:120]!r}")
                    stop.set()
                    return

        readers = [threading.Thread(target=http_reader, daemon=True) for _ in range(3)]
        for reader in readers:
            reader.start()
        try:
            for idx in range(6):
                if stop.is_set():
                    break
                if idx % 2 == 0:
                    runtime.catalog.reconcile()
                else:
                    runtime.mutate_sources(
                        "source-comments", [key], [source_ref], lambda: None
                    )
        finally:
            stop.set()
            for reader in readers:
                reader.join(timeout=5)
        assert failures == []
    finally:
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=5)
        runtime.close()
        store.close()
