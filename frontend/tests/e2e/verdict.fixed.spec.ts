// The same Verdict check on a 2000 px wide window (the width of the owner's screenshot).
import { test } from "./fixtures";
import { checkVerdict, verdictRoutes } from "./verdict-support";

test("the verdict table at 2000 px", async ({ page, network }, info) => {
  await page.setViewportSize({ width: 2000, height: 1100 });
  network.use(...verdictRoutes());
  await checkVerdict(page, `wide-2000-${info.project.name.replace("fixed-width-", "")}`);
});
