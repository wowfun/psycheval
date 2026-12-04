"""Runtime-owned, single-flight Task discovery; readers use atomic generations."""

from __future__ import annotations

import json
from threading import RLock, Thread
from uuid import uuid4

from psycheval.state.task_catalog import TaskCatalog

from .harbor_workspace import HarborNotFoundError, HarborWorkspace, config_revision


class TaskInventory:
    def __init__(self, config_path, config):
        self.config_path, self.config = config_path, config
        self.cache = TaskCatalog(
            config_path.parent / ".cache" / "peval" / "task-catalog.sqlite3"
        )
        self._lock = RLock()
        self._thread = None
        self._epoch = 0
        self._comments_revision = uuid4().hex
        self._pending = False
        self._full_pending = False
        self._active_full = False
        self._pending_targets = {}
        self._closed = False
        self._error = None
        self._mutations = 0
        self._configs = self._config_keys(config)

    @staticmethod
    def _config_keys(config):
        return {
            item.id: json.dumps(item.model_dump(mode="json"), sort_keys=True)
            for item in config.harbor_datasets
        }

    @staticmethod
    def _registration_identity_from_signature(signature: str):
        try:
            parsed = json.loads(signature)
        except (TypeError, ValueError):
            return None
        if not isinstance(parsed, dict):
            return None
        return (
            parsed.get("id"),
            parsed.get("path"),
            parsed.get("format"),
            parsed.get("allow_partial"),
        )

    @staticmethod
    def _registration_identities(config):
        return [
            (item.id, item.path, item.format, item.allow_partial)
            for item in config.harbor_datasets
        ]

    @staticmethod
    def _strip_resources(value):
        return {
            **value,
            "tasks": [
                {name: item for name, item in task.items() if name != "resources"}
                for task in value.get("tasks", [])
            ],
        }

    def comments_changed(self):
        with self._lock:
            self._comments_revision = uuid4().hex

    def status(self):
        with self._lock:
            generation = self.cache.generation(self._configs)
            checking = self._thread is not None or bool(self._mutations)
            return {
                "generation": generation,
                "comments_revision": self._comments_revision,
                "checking": checking,
                "stale": bool(generation and (checking or self._error)),
                "error": self._error,
            }

    def snapshot(self, dataset_id=None):
        with self._lock:
            if dataset_id is not None and dataset_id not in self._configs:
                raise HarborNotFoundError(f"Dataset not found: {dataset_id}")
            value = self.cache.snapshot(self._configs, dataset_id=dataset_id)
            value.update(self.status())
            return value

    def conflict(self, dataset_id, task, revision):
        with self._lock:
            return self.cache.conflict(
                dataset_id, task, self._configs.get(dataset_id), revision
            )

    def configure(self, config):
        with self._lock:
            changed = config.harbor_datasets != self.config.harbor_datasets
            registrations_changed = self._registration_identities(
                config
            ) != self._registration_identities(self.config)
            previous = {item.id: item for item in self.config.harbor_datasets}
            self.config = config
            if changed:
                self._configs = self._config_keys(config)
                if registrations_changed:
                    self._full_pending = True
                    self._pending_targets.clear()
                else:
                    for item in config.harbor_datasets:
                        old = previous.get(item.id)
                        if old and old.task_rule_counts != item.task_rule_counts:
                            diff_tasks = set(old.task_rule_counts) ^ set(
                                item.task_rule_counts
                            ) | {
                                k
                                for k, v in item.task_rule_counts.items()
                                if old.task_rule_counts.get(k) != v
                            }
                            self.record_target(item.id, dirty=diff_tasks)
                self.invalidate()
                self._start_worker()

    def record_target(
        self,
        dataset_id,
        *,
        dirty=(),
        touched=(),
        removed=(),
        refresh_trash=False,
    ):
        with self._lock:
            entry = self._pending_targets.setdefault(
                str(dataset_id),
                {"dirty": set(), "refresh_trash": False},
            )
            entry["dirty"].update(
                str(name) for name in (*dirty, *touched, *removed) if str(name).strip()
            )
            if refresh_trash:
                entry["refresh_trash"] = True

    def invalidate(self):
        with self._lock:
            self._epoch += 1
            self._pending = True

    def begin_mutation(self):
        with self._lock:
            self._mutations += 1
            self.invalidate()

    def end_mutation(self, *, changed=True):
        with self._lock:
            self._mutations -= 1
            self.invalidate()
            if not self._mutations:
                if self._pending_targets and not self._full_pending:
                    self._start_worker()
                elif self._full_pending or changed:
                    self.refresh()
                else:
                    self._pending = False

    def refresh(self):
        with self._lock:
            if self._closed:
                return self.status()
            if self._thread is not None and self._active_full and not self._mutations:
                return self.status()
            self._full_pending = True
            if self._mutations or self._thread is not None:
                return self.status()
            return self._start_worker()

    def _start_worker(self):
        with self._lock:
            if self._closed or self._thread is not None or self._mutations:
                return self.status()
            self._pending = False
            self._error = None
            self._thread = Thread(target=self._run, daemon=True, name="task-inventory")
            self._thread.start()
            return self.status()

    def reconcile(self):
        with self._lock:
            if self._mutations or self._closed:
                return
            config, key, epoch = self.config, self._configs, self._epoch
            self._full_pending = False
            self._active_full = True
            self._pending_targets.clear()
        try:
            with self.cache.session():
                service = HarborWorkspace(
                    self.config_path, config, task_catalog=self.cache
                )
                previous = {
                    item["id"]: item for item in self.cache.snapshot(key)["datasets"]
                }
                datasets = []
                for dataset in config.harbor_datasets:
                    try:
                        value = service.task_inventory(dataset.id)["datasets"][0]
                    except (OSError, ValueError) as exc:
                        value = previous.get(
                            dataset.id,
                            {
                                "id": dataset.id,
                                "path": dataset.path,
                                "format": dataset.format,
                                "tasks": [],
                                "trash": [],
                                "task_count": None,
                            },
                        )
                        value = {**value, "error": str(exc)}
                    datasets.append(self._strip_resources(value))
                if not self._commit_datasets(epoch, key, datasets):
                    with self._lock:
                        if not self._closed:
                            self._full_pending = True
        finally:
            with self._lock:
                self._active_full = False

    def _reconcile_targets(self):
        with self.cache.session():
            raw_cached = self.cache.raw_datasets()
            need_full = False
            with self._lock:
                if self._mutations or self._closed:
                    return
                if self._full_pending or not self._pending_targets:
                    need_full = True
                else:
                    for item in self.config.harbor_datasets:
                        cached_entry = raw_cached.get(item.id)
                        if cached_entry is None:
                            need_full = True
                            break
                        cached_sig, prior_val = cached_entry
                        if (
                            self._registration_identity_from_signature(cached_sig)
                            != (item.id, item.path, item.format, item.allow_partial)
                            or prior_val.get("error")
                            or prior_val.get("task_count") is None
                        ):
                            need_full = True
                            break
                if not need_full:
                    config, key, epoch = self.config, self._configs, self._epoch
                    identities = self._registration_identities(config)
                    targets = {
                        dataset_id: {
                            "dirty": set(spec["dirty"]),
                            "refresh_trash": bool(spec["refresh_trash"]),
                        }
                        for dataset_id, spec in self._pending_targets.items()
                    }
                    self._pending_targets.clear()
            if need_full:
                return self.reconcile()
            service = HarborWorkspace(self.config_path, config, task_catalog=self.cache)
            datasets = []
            for dataset in config.harbor_datasets:
                _, prior = raw_cached[dataset.id]
                spec = targets.get(dataset.id)
                if spec is None:
                    datasets.append(self._strip_resources(prior))
                    continue
                try:
                    value = service.refresh_dataset_tasks_snapshot(
                        dataset.id,
                        prior,
                        dirty_tasks=spec["dirty"],
                        refresh_trash=spec["refresh_trash"],
                    )
                except (OSError, ValueError) as exc:
                    value = {**prior, "error": str(exc)}
                datasets.append(self._strip_resources(value))
            if not self._commit_datasets(epoch, key, datasets):
                with self._lock:
                    if (
                        not self._closed
                        and self._registration_identities(self.config) == identities
                        and not self._full_pending
                    ):
                        for dataset_id, spec in targets.items():
                            self.record_target(
                                dataset_id,
                                dirty=spec["dirty"],
                                refresh_trash=spec["refresh_trash"],
                            )

    def _commit_datasets(self, epoch, key, datasets) -> bool:
        with self._lock:
            if (
                not self._closed
                and not self._mutations
                and epoch == self._epoch
                and key == self._configs
            ):
                self.cache.publish(
                    key,
                    {
                        "revision": config_revision(self.config_path),
                        "datasets": datasets,
                    },
                )
                self._error = next(
                    (item["error"] for item in datasets if item.get("error")), None
                )
                return True
            return False

    def _run(self):
        while True:
            try:
                with self._lock:
                    full = self._full_pending or not self._pending_targets
                if full:
                    self.reconcile()
                else:
                    self._reconcile_targets()
            except Exception as exc:  # noqa: BLE001 - retain the last good generation.
                with self._lock:
                    self._error = str(exc)
            with self._lock:
                if (
                    (self._pending or self._full_pending or self._pending_targets)
                    and not self._closed
                    and not self._mutations
                ):
                    self._pending = False
                    continue
                self._thread = None
                return

    def close(self):
        with self._lock:
            self._closed = True
            thread = self._thread
        if thread is not None:
            thread.join()
        self.cache.close()
