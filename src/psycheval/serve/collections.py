"""Role-aware Dataset/Job tables and workspace collection mutations."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from fastapi import Depends, FastAPI, Query, Request
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from psycheval.file_access import file_change_stamp
from psycheval.harbor.atif import iso_timestamp_ms
from psycheval.jobs.storage import read_object, safe_path
from psycheval.serve.api_access import (
    ADMIN_ACCESS,
    GUEST_ACCESS,
    access,
    mutation_guard,
    require_admin,
    role_for,
)
from psycheval.serve.api_http import ProblemException, json_response, operation_response
from psycheval.serve.api_models import MAX_FILL_OWNERS, StrictRequest
from psycheval.serve.api_support import writable_runtime
from psycheval.serve.cell_writes import write_cell_groups
from psycheval.serve.visibility import project_harbor_inventory
from psycheval.state.collections import (
    CollectionConflict,
    CollectionStore,
    directory_identity,
)
from psycheval.state.comments import (
    TaskCommentStore,
    attach_task_comments,
    resolve_dataset_comment_key,
)
from psycheval.state.job_visibility import JobVisibility, rule_revision, validate_rule
from psycheval.state.jobs import managed_config
from psycheval.state.task_columns import TaskColumns

TERMINAL = {"completed", "failed", "cancelled", "interrupted"}


def _names(values):
    return list(
        dict.fromkeys(v.strip() for v in values if isinstance(v, str) and v.strip())
    )


def _records(values):
    return (
        [v for v in values if isinstance(v, dict)] if isinstance(values, list) else []
    )


def _latest(*times):
    return max((v for v in times if v is not None), default=None)


def _managed_summary(run):
    request = run.get("request") or {}
    variants = _records(request.get("variants"))
    datasets = run.get("datasets")
    if run.get("harness") == "harbor":
        # Harbor validates these qualified references against its Dataset registry.
        tasks = request.get("tasks")
        datasets = (
            [
                ref.partition("/")[0]
                for ref in tasks
                if isinstance(ref, str) and "/" in ref
            ]
            if isinstance(tasks, list)
            else []
        )
    submitted = iso_timestamp_ms(run.get("submitted_at"))
    heartbeat = run.get("heartbeat")
    heartbeat_ms = (
        int(heartbeat * 1000)
        if type(heartbeat) in (float, int) and 0 < heartbeat < 1e12
        else None
    )
    return {
        "datasets": _names(datasets) if isinstance(datasets, list) else [],
        "agents": _names(v.get("agent") for v in variants),
        "models": _names(v.get("model") for v in variants),
        "created_at_ms": submitted,
        "updated_at_ms": _latest(
            submitted,
            heartbeat_ms,
            iso_timestamp_ms(run.get("started_at")),
            iso_timestamp_ms(run.get("finished_at")),
        ),
    }


def _native_job_record(path):
    try:
        return read_object(path, {})
    except (ValueError, OSError):
        return {}


@lru_cache(maxsize=256)
def _mounted_result(path, stamp):
    result = _native_job_record(path)
    started = iso_timestamp_ms(result.get("started_at"))
    finished = iso_timestamp_ms(result.get("finished_at"))
    status = result.get("status")
    return {
        "state": "completed"
        if finished is not None
        else "unfinished"
        if result.get("started_at")
        else "unknown",
        "ended": finished is not None,
        "created_at_ms": started,
        "updated_at_ms": _latest(
            started,
            finished,
            iso_timestamp_ms(result.get("updated_at")),
            iso_timestamp_ms(status.get("updated_at"))
            if isinstance(status, dict)
            else None,
        ),
    }


@lru_cache(maxsize=256)
def _mounted_configuration(path, stamp):
    config = _native_job_record(path)
    agents = _records(config.get("agents"))
    datasets = [
        (
            d.get("name") if isinstance(d.get("name"), str) else None,
            d.get("path") if isinstance(d.get("path"), str) else None,
        )
        for d in _records(config.get("datasets"))
    ]
    return (
        datasets,
        _names(v.get("name") or v.get("import_path") for v in agents),
        _names(v.get("model_name") for v in agents),
    )


def _mounted_summary(path, dataset_paths):
    def stamp(file):
        try:
            return file_change_stamp(file)
        except OSError:
            return None

    result, config = path / "result.json", path / "config.json"
    metadata = _mounted_result(result, stamp(result))
    datasets, agents, models = _mounted_configuration(config, stamp(config))
    names = []
    for name, directory in datasets:
        if directory and Path(directory).is_absolute():
            name = dataset_paths.get(directory_identity(Path(directory))) or name
        names.append(name)
    return {**metadata, "datasets": _names(names), "agents": agents, "models": models}


def _job_summary(job, trials):
    created = job["created_at_ms"]
    if created is None and not job["run_id"]:
        created = min(
            (
                r["trial_started_at_ms"]
                for r in trials
                if r.get("trial_started_at_ms") is not None
            ),
            default=None,
        )
    return {
        "datasets": _names([*job["datasets"], *(r.get("dataset_id") for r in trials)]),
        "agents": _names([*job["agents"], *(r.get("agent_name") for r in trials)]),
        "models": _names([*job["models"], *(r.get("model") for r in trials)]),
        "created_at_ms": created,
        "updated_at_ms": _latest(
            job["updated_at_ms"],
            created,
            *(r.get("trial_updated_at_ms") for r in trials),
        ),
    }


class NoteWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    note: str
    revision: str


class CollectionRevision(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str
    revision: str


class NoteFill(StrictRequest):
    items: list[CollectionRevision] = Field(min_length=1, max_length=MAX_FILL_OWNERS)
    note: str


class RulePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rule: dict | None


class RuleWrite(RulePreview):
    revision: str


class ArchiveWrite(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    archived: StrictBool
    items: list[CollectionRevision] = Field(min_length=1, max_length=1000)


class WorkspaceCollections:
    def __init__(self, runtime):
        self.runtime = runtime
        self.workspace = runtime.store.paths.root
        self.store = CollectionStore(self.workspace)

    def datasets(self, role):
        inventory = self.runtime.task_inventory.snapshot()
        snapshots = {item["id"]: item for item in inventory["datasets"]}
        counts = self.runtime.report_library.association_counts()
        items = []
        for dataset in self.runtime.config.harbor_datasets:
            value = snapshots.get(
                dataset.id,
                {
                    "id": dataset.id,
                    "path": dataset.path,
                    "tasks": [],
                    "trash": [],
                    "task_count": None,
                },
            )
            count = value.get("task_count")
            error = value.get("error")
            if error and role != "admin":
                error = "Dataset unavailable"
            projected = project_harbor_inventory({"datasets": [value]}, role)[
                "datasets"
            ][0]
            dataset_key = resolve_dataset_comment_key(
                Path(dataset.path),
                dataset_id=dataset.id,
                dataset_format=dataset.format,
            )
            dataset_comments = TaskCommentStore(self.workspace).read_dataset(
                dataset_key
            )
            projected["tasks"] = [
                attach_task_comments(
                    task, dataset_comments.get(str(task.get("directory") or ""))
                )
                for task in projected.get("tasks", [])
                if isinstance(task, dict)
            ]
            overlay = self.store.read("dataset", Path(dataset.path))
            projected.update(
                note=overlay["note"], collection_revision=overlay["revision"]
            )
            projected.update(
                {
                    "task_count": count,
                    "error": error,
                    "report_count": counts.get(("dataset", dataset.id), 0),
                }
            )
            if role == "admin":
                projected["mount_ids"] = [
                    m.id
                    for m in self.runtime.config.harbor_mounts
                    if dataset.id in m.dataset_ids
                ]
            else:
                for field in ("collection_revision",):
                    projected.pop(field, None)
            items.append(projected)
        return {
            **{
                key: inventory[key]
                for key in ("generation", "checking", "stale", "comments_revision")
            },
            "error": inventory.get("error")
            if role == "admin"
            else ("Dataset unavailable" if inventory.get("error") else None),
            "datasets": items,
            **TaskColumns(self.workspace).snapshot(),
        }

    def _jobs(self, *, runs=None, job_name=None, summaries=True):
        result = {}
        for run in self.runtime.jobs.list() if runs is None else runs:
            name = run.get("job_name")
            path = safe_path(self.workspace, "jobs", name) if name else None
            result[directory_identity(path) if path else run["id"]] = {
                **(_managed_summary(run) if summaries else {}),
                "id": self.store.key(path) if path else "managed:" + run["id"],
                "name": name or run["id"],
                "path": str(path) if path else None,
                "run_id": run["id"],
                "report_ref": "managed:" + run["id"],
                "harness": run.get("harness", "harbor"),
                "state": run["state"],
                "mount_ids": [],
                "job_refs": [],
                "ended": path is not None and run["state"] in TERMINAL,
            }
        effective = managed_config(self.runtime.config, self.workspace)
        dataset_paths = {}
        for dataset in effective.harbor_datasets:
            key = directory_identity(Path(dataset.path))
            dataset_paths[key] = dataset.id if key not in dataset_paths else None
        for mount in effective.harbor_mounts:
            root = safe_path(Path(mount.path))
            if not root.is_dir():
                continue
            paths = (
                sorted(root.iterdir())
                if job_name is None
                else ((root / job_name,) if job_name else ())
            )
            for path in paths:
                # Do not follow linked entries, even merely to count their Trials.
                try:
                    safe_path(root, path.name)
                except ValueError:
                    continue
                if not path.is_dir():
                    continue
                key = directory_identity(path)
                if key not in result:
                    result[key] = {
                        **(_mounted_summary(path, dataset_paths) if summaries else {}),
                        "id": self.store.key(path),
                        "name": path.name,
                        "path": str(path),
                        "run_id": None,
                        "report_ref": f"harbor:{mount.id}/{path.name}",
                        "harness": "harbor",
                        "mount_ids": [],
                        "job_refs": [],
                    }
                value = result[key]
                value["mount_ids"].append(mount.id)
                value["job_refs"].append(f"harbor/{mount.id}/{path.name}/")
        jobs = list(result.values())
        if job_name is None:
            self.runtime.collection_job_locators = {
                job["id"]: (job["name"], job["run_id"]) for job in jobs
            }
        return jobs

    def _find_job(self, identity, *, summaries=True):
        locator = self.runtime.collection_job_locators.get(identity)
        managed = identity.startswith("managed:")
        if managed or locator:
            name, run_id = (None, identity[8:]) if managed else locator
            if run_id:
                try:
                    run = self.runtime.jobs.detail(run_id, results=False)
                except (ValueError, FileNotFoundError):
                    if managed:
                        return None
                    return next(
                        (
                            job
                            for job in self._jobs(summaries=summaries)
                            if job["id"] == identity
                        ),
                        None,
                    )
                name = run.get("job_name")
                runs = [run]
            else:
                runs = (
                    self.runtime.jobs.list()
                    if self.store.key(self.workspace / "jobs" / name) == identity
                    else []
                )
            jobs = self._jobs(runs=runs, job_name=name or "", summaries=summaries)
        else:
            jobs = self._jobs(summaries=summaries)
        return next(
            (
                job
                for job in jobs
                if job["id"] == identity
                or (job["run_id"] and "managed:" + job["run_id"] == identity)
            ),
            None,
        )

    def resolve(self, kind, identity):
        if kind == "dataset":
            for dataset in self.runtime.config.harbor_datasets:
                if dataset.id == identity:
                    return Path(dataset.path), None
        elif kind == "job":
            job = self._find_job(identity)
            if job and job["path"]:
                return Path(job["path"]), job
        raise ProblemException(404, "Collection not found")

    @staticmethod
    def _trial_groups(rows):
        groups = {}
        for row in rows:
            parts = row["source_ref"].split("/")
            if parts[0] == "harbor" and len(parts) >= 4:
                prefix = "/".join(parts[:3]) + "/"
            elif parts[:2] == ["runs", "jobs"] and len(parts) >= 5:
                prefix = "/".join(parts[:4]) + "/"
            else:
                continue
            groups.setdefault(prefix, []).append(row)
        return groups

    def _job_trials(self, job, groups):
        """Group mount aliases under one Trial, preferring root projections to steps."""
        found = {}
        roots = set()
        prefixes = job["job_refs"]
        if job["run_id"]:
            prefixes = [*prefixes, f"runs/jobs/{job['harness']}/{job['run_id']}/"]
        for prefix in prefixes:
            for row in groups.get(prefix, ()):
                parts = row["source_ref"].split("/")
                key = parts[3] if parts[0] == "harbor" else row["source_ref"]
                is_root = parts[0] != "harbor" or len(parts) == 4
                if is_root and key not in roots:
                    found[key] = []
                    roots.add(key)
                if is_root or key not in roots:
                    found.setdefault(key, []).append(row)
        return found.values()

    def _trials(self, job, groups):
        return [rows[0] for rows in self._job_trials(job, groups)]

    def jobs(self, role, state="active", *, runs=None):
        visibility = JobVisibility(self.workspace)
        rules = visibility.entries()
        rows = self.runtime.catalog.collection_rows()
        counts = self.runtime.report_library.association_counts(rows)
        groups = self._trial_groups(rows)
        items = []
        for job in self._jobs(runs=runs):
            overlay = (
                self.store.read("job", Path(job["path"]))
                if job["path"]
                else {
                    "archived": False,
                    "trial_count": 0,
                    "note": "",
                    "revision": None,
                }
            )
            archived = overlay["archived"]
            if (
                role != "admin"
                and archived
                or state == "active"
                and archived
                or state == "archived"
                and not archived
            ):
                continue
            trials = [] if archived else self._job_trials(job, groups)
            count = overlay["trial_count"] if archived else len(trials)
            if not archived and job["path"] and not Path(job["path"]).is_dir():
                count = None
            value = {
                **job,
                **overlay,
                **_job_summary(job, [row for aliases in trials for row in aliases]),
                "trial_count": count,
                "count_retained": archived,
                "leaderboard_filtered": bool(visibility.rule(rules, job)),
                "report_count": counts.get(("job", job["report_ref"]), 0),
                "can_archive": job["ended"],
            }
            value["collection_revision"] = value.pop("revision")
            value.pop("job_refs")
            value.pop("ended")
            if role != "admin":
                for field in (
                    "path",
                    "mount_ids",
                    "collection_revision",
                    "archived",
                    "can_archive",
                ):
                    value.pop(field, None)
            items.append(value)
        return {"items": sorted(items, key=lambda row: row["name"], reverse=True)}

    def leaderboard_rule(self, identity, role, body=None, *, save=False):
        job = self._find_job(identity, summaries=False)
        if job is None or (
            role != "admin" and job["path"] and self.store.archived(Path(job["path"]))
        ):
            raise ProblemException(404, "Collection not found")
        prefixes = list(job["job_refs"])
        if job["run_id"]:
            prefixes.append(f"runs/jobs/{job['harness']}/{job['run_id']}/")
        if body is not None and not save:
            return self.runtime.catalog.job_rule_preview(
                prefixes, validate_rule(body.rule), options=False
            )
        visibility = self.runtime.catalog.job_visibility
        saved = visibility.rule(visibility.entries(), job)
        rule = validate_rule(body.rule) if body is not None else saved
        if save:
            self.runtime.catalog.save_job_rule(job, rule, body.revision)
            saved = rule
        return {
            **self.runtime.catalog.job_rule_preview(prefixes, rule),
            "rule": saved,
            "revision": rule_revision(saved),
        }

    def detail(self, identity, role, offset):
        _path, job = self.resolve("job", identity)
        if self.store.archived(_path) and role != "admin":
            raise ProblemException(404, "Collection not found")
        trials = self._trials(
            job, self._trial_groups(self.runtime.catalog.collection_rows())
        )
        return {
            "name": job["name"],
            "state": job["state"],
            "run_id": job["run_id"],
            "results": [
                {k: v for k, v in row.items() if k != "source_ref"}
                for row in trials[offset : offset + 50]
            ],
            "result_count": len(trials),
            "result_offset": offset,
        }


def register_collection_routes(app: FastAPI):
    def call(action):
        try:
            return action()
        except CollectionConflict as exc:
            raise ProblemException(409, str(exc)) from exc
        except (ValueError, OSError) as exc:
            raise ProblemException(422, str(exc)) from exc

    @app.get("/api/collections/datasets")
    @access(GUEST_ACCESS)
    def datasets(request: Request):
        return call(
            lambda: json_response(
                WorkspaceCollections(request.app.state.runtime).datasets(
                    role_for(request)
                )
            )
        )

    @app.get("/api/collections/datasets/status")
    @access(GUEST_ACCESS)
    def dataset_status(request: Request):
        runtime = request.app.state.runtime
        value = runtime.task_inventory.status()
        value["task_columns_revision"] = TaskColumns(
            runtime.store.paths.root
        ).revision()
        if role_for(request) != "admin" and value.get("error"):
            value["error"] = "Dataset unavailable"
        return json_response(value)

    @app.post(
        "/api/collections/datasets/refresh", dependencies=[Depends(mutation_guard)]
    )
    @access(GUEST_ACCESS)
    def refresh_datasets(request: Request):
        request.app.state.runtime.task_inventory.refresh()
        return dataset_status(request)

    @app.get("/api/collections/jobs")
    @access(GUEST_ACCESS)
    def jobs(
        request: Request,
        state: str = Query("active", pattern="^(active|archived|all)$"),
    ):
        runtime = request.app.state.runtime
        return call(
            lambda: json_response(
                WorkspaceCollections(runtime).jobs(
                    role_for(request), state, runs=runtime.jobs_list()
                )
            )
        )

    @app.get("/api/collections/jobs/{identity}/leaderboard-rule")
    @access(GUEST_ACCESS)
    def rule(request: Request, identity: str):
        return call(
            lambda: json_response(
                WorkspaceCollections(request.app.state.runtime).leaderboard_rule(
                    identity, role_for(request)
                )
            )
        )

    @app.post(
        "/api/collections/jobs/{identity}/leaderboard-rule/preview",
        dependencies=[Depends(mutation_guard)],
    )
    @access(GUEST_ACCESS)
    def preview_rule(request: Request, identity: str, body: RulePreview):
        return call(
            lambda: json_response(
                WorkspaceCollections(request.app.state.runtime).leaderboard_rule(
                    identity, role_for(request), body
                )
            )
        )

    @app.put(
        "/api/collections/jobs/{identity}/leaderboard-rule",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def save_rule(request: Request, identity: str, body: RuleWrite):
        return call(
            lambda: json_response(
                WorkspaceCollections(writable_runtime(request)).leaderboard_rule(
                    identity, "admin", body, save=True
                ),
                headers={"X-Peval-Invalidations": "catalog,collections"},
            )
        )

    @app.get("/api/collections/jobs/{identity}")
    @access(GUEST_ACCESS)
    def detail(request: Request, identity: str, offset: int = Query(0, ge=0)):
        return call(
            lambda: json_response(
                WorkspaceCollections(request.app.state.runtime).detail(
                    identity, role_for(request), offset
                )
            )
        )

    @app.patch(
        "/api/collections/{kind}/notes",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def fill_notes(request: Request, kind: str, body: NoteFill):
        service = WorkspaceCollections(writable_runtime(request))
        if len({item.id for item in body.items}) != len(body.items):
            raise ProblemException(422, "Duplicate collection")

        def save(item):
            path, _job = service.resolve(kind, item.id)
            return service.store.save_note(kind, path, body.note, item.revision)[
                "revision"
            ]

        return call(
            lambda: json_response(
                write_cell_groups(body.items, save, size=lambda _: 1),
                headers={"X-Peval-Invalidations": "collections"},
            )
        )

    @app.put(
        "/api/collections/{kind}/{identity}/note",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def note(request: Request, kind: str, identity: str, body: NoteWrite):
        def save():
            service = WorkspaceCollections(request.app.state.runtime)
            path, _job = service.resolve(kind, identity)
            return json_response(
                service.store.save_note(kind, path, body.note, body.revision),
                headers={"X-Peval-Invalidations": "collections"},
            )

        return call(save)

    @app.post(
        "/api/collections/job-state-operations",
        dependencies=[Depends(require_admin), Depends(mutation_guard)],
    )
    @access(ADMIN_ACCESS)
    def archive(request: Request, body: ArchiveWrite):
        def save():
            runtime = writable_runtime(request)
            service = WorkspaceCollections(runtime)
            snapshot = None

            def action(item):
                nonlocal snapshot
                # Load once inside the operation's catalog writer lease.
                if snapshot is None:
                    snapshot = (
                        {job["id"]: job for job in service._jobs()},
                        service._trial_groups(runtime.catalog.collection_rows()),
                    )
                jobs, groups = snapshot
                job = jobs.get(item["id"])
                if job is None:
                    raise ValueError("Collection not found")
                if body.archived and not job["ended"]:
                    raise CollectionConflict(
                        "Only a Job with verified terminal state can be archived"
                    )
                if job["path"] is None:
                    raise ValueError("Job has no result directory")
                path = Path(job["path"])
                count = (
                    len(service._trials(job, groups))
                    if body.archived and path.is_dir()
                    else None
                )
                return service.store.set_archived(
                    path, body.archived, count, item["revision"]
                )

            operation = runtime.start_operation(
                "job-archive", [item.model_dump() for item in body.items], action
            )
            return operation_response(operation)

        return call(save)
