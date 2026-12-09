// The Benchmarks run page with a model running, models queued and models done with scores: shared by the verdict specs.
import type { Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeModel, makeRun, makeSetup } from "../mocks/fixtures/benchmarks";
import { expect } from "./fixtures";

export const verdictRoutes = () => {
  const run = makeRun({
    id: 9,
    status: "running",
    finished_at: null,
    models: [
      makeModel({ id: 91, run_id: 9, model: "qwen3-coder-30b-a3b-instruct-q4_k_m", status: "running", phase: "model 1/10: scenario 1/22 (cards - ambiguous)", finished_at: null, scores: null, speed: null, verdict: null }),
      makeModel({ id: 92, run_id: 9, position: 2, model: "gemma-3-27b-it", status: "queued", phase: "", started_at: null, finished_at: null, scores: null, speed: null, verdict: null }),
      makeModel({ id: 93, run_id: 9, position: 3, model: "llama-3.3-70b", status: "queued", phase: "", started_at: null, finished_at: null, scores: null, speed: null, verdict: null }),
      makeModel({ id: 94, run_id: 9, position: 4, model: "test-large" }),
    ],
  });
  return [
    http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup({ running_run_id: 9 }))),
    http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [run] })),
  ];
};

/** Open the run, check the status words stay on one line and no row is tall, and keep a shot when SHOT_DIR is set. */
export async function checkVerdict(page: Page, shot: string) {
  await page.goto("/#/benchmarks/9");
  // the Verdict table: the first table of the run (the table of runs stands before it)
  const table = page.getByRole("region", { name: "Run", exact: true }).getByRole("table").first();
  await expect(table.getByText("running", { exact: true })).toBeVisible();
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${shot}.png` });
  for (const word of ["running", "queued"]) {
    for (const el of await table.getByText(word, { exact: true }).all()) {
      const h = await el.evaluate((n) => ({ box: n.getBoundingClientRect().height, line: parseFloat(getComputedStyle(n).lineHeight) }));
      expect(h.box, `"${word}" stays on one line`).toBeLessThanOrEqual(h.line + 1);
    }
  }
  // what the run is doing now: a line over the models' table, as wide as its panel, never a share of a model's column
  const progress = page.getByRole("region", { name: "Run", exact: true }).getByText("qwen3-coder-30b-a3b-instruct-q4_k_m · model 1/10: scenario 1/22 (cards - ambiguous)");
  const room = await progress.evaluate((n) => ({
    lines: n.getBoundingClientRect().height / parseFloat(getComputedStyle(n).lineHeight),
    width: n.getBoundingClientRect().width,
    panel: n.closest(".fd-panel")!.getBoundingClientRect().width,
  }));
  // as wide as its panel but the panel's padding, so it takes the lines of a sentence of the panel's width: two where a
  // model's column took four at 768, three on a phone
  expect(room.width, "the progress line is as wide as its panel").toBeGreaterThanOrEqual(room.panel - 64);
  expect(room.lines, "the progress line has room").toBeLessThanOrEqual(room.panel < 640 ? 3.5 : 2.5);
  expect((await progress.boundingBox())!.y, "it stands over the table").toBeLessThan((await table.boundingBox())!.y);
  for (const row of await table.locator("tbody tr").all()) {
    const h = (await row.boundingBox())!.height;
    expect(h, "a row stays short").toBeLessThan(450);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
}
