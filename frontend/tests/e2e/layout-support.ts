// What every screen of the layout system (src/kit/README.md, "Layout system") keeps at every width: the window widths the
// layout specs open, the width class main has at each, and the checks that hold on any page.
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** A phone, a small laptop, two laptops, a desktop, a large desktop and an ultra-wide one. */
export const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3440, height: 1440 },
] as const;

export type WidthClass = "S" | "M" | "L" | "XL" | "XXL";

/** main's width class in a window this wide: from 761px the rail takes 212px and main's padding 56px. */
export function widthClass(window: number): WidthClass {
  const main = window <= 760 ? window : window - 212 - 56;
  return main >= 2240 ? "XXL" : main >= 1440 ? "XL" : main >= 1024 ? "L" : main >= 640 ? "M" : "S";
}

/** main's content width in a window this wide (the rail, main's padding and its scrollbar gutter taken off above 760px). */
export const mainWidth = (window: number) => (window <= 760 ? window : window - 268);

/** Whether `Cols from="m"` stands its columns side by side in a window this wide: main 61rem (976px) and wider. */
export const besideFromM = (window: number) => mainWidth(window) >= 976;

const ORDER: WidthClass[] = ["S", "M", "L", "XL", "XXL"];
/** Whether the class `at` is `from` or wider. */
export const atLeast = (at: WidthClass, from: WidthClass) => ORDER.indexOf(at) >= ORDER.indexOf(from);

export async function load(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The panel whose title is `title`. */
export const panel = (page: Page, title: string) =>
  page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: title, exact: true }) });

export async function box(target: Locator) {
  const b = await target.boundingBox();
  expect(b, "the part is on the page").not.toBeNull();
  return b!;
}

/** The page never scrolls sideways. */
export async function noSideScroll(page: Page) {
  const { scroll, client, panes } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    // a pane scrolls up and down only: nothing in it is wider than it (a table or a code block that is scrolls inside itself)
    panes: [...document.querySelectorAll<HTMLElement>("main, .fd-pane-scroll")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`),
  }));
  expect(scroll).toBeLessThanOrEqual(client);
  expect(panes, "no pane scrolls sideways").toEqual([]);
}

/** One scroller names the page's scroll timeline, which the page head compacts on (README.md, "Columns"). */
export async function onePageTimeline(page: Page) {
  const named = await page.evaluate(
    () => [...document.querySelectorAll("*")].filter((el) => getComputedStyle(el).getPropertyValue("scroll-timeline-name").includes("--fd-page")).length,
  );
  expect(named).toBe(1);
}

/** No text on the page is smaller than the type floor, 14px (README.md, "Type"). */
export async function typeFloor(page: Page) {
  const small = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || !node.textContent?.trim() || el.closest("[aria-hidden='true'], .fd-sr, svg")) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (size < 14 && el.getClientRects().length) found.push(`${size}px: ${node.textContent.trim().slice(0, 40)}`);
    }
    return found;
  });
  expect(small).toEqual([]);
}

/** Every column of the page's tables keeps the room it asks for (its `room`, or a time's, a status's or a source's), which a
 *  table gives where its place holds the rooms of all its columns (README.md, "Records"). Call it where that holds. */
export async function roomsKept(page: Page) {
  const short = await page.locator("main table.fd-table thead th").evaluateAll((ths) =>
    ths.flatMap((th) => {
      const room = getComputedStyle(th).getPropertyValue("--fd-th-room").trim();
      if (!room || !th.getClientRects().length) return [];
      const px = room.endsWith("rem") ? parseFloat(room) * 16 : parseFloat(room);
      const width = th.getBoundingClientRect().width;
      return width + 0.5 < px ? [`${th.textContent}: ${Math.round(width)}px of ${px}px`] : [];
    }),
  );
  expect(short, "every column keeps its room").toEqual([]);
}

/** How many lines each element `selector` finds takes: the tops of its parts (`.fd-whole`) or of its line boxes. */
export const linesOf = (where: Locator, selector: string) =>
  where.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const parts = el.querySelectorAll(".fd-whole");
      const rects = parts.length ? [...parts].map((p) => p.getBoundingClientRect()) : [...el.getClientRects()];
      return new Set(rects.map((r) => Math.round(r.top))).size;
    }),
  );
