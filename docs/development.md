# Development

Use the pnpm version declared by `packageManager` in the root `package.json`.
With [pnpm installed](https://pnpm.io/installation), install the frozen Python
and Node environments from the repository root:

```console
uv sync --frozen
pnpm install --frozen-lockfile
```

The browser test toolchain supports Node.js `^22.22.2`, `^24.15.0`, or `>=26.0.0`.

Python runtime code lives under `src/psycheval`; all Python behavior tests live
under `tests` and use normal package imports. Browser modules live under
`src/psycheval/assets/web`, ship as authored ESM, and are exercised by the Node
tests under `web` without an application bundle. The exception is the checked-in
Copilot UI and runtime from `pretty-aui`. Make shared changes in the upstream
`web-dom` recipes or headless packages and rebuild the CLI. Use a trusted
CLI from a tarball or a freshly built checkout. The synchronization command
installs `chat-panel`, `session-organizer` and their dependencies in
`src/psycheval/assets/web/{ui,styles}` and vendors the required browser
entry points under `vendor/pretty-aui`. Both wheels and browser tests consume
these files directly. Keep host customization in the workspace modules and CSS.
The upstream checkout owns `DESIGN.md` and `scripts/compile-design.mjs`,
which generate `tokens.css`. The sync script verifies the CLI version and
SHA-256 digest of its packaged code and assets against `scripts/pretty-aui.lock.json`
before executing it. After inspecting upstream changes, use
`node scripts/vendor-pretty-aui.mjs /path/to/package/bin/pretty-aui.mjs --print-pin`
to obtain the version and digest without executing the CLI. Record the source
tarball or checkout in the lock file alongside those fields. For a modified
checkout, identify the base commit and mark it modified. Reproducing that
build requires the local changes as well.

Sync stages all three generated directories before replacing changed ones.
It records a SHA-256 digest covering the CLI pin and the installed files.
The Node tests run `node scripts/vendor-pretty-aui.mjs --check-installed`
offline to catch drift in either. Use `--check` with the trusted CLI to verify
that it actually regenerates the same files. Only the dialog
organizer is used, so the optional workbench layout stylesheet is omitted.
Review recipe diffs before passing `--overwrite` to adopt upstream changes.

```console
pnpm run vendor:pretty-aui /path/to/package/bin/pretty-aui.mjs --overwrite
pnpm run vendor:pretty-aui /path/to/package/bin/pretty-aui.mjs --check
```

For stylesheet debugging the asset server also exposes the individual recipe
files at `/assets/peval/styles/`. The workspace requests one stylesheet. Its
`workspace` layer precedes the upstream `aui` layers. The document root selects
the light scheme so native scrollbars and form controls match the workspace
even when the system prefers dark colors. Explicit Copilot overrides in
`32-acp-client.css` stay outside the layers.

Keep Harbor-specific adapters at the pinned public `0.24.0` seams under
`psycheval.harbor`; package-wide CLI, trajectory, report, and workspace code
lives directly under `psycheval`. Update the owning reference and closest
deterministic test when a stable interface changes.

The repository-owned `skills/peval` Skill uses progressive references and
assets and is not Python package data. `peval init --skill <skill-dir>` validates
one explicitly selected local Skill and atomically replaces its workspace copy;
plain `peval init` installs nothing. Validate the repository source with the
Skill checker. Follow
[Documentation Ownership](AGENTS.md) for docs changes.

Build artifacts belong in `.local/` and are not authority. Never develop against
real profile databases, credentials, provider configuration, or user
workspaces.

## Source and distribution installation

For source development, expose the editable checkout with
`uv tool install -e . --force`. Consumers install the versioned package using
the [README workflow](../README.md#install). Keep the full dependency constraints
until a broader supported range has been tested; optional Agent executables,
WorkBuddy runtime and repository Skill remain explicit installations.

Build and inspect a candidate in a separate build environment:

```console
UV_PROJECT_ENVIRONMENT=.local/build-env uv sync --frozen --only-group build
UV_PROJECT_ENVIRONMENT=.local/build-env uv build --no-build-isolation --out-dir .local/dist
UV_PROJECT_ENVIRONMENT=.local/build-env uv run --no-sync twine check --strict .local/dist/*
UV_PROJECT_ENVIRONMENT=.local/build-env uv run --no-sync python scripts/check_distribution.py .local/dist
```

On PowerShell set `$env:UV_PROJECT_ENVIRONMENT = '.local/build-env'` before these
commands instead of using the inline environment assignment. The sdist contains
only runtime source, build metadata (including Hatch's `.gitignore` input), README
and required licenses. The wheel is
built from that sdist. Generated metadata is the only payload beyond tracked
source and license copies; the artifact checker compares filenames and bytes.
The project's own code remains MIT. The vendored runtime includes its license
and the notices for bundled code.

PR installation checks export frozen runtime constraints using
`uv export --frozen --no-dev --no-hashes --no-emit-project`, then pass that file to
`scripts/validate_install.py --constraints`. Constraints must not be installed as
requirements. Release acceptance omits constraints and installs into an empty
environment. Neither gate relies on the source checkout to import the package.
CI builds one pure-Python candidate and distributes it to every consumer cell.
The build job also prepares the ECharts smoke fixture using the root importer's
locked version, tarball URL, and integrity in `pnpm-lock.yaml`. The pnpm
configuration retains tarball URLs in that lockfile. The frozen Python build
environment rejects unreadable or malformed locks, non-HTTPS tarball URLs, and
invalid SHA-512 metadata before downloading. It verifies the archive before
extracting the single required asset; release recovery initializes that environment too.
Consumers pass that fixture with `--echarts`; they do not install Node dependencies.

## Publishing a release

The version belongs to `psycheval.harbor.__version__`; update it before creating
the release tag. Build and checking tools are pinned in the build dependency
group and lockfile. README repository links are converted to the same version's
tag only in built metadata; source links remain subject to the docs checker.

Configure verified PyPI and TestPyPI accounts with two-factor authentication.
On each index add a pending Trusted Publisher for project `psycheval`, repository
`wowfun/psycheval`, workflow `publish.yml`, and respectively environment
`pypi` or `testpypi`. Pending publishers do not reserve a project name.
Restrict both GitHub environments to `v*` tags; require maintainer confirmation
for `pypi`. Use separate tag rules to restrict creation to release maintainers
and prevent updates/deletion without granting those operations through a
creation bypass. Configure these controls before pushing the first tag.

Merge the preparation into `main`, wait for its push CI, then push the matching
`v<version>` tag. The publish workflow checks main ancestry and successful
push/main CI for that exact commit. It builds once, saves a 90-day artifact and
SHA-256 receipt, runs the [distribution checks](testing.md#distribution-checks),
and uploads to TestPyPI. It downloads those files, verifies their receipt hashes, and tests
the downloaded wheel in an empty environment with dependencies from PyPI.
Review the rendered TestPyPI description before approving the PyPI
environment. The exact same files then reach PyPI, followed by an index install
and GitHub release. Candidate versions produce GitHub prereleases.
The GitHub release deliberately publishes `receipt.json` alongside the wheel and
sdist so consumers can inspect their commit, tag and SHA-256 provenance.
On a rerun, an existing GitHub release must be published and its three assets
must match the local files by name and digest.

After a partial upload, rerun all jobs of the same workflow run to recover the
original artifact and stage only the missing files. An unexpected file or a
SHA-256 mismatch fails the release. Loss of the original artifact after upload
requires a new version. Index visibility checks and the final package install
have bounded retries. The installed application's smoke checks run once after
installation succeeds. An index with both matching files needs no upload or
environment approval. Only upload jobs receive OIDC permission. Those jobs run
no project code. The GitHub release job has separate repository permissions.

If a published candidate is defective, publish an advisory and a new candidate
version. Yanking is optional and does not protect consumers with an exact pin.
