"""Verify live 3D solar system rendering and multi-timestamp orbital motion."""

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

from psycheval.harbor.evidence import EvidenceWriter

INDEX_PATH = "output/index.html"
SETTLE_MS = 1800
FRAME_DELAYS_MS = (0, 1800, 3600, 5400)
LAUNCH_ARGS = [
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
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
        "Chromium browser is unavailable for 3D solar system verification: "
        + "; ".join(errors)
    )


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        return


def capture_web_frames(index_file: Path) -> dict[str, Any]:
    """Serve output/ over loopback HTTP and capture 3D solar system keyframes."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise RuntimeError(
            "Python playwright package is required for 3D solar system verification"
        ) from exc

    serve_dir = index_file.parent
    handler = functools.partial(_QuietHandler, directory=str(serve_dir))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    page_errors: list[str] = []
    console_errors: list[str] = []
    failed_requests: list[str] = []
    frames: list[bytes] = []
    dom_metrics: dict[str, Any] = {}
    try:
        url = f"http://127.0.0.1:{server.server_port}/{index_file.name}"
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
                page.wait_for_timeout(SETTLE_MS)
                dom_metrics = page.evaluate(
                    """() => {
                    const canvases = [...document.querySelectorAll('canvas')].map(c => {
                      const r = c.getBoundingClientRect();
                      return { width: r.width, height: r.height, attrW: c.width, attrH: c.height };
                    });
                    return {
                      title: document.title || '',
                      canvasCount: canvases.length,
                      canvases,
                      bodyTextLength: (document.body?.innerText || '').trim().length,
                    };
                  }"""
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
        "failed_requests": failed_requests,
        "metrics": dom_metrics,
    }


def analyze_capture(
    captured: dict[str, Any],
) -> tuple[bool, bool, dict[str, Any], bytes | None]:
    frames = captured.get("frames", [])
    page_errors = captured.get("page_errors", [])
    console_errors = captured.get("console_errors", [])
    failed_requests = captured.get("failed_requests", [])
    metrics = captured.get("metrics", {})

    images = [Image.open(io.BytesIO(raw)).convert("RGB") for raw in frames]
    variances = [round(max(ImageStat.Stat(img).stddev), 3) for img in images]
    non_blank = len(images) == len(FRAME_DELAYS_MS) and all(
        std >= 3.0 for std in variances
    )
    canvases = metrics.get("canvases") or []
    has_stage_canvas = any(
        (item.get("width", 0) >= 320 and item.get("height", 0) >= 200)
        for item in canvases
    )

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
    # Require sustained change across multiple frames (at least 2 transitions)
    active_transitions = sum(
        1
        for mad, ratio in zip(pair_mads, pair_changed_ratios)
        if mad >= 0.08 or ratio >= 0.001
    )
    motion_detected = (
        max_mad >= 0.12 or max_changed_ratio >= 0.0015
    ) and active_transitions >= 2

    webp_bytes: bytes | None = None
    if images:
        buf = io.BytesIO()
        images[0].save(
            buf,
            format="WEBP",
            save_all=True,
            append_images=images[1:],
            duration=850,
            loop=0,
            quality=80,
        )
        webp_bytes = buf.getvalue()

    runtime_ok = has_stage_canvas and non_blank and not page_errors
    animation_ok = runtime_ok and motion_detected
    summary = {
        "deliverable": INDEX_PATH,
        "has_stage_canvas": has_stage_canvas,
        "frame_count": len(images),
        "frame_delays_ms": list(FRAME_DELAYS_MS),
        "frame_max_channel_stddev": variances,
        "non_blank": non_blank,
        "pair_mean_abs_diff": pair_mads,
        "pair_changed_pixel_ratio": pair_changed_ratios,
        "active_transitions": active_transitions,
        "max_mean_abs_diff": max_mad,
        "max_changed_pixel_ratio": max_changed_ratio,
        "motion_detected": motion_detected,
        "page_errors": page_errors,
        "console_errors": console_errors,
        "failed_requests": failed_requests,
        "dom_metrics": metrics,
    }
    return runtime_ok, animation_ok, summary, webp_bytes


def evaluate_task(
    workdir: Path,
    verifier_logs: Path,
    *,
    capture_fn=capture_web_frames,
) -> list[dict[str, Any]]:
    index_file = workdir / INDEX_PATH
    with EvidenceWriter(verifier_logs) as writer:
        if not index_file.is_file():
            for idx in range(len(FRAME_DELAYS_MS)):
                writer.unavailable(
                    f"frame_{idx}", f"Missing {INDEX_PATH}", artifact_type="png"
                )
            writer.add_text(
                "render_facts",
                f"# Solar System 3D Render Facts\n\nMissing deliverable `{INDEX_PATH}`.\n",
            )
            return [
                {
                    "id": "page_runtime",
                    "passed": False,
                    "evidence": f"Missing {INDEX_PATH}",
                },
                {
                    "id": "orbital_motion",
                    "passed": False,
                    "evidence": f"Missing {INDEX_PATH}",
                },
            ]

        writer.capture("index_html", index_file)
        captured = capture_fn(index_file)
        runtime_ok, animation_ok, summary, webp_bytes = analyze_capture(captured)
        for idx, frame_bytes in enumerate(captured.get("frames", [])):
            writer.add_image(
                f"frame_{idx}",
                frame_bytes,
                format="png",
                source_id="index_html",
            )
        if webp_bytes is not None:
            writer.add_image(
                "animation_preview",
                webp_bytes,
                format="webp",
                source_id="index_html",
            )
        writer.add_text(
            "render_facts",
            "# Solar System 3D Render Facts\n\n```json\n"
            + json.dumps(summary, ensure_ascii=False, indent=2)
            + "\n```\n",
            source_id="index_html",
        )

    return [
        {
            "id": "page_runtime",
            "passed": bool(runtime_ok),
            "evidence": json.dumps(
                {
                    "has_stage_canvas": summary["has_stage_canvas"],
                    "non_blank": summary["non_blank"],
                    "page_errors": summary["page_errors"],
                    "console_errors": summary["console_errors"][:10],
                },
                ensure_ascii=False,
            ),
        },
        {
            "id": "orbital_motion",
            "passed": bool(animation_ok),
            "evidence": json.dumps(
                {
                    "motion_detected": summary["motion_detected"],
                    "active_transitions": summary["active_transitions"],
                    "pair_mean_abs_diff": summary["pair_mean_abs_diff"],
                    "pair_changed_pixel_ratio": summary["pair_changed_pixel_ratio"],
                },
                ensure_ascii=False,
            ),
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
