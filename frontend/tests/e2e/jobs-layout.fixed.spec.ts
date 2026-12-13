// Jobs, Dashboard and the records lists in real Chromium (src/kit/README.md, "Layout system"): the lists' tables keep their
// columns' rooms and fill the width main gives them, the two tables of the jobs stand their columns under each other,
// the gallery is a table of records, the run's title is one line, dot-joined lines break only between their
// parts.
import { http, HttpResponse } from "msw";
import { runWithQueue } from "../mocks/fixtures/jobs";
import { expect, headAction, test } from "./fixtures";
import { box, linesOf, load, noSideScroll, roomsKept, twoLineRows } from "./layout-support";

for (const width of [1280, 1440, 1920]) {
  test.describe(`Jobs at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the lists' tables fill their panels and a row is not stretched into many lines", async ({ page }) => {
      await load(page, "#/jobs");
      const tables = page.locator("main table");
      expect(await tables.count()).toBeGreaterThan(0);
      for (const table of await tables.all()) {
        // no measure of its own: the table is as wide as the panel it stands in
        const frame = await table.evaluate((t) => t.closest(".fd-panel, .fd-pane")!.getBoundingClientRect().width);
        expect(frame - (await box(table)).width, "the table fills its panel").toBeLessThanOrEqual(2);
        const heights = await table.locator("tbody tr").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
        // the last result is its state's line and the run's whole first line, in the rest of the row: on a wide table (1920)
        // the longest first line (DISK WARNING …) takes three lines, a summary's name, its maker and its checks three. Where
        // the facts do not keep one line beside the text's 20rem (1280, 1440) the result goes under them across the row:
        // the facts three lines at most, the result two (a cell's padding is 12px, none above the text)
        const line = (await table.evaluate((t) => t.parentElement!.getAttribute("data-crowded"))) === "line";
        expect(line, "two lines a row where the facts and the text's 20rem do not share one").toBe(width < 1920);
        expect(Math.max(...heights), "no row is taller than its text needs").toBeLessThanOrEqual(line ? (3 + 2) * 24 + 36 : 4 * 24 + 24);
      }
      await noSideScroll(page);
    });

    test("the checks and the summaries keep their rooms and stand their columns under each other", async ({ page }) => {
      await load(page, "#/jobs");
      // the columns keep their rooms where a row is one line; where it is two the facts are as wide as they hold (README.md,
      // "Records")
      const wraps = page.locator("main .fd-table-wrap");
      if (width < 1920) for (const wrap of await wraps.all()) await twoLineRows(wrap);
      else await roomsKept(page);
      const lefts = await page.locator("main table").evaluateAll((tables) =>
        tables.map((t) => [...t.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect().left)),
      );
      expect(lefts).toHaveLength(2);
      expect(lefts[1]).toHaveLength(lefts[0].length);
      lefts[1].forEach((x, i) => expect(Math.abs(x - lefts[0][i]), `column ${i + 1} of the summaries under the checks' one`).toBeLessThanOrEqual(1));
      // whom a job notifies is one line where the table is wide (the longest choice, "on warning, critical or error"), two at
      // most where it keeps its room (10rem); its schedule's next run one
      const notify = await linesOf(page.locator("main"), "tbody tr:not(.fd-group) td:nth-child(4) .fd-data");
      expect(notify.length).toBeGreaterThan(0);
      expect(Math.max(...notify), "whom a job notifies").toBeLessThanOrEqual(width >= 1920 ? 1 : 2);
      const next = await linesOf(page.locator("main"), "tbody tr:not(.fd-group) td:nth-child(3) .fd-data[title]");
      expect(next.length).toBeGreaterThan(0);
      expect(Math.max(...next)).toBe(1);
      // the schedule keeps its room (12rem): a check that runs with a summary of a short name ("with Example daily") names it
      // on one line
      if (width >= 1440) {
        // the lines of its text: the boxes of its words, those whose tops lie within half a line of each other on one line
        const where = await page.locator("main tbody tr:not(.fd-group) td:nth-child(3) .fd-data:not([title])").evaluateAll((els) =>
          els.map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b);
            return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 10).length;
          }),
        );
        expect(where.length).toBeGreaterThan(2);
        expect(Math.max(...where), "a schedule, and the summary a check runs with, on one line").toBe(1);
      }
      // the lines under a name are one line each: a check's (made by a user) always, a summary's (made by a user · main
      // model; 2 checks · Disk usage, Services) where the table is wide
      const under = await linesOf(page.locator("main table").first(), "tbody tr:not(.fd-group) td:nth-child(2) .fd-meta");
      expect(under.length).toBeGreaterThan(2);
      expect(Math.max(...under), "a line under a check's name stays one line").toBe(1);
      if (width >= 1920) {
        const all = await linesOf(page.locator("main"), "tbody tr:not(.fd-group) td:nth-child(2) .fd-meta");
        expect(Math.max(...all), "a line under a summary's name stays one line on a wide table").toBe(1);
      }
    });

    test("the column names stand on one line each, at one foot", async ({ page }) => {
      await load(page, "#/jobs");
      const heads = await page.locator("main table").evaluateAll((tables) =>
        tables.map((t) =>
          [...t.querySelectorAll("thead th")].flatMap((th) => {
            // the boxes of the words (a part's box is taller than its text, so only text is measured)
            const rects: DOMRect[] = [];
            const walker = document.createTreeWalker(th, NodeFilter.SHOW_TEXT);
            for (let text = walker.nextNode(); text; text = walker.nextNode()) {
              if (!text.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(text);
              rects.push(...[...range.getClientRects()].filter((r) => r.width > 0));
            }
            if (!rects.length) return [];
            return [{ name: th.textContent, lines: new Set(rects.map((r) => Math.round(r.top))).size, foot: Math.max(...rects.map((r) => r.bottom)) }];
          }),
        ),
      );
      expect(heads).toHaveLength(2);
      for (const table of heads) {
        // the last result's name is not shown where it stands under the facts (two lines a row, below 1920 here)
        expect(table.length).toBe(width < 1920 ? 4 : 5);
        for (const head of table) expect(head.lines, `"${head.name}" is one line`).toBe(1);
        const feet = table.map((h) => h.foot);
        expect(Math.max(...feet) - Math.min(...feet), "the column names share their foot").toBeLessThanOrEqual(1);
      }
    });

    test('"with" before the summaries a check runs with stays on the first summary\'s line', async ({ page }) => {
      await load(page, "#/jobs");
      const leads = await page.locator("main .fd-entity-lead").evaluateAll((els) =>
        els.map((el) => {
          const word = el.querySelector(".fd-entity-lead-text")!.getBoundingClientRect();
          const name = el.querySelector(".fd-entity-link")!.getClientRects()[0];
          return { text: el.textContent, word: Math.round(word.top), name: Math.round(name.top) };
        }),
      );
      expect(leads.length).toBeGreaterThan(0);
      for (const lead of leads) expect(Math.abs(lead.word - lead.name), `"${lead.text}": "with" beside its first name`).toBeLessThanOrEqual(2);
    });

    test("a job's last result is its state and its time on one line, then the run's first line whole", async ({ page }) => {
      await load(page, "#/jobs");
      const results = await page.locator("main tbody td.fd-fill").evaluateAll((cells) =>
        cells.flatMap((td) => {
          const status = td.querySelector(".fd-status");
          if (!status) return [];
          // the first line is the line under the state
          const under = status.parentElement!.lastElementChild;
          const first = under && under !== status ? (under as HTMLElement) : null;
          // the words' boxes: the state (sans) and the time (mono) share a baseline, their boxes' tops a pixel or two apart,
          // so a new line is a top more than half a line below the last one
          const tops: number[] = [];
          const walker = document.createTreeWalker(status, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            for (const r of range.getClientRects()) tops.push(r.top);
          }
          tops.sort((a, b) => a - b);
          const statusLines = tops.filter((top, i) => i === 0 || top - tops[i - 1] > 10).length;
          // whole: no clamp, no ellipsis, nothing hidden, and its last line inside its cell
          let hidden = false;
          for (let el: Element | null = first; el && el !== td; el = el.parentElement) {
            const style = getComputedStyle(el);
            if (style.overflow !== "visible" || style.textOverflow === "ellipsis" || style.getPropertyValue("-webkit-line-clamp") !== "none") hidden = true;
          }
          const inside = first ? first.getBoundingClientRect().bottom <= td.getBoundingClientRect().bottom : true;
          return [{ text: td.textContent, statusLines, first: first?.textContent ?? "", whole: !hidden && inside }];
        }),
      );
      expect(results.length).toBeGreaterThan(2);
      for (const r of results) {
        expect(r.statusLines, `${r.text}: the state and the time share a line`).toBe(1);
        expect(r.whole, `${r.text}: the run's first line is shown whole`).toBe(true);
      }
      expect(results.some((r) => r.first.endsWith("3 other filesystems below 60%")), "the longest first line to its end").toBe(true);
    });

    test("an LLM call's purpose stays on one line, its two times share one where the table is wide, the text takes the rest", async ({ page }) => {
      await load(page, "#/logs/llm");
      const cells = page.locator("main tbody tr");
      expect(await cells.count()).toBeGreaterThan(0);
      const purpose = await linesOf(cells, "td:nth-child(2) .fd-label");
      const times = await linesOf(cells, "td:nth-child(4) .fd-meta:last-child");
      const parts = await linesOf(cells, "td:nth-child(4) .fd-meta:last-child .fd-whole");
      expect(times.length).toBeGreaterThan(0);
      expect(Math.max(...purpose), "the purpose's parts (job · 1 tool call) share a line").toBe(1);
      // "first … · total …" is one line where the table holds its cells on one line (1920), and where its cells wrap two at
      // most, a part each line, never broken inside one
      expect(Math.max(...times), "first … · total … share a line").toBeLessThanOrEqual(width >= 1920 ? 1 : 2);
      expect(Math.max(...parts), "first 400 ms is one line").toBe(1);
      // the text is the last column and gets the rest of the row: more than the numbers' column where the facts keep one
      // line beside it, its columns keeping their rooms; where they do not (1280) the purpose and the tokens and times
      // break between their parts (TableColumn breaks) and a call is still one row, its prompt beside it with its 20rem
      const wrap = page.locator("main .fd-table-wrap").first();
      if (width < 1440) {
        await expect(wrap, "tight: the cells wrap").toHaveAttribute("data-tight");
        await expect(wrap, "one line a row, not two").not.toHaveAttribute("data-crowded");
        const w = await page.locator("main thead th").evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
        expect(w[4], `the text keeps its 20rem (${w.map(Math.round).join(", ")})`).toBeGreaterThanOrEqual(320 - 0.5);
        const rows = await cells.evaluateAll((trs) =>
          trs.map((tr) => {
            const top = tr.getBoundingClientRect().top;
            return [...tr.children].every((td) => Math.abs(td.getBoundingClientRect().top - top) <= 1);
          }),
        );
        expect(rows.every(Boolean), "each call is one row: its cells share the row's top").toBe(true);
      } else {
        await roomsKept(page);
        const w = await page.locator("main thead th").evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
        expect(w).toHaveLength(5);
        expect(w[4], `the text column (${w.map(Math.round).join(", ")})`).toBeGreaterThan(w[3]);
        const head = await linesOf(page.locator("main thead"), "th:nth-child(5)");
        expect(Math.max(...head), "prompt or answer · where it ran is one line").toBe(1);
      }
      await noSideScroll(page);
    });

    test("an approval's time, source and who decided stay whole on their lines", async ({ page }) => {
      await load(page, "#/approvals");
      // a log's columns: time, source, the approval · who decided, status, the action · its target, detail
      const audit = page.getByRole("region", { name: "Audit log", exact: true });
      // its six columns keep their rooms where main holds all of them on one line, from 1920 here; narrower each row is two
      // lines, the detail under the facts (README.md, "Records")
      if (width >= 1920) {
        await roomsKept(page);
        const source = await linesOf(audit, "tbody tr td:nth-child(2) .fd-data");
        expect(source.length).toBeGreaterThan(0);
        expect(Math.max(...source), "the source (chat abc12345) is one line").toBe(1);
        const approval = await linesOf(audit, "tbody tr td:nth-child(3) a");
        expect(approval.length).toBeGreaterThan(0);
        expect(Math.max(...approval), "approval #46 is one line").toBe(1);
      }
      const decided = await linesOf(audit, "tbody tr td:nth-child(3) .fd-meta");
      expect(decided.length).toBeGreaterThan(0);
      expect(Math.max(...decided), "who decided is one line").toBe(1);
      const time = await linesOf(audit, "tbody tr td:nth-child(1) .fd-meta");
      expect(time.length).toBeGreaterThan(1);
      expect(Math.max(...time), "the date and the time of day are a line each").toBe(1);
      await noSideScroll(page);
    });

    test("the gallery is a table that fills its panel, its text column takes the rest and no name breaks into one word a line", async ({ page }) => {
      await load(page, "#/jobs?view=gallery");
      const table = page.locator("main table").first();
      const frame = await table.evaluate((t) => t.closest(".fd-panel, .fd-pane")!.getBoundingClientRect().width);
      expect(frame - (await box(table)).width, "the table fills its panel").toBeLessThanOrEqual(2);
      expect(await page.locator("main .fd-card").count(), "no cards: a table of records").toBe(0);
      // the cell that says what the example does (the text, after the row's button) is the widest; where the table is under
      // 64rem (1280) its columns share the width by what they hold, the example's name and whom it notifies keeping their
      // rooms: there the text may wrap as the cells beside it do, but it never makes its row taller than they make it
      const cells = await table.locator("tbody tr").first().locator("td").evaluateAll((tds) => tds.map((c) => [c.getBoundingClientRect().width, c.classList.contains("fd-fill")] as const));
      const widths = cells.map(([w]) => w);
      const label = `what it does is the widest cell (${widths.map(Math.round).join(", ")})`;
      expect(cells.filter(([, fill]) => fill).length, "one text cell").toBe(1);
      if (width - 268 >= 1024) expect(cells.find(([, fill]) => fill)![0], label).toBe(Math.max(...widths));
      else {
        // the lines of each cell of each row: its text's line tops, those under 10px apart counted as one line
        const rows = await table.locator("tbody tr").evaluateAll((trs) =>
          trs.map((tr) =>
            [...tr.querySelectorAll(":scope > td")].map((td) => {
              const range = document.createRange();
              range.selectNodeContents(td);
              const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b);
              return { fill: td.classList.contains("fd-fill"), lines: tops.filter((t, i) => i === 0 || t - tops[i - 1] > 10).length };
            }),
          ),
        );
        for (const cells of rows) {
          const text = cells.find((c) => c.fill)!.lines;
          const others = Math.max(1, ...cells.filter((c) => !c.fill).map((c) => c.lines));
          expect(text, `${label}: the text is ${text} lines where the cells beside it are ${others} at most`).toBeLessThanOrEqual(others);
        }
      }
      // a name is at most two lines (never one word a line)
      for (const link of await table.locator("tbody tr td:first-child a").all()) expect((await box(link)).height, "a name is not a column of words").toBeLessThanOrEqual(2 * 24 + 2);
      // whom an example notifies keeps the room the jobs list gives it (10rem): two lines at most, never a word a line
      const notify = await table.locator("tbody tr td:nth-child(4)").evaluateAll((cells) =>
        cells.map((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b);
          return tops.filter((t, i) => i === 0 || t - tops[i - 1] > 10).length;
        }),
      );
      expect(notify.length).toBeGreaterThan(0);
      expect(Math.max(...notify), "whom an example notifies").toBeLessThanOrEqual(2);
      await noSideScroll(page);
    });

    test("the chosen example stands beside the table from L and under it below, and fills the width it has", async ({ page }) => {
      await load(page, "#/jobs?view=gallery");
      await page.locator("main table tbody tr td:first-child a").first().click();
      const detail = page.locator("main [aria-label^=\"Example \"]");
      await expect(detail).toBeVisible();
      const [table, assist] = [await box(page.locator("main table").first()), await box(detail)];
      // L: main (the window less the 268px rail) of 1024px or more
      if (width - 268 >= 1024) expect(assist.x, "beside the table").toBeGreaterThan(table.x + table.width - 2);
      else expect(assist.y, "under the table").toBeGreaterThanOrEqual(table.y + table.height - 2);
      await noSideScroll(page);
    });
  });
}

// The chosen example under the table on a tablet: scrolled to it, the page head turns compact and its description gives up
// its room, so the head is one band over the example, not 250px of help text over what was chosen.
test("Gallery at 768: scrolled to the chosen example, the page head is compact and stands over it, not on it", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await load(page, "#/jobs?view=gallery&example=disk");
  const detail = page.locator('main [aria-label^="Example "]');
  await expect(detail).toBeVisible();
  await detail.evaluate((el) => el.scrollIntoView());
  const head = page.locator("header.fd-head-sticky");
  await expect.poll(async () => (await box(head)).height, { message: "the head is compact" }).toBeLessThanOrEqual(80);
  // the head shrinks with the scroll (a scroll-driven animation): its description's room is read once the scroll has settled
  await expect.poll(async () => head.locator(".fd-head-under").evaluate((el) => el.getBoundingClientRect().height), { message: "the description gives up its room" }).toBeLessThanOrEqual(1);
  const [band, example] = [await box(head), await box(detail.locator(":scope > .fd-panel-head"))];
  expect(example.y, "the example's head stands under the page head").toBeGreaterThanOrEqual(band.y + band.height - 1);
  await noSideScroll(page);
});

// The gallery on a phone and a tablet is the same table, stacked: a row a block, the name whole, no side scroll.
for (const width of [390, 640]) {
  test(`Gallery at ${width}: a stacked row names the example whole and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs?view=gallery");
    await page.evaluate(() => document.fonts.ready);
    const names = page.locator("main table tbody tr td:first-child a");
    expect(await names.count()).toBeGreaterThan(1);
    for (const link of await names.all()) expect((await box(link)).height, "a name is not a column of words").toBeLessThanOrEqual(2 * 24 + 2);
    await noSideScroll(page);
  });
}

// A summary's page: the runs are a table beside the run (the longest bar fills its cells), the run's facts one row of a table.
for (const width of [1280, 1920, 3440]) {
  test(`Summary at ${width}: the facts are one row under their names and the runs a table with bars`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await load(page, "#/jobs/daily");
    const runs = page.getByRole("region", { name: "Runs" });
    await expect(runs.locator("tbody tr").first()).toBeVisible();
    expect(await runs.locator(".fd-cells").count(), "a bar a run").toBeGreaterThan(0);
    const facts = page.getByRole("region", { name: "Run" }).locator("table").first();
    expect(await facts.locator("tbody tr").count(), "the facts are one row").toBe(1);
    await noSideScroll(page);
  });
}

// A tablet: the run's facts do not keep one line beside the MCP domains, which go on a line of their own under them; that line
// starts with its column's name, which the head no longer shows over it (README.md, "Records")
test("Summary at 768: the MCP domains under the facts say they are the MCP", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await load(page, "#/jobs/daily");
  const facts = page.getByRole("region", { name: "Run" }).locator("table").first();
  await expect(facts.getByRole("link", { name: "docker" })).toBeVisible();
  const wrap = facts.locator("xpath=..");
  const mode = await wrap.getAttribute("data-crowded");
  const cell = facts.locator("td.fd-fill");
  const label = await cell.evaluate((td) => getComputedStyle(td, "::before").content);
  if (mode === "line") {
    expect(label, "the text's line starts with its name").toBe('"MCP"');
    const [name, value] = await Promise.all([
      cell.evaluate((td) => td.getBoundingClientRect().top),
      facts.getByRole("link", { name: "docker" }).evaluate((a) => a.getBoundingClientRect().top),
    ]);
    expect(value - name, "the domains on the name's line").toBeLessThanOrEqual(12);
  } else {
    // stacked (a place under 640px) or one line a row: a stacked cell names itself, a column under its name in the head
    const stacked = await facts.evaluate((t) => getComputedStyle(t).display === "block");
    if (stacked) expect(label).toBe('"MCP"');
    else await expect(facts.getByRole("columnheader", { name: "MCP" })).toBeVisible();
  }
  await noSideScroll(page);
});

// A check's runs: the result, the one text column, is last and the widest; Numbers and Runs stand under the script.
for (const width of [390, 1280, 3440]) {
  test(`Check at ${width}: the runs table ends with the result, the widest column, and nothing scrolls sideways`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await load(page, "#/jobs/script:disk");
    const runs = page.getByRole("heading", { name: "Runs" }).locator("xpath=ancestor::section[1]");
    const heads = await runs.locator("th").allTextContents();
    expect(heads[heads.length - 1]).toBe("result");
    if (width > 760) {
      const widths = await runs.locator("tbody tr").first().locator("td").evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width));
      expect(widths[widths.length - 1], "the result is the widest").toBe(Math.max(...widths));
    }
    await noSideScroll(page);
  });
}

// An interval's next times: "next:" is the first time's part, so the line breaks between the times, never after "next:"
// alone (at 2560 the four times did not fit beside it and it stood on a line of its own over them).
for (const [hash, width] of [["#/jobs/script:disk", 390], ["#/jobs/script:disk", 2560], ["#/jobs/new", 2560], ["#/jobs/new", 3440]] as const) {
  test(`${hash} at ${width}: "next:" stands on the first time's line`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1200 });
    await load(page, hash);
    const first = page.locator(".fd-parts > .fd-whole", { hasText: /^next: / });
    await expect(first).toHaveCount(1);
    const tops = await first.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top));
    });
    expect(new Set(tops).size, '"next:" and the first time on one line').toBe(1);
    await noSideScroll(page);
  });
}

// The text of a record (a paragraph or lines) takes the rest of the row, so the table spans its column, and the row's
// button stands right before the text it makes or acts on (README.md, "Records"): at 3440 the rows no longer end in an
// empty half of the table, and run or add is not a screen's width away from its row's words at the far end.
for (const [hash, width] of [["#/jobs", 2560], ["#/jobs", 3440], ["#/jobs?view=gallery", 3440]] as const) {
  test(`${hash} at ${width}: the row's text takes the rest of the row, its button right before it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1440 });
    await load(page, hash);
    // every row of every table (the checks and the summaries stand their columns under each other: one column for both)
    const rows = await page.locator("main tbody tr:not(.fd-group)").evaluateAll((trs) =>
      trs.map((tr) => {
        const fill = tr.querySelector(":scope > td.fd-fill")!;
        const button = fill.previousElementSibling!.getBoundingClientRect();
        const wrap = tr.closest(".fd-table-wrap")!.getBoundingClientRect();
        return {
          last: tr.querySelector(":scope > td:last-child") === fill,
          hasButton: fill.previousElementSibling!.querySelector("button") !== null,
          textLeft: fill.getBoundingClientRect().left,
          textRight: fill.getBoundingClientRect().right,
          textWidth: fill.getBoundingClientRect().width,
          buttonLeft: button.left,
          buttonRight: button.right,
          rowRight: tr.getBoundingClientRect().right,
          wrapRight: wrap.right,
          rowWidth: tr.getBoundingClientRect().width,
        };
      }),
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.last, "the text is the row's last cell").toBe(true);
      expect(r.hasButton, "the cell before the text holds the row's button").toBe(true);
      expect(Math.abs(r.textLeft - r.buttonRight), "the text's cell follows the button's").toBeLessThanOrEqual(1);
      expect(Math.abs(r.rowRight - r.textRight), "the text runs to the row's end").toBeLessThanOrEqual(1);
      expect(Math.abs(r.wrapRight - r.rowRight), "the row spans its table's place").toBeLessThanOrEqual(1);
      expect(r.textWidth, "the text takes the most of the row").toBeGreaterThan(r.rowWidth / 3);
      expect(r.buttonLeft, "the button stands in the row's first half, by its facts").toBeLessThan(r.rowRight - r.rowWidth / 2);
    }
    // the checks' and the summaries' buttons stand at one x
    const lefts = rows.map((r) => r.buttonLeft);
    expect(Math.max(...lefts) - Math.min(...lefts), "every row's button at one x").toBeLessThanOrEqual(1);
    await noSideScroll(page);
  });
}

test("Dashboard at 3440: a finding's explain button stands right before its text, which takes the rest of its row", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await load(page, "#/");
  const rows = await page.locator("main tbody tr:has(td.fd-fill p)").evaluateAll((trs) =>
    trs.map((tr) => {
      const fill = tr.querySelector(":scope > td.fd-fill")!;
      return {
        button: fill.previousElementSibling!.querySelector("button") !== null,
        buttonRight: fill.previousElementSibling!.getBoundingClientRect().right,
        textLeft: fill.getBoundingClientRect().left,
        textRight: fill.getBoundingClientRect().right,
        row: tr.getBoundingClientRect().right,
      };
    }),
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const r of rows) {
    expect(r.button, "the explain button stands before the finding").toBe(true);
    expect(Math.abs(r.textLeft - r.buttonRight), "the finding follows its button").toBeLessThanOrEqual(1);
    expect(Math.abs(r.row - r.textRight), "the finding's text ends the row").toBeLessThanOrEqual(1);
  }
});

// The icon buttons of a check's header (test, delete) are the size of save at a phone's width.
// a tablet: the records lists whose facts do not keep one line beside their text are tables of two lines a row, not blocks
test.describe("at 768", () => {
  test.use({ viewport: { width: 768, height: 1024 } });
  for (const hash of ["#/jobs", "#/logs/llm", "#/logs/app", "#/jobs?view=gallery"]) {
    test(`${hash}: a table whose rows are two lines, the facts under their names and the text under them`, async ({ page }) => {
      await load(page, hash);
      const wraps = page.locator("main .fd-table-wrap");
      expect(await wraps.count()).toBeGreaterThan(0);
      for (const wrap of await wraps.all()) if (await wrap.locator("th[data-text]").count()) await twoLineRows(wrap);
      await noSideScroll(page);
    });
  }
});

test("Check at 390: run now, delete and save are as tall as each other", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await load(page, "#/jobs/script:disk");
  // on a phone save, the page's main action, stands beside the title as its icon, and the others are the head's menu
  // (kit PageHeader): opened, each is a line of it
  await headAction(page.getByRole("button", { name: /^Run .* (now|alone)/ }).first());
  await expect(page.getByRole("button", { name: "save" })).toBeVisible();
  const heights = await Promise.all([/^Run .* (now|alone)/, "delete"].map(async (name) => (await box(page.getByRole("button", { name }).first())).height));
  const save = (await box(page.getByRole("button", { name: "save" }).first())).height;
  for (const h of heights) expect(Math.abs(h - save), "same size as save").toBeLessThanOrEqual(1);
});

// A stacked row (a phone) gives the run's first line a line of its own and shows it whole, as many lines as it takes.
test("Jobs at 390: a stacked row shows the run's first line whole", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await load(page, "#/jobs");
  const firsts = await page.locator("main tbody td.fd-fill").evaluateAll((cells) =>
    cells.flatMap((td) => {
      const status = td.querySelector(".fd-status");
      const under = status?.parentElement!.lastElementChild;
      if (!status || !under || under === status) return [];
      let hidden = false;
      for (let el: Element | null = under; el && el !== td; el = el.parentElement) {
        const style = getComputedStyle(el);
        if (style.overflow !== "visible" || style.textOverflow === "ellipsis" || style.getPropertyValue("-webkit-line-clamp") !== "none") hidden = true;
      }
      return [{ text: under.textContent ?? "", hidden, inside: under.getBoundingClientRect().bottom <= td.getBoundingClientRect().bottom }];
    }),
  );
  expect(firsts.length).toBeGreaterThan(2);
  for (const f of firsts) {
    expect(f.hidden, `${f.text}: nothing of it hidden`).toBe(false);
    expect(f.inside, `${f.text}: its last line inside the row`).toBe(true);
  }
  expect(firsts.some((f) => f.text.endsWith("3 other filesystems below 60%")), "the longest first line to its end").toBe(true);
  await noSideScroll(page);
});

// A stacked row (a phone; a place under 640px) is a record of a few lines, not a ladder of labelled cells a line each: its
// switch, its name and its run button head it on one line, its schedule a line under them, whom it notifies its column's
// name and its value on one line, its last result last, the column's name before the state on its line (not a line of its
// own) and the run's first line under them.
for (const width of [390, 600]) {
  test(`Jobs at ${width}: a stacked job is a record headed by its switch, its name and its run button`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs");
    const rows = page.locator("main table.fd-table-stack tbody tr:has(> td:nth-child(5))");
    expect(await rows.count()).toBeGreaterThan(2);
    const found = await rows.evaluateAll((all) =>
      all.map((tr) => {
        const td = [...tr.querySelectorAll(":scope > td")].map((c) => c.getBoundingClientRect());
        const style = getComputedStyle(tr);
        const inner = tr.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const mid = (r: DOMRect) => r.top + r.height / 2;
        const head = Math.max(td[0].bottom, td[1].bottom, td[4].bottom);
        return {
          name: tr.children[1].textContent?.slice(0, 30) ?? "",
          oneLine: Math.abs(mid(td[0]) - mid(td[4])) <= 2 && Math.abs(mid(td[1]) - mid(td[4])) <= 2,
          inOrder: td[0].right <= td[1].left && td[1].right <= td[4].left,
          nameLabel: getComputedStyle(tr.children[1], "::before").content,
          scheduleUnder: td[2].top >= head - 1,
          scheduleWide: Math.abs(td[2].width - inner) <= 1,
          schedule: td[2].height,
          notify: td[3].height,
          notifyLabel: getComputedStyle(tr.children[3], "::before").display,
          resultLast: td[5].top >= Math.max(td[2].bottom, td[3].bottom) - 1,
          resultBeside: (() => {
            const state = tr.children[5].querySelector(".fd-status")?.getBoundingClientRect();
            return state ? state.top - td[5].top <= 2 && state.left >= td[5].left + 40 : true;
          })(),
          resultLabel: getComputedStyle(tr.children[5], "::before").content,
          height: tr.getBoundingClientRect().height,
        };
      }),
    );
    for (const row of found) {
      expect(row.oneLine, `${row.name}: the switch, the name and the run button on one line`).toBe(true);
      expect(row.inOrder, `${row.name}: the switch, then the name, then the button at the end`).toBe(true);
      expect(row.nameLabel, `${row.name}: the name has no column name over it`).toBe("none");
      expect(row.scheduleUnder, `${row.name}: the schedule under the head line`).toBe(true);
      expect(row.scheduleWide, `${row.name}: the schedule a line of its own`).toBe(true);
      // "with Example daily · in 10m": the schedule and the next run one line, after their column's name or under it
      expect(row.schedule, `${row.name}: the schedule and the next run two lines at most`).toBeLessThanOrEqual(50);
      if (row.notify > 0) {
        expect(row.notifyLabel, `${row.name}: "notify" before its value`).toBe("inline");
        expect(row.notify, `${row.name}: "notify" and its value one line`).toBeLessThanOrEqual(34);
      }
      expect(row.resultLast, `${row.name}: the last result last`).toBe(true);
      expect(row.resultLabel, `${row.name}: the last result named`).toBe('"last result"');
      expect(row.resultBeside, `${row.name}: "last result" before the state, on its line`).toBe(true);
    }
    await noSideScroll(page);
  });

  test(`Gallery at ${width}: a stacked example is a record headed by its name and its add button, its facts after their names`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs?view=gallery");
    const rows = page.locator("main table.fd-table-stack tbody tr:has(> td:nth-child(7))");
    expect(await rows.count()).toBeGreaterThan(1);
    const found = await rows.evaluateAll((all) =>
      all.map((tr) => {
        const td = [...tr.querySelectorAll(":scope > td")].map((c) => c.getBoundingClientRect());
        const mid = (r: DOMRect) => r.top + r.height / 2;
        const facts = [1, 3, 4].filter((i) => td[i].height > 0);
        return {
          name: tr.children[0].textContent?.slice(0, 30) ?? "",
          oneLine: Math.abs(mid(td[0]) - mid(td[5])) <= 2 && td[0].right <= td[5].left,
          nameLabel: getComputedStyle(tr.children[0], "::before").content,
          kindUnder: td[1].top >= Math.max(td[0].bottom, td[5].bottom) - 1,
          kind: td[1].height,
          kindLabel: getComputedStyle(tr.children[1], "::before").display,
          shared: facts.some((i) => facts.some((j) => j !== i && Math.abs(td[i].top - td[j].top) < 1)),
          textLast: td[6].top >= Math.max(...[1, 2, 3, 4].map((i) => td[i].bottom)) - 1,
        };
      }),
    );
    for (const row of found) {
      expect(row.oneLine, `${row.name}: the name and the add button on one line, the button after it`).toBe(true);
      expect(row.nameLabel, `${row.name}: the name has no column name over it`).toBe("none");
      expect(row.kindUnder, `${row.name}: the facts under the head line`).toBe(true);
      expect(row.kindLabel, `${row.name}: "kind" before its value`).toBe("inline");
      expect(row.kind, `${row.name}: "kind" and its value one line`).toBeLessThanOrEqual(34);
      expect(row.textLast, `${row.name}: what it does last`).toBe(true);
    }
    // where the line holds them, short facts stand side by side
    if (width >= 600) expect(found.some((row) => row.shared), "two facts of a row share a line").toBe(true);
    await noSideScroll(page);
  });
}

// An example's params on a phone: a param heads its record, its default after "default" on one line, what it does under them.
test("Gallery at 390: an example's param is a record of its name, its default on one line and what it does", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await load(page, "#/jobs?view=gallery&example=disk");
  const params = page.locator('main [aria-label^="Example "] table.fd-table-stack').filter({ hasText: "WARN" });
  await expect(params).toBeVisible();
  const rows = await params.locator("tbody tr").evaluateAll((all) =>
    all.map((tr) => {
      const td = [...tr.querySelectorAll(":scope > td")].map((c) => c.getBoundingClientRect());
      return {
        name: tr.children[0].textContent ?? "",
        nameLabel: getComputedStyle(tr.children[0], "::before").content,
        defaultUnder: td[1].top >= td[0].bottom - 1,
        defaultLine: td[1].height,
        textLast: td[2].top >= td[1].bottom - 1,
      };
    }),
  );
  expect(rows.map((r) => r.name)).toEqual(["WARN", "CRIT"]);
  for (const row of rows) {
    expect(row.nameLabel, `${row.name}: no column name over the param`).toBe("none");
    expect(row.defaultUnder, `${row.name}: its default under it`).toBe(true);
    expect(row.defaultLine, `${row.name}: "default" and its value one line`).toBeLessThanOrEqual(30);
    expect(row.textLast, `${row.name}: what it does last`).toBe(true);
  }
  await noSideScroll(page);
});

// A check's charts stand at the panel's inset: a chart's title starts where the panel's title starts.
for (const width of [390, 1280, 1920]) {
  test(`a check's numbers at ${width}: each chart's title at the panel's inset`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs/script:disk");
    const numbers = page.locator("main section.fd-panel").filter({ has: page.getByRole("heading", { name: "Numbers" }) });
    await numbers.scrollIntoViewIfNeeded();
    const title = await box(numbers.getByRole("heading", { name: "Numbers" }));
    const charts = numbers.locator(".fd-chart-title");
    expect(await charts.count()).toBeGreaterThan(0);
    for (const chart of await charts.all()) expect(Math.abs((await box(chart)).x - title.x), "the chart's title under the panel's").toBeLessThanOrEqual(1);
    // the charts share the panel's row whatever their count (Overview fill): the last one ends at the panel's inset, no
    // strip beside empty room; a plot is a quarter as tall as it is wide, from 11rem to 20rem
    const frame = await box(numbers);
    const inset = title.x - frame.x;
    const figures = await numbers.locator("figure.fd-chart").evaluateAll((all) =>
      all.map((f) => ({ right: f.getBoundingClientRect().right, width: f.getBoundingClientRect().width, plot: f.querySelector(".fd-chart-plot")!.getBoundingClientRect().height })),
    );
    expect(Math.max(...figures.map((f) => f.right)), "the charts reach the panel's inset at its end").toBeGreaterThanOrEqual(frame.x + frame.width - inset - 2);
    for (const f of figures) expect(Math.abs(f.plot - Math.min(320, Math.max(176, f.width / 4))), `a plot ${Math.round(f.plot)}px tall, ${Math.round(f.width)}px wide`).toBeLessThanOrEqual(2);
    await noSideScroll(page);
  });
}

// A test run's numbers on a phone: six columns do not fit 390, and scrolling them sideways left min and max out of view
// beside the panel; blocks of a name over each value were no table to read across. A comparison stays a table there: the
// number's name takes a line, its value, limits and range share the line under it in equal columns, under their names in
// the head, every one inside the panel. Where they fit beside the name they stand there on one line, as a table: at 768,
// and in the 570px of the Workbench's lead at 1280 (a 640px rule put the name over a strip of values there).
for (const width of [390, 768, 1280]) {
  test(`a test run's numbers at ${width}: every value in view, under its name`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs/script:disk");
    await page.getByRole("button", { name: "test run" }).click();
    const script = page.getByRole("heading", { name: "Script" }).locator("xpath=ancestor::section[1]");
    const table = script.locator("table.fd-table-fit");
    await expect(table).toBeVisible();
    await table.scrollIntoViewIfNeeded();
    const got = await table.evaluate((el) => {
      const wrap = el.parentElement!;
      const place = wrap.getBoundingClientRect();
      const tr = el.querySelector("tbody tr")!;
      const cells = [...tr.children].map((td) => td.getBoundingClientRect());
      const heads = [...el.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect());
      return {
        narrow: wrap.getAttribute("data-crowded") === "names",
        over: wrap.scrollWidth - wrap.clientWidth,
        display: getComputedStyle(tr).display,
        head: getComputedStyle(el.querySelector("thead")!).display,
        corner: heads[0].width,
        out: cells.filter((c) => c.left < place.left - 1 || c.right > place.right + 1).length,
        name: { top: cells[0].top, bottom: cells[0].bottom, width: cells[0].width },
        values: cells.slice(1).map((c) => c.top),
        lefts: cells.slice(1).map((c) => Math.round(c.left)),
        widths: cells.slice(1).map((c) => Math.round(c.width)),
        headLefts: heads.slice(1).map((c) => Math.round(c.left)),
        place: place.width,
        // (in a panel a phone's row keeps the panel's inset, kit.css)
        inset: parseFloat(getComputedStyle(tr).paddingLeft) + parseFloat(getComputedStyle(tr).paddingRight),
        // where the name's text starts against the panel's own text (its title): a table in a padded panel body is inset once
        nameText: (() => {
          const panel = el.closest(".fd-panel")!;
          const head = panel.querySelector(".fd-panel-head")!;
          const range = document.createRange();
          range.selectNodeContents(tr.children[0]);
          const left = Math.min(...[...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.left));
          return left - (panel.getBoundingClientRect().left + parseFloat(getComputedStyle(head).paddingLeft));
        })(),
        sticky: getComputedStyle(tr.children[0]).position,
      };
    });
    expect(got.over, "the numbers scroll sideways: a value is out of view").toBeLessThanOrEqual(1);
    expect(got.out, "a value stands outside the panel").toBe(0);
    if (width >= 768) expect(got.narrow, "the six fit side by side: a table").toBe(false);
    else expect(got.narrow, "the six do not fit beside the name in 390: the name over its values").toBe(true);
    if (got.narrow) {
      expect(got.display, "a row is the name's line over the values' line").toBe("grid");
      expect(got.head, "the head stands over the rows: the names of the values").not.toBe("none");
      expect(got.corner, "the head has no row name").toBe(0);
      // the name has its line across the row; its value, limits and range stand on one line under it
      expect(got.name.width).toBeGreaterThanOrEqual(got.place - got.inset - 2);
      // the name's text stands where the panel's text does, give or take a cell's 4px: the table sits in the panel's padded
      // body, so the inset of a table running across a panel is not added again (it stood 22px further in)
      expect(got.nameText).toBeGreaterThanOrEqual(-1);
      expect(got.nameText).toBeLessThanOrEqual(5);
      for (const top of got.values) expect(top).toBeGreaterThanOrEqual(got.name.bottom - 1);
      for (const top of got.values) expect(Math.abs(top - got.values[0])).toBeLessThanOrEqual(1);
      // equal columns, each under its name in the head
      for (const w of got.widths) expect(Math.abs(w - got.widths[0])).toBeLessThanOrEqual(1);
      got.lefts.forEach((x, i) => expect(Math.abs(x - got.headLefts[i]), `value ${i} under its name`).toBeLessThanOrEqual(1));
      expect(got.sticky).toBe("static");
    } else {
      expect(got.display).toBe("table-row");
      for (const top of got.values) expect(Math.abs(top - got.name.top)).toBeLessThanOrEqual(1);
    }
    await noSideScroll(page);
  });
}

test.describe("Run and Dashboard at 1280", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a run's title is one line and its exit code is said once", async ({ page }) => {
    await load(page, "#/jobs/script:disk/runs/53");
    const title = page.getByRole("heading", { level: 1 });
    const lineHeight = await title.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect((await box(title)).height).toBeLessThan(lineHeight * 1.5);
    expect(await page.getByText(/exit code 127/).count()).toBeLessThanOrEqual(2);
  });

  // A check's numbers on its run's page: each figure's column hugs its figures (the number measure), and the name of a
  // number has the rest of the row on one line. A figure's column width counted as a value took the name's room: beside
  // five 160px columns of "41%" and "80%", "inodes used on /var/lib/docker" broke onto two lines
  test("a run's numbers: the name of a number on one line beside its figures", async ({ page, network }) => {
    const perf = [
      { label: "used", value: 41, uom: "%", warn: "80", crit: "90", warn_value: 80, crit_value: 90, min: 0, max: 100 },
      { label: "inodes used on /var/lib/docker", value: 12, uom: "%", warn: "80", crit: "90", warn_value: 80, crit_value: 90, min: 0, max: 100 },
    ];
    network.use(http.get("/api/jobs/runs/:id", () => HttpResponse.json({ ...runWithQueue(51)!, perf })));
    await load(page, "#/jobs/script:disk/runs/51");
    const table = page.locator("main table.fd-table-fit");
    await expect(table.locator("tbody tr")).toHaveCount(2);
    const got = await table.evaluate((el) => {
      const lines = (cell: Element) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
      };
      return [...el.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map(lines));
    });
    for (const row of got) expect(row, "every cell of a number's row on one line").toEqual(row.map(() => 1));
    await noSideScroll(page);
  });

  test("the dashboard's lane notes and legend break only between their parts", async ({ page }) => {
    await load(page, "#/");
    const marks = await page.locator("main .fd-legend .fd-status").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
    expect(new Set(marks).size, "the legend stands on one row").toBe(1);
    const parts = await page.locator("main .fd-whole").evaluateAll((els) =>
      els.map((el) => {
        const rects = [...el.getClientRects()];
        return rects.length;
      }),
    );
    expect(Math.max(...parts, 1), "a part is never split between lines").toBe(1);
    await noSideScroll(page);
  });
});
