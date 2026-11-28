"""Verify declarative SVG structure and real browser-rendered 2D animation frames."""

from __future__ import annotations

import argparse
import functools
import io
import json
import os
import re
import threading
import xml.etree.ElementTree as ET
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageStat

from psycheval.harbor.evidence import EvidenceWriter

SVG_PATH = "output/pelican_bicycle.svg"
VECTOR_TAGS = frozenset(
    {
        "path",
        "circle",
        "ellipse",
        "rect",
        "polygon",
        "polyline",
        "line",
        "use",
    }
)
SMIL_ANIMATION_TAGS = frozenset({"animate", "animatetransform", "animatemotion", "set"})
EXTERNAL_URL_RE = re.compile(r"(?:https?:)?//", re.IGNORECASE)
CSS_KEYFRAMES_RE = re.compile(r"@keyframes\b", re.IGNORECASE)
CSS_ANIMATION_RE = re.compile(r"\banimation(?:-name)?\s*:", re.IGNORECASE)
FRAME_DELAYS_MS = (0, 650, 1300, 1950)
LAUNCH_ARGS = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
]


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def inspect_svg(svg_text: str) -> tuple[bool, dict[str, Any]]:
    """Validate declarative self-contained SVG structure without executing scripts."""
    facts: dict[str, Any] = {
        "valid_xml": False,
        "root_is_svg": False,
        "has_viewbox": False,
        "vector_element_count": 0,
        "smil_animation_count": 0,
        "has_css_keyframes": False,
        "has_script": False,
        "has_event_handler": False,
        "has_external_ref": False,
    }
    try:
        root = ET.fromstring(svg_text)
    except ET.ParseError as exc:
        facts["parse_error"] = str(exc)
        return False, facts

    facts["valid_xml"] = True
    facts["root_is_svg"] = _local_name(root.tag) == "svg"
    viewbox = (root.attrib.get("viewBox") or root.attrib.get("viewbox") or "").strip()
    viewbox_parts = re.split(r"[\s,]+", viewbox) if viewbox else []
    if len(viewbox_parts) == 4:
        try:
            vb = [float(item) for item in viewbox_parts]
            facts["has_viewbox"] = vb[2] > 0 and vb[3] > 0
            facts["viewbox"] = vb
        except ValueError:
            facts["has_viewbox"] = False

    style_blocks: list[str] = []
    for element in root.iter():
        name = _local_name(element.tag)
        if name in VECTOR_TAGS:
            facts["vector_element_count"] += 1
        elif name in SMIL_ANIMATION_TAGS:
            facts["smil_animation_count"] += 1
        elif name == "script":
            facts["has_script"] = True
        elif name == "style" and element.text:
            style_blocks.append(element.text)

        for attr_name, attr_value in element.attrib.items():
            attr_local = _local_name(attr_name)
            val = attr_value.strip()
            if attr_local.startswith("on"):
                facts["has_event_handler"] = True
            if attr_local in {"href", "src"} and EXTERNAL_URL_RE.match(val):
                facts["has_external_ref"] = True
            if "javascript:" in val.lower():
                facts["has_script"] = True

    combined_css = "\n".join(style_blocks)
    if EXTERNAL_URL_RE.search(combined_css):
        facts["has_external_ref"] = True
    facts["has_css_keyframes"] = bool(
        CSS_KEYFRAMES_RE.search(combined_css) and CSS_ANIMATION_RE.search(combined_css)
    )
    has_animation = facts["smil_animation_count"] > 0 or facts["has_css_keyframes"]
    facts["has_declarative_animation"] = has_animation

    passed = (
        facts["valid_xml"]
        and facts["root_is_svg"]
        and facts["has_viewbox"]
        and facts["vector_element_count"] >= 8
        and has_animation
        and not facts["has_script"]
        and not facts["has_event_handler"]
        and not facts["has_external_ref"]
    )
    return passed, facts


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
        "Chromium browser is unavailable for SVG rendering verification: "
        + "; ".join(errors)
    )


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return


def capture_svg_frames(svg_file: Path) -> dict[str, Any]:
    """Serve the SVG over loopback HTTP and capture multi-timestamp Chromium frames."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise RuntimeError(
            "Python playwright package is required for SVG animation verification"
        ) from exc

    serve_dir = svg_file.parent
    handler = functools.partial(_QuietHandler, directory=str(serve_dir))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    page_errors: list[str] = []
    console_errors: list[str] = []
    frames: list[bytes] = []
    img_metrics: dict[str, Any] = {}
    try:
        base_url = f"http://127.0.0.1:{server.server_port}"
        svg_url = f"{base_url}/{svg_file.name}"
        html = (
            "<!doctype html><html><head><meta charset='utf-8'>"
            "<style>html,body{margin:0;width:100%;height:100%;background:#ffffff;"
            "display:grid;place-items:center;overflow:hidden;}"
            "img{width:920px;height:600px;object-fit:contain;display:block;}</style>"
            f"</head><body><img id='stage' src='{svg_url}' alt='svg'></body></html>"
        )
        with sync_playwright() as playwright:
            browser = _launch_chromium(playwright)
            try:
                page = browser.new_page(viewport={"width": 960, "height": 640})
                page.on("pageerror", lambda err: page_errors.append(str(err)))
                page.on(
                    "console",
                    lambda msg: (
                        console_errors.append(msg.text) if msg.type == "error" else None
                    ),
                )
                page.set_content(html, wait_until="load")
                page.wait_for_function(
                    "() => { const img = document.getElementById('stage'); "
                    "return Boolean(img && img.complete && img.naturalWidth > 0); }",
                    timeout=10_000,
                )
                img_metrics = page.evaluate(
                    "() => { const img = document.getElementById('stage'); "
                    "const r = img.getBoundingClientRect(); "
                    "return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, "
                    "renderedWidth: r.width, renderedHeight: r.height }; }"
                )
                previous = 0
                for delay in FRAME_DELAYS_MS:
                    step = delay - previous
                    if step > 0:
                        page.wait_for_timeout(step)
                    frames.append(page.screenshot(type="png"))
                    previous = delay
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=5)
    return {
        "frames": frames,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "metrics": img_metrics,
    }


def analyze_frames(
    frames: list[bytes],
    *,
    page_errors: list[str],
    console_errors: list[str],
    metrics: dict[str, Any],
) -> tuple[bool, dict[str, Any], bytes | None]:
    """Compute non-blank pixel variance, frame diffs, and animated WebP preview."""
    images = [Image.open(io.BytesIO(raw)).convert("RGB") for raw in frames]
    variances = [round(max(ImageStat.Stat(img).stddev), 3) for img in images]
    non_blank = all(std >= 2.0 for std in variances) and len(images) >= 2

    pair_mads: list[float] = []
    pair_changed_ratios: list[float] = []
    for left, right in zip(images, images[1:]):
        diff = ImageChops.difference(left, right)
        mad = sum(ImageStat.Stat(diff).mean) / 3.0
        gray = diff.convert("L")
        changed = sum(px > 8 for px in gray.tobytes())
        pair_mads.append(round(mad, 4))
        pair_changed_ratios.append(round(changed / (gray.width * gray.height), 5))

    max_mad = max(pair_mads, default=0.0)
    max_changed_ratio = max(pair_changed_ratios, default=0.0)
    motion_detected = max_mad >= 0.15 or max_changed_ratio >= 0.002

    webp_bytes: bytes | None = None
    if images:
        buf = io.BytesIO()
        images[0].save(
            buf,
            format="WEBP",
            save_all=True,
            append_images=images[1:],
            duration=650,
            loop=0,
            quality=82,
        )
        webp_bytes = buf.getvalue()

    passed = (
        len(images) == len(FRAME_DELAYS_MS)
        and non_blank
        and motion_detected
        and not page_errors
    )
    summary = {
        "frame_count": len(images),
        "frame_delays_ms": list(FRAME_DELAYS_MS),
        "frame_max_channel_stddev": variances,
        "non_blank": non_blank,
        "pair_mean_abs_diff": pair_mads,
        "pair_changed_pixel_ratio": pair_changed_ratios,
        "max_mean_abs_diff": max_mad,
        "max_changed_pixel_ratio": max_changed_ratio,
        "motion_detected": motion_detected,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "metrics": metrics,
    }
    return passed, summary, webp_bytes


def evaluate_task(
    workdir: Path,
    verifier_logs: Path,
    *,
    capture_fn=capture_svg_frames,
) -> list[dict[str, Any]]:
    svg_file = workdir / SVG_PATH
    structure_ok = False
    render_ok = False
    structure_facts: dict[str, Any] = {"missing": True}
    render_facts: dict[str, Any] = {"skipped": True}

    with EvidenceWriter(verifier_logs) as writer:
        if not svg_file.is_file():
            for idx in range(len(FRAME_DELAYS_MS)):
                writer.unavailable(
                    f"frame_{idx}", f"Missing {SVG_PATH}", artifact_type="png"
                )
            writer.add_text(
                "render_facts",
                f"# SVG Render Facts\n\nMissing deliverable `{SVG_PATH}`.\n",
            )
            return [
                {
                    "id": "svg_structure",
                    "passed": False,
                    "evidence": f"Missing {SVG_PATH}",
                },
                {
                    "id": "rendered_animation",
                    "passed": False,
                    "evidence": f"Missing {SVG_PATH}",
                },
            ]

        snapshot = writer.capture("pelican_svg", svg_file)
        try:
            svg_text = snapshot.content.decode("utf-8")
        except UnicodeDecodeError as exc:
            structure_facts = {"utf8_error": str(exc)}
            for idx in range(len(FRAME_DELAYS_MS)):
                writer.unavailable(
                    f"frame_{idx}", "SVG is not valid UTF-8", artifact_type="png"
                )
            writer.add_text(
                "render_facts",
                f"# SVG Render Facts\n\nUTF-8 decode failed: {exc}\n",
                source_id="pelican_svg",
            )
            return [
                {
                    "id": "svg_structure",
                    "passed": False,
                    "evidence": json.dumps(structure_facts, ensure_ascii=False),
                },
                {
                    "id": "rendered_animation",
                    "passed": False,
                    "evidence": "SVG is not valid UTF-8",
                },
            ]

        structure_ok, structure_facts = inspect_svg(svg_text)
        if not structure_facts.get("valid_xml"):
            for idx in range(len(FRAME_DELAYS_MS)):
                writer.unavailable(
                    f"frame_{idx}",
                    "SVG XML failed to parse; browser capture skipped",
                    artifact_type="png",
                )
            writer.add_text(
                "render_facts",
                "# SVG Render Facts\n\n```json\n"
                + json.dumps(structure_facts, ensure_ascii=False, indent=2)
                + "\n```\n",
                source_id="pelican_svg",
            )
        else:
            captured = capture_fn(svg_file)
            render_ok, render_facts, webp_bytes = analyze_frames(
                captured["frames"],
                page_errors=captured.get("page_errors", []),
                console_errors=captured.get("console_errors", []),
                metrics=captured.get("metrics", {}),
            )
            for idx, frame_bytes in enumerate(captured["frames"]):
                writer.add_image(
                    f"frame_{idx}",
                    frame_bytes,
                    format="png",
                    source_id="pelican_svg",
                )
            if webp_bytes is not None:
                writer.add_image(
                    "animation_preview",
                    webp_bytes,
                    format="webp",
                    source_id="pelican_svg",
                )
            report = {
                "deliverable": SVG_PATH,
                "svg_structure": structure_facts,
                "rendered_animation": render_facts,
            }
            writer.add_text(
                "render_facts",
                "# SVG Render Facts\n\n```json\n"
                + json.dumps(report, ensure_ascii=False, indent=2)
                + "\n```\n",
                source_id="pelican_svg",
            )

    return [
        {
            "id": "svg_structure",
            "passed": bool(structure_ok),
            "evidence": json.dumps(structure_facts, ensure_ascii=False),
        },
        {
            "id": "rendered_animation",
            "passed": bool(render_ok),
            "evidence": json.dumps(render_facts, ensure_ascii=False),
        },
    ]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--context", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    paths = json.loads(args.context.read_text(encoding="utf-8"))["paths"]
    checks = evaluate_task(Path(paths["workdir"]), Path(paths["verifier_logs"]))
    args.output.write_text(
        json.dumps({"checks": checks}, ensure_ascii=False), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
