"""Review of retained Trial scoring results in the workspace."""

from itertools import batched
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, Request
from pydantic import Field, model_validator

from psycheval.file_access import blocking_file_lease
from psycheval.serve.access import SessionIdentity
from psycheval.serve.api_access import (
    ADMIN_ACCESS,
    ANNOTATOR_ACCESS,
    GUEST_ACCESS,
    access,
    mutation_guard,
    require_admin,
    require_annotator,
)
from psycheval.serve.api_http import (
    ProblemException,
    if_match_value,
    json_response,
    operation_response,
)
from psycheval.serve.api_models import MAX_FILL_CELLS, MAX_FILL_OWNERS, StrictRequest
from psycheval.serve.api_support import catalog_query_payload, writable_runtime
from psycheval.serve.cell_writes import validate_cell_groups, write_cell_groups
from psycheval.serve.comments import (
    COMMENT_WRITE_ERRORS,
    CommentWriteRequest,
    _translate_comment_error,
)
from psycheval.serve.payloads import inline_view_queries
from psycheval.serve.task_tables import (
    MAX_METADATA_TARGETS,
    CustomMetadataValue,
    TaskColumnDefinition,
    _validate_annotator_column_value,
)
from psycheval.state.catalog import CatalogBusyError, ReviewTargetLimit
from psycheval.state.catalog_queries import OperationStatus
from psycheval.state.collections import CollectionConflict
from psycheval.state.comments import ResultAnnotations
from psycheval.state.task_columns import TrialColumns

FILL_SOURCE_BATCH_SIZE = 128
CLEAR_SOURCE_BATCH_SIZE = 128


class ReviewColumn(TaskColumnDefinition):
    granularity: Literal["trial", "item"] = "trial"
    id: str | None = Field(default=None, pattern="^[0-9a-f]{32}$")


class ColumnChange(StrictRequest):
    generation: int | None = None
    previous: ReviewColumn | None
    column: ReviewColumn | None

    @model_validator(mode="after")
    def identity(self):
        identities = {(c.key, c.granularity) for c in (self.previous, self.column) if c}
        if self.previous and not self.previous.id:
            raise ValueError("Previous column ID is required")
        if (
            len(identities) != 1
            or self.column
            and self.column.id
            and (not self.previous or self.column.id != self.previous.id)
        ):
            raise ValueError("Invalid review column identity")
        return self


class TrialCell(StrictRequest):
    target: str = "trial"
    previous: CustomMetadataValue
    value: CustomMetadataValue


class CellChange(TrialCell):
    column: str


class TrialCellGroup(StrictRequest):
    source: str
    cells: list[TrialCell] = Field(min_length=1, max_length=MAX_FILL_CELLS)


class TrialCellWrites(StrictRequest):
    column: str
    groups: list[TrialCellGroup] = Field(min_length=1, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def validate_groups(self):
        validate_cell_groups(
            self.groups, lambda group: group.source, lambda cell: cell.target, "trial"
        )
        return self


class FillScope(StrictRequest):
    query: dict
    selected_items: (
        list[Annotated[tuple[str, str | None], Field(strict=False)]] | None
    ) = Field(default=None, max_length=MAX_METADATA_TARGETS)
    selected: list[str] = Field(default_factory=list, max_length=MAX_METADATA_TARGETS)


class FillRequest(FillScope):
    column: str
    granularity: Literal["trial", "item"]
    value: CustomMetadataValue
    selection_only: bool
    generation: int


Reviewer = Annotated[SessionIdentity, Depends(require_annotator)]
Revision = Annotated[str | None, Header(alias="If-Match")]


def _require_result(runtime, row, target):
    results = runtime.catalog.sources.scoring_results(row["source_ref"])
    if not any(item["key"] == target for item in results):
        raise ProblemException(404, "Scoring result is missing or ambiguous")


def _change(request, source, action):
    runtime = writable_runtime(request)
    try:
        row = runtime.catalog.row_for_key(source)
    except ValueError as exc:
        raise ProblemException(404, str(exc)) from exc
    ref = row["source_ref"]
    try:

        def guarded_change():
            try:
                current = runtime.catalog.row_for_key(source)
            except ValueError as exc:
                raise ProblemException(
                    409, "Trial changed; refresh before editing"
                ) from exc
            if current["source_ref"] != ref:
                raise ProblemException(409, "Trial changed; refresh before editing")
            return action(
                runtime, current, ResultAnnotations(runtime.store.paths.root, ref)
            )

        payload = runtime.mutate_sources(
            "result-annotations",
            [source],
            [ref],
            guarded_change,
        )
    except COMMENT_WRITE_ERRORS as exc:
        raise _translate_comment_error(exc) from exc
    return json_response(
        {**payload["result"], "generation": payload["generation"]},
        headers={"X-Peval-Invalidations": "catalog"},
    )


def _column(columns, column_id, granularity):
    for definition in columns.snapshot()["trial_columns"]:
        if definition["id"] == column_id and definition["granularity"] == granularity:
            return definition
    raise ProblemException(409, "Review column no longer exists")


def _editable_column(columns, identity, column_id, item_level):
    definition = _column(columns, column_id, "item" if item_level else "trial")
    if identity.role != "admin" and not definition["annotator_editable"]:
        raise ProblemException(403, "This column is administrator-only")
    return definition


def _targets(runtime, scope, *, counts_only=False):
    try:
        return _resolve_targets(runtime, scope, counts_only=counts_only)
    except ReviewTargetLimit as exc:
        raise ProblemException(413, str(exc)) from exc
    except ValueError as exc:
        raise ProblemException(400, str(exc)) from exc


def _resolve_targets(runtime, scope, *, counts_only):

    query = catalog_query_payload(scope.query)
    views = runtime.workspace_view_queries(
        scope.query.get("views", []),
        runtime.validated_browser_views(scope.query.get("browser_views", [])),
        inline_view_queries(scope.query.get("inline_views", [])),
    )
    selected = scope.selected if counts_only or scope.selection_only else None
    return runtime.catalog.review_targets(
        query,
        views,
        selected,
        selected_items=scope.selected_items if selected is not None else None,
        granularity=None if counts_only else scope.granularity,
        counts_only=counts_only,
        limit=MAX_METADATA_TARGETS,
    )


def _remove_column(runtime, columns, previous):
    catalog = runtime.catalog
    column_id = previous["id"]
    failures = []

    def validate():
        if previous not in columns.snapshot()["trial_columns"]:
            raise ProblemException(409, "Review column changed. Reopen it.")

    def clear(batch, refs):
        for key, ref in batch:
            try:
                ResultAnnotations(runtime.store.paths.root, ref).clear_column(column_id)
                refs.append(ref)
            except (OSError, ValueError) as exc:
                failures.append({"source": key, "error": str(exc)})

    def finish():
        snapshot = columns.snapshot() if failures else columns.update(previous, None)
        return {**snapshot, "failures": failures}

    with catalog.source_batch() as refs:
        validate()
        affected = catalog.review_column_sources(column_id)
        if len(affected) <= CLEAR_SOURCE_BATCH_SIZE:
            clear(affected.items(), refs)
            return finish()

    def run(progress):
        processed = 0
        for batch in batched(affected.items(), CLEAR_SOURCE_BATCH_SIZE):
            with catalog.source_batch() as refs:
                validate()
                clear(batch, refs)
            processed += len(batch)
            progress("clearing", processed, len(affected))
        with catalog.source_batch():
            validate()
            if not failures and catalog.review_column_sources(column_id):
                raise ValueError(
                    "Review values changed during removal. Retry to clear the remaining values."
                )
            return {"result": finish()}

    return catalog.start_batched_operation("review-column-removal", run)


def register_result_annotation_routes(app: FastAPI):
    base = "/api/result-annotations/{source}"
    admin = [Depends(require_admin), Depends(mutation_guard)]
    write = [Depends(mutation_guard)]

    @app.get(base)
    @access(GUEST_ACCESS)
    def get_reviews(request: Request, source: str):
        runtime = request.app.state.runtime
        try:
            row = runtime.catalog.row_for_key(source, include_results=True)
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        return {
            "generation": row["generation"],
            "scoring_results": row["scoring_results"],
            "annotation_error": row.get("annotation_error", False),
            "trial_values": row["trial_values"],
            "result_comment_count": row["result_comment_count"],
            **TrialColumns(runtime.store.paths.root).snapshot(),
        }

    thread = base + "/items/{target}/comments"

    def write_comment(
        request, source, target, identity, body=None, comment=None, revision=None
    ):
        def update(runtime, row, store):
            _require_result(runtime, row, target)
            comments = store.comment(
                target,
                request.method,
                body,
                comment,
                identity.role,
                identity.user_id,
                revision,
            )
            return {"comments": comments}

        return _change(request, source, update)

    @app.post(thread, dependencies=write)
    @access(ANNOTATOR_ACCESS)
    def add(
        request: Request,
        source: str,
        target: str,
        identity: Reviewer,
        body: CommentWriteRequest,
    ):
        return write_comment(request, source, target, identity, body.body)

    @app.patch(thread + "/{comment}", dependencies=write)
    @access(ANNOTATOR_ACCESS)
    def edit(
        request: Request,
        source: str,
        target: str,
        comment: str,
        identity: Reviewer,
        body: CommentWriteRequest,
        if_match: Revision = None,
    ):
        return write_comment(
            request,
            source,
            target,
            identity,
            body.body,
            comment,
            if_match_value(if_match),
        )

    @app.delete(thread + "/{comment}", dependencies=write)
    @access(ANNOTATOR_ACCESS)
    def remove(
        request: Request,
        source: str,
        target: str,
        comment: str,
        identity: Reviewer,
        if_match: Revision = None,
    ):
        return write_comment(
            request,
            source,
            target,
            identity,
            comment=comment,
            revision=if_match_value(if_match),
        )

    @app.patch(base + "/cell", dependencies=write)
    @access(ANNOTATOR_ACCESS)
    def edit_cell(request: Request, source: str, body: CellChange, identity: Reviewer):
        def update(runtime, row, store):
            columns = TrialColumns(runtime.store.paths.root)
            with blocking_file_lease(
                columns.path.with_suffix(".lock"), label="Trial review column"
            ):
                definition = _editable_column(
                    columns, identity, body.column, body.target != "trial"
                )
                _validate_annotator_column_value(body.value, definition)
                if body.target != "trial":
                    _require_result(runtime, row, body.target)
                store.cell(body.target, body.column, body.value, body.previous)
                return {"value": body.value}

        return _change(request, source, update)

    @app.patch("/api/trial-columns/cells", dependencies=write)
    @access(ANNOTATOR_ACCESS)
    def edit_cells(request: Request, body: TrialCellWrites, identity: Reviewer):
        runtime = writable_runtime(request)
        columns = TrialColumns(runtime.store.paths.root)
        sources = [group.source for group in body.groups]
        refs = runtime.catalog.review_source_refs(sources)
        if len(refs) != len(sources):
            raise ProblemException(404, "Trial not found")
        item_level = body.groups[0].cells[0].target != "trial"

        def write_group(group):
            ref = refs[group.source]
            store = ResultAnnotations(runtime.store.paths.root, ref)
            try:
                store.cells(
                    body.column,
                    [(cell.target, cell.value, cell.previous) for cell in group.cells],
                )
            except COMMENT_WRITE_ERRORS as exc:
                raise _translate_comment_error(exc) from exc
            return group.source

        def update():
            with blocking_file_lease(
                columns.path.with_suffix(".lock"), label="Trial review column"
            ):
                definition = _editable_column(
                    columns, identity, body.column, item_level
                )
                if runtime.catalog.review_source_refs(sources) != refs:
                    raise ProblemException(409, "Trial changed; refresh before editing")
                for group in body.groups:
                    if item_level:
                        results = runtime.catalog.sources.scoring_results(
                            refs[group.source]
                        )
                        keys = {item["key"] for item in results if item["key"]}
                        if not all(cell.target in keys for cell in group.cells):
                            raise ProblemException(
                                404, "Scoring result is missing or ambiguous"
                            )
                    for cell in group.cells:
                        _validate_annotator_column_value(cell.value, definition)
                return write_cell_groups(body.groups, write_group)

        payload = runtime.mutate_sources(
            "result-annotations", sources, list(refs.values()), update
        )
        return json_response(
            {**payload["result"], "generation": payload["generation"]},
            headers={"X-Peval-Invalidations": "catalog"},
        )

    @app.patch("/api/trial-columns", dependencies=admin)
    @access(ADMIN_ACCESS)
    def change_column(request: Request, body: ColumnChange):
        runtime = writable_runtime(request)
        columns = TrialColumns(runtime.store.paths.root)
        previous = (
            body.previous.model_dump(exclude_none=True) if body.previous else None
        )
        column = body.column.model_dump(exclude_none=True) if body.column else None
        try:
            if previous and column is None:
                result = _remove_column(runtime, columns, previous)
                if isinstance(result, OperationStatus):
                    return operation_response(result)
            else:

                def save():
                    if (
                        body.generation is not None
                        and runtime.catalog.generation != body.generation
                    ):
                        raise ProblemException(
                            409, "Review selection changed; reopen the column form"
                        )
                    return columns.update(previous, column)

                change = runtime.mutate_sources("review-column", [], [], save)
                result = {**change["result"], "generation": change["generation"]}
        except CollectionConflict as exc:
            raise ProblemException(409, str(exc)) from exc
        except ValueError as exc:
            raise ProblemException(400, str(exc)) from exc
        return json_response(result, headers={"X-Peval-Invalidations": "catalog"})

    @app.post("/api/trial-columns/targets", dependencies=admin)
    @access(ADMIN_ACCESS)
    def target_counts(request: Request, body: FillScope):
        return {
            **_targets(request.app.state.runtime, body, counts_only=True),
            "limit": MAX_METADATA_TARGETS,
        }

    @app.post("/api/trial-columns/fill", dependencies=admin)
    @access(ADMIN_ACCESS)
    def fill(request: Request, body: FillRequest):
        runtime = writable_runtime(request)
        if body.value is None:
            raise ProblemException(422, "A default value is required")
        generation, targets = _targets(runtime, body)
        if generation != body.generation:
            raise ProblemException(
                409, "Review selection changed; reopen the column form"
            )

        columns = TrialColumns(runtime.store.paths.root)
        definition = _column(columns, body.column, body.granularity)
        _validate_annotator_column_value(body.value, definition)

        def run(progress=None):
            expected = generation
            failures = []
            changed = 0
            processed = 0

            def update(batch):
                nonlocal changed, processed
                if _column(columns, body.column, body.granularity) != definition:
                    raise ProblemException(
                        409,
                        "Review selection or column changed. Reopen the column to fill remaining empty cells.",
                    )
                current_refs = runtime.catalog.review_source_refs(
                    key for key, _ in batch
                )
                for key, (ref, items) in batch:
                    if current_refs.get(key) != ref:
                        failures.append(
                            {"source": key, "error": "Trial changed or disappeared"}
                        )
                        processed += 1
                        continue
                    store = ResultAnnotations(runtime.store.paths.root, ref)
                    try:
                        if body.granularity == "item":
                            valid = {
                                item["key"]
                                for item in runtime.catalog.sources.scoring_results(ref)
                            }
                            if not items.issubset(valid):
                                raise ValueError("Scoring results changed")
                        changed += store.fill(
                            items if body.granularity == "item" else ["trial"],
                            body.column,
                            body.value,
                        )
                    except (ValueError, OSError) as exc:
                        failures.append({"source": key, "error": str(exc)})
                    processed += 1

            result = {"failures": failures}
            for batch in batched(targets.items(), FILL_SOURCE_BATCH_SIZE):
                try:
                    expected, _ = runtime.catalog.mutate_sources(
                        [ref for _, (ref, _) in batch],
                        lambda batch=batch: update(batch),
                    )
                except (CatalogBusyError, ProblemException, ValueError, OSError) as exc:
                    if not processed and not progress:
                        raise
                    result.update(
                        stopped=str(exc),
                        processed_sources=processed,
                        remaining_sources=len(targets) - processed,
                    )
                    expected = runtime.catalog.generation
                    break
                if progress:
                    progress("filling", processed, len(targets))
            return {"generation": expected, "result": {**result, "changed": changed}}

        if len(targets) > FILL_SOURCE_BATCH_SIZE:
            return operation_response(
                runtime.catalog.start_batched_operation("review-fill", run)
            )
        return json_response(run(), headers={"X-Peval-Invalidations": "catalog"})
