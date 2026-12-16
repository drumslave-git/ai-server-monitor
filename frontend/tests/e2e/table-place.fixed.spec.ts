// A table scrolls sideways only where its columns do not fit (ASM-67): a run of three models (one done, one running, one
// queued) showed a scroll bar under its Models and Verdict tables with room to spare, the tables a 64th of a pixel wider
// than their place. A fixed-width spec: it sets its own window widths, every desktop width the sweep reaches from 1280 to
// 3440, the window resized in place (the tables measure again on a resize, as they do when the page opens).
import { http, HttpResponse } from "msw";
import { makeModel, makeRun, makeRunningRun } from "../mocks/fixtures/benchmarks";
import { expect, test } from "./fixtures";
import { load } from "./layout-support";
import { sideScroll } from "./ui-check";

/** The step of the sweep over the desktop widths, in px: a table off by a fraction of a pixel is off at some widths and not
 *  at their neighbours (the three models' run at 1317, 1354 and 1428 of every 37th width), so the sweep takes many. */
const STEP = 11;
const DESKTOP = { from: 1280, to: 3440 };

/** A run of more models than a desktop row holds side by side. */
const MANY = 12;
const manyModels = () =>
  makeRun({ id: 8, models: Array.from({ length: MANY }, (_, i) => makeModel({ id: 80 + i, run_id: 8, position: i + 1, model: `model-number-${i + 1}` })) });

/** How far each table of the page reaches past its place (px; 0 where it fits). */
const pastTheirPlace = (page: import("@playwright/test").Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".fd-table-wrap")].map((wrap) => {
      const box = wrap.getBoundingClientRect();
      const place = box.left + wrap.clientLeft + box.width - (wrap.offsetWidth - wrap.clientWidth);
      return Math.max(0, wrap.querySelector(":scope > table")!.getBoundingClientRect().right - place);
    }),
  );

test("a running run's tables never scroll sideways at a desktop width where their columns fit", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: DESKTOP.from, height: 900 });
  await load(page, "#/benchmarks/2");
  const faults: string[] = [];
  for (let width = DESKTOP.from; width <= DESKTOP.to; width += STEP) {
    await page.setViewportSize({ width, height: 900 });
    // the measure runs in the frame after the resize
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    faults.push(...(await sideScroll(page)).map((f) => `${width}: ${f}`));
  }
  expect(faults).toEqual([]);
});

test("tables whose columns do not fit still scroll sideways: many models at 1280", async ({ page, network }) => {
  network.use(http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [manyModels(), makeRunningRun()] })));
  await page.setViewportSize({ width: 1280, height: 900 });
  await load(page, "#/benchmarks/8");
  expect(Math.max(...(await pastTheirPlace(page))), "a table of twelve models scrolls at 1280").toBeGreaterThan(0);
  expect(await sideScroll(page)).toEqual([]);
});
