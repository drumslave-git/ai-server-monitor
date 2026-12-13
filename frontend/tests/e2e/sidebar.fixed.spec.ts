// The sidebar (the rail) at a tall and at shorter desktop windows. At 1400x900 and 1280x800 every page of the list, the gauges and the
// automation controls stand in the window with no scrolling. In a window too short for that the list of pages scrolls inside the
// rail while the gauges and the automation controls stay in view; in one shorter than 600 px the list, the gauges and the
// automation controls scroll together in the rail, under the brand that stays whole at its top.
// A fixed-size spec: it sets its own window, so it runs in the two fixed-width projects (dark and light) only. With SHOT_DIR set
// a shot of each state is kept, with the live updates connected: the rail's lamp on and "live" under the version.
import type { Page } from "@playwright/test";
import { expect, liveStream, test } from "./fixtures";

test.beforeEach(({ page }) => liveStream(page));

const shot = async (page: Page, name: string, project: string) => {
  if (!process.env.SHOT_DIR) return;
  // the page itself is loaded too (its code comes on its own, "Loading…" stands in the meantime)
  await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
  // the shot shows the rail of a server that is up: the lamp on (its word stands under the version where the window is tall enough)
  await expect(page.locator('aside.fd-rail [title="Live updates on"]')).toHaveCount(1);
  await page.screenshot({ path: `${process.env.SHOT_DIR}/sidebar-${name}-${project}.png` });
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
      mark: box(rail.querySelector(".fd-brand-mark")!),
      brandFoot: rail.querySelector(".fd-brand")!.getBoundingClientRect().bottom,
      railScroll: rail.scrollTop,
      window: window.innerHeight,
    };
  });

test("at 1400x900 every page, the gauges and the automation controls are in view without scrolling", async ({ page }, info) => {
  await open(page, 1400, 900);
  const m = await measure(page);
  expect(m.items).toHaveLength(12);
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

test("at 1280x800 (a laptop) every page, the gauges and the automation controls are in view without scrolling, the brand's lines under the mark gone", async ({ page }, info) => {
  await open(page, 1280, 800);
  const m = await measure(page);
  expect(m.items).toHaveLength(12);
  for (const part of [...m.items, ...m.gauges, ...m.buttons, m.auto]) {
    expect(part.top, "a part of the sidebar starts above the window").toBeGreaterThanOrEqual(0);
    expect(part.bottom, "a part of the sidebar ends below the window").toBeLessThanOrEqual(m.window);
  }
  for (const item of m.items) expect(item.bottom, `${item.name} is cut at the list's foot`).toBeLessThanOrEqual(m.navBottom + 1);
  expect(m.railScrolls, "the sidebar needs scrolling").toBeLessThanOrEqual(1);
  expect(m.navScrolls, "the list of pages scrolls inside itself").toBeLessThanOrEqual(1);
  await expect(page.locator("aside.fd-rail .fd-brand .fd-meta").first()).toBeHidden();
  await shot(page, "1280x800", info.project.name);
});

test("at 1400x900 the brand keeps its name and version under the mark", async ({ page }) => {
  await open(page, 1400, 900);
  await expect(page.locator("aside.fd-rail .fd-brand .fd-meta").first()).toBeVisible();
  await expect(page.locator("aside.fd-rail .fd-brand .fd-meta").last(), "the live updates connected").toContainText("live");
  await expect(page.locator("aside.fd-rail .fd-brand .fd-meta").last()).not.toContainText("reconnecting");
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

test("at 1280x440 the list, the gauges and the automation controls scroll together in the rail, under the brand that stays whole", async ({ page }, info) => {
  await open(page, 1280, 440);
  const before = await measure(page);
  expect(before.railScrolls, "the rail does not scroll in a window too short for its foot").toBeGreaterThan(0);
  expect(before.navScrolls, "the list scrolls on its own, in a few pages' height").toBeLessThanOrEqual(1);
  expect(before.mark.top, "the mark is cut at the top").toBeGreaterThanOrEqual(before.railTop - 0.5);
  const inView = before.items.filter((i) => i.top >= before.brandFoot - 1 && i.bottom <= before.window);
  expect(inView.length, "the list has the rail's height: ten pages under the brand").toBeGreaterThanOrEqual(10);
  await shot(page, "1280x440-rail-top", info.project.name);
  await page.locator("aside.fd-rail").evaluate((rail) => rail.scrollTo(0, rail.scrollHeight));
  await expect.poll(async () => (await measure(page)).railScroll).toBeGreaterThan(0);
  const end = await measure(page);
  expect(end.mark.top, "the mark is cut at the top once the rail is scrolled").toBeGreaterThanOrEqual(end.railTop - 0.5);
  expect(end.mark.bottom).toBeLessThanOrEqual(end.brandFoot);
  for (const part of [...end.gauges, ...end.buttons, end.auto]) {
    expect(part.top, "a part of the foot lies under the brand").toBeGreaterThanOrEqual(end.brandFoot - 1);
    expect(part.bottom).toBeLessThanOrEqual(end.railBottom + 1);
  }
  await shot(page, "1280x440-rail-foot", info.project.name);
});

for (const [hash, name] of [["#/logs/llm", "logs"], ["#/settings", "settings"]] as const) {
  test(`at 1280x700 the active page (${name}) is in view inside the list, and the rail and the page stay where they are`, async ({ page }, info) => {
    await open(page, 1280, 700, hash);
    await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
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

test("at 1280x440 the current page at the end of the list (settings) is in view under the brand, and the page stays where it is", async ({ page }, info) => {
  await open(page, 1280, 440, "#/settings");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await expect.poll(async () => (await measure(page)).railScroll).toBeGreaterThan(0);
  const m = await measure(page);
  const current = m.items.find((i) => i.name.startsWith("settings"))!;
  expect(current.top, "the current page is under the brand").toBeGreaterThanOrEqual(m.brandFoot - 1);
  expect(current.bottom, "the current page ends below the window").toBeLessThanOrEqual(m.window);
  expect(await page.evaluate(() => window.scrollY), "the page moved").toBe(0);
  await shot(page, "1280x440-settings", info.project.name);
});

test("at 1280x700 the list fades into the rail at the side that has more, and not at its ends", async ({ page }, info) => {
  await open(page, 1280, 700, "#/chat");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  const bg = await page.locator("aside.fd-rail").evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const which of ["::before", "::after"]) {
    const fade = await nav.evaluate((el, w) => { const c = getComputedStyle(el, w); return { image: c.backgroundImage, events: c.pointerEvents, z: c.zIndex, height: c.height }; }, which);
    // the list goes into the rail's own background (no band of a grey of its own)
    expect(fade.image, `${which} fades from the rail's background`).toContain(`${bg}, rgba(0, 0, 0, 0))`);
    expect(fade.height, `${which} is a 24 px fade`).toBe("24px");
    expect(fade.events, `${which} lets clicks through`).toBe("none");
    expect(fade.z, `${which} stands above the items`).toBe("1");
  }
  const to = (y: number | "end" | "mid") => nav.evaluate((el, where) => { el.scrollTop = where === "end" ? el.scrollHeight : where === "mid" ? (el.scrollHeight - el.clientHeight) / 2 : where; }, y);
  const opacity = (w: string) => nav.evaluate((el, x) => getComputedStyle(el, x).opacity, w);
  await to(0);
  await expect.poll(() => opacity("::before"), "no fade at the top of the list").toBe("0");
  await expect.poll(() => opacity("::after"), "a fade at the foot while there is more below").toBe("1");
  await to("mid");
  await expect.poll(() => opacity("::before"), "a fade at the top while there is more above").toBe("1");
  await expect.poll(() => opacity("::after"), "a fade at the foot while there is more below").toBe("1");
  await shot(page, "1280x700-nav-middle", info.project.name);
  await to("end");
  await expect.poll(() => opacity("::before"), "a fade at the top while there is more above").toBe("1");
  await expect.poll(() => opacity("::after"), "no fade at the end of the list").toBe("0");
});

test("at 1280x700 the mouse over a page that is not the current one (approvals) fills it", async ({ page }, info) => {
  await open(page, 1280, 700, "#/");
  const item = page.locator("aside.fd-rail nav.fd-nav a[href='#/approvals']");
  await item.scrollIntoViewIfNeeded();
  await item.hover();
  const fill = await item.evaluate((el) => getComputedStyle(el).backgroundColor);
  const rail = await page.locator("aside.fd-rail").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(fill, "the hovered page has no fill").not.toBe("rgba(0, 0, 0, 0)");
  expect(fill, "the hovered page's fill is the rail's").not.toBe(rail);
  await expect(item).not.toHaveAttribute("aria-current", "page");
  if (process.env.SHOT_DIR) await page.locator("aside.fd-rail").screenshot({ path: `${process.env.SHOT_DIR}/sidebar-1280x700-hover-approvals-${info.project.name}.png` });
});

/** Where the fades lie: the nav, the active page, the scroll position and the foot's fade. */
const foot = (page: Page) => page.evaluate(() => {
  const nav = document.querySelector<HTMLElement>("aside.fd-rail nav.fd-nav")!;
  const n = nav.getBoundingClientRect();
  const c = nav.querySelector("a[aria-current='page']")!.getBoundingClientRect();
  return { top: c.top - n.top, bottom: n.bottom - c.bottom, scrollTop: nav.scrollTop, max: nav.scrollHeight - nav.clientHeight, strip: parseFloat(getComputedStyle(nav, "::after").height), after: getComputedStyle(nav, "::after").opacity, before: getComputedStyle(nav, "::before").opacity };
});

for (const hover of [false, true]) {
  test(`at 1280x700 the foot's edge lies on the next page, not on the active one (logs)${hover ? ", with the mouse over that page's peek" : ""}`, async ({ page }, info) => {
    await open(page, 1280, 700, "#/logs/llm");
    await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
    const nav = page.locator("aside.fd-rail nav.fd-nav");
    const box = (await nav.boundingBox())!;
    // 6 px above the foot: inside the fade, on the start of the page that follows the active one
    const at = { x: box.x + box.width - 10, y: box.y + box.height - 6 };
    if (hover) await page.mouse.move(at.x, at.y);
    const m = await foot(page);
    expect(m.strip, "the fade is 24 px high").toBe(24);
    expect(m.scrollTop, "the list is not at its end: more below").toBeLessThan(m.max);
    // the edge fades out over the last 24 px of scrolling: on, as strong as what is still below (the page kept 28 px above
    // the foot leaves the last page a few px under it)
    expect(parseFloat(m.after), "the foot's edge is on").toBeGreaterThan(0);
    expect(parseFloat(m.after), "the foot's edge as strong as what is still below").toBeCloseTo(Math.min(1, (m.max - m.scrollTop) / m.strip), 1);
    expect(m.bottom, "the active page ends at least the fade's height above the foot").toBeGreaterThanOrEqual(m.strip);
    const under = await page.evaluate((p) => document.elementFromPoint(p.x, p.y)?.closest("a")?.getAttribute("href"), at);
    expect(under, "the point in the fade belongs to the next page: clicks pass through").toBe("#/settings");
    const rail = page.locator("aside.fd-rail");
    if (process.env.SHOT_DIR) await rail.screenshot({ path: `${process.env.SHOT_DIR}/sidebar-1280x700-logs-foot${hover ? "-hover" : ""}-${info.project.name}.png` });
    if (!hover) {
      await page.mouse.click(at.x, at.y);
      await expect(page).toHaveURL(/#\/settings/);
    }
  });
}

test("at 1280x700 moving to a page above the fold leaves room over it, so the top's edge lies on the page before it", async ({ page }) => {
  await open(page, 1280, 700, "#/logs/llm");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  await page.evaluate(() => { location.hash = "#/approvals"; });
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toHaveText(/approvals/);
  await expect.poll(async () => (await foot(page)).top).toBeGreaterThanOrEqual(24);
  const m = await foot(page);
  expect(m.scrollTop, "the list is scrolled").toBeGreaterThan(0);
  expect(m.before, "the top's edge is on").toBe("1");
});

test("at 1280x700 on the first page the list starts at its top: no edge there, one at the foot", async ({ page }, info) => {
  await open(page, 1280, 700, "#/");
  await expect(page.locator("aside.fd-rail nav.fd-nav a[aria-current='page']")).toBeVisible();
  const nav = page.locator("aside.fd-rail nav.fd-nav");
  const opacity = (w: string) => nav.evaluate((el, x) => getComputedStyle(el, x).opacity, w);
  expect(await opacity("::before"), "no edge at the top").toBe("0");
  expect(await opacity("::after"), "an edge at the foot").toBe("1");
  await shot(page, "1280x700-dashboard", info.project.name);
});
