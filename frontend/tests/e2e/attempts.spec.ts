// Benchmarks with repeated scenarios: the attempts field of the setup, the median with its range in the tables of a run,
// the scenario that opens into its attempts, the picker of results and the results side by side, at every width and in both
// themes. Nothing sticks out sideways, a table scrolls inside its panel, a row stays short. With SHOT_DIR set a shot of each
// state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeAttemptsDetail, makeAttemptsRunWithSpread, makeBackends, makeComparison, makeRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeAttemptsRunWithSpread(), makeRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeAttemptsDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
];

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/attempts-${name}-${project}.png` });
};

/** A shot of one part of the page: the panes scroll, so a shot of the window shows only what is on top. */
const shotOf = async (el: Locator, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  await el.page().addStyleTag({ content: ".fd-bottom, .fd-head-sticky, .fd-pane-foot { visibility: hidden !important; }" });
  await el.screenshot({ path: `${process.env.SHOT_DIR}/attempts-${name}-${project}.png` });
};

const noSidewaysScroll = async (page: Page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
};

test("the setup has the attempts field, whole and inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/new");
  const field = page.getByRole("spinbutton", { name: /^Attempts per scenario/ });
  await expect(field).toHaveValue("3");
  const at = (await field.boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x + at.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await field.fill("11");
  await expect(page.getByText("A whole number from 1 to 10.")).toBeVisible();
  await field.scrollIntoViewIfNeeded();
  await noSidewaysScroll(page);
  await shot(page, "setup", info.project.name);
  await shotOf(field.locator("xpath=ancestor::label[1]"), "setup-attempts", info.project.name);
  await shotOf(page.getByRole("group", { name: "Thinking levels" }), "setup-levels", info.project.name);
});

test("the run shows the median with its range, keeps rows short and the page still", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/7");
  await expect(page.getByRole("heading", { name: "Levels" })).toBeVisible();
  await expect(page.getByText("75 (55–95)").first()).toBeVisible();
  for (const table of await page.getByRole("table").all()) {
    for (const row of await table.locator("tbody tr").all()) expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(450);
  }
  await noSidewaysScroll(page);
  await shot(page, "results", info.project.name);
  for (const title of ["Verdict", "Levels", "Scores", "Speed"]) {
    await shotOf(page.getByRole("heading", { name: title }).locator("xpath=ancestor::section[1]"), `results-${title}`, info.project.name);
  }
});

test("a scenario opens into its attempts inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/7/71");
  await expect(page.getByRole("heading", { name: "test-large" })).toBeVisible();
  // the scenarios of the model, one panel; the model played one level, so a fold does not name it
  const auto = page.getByRole("region", { name: "scenarios", exact: true });
  const disk = auto.locator("details").first(); // the scenario played three times with different scores
  const count = disk.locator("summary > .fd-meta").first();
  await expect(count).toHaveText("3 attempts");
  expect(await count.evaluate((el) => el.scrollWidth <= el.clientWidth), "the attempt count is not cut").toBe(true);
  await disk.getByText("Looks at the disk usage").click();
  await disk.getByText("attempt 3", { exact: true }).click();
  await expect(disk.getByText(/answer of attempt 3/)).toBeVisible();
  await noSidewaysScroll(page);
  await shot(page, "model", info.project.name);
  await shotOf(auto, "model-auto", info.project.name);
});

test("the picker lists the results to tick, an older one in its model's fold, and the comparison fits the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/compare");
  await page.getByRole("checkbox", { name: "test-large", exact: true }).check();
  await page.getByRole("button", { name: "test-large · 1 older result" }).click();
  await page.getByRole("checkbox", { name: /^test-large run #1 · / }).check();
  await noSidewaysScroll(page);
  await shot(page, "pick", info.project.name);
  await page.getByRole("link", { name: "compare", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Results side by side" })).toBeVisible();
  // a score reads as its verdict words it: "weakest Tool calls 91.7" beside 91.7, not 92
  const section = (title: string) => page.getByRole("heading", { name: title }).locator("xpath=ancestor::section[1]");
  await expect(section("Verdicts")).toContainText("weakest Tool calls 91.7");
  await expect(section("Scores").locator("tbody tr", { hasText: "Tool calls" }).locator("td").nth(1)).toHaveText("91.7");
  for (const table of await page.getByRole("table").all()) {
    for (const row of await table.locator("tbody tr").all()) expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(450);
  }
  await noSidewaysScroll(page);
  await shot(page, "compare", info.project.name);
  for (const title of ["Results side by side", "Verdicts", "Scores", "Speed", "Levels", "Scenarios"]) {
    await shotOf(page.getByRole("heading", { name: title }).locator("xpath=ancestor::section[1]"), `compare-${title}`, info.project.name);
  }
});
