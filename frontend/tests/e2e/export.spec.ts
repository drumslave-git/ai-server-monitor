// Saving a run or a comparison as JSON or PDF: the two download links on the run and in the head of the comparison, and the
// names of scenarios that wrap in their fold instead of being cut, at every width and in both themes. Nothing sticks out
// sideways and the head keeps its save links whole. With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeAttemptsRunWithSpread, makeBackends, makeComparison, makeLongNamesDetail, makeRun, makeRunningRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeAttemptsRunWithSpread(), makeRun(), makeRunningRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLongNamesDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
  http.get("/api/benchmarks/compare/export", () => new HttpResponse("{}", { headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="benchmark-compare-1-7.json"' } })),
  http.get("/api/benchmarks/runs/:id/export", ({ params }) => new HttpResponse("{}", { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="benchmark-run-${params.id}.json"` } })),
];

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/export-${name}-${project}.png` });
};

/** A shot of one part of the page: the panes scroll, so a shot of the window shows only what is on top. */
const shotOf = async (el: Locator, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  await el.page().addStyleTag({ content: ".fd-bottom, .fd-head-sticky, .fd-pane-foot, .fd-savebar { visibility: hidden !important; }" });
  await el.screenshot({ path: `${process.env.SHOT_DIR}/export-${name}-${project}.png` });
};

const noSidewaysScroll = async (page: Page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
};

/** The head of a panel: both save links are whole, inside the window and side by side. */
const checkHead = async (page: Page, head: Locator) => {
  const json = head.getByRole("link", { name: "JSON" });
  const pdf = head.getByRole("link", { name: "PDF" });
  await expect(json).toBeVisible();
  await expect(pdf).toBeVisible();
  const width = page.viewportSize()!.width;
  const first = (await json.boundingBox())!;
  const second = (await pdf.boundingBox())!;
  expect(Math.abs(first.y - second.y), "the two save links stand on one line").toBeLessThan(8);
  for (const link of [json, pdf]) {
    const at = (await link.boundingBox())!;
    expect(at.x, "a save link starts inside the window").toBeGreaterThanOrEqual(0);
    expect(at.x + at.width, "a save link ends inside the window").toBeLessThanOrEqual(width);
    expect(at.height, "a save link is one line").toBeLessThan(60);
    expect(await link.evaluate((el) => el.scrollWidth <= el.clientWidth), "a save link is not cut").toBe(true);
  }
};

test("the run has its save links beside 'save as' and they download the file", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/7");
  const heading = page.getByRole("heading", { name: "Run #7" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::section[1]");
  await checkHead(page, head);
  await noSidewaysScroll(page);
  await shot(page, "run", info.project.name);
  await shotOf(head, "run-saves", info.project.name);
  // the file name comes from the server's Content-Disposition (checked in the backend tests); the mocked answer only has to download
  const [download] = await Promise.all([page.waitForEvent("download"), head.getByRole("link", { name: "JSON" }).click()]);
  expect(download.url()).toContain("/api/benchmarks/runs/7/export?format=json");
});

test("the comparison has its save links next to 'pick other runs'", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/compare/1,7");
  const heading = page.getByRole("heading", { name: "Runs side by side" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::div[contains(@class,'fd-panel-head')][1]");
  await checkHead(page, head);
  await expect(head.getByRole("link", { name: "pick other runs" })).toBeVisible();
  await noSidewaysScroll(page);
  await shot(page, "compare", info.project.name);
  await shotOf(head, "compare-head", info.project.name);
});

/** The two save buttons are off, whole, side by side and say why in their title. */
const checkOff = async (head: Locator, why: string) => {
  const json = head.getByRole("button", { name: "JSON" });
  const pdf = head.getByRole("button", { name: "PDF" });
  for (const off of [json, pdf]) {
    await expect(off).toBeVisible();
    await expect(off).toBeDisabled();
    await expect(off).toHaveAttribute("title", why);
  }
  await expect(head.getByRole("link", { name: "JSON" })).toHaveCount(0);
  const first = (await json.boundingBox())!;
  const second = (await pdf.boundingBox())!;
  expect(Math.abs(first.y - second.y), "the two buttons stand on one line").toBeLessThan(8);
};

test("a run that goes cannot be saved: the buttons are off and say why", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/2");
  const heading = page.getByRole("heading", { name: "Run #2" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::section[1]");
  await checkOff(head, "A run can be saved once it has finished or been stopped.");
  await noSidewaysScroll(page);
  await shotOf(head, "run-saves-off", info.project.name);
});

test("a comparison with a run that goes cannot be saved either", async ({ page, network }, info) => {
  network.use(...routes());
  network.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ ...makeComparison(), runs: [makeRun(), makeRunningRun()] })));
  await page.goto("/#/benchmarks/compare/1,2");
  const heading = page.getByRole("heading", { name: "Runs side by side" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::div[contains(@class,'fd-panel-head')][1]");
  await checkOff(head, "A comparison can be saved once every run in it has finished or been stopped.");
  await expect(head.getByRole("link", { name: "pick other runs" })).toBeVisible();
  await noSidewaysScroll(page);
  await shotOf(head, "compare-head-off", info.project.name);
});

test("long scenario names wrap in their fold and are shown whole", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/7/71");
  const folds = page.locator("details.fd-fold-wrap");
  await expect(folds).toHaveCount(2);
  for (const fold of await folds.all()) {
    const summary = fold.locator("> summary");
    const name = summary.locator("> span:not(.fd-meta):not(.fd-tag)");
    await name.scrollIntoViewIfNeeded();
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth), "a scenario name is not cut at the side").toBe(true);
    expect(await name.evaluate((el) => getComputedStyle(el).textOverflow), "no ellipsis on a scenario name").toBe("clip");
    const box = (await summary.boundingBox())!;
    expect(box.x + box.width, "the head ends inside the window").toBeLessThanOrEqual(page.viewportSize()!.width);
    // a name that is longer than the line goes onto more lines: the head grows with it
    const lines = await name.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    if (page.viewportSize()!.width <= 400) expect(lines, "a long name takes more than one line at phone width").toBeGreaterThan(1);
  }
  await expect(folds.nth(1).locator("> summary .fd-meta")).toHaveText("3 attempts");
  expect(await folds.nth(1).locator("> summary .fd-meta").evaluate((el) => el.scrollWidth <= el.clientWidth), "the attempts count is not cut").toBe(true);
  await noSidewaysScroll(page);
  await shot(page, "names", info.project.name);
  await shotOf(folds.first().locator("xpath=ancestor::section[1]"), "names-list", info.project.name);
});
