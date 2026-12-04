// The Playwright `test` of the layout checks: every page starts with the shared MSW handlers answering
// the API (the same ones the Vitest tests use), so no spec talks to a real server.
import { defineNetworkFixture, type NetworkFixture } from "@msw/playwright";
import { expect, test as base, type Locator } from "@playwright/test";
import type { AnyHandler } from "msw";
import { handlers } from "../mocks/handlers";

export const test = base.extend<{ handlers: AnyHandler[]; network: NetworkFixture }>({
  handlers: [handlers, { option: true }],
  network: [
    async ({ context, handlers }, use) => {
      const network = defineNetworkFixture({ context, handlers });
      await network.enable();
      await use(network);
      await network.disable();
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";

/** Shows `target`, one of a page head's tools: on a phone and a tablet the tools fold behind the head's "filters" button,
 *  which is opened when `target` is hidden. It first waits for one of the two to show: pages load as chunks of their own,
 *  and a look taken before the page is there would open a fold that a wide window does not have. */
export async function showInHead(target: Locator) {
  const fold = target.page().getByRole("button", { name: /^filters/ });
  await expect(target.or(fold).filter({ visible: true }).first()).toBeVisible();
  if (!(await target.isVisible())) await fold.click();
  await expect(target).toBeVisible();
  return target;
}

/** Scrolls `target` to the middle of its pane for a picture, again until it is wholly in view: an editor above it may still
 *  be laying itself out and push it down after the first scroll. */
export async function centre(target: Locator) {
  await expect(async () => {
    await target.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await expect(target).toBeInViewport({ ratio: 1, timeout: 500 });
  }).toPass({ timeout: 5000 });
}
