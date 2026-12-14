from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    model_validator,
)

from psycheval.config import FileDownloadPolicy, ManualRuleCount
from psycheval.judge_runs.configuration import JudgeProfiles
from psycheval.serve.path_inputs import required_path_token, source_path_lines
from psycheval.state.catalog_queries import parse_review_filters
from psycheval.timezones import validate_timezone
from psycheval.trial_importers import Identifier, Platform

MAX_FILL_OWNERS = 128
MAX_FILL_CELLS = 1024

BrowserPath = Annotated[str, AfterValidator(required_path_token)]
ScoringItemKey = Annotated[str, Field(min_length=1, max_length=1024)]


class StrictRequest(BaseModel):
    model_config = ConfigDict(
        strict=True,
        extra="forbid",
        frozen=True,
        validate_default=True,
        hide_input_in_errors=True,
    )

    def payload(self) -> dict[str, Any]:
        return self.model_dump(exclude_unset=True)


class LoginRequest(StrictRequest):
    role: Literal["admin", "annotator"] = "admin"
    password: str = Field(min_length=1)
    user_id: str | None = None


def _validated_review_filters(value):
    parse_review_filters(value)
    return value


ReviewFilters = Annotated[
    dict[str, list[str]], BeforeValidator(_validated_review_filters)
]


class CatalogQueryRequest(StrictRequest):
    metric_scope: Literal["root", "family"] = "family"
    state: str
    page: int
    page_size: int
    search: str
    sort: str
    direction: str
    categories: list[str]
    tags: list[str]
    agents: list[str]
    models: list[str]
    results: list[str]
    views: list[str]
    browser_views: list[dict[str, Any]]
    inline_views: list[dict[str, Any]] = Field(default_factory=list)
    tasks: list[str] = Field(default_factory=list)
    jobs: list[str] = Field(default_factory=list)
    providers: list[str] = Field(default_factory=list)
    datasets: list[str] = Field(default_factory=list)
    flattened: bool = False
    review_filters: ReviewFilters = Field(default_factory=dict)
    numeric: dict[str, Any] = Field(default_factory=dict)
    review_comments: list[str] = Field(default_factory=list)


class CatalogSummaryRequest(StrictRequest):
    metric_scope: Literal["root", "family"] = "family"
    state: str
    search: str
    categories: list[str]
    tags: list[str]
    agents: list[str]
    models: list[str]
    tasks: list[str]
    jobs: list[str]
    providers: list[str]
    datasets: list[str]
    results: list[str]
    flattened: bool = False
    review_filters: ReviewFilters = Field(default_factory=dict)
    numeric: dict[str, Any] = Field(default_factory=dict)
    review_comments: list[str] = Field(default_factory=list)
    views: list[str]
    browser_views: list[dict[str, Any]]
    inline_views: list[dict[str, Any]] = Field(default_factory=list)
    group_by: list[str]


class SourceKeysRequest(StrictRequest):
    source_keys: list[str] = Field(min_length=1)


class SourceStateOperationRequest(SourceKeysRequest):
    active: bool


class TrialImportRequest(StrictRequest):
    path: BrowserPath
    platform: Platform
    batch_id: Identifier | None = None
    agent_name: Identifier | None = None
    agent_version: Identifier | None = None
    model: Identifier | None = None


class SourceImportRequest(StrictRequest):
    path: str | None = None
    db: str | None = None
    session_id: str | None = None
    session_ids: list[str] | None = None
    adapter: str | None = None
    alias: str | None = None

    @model_validator(mode="after")
    def reject_ambiguous_batch_axes(self) -> SourceImportRequest:
        path_count = len(source_path_lines(self.path or ""))
        if self.session_id and self.session_ids:
            raise ValueError("provide either session_id or session_ids, not both")
        if self.path and self.db:
            raise ValueError("provide exactly one source: path or db")
        if path_count > 1 and (self.session_id or self.session_ids):
            raise ValueError(
                "multiple paths require exactly one source; session_id and session_ids "
                "cannot select across them"
            )
        return self


class SourcePatchRequest(StrictRequest):
    previous: str | list[str] | None = None
    alias: str | None = None
    category: str | None = None
    tags: list[str] | None = None
    notes: str | None = None
    active: bool | None = None

    @model_validator(mode="after")
    def require_change(self) -> SourcePatchRequest:
        if "previous" in self.model_fields_set:
            fields = self.model_fields_set - {"previous"}
            if len(fields) != 1 or not fields <= {"alias", "category", "tags"}:
                raise ValueError("Expected one source cell")
        if not self.model_fields_set:
            raise ValueError("at least one source field is required")
        return self


class ExportRequest(StrictRequest):
    review_columns: list[str] | None = None
    kind: str
    query: dict[str, Any] | None = None
    source_keys: list[str] | None = None
    summary: dict[str, Any] | None = None


class AcpAgentInput(StrictRequest):
    id: str
    title: str
    command: str
    args: list[str] = Field(default_factory=list)


class ConfigPatchRequest(StrictRequest):
    file_downloads: FileDownloadPolicy | None = None
    judge: JudgeProfiles | None = None
    locale: str | None = None
    timezone: Annotated[str, AfterValidator(validate_timezone)] | None = None
    adapter_defaults: dict[str, BrowserPath | None] | None = None
    acp_agents: list[AcpAgentInput] | None = None

    @model_validator(mode="after")
    def require_change(self) -> ConfigPatchRequest:
        if not self.model_fields_set:
            raise ValueError("at least one configuration field is required")
        if "file_downloads" in self.model_fields_set and (
            self.file_downloads is None
            or self.file_downloads.model_fields_set
            != FileDownloadPolicy.model_fields.keys()
        ):
            raise ValueError("file_downloads must specify every role")
        return self


class PromptPutRequest(StrictRequest):
    content: str


class BrowserViewsRequest(StrictRequest):
    browser_views: list[dict[str, Any]]


class ViewPutRequest(StrictRequest):
    filters: dict[str, Any]
    group_by: list[str]
    notes: str = ""
    overwrite: bool = False


class ViewPatchRequest(StrictRequest):
    previous: str | dict[str, Any] | None = None
    field: Literal["name", "configuration", "notes"]
    value: str


class ViewDeletionRequest(StrictRequest):
    names: list[str] = Field(min_length=1)


class ReportBinding(StrictRequest):
    kind: Literal["session", "dataset", "job"]
    key: str = Field(min_length=1)


class ReportBindingsRequest(StrictRequest):
    bindings: list[ReportBinding]


class ReportStateRequest(StrictRequest):
    archived: bool


class ReportImportRequest(StrictRequest):
    path: BrowserPath
    bindings: list[ReportBinding] = Field(default_factory=list)


class SessionInspectionRequest(StrictRequest):
    db: str | None = None
    path: str | None = None
    adapter: str | None = None

    @model_validator(mode="after")
    def require_one_source(self) -> SessionInspectionRequest:
        if bool(self.db) == bool(self.path):
            raise ValueError("provide exactly one source: path or db")
        return self


class PathSelectionRequest(StrictRequest):
    multiple: bool = True


class DatasetCreateRequest(StrictRequest):
    allow_partial: bool = Field(default=False, strict=True)
    source: Literal["new", "existing"]
    id: str | None = None
    path: BrowserPath
    package_name: str | None = None
    description: str = ""

    @model_validator(mode="after")
    def validate_partial_source(self):
        if self.allow_partial and self.source != "existing":
            raise ValueError("allow_partial requires an existing WorkBuddy bundle")
        return self


class DatasetPatchRequest(StrictRequest):
    allow_partial: bool | None = Field(default=None, strict=True)
    new_id: str
    path: BrowserPath
    mount_ids: list[str] = Field(default_factory=list)


class DatasetUnregisterRequest(StrictRequest):
    dataset_ids: list[str] = Field(min_length=1)


class TaskCreateRequest(StrictRequest):
    directory: str
    package_name: str
    steps: int = 0


class TaskPatchRequest(StrictRequest):
    new_directory: str


class ManifestPutRequest(StrictRequest):
    pass


class TaskOperationItem(StrictRequest):
    dataset_id: str
    task: str | None = None
    entry_id: str | None = None
    etag: str
    directory: str | None = None

    @model_validator(mode="after")
    def require_one_identity(self) -> TaskOperationItem:
        if bool(self.task) == bool(self.entry_id):
            raise ValueError("each item must identify either task or entry_id")
        return self


class TaskStateOperationRequest(StrictRequest):
    archived: bool
    items: list[TaskOperationItem] = Field(min_length=1)


class TaskDeletionRequest(StrictRequest):
    items: list[TaskOperationItem] = Field(min_length=1)


class FilePutRequest(StrictRequest):
    content: str


class FilePatchRequest(StrictRequest):
    new_path: str


class FileCreateRequest(StrictRequest):
    kind: Literal["file", "directory", "upload"]
    path: str
    content: str | None = None


class EmptyRequest(StrictRequest):
    pass


class TaskFileRevealRequest(StrictRequest):
    path: str = Field(min_length=1, max_length=4096)


class MountCreateRequest(StrictRequest):
    path: BrowserPath


class MountPatchRequest(StrictRequest):
    new_id: str
    path: BrowserPath
    dataset_ids: list[str] = Field(default_factory=list)


class DatasetEdit(DatasetPatchRequest):
    dataset_id: str


class MountEdit(MountPatchRequest):
    original_id: str = Field(min_length=1)


class RuleCountEdit(StrictRequest):
    dataset_id: str
    task: str
    count: ManualRuleCount


class RegistryEdits(StrictRequest):
    datasets: list[DatasetEdit] = Field(
        default_factory=list, max_length=MAX_FILL_OWNERS
    )
    mounts: list[MountEdit] = Field(default_factory=list, max_length=MAX_FILL_OWNERS)
    rules: list[RuleCountEdit] = Field(default_factory=list, max_length=MAX_FILL_OWNERS)

    @model_validator(mode="after")
    def one_table(self):
        if sum(map(bool, [self.datasets, self.mounts, self.rules])) != 1:
            raise ValueError("Expected changes to one registry table")
        keys = (
            [edit.dataset_id for edit in self.datasets]
            or [edit.original_id for edit in self.mounts]
            or [(edit.dataset_id, edit.task) for edit in self.rules]
        )
        if len(set(keys)) != len(keys):
            raise ValueError("Duplicate registry targets")
        return self


class MountDeletionRequest(StrictRequest):
    mount_ids: list[str] = Field(min_length=1)


class AcpReferenceRequest(StrictRequest):
    reference: dict[str, Any]
