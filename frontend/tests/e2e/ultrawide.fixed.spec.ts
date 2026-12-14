// Every screen on an ultra-wide window (3440x1440, the owner's) and a large one (2560x1440) uses the room it has
// (src/kit/README.md, "Measures"): its regions reach main's right edge with no empty strip beside them, a table fills its
// panel, a form's groups are as wide as the form, the page head's buttons stand at one place on every Settings section,
// and no text is drawn in a muted colour; a proposal's change stands beside its test run, facts and decisions. v0.20.0 kept the audit log, the MCP tools, a benchmark run and the settings to
// widths of their own and left half of such a window empty.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { sectionTitles } from "../mocks/fixtures/settings";
import { expect, test } from "./fixtures";
import { box, flowGroups, load, noSideScroll, panelLanes } from "./layout-support";

const ROUTES = [
  "#/",
  "#/jobs",
  "#/jobs?view=gallery",
  "#/jobs/daily",
  "#/jobs/script:disk",
  "#/jobs/script:disk/runs/53",
  "#/approvals",
  "#/proposals",
  "#/chat",
  "#/mcp",
  "#/memory",
  "#/memory/1",
  "#/benchmarks",
  "#/benchmarks/1",
  "#/benchmarks/new",
  "#/benchmarks/compare",
  "#/benchmarks/compare/11,71",
  "#/logs/app",
  "#/logs/llm",
  ...Object.keys(sectionTitles).map((key) => `#/settings/${key}`),
];

/** How the outermost regions of main (panels, panes, cards, heroes) cover main's content box from side to side. */
async function cover(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!;
    const style = getComputedStyle(main);
    const at = main.getBoundingClientRect();
    const left = at.left + main.clientLeft + parseFloat(style.paddingLeft);
    const right =
      at.left +
      main.clientLeft +
      main.clientWidth -
      parseFloat(style.paddingRight);
    const sel = ".fd-panel, .fd-pane, .fd-card, .fd-hero";
    const spans = [...main.querySelectorAll<HTMLElement>(sel)]
      .filter(
        (el) =>
          !el.parentElement?.closest(sel) &&
          el.checkVisibility() &&
          el.getBoundingClientRect().width > 0,
      )
      .map((el) => el.getBoundingClientRect())
      .map((b) => [Math.max(b.left, left), Math.min(b.right, right)] as const)
      .sort((a, b) => a[0] - b[0]);
    // the widest strip of main no region stands over: the gaps between columns and cards are a spacing step
    let end = left;
    let hole = 0;
    for (const [from, to] of spans) {
      hole = Math.max(hole, from - end);
      end = Math.max(end, to);
    }
    hole = Math.max(hole, right - end);
    return {
      regions: spans.length,
      hole: Math.round(hole),
      right: Math.round(end),
      main: Math.round(right),
    };
  });
}

/** The visible texts whose colour is not the text colour or a tone's text colour (or the dark text on a filled tag). */
async function mutedTexts(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const allowed = new Set(
      [
        "--text",
        "--ok-text",
        "--warn-text",
        "--crit-text",
        "--info-text",
        "--on-fill",
      ].map((token) => {
        probe.style.color = `var(${token})`;
        return getComputedStyle(probe).color;
      }),
    );
    probe.remove();
    const found = new Set<string>();
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      // (recharts measures text in a span of its own, far above the page and hidden from assistive tech: nobody sees it)
      if (
        !el ||
        !node.textContent?.trim() ||
        !el.checkVisibility() ||
        el.closest("svg, .recharts-wrapper, #recharts_measurement_span")
      )
        continue;
      const style = getComputedStyle(el);
      if (!allowed.has(style.color))
        found.add(
          `${el.tagName.toLowerCase()}.${el.className}: ${style.color} "${node.textContent.trim().slice(0, 30)}"`,
        );
      // nothing that carries words is made see-through
      let seen: Element | null = el;
      while (seen && seen !== document.body) {
        if (parseFloat(getComputedStyle(seen).opacity) < 1) {
          found.add(
            `${seen.tagName.toLowerCase()}.${seen.className}: opacity ${getComputedStyle(seen).opacity} "${node.textContent.trim().slice(0, 30)}"`,
          );
          break;
        }
        seen = seen.parentElement;
      }
    }
    return [...found];
  });
}

/** The panels of `region` stand in the panel lanes (panelLanes), `least` lanes at least (as many as the widest table fits
 *  on one line: at 2560 the run beside the runs holds one), and no compared column (every column of a comparison but the
 *  row's name) wider than half a lane: a value never stands a lane from its name. */
async function sharedLanes(region: Locator, label: string, least: number) {
  const columns = await panelLanes(region, label);
  expect(columns.length, `${label}: ${least} lanes at least`).toBeGreaterThanOrEqual(least);
  const parts = await region.evaluate((el) =>
    [...el.querySelectorAll(".fd-lanes > .fd-panel")].map((p) => ({
      name: p.querySelector("h2, h3")?.textContent ?? "",
      width: p.getBoundingClientRect().width,
      compared: [...p.querySelectorAll(".fd-table-wrap")]
        .filter((w) => w.clientWidth > 0)
        .flatMap((w) => [...w.querySelectorAll("thead th")].slice(1).map((th) => th.getBoundingClientRect().width)),
    })),
  );
  for (const p of parts) for (const w of p.compared) expect(w, `${label}: ${p.name}: a compared column of ${Math.round(w)}px`).toBeLessThanOrEqual(p.width / 2);
}

for (const size of [
  { width: 3440, height: 1440 },
  { width: 2560, height: 1440 },
]) {
  test.describe(`at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    for (const route of ROUTES) {
      test(`${route}: the regions fill main to its right edge, with no empty strip`, async ({
        page,
      }) => {
        await load(page, route);
        const c = await cover(page);
        expect(c.regions, "the page shows its regions").toBeGreaterThan(0);
        expect(
          c.hole,
          `the widest strip no region stands over (${JSON.stringify(c)})`,
        ).toBeLessThanOrEqual(32);
        expect(
          Math.abs(c.main - c.right),
          `the regions end at ${c.right}, main at ${c.main}`,
        ).toBeLessThanOrEqual(2);
        await noSideScroll(page);
      });
    }

    test("no text on any page is drawn in a muted colour or see-through", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      const muted: Record<string, string[]> = {};
      for (const route of ROUTES) {
        await load(page, route);
        const found = await mutedTexts(page);
        if (found.length) muted[route] = found;
      }
      expect(muted).toEqual({});
    });

    test("the audit log takes the room the approvals leave on the Approvals page, its table the whole pane", async ({
      page,
    }) => {
      await load(page, "#/approvals");
      const main = await box(page.locator("main"));
      const pane = page.getByRole("region", { name: "Audit log", exact: true });
      const log = await box(pane);
      expect(
        log.width,
        `the audit log is ${log.width}px of main's ${main.width}px`,
      ).toBeGreaterThan(main.width * 0.6);
      const table = await box(pane.locator("table").first());
      expect(log.width - table.width).toBeLessThanOrEqual(2);
    });

    test("the MCP tools are one table across main: a domain is a group row over its tools, no tiles", async ({
      page,
    }) => {
      await load(page, "#/mcp");
      const main = await box(page.locator("main"));
      const groups = page.locator("tr.fd-group");
      expect(await groups.count()).toBeGreaterThan(1);
      const tables = page.locator("table").filter({ has: groups.first() });
      await expect(tables).toHaveCount(1);
      expect(
        (await box(tables)).width,
        "the tools table is nearly main's width",
      ).toBeGreaterThan(main.width * 0.9);
      // every group row starts at the table's start: the domains stand under each other, not side by side
      const lefts = await groups.evaluateAll((rows) =>
        rows.map((r) => Math.round(r.getBoundingClientRect().left)),
      );
      expect(new Set(lefts).size).toBe(1);
    });

    test("a benchmark run takes the room beside the runs: its tables compare the models row by row across the whole run", async ({
      page,
    }) => {
      await load(page, "#/benchmarks/1");
      const main = await box(page.locator("main"));
      const run = await box(
        page.getByRole("region", { name: "Run", exact: true }),
      );
      const runs = await box(
        page.getByRole("region", { name: "Runs", exact: true }),
      );
      expect(run.width, "the run is the wider column").toBeGreaterThan(
        runs.width,
      );
      expect(run.width).toBeGreaterThan(main.width * 0.6);
      // the run's tables, each a table of every model (not one section to a model), stand in the panel lanes: lanes as wide as
      // the widest table needs on one line, the panels down each lane and on in the next, each table spanning its panel
      // (across the whole run each model stood 1023px from the row's name); at 2560 the run's 1850px hold one lane of tables
      // that need 1090px each
      await sharedLanes(page.getByRole("region", { name: "Run", exact: true }), "the run", size.width >= 3440 ? 2 : 1);
    });

    test("a comparison's results share the row, each a band of its own between rules, its values right after the names", async ({
      page,
    }) => {
      await load(page, "#/benchmarks/compare/11,71");
      const panel = page.locator(".fd-panel").filter({
        has: page.getByRole("heading", {
          name: "Results side by side",
          exact: true,
        }),
      });
      const table = panel.locator("table").first();
      const cols = await table
        .locator("thead th")
        .evaluateAll((ths) =>
          ths.map((th) => th.getBoundingClientRect().width),
        );
      const wrap = await box(table.locator("xpath=.."));
      const row = (await box(table)).width;
      // the table spans its place, the runs as wide as each other: an equal share of what the names leave of the row, never
      // the left of the row with an empty rest after them
      expect(Math.abs(row - wrap.width), "the table spans its place").toBeLessThanOrEqual(1);
      expect(
        Math.abs(cols[1] - cols[2]),
        "the runs are as wide as each other",
      ).toBeLessThanOrEqual(1);
      expect(
        Math.abs(cols[0] + cols[1] + cols[2] - row),
        `the name ${cols[0]}px and the runs ${cols[1]}px each fill the ${row}px row`,
      ).toBeLessThanOrEqual(2);
      // a rule at the start of each run, head to foot
      const rules = await table
        .locator("tr > :not(:first-child)")
        .evaluateAll((cells) =>
          cells.map((c) => getComputedStyle(c).borderInlineStartWidth),
        );
      expect(rules.length).toBeGreaterThan(0);
      for (const w of rules) expect(w, "a rule at the start of a run").toBe("1px");
      // the values of a run start right after the names
      const value = await box(
        table.locator("tbody tr").first().locator("td").nth(1),
      );
      const name = await box(
        table.locator("tbody tr").first().locator("td").first(),
      );
      expect(value.x - (name.x + name.width)).toBeLessThanOrEqual(1);
      // the panels of the comparison, the scenarios too, stand in the panel lanes, as wide as the widest table needs: across
      // the whole row each run stood 1458px from the names, and the scenarios under a grid of rows left most of theirs empty
      await sharedLanes(page.getByRole("region", { name: "Comparison", exact: true }), "the comparison", 2);
    });

    test("a check's test result: its figures stand at a figure's width, the rest of the row left at its end", async ({ page }) => {
      await load(page, "#/jobs/script:disk");
      await page.getByRole("button", { name: "test run" }).click();
      await expect(page.getByText("DISK OK").first()).toBeVisible();
      const table = page.locator("table.fd-table-fit").filter({ has: page.getByRole("columnheader", { name: "crit", exact: true }) });
      const wrap = table.locator("xpath=..");
      // the value and its four limits across a 2000px lead stood 360px apart, a band each: each is a figure's column, as in
      // any table (the number measure, 10rem)
      await expect(wrap).toHaveAttribute("data-hug", "");
      const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
      const cols = await table.locator("thead th").evaluateAll((ths) => ths.map((th) => th.getBoundingClientRect().width));
      expect(cols, "the name and the value, warn, crit, min and max").toHaveLength(6);
      for (const [i, w] of cols.slice(1).entries()) {
        expect(w, `figure column ${i + 1} at the number measure`).toBeLessThanOrEqual(10 * rem + 1);
        expect(Math.abs(w - cols[1]), `figure column ${i + 1} as wide as the value's`).toBeLessThanOrEqual(1);
      }
      // the row's rules run on to the end of its place, and a rule closes the last figure's band
      const place = await box(wrap);
      const row = await box(table.locator("tbody tr").first());
      expect(Math.abs(row.width - place.width), "the row spans its place").toBeLessThanOrEqual(1);
      const end = await table.locator("tbody tr").first().evaluate((tr) => getComputedStyle(tr, "::after").borderInlineStartWidth);
      expect(end, "a rule after the last figure").toBe("1px");
      await noSideScroll(page);
    });

    test("a chart's numbers and grid are in the tokens' colours, not recharts' grey", async ({
      page,
    }) => {
      await load(page, "#/jobs/script:disk");
      const ticks = page.locator(
        ".fd-chart .recharts-cartesian-axis-tick-value",
      );
      await expect(ticks.first()).toBeVisible();
      const colours = await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--text)";
        document.body.append(probe);
        const text = getComputedStyle(probe).color;
        probe.style.color = "var(--line)";
        const line = getComputedStyle(probe).color;
        probe.remove();
        const fills = [
          ...document.querySelectorAll(
            ".fd-chart .recharts-cartesian-axis-tick-value",
          ),
        ].map((t) => getComputedStyle(t).fill);
        const grid = [
          ...document.querySelectorAll(
            ".fd-chart .recharts-cartesian-grid line",
          ),
        ].map((l) => getComputedStyle(l).stroke);
        return {
          text,
          line,
          fills: [...new Set(fills)],
          grid: [...new Set(grid)],
        };
      });
      expect(colours.fills).toEqual([colours.text]);
      expect(colours.grid).toEqual([colours.line]);
    });

    test("a Settings form's panels stand on one grid of tracks on every section, and save and discard stand at one place", async ({
      page,
    }) => {
      test.setTimeout(120_000);
      let at: { save: number; discard: number } | null = null;
      let track: { key: string; width: number; x: number } | null = null;
      for (const [key, title] of Object.entries(sectionTitles)) {
        await load(page, `#/settings/${key}`);
        const form = page.getByRole("form", { name: title });
        await expect(form).toBeVisible();
        const save = await box(page.getByRole("button", { name: "save" }));
        const discard = await box(
          page.getByRole("button", { name: "discard" }),
        );
        expect(discard.x, `${key}: discard comes before save`).toBeLessThan(
          save.x,
        );
        const here = {
          save: Math.round(save.x),
          discard: Math.round(discard.x),
        };
        at ??= here;
        expect({ key, ...here }).toEqual({ key, ...at });
        // the panels of the form stand in the panel grid, its tracks from the form's left edge to its right whatever the
        // number of panels, the panels of a row level (panelGrid); every section on the same tracks: its first panel as
        // wide as every other section's and at the same place (a section of one panel was the whole form, one of two its
        // halves, one of five four columns)
        const tracks = await flowGroups(form, key);
        // a section that is only a list (LLM servers) has no panel on a track: its list takes the whole row, which
        // flowGroups checks
        if (!tracks.length) continue;
        // the width of a track: the grid's first (a panel of a table, and one that ends its row, span more tracks than one)
        const width = await form
          .locator(".fd-flow-grid")
          .evaluate((g) => parseFloat(getComputedStyle(g).gridTemplateColumns));
        const first = { x: tracks[0][0].x, width };
        const here_ = { key, width: Math.round(first.width), x: Math.round(first.x) };
        track ??= here_;
        expect(
          { width: here_.width, x: here_.x },
          `${key}: a panel is as wide as on ${track.key}, at the same place`,
        ).toEqual({ width: track.width, x: track.x });
      }
    });

    // the summary's form is laid out as a check's page (jobs-summary-layout.fixed.spec.ts): its settings stand in the assist
    // column under the jobs it sums up, their groups under each other
    test("a summary's settings fill their panel: their groups as wide as the panel, the fields of each group across its row", async ({
      page,
    }) => {
      await load(page, "#/jobs/daily/edit");
      const form = page
        .locator(".fd-panel")
        .filter({ has: page.getByRole("heading", { name: "Settings", exact: true }) })
        .locator(".fd-form-groups");
      await expect(form).toBeVisible();
      const columns = await flowGroups(form, "summary");
      // the groups reach the panel's padding on the right (and that of the pad they stand in): no part of the panel is left to them
      const room = await form.evaluate((el) => {
        const p = el.closest(".fd-panel")!;
        let inset = 0;
        for (let a = el.parentElement; a; a = a.parentElement) {
          const cs = getComputedStyle(a);
          inset +=
            parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth);
          if (a === p) break;
        }
        return {
          end: p.getBoundingClientRect().right - inset,
          right: el.getBoundingClientRect().right,
        };
      });
      expect(
        Math.abs(room.end - room.right),
        `the groups end at ${room.right}, the panel's room at ${room.end}`,
      ).toBeLessThanOrEqual(1);
      expect(
        columns.length,
        "the groups under each other in the assist column, as a check's settings",
      ).toBe(1);
      const grids = await form.locator(".fd-form-cols").evaluateAll((all) =>
        all.map((g) => {
          const fields = [...g.children]
            .filter((c) => c.classList.contains("fd-field"))
            .map((c) => c.getBoundingClientRect());
          const top = Math.min(...fields.map((c) => c.top));
          return {
            right: g.getBoundingClientRect().right,
            last: Math.max(
              ...fields
                .filter((c) => Math.abs(c.top - top) < 1)
                .map((c) => c.right),
            ),
            fields: fields.length,
            columns: getComputedStyle(g).gridTemplateColumns.split(" ").filter(Boolean).length,
          };
        }),
      );
      // a group with as many fields as its row holds, or more, fills that row; a shorter one packs its fields at the start
      for (const [i, g] of grids.entries())
        if (g.fields && g.fields >= g.columns)
          expect(
            Math.abs(g.right - g.last),
            `group ${i}: its fields reach its right edge`,
          ).toBeLessThanOrEqual(1);
      await noSideScroll(page);
    });

    test("a proposal's change stands beside its test run, facts and decisions, the change the wider", async ({
      page,
    }) => {
      await load(page, "#/proposals");
      const card = page
        .locator("main section.fd-card")
        .filter({ has: page.getByRole("button", { name: /better script: Disk space/ }) })
        .first();
      const diff = await box(card.locator(".fd-diff").first());
      const facts = await box(
        card.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "proposed", exact: true }) }).last(),
      );
      const approve = await box(card.getByRole("button", { name: "approve", exact: true }));
      expect(diff.x + diff.width, "the change ends before the facts start").toBeLessThanOrEqual(facts.x);
      expect(diff.y, "the change and the facts share the row").toBeLessThan(facts.y + facts.height);
      expect(approve.x, "the decisions stand beside the change").toBeGreaterThanOrEqual(diff.x + diff.width);
      expect(diff.width, "the change is the wider side").toBeGreaterThan(facts.width);
      await noSideScroll(page);
    });

    test("a job's result on the clock reads on one line with its times beside it, the lanes' time axes under each other", async ({ page }) => {
      await load(page, "#/");
      const panel = page.locator(".fd-panel").filter({ hasText: "on the clock" });
      const lane = panel.locator(".fd-lane").filter({ hasText: "Disk is filling up on host-a" });
      await expect(lane).toBeVisible();
      // the result's text on one line (at 2560 the axis took three parts of the room and it broke onto a second)
      const line = await lane.locator(".fd-lane-result").evaluate((el) => {
        // the lines of its text: the bottoms of its fragments, a new line where one is lower by more than 8px
        const range = document.createRange();
        range.selectNodeContents(el);
        const bottoms = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.bottom).sort((a, b) => a - b);
        return bottoms.reduce((n, b, i) => (i > 0 && b - bottoms[i - 1] > 8 ? n + 1 : n), 1);
      });
      expect(line, "the result on one line").toBe(1);
      // its times beside it, at the end of the note column (the lanes share their columns: Clock)
      const result = await box(lane.locator(".fd-lane-result"));
      const times = await box(lane.locator(".fd-lane-note > .fd-meta"));
      const note = await box(lane.locator(".fd-lane-note"));
      expect(Math.abs(times.y - result.y), "the times on the result's line").toBeLessThanOrEqual(4);
      expect(Math.abs(times.x + times.width - (note.x + note.width)), "the times at the end of the note").toBeLessThanOrEqual(1);
      const axes = await panel.locator(".fd-lane > .fd-cells").evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.width)]; }));
      expect(new Set(axes.map((a) => a.join())).size, "every axis at one place and width").toBe(1);
      // the axis takes the room the names and notes leave: more than its least (30 cells of 6px, their gaps and the now mark)
      expect(axes[0][1], "the axis grows into the room").toBeGreaterThan(272);
    });

    test("every open proposal's facts stand on one row, each on one line and whole, the check last", async ({ page }) => {
      await load(page, "#/proposals");
      // the facts tables (a "from" column), not a note's "now / proposed"
      const tables = page.locator("main section.fd-card table").filter({ has: page.getByRole("columnheader", { name: "from", exact: true }) });
      await expect(tables.first()).toBeVisible();
      const rows = await tables.evaluateAll((els) =>
        els
          .filter((t) => t.getBoundingClientRect().height > 0)
          .map((t) => ({
            heads: [...t.querySelectorAll("thead th")].map((th) => th.textContent),
            tops: [...new Set([...t.querySelectorAll("tbody td")].map((td) => Math.round(td.getBoundingClientRect().top)))],
            // the lines of a cell's text: the bottoms of its boxes, those within 8px of each other on one line
            lines: [...t.querySelectorAll("tbody td")].map((td) => {
              const range = document.createRange();
              range.selectNodeContents(td);
              const bottoms = [...range.getClientRects()].filter((b) => b.width > 0).map((b) => b.bottom).sort((a, b) => a - b);
              return { text: td.textContent ?? "", lines: bottoms.filter((b, i) => i === 0 || b - bottoms[i - 1] > 8).length };
            }),
            // a link cut short: "run #41 of daily" read "run…" where the column kept the width of "run #41"
            cut: [...t.querySelectorAll("tbody td, tbody td *")].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent),
          })),
      );
      expect(rows.length, "open proposals with facts").toBeGreaterThan(0);
      for (const r of rows) {
        expect(r.heads.at(-1), `the check is the last fact (${r.heads.join(", ")})`).toBe("check");
        expect(r.tops, `${r.heads.join(", ")}: the facts share one row`).toHaveLength(1);
        for (const c of r.lines) expect(c.lines, `"${c.text}" on one line`).toBe(1);
        expect(r.cut, "no fact cut short").toEqual([]);
      }
    });
  });
}

// The entries tables that stand in a framed panel among a form's fields (a server's models, an MCP server's tools): their
// names stand off the panel's left border, not against it (kit.css, ".fd-form-group .fd-panel-inset .fd-table").
test.describe("at 3440x1440, the tables in a framed panel of a form", () => {
  test.use({ viewport: { width: 3440, height: 1440 } });

  /** Where the first words of `cell` start, from the left border of the inset panel its table stands in. */
  const gapOf = (cell: Locator) =>
    cell.evaluate((td) => {
      const words = document.createRange();
      words.selectNodeContents(td);
      return words.getBoundingClientRect().left - td.closest(".fd-panel-inset")!.getBoundingClientRect().left;
    });

  test("a server's model names stand off the left border of the models' panel", async ({ page }) => {
    await load(page, "#/settings/servers/gpu");
    const models = page.locator("main table").filter({ has: page.locator("th", { hasText: "context size" }) });
    await expect(models).toBeVisible();
    const cell = models.locator("tbody tr").first().locator("td").first();
    expect(await gapOf(cell), "the model name stands off the panel's border").toBeGreaterThanOrEqual(16);
  });

  test("the tool names of an MCP server's picker stand off the left border of the picker's panel", async ({ page, network }) => {
    const tools = [
      { name: "list_things", title: null, description: "List the things.", read_only: true },
      { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
    ];
    network.use(http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: true, message: "Connected: 2 tools.", details: { tools } })));
    await load(page, "#/settings/mcp/test-server");
    await page.getByRole("button", { name: "load tools" }).click();
    const picker = page.getByRole("region", { name: "Tools" }).locator(".fd-panel-inset table");
    await expect(picker).toBeVisible();
    const cell = picker.locator("tbody tr:not(.fd-group)").first().locator("td").first();
    expect(await gapOf(cell), "the tool name stands off the panel's border").toBeGreaterThanOrEqual(16);
  });
});

// The main, worker and decision model's form is three panels, none of them sparse: the groups with the most fields
// hold three and four fields, and the JSON box of the request takes a whole row of its panel.
test.describe("at 3440x1440, the model forms", () => {
  test.use({ viewport: { width: 3440, height: 1440 } });

  for (const section of ["llm", "worker", "decision"]) {
    test(`#/settings/${section}: no Advanced panel, and no panel of a field or two`, async ({ page }) => {
      await load(page, `#/settings/${section}`);
      await expect(page.getByRole("region", { name: "Advanced" })).toHaveCount(0);
      for (const [name, least] of [
        ["Output and limits", 3],
        ["Sampling and request", 4],
      ] as const) {
        const group = page.getByRole("region", { name, exact: true });
        await expect(group).toBeVisible();
        const fields = await group.locator("input, select, textarea, [role=radiogroup]").count();
        expect(fields, `${name} holds ${least} fields at least`).toBeGreaterThanOrEqual(least);
      }
      // the JSON box takes the width of its panel's content
      const group = await box(page.getByRole("region", { name: "Sampling and request", exact: true }).locator(".fd-panel-pad"));
      const json = await box(page.getByLabel(/^extra body/));
      expect(json.width, "extra body takes the row").toBeGreaterThan(group.width * 0.9);
      await noSideScroll(page);
    });
  }
});
