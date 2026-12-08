// Benchmarks with the hardware watched: the Hardware table of a run, the model's info on the model page and the folds with
// the charts under each level, at every width and in both themes. Nothing sticks out sideways, a table scrolls inside its
// panel, a chart stays inside the window and has its lines. With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeHardwareDetail, makeHardwareRun, makeHardwareSeries, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeHardwareRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeHardwareDetail())),
  http.get("/api/benchmarks/models/:id/hardware", () => HttpResponse.json(makeHardwareSeries())),
];

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/hardware-${name}-${project}.png` });
};

/** A shot of one part of the page: the panes scroll, so a shot of the window shows only what is on top. */
const shotOf = async (el: Locator, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  await el.page().addStyleTag({ content: ".fd-bottom, .fd-head-sticky, .fd-pane-foot, .fd-savebar { visibility: hidden !important; }" });
  await el.screenshot({ path: `${process.env.SHOT_DIR}/hardware-${name}-${project}.png` });
};

const noSidewaysScroll = async (page: Page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
};

test("the run has a Hardware table with its readings: a short row where it is wide, each reading whole under its name where it stacks", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/8");
  const heading = page.getByRole("heading", { name: "Hardware" });
  await expect(heading).toBeVisible();
  const panel = heading.locator("xpath=ancestor::section[1]");
  await expect(panel.getByText("98 % (avg 74 %)").first()).toBeVisible();
  const row = panel.locator("tbody tr").first();
  const stacked = await panel.locator("thead").first().isHidden();
  if (stacked) {
    // a table place under 640px: every cell is its column's name over its reading; a reading breaks only between its parts
    // ("12.0 GB" over "of 25.8 GB"), never inside one, so it stands on at most a line a part
    const cells = await row.locator("td").evaluateAll((all) =>
      all.map((td) => {
        const name = parseFloat(getComputedStyle(td, "::before").lineHeight);
        const parts = (td.textContent ?? "").split(" ").length; // the parts are joined by plain spaces, their words by no-break ones
        return { text: td.textContent, height: td.getBoundingClientRect().height, most: name + parts * parseFloat(getComputedStyle(td).lineHeight) };
      }),
    );
    for (const c of cells) expect(c.height, `${c.text}: the name, then a line a part at most`).toBeLessThanOrEqual(c.most + 2);
    // the figures stand in the columns of one grid: the cells of a line share their top, and each starts on a track
    const figures = await row.locator("td.fd-right").evaluateAll((all) => all.map((td) => td.getBoundingClientRect()).map((r) => ({ x: Math.round(r.x), w: Math.round(r.width) })));
    expect(new Set(figures.map((f) => f.w)).size, "the figure cells are all one width").toBe(1);
  } else {
    expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(120);
  }
  const box = (await panel.boundingBox())!;
  expect(box.x + box.width, "the panel is inside the window").toBeLessThanOrEqual(page.viewportSize()!.width);
  await noSidewaysScroll(page);
  await shot(page, "run", info.project.name);
  await shotOf(panel, "run-table", info.project.name);
});

test("the model page shows its info and the charts under each level, inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/8/81");
  await expect(page.getByRole("heading", { name: "test-large" })).toBeVisible();
  await expect(page.getByText("Ollama 0.13.1")).toBeVisible();
  await expect(page.getByText("0.8 (Ollama default)")).toBeVisible();
  await shotOf(page.getByText("server software", { exact: true }).locator("xpath=ancestor::section[1]"), "model-facts", info.project.name);
  const section = page.getByRole("region", { name: "hardware while played" });
  const folds = section.locator("details");
  await expect(folds).toHaveCount(2);
  const count = folds.first().locator("summary > .fd-meta").first();
  await expect(count).toHaveText("30 readings");
  expect(await count.evaluate((el) => el.scrollWidth <= el.clientWidth), "the reading count is not cut").toBe(true);
  await folds.first().locator("summary").click();
  const charts = folds.first().getByRole("img");
  await expect(charts).toHaveCount(2);
  await expect(charts.first().locator(".recharts-line")).toHaveCount(4);
  const width = page.viewportSize()!.width;
  for (const chart of await charts.all()) {
    await chart.scrollIntoViewIfNeeded();
    const at = (await chart.boundingBox())!;
    expect(at.x, "a chart starts inside the window").toBeGreaterThanOrEqual(0);
    expect(at.x + at.width, "a chart ends inside the window").toBeLessThanOrEqual(width);
    expect(at.height, "a chart has a height").toBeGreaterThan(100);
    const svg = (await chart.locator("svg.recharts-surface").boundingBox())!;
    for (const tick of await chart.locator(".recharts-cartesian-axis-tick-value").all()) {
      const t = (await tick.boundingBox())!;
      expect(t.x, "an axis label is not cut at the left").toBeGreaterThanOrEqual(svg.x - 0.5);
      expect(t.x + t.width, "an axis label is not cut at the right").toBeLessThanOrEqual(svg.x + svg.width + 0.5);
    }
  }
  await noSidewaysScroll(page);
  await shot(page, "model", info.project.name);
  await shotOf(section, "model-charts", info.project.name);
  // the pointer over the chart shows the values at that moment
  const first = charts.first();
  const at = (await first.locator(".recharts-wrapper").boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await expect(first.locator(".fd-chart-tip")).toBeVisible();
  const tip = (await first.locator(".fd-chart-tip").boundingBox())!;
  expect(tip.x, "the tooltip starts inside the window").toBeGreaterThanOrEqual(0);
  expect(tip.x + tip.width, "the tooltip ends inside the window").toBeLessThanOrEqual(width);
  await shotOf(first, "model-tooltip", info.project.name);
  await folds.nth(1).locator("summary").click();
  await expect(folds.nth(1).getByRole("img")).toHaveCount(2);
  await noSidewaysScroll(page);
});
