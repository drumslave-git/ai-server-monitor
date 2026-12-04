// Pictures of the check pages at 1400 and 390 px, taken only when SHOT_DIR is set: every state of checks-support.ts, one project per colour scheme.
import { expect, test } from "./fixtures";
import { STATES } from "./checks-support";

const DIR = process.env.SHOT_DIR;
test.skip(!DIR, "set SHOT_DIR to take the pictures");

const SIZES = [
  { name: "1400", width: 1400, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const { name: size, width, height } of SIZES) {
  test.describe(`at ${size}`, () => {
    test.use({ viewport: { width, height } });
    for (const { name, run } of STATES) {
      test(name, async ({ page }, info) => {
        await run(page);
        const scheme = info.project.name.endsWith("light") ? "light" : "dark";
        await page.screenshot({ path: `${DIR}/${name}-${size}-${scheme}.png`, animations: "disabled" });
        expect(true).toBe(true);
      });
    }
  });
}
