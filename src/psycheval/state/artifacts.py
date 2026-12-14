from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

from psycheval._state.annotations import optional_str
from psycheval._state.artifacts import (
    effective_agent,
    read_json_object,
    relative_to_root,
    source_key_for_trial,
    source_key_for_trial_cell_components,
    trial_artifacts,
    trial_cell_dir,
    write_json_file,
    write_json_files_atomically,
)
from psycheval._state.sources import refresh_binding
from psycheval.config import ToolConfig
from psycheval.harbor.atif import validate_atif_trajectory
from psycheval.report import project_meta_from_atif
from psycheval.state.constants import (
    EVALUATION_FILE,
    SOURCE_STATE_DIR,
    SOURCE_STATE_FILENAME,
    SOURCE_STATUS_MISSING,
    SOURCE_STATUS_OK,
    TRIAL_CELL_SIDECARS,
)
from psycheval.state.summaries import now_ms, trial_summary
from psycheval.state.trial_imports import copy_imported_trial, with_evaluation
from psycheval.state.workspace_sources import WorkspaceSources, is_harbor_source


class StateArtifactMixin:
    def store_trial(
        self,
        trajectory: dict[str, Any],
        meta: dict[str, Any],
        eval_slug: str,
        *,
        source: dict[str, Any],
    ) -> str:
        return self.write_trial_artifacts(
            source=source,
            trajectory=trajectory,
            meta=meta,
            eval_slug=eval_slug,
        )

    def write_trial_artifacts(
        self,
        *,
        source: dict[str, Any],
        trajectory: dict[str, Any],
        meta: dict[str, Any],
        eval_slug: str,
    ) -> str:
        validate_atif_trajectory(trajectory)
        if "import_batch_key" in meta:
            return copy_imported_trial(self.paths.root, eval_slug, trajectory, meta)
        meta = project_meta_from_atif(trajectory, meta)
        artifact_dir = trial_cell_dir(
            self.paths.root,
            eval_slug=eval_slug,
            source=source,
            trajectory=trajectory,
            meta=meta,
        )
        if (artifact_dir / EVALUATION_FILE).exists():
            raise ValueError("Cannot overwrite imported Trial evidence")
        artifacts = trial_artifacts(artifact_dir)
        write_json_files_atomically(
            [
                (artifacts.trajectory_path, trajectory),
                (artifacts.meta_path, meta),
            ]
        )
        return relative_to_root(self.paths.root, artifact_dir)

    def copy_trial_sidecars(self, source_cell_dir: Path, artifact_dir: str) -> None:
        source_cell_dir = source_cell_dir.expanduser().resolve()
        target_cell_dir = self.resolve_artifact_dir(artifact_dir)
        for filename in TRIAL_CELL_SIDECARS:
            source_path = source_cell_dir / filename
            if not source_path.is_file():
                continue
            target_path = target_cell_dir / filename
            if source_path.resolve() == target_path.resolve():
                continue
            if filename == "analysis.md":
                from psycheval.evaluation_reports import evaluation_report_writer

                content = source_path.read_text(encoding="utf-8")
                with evaluation_report_writer(
                    self.paths.root,
                    target_cell_dir.relative_to(self.paths.root).as_posix(),
                    target_cell_dir,
                    blocking=False,
                ) as write_report:
                    write_report(content)
                continue
            target_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source_path, target_path)

    def read_trial_artifacts(self, row: dict[str, Any]) -> dict[str, dict[str, Any]]:
        artifact_dir = row.get("artifact_dir")
        if not artifact_dir:
            raise ValueError(
                f"trial has no artifact directory: {row.get('source_key')}"
            )
        if self.artifact_missing(row):
            raise ValueError(self.missing_artifact_message(row))
        cell_dir = self.resolve_artifact_dir(str(artifact_dir))
        artifacts = trial_artifacts(cell_dir)
        trajectory = read_json_object(artifacts.trajectory_path)
        try:
            validate_atif_trajectory(trajectory, str(artifacts.trajectory_path))
        except ValueError as exc:
            raise ValueError(f"Invalid ATIF artifact: {exc}") from exc
        return {
            "trajectory": trajectory,
            "meta": project_meta_from_atif(
                trajectory,
                with_evaluation(
                    cell_dir, read_json_object(artifacts.meta_path), trajectory
                ),
            ),
        }

    def read_source_document(
        self, row: dict[str, Any], config: ToolConfig
    ) -> dict[str, Any]:
        if not is_harbor_source(row) and row.get("kind") != "harness-trial":
            return self.read_trial_artifacts(row)
        document = WorkspaceSources(self, config).load_ref(str(row["source_ref"]))
        if not document.readable or document.meta is None:
            raise ValueError(
                document.last_error
                or f"Harbor Trial is not readable: {document.source_ref}"
            )
        payload: dict[str, Any] = {
            "trajectory": document.trajectory,
            "meta": document.meta,
        }
        if document.harbor_analysis_markdown and document.harbor_analysis_relative_path:
            payload["harbor_analysis"] = {
                "source": "harbor_trial",
                "markdown": document.harbor_analysis_markdown,
                "relative_path": document.harbor_analysis_relative_path,
            }
        return payload

    def resolve_artifact_dir(self, artifact_dir: str) -> Path:
        path = Path(artifact_dir)
        if not path.is_absolute():
            path = self.paths.root / path
        return path.resolve()

    def artifact_missing(self, row: dict[str, Any]) -> bool:
        artifact_dir = row.get("artifact_dir")
        if not artifact_dir:
            return False
        artifacts = trial_artifacts(self.resolve_artifact_dir(str(artifact_dir)))
        return not (
            artifacts.trajectory_path.is_file() and artifacts.meta_path.is_file()
        )

    def missing_artifact_message(self, row: dict[str, Any]) -> str:
        artifact_dir = row.get("artifact_dir")
        return (
            f"Trial cell artifacts not found: {artifact_dir or row.get('source_key')}"
        )

    def update_source_summary(
        self,
        source_key: str,
        trajectory: dict[str, Any],
        meta: dict[str, Any],
    ) -> None:
        del trajectory, meta
        row = self.source_by_key(source_key)
        state = self.read_source_state(
            self.resolve_artifact_dir(str(row["artifact_dir"]))
        )
        state["updated_at_ms"] = now_ms()
        self.write_source_state(
            self.resolve_artifact_dir(str(row["artifact_dir"])), state
        )

    def discover_trial_cell_dirs(self, eval_slug: str) -> list[Path]:
        run_root = self.paths.root / "runs" / eval_slug
        if not run_root.is_dir():
            return []
        cells: list[Path] = []
        for agent_dir in sorted(run_root.iterdir()):
            if not agent_dir.is_dir():
                continue
            for session_dir in sorted(agent_dir.iterdir()):
                if not session_dir.is_dir():
                    continue
                for cell_dir in sorted(session_dir.iterdir()):
                    if not cell_dir.is_dir():
                        continue
                    artifacts = trial_artifacts(cell_dir)
                    if (
                        artifacts.trajectory_path.is_file()
                        and artifacts.meta_path.is_file()
                    ):
                        cells.append(cell_dir)
        return cells

    def discover_source_cell_dirs(self) -> list[Path]:
        run_root = self.paths.root / "runs"
        if not run_root.is_dir():
            return []
        cells: list[Path] = []
        for agent_dir in sorted(run_root.rglob("agent")):
            if not agent_dir.is_dir():
                continue
            cell_dir = agent_dir.parent.resolve()
            artifacts = trial_artifacts(cell_dir)
            if artifacts.trajectory_path.is_file() and artifacts.meta_path.is_file():
                append_unique_path(cells, cell_dir)
        for state_path in sorted(
            run_root.rglob(f"{SOURCE_STATE_DIR}/{SOURCE_STATE_FILENAME}")
        ):
            append_unique_path(cells, state_path.parent.parent.resolve())
        return cells

    def source_row_for_artifact_cell(
        self,
        cell_dir: Path,
        trajectory: dict[str, Any],
        meta: dict[str, Any],
    ) -> dict[str, Any]:
        agent = effective_agent(meta, trajectory)
        adapter = optional_str(meta.get("adapter") or agent.get("name")) or "artifact"
        return {
            "kind": "trial-artifact",
            **(
                {
                    "import_platform": meta["imported_evaluation"]["platform"],
                    "import_batch_id": meta["imported_evaluation"]["batch_id"],
                    "import_dialect": meta["imported_evaluation"]["dialect"],
                    "import_identity_sources": agent["sources"],
                    "display_alias": meta.get("task_name") or meta["trial_name"],
                }
                if "import_batch_key" in meta
                else {}
            ),
            "adapter": adapter,
            "label": relative_to_root(self.paths.root, cell_dir),
            "input_path": str(cell_dir.resolve()),
            "db_path": None,
            "session_id": optional_str(trajectory.get("session_id")),
            "source_alias": None,
            "source_category": None,
            "source_tags": [],
            "agent_name": optional_str(agent.get("name")),
            "agent_version": agent.get("version")
            if "import_batch_key" in meta
            else None,
            "model": optional_str(agent.get("model_name")),
        }

    def source_row_from_cell_dir(self, cell_dir: Path) -> dict[str, Any]:
        cell_dir = cell_dir.expanduser().resolve()
        state = self.read_source_state(cell_dir)
        artifact_dir = relative_to_root(self.paths.root, cell_dir)
        artifacts = trial_artifacts(cell_dir)
        has_artifacts = (
            artifacts.trajectory_path.is_file() and artifacts.meta_path.is_file()
        )
        trajectory: dict[str, Any] | None = None
        meta: dict[str, Any] | None = None
        if has_artifacts:
            try:
                try:
                    trajectory = read_json_object(artifacts.trajectory_path)
                    validate_atif_trajectory(trajectory, str(artifacts.trajectory_path))
                except ValueError as exc:
                    raise ValueError(f"Invalid ATIF artifact: {exc}") from exc
                meta = project_meta_from_atif(
                    trajectory,
                    with_evaluation(
                        cell_dir, read_json_object(artifacts.meta_path), trajectory
                    ),
                )
                source = self.source_row_for_artifact_cell(cell_dir, trajectory, meta)
                source["source_alias"] = optional_str(state.get("source_alias"))
                source["source_category"] = self.source_category_from_state(state)
                source["source_tags"] = self.source_tags_from_state(state)
                eval_slug = self.eval_slug_for_cell_dir(cell_dir)
                source_key = source_key_for_trial(eval_slug, source, trajectory, meta)
                summary = trial_summary(trajectory, meta)
                status = optional_str(state.get("last_status")) or SOURCE_STATUS_OK
                error = state.get("last_error")
            except Exception as exc:  # noqa: BLE001 - preserve invalid evidence as a catalog row.
                identity = self.cell_path_identity(cell_dir)
                source = self.missing_source_row(artifact_dir, identity, state)
                source_key = (
                    self.source_key_for_cell_identity(identity)
                    or optional_str(state.get("source_key"))
                    or ""
                )
                summary = self.missing_trial_summary(identity)
                status = "error"
                error = str(exc)
        else:
            identity = self.cell_path_identity(cell_dir)
            source = self.missing_source_row(
                artifact_dir,
                identity,
                state,
            )
            source_key = (
                self.source_key_for_cell_identity(identity)
                or optional_str(state.get("source_key"))
                or ""
            )
            summary = self.missing_trial_summary(identity)
            status = optional_str(state.get("last_status")) or SOURCE_STATUS_MISSING
            error = optional_str(
                state.get("last_error")
            ) or self.missing_artifact_message({"artifact_dir": artifact_dir, **state})
        timestamp = self.artifact_updated_at_ms(cell_dir)
        row = {
            "source_key": source_key,
            **source,
            "source_ref": artifact_dir,
            "artifact_dir": artifact_dir,
            "artifact_updated_at_ms": timestamp,
            **summary,
            "refreshable": refresh_binding(state) is not None,
            "active": bool(state.get("active", True)),
            "snapshot": refresh_binding(state) is None,
            "created_at_ms": int(state.get("created_at_ms") or timestamp),
            "updated_at_ms": int(state.get("updated_at_ms") or timestamp),
            "last_status": status,
            "last_error": error,
            "last_refreshed_at_ms": None,
        }
        return row

    def cell_path_identity(self, cell_dir: Path) -> dict[str, str]:
        try:
            relative = cell_dir.resolve().relative_to(self.paths.root.resolve())
        except ValueError:
            return {}
        parts = relative.parts
        if len(parts) < 5 or parts[0] != "runs":
            return {}
        return {
            "eval_slug": parts[1],
            "agent_id": parts[2],
            "session_id": parts[3],
            "cell_key": parts[4],
        }

    def source_key_for_cell_identity(self, identity: dict[str, str]) -> str | None:
        if not identity:
            return None
        return source_key_for_trial_cell_components(
            eval_slug=identity["eval_slug"],
            agent_id=identity["agent_id"],
            session_id=identity["session_id"],
            cell_key=identity["cell_key"],
        )

    def missing_source_row(
        self,
        artifact_dir: str,
        identity: dict[str, str],
        state: dict[str, Any],
    ) -> dict[str, Any]:
        adapter = optional_str(identity.get("agent_id")) or "artifact"
        session_id = optional_str(identity.get("session_id"))
        agent_name = optional_str(identity.get("agent_id"))
        return {
            "kind": "trial-artifact",
            "adapter": adapter,
            "label": artifact_dir,
            "input_path": None,
            "db_path": None,
            "session_id": session_id,
            "source_alias": optional_str(state.get("source_alias")),
            "source_category": self.source_category_from_state(state),
            "source_tags": self.source_tags_from_state(state),
            "agent_name": agent_name,
            "agent_version": None,
            "model": None,
        }

    def source_category_from_state(self, state: dict[str, Any]) -> str | None:
        value = state.get("source_category")
        if not isinstance(value, str):
            return None
        text = value.strip()
        return text or None

    def source_tags_from_state(self, state: dict[str, Any]) -> list[str]:
        raw_tags = state.get("source_tags")
        if not isinstance(raw_tags, list):
            return []
        tags: list[str] = []
        seen: set[str] = set()
        for raw_tag in raw_tags:
            tag = optional_str(raw_tag)
            if not tag or tag in seen:
                continue
            seen.add(tag)
            tags.append(tag)
        return tags

    def missing_trial_summary(
        self,
        identity: dict[str, str],
    ) -> dict[str, Any]:
        return {
            "trial_key": identity.get("cell_key"),
            "trial_session_id": identity.get("session_id"),
            "last_turn_finished_at_ms": None,
        }

    def eval_slug_for_cell_dir(self, cell_dir: Path) -> str:
        try:
            relative = cell_dir.resolve().relative_to(self.paths.root.resolve())
        except ValueError:
            return "default"
        parts = relative.parts
        if len(parts) >= 5 and parts[0] == "runs":
            return parts[1]
        return "default"

    def source_state_path(self, cell_dir: Path) -> Path:
        return cell_dir / SOURCE_STATE_DIR / SOURCE_STATE_FILENAME

    def read_source_state(self, cell_dir: Path) -> dict[str, Any]:
        path = self.source_state_path(cell_dir)
        if not path.is_file():
            return {}
        try:
            parsed = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"failed to parse {path}: {exc}") from exc
        if not isinstance(parsed, dict):
            raise ValueError(f"{path} must contain a JSON object")
        return parsed

    def write_source_state(self, cell_dir: Path, state: dict[str, Any]) -> None:
        payload = self.compact_source_state(state)
        if not payload:
            self.remove_source_state(cell_dir)
            return
        write_json_file(self.source_state_path(cell_dir), payload)

    def remove_source_state(self, cell_dir: Path) -> None:
        path = self.source_state_path(cell_dir)
        if path.is_file():
            path.unlink()
        try:
            path.parent.rmdir()
        except OSError:
            return

    def compact_source_state(self, state: dict[str, Any]) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        binding = refresh_binding(state)
        if binding is not None:
            payload["refresh_binding"] = binding
        source_alias = optional_str(state.get("source_alias"))
        if source_alias:
            payload["source_alias"] = source_alias
        source_category = self.source_category_from_state(state)
        if source_category:
            payload["source_category"] = source_category
        source_tags = self.source_tags_from_state(state)
        if source_tags:
            payload["source_tags"] = source_tags
        if not bool(state.get("active", True)):
            payload["active"] = False
        status = optional_str(state.get("last_status"))
        if status and status != SOURCE_STATUS_OK:
            payload["last_status"] = status
        error = optional_str(state.get("last_error"))
        if error:
            payload["last_error"] = error
        return payload

    def artifact_updated_at_ms(self, cell_dir: Path) -> int:
        artifacts = trial_artifacts(cell_dir)
        mtimes = [
            path.stat().st_mtime_ns // 1_000_000
            for path in [artifacts.trajectory_path, artifacts.meta_path]
            if path.is_file()
        ]
        return max(mtimes) if mtimes else 0


def append_unique_path(paths: list[Path], candidate: Path) -> None:
    resolved = candidate.resolve()
    if not any(path == resolved for path in paths):
        paths.append(resolved)
