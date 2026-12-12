// The links of the Benchmarks pages (a level, a model, a verdict word, a comparison cell, the page of one model opened with
// ?level= or ?scenario=) and the context size field of Settings and of a benchmark pick, at the widths and schemes of the
// Playwright projects. Nothing sticks out sideways, hovering a link moves nothing, the note of a field stands in that field.
// With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeComparison, makeLevelsDetail, makeLevelsRun, makeRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { makeSettingsDoc } from "../mocks/fixtures/settings";
import { expect, showInHead, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/links-${name}-${project}.png` });
};

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeLevelsRun(), makeRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLevelsDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
];

async function open(page: Page, hash: string, heading: string) {
  await page.goto(`/${hash}`);
  await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The size and place of every box of the main area: hovering a link must not change any of them. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("main *")].slice(0, 500).map((el) => {
      const r = el.getBoundingClientRect();
      return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    }),
  );

/** The chip of a filter: on a phone and a tablet the head's filters fold behind one button, which is opened first. */
const filterChip = (page: Page, name: string) => showInHead(page.getByRole("button", { name }));

async function noShift(page: Page, link: Locator) {
  await link.scrollIntoViewIfNeeded();
  await link.page().waitForTimeout(400); // the head turns compact with the scroll
  const before = await boxes(page);
  await link.hover();
  expect(await boxes(page)).toEqual(before);
  await link.focus();
  expect(await boxes(page)).toEqual(before);
}

test("the run's links keep their place when pointed at, and a level opens the model page with that level", async ({ page, network }, info) => {
  network.use(...routes());
  await open(page, "#/benchmarks/6", "Run #6");
  const verdict = page.getByRole("heading", { name: "Verdict" }).locator("xpath=ancestor::section[1]");
  const level = verdict.getByRole("link", { name: "test-large · medium" });
  await noShift(page, level);
  await expectNoSidewaysScroll(page);
  await shot(page, "run", info.project.name);
  await level.click();
  await expect(page).toHaveURL(/#\/benchmarks\/6\/61\?level=medium$/);
  await filterChip(page, "Clear the level filter");
  await expectNoSidewaysScroll(page);
  await page.goBack();
  await expect(page).toHaveURL(/#\/benchmarks\/6$/);
});

test("the runs list shows a pointed run as a link", async ({ page, network }, info) => {
  network.use(...routes());
  await open(page, "#/benchmarks", "Benchmarks");
  const run = page.getByRole("link", { name: /Run #6/ });
  await expect(run).toBeVisible();
  await run.hover();
  await expectNoSidewaysScroll(page);
  await shot(page, "runs-list", info.project.name);
  await run.focus();
  await shot(page, "runs-list-focus", info.project.name);
});

test("a model page opened with ?level= shows one level and its chip, and ?scenario= one scenario", async ({ page, network }, info) => {
  network.use(...routes());
  await open(page, "#/benchmarks/6/61?level=medium", "test-large");
  const chip = await filterChip(page, "Clear the level filter");
  await expect(page.getByText("Looks at the disk usage")).toHaveCount(1);
  await expectNoSidewaysScroll(page);
  await shot(page, "model-level", info.project.name);
  await chip.click();
  await expect(page).toHaveURL(/#\/benchmarks\/6\/61$/);
  await expect(page.getByText("Looks at the disk usage")).toHaveCount(3);
  await open(page, "#/benchmarks/6/61?scenario=tools-disk-usage", "test-large");
  await filterChip(page, "Clear the scenario filter");
  await expectNoSidewaysScroll(page);
  await shot(page, "model-scenario", info.project.name);
});

test("the comparison links its heads and scenario scores to the model pages and stays inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await open(page, "#/benchmarks/compare/11,71", "Results side by side");
  const link = page.getByRole("link", { name: "Run #7" }).first();
  await expect(link).toBeVisible();
  await expect(page.locator("table a[href*='?level=']").first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "compare", info.project.name);
});

test("the context size of a pick keeps its label and its Required note beside the input", async ({ page, network }, info) => {
  network.use(...routes());
  await open(page, "#/benchmarks/new", "New run");
  await page.getByRole("checkbox", { name: "test-large" }).check();
  await page.getByRole("checkbox", { name: "test-small" }).check();
  const large = page.getByLabel("context size of test-large");
  await large.fill("32768");
  await expect(page.getByText("context size (tokens)")).toHaveCount(2);
  const small = page.getByLabel("context size of test-small");
  // the note and the input are one field: the note's box starts under the input, at its left edge
  const note = page.getByText("Required");
  const inBox = (await small.boundingBox())!;
  const noteBox = (await note.boundingBox())!;
  expect(Math.abs(noteBox.x - inBox.x)).toBeLessThan(40);
  expect(noteBox.y).toBeGreaterThanOrEqual(inBox.y + inBox.height - 1);
  await expect(page.getByRole("button", { name: "start run" })).toBeDisabled();
  await expectNoSidewaysScroll(page);
  await small.scrollIntoViewIfNeeded();
  await shot(page, "pick-one-required", info.project.name);
});

test("Settings says once, under the model, that a model without a context size needs one, in the model sections that need it", async ({ page, network }, info) => {
  // every role picks test-judge, the fixture's model of gpu with no context size
  const pick = (sized: boolean) =>
    makeSettingsDoc((d) => {
      for (const section of ["llm", "worker", "decision"]) Object.assign(d.values[section] as Record<string, unknown>, { server: "gpu", model: "test-judge", enabled: true });
      if (sized) {
        const gpu = (d.values.servers as { servers: { name: string; models: { name: string; context_size: number | null }[] }[] }).servers[0];
        gpu.models.find((m) => m.name === "test-judge")!.context_size = 8192;
      }
    });
  const need = "Type this model's context size (as configured on its server) in Settings → LLM servers.";
  for (const sized of [false, true]) {
    network.use(http.get("/api/settings", () => HttpResponse.json(pick(sized))));
    for (const [section, heading] of [["llm", "Main model"], ["worker", "Worker model"], ["decision", "Decision model"]] as const) {
      await open(page, `#/settings/${section}`, heading);
      await page.reload(); // a change of the address alone keeps the document the page loaded
      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
      const field = page.getByLabel(/^model/).first();
      await field.evaluate((el) => el.scrollIntoView({ block: "center" })); // the note under the field stays in the shot
      const label = field.locator("xpath=ancestor::label[1]");
      if (sized || section === "decision") {
        await expect(page.getByText(need)).toHaveCount(0);
      } else {
        await expect(page.getByText(need)).toHaveCount(1);
        await expect(label.getByText(need)).toHaveCount(1);
      }
      await expectNoSidewaysScroll(page);
      await shot(page, `settings-${section}-${sized ? "filled" : "empty"}`, info.project.name);
    }
  }
});

test("the benchmark run shows the context size as a fact of the model", async ({ page, network }, info) => {
  // the first handler that matches answers, so the one of this test comes before the common ones
  network.use(http.get("/api/benchmarks/models/:id", () => HttpResponse.json({ ...makeLevelsDetail(), context_size: 32768 })), ...routes());
  await open(page, "#/benchmarks/6/61", "test-large");
  await expect(page.getByText("context size", { exact: true }).first()).toBeVisible();
  await page.getByText("context size", { exact: true }).first().scrollIntoViewIfNeeded();
  await expectNoSidewaysScroll(page);
  await shot(page, "model-facts", info.project.name);
});
