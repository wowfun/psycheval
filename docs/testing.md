# Testing

The root project is the only Python test entrypoint. A complete local gate is:

```console
uv lock --check
uv run ruff check .
uv run ruff format --check .
uv run pytest
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm run check
uv run python scripts/check_docs.py
uv run python scripts/check_skill.py skills/peval
git diff --check
```

The documentation check compares paired guide hashes using LF line endings.

Pytest covers Harbor integration and all `peval` CLI behavior in one collection.
The [development workflow](development.md) owns Node and pnpm setup.
`pnpm run check` runs type checking, browser-module tests against the authored ESM
graph, including the checked-in `pretty-aui` distribution, and the Chromium
visual and browser behavior gate. Deterministic browser
fixtures bind an ephemeral loopback port and expose that origin to their tests;
they do not reserve a repository-wide host port. Fixture startup uses the
already-synced project environment; it must not reinstall packages or replace a
running CLI executable. Start fixtures in setup hooks so readiness checks do not
consume the browser interaction timeout. Windows cleanup waits
for the child-process exit notification after terminating the tree, including when
the termination command races a process that has already exited. A fixture that
does not settle within the cleanup deadline remains a test failure.
Browser fixtures seed the workspace's ECharts cache from the pinned Node test
dependency, so chart checks
do not download assets from a live CDN. Media preview tests copy static PNG
and animated WebP fixtures into the temporary workspace. Live OpenCode ACP coverage
remains an explicit opt-in:

The live case starts the local `opencode acp` executable (`PEVAL_OPENCODE`
can override its path), keeps the Agent in plan mode, and asks it to read a
synthetic Harbor mount outside the temporary workspace. The large trajectory
and random evidence marker exist only in that fixture; no peval Skill is
installed. The test configures external reads to ask for permission and approves
only the fixture's read request. It uses the operator's configured model access;
synthetic test success does not establish live-provider acceptance.

```console
PEVAL_LIVE_OPENCODE=1 pnpm run test:e2e web/e2e/acp-live.spec.mjs
```

To check distribution assets and CSP, install the candidate wheel into an empty
venv outside the checkout. Point `PEVAL_WHEEL_PYTHON` at that venv's interpreter
and run `pnpm run test:e2e web/e2e/acp-wheel.spec.mjs`. The test starts the
installed `peval serve` in a temporary home, exercises a synthetic ACP turn and
captures desktop and mobile screenshots. The Linux web CI job runs this case
against the wheel from the distribution build, installed into a separate venv.
To exercise the provider through that
same wheel, also set `PEVAL_WHEEL_LIVE_MODEL` and supply `DEEPSEEK_API_KEY` in
the environment. No credential is needed for the synthetic case.

Optional document inspection uses synthetic files and local Judge fixtures:

```console
uv sync --extra documents
uv run --no-sync pytest tests/harbor/test_documents.py tests/harbor/test_docx_numbering.py tests/harbor/test_html.py tests/harbor/test_images.py tests/harbor/test_markdown.py tests/harbor/test_evidence.py tests/harbor/test_vendoring.py
```

The base suite skips parser-dependent tests when extras are absent. CI runs the full
collection once per OS with the document parsers and pinned WorkBuddy runtime
installed. The source-copy import test explicitly blocks those optional imports.
Format and publication contracts live in [Document inspection and evidence](reference/document-evidence.md).

Tests isolate HOME/XDG state, config, sockets, timers, and environment secrets.
Focused success is not a release claim unless the expected test inventory is
visible.

Shareable workspace locations use isolated catalog and report fixtures. Focused
coverage includes URL encoding and history, anonymous View query/summary/export
semantics, and Chromium restoration in an empty-storage guest context. The browser
checks retain desktop and mobile screenshots without refreshing golden images,
and ensure that Home toolbar actions do not overlap when a report reader narrows
the page pane:

```console
node --import ./web/test/register-loader.mjs --test web/test/workspace-location.test.js web/test/app.test.js web/test/home-location.test.js web/test/report-manager-race.test.js
uv run pytest tests/peval/test_serve_catalog_http.py tests/peval/test_serve_workspace_views_http.py tests/peval/test_serve_catalog_summary_http.py tests/peval/test_workspace_views.py
pnpm run test:e2e web/e2e/workspace-links.spec.mjs web/e2e/dataset-links.spec.mjs web/e2e/reports.spec.mjs
```

The native Harbor OpenCode adapter has a separate opt-in CLI test. With a
preinstalled `opencode` on PATH, run
`PEVAL_OPENCODE_CLI_TESTS=1 uv run --no-sync pytest tests/harbor/test_opencode.py -k real_cli`.
On PowerShell, set `$env:PEVAL_OPENCODE_CLI_TESTS = '1'` first. The real executable
uses an isolated Trial home and a local HTTP model fixture with a dummy key. It
checks provider/model registration, Unicode stdin, JSON events, and ATIF without
contacting a live model provider.

The Host ACP tests use synthetic stdio peers by default. For in-process DSH Skill
tests, upstream Harbor Job paths use ASCII fixture names because Harbor writes
its Job configuration using the process locale. Skill files can contain UTF-8.
DSH Skill wiring is covered by
`tests/harbor/test_dsh.py` and `tests/harbor/test_capabilities.py`, including native
Host preparation of Task and Job Skills, missing-directory admission, isolated
filesystem roots and unchanged source Tasks. Real DSH model calls remain opt-in;
verify native Skill loading and bundled-script execution separately from network
Task scores. The source-copy ACP scenario also exercises DSH setup without the
original package.

Opt-in RSIversi acceptance uses `PEVAL_RSIVERSI_ACP` as the absolute prebuilt executable. Its
test owns a local HTTP provider and a private configuration seed. Run
`uv run pytest tests/harbor/test_acp.py -k rsiversi` on Linux. Local-fixture and
live-provider evidence are reported separately. WorkBuddy desktop ACP acceptance
is separately enabled with `PEVAL_WORKBUDDY_ACP_TESTS=1` and explicit absolute
`PEVAL_WORKBUDDY_INSTALLATION`, `PEVAL_WORKBUDDY_PROFILE`, and
`PEVAL_WORKBUDDY_AUTH` paths. Run `tests/harbor/test_workbuddy_agent.py` on native
Windows. Model-calling acceptance also requires `PEVAL_WORKBUDDY_ACP_MODEL` with
an exact advertised model ID. Default tests use synthetic peers and fake profile seeds; live tests
read the selected desktop credentials and may contact model services.
`tests/harbor/test_workbuddy_bootstrap.py` uses only synthetic keys and local named
pipes. It verifies server identity before transmission, bounded acknowledgement,
credential-free logs/tool environments and bounded profile reads on Windows.
WSL uses an independent
`UV_PROJECT_ENVIRONMENT`; it must not replace a native Windows virtualenv.

## Downstream source-copy checks

The Python suite copies the complete Harbor subtree into an unrelated nested
package and blocks imports of the original `psycheval` package. It exercises
module discovery, verifier and harness entry points, synthetic host run/resume,
filesystem-only Host operations, WorkBuddy model adaptation and on-demand metrics, and
project-copy host execution with local fixtures. Project-copy tests exercise
independent Trial copies, a fresh Git baseline, and cleanup through public Host
interfaces on each native platform.
Native Task fixtures also cover preparation before the baseline, process-tree
cleanup during preparation, custom Python checks with private GT, and weighted
partial scores. Real Harbor Trials exercise shared/step test overlays and access
to the current step's trajectory. These tests use synthetic Agents and no live
model services; Windows fixtures include UTF-8 files under legacy Python encoding.
`tests/harbor/test_partial_trajectory.py` verifies truncated diagnostic prefixes,
Session isolation, repeated cancellation and Windows cleanup warnings with actual
rule scoring and a local Judge. Host lifecycle tests preserve the primary error
when cleanup also fails. Trial reader tests cover cache refresh, multi-step sources,
canonical precedence and corrupt canonical files without diagnostic fallback.
The YAML Judge tests use a local Chat Completions server, including partial API
failures, deadlines, evidence limits, and strict response validation. The
independent-run fixture in `tests/peval/test_judge_runs.py` verifies zero-call
previews, fingerprint conflicts, prompt lookup, deadlines, cancellation and
disconnect cleanup, absence of file writes, and CLI/HTTP permissions against a
local provider. `web/e2e/judge.spec.mjs` exercises prompt viewing, draft execution,
latest-result replacement and page-memory lifetime across navigation and refresh,
retaining desktop and mobile screenshots.
A real
three-step Trend Digest Trial verifies fixed partial credit and continuation
gates. Its upstream Harbor CLI uses `-X utf8` for Harbor's locale-dependent Task
reader, as documented in the native installation workflow. Preparation sets
UTF-8 stdout/stderr explicitly; focused preparation and verifier tests set
`PYTHONUTF8=0` and exercise explicit UTF-8 file decoding under Windows defaults.
Copied production
source is never rewritten. These tests also verify that library calls do not
discover or mutate workspace configuration or print CLI output. Module discovery
also blocks the optional WorkBuddy runtime to verify import-time independence.

Native Office execution tests use owned Task fixtures and the pinned Office
execution wrapper. Linux differential tests compare its Bash path against the
native argv path for passing, failing, empty, skipped, and collection-error
results. Other fixtures cover optional scorers, postprocessing failures, missing
JUnit, runtime-copy audits, and source immutability.
The cross-drive collection test requires the checkout and pytest temporary
directory to occupy different Windows drives; it skips on other layouts. A
Windows suite pass alone does not establish that this case ran. Check its skip
status when validating that boundary.

The rule fixture comes from
`wb-bench-office-v1.0/shared/verifier/rule.py`, with an explanatory comment added.
Native adaptation tests cover source variations, unchanged unknown expressions,
audit evidence, and errors for inputs the pipeline cannot execute. Source
digests are provenance rather than acceptance gates. The local Office test below
exercises each Task's actual command and graders; the owned fixture alone does
not establish bundle compatibility.

The real WorkBuddy runtime integration is explicit and uses no provider or live
Dataset service. Install the pinned runtime using the
[installation workflow](user/downstream-vendoring.md#install-the-workbuddy-runtime),
then run:

```console
PEVAL_WORKBUDDY_RUNTIME_TESTS=1 uv run --no-sync pytest tests/harbor/test_workbuddy_verifier.py tests/harbor/test_vendoring.py
```

On PowerShell, set `$env:PYTHONUTF8 = '1'`, `$env:PYTHONIOENCODING = 'utf-8'`, and
`$env:PEVAL_WORKBUDDY_RUNTIME_TESTS = '1'` before the `uv run`
command. CI adds the pinned runtime with `--no-deps` to the synced environment
on both Linux and Windows, then checks dependency consistency before integration
tests; the existing dependencies remain at their locked versions.
The Windows gate also exercises actual process-tree ownership and
queries launcher/descendant membership inside an explicitly nested Job;
portable launcher tests use a fake Job handle and do not replace that evidence.

To exercise every present Task in an existing local Office bundle without an
Agent or LLM, set `PEVAL_WORKBUDDY_OFFICE_DATASET` to its root and run
`uv run --no-sync pytest tests/harbor/test_workbuddy_verifier.py -k local_office`.
This opt-in check requires the Office Python packages and verifies native
execution plus source immutability. Scores reflect the initial workspace, not
Agent performance. The normal gate does not require or download that Dataset.

Live Office LLM judging additionally needs the HTTPX transport required by the
validation environment. If its proxy variables use SOCKS, install `socksio` in
that environment before running the Judge. A LiteLLM model-cost fallback warning
does not establish Judge success; inspect `score.json` for Judge errors and
confirm that provider requests completed.

Standalone ATIF tests copy and rename only `atif.py`, then execute it under
`python -I -S` without site packages. They cover valid and invalid evidence,
field-path errors, and non-mutation. Existing conversion tests separately own
normalization and metadata behavior. All source-copy checks isolate user state
and use no real providers, credentials, or WorkBuddy runtime.

## Catalog performance

The catalog benchmark uses a temporary workspace with scored, Task-linked Harbor
Trials and long trajectories. It reports cold indexing, reconciliation after a
runtime restart, a single-Trial update, first-page latency, and trajectory body
read counts. Timing is observational; deterministic regression tests assert
which evidence is read rather than imposing wall-clock thresholds.

```console
uv run --no-sync python scripts/benchmark_serve_catalog.py --cells 1100 --steps 100
```

## Editable source-tool check

Install the checkout into an isolated tool directory and exercise its public
command entry points:

```console
UV_TOOL_DIR=.local/source-tool \
UV_TOOL_BIN_DIR=.local/source-tool-bin \
uv tool install -e . --force
uv run python scripts/smoke_source_tool.py \
  .local/source-tool-bin/peval skills/peval
```

The smoke covers `peval --help`, default initialization without a Skill,
explicit Agent Skill installation and replacement.

## Distribution checks

Build an sdist and its wheel with the frozen build group, without build isolation.
Validate metadata, README links, resources, licenses and tracked payload bytes.
CI and release acceptance install the wheel outside the checkout on Linux and
native Windows using Python 3.12. Index installation checks use the same Python
version. Package metadata owns the installable Python range.
CI installs into an empty environment using lock-derived runtime constraints.
Release acceptance resolves dependencies without constraints. Both use
isolated user state and synthetic evidence, with a preseeded ECharts cache.
Both platforms install the same wheel. CI sends the ECharts fixture and runtime
constraints alongside the build. Publish sends the fixture in a separate artifact
and records only the distribution files in the receipt. Local validation can
pass `--echarts <file>` or use an existing `pnpm install --frozen-lockfile` installation.
Release helpers test tag/CI gates, artifact recovery, partial uploads, conflicting
digests and bounded index retries without uploading to a live service.

## Platform boundaries

Pull requests and pushes to main run the same CI gates. A new revision supersedes
the previous run for its PR. Each main commit can finish the CI run used by the
release gate for that SHA. CI runs the complete Python suite on Linux and native
Windows. Ruff, Node, documentation, Skill and editable source-tool checks run on
Ubuntu. Local Linux or WSL validation does not establish native Windows support; declare it only
after the remote Windows job succeeds.

Live PBench runs are separate opt-in evidence. Classify provider, network,
browser, harness, and upstream failures independently from Agent contract
failures.
