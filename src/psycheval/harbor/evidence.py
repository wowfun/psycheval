"""Immutable source reads, initial inputs and verifier evidence (stdlib only)."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from dataclasses import dataclass
from itertools import combinations
from pathlib import Path

_INPUT_EVIDENCE_ENTRY_LIMIT = 100_000
_INPUT_EVIDENCE_TOTAL_LIMIT = 256 * 1024 * 1024

IMAGE_MEDIA_TYPES = {
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
}


def detect_image_format(raw: bytes) -> str | None:
    """Detect supported raster/animated image formats from magic bytes (stdlib only)."""
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if raw[:6] in {b"GIF87a", b"GIF89a"}:
        return "gif"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "webp"
    return None


class EvidenceLimitError(ValueError):
    """Evidence exceeds an explicit input or publication budget."""


def _positive_limit(value: int, name: str) -> None:
    if type(value) is not int or value < 1:
        raise ValueError(f"{name} must be a positive integer")


def is_link(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0)
        & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    )


def _check_path(path: Path) -> None:
    for part in (path, *path.parents):
        try:
            if is_link(part.lstat()):
                raise ValueError(f"Linked evidence path: {part}")
        except FileNotFoundError:
            continue


def _clear_output(path: Path) -> None:
    """Remove an owned output without following its link or linked parents."""
    _check_path(path.parent)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return
    if is_link(info):
        if stat.S_ISDIR(info.st_mode) and not path.is_symlink():
            path.rmdir()  # Windows junction: remove the link, not its target.
        else:
            path.unlink()
    elif stat.S_ISDIR(info.st_mode):
        shutil.rmtree(path)
    else:
        path.unlink()


@dataclass(frozen=True)
class SourceSnapshot:
    path: Path
    content: bytes

    def __post_init__(self):
        object.__setattr__(self, "path", Path(self.path))
        object.__setattr__(self, "content", bytes(self.content))

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.content).hexdigest()

    @classmethod
    def read(cls, path: str | Path, *, max_bytes: int = 64 * 1024 * 1024):
        _positive_limit(max_bytes, "max_bytes")
        path = Path(path).absolute()
        _check_path(path)
        before = path.lstat()
        if not stat.S_ISREG(before.st_mode):
            raise ValueError(f"Source is not a regular file: {path}")
        with path.open("rb") as stream:
            opened = os.fstat(stream.fileno())
            if not os.path.samestat(before, opened) or (
                before.st_size,
                before.st_mtime_ns,
            ) != (opened.st_size, opened.st_mtime_ns):
                raise OSError("Source changed while opening")
            content = stream.read(max_bytes + 1)
            after = os.fstat(stream.fileno())
        if len(content) > max_bytes:
            raise EvidenceLimitError(f"Source exceeds {max_bytes} bytes")
        current = path.lstat()
        if (
            len(content) != opened.st_size
            or (after.st_size, after.st_mtime_ns)
            != (opened.st_size, opened.st_mtime_ns)
            or not os.path.samestat(opened, current)
            or (current.st_size, current.st_mtime_ns)
            != (opened.st_size, opened.st_mtime_ns)
        ):
            raise OSError("Source changed while reading")
        return cls(path, content)


def _capture_input_evidence(workdir, selected, state_dir, destination, *, check_cancel):
    """Freeze selected initial inputs and private preparation state as one publication."""
    if not isinstance(selected, list) or not all(isinstance(p, str) for p in selected):
        raise ValueError("prepared inputs must be a list of relative paths")
    for name in selected:
        if (
            not name
            or "\\" in name
            or ":" in name
            or "\x00" in name
            or any(
                part in {"", ".", ".."} or part.lower() == ".git"
                for part in name.split("/")
            )
        ):
            raise ValueError(f"invalid prepared input path: {name!r}")
    for root in (workdir, state_dir, destination):
        _check_path(root)
    roots = {
        "workspace": workdir,
        "preparation state": state_dir,
        "input evidence": destination,
    }
    for (first_name, first), (second_name, second) in combinations(roots.items(), 2):
        if first.is_relative_to(second) or second.is_relative_to(first):
            raise ValueError(f"{first_name} and {second_name} overlap")
    destination.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix=".input-evidence-", dir=destination.parent))
    backup = stage.with_name(stage.name + "-previous")
    entries = total = 0
    manifest = {}

    def capture_tree(source, names, target, label):
        nonlocal entries, total
        target.mkdir()
        seen, records = set(), []
        pending = [iter(source / name for name in names)]
        try:
            while pending:
                check_cancel()
                path = next(pending[-1], None)
                if path is None:
                    pending.pop()
                    continue
                relative = path.relative_to(source)
                identity = os.path.normcase(str(relative))
                if identity in seen:
                    continue
                seen.add(identity)
                entries += 1
                if entries > _INPUT_EVIDENCE_ENTRY_LIMIT:
                    raise EvidenceLimitError(
                        "initial input evidence exceeds 100000 entries"
                    )
                if any(part.lower() == ".git" for part in relative.parts):
                    raise ValueError("initial input evidence cannot include .git")
                info = path.lstat()
                output = target / relative
                if stat.S_ISDIR(info.st_mode):
                    _check_path(path)
                    output.mkdir(parents=True, exist_ok=True)
                    pending.append(path.iterdir())
                    continue
                snapshot = SourceSnapshot.read(path)
                total += len(snapshot.content)
                if total > _INPUT_EVIDENCE_TOTAL_LIMIT:
                    raise EvidenceLimitError("initial input evidence exceeds 256 MiB")
                check_cancel()
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(snapshot.content)
                records.append(
                    {
                        "path": relative.as_posix(),
                        "bytes": len(snapshot.content),
                        "sha256": snapshot.sha256,
                    }
                )
        except FileNotFoundError as error:
            raise ValueError(f"missing {label} path: {error.filename}") from error
        finally:
            for iterator in pending:
                close = getattr(iterator, "close", None)
                if close:
                    close()
        return sorted(records, key=lambda item: item["path"])

    try:
        manifest["inputs"] = capture_tree(
            workdir, selected, stage / "inputs", "prepared input"
        )
        manifest["preparation_state"] = capture_tree(
            state_dir, ["."], stage / "preparation_state", "preparation state"
        )
        (stage / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        check_cancel()
        _check_path(destination)
        if destination.exists():
            destination.rename(backup)
        try:
            stage.rename(destination)
        except BaseException as error:
            if backup.exists():
                try:
                    backup.rename(destination)
                except OSError as restore_error:
                    error.add_note(
                        f"Previous input evidence retained at {backup}: {restore_error}"
                    )
            raise
        _clear_output(backup)
    finally:
        _clear_output(stage)


class EvidenceWriter:
    """Own only the manifest, artifact_text, artifact_images and raw_artifacts in one attempt."""

    def __init__(
        self,
        directory: str | Path,
        *,
        max_total_bytes: int = 256 * 1024 * 1024,
        max_artifacts: int = 64,
        max_text_bytes: int = 4 * 1024 * 1024,
        max_image_bytes: int = 16 * 1024 * 1024,
    ):
        for name, limit in (
            ("max_total_bytes", max_total_bytes),
            ("max_artifacts", max_artifacts),
            ("max_text_bytes", max_text_bytes),
            ("max_image_bytes", max_image_bytes),
        ):
            _positive_limit(limit, name)
        self.directory = Path(directory).absolute()
        self.max_total_bytes = max_total_bytes
        self.max_artifacts = max_artifacts
        self.max_text_bytes = max_text_bytes
        self.max_image_bytes = max_image_bytes
        self._written_bytes = 0
        self._records: dict[str, dict] = {}
        self._paths: set[str] = set()
        self._active = False

    def __enter__(self):
        if self._active:
            raise RuntimeError("EvidenceWriter is already active")
        _check_path(self.directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        for name in (
            "artifact_manifest.json",
            "artifact_text",
            "artifact_images",
            "raw_artifacts",
        ):
            _clear_output(self.directory / name)
        self._records.clear()
        self._paths.clear()
        self._written_bytes = 0
        self._active = True
        return self

    def _id(self, artifact_id: str):
        if not self._active:
            raise RuntimeError("Use EvidenceWriter as a context manager")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", artifact_id):
            raise ValueError("Invalid artifact id")
        if artifact_id in self._records:
            raise ValueError(f"Duplicate artifact id: {artifact_id}")
        if len(self._records) >= self.max_artifacts:
            raise EvidenceLimitError(f"Evidence exceeds {self.max_artifacts} artifacts")

    def _write(self, relative: str, content: bytes):
        if not self._active:
            raise RuntimeError("Use EvidenceWriter as a context manager")
        if self._written_bytes + len(content) > self.max_total_bytes:
            raise EvidenceLimitError(
                f"Evidence exceeds {self.max_total_bytes} total bytes"
            )
        if relative == "artifact_manifest.json" and len(content) > 1024 * 1024:
            raise EvidenceLimitError("Evidence manifest exceeds 1048576 bytes")
        path = self.directory / relative
        _check_path(path)
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(prefix=".evidence-", dir=path.parent)
        try:
            with os.fdopen(fd, "wb") as stream:
                stream.write(content)
            os.replace(temporary, path)
            self._written_bytes += len(content)
        finally:
            Path(temporary).unlink(missing_ok=True)

    def capture(
        self,
        artifact_id: str,
        source: str | Path | SourceSnapshot,
        *,
        max_bytes: int = 64 * 1024 * 1024,
    ):
        self._id(artifact_id)
        _positive_limit(max_bytes, "max_bytes")
        snapshot = (
            source
            if isinstance(source, SourceSnapshot)
            else SourceSnapshot.read(source, max_bytes=max_bytes)
        )
        if len(snapshot.content) > max_bytes:
            raise EvidenceLimitError(f"Source exceeds {max_bytes} bytes")
        extension = snapshot.path.suffix.lower().lstrip(".")
        if not re.fullmatch(r"[a-z0-9]+", extension):
            raise ValueError("Source needs a format extension")
        relative = f"raw_artifacts/{artifact_id}.{extension}"
        if relative.casefold() in self._paths:
            raise ValueError(f"Duplicate evidence path: {relative}")
        self._write(relative, snapshot.content)
        self._paths.add(relative.casefold())
        self._records[artifact_id] = {
            "id": artifact_id,
            "type": f"raw_{extension}",
            "source_path": str(snapshot.path),
            "verifier_raw_path": relative,
            "sha256": snapshot.sha256,
            "bytes": len(snapshot.content),
            "extract_status": "ok",
        }
        return snapshot

    def _validate_relative_path(
        self, relative: str, *, root_dir: str, error_message: str
    ) -> list[str]:
        parts = relative.replace("\\", "/").split("/")
        if (
            len(parts) < 2
            or parts[0] != root_dir
            or any(
                not re.fullmatch(r"[A-Za-z0-9_.-]+", p) or p in {".", ".."}
                for p in parts
            )
        ):
            raise ValueError(error_message)
        return parts

    def add_text(
        self,
        artifact_id: str,
        text: str,
        *,
        source_id: str | None = None,
        path: str | None = None,
    ):
        self._id(artifact_id)
        if source_id is not None and source_id not in self._records:
            raise ValueError(f"Unknown source artifact: {source_id}")
        relative = path or f"artifact_text/{artifact_id}.md"
        parts = self._validate_relative_path(
            relative,
            root_dir="artifact_text",
            error_message="Text path must be a Markdown path under artifact_text",
        )
        if not parts[-1].endswith(".md"):
            raise ValueError("Text path must be a Markdown path under artifact_text")
        relative = "/".join(parts)
        if relative.casefold() in self._paths:
            raise ValueError(f"Duplicate evidence path: {relative}")
        if len(text) > self.max_text_bytes:
            raise EvidenceLimitError(f"Text exceeds {self.max_text_bytes} UTF-8 bytes")
        content = text.encode("utf-8")
        if len(content) > self.max_text_bytes:
            raise EvidenceLimitError(f"Text exceeds {self.max_text_bytes} UTF-8 bytes")
        self._write(relative, content)
        self._paths.add(relative.casefold())
        self._records[artifact_id] = {
            "id": artifact_id,
            "type": "md",
            "source_path": relative,
            "text_path": relative,
            "sha256": hashlib.sha256(content).hexdigest(),
            "bytes": len(content),
            "extract_status": "ok" if text.strip() else "missing",
            **({"source_artifact_id": source_id} if source_id else {}),
        }

    def add_image(
        self,
        artifact_id: str,
        source: str | Path | SourceSnapshot | bytes | bytearray,
        *,
        format: str | None = None,
        source_id: str | None = None,
        path: str | None = None,
        max_bytes: int | None = None,
    ):
        self._id(artifact_id)
        if source_id is not None and source_id not in self._records:
            raise ValueError(f"Unknown source artifact: {source_id}")
        limit = self.max_image_bytes if max_bytes is None else max_bytes
        _positive_limit(limit, "max_bytes")
        if isinstance(source, (bytes, bytearray)):
            content = bytes(source)
            if len(content) > limit:
                raise EvidenceLimitError(f"Image exceeds {limit} bytes")
            inferred_ext = None
        elif isinstance(source, SourceSnapshot):
            content = source.content
            if len(content) > limit:
                raise EvidenceLimitError(f"Image exceeds {limit} bytes")
            inferred_ext = source.path.suffix.lower().lstrip(".") or None
        else:
            snapshot = SourceSnapshot.read(source, max_bytes=limit)
            content = snapshot.content
            inferred_ext = snapshot.path.suffix.lower().lstrip(".") or None
        if not content:
            raise ValueError("Image evidence must not be empty")
        detected = detect_image_format(content)
        if detected is None:
            raise ValueError("Unsupported or invalid image bytes")
        if format is not None:
            requested = format.lower().lstrip(".")
            if requested not in IMAGE_MEDIA_TYPES:
                raise ValueError(f"Unsupported image format: {format!r}")
            canonical_requested = "jpeg" if requested == "jpg" else requested
            if canonical_requested != detected:
                raise ValueError(
                    f"Image bytes are {detected}, not declared format {format!r}"
                )
            ext = requested
        elif inferred_ext in IMAGE_MEDIA_TYPES:
            canonical_inferred = "jpeg" if inferred_ext == "jpg" else inferred_ext
            if canonical_inferred != detected:
                raise ValueError(
                    f"Image bytes are {detected}, not filename format {inferred_ext!r}"
                )
            ext = inferred_ext
        else:
            ext = "jpg" if detected == "jpeg" else detected
        relative = path or f"artifact_images/{artifact_id}.{ext}"
        error_message = (
            f"Image path must be a matching {detected} path under artifact_images"
        )
        parts = self._validate_relative_path(
            relative, root_dir="artifact_images", error_message=error_message
        )
        suffix = Path(parts[-1]).suffix.lower().lstrip(".")
        canonical_suffix = "jpeg" if suffix == "jpg" else suffix
        if canonical_suffix != detected:
            raise ValueError(error_message)
        relative = "/".join(parts)
        if relative.casefold() in self._paths:
            raise ValueError(f"Duplicate evidence path: {relative}")
        self._write(relative, content)
        self._paths.add(relative.casefold())
        self._records[artifact_id] = {
            "id": artifact_id,
            "type": detected,
            "media_type": IMAGE_MEDIA_TYPES[detected],
            "source_path": relative,
            "image_path": relative,
            "sha256": hashlib.sha256(content).hexdigest(),
            "bytes": len(content),
            "extract_status": "ok",
            **({"source_artifact_id": source_id} if source_id else {}),
        }

    def unavailable(
        self,
        artifact_id: str,
        reason: str,
        *,
        status: str = "missing",
        artifact_type: str = "md",
    ):
        self._id(artifact_id)
        if status not in {"missing", "error"}:
            raise ValueError("Unavailable status must be missing or error")
        if not isinstance(artifact_type, str) or not artifact_type.strip():
            raise ValueError("Unavailable artifact_type must be a nonempty string")
        self._records[artifact_id] = {
            "id": artifact_id,
            "type": artifact_type.strip(),
            "extract_status": status,
            "reason": reason,
        }

    def __exit__(self, kind, value, traceback):
        if not self._active:
            raise RuntimeError("EvidenceWriter is not active")
        try:
            if kind is None:
                self._write(
                    "artifact_manifest.json",
                    json.dumps(
                        {"artifacts": list(self._records.values())},
                        ensure_ascii=False,
                        indent=2,
                    ).encode("utf-8"),
                )
        finally:
            self._active = False
