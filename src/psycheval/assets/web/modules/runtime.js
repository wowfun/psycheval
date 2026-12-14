import { SUBMENU_DETAILS_SELECTOR, OPEN_SUBMENU_DETAILS_SELECTOR, closeOpenSubmenus } from "./toolbar-menu.js";
import { createTrialSelection } from "./result-annotations.js";
import { SUMMARY_DEFAULTS } from "../app/workspace-view-contract.js";
import { configureLeaderboardDataTables, renderLeaderboard } from "./leaderboard-table.js";
import { bindServeExportControls, bindTrialSelection } from "./export.js";
import { renderLeaderboardSummary } from "./leaderboard-summary.js";
import { clearTrajectoryOverviewCache, renderTrajectoryOverview } from "./trajectory-trace.js";
import { renderDetailSidebar } from "./detail-sidebar.js";
import { bindHomeControls } from "./home-controls.js";
import { bindLeaderboardCatalogControls, manageReviewColumn, catalogSortKey, filterOptions, leaderboardRows, metaFor, renderLeaderboardPanelControls, renderLeaderboardSearchControls, reportRows, requestCatalogFacets, requestCatalogSort, rowAnalysisCount, sourceForTrialIndex, sourceForTrialKey, syncSelectionWithVisibleRows, trajectoryFor } from "./serve-catalog.js";
import { bindServeSourceStateControls } from "./source-state-controls.js";
import { bindLeaderboardSearchControls, commitSourceCellEdit, commitSourceFill, existingSourceCategoryOptions, existingSourceTagOptions, openReviewCommentsModal } from "./serve-effects.js";
import { bindWorkspaceReportLeaderboardControls, workspaceReportLeaderboardColumn } from "./workspace-reports.js";
import { refreshWorkspaceViews } from "./workspace-views.js";
import { finalMetric, tokenTotal, trialWallDurationMs } from "./analysis-metrics.js";
import { renderMarkdown } from "./markdown.js";
import { createHomeDetailController } from "../app/home-detail-controller.js";
import { workspaceLocationChanged } from "../app/workspace-runtime.js";
import { inferenceRowMetrics } from "./inference-metrics.js";
import { replaceReports, reportStore } from "./report-store.js";
import { $, I18N, RENDER_OPTIONS, adminMode, authenticationEnabled, effectiveAgent, esc, fmtCost, fmtDate, fmtMs, fmtNum, fmtPct, fmtScore, fmtTps, fmtTtft, hasMetricValue, listValue, lower, scriptJson, statusLabel, t } from "./shared.js";

function initialAdapterDefaults() {
  return RENDER_OPTIONS?.adapter_defaults && typeof RENDER_OPTIONS.adapter_defaults === "object"
    ? { ...RENDER_OPTIONS.adapter_defaults }
    : {};
}
function adapterDefaults() {
  return state.adapterDefaults || {};
}
const { rowSelection, resultSelection } = createTrialSelection();
const state = { view: null, selectedTrial: null, selectedStep: null, selectedTrajectory: null, detailSidebar: { open: false, pendingOpener: null, pendingOpenerSelector: null }, rowSelection, resultSelection, tables: {}, boundGlobalControls: false, serveSources: [], sourceCategoryOptions: [], catalogRows: [], catalogPage: { generation: 0, total: 0, page: 1, page_size: 100, facets: {}, checking: Boolean(RENDER_OPTIONS?.loading) }, catalogQuery: { metric_scope: "family", state: "active", page: 1, page_size: 100, search: "", sort: "last_turn_end", direction: "desc", categories: [], tags: [], agents: [], models: [], tasks: [], jobs: [], providers: [], datasets: [], results: [], review_comments: [], views: [] }, catalogLoading: false, catalogSearchTimer: null, selectedArtifactRevision: null, workspaceReports: reportStore.reports, reportReader: reportStore.reader, workspaceViews: [], workspaceViewSummaries: [], workspaceViewsLoaded: false, workspaceViewsLoading: false, workspaceViewsRefreshPromise: null, workspaceViewsRefreshQueued: false, workspaceViewsRefreshVersion: 0, workspaceViewSummaryGeneration: null, workspaceViewTableOpen: new Set(), workspaceViewSelection: new Set(), workspaceAppliedViewNames: new Set(), workspaceViewSave: { opener: null }, workspaceViewsClosed: false, workspaceViewScroll: { analysisTop: 0, indexTop: 0, indexLeft: 0, cardsTop: 0 }, selectedSourceKey: null, serveSourceMode: "active", serveReportCache: {}, adapterDefaults: initialAdapterDefaults(), notesEditor: null, search: { query: "", scope: "visible", normalSourceMode: "active" } };
Object.defineProperty(state, "workspaceReports", {
  configurable: true,
  enumerable: true,
  get: () => reportStore.reports,
  set: reports => { replaceReports(reports); },
});
configureLeaderboardDataTables({
  state,
  renderComparisonPanels,
  renderReadOnlySourceCategory,
  renderReadOnlySourceTags,
  renderTaskAlias,
  sessionAliasValue,
  sourceCategoryEditValue,
  sourceCategoryFor,
  sourceCategoryValue,
  sourceIdentityFor,
  sourceTagsEditValue,
  sourceTagsFor,
  sourceTagsValue,
  bindServeExportControls,
  bindTrialSelection,
  bindServeSourceStateControls,
  bindLeaderboardSearchControls,
  commitSourceCellEdit,
  commitSourceFill,
  existingSourceCategoryOptions,
  existingSourceTagOptions,
  bindLeaderboardCatalogControls,
  manageReviewColumn,
  catalogSortKey,
  filterOptions,
  leaderboardRows,
  openReviewCommentsModal,
  renderLeaderboardPanelControls,
  renderLeaderboardSearchControls,
  reportRows,
  requestCatalogFacets,
  requestCatalogSort,
  rowAnalysisCount,
  bindWorkspaceReportLeaderboardControls,
  workspaceReportLeaderboardColumn,
});
state.leaderboardSummaryChartType = SUMMARY_DEFAULTS.chart_type;
state.leaderboardSummaryMetrics = null;
state.leaderboardMetricDraft = null;
state.leaderboardMetricSearch = "";
state.leaderboardSummaryComparisonGroups = SUMMARY_DEFAULTS.comparison_groups;
state.leaderboardGroupDraft = null;
state.leaderboardSummaryGroupSearch = "";
state.leaderboardSummaryGroupBy = SUMMARY_DEFAULTS.group_by;
state.leaderboardSummaryTableOpen = SUMMARY_DEFAULTS.table_open;
state.leaderboardSummaryStatistic = SUMMARY_DEFAULTS.statistic;
state.leaderboardSummary = null;
state.leaderboardSummaryLoading = false;
state.leaderboardSummaryError = null;
state.leaderboardSummaryScopeKey = null;
state.leaderboardSummaryRequestKey = null;
state.leaderboardSummaryRequestVersion = 0;
state.leaderboardSummaryRequestPromise = null;
state.leaderboardSummaryCache = new Map();
state.sharedViewSnapshots = [];
state.homeLocationTarget = {};
const homeDetail = createHomeDetailController({
  read: () => state.homeLocationTarget,
  write: target => { state.homeLocationTarget = target; },
  notify: kind => workspaceLocationChanged("home", kind),
});
function synthesizedReportRow(trajectory, meta, index = -1) {
  const metrics = trajectory?.final_metrics || {};
  const totalToolCalls = finalMetric(metrics, "total_tool_calls");
  const totalToolErrors = finalMetric(metrics, "total_tool_errors");
  const agent = effectiveAgent(meta, trajectory);
  const source = sourceForTrialIndex(index);
  return {
    trial_key: meta?.trial_key,
    session_id: trajectory?.session_id || "-",
    source_alias: meta?.source_alias,
    display_alias: meta?.display_alias,
    source_category: sourceCategoryForMeta(meta, source),
    source_tags: sourceTagsFromValue(meta?.source_tags || source?.source_tags),
    task_keywords: sourceTagsFromValue(meta?.task_keywords || source?.task_keywords),
    display_tags: sourceTagsForMeta(meta, source),
    task_name: meta?.task_name || source?.task_name,
    job_name: meta?.job_name || source?.job_name,
    trial_name: meta?.trial_name || source?.trial_name,
    model_provider: meta?.model_provider || source?.model_provider,
    rewards: meta?.rewards || source?.rewards || {},
    harbor_provenance: meta?.harbor_provenance || source?.harbor_provenance || {},
    task_metadata: meta?.task_metadata || source?.task_metadata || {},
    source_key: source?.source_key || null,
    source_active: source?.active !== false,
    adapter: meta?.adapter,
    import_platform: meta?.imported_evaluation?.platform,
    import_dialect: meta?.imported_evaluation?.dialect,
    agent_name: meta?.imported_agent?.name,
    model: agent.model_name,
    status: meta?.status,
    finished_at_ms: meta?.finished_at_ms,
    duration_ms: meta?.duration_ms,
    wall_duration_ms: trialWallDurationMs(meta),
    agent_steps: agentStepCount(trajectory),
    total_tool_calls: totalToolCalls,
    total_tool_errors: totalToolErrors,
    tokens: tokenTotal(metrics),
    cost_usd: metrics.total_cost_usd,
    warnings: Array.isArray(meta?.warnings) ? meta.warnings.length : 0,
    ...(source?.analysis_count !== null && source?.analysis_count !== undefined
      ? { analysis_count: source.analysis_count }
      : {}),
    ...inferenceRowMetrics(metrics),
    ...(meta?.metric_sets?.[state.catalogQuery?.metric_scope || "family"]?.metric_values || meta?.metric_values || {}),
    metric_provenance: meta?.metric_sets?.[state.catalogQuery?.metric_scope || "family"]?.metric_provenance || meta?.metric_provenance,
  };
}
function selectedKey() {
  return state.selectedTrial || state.view?.trajectory_meta?.[0]?.trial_key || null;
}
function selectedIndex() {
  const key = selectedKey();
  const metas = state.view?.trajectory_meta || [];
  const index = metas.findIndex(meta => meta.trial_key === key);
  return index >= 0 ? index : 0;
}
function finalMetricsFor(trialKey) { return trajectoryFor(trialKey)?.final_metrics || {}; }
function stepMeta(meta, stepId) { return (meta.steps || []).find(item => item.step_id === stepId) || {}; }
function render(view) {
  state.view = view;
  renderWorkspaceDescription();
  state.serveReportCache[currentServeSourceMode()] = view;
  syncSelectedSourceFromView();
  bindHomeControls();
  renderReportNotes(view.annotations?.report_notes || []);
  renderComparison();
  window.dispatchEvent(new window.Event("peval:workspace-context"));
  if (!state.workspaceViewsLoaded) refreshWorkspaceViews();
}
function renderWorkspaceDescription() {
  const node = document.querySelector("[data-workspace-description]");
  if (!node) return;
  const markdown = String(RENDER_OPTIONS?.workspace_description || "");
  const visible = Boolean(markdown.trim());
  node.hidden = !visible;
  node.innerHTML = visible ? renderMarkdown(markdown) : "";
}
function syncSelectedSourceFromView() {
  const trialKey = selectedKey();
  if (!trialKey) return;
  const source = sourceForTrialKey(trialKey);
  if (source?.source_key) state.selectedSourceKey = source.source_key;
}
function renderReportNotes(notes) {
  $("report-notes").innerHTML = notes.length ? `<div class="report-note-list">${notes.map(note => `<article class="report-note"><strong>${esc(note.label || t("report_note", "Report note"))}</strong><div class="note-body">${renderMarkdown(note.markdown || "")}</div></article>`).join("")}</div>` : "";
}
function renderComparison() {
  const scrollState = comparisonScrollState();
  const leaderboardRegion = $("leaderboard-region");
  const comparison = $("comparison");
  if (leaderboardRegion && !leaderboardRegion.querySelector("#leaderboard")) {
    leaderboardRegion.innerHTML = `<section class="leaderboard panel" aria-labelledby="leaderboard-title" id="leaderboard"></section>`;
  }
  if (
    comparison
    && (
      !comparison.querySelector("#leaderboard-summary")
      || !comparison.querySelector("#trajectory-overview")
      || (!leaderboardRegion && !comparison.querySelector("#leaderboard"))
    )
  ) {
    comparison.innerHTML = `
      ${leaderboardRegion ? "" : `<section class="leaderboard panel" aria-labelledby="leaderboard-title" id="leaderboard"></section>`}
      <section class="leaderboard-summary panel" aria-labelledby="leaderboard-summary-title" id="leaderboard-summary"></section>
      <section class="trajectory-overview panel" aria-labelledby="trajectory-overview-title" id="trajectory-overview"></section>
    `;
  }
  renderComparisonPanels({ scrollState });
}
function notesFor(trialKey) {
  return (state.view?.annotations?.notes || []).filter(note => note.trial_key === trialKey);
}
function cellNoteFor(trialKey) {
  return notesFor(trialKey).find(note => note.source === "cell" && note.label === "notes.md") || null;
}
function analysisFor(trialKey) {
  return (state.view?.annotations?.analysis || []).find(item => item.trial_key === trialKey) || null;
}
function isAnalysisArtifactPath(path) {
  const normalized = String(path || "").replace(/\\/g, "/");
  return normalized === "analysis.md" || normalized === "analysis.json" || normalized.endsWith("/analysis.md") || normalized.endsWith("/analysis.json");
}
function normalizeServeSourceMode(mode) {
  if (mode === "all") return "all";
  return mode === "archived" ? "archived" : "active";
}
function currentServeSourceMode() {
  return normalizeServeSourceMode(state.serveSourceMode);
}
function serveSourcesForMode(mode = currentServeSourceMode()) {
  return serveSourcesForModeFrom(state.serveSources, mode);
}
function serveSourcesForModeFrom(sources, mode = currentServeSourceMode()) {
  const sourceMode = normalizeServeSourceMode(mode);
  if (sourceMode === "all") return Array.isArray(sources) ? sources : [];
  return (Array.isArray(sources) ? sources : []).filter(source => {
    const active = source?.active !== false;
    return sourceMode === "archived" ? !active : active;
  });
}
function activeServeSources() {
  return serveSourcesForMode("active");
}
function readableServeSources(mode = currentServeSourceMode()) {
  return readableServeSourcesFrom(state.serveSources, mode);
}
function readableServeSourcesFrom(sources, mode = currentServeSourceMode()) {
  return serveSourcesForModeFrom(sources, mode).filter(source => source?.source_key && source?.artifact_dir && source?.last_status !== "missing");
}
function trialIndexForView(trialKey, view = state.view) {
  const metas = listValue(view?.trajectory_meta);
  return metas.findIndex(meta => meta?.trial_key === trialKey);
}
function editableNotesSource(trialKey) {
  const source = sourceForTrialKey(trialKey);
  if (!source || !source.import_platform && (source.refreshable === false || source.snapshot)) return null;
  return source;
}
function sourceAliasFor(row) {
  return String(row?.source_alias || "").trim();
}
function sourceIdentityFor(row) {
  return row?.session_id || row?.trial_key || "-";
}
function sourceDisplayFor(row) {
  return sourceAliasFor(row) || String(row?.task_name || "").trim() || sourceIdentityFor(row);
}
function sessionAliasValue(row) {
  return sourceAliasFor(row) || String(row?.task_name || "").trim() || (row?.import_platform && row.trial_name) || "-";
}
function renderTaskAlias(row) {
  const alias = sourceAliasFor(row);
  const task = String(row?.task_name || "").trim();
  if (alias && task) return `<span class="task-alias"><strong>${esc(alias)}</strong><small>${esc(task)}</small></span>`;
  if (row?.import_platform && row.trial_name && task && !alias && row.trial_name !== task) {
    return `<span class="task-alias"><strong>${esc(task)}</strong><small>${esc(row.trial_name)}</small></span>`;
  }
  const value = alias || task || (row?.import_platform && row.trial_name);
  return value ? `<span class="task-alias"><strong>${esc(value)}</strong></span>` : `<span class="muted">-</span>`;
}
function sourceCategoryForMeta(meta, source = null) {
  return sourceCategoryFromValue(meta?.source_category || source?.source_category);
}
function sourceCategoryFromValue(value) {
  return String(value || "").trim();
}
function sourceCategoryFor(row) {
  return sourceCategoryFromValue(row?.source_category);
}
function sourceCategoryValue(row) {
  return sourceCategoryFor(row) || "-";
}
function sourceCategoryEditValue(row) {
  return sourceCategoryFor(row);
}
function renderReadOnlySourceCategory(row) {
  const category = sourceCategoryFor(row);
  return category
    ? `<span class="source-category-chip">${esc(category)}</span>`
    : `<span class="muted">-</span>`;
}
function sourceTagsForMeta(meta, source = null) {
  const display = listValue(meta?.display_tags).length ? meta.display_tags : source?.display_tags;
  if (listValue(display).length) return sourceTagsFromValue(display);
  return mergeSourceTags(
    meta?.task_keywords || source?.task_keywords,
    meta?.source_tags || source?.source_tags,
  );
}
function sourceTagsFromValue(value) {
  const tags = [];
  const seen = new Set();
  listValue(value).forEach(rawTag => {
    const tag = String(rawTag || "").trim();
    const identity = tag.toLowerCase();
    if (!tag || seen.has(identity)) return;
    seen.add(identity);
    tags.push(tag);
  });
  return tags;
}
function sourceTagsFor(row) {
  return listValue(row?.display_tags).length
    ? sourceTagsFromValue(row.display_tags)
    : mergeSourceTags(row?.task_keywords, row?.source_tags);
}
function mergeSourceTags(...groups) {
  return sourceTagsFromValue(groups.flatMap(group => listValue(group)));
}
function sourceTagsValue(row) {
  return sourceTagsFor(row).join(", ") || "-";
}
function sourceTagsEditValue(row) {
  return sourceTagsFromValue(row?.source_tags).join(", ");
}
function renderReadOnlySourceTags(row) {
  const keywords = sourceTagsFromValue(row?.task_keywords);
  const custom = sourceTagsFromValue(row?.source_tags).filter(tag => !keywords.some(keyword => keyword.toLowerCase() === tag.toLowerCase()));
  const tags = [...keywords, ...custom];
  return tags.length
    ? `<span class="source-tag-list">${keywords.map(tag => `<span class="source-tag-chip derived" title="${esc(t("task_keyword_read_only", "Task keyword (read-only)"))}">${esc(tag)}</span>`).join("")}${custom.map(tag => `<span class="source-tag-chip custom" title="${esc(t("custom_tag", "Custom tag"))}">${esc(tag)}</span>`).join("")}</span>`
    : `<span class="muted">-</span>`;
}
function searchQuery() {
  return String(state.search?.query || "").trim().toLowerCase();
}
function searchScope() {
  return state.search?.scope === "all" ? "all" : "visible";
}
function allSearchActive() {
  return searchScope() === "all" && Boolean(searchQuery());
}
function applySessionSearch(rows) {
  const query = searchQuery();
  if (!query) return rows;
  return rows.filter(row => sessionSearchText(row).includes(query));
}
function sessionSearchText(row) {
  const trajectory = trajectoryFor(row?.trial_key);
  const meta = metaFor(row?.trial_key);
  const parts = [
    row?.task_name, row?.job_name, row?.trial_name, row?.model_provider,
    row?.source_alias, row?.display_alias, row?.source_category,
    searchJson(row?.task_keywords), searchJson(row?.source_tags),
    searchJson(row?.harbor_provenance), searchJson(row?.rewards),
    searchJson(row?.task_metadata),
  ];
  listValue(trajectory?.steps).forEach(step => {
    parts.push(step?.message, step?.reasoning_content);
    parts.push(searchJson(step?.tool_calls), searchJson(step?.observation), searchJson(step?.observations));
  });
  listValue(meta?.steps).forEach(step => {
    parts.push(searchJson(step?.tool_calls), searchJson(step?.observations));
  });
  return parts.filter(value => value !== null && value !== undefined).join("\n").replace(/\s+/g, " ").toLowerCase();
}
function searchJson(value) {
  if (value === null || value === undefined) return "";
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value || "");
  }
}
const boundScrollNodes = new WeakSet();

function syncViewMetaOverlay(sourceKey, overlaySource) {
  if (!sourceKey || sourceKey !== state.selectedSourceKey || !overlaySource) return false;
  const currentMeta = state.view?.trajectory_meta?.[0];
  if (!currentMeta) return false;
  const nextFields = {
    source_alias: overlaySource.source_alias,
    display_alias: overlaySource.display_alias,
    source_category: overlaySource.source_category,
    source_tags: overlaySource.source_tags,
    display_tags: overlaySource.display_tags,
  };
  const changed = Object.entries(nextFields).some(
    ([key, val]) => JSON.stringify(currentMeta[key] ?? null) !== JSON.stringify(val ?? null),
  );
  if (!changed) return false;
  const nextMetas = [...state.view.trajectory_meta];
  nextMetas[0] = { ...currentMeta, ...nextFields };
  state.view = { ...state.view, trajectory_meta: nextMetas };
  return true;
}

function renderSummaryPanel({ preserveInteractive = false, ifChanged = false } = {}) {
  if ($("leaderboard-summary")) renderLeaderboardSummary({ allowDefer: preserveInteractive, ifChanged });
}
function renderComparisonPanels({ scrollState = comparisonScrollState(), refreshDetail = true, preserveInteractive = false, ifChanged = false } = {}) {
  const rows = leaderboardRows();
  syncSelectionWithVisibleRows();
  renderLeaderboard(rows, { allowDefer: preserveInteractive, ifChanged });
  if ($("leaderboard-summary")) renderLeaderboardSummary({ allowDefer: preserveInteractive, ifChanged });
  renderTrajectoryOverview(rows, { allowDefer: preserveInteractive, ifChanged });
  restoreComparisonScrollState(scrollState);
  bindComparisonScrollSync();
  renderDetailSidebar({ ifChanged: !refreshDetail });
}
function comparisonScrollState() {
  return {
    leaderboard: scrollPosition("#leaderboard .table-wrap", true),
    trajectoryOverview: scrollPosition("#trajectory-overview .trajectory-overview-list", false)
  };
}
function scrollPosition(selector, includeHorizontal) {
  const node = document.querySelector(selector);
  if (!node) return null;
  const position = { top: node.scrollTop || 0 };
  if (includeHorizontal) position.left = node.scrollLeft || 0;
  return position;
}
function restoreComparisonScrollState(state) {
  if (!state) return;
  restoreScrollPosition("#leaderboard .table-wrap", state.leaderboard);
  restoreScrollPosition("#trajectory-overview .trajectory-overview-list", state.trajectoryOverview);
}
function restoreScrollPosition(selector, position) {
  if (!position) return;
  const node = document.querySelector(selector);
  if (!node) return;
  node.scrollTop = position.top || 0;
  if (Object.prototype.hasOwnProperty.call(position, "left")) {
    node.scrollLeft = position.left || 0;
  }
}
function bindComparisonScrollSync() {
  const leaderboard = document.querySelector("#leaderboard .table-wrap");
  const overview = document.querySelector("#trajectory-overview .trajectory-overview-list");
  if (!leaderboard || !overview) return;
  if (!boundScrollNodes.has(leaderboard)) {
    boundScrollNodes.add(leaderboard);
    leaderboard.addEventListener("scroll", () => {
      const target = document.querySelector("#trajectory-overview .trajectory-overview-list");
      if (target) syncComparisonScroll(leaderboard, target);
    }, { passive: true });
  }
  if (!boundScrollNodes.has(overview)) {
    boundScrollNodes.add(overview);
    overview.addEventListener("scroll", () => {
      const target = document.querySelector("#leaderboard .table-wrap");
      if (target) syncComparisonScroll(overview, target);
    }, { passive: true });
  }
}
function syncComparisonScroll(source, target) {
  if (state.comparisonScrollSyncing) return;
  const sourceRange = scrollRange(source);
  const targetRange = scrollRange(target);
  if (sourceRange <= 0 || targetRange <= 0) return;
  const targetTop = scrollProgress(source, sourceRange) * targetRange;
  state.comparisonScrollSyncing = true;
  const apply = () => {
    target.scrollTop = targetTop;
    const release = () => {
      state.comparisonScrollSyncing = false;
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(release);
    else release();
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply);
  else apply();
}
function scrollRange(node) {
  return Math.max(0, (node.scrollHeight || 0) - (node.clientHeight || 0));
}
function scrollProgress(node, range = scrollRange(node)) {
  if (range <= 0) return 0;
  return Math.max(0, Math.min(1, (node.scrollTop || 0) / range));
}
export {
  agentStepCount,
  homeDetail,
  $,
  I18N,
  OPEN_SUBMENU_DETAILS_SELECTOR,
  RENDER_OPTIONS,
  SUBMENU_DETAILS_SELECTOR,
  activeServeSources,
  adminMode,
  adapterDefaults,
  allSearchActive,
  analysisFor,
  authenticationEnabled,
  applySessionSearch,
  bindComparisonScrollSync,
  cellNoteFor,
  closeOpenSubmenus,
  clearTrajectoryOverviewCache,
  comparisonScrollState,
  currentServeSourceMode,
  editableNotesSource,
  esc,
  finalMetricsFor,
  fmtCost,
  fmtDate,
  fmtMs,
  fmtNum,
  fmtPct,
  fmtScore,
  fmtTps,
  fmtTtft,
  hasMetricValue,
  initialAdapterDefaults,
  isAnalysisArtifactPath,
  listValue,
  lower,
  normalizeServeSourceMode,
  notesFor,
  readableServeSources,
  readableServeSourcesFrom,
  render,
  renderComparison,
  renderComparisonPanels,
  renderSummaryPanel,
  renderReadOnlySourceCategory,
  renderReadOnlySourceTags,
  renderWorkspaceDescription,
  renderTaskAlias,
  renderReportNotes,
  restoreComparisonScrollState,
  restoreScrollPosition,
  scriptJson,
  scrollPosition,
  scrollProgress,
  scrollRange,
  searchJson,
  searchQuery,
  searchScope,
  selectedIndex,
  selectedKey,
  serveSourcesForMode,
  serveSourcesForModeFrom,
  sessionAliasValue,
  sessionSearchText,
  sourceAliasFor,
  sourceCategoryEditValue,
  sourceCategoryFor,
  sourceCategoryForMeta,
  sourceCategoryFromValue,
  sourceCategoryValue,
  sourceDisplayFor,
  sourceIdentityFor,
  mergeSourceTags,
  sourceTagsEditValue,
  sourceTagsFor,
  sourceTagsForMeta,
  sourceTagsFromValue,
  sourceTagsValue,
  state,
  statusLabel,
  stepMeta,
  syncComparisonScroll,
  syncSelectedSourceFromView,
  syncViewMetaOverlay,
  synthesizedReportRow,
  t,
  trialIndexForView,
};

function agentStepCount(trajectory) {
  if (trajectory?.synthetic || !Array.isArray(trajectory?.steps)) return null;
  const extra = trajectory?.final_metrics?.extra || {};
  if (Object.hasOwn(extra, "total_agent_steps")) return Number.isSafeInteger(extra.total_agent_steps) && extra.total_agent_steps >= 0 ? extra.total_agent_steps : null;
  return trajectory.steps.filter(step => step?.source === "agent").length;
}
