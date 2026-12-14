import { expect, test } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

async function startDrag(page, source) {
  const handle = source.locator("[data-table-fill-handle]");
  await handle.hover();
  expect(await handle.evaluate(node => getComputedStyle(node, "::before").content)).toBe('"+"');
  const box = await handle.boundingBox();
  const bounds = await source.boundingBox();
  expect(Math.abs(box.x + box.width - bounds.x - bounds.width)).toBeLessThan(2);
  expect(Math.abs(box.y + box.height - bounds.y - bounds.height)).toBeLessThan(2);
  await page.mouse.down();
  return box;
}

async function dragTo(page, source, target) {
  const handle = await startDrag(page, source);
  const box = await target.boundingBox();
  await page.mouse.move(handle.x + 6, box.y + box.height / 2, { steps: 5 });
  await expect(page.locator(".table-fill-preview")).toBeVisible();
}

test("Tasks fill uses visible order, cancels cleanly, confirms overwrites and scrolls", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1", PEVAL_E2E_TABLE_FILL: "1", PYTHONPATH: process.cwd() });
  const requests = [];
  const errors = [];
  page.on("request", request => {
    if (request.url().endsWith("/task-metadata-cells")) requests.push(request.postDataJSON());
  });
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setViewportSize({ width: 1500, height: 1100 });
    await page.goto(fixture.origin + "/datasets");
    const table = page.locator("[data-harbor-overview]");
    const rows = table.locator("tbody tr");
    const cell = (index, key = "meta:rank") => rows.nth(index).locator(`td[data-table-column-key="${key}"]`);
    await expect(rows).toHaveCount(17);
    await expect(page.locator("[data-harbor-add-column]")).toHaveCount(0);
    await expect(page.locator("[data-task-columns-control] [data-column-header-action]")).toHaveCount(1);
    await page.locator("[data-harbor-search]").fill("fill-");
    await expect(rows).toHaveCount(14);
    await table.locator('[data-table-sort="task"]').click();
    if (await cell(0, "task").innerText() !== "fill-00") await table.locator('[data-table-sort="task"]').click();
    await expect(cell(0)).toHaveText("5");
    await expect(cell(1).locator("[data-table-fill-handle]")).toHaveCount(0);
    await dragTo(page, cell(0), cell(2));
    await expect(page.locator(".table-fill-preview")).toContainText("7 · Fill 2");
    await expect(table.locator(".table-fill-target")).toHaveCount(2);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(page.locator(".table-fill-preview")).toHaveCount(0);
    await expect(page.locator('[data-sidebar-id="dataset-task"]')).toBeHidden();
    expect(requests).toHaveLength(0);
    await dragTo(page, cell(0), cell(2));
    await page.mouse.up();
    await expect(cell(1)).toHaveText("6");
    await expect(cell(2)).toHaveText("7");
    expect(requests).toHaveLength(1);
    expect(requests[0].groups.map(g => g.task)).toEqual(["fill-01", "fill-02"]);
    const dialogs = [];
    page.on("dialog", async dialog => {
      dialogs.push(dialog.message());
      if (dialogs.length === 1) await dialog.dismiss();
      else await dialog.accept();
    });
    await cell(3).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(page.locator(".table-fill-preview")).toContainText("Replace 2");
    await page.keyboard.press("Enter");
    await expect(cell(1)).toHaveText("6");
    expect(requests).toHaveLength(1);
    await dragTo(page, cell(3), cell(1));
    await page.mouse.up();
    await expect(cell(1)).toHaveText("88");
    expect(dialogs).toEqual(Array(2).fill("Fill 2 cells and replace 2 existing values?"));
    await dragTo(page, cell(0, "task"), cell(2, "task"));
    await page.mouse.up();
    expect(dialogs).toHaveLength(2);
    const wrap = table.locator(".table-wrap");
    await wrap.evaluate(node => { node.scrollTop = 0; });
    const handle = await startDrag(page, cell(0));
    const bottom = await wrap.evaluate(node => node.getBoundingClientRect().top + node.clientHeight);
    await page.mouse.move(handle.x + 4, bottom + 4);
    await expect.poll(() => wrap.evaluate(node => node.scrollTop)).toBeGreaterThan(20);
    await expect(page.locator(".table-fill-preview")).toContainText("18 ·");
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await expect(table.locator(".table-fill-target")).toHaveCount(0);
    await page.locator("[data-harbor-search]").fill("");
    await expect(rows).toHaveCount(17);
    const name = text => table.locator('td[data-table-column-key="task"]').filter({ hasText: text });
    await name("scored").scrollIntoViewIfNeeded();
    await dragTo(page, name("fill-13"), name("scored"));
    await expect(page.locator(".table-fill-preview")).toContainText("fill-14 · Fill 1 · Skip 1");
    await page.mouse.up();
    await expect(name("fill-14")).toHaveCount(1);
    await expect(name("scored")).toHaveCount(0);
    await expect(page.locator('[data-sidebar-id="dataset-task"]')).toBeHidden();
    expect(errors).toEqual([]);
  } finally { await stopFixture(fixture); }
});

test("ACP configuration fills multiple rows with one revisioned write", async ({ page, request }) => {
  const fixture = await startFixture();
  try {
    const url = fixture.origin + "/api/config";
    const config = await request.get(url);
    const agents = ["agent-009", "beta", "gamma"].map(id => ({ id, title: id, command: "synthetic", args: [] }));
    const response = await request.patch(url, { headers: { "If-Match": config.headers().etag, Origin: fixture.origin }, data: { acp_agents: agents } });
    expect(response.ok(), await response.text()).toBeTruthy();
    const writes = [];
    page.on("request", request => {
      if (request.url() === url && request.method() === "PATCH") writes.push(request.postDataJSON());
    });
    page.on("dialog", dialog => dialog.accept());
    await page.goto(fixture.origin + "/config");
    const ids = page.locator('[data-table-id="acp-agent-registry"] td[data-table-column-key="id"]');
    await expect(ids).toHaveText(agents.map(row => row.id));
    await dragTo(page, ids.first(), ids.last());
    await page.mouse.up();
    await expect(ids).toHaveText(["agent-009", "agent-010", "agent-011"]);
    expect(writes).toHaveLength(1);
    expect(writes[0].acp_agents.map(row => row.title)).toEqual(agents.map(row => row.title));
  } finally { await stopFixture(fixture); }
});

test("Leaderboard fill stays on the current page and preserves raw text", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = await startFixture({ PEVAL_E2E_LONG_TABLE: "1" });
  try {
    const url = fixture.origin + "/api/trial-columns";
    const response = await page.request.patch(url, {
      headers: { Origin: fixture.origin },
      data: { previous: null, column: { key: "Label", type: "text", granularity: "trial" } },
    });
    expect(response.ok(), await response.text()).toBeTruthy();
    const column = (await response.json()).trial_columns[0];
    await page.goto(fixture.origin);
    const table = page.locator("#leaderboard");
    const rows = table.locator("tbody tr[data-source-key]");
    const cells = rows.locator(`[data-table-column-key="trial:${column.id}"]`);
    await expect(rows.first()).toBeVisible();
    await page.evaluate(async () => {
      const { loadCatalogPage } = await import("/assets/peval/modules/serve-catalog.js");
      await loadCatalogPage({ page: 2, page_size: 3, sort: "task", direction: "desc" }, { force: true });
    });
    await expect(cells).toHaveCount(3);
    const targets = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.sourceKey));
    await cells.first().focus();
    await cells.first().press("Enter");
    const input = cells.first().locator("input");
    await input.fill("001");
    await input.press("Enter");
    await expect(cells.first()).toHaveText("001");
    const box = await startDrag(page, cells.first());
    const bottom = await cells.last().evaluate(node => node.getBoundingClientRect().bottom);
    await page.mouse.move(box.x + 5, bottom + 40);
    await expect(page.locator(".table-fill-preview")).toContainText("001 · Fill 2");
    await page.evaluate(async () => {
      const { loadCatalogPage } = await import("/assets/peval/modules/serve-catalog.js");
      await loadCatalogPage({}, { force: true, preserveInteractive: true });
    });
    await expect(table.locator(".table-fill-target")).toHaveCount(2);
    const saved = page.waitForResponse(response => response.url() === url + "/cells");
    await page.mouse.up();
    const batch = await saved;
    expect(batch.ok(), await batch.text()).toBeTruthy();
    expect(batch.request().postDataJSON().groups.map(group => group.source)).toEqual(targets.slice(1));
    await expect(cells).toHaveText(["001", "001", "001"]);
    const catalog = await (await page.request.get(fixture.origin + "/api/catalog")).json();
    expect(catalog.items.filter(row => row.trial_values[column.id] === "001")).toHaveLength(3);
    // Categories are hidden until the catalog has a value for this column.
    const seed = await page.request.patch(fixture.origin + "/api/sources/" + encodeURIComponent(targets[0]), {
      headers: { Origin: fixture.origin }, data: { category: "shared" },
    });
    expect(seed.ok(), await seed.text()).toBeTruthy();
    await page.evaluate(async () => {
      const { loadCatalogPage } = await import("/assets/peval/modules/serve-catalog.js");
      await loadCatalogPage({}, { force: true });
    });
    const categories = rows.locator('[data-table-column-key="source_category"]');
    await expect(categories.first()).toHaveText("shared");
    const filled = page.waitForResponse(response => response.url() === fixture.origin + "/api/source-cells", { timeout: 10000 });
    await dragTo(page, categories.first(), categories.last());
    await page.mouse.up();
    const sourceBatch = await filled;
    expect(sourceBatch.ok(), await sourceBatch.text()).toBeTruthy();
    expect(sourceBatch.request().postDataJSON().items.map(item => item.source)).toEqual(targets.slice(1));
    await expect(categories).toHaveText(["shared", "shared", "shared"]);
    await expect(page.locator("#detail-sidebar")).toBeHidden();
  } finally { await stopFixture(fixture); }
});

test("Saved View fills preserve Markdown and stop on concurrent changes", async ({ page }) => {
  test.setTimeout(90000);
  const fixture = await startFixture();
  try {
    const notes = "**first**\n\n  second line";
    const endpoint = fixture.origin + "/api/views/";
    const headers = { Origin: fixture.origin };
    for (const name of ["View09", "X", "Y"]) {
      const response = await page.request.put(endpoint + name, {
        headers, data: { filters: {}, group_by: ["agent"], notes: name === "View09" ? notes : "" },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
    }
    const dialogs = [];
    page.on("dialog", dialog => { dialogs.push(dialog.message()); return dialog.accept(); });
    await page.goto(fixture.origin);
    const table = page.locator('[data-table-id="workspace-views"]');
    const cells = table.locator('[data-table-column-key="notes"]');
    await expect(cells).toHaveCount(3);
    await dragTo(page, cells.first(), cells.last());
    const external = await page.request.patch(endpoint + "Y", { headers, data: { field: "notes", value: "other client" } });
    expect(external.ok()).toBeTruthy();
    await page.mouse.up();
    await expect.poll(() => dialogs.join(" ")).toContain("1 saved, 1 failed, 0 unattempted");
    const saved = await (await page.request.get(fixture.origin + "/api/views")).json();
    expect(saved.find(view => view.name === "X").notes).toBe(notes);
    expect(saved.find(view => view.name === "Y").notes).toBe("other client");
    await expect(cells.last()).toHaveText("other client");
    const names = table.locator('[data-table-column-key="name"]');
    await dragTo(page, names.first(), names.last());
    await page.mouse.up();
    await expect(names).toHaveText(["View09", "View10", "View11"]);
  } finally { await stopFixture(fixture); }
});
