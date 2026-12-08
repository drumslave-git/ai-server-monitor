// The Benchmarks pages follow the layout system (src/kit/README.md, "Layout system"): the head offers no button to the page
// it is on, a running run's row reads cleanly on a phone, the figures of a stacked level row stand in even rows, the pass
// score help stays whole, the comparison's panels are as wide as their tables, no dot-joined line is broken at a dot's
// edge, and the label "Attempts per scenario" stands on one line. A fixed-width spec: it sets its own window widths.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeComparison, makeLevelsDetail, makeLevelsRun, makeRun, makeRunningRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";
import { box, load, noSideScroll } from "./layout-support";

const WIDTHS = [390, 640, 800, 1280, 1440, 1920, 3440];

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeRunningRun(), makeLevelsRun(), makeRun({ id: 7 })] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
];

/** How many lines the text of `el` stands on. */
const lines = (el: Locator) =>
  el.evaluate((n) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });

const head = (page: Page) => page.locator("header.fd-head").first();

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(async ({ page, network }) => {
      network.use(...routes());
      await page.setViewportSize({ width, height: 900 });
    });

    test("the head has no button to the page it is on", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      await expect(head(page).getByRole("link", { name: "new run" })).toHaveCount(0);
      await expect(head(page).getByRole("link", { name: "compare runs" })).toBeVisible();
      await load(page, "#/benchmarks/compare/1,7");
      await expect(head(page).getByRole("link", { name: "compare runs" })).toHaveCount(0);
      await expect(head(page).getByRole("link", { name: "new run" })).toBeVisible();
    });

    test("new run: the pass score help is whole and the attempts label stands on one line", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      expect(await lines(page.getByText("(set in Settings → Benchmarks)")), "the help stays whole").toBe(1);
      const label = page.locator(".fd-field-label", { hasText: "Attempts per scenario" });
      expect(await lines(label), "the label stands on one line").toBe(1);
      await noSideScroll(page);
    });

    test("new run: a start held back for want of a model says so", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      await expect(page.getByRole("button", { name: "start run" })).toBeDisabled();
      await expect(page.getByText("pick a model first")).toBeVisible();
    });

    test("the runs table: a row is one line, or stacked its name and then its figures in even tracks; its age on one line", async ({ page }) => {
      await load(page, "#/benchmarks");
      const rows = await page.getByRole("region", { name: "Runs" }).locator("tbody tr").all();
      const starts = new Set<number>();
      let tracks = 0;
      for (const row of rows) {
        const shape = await row.evaluate((tr) => {
          const cells = [...tr.querySelectorAll("td")].filter((c) => c.getBoundingClientRect().width > 0);
          // a new line starts where a cell stands left of (or at) the one before it
          const lines = cells.reduce((n, c, i) => (i > 0 && c.getBoundingClientRect().left <= cells[i - 1].getBoundingClientRect().left ? n + 1 : n), 1);
          const style = getComputedStyle(tr);
          const tracks = style.display === "grid" ? style.gridTemplateColumns.split(" ").length : 0;
          return { cells: cells.length, lines, tracks, lefts: cells.slice(1).map((c) => Math.round(c.getBoundingClientRect().left)) };
        });
        if (!shape.tracks) {
          expect(shape.lines, "a row of the table is one line").toBe(1);
        } else {
          // stacked: the name on a line of its own, the figures after it fill the tracks of the row, line after line
          expect(shape.lines, "the name, then the figures in as few lines as the tracks allow").toBeLessThanOrEqual(1 + Math.ceil((shape.cells - 1) / shape.tracks));
          tracks = shape.tracks;
          shape.lefts.forEach((left) => starts.add(left));
        }
        expect(await lines(row.locator("td").last()), "the age is one piece").toBe(1);
      }
      // every figure starts at one of the tracks, in every row: a figure starts at the same place as the one above it
      if (tracks) expect(starts.size, "the figures start at the tracks of the rows").toBeLessThanOrEqual(tracks);
      await noSideScroll(page);
    });

    test("from 1440 the runs beside an open run are a table, one line a row, and the run beside them keeps its 24rem", async ({ page }) => {
      test.skip(width < 1440, "below 1440 the runs table may stack beside the run, or the run stands under it");
      await load(page, "#/benchmarks/7");
      const runs = page.getByRole("region", { name: "Runs" });
      await expect(runs.locator("thead")).toBeVisible();
      for (const row of await runs.locator("tbody tr").all()) {
        expect(await row.evaluate((tr) => getComputedStyle(tr).display), "a row is a table row, not a stacked block").toBe("table-row");
      }
      const table = await box(runs);
      const run = await box(page.getByRole("region", { name: "Run", exact: true }));
      expect(run.x, "the run stands beside the runs").toBeGreaterThan(table.x + table.width - 1);
      expect(run.width, "the run keeps its 24rem").toBeGreaterThanOrEqual(24 * 16 - 1);
      await noSideScroll(page);
    });

    test("a run: the figures of a stacked level row make even rows", async ({ page }) => {
      await load(page, "#/benchmarks/6");
      if (width >= 640) return;
      const table = page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Levels", exact: true }) }).locator("tbody tr");
      for (const row of await table.all()) {
        const cells = await row.locator("td").evaluateAll((tds) => tds.map((c) => ({ top: Math.round(c.getBoundingClientRect().top), left: Math.round(c.getBoundingClientRect().left) })));
        const figures = cells.slice(-8); // the level (and the model) head the row, the eight figures follow
        const perRow = new Map<number, number>();
        for (const f of figures) perRow.set(f.top, (perRow.get(f.top) ?? 0) + 1);
        const counts = [...perRow.values()];
        // every row of figures is full but the last, which is never one figure alone
        expect(counts[counts.length - 1], "no figure stands alone").toBeGreaterThan(1);
        for (const c of counts.slice(0, -1)) expect(c).toBe(counts[0]);
      }
      await noSideScroll(page);
    });

    test("the comparison: its panels are as wide as the widest table, and a time keeps together", async ({ page }) => {
      await load(page, "#/benchmarks/compare/1,7");
      await expect(page.getByRole("heading", { name: "Runs side by side" })).toBeVisible();
      const pane = page.getByRole("region", { name: "Comparison" });
      const place = await box(page.locator(".fd-cols").first());
      const titles = ["Runs side by side", "Verdicts", "Scores", "Speed", "Levels", "Scenarios"];
      const panels = titles.map((title) => page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: title, exact: true }) }));
      const widest = Math.max(...(await Promise.all(panels.map(async (p) => (await box(p.locator("table").first())).width))));
      for (const [i, p] of panels.entries()) {
        const frame = await box(p);
        expect(frame.width, `${titles[i]}: no empty part right of the widest table`).toBeLessThanOrEqual(widest + 2);
        expect(frame.width, `${titles[i]}: the panel stays in its place`).toBeLessThanOrEqual(place.width + 1);
        // where the place has room for the widest table, the pane takes that width and no table scrolls inside its panel
        if (widest <= place.width) {
          const over = await p.locator(".fd-table-wrap").first().evaluate((el) => el.scrollWidth - el.clientWidth);
          expect(over, `${titles[i]}: the table is whole in its panel`).toBeLessThanOrEqual(1);
        }
      }
      // every table of the comparison has the same columns at the same places, so a run's values stand under each other
      // (a verdict breaks between its role and its verdict rather than widen its run's column); where the tables scroll
      // sideways each in its panel (a phone) they are read one at a time
      const columns = await page.locator("main table.fd-table-fit").evaluateAll((tables) =>
        tables.map((t) => [...t.querySelectorAll("thead th")].map((th) => { const r = th.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })),
      );
      expect(columns).toHaveLength(titles.length);
      // where the place holds every column at its least (11rem), every table fits it: a row's name wraps like the values
      // beside it rather than widen its column (the 800 window, beside the rail, is such a place)
      if (place.width >= columns[0].length * 11 * 16) expect(widest, "every table fits its place").toBeLessThanOrEqual(place.width + 1);
      // where the place holds every column at its width (19rem), a verdict stands on one line, the longest too ("change
      // filing does not fit"): the boxes of its words, those whose tops lie within half a line of each other on one line
      if (place.width >= columns[0].length * 19 * 16) {
        const verdicts = await panels[1].locator("tbody .fd-status").evaluateAll((els) =>
          els.map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b);
            return [el.textContent, tops.filter((t, i) => i === 0 || t - tops[i - 1] > 10).length] as const;
          }),
        );
        expect(verdicts.some(([text]) => text === "change filing does not fit")).toBe(true);
        for (const [text, n] of verdicts) expect(n, `"${text}" on one line`).toBe(1);
      }
      for (const [i, table] of columns.entries())
        if (widest <= place.width) table.forEach(([left, w], j) => {
          expect(Math.abs(left - columns[0][j][0]), `${titles[i]}: column ${j + 1} starts under the first table's`).toBeLessThanOrEqual(1);
          expect(Math.abs(w - columns[0][j][1]), `${titles[i]}: column ${j + 1} as wide as the first table's`).toBeLessThanOrEqual(1);
        });
      const started = page.getByRole("row", { name: /^started/ }).locator("td").nth(1);
      expect(await lines(started), "the age of a run is one piece").toBe(1);
      const frame = await box(pane);
      expect(frame.width).toBeLessThanOrEqual(place.width + 1);
      // the page is as wide as the comparison: the head's button stands over the tables, not out at the page's edge
      const button = await box(head(page).getByRole("link", { name: "new run" }));
      expect(button.x + button.width, "the head's button ends where the comparison ends, or before").toBeLessThanOrEqual(frame.x + frame.width + 1);
      await noSideScroll(page);
    });

    test("the comparison picker is as tall as its content", async ({ page }) => {
      await load(page, "#/benchmarks/compare");
      const pane = await box(page.getByRole("region", { name: "Compare runs" }));
      // the picker is a padded block of run checkboxes and its button, no longer a form of groups
      const form = await box(page.getByRole("region", { name: "Compare runs" }).locator(".fd-panel-pad").first());
      expect(pane.height, "no tall empty frame").toBeLessThan(form.height + 200);
    });
  });
}
