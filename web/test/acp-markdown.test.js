import assert from "node:assert/strict";
import test from "node:test";
import { installBrowserDom } from "./support/browser.js";

test("a frame renders the final list once and preserves code and table deltas", async () => {
  const browser = installBrowserDom("<article></article>");
  try {
    const { createMarkdownDomView } = await import("../../src/psycheval/assets/web/ui/code-block.js");
    const host = document.querySelector("article");
    const view = createMarkdownDomView({ container: host });
    const create = document.createElement.bind(document);
    let rowsBuilt = 0;
    document.createElement = (...args) => {
      if (args[0] === "li") rowsBuilt++;
      return create(...args);
    };
    const list = Array.from({ length: 300 }, (_, i) => `- [${i ? " " : "x"}] **Task ${i}**`).join("\n");
    const start = `${list}\n\n\`\`\`js\nfirst\n`;
    view.updateText(start, false, 1);
    const code = host.querySelector("pre code");
    view.updateText(start + "second\n```\n\nA | B\n---|---\nx | y\nz | w", true, 1);
    assert.equal(rowsBuilt, 300);
    assert.equal(host.querySelectorAll("li").length, 300);
    const [done, open] = host.querySelectorAll('li input[type="checkbox"]');
    assert.equal(done.checked, true);
    assert.equal(done.disabled, true);
    assert.equal(open.checked, false);
    assert.equal(open.getAttribute("aria-label"), "Task 1");
    assert.equal(host.querySelector("pre code"), code);
    assert.equal(code.textContent, "first\nsecond\n");
    assert.deepEqual([...host.querySelectorAll("tbody td")].map(cell => cell.textContent), ["x", "y", "z", "w"]);
  } finally { browser.cleanup(); }
});

test("cross-frame streaming lists patch incrementally without rebuilding earlier items", async () => {
  const browser = installBrowserDom("<article></article>");
  try {
    const { createMarkdownDomView } = await import("../../src/psycheval/assets/web/ui/code-block.js");
    const host = document.querySelector("article");
    const view = createMarkdownDomView({ container: host });
    const create = document.createElement.bind(document);
    let rowsBuilt = 0;
    document.createElement = (...args) => {
      if (args[0] === "li") rowsBuilt++;
      return create(...args);
    };
    const items = Array.from({ length: 300 }, (_, i) => `- Item ${i}`);
    let text = "";
    let firstLi = null;
    for (let i = 0; i < items.length; i += 10) {
      text += (text ? "\n" : "") + items.slice(i, i + 10).join("\n");
      view.updateText(text, i + 10 >= items.length, 1);
      if (!firstLi) firstLi = host.querySelector("li");
    }
    assert.equal(host.querySelectorAll("li").length, 300);
    assert.equal(host.querySelector("li"), firstLi);
    assert.ok(rowsBuilt <= 350, `expected linear li creation, got ${rowsBuilt}`);
  } finally { browser.cleanup(); }
});
