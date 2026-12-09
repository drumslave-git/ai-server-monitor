// src/components/McpSignIn.tsx inside the Settings → MCP servers cards: a server with Auth = oauth shows whether a
// login is saved, the last error, and the Connect / Disconnect buttons.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject, SettingsDoc } from "../../../src/api";
import { leave } from "../../../src/components/McpSignIn";
import { SettingsPage } from "../../../src/pages/Settings";
import { makeSettingsDoc } from "../../mocks/fixtures/settings";
import { server } from "../../mocks/server";

type State = { name: string; connected: boolean; error: string | null };

/** Settings whose second server signs in with OAuth; `states` is what GET /api/mcp/oauth answers (it can change). */
function mockOauth(states: State[], change?: (servers: JsonObject[]) => void) {
  const calls: string[] = [];
  const doc: SettingsDoc = makeSettingsDoc((d) => {
    const servers = (d.values.mcp as JsonObject).servers as JsonObject[];
    servers[1].auth = "oauth";
    change?.(servers);
  });
  const answer = { states, connect: undefined as undefined | (() => Response) };
  server.use(
    http.get("/api/settings", () => HttpResponse.json(doc)),
    http.get("/api/mcp/oauth", () => HttpResponse.json(answer.states)),
    http.post("/api/mcp/oauth/:server/connect", ({ params }) => {
      calls.push(`connect ${String(params.server)}`);
      return answer.connect ? answer.connect() : HttpResponse.json({ authorize_url: "http://login.test/authorize?state=s1" });
    }),
    http.delete("/api/mcp/oauth/:server", ({ params }) => {
      calls.push(`disconnect ${String(params.server)}`);
      answer.states = answer.states.map((s) => ({ ...s, connected: false, error: null }));
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return { calls, answer };
}

async function open(hash = "#/settings/mcp/second-server") {
  history.replaceState(null, "", hash);
  const user = userEvent.setup();
  render(<SettingsPage />);
  await screen.findByRole("heading", { name: "MCP servers" });
  // the form the link names scrolls into view from an effect that runs after the page is shown: wait for it, or it can run after the test
  // (and its afterEach, which takes scrollIntoView away) is over
  await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
  return user;
}

const where = vi.fn();
/** The open form of the server the link named (a panel under the table of servers, titled with its name). */
const card = () => screen.getByRole("heading", { level: 2, name: "second-server" }).closest("section")!;
/** The bearer-token input of that form (a server that signs in with OAuth has none). */
const tokenField = () => within(card()).queryByLabelText(/^token/, { selector: "input" });

beforeEach(() => {
  vi.stubGlobal("scrollTo", vi.fn());
  Object.defineProperty(Element.prototype, "scrollIntoView", { value: vi.fn(), configurable: true, writable: true });
  where.mockClear();
  vi.spyOn(leave, "to").mockImplementation(where);
});
afterEach(() => {
  history.replaceState(null, "", "#");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

describe("the sign-in line of an OAuth server", () => {
  it("says not connected with a Connect button, and sends the browser to the server's login", async () => {
    const { calls } = mockOauth([{ name: "second-server", connected: false, error: null }]);
    const user = await open();
    expect(await screen.findByText("not connected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "disconnect" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "connect" }));
    await waitFor(() => expect(where).toHaveBeenCalledWith("http://login.test/authorize?state=s1"));
    expect(calls).toEqual(["connect second-server"]);
  });

  it("says connected with a Disconnect button that forgets the login", async () => {
    const { calls } = mockOauth([{ name: "second-server", connected: true, error: null }]);
    const user = await open();
    expect(await screen.findByText("connected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "disconnect" }));
    expect(await screen.findByText("not connected")).toBeInTheDocument();
    expect(calls).toEqual(["disconnect second-server"]);
    expect(screen.getByRole("button", { name: "connect" })).toBeInTheDocument();
  });

  it("shows a refused login as one state, sign-in expired, with the reason and Connect again (no connected, no disconnect)", async () => {
    mockOauth([{ name: "second-server", connected: true, error: "The login at second-server has expired or was withdrawn: open Settings → MCP and press Connect again." }]);
    await open();
    expect(await screen.findByText("sign-in expired")).toBeInTheDocument();
    expect(screen.getByText(/has expired or was withdrawn/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "connect again" })).toBeInTheDocument();
    expect(screen.queryByText("connected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "disconnect" })).not.toBeInTheDocument();
  });

  it("shows why Connect failed, in the server's words, and does not leave the page", async () => {
    const { answer } = mockOauth([{ name: "second-server", connected: false, error: null }]);
    answer.connect = () => HttpResponse.json({ detail: "second-server did not publish usable OAuth sign-in information. Set Auth to token." }, { status: 400 });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "connect" }));
    expect(await screen.findByText(/did not publish usable OAuth sign-in information/)).toBeInTheDocument();
    expect(where).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "connect" })).not.toBeDisabled();
  });

  it("shows the error the last attempt left, after the browser came back (denied consent)", async () => {
    mockOauth([{ name: "second-server", connected: false, error: "The login at the server was denied." }]);
    await open();
    expect(await screen.findByText("The login at the server was denied.")).toBeInTheDocument();
    expect(screen.getByText("not connected")).toBeInTheDocument();
  });

  it("is not shown for a server that uses a token, and shows nothing wrong when the state cannot be read", async () => {
    mockOauth([], (servers) => {
      servers[1].auth = "token";
    });
    await open();
    expect(screen.queryByText("not connected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
  });

  it("says when the state could not be read", async () => {
    mockOauth([]);
    server.use(http.get("/api/mcp/oauth", () => HttpResponse.json({ detail: "Database is locked" }, { status: 500 })));
    await open();
    expect(await screen.findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
  });

  it("asks to save first when the server is not saved yet (the server's answer is shown)", async () => {
    const { answer } = mockOauth([]);
    answer.connect = () => HttpResponse.json({ detail: "No MCP server named second-server is saved yet: save it first." }, { status: 404 });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "connect" }));
    expect(await screen.findByText(/save it first/)).toBeInTheDocument();
  });

  it("follows the Auth choice of the form: switching to oauth shows the line, switching back hides it", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }], (servers) => {
      servers[1].auth = "token";
    });
    const user = await open();
    expect(screen.queryByText("not connected")).not.toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: /auth/i })).getByRole("radio", { name: "oauth" }));
    expect(await screen.findByText("not connected")).toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: /auth/i })).getByRole("radio", { name: "token" }));
    expect(screen.queryByText("not connected")).not.toBeInTheDocument();
  });

  it("hides the token field of a server that signs in with OAuth, and keeps its headers", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }], (servers) => {
      servers[1].headers = [{ name: "X-Tenant", value: "acme" }];
    });
    await open();
    expect(await screen.findByText("not connected")).toBeInTheDocument();
    expect(tokenField()).not.toBeInTheDocument();
    expect(within(card()).getByDisplayValue("X-Tenant")).toBeInTheDocument();
  });

  it("shows the token field of a server that uses a token, and follows the Auth choice both ways", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }], (servers) => {
      servers[1].auth = "token";
      servers[1].headers = [{ name: "X-Tenant", value: "acme" }];
    });
    const user = await open();
    const auth = () => within(screen.getByRole("group", { name: /auth/i }));
    expect(tokenField()).toBeInTheDocument();
    await user.click(auth().getByRole("radio", { name: "oauth" }));
    expect(tokenField()).not.toBeInTheDocument();
    expect(within(card()).getByDisplayValue("X-Tenant")).toBeInTheDocument();
    await user.click(auth().getByRole("radio", { name: "token" }));
    expect(tokenField()).toBeInTheDocument();
    expect(within(card()).getByDisplayValue("X-Tenant")).toBeInTheDocument();
  });
});

describe("the setup row of an MCP server card", () => {
  const tools = [
    { name: "list_things", title: null, description: "List the things.", read_only: true },
    { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
  ];
  const answerLoad = (reply: Record<string, unknown> = { ok: true, message: "Connected: 2 tools.", details: { tools } }) => {
    const seen: string[] = [];
    server.use(
      http.post("/api/settings/test/mcp", ({ request }) => {
        seen.push(new URL(request.url).search);
        return HttpResponse.json(reply);
      }),
    );
    return seen;
  };
  const connection = () => within(card()).getByRole("region", { name: "Connection" });
  const toolsGroup = () => within(card()).getByRole("region", { name: "Tools" });

  it("ends the Connection group with Connect and Load tools side by side, and has no test icon in the card head", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }]);
    await open();
    expect(await within(connection()).findByText("not connected")).toBeInTheDocument();
    const row = within(connection()).getByRole("button", { name: "connect" }).parentElement!;
    expect(within(row).getByRole("button", { name: "load tools" })).toBeInTheDocument();
    expect(within(toolsGroup()).queryByRole("button", { name: /connect|load tools/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "test" })).not.toBeInTheDocument();
  });

  it("has Load tools alone, without Connect, for a server that uses a token", async () => {
    mockOauth([], (servers) => {
      servers[1].auth = "token";
    });
    await open();
    expect(within(connection()).getByRole("button", { name: "load tools" })).toBeInTheDocument();
    expect(within(connection()).queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
  });

  it("loads the tools into the picker of the Tools group, and the button then reads reload tools", async () => {
    mockOauth([{ name: "second-server", connected: true, error: null }]);
    const seen = answerLoad();
    const user = await open();
    expect(within(toolsGroup()).queryByRole("switch", { name: /^Use / })).not.toBeInTheDocument();
    await user.click(await within(connection()).findByRole("button", { name: "load tools" }));
    expect(await within(connection()).findByText("Connected: 2 tools.")).toBeInTheDocument();
    expect(within(toolsGroup()).getByRole("switch", { name: "Use list_things" })).toBeInTheDocument();
    expect(within(connection()).getByRole("button", { name: "reload tools" })).toBeInTheDocument();
    expect(within(connection()).queryByRole("button", { name: "load tools" })).not.toBeInTheDocument();
    expect(seen).toEqual(["?index=1"]);
  });

  it("says loading… while the tools load, and a failed load lists none and keeps the sign-in state", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.post("/api/settings/test/mcp", async () => {
        await gate;
        return HttpResponse.json({ ok: false, message: "Connection refused.", details: {} });
      }),
    );
    const user = await open();
    await user.click(await within(connection()).findByRole("button", { name: "load tools" }));
    expect(await within(connection()).findByRole("button", { name: "loading…" })).toBeDisabled();
    expect(within(connection()).getAllByText("loading…").length).toBeGreaterThan(1);
    release();
    expect(await within(connection()).findByText("Connection refused.")).toBeInTheDocument();
    expect(within(connection()).getByText("not connected")).toBeInTheDocument();
    expect(within(toolsGroup()).queryByRole("switch", { name: /^Use / })).not.toBeInTheDocument();
    expect(within(connection()).getByRole("button", { name: "load tools" })).toBeEnabled();
  });
});
