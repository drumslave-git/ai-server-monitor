// The connection tests sit under the fields they test (Settings → Main model, Benchmarks' judge, MCP servers, Outputs), in real Chromium
// at the width of each project: the buttons and their result stay inside the Connection group (and the card), under
// the last field, above the next group, and nothing pushes the page sideways.
import { http, HttpResponse } from "msw";
import { makeSettingsDoc } from "../mocks/fixtures/settings";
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
  test("model: the test button and its result are in the Connection group, under the model field, no panel below", async ({ page }) => {
    await page.goto("/#/settings/llm");
    const group = page.getByRole("region", { name: "Connection" });
    const button = group.getByRole("button", { name: "test connection" });
    await expect(button).toBeVisible();
    await expectAbove(group.getByLabel(/^model/i).first(), button);
    await expect(page.getByText("Connection test", { exact: true })).toHaveCount(0);
    await button.click();
    const result = group.getByText(/^Model replied/);
    await expect(result).toBeVisible();
    await expectAbove(button, result);
    await expectInside(page, group, button);
    await expectInside(page, group, result);
    await expectNoSidewaysScroll(page);
  });

  test("judge: the test button and its result are in the Judge group, under the model field, above the Fit group", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => HttpResponse.json({ ok: true, reply: "check-ab12cd", latency_s: 0.4, tool_call: false, structured_output: { ok: true, text: "Structured answer OK." } })));
    await page.goto("/#/settings/benchmark");
    const group = page.getByRole("region", { name: "Judge" });
    const button = group.getByRole("button", { name: "test connection" });
    await expect(button).toBeVisible();
    await expectAbove(group.getByLabel(/^judge model/i), button);
    await expectAbove(group, page.getByRole("region", { name: "Fit" }));
    await button.click();
    const result = group.getByText(/^Model replied/);
    await expect(result).toBeVisible();
    await expect(group.getByText("Structured answer OK.")).toBeVisible();
    await expectAbove(button, result);
    await expectInside(page, group, button);
    await expectInside(page, group, result);
    await expectNoSidewaysScroll(page);
  });

  test("judge: a failed test says so inside the Judge group", async ({ page, network }) => {
    network.use(http.post("/api/settings/test-llm", () => HttpResponse.json({ ok: false, error: "The endpoint has no model named 'test-judge'." })));
    await page.goto("/#/settings/benchmark");
    const group = page.getByRole("region", { name: "Judge" });
    await group.getByRole("button", { name: "test connection" }).click();
    const result = group.getByText("The endpoint has no model named 'test-judge'.");
    await expect(result).toBeVisible();
    await expectInside(page, group, result);
    await expectNoSidewaysScroll(page);
  });

  test("telegram: the tests are in the Connection group under the token and chat ids, with their result", async ({ page, network }) => {
    network.use(http.post("/api/settings/test/telegram", () => HttpResponse.json({ ok: true, message: "Bot is reachable.", details: {} })));
    await page.goto("/#/settings/outputs");
    const group = page.getByRole("region", { name: "Connection" });
    const test_ = group.getByRole("button", { name: "test connection" });
    const send = group.getByRole("button", { name: "send test message" });
    await expect(test_).toBeVisible();
    await expect(send).toBeVisible();
    await expectAbove(group.getByLabel(/^allowed chat ids/i), test_);
    await expectAbove(group.getByLabel(/^token/i).first(), test_);
    await expectInside(page, group, test_);
    await expectInside(page, group, send);
    await send.click();
    const result = group.getByText("Bot is reachable.");
    await expect(result).toBeVisible();
    await expectInside(page, group, result);
    await expectAbove(send, result);
    await expectNoSidewaysScroll(page);
  });

  test("mcp, token: load tools ends the Connection group; the tools are chosen in the Tools group under it", async ({ page, network }) => {
    network.use(loadTools());
    await page.goto("/#/settings/mcp/test-server");
    const card = page.locator(".fd-card-focus");
    const connection = card.getByRole("region", { name: "Connection" });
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
      const card = page.locator(".fd-card-focus");
      const connection = card.getByRole("region", { name: "Connection" });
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
