"""Bounded, ordered workspace edits with per-owner write guards."""

from typing import Any, Literal

from fastapi import Depends, FastAPI, Request
from pydantic import Field, model_validator

from psycheval.serve.api_access import (
    ADMIN_ACCESS,
    access,
    mutation_guard,
    require_admin,
)
from psycheval.serve.api_http import ProblemException, etag, json_response
from psycheval.serve.api_models import MAX_FILL_CELLS, MAX_FILL_OWNERS, StrictRequest
from psycheval.serve.api_support import (
    harbor_error_status,
    workspace_write,
    writable_runtime,
)
from psycheval.serve.harbor_workspace import (
    HarborRevisionConflict,
    HarborWorkspaceError,
)
from psycheval.state.collections import CollectionConflict
from psycheval.workspace_views import WorkspaceViewConflict, WorkspaceViewNotFound


def validate_cell_groups(groups, identity, target, parent):
    if sum(len(group.cells) for group in groups) > MAX_FILL_CELLS:
        raise ValueError("Too many cell targets")
    if len({identity(group) for group in groups}) != len(groups):
        raise ValueError("Duplicate cell group")
    is_parent = target(groups[0].cells[0]) == parent
    for group in groups:
        keys = {target(cell) for cell in group.cells}
        if len(keys) != len(group.cells) or any(
            (key == parent) != is_parent for key in keys
        ):
            raise ValueError("Expected distinct cells of one granularity")
        if any(cell.value is None for cell in group.cells):
            raise ValueError("Fill requires populated values")


def write_cell_groups(groups, write, *, size=lambda group: len(group.cells)):
    """Publish completed owners even if a later owner fails its write guard."""
    saved = []
    for group in groups:
        try:
            saved.append(write(group))
        except (ProblemException, ValueError, OSError) as exc:
            failed = size(group)
            if isinstance(exc, ProblemException):
                problem = exc
            elif isinstance(exc, HarborRevisionConflict):
                problem = ProblemException(
                    412, str(exc), headers={"ETag": etag(exc.current)}
                )
            elif isinstance(exc, HarborWorkspaceError):
                problem = ProblemException(harbor_error_status(exc), str(exc))
            elif isinstance(exc, CollectionConflict):
                problem = ProblemException(409, str(exc))
            else:
                problem = ProblemException(
                    422 if isinstance(exc, ValueError) else 500,
                    "Cell write failed; refresh before retrying",
                )
            if not saved:
                # Keep the first failure's HTTP status and revision, and distinguish
                # an attempted owner from a preflight rejection of the request.
                problem.headers["X-Peval-Failed-Cells"] = str(failed)
                if problem is exc:
                    raise
                raise problem from exc
            return {"saved": saved, "failed": failed, "error": problem.detail}
    return {"saved": saved}


class SourceCell(StrictRequest):
    source: str
    previous: str | list[str]
    value: str | list[str]


class SourceWrites(StrictRequest):
    field: Literal["alias", "category", "tags"]
    items: list[SourceCell] = Field(min_length=1, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def distinct(self):
        if len({item.source for item in self.items}) != len(self.items):
            raise ValueError("Duplicate source")
        expected = list if self.field == "tags" else str
        for item in self.items:
            if not isinstance(item.previous, expected) or not isinstance(
                item.value, expected
            ):
                raise ValueError("Expected matching source field values")
        return self


class ViewCell(StrictRequest):
    name: str
    previous: str | dict[str, Any]
    value: str


class ViewWrites(StrictRequest):
    field: Literal["name", "notes", "configuration"]
    items: list[ViewCell] = Field(min_length=1, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def distinct(self):
        if len({item.name for item in self.items}) != len(self.items):
            raise ValueError("Duplicate Saved View")
        return self


def set_source_field(store, row, field, value):
    if field == "tags":
        store.set_source_tags_row(row, list(dict.fromkeys(value)))
    elif field == "alias":
        store.set_source_alias_row(row, (value or "").strip() or None)
    elif field == "category":
        store.set_source_category_row(row, (value or "").strip() or None)


def register_cell_routes(app: FastAPI):
    admin = [Depends(require_admin), Depends(mutation_guard)]

    @app.patch("/api/source-cells", dependencies=admin)
    @access(ADMIN_ACCESS)
    def patch_sources(request: Request, body: SourceWrites):
        runtime = writable_runtime(request)
        with runtime.catalog.source_batch() as refs:
            rows = {
                row["source_key"]: row
                for row in runtime.catalog.binding_rows(
                    source_keys=[item.source for item in body.items]
                )
            }

            def write(item):
                row = rows.get(item.source)
                if not row or row.get("last_status") == "missing":
                    raise ProblemException(404, "Source not found")
                current = row.get("source_" + body.field) or (
                    [] if body.field == "tags" else ""
                )
                if current != item.previous:
                    raise ProblemException(412, "Source changed; refresh before saving")
                try:
                    set_source_field(runtime.store, row, body.field, item.value)
                except ValueError as exc:
                    raise ProblemException(400, str(exc)) from exc
                refs.append(row["source_ref"])
                return item.source

            result = write_cell_groups(body.items, write, size=lambda _: 1)
        return json_response(result, headers={"X-Peval-Invalidations": "catalog"})

    @app.patch("/api/views", dependencies=admin)
    @access(ADMIN_ACCESS)
    def patch_views(request: Request, body: ViewWrites):
        runtime = writable_runtime(request)

        def write(item):
            try:
                view = runtime.workspace_views.update(
                    name=item.name,
                    field=body.field,
                    value=item.value,
                    previous=item.previous,
                )
            except WorkspaceViewConflict as exc:
                raise ProblemException(409, str(exc)) from exc
            except WorkspaceViewNotFound as exc:
                raise ProblemException(404, str(exc)) from exc
            except ValueError as exc:
                raise ProblemException(400, str(exc)) from exc
            return view.name

        with workspace_write(runtime):
            return json_response(write_cell_groups(body.items, write, size=lambda _: 1))
