// Counters and status words that open a filtered list (the kit's `href`): in real Chromium at the widths and schemes of
// the Playwright projects (phone, tablet, desktop; dark and light) they must not overflow the page and must not move
// anything when they are hovered or focused (the link look is only colour and underline).
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { dashboardStatus } from "../mocks/fixtures/dashboard";
import { expect, showInHead, test } from "./fixtures";

async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The size and place of every box on the page that is not the one hovered: hover must not change any of them. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main *")].slice(0, 400).map((el) => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    }),
  );

async function noShift(page: Page, link: Locator) {
  await link.scrollIntoViewIfNeeded();
  const before = await boxes(page);
  const own = await link.boundingBox();
  await link.hover();
  expect(await boxes(page)).toEqual(before);
  // focus leaves the link and comes back (not by Tab: the next stop may be a scrolling box, and focusing that scrolls the page on purpose)
  await link.focus();
  await link.evaluate((el) => (el as HTMLElement).blur());
  await link.focus();
  expect(await boxes(page)).toEqual(before);
  expect(await link.boundingBox()).toEqual(own);
}

test.describe("linked counters and status words", () => {
  test("the dashboard's counters are links that fit the page and do not move on hover or focus", async ({ page, network }) => {
    network.use(http.get("/api/status", () => HttpResponse.json(dashboardStatus())));
    await open(page, "#/dashboard");
    const counters = page.locator("main a.fd-counter");
    await expect(counters.first()).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await noShift(page, counters.first());
    const cursor = await counters.first().evaluate((el) => getComputedStyle(el).cursor);
    expect(cursor).toBe("pointer");
  });

  test("the level counters and the level words of the app log are links that do not move on hover or focus", async ({ page }) => {
    await open(page, "#/logs/app");
    const counter = page.locator("main a.fd-counter").first();
    await expect(counter).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await noShift(page, counter);
    const word = page.locator("main td a.fd-link").first();
    await expect(word).toBeVisible();
    await noShift(page, word);
  });

  test("the status words of the jobs list are links and the page keeps its width", async ({ page }) => {
    await open(page, "#/jobs");
    const word = page.locator("main a.fd-link").first();
    await expect(word).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await noShift(page, word);
  });

  test("a page opened with a filter keeps its width and shows the filter", async ({ page }) => {
    await open(page, "#/logs/llm?status=error&model=test-worker");
    // on a narrow screen the page head keeps its filters behind the filter button
    await showInHead(page.getByRole("button", { name: "Clear the model filter" }));
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
});
