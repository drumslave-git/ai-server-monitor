// The sidebar (the rail) at a tall and at shorter desktop windows. At 1400x900 every page of the list, the gauges and the
// automation controls stand in the window with no scrolling. In a window too short for that the list of pages scrolls inside the
// rail while the gauges and the automation controls stay in view; in one too short even for those the rail itself scrolls.
// A fixed-size spec: it sets its own window, so it runs in the two fixed-width projects (dark and light) only. With SHOT_DIR set
// a shot of each state is kept.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/sidebar-${name}-${project}.png` });
};

async function open(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await page.goto("/");
  await expect(page.locator("aside.fd-rail").getByRole("button", { name: /pause automation/i })).toBeVisible();
  await expect(page.locator(".fd-gauge").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** The part of the rail that scrolls and the box of every part of it that must be seen, in window coordinates. */
const measure = (page: Page) =>
  page.evaluate(() => {
    const rail = document.querySelector<HTMLElement>("aside.fd-rail")!;
    const nav = rail.querySelector<HTMLElement>("nav.fd-nav")!;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    };
    const rr = rail.getBoundingClientRect();
    return {
      navTop: nav.getBoundingClientRect().top,
      navBottom: nav.getBoundingClientRect().bottom,
      railTop: rr.top,
      railBottom: rr.bottom,
      railScrolls: rail.scrollHeight - rail.clientHeight,
      navScrolls: nav.scrollHeight - nav.clientHeight,
      items: [...nav.querySelectorAll("a")].map((a) => ({ name: a.textContent!, ...box(a) })),
      gauges: [...rail.querySelectorAll(".fd-gauge")].map(box),
      buttons: [...rail.querySelectorAll(".fd-auto button")].map((b) => ({ name: b.textContent!, ...box(b) })),
      auto: box(rail.querySelector(".fd-auto")!),
      window: window.innerHeight,
    };
  });

test("at 1400x900 every page, the gauges and the automation controls are in view without scrolling", async ({ page }, info) => {
  await open(page, 1400, 900);
  const m = await measure(page);
  expect(m.items).toHaveLength(9);
  expect(m.gauges.length).toBeGreaterThanOrEqual(4);
  expect(m.buttons.length).toBeGreaterThanOrEqual(2);
  for (const part of [...m.items, ...m.gauges, ...m.buttons, m.auto]) {
    expect(part.top, "a part of the sidebar starts above the window").toBeGreaterThanOrEqual(0);
    expect(part.bottom, "a part of the sidebar ends below the window").toBeLessThanOrEqual(m.window);
  }
  expect(m.railScrolls, "the sidebar needs scrolling").toBeLessThanOrEqual(1);
  expect(m.navScrolls, "the list of pages scrolls inside itself").toBeLessThanOrEqual(1);
  await shot(page, "1400x900", info.project.name);
});

test("at 1280x700 the gauges and the automation controls stay in view and the list of pages scrolls inside, to its last page", async ({ page }, info) => {
  await open(page, 1280, 700);
  const before = await measure(page);
  expect(before.railScrolls, "the rail scrolls as a whole in a window that still holds the foot").toBeLessThanOrEqual(1);
  expect(before.navScrolls, "the whole list fits a window too short for it").toBeGreaterThan(0);
  for (const part of [...before.gauges, ...before.buttons, before.auto]) expect(part.bottom).toBeLessThanOrEqual(before.window);
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  await nav.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  const end = await measure(page);
  const last = end.items[end.items.length - 1];
  expect(last.bottom, "the last page is not reached").toBeLessThanOrEqual(end.navBottom + 1);
  expect(last.top).toBeGreaterThanOrEqual(end.navTop - 1);
  await shot(page, "1280x700-end", info.project.name);
});

test("at 1280x440 the rail itself scrolls, to the automation controls at its foot", async ({ page }, info) => {
  await open(page, 1280, 440);
  const before = await measure(page);
  expect(before.railScrolls, "the rail does not scroll in a window too short for its foot").toBeGreaterThan(0);
  await page.locator("aside.fd-rail").evaluate((rail) => rail.scrollTo(0, rail.scrollHeight));
  const end = await measure(page);
  for (const part of [...end.gauges, ...end.buttons, end.auto]) {
    expect(part.top).toBeGreaterThanOrEqual(end.railTop - 1);
    expect(part.bottom).toBeLessThanOrEqual(end.railBottom + 1);
  }
  await shot(page, "1280x440-end", info.project.name);
});
