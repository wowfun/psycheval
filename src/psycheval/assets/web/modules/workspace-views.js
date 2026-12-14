import { formatNumericExpression, numericDisplayUnit } from "./numeric-filter.js";
import { metricDefinitions } from "./metric-presentation.js";
import { groupLabel, groupingLabel, fieldLabel } from "./summary-dimensions.js";
import { VIEW_GROUPS, validGroupBy, normalizeViewFilterValues } from "../app/workspace-view-contract.js";
import { createCloseButton } from "./shared.js";
import { beginFeedback } from "./action-feedback.js";
import { offerRefresh } from "./operation-feedback.js";
import { $, RENDER_OPTIONS, adminMode, closeOpenSubmenus, esc, fmtNum, listValue, normalizeServeSourceMode, state, statusLabel, t } from "./runtime.js";
import { applyDataTableControls, bindDataTableControls, bindTableRowActivation, renderDataTable, selectionColumn, tableControls, releaseTableControls } from "./data-tables.js";
import { renderLeaderboardSummaryTable, filteredMetricGroups, summaryFilterNotice, leaderboardSummaryDefinitions, leaderboardSummaryGroupHeading, leaderboardSummaryGroupUnit, leaderboardSummaryStatistics, leaderboardSummaryValue, summaryNumber, visibleLeaderboardSummaryDefinitions } from "./leaderboard-summary.js";
import { serveApi } from "./serve-effects.js";
import { loadCatalogPage, serveDownload } from "./serve-catalog.js";
import { closeModalSurface, openModalSurface } from "./modal-surfaces.js";
import { renderMarkdown } from "./markdown.js";
import { createSidebarController } from "./sidebar.js";
import { createWorkspaceViewRepository, validateViewName } from "./workspace-view-repository.js";
import { commentStatusLabel } from "./comments-ui.js";

let liveWorkspaceViewRepository = null;
let workspaceViewController = null;
let workspaceViewOpenOptions = null;

function workspaceViewSurface() {
  if (!workspaceViewController) {
    workspaceViewController = createSidebarController({
      id: "workspace-views",
      side: "right",
      root: () => $("workspace-views"),
      bodyClass: "workspace-views-open",
      cssVariable: "--workspace-views-width",
      workspaceId: RENDER_OPTIONS?.workspace_id || "default",
      minWidth: 360,
      minWorkspaceWidth: 360,
      defaultWidth: width => Math.min(760, Math.max(620, width * 0.44)),
      resizeLabel: t("workspace_views_resize", "Resize Saved Views sidebar"),
      onRequestClose: options => closeWorkspaceViewRail({
        restoreFocus: options.restoreFocus,
        render: options.reason === "dismiss",
      }),
    });
  }
  return workspaceViewController;
}

function browserStorageAdapter() {
  try {
    return globalThis.localStorage || globalThis.window?.localStorage;
  } catch (error) {
    return {
      getItem() { throw error; },
      setItem() { throw error; },
    };
  }
}

function workspaceViewRepository() {
  if (!liveWorkspaceViewRepository) {
    liveWorkspaceViewRepository = createWorkspaceViewRepository({
      workspaceId: RENDER_OPTIONS?.workspace_id || "default",
      storage: browserStorageAdapter(),
      request: serveApi,
    });
  }
  return liveWorkspaceViewRepository;
}

function workspaceViews() {
  return listValue(state.workspaceViews)
    .filter(view => view && typeof view.name === "string" && view.name.trim())
    .map(view => ({
      ...view,
      name: String(view.name),
      origin: view.origin === "browser" ? "browser" : "server",
      id: String(view.id || `${view.origin === "browser" ? "browser" : "server"}:${view.name}`),
      filters: workspaceViewFilters(view.filters),
      notes: typeof view.notes === "string" ? view.notes : "",
    }))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: "base" }));
}

function workspaceViewFilters(value) {
  const filters = value && typeof value === "object" ? value : {};
  return {
    state: normalizeServeSourceMode(filters.state),
    ...(Object.keys(filters.review_filters || {}).length ? { review_filters: filters.review_filters } : {}),
    ...(filters.numeric ? { numeric: filters.numeric } : {}),
    search: typeof filters.search === "string" ? filters.search : "",
    categories: normalizeViewFilterValues(listValue(filters.categories).map(String)),
    tags: normalizeViewFilterValues(listValue(filters.tags).map(String)),
    agents: normalizeViewFilterValues(listValue(filters.agents).map(String)),
    models: normalizeViewFilterValues(listValue(filters.models).map(String)),
    tasks: normalizeViewFilterValues(listValue(filters.tasks).map(String)),
    jobs: normalizeViewFilterValues(listValue(filters.jobs).map(String)),
    providers: normalizeViewFilterValues(listValue(filters.providers).map(String)),
    results: normalizeViewFilterValues(listValue(filters.results).map(String)),
    review_comments: normalizeViewFilterValues(listValue(filters.review_comments).map(String)),
  };
}

function workspaceViewForName(name) {
  return workspaceViews().find(view => view.name === String(name || "")) || null;
}

function workspaceViewForId(id) {
  return workspaceViews().find(view => view.id === String(id || "")) || null;
}

function workspaceViewSummaryForName(name) {
  return listValue(state.workspaceViewSummaries).find(view => view?.name === name) || null;
}

function workspaceViewColumns() {
  const navigateAttrs = view => `data-view-navigate="${esc(view.id)}"`;
  const edit = (field, options = {}) => view => (view.origin === "browser" || adminMode()) ? {
    value: view => workspaceViewEditValue(view, field),
    validateFill: field === "name" ? validateViewName : undefined,
    unique: field === "name", occupied: () => workspaceViews().map(item => item.name),
    commitFill: changes => fillWorkspaceViews(changes, field),
    commit: (view, value) => commitWorkspaceViewCellEdit(view, field, value),
    ...options,
  } : undefined;
  const columns = [
    { key: "name", label: t("view_name", "Name"), valueType: "text", value: view => view.name, html: view => `<strong>${esc(view.name)}</strong>${view.origin === "browser" ? `<span class="workspace-view-local-badge">${esc(t("view_local", "Local"))}</span>` : ""}`, cellAttrs: navigateAttrs, edit: edit("name") },
    { key: "categories", label: t("category", "Category"), valueType: "scalar-list", filterable: true, filterValues: view => view.filters.categories, value: view => view.filters.categories.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.categories), cellAttrs: navigateAttrs, edit: edit("categories", { suggestions: workspaceViewCategorySuggestions }) },
    { key: "tags", label: t("tags", "Tags"), valueType: "list", filterable: true, filterValues: view => view.filters.tags, value: view => view.filters.tags.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.tags), cellAttrs: navigateAttrs, edit: edit("tags", { suggestions: workspaceViewTagSuggestions }) },
    { key: "models", label: t("model", "Models"), valueType: "list", filterable: true, filterValues: view => view.filters.models, value: view => view.filters.models.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.models), cellAttrs: navigateAttrs, edit: edit("models", { suggestions: workspaceViewModelSuggestions }) },
    { key: "tasks", label: t("task", "Task"), valueType: "list", filterable: true, filterValues: view => view.filters.tasks, value: view => view.filters.tasks.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.tasks), cellAttrs: navigateAttrs, edit: edit("tasks", { suggestions: workspaceViewTaskSuggestions }) },
    { key: "jobs", label: t("job", "Job"), valueType: "list", filterable: true, filterValues: view => view.filters.jobs, value: view => view.filters.jobs.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.jobs), cellAttrs: navigateAttrs, edit: edit("jobs", { suggestions: workspaceViewJobSuggestions }) },
    { key: "providers", label: t("provider", "Provider"), valueType: "list", filterable: true, filterValues: view => view.filters.providers, value: view => view.filters.providers.join(", ") || "-", html: view => renderWorkspaceViewValueList(view.filters.providers), cellAttrs: navigateAttrs, edit: edit("providers", { suggestions: workspaceViewProviderSuggestions }) },
    { key: "group_by", label: t("summary_group_by", "Group by"), valueType: "list", filterable: true, filterValues: view => view.group_by, filterLabel: fieldLabel, value: view => groupingLabel(view.group_by), cellAttrs: navigateAttrs, edit: edit("group_by", { suggestions: () => Array.from(VIEW_GROUPS), allowCustom: false }) },
    { key: "other_conditions", label: t("view_other_conditions", "Other conditions"), valueType: "yaml", value: view => workspaceViewOtherConditionsLabel(view), fullText: workspaceViewOtherConditionsYaml, html: view => `<span class="workspace-view-config-preview">${esc(workspaceViewOtherConditionsLabel(view))}</span>`, cellAttrs: navigateAttrs, edit: edit("other_conditions") },
    { key: "notes", label: t("view_notes", "Notes"), valueType: "markdown", value: view => view.notes || "-", fullText: view => view.notes || "", html: view => `<span>${esc(String(view.notes || "").replace(/\s+/g, " ").trim() || "-")}</span>`, className: "workspace-view-notes-cell", cellAttrs: navigateAttrs, edit: edit("notes") },
  ];
  return [
    selectionColumn({
      selectionKey: view => view?.id || "",
      selectionSet: () => state.workspaceViewSelection,
      rowAriaLabel: id => workspaceViewMessage("select_view", "Select {name}", { name: workspaceViewForId(id)?.name || id }),
    }),
    ...columns,
  ];
}

function workspaceViewRows() {
  const views = workspaceViews();
  return applyDataTableControls("workspace-views", views, workspaceViewColumns());
}

function renderWorkspaceViewValueList(values) {
  const items = listValue(values);
  return items.length
    ? `<span class="source-tag-list">${items.map(value => `<span class="source-tag-chip">${esc(value)}</span>`).join("")}</span>`
    : `<span class="muted">-</span>`;
}

function workspaceViewTagSuggestions() {
  return workspaceViews().flatMap(view => view.filters.tags);
}

function workspaceViewCategorySuggestions() {
  return workspaceViews().flatMap(view => view.filters.categories);
}

function workspaceViewModelSuggestions() {
  return workspaceViews().flatMap(view => view.filters.models);
}
function workspaceViewTaskSuggestions() {
  return workspaceViews().flatMap(view => view.filters.tasks);
}
function workspaceViewJobSuggestions() {
  return workspaceViews().flatMap(view => view.filters.jobs);
}
function workspaceViewProviderSuggestions() {
  return workspaceViews().flatMap(view => view.filters.providers);
}

function workspaceViewEditValue(view, field) {
  if (field === "name") return view.name;
  if (["categories", "tags", "models", "tasks", "jobs", "providers"].includes(field)) return view.filters[field];
  if (field === "group_by") return view.group_by;
  if (field === "other_conditions") return workspaceViewOtherConditionsYaml(view);
  return view.notes;
}

function workspaceViewMessage(key, fallback, values = {}) {
  let message = String(t(key, fallback));
  Object.entries(values).forEach(([name, value]) => {
    message = message.replaceAll(`{${name}}`, String(value));
  });
  return message;
}

function saveViewDisabledReason() {
  if (state.workspaceAppliedViewNames.size > 0 || state.sharedViewSnapshots.length > 0) return t("clear_conditions_before_saving_view", "Clear applied views before saving a new view.");
  return state.workspaceViewsLoaded ? "" : t("view_directory_required", "Load Saved Views before saving.");
}

function renderWorkspaceViewControls() {
  const hasViews = workspaceViews().length > 0;
  const visibility = `<label class="toolbar-menu-check"><input type="checkbox" data-workspace-views-toggle ${hasViews && !state.workspaceViewsClosed ? "checked" : ""} ${hasViews ? "" : `disabled title="${esc(t("no_saved_views", "No saved views yet"))}"`}><span>${esc(t("show_saved_views", "Show saved views"))}</span></label>`;
  const reason = saveViewDisabledReason();
  const save = `<button type="button" class="action-button" data-view-save ${reason ? `disabled title="${esc(reason)}"` : ""}>${esc(t("save_view", "Save view"))}</button>`;
  return `<div class="workspace-view-controls" data-workspace-view-control>${save}${visibility}</div>`;
}

function bindWorkspaceViewControls(target) {
  if (!target?.querySelectorAll) return;
  const table = target.querySelector('[data-table-id="workspace-views"]');
  target.querySelectorAll("[data-clear-summary-filters]").forEach(button => button.addEventListener("click", () => {
    const id = button.closest("[data-workspace-view]").dataset.workspaceView;
    tableControls("view-summary:" + encodeURIComponent(id)).filters = {};
    renderWorkspaceViewRail();
  }));
  target.querySelectorAll('[data-table-id^="view-summary:"]').forEach(node => bindDataTableControls(node.closest("[data-workspace-view]"), { tableId: node.dataset.tableId, onChange: renderWorkspaceViewRail }));
  if (table) bindDataTableControls(table, {
    tableId: "workspace-views",
    columns: workspaceViewColumns(),
    rows: workspaceViewRows(),
    rowKey: view => view.id,
    onChange: renderWorkspaceViewRail,
    onSelectionChange: renderWorkspaceViewRail,
  });
  target.querySelectorAll("[data-view-save]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      openWorkspaceViewSaveDialog(button.closest(".toolbar-menu")?.querySelector("summary") || button);
    });
  });
  target.querySelectorAll("[data-workspace-views-toggle]").forEach(input => {
    input.addEventListener("change", () => {
      const menu = input.closest(".toolbar-menu");
      if (menu) menu.open = false;
      if (input.checked) openWorkspaceViewRail(menu?.querySelector("summary") || input);
      else closeWorkspaceViewRail();
    });
  });
  target.querySelectorAll("[data-view-apply-selected]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      applySelectedWorkspaceViews();
    });
  });
  target.querySelectorAll("[data-view-delete-selected]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      deleteSelectedWorkspaceViews();
    });
  });
  target.querySelectorAll("[data-view-export-selected]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      exportSelectedWorkspaceViews();
    });
  });
  target.querySelectorAll("[data-view-navigate]").forEach(cell => {
    bindTableRowActivation(cell, () => navigateToWorkspaceView(cell.dataset.viewNavigate));
  });
  target.querySelectorAll("[data-view-table-toggle]").forEach(button => {
    button.addEventListener("click", () => toggleWorkspaceViewTable(button.dataset.viewTableToggle));
  });
}

function bindWorkspaceViewDialog() {
  const dialog = document.querySelector?.("[data-view-save-dialog]");
  if (!dialog || dialog.dataset?.bound === "true") return;
  if (dialog.dataset) dialog.dataset.bound = "true";
  dialog.querySelectorAll?.("[data-view-save-cancel]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      closeWorkspaceViewSaveDialog();
    });
  });
  dialog.querySelector?.("[data-view-save-form]")?.addEventListener("submit", event => {
    event.preventDefault();
    saveWorkspaceView(dialog);
  });
}

function openWorkspaceViewSaveDialog(opener) {
  if (state.workspaceAppliedViewNames.size) {
    beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:view-save-guard", page: "home" }).error(t("clear_conditions_before_saving_view", "Clear applied views before saving a new view."));
    return;
  }
  const dialog = document.querySelector?.("[data-view-save-dialog]");
  if (!dialog) return;
  bindWorkspaceViewDialog();
  const nameInput = dialog.querySelector?.("[data-view-name-input]");
  openModalSurface(dialog, {
    opener,
    bodyClass: "view-save-open",
    focusTarget: nameInput,
    onRequestClose: closeWorkspaceViewSaveDialog,
  });
  if (nameInput) {
    nameInput.value = workspaceViewDefaultName();
  }
  const notesInput = dialog.querySelector?.("[data-view-notes-input]");
  if (notesInput) notesInput.value = "";
  const workspaceLocation = dialog.querySelector?.('[name="view_location"][value="workspace"]');
  const browserLocation = dialog.querySelector?.('[name="view_location"][value="browser"]');
  if (adminMode() && workspaceLocation) workspaceLocation.checked = true;
  else if (browserLocation) browserLocation.checked = true;
  beginFeedback(dialog.querySelector("form") || dialog, { key: "home:view-save", page: "home" }).clear();
  renderWorkspaceViewCurrentConfiguration(dialog);
}

function workspaceViewDefaultName(filters = currentWorkspaceViewFilters(), groupBy = state.leaderboardSummaryGroupBy) {
  const suffix = ` - ${groupBy.join(" + ") || "overall"}`;
  const prefix = listValue(filters?.tags).length ? listValue(filters.tags).join(",") : "All";
  const maximumPrefixLength = Math.max(0, 120 - suffix.length);
  const truncated = prefix.length > maximumPrefixLength ? prefix.slice(0, maximumPrefixLength).replace(/[,\s]+$/g, "") : prefix;
  return `${truncated || "All"}${suffix}`.slice(-120);
}

function closeWorkspaceViewSaveDialog(options = {}) {
  const dialog = document.querySelector?.("[data-view-save-dialog]");
  return closeModalSurface(dialog, options);
}

function currentWorkspaceViewFilters() {
  const query = state.catalogQuery || {};
  return workspaceViewFilters({
    state: query.state,
    search: query.search,
    numeric: query.numeric,
    review_filters: Object.fromEntries(Object.entries(query.review_filters || {}).map(([key, values]) =>
      [query.flattened && key === "result_comments" ? "item_comments" : key, values])),
    categories: query.categories,
    tags: query.tags,
    agents: query.agents,
    models: query.models,
    tasks: query.tasks,
    jobs: query.jobs,
    providers: query.providers,
    results: query.results,
    review_comments: query.review_comments,
  });
}

function reviewAndNumericConditions(filters) {
  const columns = state.catalogPage?.trial_columns || [];
  const metrics = metricDefinitions(state);
  const fields = Object.entries(filters.numeric || {}).map(([key, condition]) => {
    const metric = metrics.find(item => (item.column_key || item.key) === key);
    const unit = numericDisplayUnit(metric?.unit);
    const name = metric?.label || key;
    return [unit.label ? `${name} (${unit.label})` : name, formatNumericExpression(condition, unit.power)];
  });
  for (const [key, values] of Object.entries(filters.review_filters || {})) {
    if (key === "result_comments" || key === "item_comments") {
      const label = key === "item_comments" ? t("scoring_comments", "Scoring comments") : t("result_comment_count", "Result comment count");
      fields.push([label, values.map(commentStatusLabel).join(", ")]);
    } else {
      const column = columns.find(column => key === column.granularity + ":" + column.id);
      const granularity = column?.granularity === "item" ? t("scoring_item", "Scoring item") : t("trial", "Trial");
      fields.push([column ? column.key + " · " + granularity : key, values.join(", ")]);
    }
  }
  return fields;
}

function renderWorkspaceViewCurrentConfiguration(dialog) {
  const target = dialog?.querySelector?.("[data-view-current-configuration]");
  if (!target) return;
  const filters = currentWorkspaceViewFilters();
  const fields = [];
  if (filters.state !== "active") fields.push([t("source", "Source"), workspaceViewStateLabel(filters.state)]);
  if (filters.search) fields.push([t("search_sessions", "Search sessions"), filters.search]);
  if (filters.categories.length) fields.push([t("category", "Category"), filters.categories.join(", ")]);
  if (filters.tags.length) fields.push([t("tags", "Tags"), filters.tags.join(", ")]);
  if (filters.agents.length) fields.push([t("agent", "Agent"), filters.agents.join(", ")]);
  if (filters.models.length) fields.push([t("model", "Model"), filters.models.join(", ")]);
  if (filters.tasks.length) fields.push([t("task", "Task"), filters.tasks.join(", ")]);
  if (filters.jobs.length) fields.push([t("job", "Job"), filters.jobs.join(", ")]);
  if (filters.providers.length) fields.push([t("provider", "Provider"), filters.providers.join(", ")]);
  if (filters.results.length) fields.push([t("result", "Result"), filters.results.map(statusLabel).join(", ")]);
  if (filters.review_comments.length) fields.push([t("comments", "Comments"), filters.review_comments.map(commentStatusLabel).join(", ")]);
  fields.push(...reviewAndNumericConditions(filters));
  fields.push([t("summary_group_by", "Group by"), groupingLabel(state.leaderboardSummaryGroupBy)]);
  target.innerHTML = fields.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join("");
}

function workspaceViewStateLabel(stateValue) {
  if (stateValue === "archived") return t("serve_archived", "archived");
  if (stateValue === "all") return t("serve_all_sessions", "All sessions");
  return t("serve_active", "active");
}

function workspaceViewFilterConfig(filters = currentWorkspaceViewFilters()) {
  const compact = {};
  if (filters.state !== "active") compact.state = filters.state;
  if (filters.search) compact.search = filters.search;
  if (filters.categories.length) compact.categories = [...filters.categories];
  if (filters.tags.length) compact.tags = [...filters.tags];
  if (filters.agents.length) compact.agents = [...filters.agents];
  if (filters.models.length) compact.models = [...filters.models];
  if (filters.tasks.length) compact.tasks = [...filters.tasks];
  if (filters.jobs.length) compact.jobs = [...filters.jobs];
  if (filters.providers.length) compact.providers = [...filters.providers];
  if (filters.results.length) compact.results = [...filters.results];
  if (Object.keys(filters.review_filters || {}).length) compact.review_filters = filters.review_filters;
  if (Object.keys(filters.numeric || {}).length) compact.numeric = filters.numeric;
  if (filters.review_comments.length) compact.review_comments = [...filters.review_comments];
  return compact;
}

async function saveWorkspaceView(dialog) {
  if (dialog.dataset.saving === "true") return;
  const name = String(dialog.querySelector?.("[data-view-name-input]")?.value || "").trim();
  const notes = String(dialog.querySelector?.("[data-view-notes-input]")?.value || "");
  const requestedLocation = String(dialog.querySelector?.('[name="view_location"]:checked')?.value || "browser");
  const location = adminMode() && requestedLocation === "workspace" ? "workspace" : "browser";
  const payload = {
    name,
    filters: workspaceViewFilterConfig(),
    group_by: state.leaderboardSummaryGroupBy,
    notes,
  };
  const feedback = beginFeedback(dialog.querySelector("form") || dialog, { page: "home", key: "home:view-save" });
  let saved = false;
  dialog.dataset.saving = "true";
  dialog.setAttribute("aria-busy", "true");
  const buttonStates = [...dialog.querySelectorAll("button")].map(button => [button, button.disabled]);
  buttonStates.forEach(([button]) => { button.disabled = true; });
  try {
    const repository = workspaceViewRepository();
    if (!repository) { feedback.clear(); return; }
    try {
      await repository.save(payload, { location, overwrite: false });
    } catch (error) {
      if (!String(error?.message || error).includes("already exists")) throw error;
      const prompt = workspaceViewMessage("view_overwrite_confirm", "Replace the saved view {name}?", { name });
      if (typeof window.confirm === "function" && !window.confirm(prompt)) { feedback.clear(); return; }
      await repository.save(payload, { location, overwrite: true });
    }
    saved = true;
    state.workspaceViews = repository.list();
    state.workspaceViewSummaries = [];
    state.workspaceViewsLoaded = true;
    state.workspaceViewsRefreshVersion += 1;
    renderWorkspaceViewRail();
    closeWorkspaceViewSaveDialog();
    await refreshSavedWorkspaceViews();
    feedback.clear();
    beginFeedback("#workspace-views", { key: "home:view-saved", page: "home" }).success(t("view_saved", "View saved"));
  } catch (error) {
    if (!saved) feedback.error(error);
    else {
      feedback.clear();
      const refreshFeedback = beginFeedback("#workspace-views", { key: "home:view-refresh", page: "home" });
      offerRefresh(refreshFeedback, error, refreshSavedWorkspaceViews);
    }
  } finally {
    delete dialog.dataset.saving;
    dialog.removeAttribute("aria-busy");
    buttonStates.forEach(([button, disabled]) => { button.disabled = disabled; });
  }
}

async function refreshWorkspaceViews() {
  const feedback = beginFeedback("#workspace-views", { key: "home:views:load", page: "home" });
  const error = await refreshWorkspaceViewData();
  if (error) feedback.error(error);
  else feedback.clear();
  return error;
}

async function refreshWorkspaceViewData() {
  state.workspaceViewsRefreshQueued = true;
  if (state.workspaceViewsRefreshPromise) return state.workspaceViewsRefreshPromise;
  state.workspaceViewsLoading = true;
  state.workspaceViewsRefreshPromise = (async () => {
    let refreshError = null;
    while (state.workspaceViewsRefreshQueued) {
      refreshError = null;
      state.workspaceViewsRefreshQueued = false;
      const revision = state.workspaceViewsRefreshVersion;
      try {
        const repository = workspaceViewRepository();
        const views = repository ? await repository.refresh() : workspaceViews();
        if (revision !== state.workspaceViewsRefreshVersion) {
          state.workspaceViewsRefreshQueued = true;
          continue;
        }
        let summaries = [];
        let generation = Number(state.catalogPage?.generation || 0);
        if (views.length) {
          const serverCount = views.filter(view => view.origin === "server").length;
          const browserIds = views.filter(view => view.origin === "browser").map(view => view.id);
          const [serverSummary, browserSummary] = await Promise.all([
            serverCount ? serveApi("/api/view-summaries") : Promise.resolve({ views: [] }),
            browserIds.length ? serveApi("/api/view-summaries", {
              method: "POST",
              body: { browser_views: repository.queryPayload(browserIds).browser_views },
            }) : Promise.resolve({ views: [] }),
          ]);
          if (revision !== state.workspaceViewsRefreshVersion) {
            state.workspaceViewsRefreshQueued = true;
            continue;
          }
          summaries = [...listValue(serverSummary?.views), ...listValue(browserSummary?.views)];
          generation = Number(serverSummary?.generation || browserSummary?.generation || 0);
        }
        state.workspaceViews = views;
        state.workspaceViewSummaries = summaries;
        state.workspaceViewsLoaded = true;
        state.workspaceViewSummaryGeneration = generation;
        // Navigation may have changed the selection while these reads were pending.
        const appliedBefore = new Set(state.workspaceAppliedViewNames);
        pruneWorkspaceViewState();
        renderWorkspaceViewRail();
        if (Array.from(appliedBefore).some(id => !state.workspaceAppliedViewNames.has(id))) {
          if (state.workspaceAppliedViewNames.size) await reloadAppliedWorkspaceViews();
          else await clearWorkspaceViewConditions();
        }
      } catch (error) {
        refreshError = error;
        if (revision === state.workspaceViewsRefreshVersion) {
          const repository = workspaceViewRepository();
          state.workspaceViews = repository?.list() || [];
          state.workspaceViewsLoaded = Boolean(repository?.ready());
          const appliedBefore = new Set(state.workspaceAppliedViewNames);
          pruneWorkspaceViewState();
          renderWorkspaceViewRail();
          if (Array.from(appliedBefore).some(id => !state.workspaceAppliedViewNames.has(id))) {
            if (state.workspaceAppliedViewNames.size) await reloadAppliedWorkspaceViews();
            else await clearWorkspaceViewConditions();
          }
        }
      }
    }
    return refreshError;
  })().finally(() => {
    state.workspaceViewsLoading = false;
    state.workspaceViewsRefreshPromise = null;
    if (state.workspaceViewsRefreshQueued) return refreshWorkspaceViewData();
  });
  return state.workspaceViewsRefreshPromise;
}

async function refreshSavedWorkspaceViews() {
  const error = await refreshWorkspaceViewData();
  if (error) throw error;
}

function pruneWorkspaceViewState() {
  const ids = new Set(workspaceViews().map(view => view.id));
  for (const id of state.workspaceViewTableOpen) {
    if (!ids.has(id)) releaseTableControls("view-summary:" + encodeURIComponent(id));
  }
  state.workspaceViewTableOpen = new Set(
    Array.from(state.workspaceViewTableOpen).filter(id => ids.has(id))
  );
  state.workspaceViewSelection = new Set(
    Array.from(state.workspaceViewSelection).filter(id => ids.has(id))
  );
  state.workspaceAppliedViewNames = new Set(
    Array.from(state.workspaceAppliedViewNames).filter(id => ids.has(id))
  );
  state.catalogQuery.views = workspaceViewQueryPayload({ ids: Array.from(state.workspaceAppliedViewNames), includeShared: false }).views;
}

function renderWorkspaceViewRail() {
  const target = $("workspace-views");
  if (!target) return;
  const surface = workspaceViewSurface();
  captureWorkspaceViewScrollState();
  const allViews = workspaceViews();
  const views = workspaceViewRows();
  if (!allViews.length) state.workspaceViewsClosed = false;
  const visible = allViews.length >= 1 && !state.workspaceViewsClosed;
  const saveReason = saveViewDisabledReason();
  document.querySelectorAll("[data-view-save]").forEach(button => {
    button.disabled = Boolean(saveReason);
    button.title = saveReason;
  });
  document.querySelectorAll("[data-workspace-views-toggle]").forEach(input => {
    input.checked = visible;
    input.disabled = !allViews.length;
    input.title = allViews.length ? "" : t("no_saved_views", "No saved views yet");
  });
  if (!visible) {
    surface.close({ restoreFocus: false });
    target.innerHTML = "";
    return;
  }
  target.innerHTML = `<div class="workspace-views-panel">
    <div class="workspace-views-head"><div><h2>${esc(t("saved_views", "Saved views"))}</h2><p>${esc(t("summary_scale_note", "Each metric has its own scale. Compare bars only within a metric."))}</p></div>${createCloseButton("data-sidebar-close").outerHTML}</div>
    ${renderWorkspaceViewIndex(views, allViews)}
    <div class="workspace-view-list" data-workspace-view-list>${views.map(renderWorkspaceViewCard).join("")}</div>
  </div>`;
  const pending = workspaceViewOpenOptions;
  surface.open({
    openerSelector: ".toolbar-view-menu > summary",
    ...(pending ? {
      opener: pending.opener,
      focusTarget: target.querySelector("[data-sidebar-close]"),
    } : {}),
  });
  workspaceViewOpenOptions = null;
  bindWorkspaceViewControls(target);
  restoreWorkspaceViewScrollState();
}

function captureWorkspaceViewScrollState() {
  const scroll = state.workspaceViewScroll;
  const analysis = document.querySelector?.("[data-workspace-main-scroll]");
  const index = document.querySelector?.("#workspace-views .workspace-view-index-shell .table-wrap");
  const cards = document.querySelector?.("#workspace-views [data-workspace-view-list]");
  if (analysis && document.body?.classList?.contains("workspace-views-open")) scroll.analysisTop = analysis.scrollTop || 0;
  if (index) {
    scroll.indexTop = index.scrollTop || 0;
    scroll.indexLeft = index.scrollLeft || 0;
  }
  if (cards) scroll.cardsTop = cards.scrollTop || 0;
}

function restoreWorkspaceViewScrollState() {
  const scroll = state.workspaceViewScroll;
  const analysis = document.querySelector?.("[data-workspace-main-scroll]");
  const index = document.querySelector?.("#workspace-views .workspace-view-index-shell .table-wrap");
  const cards = document.querySelector?.("#workspace-views [data-workspace-view-list]");
  if (analysis) analysis.scrollTop = scroll.analysisTop || 0;
  if (index) {
    index.scrollTop = scroll.indexTop || 0;
    index.scrollLeft = scroll.indexLeft || 0;
  }
  if (cards) cards.scrollTop = scroll.cardsTop || 0;
}

function closeWorkspaceViewRail(options = {}) {
  const surface = workspaceViewSurface();
  const target = $("workspace-views");
  if (!target || target.hidden) return false;
  captureWorkspaceViewScrollState();
  state.workspaceViewsClosed = true;
  workspaceViewOpenOptions = null;
  surface.close({ restoreFocus: options.restoreFocus });
  if (options.render !== false) {
    renderWorkspaceViewRail();
  }
  return true;
}

function openWorkspaceViewRail(opener = null) {
  if (!workspaceViews().length) return false;
  state.workspaceViewsClosed = false;
  workspaceViewOpenOptions = { opener: opener || document.activeElement || null };
  renderWorkspaceViewRail();
  restoreWorkspaceViewScrollState();
  return true;
}

function renderWorkspaceViewIndex(views = workspaceViewRows(), allViews = workspaceViews()) {
  const selected = allViews.filter(view => state.workspaceViewSelection.has(view.id));
  const selectedCount = selected.length;
  const localDeleteCount = selected.filter(view => view.origin === "browser").length;
  const deleteCount = adminMode() ? selectedCount : localDeleteCount;
  const deleteLabel = adminMode()
    ? t("delete_views", "Delete")
    : workspaceViewMessage("delete_local_views", "Delete local ({count})", { count: localDeleteCount });
  return `<section class="workspace-view-index" aria-label="${esc(t("saved_views", "Saved views"))}">
    <div class="workspace-view-index-toolbar">
      <span data-view-selection-count aria-live="polite">${esc(workspaceViewMessage("views_selected_count", "{count} selected", { count: selectedCount }))}</span>
      <div class="workspace-view-index-actions">
        <button type="button" class="action-button" data-view-apply-selected ${selectedCount ? "" : "disabled"}>${esc(t("apply", "Apply"))}</button>
        <button type="button" class="action-button" data-view-export-selected ${selectedCount ? "" : "disabled"}>${esc(t("export_excel", "Export Excel"))}</button>
        <button type="button" class="action-button danger" data-view-delete-selected ${deleteCount ? "" : "disabled"}>${esc(deleteLabel)}</button>
      </div>
    </div>
    ${renderDataTable({
      tableId: "workspace-views",
      columns: workspaceViewColumns(),
      rows: views,
      rowKey: view => view.id,
      tableClass: "workspace-view-index-table",
      shellClass: "workspace-view-index-shell",
      rowClass: view => `${state.workspaceViewSelection.has(view.id) ? "selected " : ""}${state.workspaceAppliedViewNames.has(view.id) ? "applied" : ""}`,
      rowAttrs: view => `data-view-index-row="${esc(view.id)}"`,
    })}
  </section>`;
}

function syncWorkspaceViewIndexActions(target = $("workspace-views")) {
  const selected = workspaceViews().filter(view => state.workspaceViewSelection.has(view.id));
  const count = selected.length;
  target?.querySelectorAll?.("[data-view-apply-selected],[data-view-export-selected]").forEach(button => { button.disabled = count < 1; });
  const deletable = adminMode() ? count : selected.filter(view => view.origin === "browser").length;
  const deleteButton = target?.querySelector?.("[data-view-delete-selected]");
  if (deleteButton) deleteButton.disabled = deletable < 1;
  const label = target?.querySelector?.("[data-view-selection-count]");
  if (label) label.textContent = workspaceViewMessage("views_selected_count", "{count} selected", { count });
}

function renderWorkspaceViewCard(view) {
  const source = workspaceViewSummaryForName(view.name) || { matched_count: 0, groups: [] };
  const predicates = state.workspaceViewTableOpen.has(view.id) ? tableControls("view-summary:" + encodeURIComponent(view.id)).filters : {};
  const definitions = leaderboardSummaryDefinitions().filter(d => d.saved_view);
  const summary = { ...source, groups: filteredMetricGroups(source.groups, predicates, definitions) };
  const matchedCount = Number(summary.matched_count || 0);
  const filters = workspaceViewFilters(view.filters);
  const applied = state.workspaceAppliedViewNames.has(view.id);
  return `<article class="workspace-view-card leaderboard-summary${applied ? " applied" : ""}" data-workspace-view="${esc(view.id)}" tabindex="-1">
    <header class="workspace-view-card-head panel-head leaderboard-summary-head">
      <div><h3>${esc(view.name)}</h3><p>${esc(workspaceViewMessage("saved_view_matches", "{count} matching sessions", { count: fmtNum(matchedCount) }))}</p></div>
    </header>
    ${renderWorkspaceViewFilters(filters, view.group_by)}
    ${summaryFilterNotice(predicates, definitions)}
    ${view.notes ? `<div class="note-body workspace-view-notes">${renderMarkdown(view.notes)}</div>` : ""}
    ${matchedCount ? `${renderWorkspaceViewTableDisclosure(view, summary)}${renderWorkspaceViewCharts(summary, view.group_by)}` : `<p class="workspace-view-empty">${esc(summary.missing_review_column ? t("missing_review_column", "A review column used by this view was deleted.") : t("saved_view_empty", "No matching sessions."))}</p>`}
  </article>`;
}

function renderWorkspaceViewFilters(filters, groupBy) {
  return `<p class="workspace-view-filters">${esc(workspaceViewConfigurationLabel({ filters, group_by: groupBy }))}</p>`;
}

function workspaceViewConfigurationParts(view) {
  const filters = workspaceViewFilters(view?.filters);
  return [
    ...reviewAndNumericConditions(filters).map(([label, value]) => label + ": " + value),
    filters.state !== "active" ? `${t("source", "Source")}: ${workspaceViewStateLabel(filters.state)}` : "",
    filters.search ? `${t("search", "Search")}: ${filters.search}` : "",
    filters.categories.length ? `${t("category", "Category")}: ${filters.categories.join(", ")}` : "",
    filters.tags.length ? `${t("tags", "Tags")}: ${filters.tags.join(", ")}` : "",
    filters.agents.length ? `${t("agent", "Agent")}: ${filters.agents.join(", ")}` : "",
    filters.models.length ? `${t("model", "Model")}: ${filters.models.join(", ")}` : "",
    filters.tasks.length ? `${t("task", "Task")}: ${filters.tasks.join(", ")}` : "",
    filters.jobs.length ? `${t("job", "Job")}: ${filters.jobs.join(", ")}` : "",
    filters.providers.length ? `${t("provider", "Provider")}: ${filters.providers.join(", ")}` : "",
    filters.results.length ? `${t("result", "Result")}: ${filters.results.join(", ")}` : "",
    filters.review_comments.length ? `${t("comments", "Comments")}: ${filters.review_comments.map(commentStatusLabel).join(", ")}` : "",
    `${t("summary_group_by", "Group by")}: ${groupingLabel(view?.group_by)}`,
  ].filter(Boolean);
}

function workspaceViewConfigurationLabel(view) {
  return workspaceViewConfigurationParts(view).join(" · ") || t("summary_overall", "Overall");
}

function workspaceViewOtherConditionsParts(view) {
  const filters = workspaceViewFilters(view?.filters);
  return [
    filters.state !== "active" ? `${t("source", "Source")}: ${workspaceViewStateLabel(filters.state)}` : "",
    filters.search ? `${t("search", "Search")}: ${filters.search}` : "",
    filters.agents.length ? `${t("agent", "Agent")}: ${filters.agents.join(", ")}` : "",
    filters.results.length ? `${t("result", "Result")}: ${filters.results.map(statusLabel).join(", ")}` : "",
    filters.review_comments.length ? `${t("comments", "Comments")}: ${filters.review_comments.map(commentStatusLabel).join(", ")}` : "",
  ].filter(Boolean);
}

function workspaceViewOtherConditionsLabel(view) {
  return workspaceViewOtherConditionsParts(view).join(" · ") || t("all", "All");
}

function workspaceViewOtherConditionsYaml(view) {
  const filters = workspaceViewFilterConfig(workspaceViewFilters(view?.filters));
  const lines = [];
  ["state", "search"].forEach(key => {
    if (filters[key]) lines.push(`${key}: ${JSON.stringify(filters[key])}`);
  });
  ["agents", "results", "review_comments"].forEach(key => {
    if (!listValue(filters[key]).length) return;
    lines.push(`${key}:`);
    filters[key].forEach(value => lines.push(`  - ${JSON.stringify(String(value))}`));
  });
  return lines.length ? `${lines.join("\n")}\n` : "";
}

function workspaceViewConfigurationYaml(view, options = {}) {
  const filters = workspaceViewFilterConfig(workspaceViewFilters(view?.filters));
  const lines = [];
  const otherConditions = Object.prototype.hasOwnProperty.call(options, "otherConditionsYaml")
    ? String(options.otherConditionsYaml || "").trimEnd()
    : null;
  const hasFilters = otherConditions !== null
    ? Boolean(Object.keys(filters.review_filters || {}).length || Object.keys(filters.numeric || {}).length || otherConditions.trim() || listValue(filters.categories).length || listValue(filters.tags).length || listValue(filters.models).length || listValue(filters.tasks).length || listValue(filters.jobs).length || listValue(filters.providers).length)
    : Object.keys(filters).length > 0;
  if (hasFilters) {
    lines.push("filters:");
    if (filters.review_filters) lines.push(`  review_filters: ${JSON.stringify(filters.review_filters)}`);
    if (filters.numeric) lines.push(`  numeric: ${JSON.stringify(filters.numeric)}`);
    if (otherConditions !== null) {
      otherConditions.split("\n").forEach(line => lines.push(`  ${line}`));
    } else {
      ["state", "search"].forEach(key => {
        if (filters[key]) lines.push(`  ${key}: ${JSON.stringify(filters[key])}`);
      });
    }
    const listKeys = otherConditions !== null
      ? ["categories", "tags", "models", "tasks", "jobs", "providers"]
      : ["categories", "tags", "agents", "models", "results", "review_comments", "tasks", "jobs", "providers"];
    listKeys.forEach(key => {
      if (!listValue(filters[key]).length) return;
      lines.push(`  ${key}:`);
      filters[key].forEach(value => lines.push(`    - ${JSON.stringify(String(value))}`));
    });
  }
  lines.push(`group_by: ${JSON.stringify(view?.group_by ?? ["agent"])}`);
  return `${lines.join("\n")}\n`;
}

function workspaceViewCommaValues(value) {
  const seen = new Set();
  return String(value || "").split(/[,，]/).map(item => item.trim()).filter(item => {
    if (!item || seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

function workspaceViewScalarValues(value) {
  const seen = new Set();
  const values = Array.isArray(value) ? value : [value];
  return values.map(item => String(item || "").trim()).filter(item => {
    if (!item || seen.has(item)) return false;
    seen.add(item);
    return true;
  });
}

function workspaceViewConfigurationEditValue(view, field, value) {
  if (field === "other_conditions") return workspaceViewConfigurationYaml(view, { otherConditionsYaml: value });
  return workspaceViewConfigurationYaml(workspaceViewEditedDefinition(view, field, value));
}

function parseWorkspaceViewOtherConditions(value) {
  const filters = {};
  let listKey = null;
  String(value || "").split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (!line) return;
    const listMatch = line.match(/^([a-z_]+):$/);
    if (listMatch) {
      listKey = listMatch[1];
      if (!["agents", "results", "review_comments"].includes(listKey)) throw new Error(`Unsupported condition on line ${index + 1}.`);
      filters[listKey] = [];
      return;
    }
    const itemMatch = line.match(/^-\s+(.+)$/);
    if (itemMatch && listKey) {
      let parsed;
      try { parsed = JSON.parse(itemMatch[1]); } catch { parsed = itemMatch[1]; }
      if (typeof parsed !== "string") throw new Error(`Condition value on line ${index + 1} must be text.`);
      filters[listKey].push(parsed);
      return;
    }
    const scalarMatch = line.match(/^(state|search):\s*(.*)$/);
    if (!scalarMatch) throw new Error(`Unsupported condition on line ${index + 1}.`);
    listKey = null;
    let parsed;
    try { parsed = JSON.parse(scalarMatch[2]); } catch { parsed = scalarMatch[2]; }
    if (typeof parsed !== "string") throw new Error(`Condition value on line ${index + 1} must be text.`);
    filters[scalarMatch[1]] = parsed;
  });
  return filters;
}

function workspaceViewEditedDefinition(view, field, value) {
  const next = {
    name: view.name,
    filters: workspaceViewFilters(view.filters),
    group_by: view.group_by,
    notes: view.notes,
  };
  if (field === "categories") next.filters.categories = workspaceViewScalarValues(value);
  if (["tags", "models", "tasks", "jobs", "providers"].includes(field)) {
    next.filters[field] = Array.isArray(value) ? value : workspaceViewCommaValues(value);
  }
  if (field === "group_by") {
    if (!validGroupBy(value)) throw new Error(t("invalid_group_by", "Choose distinct grouping fields."));
    next.group_by = value;
  }
  if (field === "other_conditions") {
    const parsed = parseWorkspaceViewOtherConditions(value);
    next.filters.state = parsed.state || "active";
    next.filters.search = parsed.search || "";
    next.filters.agents = listValue(parsed.agents);
    next.filters.results = listValue(parsed.results);
    next.filters.review_comments = listValue(parsed.review_comments);
  }
  return { ...next, filters: workspaceViewFilterConfig(next.filters) };
}

function navigateToWorkspaceView(id) {
  const card = Array.from($("workspace-views")?.querySelectorAll?.("[data-workspace-view]") || [])
    .find(item => item.dataset?.workspaceView === String(id || ""));
  if (!card) return;
  card.scrollIntoView?.({ behavior: "smooth", block: "start" });
  card.focus?.({ preventScroll: true });
  card.classList?.add("navigated");
  setTimeout(() => card.classList?.remove("navigated"), 1200);
}

function viewChange(view, field, value) {
  if (field === "name" || field === "notes") return { field, value };
  const definition = workspaceViewEditedDefinition(view, field, value);
  return { field: "configuration", value: view.origin === "browser" ? definition : workspaceViewConfigurationYaml(definition) };
}

async function fillWorkspaceViews(changes, field) {
  const repository = workspaceViewRepository();
  if (!repository) throw new Error(t("view_edit_unavailable", "View editing is unavailable"));
  const items = changes.map(({ row, value }) => {
    const change = viewChange(row, field, value);
    const previous = change.field === "configuration"
      ? { filters: workspaceViewFilterConfig(row.filters), group_by: row.group_by }
      : row[field];
    return { origin: row.origin, name: row.name, previous, ...change };
  });
  const result = await repository.fill(items[0].field, items);
  let applied = false;
  result.saved.forEach((id, index) => {
    const { row } = changes[index];
    applied ||= state.workspaceAppliedViewNames.has(row.id);
    if (id !== row.id) replaceWorkspaceViewStateName(row.id, id);
  });
  state.workspaceViewsRefreshVersion++;
  const refresh = async () => {
    await refreshSavedWorkspaceViews();
    if (applied) await reloadAppliedWorkspaceViews();
  };
  try {
    await refresh();
  } catch (error) {
    offerRefresh(beginFeedback("#workspace-views", { key: "home:views:fill", page: "home" }), error, refresh);
  }
  return { saved: result.saved.length, failed: result.failed, error: result.error };
}

async function commitWorkspaceViewCellEdit(view, field, value) {
  const id = String(view?.id || "");
  if (!id || (view.origin !== "browser" && !adminMode()) || !["name", "categories", "tags", "models", "tasks", "jobs", "providers", "group_by", "other_conditions", "notes"].includes(field)) throw new Error(t("view_edit_unavailable", "View editing is unavailable"));
  const appliedBefore = state.workspaceAppliedViewNames.has(id);
  let savedRowKey = null;
  const feedback = beginFeedback("#workspace-views", { key: `home:view-edit:${id}`, page: "home" });
  const refresh = async () => {
    await refreshSavedWorkspaceViews();
    if (appliedBefore) await reloadAppliedWorkspaceViews();
  };
  try {
    const repository = workspaceViewRepository();
    if (!repository) throw new Error(t("view_edit_unavailable", "View editing is unavailable"));
    const currentView = workspaceViewForId(id) || view;
    const change = viewChange(currentView, field, value);
    let updated;
    try {
      updated = await repository.update(id, change);
    } catch (error) {
      if (currentView.origin !== "browser" || !String(error?.message || error).includes("already exists")) throw error;
      const nextName = field === "name" ? String(value || "").trim() : currentView.name;
      const prompt = workspaceViewMessage("view_overwrite_confirm", "Replace the saved view {name}?", { name: nextName });
      if (typeof window.confirm === "function" && !window.confirm(prompt)) throw error;
      updated = await repository.update(id, { ...change, overwrite: true });
    }
    savedRowKey = updated.id;
    if (updated.id !== id) replaceWorkspaceViewStateName(id, updated.id);
    state.workspaceViews = repository.list();
    state.workspaceViewSummaries = [];
    state.workspaceViewsLoaded = true;
    state.workspaceViewsRefreshVersion += 1;
    renderWorkspaceViewRail();
    await refresh();
    feedback.dispose();
    return { rowKey: updated.id };
  } catch (error) {
    if (savedRowKey) {
      offerRefresh(feedback, error, refresh);
      return { rowKey: savedRowKey };
    }
    if (error?.status === 409) await refreshWorkspaceViews();

    feedback.dispose();
    throw error;
  }
}

function replaceWorkspaceViewStateName(previousName, nextName) {
  if (previousName !== nextName && state.workspaceViewTableOpen.has(previousName)) {
    const previous = tableControls("view-summary:" + encodeURIComponent(previousName));
    tableControls("view-summary:" + encodeURIComponent(nextName)).filters = previous.filters;
    releaseTableControls("view-summary:" + encodeURIComponent(previousName));
  }
  [state.workspaceViewSelection, state.workspaceAppliedViewNames, state.workspaceViewTableOpen].forEach(values => {
    if (!values.has(previousName)) return;
    values.delete(previousName);
    values.add(nextName);
  });
}

async function deleteSelectedWorkspaceViews() {
  const selectedIds = selectedWorkspaceViewIds();
  const ids = adminMode()
    ? selectedIds
    : selectedIds.filter(id => workspaceViewForId(id)?.origin === "browser");
  if (!ids.length) return;
  const prompt = workspaceViewMessage(
    "view_delete_confirm",
    "Permanently delete {count} selected views?",
    { count: ids.length },
  );
  if (typeof window.confirm === "function" && !window.confirm(prompt)) return;
  const appliedChanged = ids.some(id => state.workspaceAppliedViewNames.has(id));
  const feedback = beginFeedback("#workspace-views", { page: "home", key: "home:views:delete" });
  try {
    const repository = workspaceViewRepository();
    if (!repository) return;
    await repository.delete(ids);
    ids.forEach(id => {
      state.workspaceViewSelection.delete(id);
      state.workspaceAppliedViewNames.delete(id);
      releaseTableControls("view-summary:" + encodeURIComponent(id));
      state.workspaceViewTableOpen.delete(id);
    });
    state.workspaceViews = repository.list();
    state.workspaceViewSummaries = [];
    state.workspaceViewsLoaded = true;
    state.workspaceViewsRefreshVersion += 1;
    renderWorkspaceViewRail();
    await refreshWorkspaceViews();
    if (appliedChanged) {
      if (state.workspaceAppliedViewNames.size) await reloadAppliedWorkspaceViews();
      else await clearWorkspaceViewConditions();
    }
    feedback.set(t("views_deleted", "Views deleted"));
  } catch (error) {
    feedback.set(error.message || String(error), true);
  }
}

function renderWorkspaceViewTableDisclosure(view, summary) {
  const open = state.workspaceViewTableOpen.has(view.id);
  const groups = listValue(summary.groups);
  const unit = leaderboardSummaryGroupUnit(view.group_by);
  const description = `${visibleLeaderboardSummaryDefinitions(groups, true).length} ${t("summary_metrics", "metrics")} · ${groups.length} ${unit}`;
  const regionId = `workspace-view-table-${encodeURIComponent(view.id)}`;
  return `<div class="leaderboard-summary-table-disclosure workspace-view-table-disclosure">
    <button type="button" class="leaderboard-summary-table-toggle" data-view-table-toggle="${esc(view.id)}" aria-expanded="${open}" aria-controls="${esc(regionId)}">
      <span><strong>${esc(t(open ? "summary_hide_table" : "summary_show_table", open ? "Hide summary table" : "Show summary table"))}</strong><small>${esc(description)}</small></span>
      <i aria-hidden="true">${open ? "−" : "+"}</i>
    </button>
    ${open ? `<div id="${esc(regionId)}">${renderWorkspaceViewTable(summary, view.group_by, "view-summary:" + encodeURIComponent(view.id))}</div>` : ""}
  </div>`;
}

function renderWorkspaceViewTable(summary, groupBy, tableId) {
  return renderLeaderboardSummaryTable(listValue(summary.groups), {
    fields: groupBy, statistic: leaderboardSummaryStatistics()[0], tableId, savedView: true,
  });
}

function toggleWorkspaceViewTable(id) {
  const view = workspaceViewForId(id);
  if (!view) return;
  if (state.workspaceViewTableOpen.has(view.id)) {
    releaseTableControls("view-summary:" + encodeURIComponent(view.id));
    state.workspaceViewTableOpen.delete(view.id);
  }
  else state.workspaceViewTableOpen.add(view.id);
  renderWorkspaceViewRail();
}

function renderWorkspaceViewCharts(summary, groupBy) {
  const groups = listValue(summary.groups);
  const statistic = leaderboardSummaryStatistics()[0];
  const groupLabel = leaderboardSummaryGroupHeading(groupBy);
  return `<section class="workspace-view-charts" aria-label="${esc(`${statistic.label} · ${groupLabel}`)}">
    <div class="workspace-view-chart-head"><strong>${esc(`${statistic.label} · ${groupLabel}`)}</strong></div>
    <div class="workspace-view-chart-grid">${visibleLeaderboardSummaryDefinitions(groups, true).map(definition => renderWorkspaceViewChart(definition, groups, statistic, groupBy)).join("")}</div>
  </section>`;
}

function renderWorkspaceViewChart(definition, groups, statistic, groupBy) {
  const values = groups.map(group => {
    const metric = listValue(group.metrics).find(item => item?.key === definition.key);
    return { group, metric, value: statistic.value(metric) };
  });
  const maximum = Math.max(0, ...values.map(item => summaryNumber(item.value) ?? 0));
  return `<section class="workspace-view-chart" data-view-chart="${esc(definition.key)}"><h4>${esc(definition.label)}</h4><div class="leaderboard-summary-bar-list">${values.map(item => {
    const numeric = summaryNumber(item.value);
    const formatted = leaderboardSummaryValue(item.metric, numeric);
    const width = maximum > 0 && numeric !== null ? Math.max(2, (numeric / maximum) * 100) : 0;
    const label = groupLabel(groupBy, item.group);
    return `<div class="leaderboard-summary-bar" role="img" aria-label="${esc(`${label}; ${definition.label}; ${statistic.label} ${formatted}; n=${item.metric?.count || 0}`)}"><span class="leaderboard-summary-bar-label" title="${esc(label)}">${esc(label)}</span><span class="leaderboard-summary-bar-track"><i style="width:${Number(width.toFixed(2))}%"></i></span><span class="leaderboard-summary-bar-value"><strong>${esc(formatted)}</strong><small>n=${fmtNum(item.metric?.count || 0)}</small></span></div>`;
  }).join("")}</div></section>`;
}

function selectedWorkspaceViewIds() {
  return workspaceViews()
    .filter(view => state.workspaceViewSelection.has(view.id))
    .map(view => view.id);
}

function selectedWorkspaceViewNames() {
  return selectedWorkspaceViewIds().map(id => workspaceViewForId(id)?.name).filter(Boolean);
}

function workspaceViewQueryPayload({ ids = Array.from(state.workspaceAppliedViewNames), includeShared = true } = {}) {
  const repository = workspaceViewRepository();
  const selected = workspaceViews().filter(view => ids.includes(view.id));
  const payload = repository?.ready() ? repository.queryPayload(ids) : {
    views: selected.length
      ? selected.filter(view => view.origin === "server").map(view => view.name)
      : listValue(state.catalogQuery?.views).map(String),
    browser_views: selected
      .filter(view => view.origin === "browser")
      .map(view => ({ name: view.name, filters: workspaceViewFilterConfig(view.filters), group_by: view.group_by, notes: view.notes })),
  };
  return { ...payload, ...(includeShared && state.sharedViewSnapshots.length ? { inline_views: state.sharedViewSnapshots.map(view => view.filters) } : {}) };
}

function captureAppliedViewSnapshots() {
  return [
    ...workspaceViews().filter(view => state.workspaceAppliedViewNames.has(view.id)).map(view => ({ name: view.name, filters: view.filters })),
    ...state.sharedViewSnapshots,
  ];
}

function browserWorkspaceViewDefinitions() {
  return workspaceViews()
    .filter(view => view.origin === "browser")
    .map(view => ({ name: view.name, filters: workspaceViewFilterConfig(view.filters), group_by: view.group_by, notes: view.notes }));
}

function exportSelectedWorkspaceViews() {
  const ids = selectedWorkspaceViewIds();
  if (!ids.length) return;
  const payload = workspaceViewQueryPayload({ ids, includeShared: false });
  const filters = Object.create(null);
  for (const view of workspaceViews().filter(view => ids.includes(view.id) && state.workspaceViewTableOpen.has(view.id))) {
    const predicates = tableControls("view-summary:" + encodeURIComponent(view.id)).filters;
    if (Object.keys(predicates).length) filters[view.name] = predicates;
  }
  return serveDownload("summary_xlsx", {
    kind: "summary_xlsx",
    summary: { scope: "saved_views", ...payload, ...(Object.keys(filters).length ? { aggregate_filters: filters } : {}) }
  }, "peval-saved-views.xlsx");
}

function appliedWorkspaceViewNames() {
  return workspaceViewQueryPayload({ ids: Array.from(state.workspaceAppliedViewNames), includeShared: false }).views;
}

async function applySelectedWorkspaceViews() {
  const ids = selectedWorkspaceViewIds();
  if (!ids.length) return;
  const payload = workspaceViewQueryPayload({ ids, includeShared: false });
  state.sharedViewSnapshots = [];
  closeOpenSubmenus();
  state.rowSelection.clear();
  if (!state.homeLocationTarget.source) {
    state.selectedSourceKey = null;
    state.selectedArtifactRevision = null;
    state.selectedTrial = null;
    state.selectedStep = null;
    state.detailSidebar.open = false;
  }
  state.workspaceAppliedViewNames = new Set(ids);
  state.search.query = "";
  state.search.scope = "all";
  state.search.normalSourceMode = "all";
  const controls = tableControls("leaderboard");
  controls.sort = "finished_at_ms";
  controls.direction = "desc";
  controls.filters = {
    source_category: [],
    source_tags: [],
    agent: [],
    model: [],
    task_name: [],
    job_name: [],
    model_provider: [],
    dataset_id: [],
    status: [],
    review_comments: [],
  };
  renderWorkspaceViewRail();
  await loadCatalogPage({
    state: "all",
    page: 1,
    page_size: 100,
    search: "",
    sort: "last_turn_end",
    direction: "desc",
    categories: [],
    tags: [],
    agents: [],
    models: [],
    tasks: [],
    jobs: [],
    providers: [],
    datasets: [],
    results: [],
    review_comments: [],
    review_filters: {}, numeric: {}, views: payload.views,
  }, { force: true });
}

async function reloadAppliedWorkspaceViews() {
  const ids = Array.from(state.workspaceAppliedViewNames);
  const payload = workspaceViewQueryPayload({ ids, includeShared: false });
  state.catalogQuery.views = payload.views;
  if (!ids.length) return;
  await loadCatalogPage({ page: 1, views: payload.views }, { force: true });
}

async function clearWorkspaceViewConditions() {
  closeOpenSubmenus();
  state.workspaceAppliedViewNames.clear();
  state.sharedViewSnapshots = [];
  state.workspaceViewSelection.clear();
  state.workspaceViewTableOpen.clear();
  state.search.query = "";
  state.search.scope = "visible";
  state.search.normalSourceMode = "active";
  const controls = tableControls("leaderboard");
  controls.sort = "finished_at_ms";
  controls.direction = "desc";
  controls.filters = {
    source_category: [],
    source_tags: [],
    agent: [],
    model: [],
    task_name: [],
    job_name: [],
    model_provider: [],
    dataset_id: [],
    status: [],
    review_comments: [],
  };
  renderWorkspaceViewRail();
  await loadCatalogPage({
    state: "active",
    page: 1,
    page_size: 100,
    search: "",
    sort: "last_turn_end",
    direction: "desc",
    categories: [],
    tags: [],
    agents: [],
    models: [],
    tasks: [],
    jobs: [],
    providers: [],
    datasets: [],
    results: [],
    review_comments: [],
    review_filters: {}, numeric: {}, views: [],
  }, { force: true });
}

async function applyWorkspaceView(name) {
  const view = workspaceViewForName(name);
  if (!view) return;
  state.workspaceViewSelection = new Set([view.id]);
  return applySelectedWorkspaceViews();
}

async function cancelWorkspaceViewApplication() {
  return clearWorkspaceViewConditions();
}
export {
  captureAppliedViewSnapshots,
  appliedWorkspaceViewNames,
  applySelectedWorkspaceViews,
  applyWorkspaceView,
  browserWorkspaceViewDefinitions,
  bindWorkspaceViewControls,
  bindWorkspaceViewDialog,
  cancelWorkspaceViewApplication,
  captureWorkspaceViewScrollState,
  clearWorkspaceViewConditions,
  closeWorkspaceViewSaveDialog,
  closeWorkspaceViewRail,
  commitWorkspaceViewCellEdit,
  currentWorkspaceViewFilters,
  deleteSelectedWorkspaceViews,
  exportSelectedWorkspaceViews,
  navigateToWorkspaceView,
  openWorkspaceViewSaveDialog,
  openWorkspaceViewRail,
  pruneWorkspaceViewState,
  refreshWorkspaceViews,
  reloadAppliedWorkspaceViews,
  renderWorkspaceViewCard,
  renderWorkspaceViewChart,
  renderWorkspaceViewCharts,
  renderWorkspaceViewControls,
  renderWorkspaceViewCurrentConfiguration,
  renderWorkspaceViewFilters,
  renderWorkspaceViewIndex,
  renderWorkspaceViewRail,
  renderWorkspaceViewTable,
  renderWorkspaceViewTableDisclosure,
  renderWorkspaceViewValueList,
  replaceWorkspaceViewStateName,
  restoreWorkspaceViewScrollState,
  saveWorkspaceView,
  selectedWorkspaceViewIds,
  selectedWorkspaceViewNames,
  syncWorkspaceViewIndexActions,
  toggleWorkspaceViewTable,
  workspaceViewColumns,
  workspaceViewCommaValues,
  workspaceViewConfigurationEditValue,
  workspaceViewConfigurationLabel,
  workspaceViewConfigurationParts,
  workspaceViewConfigurationYaml,
  workspaceViewDefaultName,
  workspaceViewEditValue,
  workspaceViewFilterConfig,
  workspaceViewFilters,
  workspaceViewForId,
  workspaceViewForName,
  workspaceViewMessage,
  workspaceViewOtherConditionsLabel,
  workspaceViewOtherConditionsParts,
  workspaceViewOtherConditionsYaml,
  workspaceViewRows,
  workspaceViewQueryPayload,
  workspaceViewScalarValues,
  workspaceViewStateLabel,
  workspaceViewSummaryForName,
  workspaceViews,
};
