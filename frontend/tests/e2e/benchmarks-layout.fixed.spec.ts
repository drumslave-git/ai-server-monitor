// The Benchmarks pages follow the layout system (src/kit/README.md, "Layout system"): the head has the same two buttons and
// the same way back on every page, a running run's row reads cleanly on a phone, the figures of a stacked level row stand in even rows, the pass
// score help stays whole, the comparison's panels are as wide as their tables, no dot-joined line is broken at a dot's
// edge, and the label "Attempts per scenario" stands on one line. A fixed-width spec: it sets its own window widths.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeAttemptsRunWithSpread, makeBackends, makeComparison, makeLevelsDetail, makeLevelsRun, makeRun, makeRunningRun, makeScenariosComparison, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, headAction, test } from "./fixtures";
import { box, load, mainWidth, noSideScroll, panelLanes, twoLineRows } from "./layout-support";

const WIDTHS = [390, 640, 800, 1280, 1440, 1920, 3440];

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeRunningRun(), makeLevelsRun(), makeRun({ id: 7 })] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
];

/** How many lines the text of `el` stands on: only its words count (an icon or a lamp beside them is not a line), and
 *  pieces of text that overlap in height stand on one line. */
const lines = (el: Locator) =>
  el.evaluate((n) => {
    const rects: DOMRect[] = [];
    const walker = document.createTreeWalker(n, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      rects.push(...[...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0));
    }
    rects.sort((a, b) => a.top - b.top);
    let count = 0;
    let bottom = -Infinity;
    for (const r of rects) {
      if (r.top >= bottom - 1) count += 1;
      bottom = Math.max(r.top >= bottom - 1 ? r.bottom : bottom, r.bottom);
    }
    return count;
  });

const head = (page: Page) => page.locator("header.fd-head").first();

/** A table's rows are rows, not stacked blocks: one line a row, or (where its facts do not keep their line beside the text,
 *  `data-crowded="line"`) two lines a row, the facts under their names and the text across the row under them. */
async function rowsNotBlocks(table: Locator) {
  const wrap = table.locator("xpath=.."); // Table: the wrap holds the table
  if ((await wrap.getAttribute("data-crowded")) === "line") return twoLineRows(wrap);
  for (const row of await wrap.locator("tbody tr").all()) expect(await row.evaluate((tr) => getComputedStyle(tr).display), "a row is a table row, not a stacked block").toBe("table-row");
}

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.beforeEach(async ({ page, network }) => {
      network.use(...routes());
      await page.setViewportSize({ width, height: 900 });
    });

    // (one button besides the main action is no menu, at any width)
    test("the head has the same two buttons on every page, and the way back to the runs on every page but the list", async ({ page }) => {
      for (const [hash, back] of [["#/benchmarks", false], ["#/benchmarks/new", true], ["#/benchmarks/compare", true], ["#/benchmarks/compare/11,71", true], ["#/benchmarks/7", true], ["#/benchmarks/6/61", true]] as const) {
        await load(page, hash);
        if (back) await expect(head(page).getByRole("link", { name: /all runs/ }), hash).toBeVisible();
        else await expect(head(page).getByRole("link", { name: /all runs/ }), hash).toHaveCount(0);
        await headAction(head(page).getByRole("link", { name: "new run" }));
        await expect(head(page).getByRole("link", { name: "compare results" }), hash).toBeVisible();
      }
    });

    // a result's cell breaks its text anywhere where a piece is wider than the cell: a line breaks before a number or after
    // it (between the word and the number is fine), never inside it
    test("no number breaks inside itself, on a run, a run of levels, a model's page and a comparison", async ({ page }) => {
      for (const hash of ["#/benchmarks/7", "#/benchmarks/6", "#/benchmarks/6/61", "#/benchmarks/compare/11,71"]) {
        await load(page, hash);
        const broken = await page.locator("main").evaluate((main) => {
          const found: string[] = [];
          const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
          for (let t = walker.nextNode(); t; t = walker.nextNode()) {
            for (const m of (t.textContent ?? "").matchAll(/\d+(?:[.,]\d+)*/g)) {
              const range = document.createRange();
              range.setStart(t, m.index);
              range.setEnd(t, m.index + m[0].length);
              const tops = new Set([...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0).map((r) => Math.round(r.top)));
              if (tops.size > 1) found.push(`${m[0]} in "${t.textContent}"`);
            }
          }
          return found;
        });
        expect(broken, `${hash}: numbers broken inside themselves`).toEqual([]);
      }
    });

    test("new run: the pass score (a link to where it is set) and the attempts label each stand on one line", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      expect(await lines(page.getByRole("link", { name: "80 of 100" })), "the pass score stays whole").toBe(1);
      const label = page.locator(".fd-field-label", { hasText: "Attempts per scenario" });
      expect(await lines(label), "the label stands on one line").toBe(1);
      // the attempts are a row of their own, as the levels over them: the field and its help as wide as the group
      const across = await label.evaluate((el) => {
        const field = el.closest(".fd-field")!;
        const wide = field.closest(".fd-form-wide");
        const group = wide?.parentElement;
        return wide && group ? Math.abs(field.getBoundingClientRect().width - group.getBoundingClientRect().width) : null;
      });
      expect(across, "the attempts and their help as wide as their group").not.toBeNull();
      expect(across!, "the attempts and their help as wide as their group").toBeLessThanOrEqual(1);
      await noSideScroll(page);
    });

    test("new run: a start held back for want of a model says so", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      await expect(page.getByRole("button", { name: "start run" })).toBeDisabled();
      await expect(page.getByText("pick a model first")).toBeVisible();
    });

    test("the runs table: a row is one line, or stacked a record: the run heads it, its facts after their names under it, side by side; its age on one line", async ({ page }) => {
      await load(page, "#/benchmarks");
      const rows = await page.getByRole("region", { name: "Runs" }).locator("tbody tr").all();
      let shared = false;
      let stacked = false;
      for (const row of rows) {
        const shape = await row.evaluate((tr) => {
          const cells = [...tr.querySelectorAll("td")].filter((c) => c.getBoundingClientRect().width > 0);
          // a new line starts where a cell stands left of (or at) the one before it
          const lines = cells.reduce((n, c, i) => (i > 0 && c.getBoundingClientRect().left <= cells[i - 1].getBoundingClientRect().left ? n + 1 : n), 1);
          const first = cells[0].getBoundingClientRect();
          const facts = cells.slice(1).map((c) => c.getBoundingClientRect());
          return {
            lines,
            stacked: getComputedStyle(tr).display === "flex",
            runLabel: getComputedStyle(cells[0], "::before").content,
            under: facts.every((f) => f.top >= first.bottom - 1),
            // a fact's name stands before its value; the text of the run (its models, a fill column) takes a line of its own,
            // its name over it
            labels: cells.slice(1).map((c) => [c.classList.contains("fd-fill"), getComputedStyle(c, "::before").display]),
            shared: facts.some((f, i) => facts.some((g, j) => j !== i && Math.abs(f.top - g.top) < 1)),
          };
        });
        if (!shape.stacked) {
          expect(shape.lines, "a row of the table is one line").toBe(1);
        } else {
          stacked = true;
          expect(shape.runLabel, "the run heads its record, with no column name").toBe("none");
          expect(shape.under, "the facts under the run").toBe(true);
          expect(shape.labels, "each fact's name before its value, the text's over it").toEqual(shape.labels.map(([fill]) => [fill, fill ? "block" : "inline"]));
          shared ||= shape.shared;
        }
        expect(await lines(row.locator("td").nth(2)), "the age is one piece").toBe(1);
      }
      // short facts share a line: a record is a few lines, not a line a fact
      if (stacked) expect(shared, "two facts of a run share a line").toBe(true);
      await noSideScroll(page);
    });

    test("a run: one table to each kind of result, every model a column of it, the columns the same in every table", async ({ page }) => {
      await load(page, "#/benchmarks/6");
      const run = page.getByRole("region", { name: "Run", exact: true });
      const titles = ["Models", "Verdict", "Scores", "Levels", "Speed"];
      const tables = titles.map((t) => run.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: t, exact: true }) }).locator("table"));
      // no panel of a model: a model is a column
      await expect(run.getByRole("heading", { name: /^test-(large|small)/ })).toHaveCount(0);
      const columns = await Promise.all(tables.map((t) => t.locator("thead th").evaluateAll((ths) => ths.map((th) => { const r = th.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; }))));
      // at every width the columns of all the tables stand under each other, and the models' columns are as wide as each other
      // (equal shares of what the name leaves of the row), so a row's values read across at one spacing, and the table spans
      // its place
      // (a table whose values stand under each other, data-crowded="values", has no columns: its head is a list)
      const under = await Promise.all(tables.map((t) => t.locator("xpath=..").evaluate((w) => w.getAttribute("data-crowded") === "values")));
      const first = under.indexOf(false);
      for (const [i, cols] of columns.entries()) {
        if (under[i]) continue;
        expect(cols, `${titles[i]}: the name and a column to test-large at three levels and test-small`).toHaveLength(5);
        for (const [j, [left, w]] of cols.entries()) {
          // (from each table's own start: the tables stand in lanes side by side)
          expect(Math.abs(left - cols[0][0] - (columns[first][j][0] - columns[first][0][0])), `${titles[i]}: column ${j + 1} starts where the first table's does`).toBeLessThanOrEqual(1);
          expect(Math.abs(w - columns[first][j][1]), `${titles[i]}: column ${j + 1} as wide as the first table's`).toBeLessThanOrEqual(1);
        }
        for (const [j, [, w]] of cols.entries())
          if (j > 1) expect(Math.abs(w - cols[1][1]), `${titles[i]}: model column ${j} as wide as the first model's`).toBeLessThanOrEqual(1);
        const phone = (await tables[i].locator("xpath=..").evaluate((w) => w.clientWidth)) < 640;
        if (!phone) for (const [, w] of cols.slice(1)) expect(w, `${titles[i]}: a model column has its least width (8rem) at least`).toBeGreaterThanOrEqual(8 * 16 - 1);
      }
      for (const [i, t] of tables.entries()) {
        const wrap = t.locator("xpath=..");
        const place = await wrap.evaluate((w) => w.clientWidth);
        // a table at every width, never stacked into blocks: a row is a table row; under 640px (a phone) a row is the fact's
        // name on a line over the models' values, which share the whole width under the models' names, so the page and the
        // panel never scroll sideways and the models are read side by side
        const rows = await t.locator("tbody tr").evaluateAll((trs) =>
          trs.map((tr) => {
            const [name, ...values] = [...tr.children].map((td) => td.getBoundingClientRect());
            // (the row's width inside its inset: in a panel a phone's row keeps the panel's inset, kit.css)
            const style = getComputedStyle(tr);
            const width = tr.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            return { display: style.display, name, tops: values.map((v) => v.top), width };
          }),
        );
        for (const r of rows) {
          if (place < 640) {
            expect(r.display, `${titles[i]}: the name over the values`).toBe("grid");
            expect(r.name.width, `${titles[i]}: the name has the row's first line`).toBeGreaterThanOrEqual(r.width - 1);
            for (const top of r.tops) expect(top, `${titles[i]}: the values under the name`).toBeGreaterThanOrEqual(r.name.bottom - 1);
          } else expect(r.display, `${titles[i]}: a row is a table row`).toBe("table-row");
        }
        if (place < 640 || place >= 5 * 8 * 16) expect(await wrap.evaluate((w) => w.scrollWidth - w.clientWidth), `${titles[i]}: whole in its panel`).toBeLessThanOrEqual(1);
      }
      // the panels stand in the panel lanes, as wide as the widest table needs on one line
      await panelLanes(run, "the run");
      // the figures are readable: no smaller than the page's body text
      const size = await tables[1].locator("tbody td").nth(1).evaluate((td) => parseFloat(getComputedStyle(td).fontSize));
      expect(size).toBeGreaterThanOrEqual(13);
      await noSideScroll(page);
    });

    test("a run's verdicts: where the row holds the models' columns at what they hold, each reason reads on one line, not a word or two a line beside an empty row", async ({ page }) => {
      await load(page, "#/benchmarks/7");
      const verdict = page.getByRole("region", { name: "Run", exact: true }).locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Verdict", exact: true }) });
      const wrap = verdict.locator(".fd-table-wrap");
      const place = await wrap.evaluate((w) => w.clientWidth);
      const reasons = verdict.locator("tbody td p");
      expect(await reasons.count(), "a reason under each verdict").toBeGreaterThan(0);
      if ((await wrap.getAttribute("data-tight")) !== null || place < 640) return; // the columns share the row and wrap
      const measure = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 26);
      for (const p of await reasons.all()) {
        const width = await p.evaluate((n) => n.getBoundingClientRect().width);
        // on one line, or as wide as the control measure lets a paragraph of a cell be (a reason longer than that)
        if (width < measure - 1) expect(await lines(p), `"${await p.textContent()}" on one line`).toBe(1);
      }
      // the row's room beyond the columns is left empty only once every reason has its line
      const row = await verdict.locator("tbody tr").first().evaluate((tr) => [...tr.children].reduce((sum, td) => sum + td.getBoundingClientRect().width, 0));
      expect(row, "the columns stand in the row").toBeLessThanOrEqual(place + 1);
    });

    test("a run: its results are in view without scrolling past the list of runs", async ({ page }) => {
      await load(page, "#/benchmarks/7");
      if (width <= 760) return; // a phone shows the run alone
      const heading = page.getByRole("region", { name: "Run", exact: true }).getByRole("heading", { name: "Models", exact: true });
      const frame = await box(heading);
      expect(frame.y + frame.height, "the results start in the first screen").toBeLessThan(900);
    });

    test("beside an open run the runs are the same table as in the list (rows, not blocks, from 640px), and the run is the wider column", async ({ page }) => {
      await load(page, "#/benchmarks/7");
      const runs = page.getByRole("region", { name: "Runs", exact: true });
      if (width <= 760) {
        // a phone shows the run alone, with the way back to the runs at the head
        await expect(page.getByRole("region", { name: "Run", exact: true })).toBeVisible();
        await expect(runs).toHaveCount(0);
        await expect(page.getByRole("link", { name: /all runs/ })).toBeVisible();
        return;
      }
      await expect(runs.locator("thead th")).toHaveText(["run", "status", "started", "models"]);
      // rows, never blocks: one line a row where the column holds it, else two lines a row (the models under the rest)
      await rowsNotBlocks(runs.locator("table"));
      for (const row of await runs.locator("tbody tr").all()) {
        // the run, its status and its start hold what they say on one line, side by side
        const cells = (await row.locator("td").all()).slice(0, 3);
        for (const cell of cells) expect(await lines(cell), "a cell is one line").toBe(1);
        const tops = await Promise.all(cells.map(async (c) => (await box(c)).y));
        expect(Math.max(...tops) - Math.min(...tops), "the run, its status and its start on one line of the row").toBeLessThan(2);
      }
      const table = await box(runs);
      const run = await box(page.getByRole("region", { name: "Run", exact: true }));
      const stacked = await page.getByRole("region", { name: "Run", exact: true }).locator("xpath=..").getAttribute("data-stacked");
      if (mainWidth(width) >= 1024 && stacked === null) {
        // the columns stand side by side from a main of L, unless the run's comparisons would not stand on one line beside
        // the runs (data-stacked: at 1920, see "a run at <width>: the runs beside it where …" below)
        expect(Math.abs(run.y - table.y), "side by side").toBeLessThan(40);
        expect(run.width, "the run is the wider column").toBeGreaterThan(table.width);
      } else {
        // one column: the results first, the runs under them
        expect(table.y, "the runs stand under the run").toBeGreaterThanOrEqual(run.y + run.height - 1);
      }
      await noSideScroll(page);
    });

    test("the runs table alone: the model names are the widest column", async ({ page }) => {
      await load(page, "#/benchmarks");
      if (mainWidth(width) < 1024) return;
      const runs = page.getByRole("region", { name: "Runs", exact: true });
      const table = await box(runs.locator("table"));
      for (const row of await runs.locator("tbody tr").all()) {
        const cells = await Promise.all((await row.locator("td").all()).map((c) => box(c)));
        const names = cells[3];
        expect(names.x + names.width, "the names are in the table").toBeLessThanOrEqual(table.x + table.width + 2);
        for (const c of cells.slice(0, 3)) expect(names.width, "the names take more than any other column").toBeGreaterThan(c.width);
      }
      await noSideScroll(page);
    });

    test("new run: the models are a table with a checkbox column, one row per model, and it reaches the edge of the form", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      const form = page.getByRole("form", { name: "New run" });
      const table = form.locator("table", { has: page.getByRole("checkbox", { name: "test-small" }) });
      await expect(table.locator("thead th")).toHaveText(["model", "server", "during a run", "used by"]);
      await expect(table.locator("tbody tr")).toHaveCount(3);
      await expect(table.getByRole("checkbox", { name: "test-small" })).toBeVisible();
      if (mainWidth(width) >= 1024) {
        const frame = await box(table);
        const last = await box(table.locator("tbody tr").first().locator("td").last());
        expect(last.x + last.width, "the last column is in the table").toBeLessThanOrEqual(frame.x + frame.width + 2);
        for (const cell of (await table.locator("tbody tr").first().locator("td").all()).slice(0, 2)) expect(await lines(cell), "the model and its server hold one line").toBe(1);
      }
      await noSideScroll(page);
    });

    test("new run: the tables that say how a model is rated are tables, not blocks, wherever the main holds a table", async ({ page }) => {
      await load(page, "#/benchmarks/new");
      const rating = page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "How a model is rated", exact: true }) });
      await expect(rating).toBeVisible();
      const form = await box(page.getByRole("form", { name: "New run" }));
      const beside = mainWidth(width) >= 1440;
      const place = await box(rating);
      if (beside) {
        // from XL the rating is the assist column beside the form, its top level with the form's, wide enough for its tables
        expect(place.x, "the rating stands beside the form").toBeGreaterThanOrEqual(form.x + form.width);
        expect(Math.abs(place.y - form.y), "its top level with the form's").toBeLessThanOrEqual(1);
      } else {
        // narrower it stands under the form, as wide (not in a narrow column beside it)
        expect(place.y, "the rating stands under the form").toBeGreaterThanOrEqual(form.y + form.height - 1);
        expect(Math.abs(place.width - form.width), "as wide as the form").toBeLessThanOrEqual(2);
      }
      for (const table of await rating.locator("table").all()) {
        const frame = await box(table);
        if (beside) expect(frame.width, "beside the form the table has the 640px of a table").toBeGreaterThanOrEqual(640);
        // a table stacks where its own place is under 640px (README.md, "Records"): the main's padding and the panel's take
        // their share of the window
        if (frame.width >= 640) await rowsNotBlocks(table);
      }
      // beside the form the roles stay one line a row: what a role needs breaks between its categories (TableColumn breaks),
      // what it does keeps its place beside them, never under them
      if (beside) await expect(rating.locator(".fd-table-wrap").first(), "the roles one line a row").not.toHaveAttribute("data-crowded");
      // the roles and the categories are two lists: the second stands apart by the panel gap under a rule across the panel, so
      // its column names (or, stacked, its first row) never read as one more row of the first
      const wraps = rating.locator(":scope > .fd-table-wrap");
      await expect(wraps).toHaveCount(2);
      const [first, second] = [await box(wraps.nth(0)), await box(wraps.nth(1))];
      expect(second.y - (first.y + first.height), "the panel gap between the two tables").toBeGreaterThanOrEqual(20 - 0.5);
      const rule = await wraps.nth(1).evaluate((w) => ({ width: getComputedStyle(w).borderTopWidth, style: getComputedStyle(w).borderTopStyle }));
      expect(rule, "a rule over the second table").toEqual({ width: "1px", style: "solid" });
      expect(Math.abs(second.width - (await box(rating)).width), "the rule runs across the panel").toBeLessThanOrEqual(2);
      await noSideScroll(page);
    });

    test("a model's page: one panel of scenarios, each naming its level, not a panel per level", async ({ page }) => {
      await load(page, "#/benchmarks/6/61");
      await expect(page.getByRole("heading", { name: "test-large" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Scenarios", exact: true })).toHaveCount(1);
      await expect(page.getByRole("heading", { name: /^Played at/ })).toHaveCount(0);
      const scenarios = page.getByRole("region", { name: "scenarios" });
      for (const level of ["none", "medium", "high"]) await expect(scenarios.getByText(level, { exact: true })).toBeVisible();
      // each scenario's level stands right after its name, the gap of a fold's head, however wide the panel (at 3440 it stood
      // 1500px away at the panel's far edge)
      const apart = await scenarios.locator(":scope > .fd-fold > summary").evaluateAll((heads) =>
        heads.map((h) => {
          const title = h.querySelector(".fd-fold-title")!.getBoundingClientRect();
          const meta = h.querySelector(".fd-meta")!.getBoundingClientRect();
          return Math.abs(meta.top - title.top) < 2 ? meta.left - title.right : 0;
        }),
      );
      expect(apart.length, "the scenarios have heads").toBeGreaterThan(0);
      for (const gap of apart) expect(gap, "a level right after its scenario's name").toBeLessThanOrEqual(13);
      await noSideScroll(page);
    });

    // a model's server is a link to it in Settings; one played at an address no server has now shows that address, which
    // breaks only after a separator (Address): on a phone it stood "http://llm.test:11" over "434/v1"
    test("a model's page: the server links to its settings, and an address no server has breaks only after one of its separators", async ({ page, network }) => {
      await load(page, "#/benchmarks/6/61");
      const fact = page.locator(".fd-kv-pair").filter({ has: page.locator("dt", { hasText: /^server$/ }) }).locator("dd");
      await expect(fact.getByRole("link", { name: "gpu" })).toHaveAttribute("href", "#/settings/servers/gpu");
      network.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ ...makeLevelsDetail(), server: null })));
      await page.reload();
      const value = page.locator(".fd-kv-pair").filter({ has: page.locator("dt", { hasText: /^server$/ }) }).locator("dd");
      await expect(value).toHaveText("http://llm.test:11434/v1");
      // the address's lines as the browser laid them out: the characters grouped by the line they stand on
      const rows = await value.evaluate((dd) => {
        const out: { top: number; text: string }[] = [];
        const walker = document.createTreeWalker(dd, NodeFilter.SHOW_TEXT);
        for (let t = walker.nextNode(); t; t = walker.nextNode()) {
          for (let i = 0; i < t.textContent!.length; i++) {
            const range = document.createRange();
            range.setStart(t, i);
            range.setEnd(t, i + 1);
            const top = Math.round(range.getBoundingClientRect().top);
            const last = out[out.length - 1];
            if (last && Math.abs(last.top - top) <= 2) last.text += t.textContent![i];
            else out.push({ top, text: t.textContent![i] });
          }
        }
        return out.map((r) => r.text);
      });
      expect(rows.join("")).toBe("http://llm.test:11434/v1");
      for (const row of rows.slice(0, -1)) expect(row, `a line of the address ends at a separator (lines: ${JSON.stringify(rows)})`).toMatch(/[.:/?&=]$/);
      for (const row of rows.slice(1)) expect(row, `"://" is never split (lines: ${JSON.stringify(rows)})`).not.toMatch(/^\//);
      await noSideScroll(page);
    });

    // the facts of the model over the pane, then two lanes the page sets (PanelLane): the comparisons (Levels, Hardware) and
    // the lists of folds (Scenarios). Under lanes the browser filled, the scenarios stood under them across the pane and left a
    // hole the height of the levels beside the facts at 3440
    test("a model's page: the facts across the pane, the comparisons beside the scenarios where two lanes fit", async ({ page }) => {
      await load(page, "#/benchmarks/6/61");
      const panel = (name: string | RegExp) => page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name, exact: true }) }).first();
      const lanes = page.locator(".fd-lanes");
      await expect(lanes.locator(":scope > .fd-lanes-lane")).toHaveCount(2);
      const [place, facts] = [await box(lanes), await box(panel("test-large"))];
      expect(Math.abs(facts.width - place.width), "the facts as wide as the lanes").toBeLessThanOrEqual(2);
      expect(place.y, "the lanes under the facts").toBeGreaterThanOrEqual(facts.y + facts.height);
      const [one, two] = [await box(lanes.locator(":scope > .fd-lanes-lane").nth(0)), await box(lanes.locator(":scope > .fd-lanes-lane").nth(1))];
      await expect(lanes.locator(":scope > .fd-lanes-lane").nth(0).getByRole("heading", { name: "Levels", exact: true })).toBeVisible();
      await expect(lanes.locator(":scope > .fd-lanes-lane").nth(1).getByRole("heading", { name: "Scenarios", exact: true })).toBeVisible();
      if (place.width >= 2 * 640 + 16) {
        expect(Math.abs(two.y - one.y), "the lanes start level").toBeLessThanOrEqual(1);
        expect(Math.abs(two.width - one.width), "the lanes as wide as each other").toBeLessThanOrEqual(2);
        expect(two.x, "side by side").toBeGreaterThanOrEqual(one.x + one.width);
      } else {
        expect(two.y, "under each other below two lanes of 40rem").toBeGreaterThanOrEqual(one.y + one.height);
        expect(Math.abs(two.width - place.width), "each across the pane").toBeLessThanOrEqual(2);
      }
      // a fold opened lengthens its own lane: the levels stay where they are in the lanes (the pane may scroll as it opens)
      const fold = page.getByRole("region", { name: "scenarios" }).locator(":scope > .fd-fold > summary").first();
      await fold.scrollIntoViewIfNeeded();
      // (both boxes read at one moment: the pane may still be scrolling between two reads)
      const inLanes = () =>
        panel("Levels").evaluate((el) => {
          const [at, of] = [el.closest(".fd-lanes")!.getBoundingClientRect(), el.getBoundingClientRect()];
          return [of.x - at.x, of.y - at.y, of.width, of.height].map((n) => Math.round(n) + 0);
        });
      const levels = await inLanes();
      const was = await fold.locator("xpath=..").getAttribute("open");
      await fold.click();
      await expect.poll(() => fold.locator("xpath=..").getAttribute("open"), "the fold opened or closed").not.toBe(was);
      expect(await inLanes(), "the levels where they were").toEqual(levels);
      await noSideScroll(page);
    });

    test("a run on a phone: every model's column is in view under its name in the head, nothing scrolls sideways", async ({ page }) => {
      await load(page, "#/benchmarks/6");
      if (width >= 640) return;
      const wrap = page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Levels", exact: true }) }).locator(".fd-table-wrap");
      // (it scrolled sideways there: one model and a sliver of the next in view, the comparison out of sight)
      expect(await wrap.evaluate((w) => w.scrollWidth - w.clientWidth), "every model in view in its panel").toBeLessThanOrEqual(1);
      const got = await wrap.evaluate((w) => {
        const place = w.getBoundingClientRect();
        const heads = [...w.querySelectorAll("thead th")].slice(1).map((th) => th.getBoundingClientRect());
        const cells = [...w.querySelectorAll("tbody tr:first-child > td")].slice(1).map((td) => td.getBoundingClientRect());
        return { place: [place.left, place.right], heads: heads.map((h) => [h.left, h.right]), cells: cells.map((c) => [c.left, c.right]) };
      });
      expect(got.heads.length).toBe(got.cells.length);
      for (const [i, [left, right]] of got.cells.entries()) {
        expect(left, "a value inside the panel").toBeGreaterThanOrEqual(got.place[0] - 1);
        expect(right, "a value inside the panel").toBeLessThanOrEqual(got.place[1] + 1);
        expect(Math.abs(left - got.heads[i][0]), `value ${i} under its model's name`).toBeLessThanOrEqual(1);
      }
      await noSideScroll(page);
    });

    test("the comparison: its panels are as wide as the widest table, and a time keeps together", async ({ page }) => {
      await load(page, "#/benchmarks/compare/11,71");
      await expect(page.getByRole("heading", { name: "Results side by side" })).toBeVisible();
      const pane = page.getByRole("region", { name: "Comparison" });
      const place = await box(page.locator(".fd-cols").first());
      const titles = ["Results side by side", "Verdicts", "Scores", "Speed", "Levels", "Scenarios", "Not in all results"];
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
      // a comparison is a table at every width: a row is a table row, and it scrolls in its panel where it is wider than its
      // place; where it does not fit as a table (a phone) a row is its name over its values (a grid), never a stacked block
      const narrow = (await page.locator("main table.fd-table-fit").first().locator("xpath=..").evaluate((w) => w.getAttribute("data-crowded"))) === "names";
      for (const row of await page.locator("main table tbody tr").all()) expect(await row.evaluate((tr) => getComputedStyle(tr).display)).toBe(narrow ? "grid" : "table-row");
      // every table of the comparison has the same columns at the same places, so a result's values stand under each other
      // (a verdict is one string, with no boxes
      // side by side to leave a gap in its underline); where the tables scroll
      // sideways each in its panel (a phone) they are read one at a time
      expect(await panels[1].locator("tbody .fd-status .fd-whole").count(), "a verdict is one string, no box per word").toBe(0);
      const columns = await page.locator("main table.fd-table-fit").evaluateAll((tables) =>
        tables.map((t) => [...t.querySelectorAll("thead th")].map((th) => { const r = th.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)]; })),
      );
      expect(columns).toHaveLength(titles.length);
      // where the place holds every column at its least (8rem), every table fits it: a row's name wraps like the values
      // beside it rather than widen its column (the 800 window, beside the rail, is such a place)
      if (place.width >= columns[0].length * 8 * 16) expect(widest, "every table fits its place").toBeLessThanOrEqual(place.width + 1);
      // the columns share their panel's width: where that gives each 19rem, a verdict (its role is the row's name) stands on
      // one line, the longest too ("does not fit"): the boxes
      // of its words, those whose tops lie within half a line of each other on one line
      if ((await box(panels[1])).width >= columns[0].length * 19 * 16) {
        const verdicts = await panels[1].locator("tbody .fd-status").evaluateAll((els) =>
          els.map((el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top).sort((a, b) => a - b);
            return [el.textContent, tops.filter((t, i) => i === 0 || t - tops[i - 1] > 10).length] as const;
          }),
        );
        for (const [text, n] of verdicts) expect(n, `"${text}" on one line`).toBe(1);
      }
      // (a table wider than its panel scrolls, and then the kit keeps no alignment: it would only make it wider)
      const whole = (await Promise.all(panels.map((p) => p.locator(".fd-table-wrap").first().evaluate((el) => el.scrollWidth - el.clientWidth)))).every((o) => o <= 1);
      for (const [i, table] of columns.entries())
        if (whole && place.width >= columns[0].length * 19 * 16) table.forEach(([left, w], j) => {
          // (from each table's own start: the tables stand in lanes side by side)
          expect(Math.abs(left - table[0][0] - (columns[0][j][0] - columns[0][0][0])), `${titles[i]}: column ${j + 1} starts where the first table's does`).toBeLessThanOrEqual(1);
          expect(Math.abs(w - columns[0][j][1]), `${titles[i]}: column ${j + 1} as wide as the first table's`).toBeLessThanOrEqual(1);
        });
      // the panels, the scenarios too, stand in the panel lanes: as many as each still hold what the comparisons need
      // (panelLanes, from the measured need); at 1920 two lanes of 818px stood a run's levels three lines a cell where one
      // of 1652px held them on one line. Where a panel's lane holds what its comparisons need, measured, none wraps
      const lanes = await panelLanes(pane, "the comparison");
      for (const p of lanes.flat()) {
        const need = Math.max(...p.needs);
        if (need > 0 && need <= p.width + 1) expect(p.tight, `${p.name}: its comparisons need ${Math.round(need)}px of its ${Math.round(p.width)}px and stand on one line`).toBe(0);
      }
      const started = page.getByRole("row", { name: /^started/ }).locator("td").nth(1);
      expect(await lines(started), "the age of a run is one piece").toBe(1);
      const frame = await box(pane);
      expect(frame.width).toBeLessThanOrEqual(place.width + 1);
      // the page is as wide as the comparison: the head's button (on a phone its buttons: new run's icon and compare results
      // beside it, one other button standing as it is) stands over the tables, not out at the page's edge
      const button = await box(width <= 760 ? head(page).locator(".fd-head-actions") : head(page).getByRole("link", { name: "new run" }));
      expect(button.x + button.width, "the head's button ends where the comparison ends, or before").toBeLessThanOrEqual(frame.x + frame.width + 1);
      await noSideScroll(page);
    });

    test("the comparison picker is as tall as its content", async ({ page }) => {
      await load(page, "#/benchmarks/compare");
      const pane = await box(page.getByRole("region", { name: "Compare results" }));
      // the picker is a padded block of result checkboxes and its button, no longer a form of groups
      const form = await box(page.getByRole("region", { name: "Compare results" }).locator(".fd-panel-pad").first());
      expect(pane.height, "no tall empty frame").toBeLessThan(form.height + 200);
      // the results are a table, a model a row with its checkbox, its server and the result's facts in a column each (the
      // older results folded under it, out of reach)
      const table = page.getByRole("region", { name: "Compare results" }).locator("table");
      await expect(table.locator("thead th")).toHaveText(["model", "server", "run", "status", "started", "levels", "attempts", "scenarios"]);
      await expect(table.getByRole("checkbox")).toHaveCount(3);
      if (mainWidth(width) >= 1024) {
        // the table spans the pane: the model's column grows, the facts stand at the row's end (at 3440 the model, server
        // and result stood in the left third and the rest of the pane was empty)
        const frame = await box(table);
        // the padded block's content box: its width less its padding
        const inner = await page
          .getByRole("region", { name: "Compare results" })
          .locator(".fd-panel-pad")
          .first()
          .evaluate((el) => el.clientWidth - parseFloat(getComputedStyle(el).paddingLeft) - parseFloat(getComputedStyle(el).paddingRight));
        expect(frame.width, "the table is as wide as the pane's content").toBeGreaterThanOrEqual(inner - 2);
        const last = await box(table.locator("tbody tr").first().locator("td").last());
        expect(last.x + last.width, "the last fact ends at the table's end").toBeGreaterThanOrEqual(frame.x + frame.width - 2);
        expect(last.x + last.width, "and in the table").toBeLessThanOrEqual(frame.x + frame.width + 2);
        const facts = await box(table.locator("tbody tr").first().locator("td").nth(2));
        expect(facts.x - frame.x, "the facts start in the right part of the table").toBeGreaterThan(frame.width / 3);
      }
      // a model's name and the count of its older results stand apart ("test-large1 older result" ran together)
      const group = table.locator("tbody", { has: page.getByRole("button", { name: /older result/ }) }).first();
      const name = await box(group.locator(".fd-check").first());
      const count = await box(group.locator(".fd-meta").first());
      expect(count.x - (name.x + name.width), "a gap between the name and the count").toBeGreaterThanOrEqual(4);
      // and they stand on one line: the count's words on the name's baseline (the box gave the line its baseline and the
      // count stood 11px higher), the box keeping its 44px
      const baseline = (el: Locator) =>
        el.evaluate((node) => {
          const probe = document.createElement("span");
          probe.style.cssText = "display: inline-block; width: 0; height: 0; vertical-align: baseline";
          node.appendChild(probe);
          const y = probe.getBoundingClientRect().top;
          probe.remove();
          return y;
        });
      const label = group.locator(".fd-check > span:not(.fd-sr)").first();
      expect(Math.abs((await baseline(group.locator(".fd-meta").first())) - (await baseline(label))), "the count on the name's baseline").toBeLessThanOrEqual(1);
      expect(name.height, "the box keeps its 44px").toBeGreaterThanOrEqual(43.5);
      // an older result is a row as the model's is: its name and its server shown, not two blank cells
      await group.getByRole("button", { name: /older result/ }).click();
      const [newest, older] = [group.locator("tr").first(), group.locator("tr").nth(1)];
      // the label the box shows (what it is about is read out, not shown)
      const shown = (row: Locator) => row.locator(".fd-check > span:not(.fd-sr)").first();
      expect((await shown(older).innerText()).trim(), "an older row shows the model's name").toBe((await shown(newest).innerText()).trim());
      expect((await box(shown(older))).width, "in view").toBeGreaterThan(0);
      const server = (row: Locator) => row.locator("td").nth(1).innerText();
      expect((await server(older)).trim(), "an older row shows its server").not.toBe("");
      expect((await server(older)).trim(), "the server as the model's row shows it").toBe((await server(newest)).trim());
      await noSideScroll(page);
    });
  });
}

// The models of a new run are a table among the form's fields: it keeps the group's edge, a row's checkbox starting where
// the group's title starts, stacked or not (with a row's own 20px it stood that far in from the title and the fields). Where
// it is a table "used by" stands on the model's line: as a text that takes the rest of the row it kept 20rem beside the
// facts and at 768 went onto a line of its own; as a fact it wraps between its words there.
for (const width of [390, 768, 1920]) {
  test(`new run at ${width}: the models table keeps the group's edge`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await load(page, "#/benchmarks/new");
    const form = page.getByRole("form", { name: "New run" });
    const table = form.locator("table", { has: page.getByRole("checkbox", { name: "test-small" }) });
    const tick = await box(table.getByRole("checkbox", { name: "test-small" }));
    const title = await box(form.getByRole("heading", { name: "Models", exact: true }));
    expect(Math.abs(tick.x - title.x), "the checkbox starts at the group title's edge").toBeLessThanOrEqual(1);
    const server = await box(table.locator("tbody tr").first().locator("td").nth(1).getByRole("link"));
    if (width < 640) {
      // stacked, each fact's line starts there too, the server whole on its line beside its column's name
      for (const cell of await table.locator("tbody tr").first().locator("td").all()) expect(Math.abs((await box(cell)).x - title.x), "a fact starts at the edge").toBeLessThanOrEqual(1);
      expect(server.height, "the server on one line").toBeLessThan(30);
      return;
    }
    const row = await box(table.locator("tbody tr").first());
    const used = await box(table.locator("tbody tr").first().locator("td").last());
    expect(used.y + used.height, "used by stands on the model's line").toBeLessThanOrEqual(row.y + row.height);
    expect(used.y, "not on a line under it").toBeLessThan(tick.y + tick.height);
    expect(used.x, "used by stands beside the server").toBeGreaterThan(server.x + server.width);
  });
}

/** How many lines each part of the cells' `.fd-parts` (TableColumn breaks) stands on: its words' lines (`lines`). */
const partLines = async (where: Locator) => {
  const parts = await where.locator("tbody .fd-parts > .fd-whole").all();
  return Promise.all(parts.map((part) => lines(part)));
};

// Beside the form of a new run the rating is as wide as its tables need to stand their cells on one line, where the form
// keeps at least as much, else half the row (Table measures the need, --fd-assist-need). At 1920 it had the 40rem of a
// table: its roles stood two lines a row, a role's needs broken inside a category ("Chat domain" over "pick"), and its pane
// scrolled beside a short form. A role's needs break between their categories where the row is tight, never inside one.
for (const [width, height] of [[1920, 1080], [2560, 1440], [3440, 1440]] as const)
  test(`new run at ${width}: the rating beside the form has the room of its tables, never the wider column`, async ({ page, network }) => {
    network.use(...routes());
    await page.setViewportSize({ width, height });
    await load(page, "#/benchmarks/new");
    const rating = page.getByRole("region", { name: "How a model is rated", exact: true });
    const [form, assist] = [await box(page.getByRole("form", { name: "New run" })), await box(rating)];
    expect(assist.x, "the rating stands beside the form").toBeGreaterThanOrEqual(form.x + form.width);
    expect(form.width, "the form is never the narrower column").toBeGreaterThanOrEqual(assist.width - 1);
    expect(assist.width, "more than the 40rem of a table and its sides").toBeGreaterThan(642 + 100);
    const roles = rating.locator(".fd-table-wrap").first();
    const parts = await partLines(roles);
    expect(parts.length, "the roles name what they need").toBeGreaterThan(0);
    expect(parts, "each category a role needs on one line").toEqual(parts.map(() => 1));
    // where the rating's room holds what its roles need on one line, measured, they stand one line a row
    const room = await roles.evaluate((w) => ({ need: parseFloat(w.dataset.need ?? "0"), place: w.clientWidth }));
    if (room.need > 0 && room.need <= room.place + 1) await expect(roles, `the roles need ${room.need}px of ${room.place}px: one line a row`).not.toHaveAttribute("data-tight");
    // the rating scrolls only in the whole height its column has: where it is taller than that (thirteen categories at 1080)
    // its pane reaches the end of the column and scrolls in it, never a short pane beside a longer form
    const scroll = await rating.locator(".fd-pane-scroll").evaluate((s) => s.scrollHeight - s.clientHeight);
    if (scroll > 1) {
      const end = await page.locator("main").evaluate((m) => m.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(m).paddingBottom) || 0));
      expect(Math.abs(assist.y + assist.height - end), `the rating scrolls ${scroll}px: it reaches its column's end`).toBeLessThanOrEqual(1);
    }
    await noSideScroll(page);
  });

// The runs beside a run's results have the room of their cells on one line where the results keep at least as much (at
// 1920 they had 640px of the 724 they need, and stood two lines a row), and stand under the run where the results'
// comparisons would not stand on one line in what the runs leave (data-stacked): at 1920 the runs beside a run of four
// models left each model 188px and its reasons three lines.
for (const width of [1440, 1920, 2560, 3440]) {
  test(`a run at ${width}: the runs beside it where its comparisons stand on one line in what they leave, else under it`, async ({ page, network }) => {
    network.use(...routes());
    await page.setViewportSize({ width, height: 1080 });
    await load(page, "#/benchmarks/7");
    const run = page.getByRole("region", { name: "Run", exact: true });
    const pane = page.getByRole("region", { name: "Runs", exact: true });
    const runs = pane.locator(".fd-table-wrap");
    await expect(runs).toHaveAttribute("data-need");
    await expect(runs, "the runs table has its room").not.toHaveAttribute("data-tight");
    await expect(runs, "one line a row").not.toHaveAttribute("data-crowded");
    const cols = run.locator("xpath=..");
    const [a, b] = [await box(run), await box(pane)];
    const beside = Math.abs(a.y - b.y) <= 1 && b.x >= a.x + a.width;
    // the run's comparisons: the room each has and the room its cells need on one line
    const comparisons = await run.locator(".fd-table-wrap[data-need]").evaluateAll((wraps) =>
      wraps.filter((w) => w.clientWidth > 0 && w.querySelector(":scope > table.fd-table-fit")).map((w) => [w.clientWidth, Number(w.getAttribute("data-need"))]),
    );
    expect(comparisons.length, "the run has comparisons").toBeGreaterThan(0);
    if (beside) {
      await expect(cols, "side by side, not stacked").not.toHaveAttribute("data-stacked");
      for (const [has, need] of comparisons) expect(has, "beside the runs, each comparison stands its cells on one line").toBeGreaterThanOrEqual(need - 1);
      expect(a.width, "the run is the wider column").toBeGreaterThan(b.width);
    } else {
      await expect(cols, "stacked by the comparisons' need").toHaveAttribute("data-stacked");
      expect(b.y, "the runs under the run").toBeGreaterThanOrEqual(a.y + a.height - 1);
      expect(Math.abs(a.width - b.width), "each across the row").toBeLessThanOrEqual(2);
    }
    // a run of four models at 1920 does not hold its results beside the runs; at 3440 it does
    if (width === 1920) expect(beside, "under each other at 1920").toBe(false);
    if (width === 3440) expect(beside, "side by side at 3440").toBe(true);
    await noSideScroll(page);
  });
}

// A comparison's values keep their line before the row's name does: at 1280 a scenario's long title on one line took 60 %
// of the row and left each result 110px, "does not fit" and "42.5 (38.0–47.1) tok/s" over three lines. The name wraps in its
// own column; each result's column is at least as wide as the widest value in it.
test("the comparison at 1280 with a long scenario title: each result's column holds its widest value on one line", async ({ page, network }) => {
  network.use(http.get("/api/benchmarks/compare", () => HttpResponse.json(makeScenariosComparison())), ...routes());
  await page.setViewportSize({ width: 1280, height: 900 });
  await load(page, "#/benchmarks/compare/11,71");
  await expect(page.getByRole("heading", { name: "Not in all results" })).toBeVisible();
  const short = await page.locator("main .fd-table-wrap > table.fd-table-fit").evaluateAll((tables) =>
    tables.flatMap((table) =>
      [...table.querySelectorAll("tbody tr > td:not(:first-child)")].flatMap((td) => {
        // the value on one line: a copy of it that does not wrap, in the cell's font; a sentence (a verdict's reason) and an
        // address are no value, they wrap in the room the values leave
        const copy = document.createElement("div");
        copy.innerHTML = td.innerHTML;
        for (const el of copy.querySelectorAll("p, .fd-address")) el.remove();
        copy.style.cssText = "position: absolute; visibility: hidden; width: max-content; white-space: nowrap;";
        for (const el of copy.querySelectorAll<HTMLElement>("*")) el.style.whiteSpace = "nowrap";
        td.appendChild(copy);
        const need = copy.getBoundingClientRect().width;
        copy.remove();
        const style = getComputedStyle(td);
        const has = td.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return need > has + 1 ? [`"${td.textContent}" needs ${Math.ceil(need)}px, has ${Math.floor(has)}px`] : [];
      }),
    ),
  );
  expect(short, "every value on one line in its column").toEqual([]);
  // and the long title wraps in the name's column, never past it
  const title = page.getByRole("row", { name: /^Finds which of the demo server/ }).locator("td").first();
  expect(await lines(title), "the long title wraps").toBeGreaterThan(1);
  // the name keeps what the values leave: a short name stays on one line, and the name's column is no narrower than a
  // result's (a verdict's reason counted as a value held each result's column at 420px and left the names 80px, a word a line)
  for (const name of ["attempts per scenario", "pass score"])
    expect(await lines(page.getByRole("row", { name: new RegExp(`^${name}`) }).locator("td").first()), `"${name}" on one line`).toBe(1);
  const widths = await title.evaluate((td) => [...td.parentElement!.children].map((c) => c.getBoundingClientRect().width));
  expect(widths[0], "the name's column against a result's").toBeGreaterThanOrEqual(Math.max(...widths.slice(1)));
});

// At 390 a side-by-side table (a comparison) stands each row's name over its values; in a panel its text keeps the panel's
// inset (20px, where the panel's title stands), not 4px from the border: the comparison and every table of a run.
for (const hash of ["#/benchmarks/compare/11,71", "#/benchmarks/7"]) {
  test(`at 390 the side-by-side tables of ${hash} keep their text inside the panel's inset`, async ({ page, network }) => {
    network.use(...routes());
    await page.setViewportSize({ width: 390, height: 844 });
    await load(page, hash);
    const wraps = page.locator('main .fd-panel .fd-table-wrap:has(> table.fd-table-fit)');
    await expect(wraps.first()).toBeVisible();
    const off = await wraps.evaluateAll((all) =>
      all.flatMap((wrap) => {
        const panel = wrap.closest(".fd-panel")!;
        const inset = parseFloat(getComputedStyle(panel.querySelector(".fd-panel-head") ?? panel).paddingLeft);
        const edge = panel.getBoundingClientRect();
        const text = (el: Element) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
          return rects.length ? { left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)) } : null;
        };
        const title = panel.querySelector(".fd-panel-head h2")?.textContent ?? "a panel";
        return [...wrap.querySelectorAll("tbody tr")].flatMap((tr) => {
          const cells = [...tr.children];
          const first = text(cells[0]);
          const last = text(cells[cells.length - 1]);
          const faults: string[] = [];
          if (first && first.left < edge.left + inset - 1) faults.push(`${title}: "${cells[0].textContent}" starts ${Math.round(first.left - edge.left)}px in`);
          if (last && last.right > edge.right - inset + 1) faults.push(`${title}: "${cells[cells.length - 1].textContent}" ends ${Math.round(edge.right - last.right)}px from the end`);
          return faults;
        });
      }),
    );
    expect(off, "no text in the panel's inset").toEqual([]);
    await noSideScroll(page);
  });
}

// A reading's range is read whole: "(38.0–47.1) tok/s" never breaks at its dash.
for (const width of [390, 1280, 3440]) {
  test(`at ${width} a speed range stays on one line`, async ({ page, network }) => {
    network.use(http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeAttemptsRunWithSpread()] })), ...routes());
    await page.setViewportSize({ width, height: 900 });
    await load(page, "#/benchmarks/7");
    const range = page.locator(".fd-whole", { hasText: "(38.0–47.1)" }).first();
    await expect(range).toBeVisible();
    expect(await lines(range), "the range on one line").toBe(1);
    await noSideScroll(page);
  });
}

// A long reading's range ("1234.5 (1034.5–2345.6) tok/s", a first token in the tens of seconds) in a phone's narrow column,
// on the run's page and in a comparison (v0.22.0 review): every range stays inside its cell. Where the cell holds the range it
// is on one line; a range wider than its cell (a comparison's columns at 390) breaks after its dash, the one place it may
// (on one line it stood past its cell into the next one).
const longSpread = { scores: { tools: [55, 95] }, tokens_per_s: [1034.5, 2345.6], ttft_ms: [12345, 23456] };
const longSpeed = { tokens_per_s: 1234.5, ttft_ms: 18765, wall_s: 312.4, requests: 28, completion_tokens: 6100 };
for (const [where, hash] of [
  ["the run's page", "#/benchmarks/7"],
  ["a comparison", "#/benchmarks/compare/1,2"],
] as const) {
  test(`at 390 a long speed range stays inside its cell on ${where}`, async ({ page, network }) => {
    const run = makeAttemptsRunWithSpread();
    run.models[0].levels[0].spread = longSpread;
    run.models[0].levels[0].speed = longSpeed;
    const compared = makeComparison();
    for (const r of compared.results) for (const lv of r.levels) Object.assign(lv, { spread: longSpread, speed: longSpeed });
    // (the first handler that matches answers: these before the page's usual ones)
    network.use(
      http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [run] })),
      http.get("/api/benchmarks/compare", () => HttpResponse.json(compared)),
      ...routes(),
    );
    await page.setViewportSize({ width: 390, height: 900 });
    await load(page, hash);
    await expect(page.locator(".fd-whole", { hasText: "(1034.5–2345.6)" }).first()).toBeVisible();
    const ranges = await page.locator(".fd-whole").evaluateAll((all) =>
      all
        .filter((n) => /^\(\d/.test(n.textContent ?? ""))
        .map((n) => {
          const cell = n.closest("td, th, dd") ?? n.parentElement!;
          const style = getComputedStyle(cell);
          const room = cell.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
          // the range on one line: a copy of it that does not wrap, in its font
          const copy = n.cloneNode(true) as HTMLElement;
          copy.style.cssText = "position: absolute; visibility: hidden; max-width: none; white-space: nowrap;";
          n.parentElement!.appendChild(copy);
          const need = copy.getBoundingClientRect().width;
          copy.remove();
          // where each character stands: a new line starts where one stands lower than the one before it
          const text = n.firstChild!;
          const tops = [...(text.textContent ?? "")].map((_, i) => {
            const r = document.createRange();
            r.setStart(text, i);
            r.setEnd(text, i + 1);
            return Math.round(r.getBoundingClientRect().top);
          });
          const breaks = tops.flatMap((top, i) => (i > 0 && top > tops[i - 1] + 2 ? [i] : []));
          const c = cell.getBoundingClientRect();
          const box = n.getBoundingClientRect();
          return {
            text: n.textContent ?? "",
            fits: need <= room + 1,
            breaks,
            over: Math.round(box.right - c.right),
            cell: cell.scrollWidth - cell.clientWidth,
          };
        }),
    );
    expect(ranges.length, "the ranges are found").toBeGreaterThan(0);
    const wrong = ranges.flatMap((r) => {
      const dash = r.text.indexOf("–") + 1;
      const faults: string[] = [];
      if (r.over > 1 || r.cell > 1) faults.push(`${r.text} stands ${r.over}px past its cell`);
      if (r.fits && r.breaks.length > 0) faults.push(`${r.text} breaks in a cell that holds it`);
      if (!r.fits && (r.breaks.length !== 1 || r.breaks[0] !== dash)) faults.push(`${r.text} breaks at ${r.breaks.join(", ")}, not after its dash`);
      return faults;
    });
    expect(wrong, "every range inside its cell, broken only after its dash and only where it must").toEqual([]);
    await noSideScroll(page);
  });
}
