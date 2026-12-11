// Pictures of the chat numbers and of the Models page at 3440, 1280 and 390 px, taken only when SHOT_DIR is set (a normal test
// run leaves them out): a conversation with its numbers beside the thread or in the sheet, the Thinking select open, an
// answer's footer and buttons with their hints, where branch leads, the composer's bar, and the Models page with each period
// and a model folded; plus a conversation every version has, for a before/after picture. One project per colour scheme.
import { http, HttpResponse } from "msw";
import type { Page } from "@playwright/test";
import { centre, expect, showInHead, test } from "./fixtures";

const DIR = process.env.SHOT_DIR;
test.skip(!DIR, "set SHOT_DIR to take the pictures");

const SIZES = [
  { name: "3440", width: 3440, height: 1440 },
  { name: "1280", width: 1280, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const { name, width, height } of SIZES) {
  test.describe(`at ${name}`, () => {
    test.use({ viewport: { width, height } });

    const shot = async (page: Page, label: string, testInfo: { project: { name: string } }) => {
      await page.evaluate(() => document.fonts.ready);
      const scheme = testInfo.project.name.endsWith("light") ? "light" : "dark";
      await page.screenshot({ path: `${DIR}/${label}-${name}-${scheme}.png`, animations: "disabled" });
    };

    test("chat: the numbers, the sheet, the Thinking select, an answer's buttons", async ({ page, network }, info) => {
      await page.goto("/#/chat/s-stats");
      await expect(page.getByText("About 12 GB are free.")).toBeVisible();
      await shot(page, "chat-stats", info);
      const answer = page.locator(".fd-msg").filter({ hasText: "About 12 GB are free." });
      // a hint opens after a short rest of the pointer: the picture waits for it
      await answer.getByRole("button", { name: "regenerate" }).hover();
      await expect(page.locator(".fd-hint:popover-open")).toContainText("make this answer again");
      await shot(page, "chat-regenerate-hint", info);
      await answer.getByRole("button", { name: "branch" }).hover();
      await expect(page.locator(".fd-hint:popover-open")).toContainText("a new conversation with the messages");
      await shot(page, "chat-branch-hint", info);
      const meter = page.getByRole("button", { name: /^context used/ });
      await meter.click();
      if (width < 1440) {
        await expect(page.getByRole("dialog", { name: "Numbers" })).toBeVisible();
        await shot(page, "chat-sheet", info);
        // the sheet scrolled to its end, where the speed chart stands
        await page.getByRole("dialog", { name: "Numbers" }).locator(".fd-dialog-body").evaluate((el) => el.scrollTo(0, el.scrollHeight));
        await shot(page, "chat-sheet-end", info);
        await page.getByRole("dialog", { name: "Numbers" }).getByRole("button", { name: "close" }).click();
      }
      const thinking = page.getByRole("combobox", { name: "Thinking" });
      await thinking.focus();
      await thinking.press("Alt+ArrowDown").catch(() => undefined);
      await shot(page, "chat-thinking-select", info);
      await page.keyboard.press("Escape");
      await thinking.selectOption({ index: 1 });
      await page.getByRole("textbox").last().fill("a longer message that takes a few words, to see the composer's bar under it");
      await shot(page, "chat-composer", info);
      // branch asks nothing: it opens the new conversation
      network.use(http.post("/api/chat/sessions/s-stats/messages/:id/branch", () => HttpResponse.json({ session_id: "s-disk" })));
      await answer.getByRole("button", { name: "branch" }).click();
      await expect(page).toHaveURL(/#\/chat\/s-disk/);
      await shot(page, "chat-after-branch", info);
    });

    test("chat: a conversation every version has", async ({ page }, info) => {
      await page.goto("/#/chat/s-disk");
      await expect(page.locator(".fd-msg").first()).toBeVisible();
      await shot(page, "chat-disk", info);
    });

    test("logs: the calls of one server and model, from the Models page", async ({ page }, info) => {
      await page.goto("/#/logs/llm?server=rig-one&model=test-main");
      // on a phone the head's filters fold behind its filter button, opened for the picture
      await showInHead(page.getByRole("group", { name: "server" }));
      await shot(page, "logs-server", info);
    });

    test("settings: a server's model table", async ({ page }, info) => {
      await page.goto("/#/settings/servers");
      const tables = page.locator("main table");
      await expect(tables.first()).toBeVisible();
      await tables.first().locator("tbody tr").first().getByRole("button").first().click();
      const models = tables.filter({ has: page.locator("th", { hasText: "context size" }) });
      await expect(models).toBeVisible();
      // the server's models in view: under its connection form on a narrower window
      await centre(models.locator("tbody tr").first());
      await shot(page, "settings-servers", info);
    });

    test("models: each period, a model folded", async ({ page }, info) => {
      await page.goto("/#/models");
      await expect(page.locator("main table").first()).toBeVisible();
      await shot(page, "models-24h", info);
      // scrolled to the speed chart under the table, its whole panel in view: the pane scrolls, or on a phone the page, whose
      // bottom bar stays at the window's foot
      const speed = page.locator("main .fd-panel:has(.recharts-wrapper)");
      await speed.evaluate((el) => el.scrollIntoView({ block: "end" }));
      await expect(speed).toBeInViewport({ ratio: 0.99 });
      if (width <= 760) {
        // on a phone the page scrolled to its end: the panel ends above the bottom bar, which stays at the window's foot
        await page.evaluate(() => window.scrollTo(0, document.scrollingElement!.scrollHeight));
        const [bar, panel] = [(await page.locator(".fd-bottom").boundingBox())!, (await speed.boundingBox())!];
        expect(Math.abs(bar.y + bar.height - height)).toBeLessThanOrEqual(1);
        expect(panel.y + panel.height).toBeLessThanOrEqual(bar.y);
      }
      await shot(page, "models-chart", info);
      await page.locator("main .fd-group-toggle").first().click();
      await expect(page.locator("main .fd-group-toggle").first()).toHaveAttribute("aria-expanded", "false");
      await shot(page, "models-folded", info);
      await page.locator("main .fd-group-toggle").first().click();
      await expect(page.locator("main .fd-group-toggle").first()).toHaveAttribute("aria-expanded", "true");
      for (const [period, label] of [["7d", "7 days"], ["30d", "30 days"], ["all", "all"]]) {
        await page.getByRole("radiogroup", { name: "Period" }).getByText(label, { exact: true }).click();
        await expect(page.locator("main table").first()).toBeVisible();
        await shot(page, `models-${period}`, info);
      }
    });
  });
}
