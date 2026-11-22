// The phone's bottom bar at the narrowest windows (320 and 390 px): all nine pages are there, every label stands whole in
// its own item (none cut, none touching a neighbour or the window's edge). At 390 px all nine stand in the window at once;
// at 320 the bar scrolls sideways to reach them all, with the current page already in view. A fixed-width spec: it sets its own window widths, so it runs in the two
// fixed-width projects (dark and light) only.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const WIDTHS = [320, 390];
const EDGE = 4; // the least air between a label and the window's edge, px

type Item = { name: string; left: number; right: number; itemLeft: number; itemRight: number };

/** The label of every page in the bar, and the box of its item, in window coordinates, as the bar is right now. */
const items = (page: Page) =>
  page.locator("nav.fd-bottom a").evaluateAll((links): Item[] =>
    links.map((a) => {
      const label = a.querySelector<HTMLElement>("span:not(.fd-count)")!;
      const text = document.createRange();
      text.selectNodeContents(label);
      const word = text.getBoundingClientRect();
      const item = a.getBoundingClientRect();
      return { name: label.textContent!, left: word.left, right: word.right, itemLeft: item.left, itemRight: item.right };
    }),
  );

const scrollBar = (page: Page, to: "start" | "end") =>
  page.locator("nav.fd-bottom").evaluate((nav, where) => {
    nav.scrollLeft = where === "start" ? 0 : nav.scrollWidth;
  }, to);

async function open(page: Page, width: number, hash: string) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const width of WIDTHS) {
  test.describe(`${width} px`, () => {
    test("every label stands whole in its item, clear of its neighbours, and the bar reaches both ends", async ({ page }) => {
      await open(page, width, "#/dashboard");
      await scrollBar(page, "start");
      const first = await items(page);
      expect(first.map((i) => i.name)).toHaveLength(9);
      expect(first[0].left, `"${first[0].name}" clear of the left edge`).toBeGreaterThanOrEqual(EDGE);
      for (const [n, i] of first.entries()) {
        expect(i.left, `"${i.name}" inside its item`).toBeGreaterThanOrEqual(i.itemLeft);
        expect(i.right, `"${i.name}" inside its item`).toBeLessThanOrEqual(i.itemRight);
        if (n > 0) expect(i.left, `"${i.name}" clear of "${first[n - 1].name}"`).toBeGreaterThan(first[n - 1].right);
      }
      await scrollBar(page, "end");
      const last = (await items(page)).at(-1)!;
      expect(last.right, `"${last.name}" clear of the right edge`).toBeLessThanOrEqual(width - EDGE);
    });

    if (width === 390) {
      test("all nine labels fit in the window at once: the bar has nothing to scroll and no label runs past its box", async ({ page }) => {
        await open(page, width, "#/benchmarks");
        const bar = await page.locator("nav.fd-bottom").evaluate((nav) => ({ scroll: nav.scrollWidth, client: nav.clientWidth, left: nav.scrollLeft }));
        expect(bar.scroll, "the bar's content is no wider than the window").toBeLessThanOrEqual(bar.client);
        expect(bar.left).toBe(0);
        const cut = await page.locator("nav.fd-bottom a > span:not(.fd-count)").evaluateAll((spans) => spans.filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent));
        expect(cut, "labels wider than their box").toEqual([]);
        for (const i of await items(page)) {
          expect(i.left, `"${i.name}" starts in the window`).toBeGreaterThanOrEqual(0);
          expect(i.right, `"${i.name}" ends in the window`).toBeLessThanOrEqual(width);
        }
      });
    }

    for (const [hash, name] of [["#/dashboard", "dashboard"], ["#/benchmarks", "benchmarks"], ["#/settings", "settings"]]) {
      test(`the current page (${name}) is whole in the window when the page opens`, async ({ page }) => {
        await open(page, width, hash);
        const current = (await items(page)).find((i) => i.name === name)!;
        expect(current.left).toBeGreaterThanOrEqual(EDGE);
        expect(current.right).toBeLessThanOrEqual(width - EDGE);
      });
    }
  });
}
