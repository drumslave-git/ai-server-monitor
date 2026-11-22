// Settings → Decision model: the card with no model (the worker makes the calls) and with a model, at the width of each
// project: the note about what an empty field means, the groups, the test result and the read-back line fit the pane, and
// nothing scrolls sideways.
import { http, HttpResponse } from "msw";
import { llmTestOk, makeSettingsDoc, modelInfoOllamaVariant } from "../mocks/fixtures/settings";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const NOTE = "Empty base URL and API key = the worker model's. Empty model = the worker model makes these calls (domain selection, read/write marks, classification).";
const filled = () =>
  makeSettingsDoc((doc) => {
    Object.assign(doc.values.decision as Record<string, unknown>, { model: "test-decision", context_size: 2048, draft_tokens: 4, temperature: 0 });
  });

async function expectWholeInGroups(page: import("@playwright/test").Page) {
  for (const name of ["Connection", "Output", "Sampling", "Advanced"]) {
    const group = page.getByRole("region", { name });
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

test("with no model: the note, the groups and the read-back line fit", async ({ page }) => {
  await page.goto("/#/settings/decision");
  await expect(page.getByRole("heading", { name: "Decision model" })).toBeVisible();
  const connection = page.getByRole("region", { name: "Connection" });
  const note = connection.getByText(NOTE, { exact: true });
  await expect(note).toBeVisible();
  const [group, box] = await Promise.all([connection.boundingBox(), note.boundingBox()]);
  expect(box!.x + box!.width).toBeLessThanOrEqual(group!.x + group!.width + 1);
  await expect(page.getByLabel(/^base url/)).toHaveAttribute("placeholder", "worker model's endpoint");
  await expectWholeInGroups(page);
  await expectNoSidewaysScroll(page);
});

test("with a model: the fields, the loaded-context line and a long test result fit", async ({ page, network }) => {
  const long = `${"the endpoint answered slowly and the structured answer came back late, ".repeat(6)}end`;
  network.use(
    http.get("/api/settings", () => HttpResponse.json(filled())),
    http.post("/api/settings/llm-model-info", () => HttpResponse.json(modelInfoOllamaVariant)),
    http.post("/api/settings/test-llm", () => HttpResponse.json({ ...llmTestOk, tool_call: false, reply: long })),
  );
  await page.goto("/#/settings/decision");
  await expect(page.getByLabel(/^model/).first()).toHaveValue("test-decision");
  await expect(page.getByLabel(/^context size \(num_ctx\)/)).toHaveValue("2048");
  await expect(page.getByText("Loaded context: 8,192 tokens (variant test-main-asm)", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "test connection" }).click();
  await expect(page.getByText(/^Model replied/)).toBeVisible();
  await expectWholeInGroups(page);
  await expectNoSidewaysScroll(page);
});
