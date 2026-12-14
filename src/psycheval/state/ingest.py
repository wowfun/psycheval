from __future__ import annotations

from copy import deepcopy
from pathlib import Path
from typing import Any

from psycheval._state.annotations import (
    matching_annotation_items,
    merged_analysis_json,
    merged_analysis_markdown,
    merged_note_markdown,
    optional_str,
    parsed_object,
)
from psycheval._state.artifacts import (
    read_json_object,
    relative_to_root,
    source_key_for_trial,
    trial_artifacts,
    workspace_analysis_eval_slug,
    write_json_file,
)
from psycheval._state.sources import (
    loaded_session_from_source,
    refresh_binding,
    source_row_for_session,
    trial_payload_from_report,
)
from psycheval.analysis import write_note_file
from psycheval.config import ToolConfig
from psycheval.harbor.atif import validate_atif_trajectory
from psycheval.models import LoadedInputs, LoadedSession
from psycheval.pipeline import report_session_for_loaded
from psycheval.report import build_multi_report, project_meta_from_atif
from psycheval.state.constants import (
    SOURCE_STATUS_MISSING,
    SOURCE_STATUS_OK,
)
from psycheval.state.summaries import now_ms, trial_summary
from psycheval.state.trial_imports import with_evaluation
from psycheval.state.workspace_sources import WorkspaceSources, is_harbor_source


class StateIngestMixin:
    def upsert_loaded_sources(
        self,
        loaded_inputs: LoadedInputs,
        config: ToolConfig,
    ) -> list[str]:
        return self.import_loaded_sources(loaded_inputs, config)

    def upsert_loaded_source(
        self,
        session: LoadedSession,
        config: ToolConfig,
        *,
        commit: bool = True,
        timestamp: int | None = None,
    ) -> str:
        del commit, timestamp
        return self.import_loaded_sources(
            LoadedInputs(sessions=[session], notes=[]),
            config,
        )[0]

    def import_loaded_sources(
        self,
        loaded_inputs: LoadedInputs,
        config: ToolConfig,
    ) -> list[str]:
        prepared: dict[
            str,
            tuple[
                dict[str, Any],
                dict[str, Any],
                dict[str, Any],
                int,
                str,
                bool,
                bool,
                Path | None,
            ],
        ] = {}
        ordered_keys: list[str] = []
        for session in loaded_inputs.sessions:
            source = source_row_for_session(session)
            source["refresh_binding"] = (
                {
                    key: source.get(key)
                    for key in (
                        "kind",
                        "adapter",
                        "label",
                        "input_path",
                        "session_id",
                        "agent_name",
                        "agent_version",
                        "model",
                    )
                }
                if session.adapter_id == "claude"
                and session.source_kind == "path"
                and session.snapshot_trajectory is None
                else None
            )
            eval_slug = session.artifact_eval_slug or config.analysis_eval_slug
            refreshable = session.snapshot_trajectory is None
            snapshot = not refreshable
            sidecar_source = None
            if session.snapshot_trajectory is not None:
                if session.snapshot_meta is None:
                    raise ValueError("snapshot source is missing Trial metadata")
                trajectory = deepcopy(session.snapshot_trajectory)
                meta = deepcopy(session.snapshot_meta)
                if session.source_kind == "trial-artifact" and session.input_path:
                    sidecar_source = Path(session.input_path)
            else:
                report_session = report_session_for_loaded(session, config)
                report = build_multi_report([report_session], config, [])
                trajectory, meta = trial_payload_from_report(report)
            validate_atif_trajectory(trajectory)
            meta = project_meta_from_atif(trajectory, meta)
            source_key = source_key_for_trial(
                eval_slug,
                source,
                trajectory,
                meta,
            )
            warnings = meta.get("warnings") or []
            if source_key not in prepared:
                ordered_keys.append(source_key)
            prepared[source_key] = (
                source,
                trajectory,
                meta,
                len(warnings),
                eval_slug,
                refreshable,
                snapshot,
                sidecar_source,
            )

        timestamp = now_ms()
        for source_key in ordered_keys:
            (
                source,
                trajectory,
                meta,
                warning_count,
                eval_slug,
                refreshable,
                snapshot,
                sidecar_source,
            ) = prepared[source_key]
            artifact_dir = self.store_trial(
                trajectory,
                meta,
                eval_slug,
                source=source,
            )
            if sidecar_source is not None and "import_batch_key" not in meta:
                self.copy_trial_sidecars(sidecar_source, artifact_dir)
            self.upsert_source_row(
                source_key,
                source,
                artifact_dir,
                timestamp,
                trajectory=trajectory,
                meta=meta,
                refreshable=refreshable,
                snapshot=snapshot,
                status=SOURCE_STATUS_OK,
            )
            self.log_refresh(
                source_key, SOURCE_STATUS_OK, warning_count, None, timestamp
            )
        return ordered_keys

    def refresh_sources(
        self, source_keys: list[str] | None, config: ToolConfig
    ) -> None:
        rows = self.source_rows(source_keys=source_keys, active_only=False)
        for row in rows:
            if not row["refreshable"]:
                continue
            self.refresh_source(row, config)

    def refresh_source(self, source: dict[str, Any], config: ToolConfig) -> None:
        if is_harbor_source(source):
            WorkspaceSources(self, config).load_ref(str(source["source_ref"]))
            return
        source_key = source["source_key"]
        timestamp = now_ms()
        try:
            binding = refresh_binding(
                self.read_source_state(
                    self.resolve_artifact_dir(source["artifact_dir"])
                )
            )
            session = loaded_session_from_source(binding or source)
            report_session = report_session_for_loaded(session, config)
            report = build_multi_report([report_session], config, [])
            artifact_dir, warning_count = self.store_report_for_source(
                source_key,
                report,
                config,
                source=source,
            )
            trajectory, meta = trial_payload_from_report(report)
            self.upsert_source_row(
                source_key,
                source,
                artifact_dir,
                timestamp,
                trajectory=trajectory,
                meta=meta,
                refreshable=True,
                snapshot=False,
                status=SOURCE_STATUS_OK,
            )
            self.log_refresh(
                source_key, SOURCE_STATUS_OK, warning_count, None, timestamp
            )
        except Exception as exc:  # noqa: BLE001 - state boundary.
            self.update_source_status(source, "error", str(exc), timestamp)
            self.log_refresh(source_key, "error", 0, str(exc), timestamp)

    def store_report_for_source(
        self,
        source_key: str,
        report: dict[str, Any],
        config: ToolConfig,
        *,
        source: dict[str, Any] | None = None,
    ) -> tuple[str, int]:
        source = source or self.source_by_key(source_key)
        trajectory, meta = trial_payload_from_report(report)
        refreshed_source_key = source_key_for_trial(
            config.analysis_eval_slug,
            source,
            trajectory,
            meta,
        )
        if refreshed_source_key != source_key:
            raise ValueError(
                "refreshed source resolved to a different Trial cell; "
                f"expected {source_key}, got {refreshed_source_key}"
            )
        artifact_dir = self.store_trial(
            trajectory,
            meta,
            config.analysis_eval_slug,
            source=source,
        )
        return artifact_dir, len(meta.get("warnings") or [])

    def ingest_report_snapshot(
        self,
        report: dict[str, Any],
        label: str,
        config: ToolConfig | None = None,
        *,
        adapter: str | None = None,
        materialize_annotations: bool = False,
        source_alias: str | None = None,
    ) -> list[str]:
        trajectories = report.get("trajectory")
        metas = report.get("trajectory_meta")
        if not isinstance(trajectories, list) or not isinstance(metas, list):
            raise ValueError(
                "report JSON snapshot must contain trajectory and trajectory_meta arrays"
            )
        if len(trajectories) != len(metas):
            raise ValueError("report JSON snapshot trajectory/meta counts differ")
        eval_slug = (
            config.analysis_eval_slug
            if config is not None
            else workspace_analysis_eval_slug(self.paths)
        )
        prepared: dict[
            str, tuple[dict[str, Any], dict[str, Any], dict[str, Any], int]
        ] = {}
        ordered_keys: list[str] = []
        for index, (trajectory, meta) in enumerate(
            zip(trajectories, metas, strict=True),
            start=1,
        ):
            if not isinstance(trajectory, dict) or not isinstance(meta, dict):
                raise ValueError("report JSON snapshot contains non-object Trial data")
            trajectory = deepcopy(trajectory)
            validate_atif_trajectory(trajectory, f"report.trajectory[{index - 1}]")
            meta = project_meta_from_atif(trajectory, meta)
            source_label = f"{label}:{trajectory.get('session_id') or meta.get('trial_key') or index}"
            source = {
                "kind": "snapshot",
                "adapter": adapter or optional_str(meta.get("adapter")) or "snapshot",
                "label": source_label,
                "input_path": None,
                "db_path": None,
                "session_id": optional_str(
                    trajectory.get("session_id") or meta.get("trial_key")
                ),
                "source_alias": source_alias,
                "agent_name": None,
                "agent_version": None,
                "model": None,
            }
            source_key = source_key_for_trial(
                eval_slug,
                source,
                trajectory,
                meta,
            )
            if source_key not in prepared:
                ordered_keys.append(source_key)
            prepared[source_key] = (
                source,
                trajectory,
                meta,
                len(meta.get("warnings") or []),
            )

        timestamp = now_ms()
        for source_key in ordered_keys:
            source, trajectory, meta, warning_count = prepared[source_key]
            artifact_dir = self.store_trial(
                trajectory,
                meta,
                eval_slug,
                source=source,
            )
            if materialize_annotations:
                self.materialize_snapshot_annotations(report, meta, artifact_dir)
            self.upsert_source_row(
                source_key,
                source,
                artifact_dir,
                timestamp,
                trajectory=trajectory,
                meta=meta,
                refreshable=False,
                snapshot=True,
                status=SOURCE_STATUS_OK,
            )
            self.log_refresh(
                source_key,
                SOURCE_STATUS_OK,
                warning_count,
                None,
                timestamp,
            )
        return ordered_keys

    def materialize_snapshot_annotations(
        self,
        report: dict[str, Any],
        meta: dict[str, Any],
        artifact_dir: str,
    ) -> None:
        annotations = parsed_object(report.get("annotations"))
        trial_key = str(meta.get("trial_key") or "")
        cell_dir = self.resolve_artifact_dir(artifact_dir)

        notes = matching_annotation_items(annotations, "notes", trial_key)
        note_markdown = merged_note_markdown(notes)
        if note_markdown:
            write_note_file(cell_dir / "notes.md", self.paths.root, note_markdown)

        analyses = matching_annotation_items(annotations, "analysis", trial_key)
        analysis_payload = merged_analysis_json(analyses)
        if analysis_payload is not None:
            write_json_file(cell_dir / "analysis.json", analysis_payload)
        analysis_markdown = merged_analysis_markdown(analyses)
        if analysis_markdown:
            from psycheval.evaluation_reports import evaluation_report_writer

            with evaluation_report_writer(
                self.paths.root,
                cell_dir.relative_to(self.paths.root).as_posix(),
                cell_dir,
                blocking=False,
            ) as write_report:
                write_report(analysis_markdown)

    def sync_artifact_sources(self, config: ToolConfig | None = None) -> list[str]:
        eval_slug = (
            config.analysis_eval_slug
            if config is not None
            else workspace_analysis_eval_slug(self.paths)
        )
        timestamp = now_ms()
        seen_keys: list[str] = []
        del eval_slug
        for cell_dir in self.discover_source_cell_dirs():
            artifacts = trial_artifacts(cell_dir)
            if not (
                artifacts.trajectory_path.is_file() and artifacts.meta_path.is_file()
            ):
                continue
            try:
                trajectory = read_json_object(artifacts.trajectory_path)
                validate_atif_trajectory(trajectory, str(artifacts.trajectory_path))
                meta = project_meta_from_atif(
                    trajectory,
                    with_evaluation(
                        cell_dir, read_json_object(artifacts.meta_path), trajectory
                    ),
                )
            except Exception:
                continue
            source = self.source_row_for_artifact_cell(cell_dir, trajectory, meta)
            cell_eval_slug = self.eval_slug_for_cell_dir(cell_dir)
            source_key = source_key_for_trial(cell_eval_slug, source, trajectory, meta)
            artifact_dir = relative_to_root(self.paths.root, cell_dir)
            if self.source_exists(source_key):
                self.update_existing_artifact_source(
                    source_key,
                    artifact_dir,
                    timestamp,
                    trajectory,
                    meta,
                )
            else:
                self.upsert_source_row(
                    source_key,
                    source,
                    artifact_dir,
                    timestamp,
                    trajectory=trajectory,
                    meta=meta,
                    refreshable=False,
                    snapshot=True,
                    status=SOURCE_STATUS_OK,
                )
            seen_keys.append(source_key)
        self.mark_missing_artifact_sources(timestamp)
        return seen_keys

    def source_exists(self, source_key: str) -> bool:
        return any(
            row.get("source_key") == source_key
            for row in self.source_rows(active_only=False)
        )

    def update_existing_artifact_source(
        self,
        source_key: str,
        artifact_dir: str,
        timestamp: int,
        trajectory: dict[str, Any],
        meta: dict[str, Any],
    ) -> None:
        summary = trial_summary(trajectory, meta)
        row = self.source_by_key(source_key)
        cell_dir = self.resolve_artifact_dir(artifact_dir)
        state = {**row, **self.read_source_state(cell_dir)}
        state.update(
            {
                "artifact_dir": artifact_dir,
                "artifact_updated_at_ms": timestamp,
                "trial_key": summary["trial_key"],
                "trial_session_id": summary["trial_session_id"],
                "last_turn_finished_at_ms": summary["last_turn_finished_at_ms"],
                "updated_at_ms": timestamp,
            }
        )
        if state.get("last_status") == SOURCE_STATUS_MISSING:
            state["last_status"] = SOURCE_STATUS_OK
            state["last_error"] = None
        self.write_source_state(cell_dir, state)

    def mark_missing_artifact_sources(self, timestamp: int) -> None:
        for row in self.source_rows(active_only=False):
            if not row.get("artifact_dir") or not self.artifact_missing(row):
                continue
            self.update_source_status(
                row,
                SOURCE_STATUS_MISSING,
                self.missing_artifact_message(row),
                timestamp,
            )

    def update_source_status(
        self,
        source: dict[str, Any],
        status: str,
        error: str | None,
        timestamp: int,
    ) -> None:
        artifact_dir = source.get("artifact_dir")
        if not artifact_dir:
            return
        cell_dir = self.resolve_artifact_dir(str(artifact_dir))
        state = {**source, **self.read_source_state(cell_dir)}
        state["last_status"] = status
        state["last_error"] = error
        state["last_refreshed_at_ms"] = timestamp
        state["updated_at_ms"] = timestamp
        self.write_source_state(cell_dir, state)
