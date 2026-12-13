// The context size the owner types: the number input of each chat pick in Benchmarks (with Required next to an empty one),
// and the Settings page when the server refuses a save for a missing size. Nothing sticks out sideways at any width, in
// both themes; with SHOT_DIR set a shot of each state is kept.
import type { Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { makeBackends, makeSetup } from "../mocks/fixtures/benchmarks";
import { makeSettingsDoc } from "../mocks/fixtures/settings";
import { expect, headAction, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const shot = async (page: Page, name: string, project: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/v1-${name}-${project}.png` });
};

const benchmarkRoutes = () => [
  http.get("/api/benchmarks/setup", () => HttpResponse.json(makeSetup())),
  http.get("/api/benchmarks/backends", () => HttpResponse.json(makeBackends())),
  http.get("/api/benchmarks/runs", () => HttpResponse.json({ items: [] })),
];

test("the benchmark pick has a context size input that stays inside the window, and Required while it is empty", async ({ page, network }, info) => {
  network.use(...benchmarkRoutes());
  await page.goto("/#/benchmarks/new");
  await page.getByRole("checkbox", { name: "test-large" }).check();
  await page.getByRole("checkbox", { name: "test-small" }).check();
  const input = page.getByLabel("context size of test-large");
  await expect(input).toBeVisible();
  await expect(page.getByText("Required")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "start run" })).toBeDisabled();
  const view = page.viewportSize()!;
  for (const el of [input, page.getByText("Required").first()]) {
    const box = (await el.boundingBox())!;
    expect(box.x, "starts inside the window").toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, "ends inside the window").toBeLessThanOrEqual(view.width);
  }
  await expectNoSidewaysScroll(page);
  await page.getByText("Required").first().scrollIntoViewIfNeeded();
  await shot(page, "bench-required", info.project.name);
  await input.fill("32768");
  await page.getByLabel("context size of test-small").fill("8192");
  await expect(page.getByText("Required")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "start run" })).toBeEnabled();
  await expectNoSidewaysScroll(page);
  await shot(page, "bench-filled", info.project.name);
});

test("a save the server refuses for the missing context size shows at the field, inside the window", async ({ page, network }, info) => {
  // the main model is test-judge, the fixture's model of gpu with no context size
  const need = "Type this model's context size (as configured on its server) in Settings → LLM servers.";
  const doc = makeSettingsDoc((d) => {
    (d.values.llm as Record<string, unknown>).model = "test-judge";
  });
  network.use(
    http.get("/api/settings", () => HttpResponse.json(doc)),
    http.put("/api/settings", () => HttpResponse.json({ detail: [{ loc: ["llm", "model"], msg: need, type: "value_error" }] }, { status: 422 })),
  );
  await page.goto("/#/settings/llm");
  await expect(page.getByRole("heading", { name: "Main model" })).toBeVisible();
  await expect(page.getByText(need)).toBeVisible();
  await expectNoSidewaysScroll(page);
  await shot(page, "settings-required", info.project.name);
  await page.getByLabel(/^max output tokens/).fill("8000");
  await (await headAction(page.getByRole("button", { name: "save" }))).click();
  await expect(page.getByText(need).first()).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.getByLabel(/^model/).first().scrollIntoViewIfNeeded();
  await shot(page, "settings-422", info.project.name);
});
