import { adminMode, canAnnotate, esc, t } from "./shared.js";
import { serveApi } from "./http.js";
import { snapshotWorkspace } from "../app/workspace-runtime.js";
import { watchOperation } from "./operation-feedback.js";
import { beginFeedback } from "./action-feedback.js";
import { createCommentDisclosure, openCommentsModal, renderCommentCellPreview, commentStatusLabel } from "./comments-ui.js";
import { bindDataTableControls, renderDataTable } from "./data-tables.js";
import { createDeferredRenderRegion } from "./deferred-render.js";
import { customColumnEditor, fillCustomColumn, encodeCustomColumnKey, formatCustomColumnValue, openCustomColumnModal, parseCustomColumnInput, UNCHANGED_METADATA_SENTINEL } from "./task-custom-columns.js";

const readers = new Set();
const resource = source => `/api/result-annotations/${encodeURIComponent(source)}`;
const reviewKey = column => `${column.granularity}:${column.id}`;
const sourceKey = row => row.source_key || row.trial_key;
const resultSelectionKey = row => JSON.stringify([sourceKey(row), row.scoring_result?.key ?? row.scoring_result?.index ?? null]);
const decodeResultSelection = key => JSON.parse(key);
// Both table controls operate on the same source-to-verdict map. Only DOM keys are encoded.
function createTrialSelection() {
  const selected = new Map();
  const rowSelection = {
    get size() { return selected.size; },
    [Symbol.iterator]: () => selected.keys(),
    has: source => selected.has(source),
    add(source) { if (!selected.has(source)) selected.set(source, new Set([null])); },
    delete: source => selected.delete(source),
    clear: () => selected.clear(),
  };
  const resultSelection = {
    get size() {
      let count = 0;
      for (const items of selected.values()) count += items.size;
      return count;
    },
    *[Symbol.iterator]() {
      for (const [source, items] of selected) for (const item of items) yield JSON.stringify([source, item]);
    },
    has(key) {
      const [source, item] = decodeResultSelection(key);
      return selected.get(source)?.has(item) ?? false;
    },
    add(key) {
      const [source, item] = decodeResultSelection(key);
      if (!selected.has(source)) selected.set(source, new Set());
      selected.get(source).add(item);
    },
    delete(key) {
      const [source, item] = decodeResultSelection(key);
      const items = selected.get(source);
      if (items?.delete(item) && !items.size) selected.delete(source);
    },
    targets() {
      return Array.from(selected, ([source, items]) =>
        Array.from(items, item => [source, typeof item === "string" ? item : null])).flat();
    },
  };
  return { rowSelection, resultSelection };
}
let refreshTimer;
const resultRowKey = row => row.scoring_result ? resultSelectionKey(row) : sourceKey(row);

function catalogReviewsChanged(page) {
  for (const reader of readers) reader.refresh(page);
}

function changed(source, updates, generation) {
  for (const reader of readers) if (reader.source === source) reader.apply(updates, generation);
  if (snapshotWorkspace().context?.page === "home") {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(async () => {
      if (snapshotWorkspace().context?.page !== "home") return;
      const { loadCatalogPage } = await import("./serve-catalog.js");
      await loadCatalogPage({}, { force: true, preserveInteractive: true });
    }, 80);
  }
}

function commentOptions(source, item) {
  const url = `${resource(source)}/items/${encodeURIComponent(item.key)}/comments`;
  async function write(method, comment, body) {
    const payload = await serveApi(comment ? `${url}/${encodeURIComponent(comment.id)}` : url,
      { method, ifMatch: comment?.revision, body: body === undefined ? undefined : { body } });
    item.comments = payload.comments;
    changed(source, [{ target: item.key, comments: item.comments }], payload.generation);
    return item.comments;
  }
  return { comments: item.comments, canCreate: canAnnotate(),
    onCreate: body => write("POST", null, body), onUpdate: (c, body) => write("PATCH", c, body), onDelete: c => write("DELETE", c) };
}

function valueColumn(column) {
  const isItem = column.granularity === "item";
  const values = row => isItem ? row.scoring_result?.values : row.trial_values;
  const value = row => values(row)?.[column.id] ?? null;
  const label = isItem ? `${column.key} · ${t("scoring_item", "Scoring item")}` : column.key;
  return { key: reviewKey(column), label, value, presence: () => true,
    sortable: column.type !== "list", filterable: true, filterMode: "choices",
    valueType: ({ number: "number", boolean: "enum", enum: "enum", list: "list" })[column.type] || "text",
    format: raw => formatCustomColumnValue(raw, column.type),
    edit(row) {
      if (!(adminMode() || canAnnotate() && column.annotator_editable) || isItem && !row.scoring_result?.key) return null;
      const previous = value(row);
      const target = isItem ? row.scoring_result.key : "trial";
      const editor = customColumnEditor(column, previous, async (_row, input) => {
        if (input === UNCHANGED_METADATA_SENTINEL) return;
        const next = parseCustomColumnInput(column.type, input, column.options);
        if (JSON.stringify(next) === JSON.stringify(previous)) return;
        const payload = await serveApi(`${resource(sourceKey(row))}/cell`, { method: "PATCH", body: { target, column: column.id, previous, value: next } });
        const owner = isItem ? row.scoring_result : row;
        const field = isItem ? "values" : "trial_values";
        owner[field] = { ...owner[field], [column.id]: payload.value };
        changed(sourceKey(row), [{ target, column: column.id, value: payload.value }], payload.generation);
      });
      const source = sourceKey(row);
      return {
        ...editor, fillKey: isItem ? resultRowKey(row) : source, ownerKey: source,
        owner: { source }, target: { target, previous },
        commitFill: changes => fillCustomColumn(column, changes,
          groups => serveApi("/api/trial-columns/cells", { method: "PATCH", body: { column: column.id, groups } }),
          ({ source, cells }, _saved, generation) => {
            changed(source, cells.map(({ target, value }) => ({ target, column: column.id, value })), generation);
          }),
      };
    },
  };
}

function resultColumns(definitions, flattened) {
  const columns = [];
  if (flattened) {
    columns.push({ key: "result_trial", label: t("trial", "Trial"), value: row => row.trial_name || sourceKey(row) });
    columns.push({ key: "result_step", label: t("step", "Step"), value: row => row.result_step });
    for (const [field, label] of [["type", t("type", "Type")], ["id", t("scoring_item", "Scoring item")], ["status", t("verdict", "Verdict")], ["score", t("item_score", "Item score")]]) {
      columns.push({ key: `result_${field}`, label, value: row => row.scoring_result?.[field], sortable: true });
    }
  }
  columns.push({ key: "result_comments", label: t(flattened ? "scoring_comments" : "result_comment_count", flattened ? "Scoring comments" : "Result comment count"),
    value: row => flattened ? row.scoring_result?.comments?.length : row.result_comment_count,
    filterable: true, filterLabel: commentStatusLabel, filterValues: row => [(flattened ? row.scoring_result?.comments?.length : row.result_comment_count) ? "commented" : "uncommented"],
    ...(flattened ? { html: row => row.scoring_result?.key ? renderCommentCellPreview(row.scoring_result.comments, { canAdd: canAnnotate(), ariaLabel: t("scoring_comments", "Scoring comments"), buttonAttrs: `data-result-comments="${esc(resultRowKey(row))}"` })
      : row.scoring_result ? esc(t("ambiguous_result", "No unique item ID")) : "" } : { sortable: true }) });
  columns.push(...definitions.filter(c => flattened || c.granularity === "trial").map(valueColumn));
  return columns;
}

function openResultComments(row, opener) {
  openCommentsModal({ title: row.scoring_result.id, subtitle: [row.trial_name || row.task_name, row.result_step].filter(Boolean).join(" · "),
    opener, ...commentOptions(sourceKey(row), row.scoring_result) });
}

function reviewResultDetail(source, item, columns, detail) {
  if (!item.key) {
    const notice = document.createElement("p");
    notice.textContent = t("ambiguous_result", "No unique item ID");
    detail.append(notice);
    return;
  }
  const thread = createCommentDisclosure(t("scoring_comments", "Scoring comments"), commentOptions(source, item));
  if (canAnnotate() || item.comments.length) detail.append(thread.element);
  const host = document.createElement("div");
  detail.append(host);

  const row = { source_key: source, scoring_result: item };
  const deferred = createDeferredRenderRegion({
    root: () => host, selector: "[data-table-cell-editor]", onFlush: cells,
  });
  function cells() {
    if (deferred.defer()) return;
    deferred.clear();
    const editColumns = columns.filter(c => c.granularity === "item").map(valueColumn).map(c => ({ ...c, sortable: false, filterable: false }));
    if (!editColumns.length) { host.replaceChildren(); return; }
    const options = { tableId: "result-fields", columns: editColumns, rows: [row], rowKey: resultRowKey };
    host.innerHTML = renderDataTable(options);
    bindDataTableControls(host, { ...options, onChange: cells });
  }
  cells();
  return fields => {
    if (fields.columns) columns = fields.columns;
    if (fields.columns || fields.values) cells();
    if (fields.comments) {
      thread.setComments(item.comments);
      if (!thread.element.parentNode && item.comments.length) host.before(thread.element);
    }
  };
}

function createReviewSource(source, request) {
  const views = new Set();
  let sheet = null;
  let operation = 0;
  let pendingPage;

  function sync(target, fields) {
    for (const view of views) view.sync(target, fields);
  }

  function apply(updates, generation) {
    if (!sheet || sheet.annotation_error || generation <= sheet.generation) return;
    // A single generation can contain changes to several results of this Trial.
    if (generation === sheet.generation + 1) sheet.generation = generation;
    const items = new Map(sheet.scoring_results.map(item => [item.key, item]));
    for (const { target, column, value, comments } of updates) {
      if (target === "trial") {
        sheet.trial_values[column] = value;
        continue;
      }
      const item = items.get(target);
      if (!item) continue;
      if (comments) item.comments = comments;
      else item.values = { ...item.values, [column]: value };
      sync(target, comments ? { comments: true } : { values: true });
    }
  }

  function update(next) {
    const previous = sheet;
    if (!previous) { sheet = next; return; }
    if (previous.annotation_error || next.annotation_error ||
        previous.scoring_results.length !== next.scoring_results.length ||
        previous.scoring_results.some((item, index) => item.key !== next.scoring_results[index].key)) {
      sheet = next;
      for (const view of views) view.reset();
      return;
    }
    const definitionsChanged = previous.trial_columns_revision !== next.trial_columns_revision;
    // Keep references held by paginated rows and active editors.
    sheet = { ...next, scoring_results: previous.scoring_results };
    for (const [index, item] of previous.scoring_results.entries()) {
      if (!item.key) continue;
      const updated = next.scoring_results[index];
      const fields = {};
      if (definitionsChanged) fields.columns = next.trial_columns;
      if (JSON.stringify(item.comments) !== JSON.stringify(updated.comments)) fields.comments = true;
      if (JSON.stringify(item.values) !== JSON.stringify(updated.values)) fields.values = true;
      Object.assign(item, updated);
      if (Object.keys(fields).length) sync(item.key, fields);
    }
  }

  async function read(page) {
    if (page && page.generation <= sheet?.generation &&
        page.trial_columns_revision === sheet.trial_columns_revision) return;
    const token = ++operation;
    let next;
    try {
      next = await request(resource(source));
    } catch (failure) {
      if (token !== operation) return;
      if (!sheet) sheet = { annotation_error: true };
      else for (const view of views) view.error(failure.message);
      return;
    }
    if (token !== operation || next.generation < sheet?.generation) return;
    update(next);
    if (pendingPage) {
      const latest = pendingPage;
      pendingPage = null;
      await read(latest);
    }
  }

  function bind(rows, resultKeys) {
    if (!sheet || sheet.annotation_error) return null;
    const byId = new Map(sheet.scoring_results.filter(item => item.key)
      .map(item => [resultKeys ? item.key : item.id, item]));
    for (const row of rows) {
      const id = resultKeys ? resultKeys[row.key] : row.id;
      row.annotation = byId.get(id) || { key: null };
    }
    return { mount: (item, detail) => reviewResultDetail(source, item, sheet.trial_columns, detail) };
  }

  return {
    source, request, views, apply, bind, ready: read(),
    get failed() { return sheet?.annotation_error; },
    refresh(page) {
      if (!sheet) pendingPage = page;
      else void read(page);
    },
    destroy() { operation++; },
  };
}

function observeResults(source, request, view) {
  let reader = [...readers].find(entry => entry.source === source && entry.request === request);
  if (!reader) {
    reader = createReviewSource(source, request);
    readers.add(reader);
  }
  reader.views.add(view);
  return {
    ready: reader.ready, bind: reader.bind,
    get failed() { return reader.failed; },
    destroy() {
      reader.views.delete(view);
      if (!reader.views.size) {
        readers.delete(reader);
        reader.destroy();
      }
    },
  };
}

function reportColumnIssues(feedback, result) {
  if (!result?.stopped && !result?.failures.length) return;
  if (!("changed" in result)) {
    feedback.error(result.failures.map(f => f.source + ": " + f.error).join("\n"));
    return false;
  }
  const details = result.failures.map(f => f.source + ": " + f.error);
  if (result.stopped) details.unshift(result.stopped);
  feedback.error(t("review_fill_incomplete", "{changed} cells filled, {failed} sources failed, {remaining} sources remaining")
    .replace("{changed}", result.changed).replace("{failed}", result.failures.length).replace("{remaining}", result.remaining_sources || 0), { details });
  return false;
}

async function finishColumnMutation(response, feedback, refresh) {
  if (!response.id) {
    await refresh();
    reportColumnIssues(feedback, response.result || response);
    return;
  }
  await watchOperation(response.id, {
    feedback, showProgress: false,
    onProgress({ item_progress: progress }) {
      if (progress) feedback.pending(`${progress.completed}/${progress.total}`);
    },
    async onComplete(operation) {
      await refresh();
      return reportColumnIssues(feedback, operation.successes?.[0]?.result);
    },
  });
}

async function manageColumn(opener, previous, { columns, query, selected, selectedItems, refresh, remove }) {
  const feedback = beginFeedback("#leaderboard .leaderboard-action-row", { key: "home:columns", page: "home" });
  try {
    if (remove) {
      if (!window.confirm(`${t("delete", "Delete")} · ${previous.key}?`)) return;
      const result = await serveApi("/api/trial-columns", { method: "PATCH", body: { previous, column: null } });
      await finishColumnMutation(result, feedback, refresh);
      return;
    }
    const scope = { query, selected, selected_items: selectedItems };
    const counts = await serveApi("/api/trial-columns/targets", { method: "POST", body: scope });
    openCustomColumnModal({ trial: true, mode: previous ? "edit" : "create", opener,
      column: previous && { ...previous, rawKey: previous.key, annotatorEditable: previous.annotator_editable },
      keyExists: key => columns.some(c => encodeCustomColumnKey(c.key, c.granularity) === key),
      scopeCounts: granularity => ({ ...counts[granularity === "item" ? "item" : "trial"], limit: counts.limit }),
      async onSubmit({ key, type, options, annotatorEditable, defaultValue, scope: choice, granularity }) {
        const level = previous?.granularity || (granularity === "item" ? "item" : "trial");
        const result = await serveApi("/api/trial-columns", { method: "PATCH", body: { previous,
          ...(defaultValue != null ? { generation: counts.generation } : {}),
          column: { key, type, options, granularity: level, annotator_editable: annotatorEditable } } });
        const reload = () => refresh(!previous && level === "item" ? { flattened: true, page: 1 } : {});
        if (defaultValue != null) {
          const definition = result.trial_columns.find(c => c.key === key && c.granularity === level);
          try {
            const fill = await serveApi("/api/trial-columns/fill", { method: "POST", body: { ...scope,
              column: definition.id, granularity: level, value: defaultValue, selection_only: choice === "selected", generation: result.generation } });
            await finishColumnMutation(fill, feedback, reload);
            return true;
          } catch (error) { feedback.error(error); }
        }
        await reload();
        return true;
      },
    });
  } catch (error) { feedback.error(error); }
}

export { createTrialSelection, catalogReviewsChanged, resultColumns, resultRowKey, resultSelectionKey, openResultComments, observeResults, manageColumn };
