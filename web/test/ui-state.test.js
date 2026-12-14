import assert from "node:assert/strict";
import test from "node:test";

import { installBrowserDom, nextFrame, pointerClick } from "./support/browser.js";

const browser = installBrowserDom(`
  <script type="application/json" id="peval-i18n">{}</script>
  <script type="application/json" id="peval-render-options">{"mode":"serve","role":"admin","authentication_enabled":true,"sources":[]}</script>
  <strong data-source-count></strong>
  <span data-source-status></span>
  <div data-config-page hidden></div>
  <div data-report-manager hidden><section aria-modal="true"><button data-report-manager-close>Close</button><p data-report-manager-status hidden></p><div data-report-inventory></div><span data-report-count></span><div data-report-bindings></div></section></div>
  <aside id="workspace-report-reader" hidden></aside>
  <div data-view-save-dialog hidden><section aria-modal="true"><button data-view-save-cancel>Cancel</button></section></div>
  <button data-catalog-refresh>Refresh</button>
  <button data-source-delete-action disabled>Delete</button>
  <button data-harbor-add-mount>Add mount</button>
  <main id="comparison"></main>
  <section id="leaderboard"></section>
`);

const runtime = await import("../../src/psycheval/assets/web/modules/runtime.js");
const leaderboardTables = await import("../../src/psycheval/assets/web/modules/leaderboard-table.js");
const tables = await import("../../src/psycheval/assets/web/modules/data-tables.js");
const configuration = await import("../../src/psycheval/assets/web/modules/configuration.js");
const sourceStateControls = await import("../../src/psycheval/assets/web/modules/source-state-controls.js");
const catalog = await import("../../src/psycheval/assets/web/modules/serve-catalog.js");
const { groupLabel } = await import("../../src/psycheval/assets/web/modules/summary-dimensions.js");
const leaderboardSummary = await import("../../src/psycheval/assets/web/modules/leaderboard-summary.js");
const modals = await import("../../src/psycheval/assets/web/modules/modal-surfaces.js");
const reports = await import("../../src/psycheval/assets/web/modules/workspace-reports.js");
const views = await import("../../src/psycheval/assets/web/modules/workspace-views.js");
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const etagHeaders = revision => ({
  get: name => String(name).toLowerCase() === "etag" ? `"${revision}"` : null,
});

test.after(() => browser.cleanup());

test("Home notes are dirty only when their draft differs from the opened baseline", async () => {
  const { createHomePage } = await import("../../src/psycheval/assets/web/pages/home-page.js");
  const page = createHomePage({});
  const previous = runtime.state.notesEditor;
  try {
    runtime.state.notesEditor = { trialKey: "draft", markdown: "saved", baselineMarkdown: "saved" };
    assert.equal(page.snapshot().dirty, false);
    runtime.state.notesEditor.markdown = "new draft"; assert.equal(page.snapshot().dirty, true);
    runtime.state.notesEditor.markdown = "saved"; assert.equal(page.snapshot().dirty, false);
  } finally { runtime.state.notesEditor = previous; }
});

test("shared conditions are included by default and excluded only by an explicit view-query option", () => {
  const previous = runtime.state.sharedViewSnapshots;
  try {
    runtime.state.sharedViewSnapshots = [{ name: "Shared", filters: { models: ["mimo"] } }];
    assert.deepEqual(views.workspaceViewQueryPayload(undefined).inline_views, [{ models: ["mimo"] }]);
    assert.deepEqual(views.workspaceViewQueryPayload({ ids: [] }).inline_views, [{ models: ["mimo"] }]);
    assert.equal(views.workspaceViewQueryPayload({ ids: [], includeShared: false }).inline_views, undefined);
  } finally { runtime.state.sharedViewSnapshots = previous; }
});

test("Saved View preview and details show scoring filters and the editor's numeric units", () => {
  const { state } = runtime;
  const { catalogPage, catalogQuery } = state;
  const id = "f".repeat(32);
  try {
    state.catalogPage = {
      ...catalogPage, metric_revision: "",
      trial_columns: [{ id, key: "Priority", granularity: "item" }],
      metric_descriptions: [{ key: "duration_ms", column_key: "duration", label: "Duration", unit: "ms" }],
    };
    state.catalogQuery = { ...catalogQuery, flattened: true, numeric: { duration: { op: "gt", value: 1500 } },
      review_filters: { result_comments: ["commented"], ["item:" + id]: ["High"] } };
    const root = document.createElement("div");
    root.innerHTML = "<dl data-view-current-configuration></dl>";
    views.renderWorkspaceViewCurrentConfiguration(root);
    const labels = [...root.querySelectorAll("dt")].map(dt => dt.textContent + ": " + dt.nextElementSibling.textContent);
    const saved = views.workspaceViewConfigurationParts({ filters: views.currentWorkspaceViewFilters(), group_by: ["agent"] });
    for (const text of ["Duration (s): x>1.5", "Scoring comments: Commented", "Priority · Scoring item: High"]) {
      assert.ok(labels.includes(text), text);
      assert.ok(saved.includes(text), text);
    }
  } finally {
    Object.assign(state, { catalogPage, catalogQuery });
  }
});

test("reselecting a Trial restores its visible result selection in the same trajectory controls", async () => {
  const { state } = runtime;
  const { bindTrajectoryControls } = await import("../../src/psycheval/assets/web/modules/trajectory-trace.js");
  const { resultSelectionKey, createTrialSelection } = await import("../../src/psycheval/assets/web/modules/result-annotations.js");
  const { catalogQuery, rowSelection, resultSelection } = state;
  const rows = ["rule:a", "rule:b"].map(key => ({ source_key: "s1", trial_key: "s1", scoring_result: { key } }));
  const keys = rows.map(resultSelectionKey);
  const root = document.createElement("div");
  try {
    state.catalogQuery = { ...catalogQuery, flattened: true };
    Object.assign(state, createTrialSelection());
    for (const key of keys) state.resultSelection.add(key);
    root.innerHTML = leaderboardTables.renderRowSelection(rows[0]);
    document.body.append(root);
    bindTrajectoryControls(root, rows);
    const checkbox = root.querySelector("input");
    assert.equal(checkbox.checked, true);
    checkbox.click();
    assert.equal(state.resultSelection.size, 0);
    checkbox.click();
    assert.deepEqual([...state.resultSelection], keys);
    assert.deepEqual([...state.rowSelection], ["s1"]);
    state.resultSelection.delete(keys[0]);
    assert.deepEqual(state.resultSelection.targets(), [["s1", "rule:b"]]);
    assert.equal(state.rowSelection.has("s1"), true);
    state.rowSelection.delete("s1");
    assert.equal(state.resultSelection.size, 0);
  } finally {
    root.remove();
    Object.assign(state, { catalogQuery, rowSelection, resultSelection });
  }
});

test("Home location restoration retains unsaved note text without sharing it", async () => {
  const { bindHomeControls } = await import("../../src/psycheval/assets/web/modules/home-controls.js");
  const { renderNotesEditor } = await import("../../src/psycheval/assets/web/modules/analysis-notes.js");
  const { restoreHomeLocation, captureHomeLocation } = await import("../../src/psycheval/assets/web/modules/home-location.js");
  const { decodeWorkspaceLocation, encodeWorkspaceLocation } = await import("../../src/psycheval/assets/web/app/workspace-location.js");
  bindHomeControls();
  const previous = runtime.state.notesEditor;
  const host = document.createElement("div");
  try {
    runtime.state.notesEditor = { trialKey: "draft-trial", markdown: "original" };
    host.innerHTML = renderNotesEditor("draft-trial"); document.body.append(host);
    const input = host.querySelector("textarea"); input.value = "unsaved private note";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    restoreHomeLocation(decodeWorkspaceLocation("home", new URL("http://localhost/?source=another")));
    assert.equal(runtime.state.notesEditor.markdown, "unsaved private note");
    assert.ok(renderNotesEditor("draft-trial").includes("unsaved private note"));
    assert.ok(!encodeWorkspaceLocation("home", captureHomeLocation()).includes("unsaved"));
  } finally { host.remove(); runtime.state.notesEditor = previous; }
});
test("Notes save finishes and removes its local pending feedback", async () => {
  const notes = await import("../../src/psycheval/assets/web/modules/analysis-notes.js");
  const previousFetch = globalThis.fetch;
  const previousSources = runtime.state.serveSources;
  const panel = document.createElement("article");
  panel.dataset.notesEditorPanel = "true";
  panel.innerHTML = '<textarea data-notes-editor>My note</textarea><button data-notes-save data-trial-key="note-source">Save</button>';
  document.body.append(panel);
  let release;
  globalThis.fetch = async (_path, options) => {
    if (options.method === "PATCH") await new Promise(resolve => { release = resolve; });
    return new Response(JSON.stringify({ items: [], generation: 0, checking: false }));
  };
  try {
    runtime.state.serveSources = [{ source_key: "note-source" }];
    const saving = notes.saveSelectedNotes(panel.querySelector("button"));
    await tick();
    assert.match(panel.querySelector(".action-feedback").textContent, /Saving/);
    release(); await saving; await tick();
    assert.equal(panel.querySelector(".action-feedback"), null);
    assert.equal(runtime.state.notesEditor, null);
  } finally {
    globalThis.fetch = previousFetch; runtime.state.serveSources = previousSources;
    panel.remove();
  }
});
test("Home loading status stays inline without clearing action errors", async () => {
  const { beginFeedback } = await import("../../src/psycheval/assets/web/modules/action-feedback.js");
  const { setServeStatus } = await import("../../src/psycheval/assets/web/modules/serve-effects.js");
  const existing = document.querySelector("#leaderboard .leaderboard-action-row");
  const row = existing || document.createElement("div");
  if (!existing) {
    row.className = "leaderboard-action-row";
    document.querySelector("#leaderboard").append(row);
  }
  const action = beginFeedback("#leaderboard .leaderboard-action-row", { key: "test-home-action" });
  try {
    action.error("Export failed");
    for (const text of ["Checking runs", "Loading sources"]) {
      setServeStatus(text);
      assert.ok(row.textContent.includes(text));
      assert.match(row.textContent, /Export failed/);
      assert.match(document.querySelector('.action-toast[data-action-feedback="test-home-action"]').textContent, /Export failed/);
      assert.ok([...document.querySelectorAll(".action-toast")].every(toast => !toast.textContent.includes(text)));
    }
    setServeStatus("");
    assert.match(row.textContent, /Export failed/);
    assert.doesNotMatch(row.textContent, /Loading sources/);
  } finally { action.dispose(); if (!existing) row.remove(); }
});
function addFeedbackRegions(root) {
  for (const title of ["trajectory-ingestion-title", "acp-agents-title", "prompt-assets-title", "dataset-registry-title", "harbor-mounts-title"]) {
    if (!root.querySelector(`[aria-labelledby="${title}"]`)) root.insertAdjacentHTML("beforeend", `<section aria-labelledby="${title}"></section>`);
  }
}

test("workspace description renders escaped Markdown and hides blank content", () => {
  const node = document.createElement("div");
  node.dataset.workspaceDescription = "";
  node.hidden = true;
  document.body.append(node);
  try {
    runtime.RENDER_OPTIONS.workspace_description = "**Nightly** <script>alert(1)</script>";
    runtime.renderWorkspaceDescription();
    assert.equal(node.hidden, false);
    assert.match(node.innerHTML, /<strong>Nightly<\/strong>/);
    assert.match(node.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(node.innerHTML, /<script>/);

    runtime.RENDER_OPTIONS.workspace_description = "   ";
    runtime.renderWorkspaceDescription();
    assert.equal(node.hidden, true);
    assert.equal(node.innerHTML, "");
  } finally {
    delete runtime.RENDER_OPTIONS.workspace_description;
    node.remove();
  }
});

test("Harbor semantic Leaderboard columns use Catalog API sort keys", () => {
  assert.equal(catalog.catalogSortKey("task_name"), "task");
  assert.equal(catalog.catalogSortKey("job_name"), "job");
  assert.equal(catalog.catalogSortKey("model_provider"), "provider");
  assert.equal(catalog.catalogSortKey("reward"), "reward");
});

test("initial Catalog sort is shown on the corresponding browser column", () => {
  runtime.state.catalogQuery.sort = "last_turn_end";
  runtime.state.catalogQuery.direction = "desc";
  runtime.state.tables.leaderboard = {};
  const host = document.createElement("div");
  host.innerHTML = leaderboardTables.renderLeaderboardColumnControls([]);

  const state = host.querySelector('[data-column-row="finished_at_ms"] .column-control-state');
  assert.match(state.textContent, /desc/);

  const column = leaderboardTables.leaderboardColumns().find(item => item.key === "finished_at_ms");
  host.innerHTML = `<table><thead><tr>${tables.renderTableHeader(
    "leaderboard",
    column,
    tables.tableControls("leaderboard"),
  )}</tr></thead></table>`;
  const header = host.querySelector("th");
  assert.equal(header.getAttribute("aria-sort"), "descending");
  assert.equal(header.querySelector("[data-table-sort]").classList.contains("active"), true);
});

test("the last visible data column remains hideable", () => {
  runtime.state.catalogRows = [];
  runtime.state.catalogPage.column_presence = { task_name: 1, model_provider: 1 };
  runtime.state.leaderboardColumnDraft = null;
  runtime.state.leaderboardColumnLayout = null;

  const host = document.createElement("div");
  host.innerHTML = leaderboardTables.renderLeaderboardColumnControls([]);

  const visibility = host.querySelector('[data-column-visible="task_name"]');
  assert.equal(visibility.checked, true);
  assert.equal(visibility.disabled, false);
  const providerVisibility = host.querySelector('[data-column-visible="model_provider"]');
  assert.equal(providerVisibility.checked, false);
  assert.equal(providerVisibility.disabled, false);
});

test("column draft actions restore focus after replacing the control panel", () => {
  runtime.state.catalogRows = [];
  runtime.state.catalogPage.column_presence = { session_id: 1, task_name: 1 };
  runtime.state.leaderboardColumnDraft = null;
  runtime.state.leaderboardColumnLayout = null;
  leaderboardTables.renderLeaderboard([]);

  let details = document.querySelector("#leaderboard .column-control");
  details.open = true;
  details.dispatchEvent(new window.Event("toggle"));

  let visibility = details.querySelector('[data-column-visible="task_name"]');
  visibility.focus();
  visibility.checked = !visibility.checked;
  visibility.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(document.activeElement?.dataset.columnVisible, "task_name");

  let move = document.querySelector('#leaderboard [data-column-move="task_name"][data-column-direction="1"]');
  move.focus();
  move.click();
  assert.equal(document.activeElement?.dataset.columnMove, "task_name");
  assert.equal(document.activeElement?.dataset.columnDirection, "1");

  let reset = document.querySelector("#leaderboard [data-column-reset]");
  reset.focus();
  reset.click();
  assert.equal(document.activeElement?.hasAttribute("data-column-reset"), true);

  const apply = document.querySelector("#leaderboard [data-column-apply]");
  apply.focus();
  apply.click();
  assert.equal(document.activeElement, document.querySelector("#leaderboard .column-control > summary"));

  runtime.state.leaderboardColumnDraft = null;
  runtime.state.leaderboardColumnLayout = null;
  runtime.state.catalogPage.column_presence = {};
  leaderboardTables.renderLeaderboard([]);
  details = document.querySelector("#leaderboard .column-control");
  details.open = true;
  details.dispatchEvent(new window.Event("toggle"));
  visibility = details.querySelector('[data-column-visible="task_name"]');
  visibility.checked = true;
  visibility.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(document.activeElement?.dataset.columnVisible, "task_name");

  runtime.state.leaderboardColumnDraft = null;
  runtime.state.leaderboardColumnLayout = null;
});

test("an expired administrator export reloads into guest state", async () => {
  const previousFetch = globalThis.fetch;
  const navigationErrors = [];
  const onJsdomError = error => navigationErrors.push(error.message);
  browser.dom.virtualConsole.on("jsdomError", onJsdomError);
  globalThis.fetch = async () => ({
    ok: false,
    status: 403,
    statusText: "Forbidden",
    json: async () => ({ error: "administrator access required" }),
  });

  try {
    await catalog.serveDownload("xlsx", { kind: "xlsx", source_keys: ["source"] });
    assert.equal(navigationErrors.some(message => message.includes("navigation")), true);
  } finally {
    browser.dom.virtualConsole.off("jsdomError", onJsdomError);
    globalThis.fetch = previousFetch;
  }
});

test("Saved View Category groups preserve a literal overall category", () => {
  const group = { key: "overall", label: "overall", values: ["overall"] };
  assert.equal(groupLabel(["category"], group), "overall");
  assert.equal(groupLabel([], group), "Overall");
});

test("Configuration loads workspace configuration and prompt assets without a source catalog page", async () => {
  const requests = [];
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = '<p data-config-page-status hidden></p>';
  delete root.dataset.configBound;
  globalThis.fetch = async path => {
    requests.push(String(path));
    const payload = String(path) === "/api/prompts"
      ? []
      : { datasets: [{ id: "tasks", path: "/workspace/tasks" }], mounts: [] };
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: etagHeaders("r1"),
      text: async () => JSON.stringify(payload),
    };
  };
  try {
    addFeedbackRegions(root);
    await configuration.initializeConfiguration();
    assert.deepEqual(requests, ["/api/config", "/api/prompts"]);
    assert.equal(configuration.harborConfigState.snapshot.datasets[0].id, "tasks");
    assert.equal(root.querySelector("[data-harbor-dataset-registry], [data-harbor-mount-config]"), null);
    assert.equal(root.querySelector("[data-source-list]"), null);
  } finally {
    globalThis.fetch = previousFetch;
    root.hidden = true;
  }
});

test("Configuration adds ACP agents and saves same-name prompt overrides", async () => {
  const requests = [];
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = `
    <p data-config-page-status hidden></p>

    <button data-acp-agent-form-open>Add ACP agent</button>
    <div data-acp-agent-form-panel hidden role="dialog" aria-modal="true">
      <form data-acp-agent-form>
        <p data-acp-agent-form-status hidden></p>
        <input name="agent_id" value="opencode" required>
        <input name="title" value="OpenCode" required>
        <input name="command" value="opencode" required>
        <input name="args" value='["acp"]' required>
        <button type="button" data-acp-agent-form-cancel>Cancel</button>
        <button type="submit">Add ACP agent</button>
      </form>
    </div>
    <button data-acp-remove-agents></button>
    <span data-acp-agent-count></span><div data-acp-agent-config></div>
    <button data-prompt-save disabled></button><button data-prompt-reset disabled></button>
    <span data-prompt-asset-count></span><nav data-prompt-config-list></nav>
    <code data-prompt-filename></code><span data-prompt-origin></span><textarea data-prompt-content></textarea>
    <div data-harbor-dataset-count></div><div data-harbor-dataset-registry></div>
    <div data-harbor-mount-count></div><div data-harbor-mount-config></div>`;
  delete root.dataset.configBound;
  let snapshot = { revision: "r1", datasets: [], mounts: [], acp_agents: [] };
  let prompt = { id: "failure-diagnosis", filename: "failure-diagnosis.md", title: "Failure diagnosis", content: "# Failure diagnosis\n\nDefault.", customized: false, revision: "p1" };
  globalThis.fetch = async (path, options = {}) => {
    const request = { path: String(path), method: options.method || "GET", body: options.body ? JSON.parse(String(options.body)) : null, headers: options.headers || {} };
    requests.push(request);
    let payload;
    if (request.path === "/api/config" && request.method === "PATCH") {
      snapshot = { ...snapshot, revision: "r2", acp_agents: [{ id: "opencode", title: "OpenCode", command: "opencode", args: ["acp"], connected: false }] };
      payload = snapshot;
    } else if (request.path === "/api/prompts/failure-diagnosis" && request.method === "PUT") {
      prompt = { ...prompt, content: request.body.content, customized: true, revision: "p2" };
      payload = prompt;
    } else if (request.path === "/api/prompts") {
      payload = [prompt];
    } else {
      payload = snapshot;
    }
    return { ok: true, status: 200, statusText: "OK", headers: etagHeaders(request.path.startsWith("/api/prompts") ? prompt.revision : snapshot.revision), text: async () => JSON.stringify(payload) };
  };

  try {
    addFeedbackRegions(root);
    await configuration.initializeConfiguration();
    const panel = root.querySelector("[data-acp-agent-form-panel]");
    const open = root.querySelector("[data-acp-agent-form-open]");
    assert.equal(panel.hidden, true);
    open.click();
    assert.equal(panel.hidden, false);
    await nextFrame();
    assert.equal(document.activeElement, root.querySelector('[name="agent_id"]'));
    root.querySelector('[name="agent_id"]').value = "unfinished";
    root.querySelector("[data-acp-agent-form-cancel]").click();
    assert.equal(panel.hidden, true);
    await nextFrame();
    assert.equal(document.activeElement, open);
    open.click();
    assert.equal(root.querySelector('[name="agent_id"]').value, "opencode");
    root.querySelector('[name="agent_id"]').dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(panel.hidden, true);
    open.click();
    root.querySelector('[name="args"]').value = "acp";
    root.querySelector("[data-acp-agent-form]").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    assert.equal(panel.hidden, false);
    assert.match(root.querySelector("[data-acp-agent-form-status]").textContent, /JSON array/);
    root.querySelector('[name="args"]').value = '["acp"]';
    root.querySelector("[data-acp-agent-form]").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    await tick();
    assert.deepEqual(requests.find(request => request.path === "/api/config" && request.method === "PATCH").body, {
      acp_agents: [{
        id: "opencode",
        title: "OpenCode",
        command: "opencode",
        args: ["acp"],
      }],
    });
    assert.equal(panel.hidden, true);
    await nextFrame();
    assert.equal(document.activeElement, open);
    assert.match(root.querySelector("[data-acp-agent-config]").textContent, /opencode/);

    const editor = root.querySelector("[data-prompt-content]");
    editor.value = "# Team diagnosis\n\nInspect evidence.";
    editor.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(root.querySelector("[data-prompt-save]").disabled, false);
    root.querySelector("[data-prompt-save]").click();
    await tick();
    await tick();
    const save = requests.find(request => request.path === "/api/prompts/failure-diagnosis" && request.method === "PUT");
    assert.deepEqual(save.body, {
      content: "# Team diagnosis\n\nInspect evidence.",
    });
    assert.equal(save.headers["If-Match"], '"p1"');
    assert.match(root.querySelector("[data-prompt-origin]").textContent, /Workspace override/);
  } finally {
    globalThis.fetch = previousFetch;
    configuration.harborConfigState.busy = false;
    configuration.harborConfigState.acpSelection.clear();
    configuration.promptConfigState.dirty = false;
    root.hidden = true;
  }
});

for (const refreshFails of [false, true]) test(`Configuration retains the conflict draft when version refresh ${refreshFails ? "fails" : "succeeds"}`, async () => {
  const requests = [];
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = `
    <p data-config-page-status hidden></p>
    <button data-prompt-save disabled></button><button data-prompt-reset disabled></button>
    <span data-prompt-asset-count></span><nav data-prompt-config-list></nav>
    <code data-prompt-filename></code><span data-prompt-origin></span><textarea data-prompt-content></textarea>
    <div data-harbor-dataset-count></div><div data-harbor-dataset-registry></div>
    <div data-harbor-mount-count></div><div data-harbor-mount-config></div>`;
  delete root.dataset.configBound;
  let conflicted = false;
  globalThis.fetch = async (path, options = {}) => {
    const request = { path: String(path), method: options.method || "GET" };
    requests.push(request);
    if (request.path === "/api/prompts/failure-diagnosis" && request.method === "PUT") {
      conflicted = true;
      return { ok: false, status: 412, statusText: "Precondition Failed", headers: etagHeaders("p2"), text: async () => JSON.stringify({ detail: "Workspace prompt changed; refresh before saving" }) };
    }
    if (request.path === "/api/prompts") {
      if (conflicted && refreshFails) throw new Error("Version lookup offline");
      const prompt = conflicted
        ? { id: "failure-diagnosis", filename: "failure-diagnosis.md", title: "Teammate edit", content: "# Teammate edit\n", customized: true, revision: "p2" }
        : { id: "failure-diagnosis", filename: "failure-diagnosis.md", title: "Failure diagnosis", content: "# Default\n", customized: false, revision: "p1" };
      return { ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify([prompt]) };
    }
    const revision = conflicted ? "r2" : "r1";
    return { ok: true, status: 200, statusText: "OK", headers: etagHeaders(revision), text: async () => JSON.stringify({ datasets: [], mounts: [], acp_agents: [] }) };
  };

  try {
    addFeedbackRegions(root);
    await configuration.initializeConfiguration();
    const editor = root.querySelector("[data-prompt-content]");
    editor.value = "# My stale edit\n";
    editor.dispatchEvent(new window.Event("input", { bubbles: true }));
    root.querySelector("[data-prompt-save]").click();
    await tick();
    await tick();
    await tick();

    assert.equal(requests.filter(request => request.path === "/api/config").length, 1);
    assert.equal(requests.filter(request => request.path === "/api/prompts" && request.method === "GET").length, 2);
    assert.equal(configuration.promptConfigState.prompts[0].revision, refreshFails ? "p1" : "p2");
    assert.equal(editor.value, "# My stale edit\n");
    assert.equal(configuration.promptConfigState.dirty, true);
    if (refreshFails) assert.match(root.querySelector('[aria-labelledby="prompt-assets-title"]').textContent, /Version lookup offline/);
    else assert.match(root.querySelector('[aria-labelledby="prompt-assets-title"] details').textContent, /# Teammate edit/);
    assert.match(root.querySelector('[aria-labelledby="prompt-assets-title"]').textContent, /refresh before saving/);
  } finally {
    globalThis.fetch = previousFetch;
    configuration.harborConfigState.busy = false;
    configuration.promptConfigState.dirty = false;
    root.hidden = true;
  }
});

test("Configuration preserves a failed Harbor operation status after refreshing", async () => {
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = `
    <p data-config-page-status hidden></p>
    <div data-harbor-dataset-count></div><div data-harbor-dataset-registry></div>
    <div data-harbor-mount-count></div><div data-harbor-mount-config></div>`;
  globalThis.fetch = async path => {
    const requestPath = String(path);
    let payload;
    if (requestPath === "/api/operations/failed-op") {
      payload = {
        id: "failed-op",
        kind: "harbor-mount-config",
        state: "failed",
        completed: 1,
        total: 1,
        successes: [],
        failures: [{ index: 0, status: "error", error: "reconcile exploded" }],
      };
    } else if (requestPath === "/api/prompts") payload = [];
    else if (requestPath === "/api/config") payload = { revision: "r2", datasets: [], mounts: [], acp_agents: [] };
    else throw new Error(`unexpected request: ${requestPath}`);
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: etagHeaders("r2"),
      text: async () => JSON.stringify(payload),
    };
  };

  try {
    addFeedbackRegions(root);
    await configuration.pollConfigurationOperation("failed-op");
    const status = root.querySelector('[aria-labelledby="trajectory-ingestion-title"] .action-feedback');
    assert.match(status.textContent, /reconcile exploded/);
    await configuration.refreshHarborConfig();
    assert.match(status.textContent, /reconcile exploded/);
    assert.equal(status.hidden, false);
    assert.equal(status.classList.contains("danger"), true);
  } finally {
    globalThis.fetch = previousFetch;
    configuration.harborConfigState.busy = false;
    root.hidden = true;
  }
});

test("Session picker reuses the shared visible-selection behavior", () => {
  const form = document.createElement("form");
  form.dataset.sourceAddForm = "";
  form.innerHTML = '<div data-session-picker></div>';
  document.body.append(form);
  try {
    configuration.renderSessionPicker(form, {
      adapter: "psychevo",
      db: "/tmp/sessions.db",
      sessions: [
        { index: 1, session_id: "session-a", name: "Alpha", updated_at_ms: 0 },
        { index: 2, session_id: "session-b", name: "Beta" },
      ],
    });
    const picker = form.querySelector("[data-session-picker]");
    assert.match(picker.textContent, /Updated/);
    const updateTimes = picker.querySelectorAll('td[data-value-type="datetime"]');
    assert.equal(updateTimes[0].textContent, "1970-01-01 00:00:00.000 +00:00");
    assert.equal(updateTimes[1].textContent, "-");
    const rows = picker.querySelectorAll("[data-table-row-select]");
    const header = picker.querySelector("[data-table-select-visible]");
    rows[0].click();
    assert.deepEqual(configuration.selectedSessionIds(form), ["session-a"]);
    assert.equal(header.indeterminate, true);
    assert.equal(picker.querySelector("[data-session-selected-count]").textContent, "1 selected");
    header.click();
    assert.deepEqual(configuration.selectedSessionIds(form).sort(), ["session-a", "session-b"]);
    assert.equal(Array.from(rows).every(row => row.checked), true);
    assert.equal(header.indeterminate, false);
  } finally {
    form.remove();
  }
});

test("Session inspection diagnostics stay visible for empty and partial listings", () => {
  const form = document.createElement("form");
  form.innerHTML = '<div data-session-picker></div>';
  const warning = 'excluded <script>bad</script>.jsonl';
  for (const sessions of [[], [{ index: 1, session_id: "good" }]]) {
    configuration.renderSessionPicker(form, { adapter: "claude", path: "/tmp/project", sessions, warnings: [warning] });
    assert.equal(form.querySelector("[data-session-diagnostics]").textContent, warning);
    assert.equal(form.querySelector("script"), null);
    assert.equal(form.querySelectorAll("[data-table-row-select]").length, sessions.length);
  }
});

test("Editing a session source clears selection before a stale submit can send a request", async () => {
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  const requests = [];
  root.hidden = false;
  root.innerHTML = `<p data-config-page-status hidden></p>
    <form data-source-add-form data-source-kind="path">
      <textarea name="path">/tmp/one</textarea>
      <select name="adapter"><option>claude</option><option>opencode</option></select>
      <div data-session-picker></div>
    </form>`;
  delete root.dataset.configBound;
  globalThis.fetch = async path => {
    requests.push(String(path));
    return { ok: true, status: 200, headers: etagHeaders("picker-race"),
      text: async () => JSON.stringify(String(path) === "/api/prompts" ? [] : { datasets: [], mounts: [] }) };
  };
  try {
    addFeedbackRegions(root);
    await configuration.initializeConfiguration();
    const form = root.querySelector("form");
    for (const [name, value, event] of [["path", "/tmp/two", "input"], ["adapter", "opencode", "change"]]) {
      configuration.renderSessionPicker(form, { path: "/tmp/one", adapter: "claude", sessions: [{ index: 1, session_id: "one" }] });
      form.querySelector("[data-table-row-select]").click();
      assert.deepEqual(configuration.selectedSessionIds(form), ["one"]);
      const field = form.querySelector(`[name="${name}"]`);
      field.value = value;
      field.dispatchEvent(new Event(event, { bubbles: true }));
      requests.length = 0;
      await configuration.addSelectedSessions(form);
      assert.deepEqual(requests, []);
      assert.deepEqual(configuration.selectedSessionIds(form), []);
      assert.equal(form.querySelector("[data-session-picker]").hidden, true);
      assert.match(form.querySelector(".action-feedback").textContent, /Select sessions/);
    }
  } finally {
    globalThis.fetch = previousFetch;
    root.hidden = true;
  }
});

test("Source refresh is available for linked Harbor and native Claude but not snapshots", () => {
  const previousSources = runtime.state.serveSources;
  try {
    for (const [adapter, kind, refreshable] of [["harbor", "harbor-trial", true], ["claude", "path", true], ["atif", "path", false]]) {
      runtime.state.serveSources = [{ source_key: "source", adapter, kind, refreshable }];
      assert.equal(sourceStateControls.renderSourceRefreshControl("source").includes("data-source-refresh-action"), refreshable);
    }
  } finally {
    runtime.state.serveSources = previousSources;
  }
});

test("Leaderboard disables permanent deletion for a selected linked Harbor Trial", () => {
  runtime.state.rowSelection.clear();
  runtime.state.rowSelection.add("linked-harbor");
  const host = document.createElement("div");
  host.innerHTML = sourceStateControls.renderSourceStateActions([{
    source_key: "linked-harbor",
    kind: "harbor-trial",
  }]);
  const deleteButton = host.querySelector("[data-source-delete-action]");
  assert.equal(deleteButton.disabled, true);
  assert.match(deleteButton.title, /cannot be deleted/);
  runtime.state.rowSelection.clear();
});

test("Leaderboard bulk actions include only selected rows on the visible page", () => {
  runtime.state.rowSelection.clear();
  runtime.state.rowSelection.add("visible-source");
  runtime.state.rowSelection.add("hidden-source");
  try {
    assert.deepEqual(catalog.visibleSelectedSourceKeys([
      { source_key: "visible-source" },
      { source_key: "unselected-source" },
    ]), ["visible-source"]);
  } finally {
    runtime.state.rowSelection.clear();
  }
});

test("workspace busy state disables and restores controls", () => {
  const refresh = document.querySelector("[data-catalog-refresh]");
  const deleteAction = document.querySelector("[data-source-delete-action]");
  const mountAction = document.querySelector("[data-harbor-add-mount]");
  refresh.disabled = false;
  deleteAction.disabled = true;
  mountAction.disabled = false;

  catalog.setWorkspaceWriteControlsDisabled(true);
  assert.equal(refresh.disabled, true);
  assert.equal(refresh.getAttribute("aria-busy"), "true");
  assert.equal(deleteAction.disabled, true);
  assert.equal(deleteAction.getAttribute("aria-busy"), "true");
  assert.equal(mountAction.disabled, true);
  assert.equal(mountAction.getAttribute("aria-busy"), "true");

  catalog.setWorkspaceWriteControlsDisabled(false);
  assert.equal(refresh.disabled, false);
  assert.equal(refresh.hasAttribute("aria-busy"), false);
  assert.equal(deleteAction.disabled, true);
  assert.equal(deleteAction.hasAttribute("aria-busy"), false);
  assert.equal(mountAction.disabled, false);
  assert.equal(mountAction.hasAttribute("aria-busy"), false);
});

test("Configuration reports background source import results", async () => {
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = '<p data-config-page-status hidden></p>';

  try {
    addFeedbackRegions(root);
    const form = document.createElement("form");
    form.dataset.sourceKind = "path";
    form.innerHTML = '<textarea name="path">one.jsonl\nmissing.jsonl</textarea><div data-source-import-results hidden></div>';
    root.append(form);
    globalThis.fetch = async path => ({
      ok: true,
      status: String(path) === "/api/source-import-operations" ? 202 : 200,
      statusText: "OK",
      text: async () => JSON.stringify(String(path) === "/api/source-import-operations"
        ? { id: "import-op", kind: "source-import", state: "queued", completed: 0, total: 2, successes: [], failures: [] }
        : {
            id: "import-op",
            kind: "source-import",
            state: "succeeded",
            completed: 2,
            total: 2,
            successes: [{ index: 0, status: "ok", path: "one.jsonl", source_keys: ["source-a"] }],
            failures: [{ index: 1, status: "error", error: "missing.jsonl was not found", item: { path: "missing.jsonl" } }],
          }),
    });
    await configuration.submitServeSourceForm(form);
    await tick();
    await tick();
    assert.match(form.querySelector(".action-feedback").textContent, /1 succeeded, 1 failed/);
    assert.equal(form.querySelector('[name="path"]').value, "missing.jsonl");
    assert.deepEqual([...form.querySelectorAll(".source-import-results code")].map(node => node.textContent), ["one.jsonl", "missing.jsonl"]);
    assert.equal(form.querySelector("[data-source-import-results]").hidden, false);
  } finally {
    globalThis.fetch = previousFetch;
    configuration.harborConfigState.busy = false;
    root.hidden = true;
  }
});

test("one completed Configuration operation does not clear another operation's busy state", async () => {
  const previousFetch = globalThis.fetch;
  const root = document.querySelector("[data-config-page]");
  root.hidden = false;
  root.innerHTML = '<p data-config-page-status hidden></p><button type="button">Action</button>';
  const firstForm = document.createElement("form");
  firstForm.dataset.sourceKind = "path";
  firstForm.innerHTML = '<input name="path" value="first.jsonl">';
  const secondForm = document.createElement("form");
  secondForm.dataset.sourceKind = "path";
  secondForm.innerHTML = '<input name="path" value="second.jsonl">';
  document.body.append(firstForm, secondForm);
  let resolveFirstOperation;
  globalThis.fetch = async (path, options = {}) => {
    const requestPath = String(path);
    if (requestPath === "/api/source-import-operations") {
      const body = JSON.parse(String(options.body));
      const operationId = body.path.startsWith("first") ? "first-op" : "second-op";
      return {
        ok: true,
        status: 202,
        statusText: "Accepted",
        text: async () => JSON.stringify({ id: operationId, kind: "source-import", state: "queued", completed: 0, total: 1, successes: [], failures: [] }),
      };
    }
    if (requestPath === "/api/operations/first-op") {
      return new Promise(resolve => { resolveFirstOperation = resolve; });
    }
    if (requestPath === "/api/operations/second-op") {
      return {
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () => JSON.stringify({ id: "second-op", kind: "source-import", state: "succeeded", completed: 1, total: 1, successes: [], failures: [] }),
      };
    }
    throw new Error(`unexpected request: ${requestPath}`);
  };
  try {
    await configuration.submitServeSourceForm(firstForm);
    await tick();
    assert.equal(configuration.harborConfigState.busy, true);

    await configuration.submitServeSourceForm(secondForm);
    await tick();
    assert.equal(configuration.harborConfigState.busy, true);

    resolveFirstOperation({
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => JSON.stringify({ id: "first-op", kind: "source-import", state: "succeeded", completed: 1, total: 1, successes: [], failures: [] }),
    });
    await tick();
    assert.equal(configuration.harborConfigState.busy, false);
    assert.match(firstForm.textContent, /Completed/);
    assert.match(secondForm.textContent, /Completed/);
  } finally {
    globalThis.fetch = previousFetch;
    configuration.harborConfigState.busy = false;
    firstForm.remove();
    secondForm.remove();
    root.hidden = true;
  }
});

test("Category filters are multi-select while editor suggestions come from an independent all-workspace facet", async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async path => {
    calls.push(String(path));
    return {
      ok: true,
      statusText: "OK",
      text: async () => JSON.stringify({
        items: [],
        page: 1,
        page_size: 1,
        total: 0,
        generation: 1,
        checking: false,
        facets: {
          categories: [
            { value: "Regression", count: 4 },
            { value: "Evaluation", count: 2 },
          ],
        },
      }),
    };
  };

  try {
    runtime.state.catalogQuery.categories = ["Evaluation", "Regression"];
    const params = new URLSearchParams(catalog.catalogQueryString());
    assert.deepEqual(params.getAll("category"), ["Evaluation", "Regression"]);

    runtime.state.catalogPage.facets = {
      categories: [
        { value: "Regression", count: 4 },
        { value: "Evaluation", count: 2 },
      ],
    };
    assert.deepEqual(catalog.filterOptions({
      key: "source_category",
      value: row => row.source_category,
    }, []), ["Regression", "Evaluation"]);

    await catalog.refreshSourceCategoryOptions();
    assert.deepEqual(runtime.state.sourceCategoryOptions, ["Regression", "Evaluation"]);
    const suggestionRequest = new URL(calls[0], "http://localhost");
    assert.equal(suggestionRequest.pathname, "/api/catalog");
    assert.equal(suggestionRequest.searchParams.get("state"), "all");
    assert.equal(suggestionRequest.searchParams.get("search"), "");
    assert.deepEqual(suggestionRequest.searchParams.getAll("category"), []);
    assert.deepEqual(suggestionRequest.searchParams.getAll("tag"), []);
  } finally {
    globalThis.fetch = previousFetch;
    runtime.state.catalogQuery.categories = [];
    runtime.state.sourceCategoryOptions = [];
  }
});

test("Category suggestions refresh when the initial catalog scan completes", async () => {
  const comparison = document.getElementById("comparison");
  comparison?.remove();
  const previousFetch = globalThis.fetch;
  const previousSetTimeout = globalThis.setTimeout;
  const scheduled = [];
  let catalogPageRequests = 0;
  let suggestionRequests = 0;
  let statusRequests = 0;
  const { setWorkspaceApp } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  const response = payload => ({
    ok: true,
    statusText: "OK",
    text: async () => JSON.stringify(payload),
  });
  globalThis.setTimeout = (callback, delay) => {
    if (delay !== 250) return previousSetTimeout(callback, delay);
    scheduled.push(callback);
    return 0;
  };
  globalThis.fetch = async path => {
    const request = new URL(String(path), "http://localhost");
    if (request.pathname === "/api/catalog-status") {
      statusRequests++;
      return response({ generation: statusRequests === 1 ? 0 : 1, checking: statusRequests === 1, phase: "checking", completed: statusRequests - 1, total: 1 });
    }
    if (request.pathname === "/api/catalog-summaries") {
      const generation = catalogPageRequests === 1 ? 0 : 1;
      return response({
        generation,
        checking: generation === 0,
        stale: generation === 0,
        summary: {
          name: "Leaderboard Summary",
          group_by: ["agent"],
          matched_count: 0,
          groups: [],
        },
      });
    }
    const suggestions = request.searchParams.get("page_size") === "1";
    if (suggestions) {
      suggestionRequests += 1;
      return response({
        items: [],
        page: 1,
        page_size: 1,
        total: 0,
        generation: suggestionRequests === 1 ? 0 : 1,
        checking: suggestionRequests === 1,
        facets: {
          categories: suggestionRequests === 1
            ? []
            : [{ value: "Regression", count: 1 }],
        },
      });
    }
    catalogPageRequests += 1;
    return response({
      items: [],
      page: 1,
      page_size: 100,
      total: 0,
      generation: catalogPageRequests === 1 ? 0 : 1,
      checking: catalogPageRequests === 1,
      facets: {
        categories: catalogPageRequests === 1
          ? []
          : [{ value: "Regression", count: 1 }],
      },
    });
  };

  try {
    runtime.state.catalogLoading = false;
    runtime.state.catalogPage = {
      generation: 0,
      total: 0,
      page: 1,
      page_size: 100,
      facets: {},
      checking: true,
    };
    runtime.state.catalogRows = [];
    runtime.state.serveSources = [];
    runtime.state.sourceCategoryOptions = [];
    runtime.state.workspaceViews = [];
    runtime.state.workspaceViewsLoaded = true;
    await Promise.all([
      catalog.loadCatalogPage({}, { skipDetail: true }),
      catalog.refreshSourceCategoryOptions(),
    ]);
    assert.deepEqual(runtime.state.sourceCategoryOptions, []);
    setWorkspaceApp({ invalidate() {}, navigate: () => catalog.loadCatalogPage({}, { force: true, skipDetail: true }) });
    catalog.startCatalogStatusObservation();
    await new Promise(resolve => previousSetTimeout(resolve, 0));
    assert.equal(scheduled.length, 1);
    assert.equal(catalogPageRequests, 1);

    await scheduled.shift()();

    assert.deepEqual(runtime.state.sourceCategoryOptions, ["Regression"]);
  } finally {
    if (comparison) document.body.append(comparison);
    catalog.stopCatalogStatusObservation();
    setWorkspaceApp(null);
    globalThis.fetch = previousFetch;
    globalThis.setTimeout = previousSetTimeout;
    runtime.state.catalogLoading = false;
    runtime.state.catalogRows = [];
    runtime.state.serveSources = [];
    runtime.state.sourceCategoryOptions = [];
    runtime.state.workspaceViewsLoaded = false;
  }
});

test("Category summary preserves server groups for missing and literal dash values", () => {
  document.getElementById("leaderboard-summary")?.remove();
  const target = document.createElement("section");
  target.id = "leaderboard-summary";
  document.body.append(target);
  const previous = {
    summary: runtime.state.leaderboardSummary,
    groupBy: runtime.state.leaderboardSummaryGroupBy,
    tableOpen: runtime.state.leaderboardSummaryTableOpen,
    total: runtime.state.catalogPage.total,
  };
  try {
    runtime.state.catalogPage.total = 2;
    runtime.state.leaderboardSummaryGroupBy = ["category"];
    runtime.state.leaderboardSummaryTableOpen = true;
    runtime.state.leaderboardSummaryLoading = false;
    runtime.state.leaderboardSummaryError = null;
    runtime.state.leaderboardSummary = {
      generation: 1,
      summary: {
        matched_count: 2,
        groups: [
          { key: null, label: "-", values: [null], count: 1, metrics: [{ key: "score", type: "number", count: 1, mean: 1 }] },
          { key: "-", label: "-", values: ["-"], count: 1, metrics: [{ key: "score", type: "number", count: 1, mean: 1 }] },
        ],
      },
    };
    leaderboardSummary.renderLeaderboardSummary();
    const rows = target.querySelectorAll('[data-summary-metric="score"]');
    assert.equal(rows.length, 2);
    assert.deepEqual(
      Array.from(rows, cell => cell.closest("tr").querySelector(".summary-group-cell").textContent.trim()),
      ["—", "-"],
    );
  } finally {
    runtime.state.leaderboardSummary = previous.summary;
    runtime.state.leaderboardSummaryGroupBy = previous.groupBy;
    runtime.state.leaderboardSummaryTableOpen = previous.tableOpen;
    runtime.state.catalogPage.total = previous.total;
    target.remove();
  }
});

test("the Saved View backdrop restores focus and releases the open body class", async () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  const dialog = document.querySelector("[data-view-save-dialog]");
  try {
    views.openWorkspaceViewSaveDialog(opener);
    assert.equal(dialog.hidden, false);
    pointerClick(dialog.querySelector("section"));
    assert.equal(dialog.hidden, false);
    pointerClick(dialog);
    assert.equal(dialog.hidden, true);
    assert.equal(document.body.classList.contains("view-save-open"), false);
    await nextFrame();
    assert.equal(document.activeElement, opener);
  } finally { modals.closeModalSurface(dialog); opener.remove(); }
});

test("remaining dialog surfaces are mutually exclusive and restore focus", async () => {
  const opener = document.createElement("button");
  const login = document.createElement("div");
  const savedView = document.createElement("div");
  login.dataset.adminLoginDialog = "";
  login.innerHTML = '<section aria-modal="true"><button>Login</button></section>';
  savedView.dataset.viewSaveDialog = "";
  savedView.innerHTML = '<section aria-modal="true"><button>Save</button></section>';
  login.hidden = true;
  savedView.hidden = true;
  document.body.append(opener);
  document.body.append(login, savedView);
  opener.focus();

  modals.openModalSurface(login, {
    opener,
    bodyClass: "admin-login-open",
    focusTarget: login.querySelector("button"),
  });
  assert.equal(login.hidden, false);
  await nextFrame();
  assert.equal(document.activeElement, login.querySelector("button"));

  modals.openModalSurface(savedView, {
    opener,
    bodyClass: "view-save-open",
    focusTarget: savedView.querySelector("button"),
  });
  assert.equal(login.hidden, true);
  assert.equal(savedView.hidden, false);

  modals.closeModalSurface(savedView);
  await nextFrame();
  assert.equal(document.activeElement, opener);
  login.remove();
  savedView.remove();
  opener.remove();
});

test("serve startup loads existing report bindings for Leaderboard cells", async () => {
  const previousFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async path => {
    calls.push(String(path));
    return {
      ok: true,
      statusText: "OK",
      text: async () => JSON.stringify([{
          report_id: "20260720-120000-000000",
          report_ref: "package:20260720-120000-000000",
          filename: "startup-analysis.md",
          format: "markdown",
          source_keys: ["session-1"],
        }]),
    };
  };

  try {
    runtime.state.workspaceReports = [];
    await reports.refreshWorkspaceReports({ renderLeaderboard: false });

    assert.deepEqual(calls, ["/api/reports"]);
    assert.match(
      reports.renderWorkspaceReportCell({ source_key: "session-1" }),
      /startup-analysis\.md/,
    );
  } finally {
    globalThis.fetch = previousFetch;
    runtime.state.workspaceReports = [];
  }
});

test("a session with multiple reports lets each report open from the Leaderboard", () => {
  const target = document.createElement("div");
  document.body.append(target);
  try {
    runtime.state.workspaceReports = [
      {
        report_id: "20260725-130000-000000",
        report_ref: "package:20260725-130000-000000",
        filename: "newer-analysis.md",
        format: "markdown",
        source_keys: ["session-1"],
      },
      {
        report_id: "20260725-120000-000000",
        report_ref: "package:20260725-120000-000000",
        filename: "older-analysis.html",
        format: "html",
        source_keys: ["session-1"],
      },
    ];
    target.innerHTML = reports.renderWorkspaceReportCell({ source_key: "session-1" });
    reports.bindWorkspaceReportLeaderboardControls(target);

    const picker = target.querySelector("[data-report-preview-select]");
    assert.ok(picker);
    assert.deepEqual(
      Array.from(picker.options, option => option.textContent),
      ["2 reports", "newer-analysis.md", "older-analysis.html"],
    );

    for (const [reportId, filename] of [
      ["20260725-130000-000000", "newer-analysis.md"],
      ["20260725-120000-000000", "older-analysis.html"],
      ["20260725-120000-000000", "older-analysis.html"],
    ]) {
      picker.value = reportId;
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));

      assert.equal(runtime.state.reportReader.openRef, `package:${reportId}`);
      assert.equal(document.querySelector("#workspace-report-reader h2").textContent, filename);
      assert.equal(
        document.querySelector("#workspace-report-reader iframe").getAttribute("src"),
        `/api/report-library/${encodeURIComponent(`package:${reportId}`)}/preview`,
      );
      assert.equal(picker.value, "");
      reports.closeWorkspaceReportReader({ restoreFocus: false });
    }
  } finally {
    reports.closeWorkspaceReportReader({ restoreFocus: false });
    runtime.state.workspaceReports = [];
    target.remove();
  }
});

test("HTML report previews fit an 1180px design viewport into the reader pane", () => {
  assert.deepEqual(reports.reportReaderPreviewGeometry(590, 700), {
    scale: 0.5,
    width: 1180,
    height: 1400,
  });
  assert.deepEqual(reports.reportReaderPreviewGeometry(1280, 700), {
    scale: 1,
    width: 1280,
    height: 700,
  });

  runtime.state.workspaceReports = [{
    report_id: "20260719-130000-000000",
    report_ref: "package:20260719-130000-000000",
    filename: "wide-report.html",
    format: "html",
    source_keys: ["session-1"],
  }];
  reports.openWorkspaceReportReader("20260719-130000-000000");
  const reader = document.querySelector("#workspace-report-reader");
  const resize = reader.querySelector("[data-sidebar-resize]");
  assert.ok(resize);
  assert.equal(resize.getAttribute("role"), "separator");
  assert.equal(resize.getAttribute("aria-label"), "Resize report reader");
  assert.equal(reader.dataset.sidebarSide, "left");
  assert.match(document.documentElement.style.getPropertyValue("--report-reader-width"), /^\d+px$/);
  const viewport = reader.querySelector("[data-report-reader-viewport]");
  Object.defineProperties(viewport, {
    clientWidth: { configurable: true, value: 590 },
    clientHeight: { configurable: true, value: 700 },
  });
  reports.fitWorkspaceReportReaderPreview(reader);
  const frame = reader.querySelector("[data-report-reader-frame]");

  assert.equal(frame.style.width, "1180px");
  assert.equal(frame.style.height, "1400px");
  assert.equal(frame.style.transform, "scale(0.5)");
  reports.closeWorkspaceReportReader({ restoreFocus: false });
});

test("Leaderboard review_comments column shows by default for annotators/admins, stays hidden when empty for guests, and opens modal CRUD", async () => {
  const previousRole = runtime.RENDER_OPTIONS.role;
  const previousUserId = runtime.RENDER_OPTIONS.user_id;
  const previousRows = runtime.state.catalogRows;
  const previousPresence = runtime.state.catalogPage.column_presence;
  const previousLayout = runtime.state.leaderboardColumnLayout;
  const previousDraft = runtime.state.leaderboardColumnDraft;
  const previousFetch = globalThis.fetch;
  const row = {
    source_key: "src-trial-1",
    trial_key: "trial-1",
    task_name: "office-one",
    agent: "agent-a",
    review_comments: [],
    review_comment_count: 0,
    review_comments_present: false,
  };
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(String(options.body)) : null;
    calls.push({ path, method, body });
    if (method === "POST" && path === "/api/source-comments/src-trial-1") {
      const comment = { id: "rc1", body: body.body, author_id: "alice", updated_at_ms: 1000, revision: "r1" };
      return new Response(JSON.stringify({ source_key: "src-trial-1", comment, comments: [comment] }), { status: 201 });
    }
    return new Response(JSON.stringify({ items: [], total: 0 }));
  };
  try {
    runtime.state.leaderboardColumnLayout = null;
    runtime.state.leaderboardColumnDraft = null;
    runtime.state.catalogRows = [row];
    runtime.state.catalogPage.column_presence = { task_name: 1, review_comments: 0 };

    // Guest hides empty review_comments column by default.
    runtime.RENDER_OPTIONS.role = "guest";
    runtime.RENDER_OPTIONS.user_id = null;
    leaderboardTables.renderLeaderboard([row]);
    assert.equal(document.querySelector('#leaderboard th[data-table-column="review_comments"]'), null);

    // Guest shows review_comments when workspace has comments.
    runtime.state.catalogPage.column_presence = { task_name: 1, review_comments: 1 };
    leaderboardTables.renderLeaderboard([row]);
    assert.ok(document.querySelector('#leaderboard th[data-table-column="review_comments"]'));

    // Annotator shows review_comments even when column_presence is 0 and can add a comment via modal without calling /api/sources.
    runtime.RENDER_OPTIONS.role = "annotator";
    runtime.RENDER_OPTIONS.user_id = "alice";
    runtime.state.catalogPage.column_presence = { task_name: 1, review_comments: 0 };
    runtime.state.catalogPage.facets = { review_comments: [{ value: "uncommented", count: 1 }] };
    leaderboardTables.renderLeaderboard([row]);
    const trigger = document.querySelector('#leaderboard [data-review-comments-open="src-trial-1"]');
    assert.ok(trigger);
    trigger.click();
    await tick();

    const modal = document.querySelector("[data-comments-modal]");
    assert.ok(modal);
    assert.equal(modal.querySelector("[data-comment-composer]"), null);
    modal.querySelector("[data-comment-composer-open]").click();
    const textarea = modal.querySelector("[data-comment-composer] textarea");
    textarea.value = "False negative judge score";
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
    modal.querySelector("[data-comment-composer]").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    await tick();
    await tick();

    assert.equal(calls.some(call => call.path === "/api/sources"), false);
    assert.equal(calls.some(call => call.path === "/api/source-comments/src-trial-1" && call.method === "POST"), true);
    assert.equal(row.review_comment_count, 1);
    assert.equal(row.review_comments[0].body, "False negative judge score");
    assert.deepEqual(runtime.state.catalogPage.facets.review_comments, [{ value: "commented", count: 1 }]);
    modal.querySelector("[data-comments-modal-close]").click();

    // Leaderboard review_comments filter menu renders Commented / Uncommented and requests catalog filter.
    runtime.state.catalogPage.facets = {
      review_comments: [{ value: "commented", count: 1 }, { value: "uncommented", count: 2 }],
    };
    leaderboardTables.renderLeaderboard([row]);
    const lbFilter = document.querySelector('#leaderboard [data-filter-menu="review_comments"]');
    assert.ok(lbFilter);
    assert.deepEqual(
      [...lbFilter.querySelectorAll("input")].map(input => input.value),
      ["commented", "uncommented"],
    );
    lbFilter.querySelector('input[value="commented"]').click();
    lbFilter.querySelector("[data-filter-apply]").click();
    await tick();
    assert.equal(
      calls.some(call => call.path.includes("/api/catalog?") && call.path.includes("review_comment=commented")),
      true,
    );
  } finally {
    document.querySelector("[data-comments-modal]")?.remove();
    document.body.classList.remove("comments-modal-open");
    globalThis.fetch = previousFetch;
    runtime.RENDER_OPTIONS.role = previousRole;
    runtime.RENDER_OPTIONS.user_id = previousUserId;
    runtime.state.catalogRows = previousRows;
    runtime.state.catalogPage.column_presence = previousPresence;
    runtime.state.leaderboardColumnLayout = previousLayout;
    runtime.state.leaderboardColumnDraft = previousDraft;
  }
});
