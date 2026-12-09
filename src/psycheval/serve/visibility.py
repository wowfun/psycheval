from __future__ import annotations

import ntpath
import re
from pathlib import PurePosixPath
from typing import Any

from psycheval.serve.access import ADMIN_ROLE, ANNOTATOR_ROLE

CATALOG_PRIVATE_FIELDS = {
    "artifact_dir",
    "db_path",
    "input_path",
    "last_error",
    "path",
    "source_ref",
}
DATA_REF_PRIVATE_FIELDS = {"path", "relative_path", "source_ref"}
ANALYSIS_PRIVATE_FIELDS = {"relative_path", "relative_paths", "source_ref"}
TASK_METADATA_PUBLIC_FIELDS = {
    "description",
    "digest_comparison",
    "digest_matches",
    "keywords",
    "live",
    "live_digest",
    "name",
    "requested_name",
    "status",
    "version",
}
HARBOR_PROVENANCE_PUBLIC_FIELDS = {
    "harbor_version",
    "job_id",
    "mount_id",
    "regrade",
    "result_id",
    "task_checksum",
    "task_digest",
    "task_digest_source",
    "task_source",
    "task_version",
}
VERIFIER_EVIDENCE_PUBLIC_FIELDS = {
    "components",
    "harbor_reward",
    "reward_consistency",
    "score",
    "score_source",
    "status",
    "tests",
}
REGRADE_PUBLIC_FIELDS = {"action", "task_digest", "trial_id", "type"}
DATA_REF_PUBLIC_FIELDS = {
    "job_name",
    "kind",
    "label",
    "lock_available",
    "source_revision",
    "task_name",
    "trial_name",
    *HARBOR_PROVENANCE_PUBLIC_FIELDS,
}
ABSOLUTE_PATH_IN_ERROR_RE = re.compile(
    r"(?:^|[\s'\"(])"
    r"(?P<path>[A-Za-z]:[\\/][^\s'\"()]+|\\\\[^\\\s]+\\[^\s'\"()]+|/[^\s'\"()]+)"
)


def project_catalog_payload(payload: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return payload
    projected = dict(payload)
    items = payload.get("items")
    if isinstance(items, list):
        projected["items"] = [project_catalog_row(item) for item in items]
    return projected


def project_catalog_rows(rows: list[dict[str, Any]], role: str) -> list[dict[str, Any]]:
    if role == ADMIN_ROLE:
        return rows
    return [project_catalog_row(row) for row in rows]


def project_catalog_row(row: dict[str, Any]) -> dict[str, Any]:
    projected = dict(row)
    source_path = next(
        (
            projected.get(field)
            for field in ("path", "input_path", "db_path", "artifact_dir", "source_ref")
            if projected.get(field)
        ),
        None,
    )
    for field in CATALOG_PRIVATE_FIELDS:
        projected.pop(field, None)
    if source_path and isinstance(projected.get("label"), str):
        projected["label"] = _safe_source_label(projected["label"])
    task_metadata = row.get("task_metadata")
    if isinstance(task_metadata, dict):
        projected["task_metadata"] = _project_task_metadata(task_metadata)
    harbor_provenance = row.get("harbor_provenance")
    if isinstance(harbor_provenance, dict):
        projected["harbor_provenance"] = _project_harbor_provenance(harbor_provenance)
    verifier_evidence = row.get("verifier_evidence")
    if isinstance(verifier_evidence, dict):
        projected["verifier_evidence"] = _project_verifier_evidence(verifier_evidence)
    return projected


def project_detail_payload(payload: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return payload
    projected = dict(payload)
    report = payload.get("report")
    if isinstance(report, dict):
        projected["report"] = project_report(report)
    return projected


def project_harbor_inventory(payload: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return payload
    datasets = payload.get("datasets")
    projected = {
        **{
            key: payload[key]
            for key in ("generation", "checking", "stale")
            if key in payload
        },
        "datasets": [
            _project_harbor_dataset(item, role)
            for item in datasets
            if isinstance(item, dict)
        ]
        if isinstance(datasets, list)
        else [],
    }
    return projected


def project_harbor_task(payload: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return payload
    task = payload.get("task")
    tree = payload.get("tree")
    return {
        "dataset_id": str(payload.get("dataset_id") or ""),
        "format": str(payload.get("format") or "harbor"),
        "read_only": bool(payload.get("read_only")),
        "task": _project_harbor_task_summary(task, role)
        if isinstance(task, dict)
        else {},
        "tree": [_project_harbor_file(item) for item in tree if isinstance(item, dict)]
        if isinstance(tree, list)
        else [],
        "default_file_path": (
            str(payload["default_file_path"])
            if payload.get("default_file_path") is not None
            else None
        ),
    }


def project_harbor_task_summary(value: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return value
    return _project_harbor_task_summary(value, role)


def project_harbor_text_file(payload: dict[str, Any], role: str) -> dict[str, Any]:
    if role == ADMIN_ROLE:
        return payload
    return {
        **{key: payload[key] for key in ("preview", "preview_error") if key in payload},
        "path": str(payload.get("path") or ""),
        "content": str(payload.get("content") or ""),
    }


def project_report(report: dict[str, Any]) -> dict[str, Any]:
    projected = dict(report)
    trajectory_meta = report.get("trajectory_meta")
    if isinstance(trajectory_meta, list):
        projected_meta: list[Any] = []
        for original_meta in trajectory_meta:
            if not isinstance(original_meta, dict):
                projected_meta.append(original_meta)
                continue
            meta = dict(original_meta)
            data_ref = original_meta.get("data_ref")
            if isinstance(data_ref, dict):
                data_ref = dict(data_ref)
                original_path = data_ref.get("path") or data_ref.get("relative_path")
                for field in DATA_REF_PRIVATE_FIELDS:
                    data_ref.pop(field, None)
                if original_path and isinstance(data_ref.get("label"), str):
                    data_ref["label"] = _safe_source_label(data_ref["label"])
                meta["data_ref"] = _project_data_ref(data_ref)
            task_metadata = original_meta.get("task_metadata")
            if isinstance(task_metadata, dict):
                meta["task_metadata"] = _project_task_metadata(
                    task_metadata, include_task_ref=True
                )
            harbor_provenance = original_meta.get("harbor_provenance")
            if isinstance(harbor_provenance, dict):
                meta["harbor_provenance"] = _project_harbor_provenance(
                    harbor_provenance
                )
            verifier_evidence = original_meta.get("verifier_evidence")
            if isinstance(verifier_evidence, dict):
                meta["verifier_evidence"] = _project_verifier_evidence(
                    verifier_evidence
                )
            projected_meta.append(meta)
        projected["trajectory_meta"] = projected_meta

    annotations = report.get("annotations")
    if isinstance(annotations, dict):
        projected_annotations = dict(annotations)
        analysis = annotations.get("analysis")
        if isinstance(analysis, list):
            projected_analysis: list[Any] = []
            for original_item in analysis:
                if not isinstance(original_item, dict):
                    projected_analysis.append(original_item)
                    continue
                item = dict(original_item)
                for field in ANALYSIS_PRIVATE_FIELDS:
                    item.pop(field, None)
                markdown_reports = original_item.get("markdown_reports")
                if isinstance(markdown_reports, list):
                    item["markdown_reports"] = [
                        _project_analysis_markdown_report(report)
                        for report in markdown_reports
                    ]
                projected_analysis.append(item)
            projected_annotations["analysis"] = projected_analysis
        notes = annotations.get("notes")
        if isinstance(notes, list):
            projected_notes: list[Any] = []
            for original_item in notes:
                if not isinstance(original_item, dict):
                    projected_notes.append(original_item)
                    continue
                item = dict(original_item)
                item.pop("source_ref", None)
                projected_notes.append(item)
            projected_annotations["notes"] = projected_notes
        projected["annotations"] = projected_annotations
    return projected


def project_guest_error(status: int, message: str, role: str) -> str:
    if role == ADMIN_ROLE:
        return message
    if status < 500 and not _contains_server_path(message):
        return message
    if status < 500:
        return "request could not be completed"
    return "internal server error"


def _project_harbor_dataset(value: dict[str, Any], role: str) -> dict[str, Any]:
    tasks = value.get("tasks")
    return {
        **{
            key: value[key]
            for key in (
                "task_count",
                "rule_count",
                "rubric_count",
                "scoring_item_count",
            )
            if key in value
        },
        "id": str(value.get("id") or ""),
        "format": str(value.get("format") or "harbor"),
        "read_only": bool(value.get("read_only")),
        "tasks": [
            _project_harbor_task_summary(item, role)
            for item in tasks
            if isinstance(item, dict)
        ]
        if isinstance(tasks, list)
        else [],
    }


def _project_harbor_task_summary(value: dict[str, Any], role: str) -> dict[str, Any]:
    diagnostics = value.get("diagnostics")
    extra_keys = ("revision",) if role == ANNOTATOR_ROLE else ()
    return {
        **{
            key: value[key]
            for key in (
                "tags",
                "instruction",
                "instruction_path",
                "category",
                "difficulty",
                "custom_metadata",
                "rule_count",
                "rubric_count",
                "scoring_item_count",
                "skill_count",
                "input_file_count",
                "has_prepare",
                "resources",
                "rule_count_source",
                "scoring_items",
                "scoring_paths",
                "task_comments",
                "scoring_comments",
                "scoring_comment_count",
                *extra_keys,
            )
            if key in value
        },
        **{
            key: [project_guest_error(400, item, "guest") for item in value[key]]
            for key in (
                "scoring_diagnostics",
                "resource_diagnostics",
                "metadata_diagnostics",
            )
            if key in value
        },
        "directory": str(value.get("directory") or ""),
        "status": str(value.get("status") or "draft"),
        "package_name": (
            str(value["package_name"])
            if value.get("package_name") is not None
            else None
        ),
        "diagnostics": [
            project_guest_error(400, item, "guest")
            for item in diagnostics
            if isinstance(item, str) and item.strip()
        ]
        if isinstance(diagnostics, list)
        else [],
    }


def _project_harbor_file(value: dict[str, Any]) -> dict[str, Any]:
    return {
        key: value[key]
        for key in (
            "path",
            "kind",
            "size",
            "preview_kind",
            "downloadable",
            "previewable",
            "editable",
            "preview_url",
        )
        if key in value
    }


def _contains_server_path(message: str) -> bool:
    for match in ABSOLUTE_PATH_IN_ERROR_RE.finditer(message):
        candidate = match.group("path")
        if candidate == "/api" or candidate.startswith("/api/"):
            continue
        return True
    return False


def _project_harbor_provenance(value: dict[str, Any]) -> dict[str, Any]:
    projected = {
        key: item
        for key, item in value.items()
        if key in HARBOR_PROVENANCE_PUBLIC_FIELDS
    }
    regrade = value.get("regrade")
    if isinstance(regrade, dict):
        projected_regrade = {
            key: item for key, item in regrade.items() if key in REGRADE_PUBLIC_FIELDS
        }
        projected["regrade"] = projected_regrade
    return projected


def _project_verifier_evidence(value: dict[str, Any]) -> dict[str, Any]:
    return {
        key: item
        for key, item in value.items()
        if key in VERIFIER_EVIDENCE_PUBLIC_FIELDS
    }


def _project_task_metadata(
    value: dict[str, Any], *, include_task_ref: bool = False
) -> dict[str, Any]:
    projected = {
        key: item for key, item in value.items() if key in TASK_METADATA_PUBLIC_FIELDS
    }
    task_ref = value.get("task_ref")
    if include_task_ref and isinstance(task_ref, dict):
        dataset_id = task_ref.get("dataset_id")
        task = task_ref.get("task")
        if (
            isinstance(dataset_id, str)
            and dataset_id
            and isinstance(task, str)
            and task
        ):
            projected["task_ref"] = {"dataset_id": dataset_id, "task": task}
    return projected


def _project_data_ref(value: dict[str, Any]) -> dict[str, Any]:
    projected = {
        key: item for key, item in value.items() if key in DATA_REF_PUBLIC_FIELDS
    }
    regrade = value.get("regrade")
    if isinstance(regrade, dict):
        projected["regrade"] = {
            key: item for key, item in regrade.items() if key in REGRADE_PUBLIC_FIELDS
        }
    return projected


def _project_analysis_markdown_report(value: Any) -> Any:
    if not isinstance(value, dict):
        return value
    projected = dict(value)
    projected.pop("relative_path", None)
    return projected


def _safe_source_label(value: str) -> str:
    text = str(value).strip()
    if not text:
        return text
    windows_name = ntpath.basename(text.replace("/", "\\"))
    posix_name = PurePosixPath(text.replace("\\", "/")).name
    candidates = [item for item in (windows_name, posix_name) if item]
    return min(candidates, key=len) if candidates else "source"
