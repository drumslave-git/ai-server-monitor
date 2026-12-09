// Three layout checks, at the widths and schemes of the Playwright projects: a comparison of runs names its models whole (a line
// breaks between two names, not inside one, and a name longer than its cell wraps inside it), a comparison wider than the window
// shows by a soft edge that it scrolls sideways, and the list of LLM calls has a short column header and keeps "retry 2" together.
// With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeComparison, makeRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { callList, defaultCalls, makeCall } from "../mocks/fixtures/logs";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

/** How many lines a link stands on: the distinct tops of its boxes (a link of two words has two boxes on one line). */
const linesOf = (link: Locator) => link.evaluate((a) => new Set([...a.getClientRects()].map((r) => Math.round(r.top))).size);

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${project}.png` });
};

const LONG_NAME = "test-lab/test-large-instruct-2507-q4_k_m:32b";

async function open(page: Page, hash: string, heading: string) {
  await page.goto(`/${hash}`);
  await expect((heading ? page.getByRole("heading", { name: heading }) : page.locator("main").getByRole("heading")).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

const comparison = () => {
  const c = makeComparison();
  // a model name as long and as full of hyphens and colons as a real one, in the second run
  c.runs[1].models[0].model = LONG_NAME;
  return http.get("/api/benchmarks/compare", () => HttpResponse.json(c));
};

const benchmarkRoutes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeRun()] })),
  comparison(),
];

test("the comparison's models cell breaks between names, not inside one, and a name longer than its cell wraps inside it", async ({ page, network }, info) => {
  network.use(...benchmarkRoutes());
  await open(page, "#/benchmarks/compare/1,7", "Runs side by side");
  const cell = page.locator("tr", { has: page.getByRole("cell", { name: "models", exact: true }) }).locator("td").nth(1);
  const names = cell.locator("a");
  await expect(names).toHaveCount(2);
  // the short names stand on one line each (one box), wherever the comma falls
  for (const name of ["test-large", "test-small"]) {
    const lines = await linesOf(cell.getByRole("link", { name }));
    expect(lines, `${name} is broken at its hyphen`).toBe(1);
  }
  // the long one stays inside its cell, and the cell does not push the table wider than its column
  const longCell = page.locator("tr", { has: page.getByRole("cell", { name: "models", exact: true }) }).locator("td").nth(2);
  const box = (await longCell.boundingBox())!;
  const long = await longCell.getByRole("link", { name: LONG_NAME }).boundingBox();
  expect(long!.x + long!.width).toBeLessThanOrEqual(box.x + box.width + 1);
  expect(await longCell.evaluate((td) => td.scrollWidth - td.clientWidth)).toBeLessThanOrEqual(1);
  await expectNoSidewaysScroll(page);
  await shot(page, "compare", info.project.name);
});

test("a comparison stacks under its head where it is narrow, and a table wider than its place shows by a soft edge that it scrolls sideways", async ({ page, network }) => {
  network.use(...benchmarkRoutes());
  await open(page, "#/benchmarks/compare/1,7", "Runs side by side");
  const wrap = page.locator(".fd-panel > .fd-table-wrap").first();
  const style = await wrap.evaluate((el) => {
    const s = getComputedStyle(el);
    return { image: s.backgroundImage, attachment: s.backgroundAttachment, over: el.scrollWidth - el.clientWidth, stacked: getComputedStyle(el.querySelector("table")!).display === "block" };
  });
  expect(style.image.match(/linear-gradient/g)).toHaveLength(4);
  expect(style.attachment).toBe("local, local, scroll, scroll");
  if (style.stacked) {
    // where it does not fit as a table (a phone) every row is its name over its values and nothing scrolls sideways; the head stays
    // once over the rows, the runs' names links to their pages, each in the track its run's values take below
    expect(style.over, "a stacked comparison does not scroll sideways").toBeLessThanOrEqual(1);
    const runs = wrap.locator("thead th").filter({ has: page.getByRole("link") });
    await expect(runs).toHaveCount(2);
    await expect(runs.first().getByRole("link", { name: "Run #1" })).toBeVisible();
    const values = wrap.locator("tbody tr").first().locator("td");
    for (const i of [0, 1]) {
      const head = (await runs.nth(i).boundingBox())!;
      const value = (await values.nth(i + 1).boundingBox())!;
      expect(Math.abs(head.x - value.x), `run ${i + 1}'s name over its values`).toBeLessThanOrEqual(1);
      expect(head.y, "the head over the rows").toBeLessThan(value.y);
    }
    return;
  }
  // a table wider than its place (here the first table, made twice as wide as its panel): the edge is painted, a strip at the
  // table's right edge is not the colour of the card while there is more to the right
  await wrap.evaluate((el) => (el.querySelector("table")!.style.minWidth = `${el.clientWidth * 2}px`));
  expect(await wrap.evaluate((el) => el.scrollWidth - el.clientWidth), "the table scrolls sideways").toBeGreaterThan(0);
  const box = (await wrap.boundingBox())!;
  const strip = { x: box.x + box.width - 12, y: box.y + 8, width: 10, height: 4 };
  const at = async () => (await page.screenshot({ clip: strip })).toString("base64");
  const start = await at();
  await wrap.evaluate((el) => el.scrollTo(el.scrollWidth, 0));
  const end = await at();
  expect(end, "the right edge looks the same at the end of the scroll as at the start").not.toBe(start);
});

test("the LLM calls list keeps its token column header to two lines where it has room and 'retry 2' on one line", async ({ page, network }, info) => {
  network.use(http.get("/api/logs/llm", () => HttpResponse.json(callList([...defaultCalls(), makeCall({ id: 40, attempt: 2, purpose: "chat" })]))));
  await open(page, "#/logs/llm", "");
  const header = page.getByRole("columnheader", { name: /tokens in/ });
  const stacked = !(await header.isVisible());
  // the header keeps its room only where the list has 900 px or more (below that its columns squeeze as they did)
  const roomy = await page.evaluate(() => (document.querySelector(".fd-pane-scroll") as HTMLElement).clientWidth >= 900);
  if (!stacked && roomy) {
    const h = await page.locator("thead tr").first().boundingBox();
    // two lines of the legend's type (up to 26 px each, a lamp with its word) and the cell's padding
    expect(h!.height, "the header row is taller than two lines").toBeLessThanOrEqual(2 * 26 + 20);
    const tokens = await header.evaluate((th) => new Set([...th.querySelectorAll("span")].map((s) => Math.round(s.getBoundingClientRect().top))).size);
    expect(tokens, "the token header is on more than two lines").toBeLessThanOrEqual(2);
    const w = (await header.boundingBox())!.width;
    expect(w).toBeGreaterThan(60);
  }
  const retry = page.getByRole("link", { name: "retry 2" }).first();
  await expect(retry).toBeVisible();
  expect(await linesOf(retry), "retry 2 is broken over two lines").toBe(1);
  await expectNoSidewaysScroll(page);
  await shot(page, "llm-calls", info.project.name);
});
