// Three kit details, in real Chromium at the width of each project: a Fold lines up with the content around it, the
// checkboxes of a Field group stand close, and the button in a run's head stays on the head line.
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const left = async (l: import("@playwright/test").Locator) => (await l.first().boundingBox())!.x;

test.describe("Kit alignment", () => {
  // A Fold inside a Pad: no page holds one since the help of a new run became the assist column; the kit's rule for it is
  // checked in tests/unit/kit/layout-system.test.tsx.

  test("a Fold in the run view has its body where the content above it starts, not further in", async ({ page }) => {
    await page.goto("/#/benchmarks/1/11");
    const above = await left(page.locator(".fd-kv").first());
    const fold = page.locator(".fd-fold").first();
    await fold.locator("summary").click();
    expect(await left(fold.locator(".fd-fold-body > *"))).toBeCloseTo(above, 0);
    expect(await fold.locator("summary").evaluate((el) => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft))).toBeCloseTo(above, 0);
  });

  test("the checks of a scenario: the words of every check start at one x, its ok or failed on their first line", async ({ page }) => {
    await page.goto("/#/benchmarks/1/11");
    await expect(page.locator("main .fd-testline-text").first()).toBeAttached();
    // every fold of the page open, nested ones too
    await page.evaluate(() => document.querySelectorAll("main details").forEach((d) => ((d as HTMLDetailsElement).open = true)));
    await page.evaluate(() => document.fonts.ready);
    const lines = await page.locator("main .fd-testline-text").evaluateAll((texts) => {
      const groups = new Map<Element, number>();
      return texts
        .filter((t) => t.getBoundingClientRect().width > 0)
        .map((t) => {
          const row = t.closest(".fd-row")!;
          if (!groups.has(row.parentElement!)) groups.set(row.parentElement!, groups.size);
          const range = document.createRange();
          range.selectNodeContents(t);
          const first = range.getClientRects()[0];
          const mark = row.querySelector(".fd-testline-mark > .fd-status")!;
          const m = mark.getBoundingClientRect();
          return {
            group: groups.get(row.parentElement!)!,
            word: mark.textContent,
            x: t.getBoundingClientRect().left,
            first: (first.top + first.bottom) / 2,
            mark: (m.top + m.bottom) / 2,
          };
        });
    });
    const byGroup = new Map<number, typeof lines>();
    for (const l of lines) byGroup.set(l.group, [...(byGroup.get(l.group) ?? []), l]);
    expect([...byGroup.values()].some((g) => new Set(g.map((l) => l.word)).size === 2), "a list of checks with ok and failed ones").toBe(true);
    for (const group of byGroup.values()) {
      for (const l of group) {
        expect(Math.abs(l.x - group[0].x), "the words of every check start at one x, after ok or failed alike").toBeLessThanOrEqual(1);
        expect(Math.abs(l.mark - l.first), "the ok or failed stands on the first line of the words").toBeLessThan(4);
      }
    }
    await expectNoSidewaysScroll(page);
  });

  test("the checkboxes of a group stand closer than a form's fields do", async ({ page }) => {
    // the area boxes of a note's form: a group of boxes under each other (the setup's level boxes stand in a row)
    await page.goto("/#/memory/1/edit");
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
