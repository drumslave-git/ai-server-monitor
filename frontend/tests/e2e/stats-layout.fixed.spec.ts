// The numbers of chat and of the models, by window: from XL the conversation's numbers stand beside the thread, below it the
// composer's meter opens them in a sheet that fits the window; the numbers under an answer stay inside its message; the Models
// page fills the window at 3440 and keeps its table in its pane at 390, as a server's model table in Settings does at 3440.
// No page scrolls sideways.
import type { Locator, Page } from "@playwright/test";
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
    await body.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(sheet.getByText("This conversation")).toBeInViewport();
    const head = await box(sheet.locator("h2"));
    expect(Math.abs(head.y - (await box(body)).y)).toBeLessThanOrEqual(0.5);
    await sheet.getByRole("button", { name: "close" }).click();
    await expect(sheet).toHaveCount(0);
    expect(await noSideScroll(page)).toBe(true);
  });
}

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
    // the meter stands on the line of the Thinking select (on a phone its words alone), the composer no taller than it needs
    const [select, words] = [await box(page.getByRole("combobox", { name: "Thinking" })), await box(meter(page))];
    expect(Math.abs(select.y + select.height / 2 - (words.y + words.height / 2))).toBeLessThanOrEqual(1);
    if (width > 760) {
      // the meter's empty cells stand apart from the button they are drawn on
      const [cell, button] = await meter(page).evaluate((b) => [getComputedStyle(b.querySelector(".fd-cell:not(.fd-cell-text)")!).backgroundColor, getComputedStyle(b).backgroundColor]);
      expect(cell).not.toBe(button);
    }
    expect(await noSideScroll(page)).toBe(true);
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
  // its columns span it (no empty cell ends the row): the server and model column takes the rest, the last number column
  // ends at the table's right edge
  const [first, last] = [await box(table.locator("thead th").first()), await box(table.locator("thead th").last())];
  expect(Math.abs(last.x + last.width - (t.x + t.width)), "the last column ends at the table's edge").toBeLessThanOrEqual(2);
  expect(first.width, "the server and model column takes the rest of the row").toBeGreaterThan(t.width / 2);
  await expect(page.getByRole("heading", { name: "Speed" })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  // each number ends where its column's name ends, in the model's row and in a purpose's
  const heads = table.locator("thead th");
  for (const tr of [table.locator("tr.fd-group").first(), table.locator("tbody tr:not(.fd-group)").first()]) {
    for (let i = 1; i < 7; i++) {
      const name = await heads.nth(i).evaluate(textRight);
      const value = await tr.locator("td").nth(i).evaluate(textRight);
      expect(Math.abs(value - name), `column ${i}: its number ends where its name ends`).toBeLessThanOrEqual(1);
    }
  }
});

test("Models at 390: a model's totals and a purpose's numbers each stand under their column's name", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/models");
  const table = page.locator("main table").first();
  await expect(table).toBeVisible();
  for (const tr of [table.locator("tr.fd-group").first(), table.locator("tbody tr:not(.fd-group)").first()]) {
    const names = await tr.locator("td").evaluateAll((tds) => tds.map((td) => getComputedStyle(td, "::before").content));
    expect(names[0], "the row's name has no column name").toBe("none");
    expect(names.slice(1)).toEqual(['"calls"', '"tokens in → out"', '"cache reuse"', '"tok/s"', '"first token"', '"errors"']);
    // the name heads the record on a line of its own, the numbers under it, all inside the row
    const [name, row] = [await box(tr.locator("td").first()), await box(tr)];
    for (let i = 1; i < 7; i++) {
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

test("Settings at 3440: a server's model table spans its panel, its model column taking the rest", async ({ page }) => {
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
  expect(first.width, "the model column takes the rest of the row").toBeGreaterThan(t.width / 2);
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
