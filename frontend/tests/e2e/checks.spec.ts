// The check pages with something open (the AI card with its answer, a test result, a dialog), at every width in both colour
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
