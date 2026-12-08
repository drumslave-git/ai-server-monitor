// Jobs, Dashboard and the records lists in real Chromium (src/kit/README.md, "Layout system"): the lists' tables keep their
// columns' rooms and stay within the records measure, the two tables of the jobs stand their columns under each other,
// gallery cards in a row are as tall as each other, the run's title is one line, dot-joined lines break only between their
// parts.
import { expect, test } from "./fixtures";
import { box, linesOf, load, noSideScroll, panel, roomsKept } from "./layout-support";

const RECORDS = 95 * 16;

for (const width of [1280, 1440, 1920]) {
  test.describe(`Jobs at ${width}`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the lists' tables stay within the records measure and a row is not stretched into many lines", async ({ page }) => {
      await load(page, "#/jobs");
      const tables = page.locator("main table");
      expect(await tables.count()).toBeGreaterThan(0);
      for (const table of await tables.all()) {
        expect((await box(table)).width, "a table is not stretched past the records measure").toBeLessThanOrEqual(RECORDS + 1);
        const heights = await table.locator("tbody tr").evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
        // the last result is its state's line and at most three lines of the run's first line: four lines and the padding;
        // where the name has only its room (1280, 1440) a summary's name, its maker and its checks may take five
        expect(Math.max(...heights), "no row is taller than its text needs").toBeLessThanOrEqual((width >= 1920 ? 4 : 5) * 24 + 24);
      }
      await noSideScroll(page);
    });

    test("the checks and the summaries keep their rooms and stand their columns under each other", async ({ page }) => {
      await load(page, "#/jobs");
      await roomsKept(page);
      const lefts = await page.locator("main table").evaluateAll((tables) =>
        tables.map((t) => [...t.querySelectorAll("thead th")].map((th) => th.getBoundingClientRect().left)),
      );
      expect(lefts).toHaveLength(2);
      expect(lefts[1]).toHaveLength(lefts[0].length);
      lefts[1].forEach((x, i) => expect(Math.abs(x - lefts[0][i]), `column ${i + 1} of the summaries under the checks' one`).toBeLessThanOrEqual(1));
      // whom a job notifies keeps 19 % of the table: one line where the table is about 1450px wide or more (the longest
      // choice, "on warning, critical or error"), two at most narrower; its schedule's next run one
      const notify = await linesOf(page.locator("main"), "tbody tr:not(.fd-group) td:nth-child(4) .fd-data");
      expect(notify.length).toBeGreaterThan(0);
      expect(Math.max(...notify), "whom a job notifies").toBeLessThanOrEqual(width >= 1920 ? 1 : 2);
      const next = await linesOf(page.locator("main"), "tbody tr:not(.fd-group) td:nth-child(3) .fd-data[title]");
      expect(next.length).toBeGreaterThan(0);
      expect(Math.max(...next)).toBe(1);
      // the schedule keeps 18 % of the table: from a table of about 1120px (the 1440 window) a check that runs with a summary
      // of a short name ("with Example daily") names it on one line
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
      // model; 2 checks · Disk usage, Services) where the name keeps its share of a wide table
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
        expect(table.length).toBeGreaterThan(4);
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

    test("a job's last result is its state and its time on one line, then at most three lines of the run's first line", async ({ page }) => {
      await load(page, "#/jobs");
      const results = await page.locator("main tbody td.fd-fill").evaluateAll((cells) =>
        cells.flatMap((td) => {
          const status = td.querySelector(".fd-status");
          const first = td.querySelector<HTMLElement>(".fd-meta-clamp");
          if (!status) return [];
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
          const lineHeight = first ? parseFloat(getComputedStyle(first).lineHeight) : 0;
          return [{ text: td.textContent, statusLines, firstLines: first ? first.clientHeight / lineHeight : 0, cut: first ? first.scrollHeight > first.clientHeight + 1 : false }];
        }),
      );
      expect(results.length).toBeGreaterThan(2);
      for (const r of results) {
        expect(r.statusLines, `${r.text}: the state and the time share a line`).toBe(1);
        expect(r.firstLines, `${r.text}: three lines of the run's first line at most`).toBeLessThanOrEqual(3.05);
      }
      // at 1280 the result's room cuts the longest first line, and pointing at it shows the whole line
      if (width === 1280) {
        expect(results.some((r) => r.cut), "a long first line is cut after its third line").toBe(true);
        const cut = page.locator("main tbody .fd-meta-clamp").filter({ hasText: "DISK WARNING" });
        await cut.hover();
        const tip = page.locator(".fd-trim-tip");
        await expect(tip).toBeVisible();
        await expect(tip).toHaveText(/3 other filesystems below 60%$/);
      }
    });

    test("an LLM call's purpose stays on one line, its two times share one where the table is wide, the text takes the rest", async ({ page }) => {
      await load(page, "#/logs/llm");
      await roomsKept(page);
      const cells = page.locator("main tbody tr");
      expect(await cells.count()).toBeGreaterThan(0);
      const purpose = await linesOf(cells, "td:nth-child(2) .fd-label");
      const times = await linesOf(cells, "td:nth-child(4) .fd-meta:last-child");
      const parts = await linesOf(cells, "td:nth-child(4) .fd-meta:last-child .fd-whole");
      expect(times.length).toBeGreaterThan(0);
      expect(Math.max(...purpose), "the purpose's parts (job · 1 tool call) share a line").toBe(1);
      // the numbers' share of the table (18 %) holds "first … · total …" on one line from a table of about 1500 px;
      // narrower, a part each line, never broken inside one
      expect(Math.max(...times), "first … · total … share a line").toBe(width >= 1920 ? 1 : 2);
      expect(Math.max(...parts), "first 400 ms is one line").toBe(1);
      // the text is the last column and gets the rest of the row: more than the numbers' column at every width here
      const w = await page.locator("main thead th").evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
      expect(w).toHaveLength(5);
      expect(w[4], `the text column (${w.map(Math.round).join(", ")})`).toBeGreaterThan(w[3]);
      const head = await linesOf(page.locator("main thead"), "th:nth-child(5)");
      expect(Math.max(...head), "prompt or answer · where it ran is one line").toBe(1);
      await noSideScroll(page);
    });

    test("an approval's time, source and who decided stay whole on their lines", async ({ page }) => {
      await load(page, "#/approvals");
      await roomsKept(page);
      const audit = panel(page, "Audit log");
      const source = await linesOf(audit, "tbody tr td:nth-child(4) .fd-data");
      expect(source.length).toBeGreaterThan(0);
      expect(Math.max(...source), "the source (chat abc12345) is one line").toBe(1);
      const decided = await linesOf(audit, "tbody tr td:nth-child(4) .fd-meta");
      expect(Math.max(...decided), "who decided · approval #46 share a line").toBe(1);
      const time = await linesOf(audit, "tbody tr td:nth-child(1) .fd-meta");
      expect(time.length).toBeGreaterThan(1);
      expect(Math.max(...time), "the date and the time of day are a line each").toBe(1);
      await noSideScroll(page);
    });

    test("the gallery's cards in a row are as tall as each other", async ({ page }) => {
      await load(page, "#/jobs?view=gallery");
      const cards = await page.locator("main .fd-card").evaluateAll((els) =>
        els.map((el) => {
          const b = el.getBoundingClientRect();
          return { top: Math.round(b.top), height: Math.round(b.height) };
        }),
      );
      expect(cards.length).toBeGreaterThan(1);
      const rows = new Map<number, number[]>();
      for (const c of cards) rows.set(c.top, [...(rows.get(c.top) ?? []), c.height]);
      for (const heights of rows.values()) expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
    });
  });
}

// A gallery card's line under its title: its status stays whole ("added once", never "added" over "once"), and its kind and
// schedule stand on one line where the card holds them, beside the status or under it, never "check ·" alone.
for (const width of [390, 640, 1280]) {
  test(`Gallery at ${width}: a card's status is whole and its kind and schedule keep together`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/jobs?view=gallery");
    await page.evaluate(() => document.fonts.ready);
    const cards = await page.locator("main .fd-card-keep-meta .fd-card-sub").evaluateAll((subs) =>
      subs.map((sub) => {
        const tops = (el: Element) => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          const found = new Set<number>();
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(text);
            for (const r of range.getClientRects()) found.add(Math.round(r.top));
          }
          return found.size;
        };
        const status = sub.querySelector(".fd-status");
        const parts = [...sub.querySelectorAll(".fd-card-meta .fd-whole")];
        const style = getComputedStyle(sub);
        const room = sub.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const together = parts.reduce((sum, p) => sum + p.getBoundingClientRect().width, 0) + 8 * Math.max(0, parts.length - 1);
        return {
          status: status ? tops(status) : 1,
          meta: new Set(parts.map((p) => Math.round(p.getBoundingClientRect().top))).size,
          fits: together <= room,
          text: sub.textContent,
        };
      }),
    );
    expect(cards.length).toBeGreaterThan(1);
    for (const card of cards) {
      expect(card.status, `${card.text}: the status is one line`).toBe(1);
      if (card.fits) expect(card.meta, `${card.text}: the kind and the schedule share a line`).toBe(1);
    }
    await noSideScroll(page);
  });
}

// A stacked row (a phone) gives the run's first line a line of its own and shows it whole, as many lines as it takes.
test("Jobs at 390: a stacked row shows the run's first line whole", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await load(page, "#/jobs");
  const firsts = await page.locator("main tbody .fd-meta-clamp").evaluateAll((els) =>
    els.map((el) => ({ text: el.textContent, cut: el.scrollHeight > el.clientHeight + 1, clamp: getComputedStyle(el).getPropertyValue("-webkit-line-clamp") })),
  );
  expect(firsts.length).toBeGreaterThan(2);
  for (const f of firsts) {
    expect(f.cut, `${f.text}: whole`).toBe(false);
    expect(f.clamp, `${f.text}: not held to three lines`).toBe("none");
  }
  await noSideScroll(page);
});

// A stacked row of more than two tracks (a tablet): the name and the schedule take two tracks each, the cells beside them
// keep theirs, so the row is not a ladder of lines half empty.
test("Jobs at 800: a stacked row gives the name and the schedule two tracks, the cells beside them keep theirs", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await load(page, "#/jobs");
  const rows = page.locator("main table.fd-table-stack tbody tr:has(> td:nth-child(5))");
  expect(await rows.count()).toBeGreaterThan(2);
  const found = await rows.evaluateAll((all) =>
    all.map((tr) => {
      const tracks = getComputedStyle(tr).gridTemplateColumns.split(" ").map(parseFloat);
      const gap = parseFloat(getComputedStyle(tr).columnGap);
      const cells = [...tr.querySelectorAll(":scope > td")].map((td) => td.getBoundingClientRect());
      const besideName = cells.some((c, i) => i !== 1 && Math.abs(c.top - cells[1].top) < 1);
      const besideSchedule = cells.some((c, i) => i !== 2 && Math.abs(c.top - cells[2].top) < 1);
      return { tracks: tracks.length, two: tracks[0] * 2 + gap, name: cells[1].width, schedule: cells[2].width, besideName, besideSchedule };
    }),
  );
  for (const row of found) {
    expect(row.tracks, "the row has more than two tracks").toBeGreaterThan(2);
    expect(Math.abs(row.name - row.two), `the name ${Math.round(row.name)}px, two tracks ${Math.round(row.two)}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(row.schedule - row.two), `the schedule ${Math.round(row.schedule)}px`).toBeLessThanOrEqual(1);
    expect(row.besideName, "a cell stands beside the name").toBe(true);
    expect(row.besideSchedule, "a cell stands beside the schedule").toBe(true);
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
