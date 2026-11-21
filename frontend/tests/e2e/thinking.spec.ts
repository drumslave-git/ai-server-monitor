// The model's thinking in the chat, in real Chromium at the width of each project and in both colour schemes: the
// rolling preview is about ten lines tall, shows the newest text without a scrollbar and fades at its edges, the closed fold and the open fold stay inside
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
  test("the preview is ten lines tall at most, has no scrollbar, fades at its edges and shows the newest text", async ({ page, network }) => {
    // (the stream ends without `done`: the turn stays as it was while the model thinks)
    const thought = Array.from({ length: 40 }, (_, i) => `${i + 1}. **Step ${i + 1}**: ${LINE} See \`/var/log\`.`).join("\n\n");
    network.use(http.post("/api/chat", () => sseResponse([["session", { session_id: "s-think" }], ["thinking", { text: thought, step: 1 }]])));
    await page.goto("/#/chat/new");
    await page.getByRole("textbox", { name: "Message" }).fill("why is the disk full?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    const preview = page.getByTestId("thinking-preview");
    await expect(preview).toBeVisible();
    const tail = preview.locator(".fd-tail");
    await expect(tail).toHaveClass(/fd-tail-cut/);
    const { line, box, overflow, bar, mask, top } = await tail.evaluate((node) => {
      const el = node as HTMLElement;
      const css = getComputedStyle(el);
      return {
        line: parseFloat(css.lineHeight),
        box: el.getBoundingClientRect().height,
        overflow: [css.overflowX, css.overflowY],
        bar: el.offsetWidth - el.clientWidth - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth),
        mask: css.maskImage || css.webkitMaskImage,
        top: el.scrollTop,
      };
    });
    // ten lines of text and the frame of a code block (8 px padding and 1 px border at both ends): the height the preview always had
    expect(Math.abs(box - (line * 10 + 18)), "ten lines tall").toBeLessThanOrEqual(1);
    expect(overflow, "nothing scrolls").toEqual(["hidden", "hidden"]);
    expect(bar, "no scrollbar takes room").toBe(0);
    expect(mask, "faded at top and bottom").toContain("linear-gradient");
    expect(top).toBe(0);
    // the wheel does not move it
    await tail.hover();
    await page.mouse.wheel(0, -400);
    expect(await tail.evaluate((el) => el.scrollTop), "does not scroll by wheel").toBe(0);
    // Markdown is drawn, and the newest text is the one in view (the last step stands inside the window, at its bottom)
    await expect(tail.locator("strong").first()).toBeVisible();
    await expect(tail).not.toContainText("**");
    const last = tail.locator("p").last();
    await expect(last).toContainText("Step 40");
    const [t, l] = await Promise.all([tail.boundingBox(), last.boundingBox()]);
    expect(l!.y, "the newest text starts inside the window").toBeGreaterThanOrEqual(t!.y);
    expect(l!.y + l!.height, "and ends at its bottom").toBeLessThanOrEqual(t!.y + t!.height);
    // it reads as secondary: its text (bold too) is in another colour than the text of a message, and a 2 px rule stands at its left
    const colour = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).color);
    const message = await colour(page.getByText("why is the disk full?").first());
    expect(await colour(tail), "dimmer than a message").not.toBe(message);
    expect(await colour(tail.locator("strong").first()), "bold is dim too").not.toBe(message);
    expect(await tail.evaluate((el) => getComputedStyle(el).borderLeftWidth)).toBe("2px");
    await expectInside(page, preview);
    await expectNoSidewaysScroll(page);
  });

  test("in a streamed turn of several steps each thinking stands where it happened and the live one under the label", async ({ page, network }) => {
    const call = (id: string, step: number): [string, object] => ["tool_call", { id, name: "bash", args: { command: `cmd-${id}` }, kind: "read", step }];
    const result = (id: string): [string, object] => ["tool_result", { id, name: "bash", ok: true, truncated: false, size: 1, preview: "ok" }];
    network.use(
      http.post("/api/chat", () =>
        sseResponse([
          ["session", { session_id: "s-think" }],
          ["thinking", { text: "Thought one.", step: 1 }],
          call("c1", 1),
          result("c1"),
          ["thinking", { text: "Thought two.", step: 2 }],
          ["token", { text: "Narration two." }],
          call("c2", 2),
          result("c2"),
          ["thinking", { text: LONG_THOUGHT, step: 3 }],
        ] as Parameters<typeof sseResponse>[0]),
      ),
    );
    await page.goto("/#/chat/new");
    await page.getByRole("textbox", { name: "Message" }).fill("why is the disk full?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    const preview = page.getByTestId("thinking-preview");
    await expect(preview).toBeVisible();
    const folds = page.locator("details", { has: page.locator("summary", { hasText: /^thinking$/ }) });
    await expect(folds).toHaveCount(2);
    const tools = page.locator("details", { has: page.locator("summary", { hasText: "used a tool: bash" }) });
    await expect(tools).toHaveCount(2);
    // thought one, tool one, thought two, narration two, tool two, the label, the live preview: top to bottom
    const label = page.getByText("thinking…").last();
    const order = [folds.nth(0), tools.nth(0), folds.nth(1), page.getByText("Narration two."), tools.nth(1), label, preview];
    const ys: number[] = [];
    for (const item of order) {
      await item.scrollIntoViewIfNeeded();
      ys.push(await item.evaluate((el) => el.getBoundingClientRect().top + (el.closest(".fd-pane-scroll")?.scrollTop ?? 0)));
    }
    for (let i = 1; i < ys.length; i++) expect(ys[i], `item ${i} stands below item ${i - 1}`).toBeGreaterThan(ys[i - 1]);
    await expectInside(page, preview);
    await expectNoSidewaysScroll(page);
  });

  test("Stop while the model thinks takes the thinking label and the preview away and keeps what was thought as a closed fold", async ({ page }) => {
    // A response the page can feed event by event and that ends when the request is aborted (the network fixture hands a
    // body over whole, so an open stream is made in the page itself).
    await page.addInitScript(() => {
      const real = window.fetch.bind(window);
      const enc = new TextEncoder();
      let push: (type: string, data: object) => void = () => {};
      (window as unknown as { feed: typeof push }).feed = (type, data) => push(type, data);
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
        if (!url.endsWith("/api/chat") || init?.method !== "POST") return real(input, init);
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            push = (type, data) => c.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
            init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
          },
        });
        return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
      };
    });
    const feed = (type: string, data: object) => page.evaluate(([t, d]) => (window as unknown as { feed: (t: string, d: object) => void }).feed(t as string, d as object), [type, data]);
    await page.goto("/#/chat/new");
    await page.getByRole("textbox", { name: "Message" }).fill("why is the disk full?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    await feed("session", { session_id: "s-think" });
    await feed("thinking", { text: "First I look at df.", step: 1 });
    await feed("tool_call", { id: "c1", name: "bash", args: { command: "df -h" }, kind: "read", step: 1 });
    await feed("tool_result", { id: "c1", name: "bash", ok: true, truncated: false, size: 1, preview: "40%" });
    await feed("thinking", { text: LONG_THOUGHT, step: 2 });
    await expect(page.getByTestId("thinking-preview")).toBeVisible();
    await expect(page.getByText("thinking…")).toBeVisible();
    await page.getByRole("button", { name: "stop", exact: true }).click();
    await expect(page.getByText("stopped", { exact: true })).toBeVisible();
    await expect(page.getByText("thinking…")).toHaveCount(0);
    await expect(page.getByTestId("thinking-preview")).toHaveCount(0);
    // the thinking that had arrived stays, closed
    const fold = page.locator("details", { has: page.locator("summary", { hasText: /^thinking$/ }) }).first();
    await expect(fold).not.toHaveAttribute("open", "");
    await expectInside(page, fold);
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
