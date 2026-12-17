"""Dataset table projections shared by workbench exports and CLI queries."""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

from psycheval.config import HarborDataset
from psycheval.harbor.task_metadata import is_custom_column_id, parse_custom_column_id
from psycheval.serve.visibility import project_harbor_inventory

TASK_COLUMNS = {
    "dataset": ("harbor_dataset", "Dataset"),
    "task": ("task", "Task"),
    "tags": ("tags", "Tags"),
    "instruction": ("task_instruction", "Instruction"),
    "skill_count": ("task_skills", "Skills"),
    "input_file_count": ("task_files", "Files"),
    "has_prepare": ("task_prepare", "Prepare"),
    "rule_count": ("task_rules", "Rules"),
    "rubric_count": ("task_rubrics", "Rubrics"),
    "scoring_item_count": ("task_scoring_items", "Scoring items"),
    "task_comments": ("task_comments", "Task comments"),
    "scoring_comment_count": ("scoring_comments", "Scoring comments"),
}
ITEM_COLUMNS = {
    key: value
    for key, value in TASK_COLUMNS.items()
    if key
    not in {
        "rule_count",
        "rubric_count",
        "scoring_item_count",
        "scoring_comment_count",
    }
} | {
    "step": ("task_scoring_step", "Step"),
    "id": ("task_scoring_id", "ID"),
    "type": ("task_scoring_type", "Type"),
    "question": ("task_scoring_question", "Question"),
    "pass_criteria": ("task_scoring_pass", "Pass criteria"),
    "fail_criteria": ("task_scoring_fail", "Fail criteria"),
    "scope_limits": ("task_scoring_scope", "Scope limits"),
    "artifact_refs": ("task_scoring_artifacts", "Artifact refs"),
    "scoring_comments": ("comments", "Comments"),
}


def project_task_dataset(
    value: dict[str, Any],
    role: str,
    workspace: Path | None,
    dataset: HarborDataset | None,
) -> dict[str, Any]:
    """Apply visibility first, then join workspace comment threads once per Dataset."""
    from psycheval.state.comments import (
        TaskCommentStore,
        attach_task_comments,
        resolve_dataset_comment_key,
    )

    projected = project_harbor_inventory({"datasets": [value]}, role)["datasets"][0]
    comments = {}
    if workspace is not None and dataset is not None:
        key = resolve_dataset_comment_key(
            Path(dataset.path), dataset_id=dataset.id, dataset_format=dataset.format
        )
        comments = TaskCommentStore(workspace).read_dataset(key)
    return {
        **projected,
        "tasks": [
            attach_task_comments(task, comments.get(task["directory"]))
            for task in projected["tasks"]
        ],
    }


def metadata_columns(
    columns: Iterable[str],
) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    tasks, items = [], []
    for key in columns:
        if is_custom_column_id(key):
            tasks.append((key, parse_custom_column_id(key)))
        elif is_item_column(key):
            items.append((key, parse_custom_column_id(key.removeprefix("item-"))))
    return tasks, items


def task_row(
    dataset_id: str, task: dict[str, Any], custom_columns: Iterable[tuple[str, str]]
) -> dict[str, Any]:
    metadata = task.get("custom_metadata") or {}
    return {
        "dataset": dataset_id,
        "task": task["directory"],
        **{
            key: task.get(key) for key in TASK_COLUMNS if key not in {"dataset", "task"}
        },
        **{key: metadata.get(raw_key) for key, raw_key in custom_columns},
    }


def item_row(
    row: dict[str, Any],
    item: dict[str, Any] | None,
    item_columns: Iterable[tuple[str, str]],
) -> dict[str, Any]:
    item = item or {}
    metadata = item.get("custom_metadata") or {}
    return {
        **row,
        **{
            key: item.get("comments", [])
            if key == "scoring_comments"
            else item.get(key)
            for key in ITEM_COLUMNS
            if key not in TASK_COLUMNS
        },
        **{key: metadata.get(raw_key) for key, raw_key in item_columns},
    }


def flattened_task_rows(
    datasets: Iterable[dict[str, Any]], columns: Iterable[str]
) -> Iterator[dict[str, Any]]:
    """Visit all items from one inventory in table order, including empty Tasks."""
    task_columns, item_columns = metadata_columns(columns)
    for dataset in datasets:
        for task in dataset["tasks"]:
            row = task_row(dataset["id"], task, task_columns)
            for item in task["scoring_items"] or (None,):
                yield item_row(row, item, item_columns)


def is_item_column(key: str) -> bool:
    return key.startswith("item-meta:") and is_custom_column_id(
        key.removeprefix("item-")
    )


def task_json_key(key: str) -> str:
    if is_item_column(key):
        return "item-meta:" + parse_custom_column_id(key.removeprefix("item-"))
    if is_custom_column_id(key):
        return f"meta:{parse_custom_column_id(key)}"
    return key


def task_json_rows(
    rows: Iterable[dict[str, Any]], columns: Iterable[str]
) -> Iterator[dict[str, Any]]:
    keys = [(key, task_json_key(key)) for key in columns]
    for row in rows:
        yield {name: row.get(key) for key, name in keys}
