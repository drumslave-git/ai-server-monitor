// Saving a run or a comparison as JSON or PDF: the JSON link and the PDF button on the run and in the head of the comparison,
// the pictures of the page's charts that the PDF button sends (light whatever the theme, sharp, with their lines drawn), and the
// names of scenarios that wrap in their fold instead of being cut, at every width and in both themes. Nothing sticks out
// sideways and the head keeps its save controls whole. With SHOT_DIR set a shot of each state is kept.
import type { Locator, Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeAttemptsRunWithSpread, makeBackends, makeComparison, makeHardwareRun, makeHardwareSeries, makeLongNamesDetail, makeRun, makeRunningRun, makeSetup, toResult } from "../mocks/fixtures/benchmarks";
import { expect, headAction, test } from "./fixtures";

const routes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeAttemptsRunWithSpread(), makeRun(), makeRunningRun()] })),
  http.get("/api/benchmarks/models/:id", () => HttpResponse.json(makeLongNamesDetail())),
  http.get("/api/benchmarks/compare", () => HttpResponse.json(makeComparison())),
  http.get("/api/benchmarks/compare/export", () => new HttpResponse("{}", { headers: { "content-type": "application/json", "content-disposition": 'attachment; filename="benchmark-compare-11-71.json"' } })),
  http.get("/api/benchmarks/runs/:id/export", ({ params }) => new HttpResponse("{}", { headers: { "content-type": "application/json", "content-disposition": `attachment; filename="benchmark-run-${params.id}.json"` } })),
];

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/export-${name}-${project}.png` });
};

/** A shot of one part of the page: the panes scroll, so a shot of the window shows only what is on top. */
const shotOf = async (el: Locator, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  await el.page().addStyleTag({ content: ".fd-bottom, .fd-head-sticky, .fd-pane-foot { visibility: hidden !important; }" });
  await el.screenshot({ path: `${process.env.SHOT_DIR}/export-${name}-${project}.png` });
};

const noSidewaysScroll = async (page: Page) => {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(wide, "the page does not scroll sideways").toBe(false);
};

/** The head of a panel: the JSON link and the PDF button are whole, inside the window and side by side. */
const checkHead = async (page: Page, head: Locator) => {
  const json = head.getByRole("link", { name: "JSON" });
  const pdf = head.getByRole("button", { name: "PDF" });
  await expect(json).toBeVisible();
  await expect(pdf).toBeVisible();
  const width = page.viewportSize()!.width;
  const first = (await json.boundingBox())!;
  const second = (await pdf.boundingBox())!;
  expect(Math.abs(first.y - second.y), "the two save controls stand on one line").toBeLessThan(8);
  for (const control of [json, pdf]) {
    const at = (await control.boundingBox())!;
    expect(at.x, "a save control starts inside the window").toBeGreaterThanOrEqual(0);
    expect(at.x + at.width, "a save control ends inside the window").toBeLessThanOrEqual(width);
    expect(at.height, "a save control is one line").toBeLessThan(60);
    expect(await control.evaluate((el) => el.scrollWidth <= el.clientWidth), "a save control is not cut").toBe(true);
  }
};

test("the run has its save controls beside 'save as' and they download the file", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/7");
  const heading = page.getByRole("heading", { name: "Run #7" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::section[1]");
  await checkHead(page, head);
  await noSidewaysScroll(page);
  await shot(page, "run", info.project.name);
  await shotOf(head, "run-saves", info.project.name);
  // the file name comes from the server's Content-Disposition (checked in the backend tests). The link downloads (its download
  // attribute) the run's JSON; it is not clicked: a link's download is asked for by the browser itself, outside the page's
  // network, so neither the network fixture nor page.route answers it and it reached the preview's proxy, which has no server
  // behind it (a proxy error in every project)
  const json = head.getByRole("link", { name: "JSON" });
  await expect(json).toHaveAttribute("href", "/api/benchmarks/runs/7/export?format=json");
  await expect(json).toHaveAttribute("download", "");
});

test("the comparison has its save links in its head; picking other results is the page head's compare results", async ({ page, network }, info) => {
  network.use(...routes());
  await page.goto("/#/benchmarks/compare/11,71");
  const heading = page.getByRole("heading", { name: "Results side by side" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::div[contains(@class,'fd-panel-head')][1]");
  await checkHead(page, head);
  await expect(head.getByRole("link", { name: "pick other results" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /all runs$/ })).toHaveAttribute("href", "#/benchmarks");
  // on a phone compare results is in the menu the head's "more actions" opens
  await expect(await headAction(page.getByRole("link", { name: "compare results" }))).toHaveAttribute("href", "#/benchmarks/compare");
  if (await page.getByRole("button", { name: "more actions" }).isVisible()) await page.keyboard.press("Escape");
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

test("a comparison with a result whose run goes cannot be saved either", async ({ page, network }, info) => {
  network.use(...routes());
  network.use(http.get("/api/benchmarks/compare", () => HttpResponse.json({ ...makeComparison(), results: [makeComparison().results[0], toResult(makeRunningRun().models[0], makeRunningRun())] })));
  await page.goto("/#/benchmarks/compare/11,21");
  const heading = page.getByRole("heading", { name: "Results side by side" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::div[contains(@class,'fd-panel-head')][1]");
  await checkOff(head, "A comparison can be saved once every run in it has finished or been stopped.");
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

/** What the page sent with the PDF request. */
type Sent = { url: string; body: { charts: { model_id: number; level: string | null; image: string }[] } };

const PDF_HEAD = { "content-type": "application/pdf", "content-disposition": 'attachment; filename="benchmark-run-8.pdf"' };

const pdfRoutes = (sent: Sent[], answer: () => Response = () => new HttpResponse("%PDF-1.3", { headers: PDF_HEAD })) => [
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [makeHardwareRun(), makeRun()] })),
  http.get("/api/benchmarks/models/:id/hardware", () => HttpResponse.json(makeHardwareSeries())),
  http.post("/api/benchmarks/runs/:id/export", async ({ request }) => {
    sent.push({ url: new URL(request.url).pathname, body: (await request.json()) as Sent["body"] });
    return answer();
  }),
  http.post("/api/benchmarks/compare/export", async ({ request }) => {
    const url = new URL(request.url);
    sent.push({ url: url.pathname + url.search, body: (await request.json()) as Sent["body"] });
    return new HttpResponse("%PDF-1.3", { headers: { ...PDF_HEAD, "content-disposition": 'attachment; filename="benchmark-compare-81-82-91.pdf"' } });
  }),
];

/** A picture the page sent, looked at in the browser: its size, its corner (the background) and how much of it is coloured or dark. */
const look = (page: Page, image: string) =>
  page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, img.width, img.height).data;
    let coloured = 0;
    let key = 0;
    let dark = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) > 60) {
        coloured += 1;
        // the key is the last line of the chart's box, over its padding: the bottom 40 CSS pixels (3 device pixels each)
        if (i / 4 >= (img.height - 120) * img.width) key += 1;
      }
      if (data[i] + data[i + 1] + data[i + 2] < 300) dark += 1;
    }
    return { width: img.width, height: img.height, corner: Array.from(ctx.getImageData(2, 2, 1, 1).data), coloured, dark, key };
  }, image);

test("the PDF button sends the page's own charts of every model and level, light and sharp, and downloads the file", async ({ page, network }, info) => {
  const sent: Sent[] = [];
  network.use(...routes());
  network.use(...pdfRoutes(sent));
  await page.goto("/#/benchmarks/8");
  const heading = page.getByRole("heading", { name: "Run #8" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::section[1]");
  await checkHead(page, head);
  const [download] = await Promise.all([page.waitForEvent("download"), head.getByRole("button", { name: "PDF" }).click()]);
  expect(download.suggestedFilename()).toBe("benchmark-run-8.pdf");
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe("/api/benchmarks/runs/8/export");
  // both models were watched (the mock gives each the same series): the load and the power chart of each level; none is on screen
  const charts = sent[0].body.charts;
  expect(charts.map((c) => `${c.model_id}/${c.level}`)).toEqual(["81/none", "81/none", "81/high", "81/high", "82/none", "82/none", "82/high", "82/high"]);
  for (const chart of charts) {
    const seen = await look(page, chart.image);
    expect(seen.width, "sharp: 440 CSS pixels at three device pixels each").toBe(440 * 3);
    expect(seen.height).toBeGreaterThan(300);
    expect(seen.corner, "white behind the chart, in a dark page too").toEqual([255, 255, 255, 255]);
    expect(seen.coloured, "its lines are drawn").toBeGreaterThan(200);
    expect(seen.dark, "its text is dark on the white").toBeGreaterThan(200);
    expect(seen.key, "its key (the coloured swatches of the lines) is in the picture, at the bottom").toBeGreaterThan(200);
  }
  if (process.env.SHOT_DIR) {
    const fs = await import("node:fs");
    fs.writeFileSync(`${process.env.SHOT_DIR}/export-chart-load-${info.project.name}.png`, Buffer.from(charts[0].image, "base64"));
    fs.writeFileSync(`${process.env.SHOT_DIR}/export-chart-power-${info.project.name}.png`, Buffer.from(charts[1].image, "base64"));
  }
  // nothing of the drawing is left behind
  await expect(page.locator(".fd-light")).toHaveCount(0);
  await expect(head.getByRole("button", { name: "PDF" })).toBeEnabled();
  await noSidewaysScroll(page);
});

test("the comparison's PDF button sends the charts of all its results", async ({ page, network }) => {
  const sent: Sent[] = [];
  const first = makeHardwareRun();
  const second = { ...makeHardwareRun(), id: 9, models: [{ ...makeHardwareRun().models[0], id: 91, run_id: 9 }] };
  network.use(...routes());
  network.use(...pdfRoutes(sent), http.get("/api/benchmarks/compare", () => HttpResponse.json({ ...makeComparison(), results: [toResult(first.models[0], first), toResult(first.models[1], first), toResult(second.models[0], second)] })));
  await page.goto("/#/benchmarks/compare/81,82,91");
  const heading = page.getByRole("heading", { name: "Results side by side" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::div[contains(@class,'fd-panel-head')][1]");
  const [download] = await Promise.all([page.waitForEvent("download"), head.getByRole("button", { name: "PDF" }).click()]);
  expect(download.suggestedFilename()).toBe("benchmark-compare-81-82-91.pdf");
  expect(sent[0].url).toBe("/api/benchmarks/compare/export?ids=81&ids=82&ids=91");
  expect([...new Set(sent[0].body.charts.map((c) => c.model_id))]).toEqual([81, 82, 91]);
  expect(sent[0].body.charts.every((c) => c.image.startsWith("iVBORw0KGgo")), "every picture is a PNG").toBe(true);
});

test("a refused PDF shows the server's words under the buttons and the button works again", async ({ page, network }, info) => {
  network.use(...routes());
  network.use(...pdfRoutes([], () => HttpResponse.json({ detail: "run 8 is still running: wait for it to finish or stop it" }, { status: 409 })));
  await page.goto("/#/benchmarks/8");
  const heading = page.getByRole("heading", { name: "Run #8" });
  await expect(heading).toBeVisible();
  const head = heading.locator("xpath=ancestor::section[1]");
  await head.getByRole("button", { name: "PDF" }).click();
  const message = head.getByText("run 8 is still running");
  await expect(message).toBeVisible();
  await expect(head.getByRole("button", { name: "PDF" })).toBeEnabled();
  const box = (await message.boundingBox())!;
  expect(box.x, "the message starts inside the window").toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, "the message ends inside the window").toBeLessThanOrEqual(page.viewportSize()!.width);
  await noSidewaysScroll(page);
  await shotOf(head, "run-saves-error", info.project.name);
});
