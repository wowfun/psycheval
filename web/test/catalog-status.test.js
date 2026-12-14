import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

const browser = installBrowserDom(`
  <script type="application/json" id="peval-i18n">{}</script>
  <script type="application/json" id="peval-render-options">{"mode":"serve","role":"admin"}</script>
  <section id="leaderboard"><div class="leaderboard-action-row"><button data-catalog-refresh>Refresh</button></div>
    <p data-catalog-progress hidden></p><span data-catalog-phase role="status"></span><table><tbody><tr><td>Cached Trial</td></tr></tbody></table>
  </section>
`);
const catalog = await import("../../src/psycheval/assets/web/modules/serve-catalog.js");
const { state } = await import("../../src/psycheval/assets/web/modules/runtime.js");
const { RENDER_OPTIONS } = await import("../../src/psycheval/assets/web/modules/shared.js");
const { beginFeedback } = await import("../../src/psycheval/assets/web/modules/action-feedback.js");
const { setServeStatus } = await import("../../src/psycheval/assets/web/modules/serve-effects.js");

test.after(() => { catalog.stopCatalogStatusObservation(); browser.cleanup(); });

test("Refresh is offered only to administrators", () => {
  const previous = RENDER_OPTIONS.role;
  try {
    assert.match(catalog.renderLeaderboardPanelControls([]), /data-catalog-refresh/);
    state.workspaceWriteBusy = true;
    assert.match(catalog.renderLeaderboardPanelControls([]), /data-catalog-refresh disabled aria-busy="true"/);
    RENDER_OPTIONS.role = "guest";
    assert.doesNotMatch(catalog.renderLeaderboardPanelControls([]), /data-catalog-refresh/);
  } finally { RENDER_OPTIONS.role = previous; state.workspaceWriteBusy = false; }
});

test("equivalent API and column sort names retain the requested direction", async () => {
  const previousFetch = globalThis.fetch;
  const previous = { ...state.catalogQuery };
  state.workspaceViewsLoaded = true;
  globalThis.fetch = async () => new Response(JSON.stringify({
    generation: 7, checking: false, total: 0, items: [], facets: {}, page: 1, page_size: 100, effective_sort: "dataset",
  }));
  try {
    await catalog.loadCatalogPage({ sort: "dataset_id", direction: "asc" }, { skipDetail: true });
    assert.equal(state.catalogQuery.direction, "asc");
  } finally { globalThis.fetch = previousFetch; state.catalogQuery = previous; }
});

test("progress reads only lightweight status, survives other feedback, and stops away from Home", async () => {
  const previousFetch = globalThis.fetch, previousTimeout = globalThis.setTimeout;
  const scheduled = [], requests = [];
  let completed = 1;
  state.catalogLoading = false;
  state.catalogPage = { generation: 7, checking: true, total: 1000, page: 1, page_size: 100, facets: {} };
  globalThis.setTimeout = (callback, delay) => {
    if (delay === 250) { scheduled.push(callback); return 0; }
    return previousTimeout(callback, delay);
  };
  globalThis.fetch = async path => {
    requests.push(path);
    return new Response(JSON.stringify({ generation: 7, checking: true, phase: "checking", completed, total: 1000 }));
  };
  const action = beginFeedback("#leaderboard .leaderboard-action-row", { key: "test:export" });
  try {
    action.error("Export failed");
    await catalog.startCatalogStatusObservation();
    const progress = document.querySelector("[data-catalog-progress]");
    assert.equal(progress.textContent, "Checking trajectories: 1/1000");
    assert.equal(progress.hidden, false);
    assert.equal(document.querySelector("[data-catalog-refresh]").disabled, true);
    assert.match(document.querySelector("tbody").textContent, /Cached Trial/);
    setServeStatus("");
    assert.equal(progress.textContent, "Checking trajectories: 1/1000");
    const live = document.querySelector('[data-catalog-phase]');
    assert.equal(live.textContent, "Checking trajectories");
    const announced = live.firstChild;
    completed = 317;
    await scheduled.shift()();
    assert.equal(document.querySelector("[data-catalog-progress]"), progress);
    assert.equal(live.firstChild, announced);
    assert.match(progress.textContent, /317\/1000/);
    assert.match(document.querySelector(".leaderboard-action-row").textContent, /Export failed/);
    assert.deepEqual(requests, ["/api/catalog-status", "/api/catalog-status"]);
    window.dispatchEvent(new window.CustomEvent("peval:workspace-navigate", { detail: { to: "config" } }));
    await scheduled.shift()();
    assert.equal(requests.length, 2);
  } finally {
    action.dispose(); catalog.stopCatalogStatusObservation();
    globalThis.fetch = previousFetch; globalThis.setTimeout = previousTimeout;
  }
});

test("status read recovery never submits a refresh and restores the button", async () => {
  const previousFetch = globalThis.fetch;
  let fail = true;
  const methods = [];
  globalThis.fetch = async (path, options) => {
    methods.push(options?.method || "GET");
    if (fail) throw new Error("Status temporarily unavailable");
    return new Response(JSON.stringify({ generation: 7, checking: false, phase: "idle", completed: 1000, total: 1000 }));
  };
  try {
    await catalog.startCatalogStatusObservation();
    const feedback = document.querySelector('[data-action-feedback="home:catalog-status"]');
    assert.match(feedback.textContent, /Status temporarily unavailable/);
    fail = false;
    await catalog.startCatalogStatusObservation();
    assert.equal(document.querySelector("[data-catalog-progress]").hidden, true);
    assert.equal(document.querySelector("[data-catalog-refresh]").disabled, false);
    assert.deepEqual(methods, ["GET", "GET"]);
  } finally { catalog.stopCatalogStatusObservation(); globalThis.fetch = previousFetch; }
});

test("manual refresh keeps its busy gate through data refresh and shares operation progress", async () => {
  const { setWorkspaceApp } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  const previousFetch = globalThis.fetch;
  const requests = [];
  let finish, observed;
  const pending = new Promise(resolve => { finish = resolve; });
  const refreshed = new Promise(resolve => { observed = resolve; });
  globalThis.fetch = async path => {
    requests.push(String(path));
    if (path === "/api/source-discovery-operations") return new Response(JSON.stringify({ id: "refresh-gate" }));
    if (String(path).startsWith("/api/operations/")) return new Response(JSON.stringify({
      id: "refresh-gate", kind: "source-discovery", state: "succeeded",
      catalog_status: { generation: 8, checking: false, phase: "idle", completed: 2, total: 2 },
    }));
    if (path === "/api/catalog-status") return new Response(JSON.stringify({ generation: state.catalogPage.generation, checking: false, phase: "idle" }));
    return new Response(JSON.stringify({ generation: 8, checking: false, total: 0, items: [], facets: {}, page: 1, page_size: 100 }));
  };
  setWorkspaceApp({ invalidate() {}, async navigate() {
    await catalog.loadCatalogPage({}, { force: true, skipDetail: true });
    observed();
    await pending;
  } });
  try {
    await catalog.startCatalogStatusObservation();
    requests.length = 0;
    const action = catalog.refreshServeSourcesFromServer();
    await refreshed;
    assert.equal(document.querySelector("[data-catalog-refresh]").disabled, true);
    assert.equal(requests.filter(path => path === "/api/catalog-status").length, 0);
    finish();
    await action;
    assert.equal(document.querySelector("[data-catalog-refresh]").disabled, false);
    assert.equal(requests.filter(path => path === "/api/source-discovery-operations").length, 1);
    assert.equal(requests.filter(path => path === "/api/catalog-status").length, 1);
  } finally {
    finish(); catalog.stopCatalogStatusObservation(); setWorkspaceApp(null); globalThis.fetch = previousFetch;
  }
});

test("idle polls and page reads cannot unlock archive controls before submission and observation finish", async () => {
  const { mutateVisibleServeSourceState } = await import("../../src/psycheval/assets/web/modules/source-state-controls.js");
  const originalFetch = globalThis.fetch, originalTimeout = window.setTimeout;
  const page = {generation:7, checking:false, page:1, page_size:100, total:1, facets:{}, items:[{source_key:"selected", readable:true}]};
  const { setWorkspaceApp } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  let reloads = 0;
  setWorkspaceApp({ invalidate() {}, async navigate() { reloads++; }, locationChanged() {} });
  let accept, tick, writes = 0, operationReads = 0;
  const pendingPost = new Promise(resolve => { accept = resolve; });
  const control = document.createElement("button");
  control.dataset.sourceStateAction = "";
  document.querySelector(".leaderboard-action-row").append(control);
  state.catalogPage = page;
  state.catalogRows = page.items;
  state.rowSelection.add("selected");
  window.setTimeout = (fn, ms, ...args) => {
    if (ms === 250) { tick = fn; return 0; }
    return originalTimeout.call(window, fn, ms, ...args);
  };
  globalThis.fetch = async path => {
    if (path === "/api/source-state-operations") { writes++; await pendingPost; return Response.json({id:"archive-test"}); }
    if (path === "/api/operations/archive-test") return Response.json({
      state: ++operationReads === 1 ? "running" : "completed", kind:"archive", successes:[], completed:1, total:1,
    });
    if (path === "/api/catalog-status") return Response.json({checking:false, generation:7 + Number(operationReads > 0), operation_id:"archive-test", phase:"idle"});
    return Response.json(page);
  };
  try {
    await catalog.startCatalogStatusObservation();
    const archive = mutateVisibleServeSourceState();
    for (const phase of ["submitting", "observing"]) {
      if (phase === "observing") { accept(); await archive; }
      await catalog.startCatalogStatusObservation();
      await catalog.loadCatalogPage({}, {force:true, skipDetail:true});
      assert.equal(control.disabled, true, phase);
      await mutateVisibleServeSourceState();
      assert.equal(writes, 1);
    }
    assert.equal(reloads, 0);
    await tick();
    assert.equal(control.disabled, false);
  } finally {
    setWorkspaceApp(null); accept(); catalog.stopCatalogStatusObservation(); control.remove(); state.rowSelection.clear();
    window.setTimeout = originalTimeout; globalThis.fetch = originalFetch;
  }
});

test("a checking page restarts an idle observer, retries one failed status read, then offers manual retry", async () => {
  const originalFetch = globalThis.fetch, originalTimeout = globalThis.setTimeout;
  let reads = 0;
  const scheduled = [];
  let timerReady;
  const firstTimer = new Promise(resolve => { timerReady = resolve; });
  const page = {generation:7, checking:true, page:1, page_size:100, total:0, items:[], facets:{}};
  globalThis.setTimeout = (fn, ms) => {
    if (ms === 250) { scheduled.push(fn); timerReady(); return 0; }
    return originalTimeout(fn, ms);
  };
  globalThis.fetch = async path => {
    if (path === "/api/catalog-status") {
      if (++reads > 1) throw new Error("status unavailable");
      return Response.json({checking:false, generation:7, phase:"idle"});
    }
    return Response.json(page);
  };
  try {
    await catalog.startCatalogStatusObservation();
    await catalog.loadCatalogPage({}, {force:true, skipDetail:true});
    assert.equal(reads, 2);
    await firstTimer;
    assert.equal(scheduled.length, 1);
    await scheduled.shift()();
    assert.equal(scheduled.length, 0);
    assert.match(document.querySelector('[data-action-feedback="home:catalog-status"]').textContent, /status unavailable/);
  } finally {
    catalog.stopCatalogStatusObservation(); globalThis.fetch = originalFetch; globalThis.setTimeout = originalTimeout;
  }
});

test("generation updates preserve an unchanged Trial sidebar across pages, keep summary visible while refreshing, and defer active overlays", async () => {
  const { openDetailSidebar, closeDetailSidebar } = await import("../../src/psycheval/assets/web/modules/detail-sidebar.js");
  const { render } = await import("../../src/psycheval/assets/web/modules/runtime.js");
  const previousFetch = globalThis.fetch;
  const host = document.createElement("div");
  host.innerHTML = `
    <section id="report-notes"></section>
    <section id="comparison"></section>
    <aside id="detail-sidebar" hidden></aside>
  `;
  document.body.append(host);
  const previousLeaderboard = document.getElementById("leaderboard");
  previousLeaderboard?.remove();

  let generation = 7;
  let detailFetches = 0;
  let resolveSummaryGen8;
  const summaryEnvelope = (gen, count) => ({
    generation: gen,
    checking: false,
    stale: false,
    summary: {
      name: "Leaderboard Summary",
      group_by: [],
      matched_count: count,
      groups: [{ key: "overall", label: "Overall", values: ["Overall"], count, metrics: [{ key: "score", count, mean: 0.8 }] }],
    },
  });

  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.startsWith("/api/sources/")) {
      detailFetches += 1;
      return Response.json({
        artifact_revision: "rev-1",
        report: {
          schema_version: 19,
          includes: ["core"],
          trajectory: [{ trajectory_id: "t-1", steps: [{ step_id: "1", source: "user", message: "Prompt" }] }],
          trajectory_meta: [{ trial_key: "trial-1", adapter: "psychevo" }],
          annotations: { notes: [], analysis: [], report_notes: [] },
        },
      });
    }
    if (path === "/api/source-key-resolutions") {
      return Response.json({
        generation,
        source_keys: ["source-1"],
        revisions: { "source-1": "rev-1" },
      });
    }
    if (path === "/api/catalog-summaries") {
      if (generation === 8) {
        return new Promise(resolve => {
          resolveSummaryGen8 = () => resolve(Response.json(summaryEnvelope(8, 105)));
        });
      }
      return Response.json(summaryEnvelope(7, 1));
    }
    if (path === "/api/source-categories") return Response.json({ categories: [] });
    if (path.startsWith("/api/catalog")) {
      // Generation 8 simulates external Trials pushing source-1 off page 1.
      const items = generation === 7
        ? [{ source_key: "source-1", trial_key: "trial-1", artifact_revision: "rev-1", readable: true, score: 0.8 }]
        : [{ source_key: "source-new", trial_key: "trial-new", artifact_revision: "rev-new", readable: true, score: 0.9 }];
      return Response.json({
        generation,
        checking: false,
        stale: false,
        total: generation === 7 ? 1 : 105,
        page: 1,
        page_size: 100,
        items,
        facets: {},
        column_presence: {},
      });
    }
    return Response.json({});
  };

  try {
    state.workspaceViewsLoaded = true;
    state.leaderboardSummaryScopeKey = null;
    state.leaderboardSummary = null;
    state.leaderboardSummaryCache.clear();
    render({ schema_version: 19, includes: ["core"], trajectory: [], trajectory_meta: [], annotations: {} });
    await catalog.loadCatalogPage({}, { force: true });
    await catalog.selectServeDetail("source-1", { openSidebar: true, tab: "trajectory" });
    assert.equal(detailFetches, 1);

    const sidebarPanel = document.querySelector("#detail-sidebar .detail-sidebar-panel");
    assert.ok(sidebarPanel);

    // Keep an export menu open in #leaderboard while background generation 8 arrives.
    const exportMenu = document.querySelector("#leaderboard details.export-menu");
    assert.ok(exportMenu);
    exportMenu.open = true;

    generation = 8;
    await catalog.loadCatalogPage({}, { force: true, preserveInteractive: true });

    // 1. Right sidebar was NOT re-fetched or remounted even though source-1 moved off page 1.
    assert.equal(detailFetches, 1);
    assert.equal(document.querySelector("#detail-sidebar .detail-sidebar-panel"), sidebarPanel);

    // 2. Leaderboard Summary retains generation 7 content without blanking while generation 8 summary is pending.
    assert.equal(state.leaderboardSummary.generation, 7);
    assert.doesNotMatch(document.getElementById("leaderboard-summary").textContent, /Calculating/i);

    // 3. Leaderboard deferred replacing DOM while exportMenu was open, then flushes when closed.
    assert.match(document.getElementById("leaderboard").textContent, /trial-1|source-1|1-1 \/ 1/);
    exportMenu.open = false;
    exportMenu.dispatchEvent(new window.Event("toggle"));
    await new Promise(resolve => queueMicrotask(resolve));
    assert.match(document.getElementById("leaderboard").textContent, /1-100 \/ 105/);

    // 4.Focused search input stays mounted across refreshes.
    const searchInput = document.querySelector("[data-leaderboard-search-input]");
    assert.ok(searchInput);
    searchInput.focus();
    resolveSummaryGen8?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(document.activeElement, searchInput);
    assert.equal(state.leaderboardSummary.generation, 8);
  } finally {
    resolveSummaryGen8?.();
    closeDetailSidebar({ render: false });
    state.selectedSourceKey = null;
    state.selectedArtifactRevision = null;
    state.selectedTrial = null;
    host.remove();
    if (previousLeaderboard) document.body.prepend(previousLeaderboard);
    globalThis.fetch = previousFetch;
  }
});

test("summary loading toggles skip remount, retained generation mismatch suppresses alert flash, scroll sync avoids listener leaks, and selection loss clears context", async () => {
  const { closeDetailSidebar } = await import("../../src/psycheval/assets/web/modules/detail-sidebar.js");
  const { render, renderComparisonPanels } = await import("../../src/psycheval/assets/web/modules/runtime.js");
  const { renderLeaderboardSummary, setLeaderboardSummaryStatistic } = await import("../../src/psycheval/assets/web/modules/leaderboard-summary.js");
  const previousFetch = globalThis.fetch;
  const host = document.createElement("div");
  host.innerHTML = `
    <section id="report-notes"><p>Existing notes</p></section>
    <section id="comparison"></section>
    <aside id="detail-sidebar" hidden></aside>
  `;
  document.body.append(host);
  const previousLeaderboard = document.getElementById("leaderboard");
  previousLeaderboard?.remove();

  let generation = 7;
  let summaryGenOverride = null;
  let resolveExist = true;
  const contextEvents = [];
  const onWorkspaceContext = event => contextEvents.push(event.detail);
  window.addEventListener("peval:workspace-context", onWorkspaceContext);

  const summaryEnvelope = (gen, count) => ({
    generation: gen,
    checking: false,
    stale: false,
    summary: {
      name: "Leaderboard Summary",
      group_by: [],
      matched_count: count,
      groups: [{ key: "overall", label: "Overall", values: ["Overall"], count, metrics: [{ key: "score", count, mean: 0.8 }] }],
    },
  });

  globalThis.fetch = async url => {
    const path = String(url);
    if (path.startsWith("/api/sources/")) {
      return Response.json({
        artifact_revision: "rev-1",
        report: {
          schema_version: 19,
          includes: ["core"],
          trajectory: [{ trajectory_id: "t-1", steps: [{ step_id: "1", source: "user", message: "Prompt" }] }],
          trajectory_meta: [{ trial_key: "trial-1", adapter: "psychevo" }],
          annotations: { notes: [], analysis: [], report_notes: ["Note body"] },
        },
      });
    }
    if (path === "/api/source-key-resolutions") {
      return Response.json({
        generation,
        source_keys: resolveExist ? ["source-1"] : [],
        revisions: resolveExist ? { "source-1": "rev-1" } : {},
      });
    }
    if (path === "/api/catalog-summaries") {
      const targetGen = summaryGenOverride ?? generation;
      summaryGenOverride = null;
      return Response.json(summaryEnvelope(targetGen, targetGen * 2));
    }
    if (path === "/api/source-categories") return Response.json({ categories: [] });
    if (path.startsWith("/api/catalog")) {
      return Response.json({
        generation,
        checking: false,
        stale: false,
        total: 1,
        page: 1,
        page_size: 100,
        items: resolveExist
          ? [{ source_key: "source-1", trial_key: "trial-1", artifact_revision: "rev-1", readable: true, score: 0.8 }]
          : [{ source_key: "source-2", trial_key: "trial-2", artifact_revision: "rev-2", readable: true, score: 0.9 }],
        facets: {},
        column_presence: {},
      });
    }
    return Response.json({});
  };

  const originalAddEventListener = window.HTMLElement.prototype.addEventListener;
  let tableWrapScrollAdds = 0;
  window.HTMLElement.prototype.addEventListener = function patchedAdd(type, listener, options) {
    if (type === "scroll" && this.matches?.("#leaderboard .table-wrap")) {
      tableWrapScrollAdds += 1;
    }
    return originalAddEventListener.call(this, type, listener, options);
  };

  try {
    state.workspaceViewsLoaded = true;
    state.leaderboardSummaryScopeKey = null;
    state.leaderboardSummary = null;
    state.leaderboardSummaryError = "";
    state.leaderboardSummaryCache.clear();
    render({ schema_version: 19, includes: ["core"], trajectory: [], trajectory_meta: [], annotations: {} });
    await catalog.loadCatalogPage({}, { force: true });
    await catalog.selectServeDetail("source-1", { openSidebar: true, tab: "trajectory" });
    await new Promise(resolve => setTimeout(resolve, 0));

    // 1. H4: Toggling leaderboardSummaryLoading false -> true -> false does not remount summary DOM.
    const summaryContainer = document.getElementById("leaderboard-summary");
    const summaryFirstChild = summaryContainer.firstElementChild;
    assert.ok(summaryFirstChild);
    state.leaderboardSummaryLoading = true;
    renderLeaderboardSummary({ allowDefer: true, ifChanged: true });
    state.leaderboardSummaryLoading = false;
    renderLeaderboardSummary({ allowDefer: true, ifChanged: true });
    assert.equal(summaryContainer.firstElementChild, summaryFirstChild);

    // Presentation change invalidates renderedSummary so subsequent ifChanged updates cleanly.
    const previousStat = state.leaderboardSummaryStatistic;
    const panelBefore = summaryContainer.querySelector(".leaderboard-summary-chart-panel");
    setLeaderboardSummaryStatistic(previousStat === "p50" ? "mean" : "p50");
    assert.notEqual(summaryContainer.querySelector(".leaderboard-summary-chart-panel"), panelBefore);
    setLeaderboardSummaryStatistic(previousStat || "mean");

    // 2. H5: Repeated renderComparisonPanels({ preserveInteractive: true, ifChanged: true }) binds scroll once.
    tableWrapScrollAdds = 0;
    for (let i = 0; i < 5; i += 1) {
      renderComparisonPanels({ preserveInteractive: true, ifChanged: true });
    }
    assert.equal(tableWrapScrollAdds, 0);

    // 3. M5: Retained summary generation mismatch never flashes role="alert" and retries with preserveInteractive.
    const exportMenu = document.querySelector("#leaderboard details.export-menu");
    exportMenu.open = true;
    generation = 8;
    summaryGenOverride = 9;
    await catalog.loadCatalogPage({}, { force: true, preserveInteractive: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(!state.leaderboardSummaryError);
    assert.equal(summaryContainer.querySelector('.leaderboard-summary-empty[role="alert"]'), null);
    assert.equal(exportMenu.isConnected, true);
    exportMenu.open = false;
    exportMenu.dispatchEvent(new window.Event("toggle"));
    await new Promise(resolve => queueMicrotask(resolve));

    // 4. M6: Losing selected Trial clears #report-notes and dispatches peval:workspace-context.
    document.getElementById("report-notes").innerHTML = "<p>Stale note</p>";
    contextEvents.length = 0;
    generation = 10;
    resolveExist = false;
    await catalog.loadCatalogPage({}, { force: true, preserveInteractive: true });
    assert.equal(state.selectedSourceKey, null);
    assert.equal(document.getElementById("report-notes").innerHTML, "");
    assert.equal(contextEvents.length >= 1, true);
  } finally {
    window.HTMLElement.prototype.addEventListener = originalAddEventListener;
    window.removeEventListener("peval:workspace-context", onWorkspaceContext);
    closeDetailSidebar({ render: false });
    state.selectedSourceKey = null;
    state.selectedArtifactRevision = null;
    state.selectedTrial = null;
    host.remove();
    if (previousLeaderboard) document.body.prepend(previousLeaderboard);
    globalThis.fetch = previousFetch;
  }
});
