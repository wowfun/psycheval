# Document inspection and evidence

`psycheval.harbor.documents` exposes `select_document`, `inspect_document`, and
typed, immutable format-specific reports with `to_markdown()`. Inspection returns
facts; Tasks own thresholds, required content, checks, and rewards. Both document
inspection and `psycheval.harbor.evidence` remain relocatable with the Harbor
subtree and do not import workspace, UI, model, or WorkBuddy execution code.

Install `psycheval[pdf]`, `[pptx]`, `[xlsx]`, `[docx]`, `[html]`, or `[image]` for
one format family, or `psycheval[documents]` for all of them. HTML uses html5lib
and tinycss2; PNG/JPEG use Pillow. Parser imports are deferred until inspection;
evidence publication only uses the standard library. Missing optional dependencies
raise `MissingDocumentDependency` with the extra name, rather than failing a Task
check. Transitive import failures also name the missing module. Dependencies must
be installed before verification, never by the grader.
The PPTX extra pins python-pptx exactly because placeholder inheritance and
OOXML access affect grading facts; upgrades require the style regression target.

## Inspection

`select_document(roots, format=..., preferred_stem=..., excluded_roots=(), max_entries=100000,
max_depth=64, max_compare_bytes=256 * 1024 * 1024)` incrementally discovers
regular files, excludes symbolic links, Windows reparse points and Office lock
files, and deduplicates overlapping roots. Explicit
`excluded_roots` are omitted together with their descendants before traversal.
Markdown uses `format="md"` and the `.md` extension.
HTML uses `format="html"` with `.html`/`.htm`; image selection uses `format="png"`
or `format="jpeg"` (`.jpeg`/`.jpg`). Inspection also accepts the `htm` and `jpg`
format aliases.
Matching preferred stems form the
selection pool when present; otherwise all candidates participate. One candidate
is selected without reading its contents. Multiple candidates are treated as one
document only when their lengths and bytes match, including copies with different
filenames. The first path in the existing sorted order represents identical
copies, with reason `unique after content dedupe`. Different contents remain
ambiguous, including files with equivalent visible content but different archive
metadata. Selection does not normalize or parse documents to establish equality.
`candidates` always retains every discovered physical path, including
copies outside the preferred-stem pool. Selection never uses modification time
to choose a version. Root depth is zero.
Exceeding a scan budget or encountering an unreadable entry returns no selection
and an explicit incomplete-scan reason, even if a candidate was already found:
an incomplete scan cannot establish uniqueness. Directory contents are streamed;
deduplication uses lexical absolute paths without resolving each entry.

Content comparison streams pairs of files and charges every byte read, including
repeated reads of the representative, against `max_compare_bytes`. This positive
integer budget is independent of inspection limits. Read failures, detected file
changes, and exhausted comparison budgets return no selection with an explicit
incomplete-comparison reason; candidates are never silently discarded. Callers
must finish writing outputs before selection. Selection returns a path, not an
immutable snapshot, and does not validate document syntax: identical empty or
corrupt files still require inspection.

Artifact retention is outside the selection interface; see
[Harbor artifact collection](harbor.md#artifact-collection).
Scanning both a workspace and its retained mirror is supported. Tasks own any
requirements about filenames or the number of physical copies independently of
content-based document selection.

`inspect_document(path_or_snapshot, format=None, pptx_options=None, limits=...)` reads one
bounded immutable `SourceSnapshot`. Passing a snapshot reuses its bytes. Reports
retain that snapshot so subsequent publication cannot observe a different file.
Corrupt, unsupported or encrypted documents raise `DocumentParseError`;
filesystem and configuration errors remain verifier errors. Unknown individual
styles have explicit diagnostic messages and do not invalidate readable text.
Known backend parse errors are normalized; unexpected programming errors are not
converted into failed document checks.

| Format | Facts and faithful text |
| --- | --- |
| PDF | Page order, extracted text and page dimensions; empty pages remain present. |
| PPTX | Presentation dimensions in EMU, slides, recursive leaf shapes, bounds, fill types/colors, paragraphs, runs, table cells, effective font sizes/colors, selected title and background colors. |
| XLSX | Sheet order/visibility, nonempty cells and addresses, merged ranges; formulas and cached results are separate. |
| DOCX | Body paragraphs and tables in document order, nested table content, run text, heading styles and numbering definitions; merged cells retain spans. |
| Markdown | Decoded source text, top-level blocks with zero-based, end-exclusive line ranges, pipe and HTML table facts. |
| HTML | Parsed node relationships, text, headings, links, table cells, attributes and CSS syntax facts; no rendered visibility or layout. |
| PNG/JPEG | Stored pixel dimensions, original mode, alpha statistics and RGBA channel extrema/means/variances; no completeness or visual-quality judgment. |

Markdown inspection uses the runtime dependency `markdown-it-py`, imported only
when requested. It accepts UTF-8 (with optional BOM), or BOM-marked UTF-16/32,
and normalizes line endings. Invalid encoding raises `DocumentParseError`.
`MarkdownReport.to_markdown()` preserves that decoded source, including content
outside tables. Blocks distinguish tables, thematic breaks, headings, code and
other prose; fenced code and comments do not contribute tables or breaks.
HTML tables outside `pre` and `code` retain cell text, row/column spans and nested
tables as ordered cell blocks without executing HTML, fetching URLs, loading
images or rendering. Optional cell and row end tags are accepted. Malformed or
incomplete tables and unsupported zero row/column spans produce no table facts;
their text remains in the decoded source. Other complete top-level tables in the
same HTML block are retained. HTML table blocks use the containing HTML block's
line range, so multiple tables can share a range; nested tables have cell-local
structure, without separate line ranges. Inspection limits bound
source text, tokens, blocks and table facts. The facts budget also charges every
active-span candidate before placement scans and row pruning; grading policies
remain task-owned.

PPTX title selection prefers a nonempty title placeholder. Without one, paragraphs
containing a Unicode letter (including Chinese characters) take precedence over
standalone numbers, punctuation and symbols, so decorative concept numbers do not
displace a textual heading. If no such paragraph exists, numeric titles remain
eligible. Within that candidate set, the largest effective paragraph font wins,
breaking ties by top position, shape order and paragraph order. Selection does not
use font color; an explicitly marked numeric title placeholder still takes priority.
`PptxOptions` makes the fallback font size and full-canvas background coverage
explicit (defaults 18 points and 0.95). Theme, layout and master inheritance,
alpha composition, gradient stops and transformed group coordinates are resolved
from OOXML. Unresolved colors are never assumed to pass a color requirement.
Background color collections contain distinct possible RGB values, not one value per
overlapping transparent shape. Incomplete or degenerate group transforms retain
their leaf text with `bounds=None` and a `geometry_error`; dependent spatial
style facts remain unresolved. Title and background diagnostics are independent:
an unresolvable title font does not prevent inspection of the page background.
`PptxReport.slide_width_emu` and `slide_height_emu` retain the presentation's
integer dimensions, or `None` when absent. Inspection never invents a slide size;
spatial styles that require missing dimensions remain unresolved. Tasks own
aspect-ratio tolerances and coverage thresholds.

Each `PptxShape` exposes `fill_type` (effective OOXML fill element name),
`fill_colors` and an independent `fill_error`. Missing fills and explicit
`noFill` report `noFill` with an empty palette. Other supported fills use the
same region composition as title backgrounds, including the shape's own fill.
If the effective fill type cannot be resolved, `fill_type` is `None` and
`fill_error` explains the failure.
Unsupported fills retain their type and diagnostic with an empty palette;
they are not transparent successes. Palettes are possible RGB candidates, not
pixel distributions. Bounds are transformed bounding boxes, not visible filled
areas; overlap, clipping and later occlusion prevent treating summed box areas
as rendered decoration coverage. Font-family resolution is not provided.

DOCX `Paragraph.numbering` is absent when no numbering properties apply.
Otherwise it retains `num_id`, `level`, `abstract_num_id`, `num_format`,
`level_text`, `start`, `restart` and an independent `error`. Paragraph properties
inherit through paragraph styles; style-associated levels resolve through the
abstract definition's `pStyle` binding when the paragraph has no explicit level.
An unbound style-level declaration is reported as unresolved rather than claiming
Word rendering equivalence. Concrete `lvl` overrides replace the abstract level;
`startOverride` takes precedence over that level's start. `num_id=0` records explicit cancellation.
Absent level uses level zero; absent start/restart values remain `None` rather
than inventing sequence values. Missing definitions, cyclic styles and unsupported
numbering-style links retain diagnostics without losing body text. This interface
does not calculate counters, rendered labels, continuity or chapter restarts.

`HtmlReport` retains decoded source, the selected encoding and document-order
nodes with stable integer IDs and parent IDs. The original bytes, markup and
decoded source are governed by `source_bytes`, with encoding-dependent memory
expansion; they are not charged again as extracted text. `text_bytes` bounds
extracted text, CSS syntax text and diagnostics. The report builds its immutable
node lookup once and reuses it for subsequent `text_content` calls.
Node text is direct text, including
child tails in order; `text_content(node_id)` returns descendant text, excluding
script/style/template contents. The report's body text follows the same rule.
Heading, link, table and cell records refer to those node IDs. Cell row IDs refer
to parsed `tr` nodes, including rows inserted by the HTML parser; table spans retain
authored values and are not a rendered grid. Attributes include `hidden`, class
and ID without declaring computed visibility. CSS rules retain their source node,
selector or at-rule prelude, declarations (including `!important`) and nesting.
External stylesheet URLs and other resource references remain attributes only.
CSS variables and media/container conditions are not evaluated. Stylesheet parse
errors are diagnostics, not silent successful declarations. HTML parsing uses
html5lib's byte-input encoding detection and tree recovery, retaining parse
diagnostics; it never executes scripts, reads linked files or fetches URLs.

`ImageReport` describes a single PNG or JPEG. Animated/multiframe images are
unsupported. Dimensions describe stored pixels without EXIF rotation. Pixel
statistics use decoded RGBA channels in the 0..255 range without color-profile
conversion: extrema, means and population variances, plus the fraction of pixels
whose alpha is below 255 and the fraction whose alpha is zero. These are facts,
not blankness, truncation or fidelity verdicts. `DocumentLimits.image_pixels`
defaults to 64 million and is checked before full pixel decoding; Pillow's own
decompression-bomb errors also fail inspection. Pixel memory and parser execution
still require the verifier's process controls.

Text extraction preserves page/shape/paragraph, sheet/cell or body-block
boundaries. It does not substitute notes, document properties, agent answers,
images or error messages for body text. PDF extraction is not OCR; DOCX does not
have a reliable rendered page count; XLSX cached values may be absent and are
never recalculated. Rendering, application automation and pixel judgments are
outside these interfaces.
XLSX inspection loads the same bytes twice to retain formulas and cached results.
Its sparse stored-cell traversal avoids expanding empty rectangular ranges; the
two workbook models still contribute to parser peak memory.

## Evidence publication

Use one `EvidenceWriter(verifier_logs)` context per verification attempt.
`capture(id, path_or_snapshot, max_bytes=64 * 1024 * 1024)` retains the source as `raw_<format>` and returns
the snapshot. `add_text(id, text, source_id=..., path=...)` writes Markdown
evidence; empty text is marked missing. `add_image(id, source_or_bytes, format=..., source_id=..., path=..., max_bytes=...)`
validates PNG/JPEG/WebP/GIF header signatures and publishes visual evidence
under `artifact_images/`. `unavailable(id, reason, status=..., artifact_type=...)`
records missing or failed extraction explicitly. IDs and output paths are
validated before writing; generated output never traverses links.
The same capture byte limit applies to paths and existing snapshots. Set it to
`limits.source_bytes` when using a raised inspection source limit.
Writer options `max_total_bytes`, `max_artifacts`, `max_text_bytes`, and
`max_image_bytes` default to 256 MiB, 64 records, 4 MiB per text artifact, and
16 MiB per image artifact. Total bytes include the
manifest, which is additionally capped at 1 MiB. `EvidenceLimitError` is raised
before an over-budget write; callers may explicitly publish `unavailable`
instead. Oversized evidence is never silently truncated.

The writer owns `artifact_manifest.json`, `artifact_text/`, `artifact_images/`,
and `raw_artifacts/`. It clears those outputs on entry, writes each file
atomically, and publishes the manifest last on successful exit. Failed attempts
do not publish a successful manifest. Captured originals remain available for
diagnosis, including when document parsing fails. Other verifier logs are not
removed.

Raw records contain the original `source_path`, retained `verifier_raw_path`, type,
byte count and SHA-256. Text records use `type: md`, their Markdown `source_path`
and `text_path`, extraction status, byte count and SHA-256, with an optional
`source_artifact_id`. Image records use their normalized format (`png`, `jpeg`,
`webp`, `gif`), `media_type`, `source_path`, `image_path`, extraction status,
byte count and SHA-256, with an optional `source_artifact_id`. `judge.yaml`
references published text or image IDs; raw captured originals are not sent to
the Judge implicitly. This extends the existing artifact-manifest protocol,
keeping text records readable by the Office shared Judge without changing
scoring semantics. `source_path` describes provenance, not a downloadable
verifier path. Consumers resolve only `verifier_raw_path`, `text_path`, and
`image_path` under their allowlisted roots.

Tasks can capture sources from the Native Host's initial-input snapshot (see
[input preparation](harbor.md#native-task-input-preparation)), then publish selected
excerpts with `add_text(..., source_id=...)`. Include the source's paragraph, line
or time range in the excerpt text. Each rubric's existing `artifact_refs` selects
its evidence IDs; paired output/source excerpts can describe dynamic item bindings.
The Task owns locator interpretation. The Judge still reads only published
verifier evidence, never the input directory or an original `source_path` directly.

`DocumentLimits` bounds source bytes, OOXML archive entries and expanded bytes,
logical pages (PDF/PPTX pages or XLSX sheets), report facts, and extracted UTF-8
text. Facts include shapes (including groups), paragraphs, runs, tables, cells
(including stored blank spreadsheet cells) and merged ranges. PPTX counts every
traversed shape, including master/layout shapes visited for each slide's background
analysis, before filtering placeholders. Inheritance trees disabled for that
analysis are not traversed or charged. `color_operations` bounds PPTX color work
across the whole document: resolving colors and transforms, composing candidates,
collecting palettes and materializing report colors. Repeated candidates count
even when deduplicated; slide boundaries and inherited styles do not reset this
budget. Candidate streams are charged before collection, so translucent overlays
and gradients cannot expand palettes without consuming it. Exceeding this budget
fails inspection, rather than becoming an unresolved-style diagnostic. Limits are
checked as facts are produced; `to_markdown()` also checks the report's text
budget including formatting. Text budgets count UTF-8 bytes, including multibyte
characters and Markdown separators. Exceeding a content budget raises
`DocumentLimitError`, a `DocumentParseError` subtype. The source byte limit applies to paths and snapshots before loading an optional parser. Limits fail explicitly,
with no silent truncation.

These bound inputs, outputs and the inspector's color expansion, not all CPU or
peak-memory use.
Third-party parsers can allocate or decompress PDF streams before returning
text or facts. Parser execution therefore still needs the verifier's process
timeout and environment resource controls for hostile inputs. Existing Judge text-read
budgets continue to apply independently; see [Harbor verifier](harbor-verifier.md#yaml-llm-judge).

```python
from psycheval.harbor.documents import inspect_document, select_document
from psycheval.harbor.evidence import EvidenceWriter

selection = select_document([workdir, artifacts], format="pptx")
with EvidenceWriter(verifier_logs) as evidence:
    if selection.selected is None:
        evidence.unavailable("presentation_text", selection.reason)
    else:
        source = evidence.capture("presentation_pptx", selection.selected)
        report = inspect_document(source)
        evidence.add_text(
            "presentation_text",
            report.to_markdown(),
            source_id="presentation_pptx",
            path="artifact_text/presentation.md",
        )
```

Tasks catch `DocumentParseError` when unreadable output should fail a declared
check. They must not catch missing dependencies or publication errors as an
ordinary failed check. Content inside evidence remains untrusted assessment data.
