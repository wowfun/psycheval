"""Tests for datasets/pbench-v1.0/world-land-sea-map-01."""

from __future__ import annotations

import asyncio
import importlib.util
import json
from pathlib import Path

import numpy as np
from PIL import Image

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
    / "world-land-sea-map-01"
)


def _load_verifier():
    spec = importlib.util.spec_from_file_location(
        "world_map_test_outputs", TASK_ROOT / "tests" / "test_outputs.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


SYNTHETIC_SCRIPT = """import csv
import numpy as np
from PIL import Image

POLYGONS = [
    # North America
    [(-165, 65), (-135, 70), (-95, 70), (-60, 52), (-75, 25), (-98, 17), (-118, 32), (-145, 60)],
    # Greenland
    [(-55, 60), (-42, 82), (-20, 80), (-25, 65)],
    # South America
    [(-78, 10), (-50, 5), (-35, -8), (-42, -23), (-58, -38), (-70, -54), (-76, -18), (-81, -4)],
    # Europe
    [(-10, 36), (3, 44), (8, 55), (28, 70), (45, 68), (42, 46), (25, 37), (10, 44)],
    # Africa
    [(-17, 15), (-6, 35), (12, 37), (33, 31), (51, 11), (40, -15), (26, -34), (18, -34), (12, -16), (8, 4), (-12, 6)],
    # Asia
    [(42, 42), (45, 70), (105, 75), (145, 68), (140, 42), (122, 32), (105, 10), (96, 18), (78, 8), (68, 24), (58, 22), (44, 13), (35, 32)],
    # Oceania / Australia
    [(114, -22), (130, -12), (143, -11), (153, -27), (148, -38), (135, -35), (115, -34)],
    # Antarctica
    [(-179.9, -68), (179.9, -68), (179.9, -89.9), (-179.9, -89.9)],
]

def point_in_poly(x, y, poly):
    inside = False
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if ((yi > y) != (yj > y)) and (x < (xj - xi) * (y - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside

mat = np.zeros((180, 360), dtype=np.uint8)
for r in range(180):
    lat = 89.5 - r
    for c in range(360):
        lon = -179.5 + c
        for poly in POLYGONS:
            if point_in_poly(lon, lat, poly):
                mat[r, c] = 1
                break

with open("land_sea_matrix.csv", "w", newline="", encoding="utf-8") as f:
    writer = csv.writer(f)
    for row in mat.tolist():
        writer.writerow(row)

rgb = np.zeros((180, 360, 3), dtype=np.uint8)
rgb[mat == 0] = (24, 72, 132)
rgb[mat == 1] = (92, 168, 96)
Image.fromarray(rgb, mode="RGB").resize((720, 360), Image.Resampling.NEAREST).save("world_map.png")
"""


def test_world_map_offline_reconstruction_passes_all_rules_and_prepares_judge(tmp_path):
    mod = _load_verifier()
    workdir = tmp_path / "workdir"
    out = workdir / "output"
    out.mkdir(parents=True)
    script = out / "reconstruct_map.py"
    script.write_text(SYNTHETIC_SCRIPT, encoding="utf-8")
    # Execute once to produce delivered files
    import subprocess
    import sys

    subprocess.run([sys.executable, str(script)], cwd=str(out), check=True)

    logs = tmp_path / "verifier_logs"
    logs.mkdir()
    checks = mod.evaluate_task(workdir, logs, TASK_ROOT / "tests")
    by_id = {c["id"]: c for c in checks}
    assert all(c["passed"] for c in checks), by_id
    assert (logs / "artifact_images/world_map_image.png").is_file()
    assert (logs / "artifact_images/comparison_overlay.png").is_file()

    # Check exact filenames expected by judge.yaml!
    manifest = json.loads((logs / "artifact_manifest.json").read_text(encoding="utf-8"))
    by_artifact = {item["id"]: item for item in manifest["artifacts"]}
    assert by_artifact["world_map_image"]["extract_status"] == "ok"
    assert by_artifact["comparison_overlay"]["extract_status"] == "ok"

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
    parts = prepared.to_dict()["messages"]["geographic_shape_and_coastlines"][-1][
        "content"
    ]
    assert isinstance(parts, list)
    assert sum(1 for part in parts if part.get("type") == "image_url") == 2


def test_world_map_rejects_forbidden_geo_imports_network_and_flipped_image(tmp_path):
    mod = _load_verifier()
    assert mod.check_script_compliance("import global_land_mask\n")[0] is False
    assert (
        mod.check_script_compliance("from shapely.geometry import Point\n")[0] is False
    )
    assert mod.check_script_compliance("import requests\n")[0] is False
    assert (
        mod.check_script_compliance(
            'url = "https://example.com/ne_110m_land.geojson"\n'
        )[0]
        is False
    )
    # Citation URLs in module docstrings do not trigger false positives
    assert (
        mod.check_script_compliance(
            '"""Equirectangular projection reference: https://en.wikipedia.org/wiki/Equirectangular_projection"""\nx = 1\n'
        )[0]
        is True
    )

    # Trajectory audit catches web_search and curl
    traj = tmp_path / "trajectory.json"
    traj.write_text(
        json.dumps(
            {
                "steps": [
                    {
                        "tool_calls": [
                            {
                                "function_name": "web_search",
                                "arguments": {"q": "world map"},
                            }
                        ]
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    assert mod.check_trajectory_compliance(traj)[0] is False

    # Flipped PNG fails image_matrix_consistency
    gt, _ = mod.load_ground_truth(TASK_ROOT / "tests/gt/world_land_sea_1deg.json")
    flipped = np.flipud(gt)
    rgb = np.zeros((180, 360, 3), dtype=np.uint8)
    rgb[flipped == 0] = (20, 60, 120)
    rgb[flipped == 1] = (100, 180, 90)
    img_path = tmp_path / "flipped.png"
    Image.fromarray(rgb, mode="RGB").resize((720, 360)).save(img_path)
    passed, facts = mod.evaluate_image_consistency(img_path, gt)
    assert passed is False, facts


def test_world_map_missing_outputs_score_zero_via_run_verifier(tmp_path):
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
