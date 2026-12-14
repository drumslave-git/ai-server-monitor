// The page head on the narrowest windows (320 and 390 px): a head with a description keeps it across the head's
// width (the buttons do not squeeze it into a narrow column), its buttons take two rows at most (they do not stack
// one per line; two or more are the menu "more actions" opens) and it stays compact, also with a filter set (the
// filters button joins the head's buttons). A fixed-width spec: it sets its own window widths, so it runs in the two
// fixed-width projects (dark and light) only.
import { http, HttpResponse } from "msw";
import { makeRule } from "../mocks/fixtures/rules";
import { expect, test } from "./fixtures";

const WIDTHS = [320, 390];

/** The title's text against its box: cut (wider than its box, an ellipsis, or taller than a box that hides what overflows
 *  it: with its line-height of 0.88 the letters always stand a little taller than their lines, which a visible overflow
 *  shows whole), and each word's lines (a word on two lines is a word broken inside itself). */
const titleShape = (h1: Element) => {
  const text = h1.firstChild!;
  const words: { word: string; lines: number }[] = [];
  for (const m of (text.textContent ?? "").matchAll(/\S+/g)) {
    const range = document.createRange();
    range.setStart(text, m.index!);
    range.setEnd(text, m.index! + m[0].length);
    words.push({ word: m[0], lines: new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size });
  }
  const style = getComputedStyle(h1);
  return {
    cut:
      h1.scrollWidth > h1.clientWidth + 1 ||
      (style.overflowY !== "visible" && h1.scrollHeight > h1.clientHeight + 1) ||
      style.textOverflow === "ellipsis",
    broken: words.filter((w) => w.lines > 1).map((w) => w.word),
    lines: Math.round(h1.getBoundingClientRect().height / (parseFloat(style.fontSize) * 0.88)),
  };
};
/** Whether the head's line holds side by side what stands in it with the title at its least width (its longest word):
 *  the way back, the title and the buttons. Where it does not (a summary's form at 320 px: "← Example daily", "EDIT" and
 *  two buttons), the buttons take a row of their own under the title, and the title is neither cut nor broken inside a
 *  word (lane 6 review, round 2). */
const roomBeside = (line: Element) => {
  const parts = [...line.children].filter((el) => el.getClientRects().length > 0) as HTMLElement[];
  const widths = parts.map((el) => {
    const cs = getComputedStyle(el);
    const margins = parseFloat(cs.marginLeft) + parseFloat(cs.marginRight);
    if (!el.querySelector("h1") && el.tagName !== "H1") return el.getBoundingClientRect().width + margins;
    const saved = el.style.cssText;
    el.style.flex = "none";
    el.style.width = "min-content";
    const least = el.getBoundingClientRect().width;
    el.style.cssText = saved;
    return least + margins;
  });
  const cs = getComputedStyle(line);
  const room = line.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  return widths.reduce((a, b) => a + b, 0) + parseFloat(cs.columnGap) * (parts.length - 1) <= room + 0.5;
};
const PAGES = ["#/jobs", "#/jobs?kind=check", "#/benchmarks", "#/memory", "#/approvals", "#/mcp", "#/settings", "#/chat"];
const MIN_NOTE_SHARE = 0.8; // the description's width as a share of the head's
// the tallest a head may be, px: Jobs at 320 px measured 254 when its three labelled buttons stood as one group on two rows
// of their own, with its title and its description, the longest, on three lines (on a phone they are now the menu "more
// actions" opens, beside the title). Scrolling, it turns compact: the description goes and the padding tightens
const MAX_HEAD = 260;

for (const width of WIDTHS) {
  for (const hash of PAGES) {
    test(`${hash} at ${width} px: the description spans the head, the head stays low`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      const head = page.locator("header.fd-head").first();
      const box = await head.evaluate((el) => {
        const note = el.querySelector(".fd-head-note");
        const rows = new Set([...el.querySelectorAll(".fd-head-actions > *, .fd-head-acts > *")].map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => Math.round(r.top)));
        return { height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width, note: note ? note.getBoundingClientRect().width : null, rows: rows.size };
      });
      expect(box.rows, "rows of the head's buttons").toBeLessThanOrEqual(2);
      if (box.note !== null) expect(box.note / box.width, "the description's share of the head").toBeGreaterThanOrEqual(MIN_NOTE_SHARE);
      expect(box.height, "the head's height").toBeLessThanOrEqual(MAX_HEAD);
    });
  }
}

// On a phone the page's main action (a check's or a rule's save, a list's new check) stands beside the title, its icon
// alone, one tap, and a head's two or more other buttons are a menu: one square "more actions" button stands beside it, and
// its menu holds every other button (a check's delete, run and discard) one height with it, each with its icon and word,
// under the button and inside the page's edge at both sides (a check's menu, as wide as the window allows, touched its
// left edge); a long name ("Run Disk usage alone, without Example daily", a check in a summary) wraps inside its item,
// which grows by its lines; while the menu is open the main action stays where it stood; choosing one shuts the menu, and
// so do Escape and a tap outside. (A note's head on a phone has no buttons: the note's own edit and delete are in its
// pane's head.)
for (const width of WIDTHS)
  for (const hash of ["#/jobs/script:disk", "#/jobs/test:disk", "#/jobs", "#/jobs/daily/edit", "#/rules/99"])
    test(`${hash} at ${width} px: the main action beside the title, the other buttons a menu of one height`, async ({ page, network }) => {
      network.use(http.get("/api/rules/:id", () => HttpResponse.json(makeRule({ id: 99, name: "Battery below half" }))));
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      const more = head.getByRole("button", { name: "more actions" });
      const button = (await more.boundingBox())!;
      const title = (await head.locator("h1").boundingBox())!;
      const main = head.locator(".fd-head-acts > .fd-btn-head-main");
      await expect(main).toBeVisible();
      const mainBox = (await main.boundingBox())!;
      const edge = await page.locator("main.fd-main, .fd-main").first().evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
      expect(Math.abs(button.width - button.height), "more actions is square").toBeLessThanOrEqual(0.5);
      if (await head.locator(".fd-head-line").evaluate(roomBeside)) {
        expect(button.y, "more actions beside the title").toBeLessThan(title.y + title.height);
        expect(mainBox.y, "the main action beside the title").toBeLessThan(title.y + title.height);
        expect(title.x + title.width, "the title before the main action").toBeLessThanOrEqual(mainBox.x);
      } else {
        // no room beside the title's longest word: the buttons on a row of their own under it, at the line's end
        const line = (await head.locator(".fd-head-line").boundingBox())!;
        expect(button.y, "more actions under the title").toBeGreaterThanOrEqual(title.y + title.height - 1);
        expect(mainBox.y, "the main action under the title").toBeGreaterThanOrEqual(title.y + title.height - 1);
        expect(Math.abs(button.x + button.width - (line.x + line.width)), "more actions at the line's end").toBeLessThanOrEqual(0.5);
        expect(await head.locator("h1").evaluate(titleShape), "the title whole, broken only between its words").toMatchObject({ cut: false, broken: [] });
      }
      expect(Math.abs(mainBox.width - button.width), "the main action is its icon, as wide as more actions").toBeLessThanOrEqual(0.5);
      expect(mainBox.x + mainBox.width, "the main action before more actions").toBeLessThanOrEqual(button.x);
      expect(
        await head.locator(".fd-head-acts > .fd-btn:not(.fd-btn-head-main)").evaluateAll((els) => els.filter((b) => b.getClientRects().length).length),
        "the other buttons are in the menu",
      ).toBe(0);
      await more.click();
      const menu = page.locator(".fd-head-acts:popover-open");
      await expect(menu).toBeVisible();
      // the main action and more actions stand where they stood
      const openMain = (await main.boundingBox())!;
      const openMore = (await more.boundingBox())!;
      for (const [k, v] of Object.entries({ x: openMain.x - mainBox.x, y: openMain.y - mainBox.y, w: openMain.width - mainBox.width, h: openMain.height - mainBox.height }))
        expect(Math.abs(v), `the main action's ${k} with the menu open`).toBeLessThanOrEqual(0.5);
      for (const [k, v] of Object.entries({ x: openMore.x - button.x, y: openMore.y - button.y }))
        expect(Math.abs(v), `more actions' ${k} with the menu open`).toBeLessThanOrEqual(0.5);
      const list = (await menu.boundingBox())!;
      // the menu's own padding and border on each side, as the browser lays them out
      const inset = await menu.evaluate((el) => {
        const cs = getComputedStyle(el);
        return parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth);
      });
      expect(list.y, "the menu under its button").toBeGreaterThanOrEqual(button.y + button.height - 1);
      expect(list.x, `the menu keeps the page's edge (${edge}px) at its start`).toBeGreaterThanOrEqual(edge - 0.5);
      expect(list.x + list.width, "the menu ends under its button").toBeLessThanOrEqual(button.x + button.width + 0.5);
      expect(list.x + list.width, "the menu inside the window").toBeLessThanOrEqual(width - edge + 0.5);
      const buttons = await menu.locator(":scope > .fd-btn:not(.fd-btn-head-main)").evaluateAll((els) => {
        const boxes = els.map((b) => b.getBoundingClientRect().toJSON());
        // each item's lines: its text's height over one line's (its least height off, then its text on one line)
        const probe = document.createElement("style");
        probe.textContent = ".fd-head-acts .fd-btn { min-height: 0 !important; }";
        document.head.append(probe);
        const tall = els.map((b) => b.getBoundingClientRect().height);
        probe.textContent += ".fd-head-acts .fd-btn, .fd-head-acts .fd-btn * { white-space: nowrap !important; }";
        const one = els.map((b) => b.getBoundingClientRect().height);
        probe.remove();
        return els.map((b, i) => {
          const cs = getComputedStyle(b);
          const chrome = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
          return {
            name: b.getAttribute("aria-label") ?? b.textContent ?? "",
            text: getComputedStyle(b, "::after").content,
            words: (b as HTMLElement).innerText,
            lines: Math.round((tall[i] - chrome) / (one[i] - chrome)),
            ...boxes[i],
          };
        });
      });
      expect(buttons.length, "the menu holds the head's other buttons").toBeGreaterThan(1);
      for (const b of buttons) {
        // on one line as tall as more actions; a name too long for the menu wraps inside its item, which grows by its lines
        if (b.lines === 1) expect(Math.abs(b.height - button.height), `${b.name} is ${b.height}px tall, more actions ${button.height}px`).toBeLessThanOrEqual(0.5);
        else expect(b.height, `${b.name} on ${b.lines} lines is taller than more actions`).toBeGreaterThan(button.height);
        if (/alone, without/.test(b.name)) expect(b.lines, `${b.name} wraps inside the menu`).toBeGreaterThan(1);
        expect(b.x, `${b.name} inside the page's edge`).toBeGreaterThanOrEqual(edge - 0.5);
        expect(b.x + b.width, `${b.name} inside the window`).toBeLessThanOrEqual(width);
        // a labelled button shows its word, an icon button its name after its icon
        expect(b.words.trim() || b.text.replace(/"/g, ""), `${b.name} says what it does`).toBeTruthy();
        expect(Math.abs(b.width - (list.width - 2 * inset)), `${b.name} spans the menu`).toBeLessThanOrEqual(1);
      }
      // the main action is not one of the menu's items: it covers none of them
      for (const b of buttons)
        expect(openMain.y + openMain.height <= b.y || openMain.y >= b.y + b.height || openMain.x + openMain.width <= b.x, `the main action clear of ${b.name}`).toBe(true);
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(more).toBeFocused();
      await more.click();
      await expect(menu).toBeVisible();
      await head.locator("h1").click();
      await expect(menu).toHaveCount(0);
    });

// A head whose other buttons are one has no menu: the main action and that button stand beside the title as they are (a
// summary's edit and run, a benchmark run's new run and compare results)
for (const hash of ["#/jobs/daily", "#/benchmarks/7", "#/settings/llm"])
  test(`${hash} at 390 px: the main action and one other button beside the title, no menu`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/${hash}`);
    const head = page.locator("header.fd-head").first();
    await expect(head.locator("h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(head.getByRole("button", { name: "more actions" })).toBeHidden();
    const title = (await head.locator("h1").boundingBox())!;
    const shown = await head.locator(".fd-head-acts > .fd-btn").evaluateAll((els) =>
      els.filter((b) => b.getClientRects().length).map((b) => ({ main: b.classList.contains("fd-btn-head-main"), ...b.getBoundingClientRect().toJSON() })),
    );
    expect(shown.length, "the main action and one other").toBe(2);
    expect(shown.filter((b) => b.main).length, "one main action").toBe(1);
    for (const b of shown) expect(b.y, "beside the title").toBeLessThan(title.y + title.height);
  });

// Save is one tap on a phone, and says it is at work where it stands: its icon blinks while it saves (aria-busy), and
// its word "saving…" is its name (it was in the menu: two taps, and "saving…" went out of view as the menu shut)
test("a phone's save is one tap and stays in view at work", async ({ page, network }) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  network.use(
    http.put("/api/settings", async ({ request }) => {
      await held;
      return HttpResponse.json({ values: await request.json() });
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/settings/llm");
  await page.getByLabel(/^model/).first().selectOption("test-worker");
  const head = page.locator("header.fd-head").first();
  const save = head.getByRole("button", { name: "save" });
  await expect(save).toBeVisible();
  await save.click();
  const busy = head.getByRole("button", { name: "saving…" });
  await expect(busy).toBeVisible();
  await expect(busy).toHaveAttribute("aria-busy", "true");
  const title = (await head.locator("h1").boundingBox())!;
  expect((await busy.boundingBox())!.y, "at work beside the title").toBeLessThan(title.y + title.height);
  expect(await busy.locator(":scope > .fd-icon").evaluate((el) => getComputedStyle(el).animationName), "its icon blinks").toBe("fd-blink");
  release();
  // done: the button is not busy any more (kit Button busy: no aria-busy, no aria-disabled once it is not at work)
  const done = head.getByRole("button", { name: "save" });
  await expect(done).not.toHaveAttribute("aria-busy");
  await expect(done).not.toHaveAttribute("aria-disabled");
});

// Choosing a button of the menu shuts it, also where the page keeps its head: gallery on the list of jobs opens the
// gallery under the same head, which stayed with its menu open over it.
test("a button chosen in a phone's head menu shuts the menu", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/jobs");
  const head = page.locator("header.fd-head").first();
  await expect(head.locator("h1")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await head.getByRole("button", { name: "more actions" }).click();
  const menu = page.locator(".fd-head-acts:popover-open");
  await menu.getByRole("link", { name: "gallery", exact: true }).click();
  await expect(page).toHaveURL(/view=gallery/);
  await expect(menu).toHaveCount(0);
});

// A rule's long name on a phone shows whole in the head: the title takes the line beside the way back, its save and the menu
// button, and wraps there between its words (cut at its end on one line it read "BATTERY LOW AND DI…": lane 6 review, round 2).
// Its first words "Battery below half" stand on its first line (beside a rule's three buttons it was "BATTE…").
test("a rule's long name at 390 px shows whole, wrapped between its words, its save beside it", async ({ page, network }) => {
  const name = "Battery below half while discharging on the upstairs UPS during the night, with the router and the NAS on it";
  network.use(http.get("/api/rules/:id", () => HttpResponse.json(makeRule({ id: 99, name }))));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/rules/99");
  const h1 = page.locator("header.fd-head h1");
  await expect(h1).toHaveText(name);
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  const m = await h1.evaluate((el) => {
    const probe = document.createElement("span");
    probe.textContent = "Battery below half…";
    probe.style.cssText = "position:absolute;white-space:nowrap;visibility:hidden";
    el.append(probe);
    const words = probe.getBoundingClientRect().width;
    probe.remove();
    return { words, room: el.clientWidth };
  });
  expect(m.room, `the title has ${m.room}px for "Battery below half…" (${Math.round(m.words)}px)`).toBeGreaterThanOrEqual(m.words);
  const shape = await h1.evaluate(titleShape);
  expect(shape.cut, "the long name is not cut").toBe(false);
  expect(shape.broken, "no word broken inside itself").toEqual([]);
  expect(shape.lines, "the long name wraps onto more lines").toBeGreaterThan(1);
  expect(await page.locator("header.fd-head").getByRole("button", { name: "more actions" }).isVisible(), "the rule's other buttons are the menu").toBe(true);
  const save = page.locator("header.fd-head").getByRole("button", { name: "save" });
  await expect(save, "the rule's save beside its name").toBeVisible();
  expect((await save.boundingBox())!.y, "save on the title's line").toBeLessThan((await h1.boundingBox())!.y + (await h1.boundingBox())!.height);
});

// A summary's form on a phone: the way back names the summary, the title says it is its form ("Edit") and reads whole
// beside the way back, its save and the menu button (with the name in both, "Edit Example daily" was cut to "EDIT EXAM…";
// "Edit summary" was 15px too long).
test("a summary's form at 390 px reads its title whole", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/jobs/daily/edit");
  const head = page.locator("header.fd-head");
  const h1 = head.locator("h1");
  // the line shows "Edit"; the heading is read out with the summary's name (PageHeader subject, a visually hidden part)
  await expect(h1).toHaveAttribute("title", "Edit");
  await expect(h1).toHaveAccessibleName("Edit Example daily");
  await expect(h1.locator(".fd-sr")).toHaveText("Example daily");
  await expect(head.getByRole("link", { name: "← Example daily" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
  expect(await h1.evaluate((el) => el.scrollWidth - el.clientWidth), "the title is not cut").toBeLessThanOrEqual(0);
  const save = head.getByRole("button", { name: "save" });
  await expect(save, "the summary's save beside its title").toBeVisible();
  expect((await save.boundingBox())!.y, "save on the title's line").toBeLessThan((await h1.boundingBox())!.y + (await h1.boundingBox())!.height);
});

// A title longer than its line (a job's, a run's or a rule's name over a back link) stands inside the head, never past its
// left edge, where the start of it would be cut off: on a phone it stands beside the buttons, whole, wrapping between its
// words, never inside one (cut at its end on one line, "Battery low and discharging" read "BATTERY LOW AND DI…" at 390)
for (const width of WIDTHS)
  for (const hash of ["#/jobs/script:disk", "#/jobs/script:disk/edit", "#/benchmarks/new", "#/jobs/daily", "#/rules/1", ...PAGES])
    test(`${hash} at ${width} px: the title stands inside the head, whole, broken only between its words`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      const t = await head.evaluate((el) => {
        const h1 = el.querySelector("h1")!;
        const [a, b] = [el.getBoundingClientRect(), h1.getBoundingClientRect()];
        const style = getComputedStyle(h1);
        return { headLeft: a.left, headRight: a.right, left: b.left, right: b.right, wrap: style.whiteSpace };
      });
      expect(t.left, "the title starts inside the head").toBeGreaterThanOrEqual(t.headLeft - 1);
      expect(t.right, "the title ends inside the head").toBeLessThanOrEqual(t.headRight + 1);
      expect(t.wrap, "the title wraps").not.toBe("nowrap");
      const shape = await head.locator("h1").evaluate(titleShape);
      expect(shape.cut, "the title is whole, not cut").toBe(false);
      expect(shape.broken, "no word broken inside itself").toEqual([]);
    });

// A check's head where main is narrower than L (a window of 1024 or 1280: main holds 756 and 1012px) is a tablet's: the
// title at 2.5rem, delete and discard their icons alone, save its icon and word. Its long title stood squeezed to 263px
// beside three labelled buttons there, three lines, the head 219px of 800. The title stays one line from 1024 up (two at
// 768, beside the same buttons) and the head stays low; from L (1440) the buttons say their words again.
const CHECK_HEADS = [
  { width: 768, height: 1024, lines: 2, most: 150 },
  { width: 1024, height: 800, lines: 1, most: 125 },
  { width: 1280, height: 800, lines: 1, most: 125 },
  { width: 1440, height: 900, lines: 1, most: 130 },
];
for (const { width, height, lines, most } of CHECK_HEADS)
  test(`#/jobs/script:disk at ${width} px: the title keeps its room beside the head's buttons`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#/jobs/script:disk");
    const head = page.locator("header.fd-head").first();
    await expect(head.locator("h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => document.fonts.ready);
    const m = await head.evaluate((el) => {
      const h1 = el.querySelector("h1")!.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(el.querySelector("h1")!).fontSize) * 0.88;
      const actions = el.querySelector(".fd-head-actions")!.getBoundingClientRect();
      return {
        height: el.getBoundingClientRect().height,
        lines: Math.round(h1.height / line),
        beside: actions.top < h1.bottom,
        side: [...el.querySelectorAll(".fd-head-actions .fd-btn-head")].map((b) => ({ name: b.textContent, width: b.getBoundingClientRect().width })),
      };
    });
    expect(m.beside, "the buttons beside the title").toBe(true);
    expect(m.lines, "the title's lines").toBeLessThanOrEqual(lines);
    expect(m.height, "the head's height").toBeLessThanOrEqual(most);
    expect(m.side.length, "delete and discard").toBeGreaterThanOrEqual(2);
    for (const b of m.side)
      if (width < 1292) expect(b.width, `${b.name} is its icon alone`).toBeLessThanOrEqual(44.5);
      else expect(b.width, `${b.name} says its word`).toBeGreaterThan(60);
  });

// A refused save says so in the head on the button line where there is room, at the end of the title's room, left of the
// buttons, so the head does not grow (at 3440 "database is locked" stood under the buttons, a row of its own); where it
// does not fit beside the title (a phone) it drops under the title, in the title's column beside the buttons. A rule's
// editor and a check's page alike.
for (const { width, height, beside } of [
  { width: 3440, height: 1440, beside: true },
  { width: 390, height: 844, beside: false },
])
  for (const [what, hash, field] of [
    ["rule", "#/rules/1", "Battery low and discharging, renamed"],
    ["check", "#/jobs/test%3Adisk", "Disk usage, renamed"],
  ] as const)
    test(`a ${what}'s refused save at ${width} px: its error ${beside ? "on the button line, the head as low" : "under the title"}`, async ({ page, network }) => {
      network.use(
        http.patch("/api/rules/:id", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })),
        http.patch("/api/jobs/:slug", () => HttpResponse.json({ detail: "database is locked" }, { status: 500 })),
      );
      await page.setViewportSize({ width, height });
      await page.goto(`/${hash}`);
      const head = page.locator("header.fd-head").first();
      await expect(head.locator("h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("textbox", { name: /^name/ }).first().fill(field);
      const before = (await head.boundingBox())!.height;
      await head.getByRole("button", { name: "save" }).click();
      const status = head.locator(".fd-head-status");
      await expect(status).toContainText("database is locked");
      const m = await head.evaluate((el) => {
        const r = (s: string) => el.querySelector(s)!.getBoundingClientRect().toJSON() as DOMRect;
        const shown = [...el.querySelectorAll(".fd-head-acts > .fd-btn, .fd-head-more")].map((b) => b.getBoundingClientRect()).filter((b) => b.width > 0);
        const text = document.createRange();
        text.selectNodeContents(el.querySelector(".fd-head-status")!);
        // its lines: the tops of its pieces' boxes, grouped (the dot of a status stands a few pixels off its line's text)
        const tops = [...text.getClientRects()].filter((b) => b.width > 0 && b.height > 0).map((b) => b.top).sort((a, b) => a - b);
        return {
          head: el.getBoundingClientRect().height,
          title: r("h1"),
          status: r(".fd-head-status"),
          buttons: { left: Math.min(...shown.map((b) => b.left)), top: Math.min(...shown.map((b) => b.top)), bottom: Math.max(...shown.map((b) => b.bottom)) },
          lines: tops.filter((t, i) => i === 0 || t - tops[i - 1] > 8).length,
        };
      });
      if (beside) {
        expect(m.status.top, "the error on the button line").toBeGreaterThanOrEqual(m.buttons.top - 0.5);
        expect(m.status.bottom, "the error on the button line").toBeLessThanOrEqual(m.buttons.bottom + 0.5);
        expect(m.status.right, "the error left of the buttons").toBeLessThanOrEqual(m.buttons.left);
        expect(m.status.left, "the error after the title").toBeGreaterThanOrEqual(m.title.right);
        expect(m.lines, "the error on one line").toBe(1);
        expect(Math.abs(m.head - before), `the head ${m.head}px with the error, ${before}px before`).toBeLessThanOrEqual(0.5);
      } else {
        // under the title in the title's column, which the buttons leave it: beside them, never under them
        expect(m.status.top, "the error under the title").toBeGreaterThanOrEqual(m.title.bottom);
        expect(Math.abs(m.status.left - m.title.left), "the error at the title's start").toBeLessThanOrEqual(0.5);
        expect(m.status.right, "the error left of the buttons").toBeLessThanOrEqual(m.buttons.left);
      }
    });
