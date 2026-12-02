from __future__ import annotations

import json
from html import escape
from typing import Any

from psycheval.html.assets import load_asset_text, replace_template_tokens
from psycheval.html.serve_controls import (
    render_harbor_dataset_page,
    render_serve_configuration_page,
    render_serve_header,
    render_serve_home,
    render_serve_overlays,
    render_serve_report_page,
)
from psycheval.i18n import messages_for, normalize_locale


def render_serve_html(
    locale: str = "en",
    adapter_defaults: dict[str, str] | None = None,
    loading: bool = False,
    load_error: str | None = None,
    workspace_id: str | None = None,
    workspace_description: str | None = None,
    role: str = "admin",
    user_id: str | None = None,
    authentication_enabled: bool = False,
    admin_login_enabled: bool | None = None,
    annotator_login_enabled: bool = False,
    local_client: bool = False,
    serve_page: str = "home",
    csp_nonce: str = "static-render",
    effective_timezone: str = "UTC",
) -> str:
    normalized_page = normalize_serve_page(serve_page)
    normalized_locale = normalize_locale(locale)
    messages = messages_for(normalized_locale)
    admin_enabled = (
        bool(authentication_enabled)
        if admin_login_enabled is None
        else bool(admin_login_enabled)
    )
    annotator_enabled = bool(annotator_login_enabled)
    auth_enabled = bool(authentication_enabled or admin_enabled or annotator_enabled)
    resolved_user_id = (
        user_id if user_id is not None else ("admin" if role == "admin" else None)
    )
    render_options: dict[str, Any] = {
        "effective_timezone": effective_timezone,
        "adapter_defaults": adapter_defaults or {},
        "loading": bool(loading),
        "workspace_id": workspace_id or "default",
        "role": role,
        "user_id": resolved_user_id,
        "authentication_enabled": auth_enabled,
        "admin_login_enabled": admin_enabled,
        "annotator_login_enabled": annotator_enabled,
        "local_client": bool(local_client),
        "initial_page": normalized_page,
        "csp_nonce": csp_nonce,
    }
    normalized_description = str(workspace_description or "").strip()
    if normalized_description:
        render_options["workspace_description"] = normalized_description
    if load_error:
        render_options["load_error"] = load_error

    return replace_template_tokens(
        load_asset_text("workspace.html"),
        {
            "LANG": escape(normalized_locale),
            "BODY_CLASS": escape(f"serve-mode serve-page-{normalized_page}"),
            "PAGE_CONTENT": render_serve_pages(
                normalized_page,
                messages,
                role=role,
                adapter_defaults=adapter_defaults or {},
            ),
            "SERVE_OVERLAYS": render_serve_overlays(
                messages,
                role=role,
                authentication_enabled=auth_enabled,
                admin_login_enabled=admin_enabled,
                annotator_login_enabled=annotator_enabled,
            ),
            "TITLE": escape(messages["serve_title"]),
            "CSP_NONCE": escape(csp_nonce, quote=True),
            "I18N": safe_json_for_script(json.dumps(messages, ensure_ascii=False)),
            "RENDER_OPTIONS": safe_json_for_script(
                json.dumps(render_options, ensure_ascii=False)
            ),
            "SERVE_HEADER": render_serve_header(
                messages,
                normalized_locale,
                page=normalized_page,
                role=role,
                user_id=resolved_user_id,
                authentication_enabled=auth_enabled,
            ),
        },
    )


def render_serve_pages(
    initial_page: str,
    messages: dict[str, str],
    *,
    role: str,
    adapter_defaults: dict[str, str],
) -> str:
    pages = [
        ("home", render_serve_home()),
        ("datasets", render_harbor_dataset_page(messages, role=role)),
        ("jobs", '<div class="jobs-page" data-jobs-page></div>'),
        ("reports", render_serve_report_page(messages, role=role)),
    ]
    if role == "admin":
        pages.append(
            ("config", render_serve_configuration_page(messages, adapter_defaults))
        )
    return "".join(
        f'<section class="workspace-page-slot" data-workspace-page="{page}" '
        f'tabindex="-1"{"" if page == initial_page else " hidden"}>'
        f"{content}</section>"
        for page, content in pages
    )


def normalize_serve_page(value: object) -> str:
    page = str(value or "home").strip().lower()
    if page not in {"home", "datasets", "jobs", "reports", "config"}:
        raise ValueError(f"unsupported serve page: {page}")
    return page


def safe_json_for_script(value: str) -> str:
    return value.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")
