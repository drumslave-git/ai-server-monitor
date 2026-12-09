// Dashboard: a summary that ran says what it said, never "has not run yet" beside "ran 5m ago". (The status fixture of
// the shell has no summaries' state, so a layout check of the cards asks for `dashboardStatus()`.)
import { http, HttpResponse } from "msw";
import { dashboardStatus } from "../mocks/fixtures/dashboard";
import { expect, test } from "./fixtures";

for (const width of [1280, 3440]) {
  test(`Dashboard at ${width}: the summary card has its headline and its run time together`, async ({ page, network }) => {
    network.use(http.get("/api/status", () => HttpResponse.json(dashboardStatus())));
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/#/");
    await expect(page.getByText("Disk is filling up on host-a").first()).toBeVisible();
    await expect(page.getByText(/has not run yet/)).toHaveCount(0);
    await expect(page.getByText(/ran 5m ago/).first()).toBeVisible();
  });
}
