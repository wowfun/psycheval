// @ts-check
import { validNumeric } from "./numeric-condition.js";
import { validMetricId, validMetricSelection } from "./metric-contract.js";
import { SORT_KEYS as SORTS } from "./catalog-sort.js";
import { reviewColumnKey, validReviewFilters, BROWSER_VIEW_LIMIT, VIEW_NAME_MAX_CHARS, validGroupBy, upgradeScalarGrouping, SUMMARY_DEFAULTS } from "./workspace-view-contract.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const MAX_LOCATION_BYTES = 64 * 1024;
const FACETS = ["categories", "tags", "agents", "models", "tasks", "jobs", "providers", "datasets", "results", "review_comments"];
const HOME_QUERY = Object.freeze({ state: "active", search: "", page: 1, page_size: 100, sort: "last_turn_end", direction: "desc", metric_scope: "family", numeric: {}, flattened: false, review_filters: {}, ...Object.fromEntries(FACETS.map(key => [key, []])) });
const REPORT_QUERY = Object.freeze({ state: "active", search: "", page: 1, page_size: 50, kinds: [], datasets: [], jobs: [] });
const TABLE_QUERY = Object.freeze({ sort: null, direction: "asc", filters: {} });
const DATASET_QUERY = Object.freeze({ scope: null, registry_search: "", search: "", registry: TABLE_QUERY, tasks: TABLE_QUERY, archived: false, flattened: false });
const DATASET_SUMMARY = Object.freeze({ group_by: "dataset", chart_type: "bar", table_open: false, metrics: ["task_count", "rule_count", "rubric_count", "scoring_item_count"], comparison_groups: null });
const QUERIES = { home: HOME_QUERY, reports: REPORT_QUERY, datasets: DATASET_QUERY };
const DATASET_TARGET = ["dataset", "task", "entry", "file", "resource", "step", "item"];
const READER_TARGET = ["source", "report", "trajectory", "step", "tab"];
const SUMMARY = SUMMARY_DEFAULTS;
const STATS = new Set(["mean", "min", "q1", "p50", "q3", "p95", "max"]);

class WorkspaceLocationError extends Error {
  constructor(messageKey, message) { super(message); this.messageKey = messageKey; }
}
function invalid() { throw new WorkspaceLocationError("shared_link_invalid", "Invalid or unsupported workspace link"); }
function oversized() { throw new WorkspaceLocationError("shared_link_too_large", "Workspace link exceeds the 64 KiB limit"); }
function object(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) invalid();
  return value;
}
function strings(value) {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim() || item.includes("\0"))) invalid();
  return [...new Set(value.map(item => item.trim()))].sort();
}
function queryState(page, value = {}) {
  if (page === "datasets") return datasetQuery(value);
  const defaults = QUERIES[page];
  object(value, Object.keys(defaults));
  const result = /** @type {Record<string, any>} */ (structuredClone(defaults));
  for (const [key, item] of Object.entries(value)) {
    if (key === "review_filters") {
      if (!validReviewFilters(item)) invalid();
      result[key] = structuredClone(item);
    } else if (key === "numeric") {
      if (!item || typeof item !== "object" || Array.isArray(item) || Object.entries(item).some(([k, v]) => !validMetricId(k) || !validNumeric(v))) invalid();
      result[key] = structuredClone(item);
    } else if (Array.isArray(defaults[key])) result[key] = strings(item);
    else if (typeof item !== typeof defaults[key]) invalid();
    else result[key] = item;
  }
  if (!["active", "archived", "all"].includes(result.state) || typeof result.search !== "string" || result.search.includes("\0")) invalid();
  if (!Number.isSafeInteger(result.page) || result.page < 1 || !Number.isSafeInteger(result.page_size) || result.page_size < 1 || result.page_size > 100) invalid();
  if (page === "home" && (!(SORTS.has(result.sort) || reviewColumnKey(result.sort) || result.sort.startsWith("metric:") && validMetricId(result.sort.slice(7))) || !["asc", "desc"].includes(result.direction))) invalid();
  if (page === "home" && !["root", "family"].includes(result.metric_scope)) invalid();
  if (page === "home" && result.review_comments.some(key => !["commented", "uncommented"].includes(key))) invalid();
  if (page === "reports" && result.kinds.some(key => !["session", "dataset", "job", "unassociated"].includes(key))) invalid();
  return result;
}
function identifier(value) { return typeof value === "string" && Boolean(value) && !/[\x00-\x1f\x7f]/.test(value); }
function pathSegment(value) { return identifier(value) && !/[\\/]/.test(value) && value !== "." && value !== ".."; }
function columnKey(value) { return identifier(value) && /^(?:[a-z][a-z0-9_]*|(?:item-)?meta:.+)$/.test(value) && !Object.hasOwn(Object.prototype, value); }
function datasetTable(value) {
  object(value, Object.keys(TABLE_QUERY));
  const { sort, direction, filters } = { ...TABLE_QUERY, ...value };
  if (sort !== null && !columnKey(sort) || !["asc", "desc"].includes(direction)) invalid();
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) invalid();
  const pairs = Object.entries(filters).map(([key, list]) => {
    if (columnKey(key) && validNumeric(list)) return [key, list];
    if (key === "scoring_comment_count" && validNumeric(list?.condition) && Array.isArray(list.values) && list.values.every(item => ["commented", "uncommented"].includes(item))) return [key, { condition: list.condition, values: [...new Set(list.values)].sort() }];
    if (!columnKey(key) || !Array.isArray(list) || list.some(item => typeof item !== "string" || item.includes("\0"))) invalid();
    return [key, [...new Set(list)].sort()];
  });
  return { sort, direction, filters: Object.fromEntries(pairs) };
}
function datasetQuery(value) {
  object(value, Object.keys(DATASET_QUERY));
  const query = { ...DATASET_QUERY, ...value };
  if (query.scope !== null && !pathSegment(query.scope)) invalid();
  for (const key of ["search", "registry_search"]) if (typeof query[key] !== "string" || query[key].includes("\0")) invalid();
  if (typeof query.archived !== "boolean" || typeof query.flattened !== "boolean") invalid();
  return { ...query, tasks: datasetTable(query.tasks), registry: datasetTable(query.registry) };
}
function comparisonGroups(value) {
  if (value === null) return null;
  if (!Array.isArray(value) || value.some(key => key !== null && (typeof key !== "string" || !key || key.includes("\0")))) invalid();
  return [...new Set(value)].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0);
}
function datasetSummaryMetric(key) {
  return DATASET_SUMMARY.metrics.includes(key) || columnKey(key) && /^(?:item-)?meta:[^/]+$/.test(key);
}
function datasetSummaryFilter(key) {
  if (DATASET_SUMMARY.metrics.includes(key)) return true;
  const [column, kind, option, ...extra] = key.split("/");
  return datasetSummaryMetric(column) && !DATASET_SUMMARY.metrics.includes(column) && !extra.length &&
    (["number", "boolean"].includes(kind) ? option === undefined : ["enum", "list"].includes(kind) && option !== "");
}
function datasetSummary(value = {}) {
  object(value, [...Object.keys(DATASET_SUMMARY), "numeric"]);
  if (value.numeric !== undefined && (!value.numeric || typeof value.numeric !== "object" || Array.isArray(value.numeric) || Object.entries(value.numeric).some(([key, v]) => !datasetSummaryFilter(key) || !validNumeric(v)))) invalid();
  const summary = { ...DATASET_SUMMARY, ...value };
  if (!columnKey(summary.group_by) || !["overall", "dataset", "category", "difficulty", "tags"].includes(summary.group_by) && !summary.group_by.startsWith("meta:")) invalid();
  if (!["bar", "pie"].includes(summary.chart_type) || typeof summary.table_open !== "boolean") invalid();
  if (!Array.isArray(summary.metrics) || !summary.metrics.every(datasetSummaryMetric) || new Set(summary.metrics).size !== summary.metrics.length) invalid();
  return { ...summary, metrics: [...summary.metrics], comparison_groups: comparisonGroups(summary.comparison_groups) };
}
function summaryState(value = {}) {
  object(value, [...Object.keys(SUMMARY), "numeric"]);
  if (value.numeric !== undefined && (!value.numeric || typeof value.numeric !== "object" || Array.isArray(value.numeric) || Object.entries(value.numeric).some(([key, v]) => !(STATS.has(key) || key === "count") || !validMetricId(v?.metric) || !validNumeric(v?.condition)))) invalid();
  const result = { ...SUMMARY, ...value };
  if (!validGroupBy(result.group_by) || !STATS.has(result.statistic) || typeof result.table_open !== "boolean") invalid();
  if (!["bar", "radar"].includes(result.chart_type)) invalid();
  if (result.metrics !== null && !validMetricSelection(result.metrics)) invalid();
  if (result.metrics !== null) result.metrics = [...result.metrics];
  result.group_by = [...result.group_by];
  result.comparison_groups = comparisonGroups(result.comparison_groups);
  return result;
}
function viewSnapshots(values = []) {
  if (!Array.isArray(values) || values.length > BROWSER_VIEW_LIMIT) invalid();
  return values.map(value => {
    object(value, ["name", "filters"]);
    if (typeof value.name !== "string" || !value.name || [...value.name].length > VIEW_NAME_MAX_CHARS) invalid();
    object(value.filters, ["state", "search", "numeric", "review_filters", ...FACETS]);
    const full = queryState("home", value.filters);
    return { name: value.name, filters: Object.fromEntries(["state", "search", ...(Object.keys(full.review_filters).length ? ["review_filters"] : []), ...(Object.keys(full.numeric).length ? ["numeric"] : []), ...FACETS].map(key => [key, full[key]])) };
  }).map(view => ({ view, key: stable(view) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    .map(entry => entry.view);
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function differences(value, defaults) {
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => stable(item) !== stable(defaults[key])));
}
function normalizeLocationState(page, value = {}) {
  if (page === "datasets") {
    object(value, ["query", "summary"]);
    return { query: queryState(page, value.query), summary: datasetSummary(value.summary) };
  }
  object(value, ["query", "views", "summary"]);
  if (page !== "home" && (value.views !== undefined || value.summary !== undefined)) invalid();
  return {
    query: queryState(page, value.query),
    ...(page === "home" ? { views: viewSnapshots(value.views), summary: summaryState(value.summary) } : {}),
  };
}
function encodePayload(page, value) {
  const state = normalizeLocationState(page, value);
  const query = differences(state.query, QUERIES[page]);
  if (page === "datasets") {
    for (const table of ["tasks", "registry"]) {
      if (query[table]) query[table] = differences(query[table], TABLE_QUERY);
    }
  }
  const payload = { v: 4 };
  if (Object.keys(query).length) payload.query = query;
  if ("views" in state && state.views?.length) payload.views = state.views.map(view => ({ ...view, filters: differences(view.filters, HOME_QUERY) }));
  if (state.summary) {
    const summary = differences(state.summary, page === "datasets" ? DATASET_SUMMARY : SUMMARY);
    if (Object.keys(summary).length) payload.summary = summary;
  }
  if (Object.keys(payload).length === 1) return "";
  const bytes = encoder.encode(stable(payload));
  if (bytes.length > MAX_LOCATION_BYTES) oversized();
  const chunks = [];
  for (let start = 0; start < bytes.length; start += 8192) chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  return "#view=" + btoa(chunks.join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}
function normalizeLocationObject(page, value = {}) {
  object(value, page === "datasets" ? DATASET_TARGET : READER_TARGET);
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string" || !item || item.includes("\0")) invalid();
    result[key] = item;
  }
  if (page === "datasets") {
    for (const key of ["dataset", "task", "entry"]) if (result[key] && !pathSegment(result[key])) invalid();
    if ((result.task || result.entry) && !result.dataset || result.task && result.entry) invalid();
    if ((result.file || result.resource) && !result.task || result.file && result.resource) invalid();
    if ((result.step || result.item) && !result.file) invalid();
    if (result.file && (!result.file.split("/").every(pathSegment) || /^[a-z]:/i.test(result.file))) invalid();
    if (result.resource && !["skills", "files", "prepare"].includes(result.resource)) invalid();
    return result;
  }
  if (result.source && result.report || page === "reports" && (result.source || result.trajectory || result.step)) invalid();
  if ((result.trajectory || result.step) && !result.source) invalid();
  const tabs = result.source ? ["trajectory", "task", "verification", "info", "timing"] : result.report && page === "reports" ? ["preview", "associations"] : ["preview"];
  if (result.tab && (!result.source && !result.report || !tabs.includes(result.tab))) invalid();
  return result;
}
function encodeWorkspaceLocation(page, value = {}, origin = "") {
  const target = normalizeLocationObject(page, value.object);
  const params = new URLSearchParams(Object.entries(target).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  const href = `${page === "home" ? "/" : "/" + page}${params.size ? "?" + params : ""}${encodePayload(page, value.state || {})}`;
  if (encoder.encode(origin + href).length > MAX_LOCATION_BYTES) oversized();
  return origin + href;
}
function decodeWorkspaceLocation(page, location) {
  if (encoder.encode(location.href || `${location.search || ""}${location.hash || ""}`).length > MAX_LOCATION_BYTES) oversized();
  const params = new URLSearchParams(location.search || "");
  if (page === "datasets" && [...params.keys()].some(key => !DATASET_TARGET.includes(key))) invalid();
  const target = {};
  for (const key of page === "datasets" ? DATASET_TARGET : READER_TARGET) {
    if (params.getAll(key).length > 1) invalid();
    if (params.has(key)) target[key] = params.get(key);
  }
  let payload = {};
  if (location.hash) {
    if (!location.hash.startsWith("#view=")) invalid();
    const encoded = location.hash.slice(6);
    if (!/^[A-Za-z0-9_-]+$/.test(encoded)) invalid();
    try {
      const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), char => char.charCodeAt(0));
      payload = JSON.parse(decoder.decode(bytes));
    } catch { invalid(); }
    object(payload, ["v", "query", "views", "summary"]);
    if (payload.v !== 4) invalid();
    if (page === "home" && typeof payload.summary?.group_by === "string") {
      payload.summary.group_by = upgradeScalarGrouping(payload.summary.group_by);
    }
  }
  const { v: _version, ...state } = payload;
  return { object: normalizeLocationObject(page, target), state: normalizeLocationState(page, state) };
}

export { MAX_LOCATION_BYTES, HOME_QUERY, REPORT_QUERY, DATASET_SUMMARY, SUMMARY, normalizeLocationObject, normalizeLocationState, encodeWorkspaceLocation, decodeWorkspaceLocation };
