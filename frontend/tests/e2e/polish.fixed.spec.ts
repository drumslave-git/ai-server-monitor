// Layout checks that set their own window width (one Playwright project per scheme, "fixed-width-*", runs them: the
// six width projects ignore *.fixed.spec.ts, so none of these is skipped where it does not apply).
import { http, HttpResponse } from "msw";
import { action } from "../mocks/fixtures/approvals";
import { expect, test } from "./fixtures";
import { box, mainWidth } from "./layout-support";
import { expectNoSidewaysScroll, LONG_DETAIL, withPairs } from "./polish-support";

for (const width of [1100, 1280]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test(`Approvals audit log: the detail stands whole in its column, its lines wrapping inside the cell, nothing cut (${width})`, async ({ page, network }) => {
      network.use(
        http.get("/api/actions", () =>
          HttpResponse.json({
            items: [
              action({ id: 7, status: "rejected", result: { detail: LONG_DETAIL } }),
              action({ id: 8, status: "rejected", result: { detail: "short" } }),
            ],
            total: 2,
          }),
        ),
      );
      await page.goto("/#/approvals");
      const rows = page.locator("#audit-log table tbody tr");
      await expect(rows).toHaveCount(2);
      // the detail is the text column, the row's last: all of its words, wrapped at the cell's edge, none cut or hidden
      const cell = rows.first().locator("td.fd-fill");
      const detail = cell.getByText(LONG_DETAIL, { exact: true });
      await expect(detail).toBeVisible();
      const m = await detail.evaluate((el) => {
        const td = el.closest("td")!.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(el).lineHeight);
        return { cut: el.scrollWidth > el.clientWidth, lines: Math.round(r.height / line), right: r.right, end: td.right, ellipsis: getComputedStyle(el).textOverflow };
      });
      expect(m.cut, "no word of it is cut").toBe(false);
      expect(m.ellipsis, "no ellipsis").not.toBe("ellipsis");
      expect(m.lines, "a long detail wraps to more lines").toBeGreaterThan(1);
      expect(m.right, "inside its cell").toBeLessThanOrEqual(m.end + 1);
      await expect(cell.locator(".fd-text-cut")).toHaveCount(0);
      await expect(rows.nth(1).locator("td.fd-fill").getByText("short", { exact: true })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });

    test(`Logs: the time stamp is whole, its time beside its day or under it, and the prompt gets the room (${width})`, async ({ page }) => {
      await page.goto("/#/logs");
      const table = page.getByRole("table").first();
      await expect(table).toBeVisible();
      const row = table.locator("tbody tr").first();
      const first = row.locator("td").first();
      const lines = await first.locator(".fd-meta").evaluateAll((all) =>
        all.map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent, top: r.top, bottom: r.bottom, left: r.left, right: r.right, whole: el.scrollWidth <= el.clientWidth };
        }),
      );
      expect(lines.length, "the day and the time").toBe(2);
      // the stamp in a table (kit Stamp): the day and the time on one line where the column holds them, the time under the day
      // where it squeezes; never over each other
      const [day, time] = lines;
      const beside = Math.abs(time.top - day.top) <= 1 && time.left >= day.right - 1;
      const under = time.top >= day.bottom - 1;
      expect(beside || under, `the time ${JSON.stringify(time)} beside or under the day ${JSON.stringify(day)}`).toBe(true);
      for (const l of lines) expect(l.whole, `${l.text} is whole`).toBe(true);
      // the time cells of every row are nowrap and whole
      const cells = await row.locator("td.fd-nowrap").evaluateAll((all) =>
        all.map((el) => ({ white: getComputedStyle(el).whiteSpace, whole: el.scrollWidth <= el.clientWidth })),
      );
      expect(cells.length).toBeGreaterThan(0);
      for (const c of cells) expect(c).toEqual({ white: "nowrap", whole: true });
      // the prompt ("prompt or answer · where it ran", the row's text) takes the rest of the row: wider than the time stamp,
      // whether it stands beside the facts or across the row under them (two lines a row, its column name not shown)
      const prompt = await box(row.locator("td.fd-fill").first());
      expect(prompt.width, "the prompt is wider than the time stamp").toBeGreaterThan((await box(first)).width);
      await expectNoSidewaysScroll(page);
    });
  });
}

test.describe("Settings, panes at set widths", () => {
  for (const width of [761, 768, 900, 1023, 1100, 1300, 1400]) {
    test(`the form has the room for its words at ${width} px (a select above it while main is below L, the list beside it from L)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/settings");
      // the form's pane (the one that holds a choice): it is the whole lead of the section's columns
      const form = page.locator(".fd-panel").filter({ has: page.getByRole("radiogroup") }).first();
      await expect(form.getByRole("radiogroup").first()).toBeVisible();
      const formWidth = (await form.boundingBox())!.width;
      const picker = page.locator(".fd-picker-select");
      if (mainWidth(width) < 1024) {
        // the section select stands above the form and the form has the whole width of the main part
        await expect(picker).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeHidden();
        const main = (await page.locator(".fd-panes").boundingBox())!;
        expect(formWidth, "the form takes the whole row").toBeGreaterThanOrEqual(main.width - 1);
        const [p, f] = await Promise.all([picker.boundingBox(), form.boundingBox()]);
        expect(p!.y + p!.height, "the select is above the form").toBeLessThanOrEqual(f!.y + 1);
      } else {
        await expect(picker).toBeHidden();
        await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
        expect(formWidth).toBeGreaterThanOrEqual(440);
      }
      // every option of every segmented control is whole: nothing is cut or spilled
      const options = await page.locator(".fd-seg-item").evaluateAll((els) =>
        els.map((el) => ({ text: el.textContent, extra: el.scrollWidth - el.clientWidth, ellipsis: getComputedStyle(el).textOverflow })),
      );
      expect(options.length).toBeGreaterThan(0);
      for (const o of options) {
        expect(o.extra, `${o.text} is cut`).toBeLessThanOrEqual(0);
        expect(o.ellipsis).toBe("clip");
      }
      // a control whose options fit one row is as wide as they are, not its field's row: each option keeps its own width
      const stretched = await page.locator(".fd-seg").evaluateAll((segs) =>
        segs.flatMap((seg) => {
          const items = [...seg.children] as HTMLElement[];
          if (new Set(items.map((el) => Math.round(el.getBoundingClientRect().top))).size > 1) return [];
          const before = items.map((el) => el.getBoundingClientRect().width);
          items.forEach((el) => (el.style.flex = "none"));
          const natural = items.map((el) => el.getBoundingClientRect().width);
          items.forEach((el) => (el.style.flex = ""));
          return before.some((w, i) => w > natural[i] + 1) ? [`${seg.textContent}: ${before.map(Math.round)} vs ${natural.map(Math.round)}`] : [];
        }),
      );
      expect(stretched, "segmented controls stretched past their options").toEqual([]);
      await expectNoSidewaysScroll(page);
    });
  }

  test("options that do not fit one row wrap to the next, each whole", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/#/settings");
    const group = page.getByRole("radiogroup").first();
    await expect(group).toBeVisible();
    const items = await group.locator(".fd-seg-item").evaluateAll((els) => {
      const box = els[0].parentElement!.getBoundingClientRect();
      return {
        control: { left: box.left, right: box.right },
        items: els.map((el) => {
          const r = el.getBoundingClientRect();
          return { text: el.textContent, top: Math.round(r.top), left: r.left, right: r.right, extra: el.scrollWidth - el.clientWidth };
        }),
      };
    });
    expect(new Set(items.items.map((i) => i.top)).size, "the options stand on more than one row").toBeGreaterThan(1);
    for (const i of items.items) {
      expect(i.extra, `${i.text} is cut`).toBeLessThanOrEqual(0);
      expect(i.left).toBeGreaterThanOrEqual(items.control.left - 1);
      expect(i.right).toBeLessThanOrEqual(items.control.right + 1);
    }
    await expectNoSidewaysScroll(page);
  });

  for (const width of [390, 768, 1100, 1280]) {
    test(`a link to one MCP server brings its card into view below the head (${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/#/settings/mcp/second-server");
      const card = page.locator(".fd-panel-focus");
      await expect(card).toBeVisible();
      await expect(async () => {
        const [c, head] = await Promise.all([card.boundingBox(), page.locator("header.fd-head").first().boundingBox()]);
        expect(c!.y, "the card is below the page head").toBeGreaterThanOrEqual(head!.y + head!.height - 1);
        expect(c!.y, "the card is in the window").toBeLessThan(900);
      }).toPass({ timeout: 5000 });
      await expectNoSidewaysScroll(page);
    });
  }
});

test.describe("Settings, pair names on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test("a pair row keeps its name, value and remove button on one line, the button inside the room", async ({ page, network }) => {
    // the Settings form pane of a tablet is 184 px wide: two inputs cannot share a line there; a phone's is wider
    network.use(http.get("/api/settings", () => HttpResponse.json(withPairs())));
    await page.goto("/#/settings");
    const group = page.getByRole("group", { name: "extra body" }).first();
    await group.scrollIntoViewIfNeeded();
    await expect(group.getByPlaceholder("name")).toHaveCount(2);
    const remove = group.getByRole("button", { name: "remove" });
    await expect(remove).toHaveCount(2);
    for (const i of [0, 1]) {
      const [n, v, r, row] = await Promise.all([
        group.getByPlaceholder("name").nth(i).boundingBox(),
        group.getByPlaceholder("value").nth(i).boundingBox(),
        remove.nth(i).boundingBox(),
        group.locator(".fd-joined").nth(i).boundingBox(),
      ]);
      expect(Math.abs(n!.y - v!.y), `row ${i}: name and value on one line`).toBeLessThanOrEqual(1);
      expect(Math.abs(n!.y - r!.y), `row ${i}: the remove button on that line too`).toBeLessThanOrEqual(1);
      expect(r!.x + r!.width, `row ${i}: the button inside its row`).toBeLessThanOrEqual(row!.x + row!.width + 1);
    }
    await expectNoSidewaysScroll(page);
  });
});

// A summary's runs are the assist column of its open run (`Cols from="l"`): under the run while main is narrower than
// L, beside it from L (main is the window less the 268 px rail above 760 px, so from a 1292 px window)
const STACKED = [
  { page: "a summary's runs", hash: "#/jobs/daily", list: "Runs", lead: "Run" },
];
for (const p of STACKED) {
  test.describe(`${p.page}, the list and the lead pane`, () => {
    // 761 px is the narrowest window with the rail beside the page
    for (const width of [761, 768, 1023, 1291]) {
      test(`stand under each other, the run first, each with the whole width at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/${p.hash}`);
        const cols = page.locator(".fd-cols").first();
        const list = cols.locator("> .fd-col-assist");
        const lead = cols.locator("> .fd-pane:not(.fd-col-assist)").first();
        await expect(list).toBeVisible();
        await expect(lead).toBeVisible();
        const [l, c, all] = await Promise.all([list.boundingBox(), lead.boundingBox(), cols.boundingBox()]);
        expect(l!.width, `the ${p.list} list has the whole row`).toBeGreaterThanOrEqual(all!.width - 1);
        expect(c!.width, `the ${p.lead} pane has the whole row`).toBeGreaterThanOrEqual(all!.width - 1);
        expect(c!.y + c!.height, `the ${p.lead} pane above the ${p.list} list`).toBeLessThanOrEqual(l!.y + 1);
        await expectNoSidewaysScroll(page);
      });
    }

    test("stand side by side from L (a 1292 px window), the run first", async ({ page }) => {
      await page.setViewportSize({ width: 1292, height: 900 });
      await page.goto(`/${p.hash}`);
      const cols = page.locator(".fd-cols").first();
      const list = cols.locator("> .fd-col-assist");
      const lead = cols.locator("> .fd-pane:not(.fd-col-assist)").first();
      await expect(list).toBeVisible();
      const [l, c] = await Promise.all([list.boundingBox(), lead.boundingBox()]);
      expect(Math.abs(l!.y - c!.y), "they start at one height").toBeLessThanOrEqual(1);
      expect(c!.x + c!.width, "side by side, the run on the left").toBeLessThanOrEqual(l!.x + 1);
      await expectNoSidewaysScroll(page);
    });
  });
}
