// The tiles of the dashboard (a check's last status with its numbers): they fill their row without overflow, with a tile's link and its numbers inside the card.
// The tiles are a grid the owner arranges: a tile is dragged by its head and resized from its corner, the place is kept in the
// browser, a phone gets one column.
// With SHOT_DIR set a shot of the dashboard is kept.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const tileBox = async (page: Page, name: string) => (await page.getByRole("region", { name, exact: true }).boundingBox())!;
/** The tile's box measured from the top left of the grid, so a page that is scrolled somewhere else does not matter. */
const placeOf = async (page: Page, name: string) => {
  const [box, grid] = [await tileBox(page, name), (await page.locator(".fd-tiles").boundingBox())!];
  return { x: box.x - grid.x, y: box.y - grid.y, width: box.width, height: box.height };
};

/** The box of a tile once the grid has stopped moving it (it slides to its cell). */
async function settled(page: Page, name: string) {
  let last = await tileBox(page, name);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(100);
    const now = await tileBox(page, name);
    if (JSON.stringify(now) === JSON.stringify(last)) return now;
    last = now;
  }
  return last;
}

/** Presses at `from`, moves in steps to `to` and lets go. */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 4, from.y + 4, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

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

test("the grid is drawn at its box's width from the start: no tile reaches past it while the page loads", async ({ page }) => {
  // (the grid's own default is 1280 px until it has measured its box: drawn with it, a narrower window scrolls sideways)
  await page.addInitScript(() => {
    const seen = window as unknown as { pastGrid: number };
    seen.pastGrid = 0;
    new MutationObserver(() => {
      const box = document.querySelector(".fd-tiles");
      if (!box) return;
      const edge = box.getBoundingClientRect().right;
      for (const item of box.querySelectorAll(".react-grid-item")) seen.pastGrid = Math.max(seen.pastGrid, item.getBoundingClientRect().right - edge);
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  await page.goto("/#/dashboard");
  await expect(page.getByRole("region", { name: "Load", exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => (window as unknown as { pastGrid: number }).pastGrid)).toBeLessThanOrEqual(1);
});

test("a tile is dragged by its head and resized from its corner, and the new place survives a reload", async ({ page }, info) => {
  await page.goto("/#/dashboard");
  const load = page.getByRole("region", { name: "Load", exact: true });
  await expect(load).toBeVisible();
  await page.waitForLoadState("networkidle");
  const narrow = (await page.locator(".fd-tiles").boundingBox())!.width < 560; // the grid is one column
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (narrow) {
    // one column: every tile as wide as the others, one under the other
    const [a, b] = [await settled(page, "Disk usage"), await settled(page, "Load")];
    expect(b.x).toBe(a.x);
    expect(b.y).toBeGreaterThan(a.y);
  }

  // (a phone's page scrolls under its bottom bar: bring the tile to the middle first)
  const centred = () => load.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await centred();
  // drag: by the head, from its empty part (right of the name, left of the status), onto the first tile
  const first = await settled(page, "Disk usage");
  const before = await settled(page, "Load");
  const head = (await load.locator(".fd-tile-head").boundingBox())!;
  const name = (await load.locator(".fd-tile-head .fd-title-link").boundingBox())!;
  const grip = { x: name.x + name.width + 6, y: head.y + head.height / 2 };
  await drag(page, grip, { x: grip.x - (before.x - first.x), y: grip.y - (before.y - first.y) + 4 });
  await expect(page).toHaveURL(/#\/dashboard$/);
  const moved = await settled(page, "Load");
  expect(moved.x !== before.x || moved.y !== before.y, "the tile stayed where it was").toBe(true);

  // resize: the corner handle, down and to the right
  await centred();
  const handle = (await load.locator("xpath=..").locator(".react-resizable-handle").boundingBox())!;
  const corner = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  if (process.env.SHOT_DIR) {
    await page.mouse.move(corner.x, corner.y);
    await page.mouse.down();
    await page.mouse.move(corner.x + 140, corner.y + 50, { steps: 8 });
    await page.screenshot({ path: `${process.env.SHOT_DIR}/dashboard-resizing-${info.project.name}.png`, animations: "disabled" });
    await page.mouse.up();
  } else await drag(page, corner, { x: corner.x + 140, y: corner.y + 50 });
  await expect.poll(async () => (await tileBox(page, "Load")).height).toBeGreaterThan(moved.height + 20);
  await settled(page, "Load");
  const resized = await placeOf(page, "Load");
  if (!narrow) expect(resized.width).toBeGreaterThan(moved.width + 20);
  expect(await wide(), "the page scrolls sideways").toBeLessThanOrEqual(0);

  // the place is kept
  await page.reload();
  await expect(page.getByRole("region", { name: "Load", exact: true })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const kept = await placeOf(page, "Load");
  expect(Math.abs(kept.x - resized.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(kept.y - resized.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(kept.width - resized.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(kept.height - resized.height)).toBeLessThanOrEqual(2);
  expect(await wide(), "the page scrolls sideways").toBeLessThanOrEqual(0);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/dashboard-arranged-${info.project.name}.png`, animations: "disabled" });
});

test("while a tile is dragged, the place it will land is drawn above the grid, and the corner handle lights up under the pointer", async ({ page }) => {
  await page.goto("/#/dashboard");
  const load = page.getByRole("region", { name: "Load", exact: true });
  await expect(load).toBeVisible();
  await page.waitForLoadState("networkidle");
  await load.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  await settled(page, "Load");
  const head = (await load.locator(".fd-tile-head").boundingBox())!;
  const name = (await load.locator(".fd-tile-head .fd-title-link").boundingBox())!;
  const grip = { x: name.x + name.width + 6, y: head.y + head.height / 2 };
  // held a little to the right and down, less than half a cell: the landing place stays where the tile was, its left edge uncovered
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + 4, grip.y + 4, { steps: 2 });
  await page.mouse.move(grip.x + 24, grip.y + 10, { steps: 6 });
  const placeholder = page.locator(".fd-tiles .react-grid-placeholder");
  await expect(placeholder).toBeVisible();
  const box = (await placeholder.boundingBox())!;
  const look = await placeholder.evaluate((el, at) => {
    const style = getComputedStyle(el);
    const top = document.elementFromPoint(at.x, at.y);
    return { opacity: style.opacity, border: style.borderTopStyle, onTop: top === el || el.contains(top) };
  }, { x: box.x + 6, y: box.y + box.height / 2 });
  expect(look).toEqual({ opacity: "1", border: "dashed", onTop: true });
  await page.mouse.up();

  // the corner handle: shown at rest (a phone has no hover), its mark takes the info colour under the pointer
  await page.mouse.move(0, 0);
  await settled(page, "Load");
  const handle = load.locator("xpath=..").locator(".react-resizable-handle");
  await expect.poll(() => handle.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
  const mark = () => handle.evaluate((el) => getComputedStyle(el, "::after").borderRightColor);
  const idle = await mark();
  await handle.hover();
  await expect.poll(mark).not.toBe(idle);
});

test("a tile made smaller than its numbers scrolls inside itself, not the page", async ({ page }) => {
  await page.goto("/#/dashboard");
  const disk = page.getByRole("region", { name: "Disk usage", exact: true });
  await expect(disk).toBeVisible();
  await page.waitForLoadState("networkidle");
  const handle = (await disk.locator("xpath=..").locator(".react-resizable-handle").boundingBox())!;
  const corner = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
  await drag(page, corner, { x: corner.x, y: corner.y - 120 });
  await expect.poll(async () => disk.locator(".fd-tile-body").evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
