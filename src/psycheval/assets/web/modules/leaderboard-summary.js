import { bindToolbarMenus } from "./toolbar-menu.js";
import { createDeferredRenderRegion } from "./deferred-render.js";
import { renderSummarySegments, renderSummaryHeader, renderSummaryDisclosure, renderSummaryExportMenu, summaryBarData, renderSummaryBarChart } from "./summary-ui.js";
import { metricDefinitions, selectedMetricDefinitions, formatMetric, metricProvenanceHint, metricSelectionHint, metricSearchText } from "./metric-presentation.js";
import { METRIC_SELECTION_LIMIT } from "../app/metric-contract.js";
import { renderSummaryMetricControl, bindSummaryMetricControl } from "./summary-metrics.js";
import { renderSummaryGroupControl, bindSummaryGroupControl } from "./summary-groups.js";
import { $, esc, fmtMs, fmtNum, fmtPct, hasMetricValue, listValue, state, t } from "./runtime.js";
import { matchesNumeric } from "../app/numeric-condition.js";
import { bindDataTableControls, renderFilterControl, tableControls, renderTableShell, tableCellContent, tableValueAttributes } from "./data-tables.js";
import { exportLeaderboardSummary, loadLeaderboardSummary } from "./serve-catalog.js";
import { workspaceLocationChanged } from "../app/workspace-runtime.js";
import { radarContext, renderLeaderboardRadar, bindLeaderboardRadar, disposeLeaderboardRadar } from "./summary-radar.js";
import { comparisonGroups } from "./summary-chart.js";
import { downloadSummaryImage } from "./summary-image.js";
import { beginFeedback } from "./action-feedback.js";
import { preflightHomeChange } from "./home-location.js";
import { bindGroupingControl, componentLabel, fieldLabel, groupingLabel, groupLabel, renderGroupingControl } from "./summary-dimensions.js";
import { validGroupBy } from "../app/workspace-view-contract.js";

let imageExportBusy = false;

const summaryControls = {
  id: "leaderboard-summary",
  get groupBy() { return state.leaderboardSummaryGroupBy; }, set groupBy(value) { state.leaderboardSummaryGroupBy = value; },
  get groups() { return state.leaderboardSummaryComparisonGroups; }, set groups(value) { state.leaderboardSummaryComparisonGroups = value; },
  get groupDraft() { return state.leaderboardGroupDraft; }, set groupDraft(value) { state.leaderboardGroupDraft = value; },
  get groupSearch() { return state.leaderboardSummaryGroupSearch; }, set groupSearch(value) { state.leaderboardSummaryGroupSearch = value; },
  get metrics() { return state.leaderboardSummaryMetrics; }, set metrics(value) { state.leaderboardSummaryMetrics = value; },
  get metricDraft() { return state.leaderboardMetricDraft; }, set metricDraft(value) { state.leaderboardMetricDraft = value; },
  get metricSearch() { return state.leaderboardMetricSearch; }, set metricSearch(value) { state.leaderboardMetricSearch = value; },
};
function metricControlOptions() {
  const definitions = metricDefinitions(state);
  return { definitions, defaults: definitions.filter(item => item.default).map(item => item.key), limit: METRIC_SELECTION_LIMIT, searchText: metricSearchText,
    hint: key => metricSelectionHint(state.leaderboardSummary?.summary?.groups || [], key),
    note: t("metric_timing_note", "Recorded durations may be incomplete or overlap. Other duration covers non-model Agent records; it is not idle time."),
    diagnostics: [...(state.catalogPage?.metric_diagnostics || state.leaderboardSummary?.metric_diagnostics || []), ...(state.catalogRows || []).flatMap(row => (row.metric_diagnostics || []).map(message => `${row.source_key}: ${message}`))],
    validate: keys => { try { preflightHomeChange({ summary: { metrics: keys } }); } catch { throw new Error(t("metric_link_limit", "The link is too large. Reduce selected metrics or view conditions.")); } },
  };
}
function validateSummaryGroups(keys) {
  try { preflightHomeChange({ summary: { comparison_groups: keys } }); }
  catch { throw new Error(t("summary_group_link_limit", "The link is too large. Select fewer groups or use Select all.")); }
}


const SUMMARY_OVERLAY_SELECTOR = "details[open]:not(.summary-predicate-controls), [popover]:popover-open";
let renderedSummary = null;
const deferredSummary = createDeferredRenderRegion({
  root: () => $("leaderboard-summary"),
  selector: SUMMARY_OVERLAY_SELECTOR,
  onFlush: () => renderLeaderboardSummary({ allowDefer: true, ifChanged: true }),
});

function clearSummaryRenderCache() {
  renderedSummary = null;
  deferredSummary.clear();
}

function renderLeaderboardSummary({ allowDefer = false, ifChanged = false } = {}) {
  const target = $("leaderboard-summary");
  if (!target) {
    clearSummaryRenderCache();
    disposeLeaderboardRadar();
    return;
  }
  if (allowDefer && deferredSummary.defer()) {
    return;
  }
  deferredSummary.clear();
  const summary = state.leaderboardSummary?.summary || null;
  const allGroups = leaderboardSummaryGroups();
  const filters = tableControls("leaderboard-summary").filters;
  const filtering = Object.keys(filters).length > 0;
  const matchedCount = Number(summary?.matched_count ?? state.catalogPage?.total ?? 0);
  const initialChecking = Boolean(
    state.leaderboardSummary?.checking
    && !Number(state.leaderboardSummary?.generation || 0),
  );
  const heading = renderSummaryHeader({ id: "leaderboard-summary", title: t("leaderboard_summary", "Leaderboard Summary"),
    scope: initialChecking ? "" : leaderboardSummaryScopeText(matchedCount), actions: renderLeaderboardSummaryActions(allGroups) }) + summaryFilterNotice(filters, selectedMetricDefinitions(state));
  let nextHtml;
  let radar = null;
  if ((state.leaderboardSummaryLoading && !state.leaderboardSummary) || initialChecking) {
    nextHtml = `
      ${heading}
      <p class="leaderboard-summary-empty" aria-live="polite">${esc(t("leaderboard_summary_loading", "Calculating the complete-query summary…"))}</p>
    `;
  } else if (state.leaderboardSummaryError) {
    const detail = String(state.leaderboardSummaryError);
    nextHtml = `
      ${heading}
      <p class="leaderboard-summary-empty" role="alert">${esc(t("leaderboard_summary_error", "The complete-query summary is unavailable."))} ${esc(detail)}</p>
    `;
  } else if (!summary || matchedCount < 1) {
    nextHtml = `
      ${heading}
      <p class="leaderboard-summary-empty">${esc(t("leaderboard_summary_empty", "No Trials match the current conditions."))}</p>
    `;
  } else {
    const groups = comparisonGroups(allGroups, state.leaderboardSummaryComparisonGroups);
    radar = leaderboardRadarContext(allGroups);
    nextHtml = `
      ${heading}
      ${filtering ? renderLeaderboardSummaryTableDisclosure(groups) : !groups.length ? `<p class="leaderboard-summary-empty">${esc(t("summary_group_select", "Select at least one comparison group."))}</p>` : visibleLeaderboardSummaryDefinitions(groups).length ? renderLeaderboardSummaryTableDisclosure(groups) : `<p class="leaderboard-summary-empty">${esc(t("metric_select", "Select at least one available metric with data."))}</p>`}
      ${!state.leaderboardSummaryGroupBy.length || !groups.length ? "" : renderLeaderboardSummaryCharts(groups, radar)}
    `;
  }
  if (ifChanged && renderedSummary?.node === target.firstElementChild && renderedSummary.signature === nextHtml) {
    updateSummaryExportControls(target);
    return;
  }
  const filtersOpen = target.querySelector(".summary-predicate-controls")?.open;
  disposeLeaderboardRadar();
  target.innerHTML = nextHtml;
  const filterControls = target.querySelector(".summary-predicate-controls");
  if (filtersOpen && filterControls) filterControls.open = true;
  bindLeaderboardSummaryControls(target, radar, allGroups);
  renderedSummary = { node: target.firstElementChild, signature: nextHtml };
}

function leaderboardSummaryGroups() {
  const definitions = new Map(leaderboardSummaryDefinitions().map(item => [item.key, item]));
  const groups = listValue(state.leaderboardSummary?.summary?.groups).map(group => ({
    ...group,
    metrics: (group.metrics || []).map(row => ({ ...definitions.get(row.key), ...row })),
    label: groupLabel(state.leaderboardSummaryGroupBy, group),
  }));
  return filteredMetricGroups(groups, tableControls("leaderboard-summary").filters, selectedMetricDefinitions(state));
}

function leaderboardSummaryScopeText(count) {
  return t(
    "leaderboard_summary_scope",
    "{count} matching Trials across all pages.",
  ).replace("{count}", fmtNum(count)) + ` · ${state.catalogQuery?.metric_scope === "root" ? t("scope_root", "Main session") : t("scope_family", "Main and sub-sessions")}`;
}

function renderLeaderboardSummaryActions(groups = leaderboardSummaryGroups()) {
  const exportControl = renderSummaryExportMenu({ id: "summary", kinds: [
    { key: "xlsx", label: t("export_excel", "Export Excel") },
    { key: "bar", label: t("summary_export_bar", "Bar chart (.png)") },
    { key: "radar", label: t("summary_export_radar", "Radar chart (.png)") },
  ] });
  return `${renderLeaderboardSummaryGroupControl()}${renderSummaryGroupControl(summaryControls, groups)}${renderSummaryMetricControl(summaryControls, metricControlOptions())}${renderLeaderboardSummaryStatisticControl()}${exportControl}`;
}

function renderLeaderboardSummaryGroupControl() {
  return renderGroupingControl(state.leaderboardSummaryGroupBy);
}

function leaderboardSummaryDefinitions() { return metricDefinitions(state); }

function visibleLeaderboardSummaryDefinitions(groups, savedView = false) {
  return (savedView ? leaderboardSummaryDefinitions().filter(item => item.saved_view) : selectedMetricDefinitions(state)).filter(definition => listValue(groups).some(group => (
    listValue(group?.metrics).some(metric => (
      metric?.key === definition.key && (metric.aggregateMatch || Number(metric?.count || 0) > 0)
    ))
  )));
}

function renderLeaderboardSummaryTableDisclosure(groups) {
  const open = Boolean(state.leaderboardSummaryTableOpen);
  const unit = leaderboardSummaryGroupUnit(state.leaderboardSummaryGroupBy);
  const summary = `${visibleLeaderboardSummaryDefinitions(groups).length} ${t("summary_metrics", "metrics")} · ${groups.length} ${unit}`;
  return renderSummaryDisclosure({ id: "leaderboard-summary-table-region", open, summary, table: open ? renderLeaderboardSummaryTable(groups) : "" });
}

function summaryFilterNotice(filters, definitions) {
  const entries = Object.values(filters);
  if (!entries.length) return "";
  const metric = definitions.find(d => entries.every(f => f.metric === d.key));
  return `<div class="summary-filter-notice"><span>${esc(metric ? [t("filtered", "Filtered"), metric.label || metric.key].join(" · ") : t("summary_filter_metric", "All summary filters must use the same selected metric."))}</span> <button type="button" class="action-button" data-clear-summary-filters>${esc(t("clear_filters", "Clear filters"))} (${entries.length})</button></div>`;
}

function filteredMetricGroups(groups, filters, definitions = null) {
  const entries = Object.entries(filters);
  if (!entries.length) return groups;
  const metrics = new Set(entries.map(([, filter]) => filter.metric));
  if (metrics.size !== 1 || definitions && !definitions.some(d => metrics.has(d.key))) return [];
  const [key] = metrics;
  return groups.flatMap(group => {
    const row = group.metrics.find(item => item.key === key);
    const matches = entries.every(([stat, filter]) => matchesNumeric(filter.condition,
      stat === "mean" || stat === "count" ? row?.[stat] : row?.distribution?.[stat]));
    return matches ? [{ ...group, metrics: group.metrics.map(item => item.key === key ? { ...item, aggregateMatch: true } : item) }] : [];
  });
}

function aggregateFilterHeader(tableId, key, label, metrics) {
  const choices = key === "count" ? metrics.map(metric => ({ ...metric, unit: "" })) : metrics;
  return renderFilterControl(tableId, { key, label, valueType: "number", metrics: choices }, []);
}

function renderLeaderboardSummaryTable(groups, options = {}) {
  const { fields = state.leaderboardSummaryGroupBy, statistic = selectedLeaderboardSummaryStatistic(),
    tableId = "leaderboard-summary", savedView = false } = options;
  const metrics = visibleLeaderboardSummaryDefinitions(groups, savedView);
  const available = savedView ? leaderboardSummaryDefinitions().filter(item => item.saved_view) : selectedMetricDefinitions(state);
  const filters = [{ key: "count", label: t("summary_count", "Count") }, ...leaderboardSummaryStatistics()].map(({key, label}) =>
    `<span class="table-head-inline">${esc(label)}${aggregateFilterHeader(tableId, key, label, available)}</span>`).join("");
  const headings = [...(fields.length ? fields.map(fieldLabel) : [t("summary_scope", "Scope")]), t("trials", "Trials"), ...metrics.map(item => item.label)];
  const head = headings.map((heading, index) => {
    const numeric = index >= Math.max(1, fields.length);
    return `<th scope="col" ${tableValueAttributes(numeric ? "number" : "identity", heading, numeric ? "num" : "")}>${tableCellContent(esc(heading))}</th>`;
  }).join("");
  const body = renderGroupRows(groups, fields, metrics, statistic);
  const table = renderTableShell({ tableId, shellClass: savedView ? "leaderboard-summary-shell workspace-view-table-shell" : "leaderboard-summary-shell", tableClass: "leaderboard-summary-table", head: `<tr>${head}</tr>`, body });
  return `<details class="summary-predicate-controls"><summary>${esc(t("summary_filter_groups", "Filter groups"))}</summary><div class="leaderboard-summary-actions">${filters}</div></details>${table}`;
}

function renderGroupRows(groups, fields, metrics, statistic) {
  return groups.map(group => {
    const dimensions = fields.length ? fields.map((field, index) => {
      const value = group.values[index];
      const label = componentLabel(field, value);
      return `<th scope="row" ${tableValueAttributes("identity", label, "summary-group-cell", value ?? label)}>${tableCellContent(esc(label))}</th>`;
    }).join("") : `<th scope="row">${esc(groupingLabel([]))}</th>`;
    const cells = metrics.map(metric => {
      const row = group.metrics.find(item => item.key === metric.key);
      const raw = statistic.value(row);
      const value = raw == null ? "—" : formatMetric(metric, raw);
      const count = row?.count ?? 0;
      const display = count < group.count ? `${value} (${fmtNum(count)}/${fmtNum(group.count)})` : value;
      const hint = [display, metricProvenanceHint(row?.provenance, metric.key)].filter(Boolean).join("\n");
      return `<td ${tableValueAttributes("number", display, "num", hint)} data-summary-stat="${statistic.key}" data-summary-metric="${esc(metric.key)}">${tableCellContent(esc(display))}</td>`;
    }).join("");
    return `<tr>${dimensions}<td class="num">${tableCellContent(fmtNum(group.count))}</td>${cells}</tr>`;
  }).join("");
}

function leaderboardSummaryStatistics() {
  return [
    { key: "mean", label: t("summary_mean", "Mean"), value: row => row?.mean },
    { key: "min", label: t("metric_min", "Min"), value: row => row?.distribution?.min },
    { key: "q1", label: t("summary_q1", "Q1"), value: row => row?.distribution?.q1 },
    { key: "p50", label: t("summary_p50", "P50"), value: row => row?.distribution?.p50 },
    { key: "q3", label: t("summary_q3", "Q3"), value: row => row?.distribution?.q3 },
    { key: "p95", label: t("summary_p95", "P95"), value: row => row?.distribution?.p95 },
    { key: "max", label: t("metric_max", "Max"), value: row => row?.distribution?.max },
  ];
}

function radarMetrics() {
  return selectedMetricDefinitions(state);
}
function leaderboardRadarContext(groups) {
  return state.leaderboardSummaryChartType === "radar"
    ? radarContext(groups, radarMetrics(), selectedLeaderboardSummaryStatistic(), leaderboardSummaryValue, state.leaderboardSummaryComparisonGroups) : null;
}

function renderLeaderboardSummaryCharts(groups, radar = leaderboardRadarContext(groups)) {
  const statistic = selectedLeaderboardSummaryStatistic();
  const groupHeading = leaderboardSummaryGroupHeading(state.leaderboardSummaryGroupBy);
  const isRadar = state.leaderboardSummaryChartType === "radar";
  return `<section class="leaderboard-summary-chart-panel" aria-labelledby="leaderboard-summary-chart-title">
    <div class="leaderboard-summary-chart-head">
      <div>
        <h3 id="leaderboard-summary-chart-title">${esc(statistic.label)} · ${esc(groupHeading)}</h3>
        <p>${esc(isRadar ? t("summary_radar_scale", "Relative to all groups in the current query · farther out is better. × = no data (offset near the origin for readability).") : t("summary_scale_note", "Each metric has its own scale. Compare bars only within a metric."))}</p>
      </div>
      <div class="summary-chart-controls">${renderLeaderboardSummaryChartTypeControl()}</div>
    </div>
    ${isRadar ? renderLeaderboardRadar(radar) : `<div class="leaderboard-summary-chart-grid">
      ${visibleLeaderboardSummaryDefinitions(groups).map(definition => renderLeaderboardSummaryChart(definition, groups, statistic)).join("")}
    </div>`}
  </section>`;
}

function renderLeaderboardSummaryChartTypeControl() {
  const items = [{ key: "bar", label: t("summary_bar", "Bar chart") }, { key: "radar", label: t("summary_radar", "Radar chart") }];
  return renderSummarySegments(t("summary_chart_type", "Chart"), items, state.leaderboardSummaryChartType, "data-summary-chart-type");
}

function summaryPresentationChanged(selector, statisticChanged = false) {
  workspaceLocationChanged("home");
  const target = $("leaderboard-summary");
  if (!target) return;
  const panel = target.querySelector(".leaderboard-summary-chart-panel");
  const allGroups = leaderboardSummaryGroups();
  const groups = comparisonGroups(allGroups, state.leaderboardSummaryComparisonGroups);
  const radar = leaderboardRadarContext(allGroups);
  disposeLeaderboardRadar();
  if (panel) panel.outerHTML = renderLeaderboardSummaryCharts(groups, radar);
  if (statisticChanged) {
    const body = target?.querySelector(".leaderboard-summary-table tbody");
    if (body) body.innerHTML = renderGroupRows(groups, state.leaderboardSummaryGroupBy, visibleLeaderboardSummaryDefinitions(groups), selectedLeaderboardSummaryStatistic());
    target?.querySelectorAll("[data-summary-statistic]").forEach(button => {
      const active = button.dataset.summaryStatistic === state.leaderboardSummaryStatistic;
      button.setAttribute("aria-pressed", String(active));
      button.classList.toggle("active", active);
    });
  }
  bindToolbarMenus(target);
  bindLeaderboardSummaryChartControls(target, radar);
  updateSummaryExportControls(target);
  renderedSummary = null;
  target.querySelector(selector)?.focus({ preventScroll: true });
}

function renderLeaderboardSummaryStatisticControl() {
  return renderSummarySegments(t("summary_statistic", "Statistic"), leaderboardSummaryStatistics(), state.leaderboardSummaryStatistic, "data-summary-statistic");
}

function selectedLeaderboardSummaryStatistic() {
  return leaderboardSummaryStatistics().find(statistic => statistic.key === state.leaderboardSummaryStatistic)
    || leaderboardSummaryStatistics()[0];
}

function leaderboardSummaryChartData(definition, groups, statistic) {
  return summaryBarData(definition, groups.map(group => {
    const row = group.metrics.find(metric => metric.key === definition.key);
    return { group, row, value: summaryNumber(statistic.value(row)), hint: metricProvenanceHint(row?.provenance, definition.key) };
  }), value => formatMetric(definition, value));
}

function renderLeaderboardSummaryChart(definition, groups, statistic) {
  return renderSummaryBarChart(leaderboardSummaryChartData(definition, groups, statistic), statistic.label);
}

function bindLeaderboardSummaryChartControls(target, radar) {
  target.querySelectorAll("[data-summary-chart-type]").forEach(button => button.addEventListener("click", () => {
    state.leaderboardSummaryChartType = button.dataset.summaryChartType;
    summaryPresentationChanged(`[data-summary-chart-type='${button.dataset.summaryChartType}']`);
  }));
  if (radar) bindLeaderboardRadar(target, radar);

}

function bindLeaderboardSummaryControls(target, radar = null, groups = leaderboardSummaryGroups()) {
  if (!target?.querySelectorAll) return;
  const refreshFilters = () => { workspaceLocationChanged("home"); renderLeaderboardSummary(); };
  bindDataTableControls(target, { tableId: "leaderboard-summary", onChange: refreshFilters });
  target.querySelector("[data-clear-summary-filters]")?.addEventListener("click", () => {
    tableControls("leaderboard-summary").filters = {};
    refreshFilters();
  });
  bindLeaderboardSummaryChartControls(target, radar);
  bindSummaryMetricControl(target, summaryControls, () => { workspaceLocationChanged("home"); renderLeaderboardSummary(); }, metricControlOptions());
  bindSummaryGroupControl(target, summaryControls, groups, () => { workspaceLocationChanged("home"); renderLeaderboardSummary(); }, validateSummaryGroups);
  target.querySelectorAll("[data-summary-statistic]").forEach(button => {
    button.addEventListener("click", () => setLeaderboardSummaryStatistic(button.dataset.summaryStatistic));
  });
  bindGroupingControl(target, state.leaderboardSummaryGroupBy, setLeaderboardSummaryGroupBy);
  target.querySelectorAll("[data-summary-table-toggle]").forEach(button => {
    button.addEventListener("click", toggleLeaderboardSummaryTable);
  });
  updateSummaryExportControls(target);
  target.querySelectorAll("[data-summary-export]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      const kind = button.dataset.summaryExport;
      if (imageExportBusy || summaryExportDisabledReason(kind)) return;
      const menu = button.closest("details");
      menu.open = false;
      menu.querySelector("summary").focus({ preventScroll: true });
      if (kind === "xlsx") exportLeaderboardSummary();
      else exportLeaderboardImage(kind);
    });
  });
}

function summaryExportDisabledReason(kind) {
  const selected = comparisonGroups(leaderboardSummaryGroups(), state.leaderboardSummaryComparisonGroups);
  if (!selected.length) return t("summary_group_select", "Select at least one comparison group.");
  if (!visibleLeaderboardSummaryDefinitions(selected).length) return t("metric_select", "Select at least one available metric with data.");
  if (kind === "radar" && radarMetrics().filter(item => ["higher", "lower"].includes(item.direction)).length < 3) return t("metric_radar_min", "Select at least three metrics with a direction.");
  if (kind === "xlsx") return Number(state.catalogPage?.total || 0) ? "" : t("leaderboard_summary_empty", "No Trials match the current conditions.");
  const summary = state.leaderboardSummary?.summary;
  if (state.leaderboardSummaryLoading || state.leaderboardSummary?.checking || state.leaderboardSummaryError || !summary?.matched_count || !summary.groups?.length) {
    return t("summary_export_not_ready", "Chart export requires a completed, nonempty summary.");
  }
  if (!state.leaderboardSummaryGroupBy.length) return t("summary_export_group_required", "Select a grouping to export charts.");
  if (kind === "bar" && !visibleLeaderboardSummaryDefinitions(summary.groups).length) return t("summary_no_data", "No data");
  return "";
}

function updateSummaryExportControls(target) {
  const hints = new Set();
  target?.querySelectorAll("[data-summary-export]").forEach(button => {
    const reason = summaryExportDisabledReason(button.dataset.summaryExport);
    button.disabled = imageExportBusy || Boolean(reason);
    button.title = reason;
    if (reason) hints.add(reason);
  });
  const help = target?.querySelector("#summary-export-help");
  if (help) { help.textContent = [...hints].join(" "); help.hidden = !hints.size; }
}

function leaderboardSummaryImageSnapshot() {
  const allGroups = structuredClone(leaderboardSummaryGroups());
  const groups = comparisonGroups(allGroups, state.leaderboardSummaryComparisonGroups);
  const statistic = selectedLeaderboardSummaryStatistic();
  return {
    title: t("leaderboard_summary", "Leaderboard Summary"),
    subtitle: `${statistic.label} · ${leaderboardSummaryGroupHeading()}`,
    scope: leaderboardSummaryScopeText(state.leaderboardSummary.summary.matched_count),
    bars: visibleLeaderboardSummaryDefinitions(groups).map(definition => leaderboardSummaryChartData(definition, groups, statistic)),
    radar: radarContext(allGroups, radarMetrics(), statistic, leaderboardSummaryValue, state.leaderboardSummaryComparisonGroups),
  };
}

async function exportLeaderboardImage(kind) {
  const feedback = beginFeedback("#leaderboard-summary .leaderboard-summary-head", { key: "home:summary-image", page: "home" });
  imageExportBusy = true;
  updateSummaryExportControls($("leaderboard-summary"));
  feedback.pending(t("summary_export_generating", "Generating image…"));
  try {
    const snapshot = leaderboardSummaryImageSnapshot();
    await downloadSummaryImage(kind, snapshot);
    feedback.clear();
  } catch (error) {
    feedback.error(`${t("summary_export_failed", "Could not export the chart.")} ${error.message || error}`);
  } finally {
    imageExportBusy = false;
    updateSummaryExportControls($("leaderboard-summary"));
  }
}

async function setLeaderboardSummaryGroupBy(value) {
  if (!validGroupBy(value) || JSON.stringify(value) === JSON.stringify(state.leaderboardSummaryGroupBy)) return;
  const tableOpen = state.leaderboardSummaryTableOpen || (value.length > 1 && state.leaderboardSummaryGroupBy.length < 2);
  try { preflightHomeChange({ summary: { group_by: value, comparison_groups: null, table_open: tableOpen } }); }
  catch { throw new Error(t("metric_link_limit", "The link is too large. Reduce selected metrics or view conditions.")); }
  state.leaderboardSummaryTableOpen = tableOpen;
  state.leaderboardSummaryGroupBy = value;
  state.leaderboardSummaryComparisonGroups = null;
  state.leaderboardGroupDraft = null;
  workspaceLocationChanged("home");
  const request = loadLeaderboardSummary();
  renderLeaderboardSummary();
  await request;
  renderLeaderboardSummary();
}

function leaderboardSummaryGroupHeading(groupBy = state.leaderboardSummaryGroupBy) {
  return groupingLabel(groupBy);
}

function leaderboardSummaryGroupUnit(groupBy = state.leaderboardSummaryGroupBy) {
  return groupBy.length ? t("summary_group_count_unit", "groups") : t("summary_scopes", "scope");
}

function toggleLeaderboardSummaryTable() {
  state.leaderboardSummaryTableOpen = !state.leaderboardSummaryTableOpen;
  workspaceLocationChanged("home");
  renderLeaderboardSummary();
}

function setLeaderboardSummaryStatistic(value) {
  if (!leaderboardSummaryStatistics().some(statistic => statistic.key === value)) return;
  state.leaderboardSummaryStatistic = value;
  summaryPresentationChanged(`[data-summary-statistic='${value}']`, true);
}

function leaderboardSummaryValue(row, value) {
  return formatMetric(row?.unit !== undefined ? row : leaderboardSummaryDefinitions().find(item => item.key === row?.key) || row, value);
}

function summaryNumber(value) {
  if (!hasMetricValue(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
export {
  bindLeaderboardSummaryControls,
  clearSummaryRenderCache,
  leaderboardSummaryDefinitions,
  leaderboardSummaryChartData,
  filteredMetricGroups, summaryFilterNotice, leaderboardSummaryGroups,
  leaderboardSummaryImageSnapshot,
  leaderboardSummaryGroupHeading,
  leaderboardSummaryGroupUnit,
  leaderboardSummaryStatistics,
  leaderboardSummaryValue,
  renderLeaderboardSummary,
  renderLeaderboardSummaryActions,
  renderLeaderboardSummaryChart,
  renderLeaderboardSummaryCharts,
  renderLeaderboardSummaryGroupControl,
  renderLeaderboardSummaryStatisticControl,
  renderLeaderboardSummaryTable,
  renderLeaderboardSummaryTableDisclosure,
  selectedLeaderboardSummaryStatistic,
  setLeaderboardSummaryGroupBy,
  setLeaderboardSummaryStatistic,
  leaderboardSummaryScopeText,
  summaryNumber,
  toggleLeaderboardSummaryTable,
  visibleLeaderboardSummaryDefinitions,
};
