// Settings: what is left to tune by hand sits in an Advanced group (the main, worker and decision model, Chat, Jobs): every field of
// it is whole inside the group, and nothing scrolls sideways, at the width of each project.
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";

const GROUPS = [
  { name: "main model", hash: "#/settings/llm", labels: [/^no progress for \(minutes\)/, /^timeout/, /^max retries/, /^structured output/, /^extra body/] },
  { name: "worker model", hash: "#/settings/worker", labels: [/^no progress for \(minutes\)/, /^timeout/, /^max retries/, /^structured output/, /^extra body/] },
  { name: "decision model", hash: "#/settings/decision", labels: [/^no progress for \(minutes\)/, /^timeout/, /^max retries/, /^structured output/, /^extra body/] },
  { name: "chat", hash: "#/settings/chat", labels: [/^command timeout/] },
  { name: "jobs", hash: "#/settings/jobs", labels: [/^max steps/] },
];

for (const { name, hash, labels } of GROUPS) {
  test(`${name}: the Advanced group holds its fields and they fit it`, async ({ page }) => {
    await page.goto(`/${hash}`);
    const advanced = page.getByRole("region", { name: "Advanced" });
    await expect(advanced).toBeVisible();
    await expect(page.getByRole("region", { name: "Requests" })).toHaveCount(0);
    const group = await advanced.boundingBox();
    for (const label of labels) {
      const field = advanced.getByLabel(label).first();
      await expect(field).toBeVisible();
      const box = await field.boundingBox();
      expect(box!.x, String(label)).toBeGreaterThanOrEqual(group!.x - 1);
      expect(box!.x + box!.width, String(label)).toBeLessThanOrEqual(group!.x + group!.width + 1);
    }
    await expectNoSidewaysScroll(page);
  });
}
