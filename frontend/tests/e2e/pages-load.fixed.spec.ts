// The built app (the Playwright server serves `vite build`) opens every page, and the pages with the script editor and the
// script diff, without an uncaught error: pages and large libraries load as chunks of their own, and a chunk that runs before
// one it needs ("Class extends value undefined") breaks every page that loads it, which the unit tests (no bundle) never see.
import { expect, test } from "./fixtures";

const PAGES = ["#/", "#/jobs", "#/approvals", "#/proposals", "#/chat", "#/mcp", "#/memory", "#/models", "#/benchmarks", "#/logs", "#/settings"];

for (const hash of PAGES) {
  test(`${hash} opens without an error`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`/${hash}`);
    await expect(page.locator("main h1, main h2").first()).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Loading…");
    expect(errors).toEqual([]);
  });
}

test("the script editor and the script diff load and run", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#/jobs/script:disk");
  await expect(page.locator(".cm-editor").first()).toBeVisible();
  await page.goto("/#/proposals/2");
  await expect(page.locator(".cm-mergeView, .cm-editor").first()).toBeVisible();
  expect(errors).toEqual([]);
});
