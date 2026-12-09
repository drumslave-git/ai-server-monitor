// What every screen of the layout system (src/kit/README.md, "Layout system") keeps at every width: the window widths the
// layout specs open, the width class main has at each, and the checks that hold on any page.
import type { Locator, Page } from "@playwright/test";
import { expect } from "./fixtures";

/** A phone, a small laptop, two laptops, a desktop, a large desktop and an ultra-wide one. */
export const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 2560, height: 1440 },
  { width: 3440, height: 1440 },
] as const;

export type WidthClass = "S" | "M" | "L" | "XL" | "XXL";

/** main's width class in a window this wide: from 761px the rail takes 212px and main's padding 56px. */
export function widthClass(window: number): WidthClass {
  const main = window <= 760 ? window : window - 212 - 56;
  return main >= 2240
    ? "XXL"
    : main >= 1440
      ? "XL"
      : main >= 1024
        ? "L"
        : main >= 640
          ? "M"
          : "S";
}

/** main's content width in a window this wide (the rail, main's padding and its scrollbar gutter taken off above 760px). */
export const mainWidth = (window: number) =>
  window <= 760 ? window : window - 268;

/** Whether `Cols from="m"` stands its columns side by side in a window this wide: main 61rem (976px) and wider. */
export const besideFromM = (window: number) => mainWidth(window) >= 976;

const ORDER: WidthClass[] = ["S", "M", "L", "XL", "XXL"];
/** Whether the class `at` is `from` or wider. */
export const atLeast = (at: WidthClass, from: WidthClass) =>
  ORDER.indexOf(at) >= ORDER.indexOf(from);

export async function load(page: Page, hash: string) {
  await page.goto(`/${hash}`);
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The panel whose title is `title`. */
export const panel = (page: Page, title: string) =>
  page
    .locator(".fd-panel")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });

export async function box(target: Locator) {
  const b = await target.boundingBox();
  expect(b, "the part is on the page").not.toBeNull();
  return b!;
}

/** A form's groups are the parts of a flow (README.md, "Layout system": FormGroups): columns of 40rem at least,
 *  as many as fit and never more than there are parts, one width each, from the form's left edge to its right; every
 *  column holds a part (no empty column at the right), read down a column and on in the next; a part of a table or of cards
 *  and a line that is no part span the flow. A Settings section's panels (Pane flow) stand in the panel grid instead
 *  (panelGrid). Returns the columns, each its parts from the top. */
export async function flowGroups(form: Locator, label: string) {
  if (
    await form.evaluate(
      (el) =>
        (el.classList.contains("fd-flow")
          ? el
          : el.querySelector(".fd-flow"))!.classList.contains("fd-flow-grid"),
    )
  )
    return panelGrid(form, label);
  const area = await box(form);
  // the form is the flow (FormGroups) or holds it (a Pane flow's body)
  const flow = await form.evaluate((el) => {
    const f = el.classList.contains("fd-flow")
      ? el
      : el.querySelector(".fd-flow")!;
    const b = f.getBoundingClientRect();
    const parts = [...f.children]
      .filter((c) => c.getBoundingClientRect().width > 0)
      .map((c) => {
        const r = c.getBoundingClientRect();
        return {
          x: r.x,
          right: r.right,
          y: r.y,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          span: getComputedStyle(c).columnSpan === "all",
        };
      });
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    return {
      x: b.x,
      right: b.right,
      width: b.width,
      gap: parseFloat(getComputedStyle(f).columnGap) || 0,
      rem,
      parts,
      over: f.scrollWidth - f.clientWidth,
    };
  });
  expect(flow.parts.length, `${label}: the form has groups`).toBeGreaterThan(0);
  expect(
    flow.over,
    `${label}: no column runs on beside the flow`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(flow.x - area.x),
    `${label}: the groups start at the form's edge`,
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(flow.right - (area.x + area.width)),
    `${label}: the groups end at the form's edge`,
  ).toBeLessThanOrEqual(1);
  for (const p of flow.parts.filter((p) => p.span))
    expect(
      Math.abs(p.width - flow.width),
      `${label}: a part across the flow is its whole width`,
    ).toBeLessThanOrEqual(1);
  const parts = flow.parts.filter((p) => !p.span);
  const count = Math.max(
    1,
    Math.min(
      parts.length,
      Math.floor((flow.width + flow.gap) / (40 * flow.rem + flow.gap)),
    ),
  );
  const columns: (typeof parts)[] = [];
  for (const p of parts) {
    const column = columns.find((c) => Math.abs(c[0].x - p.x) <= 1);
    if (column) column.push(p);
    else columns.push([p]);
  }
  columns.sort((a, b) => a[0].x - b[0].x);
  expect(
    columns.length,
    `${label}: ${parts.length} groups in ${flow.width}px stand in ${count} columns, none empty`,
  ).toBe(count);
  const width = (flow.width - (count - 1) * flow.gap) / count;
  for (const p of parts)
    expect(
      Math.abs(p.width - width),
      `${label}: a group is one column's width`,
    ).toBeLessThanOrEqual(1);
  if (parts.length) {
    expect(
      Math.abs(columns[0][0].x - flow.x),
      `${label}: the first column at the flow's left edge`,
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(columns[columns.length - 1][0].right - flow.right),
      `${label}: the last column at the flow's right edge`,
    ).toBeLessThanOrEqual(1);
  }
  // read down a column and on in the next: between two parts across the flow, a later group never stands left of an earlier one
  let at = -Infinity;
  for (const p of flow.parts) {
    if (p.span) at = -Infinity;
    else {
      expect(
        p.x,
        `${label}: the groups in reading order`,
      ).toBeGreaterThanOrEqual(at - 1);
      at = p.x;
    }
  }
  for (const c of columns) c.sort((a, b) => a.y - b.y);
  return columns;
}

/** The panels of a Settings section stand in the panel grid (README.md, "Layout system": Section form): tracks of 40rem
 *  at least, as many as the form's width holds whatever the number of panels, from the form's left edge to its right, one
 *  panel to a track; along a row and on in the next, a row full before the next starts, the panel that ends a row short
 *  of the last track taking the rest of it; the panels of a row one height, tops and bottoms level; a panel of cards or of
 *  a table (a list of entries) and a line that is no panel take the whole row. Returns the tracks that hold panels (a panel
 *  that takes the rest of its row under the track it starts on), each its panels from the top. */
export async function panelGrid(form: Locator, label: string) {
  const area = await box(form);
  const grid = await form.evaluate((el) => {
    const f = el.classList.contains("fd-flow-grid") ? el : el.querySelector(".fd-flow-grid")!;
    const b = f.getBoundingClientRect();
    const parts = [...f.children]
      .filter((c) => c.getBoundingClientRect().width > 0)
      .map((c) => {
        const r = c.getBoundingClientRect();
        return {
          name: c.getAttribute("aria-label") ?? c.querySelector("h2, h3")?.textContent ?? c.className,
          x: r.x,
          right: r.right,
          y: r.y,
          bottom: r.bottom,
          width: r.width,
          span: getComputedStyle(c).gridColumnStart === "1" && getComputedStyle(c).gridColumnEnd === "-1",
          list: c.matches(".fd-panel-table, .fd-panel-cards") || !c.matches(".fd-panel, .fd-form-group"),
        };
      });
    return {
      x: b.x,
      right: b.right,
      width: b.width,
      gap: parseFloat(getComputedStyle(f).columnGap) || 0,
      rowGap: parseFloat(getComputedStyle(f).rowGap) || 0,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      parts,
      over: f.scrollWidth - f.clientWidth,
    };
  });
  expect(grid.parts.length, `${label}: the form has panels`).toBeGreaterThan(0);
  expect(grid.over, `${label}: no panel runs on beside the grid`).toBeLessThanOrEqual(1);
  expect(Math.abs(grid.x - area.x), `${label}: the grid starts at the form's edge`).toBeLessThanOrEqual(1);
  expect(Math.abs(grid.right - (area.x + area.width)), `${label}: the grid ends at the form's edge`).toBeLessThanOrEqual(1);
  const count = Math.max(1, Math.floor((grid.width + grid.gap) / (40 * grid.rem + grid.gap)));
  const track = (grid.width - (count - 1) * grid.gap) / count;
  const tracks: (typeof grid.parts)[] = [];
  let prev: (typeof grid.parts)[number] | null = null;
  for (const [i, p] of grid.parts.entries()) {
    expect(p.span, `${label}: ${p.name} ${p.list ? "takes" : "does not take"} the whole row`).toBe(p.list);
    if (p.span) expect(Math.abs(p.width - grid.width), `${label}: ${p.name} across the grid is its whole width`).toBeLessThanOrEqual(1);
    else {
      // a panel that ends its row (the last, or one a whole-row part follows) takes the rest of that row: no track beside
      // it stands empty (a model's Advanced stood alone under the first of four tracks at 3440); any other is one track
      const ends = i === grid.parts.length - 1 || grid.parts[i + 1].list;
      if (ends) expect(Math.abs(p.right - grid.right), `${label}: ${p.name} ends its row: it takes the rest of the row to the grid's right edge`).toBeLessThanOrEqual(1);
      else expect(Math.abs(p.width - track), `${label}: ${p.name} is one track of ${count} in ${Math.round(grid.width)}px (${Math.round(track)}px each)`).toBeLessThanOrEqual(1);
      const at = (p.x - grid.x) / (track + grid.gap);
      expect(Math.abs(at - Math.round(at)) * (track + grid.gap), `${label}: ${p.name} stands on a track`).toBeLessThanOrEqual(1);
      const column = tracks.find((c) => Math.abs(c[0].x - p.x) <= 1);
      if (column) column.push(p);
      else tracks.push([p]);
    }
    if (prev) {
      const sameRow = !p.span && !prev.span && Math.abs(p.y - prev.y) <= 1;
      if (sameRow) {
        expect(Math.abs(p.x - (prev.right + grid.gap)), `${label}: ${p.name} right after ${prev.name} on its row`).toBeLessThanOrEqual(1);
        expect(Math.abs(p.bottom - prev.bottom), `${label}: ${p.name} ends level with ${prev.name}`).toBeLessThanOrEqual(1);
      } else {
        // a new row: under the last, from the left edge, and the row before it full unless a whole-row part ends or starts it
        expect(p.y, `${label}: ${p.name} on the row under ${prev.name}`).toBeGreaterThanOrEqual(prev.bottom + grid.rowGap - 1);
        expect(Math.abs(p.x - grid.x), `${label}: ${p.name} starts its row at the left edge`).toBeLessThanOrEqual(1);
        if (!p.span && !prev.span)
          expect(Math.abs(prev.right - grid.right), `${label}: the row of ${prev.name} is full before ${p.name} starts the next`).toBeLessThanOrEqual(1);
      }
    }
    prev = p;
  }
  tracks.sort((a, b) => a[0].x - b[0].x);
  for (const c of tracks) c.sort((a, b) => a.y - b.y);
  return tracks;
}

/** The panels of comparisons in `region` stand in the panel lanes (README.md, "Layout system": comparisons): as many columns
 *  as make each nearest what the widest comparison among them needs to stand its cells on one line, 40rem at least and never
 *  more than there are panels, sharing the width evenly; each panel whole in one column, as wide as it, read down the first
 *  column and on in the next, the columns starting level; every comparison spanning its panel, on one line where its lane
 *  holds the need. Returns the columns, each its panels from the top. */
export async function panelLanes(region: Locator, label: string) {
  const lanes = await region.evaluate((el) => {
    const f = el.querySelector<HTMLElement>(".fd-lanes")!;
    const b = f.getBoundingClientRect();
    const panels = [...f.children].map((c) => {
      const r = c.getBoundingClientRect();
      const wraps = [...c.querySelectorAll<HTMLElement>(".fd-table-wrap")].filter((w) => w.clientWidth > 0);
      return {
        name: c.querySelector("h2, h3")?.textContent ?? c.className,
        x: r.x,
        y: r.y,
        bottom: r.bottom,
        width: r.width,
        // what its comparisons need to stand on one line, with the panel's sides (Table measures it); a table not measured
        // on one line, or wrapping, says so
        needs: wraps.map((w) => (w.dataset.need ? parseFloat(w.dataset.need) + r.width - w.clientWidth : 0)),
        tight: wraps.filter((w) => w.matches("[data-tight], [data-crowded]")).length,
        spans: wraps.map((w) => w.querySelector("table")!.getBoundingClientRect().width - w.clientWidth),
      };
    });
    return {
      x: b.x,
      width: b.width,
      gap: parseFloat(getComputedStyle(f).columnGap) || 0,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      panels,
      over: f.scrollWidth - f.clientWidth,
    };
  });
  const { panels, gap } = lanes;
  expect(panels.length, `${label}: the lanes hold panels`).toBeGreaterThan(0);
  expect(lanes.over, `${label}: no panel runs on beside the lanes`).toBeLessThanOrEqual(1);
  const need = Math.max(40 * lanes.rem, ...panels.flatMap((p) => p.needs));
  // the most lanes that each still hold the need and 40rem, one where none does (lanes nearest the need, narrower too,
  // wrapped the values they compare: at 1920 two lanes of 818px stood a comparison that needs 1092px on three lines)
  const width = (n: number) => (lanes.width - (n - 1) * gap) / n;
  let count = 1;
  for (let n = 2; n <= panels.length && width(n) >= 40 * lanes.rem && Math.floor(width(n)) >= Math.ceil(need); n++) count = n;
  const lane = width(count);
  for (const p of panels) {
    // a table spans its panel, wider only where it scrolls in it; where the lanes stand side by side every comparison is
    // measured, and no wider than its panel; on one line where its lane holds what it needs (narrower than that its long
    // values wrap; one lane is the whole place: a table wraps or scrolls in it as anywhere)
    for (const o of p.spans) expect(o, `${label}: ${p.name}'s table spans its panel`).toBeGreaterThanOrEqual(-1);
    if (count > 1) {
      if (lane >= need - 1) expect(p.tight, `${label}: ${p.name}'s comparisons stand on one line`).toBe(0);
      for (const n of p.needs) expect(n, `${label}: ${p.name} is measured`).toBeGreaterThan(0);
      for (const o of p.spans) expect(o, `${label}: ${p.name}'s table is no wider than its panel`).toBeLessThanOrEqual(1);
    }
  }
  const columns: (typeof panels)[] = [];
  let prev: (typeof panels)[number] | null = null;
  for (const p of panels) {
    expect(Math.abs(p.width - lane), `${label}: ${p.name} is one lane of ${count} in ${Math.round(lanes.width)}px (${Math.round(lane)}px each, ${Math.round(need)}px needed)`).toBeLessThanOrEqual(1);
    const at = (p.x - lanes.x) / (lane + gap);
    expect(Math.abs(at - Math.round(at)) * (lane + gap), `${label}: ${p.name} stands in a lane`).toBeLessThanOrEqual(1);
    if (prev) {
      // down the lane, or on at the top of the next
      if (Math.abs(p.x - prev.x) <= 1) expect(p.y, `${label}: ${p.name} under ${prev.name}`).toBeGreaterThanOrEqual(prev.bottom + gap - 1);
      else expect(p.x, `${label}: ${p.name} in the lane after ${prev.name}'s`).toBeGreaterThan(prev.x);
    }
    const column = columns.find((c) => Math.abs(c[0].x - p.x) <= 1);
    if (column) column.push(p);
    else columns.push([p]);
    prev = p;
  }
  for (const c of columns) expect(Math.abs(c[0].y - columns[0][0].y), `${label}: the lane of ${c[0].name} starts level with the first`).toBeLessThanOrEqual(1);
  if (count > 1) expect(columns.length, `${label}: the panels share the lanes`).toBeGreaterThan(1);
  return columns;
}

/** The page never scrolls sideways. */
export async function noSideScroll(page: Page) {
  const { scroll, client, panes } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    // a pane scrolls up and down only: nothing in it is wider than it (a table or a code block that is scrolls inside itself)
    panes: [...document.querySelectorAll<HTMLElement>("main, .fd-pane-scroll")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map(
        (el) =>
          `${el.tagName.toLowerCase()}.${el.className}: ${el.scrollWidth} > ${el.clientWidth}`,
      ),
  }));
  expect(scroll).toBeLessThanOrEqual(client);
  expect(panes, "no pane scrolls sideways").toEqual([]);
}

/** One scroller names the page's scroll timeline, which the page head compacts on (README.md, "Columns"). */
export async function onePageTimeline(page: Page) {
  const named = await page.evaluate(
    () =>
      [...document.querySelectorAll("*")].filter((el) =>
        getComputedStyle(el)
          .getPropertyValue("scroll-timeline-name")
          .includes("--fd-page"),
      ).length,
  );
  expect(named).toBe(1);
}

/** No text the page draws is smaller than the type floor, 15px (README.md, "Type"). */
export async function typeFloor(page: Page) {
  const small = await page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (
        !el ||
        !node.textContent?.trim() ||
        el.closest("[aria-hidden='true'], .fd-sr, svg")
      )
        continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      // a size of 0 draws no text: a heading kept for its box (the text's column in line mode) whose name the rows do not need
      if (size > 0 && size < 15 && el.getClientRects().length)
        found.push(`${size}px: ${node.textContent.trim().slice(0, 40)}`);
    }
    return found;
  });
  expect(small).toEqual([]);
}

/** Every column of the page's tables keeps the room it asks for (its `room`, or a time's, a status's or a source's), which a
 *  table gives where its place holds the rooms of all its columns (README.md, "Records"). Call it where that holds. */
export async function roomsKept(page: Page) {
  const short = await page
    .locator("main table.fd-table thead th")
    .evaluateAll((ths) =>
      ths.flatMap((th) => {
        const room = getComputedStyle(th)
          .getPropertyValue("--fd-th-room")
          .trim();
        if (!room || !th.getClientRects().length) return [];
        const px = room.endsWith("rem")
          ? parseFloat(room) * 16
          : parseFloat(room);
        const width = th.getBoundingClientRect().width;
        return width + 0.5 < px
          ? [`${th.textContent}: ${Math.round(width)}px of ${px}px`]
          : [];
      }),
    );
  expect(short, "every column keeps its room").toEqual([]);
}

/** The dots of every line of parts (kit `Parts`) in the window: a dot shows only between two parts on one line, never at a
 *  line's start or end, and the dots stand at the parts' ends exactly where the line stands right. A dot is seen where a
 *  hit test at its middle finds it (the hidden strip of the line is clipped); each line is first brought to the middle of
 *  the window, so the page's own bars (a phone's bottom bar, a sticky head) never stand over it. Returns how many it saw
 *  of each. */
export async function partsDots(page: Page) {
  await page.mouse.move(0, 0);
  const seen = await page.locator(".fd-parts").evaluateAll((lines) => {
    const out = { between: 0, hidden: 0, wrapped: 0, wrong: [] as string[] };
    let covered = "";
    const seenAt = (x: number, y: number, el: Element) => {
      const hit = document.elementFromPoint(x, y);
      covered = hit
        ? `${hit.tagName.toLowerCase()}.${[...hit.classList].join(".")}`
        : "nothing";
      return !!hit && (hit === el || el.contains(hit));
    };
    for (const line of lines) {
      const style = getComputedStyle(line);
      if (style.display !== "inline-block") continue; // a line cut with an ellipsis runs on as text
      line.scrollIntoView({ block: "center", inline: "nearest" });
      const box = line.getBoundingClientRect();
      if (
        box.top < 0 ||
        box.bottom > innerHeight ||
        box.left < 0 ||
        box.right > innerWidth ||
        !box.height
      )
        continue;
      const parts = [...line.children] as HTMLElement[];
      if (parts.length < 2) continue;
      const tops = parts.map((p) => Math.round(p.getBoundingClientRect().top));
      if (new Set(tops).size > 1) out.wrapped++;
      const sep =
        parseFloat(style.getPropertyValue("--fd-sep")) *
        parseFloat(getComputedStyle(document.documentElement).fontSize);
      const atEnd =
        getComputedStyle(parts[1].querySelector(":scope > .fd-parts-sep")!)
          .display === "none";
      if (atEnd !== ["right", "end"].includes(style.textAlign))
        out.wrong.push(
          `${line.textContent}: its dots stand at its parts' ${atEnd ? "ends" : "starts"}, its text ${style.textAlign}`,
        );
      parts.forEach((part, i) => {
        const name = `${line.textContent} [${part.textContent}]`;
        if (!atEnd) {
          if (i === 0) return;
          const startsLine = tops[i] !== tops[i - 1];
          const dot = part.querySelector(":scope > .fd-parts-sep")!;
          const range = document.createRange();
          range.selectNodeContents(dot);
          const g = range.getBoundingClientRect();
          const shown = seenAt(
            (g.left + g.right) / 2,
            (g.top + g.bottom) / 2,
            dot,
          );
          if (startsLine && shown)
            out.wrong.push(`${name}: a dot starts its line`);
          if (!startsLine && !shown)
            out.wrong.push(
              `${name}: the dot between two parts on one line is hidden (under ${covered})`,
            );
          if (startsLine) out.hidden++;
          else out.between++;
        } else {
          if (i === parts.length - 1) return;
          const endsLine = tops[i] !== tops[i + 1];
          const r = part.getBoundingClientRect();
          const lh = parseFloat(getComputedStyle(part).lineHeight) || 20;
          if (getComputedStyle(part, "::after").content !== '"·"')
            out.wrong.push(`${name}: no dot after the part`);
          const shown = seenAt(r.right - sep / 2, r.bottom - lh / 2, part);
          if (endsLine && shown) out.wrong.push(`${name}: a dot ends its line`);
          if (!endsLine && !shown)
            out.wrong.push(
              `${name}: the dot between two parts on one line is hidden (under ${covered})`,
            );
          if (endsLine) out.hidden++;
          else out.between++;
        }
      });
    }
    return out;
  });
  expect(
    seen.wrong,
    "no line of parts starts or ends with a dot, none loses one between its parts",
  ).toEqual([]);
  return seen;
}

/** How many lines each element `selector` finds takes: the tops of its parts (`.fd-whole`) or of its line boxes. */
export const linesOf = (where: Locator, selector: string) =>
  where.locator(selector).evaluateAll((els) =>
    els.map((el) => {
      const parts = el.querySelectorAll(".fd-whole");
      const rects = parts.length
        ? [...parts].map((p) => p.getBoundingClientRect())
        : [...el.getClientRects()];
      return new Set(rects.map((r) => Math.round(r.top))).size;
    }),
  );

/** A table whose rows are two lines (`data-crowded="line"`, README.md "Records"): in every row of things each fact stands in
 *  its column, under its name and as wide, on the row's first line, and the text stands under the facts across the row. */
export async function twoLineRows(wrap: Locator) {
  await expect(wrap, "two lines a row").toHaveAttribute("data-crowded", "line");
  const seen = await wrap.evaluate((w) => {
    const table = w.querySelector(":scope > table")!;
    const r = (el: Element) => el.getBoundingClientRect();
    const heads = [
      ...table.querySelectorAll(":scope > thead > tr > th"),
    ].filter((th) => !th.hasAttribute("data-text"));
    const wrong: string[] = [];
    let rows = 0;
    for (const row of table.querySelectorAll(
      // a closed group's rows (GroupRows) are folded out of sight: no facts to stand anywhere
      ":scope > tbody > tr:not(.fd-group, .fd-folded)",
    )) {
      rows++;
      const facts = [...row.querySelectorAll(":scope > td:not(.fd-fill)")];
      const texts = [...row.querySelectorAll(":scope > td.fd-fill")];
      if (facts.length !== heads.length)
        wrong.push(`${facts.length} facts under ${heads.length} names`);
      facts.forEach((td, i) => {
        const a = r(td);
        const b = heads[i] ? r(heads[i]) : null;
        if (b && (Math.abs(a.x - b.x) > 1 || Math.abs(a.width - b.width) > 1))
          wrong.push(
            `${heads[i].textContent}: ${Math.round(a.x)}+${Math.round(a.width)} under ${Math.round(b.x)}+${Math.round(b.width)}`,
          );
      });
      const foot = Math.max(...facts.map((td) => r(td).bottom));
      for (const td of texts) {
        if (r(td).top < foot - 1)
          wrong.push(
            `the text starts at ${Math.round(r(td).top)}, above the facts' foot ${Math.round(foot)}`,
          );
        if (r(td).width < r(table).width - 1)
          wrong.push(
            `the text is ${Math.round(r(td).width)} of the row's ${Math.round(r(table).width)}`,
          );
        // the text's words start where the first fact's words start (the row's gutter, not a cell's: it stood 6px left)
        const inner = (el: Element) => r(el).x + parseFloat(getComputedStyle(el).paddingLeft);
        if (facts[0] && Math.abs(inner(td) - inner(facts[0])) > 1)
          wrong.push(
            `the text starts at ${Math.round(inner(td))}, the first fact at ${Math.round(inner(facts[0]))}`,
          );
      }
    }
    return { rows, wrong, over: w.scrollWidth - w.clientWidth };
  });
  expect(seen.rows, "rows of things").toBeGreaterThan(0);
  expect(
    seen.wrong,
    "every fact under its name, the text under the facts across the row",
  ).toEqual([]);
  expect(seen.over, "the table is inside its place").toBeLessThanOrEqual(1);
}
