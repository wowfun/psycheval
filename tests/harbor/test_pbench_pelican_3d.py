"""Tests for datasets/pbench-v1.0/pelican-bicycle-3d-01."""

from __future__ import annotations

import asyncio
import importlib.util
import io
from pathlib import Path

from PIL import Image, ImageDraw

from psycheval.harbor.runtime_config import (
    EffectiveRuntimeConfig,
    RuntimePaths,
    VerifierInvocation,
)
from psycheval.harbor.verifier import (
    JudgeSettings,
    load_judge_config,
    prepare_judge,
    run_verifier,
)

TASK_ROOT = (
    Path(__file__).resolve().parents[2]
    / "datasets"
    / "pbench-v1.0"
    / "pelican-bicycle-3d-01"
)


def _load_verifier():
    spec = importlib.util.spec_from_file_location(
        "pelican_3d_test_outputs", TASK_ROOT / "tests" / "test_outputs.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _frame_png(offset: int) -> bytes:
    img = Image.new("RGB", (320, 180), (18, 28, 46))
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 130, 320, 180), fill=(70, 90, 75))
    draw.ellipse((60 + offset, 85, 130 + offset, 155), outline=(230, 230, 240), width=4)
    draw.ellipse(
        (190 + offset, 85, 260 + offset, 155), outline=(230, 230, 240), width=4
    )
    draw.polygon(
        [(120 + offset, 50), (210 + offset, 45), (160 + offset, 90)],
        fill=(250, 190, 50),
    )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _blank_png() -> bytes:
    img = Image.new("RGB", (320, 180), (255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_pelican_3d_passes_with_motion_and_prepares_multimodal_judge(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    logs = tmp_path / "verifier_logs"
    (workdir / "output").mkdir(parents=True)
    logs.mkdir()
    (workdir / "output/index.html").write_text(
        "<html><body><canvas></canvas></body></html>", encoding="utf-8"
    )

    checks = mod.evaluate_task(
        workdir,
        logs,
        capture_fn=lambda _index: {
            "frames": [_frame_png(i * 12) for i in range(4)],
            "page_errors": [],
            "console_errors": [],
            "failed_requests": [],
            "metrics": {"canvases": [{"width": 1280, "height": 720}]},
        },
    )
    assert all(check["passed"] for check in checks), checks
    assert (logs / "artifact_images/animation_preview.webp").is_file()

    judge_config = load_judge_config(TASK_ROOT / "tests/judge.yaml")
    prepared = prepare_judge(
        judge_config,
        evidence_root=logs,
        settings=JudgeSettings(
            enabled=True, base_url="http://127.0.0.1:9", model="vlm"
        ),
        context=VerifierInvocation(
            (TASK_ROOT / "instruction.md").read_text(encoding="utf-8")
        ),
    )
    content = prepared.to_dict()["messages"]["pelican_3d_form"][-1]["content"]
    assert isinstance(content, list)
    assert sum(1 for part in content if part.get("type") == "image_url") == 4


def test_pelican_3d_rejects_blank_static_and_pageerror(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    (workdir / "output").mkdir(parents=True)
    (workdir / "output/index.html").write_text("<html></html>", encoding="utf-8")

    # Blank canvas fails both
    logs1 = tmp_path / "logs1"
    logs1.mkdir()
    checks = mod.evaluate_task(
        workdir,
        logs1,
        capture_fn=lambda _index: {
            "frames": [_blank_png()] * 4,
            "page_errors": [],
            "console_errors": [],
            "metrics": {"canvases": [{"width": 1280, "height": 720}]},
        },
    )
    assert not any(c["passed"] for c in checks)

    # Static non-blank passes runtime, fails motion
    logs2 = tmp_path / "logs2"
    logs2.mkdir()
    same = _frame_png(0)
    checks2 = mod.evaluate_task(
        workdir,
        logs2,
        capture_fn=lambda _index: {
            "frames": [same] * 4,
            "page_errors": [],
            "console_errors": [],
            "metrics": {"canvases": [{"width": 1280, "height": 720}]},
        },
    )
    by_id = {c["id"]: c for c in checks2}
    assert by_id["page_runtime"]["passed"] is True
    assert by_id["animated_motion"]["passed"] is False

    # Page error fails runtime and motion
    logs3 = tmp_path / "logs3"
    logs3.mkdir()
    checks3 = mod.evaluate_task(
        workdir,
        logs3,
        capture_fn=lambda _index: {
            "frames": [_frame_png(i * 10) for i in range(4)],
            "page_errors": ["ReferenceError: THREE is not defined"],
            "console_errors": [],
            "metrics": {"canvases": [{"width": 1280, "height": 720}]},
        },
    )
    assert not any(c["passed"] for c in checks3)


def test_pelican_3d_missing_index_scores_zero(tmp_path):
    for name in ("workdir", "agent_logs", "verifier_logs", "artifacts"):
        (tmp_path / name).mkdir()
    runtime = EffectiveRuntimeConfig(
        paths=RuntimePaths(
            tests=str(TASK_ROOT / "tests"),
            workdir=str(tmp_path / "workdir"),
            agent_logs=str(tmp_path / "agent_logs"),
            verifier_logs=str(tmp_path / "verifier_logs"),
            artifacts=str(tmp_path / "artifacts"),
        ),
        verifier=VerifierInvocation(
            (TASK_ROOT / "instruction.md").read_text(encoding="utf-8")
        ),
    )
    result = asyncio.run(
        run_verifier(
            TASK_ROOT / "tests/grader.json",
            runtime=runtime,
            judge_settings=JudgeSettings(enabled=False),
        )
    )
    assert result["reward"] == 0.0
