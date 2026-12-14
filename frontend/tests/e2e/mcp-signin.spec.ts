// The sign-in line of an MCP server that uses OAuth (Settings → MCP servers → a card with Auth = oauth), in real Chromium at
// the width of each project: whether it fits the card, in each of its states (not connected, connected, an error).
import { http, HttpResponse } from "msw";
import { makeSettingsDoc } from "../mocks/fixtures/settings";
import { expect, test } from "./fixtures";
import { expectNoSidewaysScroll } from "./polish-support";
import type { Page } from "@playwright/test";

const ERROR = "The login at second-server has expired or was withdrawn: open Settings → MCP and press Connect again.";
/** A long URL typed over the saved http://mcp-b.test/sse and not saved. */
const EDITED = "https://home-assistant.mcp-c.test/api/mcp";

const oauthSettings = () =>
  http.get("/api/settings", () =>
    HttpResponse.json(
      makeSettingsDoc((doc) => {
        ((doc.values.mcp as Record<string, unknown>).servers as Record<string, unknown>[])[1].auth = "oauth";
      }),
    ),
  );
const states = (connected: boolean, error: string | null) =>
  http.get("/api/mcp/oauth", () => HttpResponse.json([{ name: "second-server", connected, error }]));

/** The form of the second server, open under the list of servers; the Auth choice is the one the page shows. */
async function openCard(page: Page) {
  await page.goto("/#/settings/mcp/second-server");
  await expect(page.getByRole("button", { name: "second-server", exact: true })).toHaveAttribute("aria-expanded", "true");
  const card = page.locator(".fd-panel-focus");
  await expect(card.getByRole("heading", { name: "second-server", exact: true })).toBeVisible();
  return card;
}

/** Whole inside the card and inside the window: nothing is cut off or pushed out sideways. */
async function expectInside(page: Page, card: ReturnType<Page["locator"]>, what: ReturnType<Page["locator"]>) {
  await what.scrollIntoViewIfNeeded();
  const [c, w] = await Promise.all([card.boundingBox(), what.boundingBox()]);
  const width = page.viewportSize()!.width;
  expect(w!.x, "starts inside the card").toBeGreaterThanOrEqual(c!.x - 1);
  expect(w!.x + w!.width, "ends inside the card").toBeLessThanOrEqual(c!.x + c!.width + 1);
  expect(w!.x + w!.width, "ends inside the window").toBeLessThanOrEqual(width);
}

test.describe("Settings, MCP sign-in line", () => {
  test("not connected: the status and a connect button, in the card; connect goes to the server's login", async ({ page, network }) => {
    network.use(oauthSettings(), states(false, null));
    await page.route("http://login.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>login</h1>" }));
    const card = await openCard(page);
    await expect(card.getByText("not connected")).toBeVisible();
    const connect = card.getByRole("button", { name: "connect", exact: true });
    await expect(connect).toBeVisible();
    await expect(card.getByRole("button", { name: "disconnect" })).toHaveCount(0);
    await expectInside(page, card, card.getByText("not connected"));
    await expectInside(page, card, connect);
    await expectNoSidewaysScroll(page);
    await connect.click();
    await expect(page).toHaveURL(/^http:\/\/login\.test\/authorize\?state=s1$/);
  });

  test("connected: the status and a disconnect button, in the card; disconnect forgets the login", async ({ page, network }) => {
    let connected = true;
    network.use(
      oauthSettings(),
      http.get("/api/mcp/oauth", () => HttpResponse.json([{ name: "second-server", connected, error: null }])),
      http.delete("/api/mcp/oauth/:server", () => {
        connected = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const card = await openCard(page);
    await expect(card.getByText("connected", { exact: true })).toBeVisible();
    const disconnect = card.getByRole("button", { name: "disconnect" });
    await expect(disconnect).toBeVisible();
    await expect(card.getByRole("button", { name: "connect", exact: true })).toHaveCount(0);
    await expectInside(page, card, card.getByText("connected", { exact: true }));
    await expectInside(page, card, disconnect);
    await expectNoSidewaysScroll(page);
    await disconnect.click();
    await expect(card.getByText("not connected")).toBeVisible();
    await expect(card.getByRole("button", { name: "connect", exact: true })).toBeVisible();
  });

  test("a refused login: one state, sign-in expired, the whole reason under connect again, inside the card", async ({ page, network }) => {
    network.use(oauthSettings(), states(true, ERROR));
    const card = await openCard(page);
    const line = card.getByText(ERROR);
    await expect(line).toBeVisible();
    const again = card.getByRole("button", { name: "connect again" });
    await expect(again).toBeVisible();
    await expect(card.getByText("sign-in expired")).toBeVisible();
    await expect(card.getByText("connected", { exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "disconnect" })).toHaveCount(0);
    await expectInside(page, card, again);
    await expectInside(page, card, card.getByText("sign-in expired"));
    await expectInside(page, card, line);
    const [lineBox, againBox] = await Promise.all([line.boundingBox(), again.boundingBox()]);
    expect(lineBox!.y, "the error is under the buttons").toBeGreaterThanOrEqual(againBox!.y + againBox!.height - 1);
    await expectNoSidewaysScroll(page);
  });

  test("a URL edited and not saved: url not saved and whose the saved login is, no connected and no button, inside the card", async ({ page, network }) => {
    network.use(oauthSettings(), states(true, null));
    const card = await openCard(page);
    await expect(card.getByText("connected", { exact: true })).toBeVisible();
    await card.getByRole("textbox", { name: /^url/ }).fill(EDITED);
    const status = card.getByText("url not saved");
    await expect(status).toBeVisible();
    const line = card.getByText(`The saved login of second-server is for http://mcp-b.test/sse, not ${EDITED}: save, then press Connect.`);
    await expect(line).toBeVisible();
    // nothing has failed: the row's "url not saved" is the state, the words say why (no "failed" mark beside them)
    await expect(card.getByText("failed", { exact: true })).toHaveCount(0);
    await expect(card.getByText("connected", { exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "disconnect" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "connect", exact: true })).toHaveCount(0);
    const load = card.getByRole("button", { name: "load tools" });
    await expectInside(page, card, status);
    await expectInside(page, card, load);
    await expectInside(page, card, line);
    const [lineBox, loadBox] = await Promise.all([line.boundingBox(), load.boundingBox()]);
    expect(lineBox!.y, "the words are under the buttons").toBeGreaterThanOrEqual(loadBox!.y + loadBox!.height - 1);
    await expectNoSidewaysScroll(page);
  });

  test("Load tools of a URL that is not saved: its answer is the row's sentence, shown once with one failed mark", async ({ page, network }) => {
    const words = `The saved login of second-server is for http://mcp-b.test/sse, not ${EDITED}: save, then press Connect.`;
    network.use(
      oauthSettings(),
      states(true, null),
      // the backend's answer (discovery.check_mcp_server): the sentence alone
      http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: false, message: words, details: {} })),
    );
    const card = await openCard(page);
    await expect(card.getByText("connected", { exact: true })).toBeVisible();
    await card.getByRole("textbox", { name: /^url/ }).fill(EDITED);
    await expect(card.getByText(words)).toHaveCount(1);
    await card.getByRole("button", { name: "load tools" }).click();
    await expect(card.getByText("failed", { exact: true })).toBeVisible();
    await expect(card.getByText(words)).toHaveCount(1);
    await expect(card.getByText("failed", { exact: true })).toHaveCount(1);
    await expect(card.getByText(/could not be used/)).toHaveCount(0);
    await expect(card.getByText("url not saved")).toBeVisible();
    await expectInside(page, card, card.getByText(words));
    await expectNoSidewaysScroll(page);
  });

  test("after a save of another URL: no state or button until its state is read, and an older read's error is gone", async ({ page, network }) => {
    let saved = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    network.use(
      oauthSettings(),
      http.get("/api/mcp/oauth", async () => {
        if (!saved) return HttpResponse.json({ detail: "Database is locked" }, { status: 500 });
        await gate;
        return HttpResponse.json([{ name: "second-server", connected: false, error: null }]);
      }),
      http.put("/api/settings", async ({ request }) => {
        saved = true;
        return HttpResponse.json({ values: await request.json() });
      }),
    );
    const card = await openCard(page);
    await expect(card.getByText("Could not read the sign-in state: Database is locked")).toBeVisible();
    // a state nobody read is not shown: no "not connected", no Connect
    await expect(card.getByText("not connected")).toHaveCount(0);
    await expect(card.getByRole("button", { name: "connect", exact: true })).toHaveCount(0);
    await card.getByRole("textbox", { name: /^url/ }).fill(EDITED);
    await page.getByRole("button", { name: "save", exact: true }).click();
    await expect(page.getByText("Saved and applied.")).toBeVisible();
    await expect(card.getByText(/not connected|url not saved/)).toHaveCount(0);
    await expect(card.getByText("connected", { exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "connect", exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "load tools" })).toBeVisible();
    await expect(card.getByText(/Could not read the sign-in state/)).toHaveCount(0);
    release();
    await expect(card.getByText("not connected")).toBeVisible();
    await expect(card.getByRole("button", { name: "connect", exact: true })).toBeVisible();
    await expect(card.getByText(/Could not read the sign-in state/)).toHaveCount(0);
    await expectNoSidewaysScroll(page);
  });
});
