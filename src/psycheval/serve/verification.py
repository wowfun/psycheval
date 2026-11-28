"""Read-only HTTP access to retained verification files."""

import re
from pathlib import Path

from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.background import BackgroundTask

from psycheval.serve import file_reveal
from psycheval.serve.api_access import (
    ADMIN_ACCESS,
    GUEST_ACCESS,
    access,
    mutation_guard,
    require_admin,
    require_localhost,
)
from psycheval.serve.api_http import (
    ProblemException,
    content_disposition,
    json_response,
)
from psycheval.serve.api_models import EmptyRequest
from psycheval.serve.api_support import harbor_workspace
from psycheval.serve.file_reveal import FileRevealUnavailable
from psycheval.serve.harbor_workspace import HarborNotFoundError
from psycheval.serve.media_preview import preview_response, safe_preview_subpath
from psycheval.serve.runtime import ServeRuntime
from psycheval.state.verification_files import (
    read_verification_file,
    read_verification_raw_file,
    resolve_verification_file_path,
    verification_file_tree,
)


def register_verification_routes(app: FastAPI) -> None:
    def verification_location(runtime: ServeRuntime, source_key: str):
        row = runtime.catalog.row_for_key(source_key)
        if row.get("kind") != "harbor-trial":
            return None
        return runtime.catalog.sources.verification_file_location(row["source_ref"])

    def verification_file_location(
        request: Request, source_key: str, file_id: str
    ) -> tuple[Path, Path]:
        if re.fullmatch(r"[0-9a-f]{24}", file_id) is None:
            raise ValueError("unknown verification file")
        location = verification_location(request.app.state.runtime, source_key)
        if location is None:
            raise ValueError("source has no retained verification files")
        return location

    @app.get("/api/verification-files/{source_key}")
    @access(GUEST_ACCESS)
    def verification_files(request: Request, source_key: str) -> JSONResponse:
        runtime: ServeRuntime = request.app.state.runtime
        try:
            location = verification_location(runtime, source_key)
            tree = verification_file_tree(*location) if location else []
        except (OSError, ValueError) as exc:
            raise ProblemException(404, str(exc)) from exc
        runtime.web_previews.attach_html_preview_urls(
            tree, kind="verification", base_scope=(source_key,)
        )
        return json_response({"tree": tree})

    @app.get("/api/verification-files/{source_key}/raw/{file_path:path}")
    @access(GUEST_ACCESS)
    def verification_raw_file(
        request: Request,
        source_key: str,
        file_path: str,
        download: str | None = None,
    ) -> Response:
        if download is not None:
            raise ProblemException(
                400, "Verification raw previews do not support downloads"
            )
        try:
            location = verification_location(request.app.state.runtime, source_key)
            if location is None:
                raise ValueError("source has no retained verification files")
            path, content = read_verification_raw_file(*location, file_path)
        except (OSError, ValueError) as exc:
            raise ProblemException(404, str(exc)) from exc
        return preview_response(path.name, content, path=path)

    @app.get("/api/media-preview/{token}/{file_path:path}")
    @access(GUEST_ACCESS)
    def scoped_media_preview(
        request: Request,
        token: str,
        file_path: str,
        download: str | None = None,
    ) -> Response:
        if download is not None:
            raise ProblemException(400, "Sandboxed previews do not support downloads")
        runtime: ServeRuntime = request.app.state.runtime
        grant = runtime.web_previews.resolve(token)
        if grant is None:
            raise ProblemException(404, "Preview session unavailable")
        try:
            subpath = safe_preview_subpath(file_path)
            if grant.kind == "verification":
                source_key, dir_posix = grant.scope
                location = verification_location(runtime, source_key)
                if location is None:
                    raise ValueError("source has no retained verification files")
                relative = (
                    f"{dir_posix}/{subpath.as_posix()}"
                    if dir_posix
                    else subpath.as_posix()
                )
                path, content = read_verification_raw_file(*location, relative)
            else:
                dataset_id, task, dir_posix = grant.scope
                if not dir_posix and subpath.parts[0] == "tests":
                    raise ValueError("task-root preview cannot read tests/")
                relative = (
                    f"{dir_posix}/{subpath.as_posix()}"
                    if dir_posix
                    else subpath.as_posix()
                )
                path, content = harbor_workspace(runtime.store, runtime).read_raw_file(
                    dataset_id, task, relative
                )
        except (HarborNotFoundError, OSError, ValueError) as exc:
            raise ProblemException(404, str(exc)) from exc
        return preview_response(
            path.name,
            content,
            path=path,
            request_origin=request.headers.get("origin"),
            allow_opaque_origin_cors=True,
        )

    @app.get(
        "/api/verification-files/{source_key}/{file_id}",
    )
    @access(GUEST_ACCESS)
    def verification_file(
        request: Request, source_key: str, file_id: str, download: bool = False
    ) -> Response:
        try:
            location = verification_file_location(request, source_key, file_id)
            content = read_verification_file(*location, file_id, download=download)
        except (OSError, ValueError) as exc:
            raise ProblemException(404, str(exc)) from exc
        if isinstance(content, dict):
            return json_response(content)
        headers = {
            "Content-Disposition": content_disposition(
                "attachment" if download else "inline", content.filename
            ),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
            "Referrer-Policy": "no-referrer",
        }
        if download:
            return StreamingResponse(
                content.chunks,
                media_type=content.media_type,
                headers=headers,
                background=BackgroundTask(content.close),
            )
        return Response(content.content, media_type=content.media_type, headers=headers)

    @app.post(
        "/api/verification-files/{source_key}/{file_id}/reveal",
        dependencies=[
            Depends(require_admin),
            Depends(require_localhost),
            Depends(mutation_guard),
        ],
    )
    @access(ADMIN_ACCESS)
    def reveal_verification_file(
        request: Request,
        source_key: str,
        file_id: str,
        body: EmptyRequest,
    ) -> JSONResponse:
        del body
        try:
            location = verification_file_location(request, source_key, file_id)
            path = resolve_verification_file_path(*location, file_id)
        except (OSError, ValueError) as exc:
            raise ProblemException(404, str(exc)) from exc
        try:
            file_reveal.reveal_in_file_manager(path)
        except FileRevealUnavailable as exc:
            raise ProblemException(503, str(exc)) from exc
        except ValueError as exc:
            raise ProblemException(404, str(exc)) from exc
        return json_response({"revealed": True})
