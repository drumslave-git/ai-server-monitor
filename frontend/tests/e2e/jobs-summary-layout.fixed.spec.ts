// A summary's form (src/kit/README.md, "Layout system"), laid out as a check's page: the prompt being written takes the
// height its column leaves beside the assist column (Textarea fill), and the assist column holds the jobs it sums up with
// its settings right under them, their groups under each other; where the columns stack the prompt is as tall as its text,
// then come the jobs, then the settings. (At 3440x1440 the three groups of one form flowed in columns of uneven heights:
// holes beside the short groups, and some 58% of the frame empty under them.)
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { box, load, noSideScroll, onePageTimeline, panel } from "./layout-support";

const jobsPane = (page: Page) => page.locator(".fd-pane").filter({ has: page.getByRole("heading", { name: "Jobs in this summary" }) });

/** The prompt's height and the height of its text alone (the box as tall as its content, not grown). */
const heights = (area: Locator) =>
  area.evaluate((el) => {
    const now = el.getBoundingClientRect().height;
    (el as HTMLElement).style.flex = "none";
    const own = el.getBoundingClientRect().height;
    (el as HTMLElement).style.flex = "";
    return { now, own };
  });

for (const [width, height] of [
  [3440, 1440],
  [2560, 1440],
  [1920, 1080],
  [1280, 800],
] as const) {
  test.describe(`Summary form at ${width}`, () => {
    test.use({ viewport: { width, height } });

    test("the prompt takes the height of its column, the jobs and the settings beside it", async ({ page }) => {
      await load(page, "#/jobs/daily/edit");
      // the prompt's panel runs down to the foot of its column, the prompt grown in it: no short form over bare ground
      const column = await box(page.locator(".fd-cols > .fd-col").first());
      const prompt = await box(panel(page, "Prompt"));
      expect(column.y + column.height - (prompt.y + prompt.height), "the prompt's panel down to the column's foot").toBeLessThanOrEqual(2);
      const area = page.locator("#job-prompt");
      const size = await heights(area);
      // (at 1280x800 the column leaves it some 250px under its text, at 3440x1440 some 900)
      expect(size.now, `taller than its text of ${Math.round(size.own)}px`).toBeGreaterThan(size.own + 150);
      const text = await box(area);
      // under it only its help line and when it was made and changed
      expect(prompt.y + prompt.height - (text.y + text.height), "the prompt down to the panel's foot").toBeLessThanOrEqual(140);

      // the jobs and the settings stand in the assist column beside the prompt, the settings right under the jobs and as
      // wide, their top in view when the page opens
      const jobs = await box(jobsPane(page));
      const settings = panel(page, "Settings");
      const set = await box(settings);
      expect(jobs.x, "the jobs beside the prompt").toBeGreaterThanOrEqual(prompt.x + prompt.width);
      expect(Math.abs(set.x - jobs.x) + Math.abs(set.width - jobs.width), "the settings as wide as the jobs").toBeLessThanOrEqual(2);
      expect(set.y - (jobs.y + jobs.height), "right under the jobs").toBeGreaterThanOrEqual(0);
      expect(set.y - (jobs.y + jobs.height), "right under the jobs").toBeLessThanOrEqual(24);
      expect(set.y, "in view when the page opens").toBeLessThan(height - 100);
      // its groups under each other, as a check's settings (Schedule over Result)
      const xs = await settings.locator(".fd-form-group-title").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().x)));
      expect(xs.length, "Schedule and Result").toBe(2);
      expect(new Set(xs).size, "the groups under each other").toBe(1);
      await noSideScroll(page);
      // the page head follows the prompt's column, not the jobs' pane in the assist column
      await onePageTimeline(page);

      // a long prompt is all in sight: no cap of lines, nothing scrolls inside the box, its column scrolls
      await area.fill(Array.from({ length: 80 }, (_, i) => `Line ${i} of a long prompt.`).join("\n"));
      const inner = await area.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(inner.scroll - inner.client, "the prompt does not scroll inside its box").toBeLessThanOrEqual(1);
      const col = await page.locator(".fd-cols > .fd-col").first().evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
      expect(col.scroll, "the column scrolls").toBeGreaterThan(col.client);
    });
  });
}

for (const [width, height] of [
  [768, 1024],
  [390, 844],
] as const) {
  test(`Summary form at ${width}: the prompt as tall as its text, then the jobs, then the settings`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await load(page, "#/jobs/daily/edit");
    const prompt = await box(panel(page, "Prompt"));
    const jobs = await box(jobsPane(page));
    const set = await box(panel(page, "Settings"));
    expect(jobs.y, "the jobs after the prompt").toBeGreaterThanOrEqual(prompt.y + prompt.height - 1);
    expect(set.y, "the settings after the jobs").toBeGreaterThanOrEqual(jobs.y + jobs.height - 1);
    for (const part of [prompt, jobs, set]) expect(Math.abs(part.x - prompt.x) + Math.abs(part.width - prompt.width), "one column").toBeLessThanOrEqual(2);
    // stacked, a column is as tall as its content: the prompt is as tall as its text, no box of empty lines
    const size = await heights(page.locator("#job-prompt"));
    expect(size.now, `a prompt of ${Math.round(size.own)}px of text`).toBeLessThanOrEqual(size.own + 1);
    await noSideScroll(page);
    if (width > 760) await onePageTimeline(page);
  });
}

test("Enter in the cron expression saves the summary, though the settings stand outside its form", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await load(page, "#/jobs/daily/edit");
  let sent: Record<string, unknown> | null = null;
  // the save is answered here, so the summary of the other tests stays as it is
  await page.route("**/api/jobs/daily", async (route) => {
    if (route.request().method() !== "PATCH") return route.fallback();
    sent = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: "kept as it is" }) });
  });
  const settings = panel(page, "Settings");
  await settings.getByRole("radio", { name: "cron" }).click();
  const cron = settings.getByRole("textbox", { name: "Cron expression" });
  await cron.fill("");
  await cron.press("Enter");
  // an empty expression is required: nothing is sent
  expect(await cron.evaluate((el: HTMLInputElement) => el.validity.valueMissing), "the empty expression is missing").toBe(true);
  expect(sent, "nothing sent").toBeNull();
  await cron.fill("0 7 * * *");
  await cron.press("Enter");
  await expect.poll(() => sent, "the save sent on Enter").toMatchObject({ cron: "0 7 * * *" });
});
