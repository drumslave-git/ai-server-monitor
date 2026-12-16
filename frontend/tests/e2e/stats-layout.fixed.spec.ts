// The numbers of chat and of the models, by window: from XL the conversation's numbers stand beside the thread, below it the
// composer's meter opens them in a sheet that fits the window; the numbers under an answer stay inside its message; the Models
// page fills the window at 3440 and keeps its table in its pane at 390, as a server's model table in Settings does at 3440.
// No page scrolls sideways.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { answerEvents, answerStats, newSession, sseResponse, type ChatEvent } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";

const box = async (target: Locator) => (await target.first().boundingBox())!;
const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
// where the text of a cell ends (not the cell: a right-standing value ends at the cell's padding, as its column's name does)
const textRight = (cell: Element) => {
  const range = document.createRange();
  range.selectNodeContents(cell);
  return range.getBoundingClientRect().right;
};
const meter = (page: Page) => page.getByRole("button", { name: "context used: ctx 37 %" });

async function openStats(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto("/#/chat/s-stats");
  await expect(page.getByText("About 12 GB are free.")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

for (const width of [1920, 3440]) {
  test(`Chat at ${width}: the numbers stand beside the thread, and the meter keeps them there`, async ({ page }) => {
    await openStats(page, width, 1440);
    const numbers = page.getByRole("region", { name: "Conversation numbers" });
    await expect(numbers).toBeVisible();
    const [t, n] = [await box(page.locator(".fd-pane-thread")), await box(numbers)];
    expect(n.x, "the numbers are right of the thread").toBeGreaterThanOrEqual(t.x + t.width);
    expect(Math.abs(n.y - t.y), "their tops line up").toBeLessThanOrEqual(2);
    expect(t.width, "the thread is the wide side").toBeGreaterThan(n.width);
    await expect(numbers.getByRole("figure", { name: "What fills the context" })).toBeVisible();
    await meter(page).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
  });
}

for (const [width, height] of [
  [1280, 800],
  [390, 844],
] as const) {
  test(`Chat at ${width}: the meter opens the numbers in a sheet that fits the window`, async ({ page }) => {
    await openStats(page, width, height);
    await expect(page.getByRole("region", { name: "Conversation numbers" })).toHaveCount(0);
    await meter(page).click();
    const sheet = page.getByRole("dialog", { name: "Numbers" });
    await expect(sheet).toBeVisible();
    const s = await box(sheet);
    expect(s.x).toBeGreaterThanOrEqual(0);
    expect(s.x + s.width).toBeLessThanOrEqual(width + 0.5);
    await expect(sheet.getByRole("figure", { name: "What fills the context" })).toBeVisible();
    // scrolled to its end, its head stays at the very top of the sheet: nothing that scrolled away shows above it
    const body = sheet.locator(".fd-dialog-body");
    // the speed chart's time labels, cut at the window's foot when the sheet opens, scroll into view whole
    const chart = sheet.getByRole("img", { name: /reply speed/ });
    const ticks = chart.locator(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value");
    await expect(ticks.first()).toBeAttached();
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(sheet.getByText("This conversation")).toBeInViewport();
    // whole in the window, measured by its box: toBeInViewport({ ratio: 1 }) read a label in full view as 0.99999988 in light
    for (const tick of await ticks.all()) {
      const t = await box(tick);
      expect(t.y, "a time label of the speed chart, its top in the window").toBeGreaterThanOrEqual(-0.5);
      expect(t.y + t.height, "a time label of the speed chart, its foot in the window").toBeLessThanOrEqual(height + 0.5);
      expect(t.x, "a time label of the speed chart, its start in the window").toBeGreaterThanOrEqual(-0.5);
      expect(t.x + t.width, "a time label of the speed chart, its end in the window").toBeLessThanOrEqual(width + 0.5);
    }
    const label = (await box(ticks.last())).y + (await box(ticks.last())).height;
    expect(label, "the time labels end above the sheet's foot").toBeLessThanOrEqual((await box(body)).y + (await box(body)).height);
    const head = await box(sheet.locator("h2"));
    expect(Math.abs(head.y - (await box(body)).y)).toBeLessThanOrEqual(0.5);
    await sheet.getByRole("button", { name: "close" }).click();
    await expect(sheet).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
  });
}

/** Each swatch of the context bar's key, by its word: its fill and its outline, and the same of what it names on the bar
 *  (a part, the cached mark, the bar's own ground for free). An outline in the colour of a fill's edge (--fill-edge, a fill's
 *  own darker rim) counts as none: the lamps carry it, the text-coloured part of the bar does not, and it does not show. */
const swatches = (figure: Locator) =>
  figure.evaluate((fig) => {
    // the edge's colour as the browser writes a computed colour (the token as written may be minified, "#0a0e0d00")
    const probe = fig.appendChild(document.createElement("span"));
    probe.style.color = "var(--fill-edge)";
    const edge = getComputedStyle(probe).color.replace(/\s/g, "");
    probe.remove();
    const look = (el: Element) => {
      const s = getComputedStyle(el);
      const shadow = s.boxShadow.replace(/\s/g, "").startsWith(edge) ? "none" : s.boxShadow;
      return `${s.backgroundColor} / ${shadow}`;
    };
    const bar = fig.querySelector(".fd-stackbar-bar")!;
    const fills = [...bar.querySelectorAll(".fd-bar-fill:not(.fd-stackbar-mark)")];
    const key = [...fig.querySelectorAll(".fd-legend > .fd-status")].map((s) => [s.textContent!.split(" ")[0], look(s.querySelector(".fd-lamp")!)]);
    const drawn: Record<string, string> = { cached: look(bar.querySelector(".fd-stackbar-mark")!), free: look(bar) };
    ["system", "tools", "history", "reply"].forEach((word, i) => (drawn[word] = look(fills[i])));
    return { key, drawn };
  });

async function swatchesMatchTheBar(figure: Locator) {
  const { key, drawn } = await swatches(figure);
  expect(key.map(([word]) => word)).toEqual(["system", "tools", "history", "reply", "cached", "free"]);
  for (const [word, look] of key) expect(look, `the swatch of ${word} looks like its part of the bar`).toBe(drawn[word]);
  expect(new Set(key.map(([, look]) => look)).size, "no two swatches look alike").toBe(key.length);
}

test("Chat at 3440: each swatch of the context's key looks like its part of the bar, and no two alike", async ({ page }) => {
  await openStats(page, 3440, 1440);
  await swatchesMatchTheBar(page.getByRole("region", { name: "Conversation numbers" }).getByRole("figure", { name: "What fills the context" }));
});

test("Chat at 1280: in the numbers sheet each swatch of the context's key looks like its part of the bar, and no two alike", async ({ page }) => {
  await openStats(page, 1280, 800);
  await meter(page).click();
  await swatchesMatchTheBar(page.getByRole("dialog", { name: "Numbers" }).getByRole("figure", { name: "What fills the context" }));
});

for (const width of [390, 3440]) {
  test(`Chat at ${width}: an answer's numbers and buttons stay inside its message, the composer's controls on screen`, async ({ page }) => {
    await openStats(page, width, width === 390 ? 844 : 1440);
    const last = page.locator(".fd-msg").filter({ hasText: "About 12 GB are free." });
    const m = await box(last);
    for (const part of [last.getByRole("link", { name: /2 steps · 1 tool/ }), last.getByRole("button", { name: "regenerate" })]) {
      const p = await box(part);
      expect(p.x).toBeGreaterThanOrEqual(m.x - 0.5);
      expect(p.x + p.width).toBeLessThanOrEqual(m.x + m.width + 0.5);
    }
    for (const control of [page.getByRole("combobox", { name: "Thinking" }), meter(page), page.getByRole("button", { name: "send" })]) {
      const c = await box(control);
      expect(c.x + c.width, "on screen").toBeLessThanOrEqual(width + 0.5);
    }
    // the send button stands on the meter's line, never alone on one; at 3440 the Thinking select stands on it too (at 390 the
    // meter and send stand on the row's second line: the composer below)
    const [select, words, send] = [await box(page.getByRole("combobox", { name: "Thinking" })), await box(meter(page)), await box(page.getByRole("button", { name: "send" }))];
    expect(Math.abs(send.y + send.height / 2 - (words.y + words.height / 2)), "the meter on send's line").toBeLessThanOrEqual(1);
    if (width > 760) expect(Math.abs(select.y + select.height / 2 - (words.y + words.height / 2)), "the select on the meter's line").toBeLessThanOrEqual(1);
    if (width > 760) {
      // the meter's empty cells stand apart from the button they are drawn on
      const [cell, button] = await meter(page).evaluate((b) => [getComputedStyle(b.querySelector(".fd-cell:not(.fd-cell-text)")!).backgroundColor, getComputedStyle(b).backgroundColor]);
      expect(cell).not.toBe(button);
    }
    expect(await noSideScroll(page)).toBe(true);
  });
}

// The composer's row is the same before a number comes and after, at the widths of phones: the meter keeps the room of its
// widest words ("ctx 100 %"). Where the row does not fit (390 and 360), the meter and the send button stand together on its
// second line, with a number and without: the send button never alone on a line. (Its words grew with the first number, and
// at 390 that took the send button onto a line of its own: lane 6 review, round 2.)
const full = answerStats({ prompt_tokens: 32568 }); // 32,568 + 200 of 32,768: "ctx 100 %"

/** The composer's parts, each where it stands in the composer, and the composer's height. */
async function composerRow(page: Page, words: string) {
  const meterButton = page.getByRole("button", { name: `context used: ${words}` });
  await expect(meterButton).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const [composer, bar, attach, select, m, send] = [
    await box(page.locator("form.fd-composer")),
    await box(page.locator(".fd-composer-bar")),
    await box(page.getByRole("button", { name: "attach files" })),
    await box(page.getByRole("combobox", { name: "Thinking" })),
    await box(meterButton),
    await box(page.getByRole("button", { name: "send" })),
  ];
  expect(Math.abs(m.y + m.height / 2 - (send.y + send.height / 2)), `${words}: the meter on send's line, send never alone`).toBeLessThanOrEqual(1);
  expect(send.x, `${words}: send after the meter`).toBeGreaterThanOrEqual(m.x + m.width);
  expect(send.x + send.width, `${words}: send at the row's right end, on screen`).toBeLessThanOrEqual(bar.x + bar.width + 0.5);
  expect(await noSideScroll(page), `${words}: nothing sideways`).toBe(true);
  const at = (b: { x: number; y: number }) => `${Math.round(b.x - composer.x)},${Math.round(b.y - composer.y)}`;
  return {
    composer: Math.round(composer.height),
    bar: Math.round(bar.height),
    attach: at(attach),
    select: `${at(select)} ${Math.round(select.width)}`,
    meter: `${at(m)} ${Math.round(m.width)}`,
    send: at(send),
  };
}

for (const width of [390, 360]) {
  test(`Chat at ${width}: the composer's row and height stay the same when the first number comes, a full context's too, send never alone on a line`, async ({ page, network }) => {
    // the answer to the first message fills the context, and the stored conversation keeps its numbers
    network.use(
      http.post("/api/chat", () => sseResponse(answerEvents().map(([type, data]): ChatEvent => [type, type === "done" ? { ...data, stats: full } : data]))),
      http.get("/api/chat/sessions/s-new", () =>
        HttpResponse.json({ ...newSession, messages: newSession.messages.map((m) => (m.role === "assistant" ? { ...m, meta: { ...m.meta, stats: full } } : m)) }),
      ),
    );
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/#/chat/new");
    const before = await composerRow(page, "ctx —");
    await page.getByRole("textbox", { name: "Message" }).fill("How much memory is free?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    await expect(page.getByText("About 12 GB of memory is free.")).toBeVisible();
    expect(await composerRow(page, "ctx 100 %"), "the first number came, a full context: the same composer").toEqual(before);
    for (const [route, words] of [
      ["/#/chat/s-stats", "ctx 37 %"],
      ["/#/chat/s-full", "ctx 100 %"],
    ] as const) {
      await page.goto(route);
      expect(await composerRow(page, words), `${route}: the same composer as a new chat`).toEqual(before);
    }
    // the row does not fit at this width: its controls take two lines, the meter and send on the second
    expect(before.bar, "the controls take two lines").toBeGreaterThanOrEqual(64);
  });
}

test("Models at 3440: the table fills its pane, the chart beside or under it, nothing sideways", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/#/models");
  const table = page.locator("main table").first();
  await expect(table).toBeVisible();
  const pane = table.locator("xpath=ancestor::*[contains(@class,'fd-pane')][1]");
  const [t, p] = [await box(table), await box(pane)];
  expect(t.width, "the table takes its pane's width").toBeGreaterThanOrEqual(p.width - 64);
  // its columns span it (no empty cell ends the row): the room is shared, the server and model column takes no more than half
  // of it, the last number column ends at the table's right edge
  const [first, last] = [await box(table.locator("thead th").first()), await box(table.locator("thead th").last())];
  expect(Math.abs(last.x + last.width - (t.x + t.width)), "the last column ends at the table's edge").toBeLessThanOrEqual(2);
  expect(first.width, "the figures share the row with the server and model column").toBeLessThan(t.width / 2);
  await expect(page.getByRole("heading", { name: "Speed" })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  // each number ends where its column's name ends, in the model's row and in a purpose's
  const heads = table.locator("thead th");
  for (const tr of [table.locator("tr.fd-group").first(), table.locator("tbody tr:not(.fd-group)").first()]) {
    for (let i = 1; i < 8; i++) {
      const name = await heads.nth(i).evaluate(textRight);
      const value = await tr.locator("td").nth(i).evaluate(textRight);
      expect(Math.abs(value - name), `column ${i}: its number ends where its name ends`).toBeLessThanOrEqual(1);
    }
  }
});

test("Models at 1280: each model's name keeps its line, the figures share what the names leave, nothing sideways", async ({ page }) => {
  // at 1280 the seven figures stood at the number measure (10rem each) and left the names 160px: "rig-one · test-" over "main"
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/models");
  const table = page.locator("main table").first();
  await expect(table).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(table.locator(".fd-group-name").first()).toContainText("rig-one");
  const names = table.locator(".fd-group-name");
  expect(await names.count()).toBeGreaterThan(1);
  for (const name of await names.all()) {
    // the lines a name takes: its text's boxes at different heights
    const lines = await name.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top))).size;
    });
    expect(lines, `"${await name.innerText()}" keeps its line`).toBe(1);
  }
  // the table stays in its place, its figures each at the end of their column, under their column's name
  const wrap = table.locator("xpath=..");
  expect((await box(table)).width).toBeLessThanOrEqual((await box(wrap)).width + 1);
  const heads = table.locator("thead th");
  const row = table.locator("tr.fd-group").first();
  for (let i = 1; i < 8; i++) {
    const name = await heads.nth(i).evaluate(textRight);
    const value = await row.locator("td").nth(i).evaluate(textRight);
    expect(Math.abs(value - name), `column ${i}: its number ends where its name ends`).toBeLessThanOrEqual(1);
  }
  expect(await noSideScroll(page)).toBe(true);
});

test("Models at 390: a model's totals and a purpose's numbers each stand under their column's name", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/models");
  const table = page.locator("main table").first();
  await expect(table).toBeVisible();
  for (const tr of [table.locator("tr.fd-group").first(), table.locator("tbody tr:not(.fd-group)").first()]) {
    const names = await tr.locator("td").evaluateAll((tds) => tds.map((td) => getComputedStyle(td, "::before").content));
    expect(names[0], "the row's name has no column name").toBe("none");
    expect(names.slice(1)).toEqual(['"calls"', '"tokens in → out"', '"thinking"', '"cache reuse"', '"tok/s"', '"first token"', '"errors"']);
    // the name heads the record on a line of its own, the numbers under it, all inside the row
    const [name, row] = [await box(tr.locator("td").first()), await box(tr)];
    for (let i = 1; i < 8; i++) {
      const cell = await box(tr.locator("td").nth(i));
      expect(cell.y, `fact ${i} stands under the name`).toBeGreaterThanOrEqual(name.y + name.height - 1);
      expect(cell.x + cell.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
    }
  }
});

test("Models at 390: the period picker fits, a wide table scrolls in its pane, not the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/models");
  await expect(page.locator("main table").first()).toBeVisible();
  const picker = await box(page.getByRole("radiogroup", { name: "Period" }));
  expect(picker.x + picker.width).toBeLessThanOrEqual(390.5);
  expect(await noSideScroll(page)).toBe(true);
});

test("Settings at 3440: a server's model table spans its panel, its model column sharing the room with the figures", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await page.goto("/#/settings/servers");
  const tables = page.locator("main table");
  await expect(tables.first()).toBeVisible();
  // the server's name opens its form under the list, with its models
  await tables.first().locator("tbody tr").first().getByRole("button").first().click();
  const models = tables.filter({ has: page.locator("th", { hasText: "context size" }) });
  await expect(models).toBeVisible();
  const [t, first, last] = [await box(models), await box(models.locator("thead th").first()), await box(models.locator("thead th").last())];
  expect(Math.abs(last.x + last.width - (t.x + t.width)), "the last column ends at the table's edge").toBeLessThanOrEqual(2);
  expect(first.width, "the figures share the row with the model column").toBeLessThan(t.width / 2);
  expect(await noSideScroll(page)).toBe(true);
});

for (const [width, height] of [[3440, 1440], [390, 844]]) {
  test(`Settings at ${width}: a server's models stand off the border of their framed panel`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#/settings/servers");
    const tables = page.locator("main table");
    await expect(tables.first()).toBeVisible();
    await tables.first().locator("tbody tr").first().getByRole("button").first().click();
    const models = tables.filter({ has: page.locator("th", { hasText: "context size" }) });
    await expect(models).toBeVisible();
    const cell = models.locator("tbody tr").first().locator("td").first();
    await cell.scrollIntoViewIfNeeded();
    // where the cell's words start, from the left border of the inset panel the table stands in
    const gap = await cell.evaluate((td) => {
      const words = document.createRange();
      words.selectNodeContents(td);
      return words.getBoundingClientRect().left - td.closest(".fd-panel-inset")!.getBoundingClientRect().left;
    });
    expect(gap, "the model name stands off the panel's border").toBeGreaterThanOrEqual(12);
    if (width === 390) {
      // stacked, the name stands over the fields of its card, as far in as they are
      const [name, field] = await cell.evaluate((td) => {
        const words = document.createRange();
        words.selectNodeContents(td);
        return [words.getBoundingClientRect().left, (td.nextElementSibling as HTMLElement).getBoundingClientRect().left];
      });
      expect(Math.abs(name - field), "the name lines up with the fields under it").toBeLessThanOrEqual(1);
    }
  });
}

test("at 390 the hint of a button near the window edge stands inside the window, off its edges", async ({ page }) => {
  await openStats(page, 390, 844);
  const answer = page.locator(".fd-msg").filter({ hasText: "About 12 GB are free." });
  for (const [name, says] of [["regenerate", "make this answer again"], ["branch", "a new conversation with the messages"]]) {
    await answer.getByRole("button", { name }).hover();
    const hint = page.locator(".fd-hint:popover-open");
    await expect(hint).toContainText(says);
    const b = await box(hint);
    expect(b.x, `${name}: off the left edge`).toBeGreaterThanOrEqual(4);
    expect(b.x + b.width, `${name}: off the right edge`).toBeLessThanOrEqual(390 - 4);
    // the pointer leaves for the answer's words, and the hint closes
    await answer.getByText("About 12 GB are free.").hover();
    await expect(hint).toHaveCount(0);
  }
});

// a week of hourly speeds on one model: the time scale's labels must name the day (not "14:00, 02:00, 14:00 ...")
const WEEK = {
  period: "7d",
  since: 1_765_000_000,
  models: [
    {
      server: "rig-one",
      model: "test-main",
      total: { calls: 40, errors: 0, counted_calls: 40, prompt_tokens: 4000, completion_tokens: 900, reasoning_tokens: 120, cache_calls: 0, cached_tokens: 0, cache_pct: null, gen_calls: 40, tokens_per_s: 40, ttft_ms: 300 },
      purposes: [],
    },
  ],
  speed: Array.from({ length: 7 * 12 }, (_, i) => ({ hour: 1_765_000_800 + i * 7200, server: "rig-one", model: "test-main", tokens_per_s: 38 + (i % 5) })),
};

for (const [width, height] of [
  [3440, 1440],
  [1280, 800],
  [390, 844],
] as const) {
  test(`Models at ${width}: the speed chart over a week names the day on its time labels, inside the chart`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/models/stats**", (route) => route.fulfill({ json: WEEK }));
    await page.goto("/#/models?period=7d");
    const chart = page.getByRole("img", { name: /rig-one · test-main \(tok\/s\)/ });
    await expect(chart).toBeVisible();
    const labels = chart.locator(".recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value");
    await expect.poll(() => labels.count()).toBeGreaterThan(1);
    for (const text of await labels.allTextContents()) expect(text, "a day before the time").toMatch(/^\S.*\D\d\d:\d\d$/);
    const c = await box(chart);
    for (const l of await labels.all()) {
      const b = await box(l);
      expect(b.x, "label inside the chart's left edge").toBeGreaterThanOrEqual(c.x - 0.5);
      expect(b.x + b.width, "label inside the chart's right edge").toBeLessThanOrEqual(c.x + c.width + 0.5);
    }
    expect(await noSideScroll(page)).toBe(true);
  });
}

test("Chat at 3440: the numbers pane's server and model open their calls", async ({ page }) => {
  await openStats(page, 3440, 1440);
  const numbers = page.getByRole("region", { name: "Conversation numbers" });
  await expect(numbers.getByRole("link", { name: "test-server" })).toHaveAttribute("href", "#/logs/llm?server=test-server");
  await expect(numbers.getByRole("link", { name: "test-main" })).toHaveAttribute("href", "#/logs/llm?server=test-server&model=test-main");
  await expect(numbers.getByText("thinking")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
});
