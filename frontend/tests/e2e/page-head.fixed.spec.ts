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

// The buttons of a head are one height, labelled or icon alone, and an icon button is square: a check's delete, run and
// save stand alike (its run button is not the small one of a row). (A note's head on a phone has no buttons: the note's
// own edit and delete are in its pane's head.)
for (const width of WIDTHS)
  for (const hash of ["#/jobs/script:disk", "#/jobs/daily", "#/benchmarks/7"])
    test(`${hash} at ${width} px: the head's buttons are one height`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const buttons = await head.locator(".fd-head-actions .fd-btn").evaluateAll((els) =>
        els.filter((b) => b.getClientRects().length).map((b) => ({ name: b.getAttribute("aria-label") ?? b.textContent, icon: b.classList.contains("fd-btn-icon"), ...b.getBoundingClientRect().toJSON() })),
      );
      expect(buttons.length, "the head has buttons").toBeGreaterThan(1);
      const height = buttons[0].height;
      for (const b of buttons) {
        expect(Math.abs(b.height - height), `${b.name} is ${b.height}px tall, the first ${height}px`).toBeLessThanOrEqual(0.5);
        if (b.icon) expect(Math.abs(b.width - b.height), `${b.name} is square`).toBeLessThanOrEqual(0.5);
      }
    });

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

// A check's head where main is narrower than L (a window of 1024 or 1280: main holds 756 and 1012px) is a tablet's: the
// title at 2.5rem, delete and discard their icons alone, save its icon and word. Its long title stood squeezed to 263px
// beside three labelled buttons there, three lines, the head 219px of 800. The title stays one line from 1024 up (two at
// 768, beside the same buttons) and the head stays low; from L (1440) the buttons say their words again.
const CHECK_HEADS = [
  { width: 768, height: 1024, lines: 2, most: 150 },
  { width: 1024, height: 800, lines: 1, most: 125 },
  { width: 1280, height: 800, lines: 1, most: 125 },
  { width: 1440, height: 900, lines: 1, most: 130 },
];
for (const { width, height, lines, most } of CHECK_HEADS)
  test(`#/jobs/script:disk at ${width} px: the title keeps its room beside the head's buttons`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#/jobs/script:disk");
    const head = page.locator("header.fd-head").first();
    await expect(head.locator("h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    const m = await head.evaluate((el) => {
      const h1 = el.querySelector("h1")!.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(el.querySelector("h1")!).fontSize) * 0.88;
      const actions = el.querySelector(".fd-head-actions")!.getBoundingClientRect();
      return {
        height: el.getBoundingClientRect().height,
        lines: Math.round(h1.height / line),
        beside: actions.top < h1.bottom,
        side: [...el.querySelectorAll(".fd-head-actions .fd-btn-head")].map((b) => ({ name: b.textContent, width: b.getBoundingClientRect().width })),
      };
    });
    expect(m.beside, "the buttons beside the title").toBe(true);
    expect(m.lines, "the title's lines").toBeLessThanOrEqual(lines);
    expect(m.height, "the head's height").toBeLessThanOrEqual(most);
    expect(m.side.length, "delete and discard").toBeGreaterThanOrEqual(2);
    for (const b of m.side)
      if (width < 1292) expect(b.width, `${b.name} is its icon alone`).toBeLessThanOrEqual(44.5);
      else expect(b.width, `${b.name} says its word`).toBeGreaterThan(60);
  });
