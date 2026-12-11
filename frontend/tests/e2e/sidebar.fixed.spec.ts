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

/** The page at `hash`, once the rail is whole: the gauges and the automation box come with the first answers of the API and
 *  shorten the list of pages, which then puts the current page back in view (Rail) and undoes a scroll made before. */
async function open(page: Page, width: number, height: number, hash = "") {
  await page.setViewportSize({ width, height });
  await page.goto(`/${hash}`);
  await expect(page.locator("aside.fd-rail").getByRole("button", { name: /pause LLM/i })).toBeVisible();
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
  expect(m.items).toHaveLength(11);
  expect(m.gauges.length).toBeGreaterThanOrEqual(4);
  expect(m.buttons.length).toBeGreaterThanOrEqual(1);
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
  test(`at 1280x700 the active page (${name}) is in view inside the list, and the rail and the page stay where they are`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 700 });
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
    await shot(page, `1280x700-${name}`, info.project.name);
  });
}

test("at 1280x700 a soft edge shows at the side of the list that has more, and not at its ends", async ({ page }, info) => {
  await open(page, 1280, 700, "#/chat");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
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
  await shot(page, "1280x700-nav-middle", info.project.name);
  await to("end");
  const end = await edges(page);
  expect(mid.top, "no edge at the top once the list is scrolled").not.toBe(start.top);
  expect(mid.foot, "the foot's edge goes at the end of the list").not.toBe(end.foot);
  expect(mid.foot, "an edge at the foot while there is more below").toBe(start.foot);
  expect(end.top, "an edge at the top while there is more above").toBe(mid.top);
});

/** Where the strips lie: the nav, the active page, the scroll position and the foot's strip. */
const foot = (page: Page) => page.evaluate(() => {
  const nav = document.querySelector<HTMLElement>("aside.fd-rail nav.fd-nav")!;
  const n = nav.getBoundingClientRect();
  const c = nav.querySelector("a[aria-current='page']")!.getBoundingClientRect();
  return { top: c.top - n.top, bottom: n.bottom - c.bottom, scrollTop: nav.scrollTop, max: nav.scrollHeight - nav.clientHeight, strip: parseFloat(getComputedStyle(nav, "::after").height), after: getComputedStyle(nav, "::after").opacity, before: getComputedStyle(nav, "::before").opacity };
});

for (const hover of [false, true]) {
  test(`at 1280x700 the foot's edge lies on the next page, not on the active one (logs)${hover ? ", with the mouse over that page's peek" : ""}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.goto("/#/logs/llm");
    await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const nav = page.locator("aside.fd-rail nav.fd-nav");
    const box = (await nav.boundingBox())!;
    // 6 px above the foot: inside the strip, on the start of the page that follows the active one
    const at = { x: box.x + box.width - 10, y: box.y + box.height - 6 };
    if (hover) await page.mouse.move(at.x, at.y);
    const m = await foot(page);
    expect(m.strip, "the strip is 14 px high").toBe(14);
    expect(m.scrollTop, "the list is not at its end: more below").toBeLessThan(m.max);
    expect(parseFloat(m.after), "the foot's edge is on (it fades out over the last 24 px of scrolling)").toBeGreaterThan(0.5);
    expect(m.bottom, "the active page ends at least the strip's height above the foot").toBeGreaterThanOrEqual(m.strip);
    const under = await page.evaluate((p) => document.elementFromPoint(p.x, p.y)?.closest("a")?.getAttribute("href"), at);
    expect(under, "the point in the strip belongs to the next page: clicks pass through").toBe("#/settings");
    const rail = page.locator("aside.fd-rail");
    if (process.env.SHOT_DIR) await rail.screenshot({ path: `${process.env.SHOT_DIR}/sidebar-1280x700-logs-foot${hover ? "-hover" : ""}-${info.project.name}.png` });
    if (!hover) {
      await page.mouse.click(at.x, at.y);
      await expect(page).toHaveURL(/#\/settings/);
    }
  });
}

test("at 1280x700 moving to a page above the fold leaves room over it, so the top's edge lies on the page before it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/#/logs/llm");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => { location.hash = "#/approvals"; });
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toHaveText(/approvals/);
  await expect.poll(async () => (await foot(page)).top).toBeGreaterThanOrEqual(14);
  const m = await foot(page);
  expect(m.scrollTop, "the list is scrolled").toBeGreaterThan(0);
  expect(m.before, "the top's edge is on").toBe("1");
});

test("at 1280x700 on the first page the list starts at its top: no edge there, one at the foot", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto("/#/");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  const opacity = (w: string) => nav.evaluate((el, x) => getComputedStyle(el, x).opacity, w);
  expect(await opacity("::before"), "no edge at the top").toBe("0");
  expect(await opacity("::after"), "an edge at the foot").toBe("1");
  await shot(page, "1280x700-dashboard", info.project.name);
});
