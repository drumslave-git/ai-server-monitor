// Settings with the section select over the form (main under L: a 1280px window, a 768px tablet): the select, the section's
// note and the form scroll as one, so once the page is scrolled only the page head (the title, discard and save) stays at
// the top. The form used to scroll alone under the select and the note, which stayed in view with the head: about 185px of
// an 800px window. Wide, the list stands beside the form and the form's columns scroll on their own as before. A fixed-width
// spec: it sets its own window sizes, so it runs in the two fixed-width projects (dark and light) only.
import { expect, test } from "./fixtures";
import { box, load, onePageTimeline } from "./layout-support";

for (const { width, height } of [
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
])
  test(`Settings at ${width} px: the section select and the note scroll away with the form, only the page head stays`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await load(page, "#/settings/llm");
    const select = page.getByRole("combobox", { name: "section" });
    await expect(select).toBeVisible();
    const head = page.locator("header.fd-head").first();
    const panes = page.locator(".fd-main > .fd-panes");
    // one scroller for the whole section: the panes, which the page head's compaction follows
    const scroll = await panes.evaluate((el) => ({ range: el.scrollHeight - el.clientHeight, timeline: getComputedStyle(el).scrollTimelineName }));
    expect(scroll.timeline, "the head turns compact on the panes' scroll").toBe("--fd-page");
    expect(scroll.range, "the section is longer than the window").toBeGreaterThan(200);
    await onePageTimeline(page);
    await panes.evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
    await expect(head).toHaveClass(/fd-head-done/);
    const top = (await box(panes)).y;
    const headBox = await box(head);
    expect(top, "the panes start under the head").toBeGreaterThanOrEqual(headBox.y + headBox.height - 1);
    // the select and the line over the form are above the panes' top edge: out of view, only the head is left at the top
    const picker = await box(page.locator(".fd-picker-select"));
    expect(picker.y + picker.height, "the select scrolled away").toBeLessThanOrEqual(top);
    const note = await box(page.locator(".fd-panes > .fd-cols-led > .fd-section-head"));
    expect(note.y + note.height, "the section's note scrolled away").toBeLessThanOrEqual(top);
    // the form's own pane does not scroll inside the panes' scroll
    const inner = await page
      .getByRole("form", { name: "Main model" })
      .evaluate((form) => {
        const scroller = form.closest(".fd-pane")?.querySelector(":scope > .fd-pane-scroll") ?? form;
        return scroller.scrollHeight - scroller.clientHeight;
      });
    expect(inner, "the form scrolls with the panes, not on its own").toBeLessThanOrEqual(1);
  });

test("Settings at 3440 px: the list beside the form, the form's columns scroll on their own and the list stays", async ({ page }) => {
  await page.setViewportSize({ width: 3440, height: 1440 });
  await load(page, "#/settings/llm");
  await expect(page.getByRole("combobox", { name: "section" })).toBeHidden();
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(nav).toBeVisible();
  const panes = page.locator(".fd-main > .fd-panes");
  expect(await panes.evaluate((el) => getComputedStyle(el).overflowY), "the panes do not scroll as one").not.toBe("auto");
  await onePageTimeline(page);
  const before = await box(nav);
  await page.locator(".fd-panes > .fd-cols-led > .fd-cols").evaluate((el) => el.scrollTo({ top: el.scrollHeight }));
  const after = await box(nav);
  expect(after.y, "the list stays where it was").toBe(before.y);
});
