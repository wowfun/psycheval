import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

for (const locale of ["en", "zh-CN"]) {
  test(`Tasks custom columns (${locale}): create, persist to task.toml, reload, filter, summary, export, delete`, async ({ page, browser }, testInfo) => {
    test.setTimeout(90_000);
    const fixture = await startFixture({
      PEVAL_E2E_TASK_SCORING: "1",
      PEVAL_E2E_LOCALE: locale,
      PYTHONPATH: process.cwd(),
    });
    const observer = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.goto(`${fixture.origin}/datasets`);
      const table = page.locator("[data-harbor-overview]");
      const rows = table.locator("tbody tr");
      const row = name => rows.filter({ has: page.locator('td[data-table-column-key="task"]', { hasText: new RegExp(`^${name}$`) }) });
      const cell = (name, key) => row(name).locator(`td[data-table-column-key="${key}"]`);
      const summary = page.locator("[data-task-summary]");
      const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
      const columnsHost = page.locator("[data-task-columns-control]");

      await expect(rows).toHaveCount(3);

      await observer.goto(`${fixture.origin}/datasets`);
      const observedTable = observer.locator("[data-harbor-overview]");
      const observedCount = observer.locator("[data-task-columns-control] summary");
      await expect(observedTable.locator("tbody tr")).toHaveCount(3);
      const initialCount = await observedCount.innerText();
      await observedCount.click();
      const observerSearch = observer.locator('[data-task-columns-control] [data-column-search]');
      await observerSearch.fill('qa_status');

      // 1. Create an Enum column "qa_status" with empty default via Tasks Columns control.
      await columnsHost.locator(".column-control > summary").click();
      await columnsHost.locator("[data-column-header-action]").click();
      const modal = page.locator('[data-custom-column-form="create"]');
      await expect(modal).toBeVisible();
      await modal.locator('input[name="key"]').fill("qa_status");
      await modal.locator('select[name="type"]').selectOption("enum");
      await modal.locator('textarea[name="options"]').fill("OK\nPOK\nNOK");
      await modal.locator('button[type="submit"]').click();
      await expect(modal).toHaveCount(0);

      await expect(table.locator('th[data-table-column="meta:qa_status"]')).toBeVisible();
      await expect(cell("scored", "meta:qa_status")).toHaveText("");

      await expect(observedTable.locator('th[data-table-column="meta:qa_status"]')).toBeVisible({ timeout: 12_000 });
      await expect(observedCount).not.toHaveText(initialCount);
      await expect(observerSearch).toBeFocused();
      await expect(observerSearch).toHaveValue('qa_status');
      await observedCount.click();
      const observedCell = observedTable.locator('td[data-table-column-key="meta:qa_status"].table-cell-editable').first();
      await observedCell.dblclick();
      await expect(observedCell.locator("select option")).toContainText(["OK", "POK", "NOK"]);
      await observedCell.locator("select").press("Escape");

      // 2. Inline-edit native Task cell -> persists to task.toml; WorkBuddy cell stays read-only.
      await cell("office-one", "meta:qa_status").dblclick();
      await expect(cell("office-one", "meta:qa_status").locator(".table-cell-editor-control")).toHaveCount(0);

      await cell("scored", "meta:qa_status").dblclick();
      const select = cell("scored", "meta:qa_status").locator("select.table-cell-editor-control");
      await expect(select).toBeVisible();
      await select.selectOption("OK");
      await select.press("Enter");
      await expect(cell("scored", "meta:qa_status")).toHaveText("OK");

      // Single-click custom column cell opens task.toml showing persisted [metadata].qa_status = "OK".
      await cell("scored", "meta:qa_status").click();
      await expect(sidebar.locator("[data-harbor-editor-path]")).toHaveText("task.toml");
      await expect(sidebar.locator("[data-harbor-editor]")).toHaveValue(/qa_status\s*=\s*"OK"/);
      await sidebar.locator("[data-sidebar-close]").click();

      // 3. Create a Number column "priority" with default value 2 -> batch-writes native tasks only.
      await columnsHost.locator(".column-control > summary").click();
      await columnsHost.locator("[data-column-header-action]").click();
      const numModal = page.locator('[data-custom-column-form="create"]');
      await numModal.locator('input[name="key"]').fill("priority");
      await numModal.locator('select[name="type"]').selectOption("number");
      await numModal.locator('input[name="default_value"]').fill("2");
      await expect(numModal.locator("[data-custom-readonly-hint]")).toBeVisible();
      await numModal.locator('button[type="submit"]').click();
      await expect(numModal).toHaveCount(0);
      await expect(cell("scored", "meta:priority")).toHaveText("2");
      await expect(cell("empty", "meta:priority")).toHaveText("2");
      await expect(cell("office-one", "meta:priority")).toHaveText("");

      // 4. Reload page -> values read from task.toml AND enum dropdown schema preserved.
      await page.reload();
      await expect(cell("scored", "meta:qa_status")).toHaveText("OK");
      await expect(cell("scored", "meta:priority")).toHaveText("2");
      await cell("empty", "meta:qa_status").dblclick();
      const reloadedSelect = cell("empty", "meta:qa_status").locator("select.table-cell-editor-control");
      await expect(reloadedSelect.locator("option")).toHaveText([locale === "en" ? "Unset" : "未设置", "OK", "POK", "NOK"]);
      await reloadedSelect.selectOption("POK");
      await reloadedSelect.press("Enter");
      await expect(cell("empty", "meta:qa_status")).toHaveText("POK");

      // 5. Filter by custom column, group in Task Summary, and export JSON + Excel.
      const qaFilter = table.locator('[data-filter-menu="meta:qa_status"]');
      await qaFilter.locator("summary").click();
      await qaFilter.locator('input[value="OK"]').check();
      await qaFilter.locator("[data-filter-apply]").click();
      await expect(rows).toHaveCount(1);
      await expect(cell("scored", "meta:qa_status")).toHaveText("OK");
      await qaFilter.locator("summary").click();
      await qaFilter.locator("[data-filter-clear]").click();
      await qaFilter.locator("[data-filter-apply]").click();
      await expect(rows).toHaveCount(3);

      await summary.locator('[data-task-summary-group="meta:qa_status"]').click();
      await summary.locator("[data-task-summary-toggle]").click();
      await expect(summary.locator('td[data-table-column-key="group"]')).toHaveText(["POK", "OK", locale === "en" ? "Unset" : "未设置"]);

      const metrics = summary.locator(".summary-metric-control");
      await metrics.locator("summary").click();
      await expect(metrics.locator("[data-metric-id]:checked")).toHaveCount(4);
      await metrics.locator('[data-metric-id="meta:priority"]').check();
      await metrics.locator('[data-metric-id="meta:qa_status"]').check();
      await metrics.locator("[data-metric-apply]").click();
      await expect(summary.locator('td[data-table-column-key="meta:priority/number"]')).toHaveText(["2", "2", "-"]);
      await expect(summary.locator('td[data-table-column-key="meta:qa_status/enum/OK"]')).toHaveText(["0", "1", "0"]);
      await page.reload();
      await expect(summary.locator('td[data-table-column-key="meta:qa_status/enum/OK"]')).toHaveText(["0", "1", "0"]);

      await page.locator("[data-task-scoring-actions] summary").click();
      const jsonDownload = page.waitForEvent("download");
      await page.locator('[data-task-export="json"]').click();
      const exported = JSON.parse(await readFile(await (await jsonDownload).path(), "utf8"));
      expect(exported.find(item => item.task === "scored")["meta:qa_status"]).toBe("OK");
      expect(exported.find(item => item.task === "scored")["meta:priority"]).toBe(2);

      await page.locator("[data-task-scoring-actions] summary").click();
      const xlsxDownload = page.waitForEvent("download");
      await page.locator('[data-task-export="xlsx"]').click();
      expect((await readFile(await (await xlsxDownload).path())).subarray(0, 2).toString()).toBe("PK");

      // 6. Responsive mobile check.
      await page.screenshot({ path: testInfo.outputPath(`custom-columns-${locale}-desktop.png`) });
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`custom-columns-${locale}-mobile.png`) });
      await page.setViewportSize({ width: 1440, height: 900 });

      // 7. Delete custom column "priority" from Columns control -> removes from task.toml.
      page.once("dialog", dialog => dialog.accept());
      await columnsHost.locator(".column-control > summary").click();
      await columnsHost.locator('[data-column-action="delete"][data-column-action-target="meta:priority"]').click();
      await expect(table.locator('th[data-table-column="meta:priority"]')).toHaveCount(0);
      await page.reload();
      await expect(table.locator('th[data-table-column="meta:priority"]')).toHaveCount(0);

      expect(errors).toEqual([]);
    } finally {
      await observer.close();
      await stopFixture(fixture);
    }
  });
}

test("Tasks custom columns (guest): auto-discovers persisted values read-only without edit or creation controls", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const fixture = await startFixture({
    PEVAL_E2E_TASK_SCORING: "1",
    PEVAL_E2E_PASSWORD: "secret",
    PYTHONPATH: process.cwd(),
  });
  let guestContext;
  try {
    const headers = { Origin: fixture.origin };
    const login = await page.request.post(`${fixture.origin}/api/session`, {
      headers,
      data: { password: "secret" },
    });
    expect(login.ok()).toBeTruthy();

    // Wait for inventory, then persist two custom metadata keys as admin.
    await expect.poll(async () => (await (await page.request.get(`${fixture.origin}/api/collections/datasets/status`)).json()).checking).toBe(false);
    const inv = await (await page.request.get(`${fixture.origin}/api/collections/datasets`)).json();
    const scored = inv.datasets.find(ds => ds.id === "native").tasks.find(t => t.directory === "scored");
    const patch1 = await page.request.patch(`${fixture.origin}/api/harbor/datasets/native/tasks/scored/metadata`, {
      headers: { ...headers, "If-Match": `"${scored.revision}"` },
      data: { key: "qa_status", value: "OK" },
    });
    expect(patch1.status()).toBe(202);
    const op1 = await patch1.json();
    await expect.poll(async () => (await (await page.request.get(`${fixture.origin}/api/operations/${op1.id}`)).json()).state).toBe("succeeded");

    const patch2 = await page.request.patch(`${fixture.origin}/api/harbor/datasets/native/tasks/scored/metadata`, {
      headers: { ...headers, "If-Match": patch1.headers().etag },
      data: { key: "priority", value: 2 },
    });
    expect(patch2.status()).toBe(202);
    const op2 = await patch2.json();
    await expect.poll(async () => (await (await page.request.get(`${fixture.origin}/api/operations/${op2.id}`)).json()).state).toBe("succeeded");
    await expect.poll(async () => (await (await page.request.get(`${fixture.origin}/api/collections/datasets/status`)).json()).checking).toBe(false);

    // Open unauthenticated guest context.
    guestContext = await browser.newContext();
    const guest = await guestContext.newPage();
    const errors = [];
    guest.on("pageerror", error => errors.push(error.message));

    await guest.goto(`${fixture.origin}/datasets`);
    const table = guest.locator("[data-harbor-overview]");
    const rows = table.locator("tbody tr");
    const row = name => rows.filter({ has: guest.locator('td[data-table-column-key="task"]', { hasText: new RegExp(`^${name}$`) }) });
    const cell = (name, key) => row(name).locator(`td[data-table-column-key="${key}"]`);
    const columnsHost = guest.locator("[data-task-columns-control]");
    const summary = guest.locator("[data-task-summary]");

    await expect(rows).toHaveCount(3);
    await expect(cell("scored", "meta:qa_status")).toHaveText("OK");
    await expect(cell("scored", "meta:priority")).toHaveText("2");

    const shared = await page.request.patch(`${fixture.origin}/api/harbor/task-columns`, {
      headers, data: { previous: null, column: { key: "empty_review", type: "enum", options: ["Ready"] } },
    });
    expect(shared.ok()).toBeTruthy();
    await expect(table.locator('th[data-table-column="meta:empty_review"]')).toBeVisible({ timeout: 12_000 });
    await expect(cell("scored", "meta:empty_review")).toHaveText("");

    // Read-only: no create/edit/delete controls and no inline editor on dblclick.
    await expect(guest.locator("[data-harbor-add-column]")).toHaveCount(0);
    await columnsHost.locator(".column-control > summary").click();
    await expect(columnsHost.locator("[data-column-header-action]")).toHaveCount(0);
    await expect(columnsHost.locator("[data-column-action]")).toHaveCount(0);
    // Guest CAN toggle visibility in Columns control.
    await columnsHost.locator('[data-column-visible="meta:priority"]').uncheck();
    await columnsHost.locator("[data-column-apply]").click();
    await expect(table.locator('th[data-table-column="meta:priority"]')).toHaveCount(0);

    await cell("scored", "meta:qa_status").dblclick();
    await expect(cell("scored", "meta:qa_status").locator(".table-cell-editor-control")).toHaveCount(0);

    // Guest CAN group by custom column in Task Summary and export visible columns.
    await summary.locator('[data-task-summary-group="meta:qa_status"]').click();
    await summary.locator("[data-task-summary-toggle]").click();
    await expect(summary.locator('td[data-table-column-key="group"]')).toHaveText(["Unset", "OK"]);

    await guest.locator("[data-task-scoring-actions] summary").click();
    const download = guest.waitForEvent("download");
    await guest.locator('[data-task-export="json"]').click();
    const exported = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(exported.find(item => item.task === "scored")["meta:qa_status"]).toBe("OK");
    expect(exported.find(item => item.task === "scored")).not.toHaveProperty("meta:priority");
    expect(errors).toEqual([]);
  } finally {
    await guestContext?.close();
    await stopFixture(fixture);
  }
});


test("Scoring-item custom columns retain separate values within a Task", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1", PYTHONPATH: process.cwd() });
  try {
    await page.goto(`${fixture.origin}/datasets`);
    const columns = page.locator("[data-task-columns-control]");
    await columns.locator(".column-control > summary").click();
    await columns.locator("[data-column-header-action]").click();
    const form = page.locator("[data-custom-column-form=create]");
    await expect(form.locator("[data-custom-item-hint]")).toBeHidden();
    await form.locator("[name=granularity]").selectOption("item");
    await expect(form.locator("[data-custom-item-hint]")).toBeVisible();
    await form.locator("[name=key]").fill("review");
    await form.locator("[name=default_value]").fill("pending");
    await form.locator("button[type=submit]").click();
    const rows = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "scored", exact: true }) });
    const cells = rows.locator('[data-table-column-key="item-meta:review"]');
    await expect(cells.first()).toHaveText("pending");
    await expect(cells.nth(1)).toHaveText("pending");
    await cells.first().dblclick();
    const input = cells.first().locator(".table-cell-editor-control");
    await input.fill("verified");
    await input.press("Enter");
    await expect(cells.first()).toHaveText("verified");
    await page.reload();
    await expect(cells.first()).toHaveText("verified");
    await expect(cells.nth(1)).toHaveText("pending");
    await rows.first().locator('[data-table-column-key="task"]').click();
    const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
    await sidebar.locator('button[title="task.toml"]').click();
    const source = sidebar.locator("[data-harbor-editor]");
    await expect(source).toHaveValue(/psycheval_scoring_items/);
    const saved = await source.inputValue();
    await source.fill(saved + "\n# pending edit");
    await sidebar.locator("[data-open-main]").click();
    const main = page.locator("#main-task-reader");
    await expect(main.locator("[data-harbor-editor]")).toHaveValue(saved);
    await expect(main.locator("[data-harbor-selected-meta]")).toContainText("Saved version");
    await expect(source).toHaveValue(saved + "\n# pending edit");
    await expect(sidebar.locator("[data-harbor-save]")).toBeEnabled();
    await page.locator("[data-close-main]").click();
    await expect(source).toHaveValue(saved + "\n# pending edit");
    const detail = await (await page.request.get(`${fixture.origin}/api/harbor/datasets/native/tasks/scored`)).json();
    expect(detail.task.custom_metadata).not.toHaveProperty("review");
    const response = await page.request.post(`${fixture.origin}/api/harbor/task-exports`, {
      headers: { Origin: fixture.origin },
      data: { mode: "items", kind: "json", columns: ["id", "item-meta:review"],
        rows: detail.task.scoring_items.map(item => ({ dataset_id: "native", task: "scored", item_key: item.key })) },
    });
    expect(response.ok()).toBeTruthy();
    const exported = await response.json();
    expect(exported.map(row => row["item-meta:review"])).toContain("verified");
    expect(exported.map(row => row["item-meta:review"])).toContain("pending");

    const grader = fixture.origin + "/api/harbor/datasets/native/tasks/scored/files/tests/grader.json";
    const previous = await page.request.get(grader);
    const removeCheck = await page.request.put(grader, {
      headers: { Origin: fixture.origin, "If-Match": previous.headers().etag },
      data: { content: JSON.stringify({ custom_checks: [] }) },
    });
    expect(removeCheck.ok()).toBeTruthy();
    await expect(rows).toHaveCount(detail.task.scoring_items.filter(item => item.type !== "rule").length, { timeout: 15_000 });
    page.once("dialog", dialog => dialog.accept());
    await columns.locator(".column-control > summary").click();
    await columns.locator('[data-column-action="delete"][data-column-action-target="item-meta:review"]').click();
    await expect.poll(async () => {
      const current = await (await page.request.get(`${fixture.origin}/api/harbor/datasets/native/tasks/scored`)).json();
      return [...current.task.scoring_items, ...(current.task.orphaned_item_metadata || [])]
        .some(item => item.custom_metadata?.review !== undefined);
    }).toBe(false);
    await expect(source).toHaveValue(saved + "\n# pending edit");

  } finally { await stopFixture(fixture); }
});

test("Tasks custom columns (annotator): admin grants and revokes cell edit permission with task.toml persistence", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const fixture = await startFixture({
    PEVAL_E2E_TASK_SCORING: "1",
    PEVAL_E2E_PASSWORD: "admin-secret",
    PEVAL_E2E_ANNOTATOR_PASSWORD: "ann-secret",
    PYTHONPATH: process.cwd(),
  });
  let annotatorContext;
  try {
    const headers = { Origin: fixture.origin };
    expect((await page.request.post(`${fixture.origin}/api/session`, {
      headers,
      data: { role: "admin", password: "admin-secret" },
    })).ok()).toBeTruthy();

    await page.goto(`${fixture.origin}/datasets`);
    const adminTable = page.locator("[data-harbor-overview]");
    await expect(adminTable.locator("tbody tr")).toHaveCount(3);

    // 1. Admin creates a dropdown column (default admin-only).
    const adminColumns = page.locator("[data-task-columns-control]");
    await adminColumns.locator(".column-control > summary").click();
    await adminColumns.locator("[data-column-header-action]").click();
    const createForm = page.locator('[data-custom-column-form="create"]');
    await createForm.locator('input[name="key"]').fill("review_status");
    await createForm.locator('select[name="type"]').selectOption("enum");
    await createForm.locator('textarea[name="options"]').fill("Approved\nNeeds fix");
    await expect(createForm.locator('input[name="annotator_editable"]')).not.toBeChecked();
    await createForm.locator('button[type="submit"]').click();
    await expect(createForm).toHaveCount(0);
    await expect(adminTable.locator('th[data-table-column="meta:review_status"]')).toBeVisible();

    // 2. Annotator signs in and sees the column read-only while annotator_editable is false.
    annotatorContext = await browser.newContext();
    const annotator = await annotatorContext.newPage();
    const errors = [];
    annotator.on("pageerror", error => errors.push(error.message));
    expect((await annotator.request.post(`${fixture.origin}/api/session`, {
      headers,
      data: { role: "annotator", user_id: "alice", password: "ann-secret" },
    })).ok()).toBeTruthy();

    await annotator.goto(`${fixture.origin}/datasets`);
    const annTable = annotator.locator("[data-harbor-overview]");
    const annRow = name => annTable.locator("tbody tr").filter({ has: annotator.locator('td[data-table-column-key="task"]', { hasText: new RegExp(`^${name}$`) }) });
    const annCell = (name, key) => annRow(name).locator(`td[data-table-column-key="${key}"]`);
    await expect(annTable.locator('th[data-table-column="meta:review_status"]')).toBeVisible();
    await annCell("scored", "meta:review_status").dblclick();
    await expect(annCell("scored", "meta:review_status").locator(".table-cell-editor-control")).toHaveCount(0);

    // 3. Admin edits the column to enable annotator editing.
    await adminColumns.locator(".column-control > summary").click();
    await adminColumns.locator('[data-column-action="edit"][data-column-action-target="meta:review_status"]').click();
    const editForm = page.locator('[data-custom-column-form="edit"]');
    await editForm.locator('input[name="annotator_editable"]').check();
    await editForm.locator('button[type="submit"]').click();
    await expect(editForm).toHaveCount(0);

    // 4. Annotator receives updated permission via background status check, edits native cell, and sees WorkBuddy stay read-only.
    await expect(annCell("scored", "meta:review_status")).toHaveClass(/table-cell-editable/, { timeout: 12_000 });
    await annCell("office-one", "meta:review_status").dblclick();
    await expect(annCell("office-one", "meta:review_status").locator(".table-cell-editor-control")).toHaveCount(0);

    await annCell("scored", "meta:review_status").dblclick();
    const select = annCell("scored", "meta:review_status").locator("select.table-cell-editor-control");
    await expect(select).toBeVisible();
    await select.selectOption("Approved");
    await select.press("Enter");
    await expect(annCell("scored", "meta:review_status")).toHaveText("Approved");

    // Value persists across reload and into task.toml.
    await annotator.reload();
    await expect(annCell("scored", "meta:review_status")).toHaveText("Approved");
    const taskToml = await (await page.request.get(`${fixture.origin}/api/harbor/datasets/native/tasks/scored/files/task.toml`)).json();
    expect(taskToml.content).toContain('review_status = "Approved"');

    // 5. Admin revokes annotator permission -> annotator cell returns to read-only.
    await adminColumns.locator(".column-control > summary").click();
    await adminColumns.locator('[data-column-action="edit"][data-column-action-target="meta:review_status"]').click();
    const revokeForm = page.locator('[data-custom-column-form="edit"]');
    await expect(revokeForm.locator('input[name="annotator_editable"]')).toBeChecked();
    await revokeForm.locator('input[name="annotator_editable"]').uncheck();
    await revokeForm.locator('button[type="submit"]').click();
    await expect(revokeForm).toHaveCount(0);

    await expect(annCell("scored", "meta:review_status")).not.toHaveClass(/table-cell-editable/, { timeout: 12_000 });
    await annCell("scored", "meta:review_status").dblclick();
    await expect(annCell("scored", "meta:review_status").locator(".table-cell-editor-control")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    await annotatorContext?.close();
    await stopFixture(fixture);
  }
});
