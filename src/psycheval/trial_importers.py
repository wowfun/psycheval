"""Public v1 contract for trusted, installed Trial importers."""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from functools import cache
from importlib.metadata import EntryPoint, entry_points
from pathlib import Path
from types import MappingProxyType
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, FiniteFloat

MAX_EXPORT_BYTES = 2 * 1024**3
ENTRY_POINT_GROUP = "psycheval.trial_importers"
PLATFORM_PATTERN = r"^[a-z0-9][a-z0-9_.-]{0,127}$"
Platform = Annotated[str, Field(pattern=PLATFORM_PATTERN)]
Identifier = Annotated[
    str,
    Field(
        min_length=1,
        max_length=512,
        pattern=r"^[^\s\x00-\x1f\x7f](?:[^\x00-\x1f\x7f]*[^\s\x00-\x1f\x7f])?$",
    ),
]


@dataclass(frozen=True)
class ImportOptions:
    """Settings for evidence preparation. Plugins own redaction of native inputs."""

    redact: bool = True
    max_content_chars: int = 128 * 1024


class _Record(BaseModel):
    model_config = ConfigDict(
        strict=True,
        extra="forbid",
        frozen=True,
        hide_input_in_errors=True,
        revalidate_instances="always",
    )


class ScoringResult(_Record):
    """One recorded verdict. Only stable unique IDs can receive annotations."""

    id: str | None = None
    name: str | None = None
    description: str | None = None
    status: Identifier
    score: FiniteFloat | None = None
    reason: str | None = None


class TrialEvaluation(_Record):
    id: Identifier
    status: Identifier
    dialect: Identifier | None = None
    task_name: str | None = None
    score: FiniteFloat | None = None
    reason: str | None = None
    results: list[ScoringResult]


class ImportedTrial(TrialEvaluation):
    trajectory: dict[str, Any]


def imported_agent(
    name: str | None = None,
    version: str | None = None,
    model_name: str | None = None,
) -> dict[str, Any]:
    """Return recorded root agent fields, omitting missing values for staging."""
    fields = {"name": name, "version": version, "model_name": model_name}
    return {key: value for key, value in fields.items() if value is not None}


@dataclass(frozen=True)
class ImportIssue:
    """Yield this for a bad record. Raising from the iterator aborts the file."""

    message: str
    id: str | None = None


@dataclass(frozen=True)
class TrialBatch:
    trials: Iterable[ImportedTrial | ImportIssue]
    batch_id: str | None = None
    version: Literal[1] = 1


@cache
def importer_entries() -> Mapping[str, tuple[EntryPoint, ...]]:
    entries: dict[str, list[EntryPoint]] = {}
    for entry in entry_points(group=ENTRY_POINT_GROUP):
        name = entry.name.lower()
        if re.fullmatch(PLATFORM_PATTERN, name):
            entries.setdefault(name, []).append(entry)
    return MappingProxyType({key: tuple(matches) for key, matches in entries.items()})


def open_batch(platform: str, path: Path, options: ImportOptions) -> TrialBatch:
    matches = importer_entries().get(platform, ())
    if not matches:
        raise ValueError(f"Unknown Trial importer: {platform}")
    if len(matches) != 1:
        raise ValueError(f"Duplicate Trial importer: {platform}")
    if not path.is_file():
        raise ValueError("Select a regular Trial export file")
    if path.stat().st_size > MAX_EXPORT_BYTES:
        raise ValueError("Trial export exceeds 2 GiB")
    importer = matches[0].load()
    if not callable(importer):
        raise ValueError(f"Trial importer {platform} must be callable")
    batch = importer(path, options)
    if not isinstance(batch, TrialBatch) or batch.version != 1:
        raise ValueError("Expected a v1 TrialBatch")
    return batch
