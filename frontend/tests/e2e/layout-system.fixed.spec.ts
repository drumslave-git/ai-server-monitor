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

    test("Records: no records page scrolls sideways, its tables inside their pane", async ({ page }) => {
      for (const hash of ["#/jobs", "#/proposals", "#/approvals", "#/benchmarks", "#/logs/llm", "#/logs/app"]) {
        await load(page, hash);
        await noSideScroll(page);
      }
    });

    // A domain opens to a table of its tools: the page is as wide as a wide records list, its summary, notices and cards
    // share one edge, and the head's button stands over them, not at the far edge of an ultra-wide window.
    test("MCP tools: the summary, the notices and the domains share one edge, no wider than a wide records list", async ({ page }) => {
      await load(page, "#/mcp");
      await expect(page.getByRole("group", { name: "Domains" })).toBeVisible();
      const parts = await page.locator(".fd-pane-bare > .fd-pane-scroll > *").evaluateAll((els) =>
        els.filter((el) => el.getBoundingClientRect().width > 0).map((el) => ({ what: el.className, right: el.getBoundingClientRect().right })),
      );
      const wide = await page.evaluate(() => 95 * parseFloat(getComputedStyle(document.documentElement).fontSize));
      const block = await box(page.getByRole("region", { name: "Tools" }));
      expect(block.width, "the page is no wider than a wide records list").toBeLessThanOrEqual(wide + 1);
      expect(parts.length).toBeGreaterThan(1);
      for (const p of parts) expect(Math.abs(p.right - (block.x + block.width)), `${p.what} ends at the block's edge`).toBeLessThanOrEqual(1);
      const sort = await box(page.locator("header.fd-head").getByRole("button", { name: "sort into domains…" }));
      if (at !== "S") expect(sort.x + sort.width, "the head's button ends at the block's edge, or before").toBeLessThanOrEqual(block.x + block.width + 1);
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

    test("Section form: the sections a select above the form below L, a list beside it from L; the groups side by side where two fit; the section's head one height in every section", async ({ page }) => {
      await load(page, "#/settings/general");
      const nav = page.getByRole("navigation", { name: "Settings sections" });
      const select = page.getByRole("combobox", { name: "section" });
      const flow = page.locator(".fd-pane-flow > .fd-pane-scroll");
      const form = await box(flow);
      if (atLeast(at, "L")) {
        await expect(select).toBeHidden();
        const list = await box(nav);
        expect(list.x + list.width, "the list beside the form").toBeLessThanOrEqual(form.x);
        expect(Math.abs(list.y - form.y), "the list and the form start at one line").toBeLessThanOrEqual(1);
      } else {
        await expect(nav).toBeHidden();
        const picker = await box(select);
        expect(picker.y + picker.height, "the select above the form").toBeLessThanOrEqual(form.y);
      }
      const service = await box(panel(page, "Service"));
      const language = await box(panel(page, "Language and display"));
      // two group columns of 40rem and the gap between them
      if (form.width >= 2 * 640 + 16) {
        expect(Math.abs(language.y - service.y), "the groups side by side").toBeLessThanOrEqual(1);
        expect(language.x).toBeGreaterThanOrEqual(service.x + service.width);
      } else {
        expect(language.y, "the groups under each other").toBeGreaterThanOrEqual(service.y + service.height);
      }
      // the section's description is the form's first line, so the head over the list and the form is one height
      const heights: number[] = [];
      for (const section of ["general", "jobs", "llm", "storage", "outputs"]) {
        await load(page, `#/settings/${section}`);
        heights.push(Math.round((await box(page.locator(".fd-section-head"))).height));
      }
      expect(new Set(heights).size, `the heads: ${heights.join(", ")}`).toBe(1);
      await noSideScroll(page);
      await typeFloor(page);
    });

    test("Section form: the section list is as tall as its rows, a list of entries takes a whole row, and an ultra-wide model form is one grid with its test right after the group it tests", async ({ page }) => {
      await load(page, "#/settings/mcp");
      if (atLeast(at, "L")) {
        // no tall empty frame under a short list: the pane is its head and its rows
        const side = page.locator(".fd-panes > .fd-pane-side").first();
        const empty = await side.evaluate((el) => el.getBoundingClientRect().height - [...el.children].reduce((h, c) => h + c.getBoundingClientRect().height, 0));
        expect(empty, "the side pane has no room under its rows").toBeLessThanOrEqual(2);
      }
      // the servers (a panel of cards) span every column of the flow, so no group beside them is drawn as tall as the list;
      // the list itself keeps the form's reading width (--form-max, 60rem), each card being a form
      const list = page.locator(".fd-pane-flow > .fd-pane-scroll > .fd-panel:has(> .fd-cards)").first();
      await expect(list).toBeVisible();
      const across = await list.evaluate((el) => {
        const flow = el.parentElement!;
        const pad = getComputedStyle(flow);
        const mine = el.getBoundingClientRect();
        const beside = [...flow.children].filter((c) => {
          const r = c.getBoundingClientRect();
          return c !== el && r.height > 0 && r.top < mine.bottom - 1 && r.bottom > mine.top + 1;
        }).length;
        return { list: mine.width, flow: flow.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight), beside };
      });
      expect(Math.abs(across.list - Math.min(across.flow, 60 * 16)), "the list of entries at the form's reading width or the row's").toBeLessThanOrEqual(1);
      expect(across.beside, "nothing beside the list on its row").toBe(0);
      // the page is a block as wide as its form: the head's save stands over the list, not out at the window's edge
      const listBox = await box(list);
      const save = await box(page.locator("header.fd-head").getByRole("button", { name: "save" }));
      if (at !== "S") expect(save.x + save.width, `save ends at ${save.x + save.width}, the form at ${listBox.x + listBox.width}`).toBeLessThanOrEqual(listBox.x + listBox.width + 1);

      // a form of groups takes no more columns than it has groups: the right-most group ends at the form's right edge
      for (const section of ["general", "storage"]) {
        await load(page, `#/settings/${section}`);
        const edges = await page.locator(".fd-pane-flow > .fd-pane-scroll").evaluate((flow) => ({
          // the right edge of the form's content box (inside its padding and scrollbar)
          flow: flow.getBoundingClientRect().left + flow.clientLeft + flow.clientWidth - parseFloat(getComputedStyle(flow).paddingRight),
          groups:Math.max(...[...flow.children].filter((c) => c.classList.contains("fd-panel") && c.getBoundingClientRect().width > 0).map((c) => c.getBoundingClientRect().right)),
        }));
        expect(Math.abs(edges.flow - edges.groups), `${section}: the groups end at ${edges.groups}, the form at ${edges.flow}`).toBeLessThanOrEqual(1);
        const saved = await box(page.locator("header.fd-head").getByRole("button", { name: "save" }));
        const outer = await box(page.locator(".fd-pane-flow").first());
        if (at !== "S") expect(saved.x + saved.width, `${section}: save stands over the form`).toBeLessThanOrEqual(outer.x + outer.width + 1);
      }

      await load(page, "#/settings/llm");
      const connection = await box(panel(page, "Connection"));
      const test = await box(page.getByRole("region", { name: "Test connection" }));
      if (at === "XXL") {
        // one grid: the test is the cell right after Connection, on its row, with the grid's gap between them
        expect(Math.abs(test.y - connection.y), "the test on the Connection group's row").toBeLessThanOrEqual(1);
        expect(Math.abs(test.x - (connection.x + connection.width) - 16), "the test right after the Connection group").toBeLessThanOrEqual(1);
        const output = await box(panel(page, "Output"));
        expect(Math.abs(output.y - connection.y), "the next group on the same row, after the test").toBeLessThanOrEqual(1);
        expect(output.x).toBeGreaterThanOrEqual(test.x + test.width);
      } else if (test.y >= connection.y + connection.height) {
        // stacked under the group it tests: as wide as that group, never wider than the form around it
        expect(Math.abs(test.width - connection.width), `the test is ${test.width}px wide, the Connection group ${connection.width}px`).toBeLessThanOrEqual(1);
        expect(Math.abs(test.x - connection.x), "the test starts where the group does").toBeLessThanOrEqual(1);
      }
      // each group is as tall as its fields, never stretched to the tallest of its row: no empty room framed at its foot
      // (the room under its last field is the panel's padding and the last help's margin)
      const feet = await page.locator(".fd-pane-flow .fd-panel").evaluateAll((panels) =>
        panels
          .filter((p) => p.getBoundingClientRect().height > 0)
          .map((p) => {
            const leaves = [...p.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.getBoundingClientRect().height > 0);
            return { title: p.querySelector("h2, h3")?.textContent ?? "", empty: p.getBoundingClientRect().bottom - Math.max(...leaves.map((e) => e.getBoundingClientRect().bottom)) };
          }),
      );
      expect(feet.length).toBeGreaterThan(1);
      for (const foot of feet) expect(foot.empty, `${foot.title}: ${foot.empty}px of empty room at its foot`).toBeLessThanOrEqual(24);
      await noSideScroll(page);
    });

    test("Page head: the way back and the page's meta stand on lines of their own, the meta under the link", async ({ page }) => {
      await load(page, "#/jobs/daily");
      const back = await box(page.locator(".fd-head-back"));
      const meta = await box(page.locator(".fd-head-over .fd-meta"));
      expect(meta.y, `the meta starts at ${meta.y}, the link ends at ${back.y + back.height}`).toBeGreaterThanOrEqual(back.y + back.height - 1);
      expect(Math.abs(meta.x - back.x), "the meta starts where the link does").toBeLessThanOrEqual(1);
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
