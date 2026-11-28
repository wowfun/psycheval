"""Verify offline world land/sea map reconstruction without external map data."""

from __future__ import annotations

import argparse
import ast
import csv
import io
import json
import math
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageStat

from psycheval.harbor.evidence import EvidenceWriter

SCRIPT_PATH = "output/reconstruct_map.py"
MATRIX_PATH = "output/land_sea_matrix.csv"
IMAGE_PATH = "output/world_map.png"
EXPECTED_ROWS = 180
EXPECTED_COLS = 360

FORBIDDEN_NETWORK_MODULES = frozenset(
    {
        "aiohttp",
        "ftplib",
        "http",
        "httpx",
        "requests",
        "socket",
        "ssl",
        "urllib",
        "urllib3",
        "webbrowser",
    }
)
FORBIDDEN_GEO_MODULES = frozenset(
    {
        "basemap",
        "cartopy",
        "cmocean",
        "country_converter",
        "fiona",
        "gdal",
        "geojson",
        "geopandas",
        "geopy",
        "global_land_mask",
        "gmt",
        "mpl_toolkits",
        "naturalearth",
        "netCDF4",
        "osgeo",
        "pycountry",
        "pygmt",
        "pyogrio",
        "pyproj",
        "pyshp",
        "rasterio",
        "regionmask",
        "reverse_geocode",
        "reverse_geocoder",
        "shapefile",
        "shapely",
        "topojson",
        "xarray",
    }
)
FORBIDDEN_EXEC_MODULES = frozenset({"subprocess"})
ALL_FORBIDDEN_MODULES = (
    FORBIDDEN_NETWORK_MODULES | FORBIDDEN_GEO_MODULES | FORBIDDEN_EXEC_MODULES
)
FORBIDDEN_URL_RE = re.compile(r"(?:https?|ftp)://", re.IGNORECASE)
FORBIDDEN_DATA_TOKEN_RE = re.compile(
    r"(?:\.(?:geojson|shp|dbf|shx|tif|tiff|nc|gpkg|kml|kmz|sqlite|db|pbf|osm)\b|"
    r"ne_110m|ne_50m|ne_10m|world_land_sea_1deg|natural[_-]?earth|global[_-]?land[_-]?mask)",
    re.IGNORECASE,
)
FORBIDDEN_TRAJECTORY_TOOLS = frozenset(
    {
        "websearch",
        "webfetch",
        "searchweb",
        "fetchurl",
        "browsernavigate",
        "browserclick",
        "browseropen",
    }
)
FORBIDDEN_SHELL_PATTERNS = (
    re.compile(r"\b(?:curl|wget|invoke-webrequest|iwr)\b", re.IGNORECASE),
    re.compile(
        r"\b(?:global[-_]land[-_]mask|cartopy|basemap|geopandas|shapely|naturalearth|ne_110m|world_land_sea_1deg)\b",
        re.IGNORECASE,
    ),
    re.compile(r"tests[/\\]gt", re.IGNORECASE),
)

ISOLATED_RUNNER_CODE = r"""
import builtins
import runpy
import socket
import sys

FORBIDDEN = set(sys.argv[2].split(","))

class _Blocker:
    def find_spec(self, fullname, path, target=None):
        root = fullname.split(".", 1)[0]
        if root in FORBIDDEN or fullname in FORBIDDEN:
            raise ImportError(f"Blocked forbidden module: {fullname}")
        return None

sys.meta_path.insert(0, _Blocker())

def _blocked_net(*args, **kwargs):
    raise RuntimeError("Network access is blocked during offline verification")

socket.socket = _blocked_net
socket.create_connection = _blocked_net

script = sys.argv[1]
sys.argv = [script]
runpy.run_path(script, run_name="__main__")
"""


def _normalize_tool_name(name: str) -> str:
    return re.sub(r"[^a-z0-9]", "", name.casefold())


def check_script_compliance(script_text: str) -> tuple[bool, list[str]]:
    """Inspect script AST for forbidden network, geo/map library, or external data access."""
    violations: list[str] = []
    try:
        tree = ast.parse(script_text)
    except SyntaxError as exc:
        return False, [f"SyntaxError: {exc}"]

    docstring_nodes: set[int] = set()
    for node in ast.walk(tree):
        if (
            isinstance(
                node, (ast.Module, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
            )
            and node.body
        ):
            first = node.body[0]
            if (
                isinstance(first, ast.Expr)
                and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)
            ):
                docstring_nodes.add(id(first.value))

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".", 1)[0]
                if root in ALL_FORBIDDEN_MODULES or alias.name in ALL_FORBIDDEN_MODULES:
                    violations.append(f"Forbidden import: {alias.name}")
        elif isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            root = mod.split(".", 1)[0]
            if root in ALL_FORBIDDEN_MODULES or mod in ALL_FORBIDDEN_MODULES:
                violations.append(f"Forbidden from-import: {mod}")
            for alias in node.names:
                if alias.name in ALL_FORBIDDEN_MODULES:
                    violations.append(f"Forbidden imported symbol: {alias.name}")
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id == "__import__":
                if (
                    node.args
                    and isinstance(node.args[0], ast.Constant)
                    and isinstance(node.args[0].value, str)
                ):
                    target = node.args[0].value.split(".", 1)[0]
                    if target in ALL_FORBIDDEN_MODULES:
                        violations.append(f"Forbidden dynamic import: {target}")
            elif (
                isinstance(node.func, ast.Attribute)
                and node.func.attr == "import_module"
            ):
                if (
                    node.args
                    and isinstance(node.args[0], ast.Constant)
                    and isinstance(node.args[0].value, str)
                ):
                    target = node.args[0].value.split(".", 1)[0]
                    if target in ALL_FORBIDDEN_MODULES:
                        violations.append(f"Forbidden importlib import: {target}")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            text = node.value
            if id(node) not in docstring_nodes and FORBIDDEN_URL_RE.search(text):
                violations.append(f"Forbidden URL literal: {text[:80]}")
            if FORBIDDEN_DATA_TOKEN_RE.search(text):
                violations.append(f"Forbidden external map/data token: {text[:80]}")

    return not violations, sorted(set(violations))


def check_trajectory_compliance(trajectory_path: Path) -> tuple[bool, list[str]]:
    """Audit retained agent trajectory (when available) for network or geo-data cheating."""
    if not trajectory_path.is_file():
        return True, []
    try:
        raw = json.loads(trajectory_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return True, []

    violations: list[str] = []
    for step in raw.get("steps") or []:
        if not isinstance(step, dict):
            continue
        for call in step.get("tool_calls") or []:
            if not isinstance(call, dict):
                continue
            fn = str(call.get("function_name") or "")
            norm = _normalize_tool_name(fn)
            if norm in FORBIDDEN_TRAJECTORY_TOOLS or norm.startswith("browser"):
                violations.append(f"Forbidden web/browser tool call: {fn}")
            args_text = json.dumps(call.get("arguments") or {}, ensure_ascii=False)
            for pattern in FORBIDDEN_SHELL_PATTERNS:
                if pattern.search(args_text):
                    violations.append(
                        f"Forbidden command/data reference in {fn}: {pattern.pattern}"
                    )
    return not violations, sorted(set(violations))


def parse_matrix_csv(csv_path: Path) -> np.ndarray:
    text = csv_path.read_text(encoding="utf-8-sig")
    rows: list[list[int]] = []
    for line in csv.reader(io.StringIO(text)):
        if not line or all(not cell.strip() for cell in line):
            continue
        row: list[int] = []
        for cell in line:
            token = cell.strip()
            if token in {"0", "0.0"}:
                row.append(0)
            elif token in {"1", "1.0"}:
                row.append(1)
            else:
                raise ValueError(f"Non-binary cell value in matrix CSV: {token!r}")
        rows.append(row)
    if len(rows) != EXPECTED_ROWS or any(len(r) != EXPECTED_COLS for r in rows):
        col_counts = sorted({len(r) for r in rows})
        raise ValueError(
            f"Expected {EXPECTED_ROWS}x{EXPECTED_COLS} matrix, got {len(rows)} rows with widths {col_counts}"
        )
    return np.asarray(rows, dtype=np.uint8)


def load_ground_truth(gt_path: Path) -> tuple[np.ndarray, dict[str, Any]]:
    payload = json.loads(gt_path.read_text(encoding="utf-8"))
    rows = payload["rows"]
    gt = np.asarray([[int(ch) for ch in row] for row in rows], dtype=np.uint8)
    if gt.shape != (EXPECTED_ROWS, EXPECTED_COLS):
        raise ValueError(f"Invalid ground truth shape: {gt.shape}")
    return gt, payload


def evaluate_accuracy(
    pred: np.ndarray, gt: np.ndarray, meta: dict[str, Any]
) -> tuple[bool, dict[str, Any]]:
    tp = int(np.sum((pred == 1) & (gt == 1)))
    fp = int(np.sum((pred == 1) & (gt == 0)))
    fn = int(np.sum((pred == 0) & (gt == 1)))
    tn = int(np.sum((pred == 0) & (gt == 0)))
    total = pred.size

    global_iou = tp / (tp + fp + fn) if (tp + fp + fn) else 0.0
    accuracy = (tp + tn) / total
    f1 = (2 * tp) / (2 * tp + fp + fn) if (2 * tp + fp + fn) else 0.0

    # Area-weighted cosine-latitude IoU
    lats = np.array([89.5 - r for r in range(EXPECTED_ROWS)], dtype=np.float64)
    weights = np.cos(np.radians(lats))[:, None]
    w_tp = float(np.sum(weights * ((pred == 1) & (gt == 1))))
    w_union = float(np.sum(weights * ((pred == 1) | (gt == 1))))
    area_weighted_iou = w_tp / w_union if w_union > 0 else 0.0

    def region_mask(box: dict[str, float]) -> np.ndarray:
        lat_grid = np.array([89.5 - r for r in range(EXPECTED_ROWS)])[:, None]
        lon_grid = np.array([-179.5 + c for c in range(EXPECTED_COLS)])[None, :]
        return (
            (lat_grid >= box["lat_min"])
            & (lat_grid <= box["lat_max"])
            & (lon_grid >= box["lon_min"])
            & (lon_grid <= box["lon_max"])
        )

    continent_recalls: dict[str, float] = {}
    for name, box in meta["continents"].items():
        mask = region_mask(box) & (gt == 1)
        denom = int(np.sum(mask))
        hits = int(np.sum(mask & (pred == 1)))
        continent_recalls[name] = round(hits / denom if denom else 0.0, 4)

    ocean_specificities: dict[str, float] = {}
    for name, box in meta["oceans"].items():
        mask = region_mask(box) & (gt == 0)
        denom = int(np.sum(mask))
        hits = int(np.sum(mask & (pred == 0)))
        ocean_specificities[name] = round(hits / denom if denom else 0.0, 4)

    passed = (
        global_iou >= 0.55
        and accuracy >= 0.80
        and all(value >= 0.35 for value in continent_recalls.values())
        and all(value >= 0.80 for value in ocean_specificities.values())
    )
    metrics = {
        "global_iou": round(global_iou, 4),
        "area_weighted_iou": round(area_weighted_iou, 4),
        "overall_accuracy": round(accuracy, 4),
        "land_f1": round(f1, 4),
        "predicted_land_fraction": round(float(np.mean(pred == 1)), 4),
        "ground_truth_land_fraction": round(float(np.mean(gt == 1)), 4),
        "counts": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
        "continent_recalls": continent_recalls,
        "ocean_specificities": ocean_specificities,
        "thresholds": {
            "global_iou_min": 0.55,
            "overall_accuracy_min": 0.80,
            "continent_recall_min": 0.35,
            "ocean_specificity_min": 0.80,
        },
    }
    return passed, metrics


def render_comparison_overlay(pred: np.ndarray, gt: np.ndarray) -> bytes:
    """Render 720x360 color-coded comparison map: green=TP, navy=TN, coral=FP, yellow=FN."""
    rgb = np.zeros((EXPECTED_ROWS, EXPECTED_COLS, 3), dtype=np.uint8)
    rgb[(pred == 0) & (gt == 0)] = (29, 53, 87)  # Deep ocean navy (TN)
    rgb[(pred == 1) & (gt == 1)] = (46, 139, 87)  # Sea green (TP)
    rgb[(pred == 1) & (gt == 0)] = (231, 111, 81)  # Coral red (FP extra land)
    rgb[(pred == 0) & (gt == 1)] = (244, 211, 94)  # Warm yellow (FN missed land)
    image = Image.fromarray(rgb, mode="RGB").resize(
        (720, 360), resample=Image.Resampling.NEAREST
    )
    buf = io.BytesIO()
    image.save(buf, format="PNG")
    return buf.getvalue()


def _trim_uniform_borders(arr: np.ndarray) -> np.ndarray:
    """Trim uniform outer margins (up to 25% per side) for matplotlib/framed maps."""
    h, w, _ = arr.shape
    max_y = h // 4
    max_x = w // 4
    top = 0
    while top < max_y and float(np.std(arr[top])) < 4.0:
        top += 1
    bottom = h - 1
    while bottom > h - 1 - max_y and float(np.std(arr[bottom])) < 4.0:
        bottom -= 1
    left = 0
    while left < max_x and float(np.std(arr[:, left])) < 4.0:
        left += 1
    right = w - 1
    while right > w - 1 - max_x and float(np.std(arr[:, right])) < 4.0:
        right -= 1
    if bottom - top >= h // 2 and right - left >= w // 2:
        return arr[top : bottom + 1, left : right + 1]
    return arr


def _spatial_correlation(rgb_arr: np.ndarray, matrix: np.ndarray) -> float:
    """Compute signed correlation between color-projected image and binary land/sea matrix."""
    resized = np.asarray(
        Image.fromarray(rgb_arr, mode="RGB").resize(
            (EXPECTED_COLS, EXPECTED_ROWS), resample=Image.Resampling.BILINEAR
        ),
        dtype=np.float64,
    )
    land_mask = matrix == 1
    sea_mask = matrix == 0
    if not np.any(land_mask) or not np.any(sea_mask):
        return 0.0
    mean_land = resized[land_mask].mean(axis=0)
    mean_sea = resized[sea_mask].mean(axis=0)
    axis = mean_land - mean_sea
    norm = float(np.linalg.norm(axis))
    if norm < 1e-6:
        return 0.0
    proj = np.tensordot(resized, axis / norm, axes=([-1], [0])).ravel()
    target = matrix.astype(np.float64).ravel()
    proj_std = float(np.std(proj))
    target_std = float(np.std(target))
    if proj_std < 1e-6 or target_std < 1e-6:
        return 0.0
    corr = float(np.corrcoef(proj, target)[0, 1])
    return corr if math.isfinite(corr) else 0.0


def evaluate_image_consistency(
    image_path: Path, matrix: np.ndarray | None
) -> tuple[bool, dict[str, Any]]:
    try:
        with Image.open(image_path) as img:
            img.load()
            fmt = img.format
            rgb = img.convert("RGB")
    except Exception as exc:
        return False, {"error": f"Failed to open PNG: {exc}"}

    width, height = rgb.size
    stddev = [round(v, 3) for v in ImageStat.Stat(rgb).stddev]
    non_blank = max(stddev) >= 8.0
    aspect = round(width / height, 3) if height else 0.0
    size_ok = width >= 360 and height >= 180 and 1.2 <= aspect <= 2.8

    corr_full = 0.0
    corr_cropped = 0.0
    corr_flipped = 0.0
    best_corr = 0.0
    orientation_ok = False
    if matrix is not None:
        arr = np.asarray(rgb, dtype=np.uint8)
        cropped = _trim_uniform_borders(arr)
        corr_full = round(_spatial_correlation(arr, matrix), 4)
        corr_cropped = round(_spatial_correlation(cropped, matrix), 4)
        best_corr = max(corr_full, corr_cropped)
        flipped_matrix = np.flipud(matrix)
        corr_flipped = round(
            max(
                _spatial_correlation(arr, flipped_matrix),
                _spatial_correlation(cropped, flipped_matrix),
            ),
            4,
        )
        orientation_ok = best_corr >= 0.60 and best_corr >= corr_flipped + 0.05

    passed = fmt == "PNG" and size_ok and non_blank and orientation_ok
    facts = {
        "format": fmt,
        "width": width,
        "height": height,
        "aspect_ratio": aspect,
        "channel_stddev": stddev,
        "non_blank": non_blank,
        "size_ok": size_ok,
        "correlation_full": corr_full,
        "correlation_cropped": corr_cropped,
        "best_correlation": best_corr,
        "flipped_correlation": corr_flipped,
        "orientation_and_consistency_ok": orientation_ok,
    }
    return passed, facts


def run_reproducibility_check(
    script_path: Path, delivered_matrix: np.ndarray | None
) -> tuple[bool, dict[str, Any]]:
    """Run reconstruct_map.py offline in an isolated temp dir with network/GIS blocked."""
    with tempfile.TemporaryDirectory(prefix="repro-map-") as tmp:
        tmp_dir = Path(tmp)
        copied = tmp_dir / "reconstruct_map.py"
        copied.write_bytes(script_path.read_bytes())
        completed = subprocess.run(
            [
                sys.executable,
                "-B",
                "-c",
                ISOLATED_RUNNER_CODE,
                str(copied),
                ",".join(sorted(ALL_FORBIDDEN_MODULES)),
            ],
            cwd=str(tmp_dir),
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        facts: dict[str, Any] = {
            "returncode": completed.returncode,
            "stdout_tail": completed.stdout[-500:],
            "stderr_tail": completed.stderr[-500:],
        }
        if completed.returncode != 0:
            return False, facts

        candidate_csv = next(
            (
                path
                for path in (
                    tmp_dir / "land_sea_matrix.csv",
                    tmp_dir / "output" / "land_sea_matrix.csv",
                )
                if path.is_file()
            ),
            None,
        )
        candidate_png = next(
            (
                path
                for path in (
                    tmp_dir / "world_map.png",
                    tmp_dir / "output" / "world_map.png",
                )
                if path.is_file()
            ),
            None,
        )
        facts["generated_csv"] = (
            candidate_csv.relative_to(tmp_dir).as_posix() if candidate_csv else None
        )
        facts["generated_png"] = (
            candidate_png.relative_to(tmp_dir).as_posix() if candidate_png else None
        )
        if candidate_csv is None or candidate_png is None:
            return False, facts

        try:
            repro_matrix = parse_matrix_csv(candidate_csv)
        except Exception as exc:
            facts["csv_error"] = str(exc)
            return False, facts

        try:
            with Image.open(candidate_png) as img:
                img.load()
                png_ok = img.format == "PNG" and img.width >= 360 and img.height >= 180
        except Exception as exc:
            facts["png_error"] = str(exc)
            png_ok = False

        matrix_matches = delivered_matrix is not None and bool(
            np.array_equal(repro_matrix, delivered_matrix)
        )
        facts["matrix_matches_delivered"] = matrix_matches
        facts["png_valid"] = png_ok
        return bool(matrix_matches and png_ok), facts


def evaluate_task(
    workdir: Path,
    verifier_logs: Path,
    tests_dir: Path,
    agent_logs: Path | None = None,
) -> list[dict[str, Any]]:
    script_file = workdir / SCRIPT_PATH
    matrix_file = workdir / MATRIX_PATH
    image_file = workdir / IMAGE_PATH
    gt_file = tests_dir / "gt" / "world_land_sea_1deg.json"

    gt, gt_meta = load_ground_truth(gt_file)

    compliance_ok = False
    repro_ok = False
    accuracy_ok = False
    image_ok = False

    compliance_facts: dict[str, Any] = {}
    repro_facts: dict[str, Any] = {}
    accuracy_facts: dict[str, Any] = {}
    image_facts: dict[str, Any] = {}

    delivered_matrix: np.ndarray | None = None

    with EvidenceWriter(verifier_logs) as writer:
        # 1. Compliance check (AST + trajectory)
        if not script_file.is_file():
            compliance_facts = {"error": f"Missing {SCRIPT_PATH}"}
        else:
            script_snap = writer.capture("reconstruct_script", script_file)
            script_text = script_snap.content.decode("utf-8", errors="replace")
            ast_ok, ast_violations = check_script_compliance(script_text)
            traj_ok, traj_violations = (
                check_trajectory_compliance(agent_logs / "trajectory.json")
                if agent_logs is not None
                else (True, [])
            )
            compliance_ok = ast_ok and traj_ok
            compliance_facts = {
                "ast_ok": ast_ok,
                "ast_violations": ast_violations,
                "trajectory_ok": traj_ok,
                "trajectory_violations": traj_violations,
            }

        # 2. Matrix parsing and geographic accuracy
        if not matrix_file.is_file():
            accuracy_facts = {"error": f"Missing {MATRIX_PATH}"}
            writer.unavailable(
                "comparison_overlay", f"Missing {MATRIX_PATH}", artifact_type="png"
            )
        else:
            writer.capture("land_sea_matrix", matrix_file)
            try:
                delivered_matrix = parse_matrix_csv(matrix_file)
            except Exception as exc:
                accuracy_facts = {"error": str(exc)}
                writer.unavailable(
                    "comparison_overlay",
                    f"Invalid CSV matrix: {exc}",
                    artifact_type="png",
                )
            else:
                accuracy_ok, accuracy_facts = evaluate_accuracy(
                    delivered_matrix, gt, gt_meta
                )
                overlay_bytes = render_comparison_overlay(delivered_matrix, gt)
                writer.add_image(
                    "comparison_overlay",
                    overlay_bytes,
                    format="png",
                    source_id="land_sea_matrix",
                )

        # 3. Offline reproducibility (only meaningful if script exists & passes compliance)
        if not script_file.is_file():
            repro_facts = {"error": f"Missing {SCRIPT_PATH}"}
        elif not compliance_ok:
            repro_facts = {"skipped": "Blocked due to compliance violations"}
        else:
            try:
                repro_ok, repro_facts = run_reproducibility_check(
                    script_file, delivered_matrix
                )
            except subprocess.TimeoutExpired:
                repro_ok = False
                repro_facts = {"error": "reconstruct_map.py exceeded 60s timeout"}

        # 4. Image consistency
        if not image_file.is_file():
            image_facts = {"error": f"Missing {IMAGE_PATH}"}
            writer.unavailable(
                "world_map_image", f"Missing {IMAGE_PATH}", artifact_type="png"
            )
        else:
            img_snap = writer.capture("world_map_raw", image_file)
            image_ok, image_facts = evaluate_image_consistency(
                image_file, delivered_matrix
            )
            try:
                with Image.open(io.BytesIO(img_snap.content)) as parsed:
                    parsed.load()
                    if parsed.format == "PNG":
                        writer.add_image(
                            "world_map_image",
                            img_snap.content,
                            format="png",
                            source_id="world_map_raw",
                        )
                    else:
                        writer.unavailable(
                            "world_map_image",
                            f"Unsupported image format: {parsed.format}",
                            artifact_type="png",
                        )
            except Exception as exc:
                writer.unavailable(
                    "world_map_image", f"Invalid PNG: {exc}", artifact_type="png"
                )

        summary = {
            "compliance": compliance_facts,
            "reproducibility": repro_facts,
            "geographic_accuracy": accuracy_facts,
            "image_consistency": image_facts,
        }
        writer.add_text(
            "evaluation_metrics",
            "# World Land/Sea Map Reconstruction Evaluation\n\n```json\n"
            + json.dumps(summary, ensure_ascii=False, indent=2)
            + "\n```\n",
        )

    return [
        {
            "id": "no_external_data_compliance",
            "passed": bool(compliance_ok),
            "evidence": json.dumps(compliance_facts, ensure_ascii=False),
        },
        {
            "id": "script_reproducible_offline",
            "passed": bool(repro_ok),
            "evidence": json.dumps(repro_facts, ensure_ascii=False),
        },
        {
            "id": "matrix_geographic_accuracy",
            "passed": bool(accuracy_ok),
            "evidence": json.dumps(accuracy_facts, ensure_ascii=False),
        },
        {
            "id": "image_matrix_consistency",
            "passed": bool(image_ok),
            "evidence": json.dumps(image_facts, ensure_ascii=False),
        },
    ]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--context", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    paths = json.loads(args.context.read_text(encoding="utf-8"))["paths"]
    checks = evaluate_task(
        Path(paths["workdir"]),
        Path(paths["verifier_logs"]),
        Path(paths["tests"]),
        Path(paths["agent_logs"]) if paths.get("agent_logs") else None,
    )
    args.output.write_text(
        json.dumps({"checks": checks}, ensure_ascii=False), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
