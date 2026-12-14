"""Pure canonical trajectory projections for the rebuildable catalog."""

from __future__ import annotations

from typing import Any

from psycheval._state.annotations import optional_int, optional_str
from psycheval._state.artifacts import effective_agent
from psycheval.harbor.family import coverage
from psycheval.metric_contract import (
    BUILTIN_IDS,
    RESERVED_EXTRA_KEYS,
    custom_metric_id,
    finite_number,
)
from psycheval.report.inference import inference_row_metrics
from psycheval.report.measurements import construct, scoped_metrics
from psycheval.report.measurements import summary_metrics as _summary_metrics
from psycheval.report.metrics import final_metric, number_metric
from psycheval.report.timing import node_duration


def catalog_summary(
    trajectory: dict[str, Any], meta: dict[str, Any], analysis_count: int
) -> dict[str, Any]:
    metrics = _summary_metrics(trajectory, meta)
    agent = effective_agent(meta, trajectory)
    warnings = meta.get("warnings")
    row = {
        "trial_key": optional_str(
            meta.get("trial_key") or trajectory.get("trajectory_id")
        ),
        "trial_session_id": optional_str(trajectory.get("session_id")),
        "step_outline": step_outline(trajectory, meta),
        "status": optional_str(meta.get("status")) or "unknown",
        "score_message": optional_str(meta.get("score_message")),
        "wall_duration_ms": _wall_duration_ms(meta),
        "total_tool_errors": number_metric(final_metric(metrics, "total_tool_errors")),
        "warnings": len(warnings) if isinstance(warnings, list) else 0,
        "analysis_count": max(0, min(2, int(analysis_count))),
        "model": optional_str(agent.get("model_name")),
        "task_name": optional_str(meta.get("task_name")),
        "job_name": optional_str(meta.get("job_name")),
        "trial_name": optional_str(meta.get("trial_name")),
        "model_provider": optional_str(meta.get("model_provider")),
        "task_keywords": meta.get("task_keywords") or [],
        "rewards": {
            key: value
            for key, value in (meta.get("rewards") or {}).items()
            if finite_number(value) is not None
        },
        "harbor_provenance": meta.get("harbor_provenance") or {},
        "task_metadata": _catalog_task_metadata(meta.get("task_metadata")),
        **{
            key: value
            for key, value in inference_row_metrics(metrics).items()
            if key not in {"ttft_ms", "tps", "cache_hit_rate"}
        },
    }
    row.update(_additional_metrics(trajectory, meta, metrics))
    if "metric_values" in meta and "metric_provenance" in meta:
        measured, provenance = meta["metric_values"], meta["metric_provenance"]
    else:
        measured, provenance = construct(trajectory, meta)
    row.update(measured)
    row["metric_provenance"] = provenance
    end = provenance["last_turn_finished_at_ms"]
    row["last_turn_finished_at_source"] = (
        ("native_end_event" if end["method"] == "native_end_event" else end["source"])
        if measured["last_turn_finished_at_ms"] is not None
        else None
    )
    values = {
        key: value
        for key in BUILTIN_IDS
        if (value := finite_number(row.get(key))) is not None
    }
    diagnostics = []
    if (
        "total_agent_steps" in (metrics.get("extra") or {})
        and row["agent_steps"] is None
    ):
        diagnostics.append("total_agent_steps must be a nonnegative safe integer")
    extra = metrics.get("extra") if isinstance(metrics.get("extra"), dict) else {}
    for namespace, source in (("atif.extra", extra), ("reward", row["rewards"])):
        for key, value in source.items():
            if namespace == "atif.extra" and key in RESERVED_EXTRA_KEYS:
                continue
            number = finite_number(value)
            if number is None:
                continue
            try:
                metric_id = custom_metric_id(namespace, key)
            except ValueError as exc:
                diagnostics.append(f"{namespace} metric {key!r}: {exc}")
                continue
            values[metric_id] = number
    row["metric_values"] = values
    row["metric_diagnostics"] = diagnostics
    sets = meta.get("metric_sets") or {
        selection: dict(
            zip(
                ("metric_values", "metric_provenance"),
                construct(trajectory, meta, selection),
            )
        )
        for selection in ("root", "family")
    }
    row["metric_sets"] = {
        selection: {
            "metric_values": {
                key: value
                for key, value in {**values, **measured["metric_values"]}.items()
                if (key in BUILTIN_IDS or ":" in key)
                and finite_number(value) is not None
            },
            "metric_provenance": measured["metric_provenance"],
            "family_coverage": measured.get("family_coverage")
            or coverage(trajectory, selection),
        }
        for selection, measured in sets.items()
    }
    row["metric_scope"] = "family"
    return row


def _additional_metrics(
    trajectory: dict[str, Any], meta: dict[str, Any], metrics: dict[str, Any]
) -> dict[str, Any]:
    result = {
        key: finite_number(final_metric(metrics, key))
        for key in (
            "total_prompt_tokens",
            "total_completion_tokens",
            "total_cached_tokens",
            "total_steps",
        )
    }
    tests = (meta.get("verifier_evidence") or {}).get("tests") or {}
    passed, total = (
        finite_number(tests.get("passed")),
        finite_number(tests.get("total")),
    )
    if (
        passed is not None
        and total is not None
        and passed == int(passed)
        and total == int(total)
        and 0 <= passed <= total
    ):
        result.update(
            tests_passed=passed,
            tests_total=total,
            test_pass_rate=passed / total if total else None,
        )
    return result


def _catalog_task_metadata(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        return {}
    fields = {
        "description",
        "diagnostic",
        "digest_comparison",
        "digest_matches",
        "keywords",
        "live",
        "live_digest",
        "name",
        "path",
        "requested_name",
        "status",
        "version",
    }
    return {key: item for key, item in value.items() if key in fields}


def step_outline(
    trajectory: dict[str, Any], meta: dict[str, Any]
) -> list[dict[str, Any]]:
    metadata_by_step_id = {
        str(step.get("step_id")): step
        for step in meta.get("steps", [])
        if isinstance(step, dict) and step.get("step_id") is not None
    }
    outline: list[dict[str, Any]] = []
    steps = trajectory.get("steps", [])
    next_timestamps = {}
    next_timestamp = None
    for step in reversed(steps):
        if not isinstance(step, dict):
            continue
        step_id = str(step.get("step_id"))
        next_timestamps[step_id] = next_timestamp
        timestamp = metadata_by_step_id.get(step_id, {}).get("timestamp_ms")
        if timestamp is not None:
            next_timestamp = timestamp
    for step in steps:
        if not isinstance(step, dict) or step.get("step_id") is None:
            continue
        step_id = step["step_id"]
        source = str(step.get("source") or "").strip().lower()
        normalized_source = "agent" if source == "assistant" else source
        if normalized_source not in {"system", "user", "agent"}:
            normalized_source = "unknown"
        item: dict[str, Any] = {"step_id": step_id, "source": normalized_source}
        step_meta = metadata_by_step_id.get(str(step_id), {})
        duration, duration_source = node_duration(
            step_meta
            if normalized_source == "agent"
            else {"duration_ms": step_meta.get("duration_ms")},
            next_timestamps.get(str(step_id)) if normalized_source == "agent" else None,
            meta.get("timestamp_semantics"),
        )
        if duration is not None:
            item["duration_ms"] = duration
            if duration_source:
                item["duration_source"] = duration_source
        outline.append(item)
    return outline


def _wall_duration_ms(meta: dict[str, Any]) -> int | None:
    explicit = optional_int(meta.get("wall_duration_ms"))
    if explicit is not None:
        return explicit
    started = optional_int(meta.get("started_at_ms"))
    finished = optional_int(meta.get("finished_at_ms"))
    if started is None or finished is None:
        return None
    return max(0, finished - started)


def scoped_row(row, metric_scope="family"):
    measured = scoped_metrics(row, metric_scope)
    row = dict(row)
    row.pop("metric_sets", None)
    if "metric_values" in measured:
        for key in (
            set(BUILTIN_IDS)
            | set(row.get("metric_values", {}))
            | set(measured["metric_values"])
        ):
            row[key] = measured["metric_values"].get(key)
    row.update(measured)
    return row
