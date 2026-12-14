import { createColumnControl } from "./column-control.js";
import { createDeferredRenderRegion } from "./deferred-render.js";
import { loadColumnLayout, normalizeColumnLayout, presenceForColumns, resolveColumns, saveColumnLayout } from "./table-columns.js";
import { bindToolbarMenus } from "./toolbar-menu.js";
import { workspaceLocationChanged } from "../app/workspace-runtime.js";
import { encodeWorkspaceLocation } from "../app/workspace-location.js";
import { noteColumn, reportsColumn, createCollectionSidebar } from "./collection-ui.js";
import { createRegistryManager } from "./registry-manager.js";
import { taskColumns, taskRowIdentity, taskSearchText, renderTaskTable, flattenTaskRows } from "./task-table.js";
import {
  customCellValue, customColumnEditor, UNCHANGED_METADATA_SENTINEL,
  discoverCustomColumns,
  fillCustomColumn,
  encodeCustomColumnKey,
  formatCustomColumnValue,
  isCustomColumnKey,
  openCustomColumnModal,
  parseCustomColumnInput,
} from "./task-custom-columns.js";
import { taskSummaryExportOptions, createTaskSummaryState, renderTaskSummary, exportTasks, exportTaskSummaryImage, uniqueTasks } from "./task-summary.js";
import { beginFeedback, pageFeedback, savedContentPreview } from "./action-feedback.js";
import { openActionForm } from "./action-form.js";
import { createCommentDisclosure, applyScoringCommentsToTask, createScoringCommentActions, openCommentsModal } from "./comments-ui.js";
import { watchOperation } from "./operation-feedback.js";
import { RENDER_OPTIONS, adminMode, annotatorMode, browserStorage, canAnnotate, esc, formatMessage, listValue, t } from "./shared.js";
import { filterActive, filterableColumns, applyDataTableControls, applyDataTableFilters, sortDataTableRows, bindDataTableControls, bindTableRowActivation, renderDataTable, selectionColumn, tableControls } from "./data-tables.js";
import { serveApi, serveEtag } from "./http.js";
import { disposeMainDetail, openMainDetail } from "./main-detail.js";
import { createTaskBrowser } from "./harbor-task-browser.js";

const HARBOR_TABLE_ID = "harbor-datasets";

const OVERVIEW_OVERLAY_SELECTOR = "[data-harbor-overview] [data-table-fill-active], [data-harbor-overview] [data-table-cell-editor], [data-harbor-overview] details[open], [data-task-summary] details[open], [data-task-scoring-actions] details[open], [data-harbor-overview] [popover]:popover-open, [data-task-summary] [popover]:popover-open";
const REGISTRY_OVERLAY_SELECTOR = "[data-table-fill-active], [data-table-cell-editor], details[open], [popover]:popover-open";
const trackedWorkbenchOperations = new Set();
let workbenchMutationBusy = false;
let renderedRegistry = null;
let renderedOverview = null;
const deferredRegistry = createDeferredRenderRegion({
  root: () => workbenchRoot()?.querySelector("[data-dataset-collections]") || null,
  selector: REGISTRY_OVERLAY_SELECTOR,
  onFlush: () => renderDatasetRegistry(false, { ifChanged: true }),
});
const deferredInventory = createDeferredRenderRegion({
  root: () => workbenchRoot(),
  selector: `${OVERVIEW_OVERLAY_SELECTOR}, [data-task-columns-control] details[open]`,
  onFlush: () => renderHarborWorkbench({ preserveEditors: true }),
});
let customColumnsCache = { inventory: null, schemas: null, version: -1, value: [] };
let taskBrowser = null;
let taskSidebar = null, registryManager = null;
let taskTemplate = null, mainTask = null;
const taskThreads = new WeakMap();

function taskReviewActions(ref) {
  const base = `/api/harbor/datasets/${encodeURIComponent(ref.dataset_id)}/tasks/${encodeURIComponent(ref.task)}/comments`;
  async function update(path, method, body, revision) {
    const payload = await serveApi(path, { method, ...(body !== undefined ? { body: { body } } : {}), ifMatch: revision });
    const comments = listValue(payload.comments);
    const task = datasetForId(ref.dataset_id)?.tasks?.find(item => item.directory === ref.task);
    if (task) task.task_comments = comments;
    for (const [detail, root] of [[workbenchState.taskDetail, taskSidebar?.root], [mainTask?.detail, mainTask?.root]]) {
      if (detail?.dataset_id !== ref.dataset_id || detail.task.directory !== ref.task) continue;
      detail.task.task_comments = comments;
      renderTaskThread(root, detail);
    }
    renderHarborWorkbench({ preserveEditors: true });
    return comments;
  }
  return {
    onCreate: body => update(base, "POST", body),
    onUpdate: (comment, body) => update(`${base}/${encodeURIComponent(comment.id)}`, "PATCH", body, comment.revision),
    onDelete: comment => update(`${base}/${encodeURIComponent(comment.id)}`, "DELETE", undefined, comment.revision),
  };
}

function renderTaskThread(root, detail) {
  const host = root?.querySelector("[data-task-review-comments]");
  if (!host) return;
  const task = detail?.task;
  const comments = listValue(task?.task_comments);
  if (!task || (!canAnnotate() && !comments.length)) {
    host.replaceChildren();
    taskThreads.delete(host);
    return;
  }
  const ref = { dataset_id: detail.dataset_id, task: task.directory };
  const identity = JSON.stringify([ref.dataset_id, ref.task]);
  const revisions = JSON.stringify(comments.map(comment => comment.revision));
  let mounted = taskThreads.get(host);
  if (mounted?.identity !== identity) {
    const thread = createCommentDisclosure(t("task_comments", "Task comments"), {
      comments, canCreate: canAnnotate(), ...taskReviewActions(ref),
    });
    host.replaceChildren(thread.element);
    mounted = { identity, revisions, thread };
    taskThreads.set(host, mounted);
  } else if (mounted.revisions !== revisions) {
    mounted.revisions = revisions;
    mounted.thread.setComments(comments);
  }
}

function readTaskFile(ref, path) {
  return serveApi(`/api/harbor/datasets/${encodeURIComponent(ref.dataset_id)}/tasks/${encodeURIComponent(ref.task)}/files/${encodeURIComponent(path)}`);
}

function openTaskInMain(opener) {
  if (!workbenchState.taskDetail || !taskTemplate) return;
  const selected = workbenchState.taskDetail;
  const detail = { ...selected, task: { ...selected.task } };
  const position = taskBrowser?.position() || {};
  const host = openMainDetail(workbenchRoot().querySelector(".workspace-main"), {
    id: "main-task", title: detail.task.directory, opener,
    dispose() { mainTask?.browser.clear(); mainTask = null; },
  });
  const root = taskTemplate.cloneNode(true);
  root.setAttribute("aria-labelledby", "main-task-detail-title");
  root.querySelector("h2").id = "main-task-detail-title";
  root.querySelector("[data-harbor-selected-title]").textContent = detail.task.directory;
  root.querySelector("[data-harbor-selected-meta]").textContent = taskHeadingMetadata(
    datasetForId(detail.dataset_id), detail.task, t("saved_version", "Saved version"));
  root.querySelectorAll("[data-harbor-file-actions], .harbor-editor-actions").forEach(node => node.remove());
  renderDiagnostics(root, detail.task);
  host.append(root);
  const browser = createTaskBrowser({ root: root.querySelector("[data-harbor-task-browser]"), editable: false, readFile: readTaskFile,
    onScoringCommentsChange: (ref, item, comments) => applyTaskScoringComments(ref, item, comments, { skipBrowser: browser }) });
  mainTask = { root, detail, browser };
  renderTaskThread(root, detail);
  void browser.setTaskDetail(detail, { preferredPath: position.file, preferredStep: position.step, focusItemKey: position.item,
    resource: position.resource, strictPreferred: Boolean(position.file) });
}

const workbenchState = {
  inventory: null,
  datasetColumns: { layout: null, draft: null, search: "" },
  taskColumns: { layout: null, draft: null, search: "" },
  taskItemColumns: { layout: null, draft: null, search: "" },
  customMetadataVersion: 0,
  datasetId: null,
  datasetFilter: null,
  taskName: null,
  trashEntryId: null,
  taskDetail: null,
  detailTarget: null,
  showTrash: false,
  taskSelection: new Set(),
  busy: false,
  search: "",
  registrySearch: "",
  tableSnapshot: null,
  taskRequestId: 0,
  flattened: false,
  summary: createTaskSummaryState(),
  displayRows: [],
  visibleColumns: [],
};

function taskDetailRoot() {
  return taskSidebar?.root || workbenchRoot();
}

function workbenchRoot() {
  return document.querySelector("[data-harbor-workbench]");
}

function resumeTaskSidebar() { taskSidebar?.resume(); }
function suspendTaskSidebar() {
  if (isHarborDirty()) {
    workbenchState.taskDetail = null;
    clearEditor();
  }
  taskSidebar?.suspend();
}

function captureDatasetsLocation() {
  const { detailTarget, datasetFilter, registrySearch, search, showTrash, flattened, summary } = workbenchState;
  const object = detailTarget || (datasetFilter ? { dataset: datasetFilter } : {});
  return { object: { ...object }, state: {
    query: {
      scope: detailTarget ? datasetFilter : null, registry_search: registrySearch, search,
      registry: tableControls("harbor-dataset-registry"), tasks: tableControls(HARBOR_TABLE_ID),
      archived: showTrash, flattened,
    },
    summary: { group_by: summary.groupBy, chart_type: summary.chartType, table_open: summary.open, metrics: summary.metrics, comparison_groups: summary.groups, ...(Object.keys(tableControls("task-summary").filters).length ? { numeric: tableControls("task-summary").filters } : {}) },
  } };
}

function sameDraftFile(target) {
  const { datasetId, taskName, taskDetail } = workbenchState;
  return Boolean(target?.task && target.dataset === datasetId && target.task === taskName && !target.resource
    && (target.file || taskDetail?.default_file_path) === taskBrowser?.state.filePath);
}

function canRestoreDatasetsLocation(location) {
  return !isHarborDirty() || sameDraftFile(location?.object) || confirmDiscard();
}

function restoreDatasetsLocation({ object, state: { query, summary } }) {
  if ((query.archived || object.entry) && !adminMode()) throw new Error(t("dataset_archive_admin", "Archived Tasks require administrator access"));
  const keepDraft = isHarborDirty() && sameDraftFile(object);
  inventoryRequest++;
  workbenchState.detailTarget = object.task || object.entry ? { ...object } : null;
  workbenchState.datasetFilter = workbenchState.detailTarget ? query.scope : object.dataset || query.scope;
  workbenchState.registrySearch = query.registry_search;
  workbenchState.search = query.search;
  workbenchState.showTrash = Boolean(query.archived || object.entry);
  workbenchState.flattened = query.flattened;
  workbenchState.summary = { ...createTaskSummaryState(), groupBy: summary.group_by, chartType: summary.chart_type,
    open: summary.table_open, metrics: summary.metrics, groups: summary.comparison_groups };
  tableControls("task-summary").filters = { ...summary.numeric };
  Object.assign(tableControls("harbor-dataset-registry"), query.registry);
  Object.assign(tableControls(HARBOR_TABLE_ID), query.tasks);
  workbenchState.taskSelection.clear();
  registryManager?.selectedDatasets.clear();
  if (keepDraft) taskBrowser.restoreFocus(object);
  else {
    setOverviewSelection(null);
    workbenchState.datasetId = workbenchState.detailTarget?.dataset || null;
    workbenchState.taskName = object.task || null;
    workbenchState.trashEntryId = object.entry || null;
  }
  const search = workbenchRoot()?.querySelector("[data-harbor-search]");
  if (search) search.value = query.search;
  if (workbenchState.detailTarget) taskSidebar?.open();
  else taskSidebar?.close({ restoreFocus: false });
}

function publishDatasetsLocation(kind = "replace") { workspaceLocationChanged("datasets", kind); }

function checkDatasetLink(undo = () => {}, location = captureDatasetsLocation()) {
  try {
    encodeWorkspaceLocation("datasets", location, window.location.origin);
    return true;
  } catch (error) {
    undo();
    pageFeedback("[data-harbor-workbench-status]").error(t(error.messageKey, error.message));
    return false;
  }
}

function setTaskPosition(ref, position) {
  const target = workbenchState.detailTarget;
  if (!target?.task || target.task !== ref?.task || target.dataset !== ref.dataset_id) return;
  const next = { dataset: target.dataset, task: target.task, ...position };
  if (!checkDatasetLink(undefined, { ...captureDatasetsLocation(), object: next })) return false;
  workbenchState.detailTarget = next;
  publishDatasetsLocation();
}

function unavailableColumn(tableId, columns) {
  const { sort, filters } = tableControls(tableId);
  if (sort && !columns.some(column => column.key === sort && column.sortable)) return sort;
  const supported = filterableColumns(columns);
  return Object.keys(filters).find(key => !supported.some(column => column.key === key));
}

function showUnavailableColumn(root, tableId, key, rerender) {
  const message = textNode("p", `${t("harbor_status_unavailable", "Unavailable")} · ${key}`);
  message.setAttribute("role", "status");
  const reset = textNode("button", t("shared_link_reset", "Open default view"));
  reset.type = "button";
  reset.className = "action-button";
  reset.addEventListener("click", () => {
    const controls = tableControls(tableId);
    if (controls.sort === key) Object.assign(controls, { sort: null, direction: "asc" });
    delete controls.filters[key];
    rerender();
    publishDatasetsLocation();
  });
  root.replaceChildren(message, reset);
}

function selectDatasetScope(id) {
  const location = captureDatasetsLocation();
  location.object = id ? { dataset: id } : {};
  location.state.query.scope = null;
  if (!checkDatasetLink(undefined, location) || !confirmDiscard()) return;
  const wasOpen = Boolean(workbenchState.detailTarget);
  workbenchState.detailTarget = null;
  workbenchState.datasetFilter = id;
  taskSidebar?.close({ restoreFocus: false });
  setOverviewSelection(null);
  renderDatasetRegistry();
  renderHarborWorkbench();
  renderTaskInventoryStatus();
  publishDatasetsLocation(wasOpen ? "object" : "replace");
}

function bindDatasetRegistryControls(root, { columns, rows, columnControl, bindSearch = true }) {
  const controls = tableControls("harbor-dataset-registry");
  const previousControls = structuredClone(controls);
  bindDataTableControls(root, { tableId: "harbor-dataset-registry", columns, rows, rowKey: row => row.id, onChange: () => {
    const valid = checkDatasetLink(() => Object.assign(controls, previousControls));
    renderDatasetRegistry(true);
    if (valid) publishDatasetsLocation();
  }, onSelectionChange: renderDatasetRegistry });
  columnControl.bind(root);
  root.querySelector("[data-harbor-refresh]").addEventListener("click", () => refreshHarborInventory({
    check: true,
    preserveTaskDetail: true,
    skipTaskReload: isHarborDirty() || !workbenchState.taskDetail,
  }));
  root.querySelectorAll("[data-dataset-row]").forEach(node => bindTableRowActivation(node, () => selectDatasetScope(node.dataset.datasetRow)));
  root.querySelector("[data-dataset-clear]")?.addEventListener("click", () => selectDatasetScope(null));
  if (bindSearch) {
    root.querySelector("[data-dataset-search]")?.addEventListener("input", event => {
      const position = event.target.selectionStart;
      const previous = workbenchState.registrySearch;
      workbenchState.registrySearch = event.target.value;
      if (!checkDatasetLink(() => { event.target.value = workbenchState.registrySearch = previous; })) return;
      renderDatasetRegistry();
      publishDatasetsLocation();
      const input = root.querySelector("[data-dataset-search]"); input.focus(); input.setSelectionRange?.(position, position);
    });
  }
  const action = run => async () => { try { await run(); } catch (error) { beginFeedback(root, { page: "datasets" }).error(error); } };
  root.querySelector("[data-harbor-add-dataset]")?.addEventListener("click", action(() => registryManager.createDataset(false)));
  root.querySelector("[data-harbor-register-dataset]")?.addEventListener("click", action(() => registryManager.createDataset(true)));
  root.querySelector("[data-harbor-unregister-datasets]")?.addEventListener("click", action(() => registryManager.removeDatasets()));
}

function renderDatasetRegistry(force = false, { ifChanged = false } = {}) {
  const root = workbenchRoot()?.querySelector("[data-dataset-collections]");
  if (!root || !registryManager) {
    renderedRegistry = null;
    deferredRegistry.clear();
    return;
  }
  // Keep a live note editor or open menu mounted while another view is invalidated.
  if (!force && deferredRegistry.defer()) return;
  deferredRegistry.clear();
  const datasets = listValue(workbenchState.inventory?.datasets);
  const registryColumns = registryManager.datasetColumns();
  const publicStart = registryColumns.findIndex(column => column.key === "id") + 1;
  const allColumns = [...registryColumns.slice(0, publicStart),
    { key: "tasks", label: t("tasks", "Tasks"), valueType: "number", sortable: true, value: row => row.task_count },
    ...[["rule_count", "task_rules", "Rules"], ["rubric_count", "task_rubrics", "Rubrics"], ["scoring_item_count", "task_scoring_items", "Scoring items"]].map(([key, label, fallback]) => ({ key, label: t(label, fallback), valueType: "number", sortable: true, value: row => row[key], format: value => value ?? "" })),
    noteColumn("dataset", saved => {
      const current = datasetForId(saved.id);
      if (current) Object.assign(current, { note: saved.note, collection_revision: saved.collection_revision });
    }), reportsColumn("dataset"), ...registryColumns.slice(publicStart)];
  const identity = allColumns.find(column => column.key === "id");
  const identityHtml = identity.html;
  identity.html = row => `${identityHtml ? identityHtml(row) : esc(row.id)}${row.error ? `<span class="harbor-status-rail conflict" title="${esc(row.error)}">${esc(t("harbor_status_unavailable", "Unavailable"))}</span>` : ""}`;
  allColumns.find(column => column.key === "reports").presence = row => row.report_count > 0 ? row.report_count : null;
  const searched = datasets.filter(row => !workbenchState.registrySearch || `${row.id} ${row.note || ""}`.toLowerCase().includes(workbenchState.registrySearch.toLowerCase()));
  const missing = unavailableColumn("harbor-dataset-registry", allColumns);
  const rows = missing ? [] : applyDataTableControls("harbor-dataset-registry", searched, allColumns);
  const businessColumns = allColumns.filter(column => !column.select);
  const options = { workspaceId: RENDER_OPTIONS?.workspace_id, tableId: "datasets", storage: browserStorage() };
  const columnState = workbenchState.datasetColumns;
  columnState.layout ||= loadColumnLayout(businessColumns.map(column => column.key), options);
  const layout = normalizeColumnLayout(businessColumns.map(column => column.key), columnState.layout);
  const presence = presenceForColumns(businessColumns, rows, null, tableControls("harbor-dataset-registry").filters);
  const columns = [...allColumns.filter(column => column.select), ...resolveColumns(businessColumns, layout, presence)];
  const columnControl = createColumnControl({ id: "datasets", state: columnState, options,
    context: () => ({ columns: businessColumns, layout, presence }),
    conditionText: column => { const controls = tableControls("harbor-dataset-registry"); return [controls.sort === column.key ? controls.direction : "", filterActive(controls.filters?.[column.key]) ? t("filtered", "Filtered") : ""].filter(Boolean).join(" · "); },
    onRender: () => { renderDatasetRegistry(true); return root; },
  });
  const actionsHtml = `<div class="table-region-actions"><button class="action-button" type="button" data-harbor-refresh>${esc(t("serve_refresh", "Refresh"))}</button>${columnControl.render()}${workbenchState.datasetFilter ? `<button class="action-button" data-dataset-clear>${esc(t("clear_filters", "Clear filters"))}: ${esc(workbenchState.datasetFilter)}</button>` : ""}${adminMode() && registryManager.ready ? `<button class="action-button" data-harbor-add-dataset>${esc(t("harbor_add_dataset", "New Dataset"))}</button><button class="action-button" data-harbor-register-dataset>${esc(t("harbor_register_dataset", "Register existing"))}</button><button class="action-button danger" data-harbor-unregister-datasets ${registryManager.selectedDatasets.size ? "" : "disabled"}>${esc(t("harbor_unregister_selected", "Unregister selected"))}</button>` : ""}</div>`;
  const tableRegionHtml = `<div data-harbor-dataset-registry>${renderDataTable({ tableId: "harbor-dataset-registry", columns, rows, rowKey: row => row.id,
    rowClass: row => row.id === workbenchState.datasetFilter ? "selected-row" : "", rowAttrs: row => `tabindex="0" data-dataset-row="${esc(row.id)}"`, emptyText: t("harbor_dataset_empty", "No Datasets registered") })}</div>`;
  const nextHtml = `<header class="table-region-head"><div class="table-region-title-stack"><h2>${esc(t("harbor_datasets", "Datasets"))}</h2><input type="search" data-dataset-search aria-label="${esc(t("collection_search_datasets", "Search Datasets"))}" placeholder="${esc(t("collection_search_datasets", "Search Datasets"))}" value="${esc(workbenchState.registrySearch)}"></div>${actionsHtml}</header>${tableRegionHtml}`;
  if (!force && ifChanged && renderedRegistry?.node === root.firstElementChild && renderedRegistry.html === nextHtml && renderedRegistry.missing === missing) return;
  const searchInput = root.querySelector("[data-dataset-search]");
  const actionsNode = root.querySelector(".table-region-head > .table-region-actions");
  const tableRegionNode = root.querySelector(":scope > [data-harbor-dataset-registry]");
  const keepSearch = !force && searchInput && document.activeElement === searchInput && actionsNode && tableRegionNode;
  if (keepSearch) {
    if (searchInput.value !== workbenchState.registrySearch) searchInput.value = workbenchState.registrySearch;
    actionsNode.outerHTML = actionsHtml;
    tableRegionNode.outerHTML = tableRegionHtml;
  } else {
    root.innerHTML = nextHtml;
  }
  if (missing) showUnavailableColumn(root.querySelector("[data-harbor-dataset-registry]"), "harbor-dataset-registry", missing, () => renderDatasetRegistry(true));
  renderedRegistry = { node: root.firstElementChild, html: nextHtml, missing };
  bindDatasetRegistryControls(root, { columns, rows, columnControl, bindSearch: !keepSearch });
}

function selectedDataset() {
  return listValue(workbenchState.inventory?.datasets)
    .find(dataset => dataset?.id === workbenchState.datasetId) || null;
}

function datasetForId(datasetId) {
  return listValue(workbenchState.inventory?.datasets)
    .find(dataset => dataset?.id === datasetId) || null;
}

function datasetIsReadOnly(dataset = selectedDataset()) {
  return Boolean(dataset?.read_only);
}

function canMutateSelectedTask() {
  const dataset = selectedDataset();
  const detail = workbenchState.taskDetail;
  return adminMode()
    && Boolean(dataset && workbenchState.taskName && detail)
    && !datasetIsReadOnly(dataset)
    && !detail.read_only;
}

function selectedTask() {
  const dataset = selectedDataset();
  return listValue(dataset?.tasks)
    .find(task => task?.directory === workbenchState.taskName) || null;
}

function selectedTrashEntry() {
  const dataset = selectedDataset();
  return listValue(dataset?.trash)
    .find(entry => entry?.entry_id === workbenchState.trashEntryId) || null;
}

function isHarborDirty() {
  return Boolean(taskBrowser?.isDirty());
}

function workbenchTaskBrowser() {
  const root = taskDetailRoot()?.querySelector?.("[data-harbor-task-browser]") || taskDetailRoot();
  if (!root) return null;
  if (!taskBrowser) {
    taskBrowser = createTaskBrowser({
      root,
      editable: canMutateSelectedTask(),
      onPositionChange: setTaskPosition,
      readFile: readTaskFile,
      onContextMenu: canMutateSelectedTask() ? fileActionMenu : null,
      onError: error => taskFeedback("file", workbenchState.taskName, "read-file").error(error),
      onScoringCommentsChange: (taskRef, itemKey, comments) => applyTaskScoringComments(taskRef, itemKey, comments, { skipBrowser: taskBrowser }),
    });
  } else if (taskBrowser.state.root !== root) taskBrowser.attach(root);
  return taskBrowser;
}

function confirmDiscard() {
  return !isHarborDirty() || window.confirm(t("harbor_discard_changes", "Discard unsaved file changes?"));
}

function overviewRowKey(row) {
  if (row.kind === "trash") return `dataset:${row.dataset.id}|trash:${row.entry.entry_id}`;
  return `dataset:${row.dataset.id}|task:${row.task?.directory || ""}`;
}

function overviewRows() {
  return listValue(workbenchState.inventory?.datasets).filter(dataset => !workbenchState.datasetFilter || dataset.id === workbenchState.datasetFilter).flatMap(dataset => {
    if (workbenchState.showTrash) {
      return listValue(dataset?.trash).map(entry => ({ kind: "trash", dataset, entry, task: null }));
    }
    const tasks = listValue(dataset?.tasks);
    if (!tasks.length) return [{ kind: "empty", dataset, task: null, entry: null }];
    return tasks.map(task => ({ kind: "task", dataset, task, entry: null }));
  }).map(row => ({ ...row, key: overviewRowKey(row), datasetId: row.dataset.id,
    taskName: rowTaskName(row), packageName: rowPackage(row), status: rowStatusKey(row), diagnostics: rowDiagnostics(row),
  }));
}

function rowTaskName(row) {
  return row.kind === "trash" ? row.entry?.directory || row.entry?.entry_id || "" : row.task?.directory || "";
}

function rowPackage(row) {
  return row.kind === "trash" ? row.entry?.package_name || "-" : row.task?.package_name || "-";
}

function rowStatusKey(row) {
  return row.kind === "empty" ? "empty" : row.kind === "trash" ? "trash" : row.task?.status || "draft";
}

function rowDiagnostics(row) {
  return listValue(row.task?.diagnostics).filter(Boolean).join(" · ");
}

function columnDefinition(custom) {
  return custom.defined
    ? { key: custom.rawKey, granularity: custom.granularity || "task", type: custom.type, options: custom.options, annotator_editable: Boolean(custom.annotatorEditable) }
    : null;
}

function canEditCustomColumn(col) { return adminMode() || (annotatorMode() && Boolean(col?.annotatorEditable)); }

async function saveColumnDefinition(previous, column) {
  const snapshot = await serveApi("/api/harbor/task-columns", { method: "PATCH", body: { previous, column } });
  ++inventoryRequest;
  Object.assign(workbenchState.inventory, snapshot);
}

function allInventoryTaskRows() {
  return listValue(workbenchState.inventory?.datasets).flatMap(dataset =>
    listValue(dataset?.tasks).map(task => ({
      kind: "task",
      dataset,
      task,
      entry: null,
      key: `dataset:${dataset.id}|task:${task?.directory || ""}`,
      datasetId: dataset.id,
      taskName: task?.directory || "",
    })),
  );
}

function metadataTarget(row) {
  return { dataset_id: row.datasetId, task: row.taskName, etag: `"${row.task.revision}"` };
}

function metadataTargets(rows, granularity) {
  const tasks = new Map();
  for (const row of rows) {
    const id = taskRowIdentity(row);
    let keys;
    if (granularity === "item") {
      keys = row.scoringItem ? [row.scoringItem.key] : (row.task?.scoring_items || []).map(item => item.key);
      if (!keys.length) continue;
    }
    if (!tasks.has(id)) tasks.set(id, { ...metadataTarget(row), ...(keys ? { item_keys: [] } : {}) });
    if (keys) tasks.get(id).item_keys.push(...keys);
  }
  return [...tasks.values()];
}

function hasWritableDataset() {
  return listValue(workbenchState.inventory?.datasets).some(dataset => !datasetIsReadOnly(dataset));
}

function activeCustomColumns() {
  const inventory = workbenchState.inventory;
  const schemas = workbenchState.inventory?.task_columns;
  const version = workbenchState.customMetadataVersion;
  if (
    customColumnsCache.inventory === inventory
    && customColumnsCache.schemas === schemas
    && customColumnsCache.version === version
  ) {
    return customColumnsCache.value;
  }
  const value = discoverCustomColumns(allInventoryTaskRows(), schemas);
  customColumnsCache = { inventory, schemas, version, value };
  return value;
}

function taskColumnOptions(flattened = workbenchState.flattened) {
  return {
    workspaceId: RENDER_OPTIONS?.workspace_id,
    tableId: flattened ? "task-items" : "tasks",
    storage: browserStorage(),
    retainUnknown: isCustomColumnKey,
  };
}

function ensureColumnVisibleInLayouts(columnKey) {
  for (const flattened of columnKey.startsWith("item-meta:") ? [true] : [false, true]) {
    const state = flattened ? workbenchState.taskItemColumns : workbenchState.taskColumns;
    const options = taskColumnOptions(flattened);
    const current = state.layout || loadColumnLayout([columnKey], options);
    const next = {
      ...current,
      order: current.order.includes(columnKey) ? [...current.order] : [...current.order, columnKey],
      visibility: { ...(current.visibility || {}), [columnKey]: "show" },
    };
    state.layout = next;
    saveColumnLayout(next, options);
  }
}

function removeColumnFromLayouts(columnKey) {
  for (const flattened of [false, true]) {
    const state = flattened ? workbenchState.taskItemColumns : workbenchState.taskColumns;
    const options = taskColumnOptions(flattened);
    const current = state.layout || loadColumnLayout([], options);
    const visibility = { ...(current.visibility || {}) };
    delete visibility[columnKey];
    const next = {
      ...current,
      order: (current.order || []).filter(key => key !== columnKey),
      visibility,
    };
    state.layout = next;
    saveColumnLayout(next, options);
  }
}

function customColumnOwners(task, col) {
  return col.granularity === "item" ? listValue(task.scoring_items) : [task];
}

function customColumnSuggestions(col) {
  const values = new Set();
  for (const { task } of allInventoryTaskRows()) {
    for (const owner of customColumnOwners(task, col)) {
      const metadata = owner.custom_metadata;
      if (!metadata || !Object.hasOwn(metadata, col.rawKey)) continue;
      const raw = metadata[col.rawKey];
      const items = col.type === "list" ? listValue(raw) : typeof raw === "string" ? [raw] : [];
      for (const item of items) {
        const text = String(item ?? "").trim();
        if (text) values.add(text);
      }
    }
  }
  return [...values];
}

function updateInventoryTask(datasetId, taskName, updatedTask) {
  const current = datasetForId(datasetId)?.tasks?.find(task => task.directory === taskName);
  if (current) Object.assign(current, updatedTask);
  if (workbenchState.taskDetail?.task && workbenchState.datasetId === datasetId && workbenchState.taskName === taskName) {
    Object.assign(workbenchState.taskDetail.task, updatedTask);
  }
  workbenchState.customMetadataVersion += 1;
}

function applyTaskScoringComments(taskRef, itemKey, comments, { skipBrowser = null } = {}) {
  if (!taskRef?.dataset_id || !taskRef?.task) return;
  const current = datasetForId(taskRef.dataset_id)?.tasks?.find(task => task.directory === taskRef.task);
  if (current) applyScoringCommentsToTask(current, itemKey, comments);
  const detailTask = workbenchState.taskDetail?.task;
  if (
    detailTask
    && detailTask !== current
    && workbenchState.datasetId === taskRef.dataset_id
    && workbenchState.taskName === taskRef.task
    && (skipBrowser !== taskBrowser || detailTask !== taskBrowser?.state?.detail?.task)
  ) {
    applyScoringCommentsToTask(detailTask, itemKey, comments);
  }
  for (const browser of [taskBrowser, mainTask?.browser]) {
    if (browser !== skipBrowser) browser?.syncScoringComments(taskRef, itemKey, comments);
  }
  renderHarborWorkbench({ preserveEditors: true });
}

function openScoringItemCommentsModal(row, opener) {
  if (!row?.scoringItem) return null;
  const taskRef = { dataset_id: row.datasetId, task: row.taskName };
  const itemKey = row.scoringItem.key;
  const actions = createScoringCommentActions(taskRef, {
    serveApi,
    onUpdated: (updatedKey, next) => applyTaskScoringComments(taskRef, updatedKey, next),
  });
  const stepPrefix = row.scoringItem.step ? `${row.scoringItem.step} · ` : "";
  return openCommentsModal({
    title: `${row.taskName} · ${row.scoringItem.id}`,
    subtitle: `${row.datasetId} · ${stepPrefix}${t(`task_scoring_${row.scoringItem.type}`, row.scoringItem.type)}`,
    comments: listValue(row.scoringItem.comments),
    canCreate: canAnnotate(),
    opener,
    onCreate: body => actions.onCreate(itemKey, body),
    onUpdate: (comment, body) => actions.onUpdate(itemKey, comment, body),
    onDelete: comment => actions.onDelete(itemKey, comment),
  });
}

function sameCustomValue(left, right) {
  const a = left === undefined ? null : left;
  const b = right === undefined ? null : right;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return false;
}

function applySavedMetadata(row, task) {
  Object.assign(row.task, task);
  updateInventoryTask(row.datasetId, row.taskName, task);
  const viewingCleanToml = row.datasetId === workbenchState.datasetId
    && row.taskName === workbenchState.taskName
    && workbenchTaskBrowser()?.currentFile()?.path === "task.toml"
    && !isHarborDirty();
  if (viewingCleanToml) {
    void workbenchTaskBrowser()?.openPath("task.toml", { focus: false });
  }
}

async function commitTaskMetadataCell(row, col, rawInput) {
  if (row?.kind !== "task" || datasetIsReadOnly(row.dataset)) {
    throw new Error(t("harbor_dataset_read_only", "Dataset is read-only"));
  }
  if (rawInput === UNCHANGED_METADATA_SENTINEL) return;
  const parsed = parseCustomColumnInput(col.type, rawInput, col.options);
  if (sameCustomValue(customCellValue(row, col), parsed)) return;
  const path = `/api/harbor/datasets/${encodeURIComponent(row.datasetId)}/tasks/${encodeURIComponent(row.taskName)}/metadata`;
  try {
    const saved = await serveApi(path, {
      method: "PATCH",
      body: { key: col.rawKey, value: parsed, ...(col.granularity === "item" ? { item_key: row.scoringItem.key } : {}) },
      ifMatch: row.task.revision,
    });
    if (saved?.task) applySavedMetadata(row, saved.task);
    if (saved?.id) {
      // The cell updates the shared task projection immediately from saved.task;
      // avoid a post-reconcile full table re-render that could interrupt a follow-up click or editor.
      const feedback = taskFeedback("task", row.taskName, `metadata:${col.rawKey}`);
      void watchOperation(saved.id, {
        feedback,
        committed: true,
      });
    }
  } catch (error) {
    if (error.status === 412) {
      try {
        const fresh = await serveApi(`/api/harbor/datasets/${encodeURIComponent(row.datasetId)}/tasks/${encodeURIComponent(row.taskName)}`);
        if (fresh?.task) {
          row.task.revision = fresh.task.revision;
          updateInventoryTask(row.datasetId, row.taskName, { revision: fresh.task.revision });
          const owner = col.granularity === "item" ? fresh.task.scoring_items?.find(item => item.key === row.scoringItem.key) : fresh.task;
          const currentValue = formatCustomColumnValue(owner?.custom_metadata?.[col.rawKey], col.type)
            || t("task_custom_unset", "Unset");
          error.savedContent = savedContentPreview(col.label, currentValue);
        }
      } catch (refreshError) {
        error.message += ` (${refreshError.message})`;
      }
    } else if (error.status === 403 && error.problem?.type === "urn:peval:problem:metadata-forbidden") {
      void refreshHarborInventory({ quiet: true, skipGuard: true, preserveTaskDetail: true, skipTaskReload: true });
    }
    throw error;
  }
}

async function openCreateCustomColumn(opener = document.activeElement) {
  if (!adminMode() || workbenchState.showTrash || workbenchState.busy || !hasWritableDataset()) return null;
  const visibleRows = visibleOverviewRows();
  const visibleTasks = uniqueTasks(visibleRows);
  const visibleEditable = visibleRows.filter(row => row.kind === "task" && !datasetIsReadOnly(row.dataset));
  const readOnly = visibleTasks.filter(row => datasetIsReadOnly(row.dataset)).length;
  const selectedEditable = selectedTaskRows().filter(row => row.kind === "task");
  return openCustomColumnModal({
    mode: "create",
    keyExists: key => activeCustomColumns().some(col => col.key === key),
    scopeCounts(granularity) {
      const count = rows => granularity === "item"
        ? rows.reduce((sum, row) => sum + (row.scoringItem ? 1 : listValue(row.task?.scoring_items).length), 0)
        : uniqueTasks(rows).length;
      return { selected: count(selectedEditable), visible: count(visibleEditable), readOnly };
    },
    opener,
    async onSubmit({ key, type, options, annotatorEditable, defaultValue, scope, granularity = "task" }) {
      const columnKey = encodeCustomColumnKey(key, granularity);
      const targets = defaultValue === null ? [] : metadataTargets(scope === "selected" ? selectedEditable : visibleEditable, granularity);
      if (defaultValue !== null && !targets.length) throw new Error(t("no_scoring_items", "No matching scoring items"));
      setWorkbenchBusy(true);
      try {
        await saveColumnDefinition(null, { key, type, options, granularity, annotator_editable: Boolean(annotatorEditable) });
        ensureColumnVisibleInLayouts(columnKey);
        if (granularity === "item" && !workbenchState.flattened) {
          workbenchState.flattened = true;
          updateTaskTableMode();
        } else renderHarborWorkbench();
        if (!targets.length) return true;
        const feedback = taskFeedback("task", key, "custom-column-create");
        try {
          const operation = await serveApi("/api/harbor/task-metadata-operations", {
            method: "POST",
            body: {
              key,
              value: defaultValue,
              overwrite: false,
              items: targets,
            },
          });
          trackOperation(operation, { feedback });
        } catch (error) {
          feedback.error(error);
        }
        return true;
      } finally {
        setWorkbenchBusy(false);
      }
    },
  });
}

async function openEditCustomColumn(custom, opener = document.activeElement) {
  if (!adminMode() || !custom || workbenchState.busy) return null;
  return openCustomColumnModal({
    mode: "edit",
    column: custom,
    opener,
    async onSubmit({ key, type, options, annotatorEditable }) {
      await saveColumnDefinition(columnDefinition(custom), { key, type, options, granularity: custom.granularity || "task", annotator_editable: Boolean(annotatorEditable) });
      renderHarborWorkbench();
      return true;
    },
  });
}

async function deleteCustomColumn(custom) {
  if (!adminMode() || !custom || workbenchState.busy) return false;
  const writable = [];
  let readOnlyCount = 0;
  for (const row of allInventoryTaskRows()) {
    const candidates = customColumnOwners(row.task, custom);
    const owners = (custom.granularity === "item" ? candidates.concat(row.task.orphaned_item_metadata || []) : candidates)
      .filter(owner => owner.custom_metadata && Object.hasOwn(owner.custom_metadata, custom.rawKey));
    if (!owners.length) continue;
    if (datasetIsReadOnly(row.dataset)) {
      readOnlyCount++;
      continue;
    }
    const target = metadataTarget(row);
    if (custom.granularity === "item") target.item_keys = owners.map(item => item.key);
    writable.push(target);
  }
  if (!writable.length && !custom.defined) return false;
  if (writable.length > 0) {
    const promptText = [
      formatMessage("task_custom_delete_confirm", "Remove custom column “{key}” from {count} editable Task(s)’ task.toml files?", {
        key: custom.label,
        count: writable.length,
      }),
      readOnlyCount > 0
        ? formatMessage("task_custom_delete_readonly_note", "{count} read-only Task(s) keep their original task.toml values.", { count: readOnlyCount })
        : "",
    ].filter(Boolean).join("\n");
    if (!window.confirm(promptText)) return false;
  }
  const feedback = taskFeedback("task", custom.rawKey, "custom-column-delete");
  setWorkbenchBusy(true);
  try {
    if (custom.defined) await saveColumnDefinition(columnDefinition(custom), null);
    if (writable.length) {
      const operation = await serveApi("/api/harbor/task-metadata-operations", {
        method: "POST",
        body: {
          key: custom.rawKey,
          value: null,
          overwrite: true,
          items: writable,
        },
      });
      trackOperation(operation, { feedback });
    }
    removeColumnFromLayouts(custom.key);
    renderHarborWorkbench();
    return true;
  } catch (error) {
    feedback.error(error);
    return false;
  } finally {
    setWorkbenchBusy(false);
  }
}

function harborColumns() {
  const canEditRuleCount = row => adminMode() && registryManager?.ready && row.kind === "task" && row.dataset.format === "workbuddy.v1";
  const canEditCustomMetadata = (row, col) => canEditCustomColumn(col) && row.kind === "task" && !datasetIsReadOnly(row.dataset) && col.type !== "readonly" && (col.granularity !== "item" || Boolean(row.scoringItem));
  return taskColumns({
    scoring: !workbenchState.showTrash,
    flattened: workbenchState.flattened,
    canEditRuleCount,
    customColumns: workbenchState.showTrash ? [] : activeCustomColumns(),
    canEditCustomMetadata,
    customColumnSuggestions,
    editCustomMetadata: (row, col, raw) => ({
      ...customColumnEditor(col, raw, (_row, value) => commitTaskMetadataCell(row, col, value), () => customColumnSuggestions(col)),
      ownerKey: taskRowIdentity(row), owner: metadataTarget(row),
      fillKey: col.granularity === "item" ? row.key : taskRowIdentity(row),
      target: col.granularity === "item" ? { item_key: row.scoringItem.key } : {},
      commitFill: changes => fillCustomColumn(col, changes,
        groups => serveApi("/api/harbor/task-metadata-cells", { method: "PATCH", body: { key: col.rawKey, groups } }),
        ({ row, cells }, { revision }) => {
          if (col.granularity === "item") {
            const values = new Map(cells.map(cell => [cell.item_key, cell.value]));
            const scoring_items = row.task.scoring_items.map(item => values.has(item.key)
              ? { ...item, custom_metadata: { ...item.custom_metadata, [col.rawKey]: values.get(item.key) } } : item);
            applySavedMetadata(row, { revision, scoring_items });
          } else {
            applySavedMetadata(row, { revision, custom_metadata: { ...row.task.custom_metadata, [col.rawKey]: cells[0].value } });
          }
        }),
    }),
    editRuleCount: row => {
      if (!canEditRuleCount(row)) return null;
      const writeCount = registryManager.taskRuleCountWriter(row.datasetId, row.taskName);
      return {
        fillKey: taskRowIdentity(row),
        validateFill(value) {
          if (!Number.isSafeInteger(value) || value < 0) throw new Error(t("task_rules_invalid", "Enter a nonnegative whole number, or clear the value"));
        },
        commitFill: registryManager.fillColumn("rules", "count"),
        value: row.task.rule_count ?? "", commit: async (_current, value) => {
          const text = String(value).trim();
          if (text && (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)))) throw new Error(t("task_rules_invalid", "Enter a nonnegative whole number, or clear the value"));
          const count = text ? Number(text) : null;
          const saved = await writeCount(count);
          Object.assign(row.task, saved.task);
          const current = datasetForId(row.datasetId)?.tasks?.find(task => task.directory === row.taskName);
          if (current && current !== row.task) Object.assign(current, saved.task);
        },
      };
    },
    selection: adminMode() ? selectionColumn({ key: "__task_select", selectionKey: overviewRowKey,
      selectionSet: () => workbenchState.taskSelection, selectable: row => row.kind !== "empty" && !datasetIsReadOnly(row.dataset),
      rowAriaLabel: (_key, row) => `${t("select_row", "Select row")}: ${rowTaskName(row)}` }) : null,
    rename: row => adminMode() && row.kind !== "empty" && !datasetIsReadOnly(row.dataset) ? {
      fillKey: taskRowIdentity(row), unique: true, uniqueScope: row.datasetId,
      occupied: () => listValue(row.kind === "trash" ? row.dataset.trash : row.dataset.tasks).map(task => task.directory),
      validateFill(value) {
        if (!/^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,126}[A-Za-z0-9])?$/.test(value)) throw new Error(t("harbor_task_rename_failed", "Task rename failed"));
      },
      revision: row.task?.revision ?? row.entry?.revision,
      commitFill: fillTaskNames,
      value: rowTaskName(row), commit: (_current, value) => renameOverviewTask(row, value),
    } : null,
  });
}

function resolveTaskTableColumns(allColumns, filteredRows) {
  if (workbenchState.showTrash) {
    return { columns: allColumns, businessColumns: allColumns.filter(col => !col.select), layout: null, presence: null, columnState: null, options: null };
  }
  const businessColumns = allColumns.filter(col => !col.select);
  const columnState = workbenchState.flattened ? workbenchState.taskItemColumns : workbenchState.taskColumns;
  const options = taskColumnOptions(workbenchState.flattened);
  columnState.layout ||= loadColumnLayout(businessColumns.map(col => col.key), options);
  const layout = normalizeColumnLayout(businessColumns.map(col => col.key), columnState.layout, options);
  const presence = presenceForColumns(businessColumns, filteredRows, null, tableControls(HARBOR_TABLE_ID).filters);
  for (const col of businessColumns) if (col.customColumn?.defined) presence[col.key] = true;
  const columns = [...allColumns.filter(col => col.select), ...resolveColumns(businessColumns, layout, presence)];
  return { columns, businessColumns, layout, presence, columnState, options };
}

function visibleOverviewRows(rows = overviewRows(), columns = harborColumns()) {
  if (unavailableColumn(HARBOR_TABLE_ID, columns)) return [];
  const query = String(workbenchState.search || "").trim().toLowerCase();
  const flat = workbenchState.flattened && !workbenchState.showTrash;
  const candidates = flat ? flattenTaskRows(rows) : rows;
  const searched = query ? candidates.filter(row => taskSearchText(row).includes(query)) : candidates;
  return flat ? applyDataTableFilters(HARBOR_TABLE_ID, searched, columns) : applyDataTableControls(HARBOR_TABLE_ID, searched, columns);
}

function overviewTable() {
  const allRows = overviewRows();
  const columns = harborColumns();
  return { allRows, columns, rows: visibleOverviewRows(allRows, columns) };
}

function selectedOverviewKey() {
  if (!workbenchState.datasetId) return "";
  if (workbenchState.showTrash) {
    return workbenchState.trashEntryId
      ? `dataset:${workbenchState.datasetId}|trash:${workbenchState.trashEntryId}`
      : "";
  }
  return `dataset:${workbenchState.datasetId}|task:${workbenchState.taskName || ""}`;
}

function setOverviewSelection(row) {
  workbenchState.datasetId = row?.dataset?.id || null;
  workbenchState.taskName = row?.kind === "task" ? row.task?.directory || null : null;
  window.dispatchEvent(new window.Event("peval:workspace-context"));
  workbenchState.trashEntryId = row?.kind === "trash" ? row.entry?.entry_id || null : null;
  workbenchState.taskDetail = null;
  workbenchState.taskRequestId += 1;
  clearEditor();
}

function reconcileOverviewSelection(rows) {
  const currentKey = selectedOverviewKey();
  const current = rows.find(row => overviewRowKey(row) === currentKey) || null;
  if (workbenchState.detailTarget) return { row: current, changed: false };
  if (current) return { row: current, changed: false };
  if (isHarborDirty()) return { row: null, changed: false };
  const row = rows[0] || null;
  setOverviewSelection(row);
  return { row, changed: true };
}

function renderTaskColumnControl(surface, resolved) {
  const host = surface.querySelector("[data-task-columns-control]");
  if (!host) return;
  host.hidden = workbenchState.showTrash || !resolved.layout;
  if (host.hidden) {
    host.replaceChildren();
    return;
  }
  const writable = hasWritableDataset();
  const control = createColumnControl({
    id: workbenchState.flattened ? "task-items" : "tasks",
    state: resolved.columnState,
    options: resolved.options,
    context: () => ({
      columns: resolved.businessColumns,
      layout: resolved.layout,
      presence: resolved.presence,
    }),
    conditionText: column => {
      const controls = tableControls(HARBOR_TABLE_ID);
      return [
        controls.sort === column.key ? controls.direction : "",
        filterActive(controls.filters?.[column.key]) ? t("filtered", "Filtered") : "",
      ].filter(Boolean).join(" · ");
    },
    headerAction: adminMode() ? {
      label: `+ ${t("task_custom_column_new", "New custom column")}`,
      disabled: workbenchState.busy || !writable,
      onClick: opener => openCreateCustomColumn(opener),
    } : null,
    rowActions: adminMode() ? column => {
      if (!isCustomColumnKey(column.key)) return [];
      const custom = column.customColumn;
      const canDelete = Boolean(custom && (custom.defined || custom.hasWritableData));
      return [
        {
          key: "edit",
          label: t("edit", "Edit"),
          title: t("task_custom_column_edit", "Edit custom column"),
          disabled: workbenchState.busy,
          onClick: (_col, opener) => openEditCustomColumn(custom, opener),
        },
        {
          key: "delete",
          label: t("delete", "Delete"),
          title: t("task_custom_column_delete", "Delete column"),
          danger: true,
          disabled: workbenchState.busy || !canDelete,
          onClick: () => deleteCustomColumn(custom),
        },
      ];
    } : null,
    onRender: () => {
      renderHarborWorkbench();
      return surface.querySelector("[data-task-columns-control]");
    },
  });
  const focused = host.contains(document.activeElement) ? document.activeElement : null;
  const attributes = focused ? [...focused.attributes].filter(attr => attr.name.startsWith("data-column-")) : [];
  const position = focused?.selectionStart;
  host.innerHTML = control.render();
  control.bind(host);
  if (focused) {
    const selector = focused.localName + attributes.map(attr => `[${attr.name}="${CSS.escape(attr.value)}"]`).join("");
    const replacement = host.querySelector(selector) || host.querySelector("summary");
    replacement?.focus({ preventScroll: true });
    if (typeof position === "number") replacement?.setSelectionRange?.(position, focused.selectionEnd);
  }
}

function renderHarborOverview(surface, { allRows, columns, rows }, { ifChanged = false } = {}) {
  const container = surface.querySelector("[data-harbor-overview]");
  if (!container) {
    renderedOverview = null;
    return;
  }
  const loading = workbenchState.inventory?.checking && !workbenchState.inventory?.generation;
  if (loading) {
    renderedOverview = null;
    container.innerHTML = `<p role="status">${esc(t("loading", "Loading…"))}</p>`;
    surface.querySelector("[data-task-summary]")?.setAttribute("hidden", "");
    return;
  }
  const missing = unavailableColumn(HARBOR_TABLE_ID, columns);
  if (missing) {
    renderedOverview = null;
    workbenchState.displayRows = [];
    showUnavailableColumn(container, HARBOR_TABLE_ID, missing, renderHarborWorkbench);
    surface.querySelector("[data-task-summary]")?.setAttribute("hidden", "");
    surface.querySelector("[data-task-scoring-actions]")?.setAttribute("hidden", "");
    return;
  }
  const flattened = workbenchState.flattened && !workbenchState.showTrash;
  const displayRows = flattened ? sortDataTableRows(HARBOR_TABLE_ID, rows, columns) : rows;
  const resolved = resolveTaskTableColumns(columns, displayRows);
  workbenchState.displayRows = displayRows;
  workbenchState.visibleColumns = resolved.columns;
  const overviewKey = JSON.stringify({
    selectedKey: selectedOverviewKey(),
    showTrash: workbenchState.showTrash,
    flattened,
    search: workbenchState.search,
    datasetFilter: workbenchState.datasetFilter,
    controls: tableControls(HARBOR_TABLE_ID),
    selection: Array.from(workbenchState.taskSelection),
    columns: resolved.columns.map(col => col.key),
    taskColumnsRevision: workbenchState.inventory?.task_columns_revision,
    rows: displayRows.map(row => ({
      key: row.key,
      rev: row.task?.revision || row.entry?.revision || null,
      status: row.task?.status || null,
      rules: row.task?.rule_count ?? null,
      rubrics: row.task?.rubric_count ?? null,
      items: row.task?.scoring_item_count ?? null,
      comments: row.task?.scoring_comment_count ?? null,
      itemComments: row.scoringItem ? (row.task?.scoring_comments?.[row.scoringItem.key] || []).map(c => c.revision) : null,
      meta: row.task?.custom_metadata || null,
      itemMeta: row.scoringItem?.custom_metadata,
      taskComments: row.task?.task_comments?.map(comment => comment.revision),
    })),
    totalAll: allRows.length,
  });
  if (ifChanged && renderedOverview?.node === container.firstElementChild && renderedOverview.key === overviewKey) {
    return;
  }
  renderTaskColumnControl(surface, resolved);
  renderTaskTable({ root: container, tableId: HARBOR_TABLE_ID, allRows, columns: resolved.columns, rows: displayRows,
    selectedKey: selectedOverviewKey(), rowAttribute: "data-harbor-overview-row",
    onActivate: (row, node, column) => selectOverviewRow(row, node, scoringPath(row, column)),
    onChange: () => refreshOverviewAfterControls(() => {
      restoreTableControls();
      renderHarborWorkbench();
    }), onSelectionChange: renderHarborWorkbench });
  const rowByKey = new Map(displayRows.map(row => [row.key, row]));
  container.querySelectorAll("[data-scoring-comments-open]").forEach(button => {
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const targetRow = rowByKey.get(button.dataset.scoringCommentsOpen);
      if (targetRow) openScoringItemCommentsModal(targetRow, button);
    });
  });
  container.querySelectorAll("[data-task-comments-open]").forEach(button => {
    button.addEventListener("click", event => {
      event.stopPropagation();
      const row = rowByKey.get(button.dataset.taskCommentsOpen);
      if (row) openCommentsModal({ title: t("task_comments", "Task comments"), subtitle: `${row.datasetId} · ${row.taskName}`,
        comments: listValue(row.task.task_comments), canCreate: canAnnotate(), opener: button,
        ...taskReviewActions({ dataset_id: row.datasetId, task: row.taskName }) });
    });
  });
  const count = surface.querySelector("[data-harbor-overview-count]");
  if (count) count.textContent = `${new Set(rows.map(taskRowIdentity)).size} / ${allRows.length}`;
  renderScoringControls(surface, rows);
  renderedOverview = { node: container.firstElementChild, key: overviewKey };
}

function scoringPath(row, column) {
  if (workbenchState.showTrash || row?.kind !== "task") return null;
  if (isCustomColumnKey(column)) return "task.toml";
  const resources = { skill_count: "skills", input_file_count: "files", has_prepare: "prepare" };
  if (resources[column]) return { resource: resources[column] };
  if (row.scoringItem) {
    return {
      path: row.scoringItem.path,
      preferredStep: row.scoringItem.step || "",
      focusItemKey: row.scoringItem.key,
    };
  }
  if (column === "scoring_comment_count") {
    return row.task.scoring_paths?.rubric || row.task.scoring_paths?.rule || row.task.instruction_path || "instruction.md";
  }
  const kind = column === "rule_count" ? "rule" : ["rubric_count", "scoring_item_count"].includes(column) ? "rubric" : null;
  return kind ? row.task.scoring_paths?.[kind] || row.task.instruction_path || "instruction.md" : null;
}

function renderScoringControls(surface, rows) {
  const tasks = uniqueTasks(rows);
  let actions = surface.querySelector("[data-task-scoring-actions]");
  if (!actions) {
    actions = document.createElement("div"); actions.dataset.taskScoringActions = ""; actions.className = "table-region-actions task-scoring-actions";
    (surface.querySelector(".harbor-workbench-tools") || surface.querySelector(".harbor-overview-head"))?.append(actions);
  }
  actions.hidden = workbenchState.showTrash;
  const viewOptions = surface.querySelector("[data-task-view-options]");
  if (viewOptions) {
    viewOptions.hidden = workbenchState.showTrash;
    viewOptions.innerHTML = `<label class="toolbar-menu-check"><input type="checkbox" data-task-flatten ${workbenchState.flattened ? "checked" : ""}><span>${esc(t("task_flatten", "Flatten scoring items"))}</span></label>`;
    viewOptions.querySelector("[data-task-flatten]").addEventListener("change", event => {
      const location = captureDatasetsLocation();
      location.state.query.flattened = event.target.checked;
      if (!checkDatasetLink(() => { event.target.checked = workbenchState.flattened; }, location)) return;
      workbenchState.flattened = event.target.checked;
      updateTaskTableMode();
    });
  }
  actions.innerHTML = `<details class="export-menu"><summary class="export-menu-button">${esc(t("export", "Export"))}</summary><div class="export-menu-panel"><button type="button" data-task-export="xlsx">${esc(t("export_excel", "Export Excel"))}</button><button type="button" data-task-export="json">${esc(t("export_json", "Export JSON"))}</button></div></details>`;
  actions.querySelectorAll("[data-task-export]").forEach(button => {
    button.disabled = !tasks.length;
    button.addEventListener("click", () => { button.closest("details").open = false; downloadTaskTable(button.dataset.taskExport); });
  });
  let note = surface.querySelector("[data-task-unexpanded]");
  if (!note) { note = document.createElement("p"); note.dataset.taskUnexpanded = ""; note.className = "copy task-unexpanded"; surface.querySelector("[data-harbor-overview]")?.before(note); }
  const manual = tasks.filter(row => row.task?.rule_count_source === "manual").reduce((total, row) => total + row.task.rule_count, 0);
  const unknown = tasks.filter(row => row.task?.rule_count == null).length;
  note.hidden = workbenchState.showTrash || !workbenchState.flattened || !manual && !unknown;
  note.textContent = [manual ? t("task_unexpanded_rules", "Manually counted rules without item details: {count}.").replace("{count}", String(manual)) : "",
    unknown ? t("task_unknown_rules", "Tasks with an unknown rule count: {count}.").replace("{count}", String(unknown)) : ""].filter(Boolean).join(" ");
  let summary = surface.querySelector("[data-task-summary]");
  if (!summary) {
    summary = document.createElement("section"); summary.dataset.taskSummary = ""; summary.className = "harbor-overview-panel task-summary";
    (surface.querySelector("[data-harbor-overview]")?.closest(".harbor-overview-panel") || surface.querySelector("[data-harbor-overview]"))?.after(summary);
  }
  summary.hidden = workbenchState.showTrash;
  const requestedGroup = workbenchState.summary.groupBy;
  const requestedMetrics = workbenchState.summary.metrics;
  const filterCount = Object.keys(tableControls("task-summary").filters).length;
  if (!summary.hidden) renderTaskSummary(summary, tasks, workbenchState.summary, {
    customColumns: activeCustomColumns(), groupingRows: allInventoryTaskRows(),
    validate: patch => {
      const location = captureDatasetsLocation();
      Object.assign(location.state.summary, patch);
      try { encodeWorkspaceLocation("datasets", location, window.location.origin); }
      catch (error) { throw new Error(t(error.messageKey, error.message)); }
    },
    onChange: () => { renderScoringControls(surface, rows); publishDatasetsLocation(); },
    onExport: kind => downloadTaskTable(kind, true),
  });
  if (requestedGroup !== workbenchState.summary.groupBy) {
    beginFeedback(summary, { page: "datasets", key: "datasets:summary-group" })
      .error(formatMessage("dataset_group_unavailable", "Grouping {group} is unavailable. Showing groups by dataset.", { group: requestedGroup }));
  }
  if (requestedGroup !== workbenchState.summary.groupBy || requestedMetrics !== workbenchState.summary.metrics || filterCount !== Object.keys(tableControls("task-summary").filters).length) publishDatasetsLocation();
  bindToolbarMenus(surface);
}

function updateTaskTableMode(historyKind = "replace") {
  const columns = harborColumns();
  const controls = tableControls(HARBOR_TABLE_ID);
  if (!columns.some(column => column.key === controls.sort && column.sortable)) {
    controls.sort = null;
    controls.direction = "asc";
  }
  controls.filters = Object.fromEntries(Object.entries(controls.filters)
    .filter(([key]) => columns.some(column => column.key === key && column.filterable)));
  renderHarborWorkbench();
  publishDatasetsLocation(historyKind);
}

async function downloadTaskTable(kind, summary = false) {
  const surface = workbenchRoot();
  const settings = workbenchState.summary;
  if (summary && settings.exporting) return;
  if (!summary && !workbenchState.visibleColumns.length) return;
  const rows = summary ? uniqueTasks(visibleOverviewRows()) : workbenchState.displayRows;
  const feedback = beginFeedback(surface.querySelector(summary ? "[data-task-summary]" : "[data-task-scoring-actions]"), { page: "datasets", key: "datasets:export" });
  try {
    if (summary) { settings.exporting = true; renderScoringControls(surface, rows); }
    if (summary && ["bar", "pie"].includes(kind)) await exportTaskSummaryImage(rows, settings, kind, activeCustomColumns(), allInventoryTaskRows());
    else await exportTasks({ kind, mode: summary ? "summary" : workbenchState.flattened ? "items" : "tasks",
      rows, ...(summary ? taskSummaryExportOptions(rows, settings, activeCustomColumns()) : { columns: workbenchState.visibleColumns }) });
    feedback.success();
  } catch (error) { feedback.error(error); }
  finally { if (summary) { settings.exporting = false; renderScoringControls(surface, visibleOverviewRows()); } }
}

function renderHarborWorkbench({ preserveEditors = false, ifChanged = false, taskColumnsChanged = false, table } = {}) {
  const surface = workbenchRoot();
  if (!surface) {
    renderedOverview = null;
    deferredInventory.clear();
    return { row: null, changed: false };
  }
  const overview = table ?? overviewTable();
  const { allRows, rows } = overview;
  const availableKeys = new Set(allRows
    .filter(row => row.kind !== "empty" && !datasetIsReadOnly(row.dataset))
    .map(overviewRowKey));
  Array.from(workbenchState.taskSelection).forEach(key => {
    if (!availableKeys.has(key)) workbenchState.taskSelection.delete(key);
  });
  const editing = preserveEditors && (!taskColumnsChanged || surface.querySelector(OVERVIEW_OVERLAY_SELECTOR)) && deferredInventory.defer();
  const selection = editing ? { row: rows.find(row => overviewRowKey(row) === selectedOverviewKey()), changed: false } : reconcileOverviewSelection(rows);
  if (!editing) {
    deferredInventory.clear();
    renderHarborOverview(surface, overview, { ifChanged });
  } else if (taskColumnsChanged) {
    renderTaskColumnControl(surface, resolveTaskTableColumns(overview.columns, rows));
  }
  renderContextControls(surface);
  renderSelectedTaskHeading(taskDetailRoot());
  renderFileTree(taskDetailRoot());
  renderDiagnostics(taskDetailRoot());
  syncWorkbenchBusy(surface);
  workbenchState.tableSnapshot = cloneTableControls();
  return selection;
}

function cloneTableControls() {
  return JSON.parse(JSON.stringify(tableControls(HARBOR_TABLE_ID)));
}

function restoreTableControls() {
  const controls = tableControls(HARBOR_TABLE_ID);
  Object.keys(controls).forEach(key => delete controls[key]);
  Object.assign(controls, JSON.parse(JSON.stringify(workbenchState.tableSnapshot || {})));
}

function renderContextControls(surface) {
  const dataset = selectedDataset();
  setDisabled(surface, "[data-harbor-create-task]", workbenchState.busy || !dataset || datasetIsReadOnly(dataset) || workbenchState.showTrash);
  setDisabled(surface, "[data-harbor-sync-manifest]", workbenchState.busy || !dataset || datasetIsReadOnly(dataset) || workbenchState.showTrash);
  setDisabled(surface, "[data-harbor-state-selected]", workbenchState.busy || workbenchState.taskSelection.size < 1);
  setDisabled(surface, "[data-harbor-delete-selected]", workbenchState.busy || workbenchState.taskSelection.size < 1);
  setDisabled(surface, "[data-harbor-show-trash]", workbenchState.busy || !listValue(workbenchState.inventory?.datasets).length);
  const stateButton = surface.querySelector("[data-harbor-state-selected]");
  if (stateButton) stateButton.textContent = workbenchState.showTrash
    ? t("restore_selected", "Restore selected")
    : t("archive_selected", "Archive selected");
  const archivedToggle = surface.querySelector("[data-harbor-show-trash]");
  if (archivedToggle) archivedToggle.checked = workbenchState.showTrash;
}

function setWorkbenchBusy(busy) {
  workbenchMutationBusy = Boolean(busy);
  syncWorkbenchBusyState();
}

function syncWorkbenchBusyState() {
  workbenchState.busy = workbenchMutationBusy || trackedWorkbenchOperations.size > 0;
  const surface = workbenchRoot();
  if (!surface) return;
  renderContextControls(surface);
  syncWorkbenchBusy(surface);
  workbenchTaskBrowser()?.setBusy(workbenchState.busy);
}

function syncWorkbenchBusy(surface = workbenchRoot()) {
  if (!surface) return;
  surface.setAttribute("aria-busy", workbenchState.busy ? "true" : "false");
  surface.querySelectorAll("[data-table-row-select],[data-table-select-visible],[data-column-action=\"edit\"]").forEach(control => {
    control.disabled = workbenchState.busy;
  });
  setDisabled(surface, "[data-column-header-action]", workbenchState.busy || !hasWritableDataset());
  const byKey = new Map(activeCustomColumns().map(col => [col.key, col]));
  surface.querySelectorAll("[data-column-action=\"delete\"]").forEach(control => {
    const custom = byKey.get(control.dataset.columnActionTarget);
    control.disabled = workbenchState.busy || !(custom && (custom.defined || custom.hasWritableData));
  });
}

function setDisabled(surface, selector, disabled) {
  const control = surface.querySelector(selector);
  if (control) control.disabled = Boolean(disabled);
}

function taskHeadingMetadata(dataset, task, mode) {
  return [dataset?.id, dataset?.format || "harbor", mode, task.package_name || "-",
    t(`harbor_status_${task.status || "draft"}`, task.status || "draft")].filter(Boolean).join(" · ");
}

function renderSelectedTaskHeading(surface) {
  const button = surface.querySelector("[data-open-main]");
  if (button) button.disabled = !workbenchState.taskDetail || !workbenchState.detailTarget?.task;
  renderTaskThread(surface, workbenchState.taskDetail);
  const title = surface.querySelector("[data-harbor-selected-title]");
  const meta = surface.querySelector("[data-harbor-selected-meta]");
  const dataset = selectedDataset();
  const task = workbenchState.taskDetail?.task || selectedTask();
  const trash = selectedTrashEntry();
  let runLink = surface.querySelector('[data-harbor-run-task]');
  if (!runLink && meta) {
    runLink = document.createElement('a');
    runLink.className = 'action-button';
    runLink.dataset.harborRunTask = '';
    runLink.dataset.workspaceRoute = 'jobs';
    meta.after(runLink);
  }
  if (runLink) {
    runLink.hidden = !task || Boolean(trash);
    runLink.textContent = t('jobs_configure_run', 'Configure run');
    runLink.href = `/jobs#task=${encodeURIComponent(`${workbenchState.datasetId}/${task?.directory || ''}`)}`;
  }
  if (title) title.textContent = task?.directory || trash?.directory || workbenchState.detailTarget?.task || workbenchState.detailTarget?.entry || t("harbor_task_detail_empty", "Select a Task");
  if (meta) {
    meta.textContent = task
      ? taskHeadingMetadata(dataset, task, datasetIsReadOnly(dataset) ? t("read_only", "Read-only") : t("editable", "Editable"))
      : trash
        ? `${workbenchState.datasetId} · ${trash.package_name || "-"} · ${t("harbor_trash", "Archived")}`
        : "";
  }
}

function renderFileTree(surface = taskDetailRoot()) {
  const actions = surface?.querySelector?.("[data-harbor-file-actions]");
  const mutable = canMutateSelectedTask();
  if (actions) actions.hidden = !mutable || !workbenchState.taskDetail;
  const browser = workbenchTaskBrowser();
  browser?.setEditable(mutable);
  browser?.setContextMenu(mutable ? fileActionMenu : null);
}

function renderDiagnostics(surface = taskDetailRoot(), task = workbenchState.taskDetail?.task || selectedTask()) {
  const container = surface?.querySelector?.("[data-harbor-diagnostics]");
  if (!container) return;
  container.replaceChildren();
  [...listValue(task?.diagnostics), ...listValue(task?.scoring_diagnostics), ...listValue(task?.metadata_diagnostics), ...listValue(task?.resource_diagnostics)].forEach(diagnostic => container.append(textNode("p", diagnostic)));
}

async function selectOverviewRow(row, opener = null, preferredPath = null) {
  if (!row) return;
  if (row.kind === "empty") { selectDatasetScope(row.dataset.id); return; }
  const sameRow = overviewRowKey(row) === selectedOverviewKey();
  const previous = workbenchState.detailTarget;
  const target = normalizePreferredTarget(preferredPath);
  const identity = row.kind === "task" ? { dataset: row.dataset.id, task: row.task.directory }
    : { dataset: row.dataset.id, entry: row.entry.entry_id };
  const same = previous?.dataset === identity.dataset && previous.task === identity.task && previous.entry === identity.entry;
  const next = { ...identity, ...(target.path ? { file: target.path } : {}),
    ...(target.resource ? { resource: target.resource } : {}), ...(target.preferredStep ? { step: target.preferredStep } : {}),
    ...(target.focusItemKey ? { item: target.focusItemKey } : {}) };
  const reuse = sameRow && row.kind === "task" && workbenchState.taskDetail;
  if (reuse && !preferredPath && !same) {
    const position = taskBrowser?.position() || {};
    if (position.file === workbenchState.taskDetail.default_file_path && !position.step && !position.item) delete position.file;
    Object.assign(next, position);
  }
  const location = captureDatasetsLocation();
  location.object = next;
  location.state.query.scope = workbenchState.datasetFilter;
  if (!checkDatasetLink(undefined, location) || !sameRow && !confirmDiscard()) return;
  taskSidebar?.open({ opener, openerSelector: `[data-harbor-overview-row][data-task-row-token="${encodeURIComponent(row.key)}"]` });
  if (reuse) {
    if (!same) {
      workbenchState.detailTarget = next;
      publishDatasetsLocation("object");
    }
    if (preferredPath) await openSelectedPath(preferredPath);
    return;
  }
  workbenchState.detailTarget = next;
  publishDatasetsLocation(same ? "replace" : "object");
  if (!sameRow) setOverviewSelection(row);
  renderHarborWorkbench();
  if (row.kind === "task") await loadSelectedTask();
}

function normalizePreferredTarget(preferredPath) {
  if (!preferredPath) return { resource: null, path: null, preferredStep: undefined, focusItemKey: undefined };
  if (typeof preferredPath === "string") return { resource: null, path: preferredPath, preferredStep: undefined, focusItemKey: undefined };
  return {
    resource: preferredPath.resource || null,
    path: preferredPath.path || null,
    preferredStep: preferredPath.preferredStep,
    focusItemKey: preferredPath.focusItemKey,
  };
}

async function openSelectedPath(preferredPath) {
  const detail = workbenchState.taskDetail;
  if (!detail) return;
  const target = normalizePreferredTarget(preferredPath);
  if (target.resource) { workbenchTaskBrowser()?.showResources(target.resource); return; }
  const path = target.path || detail.default_file_path;
  const browser = workbenchTaskBrowser();
  if (path && (browser?.state.filePath !== path || browser?.state.previewStatus !== "ready" || browser?.state.focusItemKey || target.focusItemKey)) {
    await browser?.openPath(path, { preferredStep: target.preferredStep, focusItemKey: target.focusItemKey });
  }
}

async function loadSelectedTask(signal = undefined) {
  const datasetId = workbenchState.datasetId;
  const taskName = workbenchState.taskName;
  if (!datasetId || !taskName || workbenchState.showTrash && !workbenchState.detailTarget?.task) return;
  const requested = workbenchState.detailTarget;
  const requestId = workbenchState.taskRequestId + 1;
  workbenchState.taskRequestId = requestId;
  workbenchState.taskDetail = null;
  clearEditor();
  renderFileTree();
  const feedback = taskFeedback("file", taskName, "load");
  try {
    const detail = await serveApi(`/api/harbor/datasets/${encodeURIComponent(datasetId)}/tasks/${encodeURIComponent(taskName)}`, { signal });
    if (signal?.aborted || requestId !== workbenchState.taskRequestId || datasetId !== workbenchState.datasetId || taskName !== workbenchState.taskName) return;
    workbenchState.taskDetail = detail;
    renderSelectedTaskHeading(taskDetailRoot());
    renderFileTree(taskDetailRoot());
    renderDiagnostics(taskDetailRoot());
    await workbenchTaskBrowser()?.setTaskDetail(detail, {
      taskRef: { dataset_id: datasetId, task: taskName },
      preferredPath: requested?.file,
      resource: requested?.resource,
      strictPreferred: Boolean(requested?.file),
      strictPosition: true,
      unavailableMessage: requested?.file ? t("task_file_unavailable", "Task file unavailable") : undefined,
      preferredStep: requested?.step,
      focusItemKey: requested?.item,
    });
  } catch (error) {
    if (!signal?.aborted && requestId === workbenchState.taskRequestId) {
      workbenchTaskBrowser()?.clear(error.message);
      feedback.error(error);
    }
  }
}

async function refreshOverviewAfterControls(onCancel) {
  if (!checkDatasetLink(onCancel)) return;
  const table = overviewTable();
  const selectedKey = selectedOverviewKey();
  if (!workbenchState.detailTarget && isHarborDirty() && !table.rows.some(row => taskRowIdentity(row) === selectedKey)) {
    if (!confirmDiscard()) {
      onCancel();
      return;
    }
    clearEditor();
  }
  const selection = renderHarborWorkbench({ table });
  publishDatasetsLocation();
  if (selection.changed && selection.row?.kind === "task") await loadSelectedTask();
}

let inventoryObserver = null, inventoryTimer = null, inventoryDelay = 0, inventoryRequest = 0, inventoryFailures = 0;
function renderTaskInventoryStatus(error = null) {
  const root = workbenchRoot();
  if (!root) return;
  let notice = root.querySelector("[data-task-inventory-status]");
  if (!notice) {
    notice = document.createElement("p");
    notice.dataset.taskInventoryStatus = ""; notice.className = "copy"; notice.setAttribute("role", "status");
    root.querySelector("[data-harbor-workbench-status]")?.after(notice);
  }
  const status = workbenchState.inventory || {};
  const scope = workbenchState.datasetFilter, target = workbenchState.detailTarget;
  const unavailable = scope && !datasetForId(scope) ? scope
    : target?.entry && !selectedTrashEntry() ? target.entry : "";
  const failure = error?.message || error || status.error;
  const message = failure ? [status.generation ? t("task_inventory_stale", "Showing the last saved Task inventory.") : "", failure].filter(Boolean).join(" ")
    : status.checking ? t(status.generation ? "task_inventory_checking" : "loading", status.generation ? "Checking Tasks; showing the last saved inventory." : "Loading…")
      : unavailable ? `${t("harbor_status_unavailable", "Unavailable")} · ${unavailable}` : "";
  notice.replaceChildren(); notice.hidden = !message;
  if (message) notice.append(document.createTextNode(message));
  if (failure) {
    const retry = document.createElement("button");
    retry.type = "button"; retry.textContent = t("feedback_retry", "Check again");
    retry.addEventListener("click", () => {
      pauseTaskInventory(); resumeTaskInventory();
      void refreshHarborInventory({ check: true, skipGuard: true, skipTaskReload: true });
    });
    notice.append(" ", retry);
  }
}
function pauseTaskInventory() {
  inventoryObserver?.abort(); inventoryObserver = null;
  window.clearTimeout(inventoryTimer); inventoryTimer = null;
  deferredRegistry.clear();
  deferredInventory.clear();
}
function resumeTaskInventory() {
  if (inventoryObserver) return;
  inventoryObserver = new AbortController();
  inventoryFailures = 0;
  scheduleTaskInventory();
}
function scheduleTaskInventory(delay = 500) {
  if (!inventoryObserver || (inventoryTimer && inventoryDelay <= delay)) return;
  if (inventoryTimer) window.clearTimeout(inventoryTimer);
  inventoryDelay = delay;
  const observer = inventoryObserver;
  inventoryTimer = window.setTimeout(async () => {
    inventoryTimer = null;
    try {
      const status = await serveApi("/api/collections/datasets/status", { signal: observer.signal });
      if (observer !== inventoryObserver) return;
      if (status.generation !== workbenchState.inventory?.generation || status.comments_revision !== workbenchState.inventory?.comments_revision || status.task_columns_revision !== workbenchState.inventory?.task_columns_revision) {
        const payload = await refreshHarborInventory({
          quiet: true,
          skipGuard: true,
          preserveTaskDetail: true,
          skipTaskReload: isHarborDirty() || !workbenchState.taskDetail,
          signal: observer.signal,
        });
        if (!payload && !observer.signal.aborted) throw new Error(t("feedback_refresh_failed", "Workspace refresh failed"));
      }
      else if (workbenchState.inventory) {
        const settled = workbenchState.inventory.stale && !status.stale;
        Object.assign(workbenchState.inventory, status);
        if (settled) syncMainTaskFromInventory(workbenchState.inventory);
        if (!status.generation && !status.checking) renderHarborWorkbench({ preserveEditors: true });
      }
      if (observer !== inventoryObserver) return;
      inventoryFailures = 0;
      renderTaskInventoryStatus();
      scheduleTaskInventory(status.checking ? 500 : 5000);
    } catch (error) {
      if (observer.signal.aborted) return;
      renderTaskInventoryStatus(error);
      scheduleTaskInventory(++inventoryFailures === 1 ? 500 : 15000);
    }
  }, delay);
}
function loadedTaskDetailIsCurrent() {
  const detail = workbenchState.taskDetail;
  if (!detail || !workbenchState.datasetId || !workbenchState.taskName) return false;
  if (detail.dataset_id !== workbenchState.datasetId || detail.task?.directory !== workbenchState.taskName) return false;
  const current = selectedTask();
  if (!current?.revision || !detail.task?.revision || current.revision !== detail.task.revision) return false;
  workbenchTaskBrowser()?.syncTaskOverlay(current);
  renderSelectedTaskHeading(taskDetailRoot());
  renderDiagnostics(taskDetailRoot());
  return true;
}

function syncMainTaskFromInventory(inventory) {
  if (!mainTask) return;
  const { detail, root, browser } = mainTask;
  const dataset = datasetForId(detail.dataset_id);
  const current = dataset?.tasks?.find(task => task.directory === detail.task.directory);
  if (current) {
    browser.syncTaskOverlay(current);
    renderTaskThread(root, detail);
  } else if (inventory.generation && !inventory.stale && !inventory.error && !dataset?.error) {
    disposeMainDetail(workbenchRoot());
  }
}

async function refreshHarborInventory(options = {}) {
  if (!options.skipGuard && !confirmDiscard()) return null;
  const feedback = options.quiet ? null : pageFeedback("[data-harbor-workbench-status]");
  const startingTaskRequest = workbenchState.taskRequestId;
  feedback?.pending(t("serve_loading_sources", "Loading…"));
  try {
    const request = ++inventoryRequest;
    if (options.check) await serveApi("/api/collections/datasets/refresh", { method: "POST", body: {} });
    const payload = await serveApi("/api/collections/datasets", { signal: options.signal });
    if (request !== inventoryRequest || options.signal?.aborted) return payload;
    const positions = Array.from(workbenchRoot()?.querySelectorAll("[data-workspace-scroll]") || []).map(node => [node.scrollLeft, node.scrollTop]);
    const taskChangedDuringRead = startingTaskRequest !== workbenchState.taskRequestId;
    if (options.restore && !taskChangedDuringRead) restoreDatasetsLocation(options.restore);
    const taskColumnsChanged = workbenchState.inventory?.task_columns_revision !== payload.task_columns_revision;
    workbenchState.inventory = payload;
    syncMainTaskFromInventory(payload);
    const skipUnchanged = Boolean(options.quiet || options.preserveTaskDetail) && !options.check && !options.restore;
    renderDatasetRegistry(Boolean(options.restore), { ifChanged: skipUnchanged });
    const selection = renderHarborWorkbench({ preserveEditors: !options.restore, ifChanged: skipUnchanged, taskColumnsChanged });
    Array.from(workbenchRoot()?.querySelectorAll("[data-workspace-scroll]") || []).forEach((node, index) => { if (positions[index]) [node.scrollLeft, node.scrollTop] = positions[index]; });
    const keepCurrentDetail = Boolean(options.preserveTaskDetail) && loadedTaskDetailIsCurrent();
    if ((workbenchState.detailTarget?.task || selection.row?.kind === "task") && (options.restore ? workbenchState.detailTarget?.task : !options.skipTaskReload)
        && !taskChangedDuringRead && !keepCurrentDetail && !isHarborDirty()) await loadSelectedTask(options.signal);
    feedback?.clear();
    inventoryFailures = 0;
    renderTaskInventoryStatus();
    if (payload.checking) scheduleTaskInventory();
    return payload;
  } catch (error) {
    if (!options.signal?.aborted) { feedback?.clear(); renderTaskInventoryStatus(error); }
    if (options.restore) throw error;
    return null;
  }
}

async function initializeHarborWorkbench(options = {}) {
  if (!taskSidebar) {
    taskTemplate = workbenchRoot().querySelector(".harbor-task-detail")?.cloneNode(true);
    taskSidebar = createCollectionSidebar({ id: "dataset-task", onOpenMain: openTaskInMain, pageRoot: workbenchRoot(), content: workbenchRoot().querySelector(".harbor-task-detail"), title: t("task", "Task"),
      onClose({ reason }) {
        if (reason === "navigate" || reason === "destroy") return;
        if (!confirmDiscard()) return false;
        workbenchState.detailTarget = null;
        setOverviewSelection(null);
        publishDatasetsLocation("object");
      },
    });
    if (workbenchState.detailTarget) taskSidebar.open();
    registryManager = createRegistryManager({ root: workbenchRoot().querySelector("[data-dataset-collections]"), page: "datasets",
      onRefresh: async () => {
        if (!await refreshHarborInventory({
          skipGuard: true,
          preserveTaskDetail: true,
          skipTaskReload: isHarborDirty() || !workbenchState.taskDetail,
        })) throw new Error(t("feedback_refresh_failed", "Saved, but workspace refresh failed"));
      } });
  }
  let configurationError;
  try { await registryManager.refresh(); } catch (error) { configurationError = error; }
  if (options.signal?.aborted) return null;
  bindHarborWorkbench();
  const inventory = await refreshHarborInventory({ skipGuard: true, ...options });
  if (configurationError) beginFeedback(workbenchRoot().querySelector("[data-dataset-collections]"), { page: "datasets" }).error(configurationError);
  return inventory;
}

async function openHarborWorkbench() {
  if (!workbenchRoot()) return false;
  await initializeHarborWorkbench();
  return true;
}

function clearEditor() {
  workbenchTaskBrowser()?.clear();
}

async function saveFile() {
  const file = workbenchTaskBrowser()?.currentFile();
  if (!canMutateSelectedTask() || !file?.dirty || !file.path) return;
  if (workbenchState.busy) {
    taskFeedback("file", workbenchState.taskName, "busy").error(t("harbor_operation_in_progress", "Another Task operation is still running"));
    return;
  }
  const task = selectedTask();
  if (!task) return;
  await mutateFiles({ action: "save", path: file.path, content: file.content, expected_revision: file.revision || task.revision }, { reopen: file.path });
}

async function mutateFiles(body, options = {}) {
  if (!canMutateSelectedTask() || workbenchState.busy) {
    if (options.rethrow) throw new Error(t("harbor_operation_in_progress", "Another Task operation is still running"));
    return null;
  }
  const datasetId = workbenchState.datasetId, taskName = workbenchState.taskName;
  if (options.taskRef && (options.taskRef.datasetId !== datasetId || options.taskRef.taskName !== taskName)) {
    throw new Error(t("feedback_target_changed", "The selected resource changed; reopen the form"));
  }
  const feedback = taskFeedback("file");
  const detailAtStart = workbenchState.detailTarget;
  setWorkbenchBusy(true);
  try {
    const base = `/api/harbor/datasets/${encodeURIComponent(datasetId)}/tasks/${encodeURIComponent(taskName)}`;
    const filePath = body.path ? `/${encodeURIComponent(body.path)}` : "";
    let path = `${base}/files${filePath}`;
    let method = "POST";
    let requestBody;
    if (body.action === "save") {
      method = "PUT";
      requestBody = { content: body.content };
    } else if (body.action === "rename") {
      method = "PATCH";
      requestBody = { new_path: body.new_path };
    } else if (body.action === "delete") {
      method = "DELETE";
    } else {
      path = `${base}/files`;
      requestBody = {
        kind: body.action === "upload" ? "upload" : body.kind,
        path: body.path,
        content: body.action === "upload" ? body.content_base64 : undefined,
      };
    }
    const operation = await serveApi(path, {
      method,
      body: requestBody,
      ifMatch: body.expected_revision,
    });
    if (body.action === "save" && datasetId === workbenchState.datasetId && taskName === workbenchState.taskName) workbenchTaskBrowser()?.acceptSave(body.path, body.content);
    trackOperation(operation, { ...options, feedback, datasetId, taskName, detailAtStart, reopen: options.reopen || null });
    return operation;
  } catch (error) {
    let currentFile = null;
    if (error.status === 412) {
      try { currentFile = await refreshWorkbenchRevisions(datasetId, taskName, body.action === "save" ? body.path : null); }
      catch (refreshError) { error.message += ` (${refreshError.message})`; }
    }
    if (options.rethrow) { feedback.dispose(); throw error; }
    feedback.error(error, {
      details: currentFile ? [savedContentPreview(body.path, currentFile.content)] : [],
    });
    return null;
  } finally {
    setWorkbenchBusy(false);
  }
}

function applyTaskRenames(renames) {
  if (!renames.length) return;
  const archived = renames[0].body.action === "rename_archived";
  const field = archived ? "trash" : "tasks";
  const byDataset = new Map();
  for (const { datasetId, body } of renames) {
    if (!byDataset.has(datasetId)) byDataset.set(datasetId, new Map());
    byDataset.get(datasetId).set(archived ? body.entry_id : body.task, body.new_directory);
  }
  const datasets = listValue(workbenchState.inventory?.datasets).map(dataset => {
    const names = byDataset.get(dataset.id);
    if (!names) return dataset;
    const updated = listValue(dataset[field]).map(task => {
      const directory = names.get(archived ? task.entry_id : task.directory);
      return directory ? { ...task, directory } : task;
    });
    return { ...dataset, [field]: updated };
  });
  workbenchState.inventory = { ...workbenchState.inventory, datasets };
}

function updateTaskEditor(body, datasetId, taskName, draftBefore) {
  if (datasetId === workbenchState.datasetId && taskName === workbenchState.taskName) {
    const browser = workbenchTaskBrowser();
    const draftNow = browser?.currentFile();
    if (draftNow?.path === draftBefore?.path && draftNow?.content === draftBefore?.content) clearEditor();
    else if (body.action === "rename" && body.new_directory === taskName) {
      browser?.rebindTask({ dataset_id: datasetId, task: taskName });
      if (workbenchState.taskDetail?.task) workbenchState.taskDetail = {
        ...workbenchState.taskDetail, task: { ...workbenchState.taskDetail.task, directory: taskName },
      };
    }
  }
}

async function mutateTasks(body, datasetId = workbenchState.datasetId, options = {}) {
  if (!adminMode() || datasetIsReadOnly(datasetForId(datasetId)) || workbenchState.busy) {
    if (options.rethrow) throw new Error(t("harbor_operation_in_progress", "Another Task operation is still running"));
    return null;
  }
  const taskName = workbenchState.taskName;
  const draftBefore = workbenchTaskBrowser()?.currentFile();
  const feedback = taskFeedback("task");
  setWorkbenchBusy(true);
  try {
    const base = `/api/harbor/datasets/${encodeURIComponent(datasetId)}`;
    let path = `${base}/tasks`;
    let method = "POST";
    let requestBody;
    if (body.action === "create") {
      requestBody = { directory: body.directory, package_name: body.package_name, steps: body.steps };
    } else {
      path = body.action === "rename_archived"
        ? `${base}/archived-tasks/${encodeURIComponent(body.entry_id)}`
        : `${base}/tasks/${encodeURIComponent(body.task)}`;
      method = "PATCH";
      requestBody = { new_directory: body.new_directory };
    }
    const operation = await serveApi(path, {
      method,
      body: requestBody,
      ifMatch: body.expected_revision,
    });
    if (body.action === "rename" || body.action === "rename_archived") applyTaskRenames([{ datasetId, body }]);
    updateTaskEditor(body, datasetId, taskName, draftBefore);
    trackOperation(operation, { ...options, feedback, datasetId, taskName });
    return operation;
  } catch (error) {
    if (error.status === 412) {
      try { await refreshWorkbenchRevisions(datasetId, taskName, null); }
      catch (refreshError) { error.message += ` (${refreshError.message})`; }
    }
    if (options.rethrow) { feedback.dispose(); throw error; }
    feedback.set(error.message || String(error), true);
    return null;
  } finally {
    setWorkbenchBusy(false);
  }
}

async function createTask() {
  if (!adminMode() || !confirmDiscard()) return;
  const dataset = selectedDataset();
  if (!dataset || datasetIsReadOnly(dataset)) return;
  return openActionForm({
    title: t("harbor_create_task", "New Task"),
    fields: [
      { name: "directory", label: t("harbor_task_directory_prompt", "Task directory") },
      { name: "package_name", label: t("harbor_task_package_prompt", "Task package name (org/name)"), defaultFrom: "directory", prefix: "local/" },
      { name: "steps", label: t("harbor_step_count_prompt", "Step count (0 for single-step)"), type: "number", value: "0", min: 0, max: 50, step: 1 },
    ],
    async submit(values) {
      const steps = Number(values.steps);
      if (!Number.isInteger(steps) || steps < 0 || steps > 50) throw new Error(t("harbor_steps_invalid", "Step count must be an integer from 0 to 50"));
      await mutateTasks({ action: "create", directory: values.directory.trim(), package_name: values.package_name.trim(), steps, expected_revision: dataset.revision }, dataset.id, {
        selectTask: values.directory.trim(), rethrow: true,
      });
    },
  });
}
function renameBody(row, directory) {
  const identity = row.kind === "trash" ? { action: "rename_archived", entry_id: row.entry.entry_id }
    : { action: "rename", task: row.taskName };
  return { ...identity, new_directory: directory, expected_revision: row.task?.revision ?? row.entry?.revision };
}

function renamingCurrentTask(row, directory) {
  if (row.kind !== "task" || workbenchState.datasetId !== row.datasetId || workbenchState.taskName !== row.taskName) return false;
  const location = captureDatasetsLocation();
  if (location.object.task) {
    location.object.task = directory;
    encodeWorkspaceLocation("datasets", location, window.location.origin);
  }
  return true;
}

async function fillTaskNames(changes) {
  if (workbenchState.busy) throw new Error(t("saving", "Saving..."));
  if (!confirmDiscard()) return;
  const draftBefore = workbenchTaskBrowser()?.currentFile();
  const items = changes.map(({ row, value, edit }) => {
    renamingCurrentTask(row, value);
    return { dataset_id: row.datasetId, directory: value, etag: `"${edit.revision}"`,
      ...(row.kind === "trash" ? { entry_id: row.entry.entry_id } : { task: row.taskName }) };
  });
  setWorkbenchBusy(true);
  try {
    const result = await serveApi("/api/harbor/task-names", { method: "PATCH", body: { items } });
    const renames = result.saved.map((directory, index) => {
      const { row } = changes[index];
      return { row, datasetId: row.datasetId, body: renameBody(row, directory) };
    });
    applyTaskRenames(renames);
    for (const { row, datasetId, body } of renames) {
      const directory = body.new_directory;
      const current = renamingCurrentTask(row, directory);
      if (current) workbenchState.taskName = directory;
      updateTaskEditor(body, datasetId, directory, draftBefore);
      applyRenameSelection(row, directory, current);
    }
    if (renames.length) scheduleTaskInventory();
    return { saved: result.saved.length, failed: result.failed, error: result.error };
  } finally {
    setWorkbenchBusy(false);
  }
}

async function renameOverviewTask(row, value) {
  if (datasetIsReadOnly(row?.dataset)) {
    throw new Error(t("harbor_dataset_read_only", "Dataset is read-only"));
  }
  if (workbenchState.busy) throw new Error(t("saving", "Saving..."));
  const newDirectory = String(value || "").trim();
  const oldKey = overviewRowKey(row);
  if (!newDirectory) throw new Error(t("harbor_task_directory_required", "Task directory is required"));
  if (newDirectory === rowTaskName(row)) return { rowKey: oldKey };
  if (!confirmDiscard()) throw new Error(t("harbor_discard_changes", "Discard unsaved file changes?"));
  const body = renameBody(row, newDirectory);
  const renamesOpenTask = renamingCurrentTask(row, newDirectory);
  if (renamesOpenTask) workbenchState.taskName = newDirectory;
  let payload;
  try {
    payload = await mutateTasks(body, row.dataset.id, { rethrow: true });
  } catch (error) {
    if (renamesOpenTask && workbenchState.taskName === newDirectory) {
      workbenchState.taskName = row.task.directory;
    }
    throw error;
  }
  if (!payload) {
    if (renamesOpenTask && workbenchState.taskName === newDirectory) {
      workbenchState.taskName = row.task.directory;
    }
    throw new Error(t("harbor_task_rename_failed", "Task rename failed"));
  }
  return applyRenameSelection(row, newDirectory, renamesOpenTask);
}

function applyRenameSelection(row, newDirectory, renamesOpenTask) {
  const oldKey = overviewRowKey(row);
  const newKey = row.kind === "trash"
    ? oldKey
    : `dataset:${row.dataset.id}|task:${newDirectory}`;
  if (workbenchState.taskSelection.delete(oldKey)) workbenchState.taskSelection.add(newKey);
  const target = workbenchState.detailTarget;
  if (renamesOpenTask && target?.dataset === row.dataset.id && target.task === row.task.directory) {
    workbenchState.detailTarget = { ...target, task: newDirectory };
    publishDatasetsLocation();
  }
  return { rowKey: newKey };
}

function selectedTaskRows() {
  const selected = workbenchState.taskSelection;
  return overviewRows().filter(row => selected.has(overviewRowKey(row))
    && row.kind !== "empty" && !datasetIsReadOnly(row.dataset));
}

function taskOperationItem(row) {
  return row.kind === "trash"
    ? { dataset_id: row.dataset.id, entry_id: row.entry.entry_id, directory: row.entry.directory || "", etag: row.entry.revision }
    : { dataset_id: row.dataset.id, task: row.task.directory, etag: row.task.revision };
}

async function mutateSelectedTaskState() {
  if (!adminMode() || !confirmDiscard()) return;
  const rows = selectedTaskRows();
  if (!rows.length) return;
  const feedback = taskFeedback("task");
  setWorkbenchBusy(true);
  try {
    const operation = await serveApi("/api/harbor/task-state-operations", {
      method: "POST",
      body: { archived: !workbenchState.showTrash, items: rows.map(taskOperationItem) },
    });
    trackOperation(operation, { feedback, selectedRows: rows });
    setWorkbenchBusy(false);
  } catch (error) {
    setWorkbenchBusy(false);
    feedback.set(error.message || String(error), true);
  }
}

async function deleteSelectedTasks() {
  if (!adminMode() || !confirmDiscard()) return;
  const rows = selectedTaskRows();
  if (!rows.length || !window.confirm(t("harbor_delete_selected_confirm", "Permanently delete selected Tasks? This cannot be undone."))) return;
  const feedback = taskFeedback("task");
  setWorkbenchBusy(true);
  try {
    const operation = await serveApi("/api/harbor/task-deletion-operations", {
      method: "POST",
      body: { items: rows.map(taskOperationItem) },
    });
    trackOperation(operation, { feedback, selectedRows: rows });
    setWorkbenchBusy(false);
  } catch (error) {
    setWorkbenchBusy(false);
    feedback.set(error.message || String(error), true);
  }
}

async function syncManifest() {
  const dataset = selectedDataset();
  if (!adminMode() || !dataset || datasetIsReadOnly(dataset)) return;
  const feedback = taskFeedback("task");
  setWorkbenchBusy(true);
  try {
    const summary = await serveApi(`/api/harbor/datasets/${encodeURIComponent(dataset.id)}/manifest`, {
      method: "PUT",
      body: {},
      ifMatch: dataset.revision,
    });
    const datasets = listValue(workbenchState.inventory?.datasets).map(item => item.id === summary.id ? summary : item);
    workbenchState.inventory = { ...workbenchState.inventory, datasets };
    renderHarborWorkbench();
    feedback.set(t("harbor_manifest_synced", "Manifest synced"));
  } catch (error) {
    feedback.set(error.message || String(error), true);
  } finally {
    setWorkbenchBusy(false);
  }
}

async function createFile(kind) {
  if (!canMutateSelectedTask()) return;
  const task = selectedTask();
  const taskRef = { datasetId: workbenchState.datasetId, taskName: workbenchState.taskName };
  if (!task) return;
  return openActionForm({
    title: kind === "directory" ? t("harbor_new_directory", "New directory") : t("harbor_new_file", "New file"),
    fields: [{ name: "path", label: t("harbor_new_path_prompt", "New path") }],
    submit: values => mutateFiles({ action: "create", kind, path: values.path.trim(), expected_revision: task.revision }, { rethrow: true, taskRef }),
  });
}
async function uploadFile(file) {
  if (!canMutateSelectedTask()) return;
  const task = selectedTask();
  const taskRef = { datasetId: workbenchState.datasetId, taskName: workbenchState.taskName };
  if (!task || !file) return;
  if (Number(file.size) > 16 * 1024 * 1024) {
    taskFeedback("file", workbenchState.taskName, "upload-validation").error(t("harbor_upload_too_large", "Uploads are limited to 16 MiB"));
    return;
  }
  return openActionForm({
    title: t("harbor_upload", "Upload"),
    fields: [{ name: "path", label: t("harbor_upload_path_prompt", "Upload path"), value: file.name }],
    async submit(values) {
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let offset = 0; offset < buffer.length; offset += 0x8000) binary += String.fromCharCode(...buffer.subarray(offset, offset + 0x8000));
      await mutateFiles({ action: "upload", path: values.path.trim(), content_base64: btoa(binary), expected_revision: task.revision }, { rethrow: true, taskRef });
    },
  });
}
async function fileActionMenu(item) {
  if (!canMutateSelectedTask()) return;
  const task = selectedTask();
  const taskRef = { datasetId: workbenchState.datasetId, taskName: workbenchState.taskName };
  if (!task) return;
  return openActionForm({
    title: item.path, submitLabel: t("rename", "Rename"),
    fields: [{ name: "new_path", label: t("harbor_new_path_prompt", "New path"), value: item.path }],
    submit: values => mutateFiles({ action: "rename", path: item.path, new_path: values.new_path.trim(), expected_revision: task.revision }, { rethrow: true, taskRef }),
    secondaryAction: {
      label: t("delete", "Delete"),
      async run() {
        if (!window.confirm(formatMessage("harbor_delete_file_confirm", "Permanently delete “{name}”?", { name: item.path }))) return false;
        await mutateFiles({ action: "delete", path: item.path, expected_revision: task.revision }, { rethrow: true, taskRef });
      },
    },
  });
}
async function refreshWorkbenchRevisions(datasetId, taskName, filePath) {
  const fresh = await serveApi("/api/harbor/datasets");
  for (const dataset of listValue(workbenchState.inventory?.datasets)) {
    const updated = listValue(fresh.datasets).find(item => item.id === dataset.id);
    if (!updated) continue;
    dataset.revision = updated.revision;
    for (const task of listValue(dataset.tasks)) {
      const current = listValue(updated.tasks).find(item => item.directory === task.directory);
      if (current) task.revision = current.revision;
    }
    for (const entry of listValue(dataset.trash)) {
      const current = listValue(updated.trash).find(item => item.entry_id === entry.entry_id);
      if (current) entry.revision = current.revision;
    }
  }
  if (filePath) {
    const path = `/api/harbor/datasets/${encodeURIComponent(datasetId)}/tasks/${encodeURIComponent(taskName)}/files/${encodeURIComponent(filePath)}`;
    const current = await serveApi(path);
    if (datasetId === workbenchState.datasetId && taskName === workbenchState.taskName) {
      workbenchTaskBrowser()?.acceptRevision(filePath, serveEtag(path));
    }
    return current;
  }
}

function trackOperation(operation, options = {}) {
  const operationId = operation?.id;
  if (operationId) {
    trackedWorkbenchOperations.add(operationId);
    syncWorkbenchBusyState();
    pollHarborOperation(operationId, { datasetId: workbenchState.datasetId, taskName: workbenchState.taskName, ...options });
  }
}

async function pollHarborOperation(operationId, options = {}) {
  if (!adminMode()) return;
  const feedback = options.feedback || taskFeedback();
  await watchOperation(operationId, {
    feedback, committed: !options.selectedRows,
    onBusy(busy) {
      if (busy) trackedWorkbenchOperations.add(operationId);
      else trackedWorkbenchOperations.delete(operationId);
      syncWorkbenchBusyState();
    },
    async onComplete(operation) {
      if (options.selectedRows) {
        const successfulIndexes = new Set(listValue(operation.successes).map(item => Number(item.index)));
        options.selectedRows.forEach((row, index) => {
          if (successfulIndexes.has(index)) workbenchState.taskSelection.delete(overviewRowKey(row));
        });
      }
      const stillSelected = () => options.datasetId === workbenchState.datasetId && options.taskName === workbenchState.taskName;
      const loaded = await refreshHarborInventory({ quiet: true, skipGuard: true, skipTaskReload: !stillSelected() || isHarborDirty() });
      if (!loaded) throw new Error(t("feedback_refresh_failed", "Saved, but workspace refresh failed"));
      const failures = listValue(operation.failures);
      const createdFirstTask = options.taskName === null && options.datasetId === workbenchState.datasetId && options.selectTask === workbenchState.taskName;
      if ((stillSelected() || createdFirstTask) && options.selectTask && !isHarborDirty() && operation.state !== "failed" && !failures.length) {
        const row = overviewRows().find(item => item.kind === "task" && item.dataset.id === options.datasetId && item.task.directory === options.selectTask);
        if (row) await selectOverviewRow(row);
      }
      if (stillSelected() && options.reopen && workbenchState.detailTarget === options.detailAtStart && workbenchState.taskDetail && !isHarborDirty()) {
        await workbenchTaskBrowser()?.setTaskDetail(workbenchState.taskDetail, {
          taskRef: { dataset_id: options.datasetId, task: options.taskName },
          preferredPath: options.reopen, preserveCurrent: false, focus: false,
        });
        if (stillSelected() && workbenchState.detailTarget === options.detailAtStart) {
          setTaskPosition({ dataset_id: options.datasetId, task: options.taskName }, workbenchTaskBrowser().position());
        }
      }
    },
  });
}
function taskFeedback(kind = "task", resource = workbenchState.taskName, action = "mutate") {
  const dataset = workbenchState.datasetId;
  const selector = kind === "file" ? ".harbor-editor-head" : ".harbor-overview-head";
  return beginFeedback(() => kind !== "file" || (dataset === workbenchState.datasetId && resource === workbenchState.taskName)
    ? (kind === "file" ? taskDetailRoot() : workbenchRoot())?.querySelector(selector) : null, {
    key: JSON.stringify(["datasets", dataset, resource, kind, action]),
    page: "datasets", label: `${dataset || ""} / ${resource || ""}`,
    async onView() {
      const row = overviewRows().find(row => row.dataset.id === dataset && row.task?.directory === resource);
      if (row) await selectOverviewRow(row);
    },
  });
}
function bindHarborWorkbench() {
  const surface = workbenchRoot();
  if (!surface || surface.dataset.bound === "true") return;
  surface.dataset.bound = "true";
  surface.querySelector("[data-harbor-create-task]")?.addEventListener("click", createTask);
  surface.querySelector("[data-harbor-sync-manifest]")?.addEventListener("click", syncManifest);
  surface.querySelector("[data-harbor-state-selected]")?.addEventListener("click", mutateSelectedTaskState);
  surface.querySelector("[data-harbor-delete-selected]")?.addEventListener("click", deleteSelectedTasks);
  surface.querySelector("[data-harbor-show-trash]")?.addEventListener("change", event => {
    const location = captureDatasetsLocation();
    location.state.query.archived = event.target.checked;
    location.object = workbenchState.datasetFilter ? { dataset: workbenchState.datasetFilter } : {};
    location.state.query.scope = null;
    if (!checkDatasetLink(undefined, location) || !confirmDiscard()) { event.target.checked = workbenchState.showTrash; return; }
    workbenchState.showTrash = event.target.checked;
    const wasOpen = Boolean(workbenchState.detailTarget);
    workbenchState.detailTarget = null;
    taskSidebar?.close({ restoreFocus: false });
    workbenchState.taskSelection.clear();
    setOverviewSelection(null);
    updateTaskTableMode(wasOpen ? "object" : "replace");
  });
  surface.querySelector("[data-harbor-search]")?.addEventListener("input", event => {
    const previous = workbenchState.search;
    workbenchState.search = String(event.target.value || "");
    refreshOverviewAfterControls(() => {
      workbenchState.search = previous;
      event.target.value = previous;
    });
  });
  taskDetailRoot().querySelector("[data-harbor-new-file]")?.addEventListener("click", () => createFile("file"));
  taskDetailRoot().querySelector("[data-harbor-new-directory]")?.addEventListener("click", () => createFile("directory"));
  const upload = taskDetailRoot().querySelector("[data-harbor-upload-input]");
  taskDetailRoot().querySelector("[data-harbor-upload]")?.addEventListener("click", () => upload?.click());
  upload?.addEventListener("change", () => {
    const file = upload.files?.[0];
    upload.value = "";
    if (file) uploadFile(file);
  });
  taskDetailRoot().querySelector("[data-harbor-save]")?.addEventListener("click", saveFile);
  document.addEventListener("keydown", event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" && adminMode() && !event.target?.closest?.(".main-detail-reader") && !taskSidebar?.root.hidden) {
      event.preventDefault();
      saveFile();
    }
  });
  window.addEventListener("beforeunload", event => {
    if (!isHarborDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

function textNode(tag, value) {
  const node = document.createElement(tag);
  node.textContent = String(value ?? "");
  return node;
}

export {
  captureDatasetsLocation,
  canRestoreDatasetsLocation,
  restoreDatasetsLocation,
  activeCustomColumns,
  resumeTaskSidebar,
  suspendTaskSidebar,
  resumeTaskInventory,
  pauseTaskInventory,
  bindHarborWorkbench,
  confirmDiscard,
  createFile,
  createTask,
  deleteCustomColumn,
  fileActionMenu,
  harborColumns,
  initializeHarborWorkbench,
  isHarborDirty,
  mutateSelectedTaskState,
  deleteSelectedTasks,
  openCreateCustomColumn,
  openHarborWorkbench,
  overviewRows,
  refreshHarborInventory,
  renderHarborWorkbench,
  saveFile,
  setWorkbenchBusy,
  selectedTaskRows,
  selectOverviewRow,
  uploadFile,
  visibleOverviewRows,
  workbenchState,
};
