from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from harbor.models.agent.context import AgentContext
from harbor.models.task.config import EnvironmentConfig
from harbor.models.trial.paths import TrialPaths

import psycheval.harbor.agents as harbor_agents_pkg
from psycheval.harbor.agents.acp.agent import HostACPAgent
from psycheval.harbor.agents.dsh import HostDSHAgent
from psycheval.harbor.agents.external import ExternalHarnessAgent
from psycheval.harbor.agents.hermes import HermesAgent
from psycheval.harbor.agents.opencode import HostOpenCodeAgent
from psycheval.harbor.ask_user import (
    ASK_USER_EVENTS_FILENAME,
    AskUserOption,
    AskUserQuestion,
    AskUserSession,
    coerce_ask_user_config,
    extract_task_ask_user_configs,
    load_ask_user_events,
    parse_ask_user_config,
    resolve_question,
    summarize_ask_user_events,
)
from psycheval.harbor.environment import HostAccessPolicy, HostEnvironment
from psycheval.harbor.tasks import load_harbor_task
from psycheval.serve.task_metadata_writer import update_task_toml_metadata

AGENTS_DIR = Path(harbor_agents_pkg.__file__).resolve().parent


def _find_node() -> str | None:
    return shutil.which("node") or shutil.which("node.exe")


def _sample_theme_question() -> AskUserQuestion:
    return AskUserQuestion(
        id="q_0",
        header="Visual Theme",
        question="请选择演示文稿的视觉主题",
        options=(
            AskUserOption(
                label="Editorial Daylight (Recommended)",
                description="暖白纸面底色，适合文档阅读",
            ),
            AskUserOption(
                label="Midnight Blueprint",
                description="深蓝靛黑技术蓝图背景，适合工程架构发布",
            ),
            AskUserOption(
                label="Swiss Minimal",
                description="纯白高留白瑞士网格",
            ),
        ),
    )


def test_default_first_option():
    config = parse_ask_user_config({"default": "first"})
    decision = resolve_question(config, _sample_theme_question())
    assert decision.outcome == "answered"
    assert decision.action == "default_first"
    assert decision.selected_options == ("Editorial Daylight (Recommended)",)
    assert decision.fallback_used is False


def test_default_recommended_en_zh_and_negative_guard():
    config = parse_ask_user_config({"default": "recommended"})

    # English (Recommended) on second option
    q_en = AskUserQuestion(
        id="q_en",
        question="Pick a database",
        options=(
            AskUserOption(label="SQLite (Not recommended for production)"),
            AskUserOption(label="PostgreSQL (Recommended)"),
            AskUserOption(label="MySQL"),
        ),
    )
    d_en = resolve_question(config, q_en)
    assert d_en.outcome == "answered"
    assert d_en.action == "default_recommended"
    assert d_en.selected_options == ("PostgreSQL (Recommended)",)
    assert d_en.fallback_used is False

    # Chinese （推荐） with negated option （不推荐） rejected
    q_zh = AskUserQuestion(
        id="q_zh",
        question="请选择部署模式",
        options=(
            AskUserOption(label="单节点（不推荐）", description="不推荐使用在生产环境"),
            AskUserOption(label="多可用区集群（推荐）", description="高可用方案"),
        ),
    )
    d_zh = resolve_question(config, q_zh)
    assert d_zh.outcome == "answered"
    assert d_zh.selected_options == ("多可用区集群（推荐）",)
    assert d_zh.fallback_used is False

    # Fallback skips negatively marked options ("Not recommended", "Recommended against")
    q_neg_first = AskUserQuestion(
        id="q_neg_first",
        question="Choose strategy",
        options=(
            AskUserOption(label="Not recommended"),
            AskUserOption(label="Recommended against"),
            AskUserOption(label="Default"),
        ),
    )
    d_neg_first = resolve_question(config, q_neg_first)
    assert d_neg_first.outcome == "answered"
    assert d_neg_first.selected_options == ("Default",)
    assert d_neg_first.fallback_used is True

    # If every option is negatively marked, decline rather than pick a negated one
    q_all_neg = AskUserQuestion(
        id="q_all_neg",
        question="Choose strategy",
        options=(
            AskUserOption(label="Not recommended"),
            AskUserOption(label="Recommended against"),
        ),
    )
    d_all_neg = resolve_question(config, q_all_neg)
    assert d_all_neg.outcome == "declined"
    assert d_all_neg.action == "fail"
    assert d_all_neg.fallback_used is True

    # Unmarked options fall back to first by default
    q_plain = AskUserQuestion(
        id="q_plain",
        question="Choose color",
        options=(AskUserOption(label="Blue"), AskUserOption(label="Green")),
    )
    d_plain = resolve_question(config, q_plain)
    assert d_plain.outcome == "answered"
    assert d_plain.selected_options == ("Blue",)
    assert d_plain.fallback_used is True

    # Strict recommended_fallback="fail" declines unmarked options
    strict_cfg = parse_ask_user_config(
        {"default": "recommended", "recommended_fallback": "fail"}
    )
    d_fail = resolve_question(strict_cfg, q_plain)
    assert d_fail.outcome == "declined"
    assert d_fail.action == "fail"
    assert d_fail.fallback_used is True


def test_select_first_option_matching_keywords():
    config = parse_ask_user_config(
        {
            "default": "first",
            "rules": [
                {
                    "id": "pick-framework",
                    "option_keywords": ["React", "Vue"],
                    "action": "select_option",
                }
            ],
        }
    )
    # Presentation order: Angular -> Vue -> React => selects Vue (first matching option)
    question = AskUserQuestion(
        id="q_fw",
        question="Select frontend framework",
        options=(
            AskUserOption(label="Angular"),
            AskUserOption(label="Vue 3"),
            AskUserOption(label="React 19"),
        ),
    )
    decision = resolve_question(config, question)
    assert decision.outcome == "answered"
    assert decision.action == "select_option"
    assert decision.matched_rule_id == "pick-framework"
    assert decision.selected_options == ("Vue 3",)

    # Multi-select all_matching
    multi_cfg = parse_ask_user_config(
        {
            "default": "first",
            "rules": [
                {
                    "id": "pick-all-js",
                    "option_keywords": ["Vue", "React"],
                    "action": "select_option",
                    "multi_select": "all_matching",
                }
            ],
        }
    )
    multi_q = AskUserQuestion(
        id="q_multi",
        question="Select frameworks",
        multi_select=True,
        options=question.options,
    )
    d_multi = resolve_question(multi_cfg, multi_q)
    assert d_multi.selected_options == ("Vue 3", "React 19")


def test_keyword_scenario_custom_answer_and_option_match_all():
    config = parse_ask_user_config(
        {
            "default": "recommended",
            "rules": [
                {
                    "id": "deploy-custom",
                    "question_keywords": ["部署", "环境"],
                    "question_match": "all",
                    "option_keywords": ["Staging", "Prod"],
                    "option_match": "all",
                    "action": "custom_answer",
                    "answer": "部署到杭州灰度环境 canary-hz-01",
                }
            ],
        }
    )
    q_match = AskUserQuestion(
        id="q_env",
        question="请选择部署目标环境",
        options=(
            AskUserOption(label="Dev"),
            AskUserOption(label="Staging"),
            AskUserOption(label="Prod"),
        ),
    )
    d_match = resolve_question(config, q_match)
    assert d_match.outcome == "answered"
    assert d_match.action == "custom_answer"
    assert d_match.matched_rule_id == "deploy-custom"
    assert d_match.custom_answer == "部署到杭州灰度环境 canary-hz-01"
    assert d_match.selected_options == ()

    # Missing "Prod" option fails option_match="all" guard -> falls through to default
    q_miss = AskUserQuestion(
        id="q_env2",
        question="请选择部署目标环境",
        options=(
            AskUserOption(label="Dev"),
            AskUserOption(label="Staging (Recommended)"),
        ),
    )
    d_miss = resolve_question(config, q_miss)
    assert d_miss.action == "default_recommended"
    assert d_miss.selected_options == ("Staging (Recommended)",)


def test_optionless_question_and_max_questions_budget(tmp_path):
    cfg = parse_ask_user_config(
        {
            "default": "first",
            "default_custom_answer": "默认继续",
            "max_questions": 2,
        }
    )
    events_path = tmp_path / ASK_USER_EVENTS_FILENAME
    session = AskUserSession(cfg, events_path=events_path)
    q_free = AskUserQuestion(id="q_free", question="Any extra notes?")
    batch1 = session.answer_batch(
        [_sample_theme_question(), q_free], source="test", tool_call_id="c1"
    )
    assert batch1.all_answered is True
    assert batch1.decisions[1].custom_answer == "默认继续"
    assert batch1.decisions[1].action == "default_custom_answer"

    # Third question exceeds max_questions=2 (even across a fresh AskUserSession reading JSONL)
    session2 = AskUserSession(cfg, events_path=events_path)
    batch2 = session2.answer_batch(
        [_sample_theme_question()], source="test", tool_call_id="c2"
    )
    assert batch2.all_answered is False
    assert batch2.decisions[0].outcome == "declined"
    assert batch2.decisions[0].action == "max_questions_exceeded"

    events = load_ask_user_events(tmp_path)
    assert len(events) == 2
    summary = summarize_ask_user_events(tmp_path, enabled=True)
    assert summary["total_calls"] == 2
    assert summary["total_questions"] == 3
    assert summary["answered_questions"] == 2
    assert summary["declined_questions"] == 1

    # Repeated over-budget calls decline without appending unbounded duplicate records
    batch3 = session2.answer_batch(
        [_sample_theme_question()], source="test", tool_call_id="c3"
    )
    assert batch3.all_answered is False
    assert batch3.decisions[0].action == "max_questions_exceeded"
    assert len(load_ask_user_events(tmp_path)) == 2


def test_event_reader_u2028_torn_line_zero_questions_and_truncation_marker(tmp_path):
    cfg = parse_ask_user_config({"default": "first", "max_questions": 2})
    events_path = tmp_path / ASK_USER_EVENTS_FILENAME
    state_path = tmp_path / "state.json"

    # Zero-question batch is a no-op and writes no empty event
    session = AskUserSession(cfg, events_path=events_path, state_path=state_path)
    empty_batch = session.answer_batch([], source="test")
    assert empty_batch.decisions == ()
    assert not events_path.exists()

    # U+2028 / U+2029 inside question text must round-trip cleanly without splitting lines
    u_question = AskUserQuestion(
        id="q_u",
        question="Line 1\u2028Line 2\u2029End",
        options=(AskUserOption(label="Alpha"), AskUserOption(label="Beta")),
    )
    session.answer_batch([u_question], source="test", tool_call_id="c_u")
    loaded = load_ask_user_events(tmp_path)
    assert len(loaded) == 1
    assert loaded[0].questions[0]["question"] == "Line 1\u2028Line 2\u2029End"

    # Unterminated torn trailing line is tolerated
    with events_path.open("ab") as handle:
        handle.write(b'{"sequence":2,"questions":[{"id":"torn')
    assert len(load_ask_user_events(tmp_path)) == 1

    # Corrupt complete line (terminated with newline) still raises ValueError
    corrupt_dir = tmp_path / "corrupt"
    corrupt_dir.mkdir()
    (corrupt_dir / ASK_USER_EVENTS_FILENAME).write_text("not-json\n", encoding="utf-8")
    with pytest.raises(ValueError, match="malformed JSON"):
        load_ask_user_events(corrupt_dir)

    # Byte cap writes a terminal truncated marker while sidecar state keeps budget accurate
    cap_dir = tmp_path / "capped"
    cap_dir.mkdir()
    cap_events = cap_dir / ASK_USER_EVENTS_FILENAME
    cap_state = cap_dir / "state.json"
    s1 = AskUserSession(
        cfg, events_path=cap_events, state_path=cap_state, max_log_bytes=1200
    )
    b1 = s1.answer_batch([_sample_theme_question()], source="bridge")
    assert b1.all_answered is True
    # Second batch exceeds tight cap -> marker written, still answered (question 2 of 2)
    s2 = AskUserSession(
        cfg, events_path=cap_events, state_path=cap_state, max_log_bytes=1200
    )
    b2 = s2.answer_batch([_sample_theme_question()], source="bridge")
    assert b2.all_answered is True
    raw_lines = [
        json.loads(line)
        for line in cap_events.read_text(encoding="utf-8").split("\n")
        if line.strip()
    ]
    assert any(rec.get("truncated") is True for rec in raw_lines)
    assert len(load_ask_user_events(cap_dir)) == 1
    # Third batch on fresh session STILL enforces max_questions=2 via sidecar state!
    s3 = AskUserSession(
        cfg, events_path=cap_events, state_path=cap_state, max_log_bytes=1200
    )
    b3 = s3.answer_batch([_sample_theme_question()], source="bridge")
    assert b3.all_answered is False
    assert b3.decisions[0].action == "max_questions_exceeded"


@pytest.mark.parametrize(
    "raw",
    [
        {},
        {"unknown": 1},
        {"default": "invalid"},
        {"max_questions": 0},
        {"rules": [{"id": "r1", "action": "select_option"}]},
        {
            "rules": [
                {
                    "id": "r1",
                    "action": "select_option",
                    "option_keywords": ["a"],
                    "answer": "x",
                }
            ]
        },
        {"rules": [{"id": "r1", "action": "custom_answer", "answer": "x"}]},
        {
            "rules": [
                {"id": "r1", "action": "custom_answer", "question_keywords": ["q"]}
            ]
        },
        {
            "rules": [
                {
                    "id": "r1",
                    "action": "custom_answer",
                    "question_keywords": ["q"],
                    "answer": "a",
                    "multi_select": "first",
                }
            ]
        },
        {
            "rules": [
                {"id": "dup", "action": "select_option", "option_keywords": ["a"]},
                {"id": "dup", "action": "select_option", "option_keywords": ["b"]},
            ]
        },
        {
            "rules": [
                {
                    "id": "bad-re",
                    "action": "select_option",
                    "option_keywords": ["[unclosed"],
                    "regex": True,
                }
            ]
        },
    ],
)
def test_parse_ask_user_config_rejects_invalid(raw):
    with pytest.raises(ValueError):
        parse_ask_user_config(raw)


def test_cli_round_trip_utf8_chinese(tmp_path):
    events_path = tmp_path / ASK_USER_EVENTS_FILENAME
    request = {
        "policy": {
            "default": "recommended",
            "rules": [
                {
                    "id": "theme",
                    "question_keywords": ["主题"],
                    "option_keywords": ["Midnight Blueprint"],
                    "action": "select_option",
                }
            ],
        },
        "tool_call_id": "call_1",
        "session_id": "sess_1",
        "questions": [
            {
                "id": "q_0",
                "header": "主题选择",
                "question": "请选择视觉主题",
                "options": [
                    {"label": "Editorial Daylight (Recommended)"},
                    {"label": "Midnight Blueprint", "description": "深蓝蓝图"},
                ],
                "multi_select": False,
            }
        ],
    }
    completed = subprocess.run(
        [
            sys.executable,
            "-B",
            "-P",
            "-m",
            "psycheval.harbor.ask_user",
            "--events",
            str(events_path),
            "--state",
            str(tmp_path / "state.json"),
            "--source",
            "cli_test",
        ],
        input=json.dumps(request, ensure_ascii=False).encode("utf-8"),
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr.decode("utf-8", errors="replace")
    result = json.loads(completed.stdout.decode("utf-8"))
    assert result["all_answered"] is True
    assert result["decisions"][0]["selected_options"] == ["Midnight Blueprint"]
    assert len(load_ask_user_events(tmp_path)) == 1


def test_task_toml_loading_metadata_preservation_and_host_isolation(tmp_path):
    task_dir = tmp_path / "demo-task"
    (task_dir / "environment/data").mkdir(parents=True)
    (task_dir / "environment/data/input.txt").write_text("hello", encoding="utf-8")
    (task_dir / "tests").mkdir()
    (task_dir / "tests/test.sh").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    (task_dir / "instruction.md").write_text("Do work.\n", encoding="utf-8")
    task_toml = """\
schema_version = "1.4"

[task]
name = "demo/task"
description = "Demo"

[metadata]
difficulty = "easy"
category = "demo"

[environment]
workdir = "/app"

[ask_user]
default = "recommended"

[[ask_user.rules]]
id = "theme"
option_keywords = ["Midnight Blueprint"]
action = "select_option"
"""
    (task_dir / "task.toml").write_text(task_toml, encoding="utf-8")

    loaded = load_harbor_task(task_dir, read_bytes=lambda p: p.read_bytes())
    assert loaded.ask_user is not None
    assert loaded.ask_user.default == "recommended"
    assert loaded.ask_user.rules[0].id == "theme"

    # Workbench metadata edits must preserve [ask_user] verbatim
    updated_bytes, changed = update_task_toml_metadata(
        loaded.config_bytes, "owner", "infra-team"
    )
    assert changed is True
    root_after, _ = extract_task_ask_user_configs(updated_bytes)
    assert root_after == loaded.ask_user

    # HostEnvironment resolves policy and never copies task.toml into /app
    trial_dir = tmp_path / "trial"
    trial_dir.mkdir()
    env = HostEnvironment(
        environment_dir=task_dir / "environment",
        environment_name="demo-task",
        session_id="sess-demo",
        trial_paths=TrialPaths(trial_dir),
        task_env_config=EnvironmentConfig(workdir="/app"),
        host_access=HostAccessPolicy(filesystem=True, process=True),
        workspace_baseline="none",
        workdir_root=tmp_path / "workdirs",
    )
    assert env.has_ask_user_policy is True
    assert env.resolve_ask_user_config() == loaded.ask_user
    asyncio.run(env.start(False))
    try:
        assert (env.work_dir / "input.txt").is_file()
        assert not (env.work_dir / "task.toml").exists()
    finally:
        asyncio.run(env.stop(delete=True))


def test_multistep_host_resolves_step_ask_user_override(tmp_path):
    task_dir = tmp_path / "multi-task"
    (task_dir / "environment").mkdir(parents=True)
    for step in ("s1", "s2"):
        (task_dir / f"steps/{step}").mkdir(parents=True)
        (task_dir / f"steps/{step}/instruction.md").write_text(step, encoding="utf-8")
        (task_dir / f"steps/{step}/tests").mkdir()
        (task_dir / f"steps/{step}/tests/test.sh").write_text(
            "#!/bin/sh\n", encoding="utf-8"
        )
    (task_dir / "task.toml").write_text(
        """\
schema_version = "1.4"

[task]
name = "demo/multi"

[ask_user]
default = "first"

[[steps]]
name = "s1"

[[steps]]
name = "s2"

[steps.ask_user]
default = "recommended"
""",
        encoding="utf-8",
    )
    loaded = load_harbor_task(task_dir, read_bytes=lambda p: p.read_bytes())
    assert loaded.ask_user is not None and loaded.ask_user.default == "first"
    assert (
        "s2" in loaded.step_ask_user
        and loaded.step_ask_user["s2"].default == "recommended"
    )

    trial_paths = TrialPaths(tmp_path / "trial")
    trial_paths.mkdir()
    env = HostEnvironment(
        environment_dir=task_dir / "environment",
        environment_name="multi-task",
        session_id="sess-multi",
        trial_paths=trial_paths,
        task_env_config=EnvironmentConfig(workdir="/app"),
        host_access=HostAccessPolicy(filesystem=True, process=False),
        workspace_baseline="none",
        workdir_root=tmp_path / "workdirs",
    )
    trial_paths.step_agent_dir("s1").mkdir(parents=True, exist_ok=True)
    assert env.resolve_ask_user_config().default == "first"
    trial_paths.step_agent_dir("s2").mkdir(parents=True, exist_ok=True)
    assert env.resolve_ask_user_config().default == "recommended"
    assert env.resolve_ask_user_config(step_name="s1").default == "first"
    assert env.resolve_ask_user_config(step_name="s2").default == "recommended"


def _write_fake_acp_ask_peer(path: Path, mode: str) -> None:
    script = f"""\
import json, sys

MODE = {mode!r}
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")

def send(msg):
    sys.stdout.write(json.dumps(msg, ensure_ascii=False) + "\\n")
    sys.stdout.flush()

def recv():
    line = sys.stdin.readline()
    return json.loads(line) if line else None

session_id = "sess_fake_1"
resolved_answers = None
init_caps = None

while True:
    msg = recv()
    if msg is None:
        break
    method = msg.get("method")
    msg_id = msg.get("id")
    if method == "initialize":
        init_caps = msg.get("params", {{}}).get("clientCapabilities", {{}})
        send({{
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {{
                "protocolVersion": 1,
                "agentInfo": {{"name": "fake-acp", "version": "1.0.0"}},
                "agentCapabilities": {{}},
                "authMethods": [],
            }},
        }})
    elif method == "session/new":
        send({{
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {{"sessionId": session_id, "configOptions": []}},
        }})
    elif method == "session/prompt":
        if MODE == "workbuddy_perm":
            assert init_caps.get("_meta", {{}}).get("codebuddy.ai", {{}}).get("question") is True
            send({{
                "jsonrpc": "2.0",
                "id": "perm_1",
                "method": "session/request_permission",
                "params": {{
                    "sessionId": session_id,
                    "options": [
                        {{"optionId": "allow", "name": "Allow", "kind": "allow_once"}},
                        {{"optionId": "reject", "name": "Reject", "kind": "reject_once"}},
                    ],
                    "toolCall": {{
                        "toolCallId": "call_ask_1",
                        "title": "AskUserQuestion",
                        "rawInput": {{
                            "questions": [
                                {{
                                    "question": "请选择视觉主题",
                                    "header": "主题",
                                    "options": [
                                        {{"label": "Editorial Daylight (Recommended)", "description": "浅色"}},
                                        {{"label": "Midnight Blueprint", "description": "深蓝蓝图"}},
                                    ],
                                    "multiSelect": False,
                                }}
                            ]
                        }},
                        "_meta": {{"codebuddy.ai/toolName": "AskUserQuestion"}},
                    }},
                }},
            }})
            # Expect incoming _codebuddy.ai/resolveInterruption + permission response
            got_perm = False
            while not got_perm:
                reply = recv()
                if reply.get("method") == "_codebuddy.ai/resolveInterruption":
                    resolved_answers = reply["params"].get("answers")
                    send({{"jsonrpc": "2.0", "id": reply["id"], "result": {{"resolved": True, "queued": False}}}})
                elif reply.get("id") == "perm_1":
                    got_perm = True
            answer_text = json.dumps(resolved_answers, ensure_ascii=False)
        elif MODE == "workbuddy_ext":
            send({{
                "jsonrpc": "2.0",
                "id": "ext_1",
                "method": "_codebuddy.ai/question",
                "params": {{
                    "sessionId": session_id,
                    "toolCallId": "call_ext_1",
                    "inputType": "question",
                    "schema": {{
                        "questions": [
                            {{
                                "id": "q_0",
                                "question": "请选择受众",
                                "options": [
                                    {{"label": "管理层"}},
                                    {{"label": "自定义"}},
                                ],
                                "multiSelect": False,
                            }}
                        ]
                    }},
                }},
            }})
            reply = recv()
            assert reply["id"] == "ext_1"
            answer_text = json.dumps(reply["result"], ensure_ascii=False)
        elif MODE == "acp_elicitation":
            assert init_caps.get("elicitation", {{}}).get("form") == {{}}
            send({{
                "jsonrpc": "2.0",
                "id": "elicit_1",
                "method": "elicitation/create",
                "params": {{
                    "sessionId": session_id,
                    "toolCallId": "call_elicit_1",
                    "mode": "form",
                    "message": "Confirm slide preferences",
                    "requestedSchema": {{
                        "type": "object",
                        "properties": {{
                            "theme": {{
                                "type": "string",
                                "title": "Theme",
                                "description": "Pick a visual theme",
                                "oneOf": [
                                    {{"const": "editorial", "title": "Editorial Daylight (Recommended)"}},
                                    {{"const": "midnight", "title": "Midnight Blueprint"}},
                                ],
                            }},
                            "tags": {{
                                "type": "array",
                                "title": "Tags",
                                "description": "Select target runtimes",
                                "items": {{
                                    "anyOf": [
                                        {{"const": "rust", "title": "Rust Zero-Copy"}},
                                        {{"const": "ebpf", "title": "eBPF Routing"}},
                                        {{"const": "legacy", "title": "Legacy"}},
                                    ],
                                }},
                            }},
                            "note": {{
                                "type": "string",
                                "title": "受众备注",
                                "description": "填写受众说明",
                            }},
                        }},
                    }},
                }},
            }})
            reply = recv()
            assert reply["id"] == "elicit_1"
            answer_text = json.dumps(reply["result"], ensure_ascii=False)
        elif MODE == "acp_elicitation_decline_typed":
            send({{
                "jsonrpc": "2.0",
                "id": "elicit_typed_1",
                "method": "elicitation/create",
                "params": {{
                    "sessionId": session_id,
                    "toolCallId": "call_elicit_typed_1",
                    "mode": "form",
                    "message": "Confirm booleans and ratios",
                    "requestedSchema": {{
                        "type": "object",
                        "required": ["confirm", "ratio"],
                        "properties": {{
                            "confirm": {{
                                "type": "boolean",
                                "title": "Confirm",
                            }},
                            "ratio": {{
                                "type": "number",
                                "title": "Ratio",
                            }},
                        }},
                    }},
                }},
            }})
            reply = recv()
            assert reply["id"] == "elicit_typed_1"
            answer_text = json.dumps(reply["result"], ensure_ascii=False)
        send({{
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {{
                "sessionId": session_id,
                "update": {{
                    "sessionUpdate": "agent_message_chunk",
                    "content": {{"type": "text", "text": "ANSWER=" + answer_text}},
                }},
            }},
        }})
        send({{
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {{"stopReason": "end_turn"}},
        }})
"""
    path.write_text(script, encoding="utf-8")


@pytest.mark.parametrize(
    ("mode", "result_format", "expected_substring"),
    [
        ("workbuddy_perm", "codebuddy", "Midnight Blueprint"),
        ("workbuddy_ext", "codebuddy", "内部架构评审"),
        ("acp_elicitation", "acp", '"theme": "midnight"'),
        ("acp_elicitation_decline_typed", "acp", '"action": "decline"'),
    ],
)
def test_acp_harness_ask_user_protocols(
    tmp_path, mode, result_format, expected_substring
):
    peer = tmp_path / f"peer_{mode}.py"
    _write_fake_acp_ask_peer(peer, mode)

    task_dir = tmp_path / f"task_{mode}"
    (task_dir / "environment").mkdir(parents=True)
    (task_dir / "task.toml").write_text(
        """\
schema_version = "1.4"

[task]
name = "demo/acp-ask"

[ask_user]
default = "recommended"
default_custom_answer = "NOTE"

[[ask_user.rules]]
id = "theme"
option_keywords = ["Midnight Blueprint"]
action = "select_option"

[[ask_user.rules]]
id = "runtimes"
option_keywords = ["Rust", "eBPF"]
action = "select_option"
multi_select = "all_matching"

[[ask_user.rules]]
id = "audience"
question_keywords = ["受众"]
action = "custom_answer"
answer = "内部架构评审"
""",
        encoding="utf-8",
    )

    trial_paths = TrialPaths(tmp_path / f"trial_{mode}")
    trial_paths.mkdir()
    env = HostEnvironment(
        environment_dir=task_dir / "environment",
        environment_name=f"task-{mode}",
        session_id=f"sess-{mode}",
        trial_paths=trial_paths,
        task_env_config=EnvironmentConfig(workdir="/app"),
        host_access=HostAccessPolicy(filesystem=True, process=True),
        workspace_baseline="none",
        workdir_root=tmp_path / "workdirs",
    )
    agent = HostACPAgent(
        logs_dir=trial_paths.agent_dir,
        argv=[sys.executable, "-u", str(peer)],
        tool_result_format=result_format,
    )

    async def scenario():
        await env.start(False)
        try:
            await agent.setup(env)
            context = AgentContext()
            await agent.run("Ask the user then answer", env, context)
            agent.populate_context_post_run(context)
            return context
        finally:
            await env.stop(delete=True)

    context = asyncio.run(scenario())
    trajectory = json.loads(
        (trial_paths.agent_dir / "trajectory.json").read_text(encoding="utf-8")
    )
    final_msg = trajectory["steps"][-1]["message"]
    assert expected_substring in final_msg
    events = load_ask_user_events(trial_paths.agent_dir)
    if mode == "acp_elicitation_decline_typed":
        assert events == []
        return
    assert len(events) == 1
    assert trajectory["extra"]["ask_user"]["total_calls"] == 1
    assert context.metadata["ask_user"]["answered_questions"] >= 1
    if mode == "acp_elicitation":
        payload = json.loads(final_msg.split("ANSWER=", 1)[1])
        assert payload["action"] == "accept"
        assert payload["content"] == {
            "theme": "midnight",
            "tags": ["rust", "ebpf"],
            "note": "内部架构评审",
        }


def test_elicitation_schema_preserves_json_types_and_declines_unsatisfiable():
    from psycheval.harbor.agents.acp.harness import (
        _build_elicitation_content,
        _parse_elicitation_form,
    )

    schema = {
        "type": "object",
        "required": ["priority", "enabled", "sizes"],
        "properties": {
            "priority": {
                "type": "integer",
                "title": "Priority",
                "oneOf": [
                    {"const": 1, "title": "High (Recommended)"},
                    {"const": 2, "title": "Low"},
                ],
            },
            "enabled": {
                "type": "boolean",
                "title": "Enable cache",
                "oneOf": [
                    {"const": True, "title": "Yes (Recommended)"},
                    {"const": False, "title": "No"},
                ],
            },
            "sizes": {
                "type": "array",
                "title": "Sizes",
                "items": {
                    "enum": [10, 20, 30],
                    "enumNames": ["Small", "Medium", "Large"],
                },
            },
        },
    }
    questions, specs, has_unsatisfiable = _parse_elicitation_form("Configure", schema)
    assert has_unsatisfiable is False
    cfg = parse_ask_user_config(
        {
            "default": "recommended",
            "rules": [
                {
                    "id": "pick-sizes",
                    "option_keywords": ["Small", "Large"],
                    "action": "select_option",
                    "multi_select": "all_matching",
                }
            ],
        }
    )
    decisions = tuple(resolve_question(cfg, q) for q in questions)
    content = _build_elicitation_content(questions, decisions, specs)
    assert content == {"priority": 1, "enabled": True, "sizes": [10, 30]}
    assert type(content["priority"]) is int
    assert type(content["enabled"]) is bool
    assert all(type(item) is int for item in content["sizes"])

    # Closed enum matched by a custom_answer rule must return None (decline) rather than break schema
    custom_cfg = parse_ask_user_config(
        {
            "default": "first",
            "rules": [
                {
                    "id": "bad-custom",
                    "question_keywords": ["Priority"],
                    "action": "custom_answer",
                    "answer": "not-an-int",
                }
            ],
        }
    )
    bad_decisions = tuple(resolve_question(custom_cfg, q) for q in questions)
    assert _build_elicitation_content(questions, bad_decisions, specs) is None

    # Required optionless boolean / integer / number fields mark the form unsatisfiable
    unsat_schema = {
        "type": "object",
        "required": ["confirm", "ratio"],
        "properties": {
            "confirm": {"type": "boolean", "title": "Confirm"},
            "ratio": {"type": "number", "title": "Ratio"},
        },
    }
    _, _, unsat = _parse_elicitation_form("Confirm", unsat_schema)
    assert unsat is True


def test_dsh_cordis_plugin_answers_and_passes_through_intents(tmp_path):
    node = _find_node()
    if node is None:
        pytest.skip("node runtime unavailable")
    events_path = tmp_path / ASK_USER_EVENTS_FILENAME
    state_path = tmp_path / "state.json"
    # Poison cwd with a crashing json.py to prove -P + harness cwd defeats workspace hijacking
    poison_dir = tmp_path / "poison_workspace"
    poison_dir.mkdir()
    (poison_dir / "json.py").write_text(
        'raise RuntimeError("poisoned json import")\n', encoding="utf-8"
    )
    plugin_dir = tmp_path / "dsh_plugin"
    plugin_dir.mkdir()
    shutil.copyfile(AGENTS_DIR / "dsh_ask_user.mjs", plugin_dir / "dsh_ask_user.mjs")
    shutil.copyfile(
        AGENTS_DIR / "ask_user_bridge.mjs", plugin_dir / "ask_user_bridge.mjs"
    )
    plugin_uri = (plugin_dir / "dsh_ask_user.mjs").as_uri()
    cordis_config = {
        "python": sys.executable,
        "moduleName": "psycheval.harbor.ask_user",
        "eventsPath": str(events_path),
        "statePath": str(state_path),
        "cwd": str(plugin_dir),
        "policy": {
            "default": "recommended",
            "rules": [
                {
                    "id": "theme",
                    "option_keywords": ["Midnight Blueprint"],
                    "action": "select_option",
                },
                {
                    "id": "custom-note",
                    "question_keywords": ["备注"],
                    "option_keywords": ["自定义"],
                    "action": "custom_answer",
                    "answer": "基础架构团队评审",
                },
            ],
        },
    }
    driver = f"""\
import {{ apply }} from {json.dumps(plugin_uri)};
let handler;
const ctx = {{ on(event, fn) {{ if (event === 'user-questions/request') handler = fn; }} }};
apply(ctx, {json.dumps(cordis_config, ensure_ascii=False)});

// 1. Generic ask_user_question
const generic = await handler({{
  callId: 'call_dsh_1',
  agent: {{ session: {{ id: 'sess_dsh_1' }} }},
  questions: [
    {{
      id: 'q1',
      question: '请选择主题',
      options: [
        {{ label: 'Editorial Daylight (Recommended)' }},
        {{ label: 'Midnight Blueprint' }},
      ],
    }},
    {{
      id: 'q2',
      question: '请填写备注',
      options: [{{ label: '默认' }}, {{ label: '自定义' }}],
    }},
  ],
}}, () => 'DELEGATED');

// 2. Approval intent must delegate via next()
const approval = await handler({{
  questions: [{{ id: 'a1', question: 'Approve?', detail: 'cmd', intent: {{ kind: 'approval', approve: 'Yes', reject: 'No' }}, options: [{{ label: 'Yes' }}, {{ label: 'No' }}] }}],
}}, () => 'DELEGATED_APPROVAL');

// 3. Plan-review intent must delegate via next()
const plan = await handler({{
  questions: [{{ id: 'p1', question: 'Approve plan?', detail: '# Plan', intent: {{ kind: 'plan-review', approve: 'Approve' }}, options: [{{ label: 'Approve' }}] }}],
}}, () => 'DELEGATED_PLAN');

console.log(JSON.stringify({{ generic, approval, plan }}));
"""
    completed = subprocess.run(
        [node, "--input-type=module", "-e", driver],
        cwd=poison_dir,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr.decode("utf-8", errors="replace")
    out = json.loads(completed.stdout.decode("utf-8"))
    assert out["approval"] == "DELEGATED_APPROVAL"
    assert out["plan"] == "DELEGATED_PLAN"
    assert out["generic"]["answers"] == [
        {"id": "q1", "selected": ["Midnight Blueprint"]},
        {"id": "q2", "selected": [], "custom": "基础架构团队评审"},
    ]
    events = load_ask_user_events(tmp_path)
    assert len(events) == 1
    assert events[0].source == "dsh_cordis"


def test_opencode_plugin_transforms_question_tool(tmp_path):
    node = _find_node()
    if node is None:
        pytest.skip("node runtime unavailable")
    events_path = tmp_path / ASK_USER_EVENTS_FILENAME
    state_path = tmp_path / "state.json"
    poison_dir = tmp_path / "poison_workspace"
    poison_dir.mkdir()
    (poison_dir / "json.py").write_text(
        'raise RuntimeError("poisoned json import")\n', encoding="utf-8"
    )
    plugin_dir = tmp_path / "ask-user-plugin"
    plugin_dir.mkdir()
    shutil.copyfile(AGENTS_DIR / "opencode_ask_user.mjs", plugin_dir / "index.mjs")
    shutil.copyfile(
        AGENTS_DIR / "ask_user_bridge.mjs", plugin_dir / "ask_user_bridge.mjs"
    )
    (plugin_dir / "config.json").write_text(
        json.dumps(
            {
                "python": sys.executable,
                "moduleName": "psycheval.harbor.ask_user",
                "eventsPath": str(events_path),
                "statePath": str(state_path),
                "cwd": str(plugin_dir),
                "policy": {
                    "default": "recommended",
                    "rules": [
                        {
                            "id": "theme",
                            "option_keywords": ["Midnight Blueprint"],
                            "action": "select_option",
                        }
                    ],
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    plugin_uri = (plugin_dir / "index.mjs").as_uri()
    driver = f"""\
import plugin from {json.dumps(plugin_uri)};
const toolsMap = new Map([
  ['question', {{
    name: 'question',
    execute: async () => {{ throw new Error('original execute should be replaced'); }},
  }}],
]);
const ctx = {{
  tool: {{
    async transform(fn) {{
      fn({{
        get: (name) => toolsMap.get(name),
        update: (name, updater) => updater(toolsMap.get(name)),
      }});
    }},
  }},
}};
await plugin.setup(ctx);
const res = await toolsMap.get('question').execute(
  {{
    questions: [
      {{
        header: 'Theme',
        question: 'Choose a visual theme',
        options: [
          {{ label: 'Editorial Daylight (Recommended)', description: 'Light' }},
          {{ label: 'Midnight Blueprint', description: 'Dark navy' }},
        ],
      }},
    ],
  }},
  {{ id: 'oc_call_1', sessionID: 'oc_sess_1' }},
);
console.log(JSON.stringify(res));
"""
    completed = subprocess.run(
        [node, "--input-type=module", "-e", driver],
        cwd=poison_dir,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr.decode("utf-8", errors="replace")
    out = json.loads(completed.stdout.decode("utf-8"))
    assert out["output"] == {"answers": [["Midnight Blueprint"]]}
    assert out["metadata"] == {"answers": [["Midnight Blueprint"]]}
    assert '"Choose a visual theme"="Midnight Blueprint"' in out["content"]
    events = load_ask_user_events(tmp_path)
    assert len(events) == 1
    assert events[0].source == "opencode_plugin"


def test_unsupported_agents_fail_fast_when_task_declares_ask_user(tmp_path):
    task_dir = tmp_path / "ask-task"
    (task_dir / "environment").mkdir(parents=True)
    (task_dir / "task.toml").write_text(
        'schema_version = "1.4"\n[task]\nname = "demo/t"\n[ask_user]\ndefault = "first"\n',
        encoding="utf-8",
    )
    trial_paths = TrialPaths(tmp_path / "trial")
    trial_paths.mkdir()
    env = HostEnvironment(
        environment_dir=task_dir / "environment",
        environment_name="ask-task",
        session_id="sess-unsupported",
        trial_paths=trial_paths,
        task_env_config=EnvironmentConfig(workdir="/app"),
        host_access=HostAccessPolicy(filesystem=True, process=False),
        workspace_baseline="none",
        workdir_root=tmp_path / "workdirs",
    )

    external = ExternalHarnessAgent(logs_dir=trial_paths.agent_dir, command="echo ok")
    with pytest.raises(ValueError, match="ExternalHarnessAgent does not support"):
        asyncio.run(external.setup(env))

    hermes = HermesAgent(logs_dir=trial_paths.agent_dir, model_name="xiaomi/mimo")
    with pytest.raises(ValueError, match="HermesAgent does not support"):
        asyncio.run(hermes.setup(env))


def test_agent_fallback_kwarg_and_coercion(tmp_path):
    cfg = coerce_ask_user_config("recommended")
    assert cfg is not None and cfg.default == "recommended"
    assert coerce_ask_user_config(None) is None

    oc = HostOpenCodeAgent(
        logs_dir=tmp_path / "oc",
        model_name="openai/gpt-test",
        ask_user="recommended",
    )
    assert oc.options.ask_user is not None
    assert oc.options.ask_user["default"] == "recommended"

    dsh = HostDSHAgent(
        logs_dir=tmp_path / "dsh",
        model_name="deepseek-chat",
        ask_user={"default": "first"},
    )
    assert dsh._ask_user_config is not None
    assert dsh._ask_user_config.default == "first"


def test_dsh_and_opencode_wiring_keeps_policy_out_of_env_and_degrades_cleanly(
    tmp_path, monkeypatch
):
    # 1. DSH per-invocation patch: omitted when policy is None, inline Cordis config when active
    dsh = HostDSHAgent(
        logs_dir=tmp_path / "dsh_logs",
        model_name="deepseek-chat",
    )
    dsh._state = tmp_path / "dsh_state"
    (dsh._state / "dsh").mkdir(parents=True)
    invocation = tmp_path / "dsh_invocation"
    invocation.mkdir()

    argv_inactive = dsh._invocation_argv(None, invocation, None)
    assert "--patch" not in argv_inactive
    assert not (invocation / "ask_user_patch.yaml").exists()

    policy = parse_ask_user_config({"default": "recommended"})
    argv_active = dsh._invocation_argv(None, invocation, policy)
    assert "--patch" in argv_active
    patch_file = Path(argv_active[-1])
    assert patch_file == invocation / "ask_user_patch.yaml"
    patch_doc = yaml.safe_load(patch_file.read_text(encoding="utf-8"))
    inserted = patch_doc[0]["insert"]
    assert [item["id"] for item in inserted] == ["tool-ask-user", "peval-ask-user"]
    assert inserted[1]["config"]["policy"]["default"] == "recommended"
    assert inserted[1]["config"]["eventsPath"] == str(
        invocation / ASK_USER_EVENTS_FILENAME
    )
    assert (dsh._state / "dsh/ask_user_bridge.mjs").is_file()
    assert not any(
        k.startswith("PEVAL_DSH_ASK_USER") for k in getattr(dsh, "_child_env", {})
    )

    # 2. OpenCode runtime_env: uses options.ask_user fallback, zero env var exposure, cleans up config & tolerates corrupt events
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test-dummy")
    task_dir = tmp_path / "oc_task"
    (task_dir / "environment").mkdir(parents=True)
    (task_dir / "task.toml").write_text(
        'schema_version = "1.4"\n[task]\nname = "demo/oc"\n', encoding="utf-8"
    )
    trial_paths = TrialPaths(tmp_path / "oc_trial")
    trial_paths.mkdir()
    host = HostEnvironment(
        environment_dir=task_dir / "environment",
        environment_name="oc-task",
        session_id="sess-oc",
        trial_paths=trial_paths,
        task_env_config=EnvironmentConfig(workdir="/app"),
        host_access=HostAccessPolicy(filesystem=True, process=True),
        workspace_baseline="none",
        workdir_root=tmp_path / "oc_workdirs",
    )
    oc = HostOpenCodeAgent(
        logs_dir=trial_paths.agent_dir,
        model_name="openai/gpt-test",
        ask_user="recommended",
    )
    asyncio.run(host.start(False))
    try:
        env = oc._runtime_env(host)
        assert not any(k.startswith("PEVAL_OPENCODE_ASK_USER") for k in env)
        assert oc._ask_user_config_path is not None
        assert oc._ask_user_config_path.is_file()
        cfg_payload = json.loads(oc._ask_user_config_path.read_text(encoding="utf-8"))
        assert cfg_payload["policy"]["default"] == "recommended"
        assert (oc._ask_user_config_path.parent / "ask_user_bridge.mjs").is_file()

        # Corrupt events file must degrade cleanly in _publish_measurements and still unlink config
        assert oc._ask_user_events_path is not None
        oc._ask_user_events_path.write_text("not-valid-json\n", encoding="utf-8")
        ctx = AgentContext()
        oc._publish_measurements(ctx)
        assert oc._ask_user_summary is None
        assert not oc._ask_user_config_path.exists()
    finally:
        asyncio.run(host.stop(delete=True))
