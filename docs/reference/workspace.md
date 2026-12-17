# Evaluation Workspace Reference

Home defaults to complete-family metric scope, with a root-session switch.
The Leaderboard toolbar orders Refresh, Columns, View, Actions, and Export.
View owns metric scope, the active/archived switch, Save view, and the Saved
Views sidebar toggle. Actions owns report attachment, archive/activate, and
deletion, with existing permissions and selection requirements. Menus share
outside-click dismissal and Escape focus restoration. Toolbar menu buttons omit
decorative dropdown arrows. Summary's Comparison
groups selector precedes Metrics and controls its table, charts, and exports.
Radar tooltips stay within the chart viewport, including when the chart is resized.
Sorting, summaries, detail values and exports share the selection. Active
Duration is explicitly source-scoped. Selecting a child changes session detail,
not evaluation identity or score. Family timelines group by session and leave
incomparable clocks unaligned. Missing members and partial coverage stay visible.
Long waterfalls use a bounded canvas and a vertical stage window; the detail
table remains paginated. Hidden stages retain their original time coordinates.
Leaderboard and trajectory model labels show the model component of DSH's
encoded provider/model ID. Retained IDs, run configuration and filter values
remain unchanged.


Workspace close buttons show a × icon. The tooltip and accessible name use the
active language and identify the main detail when closing that pane.

Metric cells retain concise accessible value names. Measurement explanations are
available as hover descriptions; metric selection exposes a compact, visible
coverage summary associated with its focusable checkbox. Per-group provenance
stays in that group's metric cells instead of being repeated in the selector.

Workspace data tables share a bounded viewport for both scroll directions and
an opaque sticky column header without gaps at the viewport edge. The table owns
scrolling, including offscreen cell descriptions. Restoring the list after a
comparison keeps horizontal scrolling inside the table. Surrounding panels
supply spacing and optional compact height limits.
Columns size adaptively to their full header controls (title, sort, and filter
state) and visible content without header truncation or per-column fixed
minimums; body cells of potentially long text, list, identity, path, or markup
types cap width cleanly with full hover text, while numeric, timestamp, and
status cells remain untruncated.
Rows share hover, selection, focus, and activation behavior. Content tables retain
their reading semantics and full text. Sorting, filtering, editing, and pagination
remain capabilities supplied by each table's domain.
Inline editors close after a successful or unchanged edit, before the table
refreshes. Leaving a cell keeps focus on the newly selected control. A failed
save keeps the draft editable for correction or retry.
Metric shading derives its range once per column and render; filtering and
editing do not retain stale ranges between renders.

Shared table-column filter menus use the browser top layer to avoid scroll-container
clipping, with trigger-anchored positioning when Popover is unavailable. Their
title and Clear/Apply actions stay visible at the top. Only the option list scrolls
within the menu's height limit; pointer
and keyboard navigation use the same list and preserve the filtering workflow.
Only one shared table-column filter menu may be open across the workspace.
Opening another closes the previous menu and discards its unapplied draft while
retaining applied filters. Escape closes the menu and returns focus to its trigger.
Local tables derive each column's available filter options from their currently
visible rows (after search and active filters), independently of Home
initialization and catalog facets; the paginated Leaderboard uses server facets
computed over the current query's matching rows (after search, Saved Views, and
active column filters) across all pages. Already-selected filter values remain
listed and active-filtered columns remain visible so filters can always be
adjusted or cleared.

Numeric column filters accept a single expression over `x`, the column value.
Use `x>9.3` for a comparison, `0.5<x<=1` for an interval, `x=null` for missing
values and `x!=null` for measured values (including zero). Numeric comparisons
support `=`, `!=`, `<`, `<=`, `>` and `>=`. Either end of an interval can be
inclusive. Bounds use the displayed input unit (percentages for ratios and
seconds for durations) and comparisons use the underlying, unrounded values.
An empty expression clears the numeric condition on Apply. Invalid expressions
leave the applied filter intact.

Leaderboard Summary accepts ordered grouping fields, initially Agent. Apply commits
the field selection, clears comparison-group selection and opens the table when
entering multi-field grouping. Each observed group occupies one row, with separate
dimension columns, Trials and the selected metrics in order. A shared statistic
control updates table and chart values. Partial measurements show measured/total
coverage. Saved Views retain their ordered grouping and use Mean.

Summary filters compare aggregated values. In a mixed-metric
summary, choose a metric before comparing its count or statistics. Charts and
summary exports use the matching groups. Leaderboard and Saved View groups retain all selected metrics when a metric predicate matches. All active statistical
predicates must reference the same selected metric. Summary controls identify
active filters and allow clearing them with the table collapsed. Saved View card
filters apply while its summary table is open and clear on collapse. The underlying Trial
or Task table retains its own filters.

The Psycheval workspace organizes retained sources, overlays, reports, Saved Views,
Harbor mounts, and browser presentation without taking ownership of source
evidence.

The shared header and main content fill the available viewport width across
Home, Datasets, Jobs, Reports, and Configuration. They retain the page gutters
and adapt to open sidebars. Changes in page height reserve scrollbar space without shifting it.

## Dataset and Job tables

Datasets owns the Dataset registry above its Tasks table. Refresh belongs to the
Dataset registry header and checks the Dataset and Task inventory. Sync manifest
is a separate administrator write that synchronizes `dataset.toml`.
Dataset rows include Task, Rule, Rubric, and Scoring item totals over their active
Tasks, independently of the lower Task table's filters. Empty Datasets have zero
totals; an unknown Task count makes its affected total unknown. Errors appear
beside Dataset names rather than in a Status column.
Datasets, Tasks, Jobs, and Leaderboard share Columns controls, including draft ordering,
visibility, Apply, cancellation, and Reset to auto. Automatic visibility follows
the complete filtered table result; blank Notes and zero Reports hide on Datasets,
built-in Task columns have their own visibility rules, custom Task columns appear
when populated or newly created, and zero scoring counts remain meaningful. Manual
visibility wins. Preferences belong to the workspace and table; selection
checkboxes are not business columns.
Jobs hides Harness and Mounts by default. Datasets, Agents and Models list each
distinct name in the cell. Each name is a separate filter option. A Job matches
any selected name within a column and all active column filters. The Job sidebar
shows the same three lists, last update and creation time above Trial progress,
independently of the visible columns and the current page of results.
Jobs keeps Refresh and Columns in the toolbar. For administrators, View contains
Show archived, and Actions contains Harbor mounts, Archive selected and Restore
selected. Archive and restore act on the eligible checked rows.
Selecting the Trials count opens the Job's Leaderboard rule. Administrators can
include or exclude root Trials by Dataset, Agent, Model, Task, result and score.
Choices in one field are alternatives and all configured fields must match.
The preview counts matching visibility across the whole Job. Saving affects
the workspace Leaderboard, including its summaries and exports, and applies to
future Trials. A selected-Trial JSON export reads a committed catalog snapshot and
reports excluded selections by key so a partial export cannot pass unnoticed.
Mount aliases and step rows of one physical Trial share the same
visibility decision, including when a Dataset is identified through one alias. The Jobs count and detail
continue to include the complete Job. Guests can inspect and preview rules.
Tasks places archived visibility and scoring-item
flattening in View; Task creation, custom column creation, manifest
synchronization, archive, and deletion in Actions, preserving permissions and
disabled states. Export remains separate.
Selecting a Task opens the shared resizable right sidebar; closing it returns
focus to the selected row.
On Home and Datasets, **Open in main area** opens the current Trial or Task detail
beside the sidebar. The list and the named main detail have separate tabs. The
list stays mounted and retains its scroll position. An explicitly opened Task file
that disappears is shown as unavailable. The main detail starts at the sidebar's
current position and keeps its own files, tabs, steps and scrolling as the
sidebar changes. Each page retains one main
detail during in-document navigation. Shared links and reloads restore the
sidebar location. Opening a main detail keeps the sidebar on the right at its
current width and reading position. The list and detail tabs share the space
to its left. On phones the readers share the available height, with the main
reader above the full-width sidebar. Each pane scrolls independently. Both readers support
authorized comments. The Datasets sidebar owns source edits and drafts; the
main reader shows the saved version. An inventory refresh closes a pinned Task
that was removed or archived. The main Trial reader can inspect recorded Judge
prompts; the Trial sidebar also supports running the Judge.

File drafts survive page navigation, and replacing a dirty Task requires the
existing discard confirmation. Jobs uses the same Task table vocabulary, with
checkbox selection for the run draft independent of the selected detail row.
Selecting a Dataset filters the Tasks table; clearing that selection restores
all Tasks. Batch-management selection is independent of row activation. Jobs
shows Job details in the same right sidebar and Task details as read-only.
Mounted Jobs with a start record but no end record display an unfinished native
state; this does not prove their process is running. Only active managed workers
trigger automatic polling. Refresh reads updated mounted Job records.
If refresh associates the selected directory with a managed run, the sidebar
switches to managed details and logs without requiring another selection.
Page navigation preserves drafts, filters and selection.
Job pagination advances once per action. Switching between managed and mounted
Jobs replaces the detail content even when the managed result has not changed.
Dataset browsing remains available if administrator configuration cannot load;
management controls require a successfully loaded configuration revision.

Jobs lists individual retained Jobs above the new-run composer. Mount controls
live in an administrator-only panel opened from that table's upper-right actions.
Dataset registration controls likewise live above the Dataset table, not on
Configuration. Guests can read tables, counts, notes and associated reports;
editing, registration and Job archive/restore controls are administrator-only.
Dataset and mount cell edits preserve their draft on a revision conflict and
show the current saved configuration when available. An explicit retry combines
the edited field with the latest untouched fields; cancelling reloads the saved
view. Mount renaming retains row selection and keyboard focus through reconciliation.
Dataset rows show active Task counts; Job rows show root Trial counts (not
multi-step projections). Note cells support double-click and keyboard editing.
Reports cells link to the Reports page filtered to the corresponding association.
Archive hides a Job's Trials from discovery and all Home calculations; the Jobs
table can show archived Jobs for restoration. Retained files are never deleted.
Archived counts are the last count captured at archive time, not a fresh scan.
Only ended Jobs may be archived: managed worker terminal state or an external
Job's native completion record must establish that execution has ended. Unknown
or active state disables archival with an explanation. Guests see active Jobs;
administrators can include archived Jobs and restore them.
Guest column definitions and column pickers omit management checkboxes, source
paths, mount relationships and archive controls. Notes remain read-only and report
links remain available. Run-draft Task checkboxes remain available to guests for
configuration preview. Report counts include active reports, deduplicating manual
and session-derived associations; links open the corresponding Reports filter.
Storage and concurrency follow [collection overlays](state-and-data.md#collection-overlays).

### Task scoring inventory

The Dataset Tasks table shows Task keywords as Tags, the first declared step's
Instruction (or the single-step instruction), Rules, Rubrics, and Scoring items.
Skills and Files show counts; Prepare shows whether a Task input preparation
script is present. Skills counts statically locatable Task-supplied Skill packages,
excluding Job injection and ambient Skills. Files counts static input attachments
from native `environment/data/` or a WorkBuddy workspace archive, excluding the
declared Skills tree. It does not predict files generated by preparation.
Prepare describes native `environment/prepare.py`, not verifier preparation hooks.
Unresolvable or unreadable resources are unknown rather than zero. Resource cells
open the Task sidebar at their files or a read-only resource list; archives are
listed without extraction. Task exports and flattened scoring rows retain these
Task-level facts. View toggles and Actions use the shared Leaderboard menu rows.
Instruction cells render a bounded excerpt and expose the complete text on hover
or keyboard focus. Search and exports retain the complete instruction.
Package identity, validation status, and diagnostics belong to the Task sidebar.
Jobs retains its run-selection table.

Ordinary Harbor rule counts use the verifier's declared scoring plan, including
custom checks. Rubric counts describe the Task's declarations independently of
whether a run enables the Judge. Multi-step Tasks sum each step's effective
configuration: step tests replace shared files, and shared items used by several
steps count once per step. Missing scoring files contribute zero; unreadable or
invalid configurations leave the affected counts unknown.

WorkBuddy Office Rubrics come from its extended Judge metadata, with bounded
source size, expanded metadata size, and Rubric count. This reader preserves
extensions without applying the ordinary Judge's execution schema. Its deterministic
checks are generated during evaluation and are not inferred from Python source
or represented as one rule. Their count is initially blank. Administrators can
double-click or keyboard-edit the Rules cell to save a nonnegative integer;
clearing it removes the value. These counts are workspace configuration, even
when the Dataset itself is read-only. Guests can read them. Manually supplied
values are identified as such. A Task total is unknown until both counts are known.

Clicking Rules selects the first effective `grader.json`; clicking Rubrics or
Scoring items selects the first effective `judge.yaml`. Missing files fall back
to the Task's default Instruction. Flatten scoring items replaces the count
columns with step, ID, type, question, pass/fail criteria, scope limits, and
artifact references. Filter Type to show rule rows, Rubric rows, or both.
Rule rows show their
[declared description](harbor-verifier.md#script-checks-and-weighted-scoring) in Question,
with a blank cell when omitted. Rows with no declared items retain their Task
context when Type is unfiltered. Selecting an item opens its actual source file.
The `grader.json` preview shows each description under its rule ID. The flattened
view discloses manual counts separately from the declared rows. Selection and
management remain Task-based.

Task Summary follows Dataset selection, search, and Task filters and deduplicates
Tasks by Dataset and Task identity. It groups by Overall, Dataset, Category,
Difficulty, Tags, or categorical and low-cardinality custom Task metadata columns
(`meta:<key>`, covering dropdown, boolean, list, and text columns with at most 24
distinct values). The Task table owns each row's stable Task identity and
preserves it when flattening scoring items. Category and Difficulty come from
Task configuration metadata; Tags come from Task keywords. Missing labels form a
distinct unset group. A Task
belongs to each of its distinct tags (or list-valued custom metadata items), once
per group; overlapping-group counts cannot be summed to obtain the number of
matching Tasks. Groups retain first-occurrence order.
Unknown values leave their group totals unknown with a missing-Task count; known
Rubric totals remain available.
With a Type filter, the summary includes each matching Task once and uses its
Task-level totals. Task exports follow the current mode,
visible business columns (including visible custom metadata columns), and filtered
row order rather than checkbox selection.
JSON preserves lists and native scalar types (keying custom columns under
`meta:<key>`); Excel writes decoded custom column headers, full text, and
multiline lists. Summary Excel
and chart PNG use the displayed grouping, comparison groups, and metric order.
Data exports resolve Task references against current inventory instead of trusting
client-supplied totals; PNG captures the displayed summary. Unknown values remain
null or blank in data exports. Archived
Tasks retain management controls but have no scoring view, export, or summary.

A nonempty editable table cell offers a bottom-right fill handle. Drag vertically
within the current filtered, sorted page. With the cell focused, Alt+Up or
Alt+Down starts a keyboard fill. Adjust the endpoint with Up or Down and
press Enter to apply or Escape to cancel. Read-only cells and repeated logical
targets are skipped without advancing the sequence. Numbers advance by one per
target downwards and decrease by one upwards. Unique IDs, names and registry
paths advance only a trailing decimal suffix, preserving its minimum width.
Other values copy in full. Zero and false are populated. Equal targets count
towards the sequence but need no write. Overwriting populated cells requires
one confirmation. Escape, loss of pointer capture or focus, and returning to
the starting cell cancel the drag.

Fill is opt-in for each editable column. A drag snapshots row identities,
values and edit guards. The preview counts replacements and shows known
conflicts. Invalid sequences and known uniqueness conflicts prevent submission.
One synchronous fill accepts up to 128 changed owners and 1,024 changed cells,
subject to the workspace JSON request limit. Larger selections must be narrowed
before submission. These limits do not apply to background operations.
Saved View edits check the original value of the edited field and retain
concurrent changes to other fields. Filters and grouping form one configuration.
Custom-column writes specify explicit targets in one column and granularity, with the same
permission and value checks as inline edits. Each Task file or Trial overlay
is updated once per fill, checking the Task revision or previous Trial cell
values. A write failure stops subsequent groups and reports completed, failed
and unattempted cells. Completed groups remain saved.

New custom columns offer Task (default) or scoring-item granularity. Item
columns appear in the flattened table and persist in native task.toml under
`[metadata.psycheval_scoring_items]`, indexed by the canonical scoring-item key.
Selecting scoring-item granularity opens the flattened table. Defaults target the
visible items or the items of selected Tasks. A batch accepts at most 100,000
Task or scoring-item positions in total and applies repeated item keys once. Clearing a cell
removes only that item's value. Column deletion also removes values for scoring
items that disappeared from editable Tasks. Unmatched or malformed item tables
appear in Task diagnostics. Item metadata belongs to the source package and
authored comments belong to the workspace overlay. The flattened table offers
both Task and scoring-item threads. An active Datasets page periodically checks
for comment writes from other clients and updates its readers and table. Item columns carry a scoring-item label in the table and spreadsheets, and
use `item-meta:<key>` in JSON exports. Task summaries aggregate Task-level dimensions.

Custom Task columns persist per-Task values directly under `[metadata]` in each
native Task's `task.toml` using format-preserving `tomlkit` updates validated
against Harbor's `TaskConfig` before atomic replacement. Reserved `[metadata]`
keys (`category`, `difficulty`, `source_case`, and `psycheval_scoring_items`)
are excluded from custom columns. Column types (`text`, `enum` with dropdown options, `number`, `boolean`,
`list`), options, granularity, and annotator editability (`annotator_editable`,
defaulting to `false`) are shared workspace definitions. An open Datasets
page picks up definition changes on its next inventory status check. All users
see new empty columns in the applicable table and Columns control. Personal column
visibility and order still apply. Populated keys without a definition are discovered
from Task metadata with inferred types and remain administrator-only until an
administrator saves a shared definition enabling annotator edits. Creating a column with an
optional default value batch-writes only editable Tasks without overwriting
existing values; leaving the default blank displays an empty column whose values
persist when individual cells are edited. Inline cell edits require the Task's
current revision (`If-Match`). Metadata and manual rule-count responses include
the current Task and scoring-item comment threads. Cell edits preserve drafts on revision conflicts with a
current-value preview, and remove the key from `[metadata]` when cleared.
Deleting a custom column removes its shared definition and, when confirmed for
populated keys, batch-removes the key from editable Tasks' `task.toml`. Guests
and read-only WorkBuddy Datasets can read, filter, sort, group, and export custom
columns. Column definition management, bulk management operations, undefined
discovered columns, and complex TOML values remain administrator-only; annotators
may inline-edit, clear or drag-fill cells on writable native Harbor Datasets only
for custom columns whose shared definition enables `annotator_editable` for that
exact `(key, granularity)` pair, validated server-side against the column's
declared type and dropdown options, and receiving path-safe Task projections
without administrator operation links.

Task and Leaderboard summaries share comparison-group and metric
selectors, table disclosure, bar presentation, and image export primitives.
Controls have accessible group names without visible labels above their buttons.
Task Summary starts grouped by Dataset with all groups and its four total metrics
selected, the table collapsed, and horizontal bars visible. The Metrics control
also offers custom Number, Boolean, Dropdown and List columns with their current
types. These columns start unchecked. Restore defaults selects the four built-in
metrics. Task-level columns aggregate once per matching Task. Scoring-item
columns aggregate the declared items of those Tasks. Number columns sum known
numbers and Boolean columns count true values. Dropdown and List columns show
counts for each option, counting repeated list entries once per owner. An empty
or incompatible value contributes no measurement. Summary exports support up to
256 distinct custom metrics. Options of one column share its metric allowance. Each metric has its
own scale. Unknown totals display `-` in the table and charts, with a key on the
bar chart. Hover hints and accessible descriptions give the missing-Task count
for each unknown built-in total.
The chart control also offers pie charts, one per selected metric. Slices show
each selected group's share of known positive totals; zero and unknown groups
remain in the legend without fabricated slices. Percentages describe group
memberships when grouping by overlapping tags. Pie PNG exports use the same
selection and legend as the chart.
Overall has no comparison chart. Changing grouping selects all groups; presentation
choices survive in-document navigation. Task Summary has no distribution-statistic
selector or radar chart. Empty group/metric selections disable the affected exports.
Summary and waterfall PNG exports use one conservative canvas resource budget
and check allocation before encoding. Summary images retain their fixed pixel
density; waterfalls can reduce density while retaining every stage and readable
text. Oversized exports fail without truncating content.

Task `judge.yaml` and `grader.json` files open as structured previews with a
source toggle. WorkBuddy previews retain extended metadata. Previewing a draft
parses that draft without saving it; parse errors retain the editable source.
Draft preview also accepts a new, contained scoring-file path without creating it.
Browsing, counting, and previewing never import Dataset plugins or run Task
preparation, grading scripts, or model calls.

The Datasets Task detail has a Task comments thread above the files. The ordinary
Tasks table offers a Task comments preview, status filter, and full JSON and
Excel exports. Both readers and the table reflect changes to the same Task.
Task comments use the [workspace comment rules](state-and-data.md).

Both the flattened Tasks table and structured `grader.json`/`judge.yaml` previews
(shared by the Datasets Task sidebar and the Home Trial sidebar's Task tab)
expose per-item plain-text scoring-item comments with author IDs and timestamps.
Flattened table rows show a compact preview, count, commented/uncommented filter,
and modal CRUD trigger; non-flattened Tasks show a Task-level scoring comment
count column (visible by default for administrators/annotators or when populated)
with the same commented/uncommented filter. On Home, the Leaderboard `Comments`
column and the Trial sidebar's Verification panel (or Trajectory panel for
non-Harbor Trials) expose whole-Trial comments CRUD, commented/uncommented
filtering (including Saved Views and shared links), search, and spreadsheet export;
for administrators and annotators the column defaults to visible when rows exist,
while guests see it automatically when comments are present. Comment threads keep
the text composer collapsed behind the Add comment button until clicked.

Home can flatten the Leaderboard by recorded scoring result. Each row opens
the corresponding Verification result and exposes its own comment thread and
review columns. A Trial with no results retains one empty row. The ordinary
table shows the total number of item comments. Verification defers review
column refreshes while another cell in the same result has an open draft,
then displays the latest values when editing ends.
The catalog indexes result rows by Trial and position and includes their text in the Trial search index. Unreadable annotations show a warning in Verification. Flattened results with equal sort values retain their recorded order within each Trial. Item predicates apply together
to one result. Summaries count each matching source once. Saved View predicates,
shared locations and spreadsheet exports use the same query across pages. The
save dialog and the saved configuration show numeric conditions in the filter
editor's units and identify the granularity of review-column conditions.
A Saved View referencing a removed review column matches no rows and is flagged in the summary list.
Leaderboard Excel exports retain text exceeding one cell (32,767 UTF-16 units) in numbered parts on
the Long text worksheet, identified by the originating row and column. Explicit
scoring-item columns require a flattened export. Selected JSON exports include
Trial and scoring-item reviews and column definitions for every source type.
Administrators manage Trial and scoring-item columns and may fill empty cells
for selected rows or the matching query across pages, up to 100,000 targets
per fill. Review filters accept up to 128 keys and 4,096 values in total,
with at most 65,536 characters per value and 1,048,576 characters overall.

The catalog generation guards the initial selection. Multi-batch fills run in
the background against that fixed selection. Each batch rechecks the column,
source identities and scoring targets. Changes to other Trials do not interrupt
the fill. An interrupted fill reports the committed changes, source failures
and remaining sources. Reopen the column to fill remaining empty cells.
Existing values are preserved. Column removal clears indexed values in bounded
batches and rechecks for concurrent edits before deleting the definition.

An import, a fill and a column removal may prepare concurrently. Only one
operation of each kind can run at once. Their commits share the catalog
writer. Shutdown stops these workers at progress or batch boundaries and
retains published batches.
Failed clears leave the column available for retry. Detached sources retain
their overlays. Deleted column IDs are never reused. In the flattened table,
a selected row targets its exact result for item columns and its source once
for Trial columns. The trajectory overview selects visible results for a Trial.
Deselecting that Trial clears all its selected results, including other pages. Annotators may edit and drag-fill cells
only when the definition permits it. See the [annotation storage
contract](state-and-data.md#annotation-comments).

The service persists Task inventory and Dataset aggregates in a disposable
workspace cache. Startup checks sources in the background while returning the
last valid snapshot; without one, the page shows loading. Refresh starts a shared
incremental check. Unchanged file identities, sizes, and timestamps reuse parsed
projections; changed and missing inputs, resources, manual counts, and Dataset
configuration invalidate affected entries. Publication is atomic and older scans
cannot overwrite newer changes. Failed scans retain the last valid snapshot and
report an error. Workbench mutations invalidate in-flight observations and request
one background publication after the complete operation, including partial batch
failures; Task-scoped mutations update only the affected Task projections in an
existing Dataset snapshot without discovering newly written external sibling
Task directories until an explicit Refresh or Dataset registration change.
Task discovery never runs synchronously under the catalog writer lease.
Unchanged Dataset snapshots remain available when another registration changes.
Inventory rows carry resource counts; resource lists load with selected Task detail.
Projection hits are read-only. Publication prunes cached projections to the count
and UTF-8 value-byte limits, keeping the latest timestamps first and resolving
ties by insertion order. A bounded scan reuses one guarded SQLite connection
with WAL; closing the scan releases its file handles. Cache paths are checked when
opening the connection, and Task paths are revalidated on every projection lookup.
Guests may request the same cache-only Refresh as administrators; concurrent
requests share the active scan and cannot queue redundant scans. Source writes
and Sync manifest remain administrator-only.
The page observes lightweight progress only while active and checking, retains
filters, selection, scroll and dirty drafts when results arrive, keeps an open
Task detail sidebar undisturbed while the selected Task's revision and
workspace-derived scoring or conflict state are unchanged (syncing scoring-item
comments in place, or retaining unsaved edits), skips unchanged table updates,
preserves focused search inputs in place, and defers DOM replacement while
menus, filter popups, or inline editors are active. Task detail reads
only the selected Task. File reads, exports, and writes revalidate current paths
and revisions; the cache is never a write precondition authority.
Checking and stale snapshots remain visibly identified. A transient status-read
failure retries once; subsequent failure offers Check again without discarding
the retained table or drafts. Inventory ETags identify the returned representation;
configuration write preconditions come from the configuration resource.

## Configuration ownership

An initialized root contains `peval.toml`. The CLI discovers it through explicit
`-r`/`--root`, the current directory and its parents, or `PEVAL_ROOT`; there is
no separate config-file option. Workspace configuration is strict: unknown
Psycheval-owned fields, removed defaults, invalid types, duplicate identities,
and dangling Dataset references fail before any command or mutation runs.

WorkBuddy Dataset registrations may carry `task_rule_counts`, a mapping from
Task directory names to manually supplied nonnegative rule counts. Absence means
unknown, not zero. Counts follow Dataset renaming, are removed with registration,
and are cleared when the registration changes to a different source path.
Other configuration edits preserve them. Writes use the configuration revision
guard; they never alter the external Dataset. Counts for absent Tasks are ignored
by the current inventory. WorkBuddy Task rename, archive, and restore remain
unavailable because external Dataset sources are read-only. Count mappings use a
TOML subtable with one Task per line. A cell edit keeps its starting configuration
version; after a successful save or explicit conflict retry it uses the returned
version. Waiting for an earlier write is bounded and retains the input on failure.

Plain `peval init` creates or validates only the workspace configuration and log
directory. `peval init --skill <skill-dir>` additionally validates one local
Agent Skill, using the Skill directory name and matching `SKILL.md` frontmatter,
then stages and installs it at `.agents/skills/<name>/`. A relative Skill path is
resolved from the command's current directory, not from the workspace root.
Explicit installations in one workspace are serialized. Every installation
replaces the complete same-name destination, including local edits and stale
files; a caught replacement failure restores the prior destination, and a later
explicit installation recovers a uniquely identifiable backup left by an
interrupted replacement. No managed manifest or revision guard is created.
Serialization uses the persistent `.agents/skills/.peval-install.lock`
coordination file; it is not Skill ownership metadata and does not affect the
installed tree.
Invalid, linked, special-file, or source/destination-overlapping Skill trees
fail before workspace initialization writes.

The Psycheval CLI owns top-level workspace presentation, `[adapters.*]`,
`[[acp.agents]]`, `[[harbor.datasets]]`, and `[[harbor.mounts]]`. Each Dataset
registration has a resolved format: `harbor` for immediate-child Task
directories or `workbuddy.v1` for a validated WorkBuddy bundle. `psycheval.harbor` owns
`[harbor.host]`; each parser accepts the sibling section without copying its
semantics. Applications can pass a selected file to Harbor's explicit
host-settings parser; the [host contract](harbor.md#host-configuration) owns
workspace allocation and Job configuration precedence.
WorkBuddy preparation uses the Python interface and does not discover workspace
settings or register a Jobs mount. Applications pass parsed Host settings
explicitly and use the existing workspace mount controls to associate the
Harbor `JobConfig.jobs_dir`. Host settings are applied only to Host Jobs.

`[adapters.claude].default_session_root` selects the retained-session lookup root
and defaults to `~/.claude/projects/`, including in an existing configuration
that omits the field. Relative overrides resolve against the defining
`peval.toml`; `~` expands to the user's home. Lookup scope and ambiguity rules
belong to the [input contract](cli.md#inputs-and-adapters).
Adapter path preferences shorten paths beneath the native home to `~` when
writing configuration. Other Windows drive and UNC paths retain their spelling.
When resolving paths on native Windows, configuration and server paths are
normalized to native absolute form even if the target does not exist yet.
Lexical resolution preserves symbolic links; physical resolution follows an
existing target. Non-Windows hosts preserve unmapped Windows path spelling and
never bind it to a coincidentally named relative entry under the current directory.

Dataset and mount paths may be relative to the config. Mounts name explicit
Harbor Jobs roots and ordered Dataset IDs; there is no implicit Jobs discovery.
Harbor evidence and registered Dataset files remain read-only to source/catalog
operations except explicit administrator Dataset workbench mutations.
Dataset registration and mount configuration share one revisioned configuration
snapshot. HTTP reads expose its strong ETag and writes require `If-Match` so a
stale browser cannot overwrite a newer file. Unregister is atomic across the
requested Dataset IDs, preserves their
directories, and fails if any requested ID is still mounted. Task archive,
restore, rename, and permanent deletion do not rewrite `dataset.toml`; manifest
contents change only through explicit synchronization.
WorkBuddy registrations expose their manifest metadata and nested Tasks in the
same inventory, but the entire Dataset workbench is read-only: Task creation,
rename, archive, restore, deletion, file writes, and manifest synchronization are
rejected at the server boundary. A Dataset selected through a symlink is stored
as its strict physical directory; hand-authored configured paths still reject
symlink traversal. Each Task file entry separates preview capability (`preview_kind`: `text`,
`image`, `svg`, `html`, or `null`) from editability: regular UTF-8 files within
the text-size limit can be previewed (and edited when writable), raster and
animated images (`.png`, `.apng`, `.gif`, `.webp`, `.jpg`, `.jpeg`, `.avif`,
`.bmp`, `.ico`) within the media limit preview read-only, and `.svg` / `.html`
/ `.htm` files open in visual preview with a Raw toggle (preserving text
editing when permitted). Binary and oversized files expose metadata only.
Clients enable editing only when both the file and the current view permit it.
The Home, Jobs, and Dataset Task browsers share the Verification browser's
Markdown, image (including animated), SVG, and sandboxed web-page previews:
complete `.md` and `.markdown` files open rendered with a Raw toggle; `.svg`
files render safely with script execution disabled over read-only raw routes
that emit no cross-origin read grants; `.html` and `.htm` files render inside a
`sandbox="allow-scripts"` iframe over short-lived, unguessable, directory-scoped
preview URLs (`/api/media-preview/{token}/{path}`) minted inside the same-origin
file-tree response. Those scoped preview routes revalidate current files on
every request, forbid escaping the HTML file's directory (and block `tests/`
from Task-root previews unless the HTML itself lives under `tests/`), and emit
credential-less `Access-Control-Allow-Origin: null` with `Vary: Origin` only
when requested from an opaque `null` origin so sibling ES modules and
subresources load without exposing raw APIs to third-party sites or unrelated
files. Image, SVG, and web-page previews provide an Expand control that opens
an in-page full-viewport modal with Escape/backdrop dismissal, focus
restoration, and replay/reload controls. Task editing uses the raw view and
preserves drafts when switching views; embedded HTML inside Markdown remains
literal text. Administrators configure sidebar file downloads per role in
Configuration → Access control. The workspace defaults enable administrators
and annotators and disable guests. The `[file_downloads]` table in `peval.toml`
stores these role settings. The same permission governs individual
files, retained Judge prompt attachments and ZIP archives and is checked for
every download request. Raw preview URLs serve visual media and supported web
assets. Text files use bounded text previews. Each file
may contain up to 32 MiB, and the archive may contain up to 256 MiB of
uncompressed files and up to 10,000 entries. Each server handles up to two
concurrent archive transfers. The archive preserves the saved file tree and fails as a
whole if a member cannot be read or a size limit is exceeded. Task downloads
use the registered Task's saved files, including metadata-only binary files.
The Task detail ETag validates the role-specific response. Renames can use
that ETag or the Task revision from the inventory.
For direct localhost administrator sessions, the Verification
and Task file preview headers offer a Reveal in file manager action for the
currently selected file (including images and metadata-only binary files).
The server enforces administrator access, same-origin JSON guards, a direct
loopback peer and `localhost`/loopback `Host` without forwarding headers, and
domain containment checks before invoking the host file manager; non-local or
guest requests receive HTTP 403, and headless or unsupported hosts receive HTTP
503 without disclosing absolute paths in the response.
WorkBuddy inventory rows report registration identity without recursively
validating or hashing every Task tree. Opening a Task detail validates that
selected Task against its current files and exposes the resulting diagnostic
status; explicit Dataset registration and preparation remain the full-bundle
validation gates.
Mount removal is likewise atomic across the requested Mount IDs and preserves
the referenced Jobs directories. Dataset-to-Mount membership edits update the
Mount-owned `dataset_ids`; adding a Dataset through the reverse Dataset view
appends it after that Mount's existing evidence lookup order.

ACP agents form an executable allowlist. Each entry names a path-safe identity,
display title, executable, and argument array. On Windows, serve resolves commands
without a directory component through its current PATH and PATHEXT at each
launch. The resolved executable is not written back to configuration; explicit
paths retain their native subprocess behavior. A command that cannot be found
fails the connection attempt and releases its reserved connection slot.
Serve passes the executable and argument array to the subprocess API in the
workspace root with the serve process environment. Psycheval does not construct
a shell command; Windows `.cmd` and `.bat` launchers run through the system batch
interpreter, so their arguments follow Windows batch syntax.
Each administrator WebSocket names only an Agent ID; serve resolves its array
from the current workspace configuration and gives that socket one child
process. The gateway transports bounded text frames and does not interpret or
retain ACP sessions. The vendored `pretty-aui` client first probes ACP v2 and
opens a fresh gateway connection for ACP v1 fallback when required.
Administrators may edit the allowlist through the separate configuration API.

Repository Markdown assets own the default ACP prompt text. The workspace
`prompts/` directory may contain a same-name Markdown file for any known asset;
that file is the workspace override. Removing an override restores the
repository default. English and Simplified Chinese variants are independent
assets and are all present in the catalog. A fresh Chinese workspace view uses
the Chinese evaluation-review asset and Chinese context recommendations; other
locales use the English counterparts. A valid saved selection remains selected
regardless of locale. Prompt writes are revision-checked, bounded UTF-8 text
mutations and do not modify evaluation evidence.

Configuration controls accept interaction after their event handlers are bound.
Copilot's Connect button stays disabled until the Agent catalog is available.

### Metric descriptions

Optional `[metrics."<ID>"]` entries describe values without changing them. IDs
and discovery belong to the [metric contract](state-and-data.md#numeric-metrics).
At most 128 entries are accepted. Each supports `label`, `unit`, and `direction`
(`higher`, `lower`, `neutral`). Built-in labels and directions may be overridden;
their units cannot be reinterpreted. Custom metrics default to ordinary numbers
and neutral direction. `ms`, `ratio`, and `USD` select duration, percentage and
currency formatting; other units are literal suffixes. No values are converted.
Invalid IDs, unknown built-in IDs, invalid fields and incompatible built-in units
fail validation. Valid custom IDs not observed yet remain pending with a diagnostic.

Default metric names and selections remain unchanged. Value hints show source,
calculation basis, scope, coverage and missing reasons from the
[measurement contract](state-and-data.md#numeric-metrics). Leaderboard values
with partial coverage carry a compact `*`; their cell hints retain the coverage
counts and provenance, and screen-reader text identifies partial coverage.
Unknown coverage appears only in cell hints. Missing cells and
all-empty metric choices also explain unavailable evidence. Decode TPS hints
identify contract-1 effective output throughput including retry waiting, while
explicitly preserving the recorded basis for legacy values. Summary hints
distinguish different sources with one basis from mixed bases/contract versions,
including old/new Tool Success Rate formulas and Trial counts. Hints do not
add a detail panel or suppress mixed numeric aggregates.

```toml
[metrics."atif.extra:energy_wh"]
label = "Energy"
unit = "Wh"
direction = "lower"

[metrics."reward:llm_score"]
label = "LLM Judge"
unit = "ratio"
direction = "higher"
```

### Display timezone

The optional top-level `timezone` in `peval.toml` accepts an IANA timezone name
(for example, `timezone = "Asia/Shanghai"`) or `UTC`. Names are matched without
regard to case and saved with the timezone database's spelling. The `Factory`
placeholder represents an unknown timezone and is rejected. If omitted, Serve resolves
the server's system local timezone with `tzlocal`; `zoneinfo` validates names and
retains daylight-saving rules. Unresolvable zones fail with an explicit
configuration hint. Timezone data is a declared runtime dependency.

Administrators can search for a display timezone in Configuration or select
server local time, which removes the field. The revisioned `/api/config` response
includes nullable `timezone` and resolved `effective_timezone`; PATCH accepts a
name or `null`, with the existing administrator, ETag and atomic-save rules.
HTML bootstrap includes the effective timezone for every visitor.

The workspace converts each timestamp to local time in the effective timezone
using the offset in effect at that instant. Visible text, tooltips, and
accessible labels omit the offset. Full timestamps use `YYYY-MM-DD HH:mm:ss.SSS`
and timeline clocks use `HH:mm:ss.SSS`.
Missing values display `-`. Invalid or timezone-less strings remain literal.
The setting leaves source data, sorting, durations, JSON/XLSX exports, and
Copilot chat timestamps unchanged.

Saving updates time nodes in all loaded pages of the current document without
reloading evaluation data or resetting navigation, filters, pagination, drafts,
or Copilot. Other browser documents read the new setting on full reload; manual
file changes require a service restart. There is no cross-client push.

## Browser input and feedback

Human-entered filesystem paths remove surrounding whitespace, one matching pair
of ASCII single or double quotes, and whitespace immediately inside that pair
before path resolution or identifier derivation. Remaining characters, including
spaces within a path, are literal; this is not shell parsing. Empty
quoted paths are invalid. Report imports use the same token normalization.
Source `path` inputs use LF or CRLF separators; other control characters and
Unicode line separators are rejected before token normalization. Empty and quoted-empty lines are
ignored consistently for batch selection and execution. Source `db` inputs use
non-POSIX shell token splitting before removing one quote pair per token.
Dataset and Jobs paths remain relative to the
configuration directory; source imports retain their workspace-relative rules.
This input convenience does not reinterpret hand-authored TOML, Task-relative
file paths, or ACP commands and argument arrays.

Action feedback belongs to its form, editor, or resource region. Field errors
use structured Problem Details pointers when available; other failures remain
at the form or action level. Failed submissions retain input. An unrelated
refresh, navigation, or an older request cannot clear a newer action's error.
Page loading, scan progress, source-mode text, and shell failures have their own
feedback scopes. Neutral page status stays inline without completion notifications. Notifications
outside the visible action region provide a summary and a return action without
automatically scrolling or taking focus. Errors and actionable notifications
expire automatically: ordinary and successful messages after five seconds,
errors after ten seconds. Feedback has no Close button. Expiry pauses while
hovered, focused, or the document is hidden, and restarts when reading resumes.
Pending operations remain visible until they settle. View, retry, and diagnostic
actions remain available during the message lifetime; retry suspends expiry.
Expiry releases feedback resources without discarding drafts or changing the
server operation's result. Independent actions retain independent lifetimes.
Home refresh progress and success appear beside the Leaderboard heading, without
a duplicate completion toast; failures use the ordinary transient error surface.
These rules do not replace Copilot's transcript-owned notices.

Input dialogs keep a failed draft open and prevent duplicate submissions.
Backdrop dismissal requires the same primary pointer to press and release on
the backdrop before its click. Dragging or selecting text from inside a dialog
to the backdrop does not dismiss it. Cancelled gestures and gestures interrupted
by closing, suspending, or reopening a dialog cannot dismiss it later.
Enter submits the primary action; destructive secondary actions require explicit
activation. Opening another dialog suspends an input dialog and preserves its
draft; closing the newer dialog returns to the suspended one.
Cancelling a suspended reference picker settles its action and removes it;
closing the newer dialog must not revive that cancelled picker.
Accepted writes followed by background reconciliation report those two phases
separately: reconciliation failure offers a refresh, not a repeated write.
Reading the displayed data again cannot turn a failed background operation into
a success. Read and refresh retries hold the same busy gate as the initial
observation; repeated activation cannot start overlapping retries.
An operation has one active observer per document. Replacing that observer,
disposing its feedback, or unloading the document stops its reads and timers.
Completing a source refresh invalidates the catalog again, independently of the
notification sent when the scan was accepted. The active page reloads affected
catalog data; inactive catalog views reload on their next activation. A reload waits
for any in-flight catalog request and preserves filters, sorting, and pagination.
Pages without catalog data only leave the affected views invalidated; scan success
does not imply that an inactive view has already loaded. Home rows, pagination
totals and controls, summaries, and category suggestions use the refreshed catalog.
Refresh failures remain retryable without submitting another scan, and refreshing
cannot clear a failed scan's result. If both the scan and the refresh fail, feedback
retains the scan diagnostics alongside the refresh error. Superseded or destroyed
page activations cannot publish stale failures. Page stale markers record read
state; the initiating operation owns its refresh-error feedback and retry.
Post-save refresh errors have one reporting owner. A failed retry retains its
Refresh action, and a successful retry clears that action's error.
Batch results retain failed items and their input; import forms reset only after
all items succeed. A failed operation-status read offers another read of the
same operation, never an automatic replay. Revision conflicts retain the draft
and expose the current saved configuration in the action's details;
prompt and file conflicts expose the current saved text in the error details
as a bounded preview for review before another explicit submission. Truncated
previews are labelled; the complete file remains available in the file editor.
A failed conflict refresh keeps
the original conflict visible. Task mutations do not discard edits made while
their request is pending.

Clearing feedback ends that action and releases its entry; another attempt
starts fresh feedback. Empty status containers are hidden. Filesystem path
tokens reject control characters after normalization, including source imports;
line breaks separating imported paths are not part of a path token.

## Catalog refresh

The Home Leaderboard's administrator-only Refresh action checks the entire
workspace, independently of the current query or page. It updates new, changed,
or damaged index entries rather than forcing every source to be read again.
Configuration ingestion has no separate Reload or Rescan action. Refresh does
not reload server configuration from disk.

Startup displays the last valid catalog immediately while checking sources in
the background. Without a valid cache, the table waits for the initial build.
Entering Home without an explicit source location leaves all rows unselected and
does not load a Trial's detail. Catalog refreshes, filtering, and pagination do
not choose a row automatically. User selection and explicit source links load
the requested Trial; refreshes preserve an existing selection while it remains
available, keep an open Trial detail sidebar undisturbed while the selected
Trial's `artifact_revision` is unchanged across pages, keep the current
Leaderboard Summary visible without blanking while a new generation's summary
loads for the same query scope, skip unchanged renders, preserve focused search
inputs in place, and defer table, overview, or summary DOM replacement while
menus, filter popups, or inline editors are active.
A separate progress region reports discovery counts, checked root
Trials against the discovered total, and index publication. A multi-step Trial
counts once, after all its entries have been processed. Unknown totals are not
shown as percentages. Assistive technology announces phase changes and can
read the current count on demand. Progress survives detail selection and independent action
feedback. Conflicting writes and duplicate refresh submissions remain disabled
from submission through operation completion and the resulting data refresh.
A Home page read that finds a scan in progress resumes status polling.

The internal read-only catalog-status resource reports generation, checking,
staleness, phase, counts, and errors without waiting for readiness or reading
evidence. Checking covers source reconciliation. An archive or delete reports
item progress through its operation until its reconciliation starts. Home observes
scan status every 250 milliseconds while checking instead of
repeatedly loading catalog pages. A locally initiated refresh supplies the same
status through its existing operation observer, avoiding a second polling loop.
Leaving Home stops that page's observation;
returning reads current status. Operation completion and generation changes
share one refresh owner, preserving filters, sorting, pagination, and detail
selection. A failed status read retries observation, never the refresh write.
Scan failure retains the last valid data and remains visible after read retries.
Administrators receive the operation ID of the current or most recent scan when
a manual refresh owns it. Guests receive progress and redacted errors without
the operation ID.

## Storage and identity

Saved View Markdown frontmatter owns the exact display name. Files use a fixed
length lowercase digest of that name, so distinct names remain distinct on
case-insensitive filesystems and accepted Unicode names fit filesystem component
limits. Reads verify that the name matches the file identity. A single-field
workspace view is normalized on read and written in the ordered format on its
next save. Browser storage upgrades its retained definitions on first load. Rename writes the
new identity before removing the old file; filters and notes remain editable.
If removing the old file fails, rename rolls back the new file and reports the
error. This two-file operation is not crash-atomic. Invalid or unsupported view
files remain untouched and produce a warning when omitted from listing.
Explicit overwrite or deletion by display name can recover a corrupt file at
that name's current storage identity without parsing its old contents. Linked
or non-regular targets remain rejected. Unsupported legacy storage layouts are
not migrated automatically.

Linked Trial references use
`harbor/<mount-id>/<job-name>/<trial-name>`. Workspace-authored Harbor overlays
contain only state, notes, and analysis. Catalog SQLite data, imported report
bodies, summaries, and render projections are rebuildable. Deleting a linked
source is unsupported; archive is the reversible hide operation.

Source keys remain stable across alias edits, queries, pages, state changes,
and report attachment. Mutations are generation-aware. Original databases,
trajectory inputs, and Harbor roots are never rewritten by report or catalog
rebuilds.
Catalog connections are closed even when connection initialization fails, before
any damaged cache files are removed for rebuilding.
Reconciliation reloads a source when its cached row is malformed, even when the
source fingerprint has not changed.
Wide timeline detail tables scroll within their own container; they do not
expand the workspace beyond the viewport on narrow screens.

In tables with a row action, a single pointer click on cell content opens the
row after a short delay. Two quick clicks on the same cell suppress navigation
and open its editor if one is available. A new pointer press cancels a pending
row action before release. In-cell buttons that open a detail sidebar use the
same pointer delay. Other controls and links retain their own interactions. Enter on a focused
editable cell opens its editor.
Focused rows support Enter and Space for their row action. On an editable Saved
View cell, Enter edits and Space navigates to its summary. Keyboard row actions
are immediate and do not consume keystrokes from nested controls.

## Access model

The Reports page uses one report table and a right-hand detail area with Preview
and Associations tabs. The table shows report name, format, associations, and update
time. Reports are searched and filtered by their associations without a source-type
column or filter. Administrators can import a server-side Markdown or HTML
file without selecting a session, then add associations independently. Guests can
browse and filter the same library but cannot import, delete, or change associations.
Import shows a waiting message while the native file chooser is open on the
server's desktop. The chooser stays above other windows while active; cancelling
clears the waiting message without showing a cancellation notice, leaves the
library unchanged, and makes import available again. Selection failures remain
visible and allow retry.
Report filters open one menu at a time. Clicking outside or pressing Escape closes
the menu without clearing selected filters; Escape returns focus to its trigger.
The existing UTF-8, 20 MiB import limit and sandboxed HTML reader apply.
Report selection, pagination, and refresh preserve per-report association drafts;
responses for an older selection or draft cannot overwrite newer edits.
If the selected report's metadata returns 404 on refresh, its detail closes and
the active selection is cleared. A late response for another report cannot clear
the current selection. Temporary read failures retain the selection for retry;
association drafts remain available if a missing report reappears.
Escape closes report details and restores focus to the selected report's button.
Page navigation closes details without moving focus back to the previous page.
Saving associations and deleting the same report are mutually exclusive; a failed
deletion keeps the report and its draft available for retry.
Canonical source associations are read-only, while imported reports may also change
their directly associated sessions. Only imported report packages can be deleted here.
Dataset and Job associations follow the [report data contract](state-and-data.md#evaluation-reports).

The Home Trial sidebar and main reader share the same summary above the tabs.
It shows run status and score, available test counts, LLM judge status and
score, and rule score. Evidence and reward-consistency warnings appear when
applicable. Both readers lay out four items per row when space permits and use
fewer columns on narrow layouts. The applicable
tabs are ordered Verification, Task, and Trajectory. Non-Harbor
Trials show only Trajectory. Harbor Trials always offer
Verification and Trajectory; Task is offered when the root Trial has a Task
name and its live Task metadata is not `not_configured`. Task resolution or
read errors remain visible within Task rather than hiding that tab.
Verification uses a searchable file tree and on-demand previews under the
[evaluation evidence contract](evaluation.md). In the selected file's header,
**View** holds the available presentation controls (raw text, JSON, formatted
preview and expanded media). **Actions** holds copying, downloading the file
and revealing it in the file manager when available.
The preview content pane fills the remaining sidebar height and owns scrolling;
raw file text has no separate height cap or nested scroll area.
Complete JSON files offer a key-based collapsible view for nonempty objects,
arrays, and long strings. Small trees open initially; larger or deeply nested
trees defer branches until expanded, with collections loaded in batches and
bounded work per expansion. The structured `score.json` preview shows the
recorded scoring formula and individual verdicts when available. File-level
scores, test totals and statuses can be inspected in JSON or raw text. A valid,
complete score file with no formula or verdicts opens directly in the JSON view.
The verification browser opens `verifier/score.json` first when available, then
falls back to reward files and the Trial result. An incomplete generic Judge assessment displays an unscored
total alongside its retained rule score and test counts. The verification summary
shows the weighted rule component whenever the score records it. This selection does
not change the authoritative Trial score.
In the structured score preview each verdict shows its ID on the left and its
status and score at the upper right. The recorded deterministic rule description
or Judge rubric question appears beneath the ID when available.
For scores without that text, the preview can show the current linked Task
definition, matched by step, item kind and ID and identified as current Task text.
Rule and rubric verdicts in score and Judge previews always show their reasons
and available actions beneath the item heading. Selecting an item ID on the
leaderboard focuses that heading in Verification.
Recorded weighted formulas include normalization when weights do not sum to one.
Rule and rubric verdicts place **References** at the right end of the action
row, with any Judge controls on the left. The menu lists linked artifacts.
For a linked Task, **Go to scoring item** opens its current definition in the
main reader's Task tab, even for a verdict without artifacts. The reader
matches the Trial step, item kind and ID and highlights the rule or rubric.
A missing definition is shown as unavailable. Artifact entries open their
files in the main reader's Verification tab. Both actions preserve the
sidebar's score preview and filters.
Evidence links use retained manifest mappings, or the score's declared
verifier-relative evidence URI when no usable mapping exists, including when the
manifest cannot be fetched or parsed. Only safe paths already
present in the current Trial's retained file tree can be opened.
Switching to raw text preserves
expansion state, and copying uses the original file text. Malformed or truncated
JSON remains raw text.
Each new Trial selection opens Verification when applicable, otherwise
Trajectory; an explicitly requested applicable tab is honored, while selecting a
trajectory step opens Trajectory. An inapplicable tab in a shared location or
current selection falls back to the Trial's default and replaces the location
without adding browser history. Only applicable tabs and panels are mounted.
Imported trajectories have Trajectory, Info and Timing tabs.
[Imported Trial snapshots](state-and-data.md#imported-trial-snapshots) also
provide Verification with the recorded scoring criteria, verdicts, reasons and
review controls. If the primary score is absent, Verification labels any fallback
score from verifier evidence separately. Only Harbor sources offer the retained verification file tree.
The administrator import form accepts one server path at a time. Import results
count added, unchanged, conflicting and failed Trials separately, and identify
read-only verdicts. Progress distinguishes reading from publication. The final
report retains the first 200 diagnostics and counts omitted entries.
A partial import retains the input for retry. Keyboard navigation
visits the tabs available for the selected Trial.
Inapplicable browsers are not initialized or loaded, and becoming inapplicable
invalidates their previous reads and state. Subagent navigation changes the
trajectory only; tab applicability and verification remain owned by the root
Trial or Harbor Step. On mobile, the subagent tree scrolls within a shorter
region so the step list remains usable alongside Trial comments. Task
availability does not control verification access.
Harbor Trials without retained verification files show their existing score
summary and an explicit empty or not-yet-generated state.
For a missing or removed source (HTTP 404/410), the sidebar uses the catalog's
existing summary and marks the trajectory unavailable. Temporary server or
network failures remain errors and do not fabricate missing evidence.

Serve has anonymous `guest`, authenticated `annotator`, and authenticated `admin`
roles using one process-local `peval_session` HttpOnly `SameSite=Strict` cookie.
Guests can open the login dialog from the header. For a signed-in session the
header displays the session's user ID, which opens a menu containing Log out.
Sign-in and sign-out actions become enabled after the workspace binds them.
Without authentication passwords, only a local listener is allowed and requests
act as `admin` (`user_id = "admin"`). A non-local bind requires
`PEVAL_ADMIN_PASSWORD`, read first from the process and then from a regular
non-symlink workspace `.env` file. The workspace dotenv reader accepts UTF-8
with an optional BOM up to 1 MiB. Server password settings support dotenv
variable substitution. [Remote CLI settings](cli.md#dataset-queries) are literal.
Optional `PEVAL_ANNOTATOR_PASSWORD` (read with
the same precedence) enables annotator password login; annotators must supply a
non-empty single-line `user_id` (at most 64 UTF-8 bytes without control
characters; `"admin"` is reserved case-insensitively), which is bound to the
session and stamped on every comment they
author. Because annotators share one workspace password, `user_id` is
self-asserted attribution rather than per-user cryptographic authentication.

Guests receive allowlisted, path-safe projections and read-only exports.
Annotators receive the same path-safe projections as guests (plus the opaque
content-hash Task `revision` needed for `If-Match` concurrency checks), CRUD
access to workspace-overlay Task comments, scoring-item comments and Trial
scoring-result comments (restricted to editing or deleting comments matching
their own annotator `user_id`), and explicit cell edits and fills in Trial annotations and
writable native Harbor Task metadata strictly for custom columns whose shared
definition enables `annotator_editable`; configuration, source paths, custom
column definition management, bulk default writes, arbitrary Task/Dataset file
edits, Trial notes/tags/state edits, Job execution, Judge runs, ACP Copilot, and
localhost file-manager reveal remain administrator-only.
Administrators may inspect source locations, refresh, moderate any comment, and
mutate workspace or Dataset state. Authorization is centralized and unclassified
routes fail closed; hiding a browser control is not an access check.

The bundled UI uses the unversioned `/api` resource interface. Successful
responses are direct resource representations; HTTP errors use Problem Details.
Potentially slow and batch mutations return an operation resource for polling.
This interface, its disabled API documentation, and its single-process server
are local workspace implementation details rather than an external service
contract.

On Windows, the serve event loop retains Proactor support for ACP subprocess
pipes. A peer reset reported as WinError 10054 during socket shutdown is treated
as an already-disconnected peer, allowing socket closure and transport cleanup
to finish. Other socket and callback errors remain visible. This handling is
local to serve's socket transports and does not change the process-wide asyncio
policy or standard-library classes.

The ACP WebSocket and reference-candidate API are administrator-only and same-origin
because an allowlisted Agent runs with the OS authority of `peval serve`; an ACP
permission card is Agent protocol state, not an operating-system sandbox. Grant and refusal actions have equal visual emphasis.
Binary WebSocket messages, oversized frames, excess concurrent connections, and
unconfigured Agent IDs fail at the gateway boundary. Agent credentials must
already be provisioned in the inherited environment or Agent profile.
Psycheval disables Agent-advertised browser authentication and neither collects
those secrets nor exposes Agent authentication commands in the browser.

Workspace configuration and prompt asset APIs are also administrator-only.
Changing or removing a connected Agent immediately stops that process;
unchanged Agent configurations keep their current connections.

ACP session transcripts and pending interactions remain inside the Agent and
the live `pretty-aui` controller; they are not evaluation evidence, workspace
overlays, or reports. On wide screens the Copilot drawer stays alongside the
workspace while navigating and while opening or closing a configuration dialog.
Drag the drawer’s left edge or focus it and use the arrow keys to resize it. The home page remembers the Copilot width for the workspace. With another right sidebar open, both panels share that sidebar’s width. At 900 CSS pixels and below, Copilot fills the screen.
On narrow screens its Configure agents link dismisses the full-screen drawer
so the Agent settings are accessible. Navigation preserves the chat controller.
While an Agent is running or waiting for a decision, Enter or the queue button
adds a message to the current conversation. Up to five messages wait in order.
You can remove a queued message or return it to an empty draft for editing.
Automatic sending waits for the panel to observe the connected conversation
finish its turn with an empty composer. The queue lives in the current browser
session controller. Drafts over 262,144 UTF-16 code units stay editable, but
must be shortened before sending or queuing. With reduced motion enabled,
progress indicators rotate more slowly and the arc length stays fixed.

Copilot uses the workspace's light palette for its native controls and scrollbars
regardless of the operating system theme. The wheel supplies its browser modules
and stylesheet from the workspace origin. Neither scripts nor stylesheets
require a per-request nonce. The browser persists drawer and Agent
preferences and reconnect session identity. Text and images belong to the live
controller's session instance. In-page navigation, session selection and
same-controller reconnection preserve drafts; explicit disconnect, Agent change,
page reload and controller destruction end that guarantee. Loading Copilot on a clean profile does not create a preference record.
The host connection controls follow controller connection state, including
bounded retries after an unexpected transport loss and manual retry. Rapid disconnects share the same retry budget until a connection stays stable. Automatic recovery reopens the same remote sessions through the existing controller, retaining their observed transcript and unsent drafts. A dispatched prompt is never submitted again automatically. Updating the Agent catalog preserves a connection while its Agent remains available.

Each selected session opens at its latest message. The transcript announces turn starts and outcomes and keeps failed and cancelled outcomes visible. Timed requests pause when the user focuses them.
Pressing Escape with focus inside a permission card cancels that request and
keeps Copilot open. The turn rail marks requests that need attention. Tool
cards reveal additional nested calls in groups of 24.
Reopening a connected drawer focuses the composer. The composer text area and
model search stay borderless on focus. Keyboard navigation highlights the
focused model option.
In a chat at least 560 CSS pixels wide, a rail on the right lets users jump
between turns once there are two or more.
Settled requests show the selected Agent option verbatim or a localized
outcome. Generic tool calls without output show their input as the copyable
fallback. The terminal prompt shows the working directory's final component.
The command and its output wrap to fit their panes. Both support independent
vertical keyboard scrolling. Terminal updates preserve completed lines and
apply ANSI changes to the active line.

A toolbar immediately above the composer displays Prompts and References as text buttons, in that order, aligned with the left edge of the input. References follows
the current workspace object selected by the user or an explicit location. A change
while its picker is open invalidates that selection. Each prompt shows a
single-line preview beside its name. Hovering the row reveals the full template.
The leading + menu contains Images when supported. Immediately before Send, a single button shows the selected model and effort and opens their controls. The Mode menu button sits immediately to the right of + and announces the current choice. The trigger fits its displayed selection. Within the picker, Model and Effort each open a borderless list. Provider headings identify model groups and individual rows show the short model name. Larger model lists
support search. Selecting a model or effort returns focus to the trigger after acknowledgement; a rejected
change leaves the Agent's last acknowledged value selected. Starting fresh after
an error requires confirmation before discarding the local transcript and draft. Completed turns group
their intermediate steps behind a disclosure. Local submission and final-answer
times remain visible across session switches when known. History replay supplies no substitute for
missing original times.

Copilot reports workspace and connection errors as alerts for the affected
session. They stay outside the collapsible work details of individual turns.

Transcript Markdown is rendered incrementally. It supports headings, flat lists
and read-only task checkboxes, quotes, fenced code, tables and explicit links.
Raw HTML is text, and Markdown image references do not load remote images.
Copying an answer preserves its original Markdown, including indentation.

The header shows the active session title on the left. The client remembers its last known Agent title alongside the saved session so restoring it also works when replay omits title metadata. Double-click the title or focus it and press Enter or F2 to edit the shared alias. Enter saves and Escape cancels. The history icon immediately precedes New session on the right. Administrators share session pins, archives and display aliases within the workspace, scoped to the configured Agent and session ID. Opening the session dialog refreshes the first Agent page and the shared preferences. Each session occupies one 32px row with a leading status slot, a single-line title and trailing activity time or pending status. Selection highlights the full row. A pinned session carries a pin beside its time. The dialog fits the visible session titles and actions within the viewport and keeps the same width as the pointer moves between rows. On devices with hover, pointing at a row or focusing it with the keyboard reveals More, Archive and Pin. On touch screens, More stays visible beside the activity time or pending status. Tap More or long-press the title to open the row menu. Archived rows have muted titles and a Restore action. The dialog uses named icons for its archive filter, dismissal and pagination. Pins sort first. Within each group, the Agent's activity time takes precedence over locally observed creation time. Reading history does not create a timestamp. Archiving a session leaves its work accessible from Archived. The Agent owns its original title, messages and deletion. The stored activity
time and Agent title are display hints for off-page sessions. An edit from an
older session listing preserves newer dated hints. Concurrent changes to different preference fields merge,
and the last write to the same field wins. A damaged or oversized organization
file produces an alert in the session dialog and is preserved for recovery.

Inserting references or templates appends editable
text after a blank paragraph, preserves existing text, and never sends it.
Nothing is automatically attached on a later turn. Commands replace only an
exactly recognized leading command or are prefixed to the existing body;
missing argument hints do not discard arguments. Both template languages remain
available, with the interface language first and workspace overrides identified.

Reference candidates are administrator-only. Source references contain the
workspace, source_ref, `peval view tr` reading guidance and actual evidence
locations. A selected step includes trajectory_id and step_id; a Harbor phase
also supplies its directory. Imported sources and managed Jobs use their actual
artifact or Job output location and declared trajectory path, without inventing
Trial directories. Task candidates include both Task and Dataset roots. Task
resolution and digest comparisons are cached catalog observations identified by
their observation version, not a fresh validation. Canonical reports carry a
read-only path and owning source; imported packages carry their actual report
file and offer associated sources separately. Related candidates are optional;
missing or ambiguous locations explain why they are unavailable. No current
object means no workbench reference candidates.
Association lookup failures leave the report usable and appear as unavailable
candidates. Report associations are resolved in batches; the picker offers a
bounded set with an explicit truncation notice. Labels follow the interface
language, while reference text remains editable. Text previews can be selected
without changing the checkboxes; insertion requires an available selection.
Changing the current object or chat session while loading or choosing references
cannot append stale text to a draft.

Candidate generation reads only location metadata for the selected identities;
it never loads trajectory/report bodies, recomputes Task digests or reconciles
the whole workspace. Generated Windows paths use `/`, including `//server/share`
for UNC. Paths containing control characters are rejected; other field values
escape control characters. User-edited text is preserved verbatim.
POSIX paths preserve literal backslashes. Missing Task directories are reported
as unavailable without re-reading Task contents or updating cached observations.

An administrator inserting a reference intentionally discloses real paths to
the configured local Agent. This does not enlarge guest or ordinary browser
projections. Direct Agent filesystem access bypasses HTTP evidence redaction;
content is not promised to be sanitized or exempt from Agent permission checks.
A read-only label is guidance, not an OS sandbox. Canonical reports are still
published through `peval publish evaluation-report`.

Images retain original bytes and support selection, paste and composer drop;
ordinary files are not uploaded. Mixed text/image clipboard content prefers
text. File drops elsewhere never navigate the page. Unsupported images or Agent
capabilities leave existing draft content intact. A mixed selection keeps valid images
and identifies rejected files. Sent previews can be revisited across sessions until
the controller's bounded preview cache evicts them or the controller is destroyed.
Image admission, delivery uncertainty and
memory ownership follow the upstream composer contract. The gateway advertises
its message byte budget to the connector; subprocess lines, bidirectional frames
and the WebSocket server enforce that same value. Provider-specific and
conversation-wide image limits remain Agent/provider decisions.

Sessions are process-local, idle-expiring cookies. Direct HTTP is intended for
a trusted private network; the cookie is not marked `Secure` in this mode.
