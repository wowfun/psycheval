import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { startFixture, stopFixture } from "./fixture-process.mjs";

async function choosePreviewCommand(verification, menu, command) {
  const toolbar = verification.locator("[data-verification-actions]");
  await toolbar.getByText(menu, { exact: true }).click();
  await toolbar.getByRole("button", { name: command, exact: true }).click();
}

async function downloadFrom(page, button) {
  const [download] = await Promise.all([page.waitForEvent("download"), button.click()]);
  expect(await download.failure()).toBeNull();
  return { name: download.suggestedFilename(), bytes: await readFile(await download.path()) };
}

test("native scrollbars and verification filters stay light under a dark system preference", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PYTHONPATH: process.cwd() });
  try {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const panel = page.locator('#detail-sidebar [data-trial-panel="verification"]');
    const search = panel.getByRole("searchbox", { name: "Search results" });
    const status = panel.getByRole("combobox", { name: "Test status" });
    await expect(search).toBeVisible();
    const background = control => control.evaluate(node => getComputedStyle(node).backgroundColor);
    const light = await Promise.all([background(search), background(status)]);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await Promise.all([background(search), background(status)])).toEqual(light);
    for (const element of [page.locator("html"), panel.locator("[data-verification-tree]"), search, status]) {
      await expect(element).toHaveCSS("color-scheme", "light");
    }
  } finally { await stopFixture(fixture); }
});

test("a guest can jump from a verdict to the linked Task definition in the main reader", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PEVAL_E2E_PASSWORD: "fixture-secret", PYTHONPATH: process.cwd() });
  try {
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const sidebar = page.locator("#detail-sidebar");
    const main = page.locator("#main-trial-reader");
    const jump = async (reader, path, name) => {
      await reader.locator(`.harbor-file-row[title="verifier/${path}"]`).click();
      const verdict = reader.locator(".verification-verdict").filter({ has: page.getByRole("heading", { name }) });
      await verdict.getByText("References", { exact: true }).click();
      await verdict.getByRole("button", { name: "Go to scoring item" }).click();
    };
    await jump(sidebar, "llm_judge.json", /clarity/);
    const task = main.getByRole("tabpanel", { name: "Task", exact: true });
    const definition = task.locator(".task-scoring-preview-item.is-focused");
    await expect(task.locator("[data-harbor-editor-path]")).toHaveText("tests/judge.yaml");
    await expect(definition).toContainText("Does the workbook explain its totals?");
    await expect(definition).toBeFocused();
    await expect(sidebar.locator("[data-verification-path]")).toHaveText("verifier/llm_judge.json");
    await expect(sidebar.locator(".verification-verdict pre")).toHaveText("Clear.");

    await main.getByRole("tab", { name: "Verification", exact: true }).click();
    await jump(main, "score.json", /position-match/);
    await expect(task.locator("[data-harbor-editor]")).toHaveValue(/Scoring item definition unavailable.*position-match/);
    await expect(definition).toHaveCount(0);
    await main.getByRole("tab", { name: "Verification", exact: true }).click();
    await jump(main, "llm_judge.json", /clarity/);
    await expect(definition).toBeFocused();
  } finally { await stopFixture(fixture); }
});

for (const role of ["guest", "admin"]) {
  test(`${role} inspects retained Trial scores, reasons, files and Task without mutations`, async ({ page, context }) => {
    const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PYTHONPATH: process.cwd(),
      ...(role === "guest" ? { PEVAL_E2E_PASSWORD: "fixture-secret" } : {}) });
    try {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.goto(fixture.origin);
      const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
      const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
      await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
      const sidebar = page.locator("#detail-sidebar");
      const verification = sidebar.locator('[data-trial-panel="verification"]');
      await expect(verification).toBeVisible();
      await expect(sidebar.locator(".verification-summary")).toContainText("0.676");
      await expect(sidebar.locator(".verification-summary")).toContainText("359 / 579");
      await expect(verification.locator(".verification-metrics dt")).toHaveText(["Recorded formula"]);
      await expect(verification.locator(".verification-metrics")).toContainText("0.8 × 0.62 + 0.2 × 0.9 = 0.676");
      await verification.locator('.harbor-file-row[title="verifier"]').click();
      await expect(verification.locator('.harbor-file-row[title="verifier/score.json"]')).toHaveCount(0);
      await verification.locator('.harbor-file-row[title="verifier"]').click();
      await expect(verification.locator('.harbor-file-row[title="verifier/score.json"]')).toHaveClass(/selected/);
      const verdict = verification.locator(".verification-verdict");
      const heading = verdict.getByRole("heading", { name: /position-match/ });
      await expect(heading.locator("small")).toHaveText("Compare the reported positions against the workbook.");
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        const bounds = await heading.evaluate(node => {
          const name = node.querySelector(".verification-verdict-name").getBoundingClientRect();
          const result = node.querySelector(".verification-verdict-result").getBoundingClientRect();
          const right = node.getBoundingClientRect().right - parseFloat(getComputedStyle(node).paddingRight);
          return { separated: result.left > name.right, aligned: result.top === name.top, rightGap: Math.abs(right - result.right) };
        });
        expect(bounds.separated && bounds.aligned).toBe(true);
        expect(bounds.rightGap).toBeLessThan(1);
      }
      const reason = verdict.locator("pre");
      await expect(reason).toBeVisible();
      await expect(reason).toContainText("Position totals do not match.");
      await heading.click();
      await expect(reason).toBeVisible();
      expect(await verification.locator("script").count()).toBe(0);
      await choosePreviewCommand(verification, "View", "Raw");
      await expect(verification.locator(".verification-raw")).toContainText('"verdicts"');
      await choosePreviewCommand(verification, "Actions", "Copy");
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('"reward": 0.676');
      await choosePreviewCommand(verification, "View", "Details");
      const resultSearch = verification.getByRole("searchbox", { name: "Search results" });
      await resultSearch.fill("position-match");
      const references = verdict.getByText("References", { exact: true });
      const workbook = verdict.getByRole("button", { name: "workbook", exact: true });
      await expect(workbook).toBeHidden();
      await references.click();
      await workbook.click();
      const main = page.locator('#main-trial-reader [data-trial-panel="verification"]');
      await expect(main.locator(".file-markdown h4")).toHaveText("Retained workbook");
      await expect(main.locator(".file-markdown table")).toBeVisible();
      await expect(verification.locator("[data-verification-path]")).toHaveText("verifier/score.json");
      await expect(resultSearch).toHaveValue("position-match");
      await expect(workbook).toBeHidden();
      await main.getByText("Actions", { exact: true }).click();
      const file = main.getByRole("button", { name: "Download file" });
      const zip = main.getByRole("button", { name: "Download verification ZIP" });
      if (role === "guest") {
        await expect(file).toBeHidden();
        await expect(zip).toBeHidden();
      } else {
        const { name, bytes } = await downloadFrom(page, file);
        expect(name).toBe("report.md");
        expect(bytes.toString()).toContain("# Retained workbook");
        const archive = await downloadFrom(page, zip);
        expect(archive.name).toBe("office-one__trial-verification.zip");
        expect(archive.bytes.subarray(0, 2).toString()).toBe("PK");
      }
      await choosePreviewCommand(main, "View", "Raw");
      await expect(main.locator(".verification-raw")).toContainText("# Retained workbook");
      await choosePreviewCommand(main, "View", "Preview");
      await main.locator('.harbor-file-row[title="verifier/score.json"]').click();
      await main.getByText("References", { exact: true }).click();
      await main.getByRole("button", { name: "workbook", exact: true }).click();
      await expect(main.locator(".file-markdown h4")).toHaveText("Retained workbook");
      await page.getByRole("button", { name: "Close main detail" }).click();
      await expect(references).toBeFocused();
      await verification.locator('[data-verification-search]').fill("results.xml");
      await verification.locator('.harbor-file-row[title="verifier/results.xml"]').click();
      await expect(verification.locator(".verification-verdict")).toHaveCount(50);
      await verification.getByLabel("Test status", { exact: true }).selectOption("skipped");
      await expect(verification.locator(".verification-verdict")).toHaveCount(1);
      await expect(verification.locator(".verification-verdict")).toContainText("case-578");
      await sidebar.getByRole("tab", { name: "Task", exact: true }).click();
      await expect(sidebar.locator("[data-harbor-editor]")).toHaveValue(/Create the requested artifact/);
      await expect(sidebar.locator("[data-harbor-markdown] h4")).toHaveText("Task instructions");
      const taskPanel = sidebar.getByRole("tabpanel", { name: "Task", exact: true });
      if (role === "admin") {
        const archive = await downloadFrom(page, taskPanel.getByRole("button", { name: "Download Task ZIP" }));
        expect(archive.name).toBe("office-one.zip");
        await expect(taskPanel.getByRole("button", { name: "Download file" })).toBeVisible();
      } else {
        await expect(taskPanel.getByRole("button", { name: /Download/ })).toHaveCount(0);
      }
      await expect(sidebar.locator("[data-harbor-editor]")).toBeHidden();
      await sidebar.locator("[data-file-preview-toggle]").click();
      await expect(sidebar.locator("[data-harbor-editor]")).toBeVisible();
      await expect(sidebar.locator("[data-harbor-editor]")).toHaveAttribute("readonly", "");
      await sidebar.locator("[data-file-preview-toggle]").click();
      await sidebar.getByRole("tab", { name: "Trajectory", exact: true }).click();
      await expect(sidebar.locator("[data-detail-sidebar-steps] .step")).toHaveCount(1);
      await sidebar.getByRole("tab", { name: "Verification", exact: true }).click();
      await expect(verification.getByLabel("Test status", { exact: true })).toHaveValue("skipped");
      await page.locator(`[data-source-key="${trial.source_key}"][data-step-id="1"]`).click();
      await expect(sidebar.locator('[data-trial-panel="trajectory"]')).toBeVisible();
      await expect(sidebar.locator('.step[data-step="1"]')).toHaveAttribute("open", "");
      await sidebar.getByRole("tab", { name: "Verification", exact: true }).click();
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(verification).toBeVisible();
        const overflow = await verification.evaluate(node => node.scrollWidth > node.clientWidth);
        expect(overflow).toBe(false);
      }
      await page.screenshot({ path: `.local/verification-${role}.png` });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${fixture.origin}/datasets`);
      const datasets = page.locator("[data-harbor-workbench]");
      await datasets.locator('[data-task-row-key="dataset:office|task:office-one"] td[data-table-column-key="task"]').click();
      await expect(datasets.locator(".file-markdown h4")).toHaveText("Task instructions");
      await expect(datasets.locator(".file-markdown table")).toBeVisible();
      if (role === "guest") await expect(datasets.getByRole("button", { name: /Download/ })).toHaveCount(0);
      else {
        const file = await downloadFrom(page, datasets.getByRole("button", { name: "Download file" }));
        expect(file.name).toBe("instruction.md");
        expect(file.bytes.toString()).toContain("Create the requested artifact");
      }
      await datasets.locator("[data-file-preview-toggle]").click();
      await expect(datasets.locator("[data-harbor-editor]")).toBeVisible();
      await expect(datasets.locator("[data-harbor-editor]")).toHaveValue(/# Task instructions/);
      await datasets.locator("[data-file-preview-toggle]").click();
      await expect(datasets.locator(".file-markdown")).toBeVisible();
      await page.screenshot({ path: `.local/dataset-markdown-${role}.png` });
    } finally { await stopFixture(fixture); }
  });
}

test("download permissions apply to an open session and Task downloads preserve the editor draft", async ({ page, browser }) => {
  const fixture = await startFixture({ PEVAL_E2E_TABLES: "1", PEVAL_E2E_PASSWORD: "admin-secret", PEVAL_E2E_ANNOTATOR_PASSWORD: "ann-secret" });
  const reader = await browser.newContext();
  try {
    const origin = { Origin: fixture.origin };
    const login = await page.request.post(fixture.origin + "/api/session", { headers: origin, data: { password: "admin-secret" } });
    expect(login.ok()).toBe(true);
    const ann = await reader.request.post(fixture.origin + "/api/session", { headers: origin, data: { role: "annotator", password: "ann-secret", user_id: "reader" } });
    expect(ann.ok()).toBe(true);
    const location = fixture.origin + "/datasets?dataset=editable&task=first&file=task.toml";
    await page.goto(location);
    const editor = page.locator("[data-harbor-editor]");
    await expect(editor).toBeEditable();
    const savedText = await editor.inputValue();
    await editor.fill("pending edits");
    const saved = await downloadFrom(page, page.getByRole("button", { name: "Download file" }));
    expect(saved.bytes.toString().replaceAll("\r\n", "\n")).toBe(savedText);
    await downloadFrom(page, page.getByRole("button", { name: "Download Task ZIP" }));
    await expect(editor).toHaveValue("pending edits");
    const reviewer = await reader.newPage();
    await reviewer.goto(location);
    const zip = reviewer.getByRole("button", { name: "Download Task ZIP" });
    await expect(zip).toBeVisible();
    const config = await page.context().newPage();
    await config.goto(location);
    const ownZip = config.getByRole("button", { name: "Download Task ZIP" });
    await expect(ownZip).toBeVisible();
    await config.getByRole("link", { name: "Configuration", exact: true }).click();
    const form = config.locator("[data-file-download-policy]");
    await expect(form.getByLabel("Admin", { exact: true })).toBeChecked();
    await expect(form.getByLabel("Guest")).not.toBeChecked();
    await form.getByLabel("Admin", { exact: true }).uncheck();
    await form.getByLabel("Annotator").uncheck();
    await form.getByLabel("Guest").check();
    await config.locator("[data-timezone-mode]").selectOption("specific");
    await config.locator("[data-timezone-name]").fill("Asia/Tokyo");
    await config.locator("[data-timezone-save]").click();
    await expect(config.locator("[data-timezone-status]")).toBeVisible();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form.getByText("Download permissions saved", { exact: true })).toBeVisible();
    await config.locator('[data-workspace-route="datasets"]').click();
    await expect(config.locator("[data-harbor-editor]")).toHaveValue(savedText);
    await expect(ownZip).toBeHidden();
    const [denied] = await Promise.all([reviewer.waitForResponse(response => response.url().endsWith("/archive.zip")), zip.click()]);
    expect(denied.status()).toBe(403);
    await expect(zip).toBeHidden();
    await reviewer.reload();
    await expect(reviewer.locator("[data-harbor-editor]")).toHaveValue(savedText);
    await expect(zip).toBeHidden();
    await reader.clearCookies();
    await reviewer.reload();
    await expect(zip).toBeVisible();
    await expect(editor).toHaveValue("pending edits");
  } finally {
    await reader.close();
    await stopFixture(fixture);
  }
});

test("a retained Trial remains inspectable after its registered Task disappears", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PEVAL_E2E_MISSING_TASK: "1", PEVAL_E2E_PASSWORD: "fixture-secret", PYTHONPATH: process.cwd() });
  try {
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const sidebar = page.locator("#detail-sidebar");
    await expect(sidebar.locator(".verification-summary")).toContainText("0.676");
    await expect(sidebar.locator(".verification-metrics")).toContainText("0.8 × 0.62 + 0.2 × 0.9 = 0.676");
    await sidebar.getByRole("tab", { name: "Trajectory", exact: true }).click();
    await expect(sidebar.locator('[data-trial-panel="trajectory"]')).toContainText("Trajectory unavailable");
    await sidebar.getByRole("tab", { name: "Verification", exact: true }).click();
    await expect(sidebar.locator(".verification-metrics")).toBeVisible();
  } finally { await stopFixture(fixture); }
});

test("raw verification files use the full preview height with one scroll area", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PYTHONPATH: process.cwd() });
  try {
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const verification = page.locator('#detail-sidebar [data-trial-panel="verification"]');
    await verification.locator('.harbor-file-row[title="verifier/judge/rubric-0001.json"]').click();
    await expect(verification.locator(".json-view")).toBeVisible();
    await choosePreviewCommand(verification, "View", "Raw");
    await expect(verification.locator(".verification-raw")).toContainText("Retained scoring context.");
    for (const viewport of [{ width: 1440, height: 900 }, { width: 1440, height: 650 }, { width: 390, height: 900 }]) {
      await page.setViewportSize(viewport);
      const summaryItems = page.locator("#detail-sidebar .verification-summary > div");
      await expect.poll(() => summaryItems.evaluateAll(items =>
        items.filter(item => item.offsetTop === items[0].offsetTop).length
      )).toBe(viewport.width === 390 ? 2 : 4);
      const content = verification.locator(".verification-content");
      const geometry = await content.evaluate(pane => {
        const raw = pane.querySelector(".verification-raw");
        const preview = pane.closest(".verification-preview");
        return {
          paneHeight: pane.clientHeight,
          paneScrollHeight: pane.scrollHeight,
          rawHeight: raw.clientHeight,
          rawScrollHeight: raw.scrollHeight,
          unusedHeight: preview.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom,
        };
      });
      expect(geometry.paneHeight).toBeGreaterThan(0);
      expect(geometry.rawHeight).toBeGreaterThan(geometry.paneHeight);
      expect(geometry.rawScrollHeight - geometry.rawHeight).toBeLessThanOrEqual(3);
      expect(geometry.paneScrollHeight).toBeGreaterThan(geometry.paneHeight);
      expect(Math.abs(geometry.unusedHeight)).toBeLessThanOrEqual(3);
      await content.hover();
      await page.mouse.wheel(0, geometry.paneScrollHeight);
      await expect.poll(() => content.evaluate(pane => Math.abs(pane.scrollHeight - pane.clientHeight - pane.scrollTop))).toBeLessThanOrEqual(3);
    }
  } finally { await stopFixture(fixture); }
});

test("JSON starts fully expanded, supports keyboard folding, and raw copy preserves the source", async ({ page, context }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PYTHONPATH: process.cwd() });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const verification = page.locator('#detail-sidebar [data-trial-panel="verification"]');
    await verification.locator('.harbor-file-row[title="verifier/judge/rubric-0001.json"]').click();
    const messages = verification.locator('.json-view [data-json-key="messages"]');
    await expect(verification.locator(".json-view details:not([open])")).toHaveCount(0);
    await expect(messages).toHaveAttribute("open", "");
    await messages.locator(":scope > summary").press("Enter");
    await expect(messages).not.toHaveAttribute("open", "");
    await messages.locator(":scope > summary").press("Enter");
    const content = messages.locator('[data-json-key="content"]');
    await expect(content.locator(".json-string-text")).toBeVisible();
    await content.locator(":scope > summary").press("Enter");
    await expect(content.locator(".json-string-text")).toBeHidden();
    await content.locator(":scope > summary").press("Enter");
    await expect(content.locator(".json-string-text")).toBeVisible();
    await content.locator(":scope > summary").press("Enter");
    await expect(content.locator(".json-string-text")).toBeHidden();
    await choosePreviewCommand(verification, "View", "Raw");
    const original = await verification.locator(".verification-raw").textContent();
    await choosePreviewCommand(verification, "Actions", "Copy");
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(original);
    await choosePreviewCommand(verification, "View", "JSON");
    await expect(messages).toHaveAttribute("open", "");
    await expect(content).not.toHaveAttribute("open", "");
    await page.setViewportSize({ width: 390, height: 900 });
    expect(await verification.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(false);
    const toolbar = verification.locator("[data-verification-actions]");
    const viewTrigger = toolbar.getByText("View", { exact: true });
    await viewTrigger.press("Enter");
    const rawCommand = toolbar.getByRole("button", { name: "Raw", exact: true });
    await rawCommand.press("Escape");
    await expect(viewTrigger).toBeFocused();
    await expect(rawCommand).toBeHidden();
    await choosePreviewCommand(verification, "View", "Raw");
    await expect(verification.locator(".verification-raw")).toHaveText(original);
  } finally { await stopFixture(fixture); }
});

test("Task and Trial browsers preview animated images, SVGs, and sandboxed HTML with Expand modal", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PEVAL_E2E_MEDIA: "1", PYTHONPATH: process.cwd() });
  try {
    await page.goto(fixture.origin);
    const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
    const trial = catalog.items.find(row => row.task_name === "workbuddy/office-one");
    await page.locator(`.trajectory-row[data-source-key="${trial.source_key}"]`).click();
    const verification = page.locator('#detail-sidebar [data-trial-panel="verification"]');

    // Animated WebP image preview + Expand modal + Zoom + Replay + Escape
    await verification.locator('.harbor-file-row[title="verifier/artifact_images/preview.webp"]').click();
    const img = verification.locator(".media-preview-img");
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
    await choosePreviewCommand(verification, "View", "Expand");
    const modal = page.locator("[data-media-modal]");
    await expect(modal).toBeVisible();
    await modal.locator("[data-media-zoom]").click();
    await expect(modal.locator(".media-modal-stage")).toHaveClass(/is-actual-size/);
    await modal.locator("[data-media-replay]").click();
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
    await expect(verification.locator("[data-verification-actions]").getByText("View", { exact: true })).toBeFocused();

    // Animated SVG preview + Raw toggle + Expand
    await verification.locator('.harbor-file-row[title="artifacts/demo/pelican.svg"]').click();
    await expect(verification.locator(".media-preview-img")).toBeVisible();
    await choosePreviewCommand(verification, "View", "Raw");
    await expect(verification.locator(".verification-raw")).toContainText("<animate");
    await choosePreviewCommand(verification, "View", "Preview");
    await expect(verification.locator(".media-preview-img")).toBeVisible();

    // Sandboxed HTML page with sibling JS/CSS + Expand modal
    await verification.locator('.harbor-file-row[title="artifacts/demo/index.html"]').click();
    const frame = verification.locator("iframe.media-preview-frame");
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    await expect(verification.frameLocator("iframe.media-preview-frame").locator("#status")).toHaveText("sibling-script-ran+esm");
    await choosePreviewCommand(verification, "View", "Expand");
    await expect(page.locator("[data-media-modal] iframe.media-modal-frame")).toBeVisible();
    await expect(page.frameLocator("[data-media-modal] iframe.media-modal-frame").locator("#status")).toHaveText("sibling-script-ran+esm");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-media-modal]")).toHaveCount(0);

    // Task file preview in Datasets page (PNG + HTML + Expand)
    await page.goto(`${fixture.origin}/datasets`);
    const datasets = page.locator("[data-harbor-workbench]");
    await datasets.locator('[data-task-row-key="dataset:office|task:office-one"]').click();
    await datasets.locator('.harbor-file-row[title="assets/banner.png"]').click();
    await expect(datasets.locator(".media-preview-img")).toBeVisible();
    await datasets.locator('.harbor-file-row[title="assets/index.html"]').click();
    await expect(datasets.frameLocator("iframe.media-preview-frame").locator("#status")).toHaveText("sibling-script-ran+esm");
    await datasets.locator("[data-media-expand]").click();
    await expect(page.locator("[data-media-modal] iframe.media-modal-frame")).toBeVisible();
    await page.keyboard.press("Escape");

    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(overflow).toBe(false);
    }
  } finally { await stopFixture(fixture); }
});
