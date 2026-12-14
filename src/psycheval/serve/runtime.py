from __future__ import annotations

import hashlib
import time
from dataclasses import replace
from itertools import chain
from threading import Event, Lock, Thread
from typing import Any, Callable, Sequence

from psycheval.config import ToolConfig
from psycheval.evaluation_reports import EvaluationReports
from psycheval.inputs import AdapterAssignments
from psycheval.report_library import ReportLibrary
from psycheval.serve.acp import AcpGateway
from psycheval.serve.media_preview import WebPreviewTokenStore
from psycheval.serve.prompt_assets import PromptAssetLibrary
from psycheval.serve.sources import load_serve_inputs
from psycheval.serve.summary_xlsx import SummaryWorksheet
from psycheval.serve.task_catalog import TaskInventory
from psycheval.state import (
    CatalogBusyError,
    CatalogPage,
    CatalogQuery,
    DetailEnvelope,
    OperationStatus,
    ServeStateStore,
    WorkspaceCatalog,
)
from psycheval.state.catalog import ReconcileScope
from psycheval.state.workspace_sources import WorkspaceSources
from psycheval.timezones import resolve_timezone
from psycheval.workspace_reports import WorkspaceReportLibrary
from psycheval.workspace_views import (
    WorkspaceView,
    WorkspaceViewConflict,
    WorkspaceViewLibrary,
    browser_views_from_payload,
    render_editable_view_configuration,
)

MAX_APPLIED_VIEW_CONDITIONS = 100


class ServeRuntime:
    def __init__(
        self,
        store: ServeStateStore,
        config: ToolConfig,
        *,
        initialize_snapshot: bool = True,
    ) -> None:
        self.store = store
        self.config = config
        self.task_inventory = TaskInventory(store.paths.config_path, config)
        self.effective_timezone = resolve_timezone(config.timezone)
        from psycheval.jobs.service import JobsService

        self.jobs = JobsService(store.paths.root)
        self.collection_job_locators = {}
        from psycheval.judge_runs.service import JudgeService

        self.judge = JudgeService(store.paths.root)
        self._jobs_revision = None
        self._jobs_checked_at = 0
        self._jobs_thread = None
        self._closed = False
        self.catalog = WorkspaceCatalog(store, config)
        self.catalog.open_keeper()
        self.workspace_reports = WorkspaceReportLibrary(
            store.paths.root,
            self._all_catalog_rows,
        )
        self.evaluation_reports = EvaluationReports(store.paths.root)
        self.evaluation_reports.config = config
        self.evaluation_reports.sources = WorkspaceSources(
            self.evaluation_reports.store,
            config,
        )
        self.report_library = ReportLibrary(
            self.catalog,
            self.evaluation_reports,
            self.workspace_reports,
        )
        self.workspace_views = WorkspaceViewLibrary(store.paths.root)
        self.workspace_id = hashlib.sha256(
            str(store.paths.root.resolve()).encode("utf-8")
        ).hexdigest()[:20]
        self.acp = AcpGateway(config.acp_agents, store.paths.root)
        self.prompt_assets = PromptAssetLibrary(store.paths.root)
        self.web_previews = WebPreviewTokenStore()
        self._lock = Lock()
        self._ready = Event()
        self._ready.set()
        self._thread: Thread | None = None
        self._loading = False
        self._load_error: str | None = None
        if initialize_snapshot:
            self._loading = True
            self._ready.clear()
            try:
                jobs_rev = self._jobs_digest()
                self.catalog.reconcile()
                with self._lock:
                    self._jobs_revision = jobs_rev
                if self.task_inventory.status()["generation"]:
                    self.task_inventory.refresh()
                else:
                    self.task_inventory.reconcile()
            finally:
                self._loading = False
                self._ready.set()

    def start_initial_load(
        self,
        args: Any,
        adapter_assignments: AdapterAssignments,
    ) -> None:
        with self._lock:
            if self._thread is not None:
                return
            self._loading = True
            self._load_error = None
            self._ready.clear()
            self._thread = Thread(
                target=self._run_initial_load,
                args=(args, adapter_assignments),
                daemon=True,
            )
            self._thread.start()
            self.task_inventory.refresh()

    def _run_initial_load(
        self,
        args: Any,
        adapter_assignments: AdapterAssignments,
    ) -> None:
        error: str | None = None
        jobs_rev: str | None = None
        try:
            loaded_inputs = load_serve_inputs(args, adapter_assignments, self.config)
            self.store.import_loaded_sources(loaded_inputs, self.config)
            candidate_rev = self._jobs_digest()
            self.catalog.reconcile()
            jobs_rev = candidate_rev
        except Exception as exc:  # noqa: BLE001 - background startup boundary.
            error = str(exc)
            if not self.catalog.has_generation:
                try:
                    candidate_rev = self._jobs_digest()
                    self.catalog.reconcile()
                    jobs_rev = candidate_rev
                except Exception:  # noqa: BLE001 - preserve the primary startup error.
                    pass
        with self._lock:
            if jobs_rev is not None:
                self._jobs_revision = jobs_rev
            self._loading = False
            self._load_error = error
            self._ready.set()

    def wait_until_ready(self, timeout: float | None = None) -> bool:
        return self._ready.wait(timeout)

    def ensure_ready(self) -> None:
        if not self.catalog.has_generation:
            self._ready.wait()
        with self._lock:
            error = self._load_error
        if error and not self.catalog.has_generation:
            raise ValueError(error)

    def is_loading(self) -> bool:
        with self._lock:
            return self._loading or self.catalog.checking

    def load_error(self) -> str | None:
        with self._lock:
            return self._load_error

    def catalog_status(self) -> dict[str, Any]:
        with self._lock:
            loading = self._loading
            load_error = self._load_error
        status = self.catalog.scan_status()
        if loading:
            status["checking"] = True
            status["stale"] = bool(status["generation"])
            if status["phase"] == "idle":
                status.update(phase="discovering", completed=0, total=None)
        status["error"] = load_error or status["error"]
        return status

    def set_config(self, config: ToolConfig) -> None:
        effective_timezone = resolve_timezone(config.timezone)
        with self._lock:
            self.effective_timezone = effective_timezone
            self.acp.reconfigure(config.acp_agents)
            self.config = config
            self.catalog.config = config
            self.catalog.sources = WorkspaceSources(self.store, config)
            self.evaluation_reports.config = config
            self.evaluation_reports.sources = WorkspaceSources(
                self.evaluation_reports.store,
                config,
            )

        self.task_inventory.configure(config)

    def config_with_acp_status(self) -> tuple[ToolConfig, dict[str, Any]]:
        with self._lock:
            return self.config, self.acp.agents()

    def close(self) -> None:
        with self._lock:
            self._closed = True
            jobs_thread = self._jobs_thread
        if jobs_thread is not None:
            jobs_thread.join()
        self.task_inventory.close()
        self.acp.close()
        self.evaluation_reports.close()
        self.catalog.close()

    def _jobs_digest(self, items: Sequence[dict[str, Any]] | None = None) -> str:
        from psycheval.jobs.storage import digest

        entries = self.jobs.list() if items is None else items
        return digest(
            [
                (
                    item["id"],
                    item["state"],
                    item.get("trials_started"),
                    item.get("trials_completed"),
                    item.get("error"),
                    item.get("job_name"),
                )
                for item in entries
            ]
        )

    def jobs_list(self):
        items = self.jobs.list()
        revision = self._jobs_digest(items)

        def reconcile():
            try:
                self.catalog.reconcile()
            except (CatalogBusyError, ValueError, OSError):
                # Keep the previous revision so the next observation retries.
                pass
            else:
                with self._lock:
                    self._jobs_revision = revision

        with self._lock:
            if (
                not self._closed
                and time.monotonic() - self._jobs_checked_at >= 2
                and revision != self._jobs_revision
                and (self._jobs_thread is None or not self._jobs_thread.is_alive())
            ):
                self._jobs_checked_at = time.monotonic()
                self._jobs_thread = Thread(target=reconcile, daemon=True)
                self._jobs_thread.start()
        return items

    def catalog_page(
        self,
        query: CatalogQuery,
        *,
        view_names: Sequence[str] = (),
        browser_views: Sequence[WorkspaceView] = (),
        inline_views: Sequence[CatalogQuery] = (),
    ) -> CatalogPage:
        bound_refs = self.workspace_reports.bound_source_refs()
        page = self.catalog.query(
            query,
            any_queries=self.workspace_view_queries(
                view_names, browser_views, inline_views
            ),
            workspace_report_source_refs=tuple(bound_refs),
        )
        with self._lock:
            loading = self._loading
        return (
            replace(page, checking=True, stale=bool(page.generation))
            if loading
            else page
        )

    def workspace_view_queries(
        self,
        names: Sequence[str],
        browser_views: Sequence[WorkspaceView] = (),
        inline_views: Sequence[CatalogQuery] = (),
    ) -> list[CatalogQuery]:
        ordered = list(dict.fromkeys(str(name) for name in names if str(name)))
        conditions = {}
        for filters in chain(
            (self.workspace_views.get(name).filters for name in ordered),
            (view.filters for view in browser_views),
            inline_views,
        ):
            query = filters.normalized()
            conditions.setdefault(query, query)
            if len(conditions) > MAX_APPLIED_VIEW_CONDITIONS:
                raise ValueError(
                    f"combined View conditions exceed the {MAX_APPLIED_VIEW_CONDITIONS} condition limit"
                )
        return list(conditions.values())

    def validated_browser_views(self, value: Any) -> list[WorkspaceView]:
        views = (
            list(value)
            if isinstance(value, (list, tuple))
            and all(isinstance(item, WorkspaceView) for item in value)
            else browser_views_from_payload(value)
        )
        self.ensure_browser_view_names_available(views)
        return views

    def ensure_browser_view_names_available(
        self, views: Sequence[WorkspaceView]
    ) -> None:
        server_names = {view.name for view in self.workspace_views.list()}
        conflict = next(
            (view.name for view in views if view.name in server_names), None
        )
        if conflict is not None:
            raise WorkspaceViewConflict(
                f"workspace saved view already exists: {conflict}"
            )

    def browser_view_summaries(self, views: Sequence[WorkspaceView]) -> dict[str, Any]:
        payload = self.catalog.summarize_saved_views(
            [(view.name, view.filters, view.group_by) for view in views]
        )
        summaries = {item["name"]: item for item in payload["views"]}
        return {
            **payload,
            "views": [
                {**view.to_dict(), **summaries.get(view.name, {})} for view in views
            ],
        }

    def leaderboard_summary(
        self,
        query: CatalogQuery,
        *,
        view_names: Sequence[str] = (),
        browser_views: Sequence[WorkspaceView] = (),
        inline_views: Sequence[CatalogQuery] = (),
        group_by: Sequence[str],
    ) -> dict[str, Any]:
        return self.catalog.summarize_query(
            query,
            any_queries=self.workspace_view_queries(
                view_names, browser_views, inline_views
            ),
            name="Leaderboard Summary",
            group_by=group_by,
        )

    def workspace_view_catalog(self) -> list[dict[str, Any]]:
        return [view.to_dict() for view in self.workspace_views.list()]

    def workspace_view_summaries(self) -> dict[str, Any]:
        views = self.workspace_views.list()
        payload = self.catalog.summarize_saved_views(
            [(view.name, view.filters, view.group_by) for view in views]
        )
        summaries = {item["name"]: item for item in payload["views"]}
        return {
            **payload,
            "views": [
                {**view.to_dict(), **summaries.get(view.name, {})} for view in views
            ],
        }

    def leaderboard_summary_worksheet(
        self,
        query: CatalogQuery,
        *,
        view_names: Sequence[str] = (),
        browser_views: Sequence[WorkspaceView] = (),
        inline_views: Sequence[CatalogQuery] = (),
        group_by: Sequence[str],
        statistic: str,
        metrics: Sequence[str],
        comparison_groups: Sequence[str | None] | None = None,
    ) -> SummaryWorksheet:
        payload = self.leaderboard_summary(
            query,
            view_names=view_names,
            browser_views=browser_views,
            inline_views=inline_views,
            group_by=group_by,
        )
        if not int(payload["generation"]):
            raise ValueError("serve catalog has no valid generation")
        summary = payload["summary"]
        descriptions = {item["key"]: item for item in payload["metric_descriptions"]}
        selected = [descriptions[key] for key in metrics if key in descriptions]
        if not selected:
            raise ValueError("Select at least one available metric")
        groups = summary["groups"]
        if comparison_groups is not None:
            keys = set(comparison_groups)
            groups = [group for group in groups if group["key"] in keys]
        return SummaryWorksheet(
            name="Leaderboard Summary",
            metric_descriptions=selected,
            group_by=group_by,
            matched_count=int(summary["matched_count"]),
            groups=groups,
            statistic=statistic,
            metadata=(
                ("Scope", "Complete Leaderboard query"),
                ("Group", " · ".join(group_by) or "Overall"),
                ("Match count", int(summary["matched_count"])),
                ("Chart statistic", statistic),
            ),
        )

    def workspace_view_summary_worksheets(
        self,
        names: Sequence[str],
        browser_views: Sequence[WorkspaceView] = (),
    ) -> list[SummaryWorksheet]:
        views = [self.workspace_views.get(name) for name in names] + list(browser_views)
        payload = self.catalog.summarize_saved_views(
            [(view.name, view.filters, view.group_by) for view in views]
        )
        return [
            SummaryWorksheet(
                name=view.name,
                metric_descriptions=[
                    item
                    for item in payload["metric_descriptions"]
                    if item["saved_view"]
                ],
                group_by=view.group_by,
                matched_count=int(summary["matched_count"]),
                groups=summary["groups"],
                statistic="mean",
                metadata=(
                    ("Name", view.name),
                    ("Configuration", render_editable_view_configuration(view)),
                    ("Notes", view.notes),
                    ("Group", " · ".join(view.group_by) or "Overall"),
                    ("Match count", int(summary["matched_count"])),
                    ("Chart statistic", "mean"),
                ),
            )
            for view, summary in zip(views, payload["views"])
        ]

    def detail(self, source_key: str) -> DetailEnvelope:
        self.ensure_ready()
        return self.catalog.load_detail(source_key)

    def resolve_keys(self, keys: list[str]) -> list[str]:
        return self.catalog.resolve_keys(keys)

    def resolve_key_revisions(self, keys: list[str]) -> tuple[int, dict[str, str]]:
        return self.catalog.resolve_key_snapshot(keys)

    def report(
        self,
        *,
        source_keys: list[str] | None = None,
        source_state: str = "active",
    ) -> dict[str, Any]:
        del source_state
        if not source_keys or len(source_keys) != 1:
            raise ValueError("source_key is required for serve detail reports")
        return self.detail(source_keys[0]).report

    def source_envelope(self, *, refresh: bool = False) -> dict[str, Any]:
        del refresh
        page = self.catalog.query(
            CatalogQuery(state="all", include_unreadable=True, page_size=100)
        )
        return {
            "generation": page.generation,
            "checking": page.checking,
            "stale": page.stale,
            "sources": [item.to_dict() for item in page.items],
            "total": page.total,
            "loading": not self.catalog.has_generation or self.is_loading(),
            "error": self.load_error(),
        }

    def mutate(
        self,
        change_type: str,
        source_keys: list[str],
        action: Callable[[], Any],
        *,
        reconcile_scope: ReconcileScope | None = None,
        task_targets: Sequence[dict[str, Any]] | None = None,
        targeted: bool = False,
    ) -> dict[str, Any]:
        run, finished = self._task_mutation(
            change_type,
            action,
            task_targets=task_targets,
            targeted=targeted or task_targets is not None,
        )
        try:
            return self._mutate_catalog(
                change_type,
                source_keys,
                lambda: self.catalog.mutate(run, reconcile_scope=reconcile_scope),
            )
        finally:
            finished()

    def mutate_sources(
        self,
        change_type: str,
        source_keys: list[str],
        source_refs: Sequence[str],
        action: Callable[[], Any],
    ) -> dict[str, Any]:
        return self._mutate_catalog(
            change_type,
            source_keys,
            lambda: self.catalog.mutate_sources(source_refs, action),
        )

    @staticmethod
    def _mutate_catalog(
        change_type: str,
        source_keys: list[str],
        execute: Callable[[], tuple[int, Any]],
    ) -> dict[str, Any]:
        generation, result = execute()
        payload: dict[str, Any] = {
            "generation": generation,
            "change": change_type,
            "source_keys": source_keys,
        }
        if result is not None:
            payload["result"] = result
        return payload

    def mutate_with_background_reconcile(
        self,
        change_type: str,
        action: Callable[[], Any],
        *,
        reconcile_scope: ReconcileScope | None = None,
        task_targets: Sequence[dict[str, Any]] | None = None,
        targeted: bool = False,
    ) -> dict[str, Any]:
        run, finished = self._task_mutation(
            change_type,
            action,
            task_targets=task_targets,
            targeted=targeted or task_targets is not None,
        )
        try:
            result, operation = self.catalog.mutate_with_background_reconcile(
                change_type, run, reconcile_scope=reconcile_scope
            )
        finally:
            finished()
        return {
            "change": change_type,
            "result": result,
            "operation": operation.to_dict(),
        }

    def start_operation(
        self,
        operation_type: str,
        items: Sequence[Any],
        action: Callable[[Any], Any],
        *,
        reconcile_scope: ReconcileScope | None = None,
        task_targets: Sequence[dict[str, Any]] | None = None,
        targeted: bool = False,
    ) -> OperationStatus:
        run, finished = self._task_mutation(
            operation_type,
            action,
            task_targets=task_targets,
            targeted=targeted or task_targets is not None,
        )
        return self.catalog.start_operation(
            operation_type,
            items,
            run,
            on_finished=finished,
            reconcile_scope=reconcile_scope,
        )

    def _task_mutation(
        self, kind, action, *, task_targets=None, targeted: bool = False
    ):
        if "task" not in kind and "dataset" not in kind:
            return action, lambda: None

        started = False
        succeeded = False

        def run(*args, **kwargs):
            nonlocal started, succeeded
            if not started:
                self.task_inventory.begin_mutation()
                started = True
            result = action(*args, **kwargs)
            succeeded = True
            return result

        def finished():
            if started:
                if succeeded:
                    for target in task_targets or ():
                        self.task_inventory.record_target(
                            target["dataset_id"],
                            dirty=(
                                *target.get("dirty", ()),
                                *target.get("touched", ()),
                                *target.get("removed", ()),
                            ),
                            refresh_trash=bool(target.get("refresh_trash", False)),
                        )
                self.task_inventory.end_mutation(changed=succeeded and not targeted)

        return run, finished

    def operation(self, operation_id: str) -> OperationStatus:
        return self.catalog.operation(operation_id)

    def workspace_report_catalog(self) -> list[dict[str, Any]]:
        return self.workspace_reports.catalog(include_archived=False)

    def empty_envelope(
        self,
        *,
        loading: bool,
        error: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "generation": self.catalog.generation,
            "checking": loading,
            "stale": loading and self.catalog.has_generation,
            "sources": [],
            "loading": loading,
        }
        if error:
            payload["error"] = error
        return payload

    def _all_catalog_rows(self) -> list[dict[str, Any]]:
        return self.catalog.binding_rows()


__all__ = ["CatalogBusyError", "ServeRuntime"]
