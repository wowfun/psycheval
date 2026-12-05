"""Workspace-owned definitions for custom Dataset Task and scoring-item columns."""

import hashlib
import json
from functools import lru_cache

from psycheval.file_access import blocking_file_lease, file_change_stamp
from psycheval.jobs.storage import read_bytes, safe_path, write_text
from psycheval.state.collections import CollectionConflict


class TaskColumns:
    byte_limit = 1024 * 1024

    def __init__(self, workspace):
        self.path = safe_path(workspace, ".peval", "collections", "task-columns.json")

    def _read(self):
        try:
            return read_bytes(self.path, self.byte_limit)
        except FileNotFoundError:
            return b"[]"

    @staticmethod
    @lru_cache(maxsize=32)
    def _file_revision(path, stamp):
        return hashlib.sha256(read_bytes(path, TaskColumns.byte_limit)).hexdigest()

    def revision(self):
        try:
            stamp = file_change_stamp(self.path)
            if stamp is not None:
                return self._file_revision(self.path, stamp)
        except FileNotFoundError:
            pass
        return hashlib.sha256(b"[]").hexdigest()

    def snapshot(self):
        raw = self._read()
        return {
            "task_columns": json.loads(raw),
            "task_columns_revision": hashlib.sha256(raw).hexdigest(),
        }

    def update(self, previous, column):
        identity = column or previous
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
            if current == column:
                return snapshot
            if current != previous:
                raise CollectionConflict(
                    "Column definition changed; reopen it to review the current definition"
                )
            if column is None:
                columns.pop(index)
            elif index is None:
                columns.append(column)
            else:
                columns[index] = column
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
