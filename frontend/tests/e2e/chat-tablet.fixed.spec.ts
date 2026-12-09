// Chat by window: a tablet (768) shows the conversations and the thread side by side, a phone one pane at a time, and
// a question and its answer stay close at the widest windows.
import { expect, test } from "./fixtures";

const boxOf = async (loc: import("@playwright/test").Locator) => (await loc.first().boundingBox())!;

test("Chat at 768: the list and the thread stand side by side, the thread about 400px or more", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/#/chat");
  const list = page.getByRole("region", { name: "Conversations" });
  await expect(list).toBeVisible();
  const thread = page.locator(".fd-pane-thread");
  await expect(thread).toBeVisible();
  const [l, t] = [await boxOf(list), await boxOf(thread)];
  expect(t.x, "the thread is right of the list").toBeGreaterThanOrEqual(l.x + l.width);
  expect(t.width, "the thread is readable").toBeGreaterThanOrEqual(380);
  expect(l.width, "the list is the narrow side").toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("Chat at 768: an open conversation keeps the list beside it", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto("/#/chat/s-disk");
  await expect(page.locator(".fd-msg").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Conversations" })).toBeVisible();
  await expect(page.getByRole("link", { name: /all conversations/ })).toHaveCount(0);
});

test("Chat at 390: one pane at a time", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/chat");
  await expect(page.getByRole("region", { name: "Conversations" })).toBeVisible();
  await expect(page.locator(".fd-pane-thread")).toHaveCount(0);
});

for (const width of [1920, 3440]) {
  test(`Chat at ${width}: a message is close to the one before it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    const boxes = await page.locator(".fd-msg").evaluateAll((els) => els.map((e) => ({ top: e.getBoundingClientRect().top, bottom: e.getBoundingClientRect().bottom })));
    expect(boxes.length).toBeGreaterThan(1);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i].top - boxes[i - 1].bottom, `gap before message ${i}`).toBeLessThanOrEqual(48);
  });
}
