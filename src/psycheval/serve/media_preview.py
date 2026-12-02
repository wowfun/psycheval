"""Shared inline media CSP responses and directory-scoped HTML preview tokens."""

from __future__ import annotations

import re
import secrets
import time
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from threading import Lock
from typing import Any, Literal
from urllib.parse import quote

from fastapi.responses import Response

from psycheval.serve.api_http import ProblemException, content_disposition
from psycheval.state.media_types import (
    ASSET_MEDIA_TYPES,
    PREVIEW_MAX_BYTES,
    RASTER_IMAGE_TYPES,
    SVG_SUFFIX,
    WEB_SUFFIXES,
    media_type_for_path,
    preview_kind_for_suffix,
)

__all__ = [
    "ASSET_MEDIA_TYPES",
    "PREVIEW_MAX_BYTES",
    "RASTER_IMAGE_TYPES",
    "STATIC_PREVIEW_CSP",
    "SVG_PREVIEW_CSP",
    "SVG_SUFFIX",
    "WEB_PREVIEW_CSP",
    "WEB_SUFFIXES",
    "WebPreviewGrant",
    "WebPreviewTokenStore",
    "media_type_for_path",
    "preview_kind_for_suffix",
    "preview_response",
    "safe_preview_subpath",
]

WEB_PREVIEW_CSP = "; ".join(
    [
        "default-src 'none'",
        "sandbox allow-scripts",
        "script-src 'unsafe-inline' 'wasm-unsafe-eval' http: https: data: blob:",
        "style-src 'unsafe-inline' http: https: data: blob:",
        "img-src http: https: data: blob:",
        "media-src http: https: data: blob:",
        "font-src http: https: data: blob:",
        "connect-src http: https: data: blob:",
        "worker-src blob:",
        "child-src blob:",
        "frame-src http: https: data: blob:",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
    ]
)

SVG_PREVIEW_CSP = (
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"
)

STATIC_PREVIEW_CSP = "sandbox"

_TOKEN_RE = re.compile(r"[A-Za-z0-9_-]{24,64}")


@dataclass(frozen=True, slots=True)
class WebPreviewGrant:
    kind: Literal["verification", "task"]
    scope: tuple[str, ...]
    expires_at: float


class WebPreviewTokenStore:
    """Bounded, short-lived, directory-scoped capability tokens for HTML previews."""

    def __init__(self, *, ttl_sec: float = 1800.0, max_entries: int = 256) -> None:
        self._ttl_sec = ttl_sec
        self._max_entries = max_entries
        self._lock = Lock()
        self._grants: OrderedDict[str, WebPreviewGrant] = OrderedDict()
        self._by_scope: dict[tuple[str, tuple[str, ...]], str] = {}

    def _evict_expired(self, now: float) -> None:
        expired = [
            token for token, grant in self._grants.items() if grant.expires_at <= now
        ]
        for token in expired:
            grant = self._grants.pop(token)
            if self._by_scope.get((grant.kind, grant.scope)) == token:
                self._by_scope.pop((grant.kind, grant.scope), None)

    def mint(
        self, kind: Literal["verification", "task"], scope: tuple[str, ...]
    ) -> str:
        now = time.monotonic()
        scope_key = (kind, scope)
        with self._lock:
            self._evict_expired(now)
            existing = self._by_scope.get(scope_key)
            if existing is not None and existing in self._grants:
                self._grants[existing] = WebPreviewGrant(
                    kind=kind, scope=scope, expires_at=now + self._ttl_sec
                )
                self._grants.move_to_end(existing)
                return existing
            token = secrets.token_urlsafe(24)
            self._grants[token] = WebPreviewGrant(
                kind=kind, scope=scope, expires_at=now + self._ttl_sec
            )
            self._by_scope[scope_key] = token
            while len(self._grants) > self._max_entries:
                old_token, old_grant = self._grants.popitem(last=False)
                if self._by_scope.get((old_grant.kind, old_grant.scope)) == old_token:
                    self._by_scope.pop((old_grant.kind, old_grant.scope), None)
            return token

    def resolve(self, token: str) -> WebPreviewGrant | None:
        if not isinstance(token, str) or _TOKEN_RE.fullmatch(token) is None:
            return None
        now = time.monotonic()
        with self._lock:
            self._evict_expired(now)
            grant = self._grants.get(token)
            if grant is None:
                return None
            self._grants.move_to_end(token)
            return grant

    def attach_html_preview_urls(
        self,
        tree: list[dict[str, Any]],
        *,
        kind: Literal["verification", "task"],
        base_scope: tuple[str, ...],
    ) -> list[dict[str, Any]]:
        for item in tree:
            if item.get("kind") != "file" or item.get("preview_kind") != "html":
                continue
            path_text = item.get("path")
            if not isinstance(path_text, str) or not path_text:
                continue
            posix = PurePosixPath(path_text)
            dir_posix = (
                "" if posix.parent == PurePosixPath(".") else posix.parent.as_posix()
            )
            token = self.mint(kind, (*base_scope, dir_posix))
            item["preview_url"] = (
                f"/api/media-preview/{token}/{quote(posix.name, safe='')}"
            )
        return tree


def require_preview_asset(file_path: str, *, scoped: bool = False) -> None:
    suffix = PurePosixPath(file_path).suffix.lower()
    # Standalone text is served by the bounded text viewer. Sandboxed HTML
    # may also request known data formats for its sibling resources.
    if suffix not in ASSET_MEDIA_TYPES or (
        not scoped
        and suffix
        in {
            ".txt",
            ".log",
            ".md",
            ".markdown",
            ".yaml",
            ".yml",
            ".json",
            ".map",
            ".csv",
            ".xml",
        }
    ):
        raise ProblemException(404, "File is unavailable for inline preview")


def safe_preview_subpath(file_path: str) -> PurePosixPath:
    """Validate one relative POSIX path inside a scoped preview directory."""
    if (
        not isinstance(file_path, str)
        or not file_path
        or "\\" in file_path
        or "\x00" in file_path
    ):
        raise ValueError("invalid preview path")
    posix = PurePosixPath(file_path)
    if (
        posix.is_absolute()
        or not posix.parts
        or any(part in {"", ".", "..", "__pycache__"} for part in posix.parts)
    ):
        raise ValueError("invalid preview path")
    return posix


def preview_response(
    filename: str,
    content: bytes,
    *,
    path: Path,
    request_origin: str | None = None,
    allow_opaque_origin_cors: bool = False,
) -> Response:
    suffix = path.suffix.lower()
    if suffix in WEB_SUFFIXES:
        csp = WEB_PREVIEW_CSP
    elif suffix == SVG_SUFFIX:
        csp = SVG_PREVIEW_CSP
    else:
        csp = STATIC_PREVIEW_CSP
    headers = {
        "Content-Disposition": content_disposition("inline", filename),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": csp,
        "Referrer-Policy": "no-referrer",
    }
    if allow_opaque_origin_cors:
        headers["Vary"] = "Origin"
        if request_origin == "null":
            headers["Access-Control-Allow-Origin"] = "null"
    return Response(content, media_type=media_type_for_path(path), headers=headers)
