"""Tests for datasets/pbench-v1.0/pelican-bicycle-svg-01."""

from __future__ import annotations

import asyncio
import importlib.util
import io
import json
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
    / "pelican-bicycle-svg-01"
)


def _load_verifier():
    spec = importlib.util.spec_from_file_location(
        "pelican_svg_test_outputs", TASK_ROOT / "tests" / "test_outputs.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def _frame_png(offset: int) -> bytes:
    img = Image.new("RGB", (320, 200), (245, 250, 255))
    draw = ImageDraw.Draw(img)
    draw.ellipse((40 + offset, 90, 120 + offset, 170), outline=(20, 40, 80), width=4)
    draw.ellipse((190 + offset, 90, 270 + offset, 170), outline=(20, 40, 80), width=4)
    draw.polygon(
        [(120 + offset, 70), (210 + offset, 50), (160 + offset, 100)],
        fill=(240, 170, 40),
    )
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


GOOD_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500">
  <rect width="800" height="500" fill="#eef6ff"/>
  <circle cx="240" cy="360" r="70" fill="none" stroke="#222" stroke-width="8"/>
  <circle cx="520" cy="360" r="70" fill="none" stroke="#222" stroke-width="8"/>
  <line x1="240" y1="360" x2="360" y2="250" stroke="#c33" stroke-width="8"/>
  <line x1="360" y1="250" x2="520" y2="360" stroke="#c33" stroke-width="8"/>
  <ellipse cx="350" cy="190" rx="60" ry="38" fill="#fff" stroke="#333" stroke-width="3"/>
  <circle cx="400" cy="140" r="24" fill="#fff" stroke="#333" stroke-width="3"/>
  <path d="M420,136 L515,150 L425,168 Z" fill="#f5a623"/>
  <g id="wheel-spin">
    <line x1="240" y1="290" x2="240" y2="430" stroke="#555" stroke-width="3"/>
    <animateTransform attributeName="transform" type="rotate" from="0 240 360" to="360 240 360" dur="2s" repeatCount="indefinite"/>
  </g>
</svg>
"""


def test_svg_structure_accepts_declarative_and_rejects_scripted_or_static():
    mod = _load_verifier()
    passed, facts = mod.inspect_svg(GOOD_SVG)
    assert passed is True
    assert facts["smil_animation_count"] == 1

    css_svg = GOOD_SVG.replace(
        '<animateTransform attributeName="transform" type="rotate" from="0 240 360" to="360 240 360" dur="2s" repeatCount="indefinite"/>',
        "<style>@keyframes spin { to { transform: rotate(360deg); } } #wheel-spin { animation: spin 2s linear infinite; }</style>",
    )
    assert mod.inspect_svg(css_svg)[0] is True

    static_svg = GOOD_SVG.replace(
        '<animateTransform attributeName="transform" type="rotate" from="0 240 360" to="360 240 360" dur="2s" repeatCount="indefinite"/>',
        "",
    )
    assert mod.inspect_svg(static_svg)[0] is False

    scripted_svg = GOOD_SVG.replace("</svg>", "<script>alert(1)</script></svg>")
    assert mod.inspect_svg(scripted_svg)[0] is False

    external_svg = GOOD_SVG.replace(
        "</svg>", '<image href="https://example.com/a.png"/></svg>'
    )
    assert mod.inspect_svg(external_svg)[0] is False


def test_pelican_svg_evidence_and_multimodal_judge_preparation(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    logs = tmp_path / "verifier_logs"
    (workdir / "output").mkdir(parents=True)
    logs.mkdir()
    (workdir / "output/pelican_bicycle.svg").write_text(GOOD_SVG, encoding="utf-8")

    frames = [_frame_png(i * 10) for i in range(4)]
    checks = mod.evaluate_task(
        workdir,
        logs,
        capture_fn=lambda _svg: {
            "frames": frames,
            "page_errors": [],
            "console_errors": [],
            "metrics": {"naturalWidth": 800, "naturalHeight": 500},
        },
    )
    assert all(check["passed"] for check in checks), checks
    assert (logs / "artifact_images/frame_0.png").is_file()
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
    messages = prepared.to_dict()["messages"]["pelican_recognizability"]
    content = messages[-1]["content"]
    assert isinstance(content, list)
    image_parts = [part for part in content if part.get("type") == "image_url"]
    assert len(image_parts) == 4
    assert all(
        part["image_url"]["url"].startswith("data:image/png;base64,")
        for part in image_parts
    )


def test_static_frames_fail_rendered_animation_check(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    logs = tmp_path / "verifier_logs"
    (workdir / "output").mkdir(parents=True)
    logs.mkdir()
    (workdir / "output/pelican_bicycle.svg").write_text(GOOD_SVG, encoding="utf-8")

    same = _frame_png(0)
    checks = mod.evaluate_task(
        workdir,
        logs,
        capture_fn=lambda _svg: {
            "frames": [same, same, same, same],
            "page_errors": [],
            "console_errors": [],
            "metrics": {},
        },
    )
    by_id = {c["id"]: c for c in checks}
    assert by_id["svg_structure"]["passed"] is True
    assert by_id["rendered_animation"]["passed"] is False


def test_missing_deliverable_scores_zero_via_run_verifier(tmp_path):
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
    manifest = json.loads(
        (tmp_path / "verifier_logs/artifact_manifest.json").read_text(encoding="utf-8")
    )
    assert any(
        item["id"] == "frame_0" and item["extract_status"] == "missing"
        for item in manifest["artifacts"]
    )
