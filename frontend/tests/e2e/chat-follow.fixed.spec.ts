// The Chat page follows the end of its thread (src/kit/README.md, Pane thread), in real Chromium at 1440 and at 390 wide:
// a conversation opens at its end; while an answer streams in, the thread stays within 2px of its end after every chunk,
// after a tool's box opens and, on a phone, after the head turns compact; scrolled up during the answer it stays where it
// was put and offers "jump to latest", which takes it back to the end (the focus to the composer), from where it follows
// again. A question sent while scrolled up (at 1280 and 390) follows its answer from the end. At 1280 a conversation a
// little taller than its thread opens at its end with the page head full. Fixed-size: it sets its own window.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

const SIZES = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
];

const SENTENCE = "The memory of host-a is used by the containers of the media stack, and the page cache takes what they leave.";
const chunk = (i: number) => `Paragraph ${i + 1}. ${SENTENCE} ${SENTENCE}\n\n`;

/** The answer to the next question the page sends, fed from the test event by event (feed) and ended by end: the network
 *  fixture hands a body over whole, so the open stream is made in the page itself. Call it before the page is loaded. */
const feeding = (page: Page) =>
  page.addInitScript(() => {
    const real = window.fetch.bind(window);
    const enc = new TextEncoder();
    let push: (type: string, data: object) => void = () => {};
    let end = () => {};
    const w = window as unknown as { feed: typeof push; feedEnd: typeof end };
    w.feed = (type, data) => push(type, data);
    w.feedEnd = () => end();
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (!url.endsWith("/api/chat") || init?.method !== "POST") return real(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          push = (type, data) => c.enqueue(enc.encode(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`));
          end = () => c.close();
        },
      });
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    };
  });

const feed = (page: Page, type: string, data: object) =>
  page.evaluate(([t, d]) => (window as unknown as { feed: (t: string, d: object) => void }).feed(t as string, d as object), [type, data] as const);

/** The thread's scroller: its pane's body where that scrolls (beside the rail), else the page (a phone). */
function scroller() {
  const body = document.querySelector<HTMLElement>(".fd-pane-thread > .fd-pane-scroll")!;
  return getComputedStyle(body).overflowY === "auto" ? body : document.scrollingElement!;
}
/** How far the thread is from its end, and where it is scrolled to. */
const where = (page: Page) =>
  page.evaluate((src) => {
    const el = (0, eval)(`(${src})`)() as Element;
    return { gap: el.scrollHeight - el.clientHeight - el.scrollTop, top: el.scrollTop };
  }, scroller.toString());

const atEnd = (page: Page, when: string) =>
  expect.poll(async () => (await where(page)).gap, { message: `${when}: the thread is within 2px of its end`, timeout: 3000 }).toBeLessThanOrEqual(2);

/** Where the thread stands once a turn of the wheel has settled: two reads in a row agree. */
async function settled(page: Page) {
  let put = await where(page);
  await expect(async () => {
    const now = await where(page);
    const same = Math.abs(now.top - put.top) < 0.5;
    put = now;
    expect(same).toBe(true);
  }).toPass({ intervals: [150], timeout: 3000 });
  return put;
}

/** The owner turns the wheel up over the thread (in the middle of the part of it in view). */
async function wheelUp(page: Page, height: number) {
  const body = (await page.locator(".fd-pane-thread > .fd-pane-scroll").boundingBox())!;
  await page.mouse.move(body.x + body.width / 2, (Math.max(body.y, 0) + Math.min(body.y + body.height, height)) / 2);
  await page.mouse.wheel(0, -500);
}

/** The answer ends, and the page reads the stored conversation again. */
async function answerDone(page: Page) {
  const stored = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/chat/sessions/s-disk");
  await feed(page, "done", { session_id: "s-disk", message_id: 99, steps: 2, usage: {}, stopped: null, trace_turn: "t-follow" });
  await page.evaluate(() => (window as unknown as { feedEnd: () => void }).feedEnd());
  await stored;
  await expect(page.getByRole("button", { name: "send" })).toBeVisible();
}

/** One chunk of the answer, in the page. */
async function streamChunk(page: Page, i: number) {
  await feed(page, "token", { text: chunk(i) });
  await expect(page.getByText(`Paragraph ${i + 1}.`)).toBeAttached();
}

for (const { width, height } of SIZES) {
  test(`Chat at ${width}: the thread follows the end of an answer, lets go when scrolled up, and the jump takes it back`, async ({ page }) => {
    await feeding(page);
    await page.setViewportSize({ width, height });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await atEnd(page, "opened");
    if (width < 761) {
      // the page scrolled to its end, past the head's shrink: the head turns compact, and the thread stays at its end
      await expect(page.locator("header.fd-head-sticky")).toHaveClass(/fd-head-done/);
      await atEnd(page, "the head turned compact");
    }

    const jump = page.getByRole("button", { name: "jump to latest" });
    await page.getByRole("textbox", { name: "Message" }).fill("and the memory?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    await feed(page, "session", { session_id: "s-disk" });
    for (let i = 0; i < 8; i++) {
      await streamChunk(page, i);
      await atEnd(page, `chunk ${i + 1}`);
    }
    await expect(jump, "following, no jump is offered").toBeHidden();

    // a tool's box: it comes, then the owner opens it, the thread grows with no new turn
    await feed(page, "tool_call", { id: "c1", name: "bash", args: { command: "free -m" }, kind: "read", step: 1 });
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of free -m`).join("\n");
    await feed(page, "tool_result", { id: "c1", name: "bash", ok: true, ref: null, size: lines.length, preview: lines });
    const fold = page.locator("details", { has: page.locator("summary", { hasText: "used a tool: bash" }) }).last();
    await expect(fold).toBeAttached();
    await atEnd(page, "the tool came");
    await fold.locator("summary").first().evaluate((el) => (el as HTMLElement).click());
    await expect(fold).toHaveAttribute("open", "");
    await atEnd(page, "the tool's box opened");
    for (let i = 8; i < 14; i++) {
      await streamChunk(page, i);
      await atEnd(page, `chunk ${i + 1}`);
    }

    // scrolled up during the answer: it stays where it was put while the answer goes on, and the jump is offered
    await wheelUp(page, height);
    await expect.poll(async () => (await where(page)).gap, { message: "scrolled up" }).toBeGreaterThan(300);
    await expect(jump).toBeVisible();
    // the wheel may still be settling
    const put = await settled(page);
    for (let i = 14; i < 18; i++) {
      await streamChunk(page, i);
      const now = await where(page);
      expect(Math.abs(now.top - put.top), `chunk ${i + 1}: the thread stays where the owner put it`).toBeLessThanOrEqual(1);
    }

    // the jump: to the end, and it follows again; the button gone, the focus is in the composer
    await jump.click();
    await atEnd(page, "after the jump");
    await expect(jump).toBeHidden();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeFocused();
    for (let i = 18; i < 21; i++) {
      await streamChunk(page, i);
      await atEnd(page, `after the jump, chunk ${i + 1}`);
    }

    // the answer done, the page reads the stored conversation again: it takes the streamed one's place, and the thread
    // stays at its end
    await answerDone(page);
    await atEnd(page, "the answer done, the stored conversation read again");
  });
}

for (const { width, height } of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
]) {
  test(`Chat at ${width}: a question sent while scrolled up follows its answer from the end`, async ({ page }) => {
    await feeding(page);
    await page.setViewportSize({ width, height });
    await page.goto("/#/chat/s-disk");
    await expect(page.locator(".fd-msg").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await atEnd(page, "opened");
    // the owner scrolls up to read, then sends a question
    await wheelUp(page, height);
    await expect.poll(async () => (await where(page)).gap, { message: "scrolled up" }).toBeGreaterThan(20);
    await settled(page);
    await page.getByRole("textbox", { name: "Message" }).fill("and the memory?");
    await page.getByRole("textbox", { name: "Message" }).press("Enter");
    await expect(page.locator(".fd-msg").filter({ hasText: "and the memory?" })).toBeAttached();
    await atEnd(page, "the question sent");
    await feed(page, "session", { session_id: "s-disk" });
    for (let i = 0; i < 6; i++) {
      await streamChunk(page, i);
      await atEnd(page, `chunk ${i + 1}`);
    }
    await expect(page.getByRole("button", { name: "jump to latest" }), "following, no jump is offered").toBeHidden();
    await answerDone(page);
    await atEnd(page, "the answer done");
  });
}

test("Chat at 1280: a conversation a little taller than its thread opens at its end, the page head full all the way", async ({ page }) => {
  // the example conversation is 54px taller than the thread at 1280x800, less than the head's shrink: the head stays full
  // (src/kit/README.md, PageHeader). It did not on the first scroll of the page, the one that took the thread to its end:
  // the head turned compact for a frame, the thread grew 10px taller and the browser set its scroll back to the new end;
  // the head full again, the thread was 13px short of its end, and nothing saw it (its size was what it had been).
  // The height of the thread at each of its scrolls, seen before any listener of the page's own can change it.
  await page.addInitScript(() => {
    const seen: number[] = [];
    (window as unknown as { seen: number[] }).seen = seen;
    window.addEventListener(
      "scroll",
      (e) => {
        const el = e.target as Element;
        if (el instanceof HTMLElement && el.matches(".fd-pane-thread > .fd-pane-scroll")) seen.push(el.clientHeight);
      },
      true,
    );
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#/chat/s-disk");
  await expect(page.locator(".fd-msg").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  const range = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>(".fd-pane-thread > .fd-pane-scroll")!;
    return el.scrollHeight - el.clientHeight;
  });
  expect(range, "the conversation is a little taller than its thread").toBeGreaterThan(4);
  expect(range, "less than the head's shrink").toBeLessThan(64);
  await atEnd(page, "opened");
  const heights = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  const now = await page.locator(".fd-pane-thread > .fd-pane-scroll").evaluate((el) => el.clientHeight);
  expect(heights.length, "the thread was scrolled to its end").toBeGreaterThan(0);
  expect(heights, "the thread kept its height at every scroll: the head never turned compact").toEqual(heights.map(() => now));
  await expect(page.locator("header.fd-head-sticky")).toHaveClass(/fd-head-still/);
});
