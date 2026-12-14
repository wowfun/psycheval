from __future__ import annotations

import io
import json
import re
from dataclasses import dataclass, field, replace
from typing import Any, Mapping, Sequence

import xlsxwriter

from psycheval.i18n import messages_for
from psycheval.metric_contract import SAVED_VIEW_METRIC_IDS, metric_descriptor
from psycheval.state.numeric_filters import NumericFilter

EXCEL_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
SUMMARY_STATISTICS = ("mean", "min", "q1", "p50", "q3", "p95", "max")
MAX_PROVENANCE_DETAIL_ROWS = 100_000
METRIC_NUMBER_FORMATS = {
    "number": "#,##0.00",
    "duration": "[h]:mm:ss.000",
    "percent": "0.00%",
    "currency": "$#,##0.00",
}
_ILLEGAL_SHEET_CHARACTERS = re.compile(r"[\[\]:*?/\\]")


@dataclass(frozen=True)
class SummaryWorksheet:
    name: str
    group_by: Sequence[str]
    matched_count: int
    groups: Sequence[Mapping[str, Any]]
    statistic: str = "mean"
    metadata: Sequence[tuple[str, str | int]] = ()
    metric_descriptions: Sequence[Mapping[str, Any]] = field(
        default_factory=lambda: [
            metric_descriptor(key) for key in SAVED_VIEW_METRIC_IDS
        ]
    )


def filter_worksheet(sheet, filters):
    if not filters:
        return sheet
    keys = {item["metric"] for item in filters.values()}
    definition = next(
        (d for d in sheet.metric_descriptions if keys == {d["key"]}), None
    )
    if definition is None:
        raise ValueError(
            "Summary filters must reference one selected metric per worksheet"
        )
    metric = definition["key"]
    predicates = [
        (stat, NumericFilter.parse(item["condition"])) for stat, item in filters.items()
    ]
    groups = []
    for group in sheet.groups:
        row = next((m for m in group["metrics"] if m["key"] == metric), {})
        if all(
            condition.matches(
                (
                    row if stat in ("count", "mean") else row.get("distribution") or {}
                ).get(stat)
            )
            for stat, condition in predicates
        ):
            groups.append(
                {
                    **group,
                    "metrics": [
                        {**item, "aggregate_match": True}
                        if item["key"] == metric
                        else item
                        for item in group["metrics"]
                    ],
                }
            )
    return replace(sheet, groups=groups)


def summary_workbook(
    sheets: Sequence[SummaryWorksheet], *, locale: str = "en"
) -> bytes:
    if not sheets:
        raise ValueError("summary workbook must include at least one worksheet")
    output = io.BytesIO()
    workbook = xlsxwriter.Workbook(
        output,
        {
            "in_memory": True,
            "strings_to_formulas": False,
            "strings_to_urls": False,
        },
    )
    formats = _workbook_formats(workbook)
    used_names: set[str] = set()
    messages = messages_for(locale)
    try:
        main_names = [unique_sheet_name(sheet.name, used_names) for sheet in sheets]
        for index, (sheet, sheet_name) in enumerate(zip(sheets, main_names), start=1):
            if sheet.statistic not in SUMMARY_STATISTICS:
                raise ValueError(f"unsupported summary statistic: {sheet.statistic}")
            _write_group_table(
                workbook.add_worksheet(sheet_name), sheet, formats, messages
            )
            detail_name = unique_sheet_name(f"{sheet.name} - Details", used_names)
            worksheet = workbook.add_worksheet(detail_name)
            _write_summary_sheet(
                workbook,
                worksheet,
                sheet,
                index=index,
                formats=formats,
                messages=messages,
            )
        write_provenance_sheet(
            workbook,
            (
                (
                    f"{sheet.name} / {group.get('label', '-')}",
                    metric["key"],
                    metric.get("provenance") or {},
                )
                for sheet in sheets
                for group in sheet.groups
                for metric in group.get("metrics", [])
                if metric["key"] in {item["key"] for item in sheet.metric_descriptions}
            ),
            name=unique_sheet_name("Metric Provenance", used_names),
        )
    finally:
        workbook.close()
    return output.getvalue()


def write_provenance_sheet(workbook, entries, *, name="Metric Provenance"):
    """One server writer for Trial and summary provenance, including missing values."""
    worksheet = workbook.add_worksheet(name)
    headings = (
        "Source / Group",
        "Metric",
        "Contract",
        "Basis",
        "Source",
        "Method",
        "Provenance JSON",
    )
    header = workbook.add_format({"bold": True})

    def write(index, column, value, cell_format=None):
        if worksheet.write_string(index, column, value, cell_format) != 0:
            raise ValueError("provenance cell exceeds Excel limits")

    for column, title in enumerate(headings):
        write(0, column, title, header)
    index = 1
    omitted = 0
    for scope, key, provenance in entries:
        details = (
            provenance.get("variants") if "variants" in provenance else [provenance]
        )
        if provenance.get("other"):
            details = [
                *details,
                {"source": "other", **provenance["other"], "details_truncated": True},
            ]
        for detail in details:
            if index > MAX_PROVENANCE_DETAIL_ROWS:
                omitted += 1
                continue
            exported = (
                {
                    **detail,
                    "summary": {
                        key: value
                        for key, value in provenance.items()
                        if key not in {"variants", "other"}
                    },
                }
                if "variants" in provenance
                else detail
            )
            row = (
                scope,
                key,
                detail.get("contract_version"),
                detail.get("basis_id"),
                detail.get("source"),
                detail.get("method"),
                json.dumps(exported, ensure_ascii=False, sort_keys=True),
            )
            for column, value in enumerate(row):
                write(index, column, "" if value is None else str(value))
            index += 1
    if omitted:
        write(index, 0, "Provenance details truncated")
        write(
            index,
            6,
            json.dumps(
                {
                    "details_truncated": True,
                    "retained_detail_rows": index - 1,
                    "omitted_detail_rows": omitted,
                },
                sort_keys=True,
            ),
        )
    worksheet.freeze_panes(1, 0)
    worksheet.set_column(0, 5, 24)
    worksheet.set_column(6, 6, 80)


def unique_sheet_name(value: str, used_names: set[str]) -> str:
    base = _ILLEGAL_SHEET_CHARACTERS.sub("_", str(value or "")).strip().strip("'")
    base = base[:31].strip() or "View"
    candidate = base
    suffix_number = 2
    while candidate.casefold() in used_names:
        suffix = f" ({suffix_number})"
        candidate = f"{base[: 31 - len(suffix)].rstrip()}{suffix}"
        suffix_number += 1
    used_names.add(candidate.casefold())
    return candidate


def _write_summary_sheet(
    workbook: xlsxwriter.Workbook,
    worksheet: Any,
    sheet: SummaryWorksheet,
    *,
    index: int,
    formats: Mapping[str, Any],
    messages: Mapping[str, str],
) -> None:
    worksheet.hide_gridlines(2)
    worksheet.set_tab_color("#C56A3A")
    worksheet.set_column(0, 0, 22)
    worksheet.set_column(1, 1, 24)
    worksheet.set_column(2, 2, 11)
    worksheet.set_column(3, 9, 14)
    worksheet.set_column(10, 10, 3)
    worksheet.set_column(11, 26, 12)

    worksheet.merge_range(0, 0, 0, 9, "", formats["title"])
    worksheet.write_string(0, 0, sheet.name, formats["title"])
    metadata_row = 2
    metadata = [*sheet.metadata, ("Selected groups", len(sheet.groups))]
    for label, value in metadata:
        chunks = excel_string_chunks(str(value))
        for chunk_index, chunk in enumerate(chunks):
            row_label = str(label) if chunk_index == 0 else f"{label} (cont.)"
            worksheet.write_string(metadata_row, 0, row_label, formats["meta_label"])
            worksheet.merge_range(
                metadata_row,
                1,
                metadata_row,
                9,
                "",
                formats["meta_value"],
            )
            worksheet.write_string(metadata_row, 1, chunk, formats["meta_value"])
            if "\n" in chunk:
                worksheet.set_row(
                    metadata_row,
                    min(72, 18 + chunk.count("\n") * 12),
                )
            metadata_row += 1

    table_header_row = metadata_row + 1
    group_heading = (
        " · ".join(messages.get(key, key.title()) for key in sheet.group_by) or "Group"
    )
    headers = (
        "Metric",
        group_heading,
        "Count",
        "Mean",
        "Min",
        "Q1",
        "P50",
        "Q3",
        "P95",
        "Max",
    )
    rows, metric_ranges = _summary_rows(sheet, messages)
    for column, header in enumerate(headers):
        worksheet.write_string(
            table_header_row, column, header, formats["table_header"]
        )

    for row_offset, row_values in enumerate(rows, start=1):
        row = table_header_row + row_offset
        metric_type = str(row_values[10])
        worksheet.write_string(row, 0, str(row_values[0]), formats["text"])
        worksheet.write_string(row, 1, str(row_values[1]), formats["text"])
        worksheet.write_number(row, 2, int(row_values[2]), formats["integer"])
        for column, value in enumerate(row_values[3:10], start=3):
            _write_statistic_cell(worksheet, row, column, value, metric_type, formats)

    if rows:
        worksheet.add_table(
            table_header_row,
            0,
            table_header_row + len(rows),
            len(headers) - 1,
            {
                "name": f"SummaryTable{index}",
                "style": "Table Style Medium 2",
                "columns": [{"header": header} for header in headers],
            },
        )
    else:
        worksheet.autofilter(table_header_row, 0, table_header_row, len(headers) - 1)
        worksheet.merge_range(
            table_header_row + 2,
            0,
            table_header_row + 2,
            9,
            messages.get("saved_view_empty", "No matching sessions."),
            formats["empty"],
        )
    worksheet.freeze_panes(table_header_row + 1, 2)

    if not rows:
        return
    statistic_column = 3 + SUMMARY_STATISTICS.index(sheet.statistic)
    chart_positions = [
        (1 + (index // 2) * 16, 11 + (index % 2) * 9)
        for index in range(len(sheet.metric_descriptions))
    ]
    visible_metrics = tuple(
        metric
        for metric in _metric_tuples(sheet, messages)
        if metric[0] in metric_ranges
    )
    metric_labels = {key: label for key, _kind, label in visible_metrics}
    for (metric_key, _metric_type, _label), position in zip(
        visible_metrics,
        chart_positions,
    ):
        first_offset, last_offset = metric_ranges[metric_key]
        first_row = table_header_row + 1 + first_offset
        last_row = table_header_row + 1 + last_offset
        chart = workbook.add_chart({"type": "bar", "subtype": "clustered"})
        chart.add_series(
            {
                "name": metric_labels[metric_key],
                "categories": [worksheet.get_name(), first_row, 1, last_row, 1],
                "values": [
                    worksheet.get_name(),
                    first_row,
                    statistic_column,
                    last_row,
                    statistic_column,
                ],
                "fill": {"color": "#C56A3A"},
                "border": {"none": True},
                "data_labels": {"value": True},
            }
        )
        chart.set_title(
            {"name": f"{metric_labels[metric_key]} · {sheet.statistic.upper()}"}
        )
        chart.set_legend({"none": True})
        chart.set_chartarea({"border": {"none": True}, "fill": {"color": "#FFFDF8"}})
        chart.set_plotarea(
            {"border": {"color": "#DED8CC"}, "fill": {"color": "#FFFDF8"}}
        )
        chart.set_x_axis(
            {
                "major_gridlines": {
                    "visible": True,
                    "line": {"color": "#E8E2D7"},
                }
            }
        )
        chart.set_y_axis({"reverse": True})
        chart.set_style(10)
        chart.set_size({"width": 420, "height": 250})
        worksheet.insert_chart(
            position[0],
            position[1],
            chart,
            {"x_offset": 4, "y_offset": 4},
        )


def excel_string_chunks(value: str) -> list[str]:
    limit = 32_767
    if len(value) <= limit // 2:
        return [value]
    parts = []
    start = units = 0
    for index, char in enumerate(value):
        width = 2 if ord(char) > 0xFFFF else 1
        if units + width > limit:
            parts.append(value[start:index])
            start = index
            units = 0
        units += width
    return [*parts, value[start:]]


def _visible_metrics(sheet: SummaryWorksheet, messages: Mapping[str, str]):
    return tuple(
        metric
        for metric in _metric_tuples(sheet, messages)
        if any(
            any(
                item.get("key") == metric[0]
                and (item.get("aggregate_match") or int(item.get("count") or 0) > 0)
                for item in group.get("metrics", ())
            )
            for group in sheet.groups
        )
    )


def _write_group_table(worksheet, sheet, formats, messages):
    metrics = _visible_metrics(sheet, messages)
    dimensions = [messages.get(key, key.title()) for key in sheet.group_by] or [
        messages.get("summary_scope", "Scope")
    ]
    headers = [
        *dimensions,
        messages.get("trials", "Trials"),
        *(f"{label} · {sheet.statistic.upper()}" for _, _, label in metrics),
    ]
    for column, header in enumerate(headers):
        worksheet.write_string(0, column, header, formats["table_header"])
        worksheet.set_column(column, column, max(16, len(header) + 3))
    for index, group in enumerate(sheet.groups if sheet.matched_count else (), 1):
        for column, component in enumerate(
            group["values"] or [messages.get("summary_overall", "Overall")]
        ):
            if component is not None:
                worksheet.write_string(index, column, component, formats["text"])
        worksheet.write_number(
            index, len(dimensions), group["count"], formats["integer"]
        )
        by_key = {item["key"]: item for item in group["metrics"]}
        for column, (key, kind, _) in enumerate(metrics, len(dimensions) + 1):
            metric = by_key.get(key, {})
            stats = (
                metric
                if sheet.statistic == "mean"
                else metric.get("distribution") or {}
            )
            _write_statistic_cell(
                worksheet, index, column, stats.get(sheet.statistic), kind, formats
            )
    worksheet.freeze_panes(1, len(dimensions))
    worksheet.autofilter(
        0, 0, len(sheet.groups) if sheet.matched_count else 0, len(headers) - 1
    )


def _summary_rows(
    sheet: SummaryWorksheet,
    messages: Mapping[str, str],
) -> tuple[list[tuple[Any, ...]], dict[str, tuple[int, int]]]:
    rows: list[tuple[Any, ...]] = []
    ranges: dict[str, tuple[int, int]] = {}
    if sheet.matched_count < 1:
        return rows, ranges
    for metric_key, metric_type, label in _visible_metrics(sheet, messages):
        first = len(rows)
        for group in sheet.groups:
            metric = next(
                (
                    item
                    for item in group.get("metrics", ())
                    if item.get("key") == metric_key
                ),
                {},
            )
            distribution = metric.get("distribution") or {}
            rows.append(
                (
                    label,
                    (
                        messages.get("summary_overall", "Overall")
                        if (not sheet.group_by and group.get("key") == "overall")
                        else str(group.get("label") or group.get("key") or "-")
                    ),
                    int(metric.get("count") or 0),
                    metric.get("mean"),
                    distribution.get("min"),
                    distribution.get("q1"),
                    distribution.get("p50"),
                    distribution.get("q3"),
                    distribution.get("p95"),
                    distribution.get("max"),
                    metric.get("type") or metric_type,
                )
            )
        ranges[metric_key] = (first, len(rows) - 1)
    return rows, ranges


def _metric_tuples(
    sheet: SummaryWorksheet, messages: Mapping[str, str]
) -> list[tuple[str, str, str]]:
    return [
        (
            str(item["key"]),
            str(item["type"]),
            metric_heading(item, messages),
        )
        for item in sheet.metric_descriptions
    ]


def metric_heading(definition: Mapping[str, Any], messages: Mapping[str, str]) -> str:
    label = messages.get(definition.get("message_key"), definition["label"])
    unit = definition.get("unit")
    return label + (f" ({unit})" if unit and unit not in {"ms", "ratio", "USD"} else "")


def _write_statistic_cell(
    worksheet: Any,
    row: int,
    column: int,
    value: Any,
    metric_type: str,
    formats: Mapping[str, Any],
) -> None:
    if value is None:
        worksheet.write_blank(
            row,
            column,
            None,
            formats.get(metric_type, formats["number"]),
        )
        return
    number = float(value)
    if metric_type == "duration":
        number /= 86_400_000
    worksheet.write_number(
        row,
        column,
        number,
        formats.get(metric_type, formats["number"]),
    )


def _workbook_formats(workbook: xlsxwriter.Workbook) -> dict[str, Any]:
    return {
        "title": workbook.add_format(
            {
                "bold": True,
                "font_size": 18,
                "font_color": "#322B20",
                "bottom": 2,
                "bottom_color": "#C56A3A",
            }
        ),
        "meta_label": workbook.add_format(
            {"bold": True, "font_color": "#766D60", "valign": "top"}
        ),
        "meta_value": workbook.add_format(
            {"font_color": "#322B20", "text_wrap": True, "valign": "top"}
        ),
        "table_header": workbook.add_format(
            {"bold": True, "font_color": "#FFFFFF", "bg_color": "#70543E", "border": 0}
        ),
        "text": workbook.add_format({"font_color": "#322B20"}),
        "integer": workbook.add_format(
            {"num_format": "#,##0", "font_color": "#322B20"}
        ),
        **{
            key: workbook.add_format({"num_format": value, "font_color": "#322B20"})
            for key, value in METRIC_NUMBER_FORMATS.items()
        },
        "empty": workbook.add_format(
            {"italic": True, "font_color": "#766D60", "align": "center"}
        ),
    }
