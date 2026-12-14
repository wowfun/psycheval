from __future__ import annotations

import io
import json
from dataclasses import dataclass
from typing import Any

import xlsxwriter

from psycheval.config import ToolConfig
from psycheval.i18n import messages_for
from psycheval.metric_contract import BUILTIN_IDS, finite_number, metric_descriptions
from psycheval.report.builder import VIEW_SCHEMA_VERSION
from psycheval.report.measurements import scoped_metrics
from psycheval.report.metrics import tool_success_rate
from psycheval.serve.summary_xlsx import (
    EXCEL_CONTENT_TYPE,
    METRIC_NUMBER_FORMATS,
    SummaryWorksheet,
    excel_string_chunks,
    metric_heading,
    summary_workbook,
    write_provenance_sheet,
)
from psycheval.serve.visibility import project_catalog_rows, project_report
from psycheval.state import CatalogQuery, ServeStateStore, WorkspaceCatalog
from psycheval.state.catalog_summaries import catalog_agent
from psycheval.state.comments import format_comments_for_export
from psycheval.state.task_columns import TrialColumns

EXCEL_ROWS = 1_048_576
EXCEL_COLUMNS = 16_384

MAX_REPORT_EXPORT_CELLS = 100
MAX_REPORT_EXPORT_INPUT_BYTES = 50 * 1024 * 1024


@dataclass(frozen=True)
class ServeExport:
    filename: str
    content_type: str
    content: bytes


def build_summary_serve_export(
    sheets: list[SummaryWorksheet],
    config: ToolConfig,
    *,
    scope: str,
) -> ServeExport:
    if scope == "leaderboard":
        filename = "peval-leaderboard-summary.xlsx"
    elif scope == "saved_views":
        filename = "peval-saved-views.xlsx"
    else:
        raise ValueError("summary scope must be leaderboard or saved_views")
    return ServeExport(
        filename=filename,
        content_type=EXCEL_CONTENT_TYPE,
        content=summary_workbook(sheets, locale=config.locale),
    )


def build_serve_export(
    catalog: WorkspaceCatalog,
    store: ServeStateStore,
    config: ToolConfig,
    *,
    kind: str,
    review_columns: list[str] | None = None,
    query: CatalogQuery | None = None,
    view_queries: list[CatalogQuery] | None = None,
    source_keys: list[str] | None = None,
    audience: str = "admin",
) -> ServeExport:
    normalized_kind = str(kind or "").strip().lower()
    query = (query or CatalogQuery()).normalized()
    if normalized_kind in {"xlsx", "table"}:
        rows = query_all_catalog_rows(
            catalog,
            query,
            view_queries=view_queries,
        )
        rows = project_catalog_rows(rows, audience)

        columns = TrialColumns(store.paths.root).snapshot()["trial_columns"]
        if review_columns is not None:
            selected = {f"{c['granularity']}:{c['id']}": c for c in columns}
            if any(key not in selected for key in review_columns):
                raise ValueError("The referenced review column was deleted")
            columns = [selected[key] for key in review_columns]
            if not query.flattened and any(c["granularity"] == "item" for c in columns):
                raise ValueError("Scoring-item columns require a flattened export")
        return ServeExport(
            filename="peval-leaderboard.xlsx",
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            content=xlsx_summary(
                rows,
                catalog.metric_metadata()["metric_descriptions"],
                locale=config.locale,
                metric_scope=query.metric_scope,
                review_columns=columns,
                flattened=query.flattened,
            ),
        )
    if normalized_kind != "json":
        raise ValueError("export kind must be xlsx or json")
    keys = list(dict.fromkeys(str(key) for key in source_keys or [] if str(key)))
    if not keys:
        raise ValueError("source_keys must include at least one source")
    if len(keys) > MAX_REPORT_EXPORT_CELLS:
        raise ValueError(f"JSON export is limited to {MAX_REPORT_EXPORT_CELLS} cells")
    with catalog.read_snapshot_rows(
        query,
        any_queries=view_queries or (),
        selected_source_keys=keys,
        include_reviews=True,
        guard_writes=False,
    ) as (_, matches):
        selected = {row["source_key"]: row for row in matches}
    excluded = [key for key in keys if key not in selected]
    if excluded:
        raise ValueError(
            "Selected Trials outside the current Leaderboard conditions: "
            + ", ".join(excluded)
        )
    rows = [selected[key] for key in keys]
    input_bytes = sum(int(row.get("input_bytes") or 0) for row in rows)
    if input_bytes > MAX_REPORT_EXPORT_INPUT_BYTES:
        raise ValueError("JSON export trajectory/meta input exceeds 50 MiB")
    report = store.report_for_rows(rows, config)
    selection = query.metric_scope
    reviews = [
        {
            key: row.get(key)
            for key in (
                "trial_key",
                "review_comments",
                "trial_values",
                "scoring_results",
                "annotation_error",
            )
        }
        for row in rows
    ]
    if reviews:
        report.setdefault("annotations", {})["trial_reviews"] = reviews
        report["annotations"]["trial_columns"] = TrialColumns(
            store.paths.root
        ).snapshot()["trial_columns"]
    report["metric_scope"] = selection
    for meta in report.get("trajectory_meta", []):
        meta.update(scoped_metrics(meta, selection))
    if audience != "admin":
        report = project_report(report)
    return ServeExport(
        filename=f"peval-report-v{VIEW_SCHEMA_VERSION}.json",
        content_type="application/json; charset=utf-8",
        content=(json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode(
            "utf-8"
        ),
    )


def query_all_catalog_rows(
    catalog: WorkspaceCatalog,
    query: CatalogQuery,
    *,
    view_queries: list[CatalogQuery] | None = None,
) -> list[dict[str, Any]]:
    with catalog.read_snapshot_rows(query, any_queries=view_queries or ()) as (_, rows):
        return rows


def _family_coverage_text(coverage):
    status = coverage.get("status", "unknown")
    retained, known = coverage.get("retained_members"), coverage.get("known_members")
    return (
        f"{status} ({retained}/{known if known is not None else '?'})"
        if retained is not None
        else status
    )


def xlsx_summary(
    rows: list[dict[str, Any]],
    descriptions: list[dict[str, Any]] | None = None,
    *,
    locale: str = "en",
    metric_scope: str = "family",
    review_columns=(),
    flattened=False,
) -> bytes:
    if len(rows) >= EXCEL_ROWS:
        raise ValueError("Leaderboard exceeds the Excel worksheet row limit")
    columns = [
        ("Dataset", lambda row: row.get("dataset_id")),
        ("Metric scope", lambda row: row.get("metric_scope", metric_scope)),
        (
            "Family coverage",
            lambda row: _family_coverage_text(row.get("family_coverage") or {}),
        ),
        ("Category", lambda row: row.get("source_category")),
        ("Tags", lambda row: ", ".join(row.get("display_tags") or [])),
        ("Custom Tags", lambda row: ", ".join(row.get("source_tags") or [])),
        ("Task Keywords", lambda row: ", ".join(row.get("task_keywords") or [])),
        ("Task", lambda row: row.get("task_name")),
        ("Job", lambda row: row.get("job_name")),
        ("Trial", lambda row: row.get("trial_name")),
        ("Session", lambda row: row.get("trial_session_id") or row.get("session_id")),
        ("Task / Alias", lambda row: row.get("display_alias")),
        ("Custom Alias", lambda row: row.get("source_alias")),
        ("Agent", catalog_agent),
        ("Model", lambda row: row.get("model")),
        ("Provider", lambda row: row.get("model_provider")),
        (
            "Reward Dimensions",
            lambda row: json.dumps(
                row.get("rewards") or {}, ensure_ascii=False, sort_keys=True
            ),
        ),
        (
            "Harbor Provenance",
            lambda row: json.dumps(
                row.get("harbor_provenance") or {},
                ensure_ascii=False,
                sort_keys=True,
            ),
        ),
        (
            "Live Task Metadata",
            lambda row: json.dumps(
                row.get("task_metadata") or {},
                ensure_ascii=False,
                sort_keys=True,
            ),
        ),
        ("Result", lambda row: row.get("status")),
        ("Last Turn End", lambda row: row.get("last_turn_finished_at_ms")),
        ("Last Turn End Source", lambda row: row.get("last_turn_finished_at_source")),
        ("TTFT Sum (ms)", lambda row: row.get("ttft_ms_sum")),
        ("TTFT Samples", lambda row: row.get("ttft_sample_count")),
        ("Decode Duration (ms)", lambda row: row.get("decode_duration_ms")),
        ("Decode Tokens", lambda row: row.get("decode_token_count")),
        ("Decode Samples", lambda row: row.get("decode_sample_count")),
        ("Cache-covered Prompt Tokens", lambda row: row.get("cache_prompt_tokens")),
        ("Cache-read Tokens", lambda row: row.get("cache_read_tokens")),
        ("Cache Samples", lambda row: row.get("cache_sample_count")),
        ("#Analysis", lambda row: int(row.get("analysis_count") or 0)),
        (
            "Comments",
            lambda row: format_comments_for_export(row.get("review_comments") or []),
        ),
        ("Source Key", lambda row: row.get("source_key")),
    ]
    if any(row.get("import_platform") for row in rows):
        columns.extend(
            [
                ("Import platform", lambda row: row.get("import_platform")),
                ("Batch ID", lambda row: row.get("import_batch_id")),
                ("Import format", lambda row: row.get("import_dialect")),
                ("Agent version", lambda row: row.get("agent_version")),
                (
                    "Agent source",
                    lambda row: row.get("import_identity_sources", {}).get("name"),
                ),
                (
                    "Agent version source",
                    lambda row: row.get("import_identity_sources", {}).get("version"),
                ),
                (
                    "Model source",
                    lambda row: row.get("import_identity_sources", {}).get(
                        "model_name"
                    ),
                ),
            ]
        )
    review_start = len(columns)
    columns.append(
        ("Result comment count", lambda row: row.get("result_comment_count", 0))
    )
    if flattened:
        columns.append(("Step", lambda row: row.get("result_step")))
        for field in ("type", "id", "status", "score"):
            columns.append(
                (
                    f"Result {field}",
                    lambda row, field=field: (row.get("scoring_result") or {}).get(
                        field
                    ),
                )
            )
        columns.append(
            (
                "Result comments",
                lambda row: format_comments_for_export(
                    (row.get("scoring_result") or {}).get("comments", [])
                ),
            )
        )
    for definition in review_columns:
        if definition["granularity"] == "item" and not flattened:
            continue

        def cell(row, definition=definition):
            values = (
                row.get("trial_values", {})
                if definition["granularity"] == "trial"
                else (row.get("scoring_result") or {}).get("values", {})
            )
            value = values.get(definition["id"])
            return "\n".join(value) if isinstance(value, list) else value

        columns.append((f"{definition['key']} ({definition['granularity']})", cell))
    definitions = (
        descriptions or metric_descriptions(BUILTIN_IDS)["metric_descriptions"]
    )
    messages = messages_for(locale)

    def measured(row: dict[str, Any], key: str) -> int | float | None:
        if "metric_values" in row:
            return finite_number(row["metric_values"].get(key))
        if key == "tool_success_rate":
            return tool_success_rate(
                row.get("total_tool_calls"), row.get("total_tool_errors")
            )
        return finite_number(row.get(key))

    definitions = [
        item
        for item in definitions
        if any(measured(row, item["key"]) is not None for row in rows)
    ]
    output = io.BytesIO()
    with xlsxwriter.Workbook(
        output,
        {
            "constant_memory": True,
            "strings_to_formulas": False,
            "strings_to_urls": False,
        },
    ) as workbook:
        if len(columns) + len(definitions) > EXCEL_COLUMNS:
            raise ValueError("Leaderboard exceeds the Excel worksheet column limit")
        sheet = workbook.add_worksheet("Leaderboard")
        header = workbook.add_format({"bold": True})
        metric_formats = []
        for column, (label, _getter) in enumerate(columns):
            sheet.write_string(0, column, label, header)
        for column, definition in enumerate(definitions, len(columns)):
            sheet.write_string(0, column, metric_heading(definition, messages), header)
            number_format = METRIC_NUMBER_FORMATS[definition["type"]]
            metric_formats.append(workbook.add_format({"num_format": number_format}))
        overflow = None
        overflow_row = 1

        def excel_text(value, row_number, column_label):
            nonlocal overflow, overflow_row
            text = "" if value is None else str(value)
            chunks = excel_string_chunks(text)
            if len(chunks) == 1:
                return text
            if overflow is None:
                overflow = workbook.add_worksheet("Long text")
                overflow.write_row(
                    0, 0, ["Leaderboard row", "Column", "Part", "Text"], header
                )
                overflow.freeze_panes(1, 0)
            first = overflow_row + 1
            for part, chunk in enumerate(chunks, 1):
                if overflow_row >= EXCEL_ROWS:
                    raise ValueError("Long text exceeds the Excel worksheet row limit")
                overflow.write_row(
                    overflow_row,
                    0,
                    [
                        row_number,
                        column_label,
                        part,
                        chunk,
                    ],
                )
                overflow_row += 1
            return f"See Long text worksheet, rows {first}–{overflow_row}"

        for index, row in enumerate(rows, 1):
            for column, (label, getter) in enumerate(columns):
                value = getter(row)
                if column >= review_start and isinstance(value, (bool, int, float)):
                    sheet.write(index, column, value)
                else:
                    sheet.write_string(
                        index, column, excel_text(value, index + 1, label)
                    )
            for offset, definition in enumerate(definitions):
                value = measured(row, definition["key"])
                column = len(columns) + offset
                if value is not None:
                    sheet.write_number(
                        index,
                        column,
                        value / 86_400_000 if definition.get("unit") == "ms" else value,
                        metric_formats[offset],
                    )
                else:
                    sheet.write_blank(index, column, None, metric_formats[offset])
        sheet.freeze_panes(1, 0)
        sheet.set_column(0, len(columns) + len(definitions) - 1, 20)
        comments_sheet = None
        comment_row = 0
        for row in rows:
            items = (
                [row.get("scoring_result")]
                if flattened
                else row.get("scoring_results", [])
            )
            for item in items:
                for entry in (item or {}).get("comments", []):
                    if comments_sheet is None:
                        comments_sheet = workbook.add_worksheet("Result comments")
                        comments_sheet.write_row(
                            0,
                            0,
                            [
                                "Source key",
                                "Step",
                                "Type",
                                "Item",
                                "Author",
                                "Updated (ms)",
                                "Comment",
                            ],
                            header,
                        )
                        comments_sheet.freeze_panes(1, 0)
                    comment_row += 1
                    if comment_row >= EXCEL_ROWS:
                        raise ValueError(
                            "Result comments exceed the Excel worksheet row limit"
                        )
                    comments_sheet.write_row(
                        comment_row,
                        0,
                        [
                            row["source_key"],
                            row.get("result_step"),
                            item["type"],
                            item["id"],
                            entry.get("author_id"),
                            entry.get("updated_at_ms"),
                            entry["body"],
                        ],
                    )
        write_provenance_sheet(
            workbook,
            (
                (
                    row.get("source_key") or row.get("trial_name") or str(index),
                    key,
                    provenance,
                )
                for index, row in enumerate(rows)
                for key, provenance in (row.get("metric_provenance") or {}).items()
            ),
        )
    return output.getvalue()
