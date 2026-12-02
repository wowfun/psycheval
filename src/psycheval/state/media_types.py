"""Shared media-preview classification, MIME types, and byte limits."""

from __future__ import annotations

import mimetypes
from pathlib import Path

FILE_TREE_ENTRY_LIMIT = 10_000
PREVIEW_MAX_BYTES = 32 * 1024 * 1024

RASTER_IMAGE_TYPES = {
    ".apng": "image/apng",
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
}

SVG_SUFFIX = ".svg"
WEB_SUFFIXES = frozenset({".html", ".htm"})

ASSET_MEDIA_TYPES = {
    **RASTER_IMAGE_TYPES,
    ".svg": "image/svg+xml",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".cjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".wasm": "application/wasm",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".ogg": "audio/ogg",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".xml": "application/xml; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".yaml": "application/yaml; charset=utf-8",
    ".yml": "application/yaml; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
    ".glsl": "text/plain; charset=utf-8",
    ".vert": "text/plain; charset=utf-8",
    ".frag": "text/plain; charset=utf-8",
    ".obj": "text/plain; charset=utf-8",
    ".mtl": "text/plain; charset=utf-8",
    ".gltf": "model/gltf+json",
    ".glb": "model/gltf-binary",
}


def preview_kind_for_suffix(
    suffix: str, *, size: int | None = None, is_text: bool = False
) -> str | None:
    ext = suffix.lower()
    within_limit = size is None or size <= PREVIEW_MAX_BYTES
    if ext in RASTER_IMAGE_TYPES:
        return "image" if within_limit else None
    if ext == SVG_SUFFIX:
        return "svg" if within_limit else ("text" if is_text else None)
    if ext in WEB_SUFFIXES:
        return "html" if within_limit else ("text" if is_text else None)
    if is_text:
        return "text"
    return None


def media_type_for_path(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix in ASSET_MEDIA_TYPES:
        return ASSET_MEDIA_TYPES[suffix]
    return mimetypes.guess_type(path.name)[0] or "application/octet-stream"
