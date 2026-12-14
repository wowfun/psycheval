"""Read-only platform evidence and atomic local Trial publication."""

from __future__ import annotations

import hashlib
import json
import shutil
import tempfile
from collections import Counter
from collections.abc import Callable
from contextlib import nullcontext
from itertools import batched
from pathlib import Path
from typing import Literal

from pydantic import Field, TypeAdapter

from psycheval._state.artifacts import trial_artifacts, trial_cell_dir
from psycheval.config import ToolConfig
from psycheval.harbor.atif import validate_atif_trajectory
from psycheval.jobs.storage import open_regular, read_bytes, safe_path
from psycheval.redaction import sanitize_credentials
from psycheval.state.constants import EVALUATION_FILE
from psycheval.trial_importers import (
    Identifier,
    ImportedTrial,
    ImportIssue,
    ImportOptions,
    Platform,
    TrialEvaluation,
    open_batch,
)

DIAGNOSTIC_LIMIT = 200
PUBLISH_BATCH_SIZE = 64
EVALUATION_BYTES = 16 * 1024 * 1024
TRAJECTORY_BYTES = 64 * 1024**2
STAGING_BYTES = 4 * 1024**3
MAX_RECORDS = 100_000
AgentDeclaration = dict[Literal["name", "version", "model_name"], Identifier]


class StagingLimitError(ValueError):
    """An export-wide limit invalidates the entire unpublished batch."""


def _encode(value) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        allow_nan=False,
        separators=(",", ":"),
    ).encode()


def _digest(*values: str) -> str:
    return hashlib.sha256(_encode(values)).hexdigest()[:32]


def _job_name(platform: str, batch_id: str) -> str:
    return f"{platform} / {batch_id}"


class Evaluation(TrialEvaluation):
    version: Literal[1] = 1
    platform: Platform
    batch_id: Identifier
    missing_agent_fields: list[Literal["name", "version"]] = Field(default_factory=list)
    declared_agent: AgentDeclaration | None = None

    def sidecar(self):
        return {
            "adapter": f"import:{self.platform}",
            "import_batch_key": _digest(self.platform, self.batch_id),
            "trial_key": "trial-" + _digest(self.platform, self.batch_id, self.id),
        }

    def reviewable_ids(self):
        counts = Counter(item.id for item in self.results)
        return {
            key for key, count in counts.items() if key and key.strip() and count == 1
        }

    def scoring_results(self):
        reviewable = self.reviewable_ids()
        return [
            {
                "index": index,
                "type": "imported",
                "id": item.id,
                "key": "imported:" + _digest(item.id)
                if item.id in reviewable
                else None,
                "status": item.status,
                "score": item.score,
            }
            for index, item in enumerate(self.results)
        ]

    def matches_cell(self, cell: Path) -> bool:
        identity = self.sidecar()
        return (
            cell.name == identity["trial_key"]
            and cell.parent.name == identity["import_batch_key"]
            and json.loads(
                read_bytes(trial_artifacts(cell).meta_path, EVALUATION_BYTES)
            )
            == identity
        )

    def check_identity(self, meta: dict):
        if any(meta.get(k) != v for k, v in self.sidecar().items()):
            raise ValueError("Imported Trial identity does not match its evaluation")

    def agent_identity(self, trajectory: dict) -> dict:
        agent = trajectory["agent"]
        fields = {
            key: None
            if key in self.missing_agent_fields and agent.get(key) == "unknown"
            else agent.get(key)
            for key in ("name", "version", "model_name")
        }
        declared = {
            key: value
            for key, value in (self.declared_agent or {}).items()
            if fields[key] is None
        }
        sources = {
            key: "missing" if value is None else "source"
            for key, value in fields.items()
        }
        sources.update(dict.fromkeys(declared, "declared"))
        return {**fields, **declared, "sources": sources}

    def projection(self, trajectory: dict):
        return {
            **self.sidecar(),
            "imported_evaluation": self.model_dump(),
            "imported_agent": self.agent_identity(trajectory),
            "job_name": _job_name(self.platform, self.batch_id),
            "trial_name": self.id,
            "task_name": self.task_name,
            "status": self.status,
            "score": self.score,
            "score_message": self.reason,
            "verifier_evidence": {
                "status": "present",
                "score": self.score,
                "scoring_results": self.scoring_results(),
                "grading": {"source": self.platform},
            },
        }

    def canonical(self):
        fields = self.model_dump(exclude={"dialect"})
        fields["results"].sort(key=_encode)
        return fields


def read_evaluation(cell: Path) -> Evaluation:
    return Evaluation.model_validate_json(
        read_bytes(cell / EVALUATION_FILE, EVALUATION_BYTES)
    )


def with_evaluation(cell: Path, meta: dict, trajectory: dict) -> dict:
    if "import_batch_key" not in meta:
        if "imported_evaluation" in meta or "imported_agent" in meta:
            raise ValueError("Imported Trial evidence requires a batch identity")
        return meta
    evaluation = read_evaluation(cell)
    evaluation.check_identity(meta)
    return evaluation.projection(trajectory)


def _stage(
    directory: Path,
    evaluation: Evaluation,
    trajectory: dict,
    *,
    remaining=None,
):
    validate_atif_trajectory(trajectory)
    evidence = _encode(evaluation.model_dump())
    if len(evidence) > EVALUATION_BYTES:
        raise ValueError("Trial evaluation exceeds 16 MiB")
    encoded = _encode(trajectory)
    if len(encoded) > TRAJECTORY_BYTES:
        raise ValueError("Trial trajectory exceeds 64 MiB")
    sidecar = _encode(evaluation.sidecar())
    size = len(encoded) + len(evidence) + len(sidecar)
    if remaining is not None and size > remaining:
        raise StagingLimitError("Trial export exceeds the 4 GiB staging budget")
    artifacts = trial_artifacts(directory)
    artifacts.trajectory_path.parent.mkdir(parents=True)
    artifacts.trajectory_path.write_bytes(encoded)
    artifacts.meta_path.write_bytes(sidecar)
    (directory / EVALUATION_FILE).write_bytes(evidence)
    return (hashlib.sha256(encoded).digest(), hashlib.sha256(evidence).digest()), size


def _publish(staged: Path, destination: Path, digests: tuple[bytes, bytes]) -> str:
    safe_path(destination.parent, destination.name)
    if destination.exists():
        trajectory_digest, evaluation_digest = digests
        retained = read_bytes(destination / EVALUATION_FILE, EVALUATION_BYTES)
        previous = Evaluation.model_validate_json(retained)
        if hashlib.sha256(retained).digest() != evaluation_digest:
            if previous.canonical() != read_evaluation(staged).canonical():
                return "conflict"
        existing = trial_artifacts(destination)
        if not previous.matches_cell(destination):
            return "conflict"
        with open_regular(existing.trajectory_path) as stream:
            if stream.seek(0, 2) > TRAJECTORY_BYTES:
                return "conflict"
            stream.seek(0)
            if hashlib.file_digest(stream, "sha256").digest() != trajectory_digest:
                # A manually reformatted trajectory can still carry the same evidence.
                stream.seek(0)
                if (
                    hashlib.sha256(_encode(json.load(stream))).digest()
                    != trajectory_digest
                ):
                    return "conflict"
        return "skipped"
    destination.parent.mkdir(parents=True, exist_ok=True)
    staged.rename(destination)
    return "added"


def _destination(root, slug, evaluation):
    return trial_cell_dir(
        root, eval_slug=slug, source={}, trajectory={}, meta=evaluation.sidecar()
    )


def copy_imported_trial(root, slug, trajectory, meta):
    evaluation = Evaluation.model_validate(meta.get("imported_evaluation"))
    evaluation.check_identity(meta)
    destination = _destination(root, slug, evaluation)
    with tempfile.TemporaryDirectory(dir=root, prefix=".trial-import-") as temp:
        staged = Path(temp) / "cell"
        digest, _ = _stage(staged, evaluation, trajectory)
        if _publish(staged, destination, digest) == "conflict":
            raise ValueError("Conflicting imported Trial evidence")
    return destination.relative_to(root).as_posix()


def import_trials(
    root: Path,
    config: ToolConfig,
    path: Path,
    platform: str,
    batch_id: str | None,
    progress: Callable[[str, int, int | None], None] | None = None,
    *,
    publish_scope=None,
    agent_name: str | None = None,
    agent_version: str | None = None,
    model: str | None = None,
) -> dict:
    """Stage outside discovery, then publish bounded batches under the caller's lease."""
    requested = {"name": agent_name, "version": agent_version, "model_name": model}
    declaration = TypeAdapter(AgentDeclaration).validate_python(
        {key: value for key, value in requested.items() if value is not None}
    )
    batch = open_batch(
        platform, path, ImportOptions(config.redact, config.max_content_chars)
    )
    if not (batch_id or batch.batch_id):
        raise ValueError("Enter a batch ID. This export does not supply one.")
    batch_id = TypeAdapter(Identifier).validate_python(batch_id or batch.batch_id)
    counts = dict(added=0, skipped=0, conflict=0, failed=0, warning=0)
    diagnostics = []
    ignored = Counter()

    def issue(position, identifier, kind, message):
        counts[kind] += 1
        if len(diagnostics) >= DIAGNOSTIC_LIMIT:
            return
        diagnostics.append(
            dict(
                position=position,
                id=sanitize_credentials(str(identifier))[:512]
                if identifier is not None
                else None,
                kind=kind,
                message=sanitize_credentials(str(message))[:1024],
            )
        )

    pending = {}
    seen = set()
    total = 0
    remaining = STAGING_BYTES
    with tempfile.TemporaryDirectory(dir=root, prefix=".trial-import-") as temp:
        for position, record in enumerate(batch.trials, 1):
            if position > MAX_RECORDS:
                raise StagingLimitError(f"Trial export exceeds {MAX_RECORDS} records")
            total = position
            if progress:
                progress("reading", position, None)
            if not isinstance(record, (ImportedTrial, ImportIssue)):
                issue(position, None, "failed", "Invalid Trial record")
                continue
            identifier = record.id
            if identifier is not None and (
                not isinstance(identifier, str) or len(identifier) > 512
            ):
                issue(position, None, "failed", "Invalid Trial ID")
                continue
            if identifier:
                if identifier in seen:
                    first = pending.pop(identifier, None)
                    if first:
                        issue(first[0], identifier, "failed", "Duplicate Trial ID")
                    issue(position, identifier, "failed", "Duplicate Trial ID")
                    continue
                seen.add(identifier)
            if isinstance(record, ImportIssue):
                issue(position, identifier, "failed", record.message)
                continue
            staged = Path(temp) / str(position)
            try:
                trajectory = record.trajectory
                agent = trajectory.get("agent")
                if not isinstance(agent, dict):
                    raise ValueError("Expected an ATIF agent object")
                missing = [key for key in ("name", "version") if key not in agent]
                if missing:
                    trajectory = {
                        **trajectory,
                        "agent": {**agent, **dict.fromkeys(missing, "unknown")},
                    }
                applied = {
                    key: value
                    for key, value in declaration.items()
                    if agent.get(key) is None
                }
                evaluation = Evaluation(
                    missing_agent_fields=missing,
                    declared_agent=applied or None,
                    platform=platform,
                    batch_id=batch_id,
                    **{
                        name: getattr(record, name)
                        for name in TrialEvaluation.model_fields
                    },
                )
                destination = _destination(root, config.analysis_eval_slug, evaluation)
                digest, size = _stage(
                    staged,
                    evaluation,
                    trajectory,
                    remaining=remaining,
                )
                ignored.update(declaration.keys() - applied.keys())
                remaining -= size
                ambiguous = len(evaluation.results) - len(evaluation.reviewable_ids())
                if ambiguous:
                    issue(
                        position,
                        identifier,
                        "warning",
                        f"{ambiguous} read-only results with missing or duplicate IDs",
                    )
                pending[identifier] = (position, staged, destination, digest)
            except StagingLimitError:
                raise
            except (
                OSError,
                ValueError,
                TypeError,
                RecursionError,
                OverflowError,
            ) as exc:
                if staged.exists():
                    shutil.rmtree(staged)
                issue(position, identifier, "failed", exc)

        if not total:
            raise ValueError("No Trials in export")
        completed = 0
        for group in batched(pending.items(), PUBLISH_BATCH_SIZE):
            if progress:
                progress("publishing", completed, len(pending))
            with publish_scope() if publish_scope else nullcontext([]) as refs:
                for identifier, (position, staged, destination, digest) in group:
                    try:
                        outcome = _publish(staged, destination, digest)
                        if outcome == "conflict":
                            issue(
                                position,
                                identifier,
                                outcome,
                                "Evidence changed. Choose another batch ID.",
                            )
                        else:
                            counts[outcome] += 1
                            # Retries can also repair a previously interrupted catalog update.
                            refs.append(destination.relative_to(root).as_posix())
                    except (OSError, ValueError, RecursionError) as exc:
                        issue(position, identifier, "failed", exc)
            completed += len(group)
            if progress:
                progress("publishing", completed, len(pending))

    for key, count in sorted(ignored.items()):
        issue(
            None,
            None,
            "warning",
            f"Ignored declared {key} for {count} Trials with a recorded value",
        )
    return {
        "platform": platform,
        "batch_id": batch_id,
        "job_name": _job_name(platform, batch_id),
        "counts": counts,
        "diagnostics": diagnostics,
        "diagnostics_omitted": counts["warning"]
        + counts["conflict"]
        + counts["failed"]
        - len(diagnostics),
    }
