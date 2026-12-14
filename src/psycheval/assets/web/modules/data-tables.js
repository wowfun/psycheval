import { bindTableFill, canStartFill } from "./table-fill.js";
import { beginFeedback } from "./action-feedback.js";
import { matchesNumeric, validNumeric } from "../app/numeric-condition.js";
import { numericEditor, readNumericEditor, setNumericEditor } from "./numeric-filter.js";
import { bindToolbarMenus } from "./toolbar-menu.js";
import { createRecentState } from "./recent-state.js";
import { renderDateTime } from "./date-time.js";
import { bindTableFilterPopup } from "./table-filter-popup.js";
import { esc, hasMetricValue, listValue, t } from "./shared.js";

const TABLE_CONTROL_SELECTOR = "[data-table-fill-handle],input,button,a,select,textarea,label,details,[contenteditable='true'],[data-table-cell-editor],[data-workspace-report-control]";
const tableRowActivations = new WeakMap();
const localControls = createRecentState();
const tableAdapters = new Map();

function configureDataTable(tableId, adapter) { tableAdapters.set(tableId, adapter); }

function selectionColumn(options = {}) {
  return {
    key: "__select",
    valueType: "selection",
    select: true,
    label: t("select_rows", "Select rows"),
    selectionKey: row => row?.trial_key || "",
    selectionSet: new Set(),
    rowAriaLabel: key => `${t("select_row_for_export", "Select row for export")}: ${key}`,
    ...options,
  };
}
function agentNameFor(row) {
  if (row?.import_platform) return row.agent_name || t("trial_identity_missing", "Not provided");
  return row?.agent_name || row?.adapter || "-";
}
function rowToolSuccessRate(row) {
  const calls = row?.total_tool_calls;
  const errors = row?.total_tool_errors;
  if (!Number.isFinite(calls) || !Number.isFinite(errors) || calls <= 0 || errors < 0 || errors > calls) return null;
  return (calls - errors) / calls;
}
function releaseTableControls(tableId) { localControls.delete(tableId); }
function tableControls(tableId) {
  const controls = tableAdapters.get(tableId)?.controls?.() || localControls.get(tableId);
  if (!Object.prototype.hasOwnProperty.call(controls, "sort")) controls.sort = null;
  controls.direction ||= "asc";
  controls.filters ||= {};
  return controls;
}
function filterableColumns(columns) {
  return columns.filter(column => column.filterable || tableValueType(column) === "number");
}
function filterActive(filter) {
  return Array.isArray(filter) ? filter.length > 0 : Boolean(filter?.op || filter?.condition || filter?.values?.length);
}
function activeFilterValues(tableId, key) {
  const values = tableControls(tableId).filters?.[key];
  return Array.isArray(values) ? values : Array.isArray(values?.values) ? values.values : [];
}
function filterValue(row, column) {
  return filterValues(row, column)[0] || "-";
}
function filterValues(row, column) {
  if (column.filterValues) {
    return listValue(column.filterValues(row)).map(value => String(value || "").trim()).filter(Boolean);
  }
  const source = column.filterValue || column.value || (item => item?.[column.key]);
  const raw = source(row);
  const text = raw === null || raw === undefined || raw === "" ? "-" : String(raw);
  return [text];
}
function filterLabel(column, value) {
  return column.filterLabel ? column.filterLabel(value) : value;
}
function applyDataTableFilters(tableId, rows, columns) {
  const filters = tableControls(tableId).filters;
  const tests = [];
  for (const column of filterableColumns(columns)) {
    const filter = filters[column.key];
    const numeric = Array.isArray(filter?.values) ? filter.condition : filter;
    if (tableValueType(column) === "number" && validNumeric(numeric)) tests.push(row => matchesNumeric(numeric, column.value(row)));
    const choices = activeFilterValues(tableId, column.key);
    if (choices.length) {
      const selected = new Set(choices);
      tests.push(row => filterValues(row, column).some(value => selected.has(value)));
    }
  }
  return rows.filter(row => tests.every(test => test(row)));
}
function setFilterValues(tableId, key, values) {
  const controls = tableControls(tableId);
  const selected = Array.from(new Set(listValue(values).map(value => String(value))));
  if (selected.length) controls.filters[key] = selected;
  else delete controls.filters[key];
}
function setFilterValue(tableId, key, value, checked) {
  const selected = new Set(activeFilterValues(tableId, key));
  if (checked) selected.add(value);
  else selected.delete(value);
  setFilterValues(tableId, key, Array.from(selected));
}
function clearFilter(tableId, key) {
  delete tableControls(tableId).filters[key];
}
function toggleDataTableSort(tableId, key) {
  const controls = tableControls(tableId);
  if (controls.sort !== key) {
    controls.sort = key;
    controls.direction = "asc";
    return;
  }
  if (controls.direction === "asc") {
    controls.direction = "desc";
    return;
  }
  controls.sort = null;
  controls.direction = "asc";
}
function compareTableValues(left, right, type, direction) {
  const leftMissing = left === null || left === undefined || left === "" || (type === "number" && Number.isNaN(Number(left)));
  const rightMissing = right === null || right === undefined || right === "" || (type === "number" && Number.isNaN(Number(right)));
  if (leftMissing || rightMissing) return leftMissing === rightMissing ? 0 : leftMissing ? 1 : -1;
  const delta = type === "number" ? Number(left) - Number(right) : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" });
  return direction === "desc" ? -delta : delta;
}
function applyDataTableControls(tableId, rows, columns) {
  return sortDataTableRows(tableId, applyDataTableFilters(tableId, rows, columns), columns);
}
function sortDataTableRows(tableId, rows, columns) {
  const controls = tableControls(tableId);
  const sortColumn = columns.find(column => column.key === controls.sort && column.sortable);
  const out = [...rows];
  if (sortColumn) out.sort((left, right) => compareTableValues(sortColumn.value(left), sortColumn.value(right), tableSortType(sortColumn), controls.direction));
  return out;
}
const TABLE_VALUE_TYPES = new Set(["selection", "number", "datetime", "status", "enum", "text", "list", "scalar-list", "identity", "path", "markdown", "yaml"]);
function tableValueType(column = {}) {
  const explicit = String(column.valueType || "").toLowerCase();
  if (TABLE_VALUE_TYPES.has(explicit)) return explicit;
  if (column.select || column.sourceSelect) return "selection";
  if (column.numeric || column.type === "number") return "number";
  return "text";
}
function tableSortType(column = {}) {
  const valueType = tableValueType(column);
  return valueType === "number" || valueType === "datetime" ? "number" : "text";
}
function tableText(row, column) {
  const raw = column.value(row);
  return column.format ? column.format(raw, row) : (raw ?? "-");
}
function tableFullText(row, column) {
  const text = column.fullText ? column.fullText(row) : tableText(row, column);
  if (Array.isArray(text)) return text.join(", ");
  return String(text ?? "");
}
function tableValueAttributes(valueType, fullText = "", className = "", title = fullText) {
  const type = tableValueType({ valueType });
  const label = String(fullText ?? "");
  const classes = [className, `table-value-${type}`].filter(Boolean).join(" ");
  return `class="${esc(classes)}" data-value-type="${esc(type)}"${title ? ` title="${esc(title)}"` : ""}${label ? ` aria-label="${esc(label)}"` : ""}`;
}
function tableCellContent(html) {
  return `<div class="table-cell-content">${html}</div>`;
}
/** @param {{tableId: string, columns: any[], rows: any[], rowKey?: any, tableClass?: string, shellClass?: string, rowClass?: string | ((row: any) => string), rowAttrs?: string | ((row: any) => string), rowTitle?: any, emptyText?: string}} options */
function renderDataTable({ tableId, columns, rows, rowKey = null, tableClass = "", shellClass = "", rowClass = "", rowAttrs = "", rowTitle = null, emptyText = null }) {
  const controls = tableControls(tableId);
  const headers = columns.map(column => renderTableHeader(tableId, column, controls, rows)).join("");
  const metricExtents = new Map(columns.filter(column => column.metric).map(column => [column, metricExtent(column, rows)]));
  const rowOptions = { rowClass, rowAttrs, rowTitle, rowKey, metricExtents };
  const body = rows.length
    ? rows.map(row => renderTableRow(row, columns, rows, rowOptions)).join("")
    : `<tr><td class="table-empty" colspan="${columns.length}">${esc(emptyText || t("no_matching_rows", "No matching rows"))}</td></tr>`;
  return renderTableShell({ tableId, tableClass, shellClass, head: `<tr>${headers}</tr>`, body });
}
function renderTableShell({ tableId = "", tableClass = "", shellClass = "", head = "", body = "" }) {
  return `<div class="table-shell ${esc(shellClass)}"><div class="table-wrap" data-workspace-scroll><table class="data-table ${esc(tableClass)}"${tableId ? ` data-table-id="${esc(tableId)}"` : ""}>${head ? `<thead>${head}</thead>` : ""}<tbody>${body}</tbody></table></div></div>`;
}
function renderTableHeader(tableId, column, controls, rows = []) {
  if (column.select) return renderSelectionHeader(rows, column);
  const adapter = tableAdapters.get(tableId);
  const active = adapter?.isSorted ? adapter.isSorted(column.key) : controls.sort === column.key;
  const direction = adapter?.direction ? adapter.direction() : controls.direction;
  const mark = active ? (direction === "desc" ? "&#9660;" : "&#9650;") : "&#8597;";
  const label = column.sortable
    ? `<button class="sort-button ${active ? "active" : ""}" type="button" data-table-sort="${esc(column.key)}" title="${esc(column.description || column.label)}" aria-label="${esc(t("sort", "Sort"))} ${esc(column.label)}"><span class="sort-label">${esc(column.label)}</span><span class="sort-mark">${mark}</span></button>`
    : `<span class="static-head">${esc(column.label)}</span>`;
  const filterable = column.filterable || tableValueType(column) === "number";
  const filter = filterable ? renderFilterControl(tableId, column, rows) : "";
  const contentClass = filterable ? "table-head-cell table-head-inline" : "table-head-cell";
  const valueType = tableValueType(column);
  const ariaSort = column.sortable ? ` aria-sort="${active ? (direction === "desc" ? "descending" : "ascending") : "none"}"` : "";
  return `<th class="${column.numeric ? "num " : ""}table-value-${esc(valueType)}" data-value-type="${esc(valueType)}" data-table-column="${esc(column.key)}"${ariaSort}><div class="${contentClass}">${label}${filter}</div></th>`;
}
function renderFilterControl(tableId, column, rows) {
  const numeric = tableValueType(column) === "number" && column.filterMode !== "choices";
  const selected = new Set(activeFilterValues(tableId, column.key));
  const choices = !numeric || Boolean(column.filterValues);
  const values = !choices ? [] : tableAdapters.get(tableId)?.filterOptions?.(column, rows) ?? rows.flatMap(row => filterValues(row, column));
  const options = Array.from(new Set([...values, ...selected]))
    .sort((left, right) => left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" }));
  const applied = tableControls(tableId).filters[column.key];
  const count = selected.size + Number(numeric && Boolean(applied?.op || applied?.condition));
  const countText = count ? `<span class="filter-count">${esc(`${count} ${t("selected_count", "selected")}`)}</span>` : "";
  const editorId = `numeric-${encodeURIComponent(tableId)}:${encodeURIComponent(column.key)}`;
  const optionHtml = (numeric ? numericEditor(editorId, column.label, column.unit, column.metrics) : "") + (!choices ? "" : options.length
    ? options.map(value => `<label class="filter-option"><input type="checkbox" data-filter-key="${esc(column.key)}" value="${esc(value)}" ${selected.has(value) ? "checked" : ""}><span>${esc(filterLabel(column, value))}</span></label>`).join("")
    : `<p class="filter-empty">${esc(t("no_matching_rows", "No matching rows"))}</p>`);
  return `<details class="filter-control ${count ? "active" : ""}" name="peval-table-filter" data-filter-menu="${esc(column.key)}"><summary class="filter-button" aria-label="${esc(t("filter", "Filter"))} ${esc(column.label)}"><span class="filter-icon">&#9662;</span>${countText}</summary><div class="filter-menu" popover="manual"><div class="filter-menu-head"><strong>${esc(column.label)}</strong><div class="filter-menu-actions"><button class="action-button compact filter-clear" type="button" data-filter-clear="${esc(column.key)}" ${count ? "" : "disabled"}>${esc(t("clear", "Clear"))}</button><button class="action-button compact primary filter-apply" type="button" data-filter-apply="${esc(column.key)}" disabled>${esc(t("apply", "Apply"))}</button></div></div><div class="filter-options">${optionHtml}</div></div></details>`;
}
function selectionSetForColumn(column) {
  const value = typeof column?.selectionSet === "function" ? column.selectionSet() : column?.selectionSet;
  return value?.has && value.add && value.delete ? value : new Set();
}
function selectionKeyForRow(row, column) {
  if (typeof column?.selectable === "function" && !column.selectable(row)) return "";
  const value = typeof column?.selectionKey === "function" ? column.selectionKey(row) : row?.trial_key;
  return String(value || "");
}
function visibleSelectionState(rows, column) {
  const keys = rows.map(row => selectionKeyForRow(row, column)).filter(Boolean);
  const selected = selectionSetForColumn(column);
  const selectedCount = keys.filter(key => selected.has(key)).length;
  return {
    keys,
    checked: keys.length > 0 && selectedCount === keys.length,
    partial: selectedCount > 0 && selectedCount < keys.length,
  };
}
function setVisibleSelection(rows, column, checked) {
  const selected = selectionSetForColumn(column);
  visibleSelectionState(rows, column).keys.forEach(key => {
    if (checked) selected.add(key);
    else selected.delete(key);
  });
}
function renderSelectionHeader(rows, column = selectionColumn()) {
  const selection = visibleSelectionState(rows, column);
  return `<th class="select-col table-value-selection" data-value-type="selection"><label class="select-box"><input type="checkbox" data-table-select-visible="${esc(column.key)}" ${selection.checked ? "checked" : ""} ${selection.partial ? "data-partial=\"true\"" : ""} ${selection.keys.length ? "" : "disabled"} aria-label="${esc(column.headerAriaLabel || t("select_visible_rows", "Select visible rows"))}"><span></span></label></th>`;
}
function renderDataSelection(row, column = selectionColumn()) {
  const key = selectionKeyForRow(row, column);
  if (!key) {
    const reason = column.selectionDisabledReason?.(row);
    return reason ? `<input type="checkbox" disabled aria-label="${esc(reason)}" title="${esc(reason)}">` : '<span class="select-box-placeholder" aria-hidden="true"></span>';
  }
  const checked = selectionSetForColumn(column).has(key);
  const ariaLabel = typeof column.rowAriaLabel === "function" ? column.rowAriaLabel(key, row) : `${t("select_row_for_export", "Select row for export")}: ${key}`;
  return `<label class="select-box"><input type="checkbox" data-table-row-select="${esc(key)}" data-table-selection-column="${esc(column.key)}" ${checked ? "checked" : ""} aria-label="${esc(ariaLabel)}"><span></span></label>`;
}
function tableOptionValue(option, row, fallback = "") {
  return typeof option === "function" ? option(row) : (option || fallback);
}
function renderTableRow(row, columns, rows, options = {}) {
  const className = tableOptionValue(options.rowClass, row);
  const attrs = tableOptionValue(options.rowAttrs, row);
  const title = tableOptionValue(options.rowTitle, row);
  const titleAttr = title && !String(attrs).includes("title=") ? ` title="${esc(title)}"` : "";
  const rowKey = tableOptionValue(options.rowKey, row, row?.trial_key || row?.source_key || "");
  const keyAttr = rowKey ? ` data-table-row-key="${esc(rowKey)}"` : "";
  return `<tr class="${esc(className)}"${keyAttr}${attrs ? ` ${attrs}` : ""}${titleAttr}>${columns.map(column => renderDataCell(row, column, rows, options.metricExtents?.get(column))).join("")}</tr>`;
}
function renderDataCell(row, column, rows, extent = undefined) {
  if (column.select) return `<td class="select-col table-value-selection" data-value-type="selection">${column.html ? column.html(row) : renderDataSelection(row, column)}</td>`;
  const className = typeof column.className === "function" ? column.className(row) : column.className;
  const valueType = tableValueType(column);
  const edit = resolveTableCellEdit(column, row, false);
  const classes = [column.numeric ? "num" : "", `table-value-${valueType}`, edit ? "table-cell-editable" : "", column.metric ? metricCellShade(row, column, rows, extent) : "", className || ""].filter(Boolean).join(" ");
  const html = column.html ? column.html(row) : valueType === "datetime" ? renderDateTime(column.value(row)) : esc(tableText(row, column));
  const fullText = tableFullText(row, column);
  const title = column.cellTitle ? (column.cellTitle(row) || fullText) : fullText;
  const attrs = typeof column.cellAttrs === "function" ? column.cellAttrs(row) : (column.cellAttrs || "");
  const fillable = canStartFill(edit, valueType);
  const editableAttrs = edit ? ` tabindex="0" aria-keyshortcuts="Enter${fillable ? " Alt+ArrowDown Alt+ArrowUp" : ""}"` : "";
  const handle = fillable ? `<span data-table-fill-handle aria-hidden="true" title="${esc(t("fill_handle", "Drag to fill or press Alt + ↑/↓, then Enter"))}"></span>` : "";
  return `<td class="${classes}" data-table-column-key="${esc(column.key)}" data-value-type="${esc(valueType)}"${attrs ? ` ${attrs}` : ""}${title ? ` title="${esc(title)}"` : ""}${fullText ? ` aria-label="${esc(fullText)}"` : ""}${editableAttrs}><div class="table-cell-content">${html}</div>${handle}</td>`;
}
function metricExtent(column, rows) {
  let min = Infinity, max = -Infinity;
  for (const row of rows) {
    const value = column.value(row);
    if (!hasMetricValue(value)) continue;
    min = Math.min(min, Number(value)); max = Math.max(max, Number(value));
  }
  return { min, max };
}
function metricCellShade(row, column, rows, extent = metricExtent(column, rows)) {
  const value = column.value(row);
  if (!hasMetricValue(value)) return "metric-cell metric-missing";
  const { min, max } = extent;
  if (min > max) return "metric-cell metric-missing";
  if (min === max) return "metric-cell metric-shade-2";
  const scale = Math.max(Math.abs(min), Math.abs(max));
  const bucket = Math.max(0, Math.min(4, Math.round(((Number(value) / scale - min / scale) / (max / scale - min / scale)) * 4)));
  return `metric-cell metric-shade-${bucket}`;
}
function bindDataTableControls(root, options = {}) {
  if (!root) return;
  bindToolbarMenus(root);
  const config = options || {};
  const { tableId, columns = [], rows = [], rowKey = null } = config;
  if (!tableId) return;
  const rerender = typeof config.onChange === "function" ? config.onChange : (() => {});
  bindDataTableSelection(root, {
    columns,
    rows,
    onChange: typeof config.onSelectionChange === "function" ? config.onSelectionChange : rerender,
  });
  root.querySelectorAll("[data-table-sort]").forEach(button => {
    button.addEventListener("click", event => {
      event.stopPropagation();
      if (tableAdapters.get(tableId)?.onSort) {
        tableAdapters.get(tableId).onSort(button.dataset.tableSort);
        return;
      }
      toggleDataTableSort(tableId, button.dataset.tableSort);
      rerender();
    });
  });
  root.querySelectorAll("[data-numeric-editor]").forEach(editor => {
    const sync = () => { const menu = editor.closest("[data-filter-menu]"); if (menu) syncDataTableFilterDraft(menu, tableId, menu.dataset.filterMenu); };
    editor.addEventListener("input", sync); editor.addEventListener("change", sync);
  });
  root.querySelectorAll("[data-filter-key]").forEach(input => {
    input.addEventListener("change", event => {
      event.stopPropagation();
      const menu = dataTableFilterMenu(root, input.dataset.filterKey);
      syncDataTableFilterDraft(menu, tableId, input.dataset.filterKey);
    });
  });
  root.querySelectorAll("[data-filter-clear]").forEach(button => {
    button.addEventListener("click", event => {
      event.stopPropagation();
      const key = button.dataset.filterClear;
      const menu = dataTableFilterMenu(root, key);
      const numeric = menu?.querySelector("[data-numeric-editor]");
      if (numeric) setNumericEditor(numeric, null);
      menu?.querySelectorAll?.("[data-filter-key]").forEach(input => { input.checked = false; });
      syncDataTableFilterDraft(menu, tableId, key);
    });
  });
  root.querySelectorAll("[data-filter-apply]").forEach(button => {
    button.addEventListener("click", event => {
      event.stopPropagation();
      const key = button.dataset.filterApply;
      const menu = dataTableFilterMenu(root, key);
      const editor = menu?.querySelector("[data-numeric-editor]");
      if (editor) {
        const filter = numericFilterDraft(menu, editor);
        if (filter === undefined) return;
        if (filter) tableControls(tableId).filters[key] = filter;
        else clearFilter(tableId, key);
      } else setFilterValues(tableId, key, dataTableFilterDraftValues(menu));
      if (menu) menu.open = false;
      if (tableAdapters.get(tableId)?.onFilter) {
        setDataTableFilterApplyDisabled(root, true);
        const request = tableAdapters.get(tableId).onFilter();
        if (request?.finally) request.finally(() => setDataTableFilterApplyDisabled(root, false));
        return;
      }
      rerender();
    });
  });
  root.querySelectorAll("[data-filter-menu]").forEach(menu => {
    bindTableFilterPopup(menu, () => resetDataTableFilterDraft(menu, tableId));
    menu.addEventListener("toggle", () => resetDataTableFilterDraft(menu, tableId));
    menu.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && event.target.matches("[data-numeric-expression]")) {
        event.preventDefault();
        event.stopPropagation();
        if (event.target.reportValidity()) menu.querySelector("[data-filter-apply]").click();
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      menu.open = false;
      resetDataTableFilterDraft(menu, tableId);
      menu.querySelector("summary").focus();
    });
  });
  bindDataTableEditors(root, { tableId, columns, rows, rowKey, onChange: rerender });
}
function bindDataTableSelection(root, { columns = [], rows = [], onChange = null } = {}) {
  const selectionColumns = columns.filter(column => column?.select);
  if (!selectionColumns.length) return;
  const byKey = new Map(selectionColumns.map(column => [String(column.key), column]));
  root.querySelectorAll("[data-table-row-select]").forEach(input => {
    input.closest("label")?.addEventListener("click", event => event.stopPropagation());
    input.addEventListener("click", event => event.stopPropagation());
    input.addEventListener("change", event => {
      event.stopPropagation();
      const column = byKey.get(String(input.dataset.tableSelectionColumn || ""));
      const key = String(input.dataset.tableRowSelect || "");
      if (!column || !key) return;
      const selected = selectionSetForColumn(column);
      if (input.checked) selected.add(key);
      else selected.delete(key);
      syncDataTableSelection(root, { columns, rows });
      if (typeof onChange === "function") onChange();
    });
  });
  root.querySelectorAll("[data-table-select-visible]").forEach(input => {
    input.indeterminate = input.hasAttribute("data-partial");
    input.addEventListener("click", event => event.stopPropagation());
    input.addEventListener("change", event => {
      event.stopPropagation();
      const column = byKey.get(String(input.dataset.tableSelectVisible || ""));
      if (!column) return;
      setVisibleSelection(rows, column, input.checked);
      syncDataTableSelection(root, { columns, rows });
      if (typeof onChange === "function") onChange();
    });
  });
}
function syncDataTableSelection(root, { columns = [], rows = [] } = {}) {
  const selectionColumns = columns.filter(column => column?.select);
  const byKey = new Map(selectionColumns.map(column => [String(column.key), column]));
  root.querySelectorAll("[data-table-row-select]").forEach(input => {
    const column = byKey.get(String(input.dataset.tableSelectionColumn || ""));
    const key = String(input.dataset.tableRowSelect || "");
    if (column && key) input.checked = selectionSetForColumn(column).has(key);
  });
  root.querySelectorAll("[data-table-select-visible]").forEach(input => {
    const column = byKey.get(String(input.dataset.tableSelectVisible || ""));
    if (!column) return;
    const selection = visibleSelectionState(rows, column);
    input.checked = selection.checked;
    input.indeterminate = selection.partial;
    input.toggleAttribute("data-partial", selection.partial);
  });
}
function resolveTableCellEdit(column, row, includeSuggestions = true) {
  const source = typeof column?.edit === "function" ? column.edit(row) : column?.edit;
  if (!source || typeof source.commit !== "function" || tableValueType(column) === "selection") return null;
  const resolve = value => typeof value === "function" ? value(row) : value;
  return {
    ...source,
    value: resolve(source.value),
    options: resolve(source.options),
    suggestions: includeSuggestions ? resolve(source.suggestions) : undefined,
  };
}
function normalizeTableListValue(value) {
  const values = Array.isArray(value) ? value : String(value ?? "").split(/[,，]/);
  const out = [];
  const seen = new Set();
  values.forEach(item => {
    const normalized = String(item ?? "").trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  });
  return out;
}
function normalizeTableScalarListValue(value) {
  const values = Array.isArray(value) ? value : [value];
  const out = [];
  const seen = new Set();
  values.forEach(item => {
    const normalized = String(item ?? "").trim();
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  });
  return out;
}
function normalizeTableEditValue(valueType, value) {
  if (valueType === "list") return normalizeTableListValue(value);
  if (valueType === "scalar-list") return normalizeTableScalarListValue(value);
  if (["text", "enum"].includes(valueType)) return String(value ?? "").trim();
  return String(value ?? "");
}
function tableRowKey(row, rowKey) {
  const value = typeof rowKey === "function" ? rowKey(row) : row?.[rowKey] ?? row?.trial_key ?? row?.source_key;
  return String(value ?? "");
}
function isTableControlEvent(event, boundary) {
  const control = event.target?.closest?.(TABLE_CONTROL_SELECTOR);
  return control && boundary.contains(control);
}
function tableCellGestures(node) {
  const scope = node.closest("[data-table-id], table") || node;
  if (tableRowActivations.has(scope)) return tableRowActivations.get(scope);
  const gesture = { pending: null, doubleClick: null };
  let pressedAgain = null;
  function cancel() {
    clearTimeout(gesture.pending?.timer);
    gesture.pending = null;
    pressedAgain = null;
    gesture.doubleClick = null;
  }
  function cellFor(event) {
    const cell = event.target.closest?.("td");
    if (!cell || !scope.contains(cell)) return null;
    return isTableControlEvent(event, cell) && !event.target.closest("[data-table-detail-action]") ? null : cell;
  }
  scope.addEventListener("pointerdown", event => {
    const cell = cellFor(event);
    const repeat = cell && gesture.pending?.cell === cell;
    cancel();
    if (repeat) pressedAgain = cell;
  }, true);
  scope.addEventListener("click", event => {
    const cell = cellFor(event);
    const repeat = cell && (pressedAgain === cell || gesture.pending?.cell === cell);
    cancel();
    if (!cell) return;
    if (repeat) {
      gesture.doubleClick = event;
      return;
    }
    const pending = { cell, event, activate: null, timer: null };
    pending.timer = setTimeout(() => {
      gesture.pending = null;
      if (cell.isConnected && !cell.closest("[hidden]") && !cell.querySelector("[data-table-cell-editor]")) pending.activate?.();
    }, 250);
    gesture.pending = pending;
  }, true);
  for (const type of ["dblclick", "keydown", "pointercancel"]) scope.addEventListener(type, cancel, true);
  tableRowActivations.set(scope, gesture);
  return gesture;
}

function bindTableDetailAction(button, activate) {
  button.dataset.tableDetailAction = "";
  const gesture = tableCellGestures(button);
  button.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.detail) activate(event);
    else if (gesture.pending?.event === event) gesture.pending.activate = () => activate(event);
  });
}

function bindTableRowActivation(node, activate) {
  if (!node.hasAttribute("tabindex")) node.setAttribute("tabindex", "0");
  const gesture = tableCellGestures(node);
  node.addEventListener("click", event => {
    if (event.defaultPrevented || isTableControlEvent(event, node) || gesture.doubleClick === event) return;
    if (gesture.pending?.event === event) gesture.pending.activate = () => activate(event);
    else if (!event.target.closest?.("td")) activate(event);
  });
  node.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.repeat || event.target !== node || !["Enter", " "].includes(event.key)) return;
    if (event.key === "Enter" && node.matches(".table-cell-editable")) return;
    event.preventDefault();
    event.stopPropagation();
    activate(event);
  });
}
function bindDataTableEditors(root, { tableId, columns, rows, rowKey, onChange }) {
  if (!columns.length || !rows.length) return;
  const columnByKey = new Map(columns.map(column => [String(column.key), column]));
  const rowByKey = new Map(rows.map(row => [tableRowKey(row, rowKey), row]));
  const selector = `[data-table-id="${tableId}"]`;
  const tables = root.matches?.(selector) ? [root] : root.querySelectorAll(selector);
  tables.forEach(table => {
    bindTableFill(table, { tableId, onChange, resolve(cell) {
      const row = rowByKey.get(cell.closest("tr").dataset.tableRowKey);
      const column = columnByKey.get(cell.dataset.tableColumnKey);
      return { row, edit: row && resolveTableCellEdit(column, row, false) };
    } });
  });
  root.querySelectorAll(`[data-table-id="${tableId}"] [data-table-column-key]`).forEach(cell => {
    const column = columnByKey.get(cell.dataset.tableColumnKey);
    const row = rowByKey.get(cell.closest("[data-table-row-key]")?.dataset?.tableRowKey || "");
    if (!row || !cell.classList.contains("table-cell-editable")) return;
    const gesture = tableCellGestures(cell);
    const edit = event => {
      if (isTableControlEvent(event, cell)) return;
      event.preventDefault();
      event.stopPropagation();
      beginTableCellEdit(cell, { tableId, column, row, onChange });
    };
    cell.addEventListener("dblclick", edit);
    cell.addEventListener("click", event => { if (gesture.doubleClick === event) edit(event); });
    cell.addEventListener("keydown", event => {
      if (event.key !== "Enter" || event.currentTarget !== event.target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      beginTableCellEdit(cell, { tableId, column, row, onChange });
    });
  });
}
function beginTableCellEdit(cell, { tableId, column, row, onChange = null }) {
  if (!cell || cell.querySelector("[data-table-cell-editor]")) return null;
  const edit = resolveTableCellEdit(column, row);
  if (!edit) return null;
  const valueType = tableValueType(column);
  const renderedRowKey = cell.closest("[data-table-row-key]")?.dataset?.tableRowKey || "";
  const original = cell.innerHTML;
  const originalTitle = cell.getAttribute("title");
  const originalAriaLabel = cell.getAttribute("aria-label");
  const editor = document.createElement("div");
  editor.className = `table-cell-editor table-cell-editor-${valueType}`;
  editor.dataset.tableCellEditor = valueType;
  editor.addEventListener("click", event => event.stopPropagation());
  editor.addEventListener("dblclick", event => event.stopPropagation());
  let input = null;
  const scalarListValues = valueType === "scalar-list"
    ? normalizeTableScalarListValue(edit.value)
    : null;
  if (valueType === "enum") input = tableEnumEditor(edit.options, edit.value);
  else if (["markdown", "yaml"].includes(valueType)) {
    input = document.createElement("textarea");
    input.rows = valueType === "yaml" ? 6 : 4;
    input.value = String(edit.value ?? "");
  } else {
    input = document.createElement("input");
    input.type = "text";
    input.value = valueType === "scalar-list"
      ? ""
      : Array.isArray(edit.value)
        ? edit.value.join(", ")
        : String(edit.value ?? "");
    if (valueType === "scalar-list") input.placeholder = t("add_value", "Add value");
  }
  input.classList.add("table-cell-editor-control");
  input.setAttribute("aria-label", column.label || column.key);
  editor.appendChild(input);
  if (valueType === "list") editor.appendChild(renderTableSuggestions(input, edit.suggestions, { multiple: true, allowCustom: edit.allowCustom }));
  else if (valueType === "scalar-list") {
    editor.appendChild(renderTableScalarListSuggestions(input, edit.suggestions, scalarListValues));
  }
  else if (valueType === "text" && normalizeTableListValue(edit.suggestions).length) {
    editor.appendChild(renderTableSuggestions(input, edit.suggestions));
  }
  const status = document.createElement("div");
  status.className = "table-cell-editor-status";
  status.setAttribute("aria-live", "polite");
  editor.appendChild(status);
  let finished = false;
  let pending = false;
  const focusCell = (rowKey = renderedRowKey) => focusTableCell(tableId, rowKey, column.key, cell);
  let afterCancel = null;
  const closeEditor = () => {
    finished = true;
    if (editor.parentNode !== cell) return;
    cell.innerHTML = original;
    if (originalTitle === null) cell.removeAttribute("title");
    else cell.setAttribute("title", originalTitle);
    if (originalAriaLabel === null) cell.removeAttribute("aria-label");
    else cell.setAttribute("aria-label", originalAriaLabel);
  };
  const cancel = async () => {
    if (finished || pending) return;
    closeEditor();
    cell.focus();
    if (afterCancel) { await afterCancel(); focusCell(); }
  };
  const save = async () => {
    if (finished || pending) return;
    const editValue = valueType === "scalar-list"
      ? normalizeTableScalarListValue([...scalarListValues, input.value])
      : normalizeTableEditValue(valueType, input.value);
    if (edit.allowCustom === false) {
      const allowed = new Set(normalizeTableListValue(edit.suggestions));
      const values = Array.isArray(editValue) ? editValue : [editValue].filter(Boolean);
      const unknown = values.filter(value => !allowed.has(value));
      if (unknown.length) {
        status.textContent = `${t("choose_available_values", "Choose only available values")}: ${unknown.join(", ")}`;
        status.classList.add("danger");
        input.focus();
        return;
      }
    }
    const restoreFocus = editor.contains(document.activeElement);
    pending = true;
    editor.classList.add("pending");
    editor.setAttribute("aria-busy", "true");
    input.disabled = true;
    editor.querySelectorAll("button").forEach(button => { button.disabled = true; });
    status.textContent = t("saving", "Saving...");
    try {
      const result = await edit.commit(row, editValue);
      // Table refreshes defer while an editor is mounted, even for a no-op commit.
      closeEditor();
      if (typeof onChange === "function") await onChange();
      if (restoreFocus && document.activeElement === document.body) focusCell(result?.rowKey || renderedRowKey);
    } catch (error) {
      if (finished) {
        beginFeedback(cell.closest(".table-wrap"), { key: `table-refresh:${tableId}` }).error(error);
        return;
      }
      pending = false;
      editor.classList.remove("pending");
      editor.removeAttribute("aria-busy");
      input.disabled = false;
      editor.querySelectorAll("button").forEach(button => { button.disabled = false; });
      status.textContent = error?.message || String(error);
      afterCancel = error?.onEditorCancel || afterCancel;
      if (error?.savedContent) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = t("feedback_saved_content", "Current saved content");
        const content = document.createElement("pre");
        content.textContent = error.savedContent;
        details.append(summary, content);
        status.append(details);
      }
      status.classList.add("danger");
      input.focus();
    }
  };
  if (["markdown", "yaml"].includes(valueType)) editor.appendChild(tableEditorActions(save, cancel));
  input.addEventListener("keydown", event => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      cancel();
      return;
    }
    if (["markdown", "yaml"].includes(valueType)) {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        save();
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      save();
    }
  });
  if (!["markdown", "yaml"].includes(valueType)) {
    editor.addEventListener("focusout", () => {
      setTimeout(() => {
        if (!finished && !pending && !editor.contains(document.activeElement)) save();
      }, 0);
    });
  }
  cell.removeAttribute("title");
  cell.removeAttribute("aria-label");
  cell.replaceChildren(editor);
  input.focus();
  if (typeof input.select === "function" && valueType !== "enum") input.select();
  return { editor, input, save, cancel };
}
function tableEnumEditor(options, currentValue) {
  const select = document.createElement("select");
  listValue(options).forEach(option => {
    const item = typeof option === "object" ? option : { value: option, label: option };
    const node = document.createElement("option");
    node.value = String(item?.value ?? "");
    node.textContent = String(item?.label ?? item?.value ?? "");
    node.selected = node.value === String(currentValue ?? "");
    select.appendChild(node);
  });
  return select;
}
function renderTableSuggestions(input, suggestions, options = {}) {
  const multiple = Boolean(options.multiple);
  const strict = options.allowCustom === false;
  const candidates = normalizeTableListValue(suggestions);
  const known = new Set(candidates);
  const list = document.createElement("div");
  list.className = "table-cell-editor-suggestions";
  list.setAttribute("aria-label", t("suggestions", "Suggestions"));
  const sync = () => {
    const values = normalizeTableListValue(input.value);
    const selected = multiple
      ? new Set(values)
      : new Set([String(input.value || "").trim()].filter(Boolean));
    const active = multiple ? values.at(-1) || "" : String(input.value || "").trim();
    const query = strict && active && !known.has(active) ? active.toLocaleLowerCase() : "";
    list.querySelectorAll("button").forEach(button => {
      const active = selected.has(button.dataset.tableSuggestion);
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
      button.hidden = Boolean(query) && !active
        && !button.dataset.tableSuggestion.toLocaleLowerCase().includes(query);
    });
  };
  candidates.forEach(suggestion => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "source-tag-chip table-cell-editor-suggestion";
    button.dataset.tableSuggestion = suggestion;
    button.textContent = suggestion;
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      if (multiple) {
        const values = normalizeTableListValue(input.value);
        const active = values.at(-1) || "";
        const replacing = strict && active && !known.has(active);
        if (replacing) values.pop();
        const index = values.indexOf(suggestion);
        if (index >= 0 && !replacing) values.splice(index, 1);
        else if (index < 0) values.push(suggestion);
        input.value = normalizeTableListValue(values).join(", ");
      } else {
        input.value = suggestion;
      }
      sync();
      input.focus();
    });
    list.appendChild(button);
  });
  input.addEventListener("input", sync);
  sync();
  return list;
}
function renderTableScalarListSuggestions(input, suggestions, selectedValues) {
  const list = document.createElement("div");
  list.className = "table-cell-editor-suggestions";
  list.setAttribute("aria-label", t("suggestions", "Suggestions"));
  const candidates = normalizeTableScalarListValue([
    ...selectedValues,
    ...normalizeTableScalarListValue(suggestions),
  ]);
  const sync = () => {
    const selected = new Set(selectedValues);
    list.querySelectorAll("button").forEach(button => {
      const active = selected.has(button.dataset.tableSuggestion);
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
  };
  candidates.forEach(suggestion => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "source-tag-chip table-cell-editor-suggestion";
    button.dataset.tableSuggestion = suggestion;
    button.textContent = suggestion;
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      const index = selectedValues.indexOf(suggestion);
      if (index >= 0) selectedValues.splice(index, 1);
      else selectedValues.push(suggestion);
      sync();
      input.focus();
    });
    list.appendChild(button);
  });
  sync();
  return list;
}
function tableEditorActions(save, cancel) {
  const actions = document.createElement("div");
  actions.className = "table-cell-editor-actions";
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "action-button compact primary";
  saveButton.textContent = t("save", "Save");
  saveButton.addEventListener("click", save);
  const cancelButton = document.createElement("button");
  cancelButton.type = "button";
  cancelButton.className = "action-button compact";
  cancelButton.textContent = t("cancel", "Cancel");
  cancelButton.addEventListener("click", cancel);
  actions.append(saveButton, cancelButton);
  return actions;
}
function focusTableCell(tableId, rowKey, columnKey, fallback = null) {
  const candidates = Array.from(document.querySelectorAll(`[data-table-id="${tableId}"] [data-table-column-key]`));
  const cell = candidates.find(node => node.dataset.tableColumnKey === String(columnKey) && node.closest("[data-table-row-key]")?.dataset?.tableRowKey === String(rowKey)) || fallback;
  if (cell?.isConnected !== false) cell?.focus?.();
}
function dataTableFilterMenu(root, key) {
  return Array.from(root?.querySelectorAll?.("[data-filter-menu]") || [])
    .find(menu => menu.dataset.filterMenu === key) || null;
}
function dataTableFilterDraftValues(menu) {
  return Array.from(menu?.querySelectorAll?.("[data-filter-key]") || [])
    .filter(input => input.checked)
    .map(input => input.value);
}
function sameDataTableFilterValues(left, right) {
  if (left.length !== right.length) return false;
  const expected = new Set(right);
  return left.every(value => expected.has(value));
}
function numericFilterDraft(menu, editor) {
  const condition = readNumericEditor(editor);
  if (condition === undefined) return undefined;
  const values = dataTableFilterDraftValues(menu);
  if (values.length) return condition ? { condition, values } : values;
  return condition;
}
function syncDataTableFilterDraft(menu, tableId, key) {
  if (!menu) return;
  const values = dataTableFilterDraftValues(menu);
  const clear = menu.querySelector?.("[data-filter-clear]");
  const apply = menu.querySelector?.("[data-filter-apply]");
  const editor = menu.querySelector?.("[data-numeric-editor]");
  if (editor) {
    const condition = numericFilterDraft(menu, editor);
    clear.disabled = condition === null;
    apply.disabled = condition === undefined || JSON.stringify(condition) === JSON.stringify(tableControls(tableId).filters[key] || null);
    return;
  }
  if (clear) clear.disabled = values.length === 0;
  if (apply) apply.disabled = sameDataTableFilterValues(values, activeFilterValues(tableId, key));
}
function resetDataTableFilterDraft(menu, tableId) {
  if (!menu) return;
  const key = menu.dataset.filterMenu;
  const editor = menu.querySelector?.("[data-numeric-editor]");
  const filter = tableControls(tableId).filters[key];
  if (editor) setNumericEditor(editor, Array.isArray(filter) ? null : filter?.values ? filter.condition : filter);
  const selected = new Set(activeFilterValues(tableId, key));
  menu.querySelectorAll?.("[data-filter-key]").forEach(input => { input.checked = selected.has(input.value); });
  syncDataTableFilterDraft(menu, tableId, key);
}
function setDataTableFilterApplyDisabled(root, disabled) {
  root?.querySelectorAll?.("[data-filter-apply]").forEach(button => { button.disabled = disabled; });
}

export { renderTableShell, configureDataTable, activeFilterValues, filterActive, releaseTableControls, agentNameFor, applyDataTableControls, sortDataTableRows, applyDataTableFilters, beginTableCellEdit, bindDataTableControls, bindDataTableSelection, bindDataTableEditors, bindTableRowActivation, bindTableDetailAction, clearFilter, compareTableValues, dataTableFilterDraftValues, dataTableFilterMenu, filterLabel, filterValue, filterValues, filterableColumns, metricCellShade, normalizeTableEditValue, normalizeTableListValue, normalizeTableScalarListValue, renderDataCell, renderDataSelection, renderDataTable, renderFilterControl, renderSelectionHeader, renderTableHeader, renderTableRow, renderTableScalarListSuggestions, renderTableSuggestions, resetDataTableFilterDraft, resolveTableCellEdit, rowToolSuccessRate, sameDataTableFilterValues, selectionColumn, selectionKeyForRow, selectionSetForColumn, setDataTableFilterApplyDisabled, setFilterValue, setFilterValues, setVisibleSelection, syncDataTableSelection, syncDataTableFilterDraft, tableControls, tableCellContent, tableFullText, tableOptionValue, tableSortType, tableText, tableValueType, tableValueAttributes, toggleDataTableSort, visibleSelectionState };
