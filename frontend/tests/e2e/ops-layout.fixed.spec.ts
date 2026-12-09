// Approvals, Proposals, Memory and MCP tools in real Chromium (src/kit/README.md, "Layout system"): heads are one band, controls stand
// as groups, a counter's label and a number's unit stay whole, the summary keeps a card's width.
import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";
import { box, load, noSideScroll } from "./layout-support";

const BAND = 48;
const head = (where: Locator) => where.locator(".fd-panel-head, .fd-pane-head").first();

test.describe("at 1440", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Approvals: the audit log head is a band, approve and reject selected share a row", async ({ page }) => {
    await load(page, "#/approvals");
    expect((await box(head(page.getByRole("region", { name: "Audit log", exact: true })))).height).toBeLessThanOrEqual(BAND + 1);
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

// A form's buttons, discard then save, stand at the right of the head of what the form is (here the note's pane), and end
// where its fields end, at any width: the pane has no foot of buttons.
for (const width of [390, 1440, 1920, 3440]) {
  test(`Memory at ${width}: the form's discard and save stand in its pane's head and end where its fields end`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/memory/1/edit");
    const pane = page.getByRole("form", { name: "Edit note" });
    const text = await box(pane.getByRole("textbox", { name: "note" }));
    const buttons = pane.locator(".fd-panel-head .fd-btn");
    await expect(buttons.filter({ hasText: "save" })).toBeVisible();
    await expect(pane.getByRole("button", { name: "discard" })).toBeVisible();
    expect(await pane.locator(".fd-pane-foot").count(), "no foot of buttons").toBe(0);
    const last = await buttons.evaluateAll((all) => Math.max(...all.map((b) => b.getBoundingClientRect().right)));
    expect(Math.abs(last - (text.x + text.width)), `the buttons end at ${last}, the fields at ${text.x + text.width}`).toBeLessThanOrEqual(1);
    await noSideScroll(page);
  });
}

// The decisions of every approval card break alike: tracks of one width, whatever their words, as many on a line as fit
// (one a line across a phone's card); a wide card does not stretch them (v0.20.0 made three buttons 530-800px at 1920).
for (const width of [390, 640, 1024, 1280, 1440, 1920, 3440]) {
  test(`Approvals at ${width}: the decisions of each card stand in tracks of one width`, async ({ page }) => {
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
      const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      for (const b of buttons) expect(Math.abs(b.width - buttons[0].width), "every button as wide as the others").toBeLessThanOrEqual(1);
      for (const line of lines.values()) expect(Math.abs(line[0].x - area.x), "a line starts at the row's start").toBeLessThanOrEqual(1);
      if (width === 390) {
        // a phone's card stands its decisions one under another, across the card, every card alike
        expect(lines.size, "one button a line").toBe(buttons.length);
        expect(Math.abs(buttons[0].width - area.width), "a button across the card").toBeLessThanOrEqual(1);
      } else {
        // a track is the longest decision's width (17rem) and its share of the spare room: never two of them
        expect(buttons[0].width, "no button stretched across a wide card").toBeLessThan(34 * rem);
        if (area.width >= buttons.length * 17 * rem + (buttons.length - 1) * 10) expect(lines.size, "the decisions on one line where the card holds them").toBe(1);
      }
    }
    await noSideScroll(page);
  });
}

// The head of every proposal card has one form at a width: the status and the time beside the title where they fit whole,
// else on the line under it where the title's text starts (always under it in a card under 40rem), so the cards of a list
// read alike. The decisions are labelled buttons at the foot of the open card, as an approval's are; where the change stands
// beside the test run, the facts and the decisions (a Split), they stand at the foot of that column.
for (const width of [390, 560, 640, 768, 1024, 1440, 1920, 3440]) {
  test(`Proposals at ${width}: every card's head has one form, its decisions are labelled buttons at its foot`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/proposals");
    await page.evaluate(() => document.fonts.ready);
    const heads = await page.locator("main .fd-card").evaluateAll((cards) =>
      cards.map((card) => {
        const at = (sel: string) => {
          const el = card.querySelector(`:scope > .fd-card-head ${sel}`)!;
          const r = el.getBoundingClientRect();
          // left: where its content starts
          return { top: r.top, bottom: r.bottom, left: r.left + parseFloat(getComputedStyle(el).paddingLeft), right: r.right };
        };
        const [toggle, text, sub] = [".fd-card-toggle", ".fd-card-toggle > span", ".fd-card-sub"].map(at);
        const body = card.querySelector(":scope > .fd-card-body")!.getBoundingClientRect();
        const buttons = Array.from(card.querySelectorAll(":scope > .fd-card-body .fd-actions .fd-btn")).map((b) => {
          const r = b.getBoundingClientRect();
          // the column the buttons stand in: the Split's column where the card has one, else the body
          const column = (b.closest(".fd-split > *") ?? card.querySelector(":scope > .fd-card-body")!).getBoundingClientRect();
          return { text: b.textContent!.trim(), x: r.x, column: column.x, right: r.right, bottom: r.bottom, aside: r.width };
        });
        const table = card.querySelector(":scope > .fd-card-body table.fd-table");
        const facts = table && { ...table.getBoundingClientRect().toJSON(), column: (table.closest(".fd-split > *") ?? card.querySelector(":scope > .fd-card-body")!).getBoundingClientRect().right };
        return { width: card.getBoundingClientRect().width, toggle, text, sub, name: card.querySelector(".fd-card-toggle")!.textContent, aside: !!card.querySelector(".fd-card-aside"), body: { x: body.x, right: body.right, bottom: body.bottom }, buttons, facts: facts && { x: facts.x, right: facts.right, column: facts.column } };
      }),
    );
    expect(heads.length, "the list has cards").toBeGreaterThan(1);
    const forms = new Set<boolean>();
    for (const h of heads) {
      expect(h.aside, `${h.name}: no buttons in the head`).toBe(false);
      const under = h.sub.top >= h.toggle.bottom - 1;
      forms.add(under);
      if (h.width < 640) expect(under, `${h.name}: in a card under 40rem the status line is under the title`).toBe(true);
      if (under) expect(Math.abs(h.sub.left - h.text.left), `${h.name}: the line under the title starts at its text`).toBeLessThanOrEqual(1);
      if (h.buttons.length > 0) {
        expect(h.buttons.map((b) => b.text).filter((t) => t === "approve" || t === "reject"), `${h.name}: labelled buttons`).toContain("reject");
        // they stand at their column's start, near the text above them, never at the far end of a wide card
        expect(h.buttons[0].x - h.buttons[0].column, `${h.name}: the buttons start with their column`).toBeLessThanOrEqual(40);
      }
      // a table fills its column of the card's body (the body where it has no columns), as every table fills its place
      if (h.facts) expect(Math.abs(h.facts.right - h.facts.column), `${h.name}: the table reaches its column's end`).toBeLessThanOrEqual(40);
    }
    expect(forms.size, "every card's head has one form").toBe(1);
    await noSideScroll(page);
  });
}

// A closed domain's tools stay in the table out of sight (GroupRows): they take no room, yet the columns count them, so
// the columns stand where they stand when a domain opens (they moved 81px at 1280 when the tools came in).
for (const width of [1280, 1920, 3440]) {
  test(`MCP tools at ${width}: the columns stand where they stand when the domains open`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/mcp");
    const table = page.locator("main table").filter({ has: page.locator("tr.fd-group") });
    const columns = () =>
      table.locator("thead th").evaluateAll((ths) => ths.map((th) => { const r = th.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }));
    const closed = await columns();
    // closed, a domain is its heading row alone: its tools take no room and are not shown
    const folded = await table.locator("tbody tr:has(select)").evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height));
    expect(folded.length, "the closed domains' tools are in the table").toBeGreaterThan(0);
    expect(Math.max(...folded), "a closed domain's tool takes no room").toBe(0);
    await expect(table.locator("tbody tr:has(select)").first()).toBeHidden();
    await page.getByRole("button", { name: "expand all" }).click();
    await expect(table.locator("tbody tr:has(select)").first()).toBeVisible();
    const open = await columns();
    expect(open).toHaveLength(closed.length);
    open.forEach(([x, w], i) => {
      expect(Math.abs(x - closed[i][0]), `column ${i + 1} stands where it stood`).toBeLessThanOrEqual(1);
      expect(Math.abs(w - closed[i][1]), `column ${i + 1} keeps its width`).toBeLessThanOrEqual(1);
    });
    await noSideScroll(page);
  });
}

for (const width of [390, 1440, 3440]) {
  test.describe(`MCP tools at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the summary's labels are one line, its legend one row, its band as wide as the tools under it", async ({ page }) => {
      await load(page, "#/mcp");
      const summary = page.locator(".fd-panel").first();
      const counters = await summary.locator(".fd-counter-label").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
      expect(Math.max(...counters), "no counter label breaks into lines").toBeLessThan(40);
      const marks = await summary.locator(".fd-legend .fd-status").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(new Set(marks).size, "the legend marks stand on one row").toBe(1);
      // the summary takes the width the tools table has, not a measure of its own: one edge for the page's parts
      const tools = await box(page.locator("main table").filter({ has: page.locator("tr.fd-group") }));
      const band = await box(summary);
      expect(Math.abs(band.x + band.width - (tools.x + tools.width)), "the summary ends where the tools end").toBeLessThanOrEqual(2);
      await noSideScroll(page);
    });

    test("a stacked tool row gives its description and its select a line of their own, the select's value whole", async ({ page }) => {
      await load(page, "#/mcp");
      // the domains start closed: open them all (in a narrow window the page's tools fold behind "filters")
      const filters = page.getByRole("button", { name: "filters", exact: true });
      if (await filters.isVisible()) await filters.click();
      await page.getByRole("button", { name: "expand all" }).click();
      await expect(page.locator("tbody tr:has(select)").first()).toBeVisible();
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
            stacked: style.display === "flex",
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
