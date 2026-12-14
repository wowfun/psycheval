import { expect, test } from "@playwright/test";
import { startFixture, stopFixture } from "./fixture-process.mjs";

test("admin imports a platform batch, follows its filter and reviews a verdict", async ({ page }) => {
  test.setTimeout(90_000);
  const fixture = await startFixture({ PEVAL_E2E_TRIAL_IMPORT: "1", PEVAL_E2E_LOCALE: "en" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(fixture.origin + "/config");
    await expect(page.locator("[data-config-page]")).not.toHaveAttribute("inert", "");
    const form = page.locator('[data-source-kind="trial"]');
    await form.locator('[name="platform"]').selectOption("fixture");
    await form.locator('[name="path"]').fill("export.json");
    await form.locator('[name="batch_id"]').fill("Review 1");
    await form.locator('[type="submit"]').click();
    await expect(form.locator("[data-source-import-results]")).toContainText("Added 2");
    await form.getByRole("link", { name: "Open batch" }).click();
    const rows = page.locator("#leaderboard tr[data-source-key]");
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText("fixture / Review 1");
    await expect(rows.filter({ hasText: "chat-1" })).toHaveCount(1);
    await expect(rows.filter({ hasText: "dialogue-1" })).toHaveCount(1);
    const catalog = await (await page.request.get(fixture.origin + "/api/catalog")).json();
    const source = catalog.items.find(row => row.trial_name === "chat-1");
    await page.locator(`.trajectory-row[data-source-key="${source.source_key}"]`).click();
    const sidebar = page.locator("#detail-sidebar");
    const verification = sidebar.locator('[data-trial-panel="verification"]');
    await expect(verification.locator(".verification-files")).toBeHidden();
    await expect(verification).toContainText("Both checks passed.");
    const verdict = verification.locator(".verification-verdict").filter({ hasText: "Accuracy" });
    await expect(verdict).toContainText("Return the correct sum.");
    await expect(verdict).toContainText("The sum is four.");
    await verdict.locator(".trial-comments-bar summary").click();
    await verdict.locator("[data-comment-composer-open]").click();
    await verdict.locator("textarea").fill("Reviewed from the snapshot");
    const reads = [];
    page.on("request", request => {
      if (request.method() === "GET" && request.url().includes("/api/result-annotations/")) reads.push(request.url());
    });
    const catalogRefresh = page.waitForResponse(response => ["/api/catalog", "/api/catalog-queries"].includes(new URL(response.url()).pathname));
    await verdict.locator("[data-comment-submit]").click();
    await catalogRefresh;
    await expect(verdict.locator("[data-comment-id]")).toContainText("Reviewed from the snapshot");
    await sidebar.locator('[data-trial-tab="trajectory"]').click();
    await expect(sidebar.locator('[data-trial-panel="trajectory"]')).toContainText("2 + 2?");
    await sidebar.locator('[data-trial-tab="verification"]').click();
    await expect(verdict).toContainText("Reviewed from the snapshot");
    expect(reads).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await stopFixture(fixture);
  }
});
