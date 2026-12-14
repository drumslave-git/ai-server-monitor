// Table stack "over" (RuleTable's rule draft in the chat's column, kit.css): under 640px such a table is no record, so every
// rule that stacks a table there is undone for it, by a block after each that asks about --fd-stack-over. Each table below is
// built twice in one place: once as Table stack "over" draws it (fd-table-stack) and once as the same table that does not
// stack. Under 640px every element of the two, with its ::before and ::after, must have the same style; so must they at 700.
// A browser without style queries reads each style() as a function it does not know, in one of two ways, and both are played
// with the app's own sheets: as unknown (Firefox before 151, its ESR; each style() is rewritten to what unknown comes to in
// its query) and as a query false as a whole (Chromium and WebKit read a function they do not know so; each style() is
// renamed to one). In both the draft stands exactly as a table of records (Table stack) did before stack "over": every
// element of it has the style of the same table with no data-stack-over, under 640px and at 640px and wider.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { load } from "./layout-support";

test.use({ viewport: { width: 1280, height: 800 } });

type Variant = { context: string; line: boolean; dense: boolean; act: boolean; named: boolean };

const CONTEXTS = ["", "fd-panel", "fd-form-group", "fd-form-group fd-panel-inset"];
const VARIANTS: Variant[] = CONTEXTS.flatMap((context) =>
  [false, true].flatMap((line) =>
    [false, true].flatMap((dense) =>
      [false, true].flatMap((act) => [false, true].map((named) => ({ context, line, dense, act, named }))),
    ),
  ),
);

const name = (v: Variant) =>
  [v.context || "plain", v.line ? "line" : "table", v.dense && "dense", v.act && "act", v.named && "named"].filter(Boolean).join(" ");

/** Parts as the kit's Parts draws them: the dot inside the part it stands before. */
const parts = (...p: string[]) =>
  `<span class="fd-parts">${p.map((w, i) => `<span class="fd-whole">${i ? '<span class="fd-parts-sep"> · </span>' : ""}${w}</span>`).join("")}</span>`;

/** One table as Table draws it, with every kind of cell and row a table of records has; `stack` adds fd-table-stack. */
function table(v: Variant, stack: boolean, crowded?: string) {
  const labels = ["Rule", "When", "Last", "Size", v.act ? "" : "Then"];
  const vars = [
    ...labels.map((l, i) => `--fd-l${i + 1}: ${l ? JSON.stringify(l) : "none"}`),
    ...(v.named && v.act ? ["--fd-o5: 2"] : []),
    ...(v.named ? ["--fd-w2: 100%"] : []),
    ...(v.line ? ["--fd-facts: 4"] : []),
  ].join("; ");
  const last = (cell: string) => (v.act ? cell : "<td>Telegram</td>");
  const cls = ["fd-table", v.dense && "fd-table-dense", stack && "fd-table-stack", v.act && "fd-table-act"].filter(Boolean).join(" ");
  const wrap = `<div class="fd-table-wrap" data-stack-over=""${crowded ? ` data-crowded="${crowded}"` : ""}>
    <table class="${cls}"${v.named ? ' data-name="1"' : ""} style='${vars}'>
      <thead><tr>${labels.map((l, i) => `<th scope="col"${v.line && i === 1 ? " data-text" : ""}${i === 3 ? ' class="fd-th-number"' : ""}>${l}</th>`).join("")}</tr></thead>
      <tbody>
        <tr><td><a class="fd-entity-link fd-name" href="#/rules">Battery below half</a></td>
          <td class="fd-fill"><div class="fd-stack"><span>when battery is under 50 % for five minutes</span><span class="fd-text-cut">then send a message to the owner's Telegram chat with the reading</span></div></td>
          <td class="fd-nowrap">5 min ago</td><td class="fd-right">${parts("12.0 GB", "of 25.8 GB")}</td>
          ${last('<td><button class="fd-btn" type="button">Edit</button></td>')}</tr>
        <tr><td><span class="fd-text-cut fd-wrap">disk-space-on-the-backup-volume</span></td>
          <td class="fd-fill"><div class="fd-stack"><span class="fd-status">ok</span><span>the last run passed</span></div></td>
          <td><span class="fd-stamp"><span>12:00</span><span>today</span></span></td><td class="fd-cut">${parts("a long reading", "cut at its end")}</td>
          ${last('<td><button class="fd-switch" role="switch" aria-checked="true" type="button"></button></td>')}</tr>
        <tr class="fd-group"><td>Group</td><td class="fd-fill">two rules</td><td></td><td class="fd-right">${parts("3", "of 4")}</td>${last("<td></td>")}</tr>
        <tr class="fd-group fd-group-facts"><td>Facts</td><td>a fact</td><td class="fd-wrap">another fact</td><td>1</td>${last("<td></td>")}</tr>
        <tr class="fd-folded"><td>Folded</td><td class="fd-fill">out of sight</td><td>-</td><td>-</td>${last("<td></td>")}</tr>
        <tr aria-selected="true"><td><span class="fd-text-cut fd-keep">kept  spaces</span></td>
          <td class="fd-fill fd-wrap"><span class="fd-meta fd-meta-clamp">a description long enough to be clamped at three lines when the place is narrow, and longer still so it is</span></td>
          <td><input class="fd-input" type="number" value="5"></td><td><select class="fd-select"><option>above</option></select></td>${last("<td></td>")}</tr>
      </tbody>
    </table>
  </div>`;
  if (!v.context) return wrap;
  if (v.context === "fd-form-group fd-panel-inset") return `<div class="fd-form-group"><div class="fd-panel fd-panel-inset">${wrap}</div></div>`;
  return `<div class="${v.context}">${wrap}</div>`;
}

/** Puts each pair (the "over" table, then the one that does not stack) in a place `width` wide, under `main`. */
async function build(page: Page, width: number, html: string[][]) {
  await page.evaluate(
    ({ width, html }) => {
      document.getElementById("stack-over")?.remove();
      const host = document.createElement("div");
      host.id = "stack-over";
      host.innerHTML = html.map((pair) => pair.map((t) => `<div class="pair" style="width: ${width}px">${t}</div>`).join("")).join("");
      document.querySelector("main")!.append(host);
    },
    { width, html },
  );
}

/** Every style that differs between the two tables of each pair: element by element, with its ::before and ::after; but
 *  `ignore`, the custom properties that tell the two apart. */
async function differences(page: Page, names: string[], ignore: string[] = []) {
  return page.evaluate(({ names, ignore }) => {
    const out: string[] = [];
    const places = [...document.querySelectorAll("#stack-over > .pair")];
    const label = (el: Element) => `${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join("")}`;
    for (let p = 0; p < places.length; p += 2) {
      const [a, b] = [places[p], places[p + 1]].map((place) => [...place.querySelectorAll("*")]);
      if (a.length !== b.length) {
        out.push(`${names[p / 2]}: ${a.length} elements against ${b.length}`);
        continue;
      }
      a.forEach((el, i) => {
        for (const pseudo of [null, "::before", "::after"]) {
          const [sa, sb] = [getComputedStyle(el, pseudo), getComputedStyle(b[i], pseudo)];
          for (let k = 0; k < sa.length; k++) {
            const prop = sa[k];
            const [va, vb] = [sa.getPropertyValue(prop), sb.getPropertyValue(prop)];
            if (va !== vb && !ignore.includes(prop)) out.push(`${names[p / 2]}: ${label(el)} (#${i})${pseudo ?? ""} ${prop}: ${va} against ${vb}`);
          }
        }
      });
    }
    return out;
  }, { names, ignore });
}

const rowDisplay = (page: Page) =>
  page.evaluate(() => [...document.querySelectorAll("#stack-over > .pair")].map((p) => getComputedStyle(p.querySelector("tbody > tr")!).display));

test.describe("Table stack \"over\"", () => {
  // each test reads every style of some thousand elements, twice: on a busy machine that takes longer than the 30s a test has
  test.describe.configure({ timeout: 120_000 });

  test.beforeEach(async ({ page }) => {
    await load(page, "#/rules");
  });

  test("under 640px every rule that stacks a table is undone: each element's style is that of the same table that does not stack", async ({ page }) => {
    await build(page, 390, VARIANTS.map((v) => [table(v, true, v.line ? "line" : undefined), table(v, false, v.line ? "line" : undefined)]));
    expect(await differences(page, VARIANTS.map(name))).toEqual([]);
    // the place really is under 640px and the "over" table stands as a table: its rows are table rows, or the grid of two
    // lines a row where Table measures it so
    const rows = await rowDisplay(page);
    VARIANTS.forEach((v, i) => expect(rows[2 * i], name(v)).toBe(v.line ? "grid" : "table-row"));
  });

  test("at 640px and wider the stacking rules ask nothing of it either: the two tables are alike", async ({ page }) => {
    const some = VARIANTS.filter((v) => v.dense === v.act);
    await build(page, 700, some.map((v) => [table(v, true, v.line ? "line" : undefined), table(v, false, v.line ? "line" : undefined)]));
    expect(await differences(page, some.map(name))).toEqual([]);
  });

  test("a table with a least width of its own (Table minWidth) keeps it under 640px, as the same table that does not stack", async ({ page }) => {
    // Table writes minWidth twice: as the table's min-width and as --fd-table-min, which the undo reads (the stacked rule's
    // min-width: 0 !important is undone only by an !important)
    const least = (t: string) => t.replace("style='", "style='min-width: 30rem; --fd-table-min: 30rem; ");
    const some = VARIANTS.filter((v) => v.dense === v.act);
    await build(page, 390, some.map((v) => [least(table(v, true)), least(table(v, false))]));
    expect(await differences(page, some.map(name))).toEqual([]);
    const widths = await page.evaluate(() => [...document.querySelectorAll("#stack-over table")].map((t) => getComputedStyle(t).minWidth));
    expect(new Set(widths)).toEqual(new Set(["480px"]));
  });

  test("measured wider than its place (data-crowded stack) it stacks, and so does a table of records under 640px", async ({ page }) => {
    const v = VARIANTS[0];
    await build(page, 390, [[table(v, true, "stack"), table(v, true, undefined).replace(' data-stack-over=""', "")]]);
    expect(await rowDisplay(page)).toEqual(["flex", "flex"]);
  });

  for (const [kind, reads, stacked] of [
    ["unknown", "as unknown (Firefox before 151)", "flex"],
    ["false", "as false (Chromium and WebKit with a function they do not know)", "table-row"],
  ] as const) {
    test(`a browser without style queries that reads them ${reads}: under 640px the draft stands as a table of records did before stack "over"`, async ({ page }) => {
      await withoutStyleQueries(page, kind);
      // Table sets data-crowded on the draft as it does in any browser (two lines a row with a text under 640px); a table of
      // records has none there
      const records = (t: string) => t.replace(' data-stack-over=""', "").replace(' data-crowded="line"', "");
      await build(page, 390, VARIANTS.map((v) => [table(v, true, v.line ? "line" : undefined), records(table(v, true))]));
      expect(await differences(page, VARIANTS.map(name), ["--fd-stack-over"])).toEqual([]);
      // the sheets really are those of such a browser: the table of records stacks under 640px where it reads them as
      // unknown, and nothing stacks where it reads them as false (as before stack "over")
      expect((await rowDisplay(page)).filter((_, i) => i % 2 === 1)).toEqual(VARIANTS.map(() => stacked));
    });

    test(`a browser without style queries that reads them ${reads}: at 640px and wider the draft stands as a table of records did before stack "over"`, async ({ page }) => {
      await withoutStyleQueries(page, kind);
      const some = VARIANTS.filter((v) => v.dense === v.act);
      const crowded = (v: Variant) => (v.line ? "line" : undefined);
      await build(page, 700, some.map((v) => [table(v, true, crowded(v)), table(v, true, crowded(v)).replace(' data-stack-over=""', "")]));
      expect(await differences(page, some.map(name), ["--fd-stack-over"])).toEqual([]);
      expect(await rowDisplay(page)).toEqual(some.flatMap((v) => (v.line ? ["grid", "grid"] : ["table-row", "table-row"])));
    });
  }
});

/** The app's sheets again as a browser without style queries reads them (`kind`), in place of the app's own. The queries that
 *  ask about style are the kit's known ones, each style() on its own or under a `not` of its own: read as unknown, a query
 *  comes out true only where it is true with each style() at its worst, so each is rewritten to that (one under `not` to
 *  true, any other to false); read as false, each is renamed to a function no browser knows, which Chromium reads so. */
async function withoutStyleQueries(page: Page, kind: "unknown" | "false") {
  const asked = await page.evaluate(async (kind) => {
    const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
    const texts = await Promise.all(links.map((l) => fetch(l.href).then((r) => r.text())));
    const text = texts.join("\n");
    const asked = [...new Set([...text.matchAll(/@container([^{]*style\([^{]*)\{/g)].map((m) => m[1].trim().replace(/\s+/g, " ")))];
    for (const l of links) l.disabled = true;
    const old = document.createElement("style");
    old.id = "no-style-queries";
    old.textContent =
      kind === "unknown"
        ? text.replace(/not\s*style\([^()]*\)/g, "not (width >= 0px)").replace(/style\([^()]*\)/g, "(width < 0px)")
        : text.replaceAll("style(", "fd-no-style-query(");
    document.head.append(old);
    return asked;
  }, kind);
  // the minifier writes `(width<640px)` and `style(--fd-stacked:1)`: compared without spaces
  expect(asked.map((q) => q.replace(/\s+/g, "")).sort()).toEqual(
    [
      "(width < 640px) or style(--fd-stacked: 1)",
      "(width < 640px) and style(--fd-stack-over: 1)",
      "(width < 640px) and style(--fd-stack-over: 1) and (not style(--fd-stacked: 1))",
    ]
      .map((q) => q.replace(/\s+/g, ""))
      .sort(),
  );
}
