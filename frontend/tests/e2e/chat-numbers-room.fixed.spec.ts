// Chat from XL, a conversation none of whose answers has its numbers yet (a new one, one from before they were kept, a rule
// the chat drafted on its first answer): no Numbers column stands beside the thread. It held one line ("the numbers come with
// the first answer") in a column of its own at 3440, mostly empty, beside a thread squeezed by it; the thread now has the
// whole row. With numbers the column stands beside it (stats-layout). A fixed-width spec: it sets its own window sizes.
import { expect, test } from "./fixtures";

for (const { width, height } of [
  { width: 3440, height: 1440 },
  { width: 1920, height: 1080 },
])
  test(`Chat at ${width}: a conversation with no numbers yet has the whole row`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#/chat/s-disk");
    await expect(page.getByText("holds most of the disk")).toBeVisible();
    await expect(page.getByRole("region", { name: "Conversation numbers" })).toHaveCount(0);
    const thread = page.locator(".fd-pane-thread");
    const row = await thread.evaluate((el) => {
      const [t, cols] = [el.getBoundingClientRect(), el.parentElement!.getBoundingClientRect()];
      return { left: t.left - cols.left, right: cols.right - t.right };
    });
    expect(row.left, "the thread starts where its row does").toBeLessThanOrEqual(0.5);
    expect(row.right, "the thread ends where its row does: no column beside it").toBeLessThanOrEqual(0.5);
    // the meter opens the one line in a sheet
    await page.getByRole("button", { name: "context used: ctx —" }).click();
    const sheet = page.getByRole("dialog", { name: "Numbers" });
    await expect(sheet.getByText(/The numbers come with the first answer/)).toBeVisible();
  });
