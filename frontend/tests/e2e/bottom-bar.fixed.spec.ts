// The phone's bottom bar at the narrowest windows (320 and 390 px): all twelve pages are there, every label stands whole in
// its own item (none cut, none touching a neighbour or the window's edge). At both widths the twelve do not stand in the window at once
// (they did, with nine pages, at 390): the bar scrolls sideways to reach them all, with the current page already in view, and
// a tab tapped while in view keeps its place. A fixed-width spec: it sets its own window widths, so it runs in the two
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
      expect(first.map((i) => i.name)).toHaveLength(12);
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

    // the strip rests on an item's edge at both edges of the window: a word is whole in view or out of it, never a letter of
    // it at the edge (a strip of padding at the sides once let the "b" of benchmarks stand cut at the right edge at 390)
    for (const hash of ["#/mcp", "#/memory", "#/chat", "#/proposals", "#/logs/llm"])
      test(`on ${hash} no label stands partly in the window, as it opens and scrolled to either end`, async ({ page }) => {
        await open(page, width, hash);
        const whole = async (when: string) => {
          for (const i of await items(page)) {
            const out = i.right <= 0 || i.left >= width;
            const inView = i.left >= 0 && i.right <= width;
            expect(out || inView, `${when}: "${i.name}" (${Math.round(i.left)}–${Math.round(i.right)}) whole in view or out of it`).toBe(true);
          }
        };
        await whole("as the page opens");
        for (const end of ["start", "end"] as const) {
          await scrollBar(page, end);
          await whole(`scrolled to the ${end}`);
        }
      });

    if (width === 390) {
      test("the twelve labels are wider than the window: the bar scrolls and no label runs past its box", async ({ page }) => {
        await open(page, width, "#/benchmarks");
        const bar = await page.locator("nav.fd-bottom").evaluate((nav) => ({ scroll: nav.scrollWidth, client: nav.clientWidth }));
        expect(bar.scroll, "the bar's content is wider than the window, so it scrolls").toBeGreaterThan(bar.client);
        const cut = await page.locator("nav.fd-bottom a > span:not(.fd-count)").evaluateAll((spans) => spans.filter((s) => s.scrollWidth > s.clientWidth).map((s) => s.textContent));
        expect(cut, "labels wider than their box").toEqual([]);
      });
    }

    test("a tab tapped while in view keeps its place: the strip does not move under the finger", async ({ page }) => {
      for (const [hash, at] of [["#/dashboard", 2], ["#/settings", -2]] as const) {
        await open(page, width, hash);
        const nav = page.locator("nav.fd-bottom");
        const before = await nav.evaluate((el) => el.scrollLeft);
        const shown = await items(page);
        const tapped = shown.at(at)!;
        expect(tapped.itemLeft, `"${tapped.name}" is in view before the tap`).toBeGreaterThanOrEqual(0);
        expect(tapped.itemRight, `"${tapped.name}" is in view before the tap`).toBeLessThanOrEqual(width);
        await nav.getByRole("link", { name: tapped.name, exact: false }).first().click();
        await expect(nav.locator('[aria-current="page"]')).toContainText(tapped.name);
        await page.evaluate(() => document.fonts.ready);
        expect(await nav.evaluate((el) => el.scrollLeft), "the strip stayed where it was").toBe(before);
        const after = (await items(page)).find((i) => i.name === tapped.name)!;
        expect(Math.abs(after.itemLeft - tapped.itemLeft), `"${tapped.name}" is where it was tapped`).toBeLessThanOrEqual(1);
      }
    });

    for (const [hash, name] of [["#/dashboard", "dashboard"], ["#/benchmarks", "benchmarks"], ["#/settings", "settings"]]) {
      test(`the current page (${name}) is whole in the window when the page opens`, async ({ page }) => {
        await open(page, width, hash);
        const current = (await items(page)).find((i) => i.name === name)!;
        expect(current.left).toBeGreaterThanOrEqual(EDGE);
        expect(current.right).toBeLessThanOrEqual(width - EDGE);
      });
    }

    // the soft edge at an end of the bar (a stripe at its right end on the rules pages in the lane 6 review) is the strip's
    // sign of more pages that way: it stands where the strip has pages past the window and nowhere else; the bar has no
    // scrollbar and the page does not scroll sideways
    test("the bar's soft edge stands only at an end with more pages past it: no scrollbar, no sideways page", async ({ page }) => {
      for (const [hash, more] of [["#/rules", { left: false, right: true }], ["#/settings", { left: true, right: false }]] as const) {
        await open(page, width, hash);
        const bar = await page.locator("nav.fd-bottom").evaluate((nav: HTMLElement) => ({
          left: nav.scrollLeft > 0,
          right: nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1,
          scrollbar: nav.offsetHeight - nav.clientHeight - parseFloat(getComputedStyle(nav).borderTopWidth),
          edges: (getComputedStyle(nav).backgroundImage.match(/linear-gradient/g) ?? []).length,
          sideways: document.documentElement.scrollWidth - window.innerWidth,
        }));
        expect({ left: bar.left, right: bar.right }, `${hash}: more pages past the window`).toEqual(more);
        expect(bar.edges, "a cover and a shadow at each end").toBe(4);
        expect(bar.scrollbar, "no scrollbar under the strip").toBe(0);
        expect(bar.sideways, "the page does not scroll sideways").toBeLessThanOrEqual(0);
      }
    });
  });
}
