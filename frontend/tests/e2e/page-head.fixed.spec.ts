// The page head on the narrowest windows (320 and 390 px): a head with a description keeps it across the head's
// width (the buttons do not squeeze it into a narrow column), its buttons take two rows at most (they do not stack
// one per line) and it stays compact, also with a filter set (the filters button joins the head's buttons). A
// fixed-width spec: it sets its own window widths, so it runs in the two fixed-width projects (dark and light) only.
import { expect, test } from "./fixtures";

const WIDTHS = [320, 390];
const PAGES = ["#/jobs", "#/jobs?kind=check", "#/benchmarks", "#/memory", "#/approvals", "#/mcp", "#/settings", "#/chat"];
const MIN_NOTE_SHARE = 0.8; // the description's width as a share of the head's
// the tallest a head may be, px: Jobs at 320 px measures 254, its title, its three labelled buttons as one group on two rows
// of their own (the buttons stay together rather than one of them standing beside the title) and its description, the
// longest, on three lines. Scrolling, it turns compact: the description goes and the padding tightens
const MAX_HEAD = 260;

for (const width of WIDTHS) {
  for (const hash of PAGES) {
    test(`${hash} at ${width} px: the description spans the head, the head stays low`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      const head = page.locator("header.fd-head").first();
      const box = await head.evaluate((el) => {
        const note = el.querySelector(".fd-head-note");
        const rows = new Set([...el.querySelectorAll(".fd-head-actions > *")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        return { height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width, note: note ? note.getBoundingClientRect().width : null, rows: rows.size };
      });
      expect(box.rows, "rows of the head's buttons").toBeLessThanOrEqual(2);
      if (box.note !== null) expect(box.note / box.width, "the description's share of the head").toBeGreaterThanOrEqual(MIN_NOTE_SHARE);
      expect(box.height, "the head's height").toBeLessThanOrEqual(MAX_HEAD);
    });
  }
}

// A title longer than its line (a job's or a run's name over a back link) wraps on its own line, never standing past
// the head's left edge, where the start of it would be cut off
for (const width of WIDTHS)
  for (const hash of ["#/jobs/script:disk", "#/jobs/script:disk/edit", "#/benchmarks/new", "#/jobs/daily", ...PAGES])
    test(`${hash} at ${width} px: the title stands inside the head, whole`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      const t = await head.evaluate((el) => {
        const h1 = el.querySelector("h1")!;
        const [a, b] = [el.getBoundingClientRect(), h1.getBoundingClientRect()];
        return { headLeft: a.left, headRight: a.right, left: b.left, right: b.right, cut: h1.scrollWidth - h1.clientWidth };
      });
      expect(t.left, "the title starts inside the head").toBeGreaterThanOrEqual(t.headLeft - 1);
      expect(t.right, "the title ends inside the head").toBeLessThanOrEqual(t.headRight + 1);
      expect(t.cut, "no part of the title is cut").toBeLessThanOrEqual(0);
    });
