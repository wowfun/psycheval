"""An export containing two agents' text-only conversations and native verdicts."""

from pathlib import Path

import ijson

from psycheval.harbor.redaction import redact_value
from psycheval.trial_importers import (
    ImportedTrial,
    ImportIssue,
    ImportOptions,
    ScoringResult,
    TrialBatch,
)


def trajectory(item):
    if "messages" in item:
        agent = "chat"
        roles = {"assistant": "agent", "user": "user", "system": "system"}
        events = ((roles[m["role"]], m["content"]) for m in item["messages"])
    else:
        agent = "dialogue"
        events = (
            (role, turn[field])
            for turn in item["turns"]
            for role, field in (("user", "prompt"), ("agent", "answer"))
        )
    return {
        "schema_version": "ATIF-v1.8",
        "session_id": item["id"],
        "agent": {"name": agent, "version": item["version"]},
        "steps": [
            {"step_id": i, "source": role, "message": message}
            for i, (role, message) in enumerate(events, 1)
        ],
    }


def records(path, options):
    with path.open("rb") as stream:
        for item in ijson.items(stream, "item", use_float=True):
            try:
                if options.redact:
                    item = redact_value(item)
                yield ImportedTrial(
                    id=item["id"],
                    status=item["status"],
                    task_name=item.get("task"),
                    score=item.get("total"),
                    reason=item.get("reason"),
                    trajectory=trajectory(item),
                    results=[ScoringResult(**verdict) for verdict in item["checks"]],
                )
            except (KeyError, ValueError, TypeError) as exc:
                yield ImportIssue(
                    str(exc), item.get("id") if isinstance(item, dict) else None
                )


def import_trials(path: Path, options: ImportOptions) -> TrialBatch:
    """The sample contains synthetic public text. Redact private exports upstream."""
    return TrialBatch(trials=records(path, options))
