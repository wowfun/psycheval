import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

const browser = installBrowserDom(`<div id="root"></div>`);
const tables = await import("../../src/psycheval/assets/web/modules/data-tables.js");
const { setNumericEditor, readNumericEditor, parseNumericExpression, formatNumericExpression } = await import("../../src/psycheval/assets/web/modules/numeric-filter.js");
test.after(() => browser.cleanup());

test("numeric headers compare raw values using displayed units and distinguish zero from missing", () => {
  const root = document.getElementById("root");
  const columns = [{ key: "ratio", label: "Rate", unit: "ratio", valueType: "number", value: row => row }];
  const source = [0, 0.57, 0.57000001, null];
  const id = "numeric-units";
  const render = () => {
    root.innerHTML = tables.renderDataTable({ tableId: id, columns, rows: [] });
    tables.bindDataTableControls(root, { tableId: id, onChange: render });
  };
  render();
  const expression = () => root.querySelector("[data-numeric-expression]");
  assert.match(expression().getAttribute("aria-label"), /Rate/);
  assert.equal(tables.filterActive({ condition: { op: "missing" }, values: [] }), true);
  assert.equal(tables.filterActive({ values: [] }), false);
  function type(text) {
    expression().value = text;
    expression().dispatchEvent(new window.Event("input", { bubbles: true }));
  }
  function apply(text) {
    type(text);
    root.querySelector("[data-filter-apply]").click();
    return tables.applyDataTableFilters(id, source, columns);
  }
  assert.deepEqual(apply("x=57"), [0.57]);
  assert.deepEqual(apply("0 <= x <= 57"), [0, 0.57]);
  assert.deepEqual(apply("0<x<=57"), [0.57]);
  assert.deepEqual(apply("x=null"), [null]);
  assert.deepEqual(apply("x!=null"), source.slice(0, 3));
  const editor = root.querySelector("[data-numeric-editor]");
  setNumericEditor(editor, { op: "lt", value: 0.57 });
  assert.equal(expression().value, "x<57");
  assert.deepEqual(readNumericEditor(editor), { op: "lt", value: 0.57 });
  type("x>");
  assert.equal(root.querySelector("[data-filter-apply]").disabled, true);
  expression().dispatchEvent(new window.Event("blur"));
  assert.equal(expression().getAttribute("aria-invalid"), "true");
  assert.equal(editor.querySelector("[data-numeric-error]").hidden, false);
  assert.deepEqual(tables.applyDataTableFilters(id, source, columns), source.slice(0, 3));
  assert.deepEqual(apply(""), source);
});

test("numeric expressions round trip all boundaries, displayed units and missing values", () => {
  for (const [text, expected, power = 0] of [
    ["x>9.3", { op: "gt", value: 9.3 }],
    ["x != -2e-3", { op: "ne", value: -0.002 }],
    ["  +.5 < x <= 1 ", { op: "between", value: 0.5, max: 1, bounds: "(]" }],
    ["0<=x<1", { op: "between", value: 0, max: 1, bounds: "[)" }],
    ["-1<x<0", { op: "between", value: -1, max: 0, bounds: "()" }],
    ["1<=x<=1", { op: "between", value: 1, max: 1 }],
    ["x=null", { op: "missing" }],
    ["x!=null", { op: "present" }],
    ["0.00057<x<=1.5", { op: "between", value: 0.57, max: 1500, bounds: "(]" }, 3],
    ["x=57", { op: "eq", value: 0.57 }, -2],
    ["x>5e-327", { op: "gt", value: Number.MIN_VALUE }, 3],
  ]) {
    assert.deepEqual(parseNumericExpression(text, power), expected);
    assert.deepEqual(parseNumericExpression(formatNumericExpression(expected, power), power), expected);
  }
  for (const text of ["x>", "x=NaN", "x=Infinity", "x>1e500", "x<1e-500", "x<null", "2<x<=1", "x=1+2", "0<x>1", "x!=null || true", "x>1 2"]) {
    assert.equal(parseNumericExpression(text), undefined, text);
  }
});

test("local filter choices derive from currently visible rows before and after Home initialization", () => {
  const root = document.getElementById("root");
  const columns = [
    { key: "name", label: "Job", filterable: true, value: row => row.name },
    { key: "status", label: "Status", filterable: true, value: row => row.status },
    { key: "tags", label: "Tags", filterable: true, value: row => row.tags, filterValues: row => row.tags },
  ];
  const rows = [
    { name: "job-2", status: "completed", tags: ["shared", "second"] },
    { name: "job-1", status: "unfinished", tags: ["shared", "first"] },
  ];
  const choices = key => [...root.querySelectorAll(`[data-filter-key="${key}"]`)].map(input => input.value);
  function render() {
    root.innerHTML = tables.renderDataTable({ tableId: "local", columns, rows: rows.slice(0, 1) });
    assert.deepEqual(choices("name"), ["job-2"]);
    assert.deepEqual(choices("status"), ["completed"]);
    assert.deepEqual(choices("tags"), ["second", "shared"]);
  }
  render();
  let catalogCalls = 0;
  tables.configureDataTable("leaderboard", { filterOptions: () => { catalogCalls++; return ["server-page-2"]; } });
  render();
  assert.equal(catalogCalls, 0);
  root.innerHTML = tables.renderDataTable({ tableId: "leaderboard", columns: [columns[0]], rows });
  assert.deepEqual(choices("name"), ["server-page-2"]);
  assert.equal(catalogCalls, 1);
});

test("local filters narrow options to visible rows, retain active selections, and clear through Apply", () => {
  const root = document.getElementById("root");
  const columns = [
    { key: "status", label: "Status", filterable: true, value: row => row.status },
    { key: "tags", label: "Tags", filterable: true, value: row => row.tags, filterValues: row => row.tags },
  ];
  const allRows = [
    { status: "completed", tags: ["shared", "second"] },
    { status: "unfinished", tags: ["shared", "first"] },
  ];
  let visibleSource = allRows;
  const choices = key => [...root.querySelectorAll(`[data-filter-key="${key}"]`)].map(input => input.value);
  function render() {
    const rows = tables.applyDataTableControls("drafts", visibleSource, columns);
    root.innerHTML = tables.renderDataTable({ tableId: "drafts", columns, rows });
    tables.bindDataTableControls(root, { tableId: "drafts", columns, rows, onChange: render });
    assert.equal(root.querySelector(".filter-menu").hasAttribute("popover"), false, "unsupported Popover uses the absolute-position fallback");
  }
  render();
  assert.deepEqual(choices("status"), ["completed", "unfinished"]);
  assert.deepEqual(choices("tags"), ["first", "second", "shared"]);
  const input = root.querySelector('input[data-filter-key="status"][value="completed"]');
  assert.ok(input);
  input.click();
  assert.equal(root.querySelectorAll("tbody tr").length, 2);
  root.querySelector('[data-filter-apply="status"]').click();
  assert.equal(root.querySelectorAll("tbody tr").length, 1);
  assert.deepEqual(choices("status"), ["completed"]);
  assert.deepEqual(choices("tags"), ["second", "shared"]);

  // Active selection stays clearable even when another condition hides every row.
  visibleSource = [];
  render();
  assert.deepEqual(choices("status"), ["completed"]);
  assert.equal(root.querySelector('input[data-filter-key="status"][value="completed"]').checked, true);
  assert.deepEqual(choices("tags"), []);

  visibleSource = allRows;
  render();
  root.querySelector('[data-filter-clear="status"]').click();
  assert.equal(root.querySelectorAll("tbody tr").length, 1);
  root.querySelector('[data-filter-apply="status"]').click();
  assert.equal(root.querySelectorAll("tbody tr").length, 2);
  assert.deepEqual(choices("status"), ["completed", "unfinished"]);
  assert.deepEqual(choices("tags"), ["first", "second", "shared"]);
});
