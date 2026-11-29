"""Verify interactive ask-user theme confirmation and rendered HTML slide deck."""

from __future__ import annotations

import argparse
import functools
import io
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageStat

from psycheval.harbor.ask_user import AskUserEvent, load_ask_user_events
from psycheval.harbor.evidence import EvidenceWriter

DELIVERABLE_PATH = "output/slides.html"
MIN_SLIDES = 6
MAX_ADVANCE_STEPS = 14
LAUNCH_ARGS = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
]


def _find_cached_chromium() -> str | None:
    explicit = os.environ.get("PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH", "").strip()
    if explicit and Path(explicit).is_file():
        return explicit
    cache_root = Path.home() / ".cache" / "ms-playwright"
    if cache_root.is_dir():
        for pattern in (
            "chromium-*/chrome-linux*/chrome",
            "chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell",
            "chromium-*/chrome-win*/chrome.exe",
        ):
            matches = sorted(cache_root.glob(pattern), reverse=True)
            if matches:
                return str(matches[0])
    return None


def _launch_chromium(playwright):
    errors = []
    try:
        return playwright.chromium.launch(headless=True, args=LAUNCH_ARGS)
    except Exception as exc:
        errors.append(f"default chromium: {exc}")
    cached = _find_cached_chromium()
    if cached:
        try:
            return playwright.chromium.launch(
                headless=True, executable_path=cached, args=LAUNCH_ARGS
            )
        except Exception as exc:
            errors.append(f"cached chromium ({cached}): {exc}")
    for channel in ("msedge", "chrome"):
        try:
            return playwright.chromium.launch(
                headless=True, channel=channel, args=LAUNCH_ARGS
            )
        except Exception as exc:
            errors.append(f"channel={channel}: {exc}")
    raise RuntimeError(
        "Chromium browser is unavailable for HTML slide verification: "
        + "; ".join(errors)
    )


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return


def _decode_rgb(png_or_image: bytes | Image.Image) -> Image.Image:
    if isinstance(png_or_image, Image.Image):
        return png_or_image
    return Image.open(io.BytesIO(png_or_image)).convert("RGB")


def _frame_changed(
    left_frame: bytes | Image.Image, right_frame: bytes | Image.Image
) -> tuple[bool, float, float]:
    left = _decode_rgb(left_frame)
    right = _decode_rgb(right_frame)
    if left.size != right.size:
        return True, 255.0, 1.0
    diff = ImageChops.difference(left, right)
    mad = sum(ImageStat.Stat(diff).mean) / 3.0
    gray = diff.convert("L")
    changed = sum(gray.histogram()[9:])
    ratio = changed / max(1, gray.width * gray.height)
    return (ratio >= 0.005), round(mad, 4), round(ratio, 5)


def _click_next_button(page) -> bool:
    return bool(
        page.evaluate(
            """() => {
            const candidates = [...document.querySelectorAll('button, [role="button"], a')];
            for (const el of candidates) {
              const label = (
                (el.innerText || '') + ' ' +
                (el.getAttribute('aria-label') || '') + ' ' +
                (el.getAttribute('title') || '') + ' ' +
                (el.id || '') + ' ' +
                (el.className || '')
              ).toLowerCase();
              const rect = el.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) continue;
              if (/(next|下一页|向后|→|›|»)/.test(label) && !/(prev|上一页|向前|←)/.test(label)) {
                el.click();
                return true;
              }
            }
            return false;
          }"""
        )
    )


def capture_slide_deck(slides_file: Path) -> dict[str, Any]:
    """Serve output/ over loopback HTTP and step through slides in Chromium."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise RuntimeError(
            "Python playwright package is required for HTML slide verification"
        ) from exc

    serve_dir = slides_file.parent
    handler = functools.partial(_QuietHandler, directory=str(serve_dir))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    page_errors: list[str] = []
    console_errors: list[str] = []
    failed_requests: list[str] = []
    slides: list[bytes] = []
    slide_texts: list[str] = []
    nav_methods: list[str] = []
    dom_info: dict[str, Any] = {}
    try:
        url = f"http://127.0.0.1:{server.server_port}/{slides_file.name}"
        with sync_playwright() as playwright:
            browser = _launch_chromium(playwright)
            try:
                page = browser.new_page(viewport={"width": 1280, "height": 720})
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "console",
                    lambda msg: (
                        console_errors.append(msg.text) if msg.type == "error" else None
                    ),
                )
                page.on(
                    "requestfailed",
                    lambda req: failed_requests.append(
                        f"{req.url}: {req.failure or 'failed'}"
                    ),
                )
                try:
                    page.goto(url, wait_until="networkidle", timeout=25_000)
                except Exception:
                    page.goto(url, wait_until="load", timeout=25_000)
                page.wait_for_timeout(800)
                dom_info = page.evaluate(
                    """() => {
                    const slideEls = document.querySelectorAll(
                      'section, .slide, [data-slide], [data-slide-index], article.slide'
                    );
                    return {
                      title: document.title || '',
                      candidateSlideElements: slideEls.length,
                      viewportWidth: window.innerWidth,
                      viewportHeight: window.innerHeight,
                    };
                  }"""
                )
                first_png = page.screenshot(type="png")
                first_img = _decode_rgb(first_png)
                first_text = page.evaluate(
                    "() => (document.body?.innerText || '').trim()"
                )
                slides.append(first_png)
                slide_imgs = [first_img]
                slide_texts.append(first_text)

                stalled = 0
                for _ in range(MAX_ADVANCE_STEPS):
                    page.keyboard.press("ArrowRight")
                    page.wait_for_timeout(550)
                    candidate_png = page.screenshot(type="png")
                    candidate_img = _decode_rgb(candidate_png)
                    changed, _, _ = _frame_changed(slide_imgs[-1], candidate_img)
                    method = "ArrowRight"
                    if not changed:
                        if _click_next_button(page):
                            page.wait_for_timeout(550)
                            candidate_png = page.screenshot(type="png")
                            candidate_img = _decode_rgb(candidate_png)
                            changed, _, _ = _frame_changed(
                                slide_imgs[-1], candidate_img
                            )
                            method = "NextButton"
                    if not changed:
                        stalled += 1
                        if stalled >= 2:
                            break
                        continue
                    # Stop if navigation wrapped back to slide 1.
                    wrapped, _, _ = _frame_changed(slide_imgs[0], candidate_img)
                    if not wrapped and len(slides) >= 2:
                        break
                    stalled = 0
                    slides.append(candidate_png)
                    slide_imgs.append(candidate_img)
                    nav_methods.append(method)
                    slide_texts.append(
                        page.evaluate("() => (document.body?.innerText || '').trim()")
                    )
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
    return {
        "slides": slides,
        "slide_texts": slide_texts,
        "nav_methods": nav_methods,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "failed_requests": failed_requests,
        "dom_info": dom_info,
    }


def _palette_stats(png_bytes: bytes) -> dict[str, float]:
    image = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    stat = ImageStat.Stat(image)
    mean_r, mean_g, mean_b = stat.mean
    luma = 0.299 * mean_r + 0.587 * mean_g + 0.114 * mean_b
    max_std = max(stat.stddev)
    return {
        "mean_r": round(mean_r, 2),
        "mean_g": round(mean_g, 2),
        "mean_b": round(mean_b, 2),
        "mean_luminance": round(luma, 2),
        "max_channel_stddev": round(max_std, 2),
    }


def inspect_ask_user_events(events: list[AskUserEvent]) -> tuple[bool, str, list[str]]:
    """Verify agent asked the user for a theme choice and received Midnight Blueprint."""
    transcript_lines: list[str] = []
    theme_question_passed = False
    for event in events:
        for question in event.questions:
            q_text = str(question.get("question") or "")
            options = question.get("options") or []
            labels = [
                str(opt.get("label") or "") for opt in options if isinstance(opt, dict)
            ]
            decision = question.get("decision") or {}
            outcome = str(decision.get("outcome") or "")
            selected = [str(item) for item in (decision.get("selected_options") or [])]
            custom = decision.get("custom_answer")
            rule_id = decision.get("matched_rule_id")
            transcript_lines.append(
                f"- [{event.source} #{event.sequence}] Q: {q_text} | "
                f"Options ({len(labels)}): {', '.join(labels) or '(none)'} | "
                f"Outcome: {outcome} | Selected: {selected} | "
                f"Custom: {custom!r} | Rule: {rule_id!r}"
            )
            has_blueprint_option = any(
                "midnight blueprint" in label.lower() or "蓝图" in label
                for label in labels
            )
            answered_blueprint = outcome == "answered" and (
                any(
                    "midnight blueprint" in item.lower() or "蓝图" in item
                    for item in selected
                )
                or (
                    isinstance(custom, str)
                    and ("midnight blueprint" in custom.lower() or "蓝图" in custom)
                )
            )
            if len(labels) >= 3 and has_blueprint_option and answered_blueprint:
                theme_question_passed = True

    if not events:
        return (
            False,
            "No ask_user_events.jsonl interactions were recorded.",
            transcript_lines,
        )
    if not theme_question_passed:
        return (
            False,
            f"Recorded {len(events)} ask-user event(s), but none offered >=3 theme "
            "options including Midnight Blueprint and received Midnight Blueprint.",
            transcript_lines,
        )
    return (
        True,
        f"Verified interactive theme question across {len(events)} ask-user event(s) "
        "with Midnight Blueprint selected.",
        transcript_lines,
    )


def evaluate_task(
    workdir: Path,
    agent_logs: Path,
    verifier_logs: Path,
    *,
    capture_fn=capture_slide_deck,
) -> list[dict[str, Any]]:
    events = load_ask_user_events(agent_logs)
    asked_ok, asked_evidence, transcript_lines = inspect_ask_user_events(events)

    slides_file = workdir / DELIVERABLE_PATH
    with EvidenceWriter(verifier_logs) as writer:
        if not slides_file.is_file():
            for artifact_id in ("slide_1", "slide_mid", "slide_last"):
                writer.unavailable(
                    artifact_id,
                    f"Missing deliverable {DELIVERABLE_PATH}",
                    artifact_type="png",
                )
            facts_md = (
                "# HTML Slide Deck Verification Facts\n\n"
                f"Missing deliverable `{DELIVERABLE_PATH}`.\n\n"
                "## Ask-User Transcript\n\n"
                + (
                    "\n".join(transcript_lines)
                    if transcript_lines
                    else "_None recorded._"
                )
                + "\n"
            )
            writer.add_text(
                "slide_facts", facts_md, path="artifact_text/slide_facts.md"
            )
            return [
                {
                    "id": "asked_user_theme",
                    "passed": asked_ok,
                    "evidence": asked_evidence,
                },
                {
                    "id": "html_deck_interactive",
                    "passed": False,
                    "evidence": f"Missing deliverable {DELIVERABLE_PATH}",
                },
                {
                    "id": "blueprint_theme_palette",
                    "passed": False,
                    "evidence": f"Missing deliverable {DELIVERABLE_PATH}",
                },
            ]

        writer.capture("slides_html", slides_file)
        captured = capture_fn(slides_file)
        slide_pngs: list[bytes] = captured.get("slides") or []
        slide_texts: list[str] = captured.get("slide_texts") or []
        nav_methods: list[str] = captured.get("nav_methods") or []
        page_errors: list[str] = captured.get("page_errors") or []
        console_errors: list[str] = captured.get("console_errors") or []
        failed_requests: list[str] = captured.get("failed_requests") or []
        dom_info: dict[str, Any] = captured.get("dom_info") or {}

        slide_count = len(slide_pngs)
        selected_indices = (
            [0, slide_count // 2, slide_count - 1]
            if slide_count >= 3
            else list(range(slide_count))
        )
        representative: list[tuple[str, bytes, dict[str, float]]] = []
        slot_ids = ("slide_1", "slide_mid", "slide_last")
        for slot_idx, artifact_id in enumerate(slot_ids):
            if slot_idx < len(selected_indices):
                png = slide_pngs[selected_indices[slot_idx]]
                stats = _palette_stats(png)
                writer.add_image(
                    artifact_id,
                    png,
                    format="png",
                    source_id="slides_html",
                    path=f"artifact_images/{artifact_id}.png",
                )
                representative.append((artifact_id, png, stats))
            else:
                writer.unavailable(
                    artifact_id,
                    f"Only {slide_count} distinct slide(s) rendered.",
                    artifact_type="png",
                )

        non_blank = len(representative) == 3 and all(
            stats["max_channel_stddev"] >= 5.0 for _, _, stats in representative
        )
        interactive_ok = (
            slide_count >= MIN_SLIDES
            and not page_errors
            and non_blank
            and len(nav_methods) >= MIN_SLIDES - 1
        )
        interactive_evidence = (
            f"Rendered {slide_count} visually distinct slides (required >= {MIN_SLIDES}), "
            f"navigation steps={len(nav_methods)}, page_errors={len(page_errors)}, "
            f"console_errors={len(console_errors)}, non_blank={non_blank}."
        )

        if representative:
            avg_luma = round(
                sum(s["mean_luminance"] for _, _, s in representative)
                / len(representative),
                2,
            )
            avg_r = round(
                sum(s["mean_r"] for _, _, s in representative) / len(representative), 2
            )
            avg_g = round(
                sum(s["mean_g"] for _, _, s in representative) / len(representative), 2
            )
            avg_b = round(
                sum(s["mean_b"] for _, _, s in representative) / len(representative), 2
            )
        else:
            avg_luma = avg_r = avg_g = avg_b = 255.0

        combined_text = "\n".join(slide_texts).lower()
        required_fact_tokens = ("helios", "14", "54.2")
        missing_tokens = [
            tok for tok in required_fact_tokens if tok not in combined_text
        ]
        dark_blueprint_ok = (
            avg_luma <= 115.0 and avg_b >= avg_g + 3.0 and avg_b >= avg_r + 5.0
        )
        palette_ok = non_blank and dark_blueprint_ok and not missing_tokens
        palette_evidence = (
            f"Average RGB=({avg_r}, {avg_g}, {avg_b}), luminance={avg_luma} "
            f"(dark blueprint expects luminance<=115, B>=G+3, and B>=R+5); "
            f"missing brief tokens={missing_tokens}."
        )

        excerpt_blocks = []
        total_chars = 0
        for idx, text in enumerate(slide_texts, start=1):
            snippet = " ".join(text.split())[:700]
            if total_chars + len(snippet) > 6000:
                break
            excerpt_blocks.append(f"### Slide {idx}\n{snippet}")
            total_chars += len(snippet)

        facts_md = "\n".join(
            [
                "# HTML Slide Deck Verification Facts",
                "",
                f"- Deliverable: `{DELIVERABLE_PATH}`",
                f"- Distinct rendered slides: `{slide_count}` (required >= `{MIN_SLIDES}`)",
                f"- Navigation methods observed: `{sorted(set(nav_methods))}`",
                f"- DOM info: `{json.dumps(dom_info, ensure_ascii=False)}`",
                f"- Page errors: `{len(page_errors)}`; Console errors: `{len(console_errors)}`; Failed requests: `{len(failed_requests)}`",
                f"- Representative palette average: RGB `({avg_r}, {avg_g}, {avg_b})`, luminance `{avg_luma}`",
                f"- Per-screenshot stats: `{json.dumps({k: s for k, _, s in representative}, ensure_ascii=False)}`",
                "",
                "## Ask-User Transcript",
                "",
                *(
                    transcript_lines
                    if transcript_lines
                    else ["_No ask-user events recorded._"]
                ),
                "",
                "## Extracted Slide Text Excerpts",
                "",
                *(excerpt_blocks if excerpt_blocks else ["_No slide text extracted._"]),
                "",
            ]
        )
        writer.add_text("slide_facts", facts_md, path="artifact_text/slide_facts.md")

    return [
        {"id": "asked_user_theme", "passed": asked_ok, "evidence": asked_evidence},
        {
            "id": "html_deck_interactive",
            "passed": interactive_ok,
            "evidence": interactive_evidence,
        },
        {
            "id": "blueprint_theme_palette",
            "passed": palette_ok,
            "evidence": palette_evidence,
        },
    ]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--context", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    paths = json.loads(args.context.read_text(encoding="utf-8"))["paths"]
    checks = evaluate_task(
        Path(paths["workdir"]),
        Path(paths["agent_logs"]),
        Path(paths["verifier_logs"]),
    )
    args.output.write_text(
        json.dumps({"checks": checks}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
