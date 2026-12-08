// The last review's findings, checked where they were seen: each test sets the window width it was seen at (one
// Playwright project per scheme, "fixed-width-*", runs them; the six width projects ignore *.fixed.spec.ts).
import { expect, test } from "./fixtures";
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

  test("Jobs: a stacked row gives the name and the schedule a line of their own, as wide as the row", async ({ page }) => {
    await load(page, "#/jobs");
    // a job's row (not a group's, whose one cell spans the row anyway)
    const row = page.locator("main table.fd-table-stack tbody tr:has(> td:nth-child(5))").first();
    await expect(row).toBeVisible();
    const { inner, cells } = await row.evaluate((tr) => {
      const cs = getComputedStyle(tr);
      return {
        inner: tr.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        cells: [...tr.querySelectorAll(":scope > td:nth-child(2), :scope > td:nth-child(3)")].map((td) => td.getBoundingClientRect().width),
      };
    });
    expect(cells).toHaveLength(2);
    for (const w of cells) expect(Math.abs(w - inner), `a cell ${Math.round(w)}px wide in a row of ${Math.round(inner)}px`).toBeLessThanOrEqual(1);
  });

  test("Benchmarks compare: the first lines of a row's cells stand on one line, however many lines each takes", async ({ page }) => {
    await load(page, "#/benchmarks/compare/1,7");
    const rows = page.locator("main table.fd-table-fit tbody tr");
    await expect(rows.first()).toBeVisible();
    const spread = await rows.evaluateAll((all) =>
      all.flatMap((tr) => {
        const tops = [...tr.querySelectorAll(":scope > td")].flatMap((td) => {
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
    const input = page.locator(".fd-card-focus .fd-joined > input[placeholder='Saved — type to replace']").first();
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
    if (width >= 1280) {
      expect(Math.abs(value.bottom - name.bottom), "the name and the value on one line").toBeLessThanOrEqual(2);
      expect(Math.abs(remove.bottom - value.bottom), "remove on the fields' line").toBeLessThanOrEqual(2);
    } else {
      expect(remove.top, "remove under the fields").toBeGreaterThanOrEqual(Math.max(name.bottom, value.bottom));
    }
    await noSideScroll(page);
  });
}
