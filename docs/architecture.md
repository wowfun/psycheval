# Architecture

Psycheval is one Python project and package. `peval` is the installed CLI name,
not a second package or module.

```text
psycheval
├── cli                 -> installed as `peval`
├── adapters, conversion -> session plugin registration and application dispatch
├── report, workspace   -> derived views and user overlays
├── serve, state        -> local evaluation workspace and ACP client runtime
├── jobs                -> evaluation configuration, harness plugins and workers
├── assets              -> authored Web modules, templates, and styles
└── harbor              -> Harbor 0.24 adapters, harness, host, verifier
```

## Module boundaries

`psycheval.jobs` owns requests, configuration, harness plugins and worker
supervision; native harnesses own execution and scoring. Its Harbor adapter
consumes the relocatable Harbor integration. See the [Jobs contract](reference/jobs.md).
`state.jobs` owns managed-run discovery and catalog identity projection. Jobs
services return native results; the serve boundary adds workspace Trial links.
`state.collections` owns workspace Dataset/Job notes and Job archival overlays;
source discovery consumes that archival state before reading Trial directories.
`state.comments` owns workspace-owned plain-text comment threads for Dataset Tasks, their
scoring items and retained-source scoring results, including per-verdict threads and Trial review cell values, file leases,
concurrency checks, and author ownership rules; `serve.comments` owns their HTTP
routes and catalog/task invalidation boundaries.
`state.task_columns` owns the separately scoped Dataset and Trial column definitions. Workspace sources resolve retained scoring items for catalog reads and review
writes across Harbor and imported Trials.
`redaction` owns credential filtering shared by Jobs and retained-file reads.
`file_access` supplies non-following file descriptors and per-file coordination
leases; each consumer owns its
containment policy and read limits.

The package-level implementation reads retained sessions and Harbor Trial
evidence, converts strict ATIF, and builds reports and workspaces behind the
`psycheval.cli` interface. One internal Harbor Trial loader owns read-only
recognition and projection for both direct CLI paths and workspace mounts;
`psycheval.harbor.tasks` owns validated Task configuration, text
decoding, and publishable file selection for both workspace state and the
Dataset workbench. `harbor.task_metadata` owns read-only custom `[metadata]`
key/value rules and canonical column IDs; `harbor.task_scoring` owns
non-executing scoring inventory and configuration previews, including WorkBuddy
Office metadata. The serve boundary owns bounded reads, revision-checked
`task.toml` metadata writes, and workspace-configured manual rule counts; the
Dataset table, summary, and exports consume their shared projection.
Workspace state owns discovery, overlays, and derived catalog records. Its shared
custom column definitions appear in the Dataset inventory alongside Task metadata. One EvaluationReports module resolves normalized Harbor and
local source references, reads their canonical evaluation reports, and
atomically upserts reviewed Markdown under a cross-process lock. It is the only
Psycheval module allowed to create or replace canonical source `analysis.md`.
It also owns canonical deletion, serialized with publication under the same source
lock. It validates the source and document, but does not infer evaluation criteria
from a live Task or any other Copilot context.
`psycheval.harbor` is the adapter module for Harbor's Agent, Environment,
trajectory, verifier, and external-Dataset seams. It owns host execution,
harness integration, evidence scoring, non-executing Dataset resolution, and
the public WorkBuddy configuration and metrics functions. Its subtree is a relocatable source-copy
unit: it imports no other Psycheval module and uses relative internal imports.
Its Host ACP adapter owns evaluation-side negotiation, isolated Session lifetime
and strict raw-event conversion. It does not use the serve WebSocket gateway;
the two ACP boundaries retain their own trust and execution contracts.
The WorkBuddy Agent adapts the desktop-bundled CLI's native authentication and
evidence formats through that ACP interface; it also owns explicit desktop
profile inspection without model calls.
Its trajectory-validation boundary owns UTF-8 file decoding and delegates
schema and image-reference validation to Harbor.
Dataset services accept explicit identifiers, paths, and formats. WorkBuddy
services accept an in-memory Harbor JobConfig or an explicit retained Job path.
Preparation returns a private validated model without allocating files; metrics
return the upstream result without persisting another summary. Harbor owns Task
selection, execution, Job identities, and retained artifacts. The application
owns configuration export and Dataset-to-mount selection.
The package version has one source in the lightweight Harbor initializer,
shared by the root package and build metadata.

Within Harbor, `windows` owns native Windows path, ACL and process mechanics and
PowerShell command rendering.
Environment and Agent adapters consume those mechanics without changing the
reported host OS or choosing the Agent's tool shell. WorkBuddy owns dataset
contract recognition, WorkBuddyHostEnvironment workspace preparation, and
execution-format adapters; its verifier reuses the external runtime's registry,
hooks, and scoring engine. Host owns reusable filesystem and process mechanics,
including Task input preparation before the initial workspace baseline.
`harbor.host_files` owns cancellable native file copying, workspace archive
validation, and Git baseline creation; Environment adapters own their lifetime
and invoke these operations. The
ordinary verifier compiles a fixed scoring plan, executes built-in and script
checks, and aggregates their results independently of execution.
Its optional YAML Judge reads declared text and image evidence and merges
complete rubric assessments with the rule score; it does not depend on the
WorkBuddy runtime.
See the [Harbor verifier contract](reference/harbor-verifier.md).
The verifier's settings module owns native Judge connection parsing and
normalization, shared with WorkBuddy's native-configuration fallback; each
consumer owns its completeness and execution validation.
The verifier also owns preparation of immutable rubric inputs and execution of
those prepared inputs. `psycheval.judge_runs` owns workspace Judge profiles,
retained-prompt lookup and independent diagnostic runs; CLI and serve use this
stateless service. Diagnostic runs execute within the caller's request and never
write files, publish canonical scores or execute Task scripts. The browser owns
session-only drafts and latest results. Normal verification owns diagnostic
retention through the verifier's callback. See [Judge inspection and runs](reference/judge-runs.md).
`harbor.documents` owns optional document inspection and format-specific facts;
`harbor.evidence` owns immutable source snapshots and verifier evidence publication.
Task graders own requirements and score decisions. Their interfaces and output
ownership are defined in [Document inspection and evidence](reference/document-evidence.md).
External Dataset sources remain read-only, including during plugin loading.
For native Host execution, the Host adapter records the host OS in Harbor's
in-memory Task environment configuration; Harbor uses it when injecting Skills.
The source Task and its scoring contract remain unchanged.

`psycheval.harbor.atif` owns strict, non-mutating ATIF recognition and validation.
It remains a standard-library-only file that can also be copied separately.
`psycheval.harbor.agents` owns execution adapters built on the installed upstream
`harbor.agents` interfaces. Its `sessions` module owns native
session discovery, parsing, conversion, normalization, and metadata projection.
Import-only Claude, Psychevo, and Deepagents adapters do not imply execution support.
See [Harbor Agent adapters](reference/harbor-agents.md).
`psycheval.trial_importers` owns installed Trial importer discovery and the
public batch protocol. Only explicit CLI imports and administrator imports in
the browser invoke these trusted plugins. Workspace state owns validation,
identity resolution, publication and offline reading of
[imported Trial snapshots](reference/state-and-data.md#imported-trial-snapshots).
`psycheval.adapters` owns third-party registration and protocol admission;
`psycheval.conversion` translates application configuration and dispatches inputs.
Converters accept explicit ConversionOptions, paths, and selected session roots,
never application ToolConfig or ambient workspace configuration. Claude's default
session root remains application-owned. Imported ATIF is validated without repair;
only native conversion normalizes evidence. One selected root remains one source,
with child navigation owned by the trajectory detail view.
Application dispatch attaches source session identity before its single native
finalization. Standalone execution export helpers finalize at their own public
boundary; native adapter facts do not require a second normalization pass.

`harbor.redaction` owns pure trajectory content filtering shared with reports;
`redaction` retains credential filtering and retained-file protection for Jobs,
Judge and file access. `harbor.timing` owns the shared time-source metadata and
fallback rules; report and browser presentation consume that single resource.
`harbor.measurements` owns bounded native measurement evidence and pure
value/provenance construction; Agent collectors normalize native events for it.
`harbor.ask_user` owns deterministic `task.toml` `[ask_user]` policy validation,
option/scenario resolution, CLI dispatch for non-Python Agent bridges, and
retained `agent/ask_user_events.jsonl` evidence.
`harbor.family` owns retained session membership, activations, bounded family
traversal and scoped evidence selection. Its authority is versioned root ATIF
`extra.family`; report sidecars and catalog rows remain derived projections.
Core application modules may consume these public pure services, the session
models/readers and conversion interfaces. The Harbor copy unit imports no other
Psycheval module, including in type annotations or resource loading.

The CLI and Harbor adapter share formats and one `peval.toml`, but not parser
ownership: the CLI reads workspace, adapter, Dataset, and mount fields; Harbor
owns the explicit parser for `[harbor.host]`. Applications pass explicitly
parsed settings to WorkBuddy configuration adaptation, which requires absolute
host roots. Host environments accept explicit workspace parameters
and never discover user configuration. Trusted child harnesses explicitly request
the generated `peval.json` protocol; ordinary Agent commands receive no evaluation
control configuration. The opt-in Host script verifier supplies that protocol
only while Harbor executes verification. See the [Host contract](reference/harbor.md).

The serve subtree owns one internal FastAPI application for the bundled browser
UI and the bundled `view dataset` CLI. The CLI uses the session and Dataset
collection resources (including refresh status) remotely. It requires a
complete published generation, Dataset identities and Task counts, Task and
scoring-item records and column definitions. Additional response fields are
ignored. Locally it uses the same safe scoring and resource readers with a
before/after tree check, without building mutation revisions or a persistent
catalog. `serve.task_rows` owns the shared comment join and export projections.
`run_serve_command` owns listener selection, the single-process runtime, and
shutdown through Uvicorn; the application borrows that runtime and does not own
its lifecycle. The `/api` interface is not a public integration API and does not
publish interactive API documentation or a generated client contract.
Request execution uses the serve event loop; its Windows socket cleanup wrapper
applies only to accepted server connections, leaving outbound model connections
under asyncio ownership.
Report HTTP routes own report lookup, management, and reader responses in
`serve.reports`, borrowing the shared request readiness and workspace write
guards. Report storage and publication remain with their domain owners.

Workspace source resolution owns direct access to a selected retained Trial's
effective result directory independently of live Tasks. Verification file access
owns bounded file enumeration, preview, and download within that directory. The
`serve.verification` module owns its read-only HTTP routes; `state.verification_files`
owns filesystem access and content limits. `serve.file_reveal` owns local-only,
administrator-triggered native file manager reveal for paths already validated by
`state.verification_files` or `serve.harbor_workspace`. The
browser shares file-tree, scoring-file preview, scoring-item comment, and
selection primitives between Datasets Task editing/browsing, Home Trial Task
inspection, and read-only verification; format renderers interpret selected
retained documents without changing the canonical score projection.
Verifier artifact previews and downloads use that Verification file boundary;
`serve.media_preview` owns shared inline media CSP headers, zero-CORS raw image
and SVG responses, and bounded directory-scoped capability tokens for sandboxed
HTML previews.

The browser UI is one persistent document. The server renders every page shell
allowed for the current role and the requested route selects the initial page;
the browser application owns later navigation, page activation, and history.
Page adapters load on first activation and keep their DOM and draft state until
the document is unloaded. Persistent page roots bind document/window listeners
once; restoring controls binds only the newly created controls.
They consume explicit invalidation domains instead of
using navigation as a data-refresh mechanism. Agent launch changes use the
`assistant-config` domain; prompt-library changes use the independent
`prompt-assets` domain, so editing a prompt never replaces a live ACP
connection. Direct page URLs remain complete
entry points with the same server-side access checks.
The navigation layer owns shareable location encoding and browser history;
page adapters own capture/restoration of query and detail state. Anonymous View
predicates belong to the existing serve query, summary and export boundary and
do not enter Saved View storage. See the
[location contract](reference/state-and-data.md#shareable-workspace-locations).
The initial browser kernel includes the pure location codec, numeric query
conditions, and rules for closing transient disclosures on navigation. Toolbar
menu positioning and input handlers load with the menus. Shared table and summary primitives accept
explicit presentation state and callbacks without importing Home runtime or
location policy. Home owns catalog sorting, facets, metric provenance, and link
validation; Datasets owns Task aggregation and its summary state. Both consume
shared summary controls, bar geometry, and image rendering. The kernel never imports
page implementations or storage repositories.
Shared column layout and controls accept table-owned state, presence, and sort
descriptions; storage is scoped by workspace and table. Home retains metric-ID
admission and server presence independently of Dataset columns.

`state.task_catalog` owns the disposable persistent Task inventory, atomic
publication, and incremental projection reuse. Serve supplies safe filesystem
readers and owns background scheduling and mutation invalidation. Harbor owns
non-executing scoring and input-resource interpretation. Cached observations do
not authorize file access or replace current mutation revision checks.
Inventory storage separates Dataset rows and indexed Task conflict observations;
Task detail never loads the complete inventory. Catalog operation completion
hooks let Serve request derived Task refreshes after releasing the writer lease.
Page activation receives the navigation layer's cancellation signal.
Home and Datasets each retain one comparison reader across page navigation.
The shared main-detail control owns its tabs and focus restoration. The page
adapter disposes its reader when the page is destroyed.
Home's detail coordinator owns the active Trial/report identity, excludes the
other reader, validates identity before changing reader state, and commits each
synchronous detail transition once. Readers supply
cancel and close callbacks rather than importing each other. Report deletion
responses declare their invalidation domains; the browser does not infer them
from opaque report references.

`WorkspaceApp` owns the active page and maps the `catalog`, `reports`,
`dataset-registry`, `tasks`, and `assistant-config` invalidation domains to page
adapters. Page adapters do not import one another; shared browser primitives do
not depend on the Home runtime. Shared action feedback owns scoped messages and
the shell's transient notification host, using the Workspace runtime only to
return to an action's page. Shared action forms reuse the modal lifecycle.
Pages supply resource identities; the operation watcher reads the explicitly
supplied operation resource and invokes the page's refresh callback. Feedback
does not infer results from unrelated HTTP traffic. Serve owns human path-token
parsing at its input boundary; domain filesystem validation remains with its
existing owners. Tree and step-block controls share one clipboard
primitive for writes and copy feedback. One shared sidebar primitive owns lifecycle,
focus, mutual exclusion, and responsive width interaction for report previews
across Home and Reports, the Home Saved View rail, and Trial detail; the global
ACP drawer remains independent and stays mounted and open across in-document
Workspace page navigation. While that fixed drawer is open, the shell locks the
document scroller and makes the bounded Workspace pane its main-content scroll
owner, so pointer scrolling follows the pane under the pointer. `pretty-aui`
retains ownership of transcript scrolling inside the drawer, and closing the
drawer restores document scrolling. When a regular right sidebar is active, the
drawer follows that sidebar's effective content width; otherwise it uses the
same default desktop width scale rather than defining a second one. In the wide
in-page sidebar layout, its flush-right outer box also includes the Workspace
edge gutter so its visible left boundary aligns with a regular sidebar without
shrinking the main-content column by that gutter a second time. The shell also
keeps that outer edge gutter distinct from the shared inner gap between the
main-content column and the active side region. It measures the Workspace
scrollbar after transferring scroll ownership and
compensates the drawer outer box for non-overlay scrollbars; overlay scrollbars
remain zero-width and need no platform-specific constant.
HTML remains `no-store`, browser modules use strong ETags, and ECharts is loaded
only from the versioned immutable workspace asset rather than from a browser-side
third-party fallback.

ReportLibrary owns unified report queries, reads, and management dispatch through
canonical and package adapters. WorkspaceReportLibrary owns imported packages and
report management overlays, including manual associations and archival state;
EvaluationReports remains the only canonical report writer and deleter. Report target resolution
combines the Dataset registry, source catalog, and managed Jobs identities. The catalog
owns the rebuildable canonical metadata projection and its read transactions.
`state.catalog_projection` derives row summaries from canonical trajectories
without storage access. `state.catalog_summaries` streams indexed metrics from
catalog read transactions and computes grouped statistics for Leaderboard and
Saved Views. Generation-aware summary caching remains with the catalog.
`state.catalog_operations` owns background batch admission, progress and
shutdown. The catalog coordinates each batch commit with other writers.
Storage, identity, query, and
mutation semantics belong to the [report data contract](reference/state-and-data.md#evaluation-reports).
Single-report metadata resolves only that report's source rows; complete target
enumeration remains owned by library queries and association pickers.

The serve-owned ACP seam launches only administrator-configured local child
processes and carries bounded JSON-RPC frames through an authenticated,
same-origin WebSocket. An authenticated bridge remains bound to the exact
administrator session that opened it; logout revokes every bridge and process
owned by that session. On POSIX, shutdown owns the complete new-session process
group and escalates surviving descendants after the grace period even when the
group leader has already exited. The vendored `@pretty-aui/acp` controller and
its session store own negotiation, sessions, interactions, drafts and the
per-session prompt queue. Serve
does not maintain a second protocol projection. Psycheval supplies a
workspace- and Agent-scoped browser preference adapter so new conversations can
reuse the currently selected model across reconnects and page loads, and asks
`pretty-aui` to apply the fixed `plan` mode before publishing every genuinely
new conversation. Existing conversations retain their Agent-owned mode and
model; the session panel renders the advertised mode beside the composer and
`ui/model-picker.js` presents the store's model and effort options, and `modules/acp-client.js` tracks the
selected model preference. The gateway
does not enter the retained-session conversion, report, workspace overlay, or
Harbor evidence paths. ACP conversations remain Agent-owned runtime state. Psycheval supplies
administrator-selected plain-text references and prompt menus from
`modules/acp-prompt-menu.js`, inserting returned text through the session store's
`runComposerAction` seam. Source, Dataset and report owners expose lightweight
locators; the serve adapter combines those locations with cached catalog
observations without loading evidence bodies or recalculating Task digests.
Plugin locations are retained during normal catalog reconciliation. Catalog-owned
typed lookups supply source locators with metadata independently of browser row
projections. The browser
supplies the selected source, trajectory and step identity; it never infers a
child trajectory from a step number alone.

Psycheval owns its copied Light DOM recipes, including the composer menus,
session organizer and transcript presentation. The session store owns
controller-scoped drafts, images and submission recovery. Host actions return text;
the controller appends it to the current owning session's latest draft. Ordinary
text is never parsed back into hidden attachments. History displays the messages
replayed by the Agent; it does not reconstruct a separate context activity. The
[workspace contract](reference/workspace.md) owns reference disclosure and draft
lifetime. Terminal turns refresh current catalog/detail projections because a
tool may have committed a report before completion or cancellation. Psycheval
does not parse Agent transcripts or tool payloads.

## Repository topology

- `src/psycheval/` contains runtime code; Harbor adapters live in its `harbor/`
  subtree.
- `tests/harbor/` and `tests/peval/` are collected by the root pytest project.
- `src/psycheval/assets/web/` is the browser module graph distributed with the
  package and served directly by the local workspace. `web/` owns its Node test
  harness.
- `datasets/` contains maintained Harbor Datasets; `examples/` contains
  authoring examples, not maintained evaluation members.
- `skills/` owns authored Agent workflows and their supporting resources; it is
  not package data. Skills consume public runtime interfaces, while runtime
  contracts remain with their owning modules and reference documentation.
  `peval init --skill <skill-dir>` explicitly installs or replaces one workspace
  copy at `.agents/skills/<name>/`.

## Dependency direction

Core CLI implementation may consume pinned Harbor interfaces and the explicit
`psycheval.harbor.datasets`, `psycheval.harbor.tasks`, and
`psycheval.harbor.workbuddy` services, the public preparation/execution interfaces
in `psycheval.harbor.verifier`, the explicit host-settings parser in
`psycheval.harbor.runtime_config`, shared identifier rules, the public ATIF, timing, trajectory-redaction and
`harbor.agents.sessions` conversion interfaces, and the
`psycheval.harbor.windows` helpers for rendering Windows shell commands, but not
Agent, Environment, or harness internals. The implementations exchange only
owned configuration sections and explicit formats. Tasks invoke the installed
verifier rather than checkout-relative Python paths. Documentation and skills
consume public interfaces; runtime code reads a Skill only when its local
directory is explicitly supplied to `peval init --skill`.

Pydantic models own the validated CLI workspace configuration, HTTP request
shapes, and Problem responses. Large catalog, report, and Harbor projections
remain owned by their domain modules instead of being duplicated as transport
models. Uvicorn is the only production ASGI adapter; integration tests exercise
the same application through a test-owned Uvicorn host.

## Authority seams

Data authority and mutation rules are defined in
[State and data](reference/state-and-data.md).
