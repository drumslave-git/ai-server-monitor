// src/components/McpSignIn.tsx inside the Settings → MCP servers cards: a server with Auth = oauth shows whether a
// login is saved, the last error, and the Connect / Disconnect buttons.
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
  const answer = { states, connect: undefined as undefined | (() => Response), saved: undefined as undefined | (() => void) };
  server.use(
    http.get("/api/settings", () => HttpResponse.json(doc)),
    http.put("/api/settings", async ({ request }) => {
      const values = (await request.json()) as JsonObject;
      answer.saved?.();
      return HttpResponse.json({ values });
    }),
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
/** The URL input of that form: it holds the saved http://mcp-b.test/sse until it is edited. */
const urlField = () => within(card()).getByLabelText(/^url/, { selector: "input" });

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

  it("says when the state could not be read, and shows no state or button it did not read", async () => {
    mockOauth([]);
    server.use(http.get("/api/mcp/oauth", () => HttpResponse.json({ detail: "Database is locked" }, { status: 500 })));
    await open();
    expect(await screen.findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
    expect(screen.queryByText("not connected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect/ })).not.toBeInTheDocument();
  });

  /** GET /api/mcp/oauth fails until `fail.now` is false; `fail.asked` counts the reads. */
  const failingRead = () => {
    const fail = { now: true, asked: 0 };
    server.use(
      http.get("/api/mcp/oauth", () => {
        fail.asked += 1;
        return fail.now
          ? HttpResponse.json({ detail: "Database is locked" }, { status: 500 })
          : HttpResponse.json([{ name: "second-server", connected: false, error: null }]);
      }),
      http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: true, message: "Connected: 0 tools.", details: { tools: [] } })),
    );
    return fail;
  };

  it("reads the state again on the next Load tools after a read failed", async () => {
    mockOauth([]);
    const fail = failingRead();
    const user = await open();
    expect(await screen.findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
    fail.now = false;
    await user.click(within(card()).getByRole("button", { name: "load tools" }));
    expect(await within(card()).findByText("not connected")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "connect" })).toBeInTheDocument();
    expect(screen.queryByText(/Could not read the sign-in state/)).not.toBeInTheDocument();
    expect(fail.asked).toBe(2);
  });

  it("reads the state again on the next save after a read failed, though the saved URL stays the same", async () => {
    mockOauth([]);
    const fail = failingRead();
    const user = await open();
    expect(await screen.findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
    fail.now = false;
    const timeout = within(card()).getByLabelText(/^timeout/, { selector: "input" });
    await user.clear(timeout);
    await user.type(timeout, "45s");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
    expect(await within(card()).findByText("not connected")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "connect" })).toBeInTheDocument();
    expect(fail.asked).toBe(2);
  });

  it("says a read that failed beside the sentence of an unsaved URL, which an earlier read gave", async () => {
    mockOauth([]);
    const fail = failingRead();
    fail.now = false;
    const user = await open();
    expect(await within(card()).findByText("not connected")).toBeInTheDocument();
    await user.clear(urlField());
    await user.type(urlField(), "http://mcp-c.test/sse");
    const words = "Connect signs in to second-server at its saved url http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect.";
    expect(within(card()).getByText(words)).toBeInTheDocument();
    fail.now = true;
    await user.click(within(card()).getByRole("button", { name: "load tools" }));
    expect(await within(card()).findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
    expect(within(card()).getByText(words)).toBeInTheDocument();
    expect(fail.asked).toBe(2);
  });

  it("shows the answer of the last read asked for when two reads overlap, though the older one lands last", async () => {
    mockOauth([]);
    let asked = 0;
    let late = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/mcp/oauth", async () => {
        asked += 1;
        if (asked === 1) {
          await gate;
          late = true;
          return HttpResponse.json([{ name: "second-server", connected: true, error: null }]);
        }
        return HttpResponse.json([{ name: "second-server", connected: false, error: null }]);
      }),
      http.post("/api/settings/test/mcp", () => HttpResponse.json({ ok: true, message: "Connected: 0 tools.", details: { tools: [] } })),
    );
    const user = await open();
    await waitFor(() => expect(asked).toBe(1));
    await user.click(within(card()).getByRole("button", { name: "load tools" }));
    expect(await within(card()).findByText("not connected")).toBeInTheDocument();
    release();
    await waitFor(() => expect(late).toBe(true));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 80)));
    expect(within(card()).getByText("not connected")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "connect" })).toBeInTheDocument();
    expect(within(card()).queryByRole("button", { name: "disconnect" })).not.toBeInTheDocument();
  });

  it("shows no state and no button before the first read lands", async () => {
    mockOauth([{ name: "second-server", connected: false, error: null }]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let asked = 0;
    server.use(
      http.get("/api/mcp/oauth", async () => {
        asked += 1;
        await gate;
        return HttpResponse.json([{ name: "second-server", connected: false, error: null }]);
      }),
    );
    await open();
    await waitFor(() => expect(asked).toBe(1));
    expect(screen.queryByText("not connected")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /connect/ })).not.toBeInTheDocument();
    release();
    expect(await screen.findByText("not connected")).toBeInTheDocument();
  });

  it("asks to save first when the server is not saved yet (the server's answer is shown)", async () => {
    const { answer } = mockOauth([]);
    // the backend's own words (oauth_api.connect)
    answer.connect = () => HttpResponse.json({ detail: "There is no saved MCP server named 'second-server': save it first." }, { status: 404 });
    const user = await open();
    await user.click(await screen.findByRole("button", { name: "connect" }));
    expect(await screen.findByText("There is no saved MCP server named 'second-server': save it first.")).toBeInTheDocument();
  });

  describe("a URL edited in the form and not saved (the login and Connect belong to the saved one)", () => {
    const retype = async (user: Awaited<ReturnType<typeof open>>, url: string) => {
      await user.clear(urlField());
      await user.type(urlField(), url);
    };

    it("does not say connected: it says url not saved and whose the saved login is, with no button, until the URL is put back", async () => {
      mockOauth([{ name: "second-server", connected: true, error: null }]);
      const user = await open();
      expect(await screen.findByText("connected")).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      expect(within(card()).getByText("url not saved")).toBeInTheDocument();
      expect(
        within(card()).getByText("The saved login of second-server is for http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect."),
      ).toBeInTheDocument();
      // nothing has failed: the row's "url not saved" is the state, the words say why (no "failed" mark beside them)
      expect(within(card()).queryByText("failed")).not.toBeInTheDocument();
      expect(screen.queryByText("connected")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "disconnect" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
      expect(within(card()).getByRole("button", { name: "load tools" })).toBeInTheDocument();
      await retype(user, "http://mcp-b.test/sse");
      expect(await screen.findByText("connected")).toBeInTheDocument();
      expect(screen.queryByText("url not saved")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "disconnect" })).toBeInTheDocument();
    });

    it("without a login, says that Connect signs in at the saved URL, and offers no Connect", async () => {
      mockOauth([{ name: "second-server", connected: false, error: null }]);
      const user = await open();
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      expect(
        within(card()).getByText("Connect signs in to second-server at its saved url http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect."),
      ).toBeInTheDocument();
      expect(within(card()).queryByText("failed")).not.toBeInTheDocument();
      expect(screen.queryByText("not connected")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
    });

    it("takes a half-typed URL the browser cannot read, or none, as another one: url not saved, no words of its own, and the card goes on working", async () => {
      mockOauth([{ name: "second-server", connected: true, error: null }]);
      const user = await open();
      expect(await screen.findByText("connected")).toBeInTheDocument();
      for (const typed of ["http://", "mcp-b.test/sse"]) {
        await retype(user, typed);
        expect(within(card()).getByText("url not saved")).toBeInTheDocument();
        // the backend answers such a URL with its validation error (Load tools shows it), not with a sentence of the row
        expect(within(card()).queryByText(/^(The saved login|Connect signs in)/)).not.toBeInTheDocument();
        expect(screen.queryByText("connected")).not.toBeInTheDocument();
      }
      await user.clear(urlField());
      expect(within(card()).getByText("url not saved")).toBeInTheDocument();
      expect(within(card()).queryByText(/^(The saved login|Connect signs in)|an empty url/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "connect" })).not.toBeInTheDocument();
      await user.type(urlField(), "http://mcp-b.test/sse");
      expect(await screen.findByText("connected")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "disconnect" })).toBeInTheDocument();
    });

    it("says no sentence before the state is read (which one it is depends on the state), then the one the state gives", async () => {
      mockOauth([]);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      server.use(
        http.get("/api/mcp/oauth", async () => {
          await gate;
          return HttpResponse.json([{ name: "second-server", connected: true, error: null }]);
        }),
      );
      const user = await open();
      await retype(user, "http://mcp-c.test/sse");
      expect(within(card()).getByText("url not saved")).toBeInTheDocument();
      expect(within(card()).queryByText(/^(The saved login|Connect signs in)/)).not.toBeInTheDocument();
      release();
      expect(
        await within(card()).findByText("The saved login of second-server is for http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect."),
      ).toBeInTheDocument();
      expect(within(card()).queryByText(/^Connect signs in/)).not.toBeInTheDocument();
    });

    it("takes the saved address written another way (a host in capitals) as the same one", async () => {
      mockOauth([{ name: "second-server", connected: true, error: null }]);
      const user = await open();
      await retype(user, "http://MCP-B.test/sse");
      expect(await screen.findByText("connected")).toBeInTheDocument();
      expect(screen.queryByText("url not saved")).not.toBeInTheDocument();
    });

    it("reads the state again after a save: the login stayed with the old URL, so the new one is not connected", async () => {
      const { answer } = mockOauth([{ name: "second-server", connected: true, error: null }]);
      answer.saved = () => {
        answer.states = [{ name: "second-server", connected: false, error: null }];
      };
      const user = await open();
      expect(await screen.findByText("connected")).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      expect(screen.queryByText("url not saved")).not.toBeInTheDocument();
      expect(screen.queryByText("connected")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "connect" })).toBeInTheDocument();
    });

    it("does not show an answer to an ask made before the save that comes after it (nor after the newer one)", async () => {
      const { answer } = mockOauth([]);
      const after = { name: "second-server", connected: false, error: "The login at the server was denied." };
      let saved = false;
      let held = 0;
      let late = 0;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      answer.saved = () => {
        saved = true;
      };
      server.use(
        http.get("/api/mcp/oauth", async () => {
          if (saved) return HttpResponse.json([after]);
          held += 1;
          await gate;
          late += 1;
          return HttpResponse.json([{ name: "second-server", connected: true, error: null }]);
        }),
      );
      const user = await open();
      await waitFor(() => expect(held).toBeGreaterThan(0));
      await retype(user, "http://mcp-c.test/sse");
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(await screen.findByText("The login at the server was denied.")).toBeInTheDocument();
      release();
      await waitFor(() => expect(late).toBe(held));
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 80)));
      expect(screen.queryByText("connected")).not.toBeInTheDocument();
      expect(screen.getByText("not connected")).toBeInTheDocument();
      expect(screen.getByText("The login at the server was denied.")).toBeInTheDocument();
    });

    it("clears an error of an older read once a save changes the URL and the new one is read", async () => {
      const { answer } = mockOauth([{ name: "second-server", connected: false, error: null }]);
      let saved = false;
      answer.saved = () => {
        saved = true;
      };
      server.use(
        http.get("/api/mcp/oauth", () => (saved ? HttpResponse.json(answer.states) : HttpResponse.json({ detail: "Database is locked" }, { status: 500 }))),
      );
      const user = await open();
      expect(await screen.findByText("Could not read the sign-in state: Database is locked")).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      expect(screen.queryByText(/Could not read the sign-in state/)).not.toBeInTheDocument();
    });

    it("does not show an error of Connect again once the URL was edited and put back", async () => {
      const { answer } = mockOauth([{ name: "second-server", connected: false, error: null }]);
      answer.connect = () => HttpResponse.json({ detail: "second-server did not publish usable OAuth sign-in information. Set Auth to token." }, { status: 400 });
      const user = await open();
      await user.click(await screen.findByRole("button", { name: "connect" }));
      expect(await screen.findByText(/did not publish usable OAuth sign-in information/)).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      expect(within(card()).getByText("url not saved")).toBeInTheDocument();
      await retype(user, "http://mcp-b.test/sse");
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      expect(screen.queryByText(/did not publish usable OAuth sign-in information/)).not.toBeInTheDocument();
    });

    it("keeps the error of Disconnect after the state it reads again lands", async () => {
      mockOauth([{ name: "second-server", connected: true, error: null }]);
      let reads = 0;
      server.use(
        http.get("/api/mcp/oauth", () => {
          reads += 1;
          return HttpResponse.json([{ name: "second-server", connected: true, error: null }]);
        }),
        http.delete("/api/mcp/oauth/:server", () => HttpResponse.json({ detail: "Database is locked" }, { status: 500 })),
      );
      const user = await open();
      await user.click(await screen.findByRole("button", { name: "disconnect" }));
      await waitFor(() => expect(reads).toBe(2));
      await waitFor(() => expect(screen.getByRole("button", { name: "disconnect" })).toBeEnabled());
      expect(screen.getByText("Database is locked")).toBeInTheDocument();
      expect(screen.getByText("connected")).toBeInTheDocument();
    });

    it("shows no state and no button for a saved URL whose state is not read yet, and the state once it is", async () => {
      const { answer } = mockOauth([{ name: "second-server", connected: true, error: null }]);
      let saved = false;
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      answer.saved = () => {
        saved = true;
      };
      server.use(
        http.get("/api/mcp/oauth", async () => {
          if (!saved) return HttpResponse.json(answer.states);
          await gate;
          return HttpResponse.json([{ name: "second-server", connected: false, error: null }]);
        }),
      );
      const user = await open();
      expect(await screen.findByText("connected")).toBeInTheDocument();
      await retype(user, "http://mcp-c.test/sse");
      await user.click(screen.getByRole("button", { name: "save" }));
      expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
      // the login of the new URL is being read: the row has Load tools alone, no "not connected" nobody read
      expect(screen.queryByText("not connected")).not.toBeInTheDocument();
      expect(screen.queryByText("connected")).not.toBeInTheDocument();
      expect(screen.queryByText("url not saved")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /connect/ })).not.toBeInTheDocument();
      expect(within(card()).getByRole("button", { name: "load tools" })).toBeInTheDocument();
      release();
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "connect" })).toBeInTheDocument();
    });

    it("leaves a server saved with a token as it was: not connected, and Connect asks to save first", async () => {
      const { answer } = mockOauth([], (servers) => {
        servers[1].auth = "token";
      });
      answer.connect = () => HttpResponse.json({ detail: "second-server uses a token: set Auth to oauth and save first." }, { status: 400 });
      const user = await open();
      await user.click(within(screen.getByRole("group", { name: /auth/i })).getByRole("radio", { name: "oauth" }));
      await retype(user, "http://mcp-c.test/sse");
      expect(await screen.findByText("not connected")).toBeInTheDocument();
      expect(screen.queryByText("url not saved")).not.toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "connect" }));
      expect(await screen.findByText(/set Auth to oauth and save first/)).toBeInTheDocument();
    });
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
    expect(seen).toEqual([""]);
  });

  it("shows the sentence of an unsaved URL once after Load tools answers with it, with the one failed mark", async () => {
    mockOauth([{ name: "second-server", connected: true, error: null }]);
    // the backend's answer (discovery.check_mcp_server): the sentence alone, no "could not be used" in front of it
    const words = "The saved login of second-server is for http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect.";
    answerLoad({ ok: false, message: words, details: {} });
    const user = await open();
    expect(await within(connection()).findByText("connected")).toBeInTheDocument();
    await user.clear(urlField());
    await user.type(urlField(), "http://mcp-c.test/sse");
    expect(within(connection()).getAllByText(words)).toHaveLength(1);
    await user.click(within(connection()).getByRole("button", { name: "load tools" }));
    expect(await within(connection()).findByText("failed")).toBeInTheDocument();
    expect(within(connection()).getAllByText(words)).toHaveLength(1);
    expect(within(connection()).getAllByText("failed")).toHaveLength(1);
    expect(within(connection()).getByText("url not saved")).toBeInTheDocument();
    // an edit drops the answer, and the row's own words come back
    await user.type(urlField(), "x");
    expect(within(connection()).queryByText("failed")).not.toBeInTheDocument();
    expect(
      within(connection()).getByText("The saved login of second-server is for http://mcp-b.test/sse, not http://mcp-c.test/ssex: save, then press Connect."),
    ).toBeInTheDocument();
  });

  it("keeps the row's sentence beside a Load tools answer that says something else", async () => {
    mockOauth([{ name: "second-server", connected: true, error: null }]);
    answerLoad({ ok: false, message: "The server could not be used: Connection refused.", details: {} });
    const user = await open();
    expect(await within(connection()).findByText("connected")).toBeInTheDocument();
    await user.clear(urlField());
    await user.type(urlField(), "http://mcp-c.test/sse");
    await user.click(within(connection()).getByRole("button", { name: "load tools" }));
    expect(await within(connection()).findByText("The server could not be used: Connection refused.")).toBeInTheDocument();
    expect(
      within(connection()).getByText("The saved login of second-server is for http://mcp-b.test/sse, not http://mcp-c.test/sse: save, then press Connect."),
    ).toBeInTheDocument();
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
