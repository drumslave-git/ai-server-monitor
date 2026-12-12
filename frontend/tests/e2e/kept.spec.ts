// A tool result kept whole for the chat (too big for the model's context): its row in the opened tools fold says
// "kept whole as r3 · 123,456 chars" in the text colour of a message, inside the pane, at every width and in both colour
// schemes; the row of a result that was not kept has no such line.
import { http, HttpResponse } from "msw";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const PREVIEW = [
  "[result too big for the context: 123,456 chars, 3,000 lines — full result: r3]",
  "shape: object with key services (list of 3,000 objects)",
  'one item: services[0] = {"name": "svc0000", "state": "running", "since": "2026-12-01T08:00:00Z"}',
  "first part:",
  '{"services": [{"name": "svc0000", "state": "running"}, {"name": "svc0001", "state": "running"}, ',
].join("\n");

const stored = [
  { id: 1, ts: 1, role: "user", content: "which service is down?" },
  {
    id: 2,
    ts: 1,
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "c1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "systemctl list-units --output=json" }) } },
      { id: "c2", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: "uptime" }) } },
    ],
  },
  { id: 3, ts: 1, role: "tool", name: "bash", tool_call_id: "c1", content: PREVIEW, meta: { ok: true, ref: "r3", size: 123456 } },
  { id: 4, ts: 1, role: "tool", name: "bash", tool_call_id: "c2", content: "up 3 days, load 0.12", meta: { ok: true } },
  { id: 5, ts: 1, role: "assistant", content: "svc2345 is down." },
];

/** Whole inside the thread's own pane and inside the window. */
async function expectInside(page: Page, what: Locator) {
  await what.scrollIntoViewIfNeeded();
  const pane = page.getByRole("region", { name: "Conversation", exact: true }).locator("> .fd-pane-scroll");
  const [p, w] = await Promise.all([pane.boundingBox(), what.boundingBox()]);
  expect(w!.x, "starts inside the pane").toBeGreaterThanOrEqual(p!.x - 1);
  expect(w!.x + w!.width, "ends inside the pane").toBeLessThanOrEqual(p!.x + p!.width + 1);
  expect(w!.x + w!.width, "ends inside the window").toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.describe("Chat, a kept result", () => {
  test("its row says it was kept whole, in a message's text colour, inside the pane; the other row does not", async ({ page, network }, info) => {
    network.use(http.get("/api/chat/sessions/s-kept", () => HttpResponse.json({ id: "s-kept", title: "Example kept", channel: "web", created: 1, updated: 1, cards: [], messages: stored })));
    await page.goto("/#/chat/s-kept");
    const summary = page.getByText("used 2 tools: bash");
    await expect(summary).toBeVisible();
    await summary.click();
    const fold = summary.locator("xpath=ancestor::details[1]");
    await expect(fold).toHaveAttribute("open", "");
    const label = fold.getByText("kept whole as r3 · 123,456 chars", { exact: true });
    await expect(label).toBeVisible();
    await expect(fold.getByText(/kept whole as/)).toHaveCount(1);
    await expect(fold.getByText("up 3 days, load 0.12")).toBeVisible();
    // no dim text (src/kit/README.md, "Type"): the label is in the colour of a message, not see-through
    const colour = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).color);
    expect(await colour(label), "the text colour of a message").toBe(await colour(page.getByText("which service is down?").first()));
    expect(await label.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    // between the call's arguments and the preview, as its own line
    const [args, line, preview] = await Promise.all([
      fold.getByText(/systemctl list-units/).first().boundingBox(),
      label.boundingBox(),
      fold.getByText(/full result: r3\]/).first().boundingBox(),
    ]);
    expect(line!.y, "below the arguments").toBeGreaterThanOrEqual(args!.y + args!.height - 1);
    expect(line!.y + line!.height, "above the preview").toBeLessThanOrEqual(preview!.y + 1);
    await expectInside(page, label);
    await expectNoSidewaysScroll(page);
    if (info.project.name.startsWith("desktop")) {
      // and at the owner's widest window
      await page.setViewportSize({ width: 3440, height: 1440 });
      await expect(label).toBeVisible();
      await expectInside(page, label);
      await expectNoSidewaysScroll(page);
    }
  });
});
