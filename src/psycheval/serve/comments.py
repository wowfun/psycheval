"""HTTP routes for workspace-overlay Task, scoring-item, and Trial review comments."""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, Request
from pydantic import Field

from psycheval.serve.access import SessionIdentity
from psycheval.serve.api_access import (
    ANNOTATOR_ACCESS,
    GUEST_ACCESS,
    access,
    mutation_guard,
    require_annotator,
)
from psycheval.serve.api_http import (
    ProblemException,
    etag,
    if_match_value,
    json_response,
)
from psycheval.serve.api_models import ScoringItemKey, StrictRequest
from psycheval.serve.api_support import harbor_workspace, writable_runtime
from psycheval.serve.runtime import ServeRuntime
from psycheval.state.comments import (
    CommentConflict,
    CommentForbidden,
    CommentNotFound,
    SourceCommentStore,
    TaskCommentStore,
)

COMMENT_WRITE_ERRORS = (CommentConflict, CommentForbidden, CommentNotFound, ValueError)


class CommentWriteRequest(StrictRequest):
    body: str = Field(min_length=1)


class ScoringCommentWriteRequest(CommentWriteRequest):
    item_key: ScoringItemKey


def _task_comment_response(runtime, comments, *, comment=None, status=200, **target):
    runtime.task_inventory.comments_changed()
    payload = {**target, "comments": comments}
    headers = {"X-Peval-Invalidations": "tasks"}
    if comment is not None:
        payload["comment"] = comment
        headers["ETag"] = etag(comment["revision"])
    return json_response(payload, status=status, headers=headers)


def _translate_comment_error(exc: Exception) -> ProblemException:
    if isinstance(exc, CommentNotFound):
        return ProblemException(404, str(exc))
    if isinstance(exc, CommentForbidden):
        return ProblemException(403, str(exc), slug="comment-forbidden")
    if isinstance(exc, CommentConflict):
        headers = {"ETag": etag(exc.current_revision)} if exc.current_revision else {}
        return ProblemException(412, str(exc), headers=headers)
    return ProblemException(400, str(exc))


def register_comment_routes(app: FastAPI) -> None:
    annotator_mutation = [Depends(mutation_guard)]
    scoring_base = "/api/harbor/datasets/{dataset_id}/tasks/{task}/scoring-comments"

    def task_store(
        runtime: ServeRuntime,
        dataset_id: str,
        task: str,
        *,
        item_key: str | None = None,
    ):
        workspace = harbor_workspace(runtime.store, runtime)
        key, name, valid_keys = workspace.resolve_task_for_comments(
            dataset_id, task, include_scoring_keys=item_key is not None
        )
        if item_key is not None and item_key not in valid_keys:
            raise ProblemException(404, "Scoring item not found in Task")
        return TaskCommentStore(runtime.store.paths.root), key, name

    @app.get(scoring_base)
    @access(GUEST_ACCESS)
    def list_scoring_comments(request: Request, dataset_id: str, task: str) -> Any:
        runtime: ServeRuntime = request.app.state.runtime
        store, dataset_key, task_name = task_store(runtime, dataset_id, task)
        comments = store.read_task(dataset_key, task_name)
        return json_response(
            {
                "dataset_id": dataset_id,
                "task": task_name,
                "comments": comments,
            }
        )

    @app.post(scoring_base, dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def create_scoring_comment(
        request: Request,
        dataset_id: str,
        task: str,
        body: ScoringCommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
    ) -> Any:
        runtime = writable_runtime(request)
        store, dataset_key, task_name = task_store(
            runtime, dataset_id, task, item_key=body.item_key
        )
        assert identity.user_id is not None
        try:
            created, comments = store.add_comment(
                dataset_key,
                task_name,
                body.item_key,
                body.body,
                author_id=identity.user_id,
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(
            runtime,
            comments,
            comment=created,
            status=201,
            dataset_id=dataset_id,
            task=task_name,
            item_key=body.item_key,
        )

    @app.patch(scoring_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def update_scoring_comment(
        request: Request,
        dataset_id: str,
        task: str,
        comment_id: str,
        body: ScoringCommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ) -> Any:
        runtime = writable_runtime(request)
        expected = if_match_value(if_match)
        store, dataset_key, task_name = task_store(runtime, dataset_id, task)
        try:
            updated, comments = store.update_comment(
                dataset_key,
                task_name,
                body.item_key,
                comment_id,
                body.body,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(
            runtime,
            comments,
            comment=updated,
            dataset_id=dataset_id,
            task=task_name,
            item_key=body.item_key,
        )

    @app.delete(scoring_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def delete_scoring_comment(
        request: Request,
        dataset_id: str,
        task: str,
        comment_id: str,
        item_key: ScoringItemKey,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ) -> Any:
        runtime = writable_runtime(request)
        expected = if_match_value(if_match)
        store, dataset_key, task_name = task_store(runtime, dataset_id, task)
        try:
            remaining = store.delete_comment(
                dataset_key,
                task_name,
                item_key,
                comment_id,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(
            runtime, remaining, dataset_id=dataset_id, task=task_name, item_key=item_key
        )

    task_base = "/api/harbor/datasets/{dataset_id}/tasks/{task}/comments"

    @app.get(task_base)
    @access(GUEST_ACCESS)
    def list_task_comments(request: Request, dataset_id: str, task: str):
        store, key, name = task_store(request.app.state.runtime, dataset_id, task)
        return json_response({"comments": store.read_threads(key, name).task_comments})

    @app.post(task_base, dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def add_task_comment(
        request: Request,
        dataset_id: str,
        task: str,
        body: CommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
    ):
        runtime = writable_runtime(request)
        store, key, name = task_store(runtime, dataset_id, task)
        assert identity.user_id is not None
        try:
            created, comments = store.add_comment(
                key, name, None, body.body, author_id=identity.user_id
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(runtime, comments, comment=created, status=201)

    @app.patch(task_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def edit_task_comment(
        request: Request,
        dataset_id: str,
        task: str,
        comment_id: str,
        body: CommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ):
        runtime = writable_runtime(request)
        store, key, name = task_store(runtime, dataset_id, task)
        expected = if_match_value(if_match)
        try:
            updated, comments = store.update_comment(
                key,
                name,
                None,
                comment_id,
                body.body,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(runtime, comments, comment=updated)

    @app.delete(task_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def remove_task_comment(
        request: Request,
        dataset_id: str,
        task: str,
        comment_id: str,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ):
        runtime = writable_runtime(request)
        store, key, name = task_store(runtime, dataset_id, task)
        expected = if_match_value(if_match)
        try:
            comments = store.delete_comment(
                key,
                name,
                None,
                comment_id,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return _task_comment_response(runtime, comments)

    source_base = "/api/source-comments/{source_key}"

    @app.get(source_base)
    @access(GUEST_ACCESS)
    def list_source_comments(request: Request, source_key: str) -> Any:
        runtime: ServeRuntime = request.app.state.runtime
        try:
            row = runtime.catalog.row_for_key(source_key)
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        store = SourceCommentStore(runtime.store.paths.root)
        comments = store.read_comments(str(row["source_ref"]), strict=False)
        return json_response({"source_key": source_key, "comments": comments})

    @app.post(source_base, dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def create_source_comment(
        request: Request,
        source_key: str,
        body: CommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
    ) -> Any:
        runtime = writable_runtime(request)
        try:
            row = runtime.catalog.row_for_key(source_key)
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        assert identity.user_id is not None
        store = SourceCommentStore(runtime.store.paths.root)
        holder: dict[str, Any] = {}

        def mutate() -> None:
            created, comments = store.add_comment(
                str(row["source_ref"]),
                body.body,
                author_id=identity.user_id,
            )
            holder["comment"] = created
            holder["comments"] = comments

        try:
            runtime.mutate_sources(
                "source-comments", [source_key], [str(row["source_ref"])], mutate
            )
            artifact_revision = runtime.catalog.resolve_key_revisions([source_key]).get(
                source_key
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return json_response(
            {
                "source_key": source_key,
                "artifact_revision": artifact_revision,
                "comment": holder["comment"],
                "comments": holder["comments"],
            },
            status=201,
            headers={
                "ETag": etag(holder["comment"]["revision"]),
                "X-Peval-Invalidations": "catalog",
            },
        )

    @app.patch(source_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def update_source_comment(
        request: Request,
        source_key: str,
        comment_id: str,
        body: CommentWriteRequest,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ) -> Any:
        runtime = writable_runtime(request)
        expected = if_match_value(if_match)
        try:
            row = runtime.catalog.row_for_key(source_key)
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        store = SourceCommentStore(runtime.store.paths.root)
        holder: dict[str, Any] = {}

        def mutate() -> None:
            updated, comments = store.update_comment(
                str(row["source_ref"]),
                comment_id,
                body.body,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )
            holder["comment"] = updated
            holder["comments"] = comments

        try:
            runtime.mutate_sources(
                "source-comments", [source_key], [str(row["source_ref"])], mutate
            )
            artifact_revision = runtime.catalog.resolve_key_revisions([source_key]).get(
                source_key
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return json_response(
            {
                "source_key": source_key,
                "artifact_revision": artifact_revision,
                "comment": holder["comment"],
                "comments": holder["comments"],
            },
            headers={
                "ETag": etag(holder["comment"]["revision"]),
                "X-Peval-Invalidations": "catalog",
            },
        )

    @app.delete(source_base + "/{comment_id}", dependencies=annotator_mutation)
    @access(ANNOTATOR_ACCESS)
    def delete_source_comment(
        request: Request,
        source_key: str,
        comment_id: str,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ) -> Any:
        runtime = writable_runtime(request)
        expected = if_match_value(if_match)
        try:
            row = runtime.catalog.row_for_key(source_key)
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        store = SourceCommentStore(runtime.store.paths.root)
        holder: dict[str, Any] = {}

        def mutate() -> None:
            holder["comments"] = store.delete_comment(
                str(row["source_ref"]),
                comment_id,
                role=identity.role,
                user_id=identity.user_id,
                expected_revision=expected,
            )

        try:
            runtime.mutate_sources(
                "source-comments", [source_key], [str(row["source_ref"])], mutate
            )
            artifact_revision = runtime.catalog.resolve_key_revisions([source_key]).get(
                source_key
            )
        except COMMENT_WRITE_ERRORS as exc:
            raise _translate_comment_error(exc) from exc
        return json_response(
            {
                "source_key": source_key,
                "artifact_revision": artifact_revision,
                "comments": holder["comments"],
            },
            headers={"X-Peval-Invalidations": "catalog"},
        )
