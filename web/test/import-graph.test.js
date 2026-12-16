import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const WEB_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../src/psycheval/assets/web");
const STATIC_IMPORT = /^import(?:[\s\S]*?from\s*)?["']([^"']+)["'];/gm;

function staticGraph(entry) {
  const seen = new Set();
  const visit = path => {
    const resolved = resolve(path);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    const source = readFileSync(resolved, "utf8");
    for (const match of source.matchAll(STATIC_IMPORT)) {
      if (match[1].startsWith(".")) visit(resolve(dirname(resolved), match[1]));
    }
  };
  visit(resolve(WEB_ROOT, entry));
  return new Set([...seen].map(path => relative(WEB_ROOT, path).split(sep).join("/")));
}

test("the static entry graph contains only the Workspace kernel", () => {
  assert.deepEqual([...staticGraph("main.js")].sort(), [
    "app/browser-platform.js",
    "app/catalog-sort.js",
    "app/disclosures.js",
    "app/metric-contract.js",
    "app/numeric-condition.js",
    "app/render-options.js",
    "app/workspace-app.js",
    "app/workspace-location.js",
    "app/workspace-runtime.js",
    "app/workspace-view-contract.js",
    "main.js",
  ]);
});

test("non-Home pages cannot pull Home runtime or sibling page implementations", () => {
  for (const page of ["datasets", "reports", "config"]) {
    const graph = staticGraph(`pages/${page}-page.js`);
    assert.equal(graph.has("modules/runtime.js"), false, page);
    assert.equal(graph.has("modules/home-controls.js"), false, page);
    assert.equal(graph.has("modules/workspace-reports.js"), false, page);
    assert.equal(
      [...graph].some(path => path.startsWith("pages/") && path !== `pages/${page}-page.js`),
      false,
      page,
    );
  }
});

test("lightweight shared seams do not import the Home runtime", () => {
  for (const module of [
    "modules/shared.js",
    "modules/http.js",
    "modules/data-tables.js",
    "modules/report-store.js",
    "modules/report-sidebar.js",
    "modules/sidebar.js",
    "app/home-detail-controller.js",
  ]) {
    assert.equal(staticGraph(module).has("modules/runtime.js"), false, module);
  }
});

test("global-shell does not statically import the Copilot runtime", () => {
  const graph = staticGraph("modules/global-shell.js");
  assert.equal(graph.has("modules/acp-client.js"), false);
  assert.equal([...graph].some(path => path.startsWith("vendor/pretty-aui/")), false);
});

test("Copilot ships only its connected recipes and omits trajectory and HTTP dependencies", () => {
  const graph = staticGraph("modules/acp-client.js");
  assert.ok(graph.has("ui/chat-panel.js"));
  for (const file of readdirSync(resolve(WEB_ROOT, "ui")).filter(file => file.endsWith(".js"))) {
    assert.ok(graph.has(`ui/${file}`), file);
  }
  for (const path of ["styles/workbench.css", "styles/trajectory.css", "styles/segmented-control.css", "vendor/pretty-aui/session/trajectory.js", "vendor/pretty-aui/acp/http.js"]) {
    assert.equal(existsSync(resolve(WEB_ROOT, path)), false, path);
  }
});

const vendorScript = fileURLToPath(new URL("../../scripts/vendor-pretty-aui.mjs", import.meta.url));

test("installed Copilot recipes and runtime match the pinned sync without an upstream checkout", () => {
  const result = spawnSync(process.execPath, [vendorScript, "--check-installed"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
});

test("vendor sync rejects a modified CLI before execution", t => {
  const dir = mkdtempSync(resolve(tmpdir(), "peval-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["bin", "dist"]) mkdirSync(resolve(dir, name));
  const pin = JSON.parse(readFileSync(new URL("../../scripts/pretty-aui.lock.json", import.meta.url)));
  assert.match(pin.sha256, /^[a-f0-9]{64}$/);
  writeFileSync(resolve(dir, "package.json"), JSON.stringify({ name: "pretty-aui", version: pin.version }));
  for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) writeFileSync(resolve(dir, name), "");
  const cli = resolve(dir, "bin/pretty-aui.mjs");
  writeFileSync(cli, 'throw new Error("CLI executed")');
  const result = spawnSync(process.execPath, [vendorScript, cli, "--check"], {encoding: "utf8"});
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /SHA-256 mismatch/);
  assert.doesNotMatch(result.stderr, /CLI executed/);
});
