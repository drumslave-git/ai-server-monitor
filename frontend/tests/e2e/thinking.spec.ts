// The model's thinking in the chat, in real Chromium at the width of each project and in both colour schemes: the
// rolling preview is about ten lines tall and follows the newest text, the closed fold and the open fold stay inside
// the pane, the narration reads as text above its tool, and the arguments of a tool call wrap inside the pane.
import { http, HttpResponse } from "msw";
import type { Locator, Page } from "@playwright/test";
import { sseResponse } from "../mocks/fixtures/chat";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const LINE = "The user asks why the disk of host-a is full, so I should look at the biggest directories under /var first, then at the logs of the container test-main.";
const LONG_THOUGHT = Array.from({ length: 40 }, (_, i) => `${i + 1}. ${LINE}`).join("\n");
const LONG_COMMAND = `du -xh /var/lib/docker/containers --max-depth=2 | sort -h | tail -n 20 # ${"and a long comment, ".repeat(8)}`;

const doc = (messages: unknown[]) => http.get("/api/chat/sessions/s-think", () => HttpResponse.json({ id: "s-think", title: "Example thinking", channel: "web", created: 1, updated: 1, cards: [], messages }));

const stored = [
  { id: 1, ts: 1, role: "user", content: "why is the disk full?" },
  {
    id: 2,
    ts: 1,
    role: "assistant",
    content: null,
    thinking: LONG_THOUGHT,
    narration: "Let me look at the biggest directories under /var, then at the container logs, to see what grows.",
    tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: JSON.stringify({ command: LONG_COMMAND, timeout: 20 }) } }],
  },
  { id: 3, ts: 1, role: "tool", name: "bash", tool_call_id: "c1", content: "3.1G /var/lib/docker/containers/abc", meta: { ok: true } },
  { id: 4, ts: 1, role: "assistant", content: "The container logs hold 3 GB.", thinking: "Three gigabytes of logs is the answer." },
];

/** Whole inside the pane that scrolls the thread and inside the window. */
async function expectInside(page: Page, what: Locator) {
  await what.scrollIntoViewIfNeeded();
  const pane = page.locator(".fd-pane-scroll").last();
  const [p, w] = await Promise.all([pane.boundingBox(), what.boundingBox()]);
  expect(w!.x, "starts inside the pane").toBeGreaterThanOrEqual(p!.x - 1);
  expect(w!.x + w!.width, "ends inside the pane").toBeLessThanOrEqual(p!.x + p!.width + 1);
  expect(w!.x + w!.width, "ends inside the window").toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.describe("Chat, thinking", () => {
  test("the preview is ten lines tall at most and follows the newest text", async ({ page, network }) => {
    // (the stream ends without `done`: the turn stays as it was while the model thinks)
    network.use(http.post("/api/chat", () => sseResponse([["session", { session_id: "s-think" }], ["thinking", { text: LONG_THOUGHT, step: 1 }]])));
    await page.goto("/#/chat/new");
    await page.getByRole("textbox", { name: "Message" }).fill("why is the disk full?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    const preview = page.getByTestId("thinking-preview");
    await expect(preview).toBeVisible();
    const pre = preview.locator("pre");
    const { line, frame, box } = await pre.evaluate((el) => {
      const css = getComputedStyle(el);
      const sum = [css.paddingTop, css.paddingBottom, css.borderTopWidth, css.borderBottomWidth].reduce((n, v) => n + (parseFloat(v) || 0), 0);
      return { line: parseFloat(css.lineHeight), frame: sum, box: el.getBoundingClientRect().height };
    });
    // ten lines of text, the frame of the block (padding and border) on top
    expect(Math.abs(box - (line * 10 + frame)), "ten lines tall").toBeLessThanOrEqual(1);
    // it shows the end of the text: scrolled down, its last line is in view
    const atEnd = await pre.evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1);
    expect(atEnd, "scrolled to the newest text").toBe(true);
    await expectInside(page, preview);
    await expectNoSidewaysScroll(page);
  });

  test("a stored turn: the thinking is a closed fold above the answer, open it and it stays inside the pane", async ({ page, network }) => {
    network.use(doc(stored));
    await page.goto("/#/chat/s-think");
    const fold = page.locator("details", { has: page.locator("summary", { hasText: /^thinking$/ }) }).last();
    await expect(fold).toBeVisible();
    await expect(fold).not.toHaveAttribute("open", "");
    await expectInside(page, fold);
    await fold.locator("summary").click();
    await expect(fold).toHaveAttribute("open", "");
    await expect(fold.getByText("Three gigabytes of logs is the answer.")).toBeVisible();
    await expectInside(page, fold);
    await expectNoSidewaysScroll(page);
  });

  test("the narration is text above its tool, and the arguments of the call wrap inside the pane", async ({ page, network }) => {
    network.use(doc(stored));
    await page.goto("/#/chat/s-think");
    const narration = page.getByText("Let me look at the biggest directories under /var");
    await expect(narration).toBeVisible();
    await expectInside(page, narration);
    const tool = page.locator("details", { has: page.locator("summary", { hasText: "used a tool: bash" }) });
    await tool.locator("summary").click();
    const args = tool.getByText("arguments").locator("xpath=ancestor-or-self::*[self::pre or contains(@class,'fd-code')][1]");
    await expect(tool.getByText(/"timeout": 20/)).toBeVisible();
    await expectInside(page, tool);
    await expectInside(page, args);
    // narration stands above the tool
    const [n, t] = await Promise.all([narration.boundingBox(), tool.boundingBox()]);
    expect(n!.y).toBeLessThan(t!.y);
    await expectNoSidewaysScroll(page);
  });
});
