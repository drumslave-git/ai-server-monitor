// Chat attachments in a real browser's layout (ASM-46): chips with very long names in the composer, a refused image with
// its reason, and a thread bubble with attachments. Nothing scrolls sideways, every chip stays inside its pane, and a
// cut name has the tooltip with the whole name. Run at the three project widths, and once more at 1400 wide.
import { http, HttpResponse } from "msw";
import type { Page } from "@playwright/test";
import { capabilitiesNo, filesSession } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const LONG_TEXT = `quarterly-capacity-report-for-the-whole-infrastructure-${"segment-".repeat(14)}end.log`;
const LONG_IMAGE = `screenshot-of-the-disk-usage-dashboard-${"segment-".repeat(14)}end.png`;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");

/** Every chip, picture and caption lies inside the pane that holds it, and the pane itself inside the window. */
async function expectInside(page: Page, selector: string) {
  const view = page.viewportSize()!;
  for (const el of await page.locator(selector).all()) {
    const box = (await el.boundingBox())!;
    const pane = (await el.locator("xpath=ancestor::section[contains(@class,'fd-pane')][1]").boundingBox())!;
    expect(box.x, `${selector} starts inside its pane`).toBeGreaterThanOrEqual(pane.x - 1);
    expect(box.x + box.width, `${selector} ends inside its pane`).toBeLessThanOrEqual(pane.x + pane.width + 1);
    expect(box.x + box.width, `${selector} ends inside the window`).toBeLessThanOrEqual(view.width + 1);
  }
}

/** The name is cut (an ellipsis, more text than room) and resting on it shows the whole name in a tooltip. */
async function expectCutWithTip(page: Page, name: string) {
  const text = page.locator(".fd-attach-name", { hasText: name }).first();
  await text.scrollIntoViewIfNeeded();
  const cut = await text.evaluate((el) => ({ ellipsis: getComputedStyle(el).textOverflow === "ellipsis", more: el.scrollWidth > el.clientWidth }));
  expect(cut.ellipsis, "the name has an ellipsis").toBe(true);
  expect(cut.more, "the name is wider than its room").toBe(true);
  const tip = page.locator(".fd-trim-tip:popover-open");
  await expect(async () => {
    await page.mouse.move(0, 0);
    await text.hover();
    await expect(tip).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 10000 });
  await expect(tip).toHaveText(name);
  const box = (await tip.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

async function composerWithChips(page: Page) {
  await page.goto("/#/chat/new");
  await page.setInputFiles("input[type=file][multiple]", [
    { name: LONG_TEXT, mimeType: "text/plain", buffer: Buffer.from("one\ntwo\n") },
    { name: LONG_IMAGE, mimeType: "image/png", buffer: PNG },
  ]);
  await expect(page.locator(".fd-composer .fd-attach")).toHaveCount(2);
}

for (const width of [null, 1400]) {
  test.describe(width ? `at ${width} wide` : "at the project's width", () => {
    test.beforeEach(async ({ page }) => {
      if (width) await page.setViewportSize({ width, height: 900 });
    });

    test("composer: chips with long names stay in the composer, cut with a tooltip", async ({ page }) => {
      await composerWithChips(page);
      await expectNoSidewaysScroll(page);
      await expectInside(page, ".fd-composer .fd-attach");
      await expectCutWithTip(page, LONG_TEXT);
      const composer = (await page.locator(".fd-composer").boundingBox())!;
      expect(composer.x + composer.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    });

    test("composer: a refused image shows its reason under the chips, inside the composer, and send is off", async ({ page, network }) => {
      network.use(http.get("/api/chat/capabilities", () => HttpResponse.json(capabilitiesNo)));
      await composerWithChips(page);
      const reason = page.locator(".fd-composer").getByRole("alert");
      await expect(reason).toContainText(capabilitiesNo.reason);
      await expect(page.locator(".fd-attach-error")).toHaveCount(1);
      await expect(page.getByRole("button", { name: "send" })).toHaveAttribute("aria-disabled", "true");
      await expectNoSidewaysScroll(page);
      await expectInside(page, ".fd-composer .fd-attach");
      const [box, composer] = await Promise.all([reason.boundingBox(), page.locator(".fd-composer").boundingBox()]);
      expect(box!.x + box!.width).toBeLessThanOrEqual(composer!.x + composer!.width + 1);
    });

    test("thread: a bubble with a picture and files, one of them a long name, no sideways scroll", async ({ page, network }) => {
      const long = structuredClone(filesSession);
      (long.messages[2].meta as { attachments: { name: string }[] }).attachments[0].name = LONG_TEXT;
      network.use(http.get("/api/chat/sessions/s-files", () => HttpResponse.json(long)));
      await page.goto("/#/chat/s-files");
      await expect(page.getByText("Why is the disk graph flat after midnight?")).toBeVisible();
      await expect(page.locator(".fd-msg-you .fd-attach, .fd-msg-you .fd-attach-image")).toHaveCount(3);
      await expectNoSidewaysScroll(page);
      await expectInside(page, ".fd-msg-you .fd-attach");
      await expectInside(page, ".fd-msg-you .fd-attach-image");
      await expectCutWithTip(page, LONG_TEXT);
    });
  });
}
