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

/** The strips (6 px high, at the right end of the list, where no label stands; the test opens a page whose item is in none of them) at the top and at the foot of the list. */
async function edges(page: Page) {
  const box = (await page.locator("aside.fd-rail nav.fd-nav").boundingBox())!;
  const strip = (y: number) => page.screenshot({ clip: { x: box.x + box.width - 14, y, width: 10, height: 6 } }).then((b) => b.toString("base64"));
  return { top: await strip(box.y + 1), foot: await strip(box.y + box.height - 7) };
}

for (const [hash, name] of [["#/logs/llm", "logs"], ["#/settings", "settings"]] as const) {
  test(`at 1280x800 the active page (${name}) is in view inside the list, and the rail and the page stay where they are`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/${hash}`);
    await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const m = await page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>("aside.fd-rail nav.fd-nav")!;
      const cur = nav.querySelector("a[aria-current='page']")!.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      return { top: cur.top - n.top, bottom: n.bottom - cur.bottom, navScrolls: nav.scrollHeight - nav.clientHeight, rail: document.querySelector("aside.fd-rail")!.scrollTop, page: window.scrollY };
    });
    expect(m.navScrolls, "the whole list fits: nothing to test").toBeGreaterThan(0);
    expect(m.top, "the active page starts above the list").toBeGreaterThanOrEqual(-1);
    expect(m.bottom, "the active page ends below the list").toBeGreaterThanOrEqual(-1);
    expect(m.rail, "the rail moved").toBe(0);
    expect(m.page, "the page moved").toBe(0);
    await shot(page, `1280x800-${name}`, info.project.name);
  });
}

test("at 1280x800 a soft edge shows at the side of the list that has more, and not at its ends", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/chat");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  for (const which of ["::before", "::after"]) {
    const strip = await nav.evaluate((el, w) => { const c = getComputedStyle(el, w); return { image: c.backgroundImage, events: c.pointerEvents, z: c.zIndex }; }, which);
    expect(strip.image, `${which} paints the edge`).toContain("linear-gradient");
    expect(strip.events, `${which} lets clicks through`).toBe("none");
    expect(strip.z, `${which} stands above the items`).toBe("1");
  }
  const to = (y: number | "end" | "mid") => nav.evaluate((el, where) => { el.scrollTop = where === "end" ? el.scrollHeight : where === "mid" ? (el.scrollHeight - el.clientHeight) / 2 : where; }, y);
  await to(0);
  const start = await edges(page);
  await to("mid");
  const mid = await edges(page);
  await shot(page, "1280x800-nav-middle", info.project.name);
  await to("end");
  const end = await edges(page);
  expect(mid.top, "no edge at the top once the list is scrolled").not.toBe(start.top);
  expect(mid.foot, "the foot's edge goes at the end of the list").not.toBe(end.foot);
  expect(mid.foot, "an edge at the foot while there is more below").toBe(start.foot);
  expect(end.top, "an edge at the top while there is more above").toBe(mid.top);
});

for (const hover of [false, true]) {
  test(`at 1280x800 the foot's edge shows over the active page where it is the last row${hover ? ", also when it is hovered" : ""}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/#/logs/llm");
    const current = page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']");
    await expect(current).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const nav = page.locator("aside.fd-rail nav.fd-nav");
    if (hover) await current.hover();
    const opacity = (w: string) => nav.evaluate((el, x) => getComputedStyle(el, x).opacity, w);
    expect(await opacity("::after"), "the foot's edge is on: there is more below").toBe("1");
    const box = (await nav.boundingBox())!;
    const cur = (await current.boundingBox())!;
    expect(box.y + box.height - (cur.y + cur.height), "the active page is the last row, flush with the foot").toBeLessThan(2);
    // 10 px wide, at the right end where no label stands; the fill is flat above the foot, the edge makes the foot differ
    const strip = (y: number) => page.screenshot({ clip: { x: box.x + box.width - 14, y, width: 10, height: 3 } }).then((b) => b.toString("base64"));
    expect(await strip(box.y + box.height - 4), "the edge shows over the fill").not.toBe(await strip(box.y + box.height - 24));
    // a click on the item under the edge still reaches it
    await page.mouse.click(box.x + box.width - 10, box.y + box.height - 3);
    await expect(page).toHaveURL(/#\/logs/);
    await shot(page, `1280x800-logs-foot${hover ? "-hover" : ""}`, info.project.name);
  });
}

test("at 1280x800 on the first page the list starts at its top: no edge there, one at the foot", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  const opacity = (w: string) => nav.evaluate((el, x) => getComputedStyle(el, x).opacity, w);
  expect(await opacity("::before"), "no edge at the top").toBe("0");
  expect(await opacity("::after"), "an edge at the foot").toBe("1");
  await shot(page, "1280x800-dashboard", info.project.name);
});
