"""Format-preserving [metadata] mutations for native Harbor task.toml files."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

import tomlkit
from harbor.models.task.config import TaskConfig
from tomlkit.exceptions import ConvertError, TOMLKitError
from tomlkit.items import Comment

from psycheval.harbor.task_metadata import (
    ITEM_METADATA_TABLE,
    extract_custom_metadata,
    is_editable_custom_metadata_value,
    validate_custom_metadata_key,
    validate_custom_metadata_value,
)


def _same_typed_value(existing: Any, candidate: Any) -> bool:
    if type(existing) is not type(candidate):
        return False
    if isinstance(existing, list):
        return len(existing) == len(candidate) and all(
            _same_typed_value(left, right) for left, right in zip(existing, candidate)
        )
    return existing == candidate


def _table_has_comments(table: Any) -> bool:
    body = getattr(getattr(table, "value", None), "body", None)
    if not body:
        return False
    return any(isinstance(item, Comment) for _, item in body)


def update_task_toml_metadata(
    content: bytes,
    key: str,
    value: Any,
    *,
    overwrite: bool = True,
    item_values: Mapping[str, Any] | None = None,
    max_bytes: int = 2 * 1024 * 1024,
    allow_overwrite_complex: bool = True,
) -> tuple[bytes, bool]:
    """Update or remove one custom [metadata] key while preserving TOML formatting.

    Returns ``(new_bytes, changed)``. Raises ``ValueError`` on invalid keys,
    values, encodings, syntax, or post-edit Harbor TaskConfig validation failures.
    """
    validated_key = validate_custom_metadata_key(key)
    validated_value = validate_custom_metadata_value(value)
    if item_values is not None:
        item_values = {
            k: validate_custom_metadata_value(v) for k, v in item_values.items()
        }
        if value is not None or not item_values:
            raise ValueError("Expected either a Task value or scoring item values")
    clearing = validated_value is None and not any(
        v is not None for v in (item_values or {}).values()
    )
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("task.toml must be UTF-8 text") from exc
    try:
        document = tomlkit.parse(text)
    except TOMLKitError as exc:
        raise ValueError(f"task.toml could not be parsed: {exc}") from exc

    metadata = document.get("metadata")
    if metadata is not None and not isinstance(metadata, Mapping):
        raise ValueError("task.toml [metadata] must be a TOML table")

    if metadata is None:
        if clearing:
            return content, False
        metadata = tomlkit.table()
        document["metadata"] = metadata

    def apply(table, validated_value) -> bool:
        if validated_key in table:
            existing = table[validated_key]
            raw_existing = (
                existing.unwrap() if hasattr(existing, "unwrap") else existing
            )
            if not allow_overwrite_complex and not is_editable_custom_metadata_value(
                raw_existing
            ):
                raise ValueError(
                    "This value cannot be edited from the table; an administrator must update task.toml"
                )
        if validated_value is None:
            if validated_key not in table:
                return False
            del table[validated_key]
        else:
            if validated_key in table:
                existing = table[validated_key]
                if not overwrite or _same_typed_value(
                    existing.unwrap() if hasattr(existing, "unwrap") else existing,
                    validated_value,
                ):
                    return False
            try:
                table[validated_key] = tomlkit.item(validated_value)
            except ConvertError as exc:
                raise ValueError(f"Value cannot be encoded in TOML: {exc}") from exc
        return True

    changed = False
    if item_values is None:
        changed = apply(metadata, validated_value)
    else:
        groups = metadata.get(ITEM_METADATA_TABLE)
        if groups is None:
            if clearing:
                return content, False
            groups = tomlkit.table()
            metadata[ITEM_METADATA_TABLE] = groups
        if not isinstance(groups, Mapping):
            raise ValueError(f"{ITEM_METADATA_TABLE} must be a table")
        for item_key, item_value in item_values.items():
            table = groups.get(item_key)
            if table is None:
                if item_value is None:
                    continue
                table = tomlkit.table()
                groups[item_key] = table
            if not isinstance(table, Mapping):
                raise ValueError("Scoring item metadata must be a table")
            if apply(table, item_value):
                changed = True
                if not table and not _table_has_comments(table):
                    del groups[item_key]
        if not groups and not _table_has_comments(groups):
            del metadata[ITEM_METADATA_TABLE]
    if not changed:
        return content, False
    if not metadata and not _table_has_comments(metadata):
        del document["metadata"]

    rendered = tomlkit.dumps(document)
    eol = (
        "\r\n"
        if "\r\n" in text and text.count("\r\n") * 2 >= text.count("\n")
        else "\n"
    )
    rendered = rendered.replace("\r\n", "\n").replace("\r", "\n")
    if text.endswith(("\r\n", "\n")) and rendered and not rendered.endswith("\n"):
        rendered += "\n"
    if eol == "\r\n":
        rendered = rendered.replace("\n", "\r\n")
    rendered_bytes = rendered.encode("utf-8")
    if len(rendered_bytes) > max_bytes:
        raise ValueError("Updated task.toml exceeds the text file size limit")

    try:
        config = TaskConfig.model_validate_toml(rendered)
    except ValueError as exc:
        raise ValueError(
            f"Updated task.toml is not a valid Harbor Task: {exc}"
        ) from exc
    for field in ("difficulty", "category"):
        if field in config.metadata:
            label = config.metadata[field]
            if not isinstance(label, str) or not label.strip():
                raise ValueError(f"metadata.{field} must be a nonempty string")
    if not clearing:
        scopes = (
            [config.metadata]
            if item_values is None
            else [
                config.metadata[ITEM_METADATA_TABLE][item]
                for item, v in item_values.items()
                if v is not None
            ]
        )
        for scope in scopes:
            projected, diagnostics = extract_custom_metadata(scope)
            if validated_key in projected:
                continue
            detail = (
                diagnostics[-1] if diagnostics else "custom metadata limit exceeded"
            )
            raise ValueError(detail)

    return rendered_bytes, True
