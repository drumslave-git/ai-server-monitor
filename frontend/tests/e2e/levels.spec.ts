// Benchmarks with thinking levels: the setup with the level boxes, the run with a row per model and level, and the page of
// a model with its scenarios grouped by level, at every width and in both themes. Nothing sticks out sideways, a level
// box stays whole, a row stays short. With SHOT_DIR set a shot of each state is kept.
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

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/levels-${name}-${project}.png` });
};

/** A shot of one part of the page: the panes scroll, so a shot of the window shows only what is on top. */
const shotOf = async (el: Locator, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  // the bottom bar and the sticky heads sit on top of the part they scroll over: out of the shot, not out of the page
  await el.page().addStyleTag({ content: ".fd-bottom, .fd-head-sticky, .fd-pane-foot { visibility: hidden !important; }" });
  await el.screenshot({ path: `${process.env.SHOT_DIR}/levels-${name}-${project}.png` });
};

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

test("the setup keeps the five level boxes whole and inside the window", async ({ page, network }, info) => {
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
  await shot(page, "setup", info.project.name);
  await shotOf(group, "setup-levels", info.project.name);
});

test("the run keeps a row per model and level short and inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/6");
  await expect(page.getByRole("heading", { name: "Levels" })).toBeVisible();
  for (const table of await page.getByRole("table").all()) {
    for (const row of await table.locator("tbody tr").all()) {
      expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(450);
    }
  }
  await noSidewaysScroll(page);
  await shot(page, "results", info.project.name);
  for (const title of ["Verdict", "Levels", "Scores", "Speed"]) {
    await shotOf(page.getByRole("heading", { name: title }).locator("xpath=ancestor::section[1]"), `results-${title}`, info.project.name);
  }
});

test("the page of a model names the level of each scenario and stays inside the window", async ({ page, network }, info) => {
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
  await shot(page, "model", info.project.name);
  await shotOf(page.getByRole("heading", { name: "Levels" }).locator("xpath=ancestor::section[1]").getByRole("table"), "model-levels", info.project.name);
  await shotOf(high, "model-high", info.project.name);
});
