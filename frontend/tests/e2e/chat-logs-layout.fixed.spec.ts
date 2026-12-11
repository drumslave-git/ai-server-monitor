// Chat and Logs at the widths that broke: the conversations head is one 48px band, the call list's token header and
// purpose cell stay whole, its colour key starts its head, the tool name stands under "call #N", each timeline row is one line over its bar, the live toggle sits in the strip with no gap above it,
// the chat messages share one x, the thread and its composer fill their pane, a command's buttons stand at its
// frame's corner and beside its code, a command keeps its lines, and at 390 the head stands over the thread and a short
// thread fills the screen; a conversation opens at its end but never past its last question. Fixed-size: it sets its own window.
import { http, HttpResponse } from "msw";
import { diskSession } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";
import { partsDots } from "./layout-support";
import { expectNoSidewaysScroll } from "./polish-support";

const boxOf = async (loc: import("@playwright/test").Locator) => (await loc.first().boundingBox())!;

for (const width of [1280, 1920]) {
  test(`Chat at ${width}: the conversations head is one 48px band, the filter is in the list`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    const pane = page.getByRole("region", { name: "Conversations" });
    const head = await boxOf(pane.locator(".fd-panel-head"));
    expect(head.height, "the head is taller than one band").toBeLessThanOrEqual(49);
    const select = await boxOf(pane.getByRole("combobox", { name: "Channel" }));
    expect(select.y, "the filter stands in the head").toBeGreaterThanOrEqual(head.y + head.height - 1);
  });

  test(`Chat at ${width}: every message starts at one x`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    const xs = await page.locator(".fd-msg").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
    expect(new Set(xs).size, `messages start at ${xs.join(", ")}`).toBe(1);
  });

  test(`Logs at ${width}: the token header and the purpose cell do not wrap`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/logs/llm");
    await expect(page.getByRole("table").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const th = page.locator("thead th").filter({ hasText: "tokens" }).first();
    // the lines of its text, not the height of its cell: a cell is as tall as its row, and a name of parts in another column
    // ("prompt or answer · where it ran") may break between its parts where the text column is narrow
    const lines = await th.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines, "the tokens header stands on one line").toBe(1);
    // the purpose cell breaks only between its parts ("job", "1 tool call"), never inside one
    const broken = await page.locator("tbody tr td:nth-child(2) .fd-whole").evaluateAll((parts) =>
      parts
        .filter((p) => {
          const range = document.createRange();
          range.selectNodeContents(p);
          // the part's own text, not the dot before it (which stands out of the flow at the part's start)
          const dot = p.querySelector(":scope > .fd-parts-sep");
          if (dot) range.setStartAfter(dot);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
        })
        .map((p) => p.textContent),
    );
    expect(broken, "no part of a purpose breaks inside").toEqual([]);
  });
}

// The key of the number column's colours stands at the start of the list's head, over where the rows start, not at the
// band's far end (at 3440 it stood 2100px right of the tokens column it explains).
for (const width of [1280, 3440]) {
  test(`Logs at ${width}: the colour key starts the list's head, left of the tokens column's end`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/#/logs/llm");
    await expect(page.getByRole("table").first()).toBeVisible();
    const panel = page.locator(".fd-panel").filter({ has: page.getByRole("table") }).first();
    const head = await boxOf(panel.locator(".fd-panel-head"));
    const key = await boxOf(panel.locator(".fd-panel-head .fd-legend"));
    const tokens = await boxOf(panel.locator("thead th").filter({ hasText: "tokens" }));
    expect(key.x - head.x, "the key starts at the band's start (its padding)").toBeLessThanOrEqual(25);
    expect(key.x, "the key starts left of the tokens column's end").toBeLessThan(tokens.x + tokens.width);
  });
}

// On a phone a call's status stands in its time's cell, a gap after the time (at 390 "10:25:04" and the lamp touched).
test("Logs at 390: a call's status stands a gap after its time", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/logs/llm");
  const cell = page.locator("main tbody tr").first().locator("td").first();
  await expect(cell.locator(".fd-status")).toBeVisible();
  const time = await boxOf(cell.locator(".fd-stamp > *").last());
  const status = await boxOf(cell.locator(".fd-status"));
  expect(Math.abs(status.y + status.height / 2 - (time.y + time.height / 2)), "on the time's line").toBeLessThanOrEqual(6);
  expect(status.x - (time.x + time.width), "a gap after the time").toBeGreaterThanOrEqual(6);
});

// A link among the parts of a line (an answer's "trace · domains: …") is whole where its line holds it: the dot beside it
// is never paid for with the link's last letters ("tr…"), and a dot shows only between two parts on one line.
for (const width of [390, 1280, 1920]) {
  test(`Chat at ${width}: a link among the parts of a line is whole`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    const trace = page.getByRole("link", { name: "trace" });
    await expect(trace.first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const cut = await page.locator(".fd-parts > .fd-whole > .fd-entity-link .fd-entity-text").evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.textContent} ${el.scrollWidth} > ${el.clientWidth}`),
    );
    expect(cut, "no link among parts is cut").toEqual([]);
    // the link's part is one line
    const [link, part] = await Promise.all([boxOf(trace), boxOf(page.locator(".fd-parts > .fd-whole").filter({ has: trace }))]);
    expect(part.height, "the link's part is one line").toBeLessThanOrEqual(link.height + 1);
    await partsDots(page);
  });
}

// A wrapped line of parts neither ends nor starts with a dot: the token cell of a call ("first … · total …", which stands
// right) and its purpose line ("job · 1 tool call") at the widths where they wrap.
for (const width of [390, 768, 1024]) {
  test(`Logs at ${width}: a wrapped line of parts shows its dots only between parts`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/logs/llm");
    await expect(page.getByRole("table").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const seen = await partsDots(page);
    expect(seen.between + seen.hidden, "the page has dots to look at").toBeGreaterThan(0);
    await expectNoSidewaysScroll(page);
  });
}

// Beside the list the thread has the rest of the row; from XL the conversation's numbers stand right of it and reach
// main's right edge, below XL the thread does (the numbers open in a sheet). No reading column in the thread's middle.
for (const width of [1280, 1740, 1920, 3440]) {
  test(`Chat at ${width}: the thread fills the row beside the list, up to the numbers where they stand beside it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    const numbers = page.getByRole("region", { name: "Conversation numbers" });
    const list = await boxOf(page.getByRole("region", { name: "Conversations" }));
    const thread = await boxOf(page.locator(".fd-pane-thread"));
    const main = await boxOf(page.locator(".fd-main"));
    expect(thread.x, "the thread stands right of the list").toBeGreaterThan(list.x + list.width - 1);
    let right = thread;
    if (width >= 1740) {
      await expect(numbers).toBeVisible();
      right = await boxOf(numbers);
      expect(right.x, "the numbers stand right of the thread").toBeGreaterThan(thread.x + thread.width - 1);
      expect(thread.width, "the thread is the wider column").toBeGreaterThan(right.width);
    } else await expect(numbers).toBeHidden();
    expect(Math.abs(right.x + right.width - (main.x + main.width)), "the row reaches main's right edge (within its padding)").toBeLessThanOrEqual(56);
    // the messages and the composer fill the thread: no reading column in its middle
    const scroll = await boxOf(page.locator(".fd-pane-thread > .fd-pane-scroll > :not(.fd-sr)"));
    const composer = await boxOf(page.locator(".fd-pane-thread > .fd-pane-foot > *"));
    expect(scroll.width, "the messages take the thread's width").toBeGreaterThan(thread.width - 4);
    expect(composer.width, "the composer takes the thread's width (within its inset)").toBeGreaterThan(thread.width - 2 * 24 - 4);
  });
}

for (const width of [1280, 1920, 3440]) {
  test(`Chat at ${width}: a conversation's title in the list is whole, wrapping rather than cut`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    const title = page.getByRole("region", { name: "Conversations" }).locator(".fd-item-title").filter({ hasText: "Example disk usage" });
    await expect(title).toBeVisible();
    const cut = await title.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(cut, "the title is not cut with an ellipsis").toBe(false);
    expect(await title.evaluate((el) => getComputedStyle(el).whiteSpace), "the title wraps").not.toBe("nowrap");
  });

  test(`Chat at ${width}: the user's message starts where the assistant's does`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    const you = await boxOf(page.locator(".fd-msg-you").first());
    const answer = await boxOf(page.locator(".fd-msg:not(.fd-msg-you)").first());
    expect(Math.abs(you.x - answer.x), "one left edge").toBeLessThanOrEqual(1);
  });
}

test("Chat at 1280: a command's buttons stand at its frame's corner", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#/chat/s-disk");
  const commands = page.locator(".fd-command").filter({ has: page.locator(".fd-command-actions") });
  await expect(commands.first()).toBeVisible();
  const gaps = await commands.evaluateAll((els) =>
    els.map((el) => el.getBoundingClientRect().right - el.querySelector(".fd-command-actions")!.getBoundingClientRect().right),
  );
  expect(gaps.length).toBeGreaterThan(0);
  for (const gap of gaps) expect(gap, `the buttons stand ${gap}px from the frame's right edge`).toBeLessThanOrEqual(4);
});

test("Logs at 1280: the live toggle stands in the strip with no gap above it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#/logs/app");
  const toggle = page.getByRole("switch", { name: "Live" }).or(page.getByLabel("Live")).first();
  await expect(toggle).toBeVisible();
  const field = page.locator(".fd-field").filter({ has: toggle }).first();
  const gap = await field.evaluate((el) => {
    const above = el.previousElementSibling;
    return above ? el.getBoundingClientRect().top - above.getBoundingClientRect().bottom : 0;
  });
  expect(gap, "a gap stands above the live toggle").toBeLessThanOrEqual(16);
});

test("Logs call detail at 1280: the tool name stands at the x of 'call #N'", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#/logs/llm/3");
  // the timeline loads after the page: wait for both rows (the page head's title, "LLM call #3", is not one of them)
  const call = page.locator(".fd-entity-link").filter({ hasText: /^call #\d+$/ }).first();
  const tool = page.locator(".fd-btn-link").filter({ hasText: "test-server__check_host" }).first();
  await expect(call).toBeVisible();
  await expect(tool).toBeVisible();
  // where the icon and the first letter of each link start
  const starts = (el: Element) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && !text.textContent?.trim()) text = walker.nextNode();
    const range = document.createRange();
    range.selectNodeContents(text!);
    return { icon: el.querySelector(".fd-icon")!.getBoundingClientRect().x, text: range.getBoundingClientRect().x };
  };
  const a = await call.evaluate(starts);
  const b = await tool.evaluate(starts);
  expect(Math.abs(a.icon - b.icon), `the icons start at ${a.icon} and ${b.icon}`).toBeLessThanOrEqual(1);
  expect(Math.abs(a.text - b.text), `the names start at ${a.text} and ${b.text}`).toBeLessThanOrEqual(1);
});

// The timeline beside a call holds bars on a shared scale, whose rows read as a table's: its column takes a table's room where
// the call keeps as much, so each row is its line of kind, name, tokens and time over its bar (three lines a row at 496px).
for (const width of [1920, 2560])
  test(`Logs call detail at ${width}: each timeline row is one line over its bar`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1080 });
    await page.goto("/#/logs/llm/3");
    const timeline = page.locator(".fd-panel").filter({ has: page.getByRole("heading", { name: "Timeline", exact: true }) });
    await expect(timeline.locator(".fd-btn-link").filter({ hasText: "test-server__check_host" })).toBeVisible();
    const box = await boxOf(timeline);
    expect(box.width, "the timeline's column takes a table's room").toBeGreaterThanOrEqual(640);
    const lines = await timeline.locator(":scope > .fd-row:not(.fd-row-col)").evaluateAll((rows) =>
      rows.map((row) => {
        const tops = new Set(
          [...row.children].filter((c) => !c.matches(".fd-bar")).map((c) => Math.round(c.getBoundingClientRect().top)),
        );
        return { text: (row.textContent ?? "").slice(0, 40), lines: tops.size };
      }),
    );
    expect(lines.length).toBe(3);
    for (const row of lines) expect(row.lines, `"${row.text}" stands on one line over its bar`).toBe(1);
  });

// On a phone the page scrolls and the head is sticky: the thread scrolls under the head, as every page's content does. At the
// top of the page the head stands over the thread's frame, not on it.
test("Chat at 390: at the top of the page the head stands over the thread frame, not on it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat/s-disk");
  const pane = page.locator(".fd-pane-thread").first();
  await expect(pane).toBeVisible();
  const opened = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  const head = await boxOf(page.locator("header.fd-head").first());
  const frame = await boxOf(pane);
  expect(head.y + head.height, `the head covers the top of the thread (the page opened at scroll ${opened})`).toBeLessThanOrEqual(frame.y + 1);
});

// A conversation opens at its end, but never past the owner's last question: a conversation of one question opens with its
// title in view (on a phone, clear of the sticky head), a longer one with its last question standing at the top of the thread.
const askedTwice = {
  ...diskSession,
  messages: [
    ...diskSession.messages,
    { id: 90, ts: diskSession.updated, role: "user", content: "And on host-b?" },
    { id: 91, ts: diskSession.updated, role: "assistant", content: Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long answer about host-b.`).join("\n\n") },
  ],
} as typeof diskSession;

test("Chat at 390: a conversation of one question opens with its title clear of the sticky head", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat/s-disk");
  await expect(page.locator(".fd-msg").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  const head = await boxOf(page.locator(".fd-main > .fd-head-sticky"));
  const title = await boxOf(page.locator(".fd-pane-thread > .fd-panel-head"));
  expect(title.y, `the thread's title starts at ${title.y}, under the head that ends at ${head.y + head.height}`).toBeGreaterThanOrEqual(head.y + head.height - 1);
});

test("Chat at 390: a longer conversation opens with its last question standing just under the sticky head", async ({ page, network }) => {
  network.use(http.get("/api/chat/sessions/s-disk", () => HttpResponse.json(askedTwice)));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat/s-disk");
  await expect(page.getByText("Line 40 of a long answer")).toBeAttached();
  await page.waitForLoadState("networkidle");
  const head = await boxOf(page.locator(".fd-main > .fd-head-sticky"));
  const ask = await boxOf(page.locator(".fd-msg-you").last());
  const under = head.y + head.height;
  expect(ask.y, `the question starts at ${ask.y}, the head ends at ${under}`).toBeGreaterThanOrEqual(under - 1);
  expect(ask.y - under, "the question rests a small gap under the head, not lower down the screen").toBeLessThanOrEqual(80);
});

test("Chat at 1280: a longer conversation opens with its last question at the top of the thread", async ({ page, network }) => {
  network.use(http.get("/api/chat/sessions/s-disk", () => HttpResponse.json(askedTwice)));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/chat/s-disk");
  await expect(page.getByText("Line 40 of a long answer")).toBeAttached();
  await page.waitForLoadState("networkidle");
  const body = await boxOf(page.locator(".fd-pane-thread > .fd-pane-scroll"));
  const ask = await boxOf(page.locator(".fd-msg-you").last());
  expect(ask.y - body.y, `the question starts ${ask.y - body.y}px down the thread`).toBeGreaterThanOrEqual(0);
  expect(ask.y - body.y, "the question stands at the top of the thread").toBeLessThanOrEqual(24);
});

// On a phone a short conversation still fills the screen under the rail: the composer stands at the foot of the screen, over
// the bottom bar, not in the middle of it.
test("Chat at 390: a short conversation fills the screen and its composer stands at the foot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat/s-telegram");
  await expect(page.locator(".fd-msg").first()).toBeVisible();
  const box = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    const pane = document.querySelector(".fd-pane-thread")!;
    const bar = document.querySelector(".fd-bottom")!.getBoundingClientRect();
    return { main: main.getBoundingClientRect().bottom, pad: parseFloat(getComputedStyle(main).paddingBottom), pane: pane.getBoundingClientRect().bottom, bar: bar.top };
  });
  expect(Math.abs(box.main - box.bar), `main ends at ${box.main}, the bottom bar starts at ${box.bar}`).toBeLessThanOrEqual(1);
  expect(Math.abs(box.pane - (box.main - box.pad)), `the thread ends at ${box.pane}, main's content at ${box.main - box.pad}`).toBeLessThanOrEqual(1);
});

// A command keeps its lines (a line longer than the frame scrolls sideways) and its buttons stand beside the code, never on it.
test("Chat at 390: a command keeps its lines and its buttons stand beside the code", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat/s-disk");
  const commands = page.locator(".fd-command").filter({ has: page.locator(".fd-command-actions") });
  await expect(commands.first()).toBeVisible();
  const boxes = await commands.evaluateAll((els) =>
    els.map((el) => {
      const pre = el.querySelector("pre")!;
      return { space: getComputedStyle(pre).whiteSpace, code: pre.getBoundingClientRect().right, buttons: el.querySelector(".fd-command-actions")!.getBoundingClientRect().left };
    }),
  );
  for (const b of boxes) {
    expect(b.space, "the command wraps").toBe("pre");
    expect(b.buttons, `the buttons start at ${b.buttons}, inside the code that ends at ${b.code}`).toBeGreaterThanOrEqual(b.code - 1);
  }
});

// The heads of the folds of a call (the messages sent, the tools, the reasoning): the size line is never cut, its parts
// stay inside the head; in a fold under 40rem the size line and the peek stand under the title, where the tag starts; in a
// wider fold they stand on the title's line.
for (const width of [390, 1280, 1920]) {
  test(`Logs call detail at ${width}: the fold heads keep their size line whole`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/logs/llm/3");
    await expect(page.locator("main details > summary .fd-tag").first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const heads = await page.locator("main details:not(.fd-fold-inline)").evaluateAll((folds) =>
      folds
        .filter((d) => d.querySelector(":scope > summary > .fd-tag") && d.querySelector(":scope > summary > .fd-meta"))
        .map((d) => {
          const s = d.querySelector(":scope > summary")!;
          const box = (e: Element | null) => (e ? e.getBoundingClientRect() : null);
          const firstLine = (e: Element) => {
            const range = document.createRange();
            range.selectNodeContents(e);
            const r = range.getClientRects()[0];
            return (r.top + r.bottom) / 2;
          };
          const style = getComputedStyle(d);
          const title = box(s.querySelector(".fd-fold-title"))!;
          const meta = s.querySelector(".fd-meta")!;
          const peek = s.querySelector(".fd-fold-peek");
          const inner = box(s)!.right - parseFloat(getComputedStyle(s).paddingRight);
          return {
            name: s.textContent,
            narrow: d.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) < 640,
            over: s.scrollWidth - s.clientWidth,
            partsOut: [...meta.querySelectorAll(".fd-whole")].filter((p) => p.getBoundingClientRect().right > inner + 1).length,
            tag: box(s.querySelector(".fd-tag"))!.left,
            titleMid: (title.top + title.bottom) / 2,
            titleBottom: title.bottom,
            meta: { left: box(meta)!.left, top: box(meta)!.top, mid: firstLine(meta) },
            peek: peek ? { left: box(peek)!.left, top: box(peek)!.top, mid: firstLine(peek) } : null,
          };
        }),
    );
    expect(heads.length, "folds with a tag and a size line").toBeGreaterThanOrEqual(5);
    if (width === 390) expect(heads.every((h) => h.narrow), "every fold is narrow on a phone").toBe(true);
    if (width === 1920) expect(heads.some((h) => !h.narrow), "a fold is wide at 1920").toBe(true);
    for (const h of heads) {
      expect(h.over, `${h.name}: the head scrolls`).toBeLessThanOrEqual(1);
      expect(h.partsOut, `${h.name}: a part of the size line stands past the head`).toBe(0);
      for (const part of [h.meta, h.peek]) {
        if (!part) continue;
        if (h.narrow) {
          expect(Math.abs(part.left - h.tag), `${h.name}: under the title, where the tag starts`).toBeLessThanOrEqual(1);
          expect(part.top, `${h.name}: on a line under the title`).toBeGreaterThanOrEqual(h.titleBottom - 1);
        } else {
          expect(Math.abs(part.mid - h.titleMid), `${h.name}: on the title's line`).toBeLessThan(4);
        }
      }
    }
    await expectNoSidewaysScroll(page);
  });
}

// A fold that is not inline measures its own width for its head (a container), so it must never be sized by what is in
// it: each stands as wide as the content box of what holds it, opened or closed, and nothing in it scrolls sideways.
for (const width of [390, 1280, 3440])
  for (const hash of ["#/logs/llm/3", "#/benchmarks/1/11"])
    test(`${hash} at ${width}: every fold is as wide as its place, opened too`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${hash}`);
      await expect(page.locator("main details:not(.fd-fold-inline)").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const opened of [false, true]) {
        if (opened) await page.evaluate(() => document.querySelectorAll("main details").forEach((d) => ((d as HTMLDetailsElement).open = true)));
        const folds = await page.locator("main details:not(.fd-fold-inline)").evaluateAll((all) =>
          all
            .filter((d) => d.getBoundingClientRect().height > 0)
            .map((d) => {
              const holder = d.parentElement!;
              const style = getComputedStyle(holder);
              return {
                name: d.querySelector(":scope > summary")?.textContent ?? "",
                width: d.getBoundingClientRect().width,
                place: holder.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                over: d.scrollWidth - d.clientWidth,
              };
            }),
        );
        expect(folds.length, "folds on the page").toBeGreaterThan(0);
        for (const f of folds) {
          expect(Math.abs(f.width - f.place), `${f.name}${opened ? " (open)" : ""}: ${f.width}px wide in a place of ${f.place}px`).toBeLessThanOrEqual(1);
          expect(f.over, `${f.name}${opened ? " (open)" : ""}: its content scrolls sideways`).toBeLessThanOrEqual(1);
        }
      }
      await expectNoSidewaysScroll(page);
    });
