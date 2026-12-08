// The layout system (src/kit/README.md, "Layout system") on real pages at six window widths, in both colour schemes:
// where the columns of each template stand, and what holds on every page (no sideways scroll, one page timeline, the type floor).
// With SHOT_DIR set it also takes a picture of every state at every width.
import { expect, test } from "./fixtures";
import { STATES } from "./checks-support";
import { atLeast, besideFromM, box, load, noSideScroll, onePageTimeline, panel, typeFloor, widthClass, WINDOWS } from "./layout-support";

const DIR = process.env.SHOT_DIR;
const CHECK_SHOTS = ["check", "check-ai-chat", "check-ai-editor", "check-new"];

for (const { width, height } of WINDOWS) {
  const at = widthClass(width);
  test.describe(`at ${width} (${at})`, () => {
    test.use({ viewport: { width, height } });

    test("Workbench: Write with AI beside the check from 61rem of main, between its script and its settings below; the settings a column of their own from XXL", async ({ page }) => {
      await load(page, "#/jobs/script:disk");
      const script = await box(panel(page, "Script"));
      const settings = await box(panel(page, "Settings"));
      const assist = await box(page.getByRole("region", { name: "Write with AI" }));
      if (besideFromM(width)) {
        expect(assist.x).toBeGreaterThanOrEqual(Math.max(script.x + script.width, settings.x + settings.width));
        expect(assist.y).toBeLessThan(script.y + script.height);
        // the assist column: 24rem to 40rem
        expect(assist.width).toBeGreaterThanOrEqual(384 - 1);
        expect(assist.width).toBeLessThanOrEqual(640 + 1);
        if (atLeast(at, "XXL")) {
          // the settings, charts and runs beside the script, not under it
          expect(settings.x).toBeGreaterThanOrEqual(script.x + script.width);
          expect(settings.y).toBeLessThan(script.y + script.height);
        } else {
          expect(settings.y).toBeGreaterThanOrEqual(script.y + script.height);
          expect(Math.abs(settings.x - script.x)).toBeLessThanOrEqual(1);
        }
      } else {
        expect(assist.y).toBeGreaterThanOrEqual(script.y + script.height);
        expect(assist.y + assist.height).toBeLessThanOrEqual(settings.y);
        expect(Math.abs(assist.x - script.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(assist.width - script.width)).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
      if (width > 760) await onePageTimeline(page);
      await typeFloor(page);
    });

    test("Dashboard: the findings beside the cards and the clock from L, under them below; the clock beside the cards from a lead of 85rem, under them below, a card taking its row's room", async ({ page }) => {
      await load(page, "#/dashboard");
      const lead = page.locator(".fd-main > .fd-cols > .fd-col").first();
      const card = await box(page.locator(".fd-overview > *").first());
      const cards = await box(page.locator(".fd-overview").first());
      const clock = await box(panel(page, "Checks and summaries on the clock"));
      const findings = await box(page.getByRole("region", { name: "Findings" }));
      const column = await box(lead);
      if (atLeast(at, "L")) {
        expect(findings.x, "the findings beside the lead").toBeGreaterThanOrEqual(column.x + column.width);
        expect(findings.y).toBeLessThan(clock.y + clock.height);
      } else {
        expect(findings.y, "the findings under the clock").toBeGreaterThanOrEqual(clock.y + clock.height);
      }
      if (column.width >= 85 * 16) {
        expect(clock.x, "the clock beside the cards").toBeGreaterThanOrEqual(card.x + card.width);
        expect(Math.abs(clock.y - card.y)).toBeLessThanOrEqual(1);
        // the cards a quarter of the lead, 22rem at least
        expect(cards.width).toBeGreaterThanOrEqual(22 * 16 - 1);
        expect(cards.width).toBeLessThanOrEqual(column.width / 4 + 1);
      } else {
        expect(clock.y, "the clock under the cards").toBeGreaterThanOrEqual(card.y + card.height);
        // one summary on: its card takes the row, no empty tracks beside it
        expect(card.width).toBeGreaterThanOrEqual(cards.width - 1);
        expect(Math.abs(clock.width - column.width)).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
      await typeFloor(page);
    });

    test("Approvals: the audit log stays inside its column, its source column keeping its room only where the column has it", async ({ page }) => {
      await load(page, "#/approvals");
      const log = page.locator("#audit-log");
      await expect(log.locator("tbody tr").first()).toBeVisible();
      const [panelBox, columnBox, sideways] = await log.evaluate((el) => {
        // while the columns stack, the Column lends its parts (display: contents, no box): then the columns are its place
        let col = el.closest(".fd-col") ?? el.parentElement!;
        while (getComputedStyle(col).display === "contents") col = col.parentElement!;
        const r = (x: Element) => x.getBoundingClientRect();
        return [
          { x: r(el).x, width: r(el).width },
          { x: r(col).x, width: r(col).width },
          col.scrollWidth - col.clientWidth,
        ] as const;
      });
      expect(panelBox.x + panelBox.width, "the audit log ends inside its column").toBeLessThanOrEqual(columnBox.x + columnBox.width + 1);
      expect(sideways, "its column does not scroll sideways").toBeLessThanOrEqual(0);
      await noSideScroll(page);
    });

    test("Memory: a note's head keeps its title's line the band's height, its icon buttons on it, level with the Notes head", async ({ page }) => {
      await load(page, "#/memory/1");
      const head = page.locator(".fd-panel-head").filter({ has: page.getByRole("button", { name: "edit", exact: true }) });
      const band = await box(head);
      const title = await box(head.locator("h2"));
      const edit = await box(head.getByRole("button", { name: "edit", exact: true }));
      // the title's line: the band inside its 2px padding, whatever wraps under it (the meta, where it does not fit beside)
      expect(Math.abs(title.y - band.y - 2), "the title's line starts at the band's padding").toBeLessThanOrEqual(1);
      expect(Math.abs(title.height - 44), "the title's line is the band's height").toBeLessThanOrEqual(1);
      expect(Math.abs(edit.y + edit.height / 2 - (title.y + title.height / 2)), "the icon buttons on the title's line").toBeLessThanOrEqual(1);
      const notes = page.locator(".fd-panel-head").filter({ has: page.getByRole("heading", { name: "Notes", exact: true }) });
      if (await notes.isVisible()) {
        const other = await box(notes.locator("h2"));
        const otherBand = await box(notes);
        expect(Math.abs(other.y - otherBand.y - (title.y - band.y)), "both titles stand alike in their bands").toBeLessThanOrEqual(1);
        if (Math.abs(otherBand.y - band.y) <= 1) expect(Math.abs(other.y - title.y), "heads side by side: their titles level").toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
    });

    if (DIR)
      for (const state of STATES.filter((s) => CHECK_SHOTS.includes(s.name)))
        test(`picture: ${state.name}`, async ({ page }, info) => {
          await state.run(page);
          const scheme = info.project.name.endsWith("light") ? "light" : "dark";
          await page.screenshot({ path: `${DIR}/${state.name}-${width}-${scheme}.png`, animations: "disabled" });
          expect(true).toBe(true);
        });
  });
}

test("the width classes of main follow the window", () => {
  expect(WINDOWS.map(({ width }) => widthClass(width))).toEqual(["S", "M", "M", "L", "XL", "XXL", "XXL"]);
});
