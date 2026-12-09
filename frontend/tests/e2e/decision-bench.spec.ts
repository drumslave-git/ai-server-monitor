// Benchmarks with a decision model: the setup row with the role picker, the run with both kinds of model, and a decision
// model's page, at every width and in both themes. Nothing sticks out sideways, the role picker stays whole, a status word
// stays on one line. With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeDecisionDetail, makeMixedRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";

const routes = () => {
  const run = makeMixedRun();
  return [
    http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
    http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
    http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [run] })),
    http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeDecisionDetail())),
  ];
};

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/decision-${name}-${project}.png` });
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

test("the setup keeps the role picker of a decision pick whole", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/new");
  await page.getByRole("checkbox", { name: "test-large" }).check();
  await page.getByRole("checkbox", { name: "test-small" }).check();
  await page.getByLabel("context size of test-large").fill("32768");
  const group = page.getByRole("radiogroup", { name: "how test-small is played" });
  await group.getByRole("radio", { name: "decision model" }).check();
  await expect(group.getByRole("radio", { name: "decision model" })).toBeChecked();
  const box = (await group.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.x, "the picker starts inside the window").toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, "the picker ends inside the window").toBeLessThanOrEqual(view.width);
  for (const label of ["chat model", "decision model"]) {
    const el = group.getByText(label, { exact: true });
    expect(await lines(el), `"${label}" stays on one line`).toBe(1);
  }
  await noSidewaysScroll(page);
  await shot(page, "setup", info.project.name);
});

test("the run with both kinds of model keeps its tables inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/4");
  // the decision model is a column beside the chat model in the same tables, not a section of its own
  await expect(page.getByText("1 chat, 1 decision")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "test-tiny · auto" }).first()).toBeVisible();
  for (const table of await page.getByRole("table").all()) {
    for (const row of await table.locator("tbody tr").all()) {
      expect((await row.boundingBox())!.height, "a row stays short").toBeLessThan(450);
    }
  }
  const decision = page.getByRole("table").first();
  for (const el of await decision.getByText("done", { exact: true }).all()) {
    expect(await lines(el), "the status stays on one line").toBe(1);
  }
  await noSidewaysScroll(page);
  await shot(page, "results", info.project.name);
});

test("the page of a decision model shows its cases inside the window", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/4/42");
  await expect(page.getByRole("heading", { name: "test-tiny" })).toBeVisible();
  await page.getByText("Editing a file in place").click();
  await expect(page.getByText(/answered read-only/)).toBeVisible();
  await noSidewaysScroll(page);
  await shot(page, "model", info.project.name);
});
