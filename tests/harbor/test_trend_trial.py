from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from harbor.models.task.config import TaskOS
from harbor.utils.scripts import quote_shell_arg

from psycheval.harbor.verifier import build_scoring_plan
from tests.fixtures.judge_server import judge_server

ROOT = Path(__file__).resolve().parents[2]
TASK = ROOT / "datasets/pbench-v1.0/trend-digest-01"


def hashes(root):
    return {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in root.rglob("*")
        if path.is_file()
    }


@pytest.mark.parametrize(
    "mode",
    [
        "partial",
        "source_failure",
        "delivery_failure",
        "missing_artifact",
        "missing_gate",
        "verifier_crash",
        "judge_incomplete",
        "x_outage",
        "x_false_success",
    ],
)
def test_three_step_native_trial_with_local_judge(tmp_path, mode):
    task = tmp_path / "中文 task"
    shutil.copytree(TASK, task, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    # Every step's complete YAML replaces this shared declaration, not a field merge.
    (task / "tests/judge.yaml").write_text("shared_only: must not survive\n")
    if mode == "missing_gate":
        grader = task / "steps/github/tests/grader.json"
        config = json.loads(grader.read_text(encoding="utf-8"))
        del config["continuation_checks"]
        grader.write_text(json.dumps(config), encoding="utf-8")
    elif mode == "verifier_crash":
        (task / "steps/github/tests/test_outputs.py").write_text(
            "raise RuntimeError('continuation fixture crash')\n", encoding="utf-8"
        )
    before = hashes(task)
    jobs = tmp_path / "jobs"
    workspaces = tmp_path / "workspaces"
    host_os = TaskOS.WINDOWS if platform.system() == "Windows" else TaskOS.LINUX
    command = " ".join(
        quote_shell_arg(str(value), host_os)
        for value in (sys.executable, ROOT / "tests/fixtures/trend_harness.py")
    )
    with judge_server() as server:
        server["behavior"] = {
            name: (
                {"content": "invalid response"}
                if mode == "judge_incomplete"
                else {"passed": mode == "delivery_failure"}
            )
            for name in ("summary_faithfulness", "information_value", "clear_chinese")
        }
        args = [
            sys.executable,
            "-X",
            "utf8",
            "-c",
            "from harbor.cli.main import app; app()",
            "run",
            "--path",
            str(task),
            "--jobs-dir",
            str(jobs),
            "--job-name",
            "trend",
            "--agent",
            "psycheval.harbor.agents.external:ExternalHarnessAgent",
            "--agent-kwarg",
            f"command={command}",
            "--env",
            "psycheval.harbor.environment:HostEnvironment",
            "--environment-kwarg",
            'host_access={"filesystem":true,"process":true}',
            "--environment-kwarg",
            f"workdir_root={workspaces}",
            "--verifier-import-path",
            "psycheval.harbor.verifier.host:HostVerifier",
            "--n-concurrent",
            "1",
            "--quiet",
            "--yes",
        ]
        for name, value in {
            "PEVAL_JUDGE_ENABLED": "true",
            "PEVAL_JUDGE_BASE_URL": server["url"],
            "PEVAL_JUDGE_MODEL": "fixture",
            "PBENCH_TREND_NOW": "2026-08-15T12:00:00Z",
            "PYTHONUTF8": "0",
        }.items():
            args.extend(["--verifier-env", f"{name}={value}"])
        result = subprocess.run(
            args,
            cwd=ROOT,
            capture_output=True,
            encoding="utf-8",
            env={
                **os.environ,
                "PYTHONIOENCODING": "utf-8",
                "PYTHONDONTWRITEBYTECODE": "1",
                "TREND_FIXTURE_MODE": mode,
            },
            timeout=100,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        trials = list((jobs / "trend").glob("*/result.json"))
        assert len(trials) == 1
        trial = trials[0].parent
        details = json.loads(trials[0].read_text(encoding="utf-8"))
        if mode == "verifier_crash":
            assert details["step_results"][0].get("exception_info") is not None
        else:
            assert details.get("exception_info") is None, details
            assert all(
                step.get("exception_info") is None for step in details["step_results"]
            ), details["step_results"]
        step_dirs = list((trial / "steps").iterdir())
        continues = mode in {
            "partial",
            "judge_incomplete",
            "x_outage",
            "x_false_success",
        }
        assert {step.name for step in step_dirs} == (
            {"github", "x", "hacker-news"} if continues else {"github"}
        )
        gh_logs = trial / "steps/github/verifier"
        gh = (
            json.loads((gh_logs / "reward.json").read_text())
            if mode != "verifier_crash"
            else {}
        )
        if continues:
            assert gh["continuation"] == 1
            config = json.loads(
                (TASK / "steps/github/tests/grader.json").read_text(encoding="utf-8")
            )
            total_weight = sum(item.weight for item in build_scoring_plan(config).items)
            expected_gh = 1 - (1 / total_weight if mode == "partial" else 0)
            assert gh["rule_score"] == pytest.approx(expected_gh)
            if mode == "judge_incomplete":
                assert "llm_score" not in gh
                assert gh["reward"] == expected_gh
            else:
                assert gh["llm_score"] == 0 and gh["reward"] == pytest.approx(
                    0.35 * expected_gh
                )
            # Harbor averages every key, including the absent final-step gate as 0.
            # This root value does not decide whether any step may execute.
            assert details["verifier_result"]["rewards"][
                "continuation"
            ] == pytest.approx(2 / 3)
            assert len(server["requests"]) == (7 if mode.startswith("x_") else 9)
            assert {
                request["messages"][-1]["content"]
                .split("## Step name\n", 1)[1]
                .split("\n\n", 1)[0]
                for request in server["requests"]
            } == {"github", "x", "hacker-news"}
            if mode.startswith("x_"):
                x_logs = trial / "steps/x/verifier"
                x_reward = json.loads((x_logs / "reward.json").read_text())
                assert x_reward["continuation"] == 1
                assert x_reward["required_observation"] == 0
                assert all(
                    x_reward[name] == 1
                    for name in (
                        "required_tool",
                        "required_arguments",
                        "required_artifacts",
                        "final_answer",
                    )
                )
                x_score = json.loads(
                    (x_logs / "score.json").read_text(encoding="utf-8")
                )
                checks = {
                    item["item_id"]: item for item in x_score["judges"][0]["verdicts"]
                }
                assert (checks["custom:x_status_sama"]["status"] == "pass") is (
                    mode == "x_outage"
                )
                assert checks["custom:x_fetched_sama"]["status"] == "fail"
                assert checks["custom:x_posts_sama"]["status"] == "fail"
                assert x_reward["rule_score"] < 0.25
                assert x_reward["reward"] < 0.09
        elif mode == "verifier_crash":
            assert not (gh_logs / "reward.json").exists()
            assert (gh_logs / "verifier-error.txt").is_file()
        elif mode == "missing_gate":
            assert "continuation" not in gh
        else:
            assert gh["continuation"] == 0
            score = json.loads((gh_logs / "score.json").read_text(encoding="utf-8"))
            failed = score["metadata"]["continuation"]["failed_check_ids"]
            expected = {
                "source_failure": "required_call_1_observation",
                "delivery_failure": "final_answer",
                "missing_artifact": "required_artifacts",
            }[mode]
            assert expected in failed
            if mode == "delivery_failure":
                # Passing quality and a complete positive Judge cannot rescue delivery.
                assert (
                    gh["final_answer"]
                    == gh["rule_score"]
                    == gh["llm_score"]
                    == gh["reward"]
                    == 1
                )
                assert score["test_status"] == "full_pass"
            if mode == "missing_artifact":
                assert gh["required_artifacts"] == 1
        for request in server["requests"]:
            prompt = request["messages"][-1]["content"]
            name = prompt.split("## Step name\n", 1)[1].split("\n\n", 1)[0]
            prompt_rewards = json.loads(
                prompt.split("## Rule reward\n", 1)[1].split(
                    "\n\n## Artifact evidence", 1
                )[0]
            )
            published = json.loads(
                (trial / "steps" / name / "verifier/reward.json").read_text()
            )
            assert prompt_rewards == {"reward": published["rule_score"]}
        assert hashes(task) == before
        assert not any(workspaces.iterdir())
        assert (trial / "prepare.log").exists()
        initial = trial / "input_evidence"
        manifest = json.loads((initial / "manifest.json").read_text(encoding="utf-8"))
        assert {item["path"].split("/")[0] for item in manifest["inputs"]} == {
            "input",
            "skills",
        }
        assert [item["path"] for item in manifest["preparation_state"]] == [
            "preparation.json"
        ]
        preparation = json.loads(
            (initial / "preparation_state/preparation.json").read_text(encoding="utf-8")
        )
        assert len(preparation["watchlist"]) == 11
        for tree, files in manifest.items():
            for item in files:
                content = (initial / tree / item["path"]).read_bytes()
                assert len(content) == item["bytes"]
                assert hashlib.sha256(content).hexdigest() == item["sha256"]
