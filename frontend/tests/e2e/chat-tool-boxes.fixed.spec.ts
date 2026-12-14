// A tool call's boxes in a chat (its arguments and its result, kit Code fill) are as wide as the row they stand in, not as
// their longest line: at 3440 the short JSON of a call was a box of a few hundred pixels at the left of a 1400px pane. On a
// phone they stay inside the window, their long lines wrapped.
import { http, HttpResponse } from "msw";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const stored = [
  { id: 1, ts: 1, role: "user", content: "is the disk full?" },
  {
    id: 2,
    ts: 1,
    role: "assistant",
    content: null,
    tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "df -h /" }) } }],
  },
  { id: 3, ts: 1, role: "tool", name: "bash", tool_call_id: "c1", content: "42% used", meta: { ok: true } },
  { id: 4, ts: 1, role: "assistant", content: "The disk is 42 % full." },
];

for (const size of [
  { width: 3440, height: 1440 },
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`a tool call's arguments and result fill their row at ${size.width}`, async ({ page, network }) => {
    await page.setViewportSize(size);
    network.use(http.get("/api/chat/sessions/s-boxes", () => HttpResponse.json({ id: "s-boxes", title: "Example boxes", channel: "web", created: 1, updated: 1, cards: [], messages: stored })));
    await page.goto("/#/chat/s-boxes");
    const summary = page.getByText("used a tool: bash");
    await expect(summary).toBeVisible();
    await summary.click();
    const fold = summary.locator("xpath=ancestor::details[1]");
    const boxes = fold.locator("pre.fd-code");
    await expect(boxes).toHaveCount(2);
    await expect(boxes.nth(0)).toContainText("df -h /");
    await expect(boxes.nth(1)).toContainText("42% used");
    for (const box of await boxes.all()) {
      const fit = await box.evaluate((el) => {
        const row = el.parentElement!;
        const s = getComputedStyle(row);
        const room = row.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
        const r = el.getBoundingClientRect();
        return { width: r.width, room, right: r.right };
      });
      // as wide as its longest line it was about 250px here at every width
      expect(Math.abs(fit.width - fit.room), `the box is as wide as its row (${fit.width} of ${fit.room})`).toBeLessThanOrEqual(1);
      expect(fit.right, "inside the window").toBeLessThanOrEqual(size.width);
    }
    await expectNoSidewaysScroll(page);
  });
}
