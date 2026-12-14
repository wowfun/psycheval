import { test, expect } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

for (const locale of ["en", "zh-CN"]) for (const role of ["admin", "guest"]) {
  test(`collections ${locale} ${role}: tables, notes, sidebars and responsive layout`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    const fixture = await startFixture({ PEVAL_E2E_TABLES: "1", PEVAL_E2E_COLLECTIONS: "1",
      PEVAL_E2E_LOCALE: locale, ...(role === "guest" ? { PEVAL_E2E_PASSWORD: "secret" } : {}), PYTHONPATH: process.cwd() });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    try {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto(`${fixture.origin}/datasets`);
      const datasets = page.locator("[data-dataset-collections]");
      const tasks = page.locator("[data-harbor-overview]");
      const taskRows = tasks.locator("tbody tr");
      await expect(taskRows).toHaveCount(3);
      const editable = datasets.locator('[data-dataset-row="editable"]');
      await expect(editable.locator('[data-table-column-key="tasks"]')).toHaveText("2");
      await datasets.locator(".column-control > summary").click();
      await datasets.locator('[data-column-visible="note"]').check();
      await datasets.locator('[data-column-visible="reports"]').check();
      await datasets.locator("[data-column-apply]").click();
      if (role === "admin") {
        await editable.locator(".select-box").click();
        await expect(taskRows).toHaveCount(3);
        const note = editable.locator('[data-table-column-key="note"]');
        await note.dblclick();
        await note.locator("textarea").fill("# 中文备注\n\nSecond line");
        await note.getByRole("button", { name: locale === "en" ? "Save" : "保存", exact: true }).click();
        await expect(note.locator("textarea")).toHaveCount(0);
        const saved = await (await page.request.get(`${fixture.origin}/api/collections/datasets`)).json();
        expect(saved.datasets.find(row => row.id === "editable").note).toBe("# 中文备注\n\nSecond line");
        await note.focus(); await page.keyboard.press("Enter");
        await note.locator("textarea").fill("My conflicting draft");
        const remote = await page.request.put(`${fixture.origin}/api/collections/dataset/editable/note`, {
          data: { note: "Remote note", revision: saved.datasets.find(row => row.id === "editable").collection_revision },
        });
        expect(remote.ok()).toBe(true);
        await note.getByRole("button", { name: locale === "en" ? "Save" : "保存", exact: true }).click();
        await expect(note.locator(".table-cell-editor-status")).toContainText("Collection changed");
        await expect(note.locator("textarea")).toHaveValue("My conflicting draft");
        await note.getByRole("button", { name: locale === "en" ? "Cancel" : "取消", exact: true }).click();
      } else {
        await expect(datasets.locator('[data-table-column-key="path"], [data-table-column-key="mounts"], [data-table-row-select]')).toHaveCount(0);
        await expect(page.locator("[data-harbor-add-dataset]")).toHaveCount(0);
        await editable.locator('[data-table-column-key="note"]').dblclick();
        await expect(datasets.locator("textarea")).toHaveCount(0);
      }
      await editable.locator('[data-table-column-key="tasks"]').click();
      await expect(taskRows).toHaveCount(2);
      await datasets.locator("[data-dataset-clear]").click();
      await expect(taskRows).toHaveCount(3);
      const reports = editable.locator('[data-table-column-key="reports"] a');
      await reports.click();
      await expect(page).toHaveURL(/\/reports#view=/);
      const view = new URL(page.url()).hash.slice("#view=".length);
      expect(JSON.parse(Buffer.from(view, "base64url").toString()).query.datasets).toEqual(["editable"]);
      await expect(page.locator('[data-workspace-page="reports"]')).toBeVisible();
      await page.goBack();
      await expect(taskRows).toHaveCount(3);
      const first = taskRows.filter({ has: page.locator('[data-table-column-key="task"]', { hasText: /^first$/ }) });
      await first.locator('[data-table-column-key="instruction"]').click();
      const sidebar = page.locator('[data-sidebar-id="dataset-task"]');
      await expect(sidebar).toBeVisible();
      await expect(sidebar.locator("[data-harbor-editor]")).not.toHaveValue("");
      if (role === "admin") {
        const editor = sidebar.locator("[data-harbor-editor]");
        await sidebar.getByRole("button", { name: locale === "en" ? "Raw" : "原文", exact: true }).click();
        await editor.fill("Unsaved 中文 draft");
        page.once("dialog", dialog => dialog.dismiss());
        await taskRows.filter({ has: page.locator('[data-table-column-key="task"]', { hasText: /^second$/ }) }).locator('[data-table-column-key="instruction"]').click();
        await expect(editor).toHaveValue("Unsaved 中文 draft");
        await page.locator('nav [data-workspace-route="jobs"]').click();
        await page.locator('nav [data-workspace-route="datasets"]').click();
        await expect(sidebar).toBeVisible();
        await expect(editor).toHaveValue("Unsaved 中文 draft");
      } else {
        await expect(sidebar.locator("[data-harbor-editor]")).toHaveAttribute("readonly", "");
      }
      await expect(page.locator("[data-harbor-workbench-status]")).toBeHidden();
      await page.screenshot({ path: testInfo.outputPath(`datasets-${locale}-${role}-desktop.png`) });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(sidebar).toBeInViewport();
      const fileTree = sidebar.locator("[data-harbor-file-tree]");
      await expect(fileTree).toBeVisible();
      const filesBox = await fileTree.boundingBox();
      const editorBox = await sidebar.locator(".harbor-editor-head").boundingBox();
      expect(filesBox.y + filesBox.height).toBeLessThanOrEqual(editorBox.y + 1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`datasets-${locale}-${role}-mobile.png`) });
      const openMain = sidebar.locator("[data-open-main]");
      await openMain.click();
      const closeLabel = locale === "en" ? "Close" : "关闭";
      const mainLabel = locale === "en" ? "Close main detail" : "关闭主区详情";
      const mainClose = page.getByRole("button", { name: mainLabel, exact: true });
      const sidebarClose = sidebar.getByRole("button", { name: closeLabel, exact: true });
      for (const [button, label] of [[mainClose, mainLabel], [sidebarClose, closeLabel]]) {
        await expect(button).toHaveText("×");
        await expect(button).toHaveAttribute("title", label);
      }
      const tabBounds = await page.locator("#main-task-reader-tab").boundingBox();
      const closeBounds = await mainClose.boundingBox();
      expect(closeBounds.y).toBeLessThan(tabBounds.y + tabBounds.height);
      expect(closeBounds.width).toEqual(closeBounds.height);
      await mainClose.press("Enter");
      await expect(openMain).toBeFocused();
      if (role === "admin") page.once("dialog", dialog => dialog.accept());
      await sidebarClose.click();
      await expect(first).toBeFocused();
      await page.locator('nav [data-workspace-route="jobs"]').click();
      const jobs = page.locator("[data-jobs-list]");
      const toolbar = page.locator("[data-jobs-collection] .table-region-actions");
      await expect(jobs.locator("tbody tr")).toHaveCount(2);
      await expect(jobs.locator('[data-table-column-key="actions"]')).toHaveCount(0);
      await toolbar.locator("[data-jobs-columns] summary").click();
      await expect(toolbar.locator('[data-column-visible="actions"]')).toHaveCount(0);
      await expect(toolbar.locator('[data-column-visible="harness"]')).not.toBeChecked();
      await toolbar.locator("[data-column-search]").press("Escape");
      if (role === "guest") {
        await expect(toolbar.locator(".toolbar-menu")).toHaveCount(0);
        await expect(toolbar.locator('[data-column-visible="mounts"]')).toHaveCount(0);
        await expect(jobs.locator('[data-table-column-key="path"], [data-table-column-key="mounts"], [data-table-row-select]')).toHaveCount(0);
        await expect(page.locator("[data-jobs-mounts]")).toHaveCount(0);
      }
      const ended = jobs.locator("tbody tr").filter({ hasText: "ended" });
      await ended.locator("[data-job-rule-count]").click();
      const jobDetail = page.locator('[data-sidebar-id="jobs-detail"]');
      const rule = jobDetail.locator("[data-job-rule]");
      await expect(rule.locator("output")).toContainText("1 / 1");
      const taskSearch = rule.locator("[data-task-option-search]");
      await taskSearch.fill("no-such-task");
      await expect(rule.locator('[data-rule-field="task"] option:not([hidden])')).toHaveCount(0);
      await taskSearch.fill("");
      await rule.locator("[data-numeric-expression]").fill("x=null");
      await expect(rule.locator("output")).toContainText("0 / 1");
      if (role === "admin") {
        const url = `${fixture.origin}/api/collections/jobs/${await ended.getAttribute("data-select-job")}/leaderboard-rule`;
        const { revision } = await (await page.request.get(url)).json();
        const saved = await page.request.put(url, { data: { revision, rule: { mode: "exclude", conditions: { score: { op: "lt", value: 0 } } } } });
        expect(saved.ok()).toBeTruthy();
        await rule.locator("[data-save]").click();
        await expect(rule.locator("[data-rule-conflict]")).toContainText("exclude");
        await expect(rule.locator("[data-numeric-expression]")).toHaveValue("x=null");
        await rule.locator("[data-save]").click();
        await expect(ended.locator("[data-job-rule-count]")).toContainText("·");
        await rule.locator("[data-remove]").click();
        await expect(rule.locator("output")).toContainText("1 / 1");
      } else await expect(rule.locator("[data-save]")).toHaveCount(0);
      await rule.locator("summary").click();
      await expect(jobDetail.locator(".job-result")).toHaveCount(1);
      await expect(jobDetail.locator("[data-job-stop]")).toHaveCount(0);
      const scoreBox = await jobDetail.locator(".job-result > span").boundingBox();
      const linkBox = await jobDetail.locator(".job-result > a").boundingBox();
      expect(Math.abs(scoreBox.y - linkBox.y)).toBeLessThan(2);
      await page.screenshot({ path: testInfo.outputPath(`jobs-${locale}-${role}-mobile.png`) });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await expect.poll(async () => (
        await jobDetail.locator(".job-result > strong").boundingBox()
      )?.width ?? 0).toBeGreaterThan(200);
      await jobDetail.locator("[data-sidebar-close]").click();
      // A checkbox edits the Run draft; opening Task details does not select it.
      const runTasks = page.locator("[data-job-tasks]");
      const check = runTasks.locator('[data-table-row-select="editable/first"]');
      await check.focus(); await page.keyboard.press("Space");
      await page.locator("[data-job-search]").fill("third");
      await expect(runTasks.locator("tbody tr")).toHaveCount(1);
      await runTasks.locator('[data-table-column-key="task"]').click();
      await expect(page.locator('[data-sidebar-id="jobs-task"]')).toBeVisible();
      await expect(runTasks.locator('[data-table-row-select="other/third"]')).not.toBeChecked();
      await page.locator('[data-sidebar-id="jobs-task"] [data-sidebar-close]').click();
      await page.locator("[data-job-search]").fill("");
      await expect(check).toBeChecked();
      if (role === "admin") {
        await page.locator("[data-jobs-collection] .toolbar-actions-menu > summary").click();
        await expect(toolbar.locator("[data-jobs-archive-selected]")).toBeDisabled();
        await expect(toolbar.locator("[data-jobs-restore-selected]")).toBeDisabled();
        await page.locator("[data-jobs-mounts]").click();
        await expect(page.locator("[data-harbor-mount-config]")).toContainText("collections");
        await page.locator(".registry-manager-panel [data-close]").click();
        await expect(toolbar.locator(".toolbar-actions-menu > summary")).toBeFocused();
        const before = (await (await page.request.get(`${fixture.origin}/api/catalog`)).json()).total;
        await ended.locator(".select-box").click();
        await page.locator("[data-jobs-collection] .toolbar-actions-menu > summary").click();
        await page.locator("[data-jobs-archive-selected]").click();
        await expect(jobs.locator("tbody tr")).toHaveCount(1);
        expect((await (await page.request.get(`${fixture.origin}/api/catalog`)).json()).total).toBe(before - 1);
        await page.locator("[data-jobs-collection] .toolbar-view-menu > summary").click();
        await page.locator("[data-jobs-show-archived]").check();
        await expect(jobs.locator("tbody tr")).toHaveCount(2);
        await ended.locator(".select-box").click();
        await page.locator("[data-jobs-collection] .toolbar-actions-menu > summary").click();
        await page.locator("[data-jobs-restore-selected]").click();
        await expect.poll(async () => (await (await page.request.get(`${fixture.origin}/api/catalog`)).json()).total).toBe(before);
      }
      await page.screenshot({ path: testInfo.outputPath(`jobs-${locale}-${role}-desktop.png`) });
      expect(errors).toEqual([]);
    } finally { await stopFixture(fixture); }
  });
}
