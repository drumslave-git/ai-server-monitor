// The MCP tools page in real Chromium at the width of each project: one table across the whole width, each domain a group
// row of it (its name a heading that opens and closes it, its counts under the name, its description beside) with its tools
// under it while it is open. Every domain starts closed, is forced open while a filter is on, and expand all / collapse all
// open and close every domain that has tools. No cards, no tiles: the domains stand under each other and read across.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const groups = (page: Page) => page.locator("main tr.fd-group");
const toggles = (page: Page) => page.locator("main tr.fd-group .fd-group-toggle");
/** A domain's rows: its tbody, the group row and its tools. */
const domain = (page: Page, name: string) => page.locator("main tbody").filter({ has: page.getByRole("heading", { level: 3, name, exact: true }) });
const toggle = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
/** The tool rows that show: a closed domain keeps its tools in the table folded (GroupRows), out of sight and taking no room. */
const SHOWN = "tr:not(.fd-group):not(.fd-folded)";

async function load(page: Page) {
  await page.goto("/#/mcp");
  await expect(groups(page).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The page's tools (search, expand all) sit behind the "filters" button when the window is narrow: open them. */
async function showTools(page: Page) {
  const filters = page.getByRole("button", { name: "filters", exact: true });
  if ((await filters.isVisible()) && (await filters.getAttribute("aria-expanded")) !== "true") await filters.click();
}

test.describe("MCP tools: one table of domains", () => {
  test("the tools have the whole width: one table, no list of domains beside it, no cards; the domains stand under each other", async ({ page }) => {
    await load(page);
    await expect(page.locator(".fd-pane-side")).toHaveCount(0);
    await expect(page.locator("main .fd-card")).toHaveCount(0);
    const table = page.locator("main table:has(tr.fd-group)");
    await expect(table).toHaveCount(1);
    const [pane, cols, t] = await Promise.all([page.locator(".fd-pane").first().boundingBox(), page.locator(".fd-cols").boundingBox(), table.boundingBox()]);
    expect(pane!.width, "the pane has the whole row").toBeGreaterThanOrEqual(cols!.width - 1);
    expect(t!.width, "the table fills its panel").toBeGreaterThanOrEqual(pane!.width - 4);
    // every group row spans the table and starts at its left: a domain is a row, not a tile beside another
    const rows = await groups(page).evaluateAll((trs) => trs.map((tr) => ({ left: Math.round(tr.getBoundingClientRect().left), top: tr.getBoundingClientRect().top })));
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(new Set(rows.map((r) => r.left)).size, "the domains start at one left").toBe(1);
    for (let i = 1; i < rows.length; i++) expect(rows[i].top, "each domain under the one before").toBeGreaterThan(rows[i - 1].top);
    await expectNoSidewaysScroll(page);
  });

  test("every domain starts closed: its name, its counts and its description show, its tools do not", async ({ page }) => {
    await load(page);
    const all = await toggles(page).all();
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const button of all) await expect(button).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`main tbody ${SHOWN}`)).toHaveCount(0);
    // the folded tool rows take no room: the domains stand row on row
    for (const height of await page.locator("main tbody tr.fd-folded").evaluateAll((trs) => trs.map((tr) => tr.getBoundingClientRect().height)))
      expect(height, "a folded tool row takes no room").toBe(0);
    const monitoring = domain(page, "monitoring");
    await expect(monitoring.getByText(/\d+ of \d+ on/)).toBeVisible();
    await expect(monitoring.getByText("Which hosts and services are up")).toBeVisible();
    // a domain without tools has nothing to open: its name is a heading with no button
    await expect(domain(page, "idle").getByRole("heading", { level: 3, name: "idle" }).locator("button")).toHaveCount(0);
    await showTools(page);
    await expect(page.getByRole("button", { name: "expand all" })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  test("a domain opens from its name to its tools under it, in the same columns, and closes there", async ({ page }) => {
    await load(page);
    const rows = domain(page, "monitoring").locator(SHOWN);
    await toggle(page, "monitoring").click();
    await expect(toggle(page, "monitoring")).toHaveAttribute("aria-expanded", "true");
    await expect(rows.first()).toBeVisible();
    // the tool rows are rows of the same table: as wide as the group row over them
    const [head, tool] = await Promise.all([domain(page, "monitoring").locator("tr.fd-group").boundingBox(), rows.first().boundingBox()]);
    expect(Math.abs(tool!.x - head!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(tool!.width - head!.width)).toBeLessThanOrEqual(1);
    await expectNoSidewaysScroll(page);
    await toggle(page, "monitoring").click();
    await expect(rows).toHaveCount(0);
  });

  test("the bulk buttons in a group row do not open the domain", async ({ page }) => {
    await load(page);
    await domain(page, "storage").getByRole("button", { name: /select all|deselect all/ }).first().click({ force: true });
    await expect(toggle(page, "storage")).toHaveAttribute("aria-expanded", "false");
  });

  test("a filter forces the domains with matches open, the chevron pointing down", async ({ page }) => {
    await load(page);
    await showTools(page);
    await page.getByRole("searchbox", { name: "Search tools and descriptions" }).fill("disk");
    await expect(page.locator(`main tbody ${SHOWN}`).first()).toBeVisible();
    const all = await toggles(page).all();
    expect(all.length).toBeGreaterThan(0);
    for (const button of all) {
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(button.locator(".fd-icon"), "the chevron points down on a domain the filter opened").toHaveCSS("rotate", "0deg");
    }
    await expectNoSidewaysScroll(page);
  });

  test("expand all opens every domain that has tools, collapse all closes them", async ({ page }) => {
    await load(page);
    await showTools(page);
    await page.getByRole("button", { name: "expand all" }).click();
    for (const button of await toggles(page).all()) await expect(button).toHaveAttribute("aria-expanded", "true");
    await expectNoSidewaysScroll(page);
    await page.getByRole("button", { name: "collapse all" }).click();
    for (const button of await toggles(page).all()) await expect(button).toHaveAttribute("aria-expanded", "false");
  });

  test("the tools table fits its panel from a tablet's width: no column is cut at the panel's right edge", async ({ page }) => {
    await load(page);
    if (page.viewportSize()!.width <= 760) return;
    const [panel, table] = await Promise.all([page.locator("main .fd-panel").last().boundingBox(), page.locator("main table:has(tr.fd-group)").boundingBox()]);
    expect(table!.x + table!.width).toBeLessThanOrEqual(panel!.x + panel!.width + 1);
    const scrolls = await page.locator("main table:has(tr.fd-group)").evaluate((t) => {
      let el = t.parentElement;
      while (el && el !== document.body) { if (el.scrollWidth > el.clientWidth + 1) return true; el = el.parentElement; }
      return false;
    });
    expect(scrolls, "something around the table scrolls sideways").toBe(false);
  });
});
