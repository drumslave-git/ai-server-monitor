// Logs, compact: the loaded-records line over the app log is a line (not a page-wide band), the same level has the same
// colour in both schemes (the two projects of a fixed spec), and an LLM call on a phone is a short block.
import { http, HttpResponse } from "msw";
import { appLog, makeRecord } from "../mocks/fixtures/logs";
import { expect, test } from "./fixtures";

const NOW = Math.floor(Date.now() / 1000);
// one record each of warning and error, a whole minute apart, so each gets a cell of its own
const records = [
  makeRecord({ seq: 3, ts: NOW - 60, level: "ERROR", levelno: 40, message: "failed" }),
  makeRecord({ seq: 2, ts: NOW - 180, level: "WARNING", levelno: 30, message: "slow" }),
  makeRecord({ seq: 1, ts: NOW - 300, level: "INFO", levelno: 20, message: "started" }),
];

test("app log at 1920: the loaded-records line is one compact line", async ({ page, network }) => {
  network.use(http.get("/api/logs/app", () => HttpResponse.json(appLog(records))));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto("/#/logs/app");
  const strip = page.getByRole("img", { name: /Worst level/ });
  await expect(strip).toBeVisible();
  const box = (await strip.boundingBox())!;
  expect(box.width, "the strip is no page-wide stripe").toBeLessThan(800);
  const line = (await strip.locator("xpath=..").boundingBox())!;
  expect(line.height, "the line is one row of counters").toBeLessThan(100);
  expect(await strip.locator("xpath=ancestor::*[contains(@class,'fd-panel')]").count(), "no panel around the line").toBe(0);
});

test("app log: warning cells are orange, error cells red, in either scheme", async ({ page, network }) => {
  network.use(http.get("/api/logs/app", () => HttpResponse.json(appLog(records))));
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/logs/app");
  await expect(page.locator(".fd-cell-warn")).toHaveCount(1);
  const colours = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const of = (cls: string) => getComputedStyle(document.querySelector(cls)!).backgroundColor;
    const token = (name: string) => {
      const probe = document.createElement("i");
      probe.style.background = root.getPropertyValue(name);
      document.body.append(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    };
    return { warn: of(".fd-cell-warn"), crit: of(".fd-cell-crit"), info: of(".fd-cell-info"), warnToken: token("--warn"), critToken: token("--crit"), infoToken: token("--info") };
  });
  expect(colours.warn).toBe(colours.warnToken);
  expect(colours.crit).toBe(colours.critToken);
  expect(colours.info).toBe(colours.infoToken);
  expect(new Set([colours.warn, colours.crit, colours.info]).size, "three levels, three colours").toBe(3);
});

test("LLM calls at 390: a call is a short block", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/logs/llm");
  const row = page.locator("tbody tr").first();
  await expect(row).toBeVisible();
  // its time is one line (day and time beside each other) with the status under it, as tall as the purpose and model
  // beside it: three lines each
  const [time, purpose] = await row.locator("td").evaluateAll((all) => all.slice(0, 2).map((td) => td.getBoundingClientRect().height));
  const stamp = row.locator(".fd-stamp");
  expect(await stamp.evaluate((s) => new Set([...s.children].map((c) => Math.round(c.getBoundingClientRect().top))).size), "the day beside the time").toBe(1);
  expect(time, "the time cell is no taller than the purpose and model beside it").toBeLessThanOrEqual(Math.max(purpose, 3 * 24) + 1);
  // the row: its padding (2 × 12px), three lines of time, purpose and model, at most three of tokens and times, three of the
  // text, and the gaps between them (2 × 8px)
  const box = (await row.boundingBox())!;
  expect(box.height, "a call stays compact on a phone").toBeLessThanOrEqual(24 + 3 * 24 + 3 * 24 + 3 * 24 + 2 * 8 + 1);
  expect(await row.locator(".fd-meter").count(), "no meters on a phone").toBe(0);
});
