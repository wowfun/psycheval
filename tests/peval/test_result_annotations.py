"""Trial result annotations across the review API, catalog and exports."""

import json

import pytest
from fastapi.testclient import TestClient

from psycheval.config import load_config
from psycheval.serve import ServeAccess, ServeRuntime
from psycheval.serve.api import create_app
from psycheval.state import CatalogQuery, open_workspace_state
from tests.peval.comment_support import setup_review_workspace, xlsx_shared_text
from tests.peval.serve_state_support import wait_catalog_operation


@pytest.mark.parametrize(
    "values",
    [["ok"] * 4097, ["q" * 65537], ["x" * 65536] * 17],
    ids=["count", "value", "aggregate"],
)
def test_review_filters_bound_work_before_deduplication(values):
    from pydantic import TypeAdapter

    from psycheval.serve.api_models import ReviewFilters
    from psycheval.state.catalog_queries import parse_review_filters

    filters = {"item:" + "a" * 32: values}
    for validate in (parse_review_filters, TypeAdapter(ReviewFilters).validate_python):
        with pytest.raises(ValueError):
            validate(filters)


@pytest.fixture
def result_review_workspace(tmp_path):
    from shutil import copytree

    _, _, jobs, trial = setup_review_workspace(tmp_path)
    score = trial / "verifier" / "score.json"
    score.parent.mkdir(exist_ok=True)
    verdicts = [
        {"item_id": "answer", "status": "fail", "score": 0},
        {
            "item_id": "llm:answer",
            "judge_name": "llm_judge",
            "status": "pass",
            "score": 1,
        },
    ]
    score.write_text(json.dumps({"overall": 0.5, "verdicts": verdicts}))
    copytree(trial, jobs / trial.parent.name / "second")
    runtime = ServeRuntime(
        open_workspace_state(str(tmp_path)), load_config(workspace_root=tmp_path)
    )
    try:
        runtime.catalog.reconcile()
        app = create_app(
            runtime, ServeAccess("admin-secret", annotator_password="ann-secret")
        )
        origin = {"Origin": "http://testserver"}
        with (
            TestClient(app, headers=origin) as admin,
            TestClient(app, headers=origin) as ann,
            TestClient(app) as guest,
        ):
            assert admin.post(
                "/api/session", json={"password": "admin-secret"}
            ).is_success
            assert ann.post(
                "/api/session",
                json={
                    "role": "annotator",
                    "user_id": "alice",
                    "password": "ann-secret",
                },
            ).is_success
            yield runtime, trial, verdicts, admin, ann, guest
    finally:
        runtime.close()


@pytest.mark.parametrize("change_definition", [False, True])
def test_background_fill_rechecks_the_definition_after_intervening_writes(
    result_review_workspace, monkeypatch, change_definition
):
    runtime, _, _, admin, _, _ = result_review_workspace
    scope = {"query": {"flattened": True}, "selected": []}
    col = admin.patch(
        "/api/trial-columns",
        json={
            "previous": None,
            "column": {"key": "Progress", "granularity": "item", "type": "number"},
        },
    ).json()["trial_columns"][0]
    monkeypatch.setattr("psycheval.serve.result_annotations.FILL_SOURCE_BATCH_SIZE", 1)
    mutate = runtime.catalog.mutate_sources

    def intervening_write(refs, action):
        result = mutate(refs, action)
        if change_definition:
            from psycheval.state.task_columns import TrialColumns

            columns = TrialColumns(runtime.store.paths.root)
            mutate(
                refs, lambda: columns.update(col, {**col, "annotator_editable": True})
            )
        else:
            mutate(refs, lambda: None)
        return result

    monkeypatch.setattr(runtime.catalog, "mutate_sources", intervening_write)
    response = admin.post(
        "/api/trial-columns/fill",
        json={
            **scope,
            "column": col["id"],
            "granularity": "item",
            "value": 0,
            "selection_only": False,
            "generation": runtime.catalog.generation,
        },
    )
    assert response.status_code == 202
    wait_catalog_operation(runtime.catalog, response.json()["id"])
    status = admin.get(response.headers["location"]).json()
    assert status["state"] == "succeeded", status
    outcome = status["successes"][0]["result"]
    if change_definition:
        assert outcome["changed"] == 2 and outcome["stopped"]
        assert outcome["processed_sources"] == outcome["remaining_sources"] == 1
    else:
        assert outcome == {"changed": 4, "failures": []}
    visible = admin.get("/api/catalog?flattened=true").json()["items"]
    assert (
        sum(
            col["id"] in row["scoring_result"]["values"]
            for row in visible
            if row["scoring_result"]
        )
        == outcome["changed"]
    )


def test_review_admin_routes_reject_non_admins_and_invalid_targets(
    result_review_workspace,
):
    runtime, _, _, admin, ann, guest = result_review_workspace
    headers = {"Origin": "http://testserver"}
    base = "/api/trial-columns"
    column = {"key": "Flag", "granularity": "trial", "type": "number", "options": []}
    fill = {
        "query": {},
        "generation": runtime.catalog.generation,
        "column": "0" * 32,
        "selection_only": False,
        "granularity": "trial",
        "value": 1,
    }
    for client in (ann, guest):
        assert (
            client.patch(
                base, headers=headers, json={"previous": None, "column": column}
            ).status_code
            == 403
        )
        assert (
            client.post(
                base + "/targets", headers=headers, json={"query": {}}
            ).status_code
            == 403
        )
        assert (
            client.post(base + "/fill", headers=headers, json=fill).status_code == 403
        )
    assert (
        admin.post(
            base + "/targets", json={"query": {"sort": "result_score"}}
        ).status_code
        == 400
    )
    assert admin.post(base + "/fill", json={**fill, "value": None}).status_code == 422
    assert admin.post(base + "/fill", json=fill).status_code == 409
    assert admin.post(base + "/fill", json={**fill, "generation": 0}).status_code == 409


def test_review_comment_revisions_and_corrupt_overlay(
    tmp_path, result_review_workspace
):
    from psycheval.state.comments import ResultAnnotations

    runtime, _, _, admin, ann, guest = result_review_workspace
    row = next(
        item
        for item in guest.get("/api/catalog?flattened=true").json()["items"]
        if item["scoring_result"]
    )
    source = row["source_key"]
    base = f"/api/result-annotations/{source}"
    thread = base + "/items/rule:answer/comments"
    original = ann.post(thread, json={"body": "Original"}).json()["comments"][0]
    url = thread + "/" + original["id"]
    headers = {"If-Match": f'"{original["revision"]}"'}
    updated = ann.patch(url, headers=headers, json={"body": "Edited"}).json()[
        "comments"
    ][0]
    assert updated["body"] == "Edited" and updated["revision"] != original["revision"]
    assert admin.delete(url, headers=headers).status_code == 412
    assert (
        ann.delete(url, headers={"If-Match": f'"{updated["revision"]}"'}).json()[
            "comments"
        ]
        == []
    )
    assert guest.get(base).json()["result_comment_count"] == 0
    overlay = ResultAnnotations(
        tmp_path, runtime.catalog.row_for_key(source)["source_ref"]
    )
    overlay.path.parent.mkdir(parents=True, exist_ok=True)
    overlay.path.write_text("{")
    runtime.catalog.reconcile()
    assert guest.get(base).json()["annotation_error"]
    tree_url = f"/api/verification-files/{source}"
    score_id = next(
        node["id"]
        for node in guest.get(tree_url).json()["tree"]
        if node["path"] == "verifier/score.json"
    )
    assert "review" not in guest.get(f"{tree_url}/{score_id}").json()
    assert ann.post(thread, json={"body": "No overwrite"}).status_code == 400
    assert overlay.path.read_text() == "{"


@pytest.fixture
def review_sources(result_review_workspace):
    _, trial, _, admin, _, _ = result_review_workspace
    rows = admin.get("/api/catalog?flattened=true").json()["items"]
    scored = [row for row in rows if row["scoring_result"]]
    assert len(scored) == 4
    assert [r["scoring_result"]["key"] for r in scored[:2]] == [
        "rule:answer",
        "rubric:answer",
    ]
    source = next(
        row["source_key"]
        for row in scored
        if row["source_ref"].endswith("/" + trial.name)
    )
    other_source = next(
        row["source_key"] for row in scored if row["source_key"] != source
    )
    return source, other_source


def test_preview_links_review_comments_with_permissions_and_revisions(
    result_review_workspace, review_sources
):
    _, _, _, _, ann, guest = result_review_workspace
    source, _ = review_sources
    origin = {"Origin": "http://testserver"}
    base = f"/api/result-annotations/{source}"
    endpoint = base + "/items/rule:answer/comments"
    before = guest.get(base).json()
    change = ann.post(endpoint, json={"body": "Check the evidence"}).json()
    comment = change["comments"][0]
    assert guest.get("/api/catalog?flattened=typo").status_code == 400
    tree_url = f"/api/verification-files/{source}"
    score_id = next(
        node["id"]
        for node in guest.get(tree_url).json()["tree"]
        if node["path"] == "verifier/score.json"
    )
    preview = guest.get(f"{tree_url}/{score_id}").json()
    assert not {"review", "trial_columns", "scoring_results"} & preview.keys()
    review = guest.get(base).json()
    assert before["generation"] + 1 == change["generation"] == review["generation"]
    assert preview["result_keys"] == {
        str(row["index"]): row["key"] for row in review["scoring_results"]
    }
    assert review["scoring_results"][0]["comments"] == [comment]
    assert all("search_text" not in row for row in review["scoring_results"])
    assert guest.post(endpoint, headers=origin, json={"body": "no"}).status_code == 403
    assert (
        ann.patch(
            endpoint + "/" + comment["id"],
            headers={"If-Match": '"stale"'},
            json={"body": "stale"},
        ).status_code
        == 412
    )


def test_result_comments_follow_reordered_ids_and_reject_duplicates(
    result_review_workspace, review_sources
):
    runtime, trial, verdicts, _, ann, _ = result_review_workspace
    source, _ = review_sources
    score = trial / "verifier" / "score.json"
    base = f"/api/result-annotations/{source}"
    endpoint = base + "/items/rule:answer/comments"
    change = ann.post(endpoint, json={"body": "Check the evidence"}).json()
    comment = change["comments"][0]
    score.write_text(json.dumps({"verdicts": list(reversed(verdicts))}))
    runtime.catalog.reconcile()
    current = ann.get(base).json()["scoring_results"]
    assert current[1]["key"] == "rule:answer" and current[1]["comments"] == [comment]
    assert current[0]["comments"] == []
    score.write_text(json.dumps({"verdicts": [*verdicts, verdicts[0]]}))
    assert ann.post(endpoint, json={"body": "ambiguous"}).status_code == 404


@pytest.fixture
def review_column(result_review_workspace, review_sources):
    _, _, _, admin, ann, _ = result_review_workspace
    source, _ = review_sources
    base = f"/api/result-annotations/{source}"
    endpoint = base + "/items/rule:answer/comments"
    change = ann.post(endpoint, json={"body": "Check the evidence"}).json()
    comment = change["comments"][0]
    definition = {
        "key": "Review",
        "granularity": "item",
        "type": "enum",
        "options": ["miss", "ok"],
        "annotator_editable": True,
    }
    result = admin.patch(
        "/api/trial-columns", json={"previous": None, "column": definition}
    )
    assert result.is_success, result.text
    column = result.json()["trial_columns"][0]
    cell = {
        "column": column["id"],
        "target": "rubric:answer",
        "previous": None,
        "value": "miss",
    }
    assert ann.patch(base + "/cell", json=cell).is_success
    return definition, column, cell, comment


def test_review_filter_requires_matching_comment_and_value_on_same_item(
    result_review_workspace, review_sources, review_column
):
    from dataclasses import replace

    from psycheval.state.catalog_queries import parse_review_filters

    runtime, _, _, _, ann, _ = result_review_workspace
    source, _ = review_sources
    _, column, cell, _ = review_column
    base = f"/api/result-annotations/{source}"
    assert ann.patch(base + "/cell", json={**cell, "value": "ok"}).status_code == 412
    filters = {
        "result_comments": ["commented"],
        "item:" + column["id"]: ["miss"],
    }
    query = CatalogQuery(review_filters=parse_review_filters(filters))
    assert runtime.catalog.query(query).total == 0
    assert ann.patch(base + "/cell", json={**cell, "target": "rule:answer"}).is_success
    assert runtime.catalog.query(query).total == 1
    page = runtime.catalog.query(replace(query, flattened=True, page_size=1))
    assert (
        page.total == 1
        and page.items[0].payload["scoring_result"]["key"] == "rule:answer"
    )


@pytest.fixture
def reviewed_items(result_review_workspace, review_sources, review_column):
    _, _, _, _, ann, _ = result_review_workspace
    source, _ = review_sources
    definition, column, cell, comment = review_column
    base = f"/api/result-annotations/{source}"
    assert ann.patch(base + "/cell", json={**cell, "target": "rule:answer"}).is_success
    return definition, column, cell, comment


def test_fill_respects_selection_limits_and_preserves_reviewed_items(
    result_review_workspace, review_sources, reviewed_items, monkeypatch
):
    runtime, _, _, admin, _, guest = result_review_workspace
    _, other_source = review_sources
    _, column, _, _ = reviewed_items
    scope = {"query": {"flattened": True, "page_size": 1}, "selected": []}
    selected = {**scope, "selected_items": [[other_source, "rubric:answer"]]}
    response = admin.post("/api/trial-columns/targets", json=selected)
    assert response.is_success, response.text
    selected_counts = response.json()
    assert selected_counts["limit"] == 100_000
    with monkeypatch.context() as patch:
        patch.setattr("psycheval.serve.result_annotations.MAX_METADATA_TARGETS", 1)
        limited = admin.post(
            "/api/trial-columns/fill",
            json={
                **scope,
                "column": column["id"],
                "granularity": "item",
                "selection_only": False,
                "value": "ok",
                "generation": selected_counts["generation"],
            },
        )
        assert limited.status_code == 413, limited.text
    assert (
        selected_counts["trial"]["selected"] == selected_counts["item"]["selected"] == 1
    )
    selected_fill = admin.post(
        "/api/trial-columns/fill",
        json={
            **selected,
            "column": column["id"],
            "granularity": "item",
            "value": "ok",
            "selection_only": True,
            "generation": selected_counts["generation"],
        },
    )
    assert selected_fill.is_success, selected_fill.text
    assert selected_fill.json()["result"]["changed"] == 1
    other_results = guest.get(f"/api/result-annotations/{other_source}").json()[
        "scoring_results"
    ]
    assert [item["values"].get(column["id"]) for item in other_results] == [
        None,
        "ok",
    ]
    counts = admin.post("/api/trial-columns/targets", json=scope).json()
    assert counts["item"]["visible"] == 4
    monkeypatch.setattr("psycheval.serve.result_annotations.FILL_SOURCE_BATCH_SIZE", 1)
    fill = admin.post(
        "/api/trial-columns/fill",
        json={
            **scope,
            "column": column["id"],
            "granularity": "item",
            "value": "ok",
            "selection_only": False,
            "generation": counts["generation"],
        },
    )
    assert fill.status_code == 202, fill.text
    operation = wait_catalog_operation(runtime.catalog, fill.json()["id"])
    assert operation.state == "completed", operation.failures
    done = operation.successes[0]
    assert done["result"] == {"changed": 1, "failures": []}
    assert "source_keys" not in done
    assert done["generation"] == counts["generation"] + 2


@pytest.fixture
def reviewed_view(result_review_workspace, review_sources, reviewed_items):
    runtime, _, _, _, ann, _ = result_review_workspace
    _, other_source = review_sources
    _, column, cell, _ = reviewed_items
    assert ann.patch(
        f"/api/result-annotations/{other_source}/cell", json={**cell, "value": "ok"}
    ).is_success
    saved_conditions = {
        "review_filters": {
            "item_comments": ["commented"],
            "item:" + column["id"]: ["miss"],
        }
    }
    runtime.workspace_views.save(
        name="Reviewed", filters=saved_conditions, group_by=[], notes=""
    )
    return saved_conditions


def test_reviewed_view_matches_direct_filter_and_summary(
    result_review_workspace, reviewed_items, reviewed_view
):
    from tests.peval.catalog_http_support import leaderboard_summary_query

    _, _, _, admin, _, _ = result_review_workspace
    saved_conditions = reviewed_view
    _, column, _, _ = reviewed_items
    for params in (
        {"view": "Reviewed"},
        {"review_filters": json.dumps(saved_conditions["review_filters"])},
    ):
        page = admin.get("/api/catalog", params={"flattened": "true", **params})
        assert page.is_success and page.json()["total"] == 1
        assert page.json()["items"][0]["scoring_result"]["key"] == "rule:answer"
    summary = admin.post(
        "/api/catalog-summaries",
        json=leaderboard_summary_query(
            flattened=True, review_filters={"item:" + column["id"]: ["miss"]}
        ),
    )
    assert summary.is_success, summary.text
    assert summary.json()["summary"]["groups"][0]["count"] == 1


def test_review_pagination_counts_distinct_parents_and_searches_comments(
    result_review_workspace, review_sources, reviewed_items, reviewed_view
):
    from dataclasses import replace

    from psycheval.state.catalog_queries import parse_review_filters

    runtime, _, _, _, _, _ = result_review_workspace
    source, _ = review_sources
    _, column, _, _ = reviewed_items
    refilter = CatalogQuery(
        flattened=True,
        page_size=1,
        review_filters=parse_review_filters({"item:" + column["id"]: ["miss"]}),
    )
    pages = [runtime.catalog.query(replace(refilter, page=p)) for p in (1, 2)]
    assert (
        pages[0].total == pages[1].total == sum(len(page.items) for page in pages) == 2
    )
    assert pages[0].facets["item:" + column["id"]] == [{"value": "miss", "count": 1}]
    assert {p.items[0].payload["scoring_result"]["key"] for p in pages} == {
        "rule:answer",
        "rubric:answer",
    }
    plain = runtime.catalog.query(CatalogQuery(flattened=True))
    assert plain.facets["item:" + column["id"]] == [
        {"value": "miss", "count": 1},
        {"value": "ok", "count": 1},
    ]
    searched = runtime.catalog.query(
        CatalogQuery(search="check the evidence"), include_facets=False
    )
    assert searched.total == 1 and searched.items[0].source_key == source
    assert "scoring_results" not in searched.items[0].payload
    assert runtime.catalog.query(CatalogQuery(search="ck", flattened=True)).total >= 1
    assert (
        runtime.catalog.query(replace(refilter, search="check the evidence")).total == 1
    )


def test_flattened_review_snapshot_includes_complete_parent_results_on_each_row(
    result_review_workspace, review_sources, reviewed_items
):
    runtime, _, _, _, _, _ = result_review_workspace
    source, _ = review_sources
    with runtime.catalog.read_snapshot_rows(
        CatalogQuery(flattened=True),
        selected_source_keys=[source],
        include_reviews=True,
    ) as (_, rows):
        assert len(rows) == 2
        for row in rows:
            assert [r["key"] for r in row["scoring_results"]] == [
                "rule:answer",
                "rubric:answer",
            ]


def test_review_exports_include_columns_values_and_comments(
    result_review_workspace, review_sources, reviewed_items
):
    _, _, _, admin, _, _ = result_review_workspace
    source, _ = review_sources
    _, column, _, comment = reviewed_items
    filters = {
        "result_comments": ["commented"],
        "item:" + column["id"]: ["miss"],
    }
    report = admin.post("/api/exports", json={"kind": "json", "source_keys": [source]})
    assert report.is_success, report.text
    annotations = report.json()["annotations"]
    assert annotations["trial_columns"] == [column]
    reviewed = annotations["trial_reviews"][0]["scoring_results"][0]
    assert reviewed["comments"] == [comment]
    assert reviewed["values"][column["id"]] == "miss"
    basic = admin.post("/api/exports", json={"kind": "xlsx"})
    assert basic.is_success and "Check the evidence" in xlsx_shared_text(basic.content)

    invalid_export = admin.post(
        "/api/exports",
        json={"kind": "xlsx", "review_columns": ["item:" + column["id"]]},
    )
    assert invalid_export.status_code == 400 and "flattened" in invalid_export.text
    sheet = admin.post(
        "/api/exports",
        json={
            "kind": "xlsx",
            "query": {"flattened": True, "review_filters": filters},
            "review_columns": ["item:" + column["id"]],
        },
    )
    assert sheet.is_success, sheet.text[:100] if not sheet.is_success else ""
    xml = xlsx_shared_text(sheet.content)
    assert "Check the evidence" in xml and "Review (item)" in xml and "miss" in xml


def test_revoking_edit_access_and_removing_a_column_invalidates_views(
    result_review_workspace, review_sources, reviewed_items, reviewed_view, monkeypatch
):
    runtime, _, _, admin, ann, guest = result_review_workspace
    source, _ = review_sources
    definition, column, cell, _ = reviewed_items
    base = f"/api/result-annotations/{source}"
    assert admin.patch(
        "/api/trial-columns",
        json={
            "previous": column,
            "column": {**column, "annotator_editable": False},
        },
    ).is_success
    assert (
        ann.patch(
            base + "/cell", json={**cell, "previous": "miss", "value": None}
        ).status_code
        == 403
    )
    from psycheval.state.comments import ResultAnnotations

    with monkeypatch.context() as patch:

        def fail_clear(*args):
            raise OSError("write failed")

        patch.setattr(ResultAnnotations, "clear_column", fail_clear)
        failed = admin.patch(
            "/api/trial-columns",
            json={
                "previous": {**column, "annotator_editable": False},
                "column": None,
            },
        )
        assert failed.is_success and failed.json()["failures"]
        assert failed.json()["trial_columns"][0]["id"] == column["id"]
    monkeypatch.setattr("psycheval.serve.result_annotations.CLEAR_SOURCE_BATCH_SIZE", 1)
    deleted = admin.patch(
        "/api/trial-columns",
        json={
            "previous": {**column, "annotator_editable": False},
            "column": None,
        },
    )
    assert deleted.status_code == 202, deleted.text
    clear = wait_catalog_operation(runtime.catalog, deleted.json()["id"])
    assert clear.state == "completed", clear.failures
    assert clear.successes[0]["result"]["trial_columns"] == []
    assert not runtime.catalog.review_column_sources(column["id"])
    replacement = admin.patch(
        "/api/trial-columns", json={"previous": None, "column": definition}
    ).json()["trial_columns"][0]
    assert replacement["id"] != column["id"]
    assert all(not item["values"] for item in guest.get(base).json()["scoring_results"])
    stale_view = admin.get("/api/catalog", params={"view": "Reviewed"})
    assert stale_view.status_code == 400 and "deleted" in stale_view.text
    for client in (admin, ann, guest):
        summaries = client.get("/api/view-summaries")
        assert summaries.is_success, summaries.text
        reviewed = next(v for v in summaries.json()["views"] if v["name"] == "Reviewed")
        assert reviewed["missing_review_column"] and reviewed["matched_count"] == 0


def test_trial_column_defaults_count_each_source_and_include_empty_result_rows(
    tmp_path,
):
    _, _, _, trial = setup_review_workspace(tmp_path)
    evidence = trial / "verifier" / "score.json"
    evidence.parent.mkdir(exist_ok=True)
    evidence.write_text(
        json.dumps(
            {
                "verdicts": [
                    {"item_id": key, "status": "pass"} for key in ("first", "second")
                ]
            }
        )
    )
    state = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(state, load_config(workspace_root=tmp_path))
    try:
        runtime.catalog.reconcile()
        with TestClient(create_app(runtime, ServeAccess(None))) as admin:
            rows = admin.get("/api/catalog", params={"flattened": True}).json()["items"]
            assert any(row["scoring_result"] is None for row in rows)
            selected = [
                [row["source_key"], (row["scoring_result"] or {}).get("key")]
                for row in rows
            ]
            scope = {
                "query": {"flattened": True, "page_size": 1},
                "selected_items": selected,
            }
            counts = admin.post("/api/trial-columns/targets", json=scope).json()
            sources = {key for key, _ in selected}
            assert counts["trial"]["selected"] == len(sources)
            assert counts["item"]["selected"] == 2
            column = admin.patch(
                "/api/trial-columns",
                json={
                    "previous": None,
                    "generation": counts["generation"],
                    "column": {
                        "key": "Confidence",
                        "type": "number",
                        "granularity": "trial",
                    },
                },
            ).json()
            definition = column["trial_columns"][0]
            assert definition["annotator_editable"] is False
            fill = admin.post(
                "/api/trial-columns/fill",
                json={
                    **scope,
                    "selection_only": True,
                    "column": definition["id"],
                    "granularity": "trial",
                    "value": 0,
                    "generation": column["generation"],
                },
            )
            assert fill.is_success and fill.json()["result"]["changed"] == len(sources)
            filters = json.dumps({"trial:" + definition["id"]: ["0"]})
            projected = admin.get(
                "/api/catalog", params={"review_filters": filters, "flattened": True}
            ).json()
            assert projected["total"] == len(rows)
            assert all(
                row["trial_values"][definition["id"]] == 0 for row in projected["items"]
            )
    finally:
        runtime.close()
        state.close()


def test_annotation_limit_counts_the_bytes_written_to_disk(tmp_path, monkeypatch):
    from psycheval.state.comments import ResultAnnotations

    store = ResultAnnotations(tmp_path, "harbor/m/job/trial")
    store.cell("trial", "key", "评分", None)
    original = store.path.read_bytes()
    monkeypatch.setattr(
        "psycheval.state.comments.COMMENTS_FILE_MAX_BYTES", len(original)
    )
    with pytest.raises(ValueError, match="overlay exceeds"):
        store.cell("trial", "key", "评分!", "评分")
    assert store.path.read_bytes() == original
    assert store.read()["trial"]["values"]["key"] == "评分"


def test_noop_result_annotation_writes_preserve_the_file_revision(tmp_path):
    from psycheval.state.comments import ResultAnnotations

    store = ResultAnnotations(tmp_path, "harbor/m/job/trial")
    store.cell("trial", "confidence", 0, None)
    stamp = store.path.stat().st_mtime_ns
    assert store.fill(["trial"], "confidence", 1) == 0
    store.cell("trial", "confidence", 0, 0)
    store.clear_column("missing")
    assert store.path.stat().st_mtime_ns == stamp
    assert store.read()["trial"]["values"]["confidence"] == 0


def test_redacted_result_id_can_be_reviewed_from_its_guest_preview(
    tmp_path, monkeypatch
):
    _, _, _, trial = setup_review_workspace(tmp_path)
    marker = "fixture-private-identifier"
    monkeypatch.setenv("PEVAL_TEST_SECRET", marker)
    score = trial / "verifier" / "score.json"
    score.parent.mkdir(exist_ok=True)
    score.write_text(json.dumps({"verdicts": [{"item_id": marker, "status": "pass"}]}))
    state = open_workspace_state(str(tmp_path))
    runtime = ServeRuntime(state, load_config(workspace_root=tmp_path))
    try:
        runtime.catalog.reconcile()
        with TestClient(
            create_app(runtime, ServeAccess("admin", annotator_password="reviewer"))
        ) as client:
            row = next(
                r
                for r in client.get("/api/catalog?flattened=true").json()["items"]
                if r["scoring_result"]
            )
            source = row["source_key"]
            base = f"/api/verification-files/{source}"
            file = next(
                n
                for n in client.get(base).json()["tree"]
                if n["path"] == "verifier/score.json"
            )
            preview = client.get(base + "/" + file["id"])
            assert marker not in preview.text
            result = client.get(f"/api/result-annotations/{source}").json()[
                "scoring_results"
            ][0]
            assert preview.json()["result_keys"] == {"0": result["key"]}
            assert result["key"] == row["scoring_result"]["key"]
            assert result["id"] == "[redacted]"
            assert "search_text" not in result
            client.headers["Origin"] = "http://testserver"
            client.post(
                "/api/session",
                json={"role": "annotator", "user_id": "alice", "password": "reviewer"},
            ).raise_for_status()
            response = client.post(
                f"/api/result-annotations/{source}/items/{result['key']}/comments",
                json={"body": "verified"},
            )
            assert response.is_success, response.text
    finally:
        runtime.close()
        state.close()


def test_explicit_trial_cells_stop_after_conflict_and_preserve_owner_atomicity(
    result_review_workspace, review_sources, review_column
):
    runtime, _, _, admin, ann, guest = result_review_workspace
    source, other = review_sources
    _, col, _, _ = review_column
    endpoint = "/api/trial-columns/cells"
    cells = [
        {"target": "rule:answer", "value": "miss", "previous": None},
        {"target": "rubric:answer", "value": "ok", "previous": None},
    ]
    body = {
        "column": col["id"],
        "groups": [{"source": key, "cells": cells} for key in (other, source)],
    }
    assert (
        guest.patch(
            endpoint, json=body, headers={"Origin": "http://testserver"}
        ).status_code
        == 403
    )
    oversized = [
        {"source": key, "cells": [{**cells[0], "target": str(i)} for i in range(513)]}
        for key in (other, source)
    ]
    assert ann.patch(endpoint, json={**body, "groups": oversized}).status_code == 422
    cells[1]["value"] = "invalid"
    assert ann.patch(endpoint, json=body).status_code == 422
    cells[1]["value"] = "ok"
    cells[1]["target"] = "trial"
    assert ann.patch(endpoint, json=body).status_code == 422
    cells[1]["target"] = "rubric:answer"
    response = ann.patch(endpoint, json=body)
    assert response.is_success, response.text
    result = response.json()
    assert result["saved"] == [other] and result["failed"] == 2 and result["error"]

    def values(key):
        row = runtime.catalog.row_for_key(key, include_results=True)
        return [item["values"].get(col["id"]) for item in row["scoring_results"]]

    assert values(other) == ["miss", "ok"]
    assert values(source) == [None, "miss"]
    stale = ann.patch(endpoint, json=body)
    assert stale.status_code == 412 and stale.headers["X-Peval-Failed-Cells"] == "2"
    assert admin.patch(
        "/api/trial-columns",
        json={"previous": col, "column": {**col, "annotator_editable": False}},
    ).is_success
    assert ann.patch(endpoint, json=body).status_code == 403
