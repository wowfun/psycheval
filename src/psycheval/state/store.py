from __future__ import annotations

from typing import Callable

from psycheval.state.artifacts import StateArtifactMixin
from psycheval.state.ingest import StateIngestMixin
from psycheval.state.mutations import StateMutationMixin
from psycheval.state.paths import (
    WorkspacePaths,
    resolve_workspace_root,
    workspace_paths,
)
from psycheval.state.queries import StateQueryMixin
from psycheval.state.schema import StateSchemaMixin


class ServeStateStore(
    StateSchemaMixin,
    StateIngestMixin,
    StateQueryMixin,
    StateMutationMixin,
    StateArtifactMixin,
):
    def __init__(
        self,
        paths: WorkspacePaths,
        *,
        initialize: bool = True,
        readonly: bool = False,
    ) -> None:
        del readonly
        self.paths = paths
        self._closers: list[Callable[[], None]] = []
        if initialize:
            self.initialize_schema()

    def register_closer(self, closer: Callable[[], None]) -> None:
        if closer not in self._closers:
            self._closers.append(closer)

    def close(self) -> None:
        closers = list(self._closers)
        self._closers.clear()
        first_error: BaseException | None = None
        for closer in closers:
            try:
                closer()
            except BaseException as exc:  # noqa: BLE001
                if first_error is None:
                    first_error = exc
        if first_error is not None:
            raise first_error


def open_workspace_state(root: str | None = None) -> ServeStateStore:
    resolved = resolve_workspace_root(root)
    return ServeStateStore(workspace_paths(resolved))


def open_workspace_state_readonly(root: str | None = None) -> ServeStateStore:
    resolved = resolve_workspace_root(root)
    return ServeStateStore(
        workspace_paths(resolved),
        initialize=False,
        readonly=True,
    )
