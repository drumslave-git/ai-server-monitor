// Settings → Main model / Worker model: the context size and draft tokens fields and the line that reads back what the
// backend has loaded, at the width of each project (the 320 px phone is in model-readback.fixed.spec.ts).
import { expect, test } from "./fixtures";
import { answer, expectReadbackFits, READBACKS } from "./readback-support";

for (const { name, hash, info, line } of READBACKS) {
  test(`${name}: the fields and the read-back line fit the Output group`, async ({ page, network }) => {
    network.use(answer(info));
    await page.goto(`/${hash}`);
    await expect(page.getByRole("region", { name: "Output" })).toBeVisible();
    await expectReadbackFits(page, line);
  });
}
