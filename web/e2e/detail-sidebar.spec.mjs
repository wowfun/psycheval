import { test, expect } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";
import { encodeWorkspaceLocation } from "../../src/psycheval/assets/web/app/workspace-location.js";

async function expectSummaryColumns(reader, count) {
  const items = reader.locator(".verification-summary > div");
  await expect.poll(() => items.evaluateAll(fields =>
    fields.filter(field => field.offsetTop === fields[0].offsetTop).length
  )).toBe(count);
}

test("closing the main Trial detail keeps offscreen metric descriptions inside the leaderboard", async ({ page }) => {
  const fixture = await startFixture({ PEVAL_E2E_LINKS: "1", PEVAL_E2E_LOCALE: "zh-CN" });
  try {
    await page.goto(fixture.origin);
    const table = page.locator("#leaderboard .table-wrap").first();
    const hint = table.locator('td[data-table-column-key="total_tool_calls"] .sr-only').first();
    await expect(hint).toContainText("部分覆盖");
    await page.locator(".trajectory-row").first().click();
    const sidebar = page.locator("#detail-sidebar");
    for (const width of [1408, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await table.evaluate(node => { node.scrollLeft = 0; });
      const bounds = await sidebar.boundingBox();
      const tableBounds = await table.boundingBox();
      expect((await hint.boundingBox()).x).toBeGreaterThan(tableBounds.x + tableBounds.width);
      await sidebar.locator("[data-open-main]").click();
      await page.getByRole("button", { name: "关闭主区详情", exact: true }).click();
      await expect(sidebar).toBeVisible();
      expect(await sidebar.boundingBox()).toEqual(bounds);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(await table.evaluate(node => { node.scrollLeft = 100; return node.scrollLeft; })).toBeGreaterThan(0);
      expect(await page.evaluate(() => window.scrollX)).toBe(0);
    }
    await sidebar.locator("[data-open-main]").click();
    await sidebar.locator("[data-sidebar-close]").click();
    const pinned = page.locator("#main-trial-reader");
    await expect(pinned).toBeInViewport();
    expect((await pinned.boundingBox()).height).toBeGreaterThan(300);
    const tab = page.locator("#main-trial-reader-tab");
    await tab.press("Home");
    await expect(page.locator("#main-trial-list-tab")).toBeFocused();
    await page.keyboard.press("End");
    await expect(tab).toBeFocused();
  } finally { await stopFixture(fixture); }
});

for (const role of ["guest", "admin"]) {
  test.describe(role, () => {
    let fixture;
    test.beforeAll(async () => { fixture = await startFixture({ PEVAL_E2E_VERIFICATION: "1", PYTHONPATH: process.cwd(),
      ...(role === "guest" ? { PEVAL_E2E_PASSWORD: "fixture-secret" } : {}) });
    });
    test.afterAll(async () => { await stopFixture(fixture); });

    test("sees applicable Trial tabs across source switches and shared-link restoration", async ({ page }, testInfo) => {
      await page.goto(fixture.origin);
      const catalog = await (await page.request.get(`${fixture.origin}/api/catalog`)).json();
      const imported = catalog.items.find(row => row.adapter !== "harbor");
      const harbor = catalog.items.find(row => row.task_name === "workbuddy/office-one");
      const requests = [];
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (/^\/api\/verification-files\/|^\/api\/harbor\/datasets\/[^/]+\/tasks\//.test(path)) requests.push(path);
      });
      const sidebar = page.locator("#detail-sidebar");
      const tabs = sidebar.getByRole("tab");
      const importedTabs = ["Trajectory", "Info", "Timing"];
      const trajectoryTab = sidebar.getByRole("tab", { name: "Trajectory", exact: true });
      const trajectory = sidebar.locator('[data-trial-panel="trajectory"]');

      await page.locator(`.trajectory-row[data-source-key="${imported.source_key}"]`).click();
      await expect(tabs).toHaveText(importedTabs);
      await expect(trajectoryTab).toHaveAttribute("aria-selected", "true");
      await expect(trajectory).toBeVisible();
      await expect(sidebar.locator('[data-trial-panel]')).toHaveCount(3);
      await trajectoryTab.focus();
      for (const [key, activeTab] of [["ArrowLeft", "Timing"], ["ArrowRight", "Trajectory"], ["End", "Timing"], ["Home", "Trajectory"]]) {
        await page.keyboard.press(key);
        const active = sidebar.getByRole("tab", { name: activeTab, exact: true });
        await expect(active).toBeFocused();
        await expect(active).toHaveAttribute("aria-selected", "true");
      }
      expect(requests).toEqual([]);

      await page.locator(`.trajectory-row[data-source-key="${harbor.source_key}"]`).click();
      await expect(tabs).toHaveText(["Verification", "Task", ...importedTabs]);
      await expect(sidebar.locator('[data-trial-panel="verification"]')).toBeVisible();
      await expect(sidebar.locator(".verification-metrics")).toContainText("0.676");
      if (role === "guest") {
        const panel = sidebar.locator('[data-trial-panel="verification"]');
        await expect(panel.locator("[data-trial-review-comments]")).toBeEmpty();
        expect(await panel.evaluate(node =>
          node.clientHeight - node.querySelector("[data-verification-browser]").clientHeight
        )).toBeLessThanOrEqual(1);
      }
      await expect(sidebar.locator(".verification-summary dt")).not.toContainText(["Score source"]);
      await sidebar.getByRole("tab", { name: "Task", exact: true }).click();
      await expect(sidebar.locator("[data-harbor-editor]")).toHaveValue(/Create the requested artifact/);
      const separator = sidebar.getByRole("separator");
      await separator.press("ArrowRight");
      const table = page.locator("#leaderboard .table-wrap").first();
      const listState = await table.evaluateHandle(node => {
        node.scrollLeft = node.scrollWidth;
        return { node, parent: node.closest(".workspace-main-scroll").parentElement, left: node.scrollLeft };
      });
      expect(await listState.evaluate(({ left }) => left)).toBeGreaterThan(0);
      const originalBounds = await sidebar.boundingBox();
      const originalFile = await sidebar.locator("[data-harbor-editor-path]").textContent();
      await sidebar.locator("[data-open-main]").click();
      const main = page.locator("#main-trial-reader");
      const sidebarFields = await sidebar.locator(".verification-summary dt, .verification-summary dd").allTextContents();
      await expect(main.locator(".verification-summary dt, .verification-summary dd")).toHaveText(sidebarFields);
      for (const reader of [main, sidebar]) await expectSummaryColumns(reader, 4);
      await expect(main.getByRole("tab", { name: "Task", exact: true })).toHaveAttribute("aria-selected", "true");
      await expect(main.locator("[data-harbor-editor]")).toHaveValue(/Create the requested artifact/);
      expect(await sidebar.boundingBox()).toEqual(originalBounds);
      await expect(sidebar.locator("[data-harbor-editor-path]")).toHaveText(originalFile);
      const pinnedBounds = await main.boundingBox();
      expect(pinnedBounds.x + pinnedBounds.width).toBeLessThanOrEqual(originalBounds.x);
      const otherFile = main.locator(".harbor-file-row.kind-file").filter({ hasText: "judge.yaml" }).first();
      const otherPath = await otherFile.getAttribute("title");
      await otherFile.click();
      await main.getByRole("tab", { name: "Info", exact: true }).click();
      await main.getByRole("tab", { name: "Task", exact: true }).click();
      await expect(main.locator("[data-harbor-editor-path]")).toHaveText(otherPath);
      const sidebarFile = sidebar.locator(".harbor-file-row.kind-file").filter({ hasText: "judge.yaml" }).first();
      await sidebarFile.click();
      const detailRoute = "**/api/harbor/datasets/*/tasks/*";
      let retry = false;
      await page.route(detailRoute, async route => {
        if (!retry) {
          retry = true;
          await route.fulfill({ status: 503, json: { detail: "Task inventory temporarily unavailable" } });
          return;
        }
        const response = await route.fetch();
        const detail = await response.json();
        detail.tree = detail.tree.filter(item => item.path !== otherPath);
        await route.fulfill({ response, json: detail });
      });
      await sidebar.locator("[data-open-main]").click();
      await expect(main.locator("[data-harbor-editor]")).toHaveValue(/temporarily unavailable/);
      await main.getByRole("tab", { name: "Info", exact: true }).click();
      await main.getByRole("tab", { name: "Task", exact: true }).click();
      await expect(main.locator("[data-harbor-editor-path]")).toHaveText(otherPath);
      await expect(main.locator("[data-harbor-editor]")).toHaveValue(/unavailable/i);
      await page.unroute(detailRoute);
      await sidebar.getByRole("tab", { name: "Verification", exact: true }).click();
      await expect(main.locator("[data-trial-panel=task]")).toBeVisible();
      await main.getByRole("tab", { name: "Info", exact: true }).click();
      await expect(sidebar.locator("[data-trial-panel=verification]")).toBeVisible();
      await page.locator("#main-trial-list-tab").click();
      expect(await listState.evaluate(({ node, parent, left }) =>
        node.closest(".workspace-main-scroll").parentElement === parent && node.scrollLeft === left)).toBe(true);
      await page.locator("#main-trial-reader-tab").click();
      await sidebar.locator('.harbor-file-row[title="verifier/judge/rubric-0001.json"]').click();
      await sidebar.locator("[data-verification-actions]").getByText("View", { exact: true }).click();
      await sidebar.getByRole("button", { name: "Raw", exact: true }).click();
      const rightContent = sidebar.locator(".verification-content");
      await expect(rightContent.locator(".verification-raw")).toBeVisible();
      const readingPosition = await rightContent.evaluate(node => {
        node.scrollTop = 120;
        return node.scrollTop;
      });
      expect(readingPosition).toBeGreaterThan(0);
      const verificationPath = await sidebar.locator("[data-verification-path]").textContent();
      await sidebar.locator("[data-open-main]").click();
      await expect(main.locator("[data-verification-path]")).toHaveText(verificationPath);
      await expect(rightContent.locator(".verification-raw")).toBeVisible();
      expect(await rightContent.evaluate(node => node.scrollTop)).toBe(readingPosition);
      await page.setViewportSize({ width: 390, height: 844 });
      const left = await main.boundingBox();
      const right = await sidebar.boundingBox();
      expect(Math.min(left.width, right.width)).toBeGreaterThan(320);
      expect(left.y + left.height).toBeLessThanOrEqual(right.y + 1);
      expect(right.y + right.height).toBeLessThanOrEqual(844);
      for (const reader of [main, sidebar]) {
        await expectSummaryColumns(reader, 2);
        const preview = reader.locator(".verification-content");
        await preview.scrollIntoViewIfNeeded();
        await expect(preview).toContainText(/./);
      }
      for (const reader of [main, sidebar]) {
        const pane = await reader.boundingBox();
        const preview = await reader.locator(".verification-content").boundingBox();
        const visibleHeight = Math.min(pane.y + pane.height, preview.y + preview.height) - Math.max(pane.y, preview.y);
        expect(visibleHeight).toBeGreaterThan(60);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await main.getByRole("tab", { name: "Info", exact: true }).click();
      await page.locator("#main-trial-list-tab").click();
      const historyLength = await page.evaluate(() => history.length);
      await page.locator(`.trajectory-row[data-source-key="${imported.source_key}"]`).click();
      await expect(tabs).toHaveText(importedTabs);
      await expect(trajectory).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("trajectory");
      expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);

      await page.locator("#main-trial-reader-tab").click();
      await expect(main.locator("[data-trial-panel=info]")).toBeVisible();
      await expect(main.getByRole("tab", { name: "Verification", exact: true })).toHaveCount(1);
      await page.locator("[data-close-main]").click();

      requests.length = 0;
      for (const tab of ["verification", "task"]) {
        const href = encodeWorkspaceLocation("home", { object: { source: imported.source_key, step: "2", tab } }, fixture.origin);
        const before = await page.evaluate(() => history.length);
        await page.goto(href);
        await expect(tabs).toHaveText(importedTabs);
        await expect(trajectoryTab).toHaveAttribute("aria-selected", "true");
        await expect(trajectory).toBeVisible();
        await expect(sidebar.locator('.step[data-step="2"]')).toHaveAttribute("open", "");
        await expect(sidebar.locator('[data-trial-panel]')).toHaveCount(3);
        await expect.poll(() => new URL(page.url()).searchParams.get("tab")).toBe("trajectory");
        expect(await page.evaluate(() => history.length)).toBe(before + 1);
        const restored = page.url();
        await page.reload();
        await expect(trajectory).toBeVisible();
        await expect(tabs).toHaveText(importedTabs);
        expect(page.url()).toBe(restored);
        expect(await page.evaluate(() => history.length)).toBe(before + 1);
      }
      expect(requests).toEqual([]);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await expect(trajectory).toBeVisible();
        expect(await sidebar.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(false);
        await page.screenshot({ path: testInfo.outputPath(`imported-trial-${width}.png`) });
      }
    });
  });
}
