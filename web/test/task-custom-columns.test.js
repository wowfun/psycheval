import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

const browser = installBrowserDom('<script type="application/json" id="peval-i18n">{}</script><script type="application/json" id="peval-render-options">{"mode":"serve","role":"admin","workspace_id":"ws-test"}</script>');
const custom = await import("../../src/psycheval/assets/web/modules/task-custom-columns.js");
test.after(() => browser.cleanup());

test("custom column key validation and canonical RFC 3986 encoding match backend rules", () => {
  for (const reserved of ["category", "difficulty", "source_case", "psycheval_scoring_items"]) {
    assert.throws(() => custom.validateCustomColumnKey(reserved), /reserved/i);
  }
  for (const invalid of ["", "   ", " lead", "trail ", "bad\nkey", "a".repeat(129)]) {
    assert.throws(() => custom.validateCustomColumnKey(invalid));
  }
  const cases = [
    ["qa_status", "meta:qa_status"],
    ["qa-v1.0_~", "meta:qa-v1.0_~"],
    ["qa status", "meta:qa%20status"],
    ["质检状态", "meta:%E8%B4%A8%E6%A3%80%E7%8A%B6%E6%80%81"],
    ["a!b(c)'d*", "meta:a%21b%28c%29%27d%2A"],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(custom.encodeCustomColumnKey(raw), expected);
    assert.equal(custom.isCustomColumnKey(expected), true);
    assert.equal(custom.decodeCustomColumnKey(expected), raw);
  }
  for (const bad of ["qa_status", "meta:", "meta:category", "meta:%61", "meta:%ZZ"]) {
    assert.equal(custom.isCustomColumnKey(bad), false);
    assert.equal(custom.decodeCustomColumnKey(bad), null);
  }
});

test("type inference and discovery merge task.toml keys with shared column definitions", () => {
  const rows = [
    { kind: "task", dataset: { id: "native", read_only: false }, task: { custom_metadata: { score_tier: 1, checked: true, tags_extra: ["a", "b"], complex: { nested: 1 } } } },
    { kind: "task", dataset: { id: "office", read_only: true }, task: { custom_metadata: { score_tier: 2, checked: false, note: "from-toml" } } },
  ];
  const inferred = new Map(custom.discoverCustomColumns(rows, []).map(col => [col.rawKey, col]));
  assert.equal(inferred.get("score_tier").type, "number");
  assert.equal(inferred.get("checked").type, "boolean");
  assert.equal(inferred.get("tags_extra").type, "list");
  assert.equal(inferred.get("complex").type, "readonly");
  assert.equal(inferred.get("note").type, "text");

  const discovered = custom.discoverCustomColumns(rows, [
    { key: "qa_status", type: "enum", options: ["OK", "POK", "NOK"] },
    { key: "note", type: "enum", options: ["from-toml", "other"] },
  ]);
  const byKey = new Map(discovered.map(col => [col.rawKey, col]));
  assert.equal(byKey.get("score_tier").type, "number");
  assert.equal(byKey.get("score_tier").hasWritableData, true);
  assert.equal(byKey.get("score_tier").hasReadOnlyData, true);
  assert.equal(byKey.get("qa_status").type, "enum");
  assert.equal(byKey.get("qa_status").hasData, false);
  assert.deepEqual(byKey.get("note").options, ["from-toml", "other"]);
});

test("Task and scoring-item columns with the same name have distinct labels and values", () => {
  const task = { custom_metadata: { quality: "task" }, scoring_items: [{ custom_metadata: { quality: "item" } }] };
  const row = { kind: "task", task, scoringItem: task.scoring_items[0] };
  const [taskColumn, itemColumn] = custom.discoverCustomColumns([row]);
  assert.deepEqual([taskColumn.label, itemColumn.label], ["quality", "quality · Scoring item"]);
  assert.deepEqual([taskColumn.key, itemColumn.key], ["meta:quality", "item-meta:quality"]);
  assert.equal(custom.customCellValue(row, taskColumn), "task");
  assert.equal(custom.customCellValue(row, itemColumn), "item");
});

test("discovery caps auto-discovered columns while preserving defined schemas and top populated keys", () => {
  const rows = [];
  for (let index = 0; index < 80; index += 1) {
    const key = `k_${String(index).padStart(3, "0")}`;
    rows.push({ kind: "task", dataset: { id: "native", read_only: false }, task: { custom_metadata: { [key]: "v" } } });
  }
  // Make k_079 populated across 3 rows so it beats single-row discovered keys.
  rows.push({ kind: "task", dataset: { id: "native", read_only: false }, task: { custom_metadata: { k_079: "v2" } } });
  rows.push({ kind: "task", dataset: { id: "native", read_only: false }, task: { custom_metadata: { k_079: "v3" } } });

  const discovered = custom.discoverCustomColumns(rows, [{ key: "explicit_empty", type: "text", options: [] }]);
  assert.equal(discovered.length, 65);
  assert.ok(discovered.some(col => col.rawKey === "explicit_empty"));
  assert.ok(discovered.some(col => col.rawKey === "k_079"));
  assert.ok(!discovered.some(col => col.rawKey === "k_078"));
});

test("parseCustomColumnInput validates all supported types, allows Cf chars, and reports value-specific errors", () => {
  assert.equal(custom.parseCustomColumnInput("text", "  "), null);
  assert.equal(custom.parseCustomColumnInput("text", "alice"), "alice");
  // Unicode Cf format characters (ZWJ emoji, soft hyphen, RTL mark) are allowed; Cc controls fail.
  for (const sample of ["👨‍👩‍👧‍👦", "soft\u00adhyphen", "rtl\u200ftext"]) {
    assert.equal(custom.validateCustomColumnKey(sample), sample);
    assert.equal(custom.parseCustomColumnInput("text", sample), sample);
    assert.deepEqual(custom.parseCustomColumnInput("list", sample), [sample]);
  }
  assert.throws(() => custom.parseCustomColumnInput("text", "bad\x00value"), /valid text without control characters/i);
  assert.throws(() => custom.parseCustomColumnInput("text", "x".repeat(16 * 1024 + 1)), /16 KiB/i);
  assert.throws(() => custom.parseCustomColumnInput("list", "x".repeat(257)), /256 UTF-8 bytes/i);
  assert.throws(
    () => custom.parseCustomColumnInput("list", Array.from({ length: 129 }, (_, i) => `item${i}`).join(",")),
    /128 list items/i,
  );
  assert.equal(custom.parseCustomColumnInput("number", "0"), 0);
  assert.equal(custom.parseCustomColumnInput("number", "-2.5"), -2.5);
  assert.equal(custom.parseCustomColumnInput("number", ""), null);
  assert.throws(() => custom.parseCustomColumnInput("number", "abc"));
  assert.equal(custom.parseCustomColumnInput("boolean", "true"), true);
  assert.equal(custom.parseCustomColumnInput("boolean", "false"), false);
  assert.equal(custom.parseCustomColumnInput("boolean", ""), null);
  assert.throws(() => custom.parseCustomColumnInput("boolean", "maybe"));
  assert.equal(custom.parseCustomColumnInput("enum", "OK", ["OK", "NOK"]), "OK");
  assert.equal(custom.parseCustomColumnInput("enum", "", ["OK", "NOK"]), null);
  assert.throws(() => custom.parseCustomColumnInput("enum", "BAD", ["OK", "NOK"]));
  assert.deepEqual(custom.parseCustomColumnInput("list", "不漏，不重, 不漏"), ["不漏", "不重"]);
  assert.equal(custom.parseCustomColumnInput("list", " , "), null);
});

test("creation checks for a column discovered while the form is open", async () => {
  const keys = new Set();
  const form = custom.openCustomColumnModal({
    keyExists: key => keys.has(key),
    scopeCounts: () => ({ visible: 1, selected: 0, readOnly: 0 }),
    onSubmit: () => assert.fail("Duplicate column was submitted"),
  }).querySelector("form");
  try {
    form.elements.key.value = "quality";
    keys.add(custom.encodeCustomColumnKey("quality"));
    form.requestSubmit();
    assert.equal(form.elements.key.getAttribute("aria-invalid"), "true");
  } finally {
    form.querySelector("[data-action-form-cancel]").click();
  }
});

test("declared empty columns retain their types and options across inventory refreshes", () => {
  const definitions = [
    { key: "qa", type: "enum", options: ["OK", "NOK"], annotator_editable: true },
    { key: "qa", granularity: "item", type: "text", options: [] },
  ];
  const [taskCol, itemCol] = custom.discoverCustomColumns([], definitions);
  assert.equal(taskCol.type, "enum");
  assert.deepEqual(taskCol.options, ["OK", "NOK"]);
  assert.equal(taskCol.defined, true);
  assert.equal(taskCol.annotatorEditable, true);
  assert.equal(itemCol.granularity, "item");
  assert.equal(itemCol.annotatorEditable, false);
});

test("custom column modal exposes annotator_editable in create and edit modes", async () => {
  const submitted = [];
  const createModal = custom.openCustomColumnModal({
    mode: "create",
    keyExists: () => false,
    scopeCounts: () => ({ visible: 1, selected: 0, readOnly: 0 }),
    onSubmit: payload => {
      submitted.push(payload);
      return true;
    },
  });
  const createForm = createModal.querySelector("form");
  const createCheckbox = createForm.querySelector('input[name="annotator_editable"]');
  assert.equal(createCheckbox.checked, false);
  createForm.elements.key.value = "qa_review";
  createCheckbox.checked = true;
  createForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].annotatorEditable, true);

  const editModal = custom.openCustomColumnModal({
    mode: "edit",
    column: { rawKey: "qa_review", type: "text", options: [], annotatorEditable: true },
    onSubmit: payload => {
      submitted.push(payload);
      return true;
    },
  });
  const editForm = editModal.querySelector("form");
  const editCheckbox = editForm.querySelector('input[name="annotator_editable"]');
  assert.equal(editCheckbox.checked, true);
  editCheckbox.checked = false;
  editForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(submitted.length, 2);
  assert.equal(submitted[1].annotatorEditable, false);
});

test("editing a Trial review column can retry a fill within the server limit", async () => {
  const submitted = [];
  const modal = custom.openCustomColumnModal({
    trial: true, mode: "edit",
    column: { rawKey: "review", granularity: "item", type: "text", options: [] },
    scopeCounts: level => {
      assert.equal(level, "item");
      return { visible: 3, selected: 1, limit: 2 };
    },
    onSubmit: payload => { submitted.push(payload); return true; },
  });
  const form = modal.querySelector("form");
  form.elements.default_value.value = "pending";
  form.elements.default_value.dispatchEvent(new window.Event("input", { bubbles: true }));
  form.elements.scope.value = "visible";
  form.requestSubmit();
  assert.equal(submitted.length, 0);
  assert.match(modal.textContent, /at most 2 targets/);
  form.elements.scope.value = "selected";
  form.requestSubmit();
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(submitted[0].scope, "selected");
  assert.equal(submitted[0].defaultValue, "pending");
});
