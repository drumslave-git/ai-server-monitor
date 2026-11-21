// The same read-back states on the narrowest phone (320 px; the six width projects ignore *.fixed.spec.ts).
import { expect, test } from "./fixtures";
import { answer, expectReadbackFits, READBACKS } from "./readback-support";

test.use({ viewport: { width: 320, height: 640 } });

for (const { name, hash, info, line } of READBACKS) {
  test(`320 px, ${name}: the fields and the read-back line fit the Output group`, async ({ page, network }) => {
    network.use(answer(info));
    await page.goto(`/${hash}`);
    await expect(page.getByRole("region", { name: "Output" })).toBeVisible();
    await expectReadbackFits(page, line);
  });
}
