// The check pages with something open (the AI card, the chat it opens, a test result, a dialog), at every width in both colour
// schemes: the page keeps its width, nothing sticks out of the window, and what is shown stays inside the window.
import { expect, test } from "./fixtures";
import { STATES } from "./checks-support";

for (const { name, run } of STATES) {
  test.describe(name, () => {
    test("the page and what is open keep inside the window", async ({ page }) => {
      await run(page);
      const view = page.viewportSize()!;
      const wide = await page.evaluate(() => {
        const main = document.querySelector<HTMLElement>(".fd-main")!;
        return { root: document.documentElement.scrollWidth - window.innerWidth, main: main.scrollWidth - main.clientWidth };
      });
      expect(wide.root, "the page scrolls sideways").toBeLessThanOrEqual(0);
      expect(wide.main, "the main part scrolls sideways").toBeLessThanOrEqual(1);
      const dialog = page.getByRole("dialog");
      if (await dialog.isVisible()) {
        const box = (await dialog.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(view.width);
        expect(box.y + box.height).toBeLessThanOrEqual(view.height);
      }
      // a code editor or a diff never grows wider than its card
      const sticks = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".cm-editor, .cm-mergeView")].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).length,
      );
      expect(sticks, "editors wider than the window").toBe(0);
    });
  });
}

test.describe("summary", () => {
  test("where the run and the list of runs stand side by side, they end at one height", async ({ page }) => {
    await STATES.find((s) => s.name === "summary")!.run(page);
    const run = page.locator(".fd-panes > .fd-pane-bare");
    const runs = page.locator(".fd-panes > .fd-pane-side");
    await expect(runs).toBeVisible();
    const a = (await run.boundingBox())!;
    const b = (await runs.boundingBox())!;
    test.skip(Math.abs(a.y - b.y) > 1, "the panes stand under each other at this width");
    // the run's last panel reaches down to the end of its pane (when the run is longer than the window: at its end)
    await run.locator("> .fd-pane-scroll").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    const last = (await run.locator("> .fd-pane-scroll > .fd-panel").last().boundingBox())!;
    expect(Math.abs(last.y + last.height - (b.y + b.height)), "the bottoms of the run and of the runs").toBeLessThanOrEqual(1);
  });

  test("every run in the list has a bar of its duration, and the selected run's empty cells show on its row", async ({ page }) => {
    await STATES.find((s) => s.name === "summary")!.run(page);
    const rows = page.locator(".fd-pane-side .fd-item");
    await expect(rows.first()).toBeVisible();
    for (const row of await rows.all()) await expect(row.locator(".fd-cell[class*='fd-cell-']").first(), "a run without a filled cell").toBeVisible();
    // the older run, shorter than the longest: its bar has empty cells
    await rows.last().locator(".fd-item-main").click();
    await expect(rows.last()).toHaveClass(/fd-item-on/);
    const colours = await rows.last().evaluate((row) => {
      const empty = row.querySelector(".fd-cell:not([class*='fd-cell-'])");
      return { row: getComputedStyle(row).backgroundColor, empty: empty ? getComputedStyle(empty).backgroundColor : null };
    });
    expect(colours.empty, "the selected run has an empty cell").not.toBeNull();
    expect(colours.empty, "an empty cell in the selected row's own colour").not.toBe(colours.row);
  });
});
