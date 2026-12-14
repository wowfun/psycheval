"""Workspace-owned plain-text comment threads for Tasks, scoring items and Trial results."""

from __future__ import annotations

import hashlib
import json
import re
import time
import tomllib
import unicodedata
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from psycheval.file_access import blocking_file_lease
from psycheval.jobs.storage import read_bytes, safe_path, write_text
from psycheval.state.task_columns import TrialColumns
from psycheval.state.workspace_source_models import HARBOR_OVERLAY_ROOT

COMMENT_SCHEMA_VERSION = 1
COMMENT_BODY_MAX_BYTES = 8 * 1024
MAX_COMMENTS_PER_TARGET = 200
COMMENTS_FILE_MAX_BYTES = 4 * 1024 * 1024
DATASET_MANIFEST_MAX_BYTES = 256 * 1024
DATASET_KEY_MAX_LEN = 128
SCORING_COMMENTS_FILENAME = "scoring_comments.json"
SOURCE_COMMENTS_FILENAME = "review_comments.json"
SCORING_COMMENTS_LOCK = "scoring-comments.lock"
SOURCE_COMMENTS_LOCK = "source-comments.lock"
_DATASET_KEY_UNSAFE_RE = re.compile(r"[^a-z0-9._-]+")
_DATASET_KEY_DASHES_RE = re.compile(r"-{2,}")
_WINDOWS_RESERVED_NAMES = frozenset(
    {"con", "prn", "aux", "nul"}
    | {f"com{i}" for i in range(1, 10)}
    | {f"lpt{i}" for i in range(1, 10)}
)


class CommentConflict(ValueError):
    """The comment changed since the editor loaded it."""

    def __init__(
        self,
        message: str,
        *,
        current_revision: str | None = None,
        current_comment: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.current_revision = current_revision
        self.current_comment = current_comment


class CommentNotFound(LookupError):
    """The requested comment does not exist."""


class CommentForbidden(PermissionError):
    """The authenticated user cannot modify or delete this comment."""


def validate_comment_body(value: Any) -> str:
    if not isinstance(value, str):
        raise ValueError("Comment body must be text")
    normalized = value.strip()
    if not normalized:
        raise ValueError("Comment body must not be empty")
    if len(normalized.encode("utf-8")) > COMMENT_BODY_MAX_BYTES:
        raise ValueError(
            f"Comment body must be at most {COMMENT_BODY_MAX_BYTES} UTF-8 bytes"
        )
    if any(
        ch not in {"\n", "\r", "\t"} and unicodedata.category(ch) == "Cc"
        for ch in normalized
    ):
        raise ValueError("Comment body contains invalid control characters")
    return normalized


def comment_revision(comment: dict[str, Any]) -> str:
    payload = json.dumps(
        [
            comment.get("id"),
            comment.get("updated_at_ms"),
            comment.get("body"),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:24]


def _strip_revision(comment: dict[str, Any]) -> dict[str, Any]:
    result: dict[str, Any] = {
        "id": str(comment["id"]).strip(),
        "body": str(comment["body"]),
    }
    author_id = comment.get("author_id")
    if isinstance(author_id, str) and author_id.strip():
        result["author_id"] = author_id.strip()
    updated = comment.get("updated_at_ms")
    if type(updated) is int:
        result["updated_at_ms"] = updated
    return result


def _with_revision(comment: dict[str, Any]) -> dict[str, Any]:
    normalized = _strip_revision(comment)
    normalized["revision"] = comment_revision(normalized)
    return normalized


def can_mutate_comment(
    comment: dict[str, Any], *, role: str, user_id: str | None
) -> bool:
    if role == "admin":
        return True
    if role == "annotator" and user_id and user_id.casefold() != "admin":
        return comment.get("author_id") == user_id
    return False


def format_comments_for_export(comments: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for item in comments:
        if not isinstance(item, dict):
            continue
        author = str(item.get("author_id") or "").strip()
        body = str(item.get("body") or "").strip()
        if not body:
            continue
        timestamp = item.get("updated_at_ms")
        stamp = ""
        if isinstance(timestamp, int) and not isinstance(timestamp, bool):
            stamp = datetime.fromtimestamp(timestamp / 1000, tz=timezone.utc).strftime(
                "%Y-%m-%d %H:%M UTC"
            )
        prefix = (
            f"[{author} @ {stamp}]"
            if author and stamp
            else f"[{author}]"
            if author
            else f"[{stamp}]"
            if stamp
            else ""
        )
        lines.append(f"{prefix} {body}".strip())
    return "\n\n".join(lines)


def _valid_stored_comment(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    cid = value.get("id")
    body = value.get("body")
    if (
        not isinstance(cid, str)
        or not cid.strip()
        or not isinstance(body, str)
        or not body.strip()
    ):
        return None
    author_id = value.get("author_id")
    if author_id is not None and not isinstance(author_id, str):
        return None
    updated = value.get("updated_at_ms")
    if updated is not None and type(updated) is not int:
        return None
    return _with_revision(value)


def _parse_comment_list(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    result: list[dict[str, Any]] = []
    for item in raw[:MAX_COMMENTS_PER_TARGET]:
        normalized = _valid_stored_comment(item)
        if normalized is not None:
            result.append(normalized)
    return result


def _new_comment(body: str, *, author_id: str) -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    return _with_revision(
        {
            "id": f"c_{uuid.uuid4().hex[:16]}",
            "body": body,
            "author_id": author_id,
            "updated_at_ms": now_ms,
        }
    )


def _append_comment(
    comments: list[dict[str, Any]],
    body: str,
    *,
    author_id: str,
    target_label: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    if len(comments) >= MAX_COMMENTS_PER_TARGET:
        raise ValueError(
            f"At most {MAX_COMMENTS_PER_TARGET} comments are allowed per {target_label}"
        )
    created = _new_comment(body, author_id=author_id)
    updated_list = [*comments, created]
    return created, updated_list


def _edit_comment(
    comments: list[dict[str, Any]],
    comment_id: str,
    body: str,
    *,
    role: str,
    user_id: str | None,
    expected_revision: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    index = next(
        (i for i, item in enumerate(comments) if item["id"] == comment_id),
        None,
    )
    if index is None:
        raise CommentNotFound("Comment not found")
    current = comments[index]
    if not can_mutate_comment(current, role=role, user_id=user_id):
        raise CommentForbidden("You can only edit your own comments")
    if current["revision"] != expected_revision:
        raise CommentConflict(
            "Comment changed elsewhere; refresh before saving",
            current_revision=current["revision"],
            current_comment=current,
        )
    prev_updated = current.get("updated_at_ms")
    now_ms = max(
        int(time.time() * 1000),
        (prev_updated + 1) if type(prev_updated) is int else 0,
    )
    updated = _with_revision({**current, "body": body, "updated_at_ms": now_ms})
    updated_list = list(comments)
    updated_list[index] = updated
    return updated, updated_list


def _remove_comment(
    comments: list[dict[str, Any]],
    comment_id: str,
    *,
    role: str,
    user_id: str | None,
    expected_revision: str,
) -> list[dict[str, Any]]:
    index = next(
        (i for i, item in enumerate(comments) if item["id"] == comment_id),
        None,
    )
    if index is None:
        raise CommentNotFound("Comment not found")
    current = comments[index]
    if not can_mutate_comment(current, role=role, user_id=user_id):
        raise CommentForbidden("You can only delete your own comments")
    if current["revision"] != expected_revision:
        raise CommentConflict(
            "Comment changed elsewhere; refresh before deleting",
            current_revision=current["revision"],
            current_comment=current,
        )
    return [item for i, item in enumerate(comments) if i != index]


def _write_overlay(target: Path, payload: dict[str, Any]) -> None:
    encoded = json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if len(encoded.encode("utf-8")) > COMMENTS_FILE_MAX_BYTES:
        raise ValueError(
            f"Comments overlay exceeds the {COMMENTS_FILE_MAX_BYTES // (1024 * 1024)} MiB limit"
        )
    write_text(target, encoded)


@dataclass
class TaskThreads:
    items: dict[str, list[dict[str, Any]]] = dataclass_field(default_factory=dict)
    task_comments: list[dict[str, Any]] = dataclass_field(default_factory=list)

    def __bool__(self) -> bool:
        return bool(self.items or self.task_comments)

    def thread(self, item_key: str | None) -> list[dict[str, Any]]:
        return self.task_comments if item_key is None else self.items.get(item_key, [])

    def replace(self, item_key: str | None, comments: list[dict[str, Any]]) -> None:
        if item_key is None:
            self.task_comments = comments
        elif comments:
            self.items[item_key] = comments
        else:
            self.items.pop(item_key, None)


def attach_task_comments(
    task_summary: dict[str, Any],
    threads: TaskThreads | None,
) -> dict[str, Any]:
    """Return a shallow copy of task_summary with Task and scoring-item comments merged."""
    threads = threads or TaskThreads()
    task_comments = threads.items
    raw_items = task_summary.get("scoring_items")
    items = raw_items if isinstance(raw_items, list) else []
    attached_items = []
    total = 0
    for item in items:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        comments = list(task_comments.get(key, ()))
        total += len(comments)
        attached_items.append({**item, "comments": comments})
    return {
        **task_summary,
        "scoring_items": attached_items,
        "scoring_comments": {
            key: list(value) for key, value in task_comments.items() if value
        },
        "scoring_comment_count": total,
        "task_comments": threads.task_comments,
    }


def normalize_dataset_comment_key(value: str) -> str:
    """Normalize a Dataset ID or manifest name into a cross-platform path segment."""
    if not isinstance(value, str):
        raise ValueError("Dataset comment key must be a string")
    normalized = value.strip().lower()
    normalized = _DATASET_KEY_UNSAFE_RE.sub("-", normalized)
    normalized = _DATASET_KEY_DASHES_RE.sub("-", normalized)
    normalized = normalized.strip(".-")
    if len(normalized) > DATASET_KEY_MAX_LEN:
        normalized = normalized[:DATASET_KEY_MAX_LEN].rstrip(".-")
    if not normalized or normalized in {".", ".."}:
        raise ValueError(f"Invalid dataset comment key: {value!r}")
    if normalized.split(".", 1)[0] in _WINDOWS_RESERVED_NAMES:
        normalized = f"dataset-{normalized}"
    return normalized


def _manifest_dataset_name(data: Mapping[str, Any]) -> str | None:
    dataset = data.get("dataset")
    if not isinstance(dataset, Mapping):
        return None
    for field in ("id", "name"):
        raw_value = dataset.get(field)
        if isinstance(raw_value, str) and raw_value.strip():
            return raw_value.strip()
    return None


def _read_dataset_manifest_name(
    dataset_root: Path, *, dataset_format: str | None = None
) -> str | None:
    candidates: list[tuple[Path, bool]] = [(dataset_root / "dataset.toml", False)]
    if dataset_format in {None, "workbuddy.v1"}:
        candidates.extend(
            (parent / "dataset.toml", True) for parent in dataset_root.parents
        )
    for manifest_path, require_workbuddy in candidates:
        try:
            raw = read_bytes(manifest_path, DATASET_MANIFEST_MAX_BYTES)
        except (FileNotFoundError, OSError, ValueError):
            continue
        try:
            data = tomllib.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, tomllib.TOMLDecodeError):
            return None
        dataset = data.get("dataset")
        if not isinstance(dataset, dict):
            if require_workbuddy:
                continue
            return None
        if require_workbuddy and dataset.get("schema") != "workbuddy.dataset.v1":
            continue
        name = _manifest_dataset_name(data)
        if name:
            return name
        if not require_workbuddy:
            return None
    return None


def resolve_dataset_comment_key(
    dataset_path: Path,
    *,
    dataset_id: str | None = None,
    dataset_format: str | None = None,
    manifest: Mapping[str, Any] | None = None,
) -> str:
    """Resolve the portable <dataset> key for .peval/datasets/<dataset>/<task>/."""
    resolved = Path(dataset_path).expanduser().resolve()
    manifest_name = _manifest_dataset_name(manifest) if manifest else None
    if manifest_name is None:
        manifest_name = _read_dataset_manifest_name(
            resolved, dataset_format=dataset_format
        )
    if manifest_name:
        try:
            return normalize_dataset_comment_key(manifest_name)
        except ValueError:
            pass
    if resolved.name:
        try:
            return normalize_dataset_comment_key(resolved.name)
        except ValueError:
            pass
    if dataset_id:
        return normalize_dataset_comment_key(dataset_id)
    raise ValueError(f"Cannot derive dataset comment key from {dataset_path}")


def _validate_task_segment(task_directory: str) -> str:
    if not isinstance(task_directory, str):
        raise ValueError("Task directory must be a string")
    name = task_directory.strip()
    if not name or name in {".", ".."} or "/" in name or "\\" in name or "\x00" in name:
        raise ValueError(f"Invalid task directory for comments: {task_directory!r}")
    return name


def _split_task_threads(data: Any, *, strict: bool) -> tuple[dict, Any] | None:
    if not isinstance(data, dict):
        return None
    versioned = "schema_version" in data
    if versioned and data["schema_version"] != COMMENT_SCHEMA_VERSION:
        return None
    wrapped = isinstance(data.get("items"), dict) or set(data) == {"task_comments"}
    if versioned or wrapped:
        if not versioned and data.keys() - {"items", "task_comments"}:
            return None
        items = data.get("items", {}) if "task_comments" in data else data.get("items")
        if not isinstance(items, dict):
            return None
        if (strict or not versioned) and not all(
            isinstance(value, list) for value in items.values()
        ):
            return None
        return items, data.get("task_comments", [])
    if all(isinstance(value, list) for value in data.values()):
        return data, []
    return None


def _store_lock_path(workspace: Path, filename: str) -> Path:
    lock_root = safe_path(workspace, ".peval", "locks")
    lock_root.mkdir(parents=True, exist_ok=True)
    return safe_path(lock_root, filename)


class TaskCommentStore:
    """Per-Task comment store at .peval/datasets/<dataset>/<task>/scoring_comments.json."""

    def __init__(self, workspace: Path) -> None:
        self.workspace = workspace.expanduser().resolve()

    def _datasets_root(self) -> Path:
        return safe_path(self.workspace, ".peval", "datasets")

    def _dataset_dir(self, dataset_key: str) -> Path:
        normalized = normalize_dataset_comment_key(dataset_key)
        return safe_path(self._datasets_root(), normalized)

    def _task_file_path(self, dataset_key: str, task_directory: str) -> Path:
        task_segment = _validate_task_segment(task_directory)
        return safe_path(
            self._dataset_dir(dataset_key),
            task_segment,
            SCORING_COMMENTS_FILENAME,
        )

    def _lock_path(self) -> Path:
        return _store_lock_path(self.workspace, SCORING_COMMENTS_LOCK)

    def lease(self, label: str = "Task comment update"):
        return blocking_file_lease(self._lock_path(), label=label)

    def _remove_empty_dataset_dirs(self, leaf: Path) -> None:
        peval_root = safe_path(self.workspace, ".peval")
        current = leaf
        while current != peval_root and peval_root in current.parents:
            try:
                current.rmdir()
            except OSError:
                break
            current = current.parent

    def _read_target(self, target: Path, *, strict: bool = False) -> TaskThreads:
        try:
            raw = read_bytes(target, COMMENTS_FILE_MAX_BYTES)
        except FileNotFoundError:
            return TaskThreads()
        except (OSError, ValueError) as exc:
            if strict:
                raise ValueError(f"Invalid Task comments overlay: {exc}") from exc
            return TaskThreads()
        try:
            data = json.loads(raw)
        except (ValueError, UnicodeError) as exc:
            if strict:
                raise ValueError("Task comments overlay is not valid JSON") from exc
            return TaskThreads()
        threads = _split_task_threads(data, strict=strict)
        if threads is None:
            if strict:
                raise ValueError("Invalid Task comments overlay structure")
            return TaskThreads()
        result: dict[str, list[dict[str, Any]]] = {}
        raw_items, whole = threads
        for item_key, raw_comments in raw_items.items():
            if not isinstance(item_key, str):
                continue
            parsed = _parse_comment_list(raw_comments)
            if parsed:
                result[item_key] = parsed
        if not isinstance(whole, list):
            if strict:
                raise ValueError("Invalid Task comments array")
            whole = []
        return TaskThreads(result, _parse_comment_list(whole))

    def read_threads(
        self, dataset_key: str, task_directory: str, *, strict: bool = False
    ) -> TaskThreads:
        return self._read_target(
            self._task_file_path(dataset_key, task_directory), strict=strict
        )

    def _write_target(
        self,
        target: Path,
        threads: TaskThreads,
    ) -> None:
        cleaned = {
            item_key: [_strip_revision(comment) for comment in comments]
            for item_key, comments in threads.items.items()
            if comments
        }
        if not cleaned and not threads.task_comments:
            target.unlink(missing_ok=True)
            self._remove_empty_dataset_dirs(target.parent)
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = {"schema_version": COMMENT_SCHEMA_VERSION, "items": cleaned}
        if threads.task_comments:
            payload["task_comments"] = [
                _strip_revision(c) for c in threads.task_comments
            ]
        _write_overlay(target, payload)

    def read_dataset(self, dataset_key: str) -> dict[str, TaskThreads]:
        dataset_dir = self._dataset_dir(dataset_key)
        try:
            entries = sorted(dataset_dir.iterdir(), key=lambda item: item.name)
        except (FileNotFoundError, OSError):
            return {}
        result: dict[str, TaskThreads] = {}
        for entry in entries:
            if entry.is_symlink() or not entry.is_dir():
                continue
            try:
                task_file = safe_path(entry, SCORING_COMMENTS_FILENAME)
                task_comments = self._read_target(task_file, strict=False)
            except ValueError:
                continue
            if task_comments:
                result[entry.name] = task_comments
        return result

    def read_task(
        self, dataset_key: str, task_directory: str
    ) -> dict[str, list[dict[str, Any]]]:
        return self.read_threads(dataset_key, task_directory).items

    def move_task_comments_locked(
        self, dataset_key: str, old_task: str, new_task: str
    ) -> None:
        old_name = _validate_task_segment(old_task)
        new_name = _validate_task_segment(new_task)
        if old_name == new_name:
            return

        def read_for_move(path: Path) -> TaskThreads:
            try:
                return self._read_target(path, strict=True)
            except ValueError as exc:
                relative = path.relative_to(self.workspace).as_posix()
                raise ValueError(
                    f"Repair {relative} before renaming the Task: {exc}"
                ) from exc

        old_file = self._task_file_path(dataset_key, old_name)
        new_file = self._task_file_path(dataset_key, new_name)
        old_items = read_for_move(old_file)
        merged = read_for_move(new_file)
        if not old_items:
            if old_file.exists():
                old_file.unlink()
                self._remove_empty_dataset_dirs(old_file.parent)
            return
        for item_key, comments in [
            (None, old_items.task_comments),
            *old_items.items.items(),
        ]:
            existing = merged.thread(item_key)
            seen_ids = {item["id"] for item in existing}
            for comment in comments:
                if comment["id"] not in seen_ids:
                    existing.append(comment)
                    seen_ids.add(comment["id"])
            merged.replace(item_key, existing)
        self._write_target(new_file, merged)
        old_file.unlink(missing_ok=True)
        self._remove_empty_dataset_dirs(old_file.parent)

    def move_task_comments(
        self, dataset_key: str, old_task: str, new_task: str
    ) -> None:
        old_name = _validate_task_segment(old_task)
        new_name = _validate_task_segment(new_task)
        if old_name == new_name:
            return
        with self.lease("Task comment move"):
            self.move_task_comments_locked(dataset_key, old_name, new_name)

    def delete_task_comments(self, dataset_key: str, task_directory: str) -> None:
        target = self._task_file_path(dataset_key, task_directory)
        with self.lease("Task comment delete"):
            if not target.exists():
                return
            target.unlink(missing_ok=True)
            self._remove_empty_dataset_dirs(target.parent)

    def add_comment(
        self,
        dataset_key: str,
        task_directory: str,
        item_key: str | None,
        body: str,
        *,
        author_id: str,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        validated = validate_comment_body(body)
        target = self._task_file_path(dataset_key, task_directory)
        with self.lease("Task comment update"):
            threads = self._read_target(target, strict=True)
            created, updated_list = _append_comment(
                threads.thread(item_key),
                validated,
                author_id=author_id,
                target_label="Task" if item_key is None else "scoring item",
            )
            threads.replace(item_key, updated_list)
            self._write_target(target, threads)
            return created, list(updated_list)

    def update_comment(
        self,
        dataset_key: str,
        task_directory: str,
        item_key: str | None,
        comment_id: str,
        body: str,
        *,
        role: str,
        user_id: str | None,
        expected_revision: str,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        validated = validate_comment_body(body)
        target = self._task_file_path(dataset_key, task_directory)
        with self.lease("Task comment update"):
            threads = self._read_target(target, strict=True)
            updated, updated_list = _edit_comment(
                threads.thread(item_key),
                comment_id,
                validated,
                role=role,
                user_id=user_id,
                expected_revision=expected_revision,
            )
            threads.replace(item_key, updated_list)
            self._write_target(target, threads)
            return updated, list(updated_list)

    def delete_comment(
        self,
        dataset_key: str,
        task_directory: str,
        item_key: str | None,
        comment_id: str,
        *,
        role: str,
        user_id: str | None,
        expected_revision: str,
    ) -> list[dict[str, Any]]:
        target = self._task_file_path(dataset_key, task_directory)
        with self.lease("Task comment update"):
            threads = self._read_target(target, strict=True)
            remaining = _remove_comment(
                threads.thread(item_key),
                comment_id,
                role=role,
                user_id=user_id,
                expected_revision=expected_revision,
            )
            threads.replace(item_key, remaining)
            self._write_target(target, threads)
            return remaining


def _resolve_source_overlay_dir(workspace: Path, source_ref: str) -> Path:
    text = str(source_ref or "")
    if not text or "\\" in text:
        raise ValueError(f"Invalid source reference: {source_ref}")
    parts = Path(text).parts
    if not parts or any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"Invalid source reference: {source_ref}")
    if parts[0] == HARBOR_OVERLAY_ROOT:
        if len(parts) not in {4, 6} or (len(parts) == 6 and parts[4] != "steps"):
            raise ValueError(f"Invalid Harbor source reference: {source_ref}")
        return safe_path(workspace, *parts)
    if parts[0] == "runs" and len(parts) == 5:
        return safe_path(workspace, *parts)
    raise ValueError(f"Unsupported source reference for comments: {source_ref}")


class SourceCommentStore:
    """Per-source overlay comment store for Trial scoring-result comments."""

    def __init__(self, workspace: Path) -> None:
        self.workspace = workspace.expanduser().resolve()

    def _file_path(self, source_ref: str) -> Path:
        return safe_path(
            _resolve_source_overlay_dir(self.workspace, source_ref),
            SOURCE_COMMENTS_FILENAME,
        )

    def _lock_path(self) -> Path:
        return _store_lock_path(self.workspace, SOURCE_COMMENTS_LOCK)

    def _remove_empty_harbor_dirs(self, leaf: Path) -> None:
        harbor_root = self.workspace / HARBOR_OVERLAY_ROOT
        current = leaf
        while current != harbor_root and harbor_root in current.parents:
            try:
                current.rmdir()
            except OSError:
                return
            current = current.parent
        if current == harbor_root:
            try:
                harbor_root.rmdir()
            except OSError:
                pass

    def _read_target(
        self, target: Path, *, strict: bool = False
    ) -> list[dict[str, Any]]:
        try:
            raw = read_bytes(target, COMMENTS_FILE_MAX_BYTES)
        except FileNotFoundError:
            return []
        except (OSError, ValueError) as exc:
            if strict:
                raise ValueError(f"Invalid review comments overlay: {exc}") from exc
            return []
        try:
            data = json.loads(raw)
        except (ValueError, UnicodeError) as exc:
            if strict:
                raise ValueError("Review comments overlay is not valid JSON") from exc
            return []
        if isinstance(data, list):
            raw_comments = data
        elif (
            isinstance(data, dict)
            and (
                "schema_version" not in data
                or data.get("schema_version") == COMMENT_SCHEMA_VERSION
            )
            and isinstance(data.get("comments"), list)
        ):
            raw_comments = data["comments"]
        else:
            if strict:
                raise ValueError("Invalid review comments overlay structure")
            return []
        return _parse_comment_list(raw_comments)

    def read_comments(
        self, source_ref: str, *, strict: bool = False
    ) -> list[dict[str, Any]]:
        try:
            target = self._file_path(source_ref)
        except ValueError:
            if strict:
                raise
            return []
        return self._read_target(target, strict=strict)

    def _write_target(
        self, source_ref: str, target: Path, comments: list[dict[str, Any]]
    ) -> None:
        if not comments:
            target.unlink(missing_ok=True)
            if str(source_ref).startswith(f"{HARBOR_OVERLAY_ROOT}/"):
                self._remove_empty_harbor_dirs(target.parent)
            return
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema_version": COMMENT_SCHEMA_VERSION,
            "comments": [_strip_revision(comment) for comment in comments],
        }
        _write_overlay(target, payload)

    def add_comment(
        self,
        source_ref: str,
        body: str,
        *,
        author_id: str,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        validated = validate_comment_body(body)
        target = self._file_path(source_ref)
        with blocking_file_lease(self._lock_path(), label="Review comment update"):
            comments = self._read_target(target, strict=True)
            created, updated_list = _append_comment(
                comments,
                validated,
                author_id=author_id,
                target_label="Trial",
            )
            self._write_target(source_ref, target, updated_list)
            return created, list(updated_list)

    def update_comment(
        self,
        source_ref: str,
        comment_id: str,
        body: str,
        *,
        role: str,
        user_id: str | None,
        expected_revision: str,
    ) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        validated = validate_comment_body(body)
        target = self._file_path(source_ref)
        with blocking_file_lease(self._lock_path(), label="Review comment update"):
            comments = self._read_target(target, strict=True)
            updated, updated_list = _edit_comment(
                comments,
                comment_id,
                validated,
                role=role,
                user_id=user_id,
                expected_revision=expected_revision,
            )
            self._write_target(source_ref, target, updated_list)
            return updated, list(updated_list)

    def delete_comment(
        self,
        source_ref: str,
        comment_id: str,
        *,
        role: str,
        user_id: str | None,
        expected_revision: str,
    ) -> list[dict[str, Any]]:
        target = self._file_path(source_ref)
        with blocking_file_lease(self._lock_path(), label="Review comment update"):
            comments = self._read_target(target, strict=True)
            remaining = _remove_comment(
                comments,
                comment_id,
                role=role,
                user_id=user_id,
                expected_revision=expected_revision,
            )
            self._write_target(source_ref, target, remaining)
            return remaining


def read_source_comments(workspace: Path, source_ref: str) -> list[dict[str, Any]]:
    return SourceCommentStore(workspace).read_comments(source_ref, strict=False)


class ResultAnnotations:
    """Per-source human review values and verdict comment threads."""

    def __init__(self, workspace: Path, source_ref: str):
        self.workspace = workspace
        self.source_ref = source_ref

    @property
    def path(self):
        return safe_path(
            _resolve_source_overlay_dir(self.workspace, self.source_ref),
            "result_annotations.json",
        )

    def read(self):
        try:
            data = json.loads(read_bytes(self.path, COMMENTS_FILE_MAX_BYTES))
        except FileNotFoundError:
            return {}
        if not isinstance(data, dict) or not all(
            isinstance(owner, dict) for owner in data.values()
        ):
            raise ValueError("Invalid result annotations")
        for owner in data.values():
            if not isinstance(owner.get("comments", []), list) or not isinstance(
                owner.get("values", {}), dict
            ):
                raise ValueError("Invalid result annotation target")
        return data

    def projection(self, results, *, columns=None, index_search=False):
        annotation_error = False
        try:
            data = self.read()
        except (OSError, ValueError):
            annotation_error = True
            data = {}

        if columns is None:
            columns = (
                TrialColumns(self.workspace).snapshot()["trial_columns"] if data else []
            )
        allowed = {c["id"] for c in columns}

        def values_for(owner):
            return {k: v for k, v in owner.get("values", {}).items() if k in allowed}

        items = []
        for row in results:
            owner = data.get(row["key"], {})
            comments = _parse_comment_list(owner.get("comments", []))
            values = values_for(owner)
            item = {**row, "comments": comments, "values": values}
            if index_search:
                searchable = [
                    row.get("id"),
                    row["type"],
                    row["status"],
                    row.get("score"),
                    *values.values(),
                    *(c["body"] for c in comments),
                    *(c.get("author_id") for c in comments),
                ]
                item["search_text"] = "\n".join(
                    str(v) for v in searchable if v is not None
                ).casefold()
            items.append(item)
        return {
            "scoring_results": items,
            **({"annotation_error": True} if annotation_error else {}),
            "trial_values": values_for(data.get("trial", {})),
            "result_comment_count": sum(len(row["comments"]) for row in items),
        }

    def _mutate(self, apply):
        lock = _store_lock_path(self.workspace, "result-annotations.lock")
        with blocking_file_lease(lock, label="Trial result annotations"):
            data = self.read()
            result, changed = apply(data)
            if not changed:
                return result
            if data:
                target = self.path
                target.parent.mkdir(parents=True, exist_ok=True)
                _write_overlay(target, data)
            else:
                self.path.unlink(missing_ok=True)
            return result

    def change(self, target, apply):
        def edit(data):
            owner = data.setdefault(target, {})
            result = apply(owner)
            if not any(owner.values()):
                del data[target]
            return result

        return self._mutate(edit)

    def fill(self, targets, column_id, value):
        def edit(data):
            count = 0
            for target in targets:
                values = data.setdefault(target, {}).setdefault("values", {})
                if column_id not in values:
                    values[column_id] = value
                    count += 1
            return count, bool(count)

        return self._mutate(edit)

    def clear_column(self, column_id):
        def edit(data):
            changed = False
            for target, owner in list(data.items()):
                if column_id not in owner.get("values", {}):
                    continue
                del owner["values"][column_id]
                changed = True
                if not any(owner.values()):
                    del data[target]
            return None, changed

        self._mutate(edit)

    def comment(self, target, method, body, comment_id, role, user_id, revision):
        def apply(owner):
            comments = _parse_comment_list(owner.get("comments", []))
            identity = dict(role=role, user_id=user_id, expected_revision=revision)
            if method == "DELETE":
                comments = _remove_comment(comments, comment_id, **identity)
            elif method == "PATCH":
                _, comments = _edit_comment(
                    comments, comment_id, validate_comment_body(body), **identity
                )
            else:
                _, comments = _append_comment(
                    comments,
                    validate_comment_body(body),
                    author_id=user_id,
                    target_label="scoring result",
                )
            owner["comments"] = [_strip_revision(item) for item in comments]
            return comments, True

        return self.change(target, apply)

    def cell(self, target, column_id, value, previous):
        return self.cells(column_id, [(target, value, previous)])

    def cells(self, column_id, changes):
        def edit(data):
            changed = False
            for target, value, previous in changes:
                owner = data.setdefault(target, {})
                values = owner.setdefault("values", {})
                current = values.get(column_id)
                if current != previous or isinstance(current, bool) != isinstance(
                    previous, bool
                ):
                    raise CommentConflict(
                        "Cell changed elsewhere; reopen it to review the current value"
                    )
                if value == current and isinstance(current, bool) == isinstance(
                    value, bool
                ):
                    continue
                if value is None:
                    values.pop(column_id, None)
                    if not any(owner.values()):
                        del data[target]
                else:
                    values[column_id] = value
                changed = True
            return True, changed

        return self._mutate(edit)
