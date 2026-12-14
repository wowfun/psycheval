from __future__ import annotations

import re
from importlib.resources import files

ASSET_PACKAGE = "psycheval.assets"
WORKSPACE_STYLESHEET_PARTS = (
    "css/00-base.css",
    "css/05-data-table.css",
    "css/06-leaderboard-summary.css",
    "css/08-trajectory.css",
    "css/10-trace.css",
    "css/12-steps.css",
    "css/14-analysis.css",
    "css/16-timeline.css",
    "css/20-serve-toolbar.css",
    "css/22-source-forms.css",
    "css/23-harbor-workbench.css",
    "css/24-source-list-export.css",
    "css/25-sidebar.css",
    "css/26-detail-sidebar.css",
    "css/28-workspace-reports.css",
    "css/30-workspace-views.css",
    "web/styles/tokens.css",
    "web/styles/base.css",
    "web/styles/controls.css",
    "web/styles/overlays.css",
    "web/styles/dialog.css",
    "web/styles/markdown.css",
    "web/styles/tool-blocks.css",
    "web/styles/composer.css",
    "web/styles/interactions.css",
    "web/styles/session.css",
    "css/32-acp-client.css",
    "css/34-jobs.css",
)


def load_asset_text(name: str) -> str:
    return files(ASSET_PACKAGE).joinpath(name).read_text(encoding="utf-8")


def load_workspace_stylesheet() -> str:
    parts = []
    for name in WORKSPACE_STYLESHEET_PARTS:
        css = load_asset_text(name)
        if name.startswith("css/") and name != "css/32-acp-client.css":
            css = f"@layer workspace {{\n{css}\n}}"
        parts.append(css)
    return "\n".join(parts)


def replace_template_tokens(template: str, values: dict[str, str]) -> str:
    return re.sub(
        r"__([A-Z][A-Z0-9_]*?)__",
        lambda match: values.get(match[1], match[0]),
        template,
    )
