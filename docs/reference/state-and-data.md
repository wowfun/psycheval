# State and Data

## Collection overlays

A malformed Job archival state excludes that Job from discovery until an
administrator explicitly restores it. Other collections remain available. The
archived listing exposes the error and a revision of the retained bytes so that
restoration can repair the state without modifying original Job evidence.

Managed runs appear in the Jobs table while preparing, before a result directory
exists. Their run identity links to progress and cancellation; notes and archival
become available only after allocation establishes the directory identity.
The catalog indexes excluded source keys in the same transaction as each projected
generation and refreshes the index when a rule is saved. Reads use that snapshot.
Leaderboard visibility rules live in `.peval/collections/job-visibility.json`
and use a per-Job revision under a shared write lock. A rule follows a managed
run into its allocated directory and applies across mount aliases of that directory.

The workspace stores custom Task and scoring-item column definitions (type,
dropdown options, granularity, and per-column `annotator_editable` permission,
defaulting to `false`) in `.peval/collections/task-columns.json`. A write
compares the previous normalized definition under a file lock. The Dataset
inventory exposes a content revision so open clients can detect changes without
rescanning Tasks.

Workspace-owned Dataset and Job notes are UTF-8 `notes.md` files under
`.peval/collections/<dataset|job>/<path-sha256>/`. The identity hashes the
normalized absolute source directory, so renaming a registration does not lose
its note or Job archive state. External source trees remain read-only.
Job `state.json` records logical archival and the last root Trial count. Archive
and restore do not alter individual Trial archival overlays, scores or reports.
Discovery skips archived Job directories before inspecting their Trials and
excludes retained Trial overlays for those Jobs. Reconciliation removes those
projections atomically; restoring allows ordinary discovery to rebuild them.

Notes are limited to 64 KiB, reject linked storage paths and use atomic writes.
Reads expose a revision; administrator writes require that revision and serialize
per collection so stale edits cannot overwrite another editor. Empty notes remove
the file. Counts and reports are read-only projections, not new source evidence.
Report counts use active report associations owned by ReportLibrary. Archiving a
Job does not archive its reports; canonical reports disappear from catalog-based
queries while their Job is excluded, and imported reports remain independently
managed. Guests cannot change collection overlays or mount configuration.
Collection list responses omit management-only fields for guests. A Job is one
retained result directory, deduplicated across managed execution and explicit
mounts. Trial counts count discovered root Trials, including individually archived
Trials, rather than step projections or planned work. Unavailable counts are null.
Jobs lists read one compact catalog projection, group it by Job once and reuse it
for Trial counts and report associations without loading trajectory bodies.
Managed Job summaries use the submitted selection and variants. Mounted Job
summaries use native Job metadata and the indexed root Trials, including their
resolved Datasets. Creation time is submission time for a managed run and native
start time for a mounted Job, falling back to its earliest known Trial start.
Last update is the latest recorded execution activity (including worker heartbeat
and Job or Trial start and completion). Workspace edits do not advance it.
Unavailable names and times stay empty.
Archival requires a verified terminal state and invalidates the catalog as one
generation, including summaries, facets and exports. Plugin discovery and retained
overlay fallback apply the same exclusion before reading Trial evidence.

Psycheval separates authoritative evidence from user-authored overlays and
rebuildable projections.

The serve catalog persists derived rows and per-Trial discovery dependencies in
its SQLite cache. Reconciliation first enumerates root sources, then checks their
non-following filesystem signatures before reading evidence. An unchanged,
valid cached Trial reuses its rows without reading trajectory or verifier bodies
or recalculating Task content digests. Dependencies include Job and Trial files,
step topology, mounted Task content and resolution settings, telemetry, verifier
artifacts, reports, and workspace overlays. Shared Job and Task observations are
reused within one reconciliation. A changed Trial invalidates its steps together.
A change to a dataset’s Task inputs invalidates all Trials whose mount uses that
dataset because Task resolution considers the full set of mounted Tasks.
Directory safety checks can be shared within
one Trial's dependency observation and are checked afresh for the next Trial.
Cached numeric metric maps contain only finite numbers. A malformed map invalidates
the cached row. A malformed new projection aborts publication.
Changed or damaged entries are read through
the ordinary validation boundary; discovery never retains every trajectory body
at once. File signatures track identity, timestamps and links along the path,
including Windows junctions. A rewrite that preserves all observed metadata can
evade detection. Regular scratch files
outside the Task package inputs do not affect the signature. Task safety checks
still detect links and special files. Source files remain authoritative.

A valid previous generation stays readable during startup and reconciliation.
Catalog read transactions use WAL shared-memory `query_only` connections, and
the serve runtime retains one idle WAL keeper connection across requests while
checkpointing full generation builds passively so concurrent reads and writes do
not contend on close-time WAL teardown or read-only fallback locks.
Changed projections are staged while checking evidence. The catalog takes the
SQLite write lock to publish rows and dependency records together; a failed reconciliation retains the previous generation.
Source-scoped overlay mutations (notes, alias, category, tags, state, review
comments, and single-source refresh or deletion) reproject only the targeted
sources without discovering new external Job or Trial directories; Task-scoped
workbench mutations check already-indexed Trials whose mount references the
affected Dataset while reusing unchanged candidate fingerprints. Full source
discovery runs on startup, explicit Refresh,
source imports, Job archival, managed-run state transitions, and Dataset or
Mount configuration changes. An absent
or incompatible cache is initialized or rebuilt only after revalidating under
the cross-process writer lease; lock contention and concurrent initialization
never delete a valid existing cache. The workspace
[refresh and progress contract](workspace.md#catalog-refresh) owns browser behavior.

| Data | Authority | Mutation rule |
| --- | --- | --- |
| Task, Job, Trial, result, reward, artifacts | Harbor files | Read-only to ordinary CLI views |
| Canonical evaluation report | Harbor parent Trial or local source-cell `analysis.md` | Source-scoped publication and deletion through EvaluationReports; local Markdown imports use the same writer |
| Portable steps, calls, observations, timestamps, usage | ATIF trajectory | Strictly validate before writing |
| Aliases, state, notes, scoring/review comments, local analysis JSON, report bindings | Workspace overlay | Explicit user mutation |
| Copilot session aliases, pins and archives | Workspace-root `.peval-copilot-<agent>.json`, keyed by session ID | Explicit administrator edit |
| Imported report package | Workspace `reports/` directory | Explicit package mutation through WorkspaceReportLibrary |
| Catalog rows, summaries, JSON/XLSX exports | Derived data | Rebuildable from authorities |

Each Agent’s Copilot preferences survive restarts. A sibling `.lock` file coordinates
concurrent edits across processes. Both files are local workspace state.

## Imported Trial snapshots

A trusted installed Python distribution registers a callable under
`psycheval.trial_importers`. Its entry-point name identifies the platform.
Discovery caches entry-point metadata for the life of the process without
loading plugins. An explicit import selects one unique
entry point, passing a read-only input path and `ImportOptions`. The plugin
owns streaming its file, recognizing agent formats and returning a v1
`TrialBatch` of independent `ImportedTrial` or recoverable `ImportIssue`
records. Plugins should remove sensitive data before returning any evidence
or diagnostics. Workspace readers never invoke the importer.

Plugins can set `ImportedTrial.dialect` per record, including when formats
vary within one file. This optional description appears in the initially
hidden Import format column, Trial information and exports. A change to the
description alone skips the record and preserves the retained description.

Use `psycheval.trial_importers.imported_agent` to construct the ATIF agent
when the source omits its name or version. The helper omits absent fields.
For the root agent, staging records missing required fields in
`evaluation.json` and supplies the ATIF placeholder `unknown` before strict
validation. A literal `unknown` in the source is a recorded value. Producer
extensions are preserved. Optional model names can be absent. The workspace fills each
missing field from an optional declaration on the import request. Only values
that filled gaps are retained in `evaluation.json`. The import report counts
declarations ignored because a source value was present. Detail and exports report
the origin of each name, version and model. Filtering and grouping use the
effective values. A missing agent belongs to the missing group, with no
fallback to the platform adapter. Changing or removing an effective
declaration requires a new batch, so reviewed snapshots keep their grouping.

Within one evaluation namespace, platform, batch ID and native Trial ID
identify one local snapshot. A supplied batch ID overrides the plugin default.
Each Trial holds a strict ATIF trajectory and an authoritative `evaluation.json`
with source identity, run status, optional primary score and reason, and scored
items. Scores retain their original scale. Missing primary scores stay absent.
A stable, unique item ID identifies a review target within its Trial. Missing or
duplicate IDs produce read-only items and a warning. Plugins may derive IDs from
durable rule identities, never list positions. Ratings and review overlays have
independent lifetimes during reimport.

An import accepts a regular file up to 2 GiB and at most 100,000 records,
including diagnostics. A trajectory can encode up to 64 MiB and an evaluation
up to 16 MiB. The aggregate staging budget is 4 GiB of encoded data including
identity files. Exceeding a file, count or aggregate limit aborts before
publication. An oversized or unwritable individual record produces a diagnostic.
These limits cover workspace intake. Trusted plugins own the resources used
by their parsers.

The importer parses and stages records outside discovery and the workspace
writer lease. Only publication and the corresponding source projections take
the lease, one bounded batch at a time. A file
error discards staging. Invalid records are diagnosed individually. A repeated
Trial ID excludes all records with that ID, including IDs reported in an
`ImportIssue`. Each accepted Trial is published atomically. Reimport compares
the retained trajectory and evaluation, ignoring file location and record order.
Identical snapshots are skipped, changed evidence requires a different batch.
The source catalog can rebuild from snapshots without the input file or plugin.
The Job filter uses the platform and batch label. This creates no managed run.
Administrators may edit snapshot notes without refreshing evidence. Selected
JSON exports include the imported evaluation. The detailed spreadsheet retains platform and batch identity.
Expand scoring items to export each verdict with its review fields.

## Trajectories and sidecars

Every CLI-exported `trajectory.json` is a complete ATIF-v1.8 document. A
`trajectory_meta.json` sidecar owns import context, source references, adapter
details, warnings, and presentation-only derivations. Mirrored trajectory facts
remain projections of ATIF and never become a second authority.

Conversion preserves ordered repeated events, typed calls and results, source
blocks, stable session identity, and explicit unknowns. It never invents a call
from prose. Existing ATIF imports are validated without repair. A Harbor
ATIF-v1.x artifact is exposed as v1.7 only when changing the schema label alone
passes the current strict validator; the compatibility view is not persisted.
Derived browser views use the workspace's [display timezone](workspace.md#display-timezone)
without rewriting the underlying ATIF, Harbor, or catalog values.

Converted trajectories retain adapter-owned explicit trajectory IDs; only absent
IDs are derived from Agent and session identity. Embedded subagent trajectories
are complete ATIF documents with independent steps and metrics, referenced by
their immediate parent's observations. A reference to an embedded child remains
navigable when it also carries an external trajectory path; external-only
references do not create an embedded-child navigation action. Sidecars project child runtime metadata
and diagnostics by trajectory ID. A child's metrics are not added to its parent
or counted as another evaluation source; detail navigation selects the child's
own evidence within the root source.
Sources with embedded children show left-aligned tree navigation for the complete
family; sources without children omit it. The detail sidebar keeps one shared tree
above the Trajectory, Info and Timing panels, with bounded scrolling separate from
the step list, so long histories and large families cannot displace either
navigation or steps.
Local table controls and timing disclosures retain the 64 most recently visited
identities; older presentation state is evicted during long sessions.
Each tree row has a right-aligned Copy action for that trajectory's last Agent
step's message, without changing the selected trajectory. It copies the original
message text (text blocks in order for multimodal messages), excluding reasoning
and tool results. A missing or blank final Agent message disables the action;
it does not fall back to an earlier response. Copy success or failure is visible.
In both the Trial sidebar and the main reader, the Trajectory tab loads step
bodies on first expansion. Long bodies scroll within their blocks. Reasoning
and text messages (including System Prompt) use a Markdown preview with
headings, flat bullets, emphasis, code and tables. Paragraphs retain line
breaks and indentation. Embedded HTML stays literal. Blank reasoning and
messages are omitted. Tool arguments and observations use plain text or JSON.

Each block's right-aligned Copy action copies the original body behind the
preview, including Markdown syntax, whitespace and line endings. Multimodal
messages and other structured bodies display and copy as formatted JSON.
Copy excludes block labels, tool metadata and navigation controls, and
preserves the selected trajectory and step expansion state. Empty observations
have a disabled Copy action.
Direct ATIF inspection projects portable runtime metadata for the complete
embedded family through the same sidecar projector as workspace reads. Report
inspection fills child metadata from ATIF while retaining existing sidecar
diagnostics and source-level evaluation fields. Malformed child identities in
report JSON produce validation errors before child metadata projection.

Claude preserves file ordering and merges assistant fragments by message ID,
counting the last valid usage once per response. Prompt usage includes ordinary
input, cache reads, and cache writes; missing measurements remain unknown.
Aggregate usage input totals use the same inclusive prompt count; original
uncached input remains a separate usage component.
Partial usage updates retain the last valid value of each measured component.
Canonical prompt totals require measurements for all three input components;
an omitted cache component is unknown, not an assumed zero. Known components
remain available in usage evidence even when the inclusive total is unknown.
The canonical cached-token subset is also omitted when that prompt total is
unknown, as required by ATIF; the raw cache measurement remains in usage evidence.
Repeated identical Claude conversion diagnostics are displayed once per trajectory.
Child session identities include their Agent ID so an explicitly imported child
cannot replace its root's cell; Claude source metadata retains the native session ID.
Session cost-state records are retained in `extra.claude.cost_state` as source
summary evidence; they do not supply trajectory totals or displayed cost metrics.
Tool-result agent IDs are the authority for child association. Child files must
belong to the selected session's subagents directory and match its identity;
missing, invalid, or cyclic links remain visible diagnostics. Association metadata
must identify a unique tool result: ambiguous batch metadata and orphan
child links are diagnosed without guessing a parent call. Per-result metadata
can associate each child independently. Families are trees; a second parent of
an already embedded child receives an explicit omitted-link diagnostic.
Child sidecar adapter identity follows the root input adapter, including ATIF
imports. Retained source files are never modified. Task notifications,
compaction, and local-command
context retain their source classification; bookkeeping does not create Agent steps.
An explicit native Claude import stores its concrete source binding in the local
source overlay for administrator-requested refresh. The canonical cell remains
the read authority; reads do not consult the original logs. Imported ATIF and
copied cells do not activate source paths from their metadata. Refresh replaces
the derived family only after conversion succeeds and preserves the cell identity.
The detail view's Refresh source action is available to administrators for
refreshable sources, including linked Harbor Trials and native Claude imports.
It operates on the root source even when a child trajectory is selected; Harbor
refresh reloads its linked Trial evidence. Snapshot imports have no refresh action.
Live Harbor Task text is read on demand through the bounded Workspace Task file
interface. Task configuration, required instruction files, and Task ignore
rules are strict UTF-8, independent of the host locale. Task text is not copied
into reports, catalog summaries, search documents, or exports; live detail may
expose only a safe Dataset/Task reference. That reference requires a unique
association within the Trial's configured mount, using each Dataset's resolved
Task root, including manifest-defined nested layouts. Task file-tree responses omit
`__pycache__` directories and their descendants as generated presentation
noise. A Task attached to Copilot is user-supplied analysis context. Psycheval
does not treat it, a Task Skill path, or any other attachment as authoritative
evaluation criteria.
The Workspace is the only browser presentation surface. It fetches derived data
through local HTTP interfaces and does not serialize that state into offline HTML
reports or Workspace snapshots.

The Home Leaderboard identifies a Trial's Dataset by its registered ID, using
the same unique mounted Task-root association as live detail. An unresolved or
ambiguous association has no Dataset value. The catalog stores only the derived
ID and rechecks associations during reconciliation, including registration and
mount changes that leave Trial files unchanged. Dataset is the first data column
by default and follows the existing column layout and query-wide empty-column
visibility rules. Dataset filters match any selected ID and intersect with other
conditions and applied Saved Views. Filtering, sorting, summaries, and exports
use the complete query across pages; the detailed spreadsheet includes Dataset
as its first column and preserves the table's requested sort order. Dataset
filtering does not add a Saved View field or a
summary grouping dimension.
Dataset sorting places missing values last in both directions. Direct edits to
workspace configuration become visible after configuration reload and source
reconciliation; the catalog does not watch configuration files itself.

The Leaderboard Notes column reads each row's workspace note from the catalog,
independently of the selected Trial or loaded detail. It shows a whitespace-folded
excerpt and exposes the complete note as hover text when abbreviated. Notes
use the detail reader's 1 MiB UTF-8 byte limit per file; catalog rows carry that
bounded full content so hover text does not require opening a detail. Missing,
unreadable, and oversized files project an empty note.
Note presence reflects non-blank readable content. Saving or clearing a note refreshes
the catalog projection through the existing generation-aware mutation flow;
the workspace note remains authoritative.

### Annotation comments

Workspace-owned annotation comments store ordered plain-text comment lists without
modifying Dataset files or Trial evidence. Each comment requires a non-empty `id`
and non-empty UTF-8 `body` (when created or edited via the API, at most 8 KiB,
rejecting `Cc` control characters other than `\n`, `\r`, and `\t`); `author_id`
and `updated_at_ms` are optional metadata stamped by the server on API writes
(omitted fields are preserved on disk and hidden in the UI), and each read
projects a computed `revision` token for `If-Match` optimistic concurrency. Each
target admits at most 200 comments and each overlay file is bounded to 4 MiB of serialized UTF-8 including whitespace,
serialized with a store-level file lease and atomic writes.

Dataset scoring-item comments live per Task at
`.peval/datasets/<dataset>/<task>/scoring_comments.json`, keyed inside each file
by canonical scoring-item key (`[step, type, id]`). `<dataset>` is normalized to
a lowercase path-safe identifier (replacing `/` and path-unsafe characters with
`-`) from `dataset.toml` (`[dataset].id` for WorkBuddy, `[dataset].name` for
Harbor manifests), falling back to the Dataset directory name when no
`dataset.toml` exists. Users may edit `scoring_comments.json` directly using
either `{"items": {...}}` (with optional `schema_version`) or a bare
`{<item_key>: [...]}` mapping with minimal `{id, body}` entries. The store lock
lives separately at `.peval/locks/scoring-comments.lock` (and
`.peval/locks/source-comments.lock` for Trial review comments), keeping a
constant lock footprint outside `.peval/datasets/`. Deleting a Task's last
comment removes the file and any empty parent directories under
`.peval/datasets/`. Because `<dataset>` is independent of the local absolute
path, moving a Dataset or sharing `.peval/datasets/` across machines preserves
its comments, and read-only WorkBuddy Datasets support scoring-item comments
identically to native Harbor Datasets without affecting Task content digests.
Renaming a Task moves its comment file to the new `<task>` directory under the
comment store lease, rolling back the rename if the comment move fails. An
unreadable source or destination overlay blocks the rename with a conflict that
identifies the file to repair before retrying. Archiving
a Task to trash preserves its comments for restore; permanently deleting a Task,
or purging a trashed Task when no active or other trashed Task shares that
directory name, removes its scoring-comment overlay.
The same envelope stores the whole-Task thread in a separate `task_comments`
array. A file containing only `{"task_comments": [...]}` is a whole-Task
thread. Either thread may be omitted in the envelope. A Task may have whole-Task
comments even when it has no scoring items. Both threads participate in the
same lease, lifecycle and cleanup. The Task comments endpoint under the Task
resource exposes collection GET/POST and revision-checked member PATCH/DELETE.
Scoring-item comments are merged into Dataset inventories, Task detail, and
flattened Task exports at read time.

Whole-Trial comments live in each source's existing workspace overlay as
`review_comments.json` (`harbor/<mount>/<job>/<trial>/review_comments.json` for
linked Harbor Trials, `<artifact_dir>/review_comments.json` for local sources),
separately from `notes.md`. Users may edit `review_comments.json` directly using
either `{"comments": [...]}` (with optional `schema_version`) or a top-level JSON
array `[...]` with minimal `{id, body}` entries. They participate in source
fingerprinting, catalog row projection (`review_comments`,
`review_comment_count`, `review_comments_present`), catalog comment-status
filtering and facets (`review_comments`: `commented` / `uncommented`),
Leaderboard search, column presence, and Leaderboard exports. Administrators may
edit or delete any comment; annotators may edit or delete only comments whose
`author_id` matches their own non-admin `user_id`.

Home review columns are workspace-wide definitions in
`.peval/collections/trial-columns.json`. Each definition applies to a Trial
source or one scored result. Its type, options and annotator permission follow
the Task column rules. Values and per-result comment threads live in
`result_annotations.json` in the source overlay. Whole-Trial comments retain
their existing resource. Column definitions have immutable IDs, so a saved
filter identifies a deleted column even after the name is reused. For Harbor, the source, including the selected Step,
the rule or rubric kind, and the recorded item ID identify a result in
`verifier/score.json`. Ambiguous or absent IDs have no writable target.
Both imported and Harbor Trials read the review sheet from
`GET /api/result-annotations/{source}`. It returns the catalog generation,
scored results with their comment threads and values, and the review column
definitions and revision. A Harbor score preview supplies only the mapping
from original verdict positions to stable result keys (`result_keys`) alongside
the redacted file. A reader joins by key even when the verdict order changes.
Mounted views share the review read for a source. The source key identifies
an immutable imported snapshot across catalog generations.
After a write, readers apply the returned change locally and skip a redundant
read when the catalog confirms the same generation and column revision.
A generation gap or changed definitions require a fresh read.
Search index text stays in the catalog. Writes recheck the retained result,
column permission and expected value. Filling or editing an unchanged value
preserves the overlay and its file revision.
Editing annotations never modifies scores, evidence or a live Dataset.

## Telemetry

Trajectory time bounds and elapsed wall duration remain unknown when neither
canonical timestamps nor recorded source bounds exist. A single recorded source
bound does not invent the other bound or a duration. Numeric zero is a valid
timestamp; elapsed offsets can be measured from it. Retained Harbor lifecycle
duration may be displayed independently of unknown trajectory timestamps.

For the Leaderboard's Last Turn End, a known trajectory bound takes precedence.
When it is missing, Harbor rows use the recorded Agent execution finish, then
the Trial finish, as an approximation for display and sorting. The catalog's
Last Turn End column-availability counts include these approximations even when
the canonical trajectory finish remains unknown. The catalog
retains the selected source, the browser marks approximations with `≈` and a
source hint, and spreadsheet exports include that source. Missing or invalid
finish records remain unknown; file modification and import times are not
execution-time substitutes. This projection never fills canonical trajectory
timestamps or changes their duration calculations.

Inference aggregates retain sufficient statistics for weighted recomputation.
TTFT needs exact request-dispatch and first-token boundaries; decode throughput
also needs an exact terminal boundary and output usage. Cache rate uses explicit
cache-read measurements over inclusive prompt tokens. Missing evidence is
unknown, numeric zero remains a value, and Agent or wall duration is not
relabelled as model timing.

New native WorkBuddy Trials supply these statistics from their retained
[usage evidence](harbor-agents.md#workbuddy-usage).
Recorded partial or unavailable WorkBuddy usage coverage is projected into the
existing read-only diagnostic display; this does not change execution or
conversion status and does not fill missing totals.

For ordinary trajectory projection, Active duration sums recorded Agent-step and tool execution contributions. It
measures aggregate activity rather than the union of elapsed intervals; parallel
contributions can overlap. Wall duration remains the separate elapsed measure.
Projected durations accept only nonnegative integer milliseconds, excluding
booleans, numeric strings, fractional values, and non-finite numbers.
Client-observed Agent output spans are excluded from model-duration aggregates,
TTFT and decoding speed. Their source labels survive conversion and projection.
`event_observed` timestamps locate events but never authorize adjacent-timestamp
duration estimates. Explicit native OpenCode model-call intervals still supply
Model duration; their sources and boundaries are defined by the
[native OpenCode contract](harbor-agents.md#native-opencode). They do not supply TTFT or
decode speed. Timeline Waterfall and Timeline Detail Table use the same stage
labels regardless of timing source: `Model: <model name>` and
`Tool call: <tool name>`. Timing-source hover hints describe interval boundaries
and whether waiting may be included; observed and estimated timing values retain
their approximation marker. The waterfall places each stage on its own row and
compresses gaps not covered by any displayed stage. It preserves relative starts,
ends and overlap within the union of those intervals; its displayed span is the
union's length, not elapsed wall time. Event markers use the same mapping:
markers inside intervals retain their position, markers in gaps map to the join,
and markers outside the covered range map to the corresponding endpoint.
Zero-duration stages remain visible without extending the displayed span.
Placement uses the existing projected timestamps and estimates; inherited step
timestamps do not establish exact tool execution boundaries.
The labelled cumulative active duration and Active Share denominator remain the
sum of recorded contributions, with a coverage hint when some intervals are
unknown; parallel contributions can overlap.
No measured interval means an unknown total, displayed as a dash. A measured zero
remains a visible zero-duration record. Reading older untimed evidence does not
backfill it from vendor timestamps or Harbor lifecycle totals.
Trajectory nodes shade their duration relative to the other nodes in that Trial.
They prefer a measured step duration, then recorded tool contributions, then an
eligible adjacent-timestamp estimate. Observed and estimated values carry source
hints; unknown values remain neutral. Node shading never supplies model metrics.
The presentation fallback may use an eligible step boundary even when untimed
tools exist: it estimates the whole step, including tools. Canonical model
duration refuses that fallback for steps with tools. Recorded tool contributions
may cover only some calls; their sum is never a measured step span.

The core timing classification lives in
[`timing-sources.json`](../../src/psycheval/harbor/timing-sources.json), consumed
by Python projections and browser labels. It defines source families, model
eligibility, observed/estimated flags and timestamp-estimation admission.
Harbor producers retain their independent evidence contract and emit wire source
identifiers; they do not import core report code. Unknown sources have no inferred
display label. Frontend timeline heuristics remain presentation-only.

Tool execution timing is projected from matching observation results' `extra`,
falling back to the tool call's `extra` when the results omit timing or contain
only invalid measurements. An explicit unknown result duration
takes precedence over a call measurement and clears prior sidecar timing;
unknown durations are omitted from the sidecar. Projected tool durations are
nonnegative integer milliseconds, with optional nonblank string source labels from the
same location. Multiple matching results must agree on a duration; conflicting
measurements remain unknown, and differing source labels are omitted. Without
canonical timing, valid sidecar derivations are retained. All local-cell readers
project mirrored facts from ATIF before deriving summaries. Schema and projection
versions are independent. A projection mismatch makes the current generation
unavailable and refreshes cached rows in the next reconciliation transaction,
even when source fingerprints are unchanged. A schema mismatch rebuilds the
derived SQLite index. Neither operation changes source artifacts.

### Numeric metrics

#### Session families and metric scope

Root ATIF `extra.family` (extension schema 1) owns member identities, direct
parentage, content/tool completeness, native execution status, activations and
diagnostics. Execution status uses the recorded native terminal reason, or
`unknown`; reaching file end alone does not prove completion. Member bodies
live in `subagent_trajectories`: embed once, reference N times. Missing bodies
remain metadata-only nodes. Sidecars mirror these facts without becoming an
authority. The family belongs to one source/Harbor Step execution window.

`metric_scope` is `family` (default) or `root`. Reports retain both `metric_sets`
only at the root. Child sidecars retain member facts and display timing, without
duplicated aggregate values or provenance. A projection constructs member facts
once and aggregates at the root; derived stored metrics are not a read authority.
Query, sorting, summaries and exports use the selected scope. Family sums unique
retained work and request usage; explicitly inclusive parent usage excludes its
covered descendants. Unknown components are not zero. Partial observed values
participate in statistics with coverage counts and reasons. Worse capture can
make consumption appear lower; equal scope does not imply equal coverage.
TTFT averages valid logical steps; TPS/cache rate use matching sufficient
statistics. Each pooled value has fresh family provenance and coverage of the
members with usable paired statistics; incomplete fields from different members
are never combined into a sample. Copied context never contributes work, usage
or rule evidence.

Active Duration remains source-scoped in either view, preserving aligned
telemetry, Agent execution interval, trajectory contribution and retained-sidecar
fallbacks; child fallback intervals are not summed. Optional execution elapsed
time may equal Active Duration when it uses the same recorded interval.
Per-metric provenance is bounded to 2 KiB; both scopes share 32 KiB per source.
Family coverage is stored once per metric set, alongside metric values and
provenance. If derived provenance exceeds its shared budget, optional details are
compacted and explicitly marked; a final unknown-provenance summary retains the
numeric values rather than rejecting the source. Original evidence is unchanged.
Coverage stores counts rather than rosters. Families admit at most 1024 members,
body depth 64 and 100000 execution nodes; one missing boundary member may identify
an excluded branch at depth 65. ATIF reads/writes are bounded to 128 MiB.
An indivisible historical family total cannot recover root usage. Retained
request/session identity can. Claude family reprojection can increase displayed
totals without modifying source ATIF or scores. Excel retains numeric cells;
scope/coverage are metadata columns and provenance worksheet records.


The catalog registers numeric metrics during reconciliation and indexes values
by source and metric ID. Built-ins retain their registered ASCII names. Custom
top-level `final_metrics.extra` scalars use `atif.extra:<key>`; verifier rewards
use `reward:<key>`. Keys are case-sensitive canonical RFC 3986 UTF-8 percent
encodings, without trimming or Unicode normalization. Raw keys must be nonblank,
contain no control characters and fit in 128 UTF-8 bytes; invalid keys produce
source diagnostics. Objects and arrays are not traversed. `model_inference`,
`usage`, and aliases consumed by built-ins are excluded from custom discovery.
Only finite numbers count; booleans and numeric strings are unknown. Existing
source-metric fallback and explicit ATIF precedence apply.

Metric names and numeric values remain independent of measurement provenance.
Each Trial row carries `metric_provenance`, keyed by the same metric IDs as
`metric_values`, including metadata for unavailable default metrics. It records
the selected evidence source and fields, calculation and measurement basis,
reported/observed/estimated quality, and known coverage. Coverage describes the
retained evidence or measured samples, not unobserved Agent activity. Counts
whose target scope cannot be established remain null: an unavailable
logical-step capability does not establish zero total or zero unknown steps.
Reported values are not a certification of provider accuracy or grading objectivity;
missing evidence stays unknown. Metadata is derived alongside the selected
value and never supplies a numeric observation or changes sorting.

Harbor Active duration uses aligned supplemental telemetry when available,
otherwise the recorded `agent_execution` start/end interval; absent source
timing, ordinary trajectory projection applies. Its metadata distinguishes
summed contributions from elapsed phase time. Elapsed Agent execution includes
waiting, retries and adapter work within the phase, and excludes the subsequent
verifier. Metadata does not change those existing selection rules.

Grouped metrics retain the number of contributing Trials and distinct source,
basis and calculation combinations. Mixed combinations are disclosed rather
than assigned a single provenance; missing metadata is also counted. Numeric
aggregation remains unchanged. The workbench exposes this information in value
hints, and JSON catalog responses retain the structured metadata.

Measurement contract 2 covers the ten Home defaults, Leaderboard Cost and Last
Turn End. One constructor selects value and provenance together. Each record
identifies producer/version, original fields, bounded evidence references,
formula, target scope, sample unit, actual start/end boundaries, retry policy,
token basis, clock identity/type/semantics/precision, quality, coverage and
missing reasons, contract version and basis ID. Native reporting does not certify
completeness or accuracy. Intervals use one clock; invalid or missing boundaries
are not repaired with zero clamps, interpolation or adjacent timestamps.

A logical model step generates one final assistant message, including its
retries. Performance follows the selected root/family scope.
Model call duration sums start-to-final-message intervals, including waiting
and retry backoff, without adding subsequent tool time. Incomplete target
boundaries retain observed contributions with partial coverage. Avg TTFT averages complete start-to-first
nonempty text, reasoning or tool-call output pairs; failed/cancelled steps with
that pair qualify. Empty blocks, roles, heartbeats and usage do not.
Decode TPS is effective output throughput including retry waiting: final-message
output tokens divided by first-output-to-final-completion durations over the
same complete samples. Discarded attempts add no output tokens. Reasoning tokens
are included exactly once; unknown token basis or final usage excludes a sample.
Agent-specific boundaries and preparation overhead remain explicit in basis IDs.

Tokens and Cost follow the selected scope, deduplicated by request
identity; parent totals including children cannot be added to those children.
Missing token components remain unknown; observed components contribute partial subtotals. Cache Hit uses requests
with complete cache data and cache-inclusive input as denominator, with subset
coverage. Hidden background requests are outside scope. Agent steps and Tool
Calls count execution steps in the selected scope, excluding copied context; `total_turns` is ignored. Capture state,
cancellation or truncation proves partial retention; task failure alone does not.
Count provenance follows the ATIF retention boundary independently of native
measurement collection. A partial ATIF reports its retained selected scope;
complete native timing evidence cannot relabel that trajectory as complete.
New Tool Success Rate is successes / known outcomes, retaining failed, unknown
and total counts. Structured exit status, error, timeout and cancellation override
`completed`; no known outcomes means unknown. Cost requires evidence, distinguishes
native estimates from billing, and is not filled with fixed zero or new price
estimates. Cost basis IDs include the retained cost kinds; a total containing any
native estimate is marked estimated. Summaries retain cost kinds and distinct
quality variants instead of assigning the first Trial's quality to every Trial.
Reward selection/composition remains unchanged with grader/Judge/version
recorded. Retained score metadata supplies the applied merge method, weights and
component scores; configured Judge weights are only a fallback when that evidence
is absent. Last Turn End distinguishes native completion, observed trajectory
boundary and Harbor fallback.

New runs link evidence schema 2 / measurement contract 2 through ATIF extra or
AgentContext metadata. Damaged linked evidence is unavailable, never legacy.
Without that marker, historical values and denominators are preserved and
provenance is `legacy`; neither reimport date nor Agent name upgrades a record.
Reprojection adds explanations without recalculating historical measurements.

Provenance follows report `trajectory_meta`, catalog `row_json` and paginated
Trial responses without new tables or numeric columns. Catalog schema is 23 and
projection is 17. Manifest and evidence digests join source revision; values and
provenance commit in one generation. In-memory summary, presence and registry caches
also include the persistent catalog instance identity, so rebuilding a database
cannot reuse an older instance's generation number. Bounds are 2 KiB and four references per
metric, 32 KiB per Trial. Summaries read compact provenance once per source in
the same read transaction as indexed values, without trajectory reads or
repetition on metric joins. Generation/query caching stays independent of metric
and statistic selection. Page-wide column presence uses the same bounded cache,
keyed by generation and query scope; page number and display choices do not
duplicate entries. Each metric retains sixteen source/basis/version variants
at most; overflow becomes `other` with accurate counts and a truncation flag.
Additional summary detail is bounded by 8 MiB per response. Same-basis different
sources are distinguished from mixed bases/contracts. Legacy Tool Success Rate
`(calls-errors)/calls` and contract-1 `successes/known` may contribute to Mean
together; hints disclose formulas and Trial counts.

Report schema is 23; export filenames derive from the same constant. Browser
downloads use the server's Content-Disposition filename. ATIF schema
is independent. JSON includes structured provenance. Server-generated Excel keeps
numeric worksheets and adds a provenance worksheet. Provenance detail is bounded
to 100,000 rows per workbook; an explicit final record reports retained and omitted
detail-row counts when this limit is exceeded. Numeric rows are unaffected. Failed
provenance cell writes fail the export instead of silently truncating it.
The browser does not maintain
a second XLSX writer; export selection and missing-value rules are unchanged.

Rewards originate in `reward.json` and are read from Harbor's
`result.json.verifier_result.rewards`. `score` retains the effective primary-score
contract; `reward:reward` is the independent raw reward. Rule and Judge scores
come from `reward:rule_score` and `reward:llm_score`; missing Judge results stay
unknown. Generic Harbor `score.json` supplies rule passed/total counts; its safe
content revision joins the evidence revision at the next reconciliation, without
file watching. Discovery and loading use the same evidence fingerprint; unchanged
Trials reuse their projection, including when verifier evidence is absent.
WorkBuddy's score precedence remains unchanged. Valid rule counts
satisfy `0 <= passed <= total`; zero total has no rate. The passed/total cell
sorts by per-Trial rate, with counts separately available. Job-level Harbor
MetricConfig aggregations are outside this Trial metric scope.

Model, tool and other recorded duration use the shared timing classification.
Other duration sums recorded non-model Agent contributions; it is not inspection
idle duration or a wall-clock subtraction. Missing contributions stay unknown;
recorded contributions can overlap and have incomplete coverage.

At most 128 metrics, including built-ins, may be registered. A capacity failure
rejects the new projection atomically and retains the previous valid generation,
never a truncated set. Query presence and ordering use the numeric index across
the complete filter scope, not artifact JSON discovery per page. Metric sorting
uses `metric:<ID>`, validates registry membership and binds IDs as SQL values;
unknown values sort last. All admitted metrics are summarized together. Selection
and statistic do not change the numeric summary cache key; descriptions have a
separate revision and are attached outside that cache. Configuration belongs to
the [workspace reference](workspace.md#metric-descriptions).
The primary Reward column remains present when raw reward dimensions exist even
without a primary score; its dimension-count fallback is display-only and never
becomes a numeric observation. Column layouts use the metric-ID vocabulary and
their own versioned storage.

Leaderboard summaries cover every Trial matched by the current source state,
search, facets, and applied Saved Views, including browser-local Saved Views.
Pagination, sorting, and row selection do not change that scope. Grouping uses an
ordered selection of Agent, Model, Category, Task, Job and Provider. An empty
selection summarizes the whole query. Each observed combination of raw field
values defines one group, including missing components. Group order follows the
selected fields lexicographically. Task groups use the recorded Task name.
Responses carry ordered component values, a selection key, the Trial count and
per-metric statistics. Display labels quote components containing separators,
quotes or the missing-value marker. Selection keys are opaque. Composite
grouping supports up to 4,096 groups within a 65,536 group-metric budget.
Single-field grouping supports 1,000 groups. Leaderboard and
Saved View grouped summaries treat each measured Trial as one observation for
Count, Mean, and percentile statistics. Unknown Trial values are excluded while
an explicit numeric zero remains part of the distribution. Summary tables,
bar charts, and spreadsheet exports omit unselected metrics and metrics whose
Count is zero in every group. Grouped summaries remain exact and are never truncated or
approximated; a query whose distinct group count exceeds the service capacity is
rejected so the user can refine the scope or select an overall summary.

Tool success rate is the fraction of tool calls without a recorded error:
`(total_tool_calls - total_tool_errors) /
total_tool_calls`. Both counts must be known and valid; zero calls have no rate.
Counts must be finite numeric values; strings and booleans remain unknown in
catalog projections as well as direct trajectory views. The detailed spreadsheet
stores the rate as a numeric cell with a two-decimal percentage display, retaining
the underlying precision.
This is an execution-outcome metric, not a judgment of task correctness. Each
Trial's rate is computed before grouped means and percentiles; raw error evidence
and counts remain unchanged.
The Trial's success/total display follows the same validity rule and does not
infer zero errors from an absent count.

The Home summary offers bar and radar views of the same complete-query data.
Comparison groups defaults to all groups, without a five-group limit, and filters
the summary table, both charts, and all summary exports. Search only filters the
selector options; Apply commits a draft, while closing discards it. Group
selection changes neither the Leaderboard query nor per-group aggregation. The
complete-query match count remains visible. An empty selection shows an empty
state and disables summary export. Overall hides the group selector.
The Metrics control's ordered selection applies to tables, both charts and all summary exports, with
at most 32 IDs. The default selection retains the original ten metrics: Reward,
Active Duration, Avg TTFT, Decode TPS, Tokens, Cache Hit, Agent steps, Model Call Duration,
Tool Calls and Tool Success Rate. Restore defaults restores this selection.
Custom metrics and new leaderboard columns are hidden by default.
Saved Views keep their original ten built-in metrics with data and Mean, without
inheriting Home selection or adding custom metrics. Both controls offer search;
search does not limit selection scope. Unavailable IDs retain selection/order
until explicitly removed, including across registry disappearance/reappearance.
Selecting all beyond the limit reports an error without truncation.
Selected metrics can be moved earlier or later in the control; search never
changes their order. Export availability reasons remain visible in the menu.
Radar axes use a shared statistic and independently normalize against all groups
in the current query, including unselected groups. Min–max scaling maps each axis
to 0–100, reversed for metrics configured as lower-is-better so that larger radii
mean better performance.
On-screen radar labels wrap to measured text widths and reserve room inside the
canvas when the workspace narrows.
Equal measured values map to 50 and are identified as having no group difference.
Changing comparison groups does not change these bounds. Tokens, Agent steps, and tool
call counts default to neutral direction; configuring a direction admits them
to radar axes. Directions come from the shared metric descriptions.
Radar uses solid outlines whose colors remain visible during hover and keyboard
focus. A group's measured relative values may all be zero; its outline then
collapses to the origin and the comparison list and detail explicitly identify
that condition without changing the query-wide scale. Radar preserves selected
axes even when entirely unmeasured. Missing values are drawn at the origin with a
cross annotation offset by axis and group for legibility, with explicit
missing-data labels; these offsets do not encode a measured radius. They remain
unknown in the data and never contribute numeric values to scaling, statistics,
or spreadsheet exports. Ordinary
markers identify measured values, including those normalized to the origin.
Groups use an extensible palette assigned in complete-summary order; selecting
or deselecting groups does not reassign the remaining groups' colors. Colors are
shared by the chart, selector and export legend. Missing-value annotation offsets
remain bounded regardless of group count. Their search
filter stays in page memory through presentation changes and navigation, but is
not part of a shared location. Chart interactions preserve an open summary table.
Radar selections affect presentation only; Saved View and spreadsheet charts
remain bar charts.
The Home summary export menu offers its existing Excel workbook, one PNG combining
all bar-chart metrics in two columns, and a radar PNG with a color legend for
selected groups. The group legend follows the plot without a separate metric list.
Images use the current complete-query summary, grouping, statistic and selected
groups; radar images also use the selected axes, independently of the visible chart
type or comparison-list search. Radar images display complete metric names,
configured units and directions at the axis vertices, expanding the image to avoid
overlapping or clipped labels. Duplicate axis names include their metric IDs. Oversized radar
images advise selecting fewer metrics or shortening their names; images are
checked against canvas capacity before allocation. Exporting does not change
presentation or the URL.
Summary Excel requests require the ordered metric selection and comparison group
selection (`null` for all, an array of string/null group keys for explicit groups).
The server intersects explicit keys with the current summary in summary order.
The first worksheet for each summary has one row per group with separate dimension
columns, Trial count and selected metric values at the chosen statistic. Its detail
worksheet includes measured counts, all statistics and metric charts.
Malformed IDs,
duplicates and capacity violations are request errors. Syntactically valid but
unavailable IDs remain gaps; requests require at least one registered metric.
An empty query can produce a workbook with no metric rows; the UI disables export
when no selected metric has data. The browser obtains descriptions from catalog/summary responses, rather
than embedding workspace metric metadata in the HTML shell.
The detailed leaderboard workbook places identity and evidence columns first,
then all registered metrics with data in registry order. Metric headings use the
shared descriptions, with custom units in the heading. Values remain numeric;
durations use Excel time formatting, ratios use percentages and USD uses currency
formatting. Missing values are blank and entirely unmeasured metric columns are
omitted. Both workbook types share metric formats and labels.
Images include the matching Trial count, scale and missing-data explanations,
and retain full group labels. Overall summaries offer Excel only. Image export
is unavailable while the summary is loading, failed or empty; radar also requires
a selected group and at least three registered selected directional axes.
No effective selected metrics disables all summary exports. Images exceeding the canvas capacity fail explicitly without
truncating groups or metrics. Successful catalog and detail loads clear their
loading status instead of displaying a persistent source-state message; operation
errors and scan progress remain separate feedback.
Home's Clear conditions action resets query conditions, ordering, and applied View selection;
it preserves summary grouping, statistic, table disclosure, and radar settings.
Presentation changes alone do not enable that action.

An explicit trajectory value wins over aligned supplemental Trial telemetry.
Optional telemetry failure does not invalidate a readable trajectory. Multiple
reward dimensions without an explicit or unambiguous scalar are not averaged
into a synthetic score.

## Identity and mutation

Stable source keys survive aliases, filtering, pagination, archival, and report
attachment. Display aliases never replace evidence identity. Workspace
mutations return or produce a generation; clients reconcile by generation and
stable key. Rebuilding a catalog or report never silently deletes original
inputs or Harbor-owned evidence.

### Trial detail presentation

Home presents selected Trial evidence only in its right sidebar. Info owns usage
and accounting breakdowns, input references, recorded provenance, editable Trial
notes and imported structured analysis. It omits summary metrics already shown
by the catalog or sidebar header, live Task metadata, verification artifacts and
Markdown reports, which retain their existing readers. The shared sidebar header
retains run status, score, evaluator message, judge status and score, and recorded
reward dimensions. Empty fields and groups
are omitted; measured zero remains a value. Notes and provenance belong to the
root Trial; usage, retained session identity, source-event counts and timing follow
the selected trajectory. Distinct-tool counts and unit Token cost belong to the
usage group. Recorded variants remain in provenance. Trajectory is the reader for
retained system prompts and reasoning content, without separate presence badges.

Timing loads its module and constructs its model and contents only on activation.
It presents phase timing above the responsive waterfall, followed by the
sortable/filterable detail table and latency distributions. Sections start expanded
and retain user disclosure choices, with headings on the left and controls on the
right. Catalog-only interactions retain an unchanged detail surface; detail data,
selection or metric-scope changes refresh it. Timing table controls update only
the table, preserving the waterfall instance and zoom. Timing state and export
identity use the same Trial, trajectory (falling back to session ID, then root)
and metric scope. Each chart surface owns its instance and resize observation;
leaving the surface disposes them. Late loading cannot
replace a different Trial, trajectory or active tab. The expanded waterfall uses
the shared modal lifecycle. Stage selection opens the matching trajectory and
step, closing the expanded surface first.

PNG export renders all stages in the selected trajectory and metric scope, with
Trial/session identification and timing coverage notes, independently of viewport
zoom and table filters. Export never silently truncates stages; rendering failures
are reported and temporary rendering resources are released.

## Shareable workspace locations

The browser location identifies the current page and open detail independently
of list membership. Home uses `?source=<source_key>` for a Trial, with optional
`trajectory`, `step`, and `tab` (including `info` and `timing`); reports use
`?report=<report_ref>` on Home or Reports, with an optional Reports `tab`. Identities are stable keys, not aliases
or list positions. A closed detail leaves the page's list location.

On Datasets, `?dataset=<id>` scopes the task list. With `task=<directory>`
or `entry=<archive-entry-id>`, the dataset identifies the open detail and the
view snapshot carries any independent list scope. A Task can specify a
task-relative `file`, optionally with its scoring `step` and `item` key, or a
`resource` list (skills, files, prepare). Archive views require administrator
access. The Datasets snapshot records both tables' searches, filters and sort
orders, archived visibility, scoring-item flattening and the summary's
grouping, metrics, comparison groups, chart type and table disclosure.

`#view=<base64url>` contains a versioned UTF-8 JSON snapshot of that page's
query and presentation state. It preserves search, facets, ordering, pagination
and page size, plus Home's applied View conditions and aggregate grouping,
statistic, table disclosure, chart type, ordered metric IDs, and comparison group keys.
Locations use version 4 without conversion from earlier versions. The pure codec validates
metric ID syntax and metric selection bounds (zero to 32), not registry membership. Unavailable
selected metrics remain in the location. A removed sort metric falls back to the
default ordering with a notice and normalized location; no values in the current
filter does not remove a registered sort.
Registry-based fallback waits for a valid projection. Invalid metric syntax and
unsupported non-metric sort names are request errors, rather than unavailable
registered identities.
The `comparison_groups` field defaults to `null` (all groups); explicit selections
have no count limit and may be empty. Changing the grouping resets group selection;
query changes retain surviving explicit keys without filling vacated positions,
and identify unavailable selections. Defaults are omitted deterministically. Applied
server and browser Views become transient snapshots with labels and actual
conditions; opening a link never saves them or resolves them by name. They use
the query, summary and export interfaces' optional `inline_views` filter array:
the filters are ORed with other applied Views, then intersected with the base
query. Inline filters share query validation without saved-name collision checks.
Saved View facet values are normalized before application and capture using the
query service's trim, blank-removal and deduplication rules. Malformed values
remain errors rather than silently changing a shared query.
The serve boundary deduplicates identical applied conditions across saved,
browser and inline Views. Their combined query permits at most 100 distinct
conditions; excess conditions report an error for lists, summaries and exports
instead of truncating the query. Search and empty predicates keep their normal
query semantics.

Initial loads and browser history restoration validate the complete snapshot
before issuing location-dependent reads. Datasets applies the list and detail
selection after its inventory loads, so a failed inventory read preserves the
current editor. Invalid, oversized or
unknown-version locations report an error rather than dropping conditions.
On Home, Datasets and Reports, the fragment is reserved for `#view=` snapshots; plain
anchors and legacy `#source=` fragments are unsupported and show the same explicit
link error. Trial identity belongs in the `source` query parameter.
Complete links are limited to 64 KiB after encoding. Metric application, sorting
and Datasets list or detail changes preflight that budget; failure preserves previous state and URL.
Long catalog queries use the existing POST query endpoint so percent-encoded
Unicode conditions do not exceed HTTP request-line limits.
Missing details retain their requested
identity and report unavailability instead of selecting another object.
Opening/closing details and switching pages add history entries; condition and
detail-position changes replace the current entry. Restoration suppresses URL
writes and obsolete requests. Hidden pages and background reads cannot overwrite
the active location. Unsaved drafts remain local. Leaving or closing an edited Task prompts before
discarding its draft. Changing position within the same file preserves it.
Ordinary page activation also defers location writes until its state is ready.
An explicit detail change during activation retains its add-history intent when
activation settles. Search input publishes its URL with the debounced list query;
copying a link still captures the current controls immediately.
Refreshes requested during restoration run after it settles; newer invalidations
are not acknowledged by an older read. Capture errors remain visible without
replacing the requested URL or dropping any conditions.
Saved View refresh and conflict recovery may only prune the currently applied
named Views; they cannot clear a newer shared snapshot or publish an obsolete
query error after asynchronous work completes.
Home retains one authoritative detail identity and position; its detail coordinator
owns reader exclusion and batches synchronous location changes.
Trajectory position changes apply only to the Trial reader.
Report detail requests are superseded by a new detail selection or navigation,
independently of concurrent list reads and filter changes.
Trial openings without an explicit tab or step start at the default detail tab.

The address bar carries the current normalized location without credentials,
content, checked rows, ACP state or personal layout. Links require access to the
same workspace; they restore query definitions against current data, not frozen
results. Existing access checks apply to each object and action.

## Evaluation reports

Each source has at most one canonical Markdown evaluation report. A Harbor
source uses `<trial-dir>/analysis.md` at the parent Trial root. Single-step and
MultiStep phase references resolve to that parent, so every phase shares one
report. A local source uses `analysis.md` in its existing
`runs/.../<cell>/` directory. Step directories, collected artifacts, nested log
files, and the legacy workspace `harbor/.../analysis.md` overlay are not report
authorities. Workspace report packages under `reports/` remain independent.

EvaluationReports accepts only an existing readable local source or a finished
Harbor Trial. It validates the reviewed draft as a safe, bounded, non-empty
UTF-8 Markdown file, then serializes writers with the source coordination lock
and atomically replaces only canonical `analysis.md`. The stored bytes match
the reviewed draft; the publisher does not add provenance or other hidden
content. Publication does not read or compare evidence, evaluation-criteria, or
current-report revisions, and has no create, replace, force, or no-clobber
branch. Concurrent valid publications complete in lock order, and the last
completed write is authoritative. Local Markdown import uses the same lock and
atomic writer; local JSON import remains a separate overlay mutation.

Catalog fingerprints and generations are rebuildable invalidation details, not
publication guards. The canonical-report projection stores listing and lookup
metadata only. It indexes safe, non-empty UTF-8 Markdown, merges MultiStep
phases into one parent report, and never stores the report body. JSON-only,
blank, oversized, symlinked, or otherwise unsafe reports do not enter this
projection.

Canonical report listing reads the last committed catalog projection during
ordinary reconciliation. A new or invalidated cache has no canonical rows until
its first valid projection commits; catalog invalidation then refreshes Reports.
Safe retained canonical reports for local sources remain discoverable when their evidence
is unreadable or missing. Reading and deletion need the validated source location,
not readable trajectory evidence; publication still requires readable evidence.

ReportLibrary combines this canonical adapter with the existing
workspace-package adapter. Canonical reads always return the current source
file; package reads delegate to WorkspaceReportLibrary. Stable opaque report
references identify the two kinds without encoding paths. Report replacement
does not change a reference. Ordinary browser projections do not disclose
source paths or revisions. Administrator-inserted Copilot references may disclose
actual locations under the [workspace trust contract](workspace.md).

Reports share one searchable, paginated library. Imported reports may stand alone
or have multiple session, Dataset, and Job associations. Canonical reports retain
their immutable source sessions and may have additional manual Dataset and Job
associations. WorkspaceReportLibrary owns these manual associations: imported
packages retain `source_refs` in `state.json` and may add `dataset_ids` and `job_refs`
arrays; canonical associations live under `reports/.associations/`, keyed by report
reference.
The same metadata stores the optional boolean `archived`, defaulting to false.
Absent optional associations are empty, so existing packages need no rewrite.
Changing associations never writes canonical `analysis.md` or imported report bodies.
Association edits preserve archival state; archival edits preserve associations.
Management mutations serialize the complete read-modify-write cycle, including
validation of retained unavailable associations, under a per-report cross-process
lease. State replacements stage beside report packages,
then atomically replace the package's state file; readers never see staging files
inside the package. Report bodies and management JSON are read through
non-following regular-file handles, with a 20 MiB limit per file. Management
snapshots take their content and modification time from the same opened file,
so a concurrent atomic replacement cannot pair old state with a new timestamp.
Canonical archival validates report existence
inside that lease, so a completed deletion cannot leave newly written state.
Management lock files are retained for the workspace's lifetime: removing them
would let existing waiters and new callers lock different files for one report.
Each report source or management lease acquisition uses one finite deadline across
the in-process mutex and OS lock. Its default belongs to
[`file_access`](../../src/psycheval/file_access.py); expiry raises
`FileLeaseTimeout` before entering the protected operation. The API returns a
retryable 409 conflict for this contention. If deletion has already committed
before a later lease expires, the existing committed-deletion error still applies.
The deadline bounds lock waiting, not the mutation after acquisition; disconnecting
an HTTP caller does not interrupt an accepted mutation midway.
The catalog writer uses the same non-following lease primitive with immediate
contention failure. Waiting for report management never holds the catalog writer:
first publication clears stale management before acquiring it, and deletion clears
management after releasing it, while retaining the source lease throughout.
Report association and archival edits, and imported-package deletion, use only
their report management lease without acquiring the catalog writer. The existing
catalog-loading admission guard still applies.
Storage enumeration includes archived packages;
Home and report queries select their presentation state explicitly.
Archival hides a report from the default library and Home's Reports column,
but does not prevent direct preview, source-detail reads, or Copilot context reads.
Replacing canonical content preserves archival state. Creating a canonical body
after its deletion clears any management state left by interrupted cleanup before
publishing the new body. Markdown import, snapshot annotations and copied Trial
sidecars all use the EvaluationReports writer for this rule. Snapshot and sidecar
ingestion can run inside a catalog operation, so their report leases fail immediately
on contention instead of waiting while holding the catalog writer.
Association metadata is validated before publication. An unreadable canonical
association file marks only that report's manual associations unavailable; its
original source and report body remain readable. Such metadata cannot be overwritten
through association or archival editing until repaired. Missing sources retain their association
files so temporary unavailability cannot erase manual links.
Imported packages with missing or unreadable state also retain their safe body
preview, but reject association and archival edits until repaired.
Damaged packages under safe report directories retain their stable identities in
the library for deletion. Missing or invalid layout uses unavailable metadata;
oversized bodies remain listed but cannot be previewed. Package-directory links
are never admitted through this fallback.
When management metadata is unreadable, its archival state is unknown. The
library projects `archived=false` and unavailable associations, keeping the report
discoverable in Active and All for repair or deletion. This fallback does not
rewrite metadata; repairing it restores the retained archival state.

Administrators may permanently delete either report kind. EvaluationReports owns
canonical deletion and serializes it with publication and Markdown import using
the source lock before the catalog writer lease. It revalidates the target and
removes only the canonical regular `analysis.md`, reconciles the catalog, then
clears that report's manual associations and archival metadata. MultiStep phases
share the parent deletion. Imported deletion removes only the workspace package.
An imported package with a valid ID may be deleted even if its state, body size,
or file layout is invalid; deletion never follows a package-directory symlink.
Neither operation removes sessions, Trial evidence, or the imported original file.
Deletion accepts damaged management metadata without overwriting it. A report
published after deletion starts unarchived, with no previous manual associations.
Failures after removing the body report the committed deletion separately from
metadata cleanup and catalog reconciliation, so clients can refresh accurately.
The deleted report's catalog row is discarded before cleanup and full
reconciliation, so either failure cannot restore it to the library. Discarding a
committed projection advances its catalog generation in the same transaction,
including when subsequent cleanup or reconciliation fails.
Report presence participates in source fingerprints even when Harbor evidence is
unreadable, so adding, changing, or removing the body invalidates cached projections.
Imported deletion first detaches the package into a hidden `reports/.delete-*`
directory, then removes that directory. If removal fails, the report stays absent
from the library and the API reports a committed failure; the detached files remain
on disk. After stopping serve and releasing file handles, an administrator can
remove the matching directory within this workspace's `reports/` directory.
The server does not automatically retry or collect these detached packages.

Dataset identity is its registration ID. Managed Job identity is its run ID;
external Harbor Job identity includes both mount ID and Job name. A managed run
and a mounted Job are merged only when they identify the same actual output
directory. Dataset targets include registrations without Trials; managed Job
targets include runs without results. External Jobs come from the complete source
catalog. Removed targets remain visible as unavailable associations until explicitly
removed; new associations must resolve to available targets.

The report-library HTTP interface uses typed `{kind, key}` association references.
Session keys are catalog source keys; Dataset keys are registration IDs; Job keys
are `managed:<run-id>` or `harbor:<mount-id>/<job-name>`. Missing session references
retain an opaque key so they can be removed without exposing source paths.
`GET /api/report-library` accepts `state=active|archived|all` (default `active`),
`page`, `page_size`, `search`, and repeatable
`kind`, `dataset`, and `job` filters (`kind=unassociated` selects reports
without associations). The default ordering is descending update time, with report
reference as a stable tie breaker. `GET /api/report-library/targets` accepts a
`kind`, `search`, `page`, and `page_size`. Both queries cap pages at 100 items and
clamp the requested page to the available range after filtering. Unknown association
kinds are rejected; Dataset and Job IDs may refer to unavailable retained links.
`PUT /api/report-library/{report_ref}/bindings` replaces the manual `bindings` list;
canonical report session bindings cannot be edited through this endpoint.
`PUT /api/report-library/{report_ref}/state` sets the strict boolean `archived`
and returns updated metadata. Repeating the same state is idempotent.
`POST /api/reports` imports a server `path` with an optional `bindings` list.
Its Location points to `GET /api/report-library/{report_ref}`, which returns metadata;
the `/preview` and `/reader` suffixes provide the sandboxed document and standalone
reader. `DELETE /api/report-library/{report_ref}` deletes either kind and returns
204, or 404 for a missing report. Committed deletion failures return a Problem
with `committed`, `metadata_cleared`, and `catalog_reconciled` flags.
Deletion responses, including committed failures, declare `X-Peval-Invalidations`:
`reports` and, for canonical content, `catalog`. The catalog domain also
invalidates the selected source's cached detail. Clients
invalidate from this declaration rather than the report reference's spelling.
For imported packages, `metadata_cleared` means detached from the active report
library; `catalog_reconciled` is true because no catalog projection requires
reconciliation. Detached tombstones may still require filesystem cleanup.
`GET /api/reports` supplies Home's unarchived direct-session package projection.

Report-page Dataset and Job filters include both manual associations and ownership
derived from associated sessions. Associations retain their origin and are deduplicated
per target. Selected values within a filter are alternatives; different filters
intersect. Search matches report names and association labels, not report bodies.
All matching metadata is combined before pagination. These broader associations
do not add reports to a session's Leaderboard Reports column: that column continues
to show only directly attached imported reports.

Strict imports accept ATIF 1.7 and 1.8 without modification. Audio content is
valid in 1.8 only; its references and metadata survive projection and export.
Audio is shown as an identified media reference, without automatic playback or
transcription. Adapter conversion emits canonical 1.8.

### Agent steps

The builtin agent_steps metric consumes a nonnegative safe JSON integer
final_metrics.extra.total_agent_steps, including zero. When absent it counts only
the current trajectory's source=agent steps; total_turns is never consulted.
Whole numeric values such as 7.0 have the same meaning as 7. Values outside
JavaScript's safe integer range are invalid, keeping catalog and browser reads
consistent. An invalid explicit value is diagnosed and remains unknown. No trajectory means
unknown; an empty valid trajectory means zero. Native conversion always writes the
field: assistant/agent records count, Claude synthetic records do not, and children
count separately. Total steps counts every ATIF step; source events counts native
input events. These are distinct units. Both total_agent_steps and the retired total_turns/turns keys are reserved from
custom-metric discovery. Configuration rejects aliases for all reserved extra
keys, including agent_steps, total_agent_steps, turns and total_turns; custom
metrics must use distinct names.
Rebuilding derived catalogs never rewrites source evidence.

Hermes retained-session and export totals remain root metrics with extra.usage_scope=session;
conversion does not assign them to the first message or replace them with partial
per-message sums. Missing session-total fields remain unknown even when some
messages have measurements. Per-message usage is projected only when actually
present. Session exports accept a JSON object with a messages array, including
pretty-printed JSON, or native message JSONL with an explicit session identity.
Malformed JSONL records fail conversion rather than silently dropping evidence.
