from __future__ import annotations

import base64
import binascii
import hashlib
import json
import os
import re
import shutil
import stat
import tempfile
from collections.abc import Iterable, Sequence
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any
from uuid import uuid4

from harbor.models.dataset.manifest import DatasetInfo, DatasetManifest, DatasetTaskRef
from harbor.models.task.config import PackageInfo, TaskConfig
from pydantic import ValidationError

from psycheval.config import (
    HARBOR_ID_RE,
    HarborDataset,
    ToolConfig,
    write_workspace_harbor_config,
)
from psycheval.file_access import open_read_descriptor, open_unlinked_read_descriptor
from psycheval.harbor.datasets import (
    HarborDatasetError,
    ResolvedHarborDataset,
    detect_harbor_dataset_format,
    locate_harbor_dataset,
    resolve_harbor_dataset,
    validate_harbor_dataset,
)
from psycheval.harbor.task_resources import task_resource_inventory, task_totals
from psycheval.harbor.task_scoring import (
    SCORING_TEXT_LIMIT,
    scoring_file_preview,
    task_scoring_inventory,
)
from psycheval.harbor.tasks import (
    load_harbor_task,
    load_harbor_task_config,
    select_publishable_task_files,
)
from psycheval.serve.task_metadata_writer import update_task_toml_metadata
from psycheval.state.media_types import (
    PREVIEW_MAX_BYTES,
    RASTER_IMAGE_TYPES,
    preview_kind_for_suffix,
)
from psycheval.state.task_catalog import TaskCatalog

TEXT_EDIT_LIMIT = 2 * 1024 * 1024
UPLOAD_LIMIT = 16 * 1024 * 1024
TRASH_DIRNAME = ".peval-trash"
TRASH_METADATA = "metadata.json"
TASK_DIR_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$")


class HarborWorkspaceError(ValueError):
    """A safe, user-facing Harbor workspace error."""


class HarborConflictError(HarborWorkspaceError):
    """The requested mutation conflicts with current workspace state."""


class HarborRevisionConflict(HarborConflictError):
    def __init__(self, current: str):
        super().__init__("Content changed; refresh before saving")
        self.current = current


class HarborNotFoundError(HarborWorkspaceError):
    """The requested Dataset, Task, or file no longer exists."""


class HarborSizeError(HarborWorkspaceError):
    """The requested content exceeds a workbench limit."""


def config_revision(config_path: Path) -> str:
    try:
        content = _read_regular_file(config_path, limit=None)
    except FileNotFoundError:
        content = b""
    return hashlib.sha256(content).hexdigest()


class HarborWorkspace:
    """Owns safe Dataset registration, Task lifecycle, and file mutations."""

    def __init__(
        self,
        config_path: Path,
        config: ToolConfig,
        *,
        task_catalog: TaskCatalog | None = None,
        task_fill: bool = False,
    ) -> None:
        # Only a single writer-guarded fill may reuse resolution across Tasks.
        self._fill_datasets: dict[str, ResolvedHarborDataset] | None = (
            {} if task_fill else None
        )
        self.config_path = config_path.expanduser()
        self.config = config
        self.task_catalog = task_catalog if task_catalog is not None else TaskCatalog()

    def inventory(self) -> dict[str, Any]:
        payload = {
            "revision": config_revision(self.config_path),
            "datasets": [
                self._dataset_summary(item) for item in self.config.harbor_datasets
            ],
        }
        return payload

    def task_inventory(self, dataset_id: str | None = None) -> dict[str, Any]:
        datasets = self.config.harbor_datasets
        if dataset_id is not None:
            datasets = (self._dataset(dataset_id),)
        return {
            "revision": config_revision(self.config_path),
            "datasets": [self._dataset_summary(item) for item in datasets],
        }

    @classmethod
    def scan_task_table(cls, dataset: HarborDataset) -> dict[str, Any]:
        """Read only table facts, with a single consistency check per Dataset."""
        _assert_safe_directory(Path(dataset.path), Path(dataset.path))
        resolved = cls._resolve_registration(dataset)
        root = resolved.task_root
        before = _tree_metadata_revision(root)
        paths = (
            [root / name for name in resolved.task_names]
            if resolved.read_only
            else cls._task_dirs(root)
        )
        tasks = []
        for path in paths:
            facts = cls._read_task_scoring(dataset, path)
            resources = cls._read_task_resources(dataset, path, resolved)
            resources.pop("resources", None)
            tasks.append({"directory": path.name, **facts, **resources})
        if before != _tree_metadata_revision(root):
            raise HarborWorkspaceError(
                "Task changed while its inventory was being inspected"
            )
        return {"id": dataset.id, "tasks": tasks}

    def create_dataset(
        self,
        *,
        dataset_id: str,
        path: str,
        package_name: str,
        description: str = "",
        expected_revision: str,
    ) -> ToolConfig:
        self._expect_config_revision(expected_revision)
        self._validate_dataset_id(dataset_id)
        if any(item.id == dataset_id for item in self.config.harbor_datasets):
            raise HarborConflictError(f"Dataset id already exists: {dataset_id}")
        root = self._config_path(path)
        self._ensure_unique_dataset_path(root)
        try:
            dataset_info = DatasetInfo(
                name=package_name,
                version="1.0.0",
                description=description,
            )
        except ValueError as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        if root.exists():
            if not root.is_dir() or root.is_symlink():
                raise HarborConflictError("Dataset path is not a regular directory")
            if any(root.iterdir()):
                raise HarborConflictError("New Dataset path must be empty")
            created_root = False
        else:
            _assert_unlinked_ancestors(root.parent)
            root.mkdir(parents=True)
            created_root = True
        try:
            manifest = DatasetManifest(dataset=dataset_info)
            _atomic_write(root / "dataset.toml", manifest.to_toml().encode("utf-8"))
            _atomic_write(root / "README.md", f"# {package_name}\n".encode("utf-8"))
            return self._save_config(
                (
                    *self.config.harbor_datasets,
                    HarborDataset(id=dataset_id, path=str(root)),
                ),
                self.config.harbor_mounts,
            )
        except Exception:
            if created_root:
                shutil.rmtree(root, ignore_errors=True)
            else:
                (root / "dataset.toml").unlink(missing_ok=True)
                (root / "README.md").unlink(missing_ok=True)
            raise

    def register_dataset(
        self,
        *,
        dataset_id: str,
        path: str,
        expected_revision: str,
        allow_partial: bool = False,
    ) -> ToolConfig:
        self._expect_config_revision(expected_revision)
        self._validate_dataset_id(dataset_id)
        if any(item.id == dataset_id for item in self.config.harbor_datasets):
            raise HarborConflictError(f"Dataset id already exists: {dataset_id}")
        root = self._existing_registration_path(path)
        self._ensure_unique_dataset_path(root)
        try:
            registered = HarborDataset(
                id=dataset_id,
                path=str(root),
                format=detect_harbor_dataset_format(root),
                allow_partial=allow_partial,
            )
            validate_harbor_dataset(
                dataset_id=registered.id,
                path=registered.path,
                format=registered.format,
                allow_partial=registered.allow_partial,
            )
        except (HarborDatasetError, ValidationError) as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        return self._save_config(
            (
                *self.config.harbor_datasets,
                registered,
            ),
            self.config.harbor_mounts,
        )

    def update_dataset(
        self,
        *,
        dataset_id: str,
        new_id: str,
        path: str,
        mount_ids: Iterable[str],
        expected_revision: str,
        allow_partial: bool | None = None,
    ) -> ToolConfig:
        self._expect_config_revision(expected_revision)
        return self.save_dataset_updates(
            [
                dict(
                    dataset_id=dataset_id,
                    new_id=new_id,
                    path=path,
                    mount_ids=mount_ids,
                    allow_partial=allow_partial,
                )
            ]
        )

    def save_dataset_updates(self, changes: Iterable[dict[str, Any]]) -> ToolConfig:
        updates = {}
        associations = {}
        ids = set()
        paths = set()
        known_mounts = {mount.id for mount in self.config.harbor_mounts}
        for edit in changes:
            dataset_id = edit["dataset_id"]
            updated, selected = self._dataset_update(known_mounts=known_mounts, **edit)
            path = os.path.normcase(updated.path)
            if updated.id in ids or path in paths:
                raise HarborConflictError("Duplicate Dataset id or path")
            ids.add(updated.id)
            paths.add(path)
            updates[dataset_id] = updated
            associations[dataset_id] = selected
        datasets = tuple(updates.get(d.id, d) for d in self.config.harbor_datasets)
        mounts = []
        for mount in self.config.harbor_mounts:
            dataset_ids = [
                updates[key].id if key in updates else key
                for key in mount.dataset_ids
                if key not in updates or mount.id in associations[key]
            ]
            existing = set(mount.dataset_ids)
            dataset_ids.extend(
                dataset.id
                for key, dataset in updates.items()
                if key not in existing and mount.id in associations[key]
            )
            mounts.append(mount.validated_update(dataset_ids=tuple(dataset_ids)))
        config = self.config.validated_update(
            harbor_datasets=datasets, harbor_mounts=tuple(mounts)
        )
        return self._save_config(config.harbor_datasets, config.harbor_mounts)

    def _dataset_update(
        self,
        *,
        dataset_id: str,
        new_id: str,
        path: str,
        mount_ids: Iterable[str],
        known_mounts: set[str],
        allow_partial: bool | None = None,
    ) -> tuple[HarborDataset, set[str]]:
        current = self._dataset(dataset_id)
        self._validate_dataset_id(new_id)
        if new_id != dataset_id and any(
            item.id == new_id for item in self.config.harbor_datasets
        ):
            raise HarborConflictError(f"Dataset id already exists: {new_id}")
        root = self._existing_registration_path(path)
        self._ensure_unique_dataset_path(root, excluding=dataset_id)
        try:
            updated_dataset = HarborDataset(
                id=new_id,
                path=str(root),
                format=detect_harbor_dataset_format(root),
                allow_partial=current.allow_partial
                if allow_partial is None
                else allow_partial,
                task_rule_counts=current.task_rule_counts
                if os.path.normcase(str(root))
                == os.path.normcase(str(self._config_path(current.path)))
                else {},
            )
            validate_harbor_dataset(
                dataset_id=updated_dataset.id,
                path=updated_dataset.path,
                format=updated_dataset.format,
                allow_partial=updated_dataset.allow_partial,
            )
        except (HarborDatasetError, ValidationError) as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        selected_mount_ids = tuple(str(value).strip() for value in mount_ids)
        if any(not value for value in selected_mount_ids):
            raise HarborWorkspaceError("mount_ids must contain only non-empty strings")
        if len(set(selected_mount_ids)) != len(selected_mount_ids):
            raise HarborWorkspaceError("mount_ids must not contain duplicates")
        unknown = [key for key in selected_mount_ids if key not in known_mounts]
        if unknown:
            raise HarborNotFoundError(f"Harbor mount not found: {', '.join(unknown)}")
        return updated_dataset, set(selected_mount_ids)

    def remove_dataset(self, *, dataset_id: str, expected_revision: str) -> ToolConfig:
        return self.remove_datasets(
            dataset_ids=(dataset_id,), expected_revision=expected_revision
        )

    def set_task_rule_count(
        self, dataset_id: str, task: str, count: int | None, *, expected_revision: str
    ) -> ToolConfig:
        self._expect_config_revision(expected_revision)
        return self.save_rule_counts({dataset_id: {task: count}})

    def save_rule_counts(self, changes: dict[str, dict[str, int | None]]) -> ToolConfig:
        updates = {}
        for dataset_id, tasks in changes.items():
            dataset = self._dataset(dataset_id)
            if dataset.format != "workbuddy.v1":
                raise HarborWorkspaceError(
                    "Manual rule counts are only supported for WorkBuddy"
                )
            root = self._task_root(dataset)
            counts = dict(dataset.task_rule_counts)
            for task, count in tasks.items():
                self._task_path(root, task)
                if count is None:
                    counts.pop(task, None)
                else:
                    counts[task] = count
            updates[dataset_id] = dataset.validated_update(task_rule_counts=counts)
        datasets = tuple(
            updates.get(item.id, item) for item in self.config.harbor_datasets
        )
        return self._save_config(datasets, self.config.harbor_mounts)

    def remove_datasets(
        self, *, dataset_ids: Iterable[str], expected_revision: str
    ) -> ToolConfig:
        self._expect_config_revision(expected_revision)
        requested = tuple(dict.fromkeys(str(value).strip() for value in dataset_ids))
        if not requested or any(not value for value in requested):
            raise HarborWorkspaceError("dataset_ids must include at least one Dataset")
        for dataset_id in requested:
            self._dataset(dataset_id)
        selected = set(requested)
        referencing = {
            dataset_id: [
                mount.id
                for mount in self.config.harbor_mounts
                if dataset_id in mount.dataset_ids
            ]
            for dataset_id in requested
        }
        referencing = {key: value for key, value in referencing.items() if value}
        if referencing:
            detail = "; ".join(
                f"{dataset_id}: {', '.join(mounts)}"
                for dataset_id, mounts in referencing.items()
            )
            raise HarborConflictError(
                f"Dataset registration is referenced by mount(s): {detail}"
            )
        return self._save_config(
            tuple(
                item for item in self.config.harbor_datasets if item.id not in selected
            ),
            self.config.harbor_mounts,
        )

    def create_task(
        self,
        *,
        dataset_id: str,
        directory: str,
        package_name: str,
        steps: int,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        self._expect_dataset_revision(root, expected_revision)
        task_name = self._task_directory(directory)
        target = root / task_name
        if target.exists():
            raise HarborConflictError(f"Task directory already exists: {task_name}")
        if steps < 0 or steps > 50:
            raise HarborWorkspaceError("steps must be between 0 and 50")
        try:
            package = PackageInfo(name=package_name, version="1.0.0")
        except ValueError as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        staging = root / f".peval-staging-{uuid4().hex}"
        try:
            self._write_task_scaffold(staging, package, steps)
            staging.replace(target)
        finally:
            if staging.exists():
                shutil.rmtree(staging, ignore_errors=True)
        return self.task_detail(dataset_id, task_name)

    def check_task_name(
        self, dataset_id: str, directory: str, *, archived: bool
    ) -> str:
        root = self._mutable_dataset_root(self._dataset(dataset_id))
        name = self._task_directory(directory)
        if not archived and (root / name).exists():
            raise HarborConflictError(f"Task directory already exists: {name}")
        return name

    def rename_task(
        self,
        *,
        dataset_id: str,
        task: str,
        new_directory: str,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        source = self._task_path(root, task)
        self._expect_revision(source, expected_revision)
        new_name = self._task_directory(new_directory)
        target = root / new_name
        if target.exists():
            raise HarborConflictError(f"Task directory already exists: {new_name}")
        from psycheval.state.comments import TaskCommentStore

        dataset_key = self._dataset_comment_key(dataset)
        store = TaskCommentStore(self.config_path.parent)
        with store.lease("Task comment move"):
            source.replace(target)
            try:
                store.move_task_comments_locked(dataset_key, source.name, new_name)
            except Exception as exc:
                if target.exists() and not source.exists():
                    target.replace(source)
                if isinstance(exc, ValueError):
                    raise HarborConflictError(str(exc)) from exc
                raise
        if self._fill_datasets is not None:
            return {"directory": new_name}
        return self.task_detail(dataset_id, new_name)

    def rename_archived_task(
        self,
        *,
        dataset_id: str,
        entry_id: str,
        new_directory: str,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        entry = self._trash_entry(root, entry_id)
        self._expect_revision(entry, expected_revision)
        metadata = self._trash_metadata(entry)
        metadata["directory"] = self._task_directory(new_directory)
        _atomic_write(
            entry / TRASH_METADATA,
            json.dumps(metadata, ensure_ascii=False, indent=2).encode("utf-8") + b"\n",
        )
        if self._fill_datasets is not None:
            return {"directory": metadata["directory"]}
        return self._trash_summary(dataset, entry)

    def trash_task(
        self,
        *,
        dataset_id: str,
        task: str,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        source = self._task_path(root, task)
        self._expect_revision(source, expected_revision)
        package_name = self._task_package_name(source)
        now = datetime.now(UTC)
        deleted_at = now.isoformat()
        entry_id = f"{now.strftime('%Y%m%dT%H%M%SZ')}-{uuid4().hex[:12]}"
        entry = root / TRASH_DIRNAME / entry_id
        entry.mkdir(parents=True)
        metadata = {
            "dataset_id": dataset_id,
            "directory": source.name,
            "package_name": package_name,
            "deleted_at": deleted_at,
        }
        try:
            _atomic_write(
                entry / TRASH_METADATA,
                json.dumps(metadata, ensure_ascii=False, indent=2).encode("utf-8")
                + b"\n",
            )
            source.replace(entry / "task")
        except Exception:
            if (entry / "task").exists() and not source.exists():
                (entry / "task").replace(source)
            shutil.rmtree(entry, ignore_errors=True)
            raise
        return self._trash_summary(dataset, entry)

    def restore_task(
        self,
        *,
        dataset_id: str,
        entry_id: str,
        directory: str | None,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        entry = self._trash_entry(root, entry_id)
        self._expect_revision(entry, expected_revision)
        metadata = self._trash_metadata(entry)
        metadata_path = entry / TRASH_METADATA
        metadata_bytes = _read_regular_file(metadata_path, limit=TEXT_EDIT_LIMIT)
        target_name = self._task_directory(directory or str(metadata["directory"]))
        target = root / target_name
        if target.exists():
            raise HarborConflictError(f"Task directory already exists: {target_name}")
        (entry / "task").replace(target)
        try:
            metadata_path.unlink()
            entry.rmdir()
        except Exception as exc:
            try:
                entry.mkdir(parents=True, exist_ok=True)
                target.replace(entry / "task")
                if not metadata_path.exists():
                    _atomic_write(metadata_path, metadata_bytes)
            except Exception as rollback_exc:
                raise HarborWorkspaceError(
                    "Task restore cleanup failed and rollback did not complete"
                ) from rollback_exc
            raise HarborWorkspaceError(
                "Task restore cleanup failed; restore was rolled back"
            ) from exc
        original_name = str(metadata["directory"])
        if original_name != target_name:
            from psycheval.state.comments import TaskCommentStore

            dataset_key = self._dataset_comment_key(dataset)
            TaskCommentStore(self.config_path.parent).move_task_comments(
                dataset_key, original_name, target_name
            )
        return self.task_detail(dataset_id, target_name)

    def purge_task(
        self,
        *,
        dataset_id: str,
        entry_id: str,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        entry = self._trash_entry(root, entry_id)
        self._expect_revision(entry, expected_revision)
        original_dir = self._trash_entry_directory(entry)
        shutil.rmtree(entry)
        if original_dir and not (root / original_dir).exists():
            if not self._other_trash_references_directory(root, original_dir):
                from psycheval.state.comments import TaskCommentStore

                dataset_key = self._dataset_comment_key(dataset)
                TaskCommentStore(self.config_path.parent).delete_task_comments(
                    dataset_key, original_dir
                )
        return {"dataset_id": dataset_id, "entry_id": entry_id}

    def delete_task(
        self,
        *,
        dataset_id: str,
        task: str,
        expected_revision: str,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        task_dir = self._task_path(root, task)
        self._expect_revision(task_dir, expected_revision)
        shutil.rmtree(task_dir)
        from psycheval.state.comments import TaskCommentStore

        dataset_key = self._dataset_comment_key(dataset)
        TaskCommentStore(self.config_path.parent).delete_task_comments(
            dataset_key, task_dir.name
        )
        return {"dataset_id": dataset_id, "task": task}

    def _dataset_comment_key(
        self,
        dataset: HarborDataset,
        *,
        source_root: Path | None = None,
        manifest: Any = None,
    ) -> str:
        from psycheval.state.comments import resolve_dataset_comment_key

        return resolve_dataset_comment_key(
            source_root if source_root is not None else Path(dataset.path),
            dataset_id=dataset.id,
            dataset_format=dataset.format,
            manifest=manifest,
        )

    def _trash_entry_directory(self, entry: Path) -> str | None:
        try:
            metadata = self._trash_metadata(entry)
        except (HarborWorkspaceError, HarborConflictError, OSError, ValueError):
            return None
        value = metadata.get("directory")
        return str(value).strip() if isinstance(value, str) and value.strip() else None

    def _other_trash_references_directory(self, root: Path, directory: str) -> bool:
        trash_root = root / TRASH_DIRNAME
        if not trash_root.is_dir():
            return False
        for candidate in trash_root.iterdir():
            if candidate.is_symlink() or not candidate.is_dir():
                continue
            if self._trash_entry_directory(candidate) == directory:
                return True
        return False

    def resolve_task_for_comments(
        self,
        dataset_id: str,
        task: str,
        *,
        include_scoring_keys: bool = False,
    ) -> tuple[str, str, set[str]]:
        dataset = self._dataset(dataset_id)
        self._validate_dataset_directory(Path(dataset.path))
        dataset_root, task_root = locate_harbor_dataset(dataset.path, dataset.format)
        task_dir = self._task_path(task_root, task)
        dataset_key = self._dataset_comment_key(dataset, source_root=dataset_root)
        valid_keys: set[str] = set()
        if include_scoring_keys:
            with self.task_catalog.session():
                scoring = self._task_scoring(dataset, task_dir)
            valid_keys = {
                str(item.get("key") or "")
                for item in scoring.get("scoring_items", [])
                if isinstance(item, dict)
            }
        return dataset_key, task_dir.name, valid_keys

    def commented_task(
        self,
        dataset_id: str,
        task: str,
        summary: dict[str, Any],
        *,
        resolved: ResolvedHarborDataset | None = None,
    ) -> dict[str, Any]:
        from psycheval.state.comments import TaskCommentStore, attach_task_comments

        dataset = self._dataset(dataset_id)
        source_root = (
            resolved.source_root
            if resolved
            else locate_harbor_dataset(dataset.path, dataset.format)[0]
        )
        dataset_key = self._dataset_comment_key(
            dataset,
            source_root=source_root,
            manifest=resolved.manifest if resolved else None,
        )
        threads = TaskCommentStore(self.config_path.parent).read_threads(
            dataset_key, task
        )
        return attach_task_comments(summary, threads)

    def task_location(self, dataset_id: str, task: str) -> dict[str, Path]:
        dataset = self._dataset(dataset_id)
        self._validate_dataset_directory(Path(dataset.path))
        dataset_root, task_root = locate_harbor_dataset(dataset.path, dataset.format)
        return {
            "task_path": self._task_path(task_root, task),
            "dataset_path": dataset_root,
        }

    def task_detail(self, dataset_id: str, task: str) -> dict[str, Any]:
        with self.task_catalog.session():
            dataset = self._dataset(dataset_id)
            resolved = self._resolved_dataset(dataset)
            root = resolved.task_root
            task_dir = self._task_path(root, task)
            summary = self._task_projection(dataset, task_dir, resolved)
        summary = self.commented_task(
            dataset_id, task_dir.name, summary, resolved=resolved
        )
        tree = self._file_tree(task_dir, editable=not resolved.read_only)
        return {
            "dataset_id": dataset_id,
            "format": resolved.format,
            "allow_partial": dataset.allow_partial,
            "read_only": resolved.read_only,
            "task": summary,
            "tree": tree,
            "default_file_path": _default_task_file_path(task_dir, tree),
        }

    def read_raw_file(
        self, dataset_id: str, task: str, relative_path: str
    ) -> tuple[Path, bytes]:
        task_dir = self.task_file_root(dataset_id, task)
        return task_dir / relative_path, read_task_asset(task_dir, relative_path)

    def task_file_root(self, dataset_id: str, task: str) -> Path:
        return self._task_path(self._task_root(self._dataset(dataset_id)), task)

    def read_file(
        self, dataset_id: str, task: str, relative_path: str
    ) -> dict[str, Any]:
        resolved = self._resolved_dataset(self._dataset(dataset_id))
        task_dir = self._task_path(resolved.task_root, task)
        path = self._safe_task_file(task_dir, relative_path, must_exist=True)
        content = _read_regular_file(path, limit=TEXT_EDIT_LIMIT, root=task_dir)
        revision = _file_revision(content)
        try:
            text = content.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise HarborWorkspaceError("Task file is not UTF-8 text") from exc
        return {
            "path": relative_path,
            "content": text,
            **self._parse_preview(resolved.format, task_dir, relative_path, text),
            "revision": revision,
            "task_revision": (
                _tree_metadata_revision(task_dir)
                if resolved.read_only
                else _directory_revision(task_dir)
            ),
        }

    def preview_file(
        self, dataset_id: str, task: str, relative_path: str, content: str
    ) -> dict[str, Any]:
        if Path(relative_path).name not in {"judge.yaml", "grader.json"}:
            return {}
        dataset = self._dataset(dataset_id)
        location = self.task_location(dataset_id, task)
        self._safe_task_file(location["task_path"], relative_path, must_exist=False)
        return self._parse_preview(
            dataset.format, location["task_path"], relative_path, content
        )

    @staticmethod
    def _parse_preview(
        format: str, task_dir: Path, relative_path: str, content: str
    ) -> dict[str, Any]:
        if Path(relative_path).name not in {"judge.yaml", "grader.json"}:
            return {}
        try:
            return {
                "preview": scoring_file_preview(relative_path, content, format=format),
                "preview_error": None,
            }
        except (ValueError, RecursionError) as exc:
            return {
                "preview": None,
                "preview_error": _safe_diagnostic(exc, task_dir, "<task>"),
            }

    def mutate_file(self, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        dataset_id = _required_string(payload, "dataset_id")
        task_name = _required_string(payload, "task")
        task_dir = self._task_path(
            self._mutable_dataset_root(self._dataset(dataset_id)), task_name
        )
        self._expect_revision(task_dir, _required_string(payload, "expected_revision"))
        relative = _required_string(payload, "path")
        if action == "save":
            content = payload.get("content")
            if not isinstance(content, str):
                raise HarborWorkspaceError("content must be a string")
            data = content.encode("utf-8")
            if len(data) > TEXT_EDIT_LIMIT:
                raise HarborSizeError("Text files are limited to 2 MiB")
            path = self._safe_task_file(task_dir, relative, must_exist=True)
            _atomic_write(path, data)
        elif action == "upload":
            encoded = payload.get("content_base64")
            if not isinstance(encoded, str):
                raise HarborWorkspaceError("content_base64 must be a string")
            try:
                data = base64.b64decode(encoded, validate=True)
            except (binascii.Error, ValueError) as exc:
                raise HarborWorkspaceError("content_base64 is invalid") from exc
            if len(data) > UPLOAD_LIMIT:
                raise HarborSizeError("Uploads are limited to 16 MiB")
            path = self._safe_task_file(task_dir, relative, must_exist=False)
            if path.exists():
                raise HarborConflictError(f"File already exists: {relative}")
            path.parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(path, data)
        elif action == "create":
            kind = str(payload.get("kind") or "file")
            path = self._safe_task_file(task_dir, relative, must_exist=False)
            if path.exists():
                raise HarborConflictError(f"Path already exists: {relative}")
            if kind == "directory":
                path.mkdir(parents=False)
            elif kind == "file":
                path.parent.mkdir(parents=True, exist_ok=True)
                _atomic_write(path, b"")
            else:
                raise HarborWorkspaceError("kind must be file or directory")
        elif action == "rename":
            destination = self._safe_task_file(
                task_dir,
                _required_string(payload, "new_path"),
                must_exist=False,
            )
            source = self._safe_task_file(task_dir, relative, must_exist=True)
            if destination.exists():
                raise HarborConflictError("Destination already exists")
            destination.parent.mkdir(parents=True, exist_ok=True)
            source.replace(destination)
        elif action == "delete":
            path = self._safe_task_file(task_dir, relative, must_exist=True)
            if path.is_dir():
                _walk_tree(path)
                shutil.rmtree(path)
            else:
                path.unlink()
        else:
            raise HarborWorkspaceError(f"Unknown file action: {action}")
        return self.task_detail(dataset_id, task_name)

    def sync_manifest(
        self, *, dataset_id: str, expected_revision: str
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        self._expect_dataset_revision(root, expected_revision)
        manifest_path = root / "dataset.toml"
        try:
            manifest = DatasetManifest.from_toml_file(manifest_path)
        except (OSError, ValueError) as exc:
            raise HarborWorkspaceError(
                f"Invalid dataset.toml: {_safe_diagnostic(exc, root, '<dataset>')}"
            ) from exc
        incoming: list[DatasetTaskRef] = []
        for summary in self._task_summaries(root):
            if summary["status"] == "valid":
                incoming.append(_task_ref(root / str(summary["directory"])))
        by_name = {item.name: item for item in manifest.tasks}
        order = [item.name for item in manifest.tasks]
        trashed_names = {
            str(item.get("package_name"))
            for item in self._trash_metadata_items(root)
            if item.get("package_name")
        }
        order = [name for name in order if name not in trashed_names]
        for name in trashed_names:
            by_name.pop(name, None)
        for item in incoming:
            if item.name not in by_name:
                order.append(item.name)
            by_name[item.name] = item
        manifest.tasks = [by_name[name] for name in order]
        self._expect_dataset_revision(root, expected_revision)
        _atomic_write(manifest_path, manifest.to_toml().encode("utf-8"))
        return self._dataset_summary(dataset)

    def _dataset_summary(self, dataset: HarborDataset) -> dict[str, Any]:
        # A generation's aggregates must describe the same Tasks as its rows.
        resolved = self._resolved_dataset(dataset)
        return self.task_catalog.project(
            ("dataset", dataset.model_dump(mode="json"), dict(resolved.manifest)),
            signature=lambda: _tree_metadata_revision(resolved.task_root),
            load=lambda: self._scan_dataset(dataset),
        )

    def _scan_dataset(self, dataset: HarborDataset) -> dict[str, Any]:
        resolved = self._resolved_dataset(dataset)
        root = resolved.task_root
        if resolved.read_only:
            tasks = self._registered_task_summaries(resolved)
            revision = _registered_dataset_revision(resolved, tasks)
            trash: list[dict[str, Any]] = []
        else:
            tasks = [
                self._task_projection(dataset, path, resolved)
                for path in self._task_dirs(root)
            ]
            self._mark_duplicate_tasks(tasks)
            trash_root = root / TRASH_DIRNAME
            trash = []
            if trash_root.exists():
                _assert_safe_directory(root, trash_root)
                trash = [
                    self._trash_summary(dataset, entry)
                    for entry in _child_dirs(trash_root)
                ]
            revision = _mutable_dataset_revision(
                root, tasks, trash, cache=self.task_catalog
            )
        if resolved.read_only:
            tasks = [
                self._task_projection(
                    dataset, root / task["directory"], resolved, registered=task
                )
                for task in tasks
            ]
        return {
            "id": dataset.id,
            "path": dataset.path,
            "format": resolved.format,
            "allow_partial": dataset.allow_partial,
            "read_only": resolved.read_only,
            "manifest": dict(resolved.manifest),
            "revision": revision,
            "root_files": {
                name: _regular_path(root / name)
                for name in ("dataset.toml", "README.md", "metric.py")
            },
            "tasks": tasks,
            **task_totals(tasks),
            "trash": trash,
        }

    def refresh_dataset_tasks_snapshot(
        self,
        dataset_id: str,
        previous: dict[str, Any],
        *,
        dirty_tasks: Iterable[str] = (),
        touched_tasks: Iterable[str] = (),
        removed_tasks: Iterable[str] = (),
        refresh_trash: bool = False,
    ) -> dict[str, Any]:
        """Update specific Tasks in a cached Dataset snapshot without scanning new siblings."""
        with self.task_catalog.session():
            dataset = self._dataset(dataset_id)
            resolved = self._resolved_dataset(dataset)
            root = resolved.task_root
            dirty = {
                self._task_directory(str(name))
                for name in (*dirty_tasks, *touched_tasks, *removed_tasks)
                if str(name).strip()
            }
            prior_list = [
                dict(task)
                for task in previous.get("tasks", [])
                if isinstance(task, dict) and task.get("directory")
            ]
            if resolved.read_only:
                tasks = []
                for item in prior_list:
                    name = str(item["directory"])
                    if name in dirty:
                        task_dir = self._task_path(root, name)
                        item = {**item, **self._task_scoring(dataset, task_dir)}
                    tasks.append(item)
                revision = _registered_dataset_revision(resolved, tasks)
                trash: list[dict[str, Any]] = []
            else:
                for item in prior_list:
                    if any(
                        str(diag).startswith("Duplicate Task package identity:")
                        for diag in item.get("diagnostics") or ()
                    ):
                        dirty.add(self._task_directory(str(item["directory"])))
                by_dir = {
                    str(item["directory"]): item
                    for item in prior_list
                    if str(item["directory"]) not in dirty
                }
                for name in sorted(dirty):
                    task_dir = root / name
                    if task_dir.is_symlink() or task_dir.is_junction():
                        raise HarborWorkspaceError(
                            f"Task content is a symbolic link: {name}"
                        )
                    if not task_dir.exists():
                        by_dir.pop(name, None)
                        continue
                    _assert_safe_directory(root, task_dir)
                    by_dir[name] = self._task_projection(dataset, task_dir, resolved)
                tasks = [
                    by_dir[name]
                    for name in sorted(by_dir, key=lambda value: value.casefold())
                ]
                self._mark_duplicate_tasks(tasks)
                if refresh_trash:
                    trash_root = root / TRASH_DIRNAME
                    trash = []
                    if trash_root.exists():
                        _assert_safe_directory(root, trash_root)
                        trash = [
                            self._trash_summary(dataset, entry)
                            for entry in _child_dirs(trash_root)
                        ]
                else:
                    trash = list(previous.get("trash", []))
                revision = _mutable_dataset_revision(
                    root, tasks, trash, cache=self.task_catalog
                )
            return {
                "id": dataset.id,
                "path": dataset.path,
                "format": resolved.format,
                "allow_partial": dataset.allow_partial,
                "read_only": resolved.read_only,
                "manifest": dict(resolved.manifest),
                "revision": revision,
                "root_files": {
                    name: _regular_path(root / name)
                    for name in ("dataset.toml", "README.md", "metric.py")
                },
                "tasks": tasks,
                **task_totals(tasks),
                "trash": trash,
            }

    def _task_projection(self, dataset, task_dir, resolved, *, registered=None):
        def load():
            summary = (
                dict(registered)
                if registered is not None
                else self._task_summary(task_dir, metadata_revision=resolved.read_only)
            )
            summary.update(self._task_scoring(dataset, task_dir))
            summary.update(self._read_task_resources(dataset, task_dir, resolved))
            return summary

        return self.task_catalog.project(
            (
                "task",
                str(task_dir),
                dataset.format,
                dataset.task_rule_counts.get(task_dir.name),
                dict(resolved.manifest),
                registered,
            ),
            signature=lambda: _tree_metadata_revision(task_dir),
            load=load,
        )

    @staticmethod
    def _read_task_resources(dataset, task_dir, resolved):
        tree = []
        for path in _walk_tree(task_dir):
            value = path.stat(follow_symlinks=False)
            tree.append(
                {
                    "path": path.relative_to(task_dir).as_posix(),
                    "kind": "file" if stat.S_ISREG(value.st_mode) else "directory",
                    "size": value.st_size,
                }
            )

        def read(path, limit):
            _assert_safe_child(task_dir, path, allow_missing=False)
            return _read_regular_file(path, limit=limit)

        return task_resource_inventory(
            task_dir,
            read_bytes=read,
            tree=tree,
            format=dataset.format,
            layout=resolved.manifest.get("layout"),
        )

    @staticmethod
    def _read_task_scoring(dataset: HarborDataset, task_dir: Path) -> dict[str, Any]:
        def read(path: Path) -> bytes:
            _assert_safe_child(task_dir, path, allow_missing=True)
            return _read_regular_file(path, limit=SCORING_TEXT_LIMIT)

        return task_scoring_inventory(
            task_dir,
            read_bytes=read,
            format=dataset.format,
            manual_rule_count=dataset.task_rule_counts.get(task_dir.name),
        )

    def _task_scoring(self, dataset: HarborDataset, task_dir: Path) -> dict[str, Any]:
        return self.task_catalog.project(
            (
                "scoring",
                str(task_dir),
                dataset.format,
                dataset.task_rule_counts.get(task_dir.name),
            ),
            signature=lambda: _tree_metadata_revision(task_dir),
            load=lambda: self._read_task_scoring(dataset, task_dir),
        )

    def task_scoring(self, dataset_id: str, task: str) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        return self._task_scoring(
            dataset, self._task_path(self._task_root(dataset), task)
        )

    def resolve_task_file_path(
        self, dataset_id: str, task: str, relative_path: str
    ) -> Path:
        dataset = self._dataset(dataset_id)
        root = self._task_root(dataset)
        task_dir = self._task_path(root, task)
        path = self._safe_task_file(task_dir, relative_path, must_exist=True)
        value = path.stat(follow_symlinks=False)
        if not stat.S_ISREG(value.st_mode):
            raise HarborWorkspaceError("Task path must be a regular file")
        return path.resolve(strict=True)

    def task_revision(self, dataset_id: str, task: str) -> str:
        dataset = self._dataset(dataset_id)
        root = self._mutable_dataset_root(dataset)
        task_dir = self._task_path(root, task)
        return _directory_revision(task_dir, cache=self.task_catalog)

    def set_task_metadata(
        self,
        dataset_id: str,
        task: str,
        key: str,
        value: Any,
        *,
        expected_revision: str,
        overwrite: bool = True,
        item_keys: list[str] | None = None,
        item_values: dict[str, Any] | None = None,
        allow_overwrite_complex: bool = True,
    ) -> dict[str, Any]:
        dataset = self._dataset(dataset_id)
        resolved = self._resolved_dataset(dataset)
        root = self._mutable_dataset_root(dataset)
        task_dir = self._task_path(root, task)
        self._expect_revision(task_dir, expected_revision)
        config_path = self._safe_task_file(task_dir, "task.toml", must_exist=True)
        content = _read_regular_file(config_path, limit=TEXT_EDIT_LIMIT)
        if item_keys is not None:
            if item_values is not None:
                raise HarborWorkspaceError("Expected one set of scoring item values")
            item_values = dict.fromkeys(item_keys, value)
            value = None
        if item_values is not None:
            scoring = self._task_scoring(dataset, task_dir)
            valid_keys = {item["key"] for item in scoring["scoring_items"]}
            if all(v is None for v in item_values.values()):
                valid_keys.update(
                    item["key"] for item in scoring.get("orphaned_item_metadata", ())
                )
            if not item_values or not set(item_values) <= valid_keys:
                raise HarborWorkspaceError("Scoring item not found in Task")
        try:
            updated, changed = update_task_toml_metadata(
                content,
                key,
                value,
                overwrite=overwrite,
                item_values=item_values,
                max_bytes=TEXT_EDIT_LIMIT,
                allow_overwrite_complex=allow_overwrite_complex,
            )
        except ValueError as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        if changed:
            _atomic_write(config_path, updated)
        if self._fill_datasets is not None:
            return {"revision": _directory_revision(task_dir, cache=self.task_catalog)}
        summary = self._task_projection(dataset, task_dir, resolved)
        return {name: item for name, item in summary.items() if name != "resources"}

    def _registered_task_summaries(
        self, resolved: ResolvedHarborDataset
    ) -> list[dict[str, Any]]:
        result = []
        for task_name in resolved.task_names:
            task_dir = resolved.task_root / task_name
            package_name = self._task_package_name(task_dir)
            result.append(
                {
                    "directory": task_name,
                    "status": "registered",
                    "revision": _registered_task_revision(
                        task_dir, package_name=package_name
                    ),
                    "diagnostics": [],
                    "package_name": package_name,
                }
            )
        return result

    def _task_summary(
        self, task_dir: Path, *, metadata_revision: bool = False
    ) -> dict[str, Any]:
        try:
            revision = (
                _tree_metadata_revision(task_dir)
                if metadata_revision
                else _directory_revision(task_dir, cache=self.task_catalog)
            )
        except HarborWorkspaceError as exc:
            return {
                "directory": task_dir.name,
                "status": "conflict",
                "revision": hashlib.sha256(str(exc).encode()).hexdigest(),
                "diagnostics": [str(exc)],
                "package_name": None,
            }
        valid, diagnostic = _validate_task(task_dir)
        package_name = self._task_package_name(task_dir)
        return {
            "directory": task_dir.name,
            "status": "valid" if valid else "draft",
            "revision": revision,
            "diagnostics": [] if valid else [diagnostic or "Invalid Harbor Task"],
            "package_name": package_name,
        }

    def _task_summaries(self, root: Path) -> list[dict[str, Any]]:
        summaries = [self._task_summary(path) for path in self._task_dirs(root)]
        self._mark_duplicate_tasks(summaries)
        return summaries

    @staticmethod
    def _mark_duplicate_tasks(summaries):
        package_counts: dict[str, int] = {}
        for summary in summaries:
            package_name = summary.get("package_name")
            if summary["status"] == "valid" and package_name:
                package_counts[str(package_name)] = (
                    package_counts.get(str(package_name), 0) + 1
                )
        for summary in summaries:
            package_name = summary.get("package_name")
            if package_name and package_counts.get(str(package_name), 0) > 1:
                summary["status"] = "conflict"
                summary["diagnostics"] = [
                    f"Duplicate Task package identity: {package_name}"
                ]
        return summaries

    def _trash_summary(self, dataset: HarborDataset, entry: Path) -> dict[str, Any]:
        _assert_safe_directory(self._mutable_dataset_root(dataset), entry)
        metadata = self._trash_metadata(entry)
        return {
            "entry_id": entry.name,
            "status": "trash",
            "revision": _directory_revision(entry),
            **metadata,
        }

    def _trash_metadata(self, entry: Path) -> dict[str, Any]:
        try:
            value = json.loads(
                _read_regular_file(entry / TRASH_METADATA, limit=TEXT_EDIT_LIMIT)
            )
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            raise HarborWorkspaceError(
                f"Invalid trash metadata for {entry.name}"
            ) from exc
        if not isinstance(value, dict):
            raise HarborWorkspaceError(f"Invalid trash metadata for {entry.name}")
        return value

    def _trash_metadata_items(self, root: Path) -> Iterable[dict[str, Any]]:
        trash_root = root / TRASH_DIRNAME
        if not trash_root.exists():
            return ()
        return tuple(self._trash_metadata(entry) for entry in _child_dirs(trash_root))

    def _file_tree(
        self, task_dir: Path, *, editable: bool = True
    ) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for item in task_file_entries(task_dir):
            if item["kind"] == "file":
                path = task_dir / item["path"]
                is_utf8 = (
                    path.suffix.lower() not in RASTER_IMAGE_TYPES
                    and item["size"] <= TEXT_EDIT_LIMIT
                    and _is_utf8(path)
                )
                preview_kind = preview_kind_for_suffix(
                    path.suffix, size=item["size"], is_text=is_utf8
                )
                item["downloadable"] = item["size"] <= PREVIEW_MAX_BYTES
                item["preview_kind"] = preview_kind
                item["previewable"] = preview_kind is not None
                item["editable"] = editable and is_utf8
            result.append(item)
        result.sort(
            key=lambda entry: tuple(
                part.casefold() for part in entry["path"].split("/")
            )
        )
        return result

    def _save_config(
        self,
        datasets: tuple[HarborDataset, ...],
        mounts: tuple[Any, ...],
    ) -> ToolConfig:
        try:
            saved_datasets, saved_mounts = write_workspace_harbor_config(
                self.config_path,
                datasets,
                mounts,
            )
        except ValueError as exc:
            raise HarborWorkspaceError(str(exc)) from exc
        return self.config.validated_update(
            harbor_datasets=saved_datasets,
            harbor_mounts=saved_mounts,
        )

    def _dataset(self, dataset_id: str) -> HarborDataset:
        for dataset in self.config.harbor_datasets:
            if dataset.id == dataset_id:
                return dataset
        raise HarborNotFoundError(f"Dataset not found: {dataset_id}")

    def _task_root(self, dataset: HarborDataset) -> Path:
        return self._resolved_dataset(dataset).task_root

    def _mutable_dataset_root(self, dataset: HarborDataset) -> Path:
        resolved = self._resolved_dataset(dataset)
        if resolved.read_only:
            raise HarborWorkspaceError(
                f"Dataset {dataset.id} is read-only ({resolved.format})"
            )
        return resolved.task_root

    def _resolved_dataset(self, dataset: HarborDataset) -> ResolvedHarborDataset:
        root = Path(dataset.path)
        self._validate_dataset_directory(root)
        if self._fill_datasets is not None and dataset.id in self._fill_datasets:
            return self._fill_datasets[dataset.id]
        resolved = self._resolve_registration(dataset)
        if self._fill_datasets is not None:
            self._fill_datasets[dataset.id] = resolved
        return resolved

    @staticmethod
    def _resolve_registration(dataset: HarborDataset) -> ResolvedHarborDataset:
        try:
            return resolve_harbor_dataset(
                dataset_id=dataset.id,
                path=dataset.path,
                format=dataset.format,
                allow_partial=dataset.allow_partial,
            )
        except HarborDatasetError as exc:
            raise HarborWorkspaceError(str(exc)) from exc

    def _validate_dataset_directory(self, root: Path) -> None:
        _assert_safe_directory(root, root)

    @staticmethod
    def _task_dirs(root: Path) -> list[Path]:
        result: list[Path] = []
        with os.scandir(root) as entries:
            for entry in sorted(entries, key=lambda value: value.name.casefold()):
                if entry.name.startswith("."):
                    continue
                if entry.is_symlink():
                    continue
                if entry.is_dir(follow_symlinks=False):
                    result.append(Path(entry.path))
        return result

    def _task_path(self, root: Path, task: str) -> Path:
        name = self._task_directory(task)
        path = root / name
        _assert_safe_directory(root, path)
        return path

    def _trash_entry(self, root: Path, entry_id: str) -> Path:
        name = self._task_directory(entry_id)
        path = root / TRASH_DIRNAME / name
        _assert_safe_directory(root, path)
        if not (path / "task").is_dir():
            raise HarborNotFoundError(f"Trash entry not found: {entry_id}")
        return path

    def _safe_task_file(
        self, task_dir: Path, relative_path: str, *, must_exist: bool
    ) -> Path:
        relative = _safe_relative_path(relative_path)
        if relative.as_posix() != relative_path or "__pycache__" in relative.parts:
            raise HarborWorkspaceError("Task path is not a usable file path")
        path = task_dir.joinpath(*relative.parts)
        _assert_safe_child(task_dir, path, allow_missing=not must_exist)
        if must_exist and not path.exists():
            raise HarborNotFoundError(f"Task path not found: {relative_path}")
        return path

    def _expect_config_revision(self, expected: str) -> None:
        actual = config_revision(self.config_path)
        if not expected or expected != actual:
            raise HarborConflictError(
                "Workspace configuration changed; refresh before saving"
            )

    def _expect_revision(self, path: Path, expected: str) -> None:
        actual = _directory_revision(path)
        if not expected or expected != actual:
            raise HarborRevisionConflict(actual)

    def _expect_dataset_revision(self, root: Path, expected: str) -> None:
        if not expected:
            raise HarborConflictError("Content changed; refresh before saving")
        with self.task_catalog.session():
            tasks = [
                {
                    "directory": path.name,
                    "revision": _directory_revision(path, cache=self.task_catalog),
                }
                for path in self._task_dirs(root)
            ]
            trash_root = root / TRASH_DIRNAME
            trash = []
            if trash_root.exists():
                _assert_safe_directory(root, trash_root)
                trash = [
                    {
                        "entry_id": entry.name,
                        "revision": _directory_revision(entry, cache=self.task_catalog),
                    }
                    for entry in _child_dirs(trash_root)
                ]
            actual = _mutable_dataset_revision(
                root, tasks, trash, cache=self.task_catalog
            )
        if expected != actual:
            raise HarborConflictError("Content changed; refresh before saving")

    def _ensure_unique_dataset_path(
        self, path: Path, *, excluding: str | None = None
    ) -> None:
        identity = os.path.normcase(os.path.normpath(path))
        for dataset in self.config.harbor_datasets:
            if (
                dataset.id != excluding
                and os.path.normcase(os.path.normpath(dataset.path)) == identity
            ):
                raise HarborConflictError(f"Dataset path already registered: {path}")

    def _config_path(self, value: str) -> Path:
        text = str(value).strip()
        if not text:
            raise HarborWorkspaceError("Dataset path must not be empty")
        if any(ord(character) < 32 or ord(character) == 127 for character in text):
            raise HarborWorkspaceError("Dataset path contains control characters")
        path = Path(text).expanduser()
        if not path.is_absolute():
            path = self.config_path.parent / path
        return Path(os.path.abspath(path))

    def _existing_registration_path(self, value: str) -> Path:
        path = self._config_path(value)
        try:
            return path.resolve(strict=True)
        except OSError as exc:
            raise HarborNotFoundError(f"Dataset path not found: {path}") from exc

    def _validate_dataset_id(self, value: str) -> None:
        if HARBOR_ID_RE.fullmatch(value) is None:
            raise HarborWorkspaceError(
                "Dataset id must be a lowercase path-safe identifier"
            )

    def _task_directory(self, value: str) -> str:
        name = str(value).strip()
        if TASK_DIR_RE.fullmatch(name) is None or name.startswith("."):
            raise HarborWorkspaceError("Task directory name is not path-safe")
        return name

    def _task_package_name(self, task_dir: Path) -> str | None:
        try:
            loaded_task = load_harbor_task_config(
                task_dir,
                read_bytes=lambda path: _read_regular_file(path, limit=None),
            )
            return loaded_task.config.task.name if loaded_task.config.task else None
        except Exception:  # noqa: BLE001 - summary may describe invalid drafts.
            return None

    def _write_task_scaffold(
        self, task_dir: Path, package: PackageInfo, steps: int
    ) -> None:
        import harbor.cli.init

        template = Path(harbor.cli.init.__file__).parent / "template-task"
        required_files = (template / ".gitignore", template / "instruction.md")
        required_directories = (
            template / "environment",
            template / "pytest-tests",
            template / "solution",
        )
        if not all(path.is_file() for path in required_files) or not all(
            path.is_dir() for path in required_directories
        ):
            raise _missing_harbor_templates_error()
        try:
            task_dir.mkdir()
            shutil.copyfile(template / ".gitignore", task_dir / ".gitignore")
            shutil.copytree(template / "environment", task_dir / "environment")
            config_data: dict[str, Any] = {
                "task": package,
                "agent": {"timeout_sec": 600.0},
            }
            if steps:
                config_data["steps"] = [
                    {"name": f"step-{index + 1}"} for index in range(steps)
                ]
            config = TaskConfig.model_validate(config_data)
            _atomic_write(
                task_dir / "task.toml", config.model_dump_toml().encode("utf-8")
            )
            _atomic_write(task_dir / "README.md", f"# {package.name}\n".encode("utf-8"))
            if steps:
                for index in range(steps):
                    step = task_dir / "steps" / f"step-{index + 1}"
                    step.mkdir(parents=True)
                    shutil.copyfile(
                        template / "instruction.md", step / "instruction.md"
                    )
                    shutil.copytree(template / "pytest-tests", step / "tests")
                    shutil.copytree(template / "solution", step / "solution")
            else:
                shutil.copyfile(
                    template / "instruction.md", task_dir / "instruction.md"
                )
                shutil.copytree(template / "pytest-tests", task_dir / "tests")
                shutil.copytree(template / "solution", task_dir / "solution")
        except FileNotFoundError as exc:
            missing = Path(exc.filename) if isinstance(exc.filename, str) else None
            if missing is not None and missing.is_relative_to(template):
                raise _missing_harbor_templates_error() from exc
            raise


def _validate_task(task_dir: Path) -> tuple[bool, str | None]:
    try:
        _walk_tree(task_dir)
        load_harbor_task(
            task_dir,
            read_bytes=lambda path: _read_regular_file(path, limit=None),
        )
        return True, None
    except Exception as exc:  # noqa: BLE001 - Harbor owns validation types.
        return False, _safe_diagnostic(exc, task_dir, "<task>")


def _missing_harbor_templates_error() -> HarborWorkspaceError:
    return HarborWorkspaceError(
        "Harbor Task templates are unavailable; reinstall peval with Harbor "
        "installed Harbor package data"
    )


def _task_ref(task_dir: Path) -> DatasetTaskRef:
    task_dir = Path(os.path.abspath(task_dir))
    loaded_task = load_harbor_task(
        task_dir,
        read_bytes=lambda path: _read_regular_file(path, limit=None),
    )
    if loaded_task.config.task is None:
        raise HarborWorkspaceError("Task package metadata is missing")
    files = select_publishable_task_files(
        task_dir,
        files=(
            path
            for path in _walk_tree(task_dir)
            if stat.S_ISREG(path.stat(follow_symlinks=False).st_mode)
        ),
        read_bytes=lambda path: _read_regular_file(path, limit=None),
    )
    digest = hashlib.sha256()
    for path in files:
        relative = path.relative_to(task_dir).as_posix()
        digest.update(f"{relative}\0{_regular_file_hash(path)}\n".encode())
    return DatasetTaskRef(
        name=loaded_task.config.task.name,
        digest=f"sha256:{digest.hexdigest()}",
    )


def _required_string(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    if not isinstance(value, str) or not value.strip():
        raise HarborWorkspaceError(f"{key} must be a non-empty string")
    return value.strip()


def _safe_diagnostic(exc: Exception, root: Path, label: str) -> str:
    return str(exc).replace(str(root), label)


def _safe_relative_path(text: str) -> PurePosixPath:
    if (
        not text
        or (os.name == "nt" and ":" in text)
        or "\\" in text
        or any(ord(character) < 32 or ord(character) == 127 for character in text)
    ):
        raise HarborWorkspaceError("Task path is not a safe relative path")
    path = PurePosixPath(text)
    if path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise HarborWorkspaceError("Task path is not a safe relative path")
    if any(part.startswith(".peval-") for part in path.parts):
        raise HarborWorkspaceError("Task path uses a reserved control directory")
    return path


def _linked_stat(value: os.stat_result) -> bool:
    return stat.S_ISLNK(value.st_mode) or bool(
        getattr(value, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _assert_unlinked_ancestors(path: Path) -> None:
    current = path
    while True:
        try:
            if _linked_stat(current.lstat()):
                raise HarborWorkspaceError("Path traverses a symbolic link")
        except FileNotFoundError:
            pass
        if current.parent == current:
            break
        current = current.parent


def _assert_safe_directory(root: Path, path: Path) -> None:
    _assert_safe_child(root, path, allow_missing=False)
    try:
        value = path.stat(follow_symlinks=False)
    except FileNotFoundError as exc:
        raise HarborNotFoundError("Directory not found") from exc
    if not stat.S_ISDIR(value.st_mode):
        raise HarborWorkspaceError("Path must be a regular directory")


def _assert_safe_child(root: Path, path: Path, *, allow_missing: bool) -> None:
    lexical_root = Path(os.path.abspath(root))
    lexical_path = Path(os.path.abspath(path))
    _assert_unlinked_ancestors(lexical_root)
    try:
        relative = lexical_path.relative_to(lexical_root)
    except ValueError as exc:
        raise HarborWorkspaceError("Task path escapes its Dataset") from exc
    current = lexical_root
    for part in relative.parts:
        current /= part
        try:
            value = current.lstat()
        except FileNotFoundError as exc:
            if allow_missing:
                return
            raise HarborNotFoundError("Task path not found") from exc
        if _linked_stat(value):
            raise HarborWorkspaceError("Task path traverses a symbolic link")
        mode = value.st_mode
        if current != lexical_path and not stat.S_ISDIR(mode):
            raise HarborWorkspaceError("Task path traverses a non-directory")
        if current == lexical_path and not (stat.S_ISDIR(mode) or stat.S_ISREG(mode)):
            raise HarborWorkspaceError("Task path must be a regular file or directory")


def _walk_tree(root: Path) -> list[Path]:
    _assert_safe_directory(root, root)
    result: list[Path] = []
    with os.scandir(root) as entries:
        for entry in sorted(entries, key=lambda item: item.name.casefold()):
            path = Path(entry.path)
            if entry.is_symlink() or path.is_junction():
                raise HarborWorkspaceError(
                    f"Task content is a symbolic link: {entry.name}"
                )
            if entry.is_dir(follow_symlinks=False):
                result.append(path)
                result.extend(_walk_tree(path))
            elif entry.is_file(follow_symlinks=False):
                result.append(path)
            else:
                raise HarborWorkspaceError(
                    f"Task content is not a regular file: {entry.name}"
                )
    return result


def _child_dirs(root: Path) -> list[Path]:
    result: list[Path] = []
    with os.scandir(root) as entries:
        for entry in sorted(entries, key=lambda item: item.name.casefold()):
            if entry.is_symlink() or not entry.is_dir(follow_symlinks=False):
                raise HarborWorkspaceError("Trash contains an unsafe entry")
            result.append(Path(entry.path))
    return result


def _registered_task_revision(task_dir: Path, *, package_name: str | None) -> str:
    digest = hashlib.sha256()
    digest.update(task_dir.name.encode("utf-8", errors="surrogateescape"))
    digest.update(b"\0")
    digest.update((package_name or "").encode("utf-8"))
    config_path = task_dir / "task.toml"
    try:
        value = config_path.stat(follow_symlinks=False)
    except OSError as exc:
        digest.update(f"\0unavailable\0{type(exc).__name__}".encode())
        return digest.hexdigest()
    digest.update(
        (
            f"\0{value.st_dev}\0{value.st_ino}\0{value.st_mode}\0{value.st_size}"
            f"\0{value.st_mtime_ns}\0{value.st_ctime_ns}"
        ).encode()
    )
    return digest.hexdigest()


def _registered_dataset_revision(
    resolved: ResolvedHarborDataset, tasks: list[dict[str, Any]]
) -> str:
    payload = {
        "format": resolved.format,
        "manifest": dict(resolved.manifest),
        "tasks": [
            {
                "directory": item["directory"],
                "package_name": item["package_name"],
                "revision": item["revision"],
            }
            for item in tasks
        ],
    }
    return hashlib.sha256(
        json.dumps(
            payload,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        ).encode("utf-8")
    ).hexdigest()


def _mutable_dataset_revision(
    root: Path,
    tasks: Sequence[dict[str, Any]],
    trash: Sequence[dict[str, Any]],
    *,
    cache: TaskCatalog | None = None,
) -> str:
    _assert_safe_directory(root, root)
    digest = hashlib.sha256(b"mutable-dataset-v1\0")
    with os.scandir(root) as entries:
        for entry in sorted(entries, key=lambda item: item.name.casefold()):
            path = Path(entry.path)
            if entry.is_symlink() or path.is_junction():
                raise HarborWorkspaceError(
                    f"Task content is a symbolic link: {entry.name}"
                )
            if entry.is_dir(follow_symlinks=False):
                continue
            if not entry.is_file(follow_symlinks=False):
                raise HarborWorkspaceError(
                    f"Task path must be a regular file or directory: {entry.name}"
                )
            st = entry.stat(follow_symlinks=False)
            digest.update(f"rf\0{entry.name}\0{st.st_size}\0".encode())
            if cache is None:
                file_hash = _regular_file_hash(path)
            else:

                def signature(target: Path = path):
                    _assert_safe_child(root, target, allow_missing=False)
                    val = target.stat(follow_symlinks=False)
                    return (
                        val.st_dev,
                        val.st_ino,
                        val.st_mode,
                        val.st_size,
                        val.st_mtime_ns,
                        val.st_ctime_ns,
                    )

                file_hash = cache.project(
                    ("digest", str(path)),
                    signature=signature,
                    load=lambda target=path: _regular_file_hash(target),
                )
            digest.update(file_hash.encode("ascii"))
            digest.update(b"\0")

    for item in sorted(tasks, key=lambda row: str(row.get("directory") or "")):
        digest.update(
            f"t\0{item.get('directory') or ''}\0{item.get('revision') or ''}\0".encode()
        )
    for item in sorted(trash, key=lambda row: str(row.get("entry_id") or "")):
        digest.update(
            f"x\0{item.get('entry_id') or ''}\0{item.get('revision') or ''}\0".encode()
        )
    return digest.hexdigest()


def _directory_revision(root: Path, *, cache: TaskCatalog | None = None) -> str:
    digest = hashlib.sha256()
    for path in _walk_tree(root):
        relative = path.relative_to(root).as_posix()
        value = path.stat(follow_symlinks=False)
        if stat.S_ISDIR(value.st_mode):
            digest.update(f"d\0{relative}\0".encode())
            continue
        digest.update(f"f\0{relative}\0{value.st_size}\0".encode())
        if cache is None:
            file_hash = _regular_file_hash(path)
        else:

            def signature():
                _assert_safe_child(root, path, allow_missing=False)
                value = path.stat(follow_symlinks=False)
                return (
                    value.st_dev,
                    value.st_ino,
                    value.st_mode,
                    value.st_size,
                    value.st_mtime_ns,
                    value.st_ctime_ns,
                )

            file_hash = cache.project(
                ("digest", str(path)),
                signature=signature,
                load=lambda: _regular_file_hash(path),
            )
        digest.update(file_hash.encode("ascii"))
        digest.update(b"\0")
    return digest.hexdigest()


def _tree_metadata_revision(root: Path) -> str:
    digest = hashlib.sha256()
    for path in _walk_tree(root):
        relative = path.relative_to(root).as_posix()
        value = path.stat(follow_symlinks=False)
        kind = "d" if stat.S_ISDIR(value.st_mode) else "f"
        digest.update(
            (
                f"{kind}\0{relative}\0{value.st_dev}\0{value.st_ino}"
                f"\0{value.st_mode}\0{value.st_size}\0{value.st_mtime_ns}"
                f"\0{value.st_ctime_ns}\0"
            ).encode()
        )
    return digest.hexdigest()


def task_file_entries(task_dir: Path) -> Iterable[dict[str, Any]]:
    pending = [task_dir]
    while pending:
        directory = pending.pop()
        _assert_safe_directory(task_dir, directory)
        with os.scandir(directory) as children:
            for child in children:
                if child.name == "__pycache__" or child.name.startswith(".peval-"):
                    continue
                path = Path(child.path)
                value = child.stat(follow_symlinks=False)
                is_dir = stat.S_ISDIR(value.st_mode)
                if _linked_stat(value) or not (is_dir or stat.S_ISREG(value.st_mode)):
                    raise HarborWorkspaceError(
                        "Task content must be a regular file or directory"
                    )
                if is_dir:
                    pending.append(path)
                yield {
                    "path": path.relative_to(task_dir).as_posix(),
                    "kind": "directory" if is_dir else "file",
                    "size": None if is_dir else value.st_size,
                }


def read_task_asset(
    task_dir: Path, relative_path: str, expected_size: int | None = None
) -> bytes:
    relative = _safe_relative_path(relative_path)
    if relative.as_posix() != relative_path or "__pycache__" in relative.parts:
        raise HarborNotFoundError("Task file not found")
    path = task_dir / relative
    _assert_safe_child(task_dir, path, allow_missing=False)
    content = _read_regular_file(path, limit=PREVIEW_MAX_BYTES, root=task_dir)
    if expected_size is not None and expected_size != len(content):
        raise HarborConflictError("Task file changed while preparing the archive")
    return content


def _read_regular_file(
    path: Path, *, limit: int | None, root: Path | None = None
) -> bytes:
    try:
        descriptor = (
            open_unlinked_read_descriptor(path)
            if root is not None
            else open_read_descriptor(path)
        )
    except FileNotFoundError:
        raise
    except OSError as exc:
        raise HarborWorkspaceError("Path cannot be opened as a regular file") from exc
    try:
        value = os.fstat(descriptor)
        if not stat.S_ISREG(value.st_mode):
            raise HarborWorkspaceError("Path is not a regular file")
        if root is not None:
            _assert_safe_child(root, path, allow_missing=False)
            if not os.path.samestat(value, path.stat(follow_symlinks=False)):
                raise HarborConflictError("Task file changed while opening")
        if limit is not None and value.st_size > limit:
            raise HarborSizeError(
                f"File exceeds the {limit // (1024 * 1024)} MiB limit"
            )
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            content = handle.read(value.st_size + 1 if limit is not None else -1)
        if (
            limit is not None
            and len(content) != value.st_size
            and os.fstat(descriptor).st_size > limit
        ):
            raise HarborSizeError(
                f"File exceeds the {limit // (1024 * 1024)} MiB limit"
            )
        if limit is not None and len(content) != value.st_size:
            raise HarborConflictError("Task file changed while reading")
        return content
    finally:
        os.close(descriptor)


def _regular_file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    for chunk in _regular_file_chunks(path):
        digest.update(chunk)
    return digest.hexdigest()


def _regular_file_chunks(path: Path) -> Iterable[bytes]:
    flags = (
        os.O_RDONLY
        | getattr(os, "O_BINARY", 0)
        | getattr(os, "O_NOFOLLOW", 0)
        | getattr(os, "O_NONBLOCK", 0)
    )
    try:
        descriptor = os.open(path, flags)
    except OSError as exc:
        raise HarborWorkspaceError("Path cannot be opened as a regular file") from exc
    try:
        value = os.fstat(descriptor)
        if not stat.S_ISREG(value.st_mode):
            raise HarborWorkspaceError("Path is not a regular file")
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                yield chunk
    finally:
        os.close(descriptor)


def _regular_path(path: Path) -> bool:
    try:
        return stat.S_ISREG(path.stat(follow_symlinks=False).st_mode)
    except OSError:
        return False


def _is_utf8(path: Path) -> bool:
    try:
        _read_regular_file(path, limit=TEXT_EDIT_LIMIT).decode("utf-8")
        return True
    except (OSError, UnicodeDecodeError, HarborWorkspaceError):
        return False


def _default_task_file_path(task_dir: Path, tree: list[dict[str, Any]]) -> str | None:
    relative = "instruction.md"
    try:
        config_text = _read_regular_file(
            task_dir / "task.toml", limit=TEXT_EDIT_LIMIT
        ).decode("utf-8")
        config = TaskConfig.model_validate_toml(config_text)
        if config.steps:
            relative = f"steps/{config.steps[0].name}/instruction.md"
    except (OSError, UnicodeDecodeError, HarborWorkspaceError, ValueError):
        pass
    candidate = next(
        (
            item
            for item in tree
            if item.get("path") == relative and item.get("kind") == "file"
        ),
        None,
    )
    if (
        candidate is None
        or not isinstance(candidate.get("size"), int)
        or candidate["size"] > TEXT_EDIT_LIMIT
        or not _is_utf8(task_dir / relative)
    ):
        return None
    return relative


def _file_revision(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _atomic_write(path: Path, content: bytes) -> None:
    _assert_unlinked_ancestors(path.parent)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.is_symlink():
        raise HarborWorkspaceError("Destination is a symbolic link")
    if path.exists() and not stat.S_ISREG(path.stat(follow_symlinks=False).st_mode):
        raise HarborWorkspaceError("Destination must be a regular file")
    mode = path.stat(follow_symlinks=False).st_mode & 0o777 if path.exists() else None
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.name}.", dir=path.parent
    )
    temporary = Path(temporary_name)
    try:
        try:
            handle = os.fdopen(descriptor, "wb")
        except BaseException:
            os.close(descriptor)
            raise
        with handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        if mode is not None:
            temporary.chmod(mode)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
