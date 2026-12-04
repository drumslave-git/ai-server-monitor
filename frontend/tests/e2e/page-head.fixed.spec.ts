// The page head on the narrowest windows (320 and 390 px): a head with a description keeps it across the head's
// width (the buttons do not squeeze it into a narrow column), its buttons take two rows at most (they do not stack
// one per line) and it stays compact, also with a filter set (the filters button joins the head's buttons). A
// fixed-width spec: it sets its own window widths, so it runs in the two fixed-width projects (dark and light) only.
import { expect, test } from "./fixtures";

const WIDTHS = [320, 390];
const PAGES = ["#/jobs", "#/jobs?kind=check", "#/benchmarks", "#/memory", "#/approvals", "#/mcp", "#/settings", "#/chat"];
const MIN_NOTE_SHARE = 0.8; // the description's width as a share of the head's
const MAX_HEAD = 240; // the tallest a head may be, px (Jobs at 320 px, its description the longest and three labelled buttons, measures 209)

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
