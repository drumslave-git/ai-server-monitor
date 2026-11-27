// The list of LLM calls in a 1400x900 window: the token column's header stands on one or two lines (so the header row is short)
// and "retry 2" stays on one line. A fixed-size spec: it sets its own window, so it runs in the two fixed-width projects only.
// With SHOT_DIR set a shot of each state is kept.
import { http, HttpResponse } from "msw";
import { callList, defaultCalls, makeCall } from "../mocks/fixtures/logs";
import { expect, test } from "./fixtures";

test("at 1400x900 the LLM calls header row is short and 'retry 2' stays on one line", async ({ page, network }, info) => {
  network.use(http.get("/api/logs/llm", () => HttpResponse.json(callList([...defaultCalls(), makeCall({ id: 40, attempt: 2, purpose: "chat" })]))));
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/#/logs/llm");
  const retry = page.getByRole("link", { name: "retry 2" }).first();
  await expect(retry).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const head = (await page.locator("thead tr").first().boundingBox())!;
  expect(head.height, "the header row is taller than two lines").toBeLessThanOrEqual(2 * 26 + 20);
  const lines = await retry.evaluate((a) => new Set([...a.getClientRects()].map((r) => Math.round(r.top))).size);
  expect(lines, "retry 2 is broken over two lines").toBe(1);
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/llm-calls-1400-${info.project.name}.png` });
});
