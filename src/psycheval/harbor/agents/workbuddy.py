"""Windows desktop-bundled WorkBuddy ACP adapter and isolated inspection."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import os
import re
import stat
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from harbor.models.task.config import EnvironmentConfig, TaskOS
from harbor.models.trial.paths import TrialPaths

from ..environment import HostEnvironment, _await_owned_task
from ..measurements import unavailable_marker
from ..windows import open_read_descriptor
from .acp.agent import HostACPAgent
from .acp.protocol import config_option_choices, validate_json_structure
from .workbuddy_usage import (
    MAX_USAGE_BYTES,
    USAGE_FILENAME,
    UsageLimitError,
    capture_usage,
    history_baseline,
    project_usage,
    publish_usage,
)

# Cumulative arguments need separate limits for stored bytes and decoding work.
DEFAULT_WORKBUDDY_MAX_EVIDENCE_BYTES = 512 * 1024 * 1024
DEFAULT_WORKBUDDY_MAX_DECODED_EVIDENCE_BYTES = 8 * 1024**3
MAX_WORKBUDDY_CONFIG_BYTES = 16 * 1024 * 1024
CUSTOM_MODEL_PREFIX = "custom-local:"


def _path(value, label):
    path = Path(value)
    if not path.is_absolute():
        raise ValueError(f"WorkBuddy {label} must be absolute")
    for parent in (path, *path.parents):
        if parent.is_symlink() or parent.is_junction():
            raise ValueError(f"WorkBuddy {label} traverses a link")
    return path


def _read_seed(path, *, label="configuration", maximum=None):
    if maximum is None:
        maximum = MAX_WORKBUDDY_CONFIG_BYTES
    path = _path(path, label)
    before = path.stat(follow_symlinks=False)
    if not stat.S_ISREG(before.st_mode) or before.st_size > maximum:
        raise ValueError(f"WorkBuddy {label} is not a bounded regular file")
    descriptor = open_read_descriptor(path)
    with os.fdopen(descriptor, "rb") as stream:
        opened = os.fstat(stream.fileno())
        current = _path(path, label).stat(follow_symlinks=False)
        if (
            not stat.S_ISREG(opened.st_mode)
            or getattr(opened, "st_file_attributes", 0) & 0x400
            or not os.path.samestat(before, opened)
            or not os.path.samestat(current, opened)
        ):
            raise ValueError(f"WorkBuddy {label} changed while opening")
        if opened.st_size > maximum:
            raise ValueError(f"WorkBuddy {label} exceeds its byte limit")
        content = stream.read(maximum + 1)
    if len(content) > maximum:
        raise ValueError(f"WorkBuddy {label} exceeds its byte limit")
    return content


def _decode_json(content, *, label="configuration"):
    try:
        value = json.loads(content.decode("utf-8"))
        validate_json_structure(value)
    except (ValueError, UnicodeError, RecursionError):
        raise ValueError(f"Invalid WorkBuddy {label}") from None
    return value


def _json(path, *, label="configuration"):
    value = _decode_json(_read_seed(path, label=label), label=label)
    if not isinstance(value, dict):
        raise ValueError(f"Invalid WorkBuddy {label}")
    return value


def _model_seed(path, model_id, *, inspection):
    models = _decode_json(_read_seed(path))
    if not isinstance(models, list) or any(
        not isinstance(model, dict) or not isinstance(model.get("id"), str)
        for model in models
    ):
        raise ValueError("Invalid WorkBuddy model configuration")
    if len({model["id"] for model in models}) != len(models):
        raise ValueError("Duplicate WorkBuddy model identities")
    if inspection:
        public = {
            "id",
            "name",
            "url",
            "vendor",
            "maxInputTokens",
            "maxOutputTokens",
            "onlyReasoning",
            "reasoning",
            "supportsImages",
            "supportsReasoning",
            "supportsToolCall",
            "useCustomProtocol",
        }
        models = [
            {key: value for key, value in model.items() if key in public}
            for model in models
        ]
        for model in models:
            model["apiKey"] = "peval-inspection-placeholder"
    else:
        models = [
            model for model in models if CUSTOM_MODEL_PREFIX + model["id"] == model_id
        ]
    return (json.dumps(models, ensure_ascii=False) + "\n").encode("utf-8")


def _field(document, *keys):
    for key in keys:
        document = document.get(key) if isinstance(document, dict) else None
    return document


def _version(value):
    if not isinstance(value, str) or not value or "\0" in value:
        raise ValueError("Invalid WorkBuddy version configuration")
    return value


PRODUCT_CONFIG_SEED = "cache/acc-product-config-v3.json"


def _version_key(name):
    return tuple(
        int(part) if part else 0 for part in re.split(r"(\d+)", name) if part.isdigit()
    )


def _resolve_layout(installation_dir):
    """Resolve the desktop runtime files inside a WorkBuddy installation.

    Desktop 5.9 keeps one flat layout: ``WorkBuddy.exe`` beside
    ``resources/app.asar.unpacked/cli``. Desktop 5.12+ uses a versioned Squirrel
    layout where the Electron runtime and resources live under
    ``versions/<version>/`` (the runtime is ``WorkBuddy-app.exe``) and the root
    ``WorkBuddy.exe`` is only an update launcher. Return the runtime executable
    and the CLI directory for the selected layout.
    """
    flat_cli = installation_dir / "resources/app.asar.unpacked/cli"
    if flat_cli.is_dir():
        return installation_dir / "WorkBuddy.exe", flat_cli
    layouts = []
    versions = installation_dir / "versions"
    if versions.is_dir():
        for version_dir in versions.iterdir():
            cli = version_dir / "resources/app.asar.unpacked/cli"
            if cli.is_dir():
                layouts.append((version_dir.name, version_dir, cli))
    if layouts:
        _, version_dir, cli = max(layouts, key=lambda item: _version_key(item[0]))
        for name in ("WorkBuddy-app.exe", "WorkBuddy.exe"):
            runtime = version_dir / name
            if runtime.is_file():
                return runtime, cli
        return version_dir / "WorkBuddy-app.exe", cli
    return installation_dir / "WorkBuddy.exe", flat_cli


def _product_config_seed(profile_dir):
    """Resolve the desktop product configuration seed in a profile.

    Desktop 5.9 writes one ``cache/acc-product-config-v3.json``; Desktop 5.12+
    writes one ``acc-product-config-v3-<pid>-<uuid>.json`` per launch and no
    canonical file. Prefer the canonical name, then the most recently modified
    suffixed record carrying a valid authentication identity.
    """
    canonical = profile_dir / PRODUCT_CONFIG_SEED
    if canonical.exists():
        _authentication_id(_json(canonical))
        return canonical
    cache = profile_dir / "cache"
    try:
        entries = list(cache.iterdir())
    except OSError:
        entries = []
    records = [
        entry
        for entry in entries
        if entry.is_file()
        and entry.name.startswith("acc-product-config-v3-")
        and entry.name.endswith(".json")
    ]
    records.sort(key=lambda entry: entry.stat(follow_symlinks=False).st_mtime_ns,
                 reverse=True)
    for entry in records:
        try:
            _authentication_id(_json(entry))
        except ValueError:
            continue
        return entry
    raise ValueError("WorkBuddy product configuration seed is missing")


def _authentication_id(document):
    value = _field(document, "authentication", "id")
    if (
        not isinstance(value, str)
        or not value
        or any(char in value for char in "/\\:\0")
    ):
        raise ValueError("Invalid WorkBuddy authentication identity")
    return value


@dataclass(frozen=True)
class WorkBuddyInspection:
    desktop_version: str
    cli_version: str
    available_models: tuple[dict, ...]
    current_model_id: str | None
    config_options: tuple[dict, ...]


class HostWorkBuddyAgent(HostACPAgent):
    capabilities = HostACPAgent.capabilities.model_copy(update={"skills": True})

    def __init__(
        self,
        *args,
        installation_dir,
        profile_dir,
        auth_file,
        _inspection=False,
        **kwargs,
    ):
        self.installation_dir = _path(installation_dir, "installation_dir")
        self.profile_dir = _path(profile_dir, "profile_dir")
        self.auth_file = _path(auth_file, "auth_file")
        self.runtime_exe, self.cli_dir = _resolve_layout(self.installation_dir)
        product = _json(self.cli_dir / "product.json")
        package = _json(self.cli_dir / "package.json")
        self.desktop_version = _version(product.get("genieVersion"))
        self.cli_version = _version(package.get("version"))
        self._product_config = _product_config_seed(self.profile_dir)
        self._inspection = _inspection
        for path in (
            self.runtime_exe,
            self.cli_dir / "bin/codebuddy",
            self.cli_dir / "dist/codebuddy-lite-wb.mjs",
            self.auth_file,
        ):
            if not _path(path, "runtime file").is_file():
                raise FileNotFoundError(
                    "WorkBuddy runtime or authentication file is missing"
                )
        if any(
            key in kwargs
            for key in (
                "argv",
                "config_dir",
                "authenticate_method_id",
                "tool_result_format",
            )
        ):
            raise ValueError(
                "WorkBuddy owns CLI launch and authentication configuration"
            )
        options = dict(kwargs.pop("config_options", {}) or {})
        if "model" in options:
            raise ValueError("Use model_name for WorkBuddy model selection")
        self._requested_model = kwargs.get("model_name")
        if not _inspection and (
            not isinstance(self._requested_model, str)
            or not self._requested_model
            or "\0" in self._requested_model
        ):
            raise ValueError(
                "WorkBuddy model_name requires an exact advertised model ID"
            )
        options = (
            {}
            if _inspection
            else {
                "model": self._requested_model,
                "mode": "bypassPermissions",
                "multitask": False,
                **options,
            }
        )
        kwargs.setdefault("max_evidence_bytes", DEFAULT_WORKBUDDY_MAX_EVIDENCE_BYTES)
        kwargs.setdefault(
            "max_decoded_evidence_bytes", DEFAULT_WORKBUDDY_MAX_DECODED_EVIDENCE_BYTES
        )
        super().__init__(
            *args,
            argv=[
                str(self.runtime_exe),
                str(Path(__file__).with_name("workbuddy_bootstrap.cjs")),
                str(self.cli_dir / "bin/codebuddy"),
                "--acp",
                "--acp-transport",
                "stdio",
                "--serve",
                "--host",
                "127.0.0.1",
                "--port",
                "0",
                "--auth",
                "password",
                "--setting-sources",
                "none",
                "--no-plugin-management",
            ],
            config_options=options,
            tool_result_format="codebuddy",
            **kwargs,
        )
        # Preserve links for the evidence reader's path checks.
        self.logs_dir = self.logs_dir.absolute()
        self._profile_seeded = False
        self._family_capture = None
        self._usage_digest = None
        self._usage_evidence = None
        self._usage_history_cache = {}
        self._usage_collection_diagnostic = None
        self._usage_collection_error_type = None
        self._agent_metadata = {
            "workbuddy_desktop_version": self.desktop_version,
            "workbuddy_cli_version": self.cli_version,
            "workbuddy_model_id": self._requested_model,
        }

    @staticmethod
    def name():
        return "workbuddy"

    @staticmethod
    def _host(environment):
        host = HostACPAgent._host(environment)
        if host.os != TaskOS.WINDOWS:
            raise TypeError("WorkBuddy ACP requires a native Windows Host")
        return host

    async def setup(self, environment):
        await super().setup(environment)
        if self._profile_seeded:
            return
        config = Path(self._child_env["XDG_CONFIG_HOME"])
        seeds = [
            ("models.json", self.profile_dir / "models.json"),
            ("keyblob", self.profile_dir / "keyblob"),
            ("device-id", self.profile_dir / "device-id"),
            (PRODUCT_CONFIG_SEED, self._product_config),
        ]
        for name, seed in seeds:
            source = _path(seed, "profile seed")
            try:
                content = (
                    _model_seed(
                        source, self._requested_model, inspection=self._inspection
                    )
                    if name == "models.json"
                    else _read_seed(source)
                )
            except FileNotFoundError:
                if name == PRODUCT_CONFIG_SEED:
                    raise ValueError(
                        "WorkBuddy product configuration seed is missing"
                    ) from None
                continue
            else:
                destination = config / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(content)
        product_path = config / PRODUCT_CONFIG_SEED
        auth_id = _authentication_id(_json(product_path))
        auth = (
            Path(self._child_env["LOCALAPPDATA"])
            / "CodeBuddyExtension/Data/Public/auth"
            / (auth_id + ".info")
        )
        auth.parent.mkdir(parents=True, exist_ok=True)
        auth.write_bytes(_read_seed(self.auth_file))
        self._child_env.update(
            PEVAL_WORKBUDDY_BOOTSTRAP_PYTHON=sys.executable,
            PEVAL_WORKBUDDY_BOOTSTRAP_TIMEOUT_MS=str(
                math.ceil(self.handshake_timeout_sec * 1000)
            ),
            CODEBUDDY_CONFIG_DIR=str(config),
            WORKBUDDY_CONFIG_DIR=str(config),
            ACC_PRODUCT_CONFIG_PATH=str(product_path),
            ELECTRON_RUN_AS_NODE="1",
            CODEBUDDY_FORCE_HEADLESS_BUNDLE="0",
            CODEBUDDY_FORCE_LITE_WB_BUNDLE="1",
            CODEBUDDY_DISABLE_COMPILE_CACHE="1",
            DISABLE_AUTOUPDATER="1",
            DISABLE_TELEMETRY="1",
            CODEBUDDY_DISABLE_CRON="1",
            CODEBUDDY_DISABLE_AUTO_MEMORY="1",
            CODEBUDDY_DISABLE_SESSION_HISTORY_CLEANUP="1",
            CODEBUDDY_HOST="workbuddy-desktop",
        )
        if self.skills_dir:
            self._child_env["CODEBUDDY_SESSION_SKILL_DIRS"] = str(
                environment.native_path(self.skills_dir)
            )
        self._profile_seeded = True

    def populate_context_post_run(self, context):
        context.n_input_tokens = None
        context.n_output_tokens = None
        context.n_cache_tokens = None
        try:
            super().populate_context_post_run(context)
        finally:
            if not getattr(self, "_measurement_marker", None):
                from ..measurements import unavailable

                self._measurement_marker = unavailable(
                    self.logs_dir,
                    producer={
                        "name": "workbuddy",
                        "version": self.cli_version,
                        "desktop_version": self.desktop_version,
                    },
                    invocation_id=self._invocation_id,
                )
            context.metadata = {
                **(context.metadata or {}),
                "measurements": getattr(self, "_measurement_marker", None)
                or unavailable_marker(),
            }
        context.metadata.update(
            workbuddy_desktop_version=self.desktop_version,
            workbuddy_cli_version=self.cli_version,
            workbuddy_model_id=self._requested_model,
        )
        if self._usage_evidence is not None:
            context.metadata["workbuddy_usage"] = self._usage_evidence

    def _prepare_evidence_summary(self, summary):
        captured = getattr(self, "_family_capture", None)
        if captured:
            summary["family_parent_calls"] = captured["parent_calls"]
        return summary

    def _enrich_trajectory(self, trajectory, summary):
        from .workbuddy_family import attach

        data = trajectory.to_json_dict()
        captured = getattr(self, "_family_capture", None)
        path = self.logs_dir / USAGE_FILENAME
        if self._usage_digest is None:
            if captured:
                data = attach(data, captured)
            data.setdefault("extra", {})["workbuddy_usage"] = {
                "status": "unavailable",
                "diagnostics": [
                    self._usage_collection_diagnostic or "native_usage_unavailable"
                ],
                "error_type": self._usage_collection_error_type,
            }
            self._usage_evidence = data["extra"]["workbuddy_usage"]
            self._publish_measurements(data, summary, None)
            data["extra"]["measurements"] = self._measurement_marker
            return type(trajectory).model_validate(data)
        evidence = None
        try:
            content = _read_seed(path, label="usage evidence", maximum=MAX_USAGE_BYTES)
            if (
                len(content) > MAX_USAGE_BYTES
                or hashlib.sha256(content).hexdigest() != self._usage_digest
            ):
                raise ValueError("changed_usage_evidence")
            evidence = _decode_json(content, label="usage evidence")
            if (
                evidence.get("invocation_id") != summary["invocation_id"]
                or evidence.get("session_id") != summary["session_id"]
            ):
                raise ValueError("unrelated_usage_evidence")
            data = project_usage(data, evidence, self._usage_digest)
            type(trajectory).model_validate(data)
        except Exception:  # noqa: BLE001 - optional telemetry cannot change execution.
            evidence = None
            data = trajectory.to_json_dict()
            data.setdefault("extra", {})["workbuddy_usage"] = {
                "status": "unavailable",
                "diagnostics": ["invalid_usage_evidence"],
                "error_type": None,
            }
            type(trajectory).model_validate(data)
        if captured:
            data = attach(data, captured)
        self._usage_evidence = data["extra"]["workbuddy_usage"]
        self._publish_measurements(data, summary, evidence)
        data.setdefault("extra", {})["measurements"] = self._measurement_marker
        return type(trajectory).model_validate(data)

    def _publish_measurements(self, data, summary, usage):
        from ..measurements import publish, trajectory_tools
        from .workbuddy_usage import usage_observations

        try:
            observations, expected, covered, diagnostics = (
                usage_observations(usage)
                if usage is not None
                else ({}, set(), set(), ["native_usage_unavailable"])
            )
            records = list(trajectory_tools(data))
            captured = getattr(self, "_family_capture", None)
            if captured:
                records.extend(captured["usage"])
                for _, child in captured["children"].values():
                    records.extend(
                        {**row, "scope": "child"} for row in trajectory_tools(child)
                    )
            for request in sorted(expected):
                observation = observations.get(request)
                records.append(
                    {
                        "type": "request",
                        "id": request,
                        "request_id": request,
                        "session_id": summary["session_id"],
                        "scope": "main",
                        "input_tokens": getattr(observation, "prompt_tokens", None),
                        "output_tokens": getattr(
                            observation, "completion_tokens", None
                        ),
                        "cached_tokens": getattr(observation, "cached_tokens", None),
                    }
                )
            self._measurement_marker = publish(
                self.logs_dir,
                records,
                producer={
                    "name": "workbuddy",
                    "version": self.cli_version,
                    "desktop_version": self.desktop_version,
                },
                invocation_id=summary["invocation_id"],
                session_id=summary["session_id"],
                capabilities={
                    "logical_steps": {
                        "status": "unavailable",
                        "reason": "native_first_output_and_retry_identity_unavailable",
                        "evidence": "private history has usage and completed message timestamps; phase updates lack verified attempt linkage",
                    },
                    "usage": {
                        "status": "verified" if usage is not None else "unavailable",
                        "evidence": USAGE_FILENAME,
                    },
                },
                complete=summary.get("protocol_complete") and not diagnostics,
                diagnostics=diagnostics,
            )
        except Exception as error:
            self.logger.warning(
                "WorkBuddy measurement unavailable (%s)", type(error).__name__
            )
            self._measurement_marker = unavailable_marker()

    def _collect_usage(self, root, baseline):
        stage = "read_summary"
        try:
            summary = _json(self.logs_dir / "acp.summary.json", label="ACP summary")
            if (
                summary.get("invocation_id") == self._invocation_id
                and summary.get("cleanup_complete")
                and summary.get("prompt_submitted")
            ):
                from .workbuddy_family import capture

                try:
                    self._family_capture = capture(
                        root,
                        summary,
                        baseline,
                        {
                            "name": "workbuddy",
                            "version": self.cli_version,
                            "model_name": self.model_name,
                        },
                        directory=self.logs_dir,
                    )
                except Exception as error:  # noqa: BLE001 - usage remains independent.
                    self._family_capture = {
                        "children": {},
                        "parent_calls": set(),
                        "diagnostics": ["family_capture_unavailable"],
                        "usage": [],
                    }
                    self.logger.warning(
                        "WorkBuddy family collection unavailable (%s)",
                        type(error).__name__,
                    )
                stage = "capture_usage"
                evidence = capture_usage(
                    root, self.logs_dir, summary, baseline, self.cli_version
                )
                stage = "publish_usage"
                self._usage_digest = publish_usage(
                    self.logs_dir / USAGE_FILENAME, evidence
                )
                if evidence["diagnostics"]:
                    self.logger.warning(
                        "WorkBuddy usage collection incomplete (%s)",
                        ",".join(evidence["diagnostics"]),
                    )
        except Exception as error:  # noqa: BLE001 - preserve the primary execution error.
            self._usage_collection_error_type = type(error).__name__
            self._usage_collection_diagnostic = (
                str(error)
                if isinstance(error, UsageLimitError)
                else "native_usage_unavailable"
            )
            self.logger.warning(
                "WorkBuddy usage collection unavailable "
                "(stage=%s, error_type=%s, diagnostic=%s)",
                stage,
                self._usage_collection_error_type,
                self._usage_collection_diagnostic,
            )

    async def _run_invocation(self, action, instruction, environment):
        if self._inspection and action != "inspect":
            raise ValueError("WorkBuddy inspection cannot submit prompts")
        self._invocation_id = None
        self._invocation_host(environment)
        self._family_capture = None
        self._usage_digest = None
        self._usage_evidence = None
        self._measurement_marker = None
        self._usage_collection_diagnostic = None
        self._usage_collection_error_type = None
        usage_path = self.logs_dir / USAGE_FILENAME
        usage_path.unlink(missing_ok=True)
        usage_path.with_suffix(".tmp").unlink(missing_ok=True)
        if action == "inspect":
            return await super()._run_invocation(action, instruction, environment)
        root = Path(self._child_env["CODEBUDDY_CONFIG_DIR"]) / "projects"
        baseline = await _await_owned_task(
            asyncio.create_task(
                asyncio.to_thread(
                    history_baseline,
                    root,
                    self.max_evidence_bytes,
                    cache=self._usage_history_cache,
                )
            )
        )
        primary_error = None
        try:
            return await super()._run_invocation(action, instruction, environment)
        except BaseException as error:
            primary_error = error
            raise
        finally:
            try:
                await _await_owned_task(
                    asyncio.create_task(
                        asyncio.to_thread(self._collect_usage, root, baseline)
                    )
                )
            except BaseException as error:
                if primary_error is None:
                    raise
                primary_error.add_note(
                    f"WorkBuddy usage cleanup failed: {type(error).__name__}"
                )


async def inspect_workbuddy(
    *, installation_dir, profile_dir, auth_file, handshake_timeout_sec=60.0
):
    """Inspect a desktop profile through ACP without submitting model requests."""
    with tempfile.TemporaryDirectory(prefix="workbuddy-inspect-") as directory:
        root = Path(directory)
        environment_dir = root / "environment"
        environment_dir.mkdir()
        paths = TrialPaths(root / "trial")
        paths.mkdir()
        host = HostEnvironment(
            environment_dir=environment_dir,
            environment_name="workbuddy-inspect",
            session_id="inspection",
            trial_paths=paths,
            task_env_config=EnvironmentConfig(workdir="/workspace"),
            host_access={"filesystem": True, "process": True},
            workspace_baseline="none",
            workdir_root=root / "workspaces",
            logger=logging.getLogger(__name__),
        )
        agent = HostWorkBuddyAgent(
            installation_dir=installation_dir,
            profile_dir=profile_dir,
            auth_file=auth_file,
            _inspection=True,
            logs_dir=paths.agent_dir,
            handshake_timeout_sec=handshake_timeout_sec,
        )
        try:
            await host.start(False)
            await agent.setup(host)
            summary = await agent._invoke("inspect", "", host)
            options = summary.get("config_options", [])
            model = next((option for option in options if option["id"] == "model"), {})
            choices = config_option_choices(model)
            return WorkBuddyInspection(
                agent.desktop_version,
                agent.cli_version,
                tuple(
                    {
                        "modelId": choice["value"],
                        "name": choice["name"],
                        **(
                            {"description": choice["description"]}
                            if "description" in choice
                            else {}
                        ),
                    }
                    for choice in choices
                ),
                model.get("currentValue"),
                tuple(options),
            )
        finally:
            await host.stop(True)
