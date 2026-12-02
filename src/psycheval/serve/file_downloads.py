"""Attachments for the workspace file browsers."""

import re
import tempfile
from collections.abc import Callable, Iterable
from threading import BoundedSemaphore
from typing import Any, BinaryIO
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from psycheval.serve.api_http import ProblemException, content_disposition
from psycheval.state.media_types import FILE_TREE_ENTRY_LIMIT, PREVIEW_MAX_BYTES

_ARCHIVE_SLOTS = BoundedSemaphore(2)
ARCHIVE_MAX_BYTES = 256 * 1024 * 1024


def file_response_headers(
    filename: str, disposition: str = "attachment"
) -> dict[str, str]:
    return {
        "Content-Disposition": content_disposition(disposition, filename),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Referrer-Policy": "no-referrer",
    }


class _ArchiveResponse(StreamingResponse):
    def __init__(self, handle: BinaryIO, filename: str) -> None:
        self.handle = handle
        headers = file_response_headers(filename)
        headers["Content-Length"] = str(handle.tell())
        handle.seek(0)
        super().__init__(
            iter(lambda: handle.read(256 * 1024), b""),
            media_type="application/zip",
            headers=headers,
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.close()

    def close(self) -> None:
        if not self.handle.closed:
            try:
                self.handle.close()
            finally:
                _ARCHIVE_SLOTS.release()


def zip_download(
    filename: str,
    entries: Callable[[], Iterable[dict[str, Any]]],
    read_file: Callable[[str, int], bytes],
) -> StreamingResponse:
    if not _ARCHIVE_SLOTS.acquire(blocking=False):
        raise ProblemException(503, "Archive downloads are busy. Try again shortly.")
    handle = None
    try:
        members = []
        source_total = 0
        for entry in entries():
            if len(members) >= FILE_TREE_ENTRY_LIMIT:
                raise ProblemException(413, "Archive exceeds the entry limit")
            path = entry["path"]
            if re.search(r"[\\:\x00-\x1f\x7f]", path) or any(
                part in {"", ".", ".."} for part in path.split("/")
            ):
                raise ProblemException(
                    422, "File name cannot be represented safely in a ZIP"
                )
            if entry["kind"] != "directory":
                size = entry["size"]
                if size > PREVIEW_MAX_BYTES:
                    raise ProblemException(413, f"{path} exceeds the 32 MiB file limit")
                source_total += size
                if source_total > ARCHIVE_MAX_BYTES:
                    raise ProblemException(
                        413, "Archive exceeds the 256 MiB uncompressed size limit"
                    )
            members.append(entry)
        members.sort(key=lambda entry: entry["path"])
        handle = tempfile.TemporaryFile()
        archive_total = 0
        with ZipFile(handle, "w", compression=ZIP_DEFLATED, compresslevel=1) as archive:
            for entry in members:
                path = entry["path"]
                if entry["kind"] == "directory":
                    archive.mkdir(path)
                    continue
                content = read_file(path, entry["size"])
                archive_total += len(content)
                if archive_total > ARCHIVE_MAX_BYTES:
                    raise ProblemException(
                        413, "Archive exceeds the 256 MiB uncompressed size limit"
                    )
                archive.writestr(path, content)
        return _ArchiveResponse(handle, filename)
    except BaseException:
        try:
            if handle is not None:
                handle.close()
        finally:
            _ARCHIVE_SLOTS.release()
        raise
