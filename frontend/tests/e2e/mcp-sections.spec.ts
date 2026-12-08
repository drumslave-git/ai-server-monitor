// The MCP tools page in real Chromium at the width of each project: no list of domains beside the tools, every domain a
// card under the others that starts closed (its head shows the title, the counts and the buttons inside the card), opens
// to its table inside the card, and is forced open while a filter is on.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const cards = (page: Page) => page.locator("main .fd-card");
const toggle = (card: Locator) => card.locator(".fd-card-toggle");

async function load(page: Page) {
  await page.goto("/#/mcp");
  await expect(cards(page).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The page's tools (search, expand all) sit behind the "filters" button when the window is narrow: open them. */
async function showTools(page: Page) {
  const filters = page.getByRole("button", { name: "filters", exact: true });
  if ((await filters.isVisible()) && (await filters.getAttribute("aria-expanded")) !== "true") await filters.click();
}

/** Every box of the card's head (toggle, meta, buttons) lies inside the card. */
async function expectHeadInside(card: Locator, what: string) {
  const box = (await card.boundingBox())!;
  const head = card.locator(".fd-card-head");
  const parts = [toggle(card), head.locator(".fd-card-meta"), ...(await head.locator(".fd-card-aside button").all())];
  for (const part of parts) {
    const b = (await part.boundingBox())!;
    expect(b.x, `${what}: left edge inside the card`).toBeGreaterThanOrEqual(box.x - 1);
    expect(b.x + b.width, `${what}: right edge inside the card`).toBeLessThanOrEqual(box.x + box.width + 1);
  }
}

test.describe("MCP tools: sections", () => {
  test("the tools have the whole width: no list of domains beside them; the closed domains share the rows, an open one takes a row", async ({ page }) => {
    await load(page);
    await expect(page.locator(".fd-pane-side")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Domains" })).toHaveCount(0);
    const [pane, panes, grid] = await Promise.all([
      page.locator(".fd-pane").first().boundingBox(),
      page.locator(".fd-panes").boundingBox(),
      page.getByRole("group", { name: "Domains" }).boundingBox(),
    ]);
    expect(pane!.width, "the pane has the whole row").toBeGreaterThanOrEqual(panes!.width - 1);
    // a closed domain is a card of the overview: at least 22rem (352px) wide, or the whole row where that does not fit
    const closed = (await cards(page).first().boundingBox())!;
    expect(closed.width, "a closed domain is at least 22rem wide").toBeGreaterThanOrEqual(Math.min(352, grid!.width) - 1);
    // an open one takes the whole row of the overview, so its table reads across
    await toggle(cards(page).first()).click();
    await expect(cards(page).first().locator("table")).toBeVisible();
    const open = (await cards(page).first().boundingBox())!;
    expect(open.width, "an open domain takes the whole row").toBeGreaterThanOrEqual(grid!.width - 1);
    await expectNoSidewaysScroll(page);
  });

  test("every section starts closed, its head shows the title, the counts and the buttons inside the card", async ({ page }) => {
    await load(page);
    const all = await cards(page).all();
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const card of all) {
      const name = (await toggle(card).textContent())!.trim();
      await expect(toggle(card), `${name} is closed`).toHaveAttribute("aria-expanded", "false");
      await expect(card.locator("table"), `${name} shows no tools`).toBeHidden();
      await expect(card.locator(".fd-card-meta"), `${name} shows its counts`).toBeVisible();
      await expectHeadInside(card, name);
    }
    await showTools(page);
    await expect(page.getByRole("button", { name: "expand all" })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  test("a section opens from its head to its tools inside the card, and closes there", async ({ page }) => {
    await load(page);
    const card = cards(page).filter({ has: page.getByRole("heading", { name: "monitoring" }) });
    const closed = (await card.boundingBox())!;
    await toggle(card).click();
    await expect(toggle(card)).toHaveAttribute("aria-expanded", "true");
    const table = card.locator("table").first();
    await expect(table).toBeVisible();
    const [box, t] = await Promise.all([card.boundingBox(), table.boundingBox()]);
    expect(box!.height, "the card grew").toBeGreaterThan(closed.height);
    expect(t!.x, "the table starts inside the card").toBeGreaterThanOrEqual(box!.x - 1);
    expect(t!.x + t!.width, "the table ends inside the card").toBeLessThanOrEqual(box!.x + box!.width + 1);
    await expectHeadInside(card, "open");
    await expectNoSidewaysScroll(page);
    await toggle(card).click();
    await expect(table).toBeHidden();
    expect((await card.boundingBox())!.height).toBeCloseTo(closed.height, 0);
  });

  test("the bulk buttons in a head do not open the section", async ({ page }) => {
    await load(page);
    const card = cards(page).filter({ has: page.getByRole("heading", { name: "storage" }) });
    await card.getByRole("button", { name: /select all|deselect all/ }).first().click({ force: true });
    await expect(toggle(card)).toHaveAttribute("aria-expanded", "false");
  });

  test("a filter forces the sections with matches open", async ({ page }) => {
    await load(page);
    await showTools(page);
    await page.getByRole("searchbox", { name: "Search tools and descriptions" }).fill("disk");
    const open = cards(page).filter({ has: page.locator('.fd-card-toggle[aria-expanded="true"]') });
    await expect(open.first()).toBeVisible();
    await expect(open.first().locator("table")).toBeVisible();
    for (const card of await cards(page).all()) {
      await expect(toggle(card)).toHaveAttribute("aria-expanded", "true");
      await expect(toggle(card).locator(".fd-icon"), "the chevron points down on a card the filter opened").toHaveCSS("rotate", "0deg");
      await expectHeadInside(card, "filtered");
    }
    await expectNoSidewaysScroll(page);
  });

  test("expand all opens every section, collapse all closes them", async ({ page }) => {
    await load(page);
    await showTools(page);
    await page.getByRole("button", { name: "expand all" }).click();
    for (const card of await cards(page).all()) await expect(toggle(card)).toHaveAttribute("aria-expanded", "true");
    await expectNoSidewaysScroll(page);
    await page.getByRole("button", { name: "collapse all" }).click();
    for (const card of await cards(page).all()) await expect(toggle(card)).toHaveAttribute("aria-expanded", "false");
  });
});
