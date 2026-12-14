// The owner's layout rules (memory "ui-layout-and-icons"), checked in real Chromium on every page at 390, 768 and
// 1280 px in dark and light (one Playwright project per width and scheme, see playwright.config.ts).
//
//  - no horizontal overflow of the page
//  - beside the rail (wider than 760 px) the page itself does not scroll; below that it does, and the head stays
//  - a head with controls stays visible while the content scrolls
//  - a text cut by its width shows a tooltip with the full text, inside the window
//  - the phone keeps the bottom bar with all pages (and the wide layout does not show it)
//  - hints of icon buttons fit in the window
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse, type AnyHandler } from "msw";
import { dashboardStatus } from "../mocks/fixtures/dashboard";
import { expect, test } from "./fixtures";

/** The pages of the app and the address each one opens at. head: the page opens with a PageHeader (every page does). */
const PAGES: { name: string; hash: string; head: boolean; use?: () => AnyHandler[] }[] = [
  // the dashboard shows the state of the summaries: give it the richer status
  { name: "Dashboard", hash: "#/dashboard", head: true, use: () => [http.get("/api/status", () => HttpResponse.json(dashboardStatus()))] },
  { name: "Approvals", hash: "#/approvals", head: true },
  { name: "Chat", hash: "#/chat", head: true },
  { name: "Jobs", hash: "#/jobs", head: true },
  { name: "Jobs, the gallery", hash: "#/jobs?view=gallery", head: true },
  { name: "Check, with its script, numbers and runs", hash: "#/jobs/script:disk", head: true },
  { name: "Check, a check without a script of its own", hash: "#/jobs/test:disk", head: true },
  { name: "Check, a new one", hash: "#/jobs/new", head: true },
  { name: "Check, one run", hash: "#/jobs/script:disk/runs/53", head: true },
  { name: "Summary, its runs", hash: "#/jobs/daily", head: true },
  { name: "Summary, one run", hash: "#/jobs/daily/runs/41", head: true },
  { name: "Summary, its form", hash: "#/jobs/daily/edit", head: true },
  { name: "Summary, a new one", hash: "#/jobs/new/summary", head: true },
  { name: "MCP tools", hash: "#/mcp", head: true },
  { name: "Memory", hash: "#/memory", head: true },
  { name: "Memory, one note", hash: "#/memory/1", head: true },
  { name: "Benchmarks", hash: "#/benchmarks", head: true },
  { name: "Benchmarks, new run", hash: "#/benchmarks/new", head: true },
  { name: "Benchmarks, one run", hash: "#/benchmarks/1", head: true },
  { name: "Benchmarks, a run in progress", hash: "#/benchmarks/2", head: true },
  { name: "Benchmarks, one model", hash: "#/benchmarks/1/11", head: true },
  { name: "Settings", hash: "#/settings", head: true },
  { name: "Settings, Decision model", hash: "#/settings/decision", head: true },
  { name: "Settings, Chat (an Advanced group alone)", hash: "#/settings/chat", head: true },
  { name: "Settings, MCP server card", hash: "#/settings/mcp/test-main", head: true },
  { name: "Logs, LLM calls", hash: "#/logs", head: true },
  { name: "Logs, one call", hash: "#/logs/llm/1", head: true },
  { name: "Logs, app log", hash: "#/logs/app", head: true },
];
const PHONE_MAX = 760;
const NAV = ["dashboard", "jobs", "rules", "approvals", "proposals", "chat", "mcp tools", "memory", "models", "benchmarks", "logs", "settings"];

async function open(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** A control the head shows right now. The compact head (after a scroll) folds its meta line away by design: opacity 0 and
 *  no height (under 1 px: the scroll may stop a hair short of the end of the fold) inside an overflow-hidden box. Links in it are not controls on the screen, and a user cannot press them. */
const shownInHead = (control: Locator) =>
  control.evaluate((el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.overflow !== "visible" && e.getBoundingClientRect().height < 1) return false;
    }
    return true;
  });

const isPhone =(page: Page) => (page.viewportSize()?.width ?? 0) <= PHONE_MAX;
/** below 1024px (a phone, a tablet) the pages are the bottom bar; from 1024px they are the rail's list */
const hasBottomBar = (page: Page) => (page.viewportSize()?.width ?? 0) < 1024;

/** Scroll everything that scrolls on this page to its end: the document on a phone, the main part, the columns and the panes beside the rail. */
async function scrollToEnd(page: Page) {
  await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    // .fd-panes: a ListPicker's page (Settings) under 1024px of main scrolls its select, note and form as one there
    for (const el of document.querySelectorAll<HTMLElement>(".fd-main, .fd-panes, .fd-pane-scroll, .fd-cols, .fd-cols > *")) {
      if (el.scrollHeight > el.clientHeight) el.scrollTo(0, el.scrollHeight);
    }
  });
}

/** The box of an element once it has stopped moving (a hint is placed by the browser after it opens, and the page may still be scrolling under it). */
async function settledBox(el: Locator) {
  let last = "";
  let box: { x: number; y: number; width: number; height: number } | null = null;
  await expect
    .poll(async () => {
      box = await el.boundingBox();
      const now = JSON.stringify(box);
      const same = box !== null && now === last;
      last = now;
      return same;
    }, { intervals: [100, 100, 100, 200, 200, 400], timeout: 3000 })
    .toBe(true);
  return box!;
}

/** The elements of the page whose text is cut by its width right now (text-overflow: ellipsis and more text than room). */
async function cutTexts(page: Page): Promise<Locator[]> {
  const count = await page.evaluate(() => {
    let n = 0;
    for (const el of document.querySelectorAll<HTMLElement>("main *, aside *")) {
      const hidden = !el.offsetParent && getComputedStyle(el).position !== "fixed";
      const field = el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement;
      if (!hidden && !field && getComputedStyle(el).textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth) {
        el.setAttribute("data-cut-probe", String(n++));
      }
    }
    return n;
  });
  return Array.from({ length: count }, (_, i) => page.locator(`[data-cut-probe="${i}"]`));
}

for (const { name, hash, head: hasHead, use } of PAGES) {
  test.describe(name, () => {
    test.beforeEach(({ network }) => {
      if (use) network.use(...use());
    });

    test("the page has no horizontal overflow", async ({ page }) => {
      await open(page, hash);
      const widths = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>(".fd-main")!;
        return {
          window: window.innerWidth,
          root: document.documentElement.scrollWidth,
          body: document.body.scrollWidth,
          main: main.scrollWidth - main.clientWidth,
        };
      });
      expect(widths.root, "document wider than the window").toBeLessThanOrEqual(widths.window);
      expect(widths.body, "body wider than the window").toBeLessThanOrEqual(widths.window);
      expect(widths.main, "main part scrolls sideways").toBeLessThanOrEqual(0);
    });

    test("no table scrolls its rows on its own, even in a short window: the pane (or the page) scrolls", async ({ page }) => {
      await open(page, hash);
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 360 });
      // a table's wrap scrolls sideways (overflow-x: auto), so it is a scroller: squeezed in height, it would hide its rows
      const squeezed = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".fd-table-wrap")]
          .filter((el) => el.offsetParent && el.scrollHeight > el.clientHeight + 1)
          .map((el) => `${el.closest("[aria-label]")?.getAttribute("aria-label") ?? "?"}: ${el.clientHeight} of ${el.scrollHeight}px`),
      );
      expect(squeezed, "tables that show only part of their rows").toEqual([]);
    });

    test("the page itself scrolls only on a phone; beside the rail the main part and panes scroll", async ({ page }) => {
      await open(page, hash);
      // a window this short makes every page's content taller than the window
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 360 });
      const doc = await page.evaluate(() => ({ scroll: document.documentElement.scrollHeight, window: window.innerHeight }));
      if (isPhone(page)) {
        expect(doc.scroll, "a phone page scrolls as a whole").toBeGreaterThan(doc.window);
      } else {
        expect(doc.scroll, "the page must not scroll beside the rail").toBeLessThanOrEqual(doc.window);
        const scrolls = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>(".fd-main, .fd-panes, .fd-pane-scroll, .fd-cols, .fd-cols > *")].some(
            (el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).overflowY !== "visible",
          ),
        );
        expect(scrolls, "something inside the page scrolls on its own").toBe(true);
      }
    });

    test("the head stays in view while the content scrolls", async ({ page }) => {
      test.skip(!hasHead, "this page opens without a PageHeader");
      await open(page, hash);
      await page.setViewportSize({ width: page.viewportSize()!.width, height: 360 });
      const head = page.locator("header.fd-head").first();
      await scrollToEnd(page);
      await page.waitForTimeout(200);
      const box = await head.boundingBox();
      expect(box, "the head is rendered").not.toBeNull();
      // at the top of the window on a phone (the page scrolls) and beside the rail; on a tablet at the top of the main part,
      // under the rail's band
      const top = isPhone(page) ? 0 : await page.locator(".fd-main").evaluate((el) => el.getBoundingClientRect().top);
      expect(box!.y - top, "head top edge at the top of the main part").toBeGreaterThanOrEqual(-2);
      expect(box!.y - top, "head top edge at the top of the main part").toBeLessThanOrEqual(2);
      await expect(head.locator("h1")).toBeInViewport();
      // every control in the head is on the screen with it
      const controls = head.locator("button, a, input, select");
      for (let i = 0; i < (await controls.count()); i++) {
        const control = controls.nth(i);
        if (await shownInHead(control)) await expect(control).toBeInViewport();
      }
    });

    test("a phone and a tablet have the bottom bar with every page; from 1024px the rail lists them", async ({ page }) => {
      await open(page, hash);
      const bar = page.locator("nav.fd-bottom");
      if (hasBottomBar(page)) {
        await expect(page.locator("aside.fd-rail nav.fd-nav")).toBeHidden();
        await expect(bar).toBeVisible();
        const labels = await bar.locator("a").allInnerTexts();
        expect(labels.map((l) => l.replace(/\d+/g, "").trim().toLowerCase())).toEqual(NAV);
        const box = await bar.boundingBox();
        expect(box!.y + box!.height, "bar at the foot of the window").toBeCloseTo(page.viewportSize()!.height, 0);
        // it stays when the page is scrolled
        await scrollToEnd(page);
        await expect(bar).toBeInViewport({ ratio: 1 });
      } else {
        await expect(bar).toBeHidden();
        await expect(page.locator("aside.fd-rail nav.fd-nav a")).toHaveCount(NAV.length);
      }
    });

    test("a cut text shows its full text in a tooltip inside the window", async ({ page }) => {
      await open(page, hash);
      const cut = await cutTexts(page);
      test.info().annotations.push({ type: "cut texts", description: String(cut.length) });
      for (const el of cut.slice(0, 4)) {
        // to the middle of the window, clear of the phone's fixed bottom bar: a text under the bar would make the hover
        // scroll the page first, and a scroll hides the tooltip (by design); the hover waits until the page has stopped
        // scrolling (100ms without a scroll): near the page's end the head settling after the jump scrolls it a pixel more
        await el.evaluate(
          (e) =>
            new Promise<void>((done) => {
              let last = performance.now();
              const onScroll = () => (last = performance.now());
              document.addEventListener("scroll", onScroll, true);
              e.scrollIntoView({ block: "center", behavior: "instant" });
              const settled = () => {
                if (performance.now() - last < 100) return void requestAnimationFrame(settled);
                document.removeEventListener("scroll", onScroll, true);
                done();
              };
              requestAnimationFrame(settled);
            }),
        );
        const full = ((await el.textContent()) ?? "").trim();
        await el.hover();
        const tip = page.locator(".fd-trim-tip:popover-open");
        await expect(tip, `tooltip for "${full.slice(0, 40)}"`).toBeVisible({ timeout: 3000 });
        const shown = ((await tip.textContent()) ?? "").trim();
        expect(shown.length).toBeGreaterThan(0);
        expect(full, "the tooltip says what the cut text says").toContain(shown);
        const at = await settledBox(tip);
        const view = page.viewportSize()!;
        expect(at.x).toBeGreaterThanOrEqual(0);
        expect(at.y).toBeGreaterThanOrEqual(0);
        expect(at.x + at.width).toBeLessThanOrEqual(view.width);
        expect(at.y + at.height).toBeLessThanOrEqual(view.height);
        await page.mouse.move(0, 0);
        await expect(tip).toBeHidden();
      }
    });

    test("the hint of an icon button fits in the window", async ({ page }) => {
      await open(page, hash);
      const buttons = page.locator("button.fd-btn-icon:visible");
      const count = Math.min(await buttons.count(), 4);
      for (let i = 0; i < count; i++) {
        const button = buttons.nth(i);
        await button.scrollIntoViewIfNeeded();
        const hint = page.locator(".fd-hint:popover-open");
        // a page that is still settling (the Settings card scrolls itself into place once the layout is quiet) can
        // move the button from under the pointer, so the hover is repeated until the hint opens
        await expect(async () => {
          await page.mouse.move(0, 0);
          await button.scrollIntoViewIfNeeded();
          await button.hover();
          await expect(hint).toBeVisible({ timeout: 1500 });
        }).toPass({ timeout: 10000 });
        const at = await settledBox(hint);
        const view = page.viewportSize()!;
        expect(at.x).toBeGreaterThanOrEqual(0);
        expect(at.y).toBeGreaterThanOrEqual(0);
        expect(at.x + at.width).toBeLessThanOrEqual(view.width);
        expect(at.y + at.height).toBeLessThanOrEqual(view.height);
        await page.mouse.move(0, 0);
      }
    });
  });
}
