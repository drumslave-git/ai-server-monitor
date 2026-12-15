// The Playwright `test` of the layout checks: every page starts with the shared MSW handlers answering
// the API (the same ones the Vitest tests use), so no spec talks to a real server.
import { defineNetworkFixture, type NetworkFixture } from "@msw/playwright";
import { expect, test as base, type BrowserContext, type Locator, type Page } from "@playwright/test";
import type { AnyHandler } from "msw";
import { handlers } from "../mocks/handlers";

/** Closes the context's pages, each after its fetch was made one that asks nothing and it has left the app for
 *  about:blank. Playwright no longer hands a page's asks to the handlers once its close was called, and Chromium sends them
 *  on when the page goes: an ask the app made as the test ended (the page its last click or hash opened loads its data)
 *  reached the preview's proxy then, which has no server behind it. Leaving the app first ends those while the handlers
 *  still answer them. An ask the app starts in the moment it leaves (a poll that fires then) Chromium tells Playwright of
 *  with no network id, and Playwright sends it on without a route: with fetch asking nothing the app starts none (its
 *  other asks are its two streams, opened as a page mounts, not as it leaves). Offline mode and Chromium's switch that
 *  stops a page's scripts were tried for these: neither keeps every one from the server. */
export async function closePages(context: BrowserContext) {
  for (const page of context.pages()) {
    await page.evaluate(() => {
      window.fetch = () => new Promise<Response>(() => {});
    });
    await page.goto("about:blank");
    await page.close();
  }
}

export const test = base.extend<{ handlers: AnyHandler[]; network: NetworkFixture }>({
  handlers: [handlers, { option: true }],
  network: [
    async ({ context, handlers }, use) => {
      // the pages' clock stands at the instant the mocks count from (MOCK_NOW, playwright.config.ts); timers still run
      await context.clock.setFixedTime(Number(process.env.MOCK_NOW));
      const network = defineNetworkFixture({ context, handlers });
      await network.enable();
      await use(network);
      // the pages go before the handlers do: a page left open still asks (the rail's hardware and automation, a job's runs)
      // and, the handlers gone, its asks reached the preview's proxy, which has no server behind it (a proxy error each)
      await closePages(context);
      await network.disable();
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";

/** The event stream of a server that is up, for a page's pictures: the rail's lamp is on and it says "live". The shared
 *  handlers answer the stream once and end it, as a server that went away, so the rail says "reconnecting". The page
 *  opens one EventSource, which is all it needs. Call it before the page is loaded. */
export const liveStream = (page: Page) =>
  page.addInitScript(() => {
    class OpenStream {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      addEventListener() {}
      close() {}
    }
    (window as unknown as { EventSource: unknown }).EventSource = OpenStream;
  });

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

/** Shows `target`, one of a page head's buttons: on a phone two or more of them stand in the menu the head's "more actions"
 *  button opens, which is opened when `target` is hidden. It first waits for one of the two to show, as showInHead. */
export async function headAction(target: Locator) {
  const more = target.page().getByRole("button", { name: "more actions" });
  await expect(target.or(more).filter({ visible: true }).first()).toBeVisible();
  if (!(await target.isVisible())) await more.first().click();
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
