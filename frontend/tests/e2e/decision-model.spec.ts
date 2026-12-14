// Settings → Decision model: the card with the switch off (the worker makes the calls), on with no model and on with a
// model, at the width of each project: the note about what an empty field means, the groups and the test result fit the pane, and
// nothing scrolls sideways.
import { http, HttpResponse } from "msw";
import { llmTestOk, makeSettingsDoc } from "../mocks/fixtures/settings";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const OFF_NOTE = "Off: the worker model makes these calls, the main model when the worker is off.";
const EMPTY_NOTE = "Empty model = the worker model makes these calls (domain selection, read/write marks, classification).";
const FILLED_NOTE = "Empty server = the worker model's (the main model's when the worker is off).";
const filled = () =>
  makeSettingsDoc((doc) => {
    Object.assign(doc.values.decision as Record<string, unknown>, { enabled: true, server: "", model: "test-judge", temperature: 0 });
  });

async function expectWholeInGroups(page: import("@playwright/test").Page) {
  for (const name of ["Connection", "Output and limits", "Sampling and request"]) {
    const group = page.getByRole("region", { name, exact: true });
    await expect(group).toBeVisible();
    const box = await group.boundingBox();
    for (const control of await group.locator("input, select, textarea, button").all()) {
      if (!(await control.isVisible())) continue;
      const b = await control.boundingBox();
      expect(b!.x, `${name}: a control starts left of its group`).toBeGreaterThanOrEqual(box!.x - 1);
      expect(b!.x + b!.width, `${name}: a control ends right of its group`).toBeLessThanOrEqual(box!.x + box!.width + 1);
    }
  }
}

test("switched off (the default): the switch comes first, the note says what does the work, the groups fit", async ({ page }) => {
  await page.goto("/#/settings/decision");
  await expect(page.getByRole("heading", { name: "Decision model" })).toBeVisible();
  const connection = page.getByRole("region", { name: "Connection", exact: true });
  const toggle = connection.getByRole("switch", { name: /enabled/i });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const [first, second] = await Promise.all([toggle.boundingBox(), page.getByLabel(/^server/).boundingBox()]);
  expect(first!.y, "the switch is not below the server").toBeLessThanOrEqual(second!.y);
  await expect(connection.getByText(OFF_NOTE, { exact: true })).toBeVisible();
  await expect(connection.getByText(EMPTY_NOTE, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel(/^model/).first()).toBeEnabled();
  await expectWholeInGroups(page);
  await expectNoSidewaysScroll(page);
});

test("switched on with no model: the note, the groups fit", async ({ page }) => {
  await page.goto("/#/settings/decision");
  await expect(page.getByRole("heading", { name: "Decision model" })).toBeVisible();
  const connection = page.getByRole("region", { name: "Connection", exact: true });
  await connection.getByRole("switch", { name: /enabled/i }).click();
  await expect(connection.getByText(OFF_NOTE, { exact: true })).toHaveCount(0);
  const note = connection.getByText(EMPTY_NOTE, { exact: true });
  await expect(note).toBeVisible();
  await expect(connection.getByText(FILLED_NOTE, { exact: true })).toHaveCount(0);
  const [group, box] = await Promise.all([connection.boundingBox(), note.boundingBox()]);
  expect(box!.x + box!.width).toBeLessThanOrEqual(group!.x + group!.width + 1);
  await expect(page.getByLabel(/^server/).locator("option").first()).toHaveText("worker model's server");
  await expect(page.getByLabel(/^model/).first().locator("option").first()).toHaveText("worker model");
  await expectWholeInGroups(page);
  await expectNoSidewaysScroll(page);
});

test("with a model: the fields and a long test result fit", async ({ page, network }) => {
  const long = `${"the endpoint answered slowly and the structured answer came back late, ".repeat(6)}end`;
  network.use(
    http.get("/api/settings", () => HttpResponse.json(filled())),
    http.post("/api/settings/test-llm", () => HttpResponse.json({ ...llmTestOk, tool_call: false, reply: long })),
  );
  await page.goto("/#/settings/decision");
  await expect(page.getByLabel(/^model/).first()).toHaveValue("test-judge");
  // what the model is, as LLM servers says it, under the pickers
  await expect(page.getByText(/^test-judge on gpu: no context size/)).toBeVisible();
  const connection = page.getByRole("region", { name: "Connection", exact: true });
  await expect(connection.getByRole("switch", { name: /enabled/i })).toHaveAttribute("aria-checked", "true");
  await expect(connection.getByText(FILLED_NOTE, { exact: true })).toBeVisible();
  await expect(connection.getByText(/Empty model/)).toHaveCount(0);
  await page.getByRole("button", { name: "test connection" }).click();
  await expect(page.getByText(/^Model replied/)).toBeVisible();
  await expectWholeInGroups(page);
  await expectNoSidewaysScroll(page);
});
