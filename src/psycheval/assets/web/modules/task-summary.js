import { beginFeedback } from "./action-feedback.js";
import { radarColors } from "./summary-chart.js";
import { DATASET_SUMMARY } from "../app/workspace-location.js";
import { esc, fmtNum, t } from "./shared.js";
import { applyDataTableFilters, bindDataTableControls, renderDataTable, tableControls } from "./data-tables.js";
import { downloadBlob } from "./download.js";
import { reloadExpiredAdminSession } from "./http.js";
import { renderSummaryGroupControl, bindSummaryGroupControl } from "./summary-groups.js";
import { renderSummaryMetricControl, bindSummaryMetricControl } from "./summary-metrics.js";
import { comparisonGroups } from "./summary-chart.js";
import { renderSummarySegments, renderSummaryHeader, renderSummaryDisclosure, renderSummaryExportMenu, summaryBarData, summaryBarScaleNote, renderSummaryBarChart } from "./summary-ui.js";
import { downloadSummaryImage } from "./summary-image.js";
import { bindToolbarMenus } from "./toolbar-menu.js";
import { renderSummaryPieChart } from "./summary-pie.js";
import { taskRowIdentity } from "./task-table.js";
import { customColumnGroupKeys, decodeCustomColumnKey, isCustomColumnKey } from "./task-custom-columns.js";

const METRICS = DATASET_SUMMARY.metrics;
const COUNT_FIELDS = METRICS.slice(1);
const MAX_TEXT_GROUP_CARDINALITY = 24;
function createTaskSummaryState() {
  return { id: "task-summary", groupBy: "dataset", chartType: "bar", open: false, groups: null, groupDraft: null, groupSearch: "", metrics: [...METRICS], metricDraft: null, metricSearch: "", exporting: false };
}
function taskSummaryDefinitions(customColumns = []) {
  const builtins = [["task_count", "tasks", "Tasks"], ["rule_count", "task_rules", "Rules"], ["rubric_count", "task_rubrics", "Rubrics"], ["scoring_item_count", "task_scoring_items", "Scoring items"]].map(([key, label, fallback]) => ({ key, label: t(label, fallback), default: true }));
  const units = {
    number: t("task_metric_sum", "Sum"),
    boolean: t("task_metric_true", "True count"),
    enum: t("task_metric_options", "Count per option"),
    list: t("task_metric_options", "Count per option"),
  };
  return [...builtins, ...customColumns.filter(col => Object.hasOwn(units, col.type)).map(col => ({ ...col, unit: units[col.type] }))];
}
function isGroupableCustomColumn(col, rows) {
  if (["enum", "boolean", "list"].includes(col.type)) return true;
  if (col.type !== "text") return false;
  const distinct = new Set();
  for (const row of uniqueTasks(rows)) {
    for (const token of customColumnGroupKeys(row.task?.custom_metadata?.[col.rawKey])) {
      if (token === null) continue;
      distinct.add(token);
      if (distinct.size > MAX_TEXT_GROUP_CARDINALITY) return false;
    }
  }
  return distinct.size > 0;
}
function taskSummaryGroupings(customColumns = [], rows = []) {
  const builtins = [["overall", "summary_overall", "Overall"], ["dataset", "harbor_dataset", "Dataset"], ["category", "category", "Category"], ["difficulty", "task_difficulty", "Difficulty"], ["tags", "tags", "Tags"]].map(([key, label, fallback]) => ({ key, label: t(label, fallback) }));
  const custom = (customColumns || [])
    .filter(col => col.granularity !== "item" && isGroupableCustomColumn(col, rows))
    .map(col => ({ key: col.key, label: col.label, type: col.type, rawKey: col.rawKey }));
  return [...builtins, ...custom];
}
function uniqueTasks(rows) {
  const seen = new Set();
  return rows.filter(row => {
    if (row.kind !== "task") return false;
    const key = taskRowIdentity(row);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}
function summarizeTasks(rows, groupBy, columns = []) {
  const groups = new Map();
  const overall = { task_count: 0 };
  const series = new Map(columns.map(col => [col.key, new Map()]));
  function measure(col, option = null) {
    const key = `${col.key}/${col.type}${option === null ? "" : "/" + encodeURIComponent(option)}`;
    const entries = series.get(col.key);
    if (!entries.has(key)) entries.set(key, { key, label: option === null ? col.label : `${col.label} · ${option}`, option });
    return key;
  }
  for (const col of columns) {
    if (col.type === "enum") for (const option of col.options || []) measure(col, option);
    if (col.type === "number" || col.type === "boolean") measure(col);
  }
  const customKey = isCustomColumnKey(groupBy) ? decodeCustomColumnKey(groupBy) : null;
  for (const row of uniqueTasks(rows)) {
    overall.task_count++;
    for (const field of COUNT_FIELDS) if (row.task?.[field] == null) {
      const key = `missing_${field}`;
      overall[key] = (overall[key] || 0) + 1;
    }
    let keys;
    if (customKey !== null) {
      keys = customColumnGroupKeys(row.task?.custom_metadata?.[customKey]);
    } else if (groupBy === "overall") {
      keys = ["overall"];
    } else if (groupBy === "dataset") {
      keys = [row.datasetId];
    } else if (groupBy === "tags") {
      keys = [...new Set((row.task?.tags || []).filter(Boolean))];
    } else {
      keys = [row.task?.[groupBy] ?? null];
    }
    if (!keys.length) keys = [null];
    const values = new Map();
    const add = (key, value) => values.set(key, (values.get(key) ?? 0) + value);
    for (const col of columns) {
      const owners = col.granularity === "item" ? row.task.scoring_items || [] : [row.task];
      for (const owner of owners) {
        const raw = owner.custom_metadata?.[col.rawKey];
        if (col.type === "number" && Number.isFinite(raw)) add(measure(col), raw);
        if (col.type === "boolean" && typeof raw === "boolean") add(measure(col), Number(raw));
        if (col.type === "enum" && typeof raw === "string" && raw.trim()) add(measure(col, raw), 1);
        if (col.type === "list" && Array.isArray(raw)) {
          for (const option of new Set(raw)) if (typeof option === "string" && option.trim()) add(measure(col, option), 1);
        }
      }
    }
    for (const key of keys) {
      if (!groups.has(key)) groups.set(key, { tasks: [], sums: new Map() });
      const { tasks, sums } = groups.get(key);
      tasks.push(row);
      for (const [metric, value] of values) sums.set(metric, (sums.get(metric) ?? 0) + value);
    }
  }
  for (const col of columns) if (!series.get(col.key).size) measure(col);
  const totalsByGroup = [...groups].map(([key, { tasks, sums }]) => {
    const totals = {}, missing = {};
    for (const field of COUNT_FIELDS) {
      missing[`missing_${field}`] = tasks.filter(row => row.task?.[field] == null).length;
      totals[field] = missing[`missing_${field}`] ? null : tasks.reduce((sum, row) => sum + row.task[field], 0);
    }
    for (const entries of series.values()) for (const entry of entries.values()) {
      totals[entry.key] = sums.get(entry.key) ?? (entry.option === null ? null : 0);
    }
    return { key, task_count: tasks.length, ...totals, ...missing };
  });
  return { groups: totalsByGroup, series, overall };
}
function taskSummary(rows, groupBy) {
  return summarizeTasks(rows, groupBy).groups;
}
function missingCountText(group, field) {
  const count = group[`missing_${field}`];
  return count ? t("task_summary_missing", "{count} Tasks have an unknown count").replace("{count}", String(count)) : "";
}
function groupDisplayLabel(groupKey, grouping) {
  if (grouping?.key === "overall") return t("summary_overall", "Overall");
  if (groupKey === null || groupKey === undefined) return t("task_group_unset", "Unset");
  if (grouping?.type === "boolean") {
    if (groupKey === "true") return t("yes", "Yes");
    if (groupKey === "false") return t("no", "No");
  }
  return String(groupKey);
}
function resolveActiveGrouping(state, customColumns = [], rows = []) {
  const groupings = taskSummaryGroupings(customColumns, rows);
  let active = groupings.find(item => item.key === state.groupBy);
  if (!active) {
    state.groupBy = "dataset";
    state.groups = null;
    state.groupDraft = null;
    active = groupings.find(item => item.key === "dataset");
  }
  return { groupings, active };
}
function summaryProjection(rows, state, active, available) {
  const filters = tableControls("task-summary").filters;
  const needed = new Set([...state.metrics, ...Object.keys(filters).map(key => key.split("/")[0])]);
  const custom = available.filter(col => col.rawKey && needed.has(col.key));
  const summary = summarizeTasks(rows, state.groupBy, custom);
  const allGroups = summary.groups.map(group => ({ ...group, count: group.task_count, label: groupDisplayLabel(group.key, active) }));
  const descriptors = new Map(available.map(col => [col.key, col]));
  const definitions = state.metrics.flatMap(key => summary.series.has(key)
    ? [...summary.series.get(key).values()] : descriptors.has(key) ? [descriptors.get(key)] : []);
  const conditions = Object.keys(filters).map(key => {
    const optionCount = key.split("/").length === 3;
    return { key, valueType: "number", value: row => row[key] ?? (optionCount ? 0 : null) };
  });
  const groups = applyDataTableFilters("task-summary", comparisonGroups(allGroups, state.groups), conditions);
  return { allGroups, groups, definitions, overall: summary.overall };
}
function summaryModel(rows, state, active, available) {
  const { allGroups, groups, definitions, overall } = summaryProjection(rows, state, active, available);
  const palette = radarColors(allGroups.length);
  const colors = new Map(allGroups.map((group, index) => [group.key, palette[index]]));
  const bars = definitions.map(definition => summaryBarData(definition, groups.map(group => ({ group, color: colors.get(group.key),
    row: { count: group.task_count }, value: group[definition.key], hint: missingCountText(group, definition.key),
  })), fmtNum));
  return { allGroups, groups, definitions, bars, overall };
}
function groupingHasListOverlap(rows, state, active) {
  if (state.groupBy === "tags") return true;
  if (!isCustomColumnKey(state.groupBy)) return false;
  if (active?.type === "list") return true;
  const rawKey = decodeCustomColumnKey(state.groupBy);
  return uniqueTasks(rows).some(row => Array.isArray(row.task?.custom_metadata?.[rawKey]));
}
function taskSummaryScope(rows, state, active, count = uniqueTasks(rows).length) {
  const scope = t("task_summary_scope", "{count} matching Tasks.").replace("{count}", fmtNum(count));
  if (state.groupBy === "tags") return `${scope} ${t("task_summary_tag_overlap", "A Task can belong to multiple tags; group counts may overlap.")}`;
  if (groupingHasListOverlap(rows, state, active)) return `${scope} ${t("task_summary_list_overlap", "A Task can belong to multiple values; group counts may overlap.")}`;
  return scope;
}
function taskSummaryExportOptions(rows, state, customColumns = []) {
  const { groups, definitions } = summaryProjection(rows, state, null, taskSummaryDefinitions(customColumns));
  const keys = definitions.map(item => item.key);
  return {
    columns: ["group", ...keys, ...keys.filter(key => COUNT_FIELDS.includes(key)).map(key => `missing_${key}`)].map(key => ({ key })),
    groupBy: state.groupBy,
    groups: Object.keys(tableControls("task-summary").filters).length ? groups.map(group => group.key) : state.groups,
  };
}
function renderTaskSummary(root, rows, state, { onChange, onExport, customColumns = [], groupingRows = rows, validate = (_patch) => {} }) {
  if (!root) return;
  const { groupings, active } = resolveActiveGrouping(state, customColumns, groupingRows);
  const available = taskSummaryDefinitions(customColumns);
  const availableKeys = new Set(available.map(col => col.key));
  if (state.metrics.some(key => !availableKeys.has(key))) state.metrics = state.metrics.filter(key => availableKeys.has(key));
  if (state.metricDraft) state.metricDraft = state.metricDraft.filter(key => availableKeys.has(key));
  const filters = tableControls("task-summary").filters;
  const types = new Map(available.map(col => [col.key, col.type]));
  for (const key of Object.keys(filters)) {
    const [base, kind] = key.split("/");
    if (!types.has(base) || types.get(base) !== kind) delete filters[key];
  }
  const { allGroups, groups, definitions, bars, overall } = summaryModel(rows, state, active, available);
  const groupLabel = active.label;
  const options = { definitions: available, defaults: METRICS, hint: key => missingCountText(overall, key) };
  const disabledReason = kind => !groups.length ? t("summary_group_select", "Select at least one comparison group.") : !definitions.length ? t("metric_select", "Select at least one available metric with data.") : ["bar", "pie"].includes(kind) && state.groupBy === "overall" ? t("summary_export_group_required", "Select a grouping to export charts.") : state.exporting ? t("summary_export_generating", "Generating image…") : "";
  const actions = renderSummarySegments(t("summary_group_by", "Group by"), groupings, state.groupBy, "data-task-summary-group")
    + renderSummarySegments(t("summary_chart_type", "Chart"), [{ key: "bar", label: t("summary_bar", "Bar chart") }, { key: "pie", label: t("summary_pie", "Pie chart") }], state.chartType, "data-task-summary-chart")
    + renderSummaryGroupControl(state, allGroups) + renderSummaryMetricControl(state, options)
    + renderSummaryExportMenu({ id: state.id, kinds: [{ key: "xlsx", label: t("export_excel", "Export Excel") }, { key: "bar", label: t("summary_export_bar", "Bar chart (.png)") }, { key: "pie", label: t("summary_export_pie", "Pie chart (.png)") }], disabledReason });
  const columns = [
    { key: "group", label: groupLabel, valueType: "identity", value: row => row.label },
    ...definitions.map(definition => {
      const hint = row => missingCountText(row, definition.key);
      return {
        ...definition, numeric: true, valueType: "number", value: row => row[definition.key], format: fmtNum,
        cellTitle: hint,
        cellAttrs: row => {
          const description = hint(row);
          return description ? `aria-description="${esc(description)}"` : "";
        },
      };
    }),
  ];
  const empty = !allGroups.length ? t("harbor_task_empty", "No Tasks") : !groups.length && !Object.keys(tableControls("task-summary").filters).length ? t("summary_group_select", "Select at least one comparison group.") : !definitions.length ? t("metric_select", "Select at least one available metric with data.") : "";
  root.innerHTML = renderSummaryHeader({ id: state.id, title: t("task_summary", "Task Summary"), scope: taskSummaryScope(rows, state, active, overall.task_count), actions })
    + (Object.keys(filters).length ? `<button type="button" class="action-button" data-task-summary-clear>${esc(t("clear_filters", "Clear filters"))} (${Object.keys(filters).length})</button>` : "")
    + (empty ? `<p class="leaderboard-summary-empty">${esc(empty)}</p>` : renderSummaryDisclosure({ id: "task-summary-table-region", open: state.open, summary: `${definitions.length} ${t("summary_metrics", "metrics")} · ${groups.length} ${groupLabel}`, attribute: "data-task-summary-toggle", table: state.open ? renderDataTable({ tableId: "task-summary", columns, rows: groups, rowKey: row => JSON.stringify(row.key) }) : "" })
      + (state.groupBy === "overall" ? "" : `<section class="leaderboard-summary-chart-panel" aria-label="${esc(state.chartType === "pie" ? t("summary_pie", "Pie chart") : t("summary_bar", "Bar chart"))}"><div class="leaderboard-summary-chart-head"><div><h3>${esc(groupLabel)}</h3><p>${esc(state.chartType === "pie" ? t("summary_pie_note", "Each pie shows selected groups’ shares of known positive totals. Unknown values have no slice.") : summaryBarScaleNote())}</p></div></div><div class="leaderboard-summary-chart-grid">${bars.map(bar => state.chartType === "pie" ? renderSummaryPieChart(bar) : renderSummaryBarChart(bar, t("task_summary_total", "Total"))).join("")}</div></section>`));
  root.querySelector("[data-task-summary-clear]")?.addEventListener("click", () => {
    tableControls("task-summary").filters = {};
    onChange();
  });
  bindDataTableControls(root, { tableId: "task-summary", columns, rows: groups, onChange });
  const change = findTarget => { onChange(); findTarget?.()?.focus({ preventScroll: true }); };
  bindSummaryGroupControl(root, state, allGroups, onChange, groups => validate({ comparison_groups: groups }));
  bindSummaryMetricControl(root, state, onChange, { ...options, validate: metrics => validate({ metrics }) });
  function accepts(patch) {
    try { validate(patch); return true; }
    catch (error) { beginFeedback(root, { key: "datasets:summary-link" }).error(error); return false; }
  }
  bindToolbarMenus(root);
  root.querySelectorAll("[data-task-summary-group]").forEach(button => button.addEventListener("click", () => {
    if (!accepts({ group_by: button.dataset.taskSummaryGroup, comparison_groups: null })) return;
    state.groupBy = button.dataset.taskSummaryGroup; state.groups = null; state.groupDraft = null; state.groupSearch = "";
    change(() => [...root.querySelectorAll("[data-task-summary-group]")].find(node => node.dataset.taskSummaryGroup === state.groupBy));
  }));
  root.querySelectorAll("[data-task-summary-chart]").forEach(button => button.addEventListener("click", () => {
    if (!accepts({ chart_type: button.dataset.taskSummaryChart })) return;
    state.chartType = button.dataset.taskSummaryChart;
    change(() => root.querySelector(`[data-task-summary-chart="${state.chartType}"]`));
  }));
  root.querySelector("[data-task-summary-toggle]")?.addEventListener("click", () => {
    if (!accepts({ table_open: !state.open })) return;
    state.open = !state.open;
    change(() => root.querySelector("[data-task-summary-toggle]"));
  });
  const menu = root.querySelector(".leaderboard-summary-export");
  root.querySelectorAll("[data-summary-export]").forEach(button => button.addEventListener("click", () => {
    if (disabledReason(button.dataset.summaryExport)) return;
    menu.open = false; menu.querySelector("summary").focus({ preventScroll: true }); onExport(button.dataset.summaryExport);
  }));
}
async function exportTaskSummaryImage(rows, state, kind = state.chartType || "bar", customColumns = [], groupingRows = rows) {
  const { active } = resolveActiveGrouping(state, customColumns, groupingRows);
  const snapshot = structuredClone({ title: t("task_summary", "Task Summary"), subtitle: active.label,
    scope: taskSummaryScope(rows, state, active), bars: summaryModel(rows, state, active, taskSummaryDefinitions(customColumns)).bars });
  await downloadSummaryImage(kind, snapshot, `peval-task-summary-${kind}.png`);
}
async function exportTasks({ kind, mode, rows, columns, groupBy = "overall", groups = null }) {
  const response = await fetch("/api/harbor/task-exports", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, mode, group_by: groupBy, comparison_groups: groups, columns: columns.filter(column => !column.select).map(column => column.key),
      rows: rows.filter(row => row.kind === "task").map(row => ({ dataset_id: row.datasetId, task: row.taskName, item_key: mode === "items" ? row.scoringItem?.key || null : null })) }),
  });
  if (!response.ok) {
    reloadExpiredAdminSession(response);
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.detail || response.statusText);
  }
  const blob = await response.blob();
  const filename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] || `peval-task-${mode}.${kind}`;
  downloadBlob(filename, blob.type, blob);
}
export { taskSummaryExportOptions, createTaskSummaryState, taskSummary, renderTaskSummary, exportTasks, exportTaskSummaryImage, uniqueTasks };
