// The Verdict table of a benchmark run: status words never break and the progress line has room, at every width.
import { test } from "./fixtures";
import { checkVerdict, verdictRoutes } from "./verdict-support";

test("the verdict table keeps its status words whole and its rows short", async ({ page, network }, info) => {
  network.use(...verdictRoutes());
  await checkVerdict(page, info.project.name);
});
