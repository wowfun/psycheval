import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

const dom = installBrowserDom('<script id="peval-i18n" type="application/json">{}</script>');
const { interpretVerificationFile, renderVerificationDocument, renderVerificationSummary } = await import("../../src/psycheval/assets/web/modules/verification-formats.js");
const { createVerificationBrowser } = await import("../../src/psycheval/assets/web/modules/verification-browser.js");
test.after(() => dom.cleanup());
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function chooseReference(root, index = 0) {
  const menu = root.querySelector(".verification-verdict .toolbar-menu");
  menu.querySelector("summary").click();
  menu.querySelectorAll("button")[index].click();
  assert.equal(menu.open, false);
}

test("reward formats preserve zero, multiple dimensions, and recorded nested weights", () => {
  assert.deepEqual(interpretVerificationFile("reward.txt", "0").metrics, [["reward", 0]]);
  assert.deepEqual(interpretVerificationFile("reward.json", "0").metrics, [["reward", 0]]);
  assert.deepEqual(interpretVerificationFile("reward.json", '{"a":-2,"b":3}').metrics, [["a", -2], ["b", 3]]);
  const detail = { overall: { kind: "group", score: 0.5, aggregation: "weighted_sum", components: [{ name: "rule", weight: 0.8, detail: {
    kind: "programmatic", score: 0.5, criteria: [{ name: "answer", value: 0.5, weight: 1, reasoning: "partial evidence" }],
  } }] } };
  const model = interpretVerificationFile("reward-details.json", JSON.stringify(detail));
  assert.equal(model.rows.length, 3);
  assert.match(model.rows[1].name, /weight 0.8/);
  assert.match(model.rows[2].reason, /partial evidence/);
  assert.equal(interpretVerificationFile("reward-details.json", '{"x":{"kind":"llm","score":1,"criteria":[null]}}'), null);
});

test("score and judge previews show explicit reasons and formula without inventing missing values", () => {
  const payload = { reward: 0.676, tests_passed: 359, tests_total: 579, verdicts: [{ item_id: "rubric", status: "fail", score: 0, reason: "<script>bad()</script>", evidence_ids: ["workbook"] }],
    metadata: { score_merge: { method: "weighted_sum", rule_weight: 0.8, rule_score: 0.62, llm_weight: 0.2, llm_score: 0.9, overall: 0.676 } } };
  const model = interpretVerificationFile("verifier/score.json", JSON.stringify(payload));
  assert.deepEqual(model.metrics, [["Recorded formula", "0.8 × 0.62 + 0.2 × 0.9 = 0.676"]]);
  assert.equal(model.rows[0].score, 0);
  const calls = [];
  const view = renderVerificationDocument(model, { onEvidence: id => calls.push(id) });
  assert.equal(view.querySelector("script"), null);
  assert.match(view.textContent, /<script>bad/);
  chooseReference(view);
  assert.deepEqual(calls, ["workbook"]);
  delete payload.metadata.score_merge.rule_score;
  assert.ok(!interpretVerificationFile("score.json", JSON.stringify(payload)).metrics.some(pair => pair[0] === "Recorded formula"));
  const judge = interpretVerificationFile("llm_judge.json", '{"llm_judge":0,"judge_status":"completed","rubrics":[{"id":"quality","verdict":"fail","score":0}]}');
  assert.deepEqual(judge.metrics, [["llm_judge", 0], ["judge_status", "completed"]]);
  assert.equal(judge.rows[0].reason, "");
  for (const content of ["{bad", '{"unknown":123}', '"hello"']) assert.equal(interpretVerificationFile("score.json", content), null);
  assert.equal(interpretVerificationFile("score.json", JSON.stringify(payload), true), null);
});

test("score verdicts keep reasons visible beneath their rule descriptions and rubric questions", () => {
  const verdicts = [
    { item_id: "balance", status: "pass", metadata: { description: "Compare <totals>." } },
    { item_id: "llm:balance", status: "pass", metadata: { rubric: { question: "Does it explain the balance?" } } },
    { item_id: "older", status: "pass", reason: "Evidence only." },
  ];
  const view = renderVerificationDocument(interpretVerificationFile("score.json", JSON.stringify({ verdicts })));
  assert.equal(view.querySelector("details"), null);
  assert.match(view.querySelectorAll(".verification-verdict pre")[2].textContent, /Evidence only/);
  const headings = [...view.querySelectorAll(".verification-verdict-heading")];
  assert.deepEqual(headings.map(s => s.querySelector("small")?.textContent), ["Compare <totals>.", "Does it explain the balance?", undefined]);
  assert.equal(headings[0].querySelector("totals"), null);
  const search = view.querySelector("input[type=search]");
  search.value = "explain";
  search.dispatchEvent(new window.Event("input"));
  assert.equal(view.querySelectorAll(".verification-verdict-heading").length, 1);
  assert.match(view.querySelector(".verification-verdict-heading").textContent, /llm:balance/);
});

test("imported verdicts with ambiguous IDs remain readable without offering edits or fetching Harbor files", async () => {
  const calls = [];
  const results = [
    { id: "same", name: "A", status: "ok", score: 0 },
    { id: "same", name: "B", status: "复核", score: -2 },
    { id: null, name: "C", status: "unknown", score: null, reason: "<script>text</script>" },
  ];
  const browser = createVerificationBrowser({ request: async url => {
    calls.push(url);
    if (url.includes("verification-files")) return { tree: [] };
    return { trial_columns: [], scoring_results: results.map(({ id }) => ({ id, key: null })) };
  } });
  browser.setSource("external");
  await browser.load({ imported_evaluation: { results } });
  assert.deepEqual(calls, ["/api/result-annotations/external"]);
  const rows = [...browser.element.querySelectorAll(".verification-verdict")];
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.match(row.textContent, /No unique item ID/);
    assert.equal(row.querySelector("button, textarea, script"), null);
  }
  assert.match(rows[0].textContent, /ok · 0/);
  assert.match(rows[1].textContent, /复核 · -2/);
  assert.match(rows[2].textContent, /<script>text/);
  browser.setSource("harbor");
  await browser.load({ adapter: "harbor" });
  assert.equal(calls.at(-1), "/api/verification-files/harbor");
  assert.equal(browser.element.classList.contains("imported-results"), false);
  assert.equal(browser.element.querySelector(".verification-verdict"), null);
  browser.clear();
});

test("score previews join by retained key, skip current revisions and accept remote reviews", async () => {
  const { catalogReviewsChanged } = await import("../../src/psycheval/assets/web/modules/result-annotations.js");
  let generation = 7;
  let revision = "a";
  let reads = 0;
  const request = async url => {
    if (url.endsWith("/score")) return {
      content: JSON.stringify({ verdicts: [
        { item_id: "[redacted]", status: "pass" }, { item_id: "other", status: "fail" },
      ] }),
      result_keys: { 0: "rule:~opaque", 1: "rule:other" },
    };
    if (url === "/api/result-annotations/s") {
      reads++;
      return { generation, trial_columns_revision: revision, trial_columns: [], scoring_results: [
        { index: 0, key: "rule:other", comments: [], values: {} },
        { index: 1, key: "rule:~opaque", comments: [{id: "one", body: `review ${generation}` }], values: {} },
      ] };
    }
    return { tree: [entry("verifier/score.json", "score")] };
  };
  const browser = createVerificationBrowser({ request });
  const sidebar = createVerificationBrowser({ request });
  browser.setSource("s");
  sidebar.setSource("s");
  await Promise.all([browser.load({}), sidebar.load({})]);
  const reviewed = browser.element.querySelector('.verification-verdict[data-status="pass"]');
  assert.match(reviewed.textContent, /review 7/);
  assert.doesNotMatch(browser.element.querySelector('.verification-verdict[data-status="fail"]').textContent, /review 7/);
  const refresh = () => catalogReviewsChanged({ generation, trial_columns_revision: revision });
  refresh();
  assert.equal(reads, 1);
  generation++;
  refresh();
  await tick();
  assert.match(reviewed.textContent, /review 8/);
  assert.match(sidebar.element.textContent, /review 8/);
  sidebar.clear();
  revision = "b";
  refresh();
  await tick();
  assert.equal(reads, 3);
  browser.clear();
  generation++;
  refresh();
  assert.equal(reads, 3);
});

test("an unreadable Trial overlay warns the reader and recovers on refresh", async () => {
  const { catalogReviewsChanged } = await import("../../src/psycheval/assets/web/modules/result-annotations.js");
  const review = { scoring_results: [], trial_columns: [], annotation_error: true };
  const browser = createVerificationBrowser({ request: async url => {
    if (url.includes("result-annotations")) return { ...review };
    if (url.endsWith("/score")) return {
      content: JSON.stringify({ verdicts: [{ item_id: "check", status: "pass" }] }),
      result_keys: { 0: "rule:check" },
    };
    return { tree: [entry("verifier/score.json", "score")] };
  } });
  browser.setSource("corrupt");
  await browser.load({});
  const notice = browser.element.querySelector("[data-verification-notice]");
  assert.match(notice.textContent, /Review data could not be read/);
  review.annotation_error = false;
  catalogReviewsChanged();
  await tick();
  assert.equal(notice.hidden, true);
  review.annotation_error = true;
  catalogReviewsChanged();
  await tick();
  assert.match(notice.textContent, /Review data could not be read/);
  browser.setSource("");
});

test("older scores resolve missing text by the linked Task, step, kind and ID", async () => {
  const score = { verdicts: [
    { item_id: "quality", status: "pass", judge_name: "rule" },
    { item_id: "llm:quality", status: "pass" },
  ] };
  const browser = createVerificationBrowser({ request: async url => {
    if (url.endsWith("/tasks/task")) return { task: { scoring_items: [
      { id: "quality", type: "rule", step: "other", question: "Wrong step" },
      { id: "quality", type: "rule", step: "final", question: "Check the total" },
      { id: "quality", type: "rubric", step: "final", question: "Is it clear?" },
    ] } };
    if (url.endsWith("/score")) return { content: JSON.stringify(score) };
    return { tree: [{ kind: "file", path: "verifier/score.json", id: "score", previewable: true }] };
  } });
  browser.setSource("one");
  await browser.load({ task_metadata: { task_ref: { dataset_id: "dataset", task: "task" } }, harbor_step: { name: "final" } });
  assert.deepEqual([...browser.element.querySelectorAll(".verification-verdict-description")].map(n => n.textContent), ["Current Task definition · Check the total", "Current Task definition · Is it clear?"]);
});

test("recorded formula normalizes raw weights and omits unapplied merges", () => {
  const merge = { method: "weighted_sum", applied: true, rule_weight: 2, rule_score: 0.75, llm_weight: 1, llm_score: 0.5, overall: 2 / 3 };
  const preview = () => interpretVerificationFile("score.json", JSON.stringify({ reward: 2 / 3, metadata: { score_merge: merge } }));
  assert.match(preview().metrics[0][1], /^\(2 × 0.75 \+ 1 × 0.5\) \/ 3 = /);
  merge.applied = false;
  assert.equal(preview(), null);
  merge.applied = true;
  merge.rule_weight = merge.llm_weight = 0;
  assert.equal(preview(), null);
});

test("JUnit preserves failure, error and skip separately and paginates filtered cases", () => {
  const cases = Array.from({ length: 55 }, (_, index) => `<testcase classname="suite" name="case-${index}" time="0.1">${index === 52 ? '<failure message="assertion">trace</failure>' : index === 53 ? '<error message="setup"/>' : index === 54 ? '<skipped message="optional"/>' : ""}</testcase>`).join("");
  const model = interpretVerificationFile("results.xml", `<testsuites><testsuite>${cases}</testsuite></testsuites>`);
  assert.deepEqual(model.metrics.map(pair => pair[1]), [52, 1, 1, 1]);
  const view = renderVerificationDocument(model);
  assert.equal(view.querySelectorAll("details").length, 50);
  assert.equal(view.querySelector("details").dataset.status, "fail");
  view.querySelector('.verification-pager button[aria-label="Next"]').click();
  assert.equal(view.querySelectorAll("details").length, 5);
  view.querySelector("select").value = "skipped";
  view.querySelector("select").dispatchEvent(new window.Event("change"));
  assert.equal(view.querySelectorAll("details").length, 1);
  assert.match(view.querySelector("details").textContent, /case-54/);
  assert.equal(interpretVerificationFile("results.xml", '<!DOCTYPE test [<!ENTITY x "secret">]><testsuite/>'), null);
});

function entry(path, id = path) { return { path, id, kind: "file", size: 10, preview_kind: "text", previewable: true, downloadable: true }; }

test("large multidimensional rewards paginate instead of rendering every metric", () => {
  const data = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`score-${i}`, i]));
  const model = interpretVerificationFile("reward.json", JSON.stringify(data));
  const view = renderVerificationDocument(model);
  assert.equal(model.rows.length, 10000);
  assert.equal(view.querySelectorAll("details").length, 50);
});

test("empty verification trees are retried without a revision change", async () => {
  let ready = false;
  const browser = createVerificationBrowser({ request: async url => url.endsWith("/file") ? { content: "1" } : { tree: ready ? [entry("verifier/reward.txt", "file")] : [] } });
  browser.setSource("trial");
  await browser.load({ adapter: "harbor", status: "running" });
  ready = true;
  await browser.load({ adapter: "harbor", status: "running" });
  assert.match(browser.element.textContent, /reward.txt/);
});

test("file browser loads lazily, remembers preview state, and resolves retained evidence", async () => {
  const calls = [];
  const files = [entry("verifier/score.json", "score"), entry("verifier/artifact_manifest.json", "manifest"), entry("verifier/artifact_text/report.md", "text"), entry("verifier/raw_artifacts/report.xlsx", "xlsx")];
  const browser = createVerificationBrowser({ request: async path => {
    calls.push(path);
    if (path === "/api/verification-files/trial") return { tree: files };
    if (path.endsWith("/score")) return { content: '{"reward":0,"verdicts":[{"item_id":"check","status":"fail","reason":"Details","evidence_ids":["report"]}]}' };
    if (path.endsWith("/manifest")) return { content: '{"artifacts":[{"id":"report","text_path":"artifact_text/report.md","verifier_raw_path":"raw_artifacts/report.xlsx"}]}' };
    return { content: "Retained report" };
  } });
  browser.setSource("trial"); assert.equal(calls.length, 0);
  await browser.load({ verifier_evidence: { score_source: "reward" } });
  assert.match(browser.element.textContent, /Details/);
  browser.element.querySelector("[data-verification-raw]").click();
  const root = document.createElement("div"); browser.attach(root);
  await browser.load({}); assert.equal(calls.length, 2);
  assert.ok(root.querySelector(".verification-raw"));
  browser.element.querySelector("[data-verification-raw]").click();
  chooseReference(browser.element); await tick();
  assert.equal(browser.element.querySelector(".file-markdown").textContent, "Retained report");
  assert.equal(browser.element.querySelector('[href*="download=true"]'), null);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.equal(browser.element.querySelector(".verification-raw").textContent, "Retained report");
});

test("score evidence resolves declared text without a manifest and rejects unsafe or absent paths", async () => {
  for (const uri of ["artifact_text/report.md", "../private.md", "D:/private.md", "/private.md", "artifact_text/missing.md"]) {
    const calls = [];
    const score = { reward: 1, verdicts: [{ item_id: "llm:check", status: "pass", evidence_ids: ["report"] }],
      diagnostics: { evidence: { records: [{ id: "report", uri }] } } };
    const browser = createVerificationBrowser({ request: async path => {
      calls.push(path);
      if (path.endsWith("/trial")) return { tree: [entry("verifier/score.json", "score"), entry("verifier/artifact_text/report.md", "text")] };
      return { content: path.endsWith("/score") ? JSON.stringify(score) : "# Retained evidence" };
    } });
    browser.setSource("trial"); await browser.load({});
    chooseReference(browser.element); await tick();
    if (uri === "artifact_text/report.md") {
      assert.equal(calls.at(-1), "/api/verification-files/trial/text");
      assert.equal(browser.element.querySelector(".file-markdown").textContent, "Retained evidence");
    } else {
      assert.equal(calls.length, 2);
      assert.match(browser.element.querySelector(".verification-notice").textContent, /unavailable/);
    }
  }
});

test("manifest raw captures resolve independently of extracted text records", async () => {
  const manifest = { artifacts: [
    { id: "presentation", type: "raw_pptx", source_path: "D:/private/input.pptx", verifier_raw_path: "raw_artifacts/presentation.pptx", extract_status: "ok" },
    { id: "presentation_text", type: "md", source_path: "artifact_text/presentation_text.md", text_path: "artifact_text/presentation_text.md", source_artifact_id: "presentation", extract_status: "ok" },
  ] };
  const requests = [];
  const browser = createVerificationBrowser({ request: async path => {
    requests.push(path);
    if (path.endsWith("/trial")) return { tree: [
      entry("verifier/score.json", "score"), entry("verifier/artifact_manifest.json", "manifest"),
      entry("verifier/raw_artifacts/presentation.pptx", "raw"), entry("verifier/artifact_text/presentation_text.md", "text"),
    ] };
    if (path.endsWith("/score")) return { content: JSON.stringify({ reward: 1, verdicts: [
      { item_id: "title", status: "pass", evidence_ids: ["presentation"] },
    ] }) };
    if (path.endsWith("/manifest")) return { content: JSON.stringify(manifest) };
    return { content: "Retained original" };
  } });
  browser.setSource("trial"); await browser.load({});
  chooseReference(browser.element); await tick();
  assert.equal(requests.at(-1), "/api/verification-files/trial/raw");
  assert.doesNotMatch(browser.element.textContent, /private/);
});

test("failed, malformed and truncated manifests still allow safe score evidence", async () => {
  for (const failure of ["network", "malformed", "truncated"]) {
    for (const uri of ["artifact_text/report.md", "../private.md"]) {
      const calls = [];
      const score = { reward: 1, verdicts: [{ item_id: "quality", status: "pass", evidence_ids: ["report"] }],
        diagnostics: { evidence: { records: [{ id: "report", uri }] } } };
      const browser = createVerificationBrowser({ request: async path => {
        calls.push(path);
        if (path.endsWith("/trial")) return { tree: [
          entry("verifier/score.json", "score"), entry("verifier/artifact_manifest.json", "manifest"),
          entry("verifier/artifact_text/report.md", "text"),
        ] };
        if (path.endsWith("/score")) return { content: JSON.stringify(score) };
        if (path.endsWith("/manifest")) {
          if (failure === "network") throw new Error("fixture manifest unavailable");
          return { content: "{broken", truncated: failure === "truncated" };
        }
        return { content: "Safe fallback" };
      } });
      browser.setSource("trial"); await browser.load({});
      chooseReference(browser.element); await tick();
      if (uri.startsWith("artifact_text/")) {
        assert.equal(calls.at(-1), "/api/verification-files/trial/text");
        assert.match(browser.element.textContent, /Safe fallback/);
      } else {
        assert.equal(calls.length, 3);
        assert.match(browser.element.querySelector(".verification-notice").textContent, /unavailable|JSON/);
      }
    }
  }
});

test("a rejected stale manifest cannot open fallback evidence in the new selection", async () => {
  let rejectManifest;
  const score = { reward: 1, verdicts: [{ item_id: "quality", status: "pass", evidence_ids: ["report"] }],
    diagnostics: { evidence: { records: [{ id: "report", uri: "artifact_text/report.md" }] } } };
  const requests = [];
  const browser = createVerificationBrowser({ request: async path => {
    requests.push(path);
    if (path.endsWith("/trial")) return { tree: [
      entry("verifier/score.json", "score"), entry("verifier/artifact_manifest.json", "manifest"),
      entry("verifier/artifact_text/report.md", "text"), entry("verifier/log.txt", "log"),
    ] };
    if (path.endsWith("/score")) return { content: JSON.stringify(score) };
    if (path.endsWith("/manifest")) return new Promise((_, reject) => { rejectManifest = reject; });
    return { content: "New selection" };
  } });
  browser.setSource("trial"); await browser.load({});
  chooseReference(browser.element); await tick();
  await browser.open(entry("verifier/log.txt", "log"));
  rejectManifest(new Error("Old failure")); await tick();
  assert.match(browser.element.textContent, /New selection/);
  assert.equal(requests.at(-1), "/api/verification-files/trial/log");
});

test("only the last selected reference opens in the main reader while the score stays selected", async () => {
  const pending = [];
  const paths = [];
  const tree = [entry("verifier/score.json", "score"), entry("verifier/artifact_manifest.json", "manifest"),
    entry("verifier/report.md", "report"), entry("verifier/sources.md", "sources")];
  const score = { verdicts: [{ item_id: "check", status: "pass", evidence_ids: ["report", "sources"] }] };
  const browser = createVerificationBrowser({ request: async path => {
    if (path.endsWith("/trial")) return { tree };
    if (path.endsWith("/score")) return { content: JSON.stringify(score) };
    if (path.endsWith("/manifest")) return new Promise(resolve => pending.push(resolve));
    assert.fail("the sidebar should keep the score open");
  } });
  browser.setSource("trial");
  browser.attach(document.createElement("section"), { onOpenEvidence(path, opener) {
    assert.equal(opener.textContent, "References");
    paths.push(path);
  } });
  await browser.load({});
  const menu = browser.element.querySelector(".verification-verdict .toolbar-menu");
  assert.equal(menu.open, false);
  assert.deepEqual([...menu.querySelectorAll("button")].map(button => button.textContent), ["report", "sources"]);
  chooseReference(browser.element);
  chooseReference(browser.element, 1);
  const manifest = { content: JSON.stringify({ artifacts: ["report", "sources"].map(id => ({ id, text_path: id + ".md" })) }) };
  pending[1](manifest); await tick();
  pending[0](manifest); await tick();
  assert.deepEqual(paths, ["verifier/sources.md"]);
  assert.equal(browser.position(), "verifier/score.json");
});

test("a reference missing from the main reader's refreshed file tree is reported", async () => {
  const browser = createVerificationBrowser({ request: async () => ({ tree: [entry("verifier/score.json", "score")] }) });
  browser.setSource("trial");
  await browser.load({}, { preferredPath: "verifier/gone.md", strictPreferred: true });
  assert.equal(browser.position(), undefined);
  assert.match(browser.element.querySelector(".verification-notice").textContent, /unavailable/);
});

test("obsolete file and Trial responses cannot overwrite a new selection", async () => {
  const pending = new Map();
  const browser = createVerificationBrowser({ request: path => new Promise(resolve => pending.set(path, resolve)) });
  browser.setSource("old"); const old = browser.load({});
  browser.setSource("new"); const current = browser.load({});
  pending.get("/api/verification-files/new")({ tree: [entry("verifier/reward.txt", "a"), entry("verifier/log.txt", "b")] });
  await tick();
  const last = browser.open(entry("verifier/log.txt", "b"));
  pending.get("/api/verification-files/new/b")({ content: "Newest" }); await last;
  pending.get("/api/verification-files/new/a")({ content: "Wrong file" }); await current;
  pending.get("/api/verification-files/old")({ tree: [] }); await old;
  assert.equal(browser.element.querySelector(".verification-raw").textContent, "Newest");
});

test("the canonical summary separates execution, missing evidence and valid zero", () => {
  for (const [status, evidence, expected] of [
    ["running", "missing", "Not generated yet"], ["completed", "missing", "missing"], ["completed", "malformed", "malformed"],
  ]) assert.match(renderVerificationSummary({ status, score: 0, verifier_evidence: { status: evidence } }), new RegExp(expected));
  const meta = {
    status: "completed", score: 0, score_message: "Canonical source", rewards: { accuracy: 0 },
    verifier_evidence: {
      score: 1, status: "present", harbor_reward: 0.3, reward_consistency: "drifted",
      tests: { passed: 2, total: 4, status: "partial" }, llm_judge: { status: "passed", score: 0 },
      components: { overall: 0.4, test_pass_rate: 0.5, llm_judge_component_score: 0.6, rule_component_score: 0.7 },
    },
  };
  const header = document.createElement("div");
  header.innerHTML = renderVerificationSummary({ ...meta, score: null });
  assert.match(header.textContent, /Verifier score1/);
  header.innerHTML = renderVerificationSummary(meta);
  const fields = [...header.querySelectorAll("dt")].map(dt => [dt.textContent, dt.nextElementSibling.textContent]);
  assert.deepEqual(fields, [
    ["Run status", "completed"], ["Score", "0"], ["Tests passed / total", "2 / 4"], ["Reward consistency", "drifted"],
    ["LLM judge status", "passed"], ["LLM judge score", "0"], ["rule_component_score", "0.7"],
  ]);
});

test("default file prefers score details independently of canonical score authority", async () => {
  for (const score_message of ["Harbor verifier reward", "WorkBuddy verifier score.json: reward"]) {
    for (const hasScore of [false, true]) {
    const calls = [];
    const browser = createVerificationBrowser({ request: async path => {
      calls.push(path);
      return path.endsWith("/trial") ? { tree: [...(hasScore ? [entry("verifier/score.json", "score")] : []), entry("verifier/reward.json", "reward")] } : { content: '{"reward":0}' };
    } });
    browser.setSource("trial"); await browser.load({ score_message });
    assert.equal(calls.at(-1), `/api/verification-files/trial/${hasScore ? "score" : "reward"}`);
    }
  }
});

test("raw fallback distinguishes malformed and truncated text and keeps binary files as metadata", async () => {
  let payload;
  const browser = createVerificationBrowser({ request: async () => payload });
  browser.setSource("trial");
  payload = { content: "{broken", truncated: false };
  await browser.open(entry("verifier/score.json"));
  assert.equal(browser.element.querySelector(".verification-raw").textContent, "{broken");
  assert.match(browser.element.querySelector(".verification-notice").textContent, /Invalid structured data/);
  payload = { content: '{"reward":0}', truncated: true };
  await browser.open(entry("verifier/score.json"));
  assert.equal(browser.element.querySelector(".verification-metrics"), null);
  assert.match(browser.element.querySelector(".verification-notice").textContent, /truncated/);
  await browser.open({ ...entry("artifacts/report.xlsx"), previewable: false, preview_kind: null });
  assert.equal(browser.element.querySelector('[href*="download=true"]'), null);
  assert.equal(browser.element.querySelector(".verification-raw"), null);
  browser.setSource("binary-only");
  payload = { can_download_files: true, tree: [{ ...entry("artifacts/only.xlsx"), previewable: false, preview_kind: null }] };
  await browser.load({});
  assert.match(browser.element.querySelector("[data-verification-actions]").textContent, /Download file/);
  assert.equal(browser.element.querySelector(".verification-files button").hidden, false);
  assert.doesNotMatch(browser.element.querySelector(".verification-notice").textContent, /No retained/);
});

test("Verification Markdown renders tables safely and leaves truncated Markdown raw", async () => {
  const content = '# Workbook\n\n| Column | Value |\n| --- | --- |\n| **Total** | `12` |\n\n<script>unsafe()</script>';
  let truncated = false;
  const browser = createVerificationBrowser({ request: async () => ({ content, truncated }) });
  browser.setSource("trial");
  await browser.open(entry("verifier/report.MARKDOWN"));
  assert.equal(browser.element.querySelector(".file-markdown h4").textContent, "Workbook");
  assert.equal(browser.element.querySelectorAll(".file-markdown table td").length, 2);
  assert.equal(browser.element.querySelector("script"), null);
  assert.equal(browser.element.querySelector('[href*="download=true"]'), null);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.equal(browser.element.querySelector(".verification-raw").textContent, content);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.ok(browser.element.querySelector(".file-markdown table"));
  truncated = true;
  await browser.open(entry("verifier/long.md"));
  assert.equal(browser.element.querySelector(".file-markdown"), null);
  assert.equal(browser.element.querySelector("[data-verification-raw]"), null);
});

test("JSON previews start expanded, preserve user folds through raw mode, and retain original text", async () => {
  const content = '{ "checks": [ {"id":"answer","passed":true} ], "score": 1.2300 }';
  const browser = createVerificationBrowser({ request: async () => ({ content }) });
  browser.setSource("trial");
  await browser.open(entry("verifier/details.json"));
  assert.ok(browser.element.querySelector(".json-view"));
  const checks = browser.element.querySelector('[data-json-key="checks"]');
  assert.equal(checks.open, true);
  checks.querySelector("summary").click(); await tick();
  assert.equal(checks.open, false);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.equal(browser.element.querySelector(".verification-raw").textContent, content);
  assert.equal(browser.element.querySelector(".json-view"), null);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.equal(browser.element.querySelector('[data-json-key="checks"]'), checks);
  assert.equal(checks.open, false);
  assert.equal(browser.element.querySelector(".json-number").textContent, "1.2300");
});

test("score verdicts remain accessible when switching between details and JSON", async () => {
  const browser = createVerificationBrowser({ request: async () => ({ content: '{"reward":0,"tests_total":5,"verdicts":[{"item_id":"answer","status":"fail","score":0}]}' }) });
  browser.setSource("trial");
  const created = [];
  const create = document.createElement.bind(document);
  document.createElement = (...args) => { const node = create(...args); created.push(node); return node; };
  try { await browser.open(entry("verifier/score.json")); }
  finally { document.createElement = create; }
  assert.equal(created.filter(node => node.classList.contains("json-view")).length, 0);
  assert.equal(browser.element.querySelector(".verification-metrics"), null);
  const verdict = browser.element.querySelector(".verification-verdict");
  assert.match(verdict.textContent, /answer/);
  const jsonButton = [...browser.element.querySelectorAll("[data-verification-actions] button")].find(node => node.textContent === "JSON");
  jsonButton.click();
  assert.ok(browser.element.querySelector(".json-view"));
  assert.equal(browser.element.querySelector(".verification-verdict"), null);
  jsonButton.click();
  assert.equal(browser.element.querySelector(".verification-verdict"), verdict);
  assert.equal(browser.element.querySelector(".json-view"), null);
});

test("scores containing only aggregate fields open as JSON and retain their raw text", async () => {
  const content = '{"reward":0,"tests_total":5}';
  const browser = createVerificationBrowser({ request: async () => ({ content }) });
  browser.setSource("trial");
  await browser.open(entry("verifier/score.json"));
  assert.ok(browser.element.querySelector(".json-view"));
  assert.equal(browser.element.querySelector(".verification-document"), null);
  browser.element.querySelector("[data-verification-raw]").click();
  assert.equal(browser.element.querySelector(".verification-raw").textContent, content);
});

test("the open Actions menu survives a pending file read and closes when the file changes", async () => {
  const pending = Promise.withResolvers();
  const browser = createVerificationBrowser({ request: () => pending.promise, canReveal: () => true });
  browser.setSource("trial");
  const loading = browser.open(entry("verifier/score.json", "score"));
  const actions = browser.element.querySelector("[data-file-reveal]").closest("details");
  actions.querySelector("summary").click();
  assert.equal(actions.open, true);
  pending.resolve({ content: '{"verdicts":[{"id":"rule","status":"pass"}]}' });
  await loading;
  assert.equal(actions.open, true);
  assert.deepEqual([...actions.querySelectorAll("button")].map(button => button.textContent), ["Copy", "Reveal in file manager"]);
  const views = browser.element.querySelector("[data-verification-raw]").closest("details");
  assert.deepEqual([...views.querySelectorAll("button")].map(button => button.textContent), ["Raw", "JSON"]);
  await browser.open(entry("verifier/trace.txt", "trace"));
  assert.equal(actions.open, false);
  assert.equal(views.querySelector("button"), null);
});

test("localhost reveal button appears for text, image, and metadata-only files and stays hidden remotely", async () => {
  const calls = [];
  let failReveal = false;
  const makeRequest = async (path, options = {}) => {
    calls.push({ path, method: options.method || "GET", body: options.body });
    if (path.endsWith("/reveal")) {
      if (failReveal) throw new Error("native file manager unavailable");
      return { revealed: true };
    }
    return { content: "hello" };
  };
  const localBrowser = createVerificationBrowser({ request: makeRequest, canReveal: () => true });
  localBrowser.setSource("trial-1");

  await localBrowser.open(entry("verifier/log.txt", "id-text"));
  const textBtn = localBrowser.element.querySelector("[data-file-reveal]");
  assert.ok(textBtn);
  textBtn.click(); await tick();
  assert.deepEqual(calls.at(-1), { path: "/api/verification-files/trial-1/id-text/reveal", method: "POST", body: {} });

  await localBrowser.open({ path: "artifacts/chart.png", id: "id-img", kind: "file", size: 64, preview_kind: "image", previewable: true });
  const imgBtn = localBrowser.element.querySelector("[data-file-reveal]");
  assert.ok(imgBtn);
  imgBtn.click(); await tick();
  assert.deepEqual(calls.at(-1), { path: "/api/verification-files/trial-1/id-img/reveal", method: "POST", body: {} });

  await localBrowser.open({ path: "artifacts/report.xlsx", id: "id-bin", kind: "file", size: 1024, preview_kind: null, previewable: false });
  const binBtn = localBrowser.element.querySelector("[data-file-reveal]");
  assert.ok(binBtn);
  failReveal = true;
  binBtn.click(); await tick();
  assert.match(localBrowser.element.querySelector("[data-verification-notice]").textContent, /unavailable/);

  const remoteBrowser = createVerificationBrowser({ request: makeRequest, canReveal: () => false });
  remoteBrowser.setSource("trial-1");
  await remoteBrowser.open(entry("verifier/log.txt", "id-text"));
  assert.equal(remoteBrowser.element.querySelector("[data-file-reveal]"), null);
});

test("a blank review cell closes on blur and can be edited again without a redundant write", async t => {
  const { setWorkspaceSnapshotProvider } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  const { observeResults } = await import("../../src/psycheval/assets/web/modules/result-annotations.js");
  const detail = document.createElement("section");
  const outside = document.createElement("button");
  document.body.append(detail, outside);
  const originalFetch = globalThis.fetch;
  const writes = [];
  setWorkspaceSnapshotProvider(() => ({ context: { page: "jobs" } }));
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    writes.push({ url, body });
    return Response.json({ value: body.value, generation: 2 });
  };
  const item = { key: "rule:answer", id: "answer", comments: [], values: {} };
  const reader = observeResults("trial", async () => ({
    generation: 1, scoring_results: [item],
    trial_columns: ["check", "other"].map(id => ({ id, key: id, type: "text", granularity: "item" })),
  }), { sync: (_key, fields) => sync(fields) });
  t.after(() => {
    reader.destroy();
    detail.remove();
    outside.remove();
    globalThis.fetch = originalFetch;
    setWorkspaceSnapshotProvider(null);
  });
  await reader.ready;
  const row = { id: item.id };
  const sync = reader.bind([row]).mount(row.annotation, detail);
  const cell = (id = "check") => detail.querySelector(`td[data-table-column-key="item:${id}"]`);
  const edit = id => {
    cell(id).dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true }));
    return cell(id).querySelector("input");
  };
  const leave = async () => {
    outside.focus();
    await tick();
    assert.equal(cell().querySelector("[data-table-cell-editor]"), null);
    assert.equal(document.activeElement, outside);
  };
  assert.equal(edit().value, "");
  await leave();
  assert.deepEqual(writes, []);
  edit().value = "Reviewed";
  const other = edit("other");
  other.value = "draft";
  await tick();
  assert.equal(cell().querySelector("[data-table-cell-editor]"), null);
  assert.equal(document.activeElement, other);
  assert.equal(other.value, "draft");
  other.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await tick();
  assert.equal(cell().textContent.trim(), "Reviewed");
  assert.equal(edit().value, "Reviewed");
  await leave();
  assert.deepEqual(writes, [{ url: "/api/result-annotations/trial/cell",
    body: { target: item.key, column: "check", previous: null, value: "Reviewed" } }]);
});

test("a fill applies all verdict edits of one generation to an open Trial without rereading it", async t => {
  const { setWorkspaceSnapshotProvider } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  setWorkspaceSnapshotProvider(() => ({ context: { page: "jobs" } }));
  t.after(() => setWorkspaceSnapshotProvider(null));
  const { observeResults, resultColumns, catalogReviewsChanged } = await import("../../src/psycheval/assets/web/modules/result-annotations.js");
  const column = { id: "quality", key: "Quality", granularity: "item", type: "number" };
  const results = ["a", "b"].map(id => ({ key: id, id, values: {}, comments: [] }));
  const synced = [];
  let reads = 0;
  const reader = observeResults("sample", async () => {
    reads++;
    return { scoring_results: results, generation: 1, trial_columns: [column], trial_columns_revision: "v1" };
  }, { sync: key => synced.push(key) });
  t.after(() => reader.destroy());
  await reader.ready;
  const field = resultColumns([column], true).find(c => c.key === "item:quality");
  const changes = results.map((item, index) => {
    const row = { source_key: "sample", scoring_result: structuredClone(item) };
    return { row, edit: field.edit(row), value: index + 1 };
  });
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async (url, options) => {
    assert.equal(url, "/api/trial-columns/cells");
    const { groups } = JSON.parse(options.body);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].cells.map(c => c.target), ["a", "b"]);
    return Response.json({ generation: 2, saved: ["sample"] });
  };
  const result = await changes[0].edit.commitFill(changes);
  catalogReviewsChanged({ generation: 2, trial_columns_revision: "v1" });
  assert.equal(result.saved, 2);
  assert.deepEqual(synced, ["a", "b"]);
  assert.deepEqual(results.map(item => item.values.quality), [1, 2]);
  assert.equal(reads, 1);
});
