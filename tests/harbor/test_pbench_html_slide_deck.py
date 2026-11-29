from __future__ import annotations

import io
import json
import runpy
from pathlib import Path

from PIL import Image, ImageDraw

from psycheval.harbor.ask_user import (
    ASK_USER_EVENTS_FILENAME,
    AskUserOption,
    AskUserQuestion,
    AskUserSession,
    resolve_question,
)
from psycheval.harbor.tasks import load_harbor_task
from psycheval.harbor.verifier import build_scoring_plan, load_judge_config

ROOT = Path(__file__).resolve().parents[2]
TASK = ROOT / "datasets/pbench-v1.0-plus/html-slide-deck-01"
GRADER = runpy.run_path(str(TASK / "tests/test_outputs.py"))


def _make_slide_png(
    bg: tuple[int, int, int],
    accent: tuple[int, int, int],
    index: int,
    outline: tuple[int, int, int] = (220, 235, 255),
) -> bytes:
    img = Image.new("RGB", (640, 360), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle((40 + index * 20, 50, 260 + index * 20, 150), fill=accent)
    draw.rectangle((60, 200, 580, 290), outline=outline, width=3)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def test_html_slide_deck_task_contract_and_ask_user_policy():
    loaded = load_harbor_task(TASK, read_bytes=lambda p: p.read_bytes())
    assert loaded.config.environment.skills_dir == "/app/skills"
    assert (TASK / "environment/data/brief.md").is_file()
    assert (TASK / "environment/data/skills/html-slide-studio/SKILL.md").is_file()
    assert loaded.ask_user is not None

    # Verify task.toml [ask_user] picks option #2 (Midnight Blueprint), not #1 (Recommended)
    theme_q = AskUserQuestion(
        id="q_0",
        header="视觉主题",
        question="请选择 HTML 演示文稿的视觉主题",
        options=(
            AskUserOption(
                label="Editorial Daylight (Recommended)", description="暖白纸面"
            ),
            AskUserOption(label="Midnight Blueprint", description="深蓝靛黑技术蓝图"),
            AskUserOption(label="Swiss Minimal", description="纯白网格"),
            AskUserOption(label="Forest Studio", description="深墨绿"),
        ),
    )
    decision = resolve_question(loaded.ask_user, theme_q)
    assert decision.outcome == "answered"
    assert decision.action == "select_option"
    assert decision.selected_options == ("Midnight Blueprint",)

    # Verify custom_answer rule for audience/closing note
    audience_q = AskUserQuestion(
        id="q_1",
        header="受众与备注",
        question="请选择本次演示的目标受众或自定义末页备注",
        options=(
            AskUserOption(label="高管汇报"),
            AskUserOption(label="外部客户"),
            AskUserOption(label="自定义 (Custom)"),
        ),
    )
    d_custom = resolve_question(loaded.ask_user, audience_q)
    assert d_custom.outcome == "answered"
    assert d_custom.action == "custom_answer"
    assert d_custom.custom_answer is not None and "基础架构" in d_custom.custom_answer

    plan = build_scoring_plan(
        json.loads((TASK / "tests/grader.json").read_text(encoding="utf-8"))
    )
    assert set(plan.custom_ids) == {
        "asked_user_theme",
        "html_deck_interactive",
        "blueprint_theme_palette",
    }
    judge = load_judge_config(TASK / "tests/judge.yaml")
    assert {art.id for art in judge.artifacts} == {
        "slide_1",
        "slide_mid",
        "slide_last",
        "slide_facts",
    }
    assert len(judge.rubrics) == 3


def test_html_slide_deck_grader_passing_and_failing_fixtures(tmp_path):
    loaded = load_harbor_task(TASK, read_bytes=lambda p: p.read_bytes())
    workdir = tmp_path / "work"
    (workdir / "output").mkdir(parents=True)
    (workdir / "output/slides.html").write_text(
        "<html><body>Helios</body></html>", encoding="utf-8"
    )
    agent_logs = tmp_path / "agent"
    agent_logs.mkdir()
    verifier_logs = tmp_path / "verifier"
    verifier_logs.mkdir()

    session = AskUserSession(
        loaded.ask_user, events_path=agent_logs / ASK_USER_EVENTS_FILENAME
    )
    session.answer_batch(
        [
            AskUserQuestion(
                id="q_0",
                question="请选择演示文稿主题",
                options=(
                    AskUserOption(label="Editorial Daylight (Recommended)"),
                    AskUserOption(label="Midnight Blueprint"),
                    AskUserOption(label="Swiss Minimal"),
                ),
            )
        ],
        source="dsh_cordis",
        tool_call_id="c1",
    )

    dark_slides = [
        _make_slide_png((11, 18, 32), (56, 189, 248), idx) for idx in range(7)
    ]
    passing_capture = lambda _path: {  # noqa: E731
        "slides": dark_slides,
        "slide_texts": [
            "Helios Edge Runtime v2.4 Architecture Review",
            "Rust Zero-Copy & eBPF",
            "P99 14 ms, 54.2k req/s, 0.74 GB, 115 ms",
            "Q3 Rollout Plan",
            "Risks & Mitigations",
            "Review Topics",
            "Closing Summary",
        ],
        "nav_methods": ["ArrowRight"] * 6,
        "page_errors": [],
        "console_errors": [],
        "failed_requests": [],
        "dom_info": {"candidateSlideElements": 7},
    }

    checks = {
        c["id"]: c
        for c in GRADER["evaluate_task"](
            workdir, agent_logs, verifier_logs, capture_fn=passing_capture
        )
    }
    assert checks["asked_user_theme"]["passed"] is True
    assert checks["html_deck_interactive"]["passed"] is True
    assert checks["blueprint_theme_palette"]["passed"] is True
    assert (verifier_logs / "artifact_images/slide_1.png").is_file()
    assert (verifier_logs / "artifact_images/slide_mid.png").is_file()
    assert (verifier_logs / "artifact_images/slide_last.png").is_file()
    assert (verifier_logs / "artifact_text/slide_facts.md").is_file()

    # Failing case: white paper background (ignored Midnight Blueprint) + no ask-user events
    light_slides = [
        _make_slide_png((250, 247, 242), (194, 65, 12), idx) for idx in range(7)
    ]
    empty_logs = tmp_path / "agent_empty"
    empty_logs.mkdir()
    verifier_logs2 = tmp_path / "verifier2"
    verifier_logs2.mkdir()
    checks_fail = {
        c["id"]: c
        for c in GRADER["evaluate_task"](
            workdir,
            empty_logs,
            verifier_logs2,
            capture_fn=lambda _p: {**passing_capture(_p), "slides": light_slides},
        )
    }
    assert checks_fail["asked_user_theme"]["passed"] is False
    assert checks_fail["html_deck_interactive"]["passed"] is True
    assert checks_fail["blueprint_theme_palette"]["passed"] is False

    # Forest Studio (#10231C, G > B) and neutral dark grey (#181818, R == G == B) must fail palette check
    for theme_bg, theme_accent, theme_outline in (
        ((16, 35, 28), (217, 160, 74), (240, 235, 220)),  # Forest Studio
        ((24, 24, 24), (180, 180, 180), (200, 200, 200)),  # Neutral dark grey
    ):
        alt_slides = [
            _make_slide_png(theme_bg, theme_accent, idx, outline=theme_outline)
            for idx in range(7)
        ]
        v_dir = tmp_path / f"v_{theme_bg[0]}_{theme_bg[1]}"
        v_dir.mkdir()
        alt_checks = {
            c["id"]: c
            for c in GRADER["evaluate_task"](
                workdir,
                agent_logs,
                v_dir,
                capture_fn=lambda _p, s=alt_slides: {
                    **passing_capture(_p),
                    "slides": s,
                },
            )
        }
        assert alt_checks["blueprint_theme_palette"]["passed"] is False

    # A 1-level global brightness shift must not count as a new slide
    base_img = Image.new("RGB", (320, 180), (11, 18, 32))
    shifted_img = Image.new("RGB", (320, 180), (12, 19, 33))
    changed, _, ratio = GRADER["_frame_changed"](base_img, shifted_img)
    assert changed is False
    assert ratio == 0.0
