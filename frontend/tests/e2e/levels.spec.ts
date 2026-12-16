// Benchmarks with thinking levels: the setup with the level boxes, the run with a row per model and level, and the page of
// a model with its scenarios grouped by level, at every width and in both themes. Nothing sticks out sideways, a level
// box stays whole, a row stays short.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeLevelsDetail, makeLevelsRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeLevelsRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())),
];

const lines = (el: Locator) =>
  el.evaluate((n) => {
    const range = document.createRange();
    range.selectNodeContents(n);
    return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
  });

const noSidewaysScroll = async (page: Page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
};

test("the setup keeps the five level boxes whole and inside the window", async ({ page, network }) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/new");
  const group = page.getByRole("group", { name: "Thinking levels" });
  await expect(group).toBeVisible();
  const view = page.viewportSize()!;
  for (const level of ["auto", "none", "low", "medium", "high"]) {
    const box = group.getByRole("checkbox", { name: level });
    await expect(box).toBeChecked();
    const label = group.getByText(level, { exact: true });
    expect(await lines(label), `"${level}" stays on one line`).toBe(1);
    const at = (await label.boundingBox())!;
    expect(at.x, `"${level}" starts inside the window`).toBeGreaterThanOrEqual(0);
    expect(at.x + at.width, `"${level}" ends inside the window`).toBeLessThanOrEqual(view.width);
  }
  await noSidewaysScroll(page);
});

test("the run keeps a row per model and level short and inside the window", async ({ page, network }) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/6");
  await expect(page.getByRole("heading", { name: "Levels" })).toBeVisible();
  const view = page.viewportSize()!;
  for (const table of await page.getByRole("table").all()) {
    // a comparison whose texts do not fit side by side stands its values under each other (data-crowded="values"): each value
    // on a line of its own under the row's name, whole and inside the window
    const stacked = (await table.locator("xpath=ancestor::div[contains(@class, 'fd-table-wrap')][1]").getAttribute("data-crowded")) === "values";
    for (const row of await table.locator("tbody tr").all()) {
      if (!stacked) {
        expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(450);
        continue;
      }
      const cells = await row.locator("td").evaluateAll((tds) =>
        tds.map((td) => {
          const r = td.getBoundingClientRect();
          return { x: r.left, right: r.right, top: r.top, bottom: r.bottom, cut: td.scrollWidth > td.clientWidth + 1 };
        }),
      );
      for (const [i, cell] of cells.entries()) {
        expect(cell.cut, "a stacked value is not cut").toBe(false);
        expect(cell.x, "a stacked value starts inside the window").toBeGreaterThanOrEqual(0);
        expect(cell.right, "a stacked value ends inside the window").toBeLessThanOrEqual(view.width);
        if (i > 0) {
          expect(cell.top, "values stand under each other").toBeGreaterThanOrEqual(cells[i - 1].bottom - 1);
          expect(cell.x, "values stand at one x").toBeCloseTo(cells[1].x, 0);
        }
      }
    }
  }
  await noSidewaysScroll(page);
});

test("the page of a model names the level of each scenario and stays inside the window", async ({ page, network }) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/6/61");
  await expect(page.getByRole("heading", { name: "test-large" })).toBeVisible();
  // the scenarios of every level in one panel, each naming the level it was played at beside its title
  const scenarios = page.getByRole("region", { name: "scenarios", exact: true });
  const high = scenarios.locator("details").filter({ has: page.locator("summary > .fd-meta", { hasText: /^high$/ }) });
  await expect(high).toHaveCount(1);
  await high.getByText("Looks at the disk usage").click();
  await expect(high.getByText("The answer was cut off by the output limit.")).toBeVisible();
  await noSidewaysScroll(page);
});
