import assert from "node:assert/strict";
import test from "node:test";

import {
  BROWSER_VIEW_LIMIT,
  browserViewStorageKey,
  createWorkspaceViewRepository,
} from "../../src/psycheval/assets/web/modules/workspace-view-repository.js";

function memoryStorage(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  };
}

function view(name, overrides = {}) {
  return {
    name,
    filters: { state: "active", tags: ["keep"], ...overrides.filters },
    group_by: overrides.group_by || ["agent"],
    notes: overrides.notes || "",
  };
}

test("stored browser filters normalize blanks without rewriting retained definitions", async () => {
  const key = browserViewStorageKey("workspace-a");
  const retained = JSON.stringify({ version: 2, views: [view("Legacy", { filters: { tags: [" keep ", "", "  ", "keep"] } })] });
  const storage = memoryStorage({ [key]: retained });
  const repository = createWorkspaceViewRepository({ workspaceId: "workspace-a", storage, request: async () => [] });
  assert.deepEqual((await repository.refresh())[0].filters.tags, ["keep"]);
  assert.equal(storage.entries.get(key), retained);
  await assert.rejects(repository.save(view("Invalid", { filters: { tags: ["a\0b"] } }), { location: "browser" }), /NUL/);
});

test("migrates scalar browser grouping once and preserves stored notes and conditions", async () => {
  const key = browserViewStorageKey("old");
  const views = ["model", "overall"].map(group_by => view(group_by, { group_by, notes: "retained", filters: { tags: [" keep "] } }));
  const storage = memoryStorage({ [key]: JSON.stringify({ version: 1, views }) });
  const repository = createWorkspaceViewRepository({ workspaceId: "old", storage, request: async () => [] });
  assert.deepEqual((await repository.refresh()).map(item => item.group_by), [["model"], []]);
  const migrated = storage.entries.get(key);
  assert.deepEqual(JSON.parse(migrated).views, views.map((item, index) => ({ ...item, group_by: index ? [] : ["model"] })));
  await repository.refresh();
  assert.equal(storage.entries.get(key), migrated);
  const readonly = memoryStorage({ [key]: JSON.stringify({ version: 1, views }) });
  readonly.setItem = () => { throw new Error("Quota exceeded"); };
  const reader = createWorkspaceViewRepository({ workspaceId: "old", storage: readonly, request: async () => [] });
  assert.deepEqual(await reader.refresh(), await repository.refresh());
});

test("browser views are versioned, workspace-scoped, and survive repository recreation", async () => {
  const storage = memoryStorage();
  const request = async () => [];
  const first = createWorkspaceViewRepository({ workspaceId: "workspace-a", storage, request });
  await first.refresh();
  await first.save(view("Local", { group_by: ["task", "model"] }), { location: "browser" });

  assert.deepEqual(JSON.parse(storage.entries.get(browserViewStorageKey("workspace-a"))), {
    version: 2,
    views: [{ name: "Local", filters: { tags: ["keep"] }, group_by: ["task", "model"], notes: "" }],
  });
  const reopened = createWorkspaceViewRepository({ workspaceId: "workspace-a", storage, request });
  assert.deepEqual((await reopened.refresh()).map(item => [item.id, item.group_by]), [["browser:Local", ["task", "model"]]]);
  const isolated = createWorkspaceViewRepository({ workspaceId: "workspace-b", storage, request });
  assert.deepEqual(await isolated.refresh(), []);
});

test("server views hide exact-name browser views without deleting them", async () => {
  const key = browserViewStorageKey("workspace-a");
  const storage = memoryStorage({
    [key]: JSON.stringify({ version: 2, views: [view("Shared"), view("Visible")] }),
  });
  let serverViews = [view("Shared", { notes: "server" })];
  const repository = createWorkspaceViewRepository({
    workspaceId: "workspace-a",
    storage,
    request: async () => serverViews,
  });

  assert.deepEqual((await repository.refresh()).map(item => item.id), ["server:Shared", "browser:Visible"]);
  assert.throws(
    () => repository.queryPayload(["browser:Shared"]),
    /not available/,
  );
  serverViews = [];
  assert.deepEqual((await repository.refresh()).map(item => item.id), ["browser:Shared", "browser:Visible"]);
  assert.equal(JSON.parse(storage.entries.get(key)).views.length, 2);
});

test("query payload keeps server names separate from normalized browser definitions", async () => {
  const storage = memoryStorage();
  const repository = createWorkspaceViewRepository({
    workspaceId: "workspace-a",
    storage,
    request: async () => [view("Server")],
  });
  await repository.refresh();
  await repository.save(view("Browser", { filters: { state: "all", tags: ["a", "a"] }, notes: "memo" }), { location: "browser" });

  assert.deepEqual(repository.queryPayload(["server:Server", "browser:Browser"]), {
    views: ["Server"],
    browser_views: [{
      name: "Browser",
      filters: { state: "all", tags: ["a"] },
      group_by: ["agent"],
      notes: "memo",
    }],
  });
});

test("storage failures never leave a successful in-memory mutation", async () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw new Error("quota exceeded"); };
  const repository = createWorkspaceViewRepository({
    workspaceId: "workspace-a",
    storage,
    request: async () => [],
  });
  await repository.refresh();

  await assert.rejects(
    repository.save(view("Unsaved"), { location: "browser" }),
    /quota exceeded/,
  );
  assert.deepEqual(repository.list(), []);
});

test("browser limits and corrupt storage fail explicitly", async () => {
  const tooMany = Array.from({ length: BROWSER_VIEW_LIMIT + 1 }, (_, index) => view(`View ${index}`));
  const invalid = createWorkspaceViewRepository({
    workspaceId: "workspace-a",
    storage: memoryStorage({
      [browserViewStorageKey("workspace-a")]: JSON.stringify({ version: 2, views: tooMany }),
    }),
    request: async () => [],
  });
  await assert.rejects(invalid.refresh(), /at most 100/);

  const corrupt = createWorkspaceViewRepository({
    workspaceId: "workspace-b",
    storage: memoryStorage({ [browserViewStorageKey("workspace-b")]: "not-json" }),
    request: async () => [],
  });
  await assert.rejects(corrupt.refresh(), /could not be read/);
  await assert.rejects(
    corrupt.save(view("Must not overwrite"), { location: "browser" }),
    /must be read successfully/,
  );
});

test("delete sends one atomic server batch before committing browser changes", async () => {
  const calls = [];
  const storage = memoryStorage();
  const repository = createWorkspaceViewRepository({
    workspaceId: "workspace-a",
    storage,
    request: async (path, options = {}) => {
      calls.push([path, options.body]);
      if (path === "/api/views") return [view("Server A"), view("Server B")];
      if (path === "/api/view-deletion-operations") {
        return { id: "delete-op", kind: "view-delete", state: "queued", completed: 0, total: 1, successes: [], failures: [] };
      }
      if (path === "/api/operations/delete-op") {
        return { id: "delete-op", kind: "view-delete", state: "failed", completed: 1, total: 1, successes: [], failures: [{ index: 0, error: "batch failed" }] };
      }
      return {};
    },
  });
  await repository.refresh();
  await repository.save(view("Browser"), { location: "browser" });

  await assert.rejects(
    repository.delete(["server:Server A", "server:Server B", "browser:Browser"]),
    /batch failed/,
  );
  assert.deepEqual(repository.list().map(item => item.id), ["browser:Browser", "server:Server A", "server:Server B"]);
  assert.deepEqual(calls.slice(-2), [
    ["/api/view-deletion-operations", { names: ["Server A", "Server B"] }],
    ["/api/operations/delete-op", undefined],
  ]);
});

test("a browser fill rejects a target changed by another tab without losing the other edit", async () => {
  const storage = memoryStorage();
  const open = () => createWorkspaceViewRepository({ workspaceId: "fill", storage, request: async () => [] });
  const first = open(), other = open();
  await first.refresh();
  const original = view("Local");
  const row = await first.save(original);
  await other.refresh();
  await other.update(row.id, { field: "notes", value: "recent" });
  const stale = await first.fill("notes", [{ ...row, value: "stale", previous: original.notes }]);
  assert.match(stale.error, /changed/);
  const result = await first.fill("configuration", [{ ...row, previous: original, value: view("Local", { filters: { tags: ["filled"] } }) }]);
  assert.deepEqual(result.saved, [row.id]);
  const [saved] = await first.refresh();
  assert.equal(saved.notes, "recent");
  assert.deepEqual(saved.filters.tags, ["filled"]);
});
