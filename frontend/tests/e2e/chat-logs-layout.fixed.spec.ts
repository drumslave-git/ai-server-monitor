// Chat and Logs at the widths that broke: the conversations head is one 48px band, the call list's token header and
// purpose cell stay whole, the tool name stands under "call #N", the live toggle sits in the strip with no gap above it,
// the chat messages share one x, the thread keeps its measure before its context, a command's buttons stand at its
// frame's corner and beside its code, a command keeps its lines, and at 390 the head stands over the thread and a short
// thread fills the screen; a conversation opens at its end but never past its last question. Fixed-size: it sets its own window.
import { http, HttpResponse } from "msw";
import { diskSession } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";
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
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1;
        })
        .map((p) => p.textContent),
    );
    expect(broken, "no part of a purpose breaks inside").toEqual([]);
  });
}

// A link among the parts of a line (an answer's "trace · domains: …") is whole where its line holds it: the dot after it is
// never paid for with the link's last letters ("tr…").
for (const width of [390, 1280, 1920]) {
  test(`Chat at ${width}: a link among the parts of a line is whole`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    const trace = page.getByRole("link", { name: "trace" });
    await expect(trace.first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const cut = await page.locator(".fd-whole-more > .fd-entity-link .fd-entity-text").evaluateAll((els) =>
      els.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.textContent} ${el.scrollWidth} > ${el.clientWidth}`),
    );
    expect(cut, "no link among parts is cut").toEqual([]);
    // the dot after it stays on the link's line
    const [link, part] = await Promise.all([boxOf(trace), boxOf(page.locator(".fd-whole-more").filter({ has: trace }))]);
    expect(part.height, "the link and its dot are one line").toBeLessThanOrEqual(link.height + 1);
  });
}

// The thread keeps its reading column (46rem + 2 x 20px padding) before its context column takes room: at 1740 the columns
// beside the conversations list cannot hold both at their measures, so the context folds away; from 1920 it stands beside.
for (const [width, context] of [[1740, false], [1920, true], [3440, true]] as const) {
  test(`Chat at ${width}: the thread reads at its whole measure, the context ${context ? "beside it" : "folded away"}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    const column = await boxOf(page.locator(".fd-pane-thread > .fd-pane-scroll > :not(.fd-sr)"));
    const measure = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.width = "calc(var(--measure-prose) + 2 * var(--space-5))";
      document.body.append(probe);
      const w = probe.getBoundingClientRect().width;
      probe.remove();
      return w;
    });
    expect(Math.abs(column.width - measure), `the reading column is ${column.width}px, its measure ${measure}px`).toBeLessThanOrEqual(1);
    const pane = page.getByRole("region", { name: "Conversation context" });
    if (context) await expect(pane).toBeVisible();
    else await expect(pane).toBeHidden();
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
  // the timeline loads after the page: wait for both rows (the page head's "call #3" is not one of them)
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
