"""Workspace-owned definitions for custom Dataset Task and scoring-item columns."""

import hashlib
import json
from functools import lru_cache
from typing import Any

from psycheval.file_access import blocking_file_lease, file_change_stamp
from psycheval.jobs.storage import read_bytes, safe_path, write_text
from psycheval.state.collections import CollectionConflict


def _normalize_column(item: dict[str, Any]) -> dict[str, Any]:
    return {
        "key": item["key"],
        "granularity": item.get("granularity", "task"),
        "type": item["type"],
        "options": list(item.get("options") or ()),
        "annotator_editable": bool(item.get("annotator_editable", False)),
    }


class TaskColumns:
    byte_limit = 1024 * 1024

    def __init__(self, workspace):
        self.path = safe_path(workspace, ".peval", "collections", "task-columns.json")

    @staticmethod
    @lru_cache(maxsize=32)
    def _cached_snapshot(path, stamp):
        raw = read_bytes(path, TaskColumns.byte_limit)
        columns = tuple(_normalize_column(item) for item in json.loads(raw))
        return columns, hashlib.sha256(raw).hexdigest()

    def _load(self):
        try:
            stamp = file_change_stamp(self.path)
            if stamp is not None:
                return self._cached_snapshot(self.path, stamp)
        except FileNotFoundError:
            pass
        return (), hashlib.sha256(b"[]").hexdigest()

    def revision(self):
        return self._load()[1]

    def snapshot(self):
        columns, digest = self._load()
        return {
            "task_columns": [_normalize_column(item) for item in columns],
            "task_columns_revision": digest,
        }

    def find(self, key: str, granularity: str = "task") -> dict[str, Any] | None:
        columns, _ = self._load()
        for item in columns:
            if item["key"] == key and item["granularity"] == granularity:
                return _normalize_column(item)
        return None

    def update(self, previous, column):
        normalized_previous = (
            _normalize_column(previous) if previous is not None else None
        )
        normalized_column = _normalize_column(column) if column is not None else None
        identity = normalized_column or normalized_previous
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with blocking_file_lease(self.path.with_suffix(".lock"), label="Task columns"):
            snapshot = self.snapshot()
            columns = snapshot["task_columns"]
            index = next(
                (
                    i
                    for i, item in enumerate(columns)
                    if (item["key"], item["granularity"])
                    == (identity["key"], identity["granularity"])
                ),
                None,
            )
            current = columns[index] if index is not None else None
            if current == normalized_column:
                return snapshot
            if current != normalized_previous:
                raise CollectionConflict(
                    "Column definition changed; reopen it to review the current definition"
                )
            if normalized_column is None:
                columns.pop(index)
            elif index is None:
                columns.append(normalized_column)
            else:
                columns[index] = normalized_column
            text = (
                json.dumps(columns, ensure_ascii=False, indent=2, allow_nan=False)
                + "\n"
            )
            raw = text.encode()
            if len(raw) > self.byte_limit:
                raise ValueError(
                    "Task column definitions exceed the workspace storage limit"
                )
            write_text(self.path, text)
            return {
                "task_columns": columns,
                "task_columns_revision": hashlib.sha256(raw).hexdigest(),
            }
