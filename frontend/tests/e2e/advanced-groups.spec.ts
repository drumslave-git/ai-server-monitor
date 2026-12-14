// Settings: what is left to tune by hand sits in an Advanced group (Chat, Jobs) and, for the main, worker and decision model, in
// "Output and limits" and "Sampling and request" (no Advanced panel): every field of it is whole inside the group, and
// nothing scrolls sideways, at the width of each project. (A server's timeout and retries and a model's structured output
// are set in LLM servers.)
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const MODEL = [
  { group: "Output and limits", labels: [/^max output tokens/, /^reasoning effort/, /^no progress for \(minutes\)/] },
  { group: "Sampling and request", labels: [/^temperature/, /^top p/, /^top k/, /^extra body/] },
];
const GROUPS = [
  { name: "chat", hash: "#/settings/chat", group: "Advanced", labels: [/^command timeout/] },
  { name: "jobs", hash: "#/settings/jobs", group: "Advanced", labels: [/^max steps/] },
];

for (const { name, hash } of [
  { name: "main model", hash: "#/settings/llm" },
  { name: "worker model", hash: "#/settings/worker" },
  { name: "decision model", hash: "#/settings/decision" },
]) {
  test(`${name}: Output and limits and Sampling and request hold its fields and they fit; no Advanced panel`, async ({ page }) => {
    await page.goto(`/${hash}`);
    await expect(page.getByRole("region", { name: "Output and limits" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Advanced" })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Requests" })).toHaveCount(0);
    for (const { group, labels } of MODEL) {
      const region = page.getByRole("region", { name: group, exact: true });
      const bounds = await region.boundingBox();
      for (const label of labels) {
        const field = region.getByLabel(label).first();
        await expect(field).toBeVisible();
        const box = await field.boundingBox();
        expect(box!.x, `${group}: ${label}`).toBeGreaterThanOrEqual(bounds!.x - 1);
        expect(box!.x + box!.width, `${group}: ${label}`).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
      }
    }
    await expectNoSidewaysScroll(page);
  });
}

for (const { name, hash, group, labels } of GROUPS) {
  test(`${name}: the Advanced group holds its fields and they fit it`, async ({ page }) => {
    await page.goto(`/${hash}`);
    const advanced = page.getByRole("region", { name: group });
    await expect(advanced).toBeVisible();
    await expect(page.getByRole("region", { name: "Requests" })).toHaveCount(0);
    const bounds = await advanced.boundingBox();
    for (const label of labels) {
      const field = advanced.getByLabel(label).first();
      await expect(field).toBeVisible();
      const box = await field.boundingBox();
      expect(box!.x, String(label)).toBeGreaterThanOrEqual(bounds!.x - 1);
      expect(box!.x + box!.width, String(label)).toBeLessThanOrEqual(bounds!.x + bounds!.width + 1);
    }
    await expectNoSidewaysScroll(page);
  });
}
