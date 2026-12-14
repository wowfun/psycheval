import { test, expect } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

test("Annotator login, scoring-item comments, Trial review comments, ownership isolation, and Admin moderation", async ({ browser }) => {
  test.setTimeout(120_000);
  const fixture = await startFixture({
    PEVAL_E2E_PASSWORD: "admin-fixture-secret",
    PEVAL_E2E_ANNOTATOR_PASSWORD: "annotator-fixture-secret",
    PEVAL_E2E_TASK_SCORING: "1",
    PEVAL_E2E_VERIFICATION: "1",
    PEVAL_E2E_LOCALE: "en",
    PYTHONPATH: process.cwd(),
  });
  const errors = [];
  const contextA = await browser.newContext();
  const contextB = await browser.newContext();
  const page = await contextA.newPage();
  const otherPage = await contextB.newPage();
  page.on("pageerror", error => errors.push(error.message));
  otherPage.on("pageerror", error => errors.push(error.message));

  let releaseShell;
  const shellReady = new Promise(resolve => { releaseShell = resolve; });
  await page.route("**/modules/global-shell.js", async route => {
    await shellReady;
    await route.continue();
  });
  try {
    // 1. Guest sees Login button and cannot open /config.
    await page.goto(`${fixture.origin}/`);
    const login = page.locator("[data-admin-login-open]");
    await expect(login).toBeVisible();
    await expect(login).toHaveText("Log in");
    await expect(login).toBeDisabled();
    await expect(page.locator('a[href="/config"]')).toHaveCount(0);
    releaseShell();

    // 2. Log in as Annotator "alice" via dual-role dialog.
    await login.click();
    const dialog = page.locator("[data-admin-login-dialog]");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toHaveText("×");
    await dialog.locator('input[name="role"][value="annotator"]').check();
    await expect(dialog.locator('input[name="user_id"]')).toBeVisible();
    await dialog.locator('input[name="user_id"]').fill("alice");
    await dialog.locator('input[name="password"]').fill("annotator-fixture-secret");
    await Promise.all([
      page.waitForNavigation(),
      dialog.locator('button[type="submit"]').click(),
    ]);
    await expect(page.locator(".session-menu summary")).toHaveText("alice");
    await expect(page.locator("[data-admin-logout]")).toBeHidden();
    await expect(page.locator('a[href="/config"]')).toHaveCount(0);
    await expect(page.locator("[data-locale-select]")).toHaveCount(0);

    // 3. Datasets -> Tasks flattened scoring-item comments CRUD + inline judge.yaml sync.
    await page.goto(`${fixture.origin}/datasets`);
    await page.locator('[data-dataset-row="native"] [data-table-column-key="id"]').click();
    await expect(page.locator("[data-dataset-clear]")).toContainText("native");
    const taskRow = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "scored", exact: true }) });
    await taskRow.locator('[data-table-column-key="task"]').click();
    const right = page.locator('[data-sidebar-id="dataset-task"]');
    await expect(right).toBeVisible();
    await page.setViewportSize({ width: 390, height: 850 });
    const originalDrawer = await right.boundingBox();
    await page.setViewportSize({ width: 1024, height: 850 });
    const separator = right.getByRole("separator");
    await separator.press("ArrowRight");
    const before = await right.boundingBox();
    expect(before.width).toBe(Number(await separator.getAttribute("aria-valuenow")));
    await right.locator("[data-open-main]").click();
    const main = page.locator("#main-task-reader");
    expect(await right.boundingBox()).toEqual(before);
    const left = await main.boundingBox();
    expect(left.x + left.width).toBeLessThanOrEqual(before.x);
    await page.setViewportSize({ width: 1440, height: 900 });
    await main.locator("[data-task-review-comments] [data-comment-composer-open]").click();
    await main.locator("[data-comment-composer] textarea").fill("Overall task review");
    await main.locator("[data-comment-submit]").click();
    await expect(right.locator("[data-task-review-comments]")).toContainText("Overall task review");
    const pinnedPath = await main.locator("[data-harbor-editor-path]").textContent();
    await right.locator('button[title="task.toml"]').click();
    await expect(right.locator("[data-harbor-editor-path]")).toHaveText("task.toml");
    await expect(main.locator("[data-harbor-editor-path]")).toHaveText(pinnedPath);
    await page.setViewportSize({ width: 390, height: 850 });
    const phoneMain = await main.boundingBox(), phoneSidebar = await right.boundingBox();
    expect(phoneMain.width).toBeGreaterThan(320);
    expect(phoneSidebar.width).toBeGreaterThan(320);
    expect(phoneMain.y + phoneMain.height).toBeLessThanOrEqual(phoneSidebar.y + 1);
    expect(phoneSidebar.y + phoneSidebar.height).toBeLessThanOrEqual(850);
    for (const pane of [main, right]) {
      await expect(pane.locator("[data-harbor-editor-path]")).toBeVisible();
      expect((await pane.locator(".harbor-editor-head").boundingBox()).width).toBeGreaterThan(250);
    }
    await page.locator("#main-task-list-tab").click();
    expect(await right.boundingBox()).toEqual(phoneSidebar);
    await page.locator("#main-task-reader-tab").click();
    await expect(main.locator("[data-harbor-editor-path]")).toHaveText(pinnedPath);
    await expect(right.locator("[data-harbor-editor-path]")).toHaveText("task.toml");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-workspace-route="home"]').first().click();
    await page.locator('[data-workspace-route="datasets"]').first().click();
    await expect(main.locator("[data-harbor-editor-path]")).toHaveText(pinnedPath);
    await page.setViewportSize({ width: 390, height: 850 });
    await page.locator("[data-close-main]").click();
    expect(await right.boundingBox()).toEqual(originalDrawer);
    await expect(right.locator("[data-harbor-editor-path]")).toHaveText("task.toml");
    await page.setViewportSize({ width: 1024, height: 850 });
    expect((await right.boundingBox()).width).toBe(before.width);
    await page.setViewportSize({ width: 1440, height: 900 });
    await right.locator("[data-sidebar-close]").click();
    await expect(taskRow.locator("[data-task-comments-open]")).toContainText("Overall task review");
    await page.locator(".harbor-workbench-tools .toolbar-view-menu > summary").click();
    await page.locator("[data-task-flatten]").check();
    await page.locator("[data-task-flatten]").press("Escape");
    const rubricRow = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "Rubric", exact: true }) });
    const commentTrigger = rubricRow.locator("[data-scoring-comments-open]");
    await expect(commentTrigger).toBeVisible();
    await commentTrigger.click();
    const modal = page.locator("[data-comments-modal]");
    await expect(modal).toBeVisible();
    await expect(modal.locator("[data-comment-composer]")).toHaveCount(0);
    await modal.locator("[data-comment-composer-open]").click();
    await modal.locator("[data-comment-composer] textarea").fill("Rubric needs clearer boundary");
    await modal.locator("[data-comment-submit]").click();
    await expect(modal.locator("[data-comment-id]")).toContainText("Rubric needs clearer boundary");
    await modal.locator("[data-comments-modal-close]").click();

    // Open scoring file preview and verify inline comment appears.
    await rubricRow.locator('[data-table-column-key="task"]').click();
    const taskSidebar = page.locator('[data-sidebar-id="dataset-task"]');
    await expect(taskSidebar.locator(".task-scoring-preview")).toContainText("Rubric needs clearer boundary");

    // 4. Home -> Leaderboard Comments column CRUD + Trial Verification tab sync.
    await page.goto(`${fixture.origin}/`);
    const reviewTrigger = page.locator("#leaderboard [data-review-comments-open]").first();
    await expect(reviewTrigger).toBeVisible();
    await reviewTrigger.click();
    const lbModal = page.locator("[data-comments-modal]");
    await expect(lbModal).toBeVisible();
    await lbModal.locator("[data-comment-composer-open]").click();
    await lbModal.locator("[data-comment-composer] textarea").fill("Judge missed table discrepancy");
    await lbModal.locator("[data-comment-submit]").click();
    await expect(lbModal.locator("[data-comment-id]")).toContainText("Judge missed table discrepancy");
    await lbModal.locator("[data-comments-modal-close]").click();
    await expect(reviewTrigger).toContainText("Judge missed table discrepancy");

    // Open Trial sidebar -> Verification tab shows synced comments bar.
    await page.locator('#leaderboard tbody tr').first().locator('[data-table-column-key="agent"]').click();
    const trialComments = page.locator("[data-trial-review-comments]");
    await expect(trialComments).toBeVisible();
    await expect(trialComments).toContainText("Judge missed table discrepancy");

    // 5. Second Annotator "bob" sees Alice's comment read-only (no edit/delete) and can add own comment.
    await otherPage.goto(`${fixture.origin}/`);
    await otherPage.locator("[data-admin-login-open]").click();
    const otherDialog = otherPage.locator("[data-admin-login-dialog]");
    await otherDialog.locator('input[name="role"][value="annotator"]').check();
    await otherDialog.locator('input[name="user_id"]').fill("bob");
    await otherDialog.locator('input[name="password"]').fill("annotator-fixture-secret");
    await Promise.all([
      otherPage.waitForNavigation(),
      otherDialog.locator('button[type="submit"]').click(),
    ]);
    await otherPage.locator("#leaderboard [data-review-comments-open]").first().click();
    const bobModal = otherPage.locator("[data-comments-modal]");
    await expect(bobModal).toContainText("Judge missed table discrepancy");
    await expect(bobModal.locator("[data-comment-edit]")).toHaveCount(0);
    await expect(bobModal.locator("[data-comment-delete]")).toHaveCount(0);
    await bobModal.locator("[data-comment-composer-open]").click();
    await bobModal.locator("[data-comment-composer] textarea").fill("Bob confirms finding");
    await bobModal.locator("[data-comment-submit]").click();
    await expect(bobModal.locator("[data-comment-edit]")).toHaveCount(1);

    // 6. Logout and log in as Admin -> can edit/delete every comment.
    await bobModal.locator("[data-comments-modal-close]").click();
    const account = otherPage.locator(".session-menu summary");
    await expect(account).toHaveText("bob");
    await account.press("Enter");
    await otherPage.locator("[data-admin-logout]").press("Escape");
    await expect(account).toBeFocused();
    await account.click();
    await Promise.all([
      otherPage.waitForNavigation(),
      otherPage.locator("[data-admin-logout]").click(),
    ]);
    await otherPage.locator("[data-admin-login-open]").click();
    const adminDialog = otherPage.locator("[data-admin-login-dialog]");
    await adminDialog.locator('input[name="role"][value="admin"]').check();
    await adminDialog.locator('input[name="password"]').fill("admin-fixture-secret");
    await Promise.all([
      otherPage.waitForNavigation(),
      adminDialog.locator('button[type="submit"]').click(),
    ]);
    await expect(account).toHaveText("admin");
    await expect(otherPage.locator("[data-admin-logout]")).toBeHidden();
    await otherPage.locator("#leaderboard [data-review-comments-open]").first().click();
    const adminModal = otherPage.locator("[data-comments-modal]");
    await expect(adminModal.locator("[data-comment-edit]")).toHaveCount(2);
    await expect(adminModal.locator("[data-comment-delete]")).toHaveCount(2);

    expect(errors).toEqual([]);
  } finally {
    releaseShell();
    await contextA.close();
    await contextB.close();
    await stopFixture(fixture);
  }
});


test("active Task readers receive another client's comments and release a renamed Task", async ({ page, request }) => {
  test.setTimeout(45_000);
  const fixture = await startFixture({ PEVAL_E2E_TASK_SCORING: "1", PYTHONPATH: process.cwd() });
  try {
    await page.goto(fixture.origin + "/datasets");
    const row = page.locator("[data-harbor-overview-row]").filter({ has: page.getByRole("cell", { name: "scored", exact: true }) });
    await row.locator('[data-table-column-key="task"]').click();
    const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
    await sidebar.locator("[data-open-main]").click();
    const main = page.locator("#main-task-reader");
    await expect(main.locator("[data-harbor-selected-meta]")).toContainText("Saved version");
    const base = fixture.origin + "/api/harbor/datasets/native/tasks/scored";
    const headers = { Origin: fixture.origin };
    expect((await request.post(base + "/comments", { headers, data: { body: "Remote review" } })).status()).toBe(201);
    for (const pane of [sidebar, main]) {
      await expect(pane.locator("[data-task-review-comments]")).toContainText("Remote review", { timeout: 15_000 });
    }
    const task = await request.get(base);
    expect((await request.patch(base, { headers: { ...headers, "If-Match": task.headers().etag },
      data: { new_directory: "renamed-externally" } })).status()).toBe(202);
    await expect(main).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator("[data-harbor-overview]")).toContainText("renamed-externally");
  } finally { await stopFixture(fixture); }
});

test("Trial score rows share verdict comments and custom review cells with Verification", async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PEVAL_E2E_LOCALE: "en" });
  try {
    await page.goto(fixture.origin);
    const table = page.locator("#leaderboard");
    await table.locator(".column-control > summary").click();
    await table.locator("[data-column-header-action]").click();
    const form = page.locator('[data-custom-column-form="create"]');
    await form.locator('[name="granularity"]').selectOption("item");
    await form.locator('[name="key"]').fill("Review disposition");
    await form.locator('[name="annotator_editable"]').check();
    await form.locator('[type="submit"]').click();
    await expect(form).toHaveCount(0);
    const row = table.locator('tr[data-result-key="rule:position-match"]').first();
    await row.locator("[data-result-comments]").click();
    const modal = page.locator("[data-comments-modal]");
    await modal.locator("[data-comment-composer-open]").click();
    await modal.locator("textarea").fill("Check reported positions");
    await modal.locator("[data-comment-submit]").click();
    await expect(modal.locator("[data-comment-id]")).toContainText("Check reported positions");
    await modal.locator("[data-comments-modal-close]").click();
    await expect(row.locator("[data-result-comments]")).toContainText("Check reported positions");
    await row.locator('td[data-table-column-key^="item:"]').dblclick();
    const editor = row.locator("[data-table-cell-editor] input").first();
    await editor.fill("Manual review");
    await editor.press("Enter");
    await expect(row.locator('td[data-table-column-key^="item:"]')).toContainText("Manual review");
    await row.locator(".select-box").click();
    await expect(table.locator("[data-table-row-select]:checked")).toHaveCount(1);
    const filter = table.locator('[data-filter-menu="result_comments"]');
    await filter.locator("summary").click();
    await filter.locator('[value="commented"]').check();
    await filter.locator("[data-filter-apply]").click();
    await expect(table.locator("tr[data-source-key]")).toHaveCount(1);
    await page.reload();
    await expect(table.locator("tr[data-source-key]")).toHaveCount(1);
    await expect(row.locator("[data-result-comments]")).toContainText("Check reported positions");
    await row.locator('[data-table-column-key="result_id"]').click();
    const verdict = page.locator("#detail-sidebar .verification-verdict").filter({ hasText: "position-match" });
    await expect(verdict.getByRole("heading", { name: /position-match/ })).toBeFocused();
    await expect(verdict.getByText("Check reported positions", { exact: true })).toBeVisible();
    await expect(verdict).toContainText("Manual review");

    const reads = [];
    page.on("request", request => {
      if (request.method() === "GET" && request.url().includes("/api/result-annotations/")) reads.push(request.url());
    });
    await verdict.locator("[data-comment-composer-open]").click();
    await verdict.locator("textarea").fill("Second review");
    await verdict.locator("[data-comment-submit]").click();
    await expect(row.locator("[data-result-comments]")).toContainText("Second review");
    const field = verdict.locator('td[data-table-column-key^="item:"]');
    await field.dblclick();
    const inline = field.locator("input");
    await expect(inline).toHaveValue("Manual review");
    await verdict.getByRole("heading", { name: /position-match/ }).click();
    await expect(inline).toHaveCount(0);
    await expect(field).toContainText("Manual review");
    await field.dblclick();
    await inline.fill("Confirmed");
    await inline.press("Enter");
    await expect(inline).toHaveCount(0);
    await expect(field).toContainText("Confirmed");
    await expect(row.locator('td[data-table-column-key^="item:"]')).toContainText("Confirmed");
    expect(reads).toEqual([]);
  } finally {
    await stopFixture(fixture);
  }
});
