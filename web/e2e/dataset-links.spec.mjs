import { test, expect } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";
import { decodeWorkspaceLocation, encodeWorkspaceLocation } from "../../src/psycheval/assets/web/app/workspace-location.js";

test("a fresh guest restores a filtered Dataset view and the exact scoring item independently", async ({ page, browser }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1", PEVAL_E2E_PASSWORD: "fixture-secret" });
  const recipient = await browser.newContext();
  try {
    await page.goto(fixture.origin + "/datasets");
    await page.locator('[data-dataset-row="native"] [data-table-column-key="id"]').click();
    await expect(page).toHaveURL(fixture.origin + "/datasets?dataset=native");
    await page.locator("[data-dataset-search]").fill("native");
    const view = page.locator(".harbor-workbench-tools .toolbar-view-menu");
    await view.locator("summary").click();
    await view.locator("[data-task-flatten]").check();
    await view.locator("[data-task-flatten]").press("Escape");
    await page.locator('[data-task-summary-chart="pie"]').click();
    await page.locator('[data-task-summary-group="category"]').click();
    const overview = page.locator("[data-harbor-overview]");
    await overview.locator('[data-table-sort="task"]').click();
    await overview.locator('[data-filter-menu="type"] summary').click();
    await overview.locator('input[data-filter-key="type"][value="rubric"]').check();
    await overview.locator('[data-filter-menu="type"] [data-filter-apply]').click();
    await overview.locator("[data-harbor-overview-row]").filter({ hasText: "scored" }).locator('[data-table-column-key="task"]').click();
    const focused = ".task-scoring-preview-item.is-focused";
    await expect(page.locator(focused)).toContainText("fidelity");
    await page.locator("[data-harbor-search]").fill("没有匹配任务");
    await expect(overview.locator("[data-harbor-overview-row]")).toHaveCount(0);
    const link = page.url();
    await page.locator("[data-harbor-search]").fill("长".repeat(24_000));
    await expect(page.locator("[data-harbor-search]")).toHaveValue("没有匹配任务");
    await expect(page.locator("[data-harbor-workbench-status]")).toContainText("64 KiB");
    expect(page.url()).toBe(link);
    const decoded = decodeWorkspaceLocation("datasets", new URL(link));
    expect(decoded.object).toMatchObject({ dataset: "native", task: "scored", file: "tests/judge.yaml", item: '["","rubric","fidelity"]' });
    expect(decoded.state.query).toMatchObject({ scope: "native", flattened: true, tasks: { sort: "task", filters: { type: ["rubric"] } } });
    const guest = await recipient.newPage();
    await guest.goto(link);
    await expect(guest.locator(focused)).toContainText("fidelity");
    await expect(guest.locator("[data-harbor-overview-row]")).toHaveCount(0);
    await expect(guest.locator("[data-dataset-search]")).toHaveValue("native");
    await expect(guest.locator("[data-harbor-search]")).toHaveValue("没有匹配任务");
    await expect(guest.locator('[data-task-summary-chart="pie"]')).toHaveAttribute("aria-pressed", "true");
    await expect(guest.locator('[data-task-summary-group="category"]')).toHaveAttribute("aria-pressed", "true");
    await guest.reload();
    await expect(guest.locator(focused)).toBeVisible();
    const sidebar = guest.locator('[data-sidebar-id="dataset-task"]');
    await sidebar.locator("[data-sidebar-close]").click();
    await expect(sidebar).toBeHidden();
    expect(new URL(guest.url()).searchParams.get("dataset")).toBe("native");
    await guest.goBack();
    await expect(guest.locator(focused)).toBeVisible();
    await guest.goForward();
    await expect(sidebar).toBeHidden();

    for (const object of [{ dataset: "native", task: "scored", file: "removed.md" },
      { ...decoded.object, item: "old-criterion" }, { dataset: "native", task: "deleted" }]) {
      const unavailable = encodeWorkspaceLocation("datasets", { object }, fixture.origin);
      await guest.goto(unavailable);
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator("[data-harbor-editor]")).toHaveValue(/unavailable|not found|does not exist/i);
      expect(guest.url()).toBe(unavailable);
    }
    await guest.goto(fixture.origin + "/datasets?dataset=native&entry=private");
    await expect(guest.locator("[data-workspace-page=datasets]")).toContainText(/administrator access/);
    await guest.getByRole("button", { name: "Open default view" }).click();
    await expect(guest.locator('[data-dataset-row="native"]')).toBeVisible();
    await expect(guest).toHaveURL(fixture.origin + "/datasets");
  } finally { await recipient.close(); await stopFixture(fixture); }
});

test("resource links and history preserve a Dataset file draft when navigation is declined", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1" });
  try {
    await page.goto(fixture.origin + "/datasets");
    const task = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "scored", exact: true }) });
    await task.locator('[data-table-column-key="skill_count"]').click();
    const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
    await expect(sidebar.locator("[data-task-resources]")).toContainText("helper");
    expect(new URL(page.url()).searchParams.get("resource")).toBe("skills");
    await page.reload();
    await expect(sidebar.locator("[data-task-resources]")).toContainText("helper");
    await sidebar.locator('[data-harbor-file-tree] button').filter({ hasText: "task.toml" }).click();
    const editor = sidebar.locator("[data-harbor-editor]");
    await expect(editor).toBeEditable();
    await editor.fill("local unsaved text");
    const link = page.url();
    for (const control of [sidebar.locator("[data-sidebar-close]"), page.locator('[data-workspace-route="home"]').first()]) {
      const stay = page.waitForEvent("dialog").then(prompt => prompt.dismiss());
      await Promise.all([stay, control.click()]);
      await expect(page).toHaveURL(link);
      await expect(editor).toHaveValue("local unsaved text");
    }
    const dialog = page.waitForEvent("dialog").then(prompt => prompt.dismiss());
    await Promise.all([dialog, page.goBack()]);
    await expect(page).toHaveURL(link);
    await expect(editor).toHaveValue("local unsaved text");
    expect(link).not.toContain("unsaved");
    const discard = page.waitForEvent("dialog").then(prompt => prompt.accept());
    await Promise.all([discard, page.goBack()]);
    await expect(sidebar).toBeHidden();
    await page.goForward();
    await expect(editor).toBeVisible();
    await expect(editor).not.toHaveValue("local unsaved text");
    await editor.fill("second draft");
    const accepted = page.url();
    const decline = page.waitForEvent("dialog").then(prompt => prompt.dismiss());
    await Promise.all([decline, page.evaluate(() => {
      history.pushState({}, "", "/");
      dispatchEvent(new PopStateEvent("popstate"));
    })]);
    await expect(page).toHaveURL(accepted);
    await expect(editor).toHaveValue("second draft");
  } finally { await stopFixture(fixture); }
});

test("a slow opening inventory retains the explicit Task and file", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1" });
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  let statusReads = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/collections/datasets/status") statusReads++;
  });
  await page.route("**/api/collections/datasets", async route => {
    started.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.clock.install();
    const href = encodeWorkspaceLocation("datasets", { object: { dataset: "native", task: "scored", file: "tests/grader.json" } }, fixture.origin);
    await page.goto(href);
    await started.promise;
    await page.clock.fastForward(1500);
    expect(statusReads).toBe(0);
    release.resolve();
    const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
    await expect(sidebar.locator(".task-scoring-preview h3").first()).toHaveText("custom:answer");
    await expect(page).toHaveURL(href);
  } finally { release.resolve(); await stopFixture(fixture); }
});

test("opening a Task at the URL budget keeps the existing list and address", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1" });
  try {
    let low = 0, high = 65536;
    const href = n => encodeWorkspaceLocation("datasets", { state: { query: { registry_search: "x".repeat(n) } } }, fixture.origin);
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      try { href(middle); low = middle; } catch { high = middle; }
    }
    await page.goto(href(low));
    const row = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "scored", exact: true }) });
    await row.locator('[data-table-column-key="skill_count"]').click();
    await expect(page.locator("[data-harbor-workbench-status]")).toContainText(/64 KiB|too large/i);
    await expect(page.locator('[data-sidebar-id="dataset-task"]')).toBeHidden();
    expect(page.url()).toBe(href(low));
  } finally { await stopFixture(fixture); }
});

test("a failed history restore keeps the current Task editor", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1" });
  try {
    const href = fixture.origin + "/datasets?dataset=native&task=scored&file=task.toml";
    await page.goto(href);
    const editor = page.locator('[data-sidebar-id="dataset-task"] [data-harbor-editor]');
    await expect(editor).toBeEditable();
    await editor.fill("draft before restore");
    await page.route("**/api/collections/datasets", route => route.fulfill({
      status: 503, contentType: "application/problem+json", body: JSON.stringify({ detail: "Inventory unavailable" }),
    }));
    const leave = page.waitForEvent("dialog").then(dialog => dialog.accept());
    await Promise.all([leave, page.evaluate(() => {
      history.pushState({}, "", "/datasets");
      dispatchEvent(new PopStateEvent("popstate"));
    })]);
    await expect(page.locator("[data-workspace-load-error]")).toContainText("Inventory unavailable");
    await expect(editor).toHaveValue("draft before restore");
  } finally { await stopFixture(fixture); }
});
