import { catalogReviewsChanged, manageColumn } from "./result-annotations.js";
import { reviewColumnKey } from "../app/workspace-view-contract.js";
import { bindToolbarMenus } from "./toolbar-menu.js";
import { metricDefinitions, selectedMetricIds } from "./metric-presentation.js";
import { preflightHomeChange } from "./home-location.js";
import { beginFeedback } from "./action-feedback.js";
import { watchOperation } from "./operation-feedback.js";
import { adminMode, currentServeSourceMode, esc, hasMetricValue, homeDetail, isAnalysisArtifactPath, listValue, lower, normalizeServeSourceMode, render, renderComparison, renderComparisonPanels, renderReportNotes, renderSummaryPanel, selectedIndex, selectedKey, state, syncViewMetaOverlay, synthesizedReportRow, t } from "./runtime.js";
import { filterValues, tableControls } from "./data-tables.js";
import { displayLeaderboardColumns, renderLeaderboardColumnControls, renderLeaderboardExportControls } from "./leaderboard-table.js";
import { firstUserStepSelection } from "./export.js";
import { downloadBlob } from "./download.js";
import { closeDetailSidebar, openDetailSidebar, renderDetailSidebar, requestDetailSidebarLocation } from "./detail-sidebar.js";
import { renderSourceStateActions, renderSourceStateToggle } from "./source-state-controls.js";
import { emptyServeReport, reloadExpiredAdminSession, serveApi, setServeStatus } from "./serve-effects.js";
import { refreshWorkspaceReports, renderAttachWorkspaceReportAction } from "./workspace-reports.js";
import { bindWorkspaceViewControls, renderWorkspaceViewControls, clearWorkspaceViewConditions, refreshWorkspaceViews, workspaceViewQueryPayload, workspaceViews } from "./workspace-views.js";
import { refreshWorkspace, workspaceLocationChanged } from "../app/workspace-runtime.js";
import { selectedTrajectoryDetail, trajectoryFamily } from "./trajectory-family.js";
import { catalogSortKey, tableSortKey } from "../app/catalog-sort.js";

function reportRows() {
  if (state.catalogRows.length || state.catalogPage.generation) return listValue(state.catalogRows);
  const trajectories = listValue(state.view?.trajectory);
  const metas = listValue(state.view?.trajectory_meta);
  return metas
    .map((meta, index) => synthesizedReportRow(trajectories[index] || {}, meta, index))
    .filter(row => row.trial_key);
}

function normalizeCatalogRow(row) {
  const sourceKey = String(row?.source_key || "");
  return {
    ...row,
    artifact_trial_key: row?.trial_key || null,
    trial_key: sourceKey,
    source_key: sourceKey,
    step_outline: catalogStepOutline(row?.step_outline),
    session_id: row?.trial_session_id || row?.session_id || "-",
    finished_at_ms: row?.last_turn_finished_at_ms,
    source_active: row?.active !== false,
    status: row?.status || row?.last_status || "unknown"
  };
}

function catalogStepOutline(value) {
  return listValue(value).flatMap(item => {
    if (!item || item.step_id === null || item.step_id === undefined) return [];
    const rawSource = lower(item.source);
    const source = rawSource === "assistant" ? "agent" : ["system", "user", "agent"].includes(rawSource) ? rawSource : "unknown";
    const outline = { step_id: item.step_id, source };
    if (hasMetricValue(item.duration_ms)) outline.duration_ms = Number(item.duration_ms);
    if (typeof item.duration_source === "string") outline.duration_source = item.duration_source;
    return [outline];
  });
}

function leaderboardRows() {
  return reportRows();
}

function rowAnalysisCount(row) {
  if (row?.analysis_count !== null && row?.analysis_count !== undefined) {
    const value = Number(row.analysis_count);
    return Number.isFinite(value) ? Math.max(0, Math.min(2, Math.trunc(value))) : 0;
  }
  const analysis = (state.view?.annotations?.analysis || [])
    .find(item => item?.trial_key === row?.trial_key);
  if (!analysis) return 0;
  let harbor = false;
  let workspace = false;
  listValue(analysis.markdown_reports).forEach(report => {
    if (!String(report?.markdown || "").trim()) return;
    if (report?.source === "harbor_trial") harbor = true;
    else workspace = true;
  });
  if (String(analysis.md_report || "").trim()) workspace = true;
  const relativePaths = analysis.relative_paths;
  if (relativePaths && typeof relativePaths === "object"
      && [relativePaths.md, relativePaths.json].some(isAnalysisArtifactPath)) {
    workspace = true;
  }
  if (isAnalysisArtifactPath(analysis.relative_path)) workspace = true;
  return Number(harbor) + Number(workspace);
}

function trialIndexFor(trialKey) {
  if (state.selectedSourceKey && trialKey === state.selectedSourceKey) return 0;
  const metas = state.view?.trajectory_meta || [];
  return metas.findIndex(meta => meta.trial_key === trialKey);
}

function trajectoryFor(trialKey) {
  const index = trialIndexFor(trialKey);
  if (index < 0) return { steps: [] };
  return (state.view?.trajectory || [])[index >= 0 ? index : selectedIndex()] || { steps: [] };
}

function metaFor(trialKey) {
  const metas = state.view?.trajectory_meta || [];
  const index = trialIndexFor(trialKey);
  if (index < 0) return { steps: [] };
  return metas[index >= 0 ? index : selectedIndex()] || { steps: [] };
}

function sourceForTrialKey(trialKey) {
  const direct = listValue(state.serveSources).find(source => source?.source_key === trialKey);
  if (direct) return direct;
  if (state.selectedSourceKey) {
    return listValue(state.serveSources).find(source => source?.source_key === state.selectedSourceKey) || null;
  }
  return null;
}

function sourceKeyForTrialKey(trialKey) {
  if (listValue(state.serveSources).some(source => source?.source_key === trialKey)) return trialKey;
  return sourceForTrialKey(trialKey)?.source_key || state.selectedSourceKey || null;
}

function trialKeyForServeSource(sourceKey, view = state.view) {
  if (!sourceKey || sourceKey !== state.selectedSourceKey) return null;
  return listValue(view?.trajectory_meta)[0]?.trial_key || null;
}

function sourceForTrialIndex(index) {
  if (index < 0) return null;
  return listValue(state.serveSources).find(source => source?.source_key === state.selectedSourceKey) || null;
}

function syncSelectionWithVisibleRows() {
  if (!state.selectedSourceKey) state.selectedStep = null;
}

function visibleSelectedSourceKeys(rows = leaderboardRows()) {
  return Array.from(new Set(
    listValue(rows)
      .map(row => String(row?.source_key || row?.trial_key || ""))
      .filter(key => key && state.rowSelection.has(key)),
  ));
}

function filterOptions(column, rows) {
  const facetKey = ({ dataset_id: "datasets", source_category: "categories", source_tags: "tags", agent: "agents", model: "models", task_name: "tasks", job_name: "jobs", model_provider: "providers", status: "results", review_comments: "review_comments" })[column.key];
  if (column.key === "result_comments") return ["commented", "uncommented"];
  if (reviewColumnKey(column.key)) return state.catalogPage?.facets?.[column.key]?.map(item => item.value) || [];
  if (!facetKey) {
    const values = rows.flatMap(row => filterValues(row, column));
    return Array.from(new Set(values)).sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }));
  }
  return listValue(state.catalogPage?.facets?.[facetKey]).map(item => String(item?.value || "")).filter(Boolean);
}

function renderLeaderboardPanelControls(rows) {
  const selectedCount = state.catalogQuery.flattened ? state.resultSelection.size : state.rowSelection.size;
  const progress = catalogProgressText();
  return `<div class="leaderboard-actions">
    <div class="leaderboard-action-row">${adminMode() ? `<button class="action-button" type="button" data-catalog-refresh ${state.workspaceWriteBusy ? 'disabled aria-busy="true" data-busy-previous-disabled="false"' : ""}>${esc(t("serve_refresh", "Refresh"))}</button>` : ""}${renderLeaderboardColumnControls(rows)}${renderLeaderboardViewMenu()}${adminMode() ? `<details class="toolbar-menu toolbar-actions-menu"><summary class="action-button">${esc(t("actions", "Actions"))}</summary><div class="toolbar-menu-panel">${renderAttachWorkspaceReportAction(rows)}${renderSourceStateActions(rows)}</div></details>` : ""}${renderLeaderboardExportControls()}</div>
    <p class="copy catalog-progress" data-catalog-progress ${progress ? "" : "hidden"}>${esc(progress)}</p>
    <span class="sr-only" data-catalog-phase role="status">${esc(catalogPhaseText())}</span>
    <div class="catalog-page-controls" data-catalog-page-controls>
      <button type="button" class="action-button icon-only" data-catalog-prev aria-label="${esc(t("previous", "Previous"))}" ${state.catalogPage.page <= 1 ? "disabled" : ""}>‹</button>
      <span>${esc(catalogPageLabel())}</span>
      <button type="button" class="action-button icon-only" data-catalog-next aria-label="${esc(t("next", "Next"))}" ${catalogPageEnd() >= state.catalogPage.total ? "disabled" : ""}>›</button>
      <span>${esc(String(t("selected_count", "{count} selected")).replace("{count}", String(selectedCount)))}</span>
      <button type="button" class="action-button" data-catalog-clear-conditions ${leaderboardConditionsAreDefault() ? "disabled" : ""}>${esc(t("clear_conditions", "Clear conditions"))}</button>
    </div>
  </div>`;
}

function renderLeaderboardViewMenu() {
  const scope = state.catalogQuery?.metric_scope || "family";
  return `<details class="toolbar-menu toolbar-view-menu"><summary class="action-button">${esc(t("view_options", "View"))}</summary><div class="toolbar-menu-panel">
    <fieldset><legend>${esc(t("metric_scope", "Metric scope"))}</legend>${[["family", t("scope_family", "Main and sub-sessions")], ["root", t("scope_root", "Main session")]].map(([value, label]) => `<label class="toolbar-menu-check"><input type="radio" name="metric-scope" data-metric-scope value="${value}" ${scope === value ? "checked" : ""}><span>${esc(label)}</span></label>`).join("")}</fieldset>
    <label class="toolbar-menu-check"><input type="checkbox" data-flatten-results ${state.catalogQuery.flattened ? "checked" : ""}>${esc(t("task_flatten", "Flatten scoring items"))}</label>
    ${renderSourceStateToggle()}<hr>${renderWorkspaceViewControls()}
  </div></details>`;
}

function renderLeaderboardSearchControls() {
  const query = state.search?.query || "";
  return `<div class="leaderboard-search" data-leaderboard-search>
    <input type="search" data-leaderboard-search-input value="${esc(query)}" placeholder="${esc(t("search_sessions", "Search sessions"))}" aria-label="${esc(t("search_sessions", "Search sessions"))}">
  </div>`;
}

function catalogPageEnd() {
  return Math.min(Number(state.catalogPage.total || 0), Number(state.catalogPage.page || 1) * Number(state.catalogPage.page_size || 100));
}

function catalogPageLabel() {
  const total = Number(state.catalogPage.total || 0);
  if (!total) return "0 / 0";
  const start = (Number(state.catalogPage.page || 1) - 1) * Number(state.catalogPage.page_size || 100) + 1;
  return `${start}-${catalogPageEnd()} / ${total}`;
}

function manageReviewColumn(opener, id = null, remove = false) {
  const columns = state.catalogPage.trial_columns || [];
  const previous = columns.find(c => c.id === id) || null;
  return manageColumn(opener, previous, { columns, query: { ...state.catalogQuery, ...workspaceViewQueryPayload() },
    selected: [...state.rowSelection], selectedItems: state.catalogQuery.flattened ? state.resultSelection.targets() : null, refresh: changes => loadCatalogPage(changes, { force: true }), remove });
}

function bindLeaderboardCatalogControls(target) {
  if (!target) return;
  target.querySelector("[data-catalog-refresh]")?.addEventListener("click", () => refreshServeSourcesFromServer());
  target.querySelector("[data-flatten-results]")?.addEventListener("change", event => {
    const flattened = event.currentTarget.checked;
    const sort = state.catalogQuery.sort;
    const reset = !flattened && (sort?.startsWith("item:") || ["result_id", "result_type", "result_status", "result_score"].includes(sort));
    void loadCatalogPage({ flattened, page: 1, ...(reset ? { sort: "last_turn_end", direction: "desc" } : {}) });
  });
  bindWorkspaceViewControls(target);
  target.querySelectorAll("[data-metric-scope]").forEach(input => input.addEventListener("change", async () => {
    await loadCatalogPage({ metric_scope: input.value, page: 1 });
    document.querySelector(".toolbar-view-menu > summary")?.focus({ preventScroll: true });
  }));
  bindToolbarMenus(target);
  target.querySelector("[data-catalog-prev]")?.addEventListener("click", event => {
    event.stopPropagation();
    loadCatalogPage({ page: Math.max(1, Number(state.catalogQuery.page || 1) - 1) });
  });
  target.querySelector("[data-catalog-next]")?.addEventListener("click", event => {
    event.stopPropagation();
    loadCatalogPage({ page: Number(state.catalogQuery.page || 1) + 1 });
  });
  target.querySelector("[data-catalog-clear-conditions]")?.addEventListener("click", event => {
    event.stopPropagation();
    clearWorkspaceViewConditions();
  });
}

function leaderboardConditionsAreDefault() {
  const query = state.catalogQuery || {};
  const filters = tableControls("leaderboard").filters || {};
  return !state.sharedViewSnapshots.length && state.workspaceViewSelection.size < 1
    && !listValue(query.views).length
    && normalizeServeSourceMode(query.state) === "active"
    && !String(query.search || "")
    && !listValue(query.categories).length
    && !listValue(query.tags).length
    && !listValue(query.agents).length
    && !listValue(query.models).length
    && !listValue(query.tasks).length
    && !listValue(query.jobs).length
    && !listValue(query.providers).length
    && !listValue(query.datasets).length
    && !listValue(query.results).length
    && !Object.keys(query.review_filters || {}).length
    && !Object.keys(query.numeric || {}).length
    && !listValue(query.review_comments).length
    && catalogSortKey(query.sort) === "last_turn_end"
    && String(query.direction || "desc") === "desc"
    && !Object.values(filters).some(value => listValue(value).length);
}

function requestCatalogSort(key) {
  const previous = state.catalogQuery;
  const query = { ...previous };
  const definition = metricDefinitions(state).find(item => item.column_key === key || item.key === key || `metric:${item.key}` === key);
  const sort = definition ? `metric:${definition.key}` : catalogSortKey(key);
  if (catalogSortKey(query.sort) !== sort) {
    query.sort = sort;
    query.direction = "asc";
  } else if (query.direction === "asc") {
    query.direction = "desc";
  } else {
    query.sort = "last_turn_end";
    query.direction = "desc";
  }
  try { preflightHomeChange({ query: { sort: query.sort, direction: query.direction, page: 1 } }); }
  catch { setServeStatus(t("metric_link_limit", "The link is too large. Reduce selected metrics or view conditions."), true); return; }
  state.catalogQuery = query;
  tableControls("leaderboard").sort = tableSortKey(query.sort);
  tableControls("leaderboard").direction = query.direction;
  loadCatalogPage({ page: 1 });
}

function requestCatalogFacets() {
  const filters = tableControls("leaderboard").filters || {};
  return loadCatalogPage({
    page: 1,
    categories: listValue(filters.source_category),
    tags: listValue(filters.source_tags),
    agents: listValue(filters.agent),
    models: listValue(filters.model),
    tasks: listValue(filters.task_name),
    jobs: listValue(filters.job_name),
    providers: listValue(filters.model_provider),
    datasets: listValue(filters.dataset_id),
    results: listValue(filters.status),
    review_comments: listValue(filters.review_comments),
    review_filters: Object.fromEntries(Object.entries(filters).filter(([k,v]) => (["result_comments", "item_comments"].includes(k) || reviewColumnKey(k)) && Array.isArray(v) && v.length)),
    numeric: Object.fromEntries(Object.entries(filters).filter(([, v]) => v?.op)),
  }, { force: true });
}

async function refreshSourceCategoryOptions() {
  const query = "state=all&page=1&page_size=1&search=&sort=last_turn_end&direction=desc&surface=leaderboard";
  try {
    const page = await serveApi(`/api/catalog?${query}`);
    if (page?.checking && !page?.generation) return listValue(state.sourceCategoryOptions);
    const seen = new Set();
    state.sourceCategoryOptions = listValue(page?.facets?.categories)
      .map(item => String(item?.value || "").trim())
      .filter(value => value && !seen.has(value) && seen.add(value));
  } catch (error) {
    setServeStatus(error.message || String(error), true);
  }
  return listValue(state.sourceCategoryOptions);
}

function catalogQueryString(surface = "leaderboard") {
  const query = state.catalogQuery;
  const params = new URLSearchParams({
    state: query.state || "active",
    page: String(query.page || 1),
    page_size: String(query.page_size || 100),
    search: query.search || "",
    sort: catalogSortKey(query.sort),
    direction: query.direction || "desc",
    surface,
    metric_scope: query.metric_scope || "family"
  });
  listValue(query.categories).forEach(value => params.append("category", value));
  listValue(query.tags).forEach(value => params.append("tag", value));
  listValue(query.agents).forEach(value => params.append("agent", value));
  listValue(query.models).forEach(value => params.append("model", value));
  listValue(query.tasks).forEach(value => params.append("task", value));
  listValue(query.jobs).forEach(value => params.append("job", value));
  listValue(query.providers).forEach(value => params.append("provider", value));
  listValue(query.datasets).forEach(value => params.append("dataset", value));
  listValue(query.results).forEach(value => params.append("result", value));
  if (query.flattened) params.set("flattened", "true");
  if (Object.keys(query.review_filters || {}).length) params.set("review_filters", JSON.stringify(query.review_filters));
  listValue(query.review_comments).forEach(value => params.append("review_comment", value));
  if (Object.keys(query.numeric || {}).length) params.set("numeric", JSON.stringify(query.numeric));
  listValue(query.views).forEach(value => params.append("view", value));
  return params.toString();
}

function leaderboardSummaryQueryPayload(groupBy = state.leaderboardSummaryGroupBy) {
  const query = state.catalogQuery || {};
  const applied = workspaceViewQueryPayload();
  return {
    state: normalizeServeSourceMode(query.state),
    metric_scope: query.metric_scope || "family",
    search: String(query.search || ""),
    categories: listValue(query.categories),
    tags: listValue(query.tags),
    agents: listValue(query.agents),
    models: listValue(query.models),
    tasks: listValue(query.tasks),
    jobs: listValue(query.jobs),
    providers: listValue(query.providers),
    datasets: listValue(query.datasets),
    results: listValue(query.results),
    review_comments: listValue(query.review_comments),
    ...(query.flattened ? { flattened: true } : {}),
    ...(Object.keys(query.review_filters || {}).length ? { review_filters: query.review_filters } : {}),
    ...(Object.keys(query.numeric || {}).length ? { numeric: query.numeric } : {}),
    views: listValue(applied.views),
    browser_views: listValue(applied.browser_views),
    ...(applied.inline_views ? { inline_views: applied.inline_views } : {}),
    group_by: groupBy,
  };
}

function normalizedSummaryValue(value) {
  if (Array.isArray(value)) {
    return value
      .map(normalizedSummaryValue)
      .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value).sort().map(key => [key, key === "group_by" ? value[key] : normalizedSummaryValue(value[key])]),
  );
}

function leaderboardSummaryScopeKey(payload = leaderboardSummaryQueryPayload()) {
  const appliedIds = state.workspaceAppliedViewNames;
  const serverViews = workspaceViews()
    .filter(view => view.origin === "server" && appliedIds.has(view.id))
    .map(view => ({ name: view.name, filters: view.filters }));
  return JSON.stringify(normalizedSummaryValue({ payload, server_views: serverViews, visibility: state.catalogPage?.job_visibility_revision || "" }));
}

function leaderboardSummaryCacheKey(payload, generation) {
  return JSON.stringify({
    generation: Number(generation || 0),
    scope: JSON.parse(leaderboardSummaryScopeKey(payload)),
  });
}

const LEADERBOARD_SUMMARY_CACHE_ENTRY_LIMIT = 50;
const LEADERBOARD_SUMMARY_CACHE_BYTE_LIMIT = 8 * 1024 * 1024;

function cacheLeaderboardSummary(key, response) {
  const { metric_descriptions, metric_revision, metric_diagnostics, ...numericResponse } = response;
  const text = JSON.stringify(numericResponse);
  const byteSize = typeof TextEncoder === "function"
    ? new TextEncoder().encode(text).byteLength
    : text.length * 2;
  if (byteSize > LEADERBOARD_SUMMARY_CACHE_BYTE_LIMIT) return;
  state.leaderboardSummaryCache.delete(key);
  let cachedBytes = Array.from(state.leaderboardSummaryCache.values())
    .reduce((total, entry) => total + Number(entry?.byteSize || 0), 0);
  while (state.leaderboardSummaryCache.size && (
    state.leaderboardSummaryCache.size >= LEADERBOARD_SUMMARY_CACHE_ENTRY_LIMIT
    || cachedBytes + byteSize > LEADERBOARD_SUMMARY_CACHE_BYTE_LIMIT
  )) {
    const oldestKey = state.leaderboardSummaryCache.keys().next().value;
    const oldest = state.leaderboardSummaryCache.get(oldestKey);
    cachedBytes -= Number(oldest?.byteSize || 0);
    state.leaderboardSummaryCache.delete(oldestKey);
  }
  state.leaderboardSummaryCache.set(key, { response: numericResponse, byteSize });
}

let summaryMismatchRetries = 0;

function prepareLeaderboardSummaryScope(payload = leaderboardSummaryQueryPayload()) {
  const scopeKey = leaderboardSummaryScopeKey(payload);
  if (scopeKey === state.leaderboardSummaryScopeKey) return false;
  summaryMismatchRetries = 0;
  state.leaderboardSummaryRequestVersion += 1;
  state.leaderboardSummaryScopeKey = scopeKey;
  state.leaderboardSummaryRequestKey = null;
  state.leaderboardSummaryRequestPromise = null;
  state.leaderboardSummary = null;
  state.leaderboardSummaryError = null;
  state.leaderboardSummaryLoading = true;
  return true;
}

function renderCatalogComparison({ preserveInteractive = false } = {}) {
  if (!document.getElementById("comparison")) return;
  if (document.getElementById("leaderboard-summary")) {
    renderComparisonPanels({
      refreshDetail: false,
      preserveInteractive,
      ifChanged: preserveInteractive,
    });
  } else {
    renderComparison();
  }
}

async function loadLeaderboardSummary() {
  const payload = leaderboardSummaryQueryPayload();
  const scopeChanged = prepareLeaderboardSummaryScope(payload);
  const expectedGeneration = Number(state.catalogPage?.generation || 0);
  const key = leaderboardSummaryCacheKey(payload, expectedGeneration);
  const cached = state.leaderboardSummaryCache.get(key);
  if (cached) {
    state.leaderboardSummaryCache.delete(key);
    state.leaderboardSummaryCache.set(key, cached);
    state.leaderboardSummary = { ...cached.response, metric_descriptions: state.catalogPage.metric_descriptions, metric_revision: state.catalogPage.metric_revision, metric_diagnostics: state.catalogPage.metric_diagnostics };
    state.leaderboardSummaryError = null;
    state.leaderboardSummaryLoading = false;
    return state.leaderboardSummary;
  }
  if (
    state.leaderboardSummaryLoading
    && state.leaderboardSummaryRequestKey === key
    && state.leaderboardSummaryRequestPromise
  ) return state.leaderboardSummaryRequestPromise;

  const revision = state.leaderboardSummaryRequestVersion + 1;
  state.leaderboardSummaryRequestVersion = revision;
  state.leaderboardSummaryRequestKey = key;
  const retainPreviousSummary = !scopeChanged
    && Boolean(state.leaderboardSummary?.summary)
    && Number(state.leaderboardSummary?.generation || 0) > 0;
  if (!retainPreviousSummary) {
    state.leaderboardSummary = null;
  }
  state.leaderboardSummaryError = null;
  state.leaderboardSummaryLoading = true;
  const request = (async () => {
    try {
      const response = await serveApi("/api/catalog-summaries", {
        method: "POST",
        body: payload,
      });
      const currentPayload = leaderboardSummaryQueryPayload();
      const currentKey = leaderboardSummaryCacheKey(
        currentPayload,
        state.catalogPage?.generation,
      );
      if (
        revision !== state.leaderboardSummaryRequestVersion
        || key !== currentKey
      ) return null;
      if (Number(response?.generation || 0) !== expectedGeneration || (response.job_visibility_revision || "") !== (state.catalogPage?.job_visibility_revision || "")) {
        if (!retainPreviousSummary) {
          state.leaderboardSummaryError = "Catalog generation changed while loading the summary";
        }
        if (summaryMismatchRetries < 2) {
          summaryMismatchRetries += 1;
          setTimeout(() => loadCatalogPage({}, { force: true, preserveInteractive: true }), 0);
        }
        return null;
      }
      summaryMismatchRetries = 0;
      cacheLeaderboardSummary(key, response);
      state.leaderboardSummary = response;
      state.leaderboardSummaryError = null;
      return response;
    } catch (error) {
      if (revision === state.leaderboardSummaryRequestVersion) {
        state.leaderboardSummary = null;
        state.leaderboardSummaryError = error?.message || String(error);
      }
      return null;
    } finally {
      if (revision === state.leaderboardSummaryRequestVersion) {
        state.leaderboardSummaryLoading = false;
        state.leaderboardSummaryRequestKey = null;
        state.leaderboardSummaryRequestPromise = null;
      }
    }
  })();
  state.leaderboardSummaryRequestPromise = request;
  return request;
}

let catalogRequestId = 0;
let catalogAbort = null;
let catalogStatusController = null;
let catalogStatusTimer = null;
let catalogStatusActive = false;
let latestCatalogStatus = null;
let catalogChecking = false;
let submittingCatalogWrite = false;
const busyCatalogOperations = new Set();
let manualCatalogOperationId = null;
let catalogReadCompleted = false;

function catalogProgressText() {
  const status = latestCatalogStatus;
  if (!status?.checking) return "";
  if (status.phase === "committing") return t("serve_index_committing", "Publishing index");
  if (status.phase === "discovering" || status.total == null) {
    return t("serve_index_discovering", "Discovering trajectories: {count} found").replace("{count}", String(status.completed || 0));
  }
  return t("serve_index_checking", "Checking trajectories: {completed}/{total}")
    .replace("{completed}", String(status.completed || 0)).replace("{total}", String(status.total));
}

function catalogPhaseText() {
  if (!latestCatalogStatus?.checking) return "";
  switch (latestCatalogStatus.phase) {
    case "discovering": return t("serve_index_discovery_phase", "Discovering trajectories");
    case "checking": return t("serve_index_check_phase", "Checking trajectories");
    case "committing": return t("serve_index_committing", "Publishing index");
    default: return "";
  }
}

function renderCatalogProgress() {
  const target = document.querySelector("[data-catalog-progress]");
  if (!target) return;
  const text = catalogProgressText();
  if (target.textContent !== text) target.textContent = text;
  target.hidden = !text;
  const phase = document.querySelector("[data-catalog-phase]");
  const phaseText = catalogPhaseText();
  if (phase && phase.textContent !== phaseText) phase.textContent = phaseText;
}

function stopCatalogStatusObservation() {
  catalogStatusActive = false;
  clearTimeout(catalogStatusTimer);
  catalogStatusController?.abort();
  catalogStatusController = null;
}

function startCatalogStatusObservation(checkingPage = false) {
  stopCatalogStatusObservation();
  catalogStatusActive = true;
  const controller = new AbortController();
  catalogStatusController = controller;
  const current = () => !controller.signal.aborted;
  let retryCheckingRead = checkingPage === true;
  async function poll() {
    if (!current()) return;
    if (busyCatalogOperations.has(manualCatalogOperationId)) { catalogStatusController = null; return; }
    try {
      const status = await serveApi("/api/catalog-status", { signal: controller.signal });
      if (!current()) return;
      retryCheckingRead = Boolean(status.checking);
      latestCatalogStatus = status;
      renderCatalogProgress();
      catalogChecking = Boolean(status.checking);
      syncCatalogWriteControls();
      if (status.error && (!status.operation_id || status.operation_id !== manualCatalogOperationId)) {
        beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:catalog-status", page: "home" }).error(status.error);
      } else if (document.querySelector('[data-action-feedback="home:catalog-status"]')) {
        beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:catalog-status", page: "home" }).clear();
      }
      const newer = catalogReadCompleted && Number(status.generation) > Number(state.catalogPage?.generation || 0);
      if (status.checking || state.catalogLoading || (newer && submittingCatalogWrite && !busyCatalogOperations.size)) {
        catalogStatusTimer = setTimeout(poll, 250);
      } else {
        catalogStatusController = null;
        if (newer && !busyCatalogOperations.has(status.operation_id)) await refreshWorkspace("catalog");
      }
    } catch (error) {
      if (!current()) return;
      if (catalogChecking && retryCheckingRead) {
        retryCheckingRead = false;
        catalogStatusTimer = setTimeout(poll, 250);
        return;
      }
      if (catalogStatusController === controller) catalogStatusController = null;
      beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:catalog-status", page: "home" }).error(error.message || String(error), {
        action: { label: t("feedback_retry", "Check again"), run: startCatalogStatusObservation },
      });
    }
  }
  return poll();
}

window.addEventListener("peval:workspace-navigate", event => {
  if (event.detail?.to !== "home") stopCatalogStatusObservation();
});
window.addEventListener("pagehide", stopCatalogStatusObservation);
function cancelHomeLocationRequests() {
  clearTimeout(state.catalogSearchTimer);
  catalogAbort?.abort();
  catalogRequestId++;
  detailRequestId++;
  state.leaderboardSummaryRequestVersion++;
  state.catalogLoading = false;
}

async function loadCatalogPage(changes = {}, options = {}) {
  if (state.catalogLoading) {
    if (!options.force && !Object.keys(changes).length) return;
    catalogAbort?.abort();
  }
  if ("flattened" in changes && Boolean(changes.flattened) !== Boolean(state.catalogQuery.flattened)) {
    state.rowSelection.clear();
  }
  state.catalogQuery = { ...state.catalogQuery, ...changes };
  if (Object.keys(changes).length) workspaceLocationChanged("home");
  state.catalogQuery.state = normalizeServeSourceMode(state.catalogQuery.state);
  state.catalogLoading = true;
  const request = ++catalogRequestId;
  const controller = new AbortController();
  catalogAbort = controller;
  const isStale = () => controller.signal.aborted || request !== catalogRequestId;
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    const wasChecking = Boolean(state.catalogPage?.checking);
    const previousGeneration = Number(state.catalogPage?.generation || 0);
    const applied = workspaceViewQueryPayload();
    state.catalogQuery.views = applied.views;
    const preserveInteractive = Boolean(options.preserveInteractive);
    if (prepareLeaderboardSummaryScope()) renderCatalogComparison({ preserveInteractive });
    const queryString = catalogQueryString(options.surface || "leaderboard");
    const page = applied.browser_views.length || listValue(applied.inline_views).length || queryString.length > 7000
      ? await serveApi("/api/catalog-queries", {
        method: "POST",
        signal: controller.signal,
        body: {
          state: state.catalogQuery.state || "active",
          page: Number(state.catalogQuery.page || 1),
          page_size: Number(state.catalogQuery.page_size || 100),
          search: state.catalogQuery.search || "",
          sort: catalogSortKey(state.catalogQuery.sort),
          direction: state.catalogQuery.direction || "desc",
          metric_scope: state.catalogQuery.metric_scope || "family",
          categories: listValue(state.catalogQuery.categories),
          tags: listValue(state.catalogQuery.tags),
          agents: listValue(state.catalogQuery.agents),
          models: listValue(state.catalogQuery.models),
          tasks: listValue(state.catalogQuery.tasks),
          jobs: listValue(state.catalogQuery.jobs),
          providers: listValue(state.catalogQuery.providers),
          datasets: listValue(state.catalogQuery.datasets),
          results: listValue(state.catalogQuery.results),
          review_comments: listValue(state.catalogQuery.review_comments),
          flattened: Boolean(state.catalogQuery.flattened), review_filters: state.catalogQuery.review_filters || {},
          ...(Object.keys(state.catalogQuery.numeric || {}).length ? { numeric: state.catalogQuery.numeric } : {}),
          ...applied,
        },
      })
      : await serveApi(`/api/catalog?${queryString}`, { signal: controller.signal });
    if (isStale()) return;
    const visibilityChanged = (state.catalogPage?.job_visibility_revision || "") !== (page.job_visibility_revision || "");
    const refreshReviews = state.catalogPage.generation !== page.generation || state.catalogPage.trial_columns_revision !== page.trial_columns_revision;
    state.catalogPage = page;
    if (refreshReviews) catalogReviewsChanged(page);
    catalogReadCompleted = true;
    if (page.effective_sort && page.effective_sort !== catalogSortKey(state.catalogQuery.sort)) {
      state.catalogQuery.sort = page.effective_sort; state.catalogQuery.direction = "desc";
      tableControls("leaderboard").sort = tableSortKey(page.effective_sort);
      workspaceLocationChanged("home");
      beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:sort", page: "home" }).error(t("metric_sort_unavailable", "The sorting metric is unavailable; restored the default sort."));
    }
    state.serveSourceMode = normalizeServeSourceMode(state.catalogQuery.state);
    state.serveSources = listValue(page.items);
    state.catalogRows = listValue(page.items).filter(row => row?.readable !== false).map(normalizeCatalogRow);
    const pageGen = Number(page.generation || 0);
    if (pageGen && pageGen !== previousGeneration) pendingResolutionGeneration = pageGen;
    let resolvedRevisions = new Map();
    if (pageGen && pendingResolutionGeneration === pageGen) {
      resolvedRevisions = await resolveCatalogSelections(controller.signal);
      if (isStale()) return;
      pendingResolutionGeneration = 0;
    }
    if (isStale()) return;
    const summaryRequest = document.getElementById("comparison")
      ? loadLeaderboardSummary()
      : Promise.resolve(null);
    void summaryRequest.then(() => {
      if (isStale()) return;
      if (document.getElementById("leaderboard-summary")) {
        renderSummaryPanel({ preserveInteractive, ifChanged: preserveInteractive });
      } else {
        renderCatalogComparison({ preserveInteractive });
      }
    });
    renderCatalogComparison({ preserveInteractive });
    catalogChecking = Boolean(page.checking || (catalogStatusActive && latestCatalogStatus?.checking));
    syncCatalogWriteControls();
    if (page.checking && catalogStatusActive && !catalogStatusController && !busyCatalogOperations.has(manualCatalogOperationId)) void startCatalogStatusObservation(true);
    if (!page.checking) {
      setServeStatus("");
      if (wasChecking || (previousGeneration && previousGeneration !== pageGen)) {
        await refreshSourceCategoryOptions();
      }
    }
    if (isStale()) return;
    if (!options.skipDetail) await ensureCatalogDetail(previousGeneration !== pageGen, controller.signal, resolvedRevisions);
    if (isStale()) return;
    if (
      !state.workspaceViewsLoaded || visibilityChanged
      || (workspaceViews().length >= 1 && Number(state.workspaceViewSummaryGeneration) !== Number(page.generation || 0))
    ) refreshWorkspaceViews();
    return page;
  } catch (error) {
    if (isStale()) return;
    if (error?.status === 409 && state.workspaceAppliedViewNames.size) {
      const appliedCount = state.workspaceAppliedViewNames.size;
      await refreshWorkspaceViews();
      if (isStale()) return;
      if (state.workspaceAppliedViewNames.size < appliedCount) {
        setTimeout(() => {
          if (isStale()) return;
          if (state.workspaceAppliedViewNames.size) loadCatalogPage({ page: 1 }, { force: true });
          else clearWorkspaceViewConditions();
        }, 0);
      }
    }
    state.leaderboardSummary = null;
    state.leaderboardSummaryLoading = false;
    state.leaderboardSummaryError = error?.message || String(error);
    renderCatalogComparison();
    if (options.throwOnError) throw error;
    setServeStatus(error.message || String(error), true);
    return null;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    if (request === catalogRequestId) state.catalogLoading = false;
  }
}

let pendingResolutionGeneration = 0;

async function resolveCatalogSelections(signal) {
  const revisionsMap = new Map();
  const selected = Array.from(new Set([...state.rowSelection, state.selectedSourceKey].filter(Boolean)));
  if (!selected.length) return revisionsMap;
  const payload = await serveApi("/api/source-key-resolutions", { method: "POST", signal, body: { source_keys: selected } });
  if (signal?.aborted) return revisionsMap;
  const revisions = payload?.revisions && typeof payload.revisions === "object" ? payload.revisions : {};
  Object.entries(revisions).forEach(([key, rev]) => {
    if (rev) revisionsMap.set(String(key), String(rev));
  });
  const present = new Set(listValue(payload?.source_keys));
  selected.forEach(key => { if (!present.has(key)) state.rowSelection.delete(key); });
  if (state.selectedSourceKey && selected.includes(state.selectedSourceKey) && !present.has(state.selectedSourceKey)) {
    closeDetailSidebar({ restoreFocus: false, render: false, locationKind: "replace" });
    state.selectedSourceKey = null;
    state.selectedArtifactRevision = null;
    state.selectedTrial = null;
  }
  return revisionsMap;
}

async function ensureCatalogDetail(generationChanged = false, signal, resolvedRevisions = new Map()) {
  if (state.homeLocationTarget.report) return;
  const sourceKey = state.homeLocationTarget.source || state.selectedSourceKey;
  const selectedRow = state.catalogRows.find(row => row.source_key === sourceKey);
  if (!sourceKey) {
    state.view = emptyServeReport();
    state.selectedTrial = null;
    if (document.getElementById("leaderboard") && document.getElementById("leaderboard-summary")) {
      state.serveReportCache[currentServeSourceMode()] = state.view;
      if (document.getElementById("report-notes")) renderReportNotes([]);
      renderDetailSidebar({ ifChanged: true });
      window.dispatchEvent(new window.Event("peval:workspace-context"));
    } else {
      render(state.view);
    }
    return;
  }
  const detailLoaded = listValue(state.view?.trajectory_meta).length > 0
    && !state.view.trajectory_meta[0]?.detail_unavailable;
  if (!generationChanged && sourceKey === state.selectedSourceKey && detailLoaded) return;
  const latestRevision = selectedRow?.artifact_revision || resolvedRevisions.get(sourceKey) || null;
  if (
    sourceKey === state.selectedSourceKey
    && detailLoaded
    && latestRevision
    && latestRevision === state.selectedArtifactRevision
  ) {
    if (selectedRow) syncViewMetaOverlay(sourceKey, selectedRow);
    renderDetailSidebar({ ifChanged: true });
    return;
  }
  await loadServeSourceReport(sourceKey, { signal });
}

async function loadServeWorkspace(options = {}) {
  const [catalog, reports] = await Promise.all([
    loadCatalogPage({}, options),
    refreshWorkspaceReports(options),
    refreshSourceCategoryOptions(),
  ]);
  if (catalog === null || reports === null) throw new Error("Workspace data is stale");
}

function catalogRowForSourceKey(sourceKey) {
  return listValue(state.catalogRows).find(row => row?.source_key === sourceKey) || null;
}

function loadedServeDetailIsCurrent(sourceKey) {
  const row = catalogRowForSourceKey(sourceKey);
  return sourceKey === state.selectedSourceKey
    && listValue(state.view?.trajectory_meta).length > 0
    && !state.view.trajectory_meta[0]?.detail_unavailable
    && (!row?.artifact_revision || row.artifact_revision === state.selectedArtifactRevision);
}

function detailStepSelection(report, trialKey, selection = {}, selected = null) {
  const root = report?.trajectory?.[0];
  const trajectory = selected || selectedTrajectoryDetail(root, report?.trajectory_meta?.[0]).trajectory;
  if (selection.stepId !== null && selection.stepId !== undefined) {
    const step = listValue(trajectory?.steps).find(item => String(item?.step_id) === String(selection.stepId));
    return step ? { trialKey, stepId: String(step.step_id) } : null;
  }
  return selection.firstUserStep ? firstUserStepSelection(trialKey, report) : null;
}

function applyServeDetailSelection(sourceKey, report, artifactRevision, selection = {}) {
  return homeDetail.transaction(() => {
    const trialKey = listValue(report?.trajectory_meta)[0]?.trial_key || null;
    const nextTrajectory = selection.trajectoryId && trialKey
      ? { trialKey, trajectoryId: selection.trajectoryId }
      : state.selectedSourceKey !== sourceKey || selection.stepId != null || selection.firstUserStep ? null : state.selectedTrajectory;
    const root = report?.trajectory?.[0];
    const entries = trajectoryFamily(root, report?.trajectory_meta?.[0]);
    const trajectory = entries.find(entry => entry.trajectory?.trajectory_id === nextTrajectory?.trajectoryId)?.trajectory || root;
    if (selection.trajectoryId && trajectory?.trajectory_id !== selection.trajectoryId) {
      throw new Error(t("shared_link_trajectory_unavailable", "Requested trajectory is unavailable"));
    }
    const selectedStep = trialKey ? detailStepSelection(report, trialKey, selection, trajectory) : null;
    if (selection.stepId != null && !selectedStep) throw new Error(t("shared_link_step_unavailable", "Requested step is unavailable"));
    state.selectedTrajectory = nextTrajectory;
    state.selectedSourceKey = sourceKey;
    state.selectedArtifactRevision = artifactRevision || null;
    state.selectedTrial = trialKey;
    if (selection.openSidebar && trialKey) {
      openDetailSidebar({
        trialKey,
        stepId: selectedStep?.stepId,
        resultKey: selection.resultKey,
        opener: selection.opener,
        openerSelector: selection.openerSelector,
        tab: selection.tab,
      });
      if (selection.tab) state.detailSidebar.tab = selection.tab;
    } else {
      state.selectedStep = selectedStep;
    }
    render(report || emptyServeReport());
    if (selection.openSidebar) homeDetail.position({ tab: state.detailSidebar.tab });
  });
}

let detailRequestId = 0;
function cancelTrialDetailRequest() { detailRequestId++; }

function selectServeDetail(sourceKey, selection = {}) {
  if (selection.signal?.aborted) return Promise.resolve();
  if (!sourceKey) { detailRequestId++; return Promise.resolve(); }
  if (selection.openSidebar) {
    requestDetailSidebarLocation({
      source: String(sourceKey),
      ...(selection.trajectoryId ? { trajectory: selection.trajectoryId } : {}),
      ...(selection.stepId != null ? { step: String(selection.stepId) } : {}),
      ...(selection.tab ? { tab: selection.tab } : {}),
    });
  }
  if (loadedServeDetailIsCurrent(sourceKey)) {
    detailRequestId += 1;
    try {
      applyServeDetailSelection(sourceKey, state.view, state.selectedArtifactRevision, selection);
      setServeStatus("");
    } catch (error) {
      setServeStatus(error.message || String(error), true);
      if (selection.throwOnError) return Promise.reject(error);
    }
    return Promise.resolve();
  }
  return loadServeSourceReport(sourceKey, selection);
}

function selectServeSource(sourceKey) {
  return selectServeDetail(sourceKey);
}

async function loadServeSourceReport(sourceKey, selection = {}) {
  if (!sourceKey) return;
  const requestId = ++detailRequestId;
  try {
    const envelope = await serveApi(`/api/sources/${encodeURIComponent(sourceKey)}`, { signal: selection.signal });
    if (selection.signal?.aborted) return;
    if (requestId !== detailRequestId) return;
    applyServeDetailSelection(sourceKey, envelope.report || emptyServeReport(), envelope.artifact_revision, selection);
    setServeStatus("");
  } catch (error) {
    if (selection.signal?.aborted || requestId !== detailRequestId) return;
    const row = catalogRowForSourceKey(sourceKey);
    if (row && selection.openSidebar && !selection.trajectoryId && selection.stepId == null && [404, 410].includes(error.status)) {
      applyServeDetailSelection(sourceKey, {
        trajectory: [{ synthetic: true, steps: [], final_metrics: {} }],
        trajectory_meta: [{ ...row, trial_key: row.artifact_trial_key || row.trial_key, detail_unavailable: true }],
        annotations: {},
      }, row.artifact_revision, selection);
    }
    setServeStatus(error.message || String(error), true);
    if (selection.throwOnError) throw error;
  }
}

function applyLeaderboardSearchMode() {
  clearTimeout(state.catalogSearchTimer);
  state.catalogQuery.search = String(state.search?.query || "");
  state.catalogQuery.page = 1;
  state.catalogSearchTimer = setTimeout(() => {
    loadCatalogPage({ page: 1, search: String(state.search?.query || "") });
  }, 150);
}

async function switchServeSourceMode(mode) {
  const nextMode = normalizeServeSourceMode(mode);
  if (nextMode === "all") return;
  state.catalogQuery.state = nextMode;
  state.catalogQuery.page = 1;
  state.serveSourceMode = nextMode;
  if (!state.homeLocationTarget.source) {
    state.selectedSourceKey = null;
    state.selectedArtifactRevision = null;
  }
  state.rowSelection.clear();
  workspaceLocationChanged("home");
  await loadCatalogPage({ state: nextMode, page: 1 });
}

function applyServeMutationPayload(payload, options = {}) {
  if (payload?.id) {
    return pollCatalogOperation(payload.id, options);
  }
  return loadCatalogPage({}, {
    force: true,
    preserveInteractive: Boolean(options.preserveInteractive),
    throwOnError: options.throwOnError,
  });
}

async function pollCatalogOperation(operationId, options = {}) {
  const feedback = options.feedback || beginFeedback("#leaderboard .leaderboard-action-row", { key: `home:operation:${operationId}`, page: "home" });
  await watchOperation(operationId, {
    feedback, showProgress: !options.discovery,
    onProgress(operation) {
      if (operation.catalog_status) {
        catalogChecking = Boolean(operation.catalog_status.checking);
        latestCatalogStatus = operation.catalog_status;
        if (catalogStatusActive) renderCatalogProgress();
      }
    },
    onBusy(busy) {
      if (busy) busyCatalogOperations.add(operationId);
      else busyCatalogOperations.delete(operationId);
      syncCatalogWriteControls();
      if (options.discovery && !busy && catalogStatusActive) void startCatalogStatusObservation();
    },
    async onComplete(operation) {
      if (operation.kind === "source-discovery") {
        if (latestCatalogStatus?.operation_id === operationId) latestCatalogStatus = { ...latestCatalogStatus, checking: false };
        await refreshWorkspace("catalog");
        return;
      }
      const successfulIndexes = new Set(listValue(operation.successes).map(item => Number(item.index)));
      listValue(options.sourceKeys).forEach((key, index) => { if (successfulIndexes.has(index)) state.rowSelection.delete(key); });
      if (!await loadCatalogPage({}, { force: true })) throw new Error(t("feedback_unknown", "The operation result is temporarily unavailable"));
      await refreshSourceCategoryOptions();
    },
  });
}
function syncCatalogWriteControls() {
  const busy = catalogChecking || submittingCatalogWrite || busyCatalogOperations.size > 0;
  if (busy !== Boolean(state.workspaceWriteBusy)) setWorkspaceWriteControlsDisabled(busy);
}

async function submitCatalogWrite(path, body, options = {}) {
  submittingCatalogWrite = true;
  syncCatalogWriteControls();
  try {
    const payload = await serveApi(path, { method: "POST", body });
    if (options.discovery) manualCatalogOperationId = payload?.id || null;
    await applyServeMutationPayload(payload, options);
    if (options.discovery && !payload?.id) await refreshSourceCategoryOptions();
  } finally {
    submittingCatalogWrite = false;
    syncCatalogWriteControls();
  }
}

function setWorkspaceWriteControlsDisabled(disabled, root = document) {
  state.workspaceWriteBusy = Boolean(disabled);
  root.querySelectorAll("[data-catalog-refresh],[data-source-add-form] button[type=submit],[data-harbor-add-mount],[data-harbor-remove-mounts],[data-source-state-action],[data-source-delete-action],[data-source-refresh-action]").forEach(control => {
    if (disabled) {
      if (!Object.prototype.hasOwnProperty.call(control.dataset, "busyPreviousDisabled")) {
        control.dataset.busyPreviousDisabled = control.disabled ? "true" : "false";
      }
      control.disabled = true;
      control.setAttribute("aria-busy", "true");
      return;
    }
    if (Object.prototype.hasOwnProperty.call(control.dataset, "busyPreviousDisabled")) {
      control.disabled = control.dataset.busyPreviousDisabled === "true";
      delete control.dataset.busyPreviousDisabled;
    }
    control.removeAttribute("aria-busy");
  });
}

async function refreshServeSourcesFromServer() {
  if (!adminMode() || state.workspaceWriteBusy) return;
  const feedback = beginFeedback("#leaderboard [data-leaderboard-status]", { page: "home", key: "home:rescan", compact: true, errorTarget: "#leaderboard .leaderboard-action-row" });
  feedback.pending(t("serve_index_check_phase", "Checking trajectories"));
  try {
    await submitCatalogWrite("/api/source-discovery-operations", {}, { feedback, discovery: true });
  } catch (error) {
    feedback.set(error.message || String(error), true);
  }
}


function exportCurrentScope(kind) {
  const applied = workspaceViewQueryPayload();
  if (kind === "xlsx") {
    serveDownload("xlsx", {
      kind: "xlsx",
      review_columns: displayLeaderboardColumns().map(c => c.key).filter(reviewColumnKey),
      query: { ...state.catalogQuery, ...applied, sort: catalogSortKey(state.catalogQuery.sort), page: undefined, page_size: undefined }
    });
    return;
  }
  const keys = state.rowSelection.size
    ? Array.from(state.rowSelection)
    : state.catalogRows.map(row => row.source_key).filter(Boolean);
  if (keys.length > 100) {
    beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:export", page: "home" }).error(t("serve_export_cell_limit", "JSON export is limited to 100 cells"));
    return;
  }
  serveDownload(kind, { kind, source_keys: keys, query: { ...state.catalogQuery, ...applied, metric_scope: state.catalogQuery.metric_scope || "family" } });
}

function exportLeaderboardSummary() {
  if (!Number(state.catalogPage?.total || 0)) return;
  const { group_by: _groupBy, ...query } = leaderboardSummaryQueryPayload();
  const filters = tableControls("leaderboard-summary").filters;
  return serveDownload("summary_xlsx", {
    kind: "summary_xlsx",
    summary: {
      scope: "leaderboard",
      query,
      group_by: state.leaderboardSummaryGroupBy,
      statistic: state.leaderboardSummaryStatistic,
      metrics: selectedMetricIds(state),
      ...(Object.keys(filters).length ? { aggregate_filters: { leaderboard: filters } } : {}),
      comparison_groups: state.leaderboardSummaryComparisonGroups
    }
  }, "peval-leaderboard-summary.xlsx");
}

async function serveDownload(kind, body, requestedFilename = "") {
  const feedback = beginFeedback("#leaderboard .leaderboard-action-row", { page: "home", key: "home:export" });
  try {
    const response = await fetch("/api/exports", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin"
    });
    if (!response.ok) {
      reloadExpiredAdminSession(response);
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload?.detail || payload?.title || response.statusText);
    }
    const blob = await response.blob();
    const serverFilename = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1];
    const filename = serverFilename || requestedFilename || (kind === "xlsx" ? "peval-leaderboard.xlsx" : "peval-report.json");
    downloadBlob(filename, blob.type || "application/octet-stream", blob);
    feedback.success();
  } catch (error) {
    feedback.set(error.message || String(error), true);
  }
}
export {
  cancelTrialDetailRequest,
  cancelHomeLocationRequests,
  applyLeaderboardSearchMode,
  applyServeDetailSelection,
  applyServeMutationPayload,
  bindLeaderboardCatalogControls,
  catalogPageEnd,
  catalogPageLabel,
  catalogQueryString,
  catalogRowForSourceKey,
  catalogSortKey,
  catalogStepOutline,
  detailStepSelection,
  ensureCatalogDetail,
  exportCurrentScope,
  exportLeaderboardSummary,
  filterOptions,
  leaderboardConditionsAreDefault,
  leaderboardRows,
  loadServeWorkspace,
  loadCatalogPage,
  loadLeaderboardSummary,
  loadServeSourceReport,
  loadedServeDetailIsCurrent,
  manageReviewColumn, metaFor,
  normalizeCatalogRow,
  pollCatalogOperation,
  startCatalogStatusObservation,
  stopCatalogStatusObservation,
  refreshServeSourcesFromServer,
  renderLeaderboardPanelControls,
  renderLeaderboardSearchControls,
  reportRows,
  requestCatalogFacets,
  requestCatalogSort,
  refreshSourceCategoryOptions,
  resolveCatalogSelections,
  rowAnalysisCount,
  selectServeDetail,
  selectServeSource,
  serveDownload,
  setWorkspaceWriteControlsDisabled,
  submitCatalogWrite,
  sourceForTrialIndex,
  sourceForTrialKey,
  sourceKeyForTrialKey,
  switchServeSourceMode,
  syncSelectionWithVisibleRows,
  trajectoryFor,
  trialIndexFor,
  trialKeyForServeSource,
  visibleSelectedSourceKeys,
};
