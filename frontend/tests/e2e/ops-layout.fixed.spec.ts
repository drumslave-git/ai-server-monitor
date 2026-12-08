// Approvals, Proposals, Memory and MCP tools in real Chromium (src/kit/README.md, "Layout system"): heads are one band, controls stand
// as groups, a counter's label and a number's unit stay whole, the summary keeps a card's width.
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { box, load, noSideScroll, panel } from "./layout-support";

const BAND = 48;
const head = (where: Locator) => where.locator(".fd-panel-head, .fd-pane-head").first();

test.describe("at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Approvals: the audit log head is a band, approve and reject selected share a row", async ({ page }) => {
    await load(page, "#/approvals");
    expect((await box(head(panel(page, "Audit log")))).height).toBeLessThanOrEqual(BAND + 1);
    const approve = page.getByRole("button", { name: "approve selected" }).first();
    const reject = page.getByRole("button", { name: "reject selected" }).first();
    await expect(approve).toBeVisible();
    expect(Math.abs((await box(approve)).y - (await box(reject)).y)).toBeLessThanOrEqual(1);
  });

  test("Memory: every head is a band; the empty pane has one; the form's input and text end at one edge", async ({ page }) => {
    await load(page, "#/memory");
    const notes = await box(head(page.getByRole("region", { name: "Notes" })));
    const empty = await box(head(page.getByRole("region", { name: "Note" })));
    expect(empty.height).toBeLessThanOrEqual(BAND + 1);
    expect(Math.abs(empty.height - notes.height)).toBeLessThanOrEqual(1);
    await load(page, "#/memory/1");
    expect((await box(head(page.getByRole("region", { name: "Note" })))).height).toBeLessThanOrEqual(BAND + 1);
    await load(page, "#/memory/1/edit");
    const input = await box(page.getByRole("textbox", { name: "title" }));
    const text = await box(page.getByRole("textbox", { name: "note" }));
    expect(Math.abs(input.x + input.width - (text.x + text.width))).toBeLessThanOrEqual(1);
  });
});

// A pane's foot is padded as its body is: the save bar of a note's form ends where its fields end, at any width.
for (const width of [390, 1440, 1920, 3440]) {
  test(`Memory at ${width}: the buttons in the form's foot end where its fields end`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/memory/1/edit");
    const text = await box(page.getByRole("textbox", { name: "note" }));
    const last = await page.locator(".fd-pane-foot .fd-btn").evaluateAll((buttons) => Math.max(...buttons.map((b) => b.getBoundingClientRect().right)));
    expect(Math.abs(last - (text.x + text.width)), `the buttons end at ${last}, the fields at ${text.x + text.width}`).toBeLessThanOrEqual(1);
    await noSideScroll(page);
  });
}

// The decisions of every approval card break alike: the buttons of a line share it in equal parts, whatever their words
// (one a line in a phone's card, two in a wider one, the last alone taking its line).
for (const width of [390, 640, 1024, 1280, 1440, 1920]) {
  test(`Approvals at ${width}: the decisions of each card share each line in equal parts`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/approvals");
    const cards = page.locator("article").filter({ has: page.getByRole("button", { name: /^approve all/ }) });
    expect(await cards.count()).toBeGreaterThan(1);
    for (const card of await cards.all()) {
      const row = card.locator(".fd-actions-fill");
      const area = await box(row);
      const buttons = await Promise.all((await row.locator(":scope > .fd-btn").all()).map((b) => box(b)));
      // the lines: buttons whose tops are one
      const lines = new Map<number, typeof buttons>();
      for (const b of buttons) {
        const key = [...lines.keys()].find((y) => Math.abs(y - b.y) <= 2) ?? b.y;
        lines.set(key, [...(lines.get(key) ?? []), b]);
      }
      for (const line of lines.values()) {
        const first = line[0];
        for (const b of line) expect(Math.abs(b.width - first.width), "the buttons of a line are equal").toBeLessThanOrEqual(1);
        const last = line[line.length - 1];
        expect(Math.abs(first.x - area.x), "a line starts at the row's start").toBeLessThanOrEqual(1);
        expect(Math.abs(last.x + last.width - (area.x + area.width)), "and ends at its end").toBeLessThanOrEqual(1);
      }
      // a phone's card stands its decisions one under another, every card alike
      if (width === 390) expect(lines.size, "one button a line").toBe(buttons.length);
    }
    await noSideScroll(page);
  });
}

// The head of every proposal card has one form at a width: the buttons at the end of the title's line, the status and the
// time beside the title where they fit whole, else on the line under it where the title's text starts (always under it in a
// card under 40rem), so the cards of a list read alike.
for (const width of [390, 560, 640, 768, 1024, 1440, 1920]) {
  test(`Proposals at ${width}: every card's head has one form, its buttons on the title's line`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/proposals");
    await page.evaluate(() => document.fonts.ready);
    const heads = await page.locator("main .fd-card").evaluateAll((cards) =>
      cards
        .filter((card) => card.querySelector(":scope > .fd-card-head > .fd-card-aside"))
        .map((card) => {
          const at = (sel: string) => {
            const el = card.querySelector(`:scope > .fd-card-head ${sel}`)!;
            const r = el.getBoundingClientRect();
            // left: where its content starts
            return { top: r.top, bottom: r.bottom, left: r.left + parseFloat(getComputedStyle(el).paddingLeft), right: r.right };
          };
          const [toggle, text, aside, sub] = [".fd-card-toggle", ".fd-card-toggle > span", ".fd-card-aside", ".fd-card-sub"].map(at);
          const head = card.querySelector(":scope > .fd-card-head")!;
          const end = head.getBoundingClientRect().right - parseFloat(getComputedStyle(head).paddingRight);
          return { width: card.getBoundingClientRect().width, toggle, text, aside, sub, end, name: head.querySelector(".fd-card-toggle")!.textContent };
        }),
    );
    expect(heads.length, "the list has cards with buttons").toBeGreaterThan(1);
    const forms = new Set<boolean>();
    for (const h of heads) {
      const middle = (h.aside.top + h.aside.bottom) / 2;
      expect(middle, `${h.name}: the buttons stand on the title's line`).toBeGreaterThanOrEqual(h.toggle.top);
      expect(middle, `${h.name}: the buttons stand on the title's line`).toBeLessThanOrEqual(h.toggle.bottom);
      expect(Math.abs(h.aside.right - h.end), `${h.name}: the buttons end at the head's end`).toBeLessThanOrEqual(1);
      const under = h.sub.top >= h.toggle.bottom - 1;
      forms.add(under);
      if (h.width < 640) {
        expect(under, `${h.name}: in a card under 40rem the status line is under the title`).toBe(true);
        expect(h.sub.top, `${h.name}: ... and under the buttons`).toBeGreaterThanOrEqual(h.aside.bottom - 1);
        expect(Math.abs(h.sub.right - h.end), `${h.name}: ... the head's whole width`).toBeLessThanOrEqual(1);
      }
      if (under) expect(Math.abs(h.sub.left - h.text.left), `${h.name}: the line under the title starts at its text`).toBeLessThanOrEqual(1);
    }
    expect(forms.size, "every card's head has one form").toBe(1);
    await noSideScroll(page);
  });
}

for (const width of [390, 1440, 3440]) {
  test.describe(`MCP tools at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the summary's labels are one line, its legend one row, its band a measure", async ({ page }) => {
      await load(page, "#/mcp");
      const summary = page.locator(".fd-panel").first();
      const counters = await summary.locator(".fd-counter-label").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(Math.max(...counters), "no counter label breaks into lines").toBeLessThan(40);
      const marks = await summary.locator(".fd-legend .fd-status").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(new Set(marks).size, "the legend marks stand on one row").toBe(1);
      if (width >= 1440) expect((await box(summary)).width).toBeLessThanOrEqual(95 * 16 + 1);
      await noSideScroll(page);
    });

    test("a stacked tool row gives its description and its select a line of their own, the select's value whole", async ({ page }) => {
      await load(page, "#/mcp");
      const rows = await page.locator("tbody tr:has(select)").all();
      expect(rows.length, "tool rows with a move select").toBeGreaterThan(0);
      let stacked = 0;
      for (const row of rows) {
        const m = await row.evaluate((tr) => {
          const style = getComputedStyle(tr);
          const line = tr.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          const cell = (el: Element) => el.closest("td")!.getBoundingClientRect();
          const select = tr.querySelector("select")!;
          const cs = getComputedStyle(select);
          const ctx = document.createElement("canvas").getContext("2d")!;
          ctx.font = cs.font;
          const clamp = tr.querySelector(".fd-clamp");
          return {
            stacked: style.display === "grid",
            line,
            selectCell: cell(select).width,
            clampCell: clamp ? cell(clamp).width : null,
            selectRight: select.getBoundingClientRect().right,
            cellRight: cell(select).right,
            need: ctx.measureText(select.selectedOptions[0].textContent!).width,
            have: select.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 24, // 24: the arrow
          };
        });
        if (!m.stacked) continue; // a table row at this width: the stacked rule does not apply
        stacked++;
        expect(m.selectCell, "the select's cell takes the line").toBeGreaterThanOrEqual(m.line - 1);
        if (m.clampCell !== null) expect(m.clampCell, "the description's cell takes the line").toBeGreaterThanOrEqual(m.line - 1);
        expect(m.selectRight, "the select stays in its cell").toBeLessThanOrEqual(m.cellRight + 1);
        expect(m.need, "the select's value is whole").toBeLessThanOrEqual(m.have);
      }
      if (width < 640) expect(stacked, "on a phone every tool row is stacked").toBe(rows.length);
      await noSideScroll(page);
    });

    test("the search placeholder is not cut", async ({ page }) => {
      await load(page, "#/mcp");
      const search = page.getByRole("searchbox", { name: "Search tools and descriptions" });
      if (!(await search.isVisible())) return; // folded into the head's filters button on a phone
      expect(await search.evaluate((el: HTMLInputElement) => {
        const cs = getComputedStyle(el);
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = cs.font;
        return ctx.measureText(el.placeholder).width <= el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      })).toBe(true);
    });

    test("the domain dialog's answer stays together at the right, delete apart at the start", async ({ page }) => {
      await load(page, "#/mcp");
      await page.getByRole("button", { name: /^Rename or describe / }).first().click();
      const dialog = page.getByRole("dialog");
      const button = (name: string) => box(dialog.getByRole("button", { name, exact: true }));
      const [del, cancel, save, foot] = await Promise.all([button("delete domain"), button("cancel"), button("save"), box(dialog.locator(".fd-dialog-actions"))]);
      expect(del).not.toBeNull();
      // the answer (cancel, then save) is one row whatever the width: never cancel on one row and save on the next
      expect(Math.abs(cancel.y - save.y), "cancel and save on one row").toBeLessThanOrEqual(1);
      expect(save.x).toBeGreaterThan(cancel.x);
      expect(Math.abs(save.x + save.width - (foot.x + foot.width)), "the main action at the foot's right").toBeLessThanOrEqual(1);
      // delete at the start of the foot, on the answer's row where all three fit, on a row of its own above it where not
      expect(Math.abs(del.x - foot.x), "delete at the start").toBeLessThanOrEqual(1);
      expect(del.y <= cancel.y + 1).toBe(true);
    });
  });
}
