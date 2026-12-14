// The connection tests sit by the fields they test (Settings → Main model, Benchmarks' judge, MCP servers, Outputs), in real Chromium
// at the width of each project: a model's and the Telegram bot's test is the Test connection panel, a part of the form's
// columns right after the group it tests (at these widths one column: right under that group and above the next one); an MCP server's tests stay inside its Connection group (and
// the card), under the last field. Their buttons and result stay inside their place, and nothing pushes the page sideways.
import { http, HttpResponse } from "msw";
import { llmTestOk, llmTestSteps, makeSettingsDoc, mcpTestSteps, testStream } from "../mocks/fixtures/settings";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";
import type { Locator, Page } from "@playwright/test";

const TOOLS = [
  { name: "list_things", title: null, description: "List the things.", read_only: true },
  { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
];
const loadTools = () => http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: true, message: "Connected: 2 tools.", details: { tools: TOOLS } }));
const oauth = (connected: boolean) => [
  http.get("/api/settings", () =>
    HttpResponse.json(
      makeSettingsDoc((doc) => {
        ((doc.values.mcp as Record<string, unknown>).servers as Record<string, unknown>[])[1].auth = "oauth";
      }),
    ),
  ),
  http.get("/api/mcp/oauth", () => HttpResponse.json([{ name: "second-server", connected, error: null }])),
];

/** `what` is whole inside `box` and inside the window. */
async function expectInside(page: Page, box: Locator, what: Locator) {
  await what.scrollIntoViewIfNeeded();
  const [b, w] = await Promise.all([box.boundingBox(), what.boundingBox()]);
  const width = page.viewportSize()!.width;
  expect(w!.x, "starts inside").toBeGreaterThanOrEqual(b!.x - 1);
  expect(w!.x + w!.width, "ends inside").toBeLessThanOrEqual(b!.x + b!.width + 1);
  expect(w!.x + w!.width, "ends inside the window").toBeLessThanOrEqual(width);
}

/** `upper` ends above where `lower` starts. */
async function expectAbove(upper: Locator, lower: Locator) {
  const [u, l] = await Promise.all([upper.boundingBox(), lower.boundingBox()]);
  expect(u!.y + u!.height, "is above").toBeLessThanOrEqual(l!.y + 1);
}

test.describe("Settings, connection tests under their fields", () => {
  test("model: the Test connection panel stands right under the Connection group, above Output, its result inside it", async ({ page }) => {
    await page.goto("/#/settings/llm");
    const group = page.getByRole("region", { name: "Connection", exact: true });
    const assist = page.getByRole("region", { name: "Test connection" });
    const button = assist.getByRole("button", { name: "test connection" });
    await expect(button).toBeVisible();
    await expect(group.getByRole("button", { name: "test connection" })).toHaveCount(0);
    await expectAbove(group, assist);
    await expectAbove(assist, page.getByRole("region", { name: "Output and limits", exact: true }));
    await button.click();
    const result = assist.getByText(/^Model replied/);
    await expect(result).toBeVisible();
    await expectAbove(button, result);
    await expectInside(page, assist, button);
    await expectInside(page, assist, result);
    await expectNoSidewaysScroll(page);
  });

  test("judge: the Test connection panel stands right under the Judge group, above the Fit group, its result inside it", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => HttpResponse.json({ ok: true, reply: "check-ab12cd", latency_s: 0.4, tool_call: false, structured_output: { ok: true, text: "Structured answer OK." } })));
    await page.goto("/#/settings/benchmark");
    const group = page.getByRole("region", { name: "Judge" });
    const assist = page.getByRole("region", { name: "Test connection" });
    const button = assist.getByRole("button", { name: "test connection" });
    await expect(button).toBeVisible();
    await expectAbove(group, assist);
    await expectAbove(assist, page.getByRole("region", { name: "Fit" }));
    await button.click();
    const result = assist.getByText(/^Model replied/);
    await expect(result).toBeVisible();
    await expect(assist.getByText("Structured answer OK.")).toBeVisible();
    await expectAbove(button, result);
    await expectInside(page, assist, button);
    await expectInside(page, assist, result);
    await expectNoSidewaysScroll(page);
  });

  test("judge: a failed test says so inside the Test connection panel", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => HttpResponse.json({ ok: false, error: "The endpoint has no model named 'test-judge'." })));
    await page.goto("/#/settings/benchmark");
    const assist = page.getByRole("region", { name: "Test connection" });
    await assist.getByRole("button", { name: "test connection" }).click();
    const result = assist.getByText("The endpoint has no model named 'test-judge'.");
    await expect(result).toBeVisible();
    await expectInside(page, assist, result);
    await expectNoSidewaysScroll(page);
  });

  test("telegram: the Test connection panel stands right under the Telegram group, above Messages, both tests and the result inside it", async ({ page, network }) => {
    network.use(http.post("/api/settings/test/telegram", () => HttpResponse.json({ ok: true, message: "Bot is reachable.", details: {} })));
    await page.goto("/#/settings/outputs");
    const group = page.getByRole("region", { name: "Telegram", exact: true });
    const assist = page.getByRole("region", { name: "Test connection" });
    const test_ = assist.getByRole("button", { name: "test connection" });
    const send = assist.getByRole("button", { name: "send test message" });
    await expect(test_).toBeVisible();
    await expect(send).toBeVisible();
    await expect(group.getByRole("button", { name: /test/ })).toHaveCount(0);
    await expectAbove(group, assist);
    await expectAbove(assist, page.getByRole("region", { name: "Messages" }));
    await expectInside(page, assist, test_);
    await expectInside(page, assist, send);
    await send.click();
    const result = assist.getByText("Bot is reachable.");
    await expect(result).toBeVisible();
    await expectInside(page, assist, result);
    await expectAbove(send, result);
    await expectNoSidewaysScroll(page);
  });

  test("mcp, token: load tools ends the Connection group; the tools are chosen in the Tools group under it", async ({ page, network }) => {
    network.use(loadTools());
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-panel-focus");
    const connection = card.getByRole("region", { name: "Connection", exact: true });
    const tools = card.getByRole("region", { name: "Tools" });
    const load = connection.getByRole("button", { name: "load tools" });
    await expect(load).toBeVisible();
    await expect(connection.getByRole("button", { name: "connect", exact: true })).toHaveCount(0);
    await expectAbove(connection.getByLabel(/^url/i), load);
    await expectInside(page, card, load);
    await load.click();
    await expect(connection.getByText("Connected: 2 tools.")).toBeVisible();
    const reload = connection.getByRole("button", { name: "reload tools" });
    await expect(reload).toBeVisible();
    const picker = tools.getByRole("switch", { name: "Use list_things" });
    await expect(picker).toBeVisible();
    await expectAbove(reload, tools.locator("h3"));
    await expectInside(page, card, picker);
    await expectNoSidewaysScroll(page);
  });

  for (const connected of [false, true]) {
    test(`mcp, oauth ${connected ? "connected" : "not connected"}: the sign-in and load tools are in one action row of the Connection group`, async ({ page, network }) => {
      network.use(...oauth(connected), loadTools());
      await page.goto("/#/settings/mcp/second-server");
      const card = page.locator(".fd-panel-focus");
      const connection = card.getByRole("region", { name: "Connection", exact: true });
      const load = connection.getByRole("button", { name: "load tools" });
      const sign = connection.getByRole("button", { name: connected ? "disconnect" : "connect", exact: true });
      await expect(connection.getByText(connected ? "connected" : "not connected", { exact: true })).toBeVisible();
      await expect(sign).toBeVisible();
      await expect(load).toBeVisible();
      await expectInside(page, card, sign);
      await expectInside(page, card, load);
      // both buttons come after the last field of the group
      await expectAbove(connection.getByLabel(/^url/i), sign);
      await expectAbove(connection.getByLabel(/^url/i), load);
      await expectNoSidewaysScroll(page);
      await load.click();
      await expect(connection.getByRole("button", { name: "reload tools" })).toBeVisible();
      await expect(card.getByRole("region", { name: "Tools" }).getByRole("switch", { name: "Use list_things" })).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  }
});

// While a test runs, the line under its buttons names the step it is on; its log keeps every step under the result.
const LONG_STEP = "POST https://grafana-mcp.home.internal.example:8443/mcp/v1/streamable/session/0123456789abcdef0123456789abcdef (tools/list): HTTP 200 OK in 1830 ms";
const logOf = (group: Locator) => group.locator("details").filter({ has: group.page().locator("summary", { hasText: /^log/ }) });

/** `what` starts where `start` starts, at the left. */
async function expectSameLeft(start: Locator, what: Locator) {
  const [a, b] = await Promise.all([start.boundingBox(), what.boundingBox()]);
  expect(Math.abs(a!.x - b!.x), "starts at the same left edge").toBeLessThanOrEqual(1);
}

test.describe("Settings, the log of a test", () => {
  test("model: the log is under the result in the Test connection panel, flush with the buttons, its long lines wrapped", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => testStream([...llmTestSteps, { t: 2.2, text: LONG_STEP }], { done: llmTestOk })));
    await page.goto("/#/settings/llm");
    const group = page.getByRole("region", { name: "Test connection" });
    const button = group.getByRole("button", { name: "test connection" });
    await button.click();
    const result = group.getByText(/^Model replied/);
    await expect(result).toBeVisible();
    const log = logOf(group);
    await expect(log.getByText("6 steps")).toBeVisible();
    const lines = log.locator("pre");
    await expect(lines).toContainText("+1.4 s The model called bash");
    await expect(lines).toContainText(LONG_STEP);
    await expectAbove(result, log);
    await expectSameLeft(button, log);
    await expectInside(page, group, log);
    await expectInside(page, group, lines);
    // a long line wraps: the log never scrolls sideways
    expect(await lines.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "no sideways scroll in the log").toBe(true);
    // every step shows whole, at every width: the log has no scroll of its own (on a phone its wrapped lines ran past ten
    // lines, and the box showed three of the steps and the top of the next line under them)
    expect(await lines.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), "the log does not scroll inside the page").toBe(true);
    // closed, it is one line under the result
    await log.locator("summary").click();
    await expect(lines).toBeHidden();
    await expectInside(page, group, log);
    await expectNoSidewaysScroll(page);
  });

  test("model: a log of short lines is as wide as its place, not as its longest line (lane 6 shots: at 3440 it stood half the width of the panel)", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => testStream([llmTestSteps[0]], { done: llmTestOk })));
    await page.goto("/#/settings/llm");
    const group = page.getByRole("region", { name: "Test connection" });
    await group.getByRole("button", { name: "test connection" }).click();
    await expect(group.getByText(/^Model replied/)).toBeVisible();
    const log = logOf(group);
    const lines = log.locator("pre");
    await expect(lines).toContainText(llmTestSteps[0].text);
    const [box, place] = await Promise.all([lines.boundingBox(), log.boundingBox()]);
    expect(Math.abs(box!.width - place!.width), "the log is as wide as its place").toBeLessThanOrEqual(1);
    await expectInside(page, group, lines);
  });

  test("model: while it runs, its step is beside testing… where it fits and on a full line under it on a phone", async ({ page }) => {
    // a stream that sends two steps and never ends (MSW answers with a whole body, so the page's fetch sends this one)
    await page.addInitScript((step) => {
      const fetch0 = window.fetch;
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (new URL(url, location.href).pathname !== "/api/settings/test-llm") return fetch0(input, init);
        const frame = (t: number, text: string) => `event: log\ndata: ${JSON.stringify({ t, text })}\n\n`;
        const body = new ReadableStream({
          start: (c) => c.enqueue(new TextEncoder().encode(frame(0.1, "Asking the model") + frame(0.4, step))),
        });
        return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
      };
    }, LONG_STEP);
    await page.goto("/#/settings/llm");
    const group = page.getByRole("region", { name: "Test connection" });
    await group.getByRole("button", { name: "test connection" }).click();
    const step = group.locator(".fd-testline-step");
    await expect(step).toHaveText(LONG_STEP);
    const words = group.locator(".fd-status", { hasText: "testing…" });
    await expectInside(page, group, step);
    const [w, s] = await Promise.all([words.boundingBox(), step.boundingBox()]);
    if (page.viewportSize()!.width < 600) {
      expect(s!.y, "under testing…").toBeGreaterThanOrEqual(w!.y + w!.height);
      await expectSameLeft(words, step);
    } else {
      expect(s!.x, "beside testing…").toBeGreaterThan(w!.x + w!.width);
      expect(s!.y, "on its line").toBeLessThan(w!.y + w!.height);
    }
    await expectNoSidewaysScroll(page);
  });

  test("mcp: before load tools the Tools group says how many are on, with no typed tool fields", async ({ page }) => {
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-panel-focus");
    const tools = card.getByRole("region", { name: "Tools" });
    const summary = tools.getByText("1 tool on", { exact: true });
    await expect(summary).toBeVisible();
    await expect(tools.getByLabel(/^tool filter/i)).toHaveCount(0);
    await expect(tools.getByLabel(/^tool overrides/i)).toHaveCount(0);
    await expect(tools.getByRole("radiogroup", { name: "Default policy" })).toBeVisible();
    await expectInside(page, card, summary);
    await expectInside(page, card, tools.getByText(/Load tools to see and change them\.$/));
    await expectNoSidewaysScroll(page);
  });

  test("mcp: load tools keeps its log under the result, in the Connection group, above the Tools group", async ({ page }) => {
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-panel-focus");
    const connection = card.getByRole("region", { name: "Connection", exact: true });
    const tools = card.getByRole("region", { name: "Tools" });
    await connection.getByRole("button", { name: "load tools" }).click();
    const result = connection.getByText("Connected: 2 tools.");
    await expect(result).toBeVisible();
    const log = logOf(connection);
    await expect(log.getByText(`${mcpTestSteps.length} steps`)).toBeVisible();
    await expectAbove(result, log);
    await expectAbove(log, tools.locator("h3"));
    await expectSameLeft(connection.getByRole("button", { name: "reload tools" }), log);
    await expectInside(page, card, log);
    // the picker took the place of the line that counted the tools
    await expect(tools.getByText("1 tool on", { exact: true })).toHaveCount(0);
    await expect(tools.getByRole("switch", { name: "Use list_things" })).toBeVisible();
    await expectNoSidewaysScroll(page);
  });

  test("mcp: a load that fails keeps its log beside the error", async ({ page, network }) => {
    network.use(
      http.post("/api/settings/test/mcp", () =>
        testStream(mcpTestSteps.slice(0, 2), { done: { ok: false, message: "Connection refused: mcp.example:8080.", details: {} } }),
      ),
    );
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-panel-focus");
    const connection = card.getByRole("region", { name: "Connection", exact: true });
    await connection.getByRole("button", { name: "load tools" }).click();
    const error = connection.getByText("Connection refused: mcp.example:8080.");
    await expect(error).toBeVisible();
    const log = logOf(connection);
    await expect(log.getByText("2 steps")).toBeVisible();
    await expectAbove(error, log);
    await expectInside(page, card, log);
    await expectNoSidewaysScroll(page);
  });
});
