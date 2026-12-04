// The tiles of the dashboard (a check's last status with its numbers): they fill their row without overflow, with a tile's link and its numbers inside the card.
// With SHOT_DIR set a shot of the dashboard is kept.
import { expect, test } from "./fixtures";

test("the tiles keep inside the window and each one links to its check", async ({ page }, info) => {
  await page.goto("/#/dashboard");
  const tile = page.getByRole("link", { name: /Disk usage/ }).first();
  await expect(tile).toBeVisible();
  await page.waitForLoadState("networkidle");
  const view = page.viewportSize()!;
  const box = (await tile.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide, "the page scrolls sideways").toBeLessThanOrEqual(0);
  await expect(tile).toHaveAttribute("href", /#\/jobs\/test%3Adisk/);
  // the tiles stand inside the panel's padding, not against its borders
  const inset = await page.locator(".fd-tiles").evaluate((grid) => {
    const panel = grid.closest(".fd-panel")!.getBoundingClientRect();
    const own = grid.getBoundingClientRect();
    return { left: own.left - panel.left, right: panel.right - own.right };
  });
  expect(inset.left).toBeGreaterThanOrEqual(8);
  expect(inset.right).toBeGreaterThanOrEqual(8);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dashboard-tiles-${info.project.name}.png`, animations: "disabled" });
});
