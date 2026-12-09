"""Seed the browser fixture using the asset contract of the running installation."""

import json
import shutil
import sys
from pathlib import Path

from psycheval.serve.assets import ECHARTS_VERSION, echarts_cache_path
from psycheval.state import open_workspace_state


def seed_echarts(store) -> None:
    package = Path(__file__).resolve().parents[2] / "node_modules/echarts"
    metadata = json.loads((package / "package.json").read_text(encoding="utf-8"))
    if metadata["version"] != ECHARTS_VERSION:
        raise ValueError("The ECharts fixture version must match the workspace asset")
    target = echarts_cache_path(store)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(package / "dist/echarts.min.js", target)


if __name__ == "__main__":
    seed_echarts(open_workspace_state(sys.argv[1]))
