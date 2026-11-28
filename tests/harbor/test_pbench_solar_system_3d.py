"""Tests for datasets/pbench-v1.0/solar-system-3d-01."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import math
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
    / "solar-system-3d-01"
)


def _load_verifier():
    spec = importlib.util.spec_from_file_location(
        "solar_system_3d_test_outputs", TASK_ROOT / "tests" / "test_outputs.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _orbit_frame(step: int) -> bytes:
    img = Image.new("RGB", (320, 180), (5, 8, 20))
    draw = ImageDraw.Draw(img)
    cx, cy = 160, 90
    draw.ellipse((cx - 18, cy - 18, cx + 18, cy + 18), fill=(255, 200, 60))
    # Inner fast planet + outer slow giant
    a_inner = step * 0.9
    x1, y1 = cx + int(42 * math.cos(a_inner)), cy + int(24 * math.sin(a_inner))
    draw.ellipse((x1 - 5, y1 - 5, x1 + 5, y1 + 5), fill=(80, 160, 255))
    a_outer = step * 0.25
    x2, y2 = cx + int(110 * math.cos(a_outer)), cy + int(62 * math.sin(a_outer))
    draw.ellipse((x2 - 12, y2 - 12, x2 + 12, y2 + 12), fill=(220, 150, 90))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_solar_system_3d_passes_with_sustained_orbital_motion(tmp_path):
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
            "frames": [_orbit_frame(i) for i in range(4)],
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
    assert set(prepared.to_dict()["messages"]) == {
        "solar_system_completeness_and_3d",
        "planet_volume_differences",
        "orbital_speed_differences",
    }


def test_solar_system_3d_rejects_one_shot_flash_or_static_scene(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    logs = tmp_path / "verifier_logs"
    (workdir / "output").mkdir(parents=True)
    logs.mkdir()
    (workdir / "output/index.html").write_text("<html></html>", encoding="utf-8")

    f0, f1 = _orbit_frame(0), _orbit_frame(1)
    checks = mod.evaluate_task(
        workdir,
        logs,
        capture_fn=lambda _index: {
            "frames": [f0, f1, f1, f1],
            "page_errors": [],
            "console_errors": [],
            "metrics": {"canvases": [{"width": 1280, "height": 720}]},
        },
    )
    by_id = {c["id"]: c for c in checks}
    assert by_id["page_runtime"]["passed"] is True
    assert by_id["orbital_motion"]["passed"] is False


def test_solar_system_3d_missing_index_scores_zero(tmp_path):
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
