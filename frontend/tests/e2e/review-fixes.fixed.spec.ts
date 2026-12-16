// The last review's findings, checked where they were seen: each test sets the window width it was seen at (one
// Playwright project per scheme, "fixed-width-*", runs them; the six width projects ignore *.fixed.spec.ts).
import { expect, showInHead, test } from "./fixtures";
import { box, linesOf, load, noSideScroll } from "./layout-support";

test.describe("390 px", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Approvals: a time stamp of the audit log stands on one line in a stacked row, its day beside its time", async ({ page }) => {
    await load(page, "#/approvals");
    const stamps = page.locator("main .fd-table-stack .fd-stamp");
    await expect(stamps.first()).toBeVisible();
    const tops = await stamps.evaluateAll((all) => all.map((s) => new Set([...s.children].map((c) => Math.round(c.getBoundingClientRect().top))).size));
    expect(tops.length, "the audit log has stamps").toBeGreaterThan(0);
    expect(tops, "each stamp is one line").toEqual(tops.map(() => 1));
    await noSideScroll(page);
  });

  test("Approvals: what an approved item acts on keeps the card's width, the server's name whole", async ({ page }) => {
    await load(page, "#/approvals");
    const card = page.getByRole("article", { name: "Prune two items" });
    await expect(card).toBeVisible();
    const names = card.locator(".fd-entity-tail .fd-entity-text");
    await expect(names.first()).toHaveText("test-server");
    const cut = await names.evaluateAll((all) => all.filter((n) => n.scrollWidth > n.clientWidth + 0.5).map((n) => n.textContent));
    expect(cut, "no server's name is cut").toEqual([]);
  });

  test("MCP tools: every dialog is as wide as the others and keeps the page's side margin", async ({ page }) => {
    await load(page, "#/mcp");
    const dialog = page.locator("dialog[open]");
    const open = [
      () => page.getByRole("button", { name: "sort into domains…" }).click(),
      () => page.getByRole("button", { name: /^Rename or describe / }).first().click(),
    ];
    for (const click of open) {
      await click();
      await expect(dialog).toBeVisible();
      const b = await box(dialog);
      expect(Math.round(b.x), "16 px from the left edge").toBe(16);
      expect(Math.round(b.width), "the window less the side margins").toBe(358);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
  });

  test("Jobs: a stacked row gives the name what its head line leaves the switch and the button, and the schedule a line of its own", async ({ page }) => {
    await load(page, "#/jobs");
    // a job's row (not a group's, whose one cell spans the row anyway)
    const row = page.locator("main table.fd-table-stack tbody tr:has(> td:nth-child(5))").first();
    await expect(row).toBeVisible();
    const { inner, name, rest, schedule } = await row.evaluate((tr) => {
      const cs = getComputedStyle(tr);
      const gap = parseFloat(cs.columnGap);
      const td = [...tr.querySelectorAll(":scope > td")].map((c) => c.getBoundingClientRect().width);
      return { inner: tr.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), name: td[1], rest: td[0] + td[4] + 2 * gap, schedule: td[2] };
    });
    expect(Math.abs(name + rest - inner), `the name ${Math.round(name)}px beside ${Math.round(rest)}px in a row of ${Math.round(inner)}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(schedule - inner), `the schedule ${Math.round(schedule)}px in a row of ${Math.round(inner)}px`).toBeLessThanOrEqual(1);
  });

  test("Benchmarks compare: the first lines of a row's cells stand on one line, however many lines each takes", async ({ page }) => {
    await load(page, "#/benchmarks/compare/11,71");
    const rows = page.locator("main table.fd-table-fit tbody tr");
    await expect(rows.first()).toBeVisible();
    const spread = await rows.evaluateAll((all) =>
      all.flatMap((tr) => {
        // the values under each other (data-crowded="values", a phone): each on a line of its own, nothing to compare
        if (tr.closest(".fd-table-wrap")?.getAttribute("data-crowded") === "values") return [];
        // stacked (a phone), the row's name has its own line above its values: the values start on one line
        const stacked = getComputedStyle(tr).display === "grid";
        const tops = [...tr.querySelectorAll(stacked ? ":scope > td:not(:first-child)" : ":scope > td")].flatMap((td) => {
          const range = document.createRange();
          range.selectNodeContents(td);
          const first = [...range.getClientRects()].find((r) => r.height > 0);
          return first ? [first.top] : [];
        });
        // at most the difference of a mono line and a sans line
        return tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 4 ? [`${tr.textContent?.slice(0, 40)}: ${tops.map(Math.round).join(", ")}`] : [];
      }),
    );
    expect(spread, "every row's cells start at its top").toEqual([]);
  });
});

test.describe("1280 px", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("App log: the search box fills its field, so no gap opens in the head's row", async ({ page }) => {
    await load(page, "#/logs/app");
    const field = page.locator(".fd-head-tools .fd-field").filter({ has: page.locator(".fd-input") });
    await expect(field).toHaveCount(1);
    const [f, i] = [await box(field), await box(field.locator(".fd-input"))];
    expect(Math.abs(i.width - f.width), `input ${Math.round(i.width)}px in a field of ${Math.round(f.width)}px`).toBeLessThanOrEqual(1);
  });

  test("Proposals: an icon of a linked thing stands centred on its text's line", async ({ page }) => {
    await load(page, "#/proposals");
    const links = page.locator("main .fd-entity-link").filter({ has: page.locator(":scope > .fd-icon") });
    await expect(links.first()).toBeVisible();
    const off = await links.evaluateAll((all) =>
      all.flatMap((a) => {
        const icon = a.querySelector(":scope > .fd-icon")!.getBoundingClientRect();
        const text = a.querySelector(".fd-entity-text")?.getClientRects()[0];
        if (!text) return [];
        const d = Math.abs(icon.top + icon.height / 2 - (text.top + text.height / 2));
        return d > 1.5 ? [`${a.textContent}: ${d.toFixed(1)}px`] : [];
      }),
    );
    expect(off, "every icon is centred on its line").toEqual([]);
  });

  test("Settings, an MCP server: a stored secret's input keeps the room of its placeholder, its words never cut", async ({ page }) => {
    await load(page, "#/settings/mcp/test-server");
    const input = page.locator(".fd-panel-focus .fd-joined > input[placeholder='Saved — type to replace']").first();
    await expect(input).toBeVisible();
    const { text, room } = await input.evaluate((el: HTMLInputElement) => {
      const cs = getComputedStyle(el);
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = cs.font;
      return { text: ctx.measureText(el.placeholder).width, room: el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
    });
    expect(room, `${Math.round(room)}px for a placeholder of ${Math.round(text)}px`).toBeGreaterThanOrEqual(text - 0.5);
    await noSideScroll(page);
  });
});

test.describe("1440 px", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Dashboard: a summary's line of links is one line over its words and counters", async ({ page }) => {
    await load(page, "#/");
    const metas = page.locator("main .fd-hero > .fd-meta");
    await expect(metas.first()).toBeVisible();
    const lines = await linesOf(page.locator("main"), ".fd-hero > .fd-meta");
    expect(lines, "each summary's links are one line").toEqual(lines.map(() => 1));
    const order = await page.locator("main .fd-hero").evaluateAll((heroes) =>
      heroes.flatMap((h) => {
        const meta = h.querySelector(":scope > .fd-meta");
        const body = h.querySelector(":scope > .fd-hero-body");
        return meta && body ? [meta.getBoundingClientRect().bottom <= body.getBoundingClientRect().top + 0.5] : [];
      }),
    );
    expect(order, "the links stand over the body").toEqual(order.map(() => true));
  });
});

// An entry of a short list in a form (an MCP server's header): its fields side by side, a stored secret's clear button
// beside its input, "remove" at the end of the line; on a phone the fields take the line and "remove" stands under them.
test.describe("1920 px", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  // The runs beside a summary's run have the room of their cells on one line (Table measures it: --fd-assist-need) where
  // the run keeps at least as much: with 640px of the 647 they need their table was tight
  test("Job summary: the runs beside the run stand one line a row, the run the wider column", async ({ page }) => {
    await load(page, "#/jobs/daily");
    const pane = page.getByRole("region", { name: "Runs", exact: true });
    const runs = pane.locator(".fd-table-wrap");
    await expect(runs).toHaveAttribute("data-need");
    await expect(runs, "the runs table has its room").not.toHaveAttribute("data-tight");
    await expect(runs, "one line a row").not.toHaveAttribute("data-crowded");
    const lead = await pane.evaluate((a) => [...a.parentElement!.children].filter((c) => c !== a).map((c) => c.getBoundingClientRect().width));
    expect(Math.max(...lead), "the run is the wider column").toBeGreaterThanOrEqual((await box(pane)).width - 1);
    await noSideScroll(page);
  });
});

for (const width of [390, 1280, 1920]) {
  test(`MCP server at ${width}: a header's name, its value and remove share a line where they fit`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/settings/mcp/test-server");
    const entry = await page.locator("main input").evaluateAll((inputs) => {
      const name = inputs.find((i) => (i as HTMLInputElement).value === "X-Api-Key");
      if (!name) return null;
      // the entry's line: the nearest box that holds its fields and its remove button
      let line = name.parentElement;
      while (line && !line.querySelector(':scope button[aria-label="remove"]')) line = line.parentElement;
      if (!line) return null;
      const rect = (el: Element | null | undefined) => {
        const r = el!.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      return {
        line: rect(line),
        name: rect(name),
        value: rect(line.querySelector('input[type="password"]')),
        clear: rect([...line.querySelectorAll("button")].find((b) => b.textContent === "clear")),
        remove: rect(line.querySelector('button[aria-label="remove"]')),
      };
    });
    expect(entry, "the header's entry is in the card").not.toBeNull();
    const { line, name, value, clear, remove } = entry!;
    expect(Math.abs(clear.bottom - value.bottom), "clear beside the value's input").toBeLessThanOrEqual(2);
    expect(clear.left, "clear after the value's input").toBeGreaterThanOrEqual(value.right - 1);
    expect(Math.abs(remove.right - line.right), "remove at the line's end").toBeLessThanOrEqual(1);
    // where the entry's line holds two fields at --field-min (24rem) and remove: a group of the form is 40rem or more, so at
    // 1920 (two groups side by side) its fields stand under each other as on a phone
    if (line.right - line.left >= 2 * 24 * 16 + 2 * 16 + (remove.right - remove.left)) {
      expect(Math.abs(value.bottom - name.bottom), "the name and the value on one line").toBeLessThanOrEqual(2);
      expect(Math.abs(remove.bottom - value.bottom), "remove on the fields' line").toBeLessThanOrEqual(2);
    } else {
      expect(remove.top, "remove under the fields").toBeGreaterThanOrEqual(Math.max(name.bottom, value.bottom));
    }
    await noSideScroll(page);
  });
}

// A filter bar wraps by what its fields ask: the search field asks for 12rem and grows to the control measure, so it gives up
// its room before a select goes to the next row. At 768 the MCP filters (a search and three selects) took three rows, the
// selects split over two of them; now the fields share one row and the buttons follow. At 1920 the search keeps the measure.
for (const [width, measure] of [[768, false], [1920, true]] as const)
  test(`MCP at ${width}: the filter fields share one row${measure ? ", the search field as wide as the control measure" : ""}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await load(page, "#/mcp");
    const fields = page.locator(".fd-head-tools .fd-toolbar > .fd-field");
    await expect(fields).toHaveCount(4);
    const boxes = await fields.evaluateAll((all) => all.map((f) => f.getBoundingClientRect().toJSON() as DOMRect));
    for (const b of boxes) expect(Math.abs(b.top - boxes[0].top), "every field on the first row").toBeLessThanOrEqual(1);
    const search = boxes[0];
    const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
    expect(search.width, "the search field keeps 12rem at least").toBeGreaterThanOrEqual(12 * rem - 1);
    if (measure) expect(Math.abs(search.width - 26 * rem), "the search field as wide as the control measure").toBeLessThanOrEqual(1);
    const rows = await page.locator(".fd-head-tools .fd-toolbar > *").evaluateAll((all) => new Set(all.map((el) => Math.round(el.getBoundingClientRect().top))).size);
    expect(rows, "the fields and the buttons on two rows at most").toBeLessThanOrEqual(2);
    await noSideScroll(page);
  });

// The selects of the calls list keep together (an Inline in the bar): where they do not fit beside the search field they
// take the next row together. At 768 and 1024 "range" stood alone on a row of its own under search, purpose and status.
// On a phone they fill their rows as the bar's own fields do.
for (const width of [390, 768, 1024, 1280])
  test(`LLM calls at ${width}: the selects of the filter bar stand together, none alone on a row`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await load(page, "#/logs/llm");
    await showInHead(page.getByRole("combobox", { name: "Purpose" }));
    const bar = page.locator(".fd-head-tools .fd-toolbar");
    const selects = await bar.locator(".fd-inline > .fd-field").evaluateAll((all) => all.map((f) => f.getBoundingClientRect().toJSON() as DOMRect));
    expect(selects, "purpose, status and range in the group").toHaveLength(3);
    const search = await box(bar.locator("> .fd-field").first());
    const group = await box(bar.locator("> .fd-inline"));
    if (width < 761) {
      // a phone: the group is a row of its own under the search field, and each row of its selects fills it
      expect(group.y, "the selects under the search field").toBeGreaterThanOrEqual(search.y + search.height - 1);
      const rows = new Map<number, DOMRect[]>();
      for (const s of selects) rows.set(Math.round(s.top), [...(rows.get(Math.round(s.top)) ?? []), s]);
      for (const row of rows.values()) {
        expect(Math.abs(row[0].left - group.x), "a row of selects starts at the group's start").toBeLessThanOrEqual(1);
        expect(Math.abs(row[row.length - 1].right - (group.x + group.width)), "a row of selects fills the group").toBeLessThanOrEqual(1);
      }
    } else {
      // wider: the three on one row, beside the search field where they fit (1280), on the next row together where not
      for (const s of selects) expect(Math.abs(s.top - selects[0].top), "the selects on one row").toBeLessThanOrEqual(1);
      if (width >= 1280) expect(Math.abs(selects[0].top - search.y), "beside the search field").toBeLessThanOrEqual(1);
      else expect(selects[0].left, "the next row starts with the selects").toBeLessThanOrEqual(search.x + 1);
    }
    await noSideScroll(page);
  });
