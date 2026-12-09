// The page head on a page with little to scroll (src/kit/README.md, PageHeader): where the page would scroll less than the
// head's shrink once the head is compact, the head stays full, so a page scrolled to its end stays there and nothing scrolls
// by itself (compacting took back the room the page scrolled in, and the page rocked at its end). With room to scroll the
// same page still turns its head compact. A fixed-width spec: it sets its own window sizes, at the widths where the pages
// rocked, one for each kind of scroller (the window on a phone, the columns, a pane's body, a thread).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { load } from "./layout-support";

const CASES: [string, number][] = [
  ["#/approvals", 390],
  ["#/approvals", 768],
  ["#/benchmarks", 390],
  ["#/jobs", 390],
  ["#/jobs", 1920],
  ["#/jobs/script:disk", 390],
  ["#/jobs/script:disk", 768],
  ["#/mcp", 390],
  ["#/chat/s-files", 1280],
  ["#/chat/s-files", 1920],
];

/** The scroller the head's compaction follows (named --fd-page): the window on a phone, else the element in main that scrolls. */
function scroller() {
  const all = [document.documentElement, ...document.querySelectorAll("main, main *")] as HTMLElement[];
  return all.find((el) => {
    const style = getComputedStyle(el);
    return style.scrollTimelineName === "--fd-page" && (el === document.documentElement || /auto|scroll/.test(style.overflowY));
  })!;
}

/** Sets the window's height so that the page has about `range` px to scroll with its head full. */
async function fitRange(page: Page, width: number, range: number) {
  // at the top, the head full again, then the range
  const measure = () =>
    page.evaluate(async (src) => {
      const el = (0, eval)(`(${src})`)() as HTMLElement;
      el.scrollTo(0, 0);
      await new Promise((r) => setTimeout(r, 300));
      return el.scrollHeight - el.clientHeight;
    }, scroller.toString());
  for (let i = 0; i < 3; i++) {
    const now = await measure();
    if (Math.abs(now - range) <= 4) return now;
    await page.setViewportSize({ width, height: page.viewportSize()!.height + now - range });
  }
  return measure();
}

/** Scrolls the page to `to` (the end where null), then counts the scroll events of its scroller for a second. */
function scrollAndWatch(page: Page, to: number | null) {
  return page.evaluate(
    async ([src, to]) => {
      const el = (0, eval)(`(${src})`)() as HTMLElement;
      el.scrollTo(0, to ?? el.scrollHeight);
      await new Promise((r) => setTimeout(r, 400));
      let events = 0;
      const target = el === document.documentElement ? document : el;
      const count = () => events++;
      target.addEventListener("scroll", count);
      await new Promise((r) => setTimeout(r, 1000));
      target.removeEventListener("scroll", count);
      const head = document.querySelector("header.fd-head-sticky")!;
      return {
        events,
        top: el.scrollTop,
        max: el.scrollHeight - el.clientHeight,
        still: head.classList.contains("fd-head-still"),
        pad: parseFloat(getComputedStyle(head).paddingTop),
      };
    },
    [scroller.toString(), to] as const,
  );
}

for (const [hash, width] of CASES)
  test(`${hash} at ${width}: a page with little to scroll keeps its head full and rests at its end; with room, the head turns compact`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, hash);

    const long = await fitRange(page, width, 400);
    expect(long, "the page has room to scroll").toBeGreaterThan(300);
    const scrolled = await scrollAndWatch(page, 200);
    expect(scrolled.still, "with room to scroll the head may turn compact").toBe(false);
    expect(scrolled.pad, "past the shrink the head is compact").toBeLessThanOrEqual(12.5);
    expect(scrolled.events, "nothing scrolls by itself").toBe(0);

    // a little to scroll, less than the shrink: from a few px to nearly all of it (where the page rocked depends on how much)
    for (const range of [12, 28, 44, 60]) {
      const short = await fitRange(page, width, range);
      expect(short, "the page has a little to scroll").toBeGreaterThan(4);
      expect(short).toBeLessThan(64);
      const end = await scrollAndWatch(page, null);
      expect(end.still, `${short} px to scroll: the head stays full`).toBe(true);
      expect(end.pad, `${short} px to scroll: the head keeps its padding`).toBeGreaterThan(12.5);
      expect(end.events, `${short} px to scroll: the page rests at its end, nothing scrolls by itself`).toBe(0);
      expect(Math.abs(end.max - end.top), `${short} px to scroll: the page is at its end`).toBeLessThanOrEqual(1);
    }
  });

for (const [hash, width] of CASES)
  test(`${hash} at ${width}: a page with room to scroll rests at its end whatever fraction of a pixel that end falls on`, async ({ page }) => {
    // the end of a chat thread 532.42px tall fell on 167.58px: the head's compaction, running there, had the browser set the
    // scroll back every frame (a scroll event each, a tooltip on the thread closed as it opened); past the shrink the head
    // is held compact by its class (src/kit/README.md, PageHeader). The head is made a fraction of a pixel taller here, so
    // the end falls on fractions on both sides of a half.
    await page.setViewportSize({ width, height: 900 });
    await load(page, hash);
    expect(await fitRange(page, width, 400), "the page has room to scroll").toBeGreaterThan(300);
    for (const nudge of [0, 0.2, 0.4, 0.6, 0.8]) {
      await page.evaluate((px) => {
        const line = document.querySelector<HTMLElement>("header.fd-head-sticky .fd-head-line")!;
        line.style.marginBottom = `${px}px`;
      }, nudge);
      const end = await scrollAndWatch(page, null);
      expect(end.pad, `${nudge}px more head: at its end the head is compact`).toBeLessThanOrEqual(12.5);
      expect(end.events, `${nudge}px more head: the page rests at its end, nothing scrolls by itself`).toBe(0);
    }
  });
