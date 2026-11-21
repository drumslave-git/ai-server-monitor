// The page head on the narrowest windows (320 and 390 px): a head with a description keeps it across the head's
// width (the buttons do not squeeze it into a narrow column) and stays compact. A fixed-width spec: it sets its own
// window widths, so it runs in the two fixed-width projects (dark and light) only.
import { expect, test } from "./fixtures";

const WIDTHS = [320, 390];
const PAGES = ["#/jobs", "#/benchmarks", "#/memory", "#/approvals", "#/mcp", "#/settings", "#/chat"];
const MIN_NOTE_SHARE = 0.8; // the description's width as a share of the head's
const MAX_HEAD = 240; // the tallest a head may be, px (the longest description, Jobs at 320 px, measures 229)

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
        return { height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width, note: note ? note.getBoundingClientRect().width : null };
      });
      if (box.note !== null) expect(box.note / box.width, "the description's share of the head").toBeGreaterThanOrEqual(MIN_NOTE_SHARE);
      expect(box.height, "the head's height").toBeLessThanOrEqual(MAX_HEAD);
    });
  }
}
