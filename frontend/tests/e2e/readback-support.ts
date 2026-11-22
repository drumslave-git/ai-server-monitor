// What the model forms of Settings show of the loaded context, shared by the readback specs.
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { http, HttpResponse, type AnyHandler } from "msw";
import { modelInfoLlamaServer, modelInfoOllamaIdle, modelInfoOllamaVariant, modelInfoUnavailable } from "../mocks/fixtures/settings";
import { expectNoSidewaysScroll } from "./polish-support";

/** Each state of the read-back line: where it is shown, what the model's backend answers, and the line. */
export const READBACKS = [
  { name: "main model, Ollama loaded through a variant", hash: "#/settings/llm", info: modelInfoOllamaVariant, line: "Loaded context: 8,192 tokens (variant test-main-asm)" },
  { name: "main model, Ollama not loaded", hash: "#/settings/llm", info: modelInfoOllamaIdle, line: "Not loaded now · Model's trained maximum: 32,768 tokens" },
  { name: "main model, Ollama not loaded: the window is assumed", hash: "#/settings/llm", info: modelInfoOllamaIdle, line: "Context unknown; compaction assumes 200,000 tokens. Set Context size (num_ctx) to change it." },
  { name: "worker model, a backend that says nothing: the window is assumed", hash: "#/settings/worker", info: modelInfoUnavailable, line: "Context unknown; compaction assumes 200,000 tokens. Set Context size (num_ctx) to change it." },
  { name: "decision model, Ollama loaded through a variant", hash: "#/settings/decision", info: modelInfoOllamaVariant, line: "Loaded context: 8,192 tokens (variant test-main-asm)" },
  { name: "worker model, llama-server", hash: "#/settings/worker", info: modelInfoLlamaServer, line: "Loaded by llama-server (read-only): 16,384 tokens" },
] as const;

export const answer = (info: (typeof READBACKS)[number]["info"]): AnyHandler => http.post("/api/settings/llm-model-info", () => HttpResponse.json(info));

/** The line and the two fields above it are whole inside the Output group, and nothing scrolls sideways. */
export async function expectReadbackFits(page: Page, line: string) {
  const output = page.getByRole("region", { name: "Output" });
  const text = output.getByText(line, { exact: true });
  await expect(text).toBeVisible();
  const [group, box] = await Promise.all([output.boundingBox(), text.boundingBox()]);
  expect(box!.x).toBeGreaterThanOrEqual(group!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(group!.x + group!.width + 1);
  for (const label of [/^context size \(num_ctx\)/, /^draft tokens \(draft_num_predict\)/]) {
    const field = output.getByLabel(label);
    await expect(field).toBeVisible();
    const fieldBox = await field.boundingBox();
    expect(fieldBox!.x + fieldBox!.width).toBeLessThanOrEqual(group!.x + group!.width + 1);
  }
  await expectNoSidewaysScroll(page);
}
