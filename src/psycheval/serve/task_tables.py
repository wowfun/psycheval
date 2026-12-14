"""Dataset Task previews, manual counts, custom metadata, and exports."""

from __future__ import annotations

import io
import json
import math
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote, unquote

import xlsxwriter
from fastapi import Depends, FastAPI, Header, Request, Response
from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from psycheval.config import ManualRuleCount
from psycheval.file_access import blocking_file_lease
from psycheval.harbor.task_metadata import (
    custom_metadata_group_keys,
    is_custom_column_id,
    parse_custom_column_id,
    validate_custom_metadata_key,
    validate_custom_metadata_value,
)
from psycheval.harbor.task_resources import task_totals
from psycheval.i18n import messages_for
from psycheval.serve.access import ADMIN_ROLE, ANNOTATOR_ROLE, SessionIdentity
from psycheval.serve.api_access import (
    ADMIN_ACCESS,
    ANNOTATOR_ACCESS,
    GUEST_ACCESS,
    access,
    mutation_guard,
    require_admin,
    require_annotator,
    role_for,
)
from psycheval.serve.api_http import (
    ProblemException,
    etag,
    expect_revision,
    if_match_value,
    json_response,
    operation_payload,
    operation_response,
)
from psycheval.serve.api_models import (
    MAX_FILL_CELLS,
    MAX_FILL_OWNERS,
    ScoringItemKey,
    TaskOperationItem,
)
from psycheval.serve.api_support import harbor_workspace, writable_runtime
from psycheval.serve.cell_writes import validate_cell_groups, write_cell_groups
from psycheval.serve.harbor_workspace import HarborWorkspaceError, config_revision
from psycheval.serve.summary_xlsx import EXCEL_CONTENT_TYPE
from psycheval.serve.visibility import (
    project_harbor_inventory,
    project_harbor_task_summary,
    project_harbor_text_file,
)
from psycheval.state.catalog import ReconcileScope
from psycheval.state.collections import CollectionConflict
from psycheval.state.task_columns import TaskColumns

BUILTIN_SUMMARY_GROUPINGS = frozenset(
    ("overall", "dataset", "category", "difficulty", "tags")
)


class _Request(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class TaskRuleCount(_Request):
    count: ManualRuleCount | None


CustomMetadataKey = Annotated[str, AfterValidator(validate_custom_metadata_key)]
CustomMetadataValue = Annotated[Any, AfterValidator(validate_custom_metadata_value)]
MAX_METADATA_TARGETS = 100_000


class TaskColumnDefinition(_Request):
    key: CustomMetadataKey
    granularity: Literal["task", "item"] = "task"
    type: Literal["text", "enum", "number", "boolean", "list"]
    options: list[str] = Field(default_factory=list)
    annotator_editable: bool = False

    @model_validator(mode="after")
    def valid_options(self):
        if bool(self.options) != (self.type == "enum") or len(set(self.options)) != len(
            self.options
        ):
            raise ValueError("Dropdown columns require distinct options")
        for option in self.options:
            if option != option.strip():
                raise ValueError("Dropdown options must not have outer spaces")
            validate_custom_metadata_value(option)
        return self


class TaskColumnUpdate(_Request):
    previous: TaskColumnDefinition | None
    column: TaskColumnDefinition | None

    @model_validator(mode="after")
    def same_column(self):
        identities = {
            (item.granularity, item.key)
            for item in (self.previous, self.column)
            if item
        }
        if len(identities) != 1:
            raise ValueError("Expected one Task column identity")
        return self


class MetadataCell(_Request):
    item_key: ScoringItemKey | None = None
    value: CustomMetadataValue = None


class TaskMetadataPatch(MetadataCell):
    key: CustomMetadataKey


class TaskCellGroup(_Request):
    dataset_id: str
    task: str
    etag: str
    cells: list[MetadataCell] = Field(min_length=1, max_length=MAX_FILL_CELLS)


class TaskCellWrites(_Request):
    key: CustomMetadataKey
    groups: list[TaskCellGroup] = Field(min_length=1, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def validate_groups(self):
        validate_cell_groups(
            self.groups,
            lambda group: (group.dataset_id, group.task),
            lambda cell: cell.item_key,
            None,
        )
        return self


class TaskNameWrites(_Request):
    items: list[TaskOperationItem] = Field(min_length=1, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def distinct(self):
        if len(
            {(item.dataset_id, item.task, item.entry_id) for item in self.items}
        ) != len(self.items):
            raise ValueError("Duplicate Task")
        if any(
            not item.directory or bool(item.task) != bool(self.items[0].task)
            for item in self.items
        ):
            raise ValueError("Expected Task directories from one table")
        return self


class TaskMetadataBatchItem(_Request):
    item_keys: list[ScoringItemKey] | None = Field(
        default=None, min_length=1, max_length=MAX_METADATA_TARGETS
    )
    dataset_id: str
    task: str
    etag: str


class TaskMetadataBatchOperation(_Request):
    key: CustomMetadataKey
    value: CustomMetadataValue = None
    overwrite: bool = False
    items: list[TaskMetadataBatchItem] = Field(
        min_length=1, max_length=MAX_METADATA_TARGETS
    )

    @field_validator("items")
    @classmethod
    def _bound_targets(
        cls, items: list[TaskMetadataBatchItem]
    ) -> list[TaskMetadataBatchItem]:
        if (
            sum(len(item.item_keys) if item.item_keys else 1 for item in items)
            > MAX_METADATA_TARGETS
        ):
            raise ValueError("Too many Task metadata targets")
        for item in items:
            if item.item_keys is not None:
                item.item_keys = list(dict.fromkeys(item.item_keys))
        return items


class TaskPreview(_Request):
    path: str
    content: str = Field(max_length=2 * 1024 * 1024)


class TaskRowRef(_Request):
    dataset_id: str
    task: str
    item_key: str | None = None


MAX_TASK_EXPORT_ROWS = 100_000
MAX_TASK_TABLE_COLUMNS = 128
MAX_CUSTOM_SUMMARY_METRICS = 256


class TaskExport(_Request):
    kind: Literal["xlsx", "json"]
    mode: Literal["tasks", "items", "summary"]
    rows: list[TaskRowRef] = Field(max_length=MAX_TASK_EXPORT_ROWS)
    columns: list[str] = Field(default_factory=list, max_length=16_384)
    group_by: str = "overall"
    comparison_groups: list[str | None] | None = Field(
        default=None, max_length=MAX_TASK_EXPORT_ROWS
    )

    @model_validator(mode="after")
    def check_column_count(self):
        if self.mode != "summary" and len(self.columns) > MAX_TASK_TABLE_COLUMNS:
            raise ValueError(
                f"Task exports support at most {MAX_TASK_TABLE_COLUMNS} columns"
            )
        if self.mode == "summary":
            metrics = set()
            for key in self.columns:
                if key in SUMMARY_COLUMNS:
                    continue
                metric = SummaryMetric.parse(key)
                if metric is None:
                    raise ValueError("Invalid Task summary metric")
                metrics.add((metric.item_level, metric.raw_key, metric.kind))
            if len(metrics) > MAX_CUSTOM_SUMMARY_METRICS:
                raise ValueError(
                    f"Task summaries support at most {MAX_CUSTOM_SUMMARY_METRICS} distinct custom metrics"
                )
        return self

    @field_validator("group_by")
    @classmethod
    def _validate_group_by(cls, value: str) -> str:
        if value in BUILTIN_SUMMARY_GROUPINGS or is_custom_column_id(value):
            return value
        raise ValueError(f"Invalid Task summary grouping: {value}")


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
SUMMARY_COLUMNS = {
    "group": ("summary_group_by", "Group by"),
    "task_count": ("tasks", "Tasks"),
    **{
        key: TASK_COLUMNS[key]
        for key in ("rule_count", "rubric_count", "scoring_item_count")
    },
    "missing_rule_count": ("task_missing_rules", "Tasks without a rule count"),
    "missing_rubric_count": ("task_missing_rubrics", "Tasks without a rubric count"),
    "missing_scoring_item_count": (
        "task_missing_items",
        "Tasks without a scoring item count",
    ),
}


@dataclass(frozen=True)
class SummaryMetric:
    column: str
    raw_key: str
    item_level: bool
    kind: str
    option: str | None

    @classmethod
    def parse(cls, key):
        column, _, measure = key.partition("/")
        kind, separator, option = measure.partition("/")
        if kind not in ("number", "boolean", "enum", "list"):
            return None
        item_level = _item_column(column)
        if not item_level and not is_custom_column_id(column):
            return None
        if separator and (not option or "/" in option or kind not in ("enum", "list")):
            return None
        try:
            label = unquote(option, errors="strict") if separator else None
        except UnicodeDecodeError:
            return None
        if label is not None and quote(label, safe="-_.!~*'()") != option:
            return None
        return cls(
            key,
            parse_custom_column_id(column.removeprefix("item-")),
            item_level,
            kind,
            label,
        )

    def title(self, messages):
        title = self.raw_key
        if self.item_level:
            title += f" · {messages['scoring_item']}"
        return title if self.option is None else f"{title} · {self.option}"


def custom_summary_totals(tasks, metrics, defaults):
    if not metrics:
        return {}
    totals = defaults.copy()

    def add_owner(owner, fields):
        for raw_key, value in (owner.get("custom_metadata") or {}).items():
            kinds = fields.get(raw_key)
            if not kinds:
                continue
            if isinstance(value, bool):
                column = kinds.get("boolean", {}).get(None)
            elif type(value) in (int, float) and math.isfinite(value):
                column = kinds.get("number", {}).get(None)
            else:
                if isinstance(value, str):
                    options, values = kinds.get("enum", {}), (value,)
                elif isinstance(value, list):
                    options = kinds.get("list", {})
                    values = {v for v in value if isinstance(v, str)} if options else ()
                else:
                    continue
                for option in values:
                    if column := options.get(option):
                        totals[column] += 1
                continue
            if column:
                totals[column] = (totals[column] or 0) + value

    for task in tasks:
        if False in metrics:
            add_owner(task, metrics[False])
        if True in metrics:
            for item in task.get("scoring_items", []):
                add_owner(item, metrics[True])
    return totals


def task_summary(
    rows: list[dict[str, Any]], group_by: str, columns=(), comparison_groups=None
) -> list[dict[str, Any]]:
    selected = (
        set(comparison_groups)
        if comparison_groups is not None and group_by != "overall"
        else None
    )
    metrics, defaults = {}, {}
    for key in columns:
        metric = SummaryMetric.parse(key)
        if metric:
            fields = metrics.setdefault(metric.item_level, {})
            kinds = fields.setdefault(metric.raw_key, {})
            kinds.setdefault(metric.kind, {})[metric.option] = metric.column
            defaults[metric.column] = None if metric.option is None else 0
    groups: dict[str | None, list[dict[str, Any]]] = {}
    custom_key = (
        parse_custom_column_id(group_by) if is_custom_column_id(group_by) else None
    )
    for row in rows:
        if custom_key is not None:
            metadata = row.get("custom_metadata")
            raw_value = metadata.get(custom_key) if isinstance(metadata, dict) else None
            keys = custom_metadata_group_keys(raw_value)
        elif group_by == "tags":
            keys = list(dict.fromkeys(tag for tag in row.get("tags", []) if tag)) or [
                None
            ]
        else:
            keys = ["overall" if group_by == "overall" else row.get(group_by)]
        for key in keys:
            if selected is None or key in selected:
                groups.setdefault(key, []).append(row)
    if len(groups) * len(columns) > MAX_TASK_EXPORT_ROWS * MAX_TASK_TABLE_COLUMNS:
        raise HarborWorkspaceError(
            "Task summary exceeds the export size limit; select fewer metrics or groups"
        )
    result = []
    for group, tasks in groups.items():
        result.append(
            {
                "group": group,
                **task_totals(tasks),
                **custom_summary_totals(tasks, metrics, defaults),
            }
        )
    return result


def task_export_rows(library, request: TaskExport, role: str) -> list[dict[str, Any]]:
    from psycheval.state.comments import (
        TaskCommentStore,
        attach_task_comments,
        resolve_dataset_comment_key,
    )

    config_path = getattr(library, "config_path", None)
    comment_store = (
        TaskCommentStore(config_path.parent) if config_path is not None else None
    )
    harbor_datasets = getattr(getattr(library, "config", None), "harbor_datasets", ())
    datasets = {}
    for ref in request.rows:
        if ref.dataset_id not in datasets:
            projected = project_harbor_inventory(
                library.task_inventory(ref.dataset_id), role
            )
            dataset_cfg = next(
                (item for item in harbor_datasets if item.id == ref.dataset_id),
                None,
            )
            dataset_comments = (
                comment_store.read_dataset(
                    resolve_dataset_comment_key(
                        Path(dataset_cfg.path),
                        dataset_id=dataset_cfg.id,
                        dataset_format=dataset_cfg.format,
                    )
                )
                if comment_store is not None and dataset_cfg is not None
                else {}
            )
            datasets[ref.dataset_id] = {
                task["directory"]: attach_task_comments(
                    task, dataset_comments.get(str(task.get("directory") or ""))
                )
                for task in projected["datasets"][0]["tasks"]
            }
    custom_columns = [
        (key, parse_custom_column_id(key))
        for key in request.columns
        if is_custom_column_id(key)
    ]
    item_columns = [
        (key, parse_custom_column_id(key.removeprefix("item-")))
        for key in request.columns
        if _item_column(key)
    ]
    result, seen, item_indexes = [], set(), {}
    for ref in request.rows:
        task = datasets[ref.dataset_id].get(ref.task)
        if task is None:
            raise HarborWorkspaceError("Task changed; refresh before exporting")
        identity = (
            ref.dataset_id,
            ref.task,
            ref.item_key if request.mode == "items" else None,
        )
        if identity in seen:
            continue
        seen.add(identity)
        custom_metadata = (
            task.get("custom_metadata")
            if isinstance(task.get("custom_metadata"), dict)
            else {}
        )
        row: dict[str, Any] = {
            "dataset": ref.dataset_id,
            "task": ref.task,
            **{
                key: task.get(key)
                for key in TASK_COLUMNS
                if key not in {"dataset", "task"}
            },
            **{
                column_id: custom_metadata.get(raw_key)
                for column_id, raw_key in custom_columns
            },
        }
        if request.mode == "summary":
            row.update(
                category=task.get("category"),
                difficulty=task.get("difficulty"),
                custom_metadata=custom_metadata,
                scoring_items=task.get("scoring_items", []),
            )
        if request.mode == "items":
            task_key = (ref.dataset_id, ref.task)
            if task_key not in item_indexes:
                item_indexes[task_key] = {
                    item["key"]: item for item in task["scoring_items"]
                }
            items = item_indexes[task_key]
            item = items.get(ref.item_key)
            if item is None and (ref.item_key is not None or items):
                raise HarborWorkspaceError(
                    "Scoring items changed; refresh before exporting"
                )
            row = {
                **row,
                **{
                    key: (
                        (item or {}).get("comments", [])
                        if key == "scoring_comments"
                        else (item or {}).get(key)
                    )
                    for key in ITEM_COLUMNS
                    if key not in TASK_COLUMNS
                },
            }
            metadata = (item or {}).get("custom_metadata") or {}
            row.update({key: metadata.get(raw_key) for key, raw_key in item_columns})
        result.append(row)
    if request.mode != "summary":
        return result
    return task_summary(
        result, request.group_by, request.columns, request.comparison_groups
    )


def _item_column(key: str) -> bool:
    return key.startswith("item-meta:") and is_custom_column_id(
        key.removeprefix("item-")
    )


def _valid_export_column(
    key: str, mode: str, definitions: dict[str, tuple[str, str]]
) -> bool:
    if key in definitions:
        return True
    if mode == "summary":
        return SummaryMetric.parse(key) is not None
    return (mode in {"tasks", "items"} and is_custom_column_id(key)) or (
        mode == "items" and _item_column(key)
    )


def _json_export_key(key: str) -> str:
    if _item_column(key):
        return "item-meta:" + parse_custom_column_id(key.removeprefix("item-"))
    if is_custom_column_id(key):
        return f"meta:{parse_custom_column_id(key)}"
    return key


def build_task_export(
    rows: list[dict[str, Any]], request: TaskExport, locale: str
) -> tuple[bytes, str, str]:
    definitions = (
        SUMMARY_COLUMNS
        if request.mode == "summary"
        else ITEM_COLUMNS
        if request.mode == "items"
        else TASK_COLUMNS
    )
    columns = request.columns or list(definitions)
    if len(set(columns)) != len(columns) or any(
        not _valid_export_column(key, request.mode, definitions) for key in columns
    ):
        raise HarborWorkspaceError("Invalid Task export columns")
    filename = f"peval-task-{request.mode}"
    if request.kind == "json":
        keys = [(key, _json_export_key(key)) for key in columns]
        projected = [{name: row.get(key) for key, name in keys} for row in rows]
        return (
            (json.dumps(projected, ensure_ascii=False, indent=2) + "\n").encode(),
            "application/json; charset=utf-8",
            filename + ".json",
        )
    messages = messages_for(locale)
    output = io.BytesIO()
    with xlsxwriter.Workbook(
        output,
        {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False},
    ) as workbook:
        sheet = workbook.add_worksheet(
            "Task Summary" if request.mode == "summary" else "Tasks"
        )
        header = workbook.add_format(
            {"bold": True, "bg_color": "#ECE7DD", "text_wrap": True}
        )
        body = workbook.add_format({"valign": "top", "text_wrap": True})
        for index, key in enumerate(columns):
            metric = SummaryMetric.parse(key) if request.mode == "summary" else None
            if metric:
                title = metric.title(messages)
            elif _item_column(key):
                title = f"{parse_custom_column_id(key.removeprefix('item-'))} · {messages['scoring_item']}"
            elif is_custom_column_id(key):
                title = parse_custom_column_id(key)
            else:
                label_key, fallback = definitions[key]
                title = messages.get(label_key, fallback)
            sheet.write(0, index, title, header)
            sheet.set_column(
                index,
                index,
                55
                if key
                in {
                    "instruction",
                    "question",
                    "pass_criteria",
                    "fail_criteria",
                    "scope_limits",
                    "task_comments",
                    "scoring_comments",
                }
                else 24,
            )
        for index, row in enumerate(rows, 1):
            for column, key in enumerate(columns):
                value = row.get(key)
                if key == "group":
                    if request.group_by == "overall":
                        value = messages["summary_overall"]
                    elif value is None:
                        value = messages["task_group_unset"]
                if key in {"task_comments", "scoring_comments"} and isinstance(
                    value, list
                ):
                    from psycheval.state.comments import format_comments_for_export

                    value = format_comments_for_export(value)
                elif isinstance(value, list):
                    value = "\n".join(
                        item
                        if isinstance(item, str)
                        else json.dumps(item, ensure_ascii=False)
                        for item in value
                    )
                elif isinstance(value, dict):
                    value = json.dumps(value, ensure_ascii=False)
                if isinstance(value, str) and len(value) > 32767:
                    raise HarborWorkspaceError(
                        "Excel cells are limited to 32767 characters; export JSON for complete text"
                    )
                sheet.write(index, column, value, body)
        sheet.freeze_panes(1, 0)
        if rows:
            sheet.autofilter(0, 0, len(rows), len(columns) - 1)
    return output.getvalue(), EXCEL_CONTENT_TYPE, filename + ".xlsx"


TASK_TABLE_INVALIDATIONS = "tasks,dataset-registry"


def _task_edit_column(columns, identity, key, item_level):
    column = columns.find(key, "item" if item_level else "task")
    if identity.role != ADMIN_ROLE and not (column and column["annotator_editable"]):
        raise ProblemException(
            403, "Custom column is administrator-only", slug="metadata-forbidden"
        )
    return column


def _validate_annotator_column_value(value: Any, column: Mapping[str, Any]) -> None:
    if value is None:
        return
    column_type = column["type"]
    if column_type == "enum":
        if not isinstance(value, str) or value not in (column.get("options") or ()):
            raise ProblemException(
                422, "Choose an allowed dropdown option, or clear the value"
            )
        return
    if column_type == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ProblemException(422, "Custom number column requires a finite number")
        return
    expected_types: dict[str, tuple[type, str]] = {
        "text": (str, "Custom text column requires a text value"),
        "boolean": (bool, "Custom boolean column requires a boolean value"),
        "list": (list, "Custom list column requires a list of strings"),
    }
    expected_type, message = expected_types[column_type]
    if not isinstance(value, expected_type):
        raise ProblemException(422, message)


def register_task_table_routes(app: FastAPI) -> None:
    base = "/api/harbor/datasets/{dataset_id}/tasks/{task}"

    @app.patch(
        "/api/harbor/task-columns",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def update_column(request: Request, body: TaskColumnUpdate):
        columns = TaskColumns(request.app.state.runtime.store.paths.root)
        try:
            return columns.update(
                body.previous.model_dump() if body.previous else None,
                body.column.model_dump() if body.column else None,
            )
        except CollectionConflict as exc:
            raise ProblemException(409, str(exc)) from exc
        except ValueError as exc:
            raise ProblemException(400, str(exc)) from exc

    @app.put(
        base + "/rule-count",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def put_rule_count(
        request: Request,
        dataset_id: str,
        task: str,
        body: TaskRuleCount,
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ):
        runtime = writable_runtime(request)
        expected = expect_revision(
            if_match, config_revision(runtime.store.paths.config_path)
        )

        def update():
            library = harbor_workspace(runtime.store, runtime)
            config = library.set_task_rule_count(
                dataset_id, task, body.count, expected_revision=expected
            )
            runtime.set_config(config)
            library = harbor_workspace(runtime.store, runtime)
            return library.commented_task(
                dataset_id, task, library.task_scoring(dataset_id, task)
            )

        result = runtime.mutate_with_background_reconcile(
            "harbor-task-rule-count",
            update,
            reconcile_scope=ReconcileScope.datasets((dataset_id,)),
            task_targets=[{"dataset_id": dataset_id, "dirty": (task,)}],
        )
        operation = runtime.operation(result["operation"]["operation_id"])
        return json_response(
            {**operation_payload(operation), "task": result["result"]},
            status=202,
            headers={
                "Location": f"/api/operations/{operation.operation_id}",
                "Retry-After": "1",
                "ETag": etag(config_revision(runtime.store.paths.config_path)),
                "X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS,
            },
        )

    @app.patch(
        base + "/metadata",
        dependencies=[Depends(mutation_guard)],
    )
    @access(ANNOTATOR_ACCESS)
    def patch_task_metadata(
        request: Request,
        dataset_id: str,
        task: str,
        body: TaskMetadataPatch,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
        if_match: Annotated[str | None, Header(alias="If-Match")] = None,
    ):
        def authorize_annotator() -> None:
            if identity.role != ANNOTATOR_ROLE:
                return
            column = _task_edit_column(
                TaskColumns(request.app.state.runtime.store.paths.root),
                identity,
                body.key,
                body.item_key is not None,
            )
            _validate_annotator_column_value(body.value, column)

        authorize_annotator()
        runtime = writable_runtime(request)
        current_revision = harbor_workspace(runtime.store, runtime).task_revision(
            dataset_id, task
        )
        expected = expect_revision(if_match, current_revision)

        def update():
            authorize_annotator()
            library = harbor_workspace(runtime.store, runtime)
            summary = library.set_task_metadata(
                dataset_id,
                task,
                body.key,
                body.value,
                expected_revision=expected,
                overwrite=True,
                item_keys=[body.item_key] if body.item_key is not None else None,
                allow_overwrite_complex=identity.role == ADMIN_ROLE,
            )
            return library.commented_task(dataset_id, task, summary)

        scope = ReconcileScope.datasets((dataset_id,))
        targets = [{"dataset_id": dataset_id, "dirty": (task,)}]
        if identity.role != ADMIN_ROLE:
            result = runtime.mutate(
                "harbor-task-metadata",
                [],
                update,
                reconcile_scope=scope,
                task_targets=targets,
            )
            updated_task = result["result"]
            return json_response(
                {"task": project_harbor_task_summary(updated_task, identity.role)},
                status=200,
                headers={
                    "ETag": etag(str(updated_task["revision"])),
                    "X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS,
                },
            )
        result = runtime.mutate_with_background_reconcile(
            "harbor-task-metadata",
            update,
            reconcile_scope=scope,
            task_targets=targets,
        )
        updated_task = result["result"]
        operation = runtime.operation(result["operation"]["operation_id"])
        return json_response(
            {**operation_payload(operation), "task": updated_task},
            status=202,
            headers={
                "Location": f"/api/operations/{operation.operation_id}",
                "Retry-After": "1",
                "ETag": etag(str(updated_task["revision"])),
                "X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS,
            },
        )

    @app.patch(
        "/api/harbor/task-names",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def rename_tasks(request: Request, body: TaskNameWrites):
        runtime = writable_runtime(request)
        archived = bool(body.items[0].entry_id)
        dirty: dict[str, list[str]] = {}
        for item in body.items:
            if_match_value(item.etag)
            tasks = dirty.setdefault(item.dataset_id, [])
            if not archived:
                tasks.extend([item.task, item.directory.strip()])

        def update():
            library = harbor_workspace(runtime.store, runtime, task_fill=True)
            names = set()
            for item in body.items:
                name = library.check_task_name(
                    item.dataset_id, item.directory, archived=archived
                )
                key = (item.dataset_id, name)
                if key in names:
                    raise ProblemException(409, "Duplicate Task directory")
                names.add(key)

            def rename(item):
                options = dict(
                    dataset_id=item.dataset_id,
                    new_directory=item.directory,
                    expected_revision=if_match_value(item.etag),
                )
                if archived:
                    library.rename_archived_task(entry_id=item.entry_id, **options)
                else:
                    library.rename_task(task=item.task, **options)
                return item.directory.strip()

            return write_cell_groups(body.items, rename, size=lambda _: 1)

        result = runtime.mutate(
            "harbor-task-reconcile",
            [],
            update,
            reconcile_scope=ReconcileScope.none()
            if archived
            else ReconcileScope.datasets(tuple(dirty)),
            task_targets=[
                {
                    "dataset_id": dataset_id,
                    "dirty": tuple(tasks),
                    "refresh_trash": archived,
                }
                for dataset_id, tasks in dirty.items()
            ],
        )
        return json_response(
            result["result"],
            headers={"X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS},
        )

    @app.patch(
        "/api/harbor/task-metadata-cells", dependencies=[Depends(mutation_guard)]
    )
    @access(ANNOTATOR_ACCESS)
    def patch_task_cells(
        request: Request,
        body: TaskCellWrites,
        identity: Annotated[SessionIdentity, Depends(require_annotator)],
    ):
        runtime = writable_runtime(request)
        columns = TaskColumns(runtime.store.paths.root)
        item_level = body.groups[0].cells[0].item_key is not None
        dirty: dict[str, list[str]] = {}
        for group in body.groups:
            if_match_value(group.etag)
            dirty.setdefault(group.dataset_id, []).append(group.task)

        def update():
            library = harbor_workspace(runtime.store, runtime, task_fill=True)

            def write(group):
                return library.set_task_metadata(
                    group.dataset_id,
                    group.task,
                    body.key,
                    None if item_level else group.cells[0].value,
                    item_values={cell.item_key: cell.value for cell in group.cells}
                    if item_level
                    else None,
                    expected_revision=if_match_value(group.etag),
                    allow_overwrite_complex=False,
                )

            columns.path.parent.mkdir(parents=True, exist_ok=True)
            with blocking_file_lease(
                columns.path.with_suffix(".lock"), label="Task column"
            ):
                definition = _task_edit_column(columns, identity, body.key, item_level)
                if definition:
                    for group in body.groups:
                        for cell in group.cells:
                            _validate_annotator_column_value(cell.value, definition)
                return write_cell_groups(body.groups, write)

        result = runtime.mutate(
            "harbor-task-metadata",
            [],
            update,
            reconcile_scope=ReconcileScope.datasets(tuple(dirty)),
            task_targets=[
                {"dataset_id": dataset_id, "dirty": tuple(tasks)}
                for dataset_id, tasks in dirty.items()
            ],
        )
        return json_response(
            result["result"],
            headers={"X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS},
        )

    @app.post(
        "/api/harbor/task-metadata-operations",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def batch_task_metadata(request: Request, body: TaskMetadataBatchOperation):
        runtime = writable_runtime(request)
        items = [
            {
                "dataset_id": item.dataset_id,
                "task": item.task,
                "expected_revision": if_match_value(item.etag),
                "item_keys": item.item_keys,
            }
            for item in body.items
        ]

        def action(item: dict[str, Any]) -> dict[str, Any]:
            updated = harbor_workspace(runtime.store, runtime).set_task_metadata(
                item["dataset_id"],
                item["task"],
                body.key,
                body.value,
                expected_revision=item["expected_revision"],
                overwrite=body.overwrite,
                item_keys=item["item_keys"],
            )
            runtime.task_inventory.record_target(
                item["dataset_id"], dirty=(item["task"],)
            )
            return {
                "dataset_id": item["dataset_id"],
                "task": item["task"],
                "revision": updated["revision"],
            }

        operation = runtime.start_operation(
            "harbor-task-metadata",
            items,
            action,
            reconcile_scope=ReconcileScope.datasets(
                dict.fromkeys(item["dataset_id"] for item in items)
            ),
            targeted=True,
        )
        return operation_response(
            operation,
            headers={"X-Peval-Invalidations": TASK_TABLE_INVALIDATIONS},
        )

    @app.post(base + "/preview", dependencies=[Depends(mutation_guard)])
    @access(GUEST_ACCESS)
    def preview(request: Request, dataset_id: str, task: str, body: TaskPreview):
        runtime = request.app.state.runtime
        payload = harbor_workspace(runtime.store, runtime).preview_file(
            dataset_id, task, body.path, body.content
        )
        return json_response(
            project_harbor_text_file(payload, role_for(request)),
            headers={"X-Peval-Invalidations": ""},
        )

    @app.post("/api/harbor/task-exports", dependencies=[Depends(mutation_guard)])
    @access(GUEST_ACCESS)
    def export(request: Request, body: TaskExport):
        runtime = request.app.state.runtime
        library = harbor_workspace(runtime.store, runtime)
        rows = task_export_rows(library, body, role_for(request))
        content, media_type, filename = build_task_export(
            rows, body, runtime.config.locale
        )
        return Response(
            content,
            media_type=media_type,
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Cache-Control": "no-store",
            },
        )
