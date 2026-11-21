// Three kit details, in real Chromium at the width of each project: a Fold lines up with the content around it, the
// checkboxes of a Field group stand close, and the button in a run's head stays on the head line.
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const left = async (l: import("@playwright/test").Locator) => (await l.first().boundingBox())!.x;

test.describe("Kit alignment", () => {
  test("a Fold in a Pad has its head and body at the left edge of the Pad's content", async ({ page }) => {
    await page.goto("/#/benchmarks/new");
    const fold = page.locator(".fd-fold", { hasText: "How a model is rated" });
    await fold.scrollIntoViewIfNeeded();
    await fold.locator("summary").click();
    const pad = await left(page.locator(".fd-panel-pad > .fd-field, .fd-panel-pad > .fd-kv").first());
    // the marker of the summary is its first thing: it starts where the other content of the Pad starts
    const marker = await fold.locator("summary").evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft));
    expect(marker).toBeCloseTo(pad, 0);
    expect(await left(fold.locator(".fd-fold-body > *"))).toBeCloseTo(pad, 0);
    await expectNoSidewaysScroll(page);
  });

  test("a Fold in the run view has its body where the content above it starts, not further in", async ({ page }) => {
    await page.goto("/#/benchmarks/1/11");
    const above = await left(page.locator(".fd-kv").first());
    const fold = page.locator(".fd-fold").first();
    await fold.locator("summary").click();
    expect(await left(fold.locator(".fd-fold-body > *"))).toBeCloseTo(above, 0);
    expect(await fold.locator("summary").evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft))).toBeCloseTo(above, 0);
  });

  test("the checkboxes of a group stand closer than a form's fields do", async ({ page }) => {
    await page.goto("/#/benchmarks/new");
    const rows = page.locator(".fd-field[role=group] > .fd-check");
    await expect(rows.nth(1)).toBeVisible();
    const a = (await rows.nth(0).boundingBox())!;
    const b = (await rows.nth(1).boundingBox())!;
    expect(b.y - a.y, "pitch of two rows").toBeLessThanOrEqual(40);
    expect(a.height, "a row is still a target").toBeGreaterThanOrEqual(32);
  });

  for (const [hash, name] of [
    ["#/benchmarks/2", "stop run"],
    ["#/benchmarks/1", "delete run"],
  ] as const) {
    test(`the "${name}" button stays on the line of the run's title`, async ({ page }) => {
      await page.goto(`/${hash}`);
      const head = page.locator(".fd-panel-head", { has: page.getByRole("button", { name }) });
      const title = (await head.locator("h2").boundingBox())!;
      const button = (await head.getByRole("button", { name }).boundingBox())!;
      expect(button.y, "the button starts above the end of the title line").toBeLessThan(title.y + title.height);
      const box = (await head.boundingBox())!;
      expect(button.x + button.width).toBeLessThanOrEqual(box.x + box.width + 1);
      await expectNoSidewaysScroll(page);
    });
  }
});
