"""Owned native ACP subprocess, strict SDK transport and descendant settlement."""

from __future__ import annotations

import asyncio
import ctypes
import json
import os
import shutil
import signal
import sys
from pathlib import Path

from ...ask_user import (
    ASK_USER_EVENTS_FILENAME,
    AskUserOption,
    AskUserQuestion,
    AskUserSession,
    normalize_questions,
    parse_ask_user_config,
)
from .protocol import (
    FORCED_CLEANUP_RESERVE_SEC,
    KILL_REAP_RESERVE_SEC,
    MAX_FRAME,
    EvidenceBudget,
    EvidenceWriter,
    ProtocolError,
    StrictTransport,
    config_option_choices,
    evidence_manifest,
)


def _format_workbuddy_answers(questions, decisions):
    answers = {}
    for question, decision in zip(questions, decisions, strict=True):
        if decision.outcome != "answered":
            continue
        if decision.custom_answer is not None:
            answers[question.id] = decision.custom_answer
        elif question.multi_select:
            answers[question.id] = list(decision.selected_options)
        elif decision.selected_options:
            answers[question.id] = decision.selected_options[0]
    return answers


def _extract_schema_options(
    schema: dict,
) -> tuple[tuple[AskUserOption, ...], dict[tuple[str, str], object]]:
    options: list[AskUserOption] = []
    raw_by_pair: dict[tuple[str, str], object] = {}

    def _add(label: str, raw_val: object, description: str = "") -> None:
        val_str = str(raw_val)
        option = AskUserOption(label=label, description=description, value=val_str)
        options.append(option)
        raw_by_pair[(option.label, option.effective_value)] = raw_val

    choices = None
    if schema.get("type") == "array" and isinstance(schema.get("items"), dict):
        items = schema["items"]
        choices = items.get("anyOf") or items.get("oneOf")
        if choices is None and isinstance(items.get("enum"), list):
            enum_names = items.get("enumNames") or []
            for idx, val in enumerate(items["enum"]):
                label = (
                    str(enum_names[idx])
                    if idx < len(enum_names) and enum_names[idx]
                    else str(val)
                )
                _add(label, val)
            return tuple(options), raw_by_pair
    else:
        choices = schema.get("oneOf") or schema.get("anyOf")
        if choices is None and isinstance(schema.get("enum"), list):
            enum_names = schema.get("enumNames") or []
            for idx, val in enumerate(schema["enum"]):
                label = (
                    str(enum_names[idx])
                    if idx < len(enum_names) and enum_names[idx]
                    else str(val)
                )
                _add(label, val)
            return tuple(options), raw_by_pair
    if isinstance(choices, list):
        for entry in choices:
            if not isinstance(entry, dict) or "const" not in entry:
                continue
            raw_val = entry["const"]
            label = str(entry.get("title") or raw_val)
            description = str(entry.get("description") or "")
            _add(label, raw_val, description)
    return tuple(options), raw_by_pair


def _parse_elicitation_form(message: str, requested_schema: dict):
    properties = requested_schema.get("properties")
    if not isinstance(properties, dict):
        return (), {}, False
    raw_required = requested_schema.get("required")
    required_keys = (
        {key for key in raw_required if isinstance(key, str)}
        if isinstance(raw_required, list)
        else set()
    )
    questions: list[AskUserQuestion] = []
    field_specs: dict[str, dict] = {}
    for key, raw_prop in properties.items():
        if not isinstance(raw_prop, dict):
            continue
        prop_type = raw_prop.get("type")
        header = str(raw_prop.get("title") or "")
        question_text = str(raw_prop.get("description") or header or message or key)
        multi_select = prop_type == "array"
        options, raw_by_pair = _extract_schema_options(raw_prop)
        accepts_free_text = (not options) and (prop_type in (None, "string"))
        if not options and not accepts_free_text:
            # Typed optionless properties (boolean, number, integer, object, array)
            # cannot be satisfied with a free-text string answer.
            if key in required_keys:
                return (), {}, True
            continue
        questions.append(
            AskUserQuestion(
                id=key,
                question=question_text,
                header=header,
                options=options,
                multi_select=multi_select,
            )
        )
        field_specs[key] = {
            "type": prop_type,
            "has_options": bool(options),
            "raw_by_pair": raw_by_pair,
            "accepts_free_text": accepts_free_text,
        }
    return tuple(questions), field_specs, False


def _build_elicitation_content(questions, decisions, field_specs):
    content = {}
    for question, decision in zip(questions, decisions, strict=True):
        if decision.outcome != "answered":
            return None
        spec = field_specs.get(question.id, {})
        raw_by_pair = spec.get("raw_by_pair") or {}
        if decision.custom_answer is not None:
            if not spec.get("accepts_free_text"):
                return None
            content[question.id] = decision.custom_answer
        elif decision.selected_values:
            resolved = [
                raw_by_pair.get((label, value), value)
                for label, value in zip(
                    decision.selected_options,
                    decision.selected_values,
                    strict=True,
                )
            ]
            if question.multi_select:
                content[question.id] = resolved
            else:
                content[question.id] = resolved[0]
        else:
            return None
    return content


def _subreaper():
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(36, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "cannot own ACP descendants")


def _save(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n",
        encoding="utf-8",
    )
    temporary.replace(path)


class Client:
    def __init__(
        self,
        summary,
        directory,
        policy,
        stopping,
        evidence,
        *,
        ask_user_session: AskUserSession | None = None,
        tool_result_format: str = "acp",
    ):
        self.evidence = evidence
        self.summary, self.directory, self.policy, self.stopping = (
            summary,
            directory,
            policy,
            stopping,
        )
        self.ask_user_session = ask_user_session
        self.tool_result_format = tool_result_format
        self.connection = None

    async def session_update(self, **kwargs):
        pass  # Authoritative evidence was already recorded at the byte boundary.

    def _retain_ask_summary(self, source: str, tool_call_id, batch) -> None:
        record = {
            "source": source,
            "tool_call_id": tool_call_id,
            "sequence": batch.sequence,
            "all_answered": batch.all_answered,
            "question_count": len(batch.decisions),
        }
        try:
            self.evidence.retain(record)
        except ProtocolError:
            self.stopping.set()
            raise
        self.summary.setdefault("ask_user_calls", []).append(record)

    async def ext_method(self, method: str, params: dict):
        from acp.exceptions import RequestError

        normalized = method.lstrip("_")
        if (
            normalized == "codebuddy.ai/question"
            and self.tool_result_format == "codebuddy"
            and self.ask_user_session is not None
        ):
            if self.stopping.is_set():
                return {"outcome": "cancelled", "reason": "stopping"}
            schema = params.get("schema") if isinstance(params, dict) else None
            raw_questions = (
                schema.get("questions") if isinstance(schema, dict) else None
            )
            if not isinstance(raw_questions, list) or not raw_questions:
                return {"outcome": "cancelled", "reason": "empty questions"}
            questions = normalize_questions(raw_questions)
            tool_call_id = (
                str(params["toolCallId"])
                if isinstance(params, dict) and params.get("toolCallId") is not None
                else None
            )
            session_id = (
                str(params["sessionId"])
                if isinstance(params, dict) and params.get("sessionId") is not None
                else None
            )
            batch = self.ask_user_session.answer_batch(
                questions,
                source="workbuddy_acp_ext",
                tool_call_id=tool_call_id,
                session_id=session_id,
            )
            self._retain_ask_summary("workbuddy_acp_ext", tool_call_id, batch)
            if not batch.all_answered:
                return {"outcome": "cancelled", "reason": "policy declined question"}
            return {
                "outcome": "submitted",
                "answers": _format_workbuddy_answers(questions, batch.decisions),
            }
        raise RequestError.method_not_found(f"_{normalized}")

    async def create_elicitation(self, message: str, mode, **kwargs):
        from acp.schema import (
            AcceptElicitationResponse,
            CancelElicitationResponse,
            DeclineElicitationResponse,
            ElicitationFormRequestMode,
            ElicitationFormSessionMode,
        )

        if self.stopping.is_set():
            return CancelElicitationResponse(action="cancel")
        if self.ask_user_session is None or not isinstance(
            mode, (ElicitationFormSessionMode, ElicitationFormRequestMode)
        ):
            return DeclineElicitationResponse(action="decline")
        schema_dict = mode.requested_schema.model_dump(
            mode="json", by_alias=True, exclude_none=True
        )
        questions, field_specs, has_unsatisfiable_required = _parse_elicitation_form(
            message, schema_dict
        )
        if has_unsatisfiable_required or not questions:
            return DeclineElicitationResponse(action="decline")
        tool_call_id = getattr(mode, "tool_call_id", None)
        session_id = getattr(mode, "session_id", None)
        batch = self.ask_user_session.answer_batch(
            questions,
            source="acp_elicitation",
            tool_call_id=tool_call_id,
            session_id=session_id,
        )
        self._retain_ask_summary("acp_elicitation", tool_call_id, batch)
        if not batch.all_answered:
            return DeclineElicitationResponse(action="decline")
        content = _build_elicitation_content(questions, batch.decisions, field_specs)
        if content is None:
            return DeclineElicitationResponse(action="decline")
        return AcceptElicitationResponse(action="accept", content=content)

    async def request_permission(self, session_id, tool_call, options, **kwargs):
        from acp.schema import RequestPermissionResponse

        tool_meta = getattr(tool_call, "field_meta", None) or {}
        raw_input = getattr(tool_call, "raw_input", None)
        is_workbuddy_ask = (
            self.tool_result_format == "codebuddy"
            and self.ask_user_session is not None
            and (
                (
                    isinstance(tool_meta, dict)
                    and tool_meta.get("codebuddy.ai/toolName") == "AskUserQuestion"
                )
                or getattr(tool_call, "title", None) == "AskUserQuestion"
            )
            and isinstance(raw_input, dict)
            and isinstance(raw_input.get("questions"), list)
            and bool(raw_input["questions"])
        )
        if is_workbuddy_ask:
            if self.stopping.is_set():
                return RequestPermissionResponse.model_validate(
                    {"outcome": {"outcome": "cancelled"}}
                )
            questions = normalize_questions(raw_input["questions"])
            batch = self.ask_user_session.answer_batch(
                questions,
                source="workbuddy_acp",
                tool_call_id=tool_call.tool_call_id,
                session_id=session_id,
            )
            self._retain_ask_summary("workbuddy_acp", tool_call.tool_call_id, batch)
            resolve_params = {
                "sessionId": session_id,
                "toolCallId": tool_call.tool_call_id,
                "decision": "allow" if batch.all_answered else "deny",
            }
            if batch.all_answered:
                resolve_params["answers"] = _format_workbuddy_answers(
                    questions, batch.decisions
                )
            if self.connection is not None:
                await self.connection.ext_method(
                    "codebuddy.ai/resolveInterruption", resolve_params
                )
            selected = None
            if batch.all_answered:
                for kind in ("allow_once", "allow_always"):
                    selected = next(
                        (option for option in options if option.kind == kind), None
                    )
                    if selected is not None:
                        break
            outcome = (
                {"outcome": "selected", "optionId": selected.option_id}
                if selected is not None
                else {"outcome": "cancelled"}
            )
            record = {
                "session_id": session_id,
                "tool_call_id": tool_call.tool_call_id,
                "policy": "ask_user",
                "outcome": outcome,
            }
            try:
                self.evidence.retain(record)
            except ProtocolError:
                self.stopping.set()
                raise
            self.summary.setdefault("permissions", []).append(record)
            return RequestPermissionResponse.model_validate({"outcome": outcome})

        preferred = (
            ["allow_once", "allow_always"]
            if self.policy == "allow"
            else ["reject_once", "reject_always"]
        )
        selected = None
        if not self.stopping.is_set():
            for kind in preferred:
                selected = next(
                    (option for option in options if option.kind == kind), None
                )
                if selected is not None:
                    break
        outcome = (
            {"outcome": "selected", "optionId": selected.option_id}
            if selected
            else {"outcome": "cancelled"}
        )
        record = {
            "session_id": session_id,
            "tool_call_id": tool_call.tool_call_id,
            "policy": self.policy,
            "outcome": outcome,
        }
        try:
            self.evidence.retain(record)
        except ProtocolError:
            self.stopping.set()
            raise
        self.summary.setdefault("permissions", []).append(record)
        if selected is None and not self.stopping.is_set():
            self.summary["permission_policy_unsupported"] = True
            self.stopping.set()
        return RequestPermissionResponse.model_validate({"outcome": outcome})


async def _wait_cleanup(work, stopping, deadline):
    task = asyncio.ensure_future(work)
    interrupt = asyncio.create_task(stopping.wait())
    try:
        done, _ = await asyncio.wait(
            [task, interrupt],
            timeout=max(0, deadline - asyncio.get_running_loop().time()),
            return_when=asyncio.FIRST_COMPLETED,
        )
        if task in done:
            return task.result()
    finally:
        interrupt.cancel()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, interrupt, return_exceptions=True)


async def _discard(reader):
    if reader is not None:
        while await reader.read(64 * 1024):
            pass


async def _settle(
    process,
    connection,
    prompt,
    stopping,
    budget,
    summary,
    adapter=None,
    *,
    deadline=None,
    stderr_task=None,
):
    loop = asyncio.get_running_loop()
    started = loop.time()
    stage_started = started
    stage_times = {}

    def stage(name):
        nonlocal stage_started
        previous = summary.get("cleanup_stage", "cooperative")
        stage_times[previous] = round(loop.time() - stage_started, 3)
        stage_started = loop.time()
        summary["cleanup_stage"] = name

    deadline = loop.time() + budget if deadline is None else deadline
    forced_at = deadline - FORCED_CLEANUP_RESERVE_SEC
    fatal = summary.get("protocol_complete") is False or summary.get("error_type")
    if not fatal:
        if (
            prompt is not None
            and not prompt.done()
            and connection is not None
            and summary.get("session_id")
        ):
            try:
                await _wait_cleanup(
                    connection.cancel(session_id=summary["session_id"]),
                    stopping,
                    forced_at,
                )
                await _wait_cleanup(
                    asyncio.shield(prompt), stopping, min(loop.time() + 30, forced_at)
                )
            except Exception:
                pass
        if process.stdin and not process.stdin.is_closing():
            process.stdin.close()
        await _wait_cleanup(process.wait(), stopping, forced_at)

    first_error = None
    draining = None
    summary["cleanup_complete"] = False
    try:
        stage("protocol")
        if connection is not None:
            try:
                await asyncio.wait_for(
                    connection.close(), min(1.0, max(0, deadline - loop.time()))
                )
            except Exception as exc:
                first_error = exc
                summary["cleanup_error_stage"] = "protocol"
        if first_error is None:
            # close() has joined the SDK receiver; this is now stdout's sole owner.
            draining = asyncio.create_task(_discard(getattr(process, "stdout", None)))
        if process.stdin and not process.stdin.is_closing():
            process.stdin.close()
        stage("process")
        try:
            await _settle_process(process, deadline, summary, adapter)
        except Exception as exc:
            if first_error is None:
                first_error = exc
                summary["cleanup_error_stage"] = "process"
        stage("pipes")
        tasks = [task for task in (draining, stderr_task) if task is not None]
        if tasks:
            try:
                await asyncio.wait_for(
                    asyncio.gather(*tasks), max(0, deadline - loop.time())
                )
            except Exception as exc:
                if first_error is None:
                    first_error = exc
                    summary["cleanup_error_stage"] = "pipes"
        stage("tasks")
        if prompt is not None:
            if not prompt.done():
                prompt.cancel()
            try:
                await asyncio.wait_for(
                    asyncio.gather(prompt, return_exceptions=True),
                    max(0.01, deadline - loop.time()),
                )
            except Exception as exc:
                if first_error is None:
                    first_error = exc
                    summary["cleanup_error_stage"] = "tasks"
        if first_error is not None:
            raise first_error
        summary["cleanup_complete"] = True
    finally:
        stage_times[summary.get("cleanup_stage", "cooperative")] = round(
            loop.time() - stage_started, 3
        )
        summary["cleanup_diagnostics"] = {
            "stage_elapsed_sec": stage_times,
            "elapsed_sec": round(loop.time() - started, 3),
            "remaining_sec": round(max(0, deadline - loop.time()), 3),
            "agent_exit_code": process.returncode,
            "stdout_eof": process.stdout.at_eof()
            if getattr(process, "stdout", None) is not None
            else None,
            "stderr_eof": process.stderr.at_eof()
            if getattr(process, "stderr", None) is not None
            else None,
        }
        if adapter is not None and hasattr(adapter, "diagnostics"):
            summary["cleanup_diagnostics"].update(adapter.diagnostics(process))
        tasks = [task for task in (draining, stderr_task) if task is not None]
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def _settle_process(process, deadline, summary, adapter):
    loop = asyncio.get_running_loop()
    if adapter is not None:
        await adapter.settle(process, max(0, deadline - loop.time()))
        summary["agent_exit_code"] = process.returncode
        return
    import psutil

    parent = psutil.Process()
    signaled = set()
    delay = 0.02
    while loop.time() < deadline:
        children = await asyncio.to_thread(parent.children, recursive=True)
        if process.returncode is not None and not children:
            summary["agent_exit_code"] = process.returncode
            return
        for child in children:
            try:
                forced = loop.time() >= deadline - KILL_REAP_RESERVE_SEC
                # psutil's Process identity uses kernel start time on Linux;
                # its public wall-clock create_time can change after NTP updates.
                identity = (child, forced)
                if identity not in signaled:
                    child.kill() if forced else child.terminate()
                    signaled.add(identity)
            except psutil.NoSuchProcess:
                pass
        # asyncio owns the direct ACP child; only reap adopted direct children.
        for child in children:
            try:
                if child.pid != process.pid and child.ppid() == parent.pid:
                    os.waitpid(child.pid, os.WNOHANG)
            except (ChildProcessError, ProcessLookupError, psutil.NoSuchProcess):
                pass
        await asyncio.sleep(min(delay, max(0, deadline - loop.time())))
        delay = min(delay * 2, 0.25)
    summary["surviving_descendants"] = [
        child.pid for child in await asyncio.to_thread(parent.children, recursive=True)
    ]
    raise TimeoutError("ACP descendants did not settle")


async def run(config_path: Path):
    from acp import connect_to_agent

    config = json.loads(config_path.read_text(encoding="utf-8"))
    directory, state = config_path.parent, Path(config["state"])
    summary = {
        "invocation_id": config["invocation_id"],
        "prompt_submitted": False,
        "protocol_complete": True,
        "cleanup_complete": False,
        "stage": "launch",
        "host_os": "windows" if sys.platform == "win32" else "linux",
    }
    stopping = asyncio.Event()
    loop = asyncio.get_running_loop()
    if sys.platform == "win32":
        from ...windows import WindowsProcessAdapter

        adapter = WindowsProcessAdapter()
        for signum in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signum, lambda *_: loop.call_soon_threadsafe(stopping.set))
    else:
        adapter = None
        for signum in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(signum, stopping.set)
        _subreaper()
    excluded = ("PEVAL_",) + (
        ("CODEBUDDY_", "WORKBUDDY_", "ACC_PRODUCT_")
        if config.get("tool_result_format") == "codebuddy"
        else ()
    )
    if config.get("tool_result_format") == "dsh":
        excluded += ("DSH_", "DEEPSEEK_")
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(excluded)
    }
    environment.update(config["child_env"])
    evidence = EvidenceBudget(
        summary, config["max_evidence_bytes"], config.get("max_decoded_evidence_bytes")
    )
    stderr = None
    process = connection = transport = prompt = None
    stderr_task = None
    setup_deadline = loop.time() + config["handshake_timeout_sec"]

    async def drain_stderr(reader):
        discarded = False
        while chunk := await reader.read(64 * 1024):
            if not discarded:
                try:
                    stderr.write(chunk)
                except ProtocolError:
                    discarded = True
                    stopping.set()
                except OSError:
                    summary.update(protocol_complete=False, error_type="OSError")
                    discarded = True
                    stopping.set()

    async def request(stage, work):
        summary["stage"] = stage
        task = asyncio.create_task(work)
        interrupt = asyncio.create_task(stopping.wait())
        try:
            done, _ = await asyncio.wait(
                [task, interrupt],
                timeout=max(0, setup_deadline - loop.time()),
                return_when=asyncio.FIRST_COMPLETED,
            )
            if task in done:
                return task.result()
            if interrupt in done:
                raise RuntimeError("ACP handshake cancelled")
            raise TimeoutError("ACP handshake deadline exceeded")
        finally:
            interrupt.cancel()
            if not task.done():
                task.cancel()
            await asyncio.gather(task, interrupt, return_exceptions=True)

    try:
        raw_ask_user = config.get("ask_user_policy")
        ask_user_session = (
            AskUserSession(
                parse_ask_user_config(raw_ask_user),
                events_path=directory / ASK_USER_EVENTS_FILENAME,
            )
            if raw_ask_user is not None
            else None
        )
        result_format = config.get("tool_result_format", "acp")
        allow_elicitation = ask_user_session is not None and result_format not in {
            "codebuddy",
            "dsh",
        }
        # Reserve every gzip trailer before launching a child.
        stderr = EvidenceWriter(directory / "acp.stderr.log.gz", evidence)
        transport = StrictTransport(
            None,
            None,
            directory,
            summary,
            evidence,
            result_format=result_format,
            allow_elicitation=allow_elicitation,
        )
        kwargs = dict(
            cwd=config.get("process_cwd", config["cwd"]),
            env=environment,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            limit=MAX_FRAME + 1,
        )
        if adapter is not None:
            process = await adapter.spawn(config["argv"], **kwargs)
        else:
            process = await asyncio.create_subprocess_exec(
                *config["argv"], start_new_session=True, **kwargs
            )
        stderr_task = asyncio.create_task(drain_stderr(process.stderr))
        transport.reader, transport.writer = process.stdout, process.stdin
        if result_format == "codebuddy":
            transport.expected_model = config["config_options"].get("model")
        client = Client(
            summary,
            directory,
            config["permission_mode"],
            stopping,
            evidence,
            ask_user_session=ask_user_session,
            tool_result_format=result_format,
        )
        connection = connect_to_agent(
            client, transport, use_unstable_protocol=allow_elicitation
        )
        client.connection = connection
        client_capabilities: dict = {"session": {"configOptions": {"boolean": {}}}}
        if ask_user_session is not None:
            if result_format == "codebuddy":
                client_capabilities["_meta"] = {"codebuddy.ai": {"question": True}}
            elif allow_elicitation:
                client_capabilities["elicitation"] = {"form": {}}
        initialization = await request(
            "initialize",
            connection.initialize(
                protocol_version=1,
                client_capabilities=client_capabilities,
            ),
        )
        init = initialization.model_dump(mode="json", by_alias=True, exclude_none=True)
        if init["protocolVersion"] != 1:
            raise ProtocolError("ACP version negotiation failed")
        evidence.retain(init.get("agentInfo"))
        summary["agent_info"] = init.get("agentInfo")
        capabilities = init.get("agentCapabilities", {})
        method = config.get("authenticate_method_id")
        if method is not None:
            if not any(item["id"] == method for item in init.get("authMethods", [])):
                raise ValueError("requested authentication method is unavailable")
            await request("authenticate", connection.authenticate(method_id=method))
        servers = []
        for server in config["mcp_servers"]:
            kind = server.get("transport", "stdio")
            if kind == "streamable-http":
                kind = "http"
            if kind == "stdio":
                command = shutil.which(server["command"])
                if command is None:
                    raise ValueError("MCP executable is unavailable")
                servers.append(
                    {
                        "type": "stdio",
                        "name": server["name"],
                        "command": command,
                        "args": server.get("args", []),
                        "env": [
                            {"name": key, "value": value}
                            for key, value in server.get("env", {}).items()
                        ],
                    }
                )
            else:
                if not capabilities.get("mcpCapabilities", {}).get(kind):
                    raise ValueError("MCP transport is not supported by Agent")
                servers.append(
                    {
                        "type": kind,
                        "name": server["name"],
                        "url": server["url"],
                        "headers": [],
                    }
                )
        setup = {"cwd": config["cwd"], "mcp_servers": servers}
        session_path = state / "session.json"
        if config["action"] in {"run", "inspect"}:
            response = await request("session/new", connection.new_session(**setup))
            summary["session_id"] = response.session_id
            evidence.retain(response.session_id)
            _save(
                session_path,
                {
                    "session_id": response.session_id,
                    "cwd": config["cwd"],
                    "mcp_servers": servers,
                },
            )
        else:
            saved = json.loads(session_path.read_text(encoding="utf-8"))
            if saved["cwd"] != config["cwd"] or saved["mcp_servers"] != servers:
                raise ValueError("ACP restore setup changed")
            summary["session_id"] = saved["session_id"]
            evidence.retain(saved["session_id"])
            if "resume" in capabilities.get("sessionCapabilities", {}):
                response = await request(
                    "session/resume",
                    connection.resume_session(session_id=saved["session_id"], **setup),
                )
            elif capabilities.get("loadSession"):
                response = await request(
                    "session/load",
                    connection.load_session(session_id=saved["session_id"], **setup),
                )
            else:
                raise ValueError("Agent cannot restore this Session")
        summary["models"] = response.model_dump(
            mode="json", by_alias=True, exclude_none=True
        ).get("models", {})
        evidence.retain(summary["models"])
        options = response.model_dump(
            mode="json", by_alias=True, exclude_none=True
        ).get("configOptions", [])
        for identity, value in config["config_options"].items():
            option = next((item for item in options if item["id"] == identity), None)
            if (
                option is None
                or (option["type"] == "boolean" and type(value) is not bool)
                or (
                    option["type"] == "select"
                    and (
                        not isinstance(value, str)
                        or not any(
                            choice["value"] == value
                            for choice in config_option_choices(option)
                        )
                    )
                )
            ):
                raise ValueError("requested configuration is not advertised")
            response = await request(
                "session/set_config_option",
                connection.set_config_option(
                    session_id=summary["session_id"], config_id=identity, value=value
                ),
            )
            options = response.model_dump(
                mode="json", by_alias=True, exclude_none=True
            )["configOptions"]
        current = {option["id"]: option["currentValue"] for option in options}
        if any(
            current.get(identity) != value
            for identity, value in config["config_options"].items()
        ):
            raise ValueError("Agent did not confirm requested configuration")
        evidence.retain(options)
        summary["config_options"] = options
        if config["action"] == "inspect":
            summary["inspection_complete"] = True
            return 0
        if loop.time() >= setup_deadline:
            raise TimeoutError("ACP setup deadline exceeded")
        summary["stage"] = "prompt"
        instruction = (directory / "instruction.txt").read_text(encoding="utf-8")
        prompt = asyncio.create_task(
            connection.prompt(
                session_id=summary["session_id"],
                prompt=[{"type": "text", "text": instruction}],
            )
        )
        interrupt = asyncio.create_task(stopping.wait())
        try:
            done, _ = await asyncio.wait(
                [prompt, interrupt], return_when=asyncio.FIRST_COMPLETED
            )
            if prompt in done:
                result = prompt.result()
                summary["stop_reason"] = result.stop_reason
                metadata = result.model_dump(
                    mode="json", by_alias=True, exclude_none=True
                ).get("_meta", {})
                if config.get("tool_result_format") == "codebuddy" and metadata.get(
                    "codebuddy.ai/errorMessage"
                ):
                    summary["error_type"] = "WorkBuddyPromptError"
            else:
                summary["cancel_requested"] = True
        finally:
            interrupt.cancel()
            await asyncio.gather(interrupt, return_exceptions=True)
    except Exception as exc:
        summary["error_type"] = type(exc).__name__
        # The raw protocol and stderr carry evidence; do not echo payload-bearing exceptions.
    finally:
        cleanup_deadline = loop.time() + config["shutdown_timeout_sec"]

        def cleanup_error(exc, *, evidence_error=False):
            if evidence_error:
                summary.setdefault("evidence_error_type", type(exc).__name__)
            summary.update(
                cleanup_complete=False, cleanup_error_type=type(exc).__name__
            )
            summary.setdefault(
                "cleanup_error_stage", summary.get("cleanup_stage", "evidence")
            )
            if summary["host_os"] == "windows" and not evidence_error:
                from ...diagnostics import cleanup_warning

                summary.setdefault("cleanup_warnings", []).append(
                    cleanup_warning(
                        summary["cleanup_error_stage"],
                        exc,
                        [config["cwd"], directory, state],
                        **summary.get("cleanup_diagnostics", {}),
                    )
                )
            else:
                summary["protocol_complete"] = False
                summary.setdefault("error_type", type(exc).__name__)

        if process is not None:
            try:
                await _settle(
                    process,
                    connection,
                    prompt,
                    stopping,
                    config["shutdown_timeout_sec"],
                    summary,
                    adapter,
                    deadline=cleanup_deadline,
                    stderr_task=stderr_task,
                )
            except Exception as exc:
                cleanup_error(exc)
        else:
            summary["cleanup_complete"] = True
        if transport is not None:
            try:
                transport.finish()
            except OSError as exc:
                cleanup_error(exc, evidence_error=True)
        if stderr_task is not None:
            if not stderr_task.done():
                stderr_task.cancel()
            await asyncio.gather(stderr_task, return_exceptions=True)
        try:
            evidence.close()
        except OSError as exc:
            cleanup_error(exc, evidence_error=True)
        if summary.get("evidence_limit_exceeded"):
            summary["error_type"] = "ProtocolError"
        summary.pop("cleanup_stage", None)
        summary["evidence_bytes"] = evidence.bytes
        summary["decoded_evidence_bytes"] = evidence.decoded_bytes
        summary["evidence_frames"] = evidence.frames
        try:
            summary["evidence_files"] = evidence_manifest(
                directory, evidence.maximum, evidence.decoded_maximum
            )
        except (OSError, ProtocolError) as exc:
            cleanup_error(exc, evidence_error=True)
        _save(directory / "acp.summary.json", summary)
    return (
        0
        if summary.get("stop_reason") == "end_turn"
        and (summary["cleanup_complete"] or summary["host_os"] == "windows")
        and not summary.get("error_type")
        else 1
    )


def main():
    return asyncio.run(run(Path(sys.argv[1])))


if __name__ == "__main__":
    raise SystemExit(main())
