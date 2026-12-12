// The "pause LLM" switch in real Chromium at 1400 and 390 px, dark and light (the two projects of a fixed spec): the
// button stays inside the rail (on a phone the top bar), the notices fit the window, nothing scrolls sideways, and the
// jobs list says "paused" for a summary only. With SHOT_DIR set, a picture of each state is saved.
import type { Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { automationRunning } from "../mocks/fixtures/shell";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const WIDTHS = [
  { width: 1400, height: 900 },
  { width: 390, height: 844 },
];
const now = () => Math.floor(Date.now() / 1000);
const answers = (state: object) => http.get("/api/automation", () => HttpResponse.json(state));
const rail = (page: Page) => page.locator("aside.fd-rail");
/** The picture is taken once the page under the notice has its data (not while it says "Loading…"). */
const shot = async (page: Page, name: string, width: number, info: { project: { name: string } }) => {
  if (!process.env.SHOT_DIR) return;
  await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}-${width}-${info.project.name}.png` });
};

async function expectInside(page: Page, box: { x: number; y: number; width: number; height: number }, outer: { x: number; width: number }) {
  expect(box.x).toBeGreaterThanOrEqual(outer.x - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 1);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const { width, height } of WIDTHS) {
  test.describe(`at ${width} px`, () => {
    test.beforeEach(async ({ page }) => page.setViewportSize({ width, height }));

    test("the rail shows LLM automatic and a pause LLM button inside the rail, and no notice", async ({ page }, info) => {
      await page.goto("/#/");
      const button = rail(page).getByRole("button", { name: "pause LLM" });
      await expect(button).toBeVisible();
      await expect(page.getByRole("status")).toHaveCount(0);
      await expectInside(page, (await button.boundingBox())!, (await rail(page).boundingBox())!);
      // the state stands with its button at every width, on a phone beside it in the top bar
      const state = rail(page).getByText("LLM automatic");
      await expect(state).toBeVisible();
      const stateBox = (await state.boundingBox())!;
      await expectInside(page, stateBox, (await rail(page).boundingBox())!);
      const buttonBox = (await button.boundingBox())!;
      if (width < 760) expect(Math.abs(stateBox.y + stateBox.height / 2 - (buttonBox.y + buttonBox.height / 2))).toBeLessThan(4);
      await expect(rail(page).getByRole("button", { name: /emergency/i })).toHaveCount(0);
      await expectNoSidewaysScroll(page);
      await shot(page, "rail-automatic", width, info);
    });

    test("paused: the notice fits the window with its resume button, the rail offers resume LLM", async ({ page, network }, info) => {
      network.use(answers({ ...automationRunning, paused: true, since: now() - 900, by: "ui" }));
      await page.goto("/#/");
      const notice = page.getByRole("status").filter({ hasText: "LLM paused since" });
      await expect(notice).toBeVisible();
      await expect(page.getByRole("status")).toHaveCount(1);
      const box = (await notice.boundingBox())!;
      await expectInside(page, box, { x: 0, width: width });
      await expectInside(page, (await notice.getByRole("button", { name: "resume" }).boundingBox())!, box);
      const resume = rail(page).getByRole("button", { name: "resume LLM" });
      await expect(resume).toBeVisible();
      await expectInside(page, (await resume.boundingBox())!, (await rail(page).boundingBox())!);
      await expect(rail(page).getByText("LLM paused")).toBeVisible();
      await expectNoSidewaysScroll(page);
      await shot(page, "paused-notice", width, info);
    });

    test("benchmark: one notice with the link to the run, resume LLM is off with its reason", async ({ page, network }, info) => {
      const since = now() - 120;
      network.use(answers({ paused: true, since, by: "benchmark", benchmark: { active: true, run_id: 7, since, pauses: true } }));
      await page.goto("/#/");
      const notice = page.getByRole("status").filter({ hasText: "A benchmark is running" });
      await expect(notice).toBeVisible();
      await expect(page.getByRole("status")).toHaveCount(1);
      await expect(notice.getByRole("link", { name: "open the run" })).toBeVisible();
      await expect(notice).not.toContainText(/emergency/i);
      await expectInside(page, (await notice.boundingBox())!, { x: 0, width });
      const resume = rail(page).getByRole("button", { name: "resume LLM" });
      await expect(resume).toBeDisabled();
      await expect(resume).toHaveAttribute("title", /benchmark is running/);
      await expectNoSidewaysScroll(page);
      await shot(page, "benchmark-notice", width, info);
    });

    test("the jobs list while paused: a summary says paused, a check keeps its next run", async ({ page, network }, info) => {
      network.use(answers({ ...automationRunning, paused: true, since: now() - 900, by: "ui" }));
      await page.goto("/#/jobs");
      await expect(page.getByRole("status").filter({ hasText: "LLM paused since" })).toBeVisible();
      // the summary's next run says "paused"; the checks keep theirs (the one summary of the list is the only "paused")
      const summary = page.getByRole("row").filter({ has: page.getByLabel("Example daily enabled", { exact: true }) });
      await expect(summary.getByText("paused", { exact: true })).toBeVisible();
      await expect(page.getByText("paused", { exact: true })).toHaveCount(1);
      await expectNoSidewaysScroll(page);
      // the picture shows the summary's row (it is below the fold at both widths)
      await summary.evaluate((row) => row.scrollIntoView({ block: "center", behavior: "instant" }));
      await shot(page, "jobs-paused", width, info);
    });
  });
}
