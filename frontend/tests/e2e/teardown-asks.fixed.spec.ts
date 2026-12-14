// The network fixture closes a test's pages before its handlers go, and no ask of theirs may get past the handlers then:
// an ask the app makes as the test ends (the page a test's last click or hash opens loads its data) went to the preview's
// proxy instead, which has no server behind it (a proxy error each, K22).
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { defineNetworkFixture } from "@msw/playwright";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { http, HttpResponse } from "msw";
import { handlers } from "../mocks/handlers";
import { closePages } from "./fixtures";

/** The asks that reach a server when a page of the app, with handlers that answer them (as the shared fixture's do),
 *  is set asking by `ask` and then taken away as the fixture's teardown takes a test's pages. */
async function askedPastTheHandlers(browser: Browser, baseURL: string | undefined, ask: (page: Page, probe: string) => Promise<unknown>) {
  const reached: string[] = [];
  const server = createServer((req, res) => {
    reached.push(req.url ?? "");
    res.writeHead(204, { "access-control-allow-origin": "*" }).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const probe = `http://127.0.0.1:${(server.address() as AddressInfo).port}/probe`;
  const context = await browser.newContext({ baseURL });
  const network = defineNetworkFixture({ context, handlers: [http.get(probe, () => new HttpResponse(null, { status: 204 })), ...handlers] });
  await network.enable();
  const page = await context.newPage();
  await page.goto("/#/settings");
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await ask(page, probe);
  await closePages(context);
  await network.disable();
  await context.close();
  await new Promise<void>((done) => server.close(() => done()));
  return reached;
}

test("the asks of a page still asking as its test ends are answered by the handlers, never sent on to a server", async ({ browser, baseURL }) => {
  // a page still asking when its test ends (as the app's polls and the loads of a page just opened): it asks until it goes
  const reached = await askedPastTheHandlers(browser, baseURL, (page, probe) =>
    page.evaluate((url) => {
      let n = 0;
      setInterval(() => void fetch(`${url}?n=${n++}`, { mode: "no-cors" }), 1);
    }, probe),
  );
  expect(reached).toEqual([]);
});

test("an ask a page starts as it leaves never reaches a server either", async ({ browser, baseURL }) => {
  // as the app's polls that fire in the moment the page goes: Chromium tells Playwright of such an ask with no network id,
  // and Playwright sends it on without a route, so no handler sees it. The page asks as it leaves (pagehide): once kept
  // alive past the page (keepalive, sent by the browser after the page is gone) and once as a poll asks.
  const reached = await askedPastTheHandlers(browser, baseURL, (page, probe) =>
    page.evaluate((url) => {
      addEventListener("pagehide", () => {
        void fetch(`${url}?on=pagehide&keepalive`, { mode: "no-cors", keepalive: true });
        void fetch(`${url}?on=pagehide`, { mode: "no-cors" });
      });
    }, probe),
  );
  expect(reached).toEqual([]);
});
