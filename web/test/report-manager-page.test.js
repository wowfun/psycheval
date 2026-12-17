import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";
import { reportPageHtml, response, target, report, pageOf, tick, deferred } from "./support/report-library.js";

const requests = [];
let reports = [report("first", [target("session", "session-1")]), report("canonical", [], "evaluation")];
let failSave = false;
let deleting;
const browser = installBrowserDom(reportPageHtml, { fetch: async (path, options = {}) => {
  requests.push({ path: String(path), options });
  const url = new URL(path, "http://localhost");
  if (url.pathname === "/api/report-library/targets") return response(pageOf([target(url.searchParams.get("kind"), "one")]));
  if (url.pathname === "/api/path-selections") return response({ paths: ["C:/report.md"] });
  if (path === "/api/reports" && options.method === "POST") {
    const created = report("independent"); reports.push(created); return response(created, 201);
  }
  if (options.method === "DELETE") return deleting.promise;
  if (options.method === "PUT") {
    if (failSave) return response({ detail: "Save failed; try again" }, 503);
    const index = reports.findIndex(item => path.includes(encodeURIComponent(item.report_ref)));
    reports[index] = report(reports[index].report_id, JSON.parse(options.body).bindings.map(item => target(item.kind, item.key)));
    return response(reports[index]);
  }
  if (url.pathname === "/api/report-library") return response(pageOf(reports));
  throw new Error(`Unexpected request: ${path}`);
} });
const manager = await import("../../src/psycheval/assets/web/modules/report-manager-page.js");
const { reportLibraryStore: store, draftChanged } = await import("../../src/psycheval/assets/web/modules/report-library-store.js");
test.after(() => browser.cleanup());

test("report search publishes only the debounced final query and resets its page", async t => {
  const { setWorkspaceApp } = await import("../../src/psycheval/assets/web/app/workspace-runtime.js");
  const commits = [];
  await manager.initializeReportManagerPage();
  setWorkspaceApp({ locationChanged: page => commits.push({ page, query: manager.captureReportLocation().state.query }) });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    store.page = 3;
    const input = document.querySelector("[data-report-search]");
    for (const query of ["a", "ab", "abc"]) {
      input.value = query; input.dispatchEvent(new window.Event("input"));
    }
    assert.deepEqual(commits, []);
    assert.equal(manager.captureReportLocation().state.query.page, 1);
    t.mock.timers.tick(150);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(commits.length, 1);
    assert.equal(commits[0].query.search, "abc");
  } finally {
    setWorkspaceApp(null); t.mock.timers.reset(); store.search = "";
  }
});

test("unified table uses a right reader and retains independent drafts through selection and refresh", async () => {
  await manager.initializeReportManagerPage();
  assert.equal(document.querySelectorAll("[data-report-row]").length, 2);
  assert.deepEqual([...document.querySelectorAll(".report-library-grid th")].map(node => node.textContent), ["Report", "Format", "Associations", "Updated"]);
  const updated = document.querySelector('[data-report-row] td[data-table-column-key="updated_at_ms"]');
  assert.equal(updated.textContent, "1970-01-01 00:00:01.000");
  assert.equal(updated.title, updated.textContent);
  assert.equal(updated.getAttribute("aria-label"), updated.textContent);
  assert.doesNotMatch(document.querySelector("[data-report-toolbar]").textContent, /Source type|Evaluation reports|Imported reports/);
  assert.equal(new URL(requests.at(-1).path, "http://localhost").searchParams.has("origin"), false);
  document.querySelector('[data-report-select="package:first"]').click();
  assert.ok(document.body.classList.contains("workspace-sidebar-right-open"));
  const frame = document.querySelector("#report-library-detail iframe");
  assert.equal(frame.getAttribute("sandbox"), "allow-scripts");
  assert.match(frame.getAttribute("src"), /package%3Afirst/);
  document.querySelector('[data-report-tab="associations"]').click();
  await tick();
  document.querySelector("[data-binding-remove]").click();
  assert.ok(draftChanged(store.drafts.get("package:first")));
  document.querySelector('[data-report-select="analysis:canonical"]').click();
  document.querySelector('[data-report-tab="associations"]').click();
  await tick();
  assert.equal(document.querySelector('[data-binding-kind] option[value="session"]'), null);
  assert.ok(document.querySelector("[data-report-delete]"));
  document.querySelector('[data-report-select="package:first"]').click();
  document.querySelector('[data-report-tab="associations"]').click();
  await manager.loadReportManagerPage();
  assert.equal(store.drafts.get("package:first").values.size, 0);
  assert.equal(document.querySelector("[data-report-save]").disabled, false);
  assert.equal(document.querySelector('[data-table-column-key="source_category"]'), null);
});

test("save failure retains draft and retry saves an empty association list", async () => {
  failSave = true;
  await manager.saveBindings();
  assert.ok(draftChanged(store.drafts.get("package:first")));
  assert.match(document.body.textContent, /Save failed; try again/);
  failSave = false;
  await manager.saveBindings();
  assert.equal(draftChanged(store.drafts.get("package:first")), false);
  const saved = requests.filter(item => item.options.method === "PUT").at(-1);
  assert.equal(saved.path, "/api/report-library/package%3Afirst/bindings");
  assert.deepEqual(JSON.parse(saved.options.body), { bindings: [] });
});

test("independent import requires no selected object and opens the saved report", async () => {
  document.querySelector("[data-report-import]").click();
  await tick(); await tick();
  const imported = requests.find(item => item.path === "/api/reports" && item.options.method === "POST");
  assert.deepEqual(JSON.parse(imported.options.body), { path: "C:/report.md", bindings: [] });
  assert.deepEqual(manager.activeReportSnapshot(), { report_ref: "package:independent", report_name: "independent.md" });
  assert.match(document.querySelector("#report-library-detail iframe").getAttribute("src"), /package%3Aindependent/);
});

test("pending deletion prevents a concurrent save and retry keeps the draft", async () => {
  document.querySelector('[data-report-tab="associations"]').click();
  await tick();
  document.querySelector("[data-target-key]").click();
  deleting = deferred();
  document.querySelector("[data-report-delete]").click();
  assert.equal(document.querySelector("[data-report-save]").disabled, true);
  assert.equal(document.querySelector("[data-report-delete]").disabled, true);
  const writes = requests.filter(item => item.options.method === "PUT").length;
  await manager.saveBindings();
  assert.equal(requests.filter(item => item.options.method === "PUT").length, writes);
  deleting.resolve(response({ detail: "Delete failed" }, 503));
  await tick(); await tick();
  assert.equal(document.querySelector("[data-report-delete]").disabled, false);
  assert.equal(document.querySelector("[data-report-save]").disabled, false);
  assert.ok(draftChanged(store.drafts.get("package:independent")));
});

test("unreadable associations keep the preview and draft but disable editing until recovery", async () => {
  document.querySelector('[data-report-select="analysis:canonical"]').click();
  document.querySelector('[data-report-tab="associations"]').click();
  await tick();
  document.querySelector("[data-target-key]").click();
  const canonical = reports.find(item => item.report_ref === "analysis:canonical");
  canonical.associations_available = false;
  await manager.loadReportManagerPage();
  assert.match(document.querySelector("[data-association-summary]").textContent, /Report associations could not be read/);
  assert.equal(document.querySelector("[data-binding-picker],[data-report-save],[data-binding-remove]"), null);
  assert.equal(store.drafts.get(canonical.report_ref).values.size, 1);
  document.querySelector('[data-report-tab="preview"]').click();
  assert.match(document.querySelector("#report-library-detail iframe").src, /analysis%3Acanonical\/preview$/);
  canonical.associations_available = true;
  await manager.loadReportManagerPage();
  document.querySelector('[data-report-tab="associations"]').click();
  assert.equal(document.querySelector("[data-report-save]").disabled, false);
  assert.equal(store.drafts.get(canonical.report_ref).values.size, 1);
});

test("restored report filters position once and keep menu dismissal working", () => {
  const location = manager.captureReportLocation();
  for (let index = 0; index < 20; index++) manager.restoreReportLocation(location);
  const menu = document.querySelector(".report-filter");
  const panel = menu.querySelector(":scope > div");
  let measurements = 0;
  panel.getBoundingClientRect = () => { measurements++; return { left: 0, right: 100 }; };
  menu.open = true;
  menu.dispatchEvent(new Event("toggle"));
  assert.equal(measurements, 1, "new menus retain positioning after restoration");
  measurements = 0;
  window.dispatchEvent(new Event("resize"));
  assert.equal(measurements, 1, "one resize must measure each open menu once");
  menu.querySelector("summary").dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  assert.equal(menu.open, false);
  menu.open = true;
  document.body.click();
  assert.equal(menu.open, false);
  menu.open = true;
  window.dispatchEvent(new Event("peval:workspace-navigate"));
  assert.equal(menu.open, false);
});
