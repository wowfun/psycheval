import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installBrowserDom } from "./support/browser.js";

const browser = installBrowserDom(`
  <script type="application/json" id="peval-i18n">{}</script>
  <script type="application/json" id="peval-render-options">{"mode":"serve","sources":[]}</script>
  <div id="table-root"></div>
  <button id="outside">Outside</button>
  <div class="workspace-main-scroll" data-workspace-main-scroll></div>
  <section id="leaderboard-summary"></section>
  <aside id="workspace-views" hidden></aside>
`);

const leaderboard = await import("../../src/psycheval/assets/web/modules/leaderboard-table.js");
const tables = await import("../../src/psycheval/assets/web/modules/data-tables.js");
const runtime = await import("../../src/psycheval/assets/web/modules/runtime.js");

test("Leaderboard configuration rejects misspelled dependencies", () => {
  assert.throws(() => leaderboard.configureLeaderboardDataTables({ filterOptionz: () => [] }), /filterOptionz/);
  assert.throws(() => leaderboard.configureLeaderboardDataTables({ state: {} }), /Missing or invalid Leaderboard dependency: renderComparisonPanels/);
});

test("recent presentation state retains revisited identities and evicts older ones", async () => {
  const { createRecentState } = await import("../../src/psycheval/assets/web/modules/recent-state.js");
  const recent = createRecentState(2);
  recent.get("a").open = true;
  recent.get("b").open = true;
  assert.equal(recent.get("a").open, true);
  recent.get("c");
  assert.deepEqual(recent.get("b"), {});
});

test("metric shading scales linearly and recomputes ranges after data changes", () => {
  let reads = 0;
  const column = { key: "value", label: "Value", metric: true, value: row => { reads++; return row.value; } };
  const rows = Array.from({ length: 100 }, (_, value) => ({ value }));
  const root = document.createElement("div");
  root.innerHTML = tables.renderDataTable({ tableId: "metric-cost", columns: [column], rows });
  assert.ok(reads <= rows.length * 6, `expected linear value reads, got ${reads}`);
  assert.match(root.querySelector("tbody td").className, /metric-shade-0/);
  assert.match(root.querySelector("tbody tr:last-child td").className, /metric-shade-4/);
  for (const row of rows) row.value = 5;
  root.innerHTML = tables.renderDataTable({ tableId: "metric-cost", columns: [column], rows });
  assert.ok([...root.querySelectorAll("tbody td")].every(cell => cell.classList.contains("metric-shade-2")));
  root.innerHTML = tables.renderDataTable({ tableId: "metric-cost", columns: [column], rows: [{ value: -1e308 }, { value: 0 }, { value: 1e308 }, { value: null }] });
  assert.deepEqual([...root.querySelectorAll("tbody td")].map(cell => [...cell.classList].find(name => /^metric-(shade|missing)/.test(name))), ["metric-shade-0", "metric-shade-2", "metric-shade-4", "metric-missing"]);
});

test("DSH model labels omit the encoded selector while filters keep its exact ID", async () => {
  const {modelDisplayName} = await import("../../src/psycheval/assets/web/modules/shared.js");
  const raw = '["mimo","mimo-v2.6-flash"]';
  assert.equal(modelDisplayName(raw),"mimo-v2.6-flash");
  for (const value of ["mimo/model#high","custom-local:model",'["provider"]','["provider",null]',"[broken",undefined]) assert.equal(modelDisplayName(value),value);
  const column = leaderboard.leaderboardColumns().find(item=>item.key === "model");
  const row = {model:raw,agent_name:"dsh"};
  assert.equal(column.value(row),raw);
  assert.equal(column.format(column.value(row)),"mimo-v2.6-flash");
  assert.equal(column.filterLabel(raw),"mimo-v2.6-flash");
  assert.deepEqual(tables.filterValues(row,column),[raw]);
  assert.equal(row.model,raw);
  const target = document.getElementById("table-root");
  target.innerHTML = tables.renderDataTable({tableId:"model-display",columns:[column],rows:[row]});
  assert.equal(target.querySelector('tbody td').textContent,"mimo-v2.6-flash");
  assert.equal(target.querySelector('[data-filter-key="model"]').value,raw);
  assert.equal(target.querySelector('.filter-option span').textContent,"mimo-v2.6-flash");
});

test("tool success rate preserves unknowns and valid zero rates", () => {
  for (const [calls, errors, expected] of [[4, 0, 1], [4, 1, 0.75], [4, 4, 0], [0, 0, null], [4, undefined, null], [4, -1, null], [4, 5, null]]) {
    assert.equal(tables.rowToolSuccessRate({ total_tool_calls: calls, total_tool_errors: errors }), expected);
  }
});
const views = await import("../../src/psycheval/assets/web/modules/workspace-views.js");
const summaries = await import("../../src/psycheval/assets/web/modules/leaderboard-summary.js");
const selected = await import("../../src/psycheval/assets/web/modules/analysis-selected.js");
const timeline = await import("../../src/psycheval/assets/web/modules/timeline-table.js");
const analysisRendering = await import("../../src/psycheval/assets/web/modules/analysis-rendering.js");
const catalog = await import("../../src/psycheval/assets/web/modules/serve-catalog.js");

const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test.after(() => browser.cleanup());

test("metric descriptions remain visible and associated with keyboard controls", () => {
  const root = document.getElementById("table-root");
  root.innerHTML = leaderboard.renderLeaderboardColumnControls([]);
  const choice = root.querySelector('[data-column-visible="agent_steps"]');
  const hint = document.getElementById(choice.getAttribute("aria-describedby"));
  assert.match(hint.textContent, /Historical ATIF/);
  assert.equal(hint.hidden, false);
  assert.equal(hint.title, "");
  assert.equal(choice.closest("label").textContent, "Agent steps");
});

test("Leaderboard partial metrics keep a visible asterisk and accessible coverage text", () => {
  const column = leaderboard.leaderboardColumns().find(item => item.key === "agent_steps");
  const provenance = {scope:"root",source:"fixture",retention:"partial",coverage:{measured:2,unknown:1,total:3}};
  const row = {metric_values:{agent_steps:0},metric_provenance:{agent_steps:provenance}};
  const root = document.getElementById("table-root");
  root.innerHTML = tables.renderDataTable({tableId:"coverage-marker",columns:[column],rows:[row]});
  const cell = root.querySelector("td");
  assert.equal(cell.querySelector(".sr-only")?.textContent," partial coverage");
  const visible = cell.cloneNode(true);
  visible.querySelector(".sr-only").remove();
  assert.equal(visible.textContent,"0*");
  assert.match(root.querySelector("td").title,/2\/3 measured; 1 unknown/);
  assert.match(root.querySelector("td").title,/fixture/);
  assert.equal(column.format(null,row),"-");
  const complete = {metric_provenance:{agent_steps:{...provenance,retention:"complete",coverage:{measured:3,unknown:0,total:3}}}};
  assert.equal(column.format(3,complete),"3");
  assert.equal(column.format(3,{...complete,family_coverage:{status:"partial"}}),"3*");
  for (const value of [null,3]) {
    const sample = { ...complete,metric_values:{agent_steps:value} };
    root.innerHTML = tables.renderDataTable({tableId:"coverage-marker",columns:[column],rows:[sample]});
    assert.equal(root.querySelector(".sr-only"),null);
  }
});

test("Leaderboard unknown coverage stays in cell hints without a value suffix", () => {
  const column = leaderboard.leaderboardColumns().find(item => item.key === "agent_steps");
  const row = {
    metric_values:{agent_steps:3},
    metric_provenance:{agent_steps:{scope:"family",source:"fixture",retention:"complete"}},
    family_coverage:{status:"unknown",retained_members:1,known_members:null},
  };
  const root = document.getElementById("table-root");
  root.innerHTML = tables.renderDataTable({tableId:"coverage-unknown",columns:[column],rows:[row]});
  const cell = root.querySelector("td");
  assert.equal(column.value(row),3);
  assert.equal(column.format(3,row),"3");
  assert.equal(cell.textContent,"3");
  assert.equal(cell.querySelector(".sr-only"),null);
  assert.match(cell.title,/Family coverage: unknown; 1\/\?/);
});

test("approximate Last Turn End keeps its source hint and timezone-aware timestamp", async () => {
  const dates = await import("../../src/psycheval/assets/web/modules/date-time.js");
  const column = leaderboard.leaderboardColumns().find(column => column.key === "finished_at_ms");
  const root = document.getElementById("table-root");
  dates.setDisplayTimezone("UTC");
  try {
    for (const source of ["harbor_agent_execution", "harbor_trial"]) {
      const row = { finished_at_ms: 0, last_turn_finished_at_source: source };
      root.innerHTML = `<table><tbody><tr>${tables.renderDataCell(row, column)}</tr></tbody></table>`;
      assert.match(root.querySelector("td").textContent, /≈/);
      assert.match(root.querySelector("td").title, /Approximate/);
      assert.match(root.querySelector("time").getAttribute("datetime"), /^1970-01-01T00:00:00/);
      dates.setDisplayTimezone("Asia/Shanghai");
      assert.match(root.querySelector("td").textContent, /≈/);
      assert.match(root.querySelector("td").textContent, /Approximate/);
      assert.match(root.querySelector("time").textContent, /08:00:00/);
    }
    const exact = { finished_at_ms: 0, last_turn_finished_at_source: "trajectory" };
    root.innerHTML = `<table><tbody><tr>${tables.renderDataCell(exact, column)}</tr></tbody></table>`;
    assert.doesNotMatch(root.textContent, /≈|Approximate/);
  } finally { dates.setDisplayTimezone("UTC"); }
});

test("Notes cells use their catalog row independently of the selected detail", () => {
  const previousView = runtime.state.view;
  try {
    const column = leaderboard.leaderboardColumns().find(column => column.key === "notes");
    const first = { source_key: "cell-first", trial_key: "cell-first", artifact_trial_key: "trial-first", notes_markdown: "中文备注\n\n **first**\tline" };
    const second = { source_key: "cell-second", trial_key: "cell-second", artifact_trial_key: "trial-second", notes_markdown: 'Second <script>alert("x")</script> & note' };
    for (const view of [null, { annotations: { notes: [{ trial_key: "trial-first", markdown: "Unrelated detail" }] } }]) {
      runtime.state.view = view;
      assert.equal(column.value(first), "中文备注 **first** line");
      assert.equal(column.cellTitle(first), first.notes_markdown);
      const target = document.getElementById("table-root");
      target.innerHTML = `<table><tbody><tr>${tables.renderDataCell(second, column)}</tr></tbody></table>`;
      assert.equal(target.querySelector("td").textContent, second.notes_markdown);
      assert.equal(target.querySelector("script"), null);
      assert.equal(target.querySelector("td").title, second.notes_markdown);
    }
    const long = { notes_markdown: "长".repeat(97) };
    assert.equal(column.value(long), `${"长".repeat(96)}...`);
    assert.equal(column.cellTitle(long), long.notes_markdown);
    for (const notes_markdown of [undefined, "", " \n\t "]) {
      assert.equal(column.value({ notes_markdown }), "-");
      assert.match(column.html({ notes_markdown }), /class="muted"/);
    }
  } finally { runtime.state.view = previousView; }
});

test("Dataset leads existing layouts and uses query-wide presence and server facets", () => {
  const previousLayout = runtime.state.leaderboardColumnLayout;
  const previousPage = runtime.state.catalogPage;
  try {
    const columns = leaderboard.leaderboardColumns();
    const dataset = columns[0];
    assert.equal(dataset.key, "dataset_id");
    assert.equal(dataset.edit, undefined);
    assert.equal(dataset.sortable, true);
    assert.equal(tables.tableText({}, dataset), "-");
    runtime.state.leaderboardColumnLayout = {
      order: columns.slice(1).map(column => column.key).reverse(),
      visibility: { source_tags: "hide" },
    };
    runtime.state.catalogPage = {
      column_presence: { dataset_id: 105 },
      facets: { datasets: [{ value: "alpha", count: 105 }, { value: "beta", count: 2 }] },
    };
    assert.deepEqual(leaderboard.displayLeaderboardColumns([{}]).slice(0, 2).map(column => column.key), ["__select", "dataset_id"]);
    assert.deepEqual(leaderboard.currentLeaderboardColumnLayout().order.slice(1), columns.slice(1).map(column => column.key).reverse());
    assert.deepEqual(catalog.filterOptions(dataset, [{}]), ["alpha", "beta"]);
    assert.equal(catalog.catalogSortKey(dataset.key), "dataset");
    runtime.state.catalogPage.column_presence.dataset_id = 0;
    assert.equal(leaderboard.displayLeaderboardColumns([{}]).some(column => column.key === "dataset_id"), false);
    tables.setFilterValues("leaderboard", "dataset_id", ["alpha"]);
    assert.equal(leaderboard.displayLeaderboardColumns([{}]).some(column => column.key === "dataset_id"), true);
    tables.clearFilter("leaderboard", "dataset_id");
    runtime.state.leaderboardColumnLayout.visibility.dataset_id = "show";
    assert.equal(leaderboard.displayLeaderboardColumns([{}])[1].key, "dataset_id");
  } finally {
    runtime.state.leaderboardColumnLayout = previousLayout;
    runtime.state.catalogPage = previousPage;
  }
});

test("absolute timestamps share the configured timezone across Leaderboard, phase timing, and timeline", async () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    const instant = Date.parse("2026-08-12T00:00:02Z");
    const finishedAt = leaderboard.leaderboardColumns().find(column => column.key === "finished_at_ms");
    assert.equal(tables.tableText({ finished_at_ms: instant }, finishedAt), "2026-08-12 00:00:02.000 +00:00");

    const { renderPhaseTiming } = await import("../../src/psycheval/assets/web/modules/timeline-shell.js");
    const evidence = renderPhaseTiming({
      harbor_provenance: { result_id: "result-1" },
      evaluation: {
        phase_timing: {
          agent_execution: {
            started_at: "2026-08-12T08:00:02+08:00",
            finished_at: "2026-08-12T00:00:08Z",
            duration_ms: 6_000,
          },
          verifier: {
            started_at: "not-a-timestamp",
            finished_at: null,
          },
        },
      },
    });
    assert.match(evidence.replace(/<[^>]+>/g, ""), /6\.0s2026-08-12 00:00:02\.000 \+00:00 → 2026-08-12 00:00:08\.000 \+00:00/);
    assert.match(evidence, /not-a-timestamp/);

    const start = timeline.timelineDetailColumns({ active_total_ms: 1 })
      .find(column => column.key === "wall_start_ms");
    assert.equal(tables.tableText({ wall_start_ms: instant }, start), "00:00:02.000 +00:00");
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test("Leaderboard renders the complete-query summary returned by the server", () => {
  const definitions = summaries.leaderboardSummaryDefinitions();
  assert.deepEqual(definitions.filter(definition => definition.default).map(definition => definition.key), [
    "score",
    "duration_ms",
    "ttft_ms",
    "tps",
    "tokens",
    "cache_hit_rate",
    "agent_steps",
    "model_duration_ms",
    "total_tool_calls",
    "tool_success_rate",
  ]);

  const previousGroupBy = runtime.state.leaderboardSummaryGroupBy;
  const previousTableOpen = runtime.state.leaderboardSummaryTableOpen;
  const previousSummary = runtime.state.leaderboardSummary;
  const previousTotal = runtime.state.catalogPage.total;
  try {
    const metricValues = { ttft_ms: 500, tokens: 0 };
    runtime.state.leaderboardSummaryGroupBy = ["agent"];
    runtime.state.leaderboardSummaryTableOpen = true;
    runtime.state.catalogPage.total = 125;
    runtime.state.leaderboardSummary = {
      generation: 7,
      summary: {
        matched_count: 125,
        groups: [{
          key: "agent-a",
          label: "agent-a", values: ["agent-a"],
          count: 125,
          metrics: definitions.map(definition => {
            const measured = Object.hasOwn(metricValues, definition.key);
            const mean = measured ? metricValues[definition.key] : null;
            return {
              key: definition.key,
              type: definition.type,
              count: measured ? 125 : 0,
              mean,
              distribution: measured
                ? { min: mean, q1: mean, p50: mean, q3: mean, p95: mean, max: mean }
                : null,
            };
          }),
        }],
      },
    };
    runtime.state.leaderboardSummaryLoading = false;
    runtime.state.leaderboardSummaryError = null;
    summaries.renderLeaderboardSummary();
    const target = document.querySelector("#leaderboard-summary");
    assert.match(target.textContent, /125 matching Trials across all pages/);
    assert.match(target.querySelector('[data-summary-metric="ttft_ms"]').textContent, /500 ms/);
    assert.match(target.querySelector('[data-summary-metric="tokens"]').textContent, /0/);
    assert.equal(target.querySelector(".inference-overview"), null);
    assert.match(target.querySelector("[data-summary-table-toggle]").textContent, /2 metrics/);
    for (const key of ["ttft_ms", "tokens"]) {
      assert.ok(target.querySelector(`[data-summary-metric="${key}"]`));
      assert.ok(target.querySelector(`[data-summary-chart="${key}"]`));
    }
    for (const key of ["score", "tps", "cache_hit_rate"]) {
      assert.equal(target.querySelector(`[data-summary-metric="${key}"]`), null);
      assert.equal(target.querySelector(`[data-summary-chart="${key}"]`), null);
    }
  } finally {
    runtime.state.leaderboardSummaryGroupBy = previousGroupBy;
    runtime.state.leaderboardSummaryTableOpen = previousTableOpen;
    runtime.state.leaderboardSummary = previousSummary;
    runtime.state.catalogPage.total = previousTotal;
  }
});

test("Saved View summaries hide metrics with no measured Trials", () => {
  const summary = {
    matched_count: 2,
    groups: [
      {
        key: "agent-a",
        label: "agent-a", values: ["agent-a"],
        count: 1,
        metrics: [
          { key: "tokens", type: "number", count: 0, mean: null, distribution: null },
          { key: "agent_steps", type: "number", count: 0, mean: null, distribution: null },
        ],
      },
      {
        key: "agent-b",
        label: "agent-b", values: ["agent-b"],
        count: 1,
        metrics: [
          { key: "tokens", type: "number", count: 1, mean: 0, distribution: { min: 0, q1: 0, p50: 0, q3: 0, p95: 0, max: 0 } },
          { key: "agent_steps", type: "number", count: 0, mean: null, distribution: null },
        ],
      },
    ],
  };

  const table = views.renderWorkspaceViewTable(summary, ["agent"]);
  const charts = views.renderWorkspaceViewCharts(summary, ["agent"]);

  assert.match(table, /Tokens/);
  assert.doesNotMatch(table, /Turns/);
  assert.match(charts, /data-view-chart="tokens"/);
  assert.doesNotMatch(charts, /data-view-chart="agent_steps"/);
});

test("#Analysis counts Harbor and workspace origins without double-counting overlay files", () => {
  const previousView = runtime.state.view;
  try {
    runtime.state.view = {
      annotations: {
        analysis: [
          {
            trial_key: "combined",
            markdown_reports: [
              { source: "harbor_trial", markdown: "Harbor" },
              { source: "workspace_overlay", markdown: "Workspace" },
            ],
          },
          {
            trial_key: "overlay",
            relative_paths: {
              json: "runs/default/agent/session/trial/analysis.json",
              md: "runs/default/agent/session/trial/analysis.md",
            },
          },
          { trial_key: "legacy", md_report: "Legacy Markdown" },
        ],
      },
    };

    assert.equal(catalog.rowAnalysisCount({ trial_key: "combined" }), 2);
    assert.equal(catalog.rowAnalysisCount({ trial_key: "overlay" }), 1);
    assert.equal(catalog.rowAnalysisCount({ trial_key: "legacy" }), 1);
    assert.equal(catalog.rowAnalysisCount({ trial_key: "none" }), 0);
    assert.equal(catalog.rowAnalysisCount({ analysis_count: 8 }), 2);

    const column = leaderboard.leaderboardColumns().find(item => item.key === "analysis_count");
    assert.equal(column.label, "#Analysis");
    assert.equal(column.valueType, "number");
    assert.equal(column.value({ trial_key: "combined" }), 2);
  } finally {
    runtime.state.view = previousView;
  }
});

test("imported rows keep missing agents separate from adapter names and literal unknown", () => {
  const row = { import_platform: "sample", adapter: "import:sample", import_dialect: "turns" };
  const format = leaderboard.leaderboardColumns().find(column => column.key === "import_dialect");
  assert.equal(format.defaultVisible, false);
  assert.equal(format.value(row), "turns");
  assert.equal(tables.agentNameFor(row), "Not provided");
  assert.equal(tables.agentNameFor({ ...row, agent_name: "unknown" }), "unknown");
  assert.equal(tables.agentNameFor({ adapter: "native" }), "native");
});

test("Harbor Task display merges derived evidence without changing editable overlay values", () => {
  const row = {
    trial_key: "trial-1",
    session_id: "session-1",
    task_name: "pbench-v1.0/web-search-01",
    job_name: "job-1",
    model_provider: "xiaomi",
    source_alias: "Custom alias",
    task_keywords: ["web-agent", "web-search"],
    source_tags: ["WEB-AGENT", "custom"],
    display_tags: ["web-agent", "web-search", "custom"],
    score: 0,
    rewards: { reward: 0 },
  };
  assert.match(runtime.renderTaskAlias(row), /Custom alias/);
  assert.match(runtime.renderTaskAlias(row), /pbench-v1\.0\/web-search-01/);
  assert.deepEqual(runtime.sourceTagsFor(row), ["web-agent", "web-search", "custom"]);
  assert.equal(runtime.sourceTagsEditValue(row), "WEB-AGENT, custom");
  const tagsHtml = runtime.renderReadOnlySourceTags(row);
  assert.match(tagsHtml, /source-tag-chip derived/);
  assert.match(tagsHtml, /source-tag-chip custom/);

  const columns = leaderboard.leaderboardColumns();
  assert.equal(columns.at(-1)?.key, "session_id");
  const jobIndex = columns.findIndex(column => column.key === "job_name");
  const taskIndex = columns.findIndex(column => column.key === "task_name");
  assert.equal(jobIndex + 1, taskIndex);
  assert.deepEqual(
    ["task_name", "job_name", "model_provider", "score"].map(key => columns.find(column => column.key === key)?.key),
    ["task_name", "job_name", "model_provider", "score"],
  );
  assert.equal(tables.tableText(row, columns.find(column => column.key === "score")), "0");
  assert.equal(
    tables.tableText({ ...row, score: null, rewards: { accuracy: 1, safety: 0 } }, columns.find(column => column.key === "score")),
    "2 dims",
  );
  assert.equal(
    summaries.leaderboardSummaryDefinitions().find(definition => definition.key === "score").label,
    "Reward",
  );

  const evidence = selected.renderTrialInfo({}, {
    ...row,
    trial_name: "trial-name",
    harbor_provenance: { result_id: "result-1", task_digest: "sha256:old" },
    task_metadata: { status: "digest_mismatch", live: true, name: row.task_name, description: "Live description", live_digest: "sha256:new", keywords: row.task_keywords },
    evaluation: { phase_timing: { verifier: { duration_ms: 1000 } } },
  });
  assert.match(evidence, /Recorded provenance/);
  assert.doesNotMatch(evidence, /digest_mismatch/);
  assert.match(evidence, /result-1/);
  assert.doesNotMatch(evidence, /web-search/);
  assert.doesNotMatch(evidence, /Live description/);

  const refEvidence = selected.renderTrialInfo({}, {
    ...row,
    harbor_provenance: { task_digest: "sha256:package-ref", task_digest_source: "config.ref" },
    task_metadata: { status: "resolved", live_digest: "sha256:local", digest_matches: null, digest_comparison: "not_comparable" },
  });
  assert.match(refEvidence, /sha256:package-ref/);
  assert.doesNotMatch(refEvidence, /not comparable|sha256:local/);
});

test("Info preserves structured findings without repeating Markdown report readers", () => {
  const previousView = runtime.state.view;
  try {
    runtime.state.view = {
      annotations: {
        analysis: [{
          trial_key: "trial-analysis",
          status: "cached",
          findings: ["Structured finding remains"],
          markdown_reports: [
            {
              source: "harbor_trial",
              markdown: "# Harbor review",
              relative_path: "artifacts/logs/analysis.md",
            },
            {
              source: "workspace_overlay",
              markdown: "# Workspace review",
              relative_path: "harbor/mount/job/trial/analysis.md",
            },
            {
              source: "workspace_overlay",
              markdown: "   ",
              relative_path: "hidden.md",
            },
          ],
        }],
      },
    };
    const combined = analysisRendering.renderSelectedAnalysis("trial-analysis");
    assert.doesNotMatch(combined, /Harbor review|Workspace review|analysis\.md|hidden\.md/);
    assert.match(combined, /Structured finding remains/);

    runtime.state.view.annotations.analysis = [{
      trial_key: "trial-analysis",
      status: "cached",
      md_report: "# Legacy review",
    }];
    const legacy = analysisRendering.renderSelectedAnalysis("trial-analysis");
    assert.equal(legacy, "");
    assert.doesNotMatch(legacy, /Harbor Trial analysis|Workspace analysis/);

    runtime.state.view.annotations.analysis = [{
      trial_key: "trial-analysis",
      status: "cached",
      findings: ["Structured only"],
      markdown_reports: [],
    }];
    const structured = analysisRendering.renderSelectedAnalysis("trial-analysis");
    assert.match(structured, /Structured only/);
    assert.doesNotMatch(structured, /analysis-markdown-report/);
  } finally {
    runtime.state.view = previousView;
  }
});

test("value types drive cell metadata, truncation classes, sorting, and read-only behavior", () => {
  const row = {
    id: "row-1",
    number: 12,
    datetime: 1_725_000_000_000,
    status: "passed",
    enum: "agent",
    text: "a long text value",
    list: ["alpha", "beta"],
    scalarList: ["Safety, Eval", "Regression"],
    identity: "session-1",
    path: "/tmp/a/long/path",
    markdown: "first line\nsecond line\nthird line",
    yaml: "state: active\n",
  };
  const columns = [
    { key: "number", label: "Number", valueType: "number", sortable: true, value: item => item.number },
    { key: "datetime", label: "Datetime", valueType: "datetime", sortable: true, value: item => item.datetime },
    { key: "status", label: "Status", valueType: "status", value: item => item.status },
    { key: "enum", label: "Enum", valueType: "enum", value: item => item.enum },
    { key: "text", label: "Text", valueType: "text", value: item => item.text },
    { key: "list", label: "List", valueType: "list", value: item => item.list.join(", ") },
    { key: "scalarList", label: "Scalar list", valueType: "scalar-list", value: item => item.scalarList.join(", ") },
    { key: "identity", label: "Identity", valueType: "identity", value: item => item.identity },
    { key: "path", label: "Path", valueType: "path", value: item => item.path },
    { key: "markdown", label: "Markdown", valueType: "markdown", value: item => item.markdown },
    { key: "yaml", label: "YAML", valueType: "yaml", value: item => item.yaml },
  ];
  const root = document.querySelector("#table-root");
  root.innerHTML = tables.renderDataTable({ tableId: "types", columns, rows: [row], rowKey: item => item.id });

  for (const column of columns) {
    const cell = root.querySelector(`[data-table-column-key="${column.key}"]`);
    assert.equal(cell.dataset.valueType, column.valueType);
    assert.equal(cell.classList.contains(`table-value-${column.valueType}`), true);
    assert.equal(cell.getAttribute("title"), String(column.value(row)));
    assert.equal(cell.getAttribute("aria-label"), String(column.value(row)));
    assert.equal(cell.hasAttribute("tabindex"), false);
  }
  assert.equal(tables.tableSortType(columns[0]), "number");
  assert.equal(tables.tableSortType(columns[1]), "number");
  assert.equal(tables.tableSortType(columns[4]), "text");
  assert.equal(tables.compareTableValues(2, 11, "number", "asc"), -9);
  assert.deepEqual(tables.normalizeTableListValue(" alpha， beta,alpha, ,gamma "), ["alpha", "beta", "gamma"]);
  assert.deepEqual(
    tables.normalizeTableScalarListValue([" Safety, Eval ", "Regression", "Safety, Eval"]),
    ["Safety, Eval", "Regression"],
  );
});

test("selection columns own visible select-all, placeholders, indeterminate state, and event isolation", () => {
  const root = document.querySelector("#table-root");
  const rows = [
    { id: "a", name: "Alpha", selectable: true },
    { id: "empty", name: "Empty Dataset", selectable: false },
    { id: "b", name: "Beta", selectable: true },
  ];
  const selection = new Set(["a", "off-page"]);
  const columns = [
    tables.selectionColumn({
      key: "__test_select",
      selectionKey: row => row.id,
      selectionSet: () => selection,
      selectable: row => row.selectable,
    }),
    { key: "name", label: "Name", valueType: "text", value: row => row.name },
  ];
  let changes = 0;
  let rowClicks = 0;
  const bind = visibleRows => {
    root.innerHTML = tables.renderDataTable({
      tableId: "selection-test",
      columns,
      rows: visibleRows,
      rowKey: row => row.id,
    });
    root.querySelectorAll("tr[data-table-row-key]").forEach(row => {
      row.addEventListener("click", () => { rowClicks += 1; });
    });
    tables.bindDataTableControls(root, {
      tableId: "selection-test",
      columns,
      rows: visibleRows,
      rowKey: row => row.id,
      onSelectionChange: () => { changes += 1; },
    });
  };

  bind(rows);
  const header = root.querySelector("[data-table-select-visible]");
  assert.equal(header.indeterminate, true);
  assert.equal(root.querySelectorAll("[data-table-row-select]").length, 2);
  assert.equal(root.querySelectorAll(".select-box-placeholder").length, 1);

  root.querySelector('[data-table-row-select="b"]').closest("label").click();
  assert.deepEqual(Array.from(selection), ["a", "off-page", "b"]);
  assert.equal(rowClicks, 0);
  assert.equal(changes, 1);

  bind(rows.slice(1));
  const filteredHeader = root.querySelector("[data-table-select-visible]");
  assert.equal(filteredHeader.checked, true);
  filteredHeader.click();
  assert.deepEqual(Array.from(selection), ["a", "off-page"]);
  assert.equal(rowClicks, 0);
  assert.equal(changes, 2);
});

test("editable cells allow single-click row activation and keep editor clicks isolated", () => {
  for (const valueType of ["text", "enum", "list", "scalar-list", "markdown", "yaml"]) {
    const root = document.querySelector("#table-root");
    const row = { id: "editable", value: "draft" };
    const columns = [{
      key: "value", label: valueType, valueType, value: item => item.value,
      edit: { value: item => item.value, options: ["draft"], commit: async () => {} },
    }];
    root.innerHTML = tables.renderDataTable({ tableId: "activation", columns, rows: [row], rowKey: item => item.id });
    tables.bindDataTableControls(root, { tableId: "activation", columns, rows: [row], rowKey: item => item.id });
    let activations = 0;
    root.querySelector("tbody tr").addEventListener("click", () => { activations += 1; });
    const cell = root.querySelector("[data-table-column-key=value]");
    cell.querySelector(".table-cell-content").click();
    assert.equal(activations, 1, `${valueType}: a single click activates the row`);
    assert.equal(cell.querySelector("[data-table-cell-editor]"), null);
    cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    const editor = cell.querySelector("[data-table-cell-editor]");
    assert.ok(editor, `${valueType}: a double click edits the cell`);
    editor.click();
    editor.querySelector(".table-cell-editor-control").click();
    assert.equal(activations, 1, `${valueType}: editing does not activate the row`);
  }
});

test("row activation waits for editable clicks and cancels for double click, Enter, or detached rows", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const root = document.querySelector("#table-root");
  const row = { id: "one", value: "draft" };
  const columns = [{ key: "value", label: "Value", valueType: "text", value: item => item.value, edit: { value: item => item.value, commit: async () => {} } }];
  root.innerHTML = tables.renderDataTable({ tableId: "gestures", columns, rows: [row], rowKey: item => item.id });
  tables.bindDataTableControls(root, { tableId: "gestures", columns, rows: [row], rowKey: item => item.id });
  const node = root.querySelector('tbody tr');
  const cell = node.querySelector('[data-table-column-key]');
  let activations = 0;
  tables.bindTableRowActivation(node, () => { activations++; });
  cell.click();
  assert.equal(activations, 0);
  context.mock.timers.tick(250);
  assert.equal(activations, 1);
  for (const type of ["dblclick", "keydown"]) {
    cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
    if (type === "dblclick") {
      cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 2 }));
      cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    } else {
      cell.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }
    context.mock.timers.tick(500);
    assert.equal(activations, 1);
    const input = cell.querySelector("input");
    assert.ok(input);
    input.click();
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }
  cell.click();
  node.remove();
  context.mock.timers.tick(500);
  assert.equal(activations, 1);
});

test("two clicks on the same cell recognize edit intent even without a native dblclick", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const root = document.querySelector("#table-root");
  const columns = [
    { key: "label", label: "Label", value: row => row.label },
    { key: "edit", label: "Edit", value: row => row.label, edit: { commit() {} } },
    { key: "detail", label: "Details", value: () => "", html: () => "<button>Details</button>" },
  ];
  const rows = [{ id: "row", label: "Example" }];
  const table = { tableId: "double-clicks", columns, rows, rowKey: row => row.id };
  root.innerHTML = tables.renderDataTable(table);
  tables.bindDataTableControls(root, table);
  const row = root.querySelector("tbody tr");
  const [plain, editable] = row.cells;
  const button = row.querySelector("button");
  const opened = [];
  tables.bindTableRowActivation(row, event => opened.push(event.target.closest("td")));
  tables.bindTableDetailAction(button, () => opened.push(button));
  const click = node => node.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  for (const node of [plain, button]) {
    click(node);
    context.mock.timers.tick(100);
    click(node);
    context.mock.timers.tick(300);
    assert.equal(opened.length, 0);
  }
  click(plain);
  click(editable);
  context.mock.timers.tick(250);
  assert.deepEqual(opened, [editable]);
  click(editable.firstElementChild);
  click(editable);
  context.mock.timers.tick(250);
  assert.ok(editable.querySelector("[data-table-cell-editor]"));
  assert.deepEqual(opened, [editable]);
});

test("a second pointer press cancels row activation before release", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const root = document.querySelector("#table-root");
  root.innerHTML = '<table data-table-id="held-press"><tbody><tr><td class="table-cell-editable">Editable</td></tr></tbody></table>';
  const row = root.querySelector("tr");
  const cell = row.querySelector("td");
  let activated = 0;
  tables.bindTableRowActivation(row, () => { activated++; });
  cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
  context.mock.timers.tick(150);
  cell.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
  context.mock.timers.tick(150);
  assert.equal(activated, 0);
  cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 2 }));
  cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  context.mock.timers.tick(250);
  assert.equal(activated, 0);
  cell.click();
  context.mock.timers.tick(250);
  assert.equal(activated, 1);
});

test("tables inside disclosures activate rows and edit cells while isolating controls inside the row", () => {
  const root = document.createElement("details"); root.open = true; document.body.append(root);
  const columns = [{ key: "name", label: "Name", value: row => row.name, edit: { commit() {} } },
    { key: "action", label: "Action", value: () => "Action", html: () => '<button>Action</button>' }];
  const rows = [{ key: "row", name: "Before" }];
  root.innerHTML = tables.renderDataTable({ tableId: "nested-disclosure", rows, columns, rowKey: row => row.key });
  tables.bindDataTableControls(root, { tableId: "nested-disclosure", rows, columns, rowKey: row => row.key });
  let activated = 0;
  const row = root.querySelector("tbody tr");
  tables.bindTableRowActivation(row, () => activated++);
  row.click(); assert.equal(activated, 1);
  row.querySelector("button").click(); assert.equal(activated, 1);
  const cell = row.querySelector('[data-table-column-key="name"]');
  cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  assert.ok(cell.querySelector("[data-table-cell-editor]"));
  cell.querySelector("input").click(); assert.equal(activated, 1);
  root.remove();
});

test("row keyboard activation is immediate and leaves editors and controls independent", () => {
  const root = document.querySelector("#table-root");
  root.innerHTML = `<table data-table-id="keyboard-activation"><tbody><tr tabindex="0">
    <td class="table-cell-editable" tabindex="0">Editable</td><td><button>Action</button><details><summary>Expand</summary></details></td>
  </tr></tbody></table>`;
  const row = root.querySelector("tr");
  let count = 0;
  tables.bindTableRowActivation(row, () => { count++; });
  for (const key of ["Enter", " "]) row.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }));
  assert.equal(count, 2);
  for (const control of row.querySelectorAll("td[tabindex], button, summary")) {
    control.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  }
  assert.equal(count, 2);
});

test("the latest row or control gesture cancels pending activation in the same table", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const root = document.querySelector("#table-root");
  root.innerHTML = `<table data-table-id="activation-cancellation"><tbody>
    <tr><td class="table-cell-editable">First</td><td><button>Action</button></td></tr>
    <tr><td class="table-cell-editable">Second</td><td><input type="checkbox"></td></tr>
  </tbody></table>`;
  const rows = [...root.querySelectorAll("tr")];
  const activated = [];
  rows.forEach((row, index) => tables.bindTableRowActivation(row, () => activated.push(index)));
  root.querySelector("input").addEventListener("click", event => event.stopPropagation());
  rows[0].querySelector("td").click();
  rows[1].querySelector("td").click();
  context.mock.timers.tick(250);
  assert.deepEqual(activated, [1]);
  for (const selector of ["button", "input"]) {
    rows[0].querySelector("td").click();
    root.querySelector(selector).click();
    context.mock.timers.tick(250);
    assert.deepEqual(activated, [1]);
  }
});

function mountEditor(valueType, { value = "draft", options, suggestions, allowCustom, commit }) {
  const root = document.querySelector("#table-root");
  const row = { id: `row-${valueType}`, value };
  const columns = [{
    key: "value",
    label: valueType,
    valueType,
    value: item => Array.isArray(item.value) ? item.value.join(", ") : item.value,
    edit: { value: item => item.value, options, suggestions, allowCustom, commit },
  }];
  const render = () => {
    root.innerHTML = tables.renderDataTable({ tableId: `edit-${valueType}`, columns, rows: [row], rowKey: item => item.id });
    tables.bindDataTableControls(root, { tableId: `edit-${valueType}`, columns, rows: [row], rowKey: item => item.id, onChange: render });
  };
  render();
  const cell = root.querySelector("[data-table-column-key=value]");
  cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
  return { root, row, columns, cell, input: cell.querySelector(".table-cell-editor-control") };
}

test("text, enum, markdown, and yaml editors share keyboard, blur, and cancel semantics", async () => {
  const commits = [];
  let mounted = mountEditor("text", { commit: async (_row, value) => commits.push(["text", value]) });
  mounted.input.value = "  renamed  ";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits.pop(), ["text", "renamed"]);
  assert.equal(document.activeElement.dataset.tableColumnKey, "value");

  mounted = mountEditor("text", { commit: async (_row, value) => commits.push(["blur", value]) });
  mounted.input.value = "blurred";
  document.querySelector("#outside").focus();
  await tick();
  await tick();
  assert.deepEqual(commits.pop(), ["blur", "blurred"]);
  assert.equal(document.activeElement, document.querySelector("#outside"));

  mounted = mountEditor("enum", {
    value: "agent",
    options: [{ value: "agent", label: "Agent" }, { value: "model", label: "Model" }],
    commit: async (_row, value) => commits.push(["enum", value]),
  });
  mounted.input.value = "model";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits.pop(), ["enum", "model"]);

  mounted = mountEditor("markdown", { value: "notes", commit: async (_row, value) => commits.push(["markdown", value]) });
  mounted.input.value = "updated notes";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(commits.length, 0);
  document.querySelector("#outside").focus();
  await tick();
  assert.equal(commits.length, 0);
  mounted.input.focus();
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  await tick();
  assert.deepEqual(commits.pop(), ["markdown", "updated notes"]);

  mounted = mountEditor("yaml", { value: "state: active\n", commit: async (_row, value) => commits.push(["yaml", value]) });
  mounted.input.value = "state: archived\n";
  mounted.cell.querySelector(".table-cell-editor-actions .primary").click();
  await tick();
  assert.deepEqual(commits.pop(), ["yaml", "state: archived\n"]);

  mounted = mountEditor("text", { commit: async (_row, value) => commits.push(["cancelled", value]) });
  mounted.input.value = "discard me";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await tick();
  assert.equal(commits.length, 0);
  assert.equal(document.activeElement, mounted.cell);
});

test("list suggestions normalize values and editor events do not select the row", async () => {
  let rowClicks = 0;
  let committed = null;
  const mounted = mountEditor("list", {
    value: ["alpha"],
    suggestions: ["alpha", "beta"],
    commit: async (_row, value) => { committed = value; },
  });
  mounted.cell.closest("tr").addEventListener("click", () => { rowClicks += 1; });
  mounted.cell.querySelector('[data-table-suggestion="beta"]').click();
  mounted.input.value += "， alpha, gamma";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(committed, ["alpha", "beta", "gamma"]);
  assert.equal(rowClicks, 0);
});

test("strict list suggestions complete known values and reject unknown values", async () => {
  const commits = [];
  let mounted = mountEditor("list", {
    value: ["alpha"],
    suggestions: ["alpha", "beta", "gamma"],
    allowCustom: false,
    commit: async (_row, value) => commits.push(value),
  });
  mounted.input.value = "alpha, be";
  mounted.input.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(mounted.cell.querySelector('[data-table-suggestion="alpha"]').hidden, false);
  assert.equal(mounted.cell.querySelector('[data-table-suggestion="beta"]').hidden, false);
  assert.equal(mounted.cell.querySelector('[data-table-suggestion="gamma"]').hidden, true);

  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits, []);
  assert.match(mounted.cell.querySelector(".table-cell-editor-status").textContent, /available/i);
  assert.equal(document.activeElement, mounted.input);

  mounted.cell.querySelector('[data-table-suggestion="beta"]').click();
  assert.equal(mounted.input.value, "alpha, beta");
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits, [["alpha", "beta"]]);

  mounted = mountEditor("list", {
    value: ["alpha"],
    suggestions: ["alpha", "beta"],
    allowCustom: false,
    commit: async (_row, value) => commits.push(value),
  });
  mounted.input.value = "";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits, [["alpha", "beta"], []]);
});

test("scalar suggestions replace the value while custom text and blank clears remain valid", async () => {
  const commits = [];
  let mounted = mountEditor("text", {
    value: "Alpha",
    suggestions: ["Alpha", "Beta"],
    commit: async (_row, value) => commits.push(value),
  });
  mounted.cell.querySelector('[data-table-suggestion="Beta"]').click();
  assert.equal(mounted.input.value, "Beta");
  assert.equal(mounted.cell.querySelector('[data-table-suggestion="Alpha"]').getAttribute("aria-pressed"), "false");
  assert.equal(mounted.cell.querySelector('[data-table-suggestion="Beta"]').getAttribute("aria-pressed"), "true");
  mounted.input.value = "Custom category";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits, ["Custom category"]);

  mounted = mountEditor("text", {
    value: "Alpha",
    suggestions: ["Alpha", "Beta"],
    commit: async (_row, value) => commits.push(value),
  });
  mounted.input.value = "   ";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await tick();
  assert.deepEqual(commits, ["Custom category", ""]);
});

test("pending and failed saves preserve the editor value, error, and focus", async () => {
  let rejectCommit;
  const pending = new Promise((_resolve, reject) => { rejectCommit = reject; });
  const mounted = mountEditor("text", { value: "original", commit: () => pending });
  mounted.input.value = "unsaved input";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.equal(mounted.cell.querySelector("[data-table-cell-editor]").getAttribute("aria-busy"), "true");
  assert.equal(mounted.input.disabled, true);
  rejectCommit(new Error("write failed"));
  await tick();
  assert.equal(mounted.input.value, "unsaved input");
  assert.equal(mounted.input.disabled, false);
  assert.match(mounted.cell.querySelector(".table-cell-editor-status").textContent, /write failed/);
  assert.equal(document.activeElement, mounted.input);
});

test("saved views close and reopen without losing independent scroll state", async () => {
  const toolbar = document.createElement("section"); toolbar.id = "leaderboard"; document.body.append(toolbar);
  runtime.state.workspaceViews = [{ name: "One", filters: {}, group_by: ["agent"], notes: "" }];
  runtime.state.workspaceViewSummaries = [{ name: "One", matched_count: 0, groups: [] }];
  runtime.state.workspaceViewsLoaded = true;
  runtime.state.workspaceViewsClosed = false;
  leaderboard.renderLeaderboard();
  views.renderWorkspaceViewRail();

  const resize = document.querySelector("#workspace-views [data-sidebar-resize]");
  assert.ok(resize);
  assert.equal(resize.getAttribute("role"), "separator");
  assert.equal(resize.getAttribute("aria-label"), "Resize Saved Views sidebar");
  assert.match(document.documentElement.style.getPropertyValue("--workspace-views-width"), /^\d+px$/);

  const analysis = document.querySelector("[data-workspace-main-scroll]");
  const index = document.querySelector("#workspace-views .workspace-view-index-shell .table-wrap");
  const cards = document.querySelector("#workspace-views [data-workspace-view-list]");
  analysis.scrollTop = 31;
  index.scrollTop = 17;
  index.scrollLeft = 9;
  cards.scrollTop = 23;
  document.querySelector("#workspace-views [data-sidebar-close]").click();

  assert.equal(runtime.state.workspaceViewsClosed, true);
  assert.equal(document.querySelector("#workspace-views").hidden, true);
  assert.equal(document.body.classList.contains("workspace-views-open"), false);
  assert.deepEqual(runtime.state.workspaceViewScroll, { analysisTop: 31, indexTop: 17, indexLeft: 9, cardsTop: 23 });
  assert.ok(document.querySelector("[data-workspace-views-toggle]"));

  document.querySelector("[data-workspace-views-toggle]").click();
  assert.equal(runtime.state.workspaceViewsClosed, false);
  assert.equal(document.querySelector("#workspace-views").hidden, false);
  assert.equal(document.body.classList.contains("workspace-views-open"), true);
  assert.equal(document.querySelector("#workspace-views .workspace-view-index-shell .table-wrap").scrollTop, 17);
  assert.equal(document.querySelector("#workspace-views [data-workspace-view-list]").scrollTop, 23);
  await new Promise(resolve => window.requestAnimationFrame(resolve));
  assert.equal(document.activeElement, document.querySelector("#workspace-views [data-sidebar-close]"));
  toolbar.remove();
});

test("Saved View cells navigate on single click and edit on double click", context => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const previous = runtime.state.workspaceViews;
  runtime.state.workspaceViews = [{ name: "Navigation", filters: {}, group_by: ["agent"], notes: "" }];
  views.renderWorkspaceViewRail();
  try {
    const cell = document.querySelector('#workspace-views [data-table-column-key="name"]');
    const card = document.querySelector('#workspace-views [data-workspace-view]');
    cell.click();
    context.mock.timers.tick(250);
    assert.equal(card.classList.contains("navigated"), true);
    card.classList.remove("navigated");
    cell.focus();
    cell.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    assert.equal(card.classList.contains("navigated"), true);
    card.classList.remove("navigated");
    cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 1 }));
    cell.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 2 }));
    cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    context.mock.timers.tick(500);
    assert.equal(card.classList.contains("navigated"), false);
    const input = cell.querySelector("input");
    assert.ok(input);
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  } finally {
    runtime.state.workspaceViews = previous;
    views.renderWorkspaceViewRail();
  }
});

test("Leaderboard and saved-view adapters keep persistence behind the shared edit seam", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  const response = payload => ({
    ok: true,
    status: 200,
    statusText: "OK",
    async text() { return JSON.stringify(payload); },
  });
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, method: options.method || "GET", body });
    if (path === "/api/sources/source-1" && options.method === "PATCH") return response({ source_key: "source-1" });
    if (path === "/api/sources") return response({ generation: 2, sources: [{ source_key: "source-1" }] });
    if (path.includes("/api/catalog?")) return response({ items: [], page: 1, page_size: 100, total: 0, generation: 0, checking: false, facets: { categories: [{ value: "Evaluation", count: 1 }] } });
    if (path === "/api/views/Daily") {
      const updated = { name: "Daily", filters: { tags: ["daily", "nightly"], results: ["passed"] }, group_by: ["agent"], notes: "Note" };
      return response(updated);
    }
    if (path === "/api/views") return response(runtime.state.workspaceViews);
    if (path === "/api/view-summaries") return response({ views: [], generation: 0 });
    throw new Error(`unexpected request: ${path}`);
  };
  window.fetch = globalThis.fetch;

  const leaderboardColumns = leaderboard.leaderboardColumns();
  const leaderboardTags = leaderboardColumns.find(column => column.key === "source_tags");
  const leaderboardCategory = leaderboardColumns.find(column => column.key === "source_category");
  assert.deepEqual(leaderboardColumns.slice(0, 3).map(column => column.key), ["dataset_id", "source_category", "source_tags"]);
  assert.equal(leaderboardCategory.valueType, "text");
  assert.equal(leaderboardTags.valueType, "list");
  assert.equal(typeof leaderboardCategory.edit.commit, "function");
  assert.equal(typeof leaderboardTags.edit.commit, "function");
  await leaderboardTags.edit.commit({ source_key: "source-1", trial_key: "trial-1" }, ["green", "blue"]);
  assert.deepEqual(calls[0], {
    path: "/api/sources/source-1",
    method: "PATCH",
    body: { tags: ["green", "blue"] },
  });
  runtime.state.sourceCategoryOptions = ["Evaluation", "Regression"];
  assert.deepEqual(leaderboardCategory.edit.suggestions(), ["Evaluation", "Regression"]);
  await leaderboardCategory.edit.commit({ source_key: "source-1", trial_key: "trial-1" }, "  Evaluation  ");
  assert.deepEqual(calls.find(call => call.path === "/api/sources/source-1" && call.body?.category), {
    path: "/api/sources/source-1",
    method: "PATCH",
    body: { category: "Evaluation" },
  });

  runtime.state.workspaceViews = [{ name: "Daily", filters: { results: ["passed"] }, group_by: ["agent"], notes: "Note" }];
  runtime.state.workspaceViewsLoaded = true;
  runtime.state.workspaceViewsRefreshVersion = 0;
  runtime.state.workspaceViewsRefreshPromise = null;
  runtime.state.workspaceViewsRefreshQueued = false;
  await views.refreshWorkspaceViews();
  const view = views.workspaceViewForName("Daily");
  await views.commitWorkspaceViewCellEdit(view, "tags", ["daily", "nightly"]);
  const update = calls.find(call => call.path === "/api/views/Daily");
  assert.equal(update.body.field, "configuration");
  assert.match(update.body.value, /tags:\n    - "daily"\n    - "nightly"/);
  assert.match(update.body.value, /results:\n    - "passed"/);

  const successfulFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    if (url === "/api/view-summaries") throw new Error("Summary unavailable");
    return successfulFetch(url, options);
  };
  const saved = await views.commitWorkspaceViewCellEdit(view, "tags", ["daily", "nightly"]);
  assert.equal(saved.rowKey, view.id);
  assert.match(document.querySelector("#workspace-views").textContent, /Saved, but workspace refresh failed/);
  assert.equal(document.querySelectorAll("#workspace-views .action-feedback.danger").length, 1);
  const writesBeforeRetry = calls.filter(call => call.method === "PATCH").length;
  globalThis.fetch = successfulFetch;
  const refresh = [...document.querySelectorAll("#workspace-views .action-feedback button")].find(button => button.textContent === "Refresh");
  assert.ok(refresh);
  refresh.click();
  await tick();
  await tick();
  assert.equal(calls.filter(call => call.method === "PATCH").length, writesBeforeRetry);
  assert.doesNotMatch(document.querySelector("#workspace-views").textContent, /Summary unavailable/);

  const columns = views.workspaceViewColumns();
  assert.deepEqual(columns.filter(column => column.edit).map(column => [column.key, column.valueType]), [
    ["name", "text"],
    ["categories", "scalar-list"],
    ["tags", "list"],
    ["models", "list"],
    ["tasks", "list"],
    ["jobs", "list"],
    ["providers", "list"],
    ["group_by", "list"],
    ["other_conditions", "yaml"],
    ["notes", "markdown"],
  ]);
  await tick();
  globalThis.fetch = originalFetch;
  window.fetch = originalFetch;
});

test("Saved View Category editing preserves a scalar value containing a comma", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  const view = {
    name: "Comma category",
    filters: { categories: ["Safety, Eval"] },
    group_by: ["category"],
    notes: "",
  };
  const response = payload => ({
    ok: true,
    status: 200,
    statusText: "OK",
    async text() { return JSON.stringify(payload); },
  });
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ path, body });
    if (path === "/api/views/Comma%20category") return response(view);
    if (path === "/api/views") return response([view]);
    if (path === "/api/view-summaries") return response({ views: [], generation: 1 });
    throw new Error(`unexpected request: ${path}`);
  };
  window.fetch = globalThis.fetch;

  try {
    runtime.state.workspaceViews = [view];
    runtime.state.workspaceViewsLoaded = true;
    runtime.state.workspaceViewsRefreshPromise = null;
    runtime.state.workspaceViewsRefreshQueued = false;
    await views.refreshWorkspaceViews();
    const renderedView = views.workspaceViewForName(view.name);
    const column = views.workspaceViewColumns().find(item => item.key === "categories");
    const root = document.querySelector("#table-root");
    root.innerHTML = tables.renderDataTable({
      tableId: "saved-view-category-comma",
      columns: [column],
      rows: [renderedView],
      rowKey: item => item.id,
    });
    tables.bindDataTableEditors(root, {
      tableId: "saved-view-category-comma",
      columns: [column],
      rows: [renderedView],
      rowKey: item => item.id,
    });
    const cell = root.querySelector('[data-table-column-key="categories"]');
    cell.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    const input = cell.querySelector(".table-cell-editor-control");
    assert.equal(input.value, "");
    assert.equal(
      cell.querySelector('[data-table-suggestion="Safety, Eval"]').getAttribute("aria-pressed"),
      "true",
    );
    input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    for (let index = 0; index < 5; index += 1) await tick();

    const update = calls.find(call => call.path === "/api/views/Comma%20category");
    assert.match(update.body.value, /categories:\n    - "Safety, Eval"/);
    assert.doesNotMatch(update.body.value, /categories:\n    - "Safety"\n    - "Eval"/);
  } finally {
    globalThis.fetch = originalFetch;
    window.fetch = originalFetch;
    runtime.state.workspaceViews = [];
    runtime.state.workspaceViewsLoaded = false;
    runtime.state.workspaceViewsRefreshPromise = null;
    runtime.state.workspaceViewsRefreshQueued = false;
  }
});


test("conflicted cell shows the saved revision and refreshes on cancel without losing its draft", async () => {
  let refreshed = 0;
  const mounted = mountEditor("text", { commit: async () => {
    throw Object.assign(new Error("Changed elsewhere"), { savedContent: "current saved value", onEditorCancel: () => { refreshed++; } });
  } });
  mounted.input.value = "my retained draft";
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(mounted.input.value, "my retained draft");
  assert.match(mounted.cell.querySelector("details").textContent, /current saved value/);
  mounted.input.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(refreshed, 1);
});

test("table columns size adaptively without header clipping or fixed per-column minimums", () => {
  const style = document.createElement("style");
  style.textContent = [
    "05-data-table.css",
    "23-harbor-workbench.css",
  ].map(name => readFileSync(new URL(`../../src/psycheval/assets/css/${name}`, import.meta.url), "utf8")).join("\n");
  document.head.append(style);
  const root = document.querySelector("#table-root");
  try {
    const columns = [
      tables.selectionColumn({ key: "__select", selectionKey: row => row.id, selectionSet: new Set() }),
      { key: "rubric_count", label: "Rubrics", valueType: "number", sortable: true, value: row => row.rubric_count },
      { key: "scoring_item_count", label: "Scoring items", valueType: "number", sortable: true, value: row => row.scoring_item_count },
      { key: "scoring_comment_count", label: "Scoring comments", valueType: "number", sortable: true, filterable: true, value: row => row.scoring_comment_count },
      { key: "agent_steps", label: "Agent steps", valueType: "number", numeric: true, sortable: true, value: row => row.agent_steps },
      { key: "finished_at_ms", label: "Last Turn End", valueType: "datetime", numeric: true, sortable: true, value: row => row.finished_at_ms },
      { key: "instruction", label: "Instruction", valueType: "text", value: row => row.instruction },
      { key: "question", label: "Question", valueType: "text", value: row => row.question },
    ];
    root.innerHTML = tables.renderDataTable({
      tableId: "adaptive-widths",
      tableClass: "harbor-overview-table",
      columns,
      rows: [{
        id: "r1",
        rubric_count: 9,
        scoring_item_count: 107,
        scoring_comment_count: 2,
        agent_steps: 14,
        finished_at_ms: 1_725_000_000_000,
        instruction: "Short instruction",
        question: "Short question",
      }],
      rowKey: row => row.id,
    });

    const tableStyle = window.getComputedStyle(root.querySelector("table.data-table"));
    assert.equal(tableStyle.tableLayout, "auto");
    assert.equal(tableStyle.minWidth, "max-content");

    // Selection column remains fixed-width.
    const selectTh = window.getComputedStyle(root.querySelector('thead th[data-value-type="selection"]'));
    assert.equal(selectTh.width, "46px");

    // Column headers never inherit body max-width caps or hardcoded per-column min-widths,
    // and sort/filter headers stay compactly grouped instead of stretched with space-between.
    for (const key of ["rubric_count", "scoring_item_count", "scoring_comment_count", "agent_steps", "finished_at_ms", "instruction", "question"]) {
      const th = root.querySelector(`thead th[data-table-column="${key}"]`);
      const thStyle = window.getComputedStyle(th);
      const headCellStyle = window.getComputedStyle(th.querySelector(".table-head-cell"));
      assert.equal(thStyle.maxWidth, "none", `${key}: header th must not cap max-width`);
      assert.ok(["", "auto", "0px"].includes(thStyle.minWidth), `${key}: header th must not hardcode min-width, got ${thStyle.minWidth}`);
      assert.equal(headCellStyle.maxWidth, "none", `${key}: header cell must not cap width`);
      assert.equal(headCellStyle.display, "flex");
      assert.equal(
        headCellStyle.justifyContent,
        th.classList.contains("num") ? "flex-end" : "flex-start",
        `${key}: header alignment follows cell alignment without stretching gaps`,
      );
      const sortButton = th.querySelector(".sort-button");
      if (sortButton) {
        const sortStyle = window.getComputedStyle(sortButton);
        assert.equal(sortStyle.width, "auto", `${key}: sort button sizes to label + icon`);
        assert.equal(sortStyle.justifyContent, "flex-start");
      }
    }

    // Numeric and datetime body cells stay untruncated; long text columns keep body caps without forced minimums.
    for (const key of ["scoring_comment_count", "agent_steps", "finished_at_ms"]) {
      const td = root.querySelector(`tbody td[data-table-column-key="${key}"]`);
      assert.equal(window.getComputedStyle(td).getPropertyValue("--table-column-max").trim(), "none");
    }
    const instructionTd = root.querySelector('tbody td[data-table-column-key="instruction"]');
    assert.ok(["", "auto", "0px"].includes(window.getComputedStyle(instructionTd).minWidth));
    assert.equal(window.getComputedStyle(instructionTd).getPropertyValue("--table-column-max").trim(), "42ch");
    const questionTd = root.querySelector('tbody td[data-table-column-key="question"]');
    assert.ok(["", "auto", "0px"].includes(window.getComputedStyle(questionTd).minWidth));
    assert.equal(window.getComputedStyle(questionTd).getPropertyValue("--table-column-max").trim(), "44ch");
  } finally {
    style.remove();
  }
});

test("vertical fill uses typed values and the first writable occurrence per owner", async () => {
  const { createFillPlanner, canStartFill } = await import("../../src/psycheval/assets/web/modules/table-fill.js");
  const commitFill = () => {};
  const row = (key, value, edit = {}) => ({ key, value, edit: edit && { commitFill, ...edit } });
  const planTableFill = (rows, start, end, type) => createFillPlanner(rows, start, type)(end);
  const rows = [row("a", 1), row("b", ""), row("c", 5.5), row("c", 5.5),
    row("locked", 7, null), row("d", 6.5), row("d", 6.5), row("e", 0)];
  const down = planTableFill(rows, 2, 7, "number");
  assert.deepEqual(down.changes.map(c => [c.key, c.value]), [["e", 7.5]]);
  assert.equal(down.overwrite, 1);
  assert.equal(down.skipped, 4);
  const up = planTableFill(rows, 2, 0, "number");
  assert.deepEqual(up.changes.map(c => c.value), [4.5, 3.5]);
  assert.equal(up.overwrite, 1);
  assert.equal(planTableFill(rows, 2, 2, "number").changes.length, 0);
  const unique = { unique: true, occupied: () => ["task-009", "task-011"] };
  const names = [row("a", "task-009", unique), row("b", "other", unique), row("c", "next", unique)];
  const plan = createFillPlanner(names, 0, "identity");
  assert.equal(plan(1).last, "task-010");
  assert.throws(() => plan(2), /task-011/);
  assert.equal(plan(1).changes.length, 1);
  let validations = 0;
  const large = Array.from({ length: 130 }, (_, i) => row(i, i ? "" : 1, { validateFill() { validations++; } }));
  const extend = createFillPlanner(large, 0, "number");
  for (let i = 1; i <= 128; i++) assert.equal(extend(i).last, i + 1);
  assert.throws(() => extend(129), /128/);
  assert.equal(extend(10).last, 11);
  assert.equal(validations, 128);
  assert.ok(!canStartFill({ value: "readonly" }, "text"));
  names[2].value = "/data/run01";
  assert.equal(planTableFill(names, 2, 1, "path").last, "/data/run00");
  assert.throws(() => planTableFill(names, 2, 0, "path"), /range/);
  names[0].value = "task";
  assert.throws(() => planTableFill(names, 0, 2, "identity"), /task/);
  for (const value of [null, "", [], "  "]) assert.ok(!canStartFill({ value, commitFill }, "text"));
  for (const value of [0, false, "001", " x\n y\n", ["a,b", "c"]]) {
    assert.ok(canStartFill({ value, commitFill }, "text"));
    const copy = planTableFill([row("a", value), row("b", "")], 0, 1, "text");
    assert.deepEqual(copy.last, value);
    if (Array.isArray(value)) assert.notEqual(copy.last, value);
  }
});
