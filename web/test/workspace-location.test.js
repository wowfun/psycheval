import assert from "node:assert/strict";
import test from "node:test";
import { encodeWorkspaceLocation, decodeWorkspaceLocation, MAX_LOCATION_BYTES, SUMMARY } from "../../src/psycheval/assets/web/app/workspace-location.js";
import { normalizeBrowserView } from "../../src/psycheval/assets/web/modules/workspace-view-repository.js";

test("Saved View names use the server's Unicode character count through storage and links", () => {
  const name = "🙂".repeat(120);
  const view = normalizeBrowserView({ name, filters: {}, group_by: ["agent"], notes: "" });
  const href = encodeWorkspaceLocation("home", { state: { views: [{ name: view.name, filters: view.filters }] } });
  assert.equal(decodeWorkspaceLocation("home", new URL(href, "http://localhost")).state.views[0].name, name);
  assert.throws(() => normalizeBrowserView({ name: name + "🙂", filters: {}, group_by: ["agent"], notes: "" }));
});

test("locations round trip identities, Unicode, duplicate predicates and display state deterministically", () => {
  const value = { object: { source: "stable-key", trajectory: "child/中文", step: "2", tab: "trajectory" }, state: {
    query: { search: "中文 + &", page: 3, models: ["mimo", "mimo", "model/中文"], sort: "metric:score", direction: "asc" },
    views: [{ name: "当地条件", filters: { results: ["failed"] } }], summary: { group_by: ["task", "model"], statistic: "p95", table_open: true },
  } };
  const href = encodeWorkspaceLocation("home", value, "http://localhost");
  const decoded = decodeWorkspaceLocation("home", new URL(href));
  assert.deepEqual(decoded.object, value.object);
  assert.deepEqual(decoded.state.query.models, ["mimo", "model/中文"]);
  assert.equal(decoded.state.query.search, "中文 + &");
  assert.equal(decoded.state.query.page, 3);
  assert.deepEqual(decoded.state.summary, { ...SUMMARY, ...value.state.summary });
  assert.equal(encodeWorkspaceLocation("home", decoded, "http://localhost"), href);
});
test("numeric conditions survive saved views and shared detail and summary locations", () => {
  const numeric = { score: { op: "between", value: 0, max: 0.5, bounds: "(]" } };
  const aggregate = { mean: { metric: "duration_ms", condition: { op: "present" } } };
  const view = normalizeBrowserView({ name: "Half", filters: { numeric }, group_by: ["agent"], notes: "" });
  const data = { state: { query: { numeric }, views: [{ name: view.name, filters: view.filters }], summary: { numeric: aggregate } } };
  const href = encodeWorkspaceLocation("home", data, "http://localhost");
  const { state } = decodeWorkspaceLocation("home", new URL(href));
  assert.deepEqual(state.query.numeric, numeric);
  assert.deepEqual(state.views[0].filters.numeric, numeric);
  assert.deepEqual(state.summary.numeric, aggregate);
  assert.throws(() => encodeWorkspaceLocation("home", { state: { query: { numeric: { score: { op: "between", value: 1, max: 0 } } } } }));
});

test("defaults are omitted and both report origins retain their opaque references", () => {
  assert.equal(encodeWorkspaceLocation("home"), "/");
  for (const report of ["analysis:" + "a".repeat(64), "package:20261012-120000-000001"]) {
    const href = encodeWorkspaceLocation("reports", { object: { report, tab: "associations" }, state: { query: { state: "archived", kinds: ["dataset"], page: 2 } } });
    const decoded = decodeWorkspaceLocation("reports", new URL(href, "http://localhost"));
    assert.equal(decoded.object.report, report);
    assert.equal(decoded.state.query.state, "archived");
    assert.equal(decoded.state.query.page, 2);
  }
});
test("invalid and oversized states cannot silently widen a shared query", () => {
  for (const state of [{ query: { page: -1 } }, { query: { models: "wrong" } }, { query: { models: [" "] } }, { summary: { statistic: "invalid" } }, { extra: true }]) {
    assert.throws(() => encodeWorkspaceLocation("home", { state }));
  }
  for (const hash of ["#view=broken", "#anything", "#source=old", "#view=" + btoa('{"v":99}'), "#view=" + btoa('{"v":2,"views":[{}]}')]) {
    assert.throws(() => decodeWorkspaceLocation("home", new URL("http://localhost/" + hash)));
  }
  assert.throws(() => encodeWorkspaceLocation("home", { object: { source: "a", report: "b" } }));
  assert.throws(() => decodeWorkspaceLocation("home", new URL("http://localhost/?source=a&source=b")));
  assert.throws(() => encodeWorkspaceLocation("home", { state: { query: { search: "a".repeat(MAX_LOCATION_BYTES) } } }));
});

test("shared snapshots enforce the View count limit without truncation", () => {
  const views = Array.from({ length: 100 }, (_, index) => ({ name: `view ${index}`, filters: { search: `condition ${index}` } }));
  const href = encodeWorkspaceLocation("home", { state: { views } });
  assert.equal(decodeWorkspaceLocation("home", new URL(href, "http://localhost")).state.views.length, 100);
  assert.throws(() => encodeWorkspaceLocation("home", { state: { views: [...views, views[0]] } }));
  const payload = btoa(JSON.stringify({ v: 2, views: [...views, views[0]] })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  assert.throws(() => decodeWorkspaceLocation("home", new URL("http://localhost/#view=" + payload)));
});

test("the complete URL byte boundary is enforced, including origin and object identity", () => {
  const origin = "http://localhost:8765";
  const value = length => ({ object: { source: "a".repeat(length) } });
  const prefix = encodeWorkspaceLocation("home", value(1), origin).length - 1;
  const boundary = encodeWorkspaceLocation("home", value(MAX_LOCATION_BYTES - prefix), origin);
  assert.equal(new TextEncoder().encode(boundary).length, MAX_LOCATION_BYTES);
  assert.equal(decodeWorkspaceLocation("home", new URL(boundary)).object.source.length, MAX_LOCATION_BYTES - prefix);
  assert.throws(() => encodeWorkspaceLocation("home", value(MAX_LOCATION_BYTES - prefix + 1), origin), /64 KiB/);
  assert.throws(() => decodeWorkspaceLocation("home", new URL(boundary + "a")));
});

test("default arrays are isolated and duplicate view conditions preserve their actual predicates", () => {
  const first = decodeWorkspaceLocation("home", new URL("http://localhost/"));
  first.state.query.models.push("local mutation");
  assert.deepEqual(decodeWorkspaceLocation("home", new URL("http://localhost/")).state.query.models, []);
  const views = [{ name: "中文", filters: { models: ["b", "a", "a"] } }, { name: "中文", filters: { results: ["failed"] } }];
  const encode = values => encodeWorkspaceLocation("home", { state: { views: values } });
  assert.equal(encode(views), encode([...views].reverse()));
  assert.equal(decodeWorkspaceLocation("home", new URL(encode(views), "http://localhost")).state.views.length, 2);
  assert.throws(() => encodeWorkspaceLocation("home", { state: { query: { page_size: 101 } } }));
  const many = Array.from({ length: 1001 }, (_, index) => `model${index}`);
  assert.equal(decodeWorkspaceLocation("home", new URL(encodeWorkspaceLocation("home", { state: { query: { models: many } } }), "http://localhost")).state.query.models.length, many.length);
});


test("older locations are rejected and root metric scope round trips in version 4", () => {
  const href = encodeWorkspaceLocation("home", {state:{query:{metric_scope:"root"}}}, "https://example.test");
  assert.equal(decodeWorkspaceLocation("home", new URL(href)).state.query.metric_scope, "root");
  const link = payload => new URL("https://example.test/#view=" + Buffer.from(JSON.stringify(payload)).toString("base64url"));
  const single = link({ v: 4, summary: { group_by: "model" } });
  assert.deepEqual(decodeWorkspaceLocation("home", single).state.summary.group_by, ["model"]);
  const old = link({ v: 2 });
  assert.throws(() => decodeWorkspaceLocation("home", old));
});

test("Info and Timing links retain the source and child identity", () => {
  for (const tab of ["info", "timing"]) {
    const object = { source: "trial", trajectory: "child", tab };
    const href = encodeWorkspaceLocation("home", { object });
    assert.deepEqual(decodeWorkspaceLocation("home", new URL(href, "http://localhost")).object, object);
  }
});

test("Dataset links separate the list scope from the open task and round trip both tables and summary", () => {
  assert.equal(encodeWorkspaceLocation("datasets"), "/datasets");
  assert.equal(encodeWorkspaceLocation("datasets", { object: { dataset: "native" } }), "/datasets?dataset=native");
  const object = { dataset: "数据集", task: "example", file: "tests/judge.yaml", step: "二", item: '["二","rubric","a&b"]' };
  const state = { query: { scope: "another", registry_search: "备注", search: "a & b", flattened: true,
    registry: { filters: { id: ["one", "two"] } }, tasks: { sort: "task", direction: "desc", filters: { type: ["rule"] } } },
    summary: { group_by: "category", comparison_groups: [null], chart_type: "pie", table_open: true, metrics: ["rule_count", "task_count"] } };
  const href = encodeWorkspaceLocation("datasets", { object, state }, "https://example.test");
  const decoded = decodeWorkspaceLocation("datasets", new URL(href));
  assert.deepEqual(decoded.object, object);
  assert.equal(decoded.state.query.scope, "another");
  assert.deepEqual(decoded.state.query.tasks, state.query.tasks);
  assert.deepEqual(decoded.state.summary, state.summary);
  assert.equal(encodeWorkspaceLocation("datasets", decoded, "https://example.test"), href);
  for (const bad of [{ task: "alone" }, { dataset: "..", task: "a" }, { ...object, entry: "trash" },
    { ...object, file: "../outside" }, { ...object, resource: "skills" }, { dataset: "d", task: "t", step: "orphan" }]) {
    assert.throws(() => encodeWorkspaceLocation("datasets", { object: bad }));
  }
  assert.throws(() => decodeWorkspaceLocation("datasets", new URL("http://localhost/datasets?dataset=a&dataset=b")));
  assert.throws(() => encodeWorkspaceLocation("datasets", { state: { query: { search: "中".repeat(MAX_LOCATION_BYTES) } } }));
});

test("Dataset locations retain custom summary choices and per-option numeric filters", () => {
  const metrics = ["task_count", "item-meta:stage", "meta:cost"];
  const numeric = { "item-meta:stage/enum/A%2FB": { op: "gte", value: 1 } };
  const url = encodeWorkspaceLocation("datasets", { state: { summary: { metrics, numeric } } }, "http://localhost");
  const { state } = decodeWorkspaceLocation("datasets", new URL(url));
  assert.deepEqual(state.summary.metrics, metrics);
  assert.deepEqual(state.summary.numeric, numeric);
});

test("review_comments filter round trips in Home locations and rejects invalid statuses", () => {
  const href = encodeWorkspaceLocation("home", { state: { query: { review_comments: ["commented"] } } }, "http://localhost");
  assert.deepEqual(decodeWorkspaceLocation("home", new URL(href)).state.query.review_comments, ["commented"]);
  assert.throws(() => encodeWorkspaceLocation("home", { state: { query: { review_comments: ["other"] } } }, "http://localhost"));
});

test("Home links retain flattened review columns, same-item conditions and sort", () => {
  const column = "item:" + "c".repeat(32);
  const review_filters = { [column]: ["Miss"], item_comments: ["commented"] };
  const query = { flattened: true, sort: column, direction: "asc", review_filters };
  const views = [{ name: "Reviewed", filters: { review_filters } }];
  const url = encodeWorkspaceLocation("home", { state: { query, views } }, "https://example.test");
  const result = decodeWorkspaceLocation("home", new URL(url)).state;
  assert.equal(result.query.flattened, true);
  assert.equal(result.query.sort, column);
  assert.deepEqual(result.query.review_filters, review_filters);
  assert.deepEqual(result.views[0].filters.review_filters, review_filters);
});
