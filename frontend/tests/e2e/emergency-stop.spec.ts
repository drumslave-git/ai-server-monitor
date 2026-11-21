// The emergency stop in real Chromium at each project's width: the two controls at the foot of the rail (on a phone in
// the top bar) fit in the window, the confirmation opens inside it, and the notice on top of the page fits with its
// release button in reach. The notice beats the pause notice, so one notice is on screen.
import { http, HttpResponse } from "msw";
import { automationRunning } from "../mocks/fixtures/shell";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const stopped = { ...automationRunning, emergency: { active: true, since: Math.floor(Date.now() / 1000) - 300, by: "ui" } };
const answers = (state: object) => http.get("/api/automation", () => HttpResponse.json(state));

const rail = (page: import("@playwright/test").Page) => page.locator("aside.fd-rail");

test.describe("while nothing is stopped", () => {
  test.beforeEach(({ network }) => network.use(answers(automationRunning)));

  test("the pause and the emergency buttons are both in the window, the second one below the first beside the rail", async ({ page }) => {
    await page.goto("/#/");
    const pause = rail(page).getByRole("button", { name: "pause automation" });
    const stop = rail(page).getByRole("button", { name: "emergency stop" });
    await expect(stop).toBeVisible();
    const width = page.viewportSize()!.width;
    const a = (await pause.boundingBox())!;
    const b = (await stop.boundingBox())!;
    for (const box of [a, b]) {
      expect(box.x, "starts inside the window").toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, "ends inside the window").toBeLessThanOrEqual(width);
    }
    if (width > 760) {
      expect(b.y, "below the pause button").toBeGreaterThan(a.y + a.height - 1);
      expect(b.width, "as wide as the pause button").toBeCloseTo(a.width, 0);
    }
    await expectNoSidewaysScroll(page);
  });

  test("the confirmation opens inside the window and Esc closes it without stopping", async ({ page }) => {
    let posted = false;
    await page.route("**/api/emergency/stop", (route) => {
      posted = true;
      return route.abort();
    });
    await page.goto("/#/");
    await rail(page).getByRole("button", { name: "emergency stop" }).click();
    const dialog = page.getByRole("dialog", { name: "Stop everything?" });
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    const size = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(posted).toBe(false);
  });
});

test.describe("while the emergency stop is on", () => {
  test.beforeEach(({ network }) => network.use(answers({ ...stopped, paused: true, since: Math.floor(Date.now() / 1000) - 900, by: "ui" })));

  test("one notice with its release button fits the window, over the pause notice, and the rail offers the release", async ({ page }) => {
    await page.goto("/#/");
    const notice = page.getByRole("status").filter({ hasText: "Emergency stop on" });
    await expect(notice).toBeVisible();
    await expect(page.getByRole("status")).toHaveCount(1);
    const size = page.viewportSize()!;
    const box = (await notice.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    const release = notice.getByRole("button", { name: "release" });
    const r = (await release.boundingBox())!;
    expect(r.x + r.width, "the release button ends inside the notice").toBeLessThanOrEqual(box.x + box.width + 1);
    expect(r.x).toBeGreaterThanOrEqual(box.x - 1);
    await expect(rail(page).getByRole("button", { name: "release stop" })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  test("the notice is on the other pages too, and the composer says why it is off", async ({ page }) => {
    await page.goto("/#/chat/new");
    await expect(page.getByRole("status").filter({ hasText: "Emergency stop on" })).toBeVisible();
    const box = page.getByRole("textbox", { name: "Message" });
    await expect(box).toBeDisabled();
    await expect(box).toHaveAttribute("placeholder", /Emergency stop is on/);
    await expectNoSidewaysScroll(page);
  });
});
