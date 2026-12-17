"""Read and filter the flattened Dataset Tasks export."""

from __future__ import annotations

import json
import re
import sys
from collections import Counter
from pathlib import Path

from psycheval.cli.arguments import CliArgs
from psycheval.config import load_config
from psycheval.harbor.task_metadata import custom_column_id
from psycheval.harbor.task_scoring import RUBRIC_FIELDS
from psycheval.metric_contract import finite_number
from psycheval.serve.access import ANNOTATOR_ROLE
from psycheval.serve.harbor_workspace import HarborWorkspace
from psycheval.serve.task_rows import (
    ITEM_COLUMNS,
    flattened_task_rows,
    project_task_dataset,
    task_json_key,
    task_json_rows,
)
from psycheval.state.numeric_filters import NumericFilter
from psycheval.state.paths import resolve_workspace_root
from psycheval.state.task_columns import TaskColumns

# Match discoverColumns in the Datasets page, independently for each granularity.
_DISCOVERY_LIMIT = 64
_TYPES = {
    "skill_count": "number",
    "input_file_count": "number",
    "has_prepare": "boolean",
    "task_comments": "comments",
    "scoring_comments": "comments",
    "tags": "list",
    **{name: "list" for name in RUBRIC_FIELDS if name != "question"},
}
_DECIMAL = r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
_QUOTED = r'"(?:[^"\\]|\\.)*"'
_KEY = rf'({_QUOTED}|[^"!=<>\s][^"!=<>]*+)'
_SELECTION = re.compile(rf'\s*+({_QUOTED}|[^",]*+)\s*+(,|$)')
_INTERVAL = re.compile(rf"({_DECIMAL})\s*(<=?)\s*{_KEY}\s*(<=?)\s*({_DECIMAL})")
_COMPARISON = re.compile(rf"{_KEY}\s*(!=|<=|>=|=|<|>)\s*(.+)", re.DOTALL)
_OPERATORS = {"=": "eq", "!=": "ne", "<": "lt", "<=": "lte", ">": "gt", ">=": "gte"}


class DatasetUsageError(ValueError):
    pass


class DatasetFilterError(DatasetUsageError):
    def __init__(self, message):
        super().__init__(f"invalid --filter: {message}")


def _local_inventory(root: Path):
    config = load_config(workspace_root=root)
    datasets = [
        project_task_dataset(
            HarborWorkspace.scan_task_table(dataset), ANNOTATOR_ROLE, root, dataset
        )
        for dataset in config.harbor_datasets
    ]
    return datasets, TaskColumns(root).snapshot()["task_columns"]


def _value_type(value):
    if isinstance(value, bool):
        return "boolean"
    if finite_number(value) is not None:
        return "number"
    if isinstance(value, list) and all(isinstance(v, str) and v.strip() for v in value):
        return "list"
    return "text" if isinstance(value, str) else "readonly"


def _custom_columns(owners, definitions, granularity):
    defined = {
        col["key"]: col["type"]
        for col in definitions
        if col.get("granularity", "task") == granularity
    }
    counts = Counter()
    inferred = {}
    for owner in owners:
        # Catalog snapshots serialize metadata in sorted key order.
        for key, value in sorted(owner.get("custom_metadata", {}).items()):
            counts[key] += int(value is not None)
            if value is not None and key not in defined:
                kind = _value_type(value)
                previous = inferred.get(key, kind)
                if "readonly" in (previous, kind):
                    inferred[key] = "readonly"
                else:
                    inferred[key] = kind if previous == kind else "text"

    # Definitions always survive. Fill the remaining slots by frequency,
    # breaking ties by first occurrence, then restore inventory order.
    hidden = set()
    if len(counts) > _DISCOVERY_LIMIT:
        budget = max(0, _DISCOVERY_LIMIT - len(defined.keys() & counts.keys()))
        extras = [key for key, _ in counts.most_common() if key not in defined]
        hidden = set(extras[budget:])
    prefix = "item-" if granularity == "item" else ""
    for key in dict.fromkeys([*counts, *defined]):
        yield (
            prefix + custom_column_id(key),
            defined.get(key, inferred.get(key, "text")),
            key not in hidden,
        )


def _columns(datasets, definitions):
    tasks = [task for dataset in datasets for task in dataset["tasks"]]
    items = (item for task in tasks for item in task["scoring_items"])
    for name in ITEM_COLUMNS:
        yield name, _TYPES.get(name, "text"), True
    yield from _custom_columns(tasks, definitions, "task")
    yield from _custom_columns(items, definitions, "item")


def _text(token, option="--filter"):
    if not token.startswith('"'):
        return token
    try:
        return json.loads(token)
    except ValueError:
        raise DatasetUsageError(
            f"invalid {option}: invalid JSON string {token!r}"
        ) from None


def _selection(option, values):
    selected = {}
    for value in values:
        start = 0
        while True:
            match = _SELECTION.match(value, start)
            if not match:
                raise DatasetUsageError(
                    f"invalid {option}: expected comma-separated keys in {value!r}"
                )
            token, comma = match.groups()
            name = _text(token.strip(), option)
            if not name.strip():
                raise DatasetUsageError(
                    f"invalid {option}: empty column name in {value!r}"
                )
            _check_name(name, option)
            selected[name] = None
            if not comma:
                break
            start = match.end()
    return list(selected)


def _check_name(name, option):
    if name not in ITEM_COLUMNS and not name.startswith(("meta:", "item-meta:")):
        raise DatasetUsageError(f"invalid {option}: unknown column {name!r}")


def _number(token):
    if re.fullmatch(_DECIMAL, token):
        value = float(token)
        if finite_number(value) is not None and (
            value != 0 or not re.search("[1-9]", token.lower().split("e")[0])
        ):
            return value
    raise DatasetFilterError("expected a finite number")


def _parse_filter(expression):
    source = expression.strip()
    if interval := _INTERVAL.fullmatch(source):
        lower, left, key, right, upper = interval.groups()
        bounds = ("[" if left == "<=" else "(") + ("]" if right == "<=" else ")")
        low, high = _number(lower), _number(upper)
        if low > high:
            raise DatasetFilterError("expected ordered interval bounds")
        return (
            _text(key.strip()),
            "between",
            NumericFilter("between", low, high, bounds),
        )
    if comparison := _COMPARISON.fullmatch(source):
        key, op, operand = comparison.groups()
        if operand.startswith("="):
            raise DatasetFilterError("unexpected '=' after comparison operator")
        return _text(key.strip()), op, operand
    raise DatasetFilterError(f"expected a column comparison, got {source!r}")


def _matcher(key, kind, op, operand):
    if op == "between":
        if kind != "number":
            raise DatasetFilterError(
                f"{key} ({kind}) does not support numeric intervals"
            )
        return lambda value: operand.matches(finite_number(value))
    if operand == "null" and op in {"=", "!="}:
        return NumericFilter("missing" if op == "=" else "present").matches
    if kind == "number":
        check = NumericFilter(_OPERATORS[op], _number(operand))
        return lambda value: check.matches(finite_number(value))
    if op != "=" or kind == "readonly":
        raise DatasetFilterError(
            f"{key} ({kind}) does not support {op} with this value"
        )
    if kind == "boolean":
        if operand not in {"true", "false"}:
            raise DatasetFilterError(f"{key} expects true or false")
        return lambda value: value is (operand == "true")
    if kind == "comments":
        if operand not in {"commented", "uncommented"}:
            raise DatasetFilterError(f"{key} expects commented or uncommented")
        return lambda value: bool(value) == (operand == "commented")
    text = _text(operand)
    if kind == "list":
        return lambda value: isinstance(value, list) and text in value
    return lambda value: value == text


class DatasetQuery:
    """Validate syntax and built-in columns before acquiring an inventory."""

    def __init__(self, filters=(), *, include=(), exclude=()):
        self.include = _selection("--include", include)
        self.exclude = _selection("--exclude", exclude)
        self.conditions = []
        self.custom = []
        for expression in filters:
            key, op, operand = _parse_filter(expression)
            _check_name(key, "--filter")
            if key in ITEM_COLUMNS:
                self.conditions.append(
                    (key, _matcher(key, _TYPES.get(key, "text"), op, operand))
                )
            else:
                self.custom.append((key, op, operand))

    def rows(self, datasets, definitions):
        columns = {}
        defaults = []
        for key, kind, visible in _columns(datasets, definitions):
            columns[task_json_key(key)] = (key, kind)
            if visible:
                defaults.append(key)

        def resolve(name, option):
            if name not in columns:
                raise DatasetUsageError(f"invalid {option}: unknown column {name!r}")
            return columns[name]

        conditions = self.conditions.copy()
        for name, op, operand in self.custom:
            key, kind = resolve(name, "--filter")
            conditions.append((key, _matcher(name, kind, op, operand)))

        included = [resolve(name, "--include")[0] for name in self.include] or defaults
        excluded = {resolve(name, "--exclude")[0] for name in self.exclude}
        output = [key for key in included if key not in excluded]
        if not output:
            raise DatasetUsageError("--include and --exclude leave no output columns")

        needed = set(output).union(key for key, _ in conditions)
        rows = flattened_task_rows(datasets, needed)
        matches = (
            row for row in rows if all(test(row[key]) for key, test in conditions)
        )
        return list(task_json_rows(matches, output))


def run_view_dataset(args: CliArgs) -> int:
    try:
        if args.trust_env and not args.remote:
            raise DatasetUsageError("--trust-env requires --remote")
        query = DatasetQuery(args.filters, include=args.include, exclude=args.exclude)
        root = resolve_workspace_root(args.root, require_initialized=True)
        if args.remote:
            from psycheval.cli.remote_dataset import remote_inventory

            inventory = remote_inventory(root, trust_env=args.trust_env)
        else:
            inventory = _local_inventory(root)
        rows = query.rows(*inventory)
    except DatasetUsageError as exc:
        print(f"peval: {exc}", file=sys.stderr)
        return 2

    output = json.dumps(rows, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    if hasattr(sys.stdout, "buffer"):
        sys.stdout.buffer.write(output.encode("utf-8"))
    else:
        sys.stdout.write(output)
    return 0
