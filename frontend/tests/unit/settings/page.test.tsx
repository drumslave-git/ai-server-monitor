// src/pages/Settings.tsx: the page around the schema form. It loads the settings document, shows one section at a
// time, saves all values at once (PUT /api/settings), shows the server's errors at the fields, and has the model
// forms (the context size it needs, the connection test) and the address #/settings/<section>[/<entry>].
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonObject, LlmTestResult, SettingsDoc } from "../../../src/api";
import { SettingsPage } from "../../../src/pages/Settings";
import { llmTestOk, makeSettingsDoc } from "../../mocks/fixtures/settings";
import { server } from "../../mocks/server";

type Seen = { path: string; body: unknown };

/** The shell's own GET /api/settings answers first (handlers/index.ts), so the page's document is set here.
 *  Each call the page makes is recorded; `state.put` decides what a save answers (default: the settings echoed,
 *  every secret that was set as the mask). */
function mockApi(change?: (doc: SettingsDoc) => void) {
  const state = {
    doc: makeSettingsDoc(change),
    puts: [] as unknown[],
    tests: [] as Seen[],
    connTests: [] as Seen[],
    llmTest: llmTestOk as LlmTestResult | (() => Response | Promise<Response>),
    put: undefined as
      undefined | ((body: JsonObject) => Response | Promise<Response>),
  };
  const seen = async (request: Request): Promise<Seen> => {
    const url = new URL(request.url);
    return { path: url.pathname + url.search, body: await request.json() };
  };
  server.use(
    http.get("/api/settings", () => HttpResponse.json(state.doc)),
    http.put("/api/settings", async ({ request }) => {
      const body = (await request.json()) as JsonObject;
      state.puts.push(body);
      if (state.put) return state.put(body);
      return HttpResponse.json({ values: withMasks(body) });
    }),
    http.post("/api/settings/test-llm", async ({ request }) => {
      state.tests.push(await seen(request));
      return typeof state.llmTest === "function"
        ? state.llmTest()
        : HttpResponse.json(state.llmTest);
    }),
    http.post("/api/settings/test/:kind", async ({ request }) => {
      state.connTests.push(await seen(request));
      return HttpResponse.json({
        ok: true,
        message: "Bot is reachable.",
        details: {},
      });
    }),
  );
  return state;
}

/** What the backend answers for a saved document: a secret that is set is the mask again. */
function withMasks(value: unknown, key = ""): JsonObject {
  const walk = (v: unknown, k: string): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, k));
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(o).map(([kk, vv]) => [
          kk,
          kk === "value" && "name" in o ? mask(vv) : walk(vv, kk),
        ]),
      );
    }
    return ["api_key", "token", "docker_hub_token"].includes(k) ? mask(v) : v;
  };
  const mask = (v: unknown) =>
    typeof v === "string" && v !== "" ? "********" : v;
  return walk(value, key) as JsonObject;
}

const scrollTo = vi.fn();
const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollTo.mockClear();
  scrollIntoView.mockClear();
  vi.stubGlobal("scrollTo", scrollTo);
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: scrollIntoView,
    configurable: true,
    writable: true,
  });
  document.documentElement.style.fontSize = "";
});
afterEach(() => {
  history.replaceState(null, "", "#");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

/** The page at an address, loaded (the section's heading is there). */
async function open(hash = "", heading = "Main model") {
  history.replaceState(null, "", hash || "#");
  const user = userEvent.setup();
  const view = render(<SettingsPage />);
  await screen.findByRole("heading", { name: heading });
  return { user, ...view };
}

const field = (name: string) =>
  screen.getByLabelText(new RegExp(`^${name}`), {
    selector: "input,textarea,select",
  });
const save = () => screen.getByRole("button", { name: "save" });
const discard = () => screen.getByRole("button", { name: "discard" });
/** An icon button is marked aria-disabled (it keeps its place in the tab order), a text button is disabled. */
const off = (el: HTMLElement) =>
  el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
const link = (title: RegExp | string) =>
  screen.getByRole("link", { name: title });

describe("loading", () => {
  it("says Loading… until the document is there, then shows the first section", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mockApi();
    server.use(
      http.get("/api/settings", async () => {
        await gate;
        return HttpResponse.json(makeSettingsDoc());
      }),
    );
    render(<SettingsPage />);
    expect(
      screen.getByRole("heading", { name: "Settings" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "save" }),
    ).not.toBeInTheDocument();
    release();
    expect(
      await screen.findByRole("heading", { name: "Main model" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("says why the settings could not be loaded, and shows no form", async () => {
    server.use(
      http.get("/api/settings", () =>
        HttpResponse.json({ detail: "Database is locked" }, { status: 500 }),
      ),
    );
    render(<SettingsPage />);
    expect(
      await screen.findByText("Could not load settings: Database is locked"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "save" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("sections", () => {
  it("lists every section of the document, in its order, with a lowercase title", async () => {
    mockApi();
    await open();
    const nav = within(
      screen.getByRole("navigation", { name: "Settings sections" }),
    );
    expect(nav.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "general",
      "main model",
      "worker model",
      "decision model",
      "chat",
      "jobs",
      "scripts",
      "data retention",
      "logs",
      "approvals",
      "outputs",
      "mcp servers",
      "benchmarks",
    ]);
    expect(nav.getByRole("link", { name: "main model" })).toHaveAttribute(
      "href",
      "#/settings/llm",
    );
    expect(nav.getByRole("link", { name: "mcp servers" })).toHaveAttribute(
      "href",
      "#/settings/mcp",
    );
  });

  it("opens the main model, takes its note from the schema, and puts its address in the bar", async () => {
    mockApi();
    await open();
    expect(
      screen.getByText(/The big model: it answers chat questions/),
    ).toBeInTheDocument();
    expect(field("base url")).toHaveValue("http://llm.test:11434/v1");
    expect(location.hash).toBe("#/settings/llm");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(link("main model")).toHaveAttribute("aria-current", "true");
    expect(link("chat")).not.toHaveAttribute("aria-current");
  });

  it("opens the section its address names", async () => {
    mockApi();
    await open("#/settings/chat", "Chat");
    expect(field("command timeout")).toHaveValue("5m");
    expect(location.hash).toBe("#/settings/chat");
    expect(link("chat")).toHaveAttribute("aria-current", "true");
  });

  it("switches by a click on a link without leaving the page, and the address follows", async () => {
    mockApi();
    const { user } = await open();
    scrollTo.mockClear();
    await user.click(link("chat"));
    expect(
      await screen.findByRole("heading", { name: "Chat" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Main model" }),
    ).not.toBeInTheDocument();
    expect(location.hash).toBe("#/settings/chat");
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
    expect(link("chat")).toHaveAttribute("aria-current", "true");
  });

  it("switches by the select (the narrow screen's list), which has the same sections", async () => {
    mockApi();
    const { user } = await open();
    const select = screen.getByRole("combobox", { name: "section" });
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toContain("data retention");
    expect(select).toHaveValue("llm");
    await user.selectOptions(select, "storage");
    expect(
      await screen.findByRole("heading", { name: "Data retention" }),
    ).toBeInTheDocument();
    expect(location.hash).toBe("#/settings/storage");
  });

  it("keeps the edits of one section when another is looked at", async () => {
    mockApi();
    const { user } = await open();
    await user.type(field("model"), "-x");
    await user.click(link("chat"));
    await screen.findByRole("heading", { name: "Chat" });
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();
    await user.click(link("main model"));
    expect(await screen.findByDisplayValue("test-main-x")).toBeInTheDocument();
  });

  it("puts the fields of a section into the named rows of the page", async () => {
    mockApi();
    const { user } = await open("#/settings/general", "General");
    for (const [title, label] of [
      ["Service", "timezone"],
      ["Language and display", "root font size"],
      ["Instructions", "instructions"],
    ]) {
      expect(
        within(screen.getByRole("region", { name: title })).getByLabelText(
          new RegExp(`^${label}`),
          { selector: "input,textarea,select" },
        ),
      ).toBeInTheDocument();
    }
    expect(
      within(screen.getByRole("region", { name: "Service" })).getByRole(
        "radiogroup",
        { name: "Log level" },
      ),
    ).toBeInTheDocument();
    expect(field("instructions")).toHaveValue("Keep answers short.");
    await user.click(link("logs"));
    await screen.findByRole("heading", { name: "Logs" });
    expect(
      within(screen.getByRole("region", { name: "Recording" })).getByRole(
        "switch",
        { name: "LLM trace" },
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Retention" })).getByLabelText(
        /^retention/,
      ),
    ).toHaveValue("7d");
  });

  it("shows a section's own note", async () => {
    mockApi();
    await open("#/settings/jobs", "Jobs");
    expect(
      screen.getByText("Scheduled checks by the language model."),
    ).toBeInTheDocument();
  });
});

describe("a link to one entry of a list", () => {
  it("opens the card of the server the address names and keeps the address", async () => {
    mockApi();
    await open("#/settings/mcp/second-server", "MCP servers");
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "test-server" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(location.hash).toBe("#/settings/mcp/second-server");
    // the card scrolls from an effect, which runs after the card is on the page: wait for it
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    // the form it opens is marked for the scroll margin that keeps it below the page head, and no other one is
    const form = document.getElementById(
      screen
        .getByRole("button", { name: "second-server" })
        .getAttribute("aria-controls")!,
    )!;
    expect(form).toHaveClass("fd-panel", "fd-panel-focus");
    expect([
      ...document.querySelectorAll(".fd-card-focus, .fd-panel-focus"),
    ]).toEqual([form]);
  });

  it("decodes the name in the address and encodes it again", async () => {
    mockApi((doc) => {
      ((doc.values.mcp as JsonObject).servers as JsonObject[])[1].name =
        "my server";
    });
    await open("#/settings/mcp/my%20server", "MCP servers");
    expect(screen.getByRole("button", { name: "my server" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(location.hash).toBe("#/settings/mcp/my%20server");
    // the form scrolls into view from an effect that runs after it is on the page: wait for it, or it runs after the test is over
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("a name with a malformed escape does not break the page: it names no server, no card opens", async () => {
    mockApi();
    await open("#/settings/mcp/%zz", "MCP servers");
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "test-server" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("lets go of the entry when another section is chosen", async () => {
    mockApi();
    const { user } = await open("#/settings/mcp/second-server", "MCP servers");
    await user.click(link("chat"));
    await screen.findByRole("heading", { name: "Chat" });
    expect(location.hash).toBe("#/settings/chat");
    await user.click(link("mcp servers"));
    await screen.findByRole("heading", { name: "MCP servers" });
    expect(location.hash).toBe("#/settings/mcp");
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "false");
  });
});

/** A link inside the app: the address changes, the page stays (App tells nobody but the hashchange listeners). */
const follow = (hash: string) =>
  act(() => {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
const expanded = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-expanded");

describe("a link followed while the page is open", () => {
  it("from another section: shows the section, opens the card of the server and brings it into view", async () => {
    mockApi();
    await open("#/settings", "Main model");
    scrollIntoView.mockClear();
    follow("#/settings/mcp/second-server");
    await screen.findByRole("heading", { name: "MCP servers" });
    expect(expanded("second-server")).toBe("true");
    expect(expanded("test-server")).toBe("false");
    expect(location.hash).toBe("#/settings/mcp/second-server");
    // the card scrolls from an effect, which runs after the card is on the page: wait for it
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
  });

  it("from the same section with its cards shut: opens the card the link names, and then the next one", async () => {
    mockApi();
    await open("#/settings/mcp", "MCP servers");
    expect(expanded("second-server")).toBe("false");
    follow("#/settings/mcp/second-server");
    await waitFor(() => expect(expanded("second-server")).toBe("true"));
    scrollIntoView.mockClear();
    follow("#/settings/mcp/test-server");
    await waitFor(() => expect(expanded("test-server")).toBe("true"));
    expect(scrollIntoView).toHaveBeenCalled();
    expect(location.hash).toBe("#/settings/mcp/test-server");
  });

  it("decodes the name of the address like a fresh load does", async () => {
    mockApi((doc) => {
      ((doc.values.mcp as JsonObject).servers as JsonObject[])[1].name =
        "my server";
    });
    await open("#/settings", "Main model");
    follow("#/settings/mcp/my%20server");
    await screen.findByRole("heading", { name: "MCP servers" });
    expect(expanded("my server")).toBe("true");
  });

  it("a link to a section alone drops the entry of the one before", async () => {
    mockApi();
    await open("#/settings/mcp/second-server", "MCP servers");
    follow("#/settings/chat");
    await screen.findByRole("heading", { name: "Chat" });
    expect(location.hash).toBe("#/settings/chat");
    follow("#/settings/mcp");
    await screen.findByRole("heading", { name: "MCP servers" });
    expect(expanded("second-server")).toBe("false");
  });

  it("an address of another page changes nothing here", async () => {
    mockApi();
    await open("#/settings/mcp", "MCP servers");
    follow("#/jobs/mcp/second-server");
    expect(
      screen.getByRole("heading", { name: "MCP servers" }),
    ).toBeInTheDocument();
    expect(expanded("second-server")).toBe("false");
  });
});

describe("edit, discard, save", () => {
  it("starts clean: save and discard are off and nothing is said", async () => {
    mockApi();
    await open();
    expect(off(save())).toBe(true);
    expect(off(discard())).toBe(true);
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();
  });

  it("says unsaved changes and enables both buttons on an edit, and is clean again when the edit is undone", async () => {
    mockApi();
    const { user } = await open();
    await user.type(field("model"), "x");
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();
    expect(off(save())).toBe(false);
    expect(off(discard())).toBe(false);
    await user.type(field("model"), "{Backspace}");
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();
    expect(off(save())).toBe(true);
    expect(off(discard())).toBe(true);
  });

  it("discards every edit of every section", async () => {
    mockApi();
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(link("chat"));
    await screen.findByRole("heading", { name: "Chat" });
    await user.clear(field("command timeout"));
    await user.type(field("command timeout"), "30m");
    await user.click(discard());
    expect(field("command timeout")).toHaveValue("5m");
    await user.click(link("main model"));
    expect(await screen.findByDisplayValue("test-main")).toBeInTheDocument();
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();
    expect(off(save())).toBe(true);
  });

  it("saves all values in one PUT and says so, with the buttons off again", async () => {
    const api = mockApi();
    const { user } = await open();
    await user.type(field("model"), "-v2");
    await user.click(link("chat"));
    await screen.findByRole("heading", { name: "Chat" });
    await user.clear(field("command timeout"));
    await user.type(field("command timeout"), "30m");
    await user.click(save());
    expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
    expect(api.puts).toHaveLength(1);
    const body = api.puts[0] as JsonObject;
    expect(Object.keys(body).sort()).toEqual([
      "approvals",
      "benchmark",
      "chat",
      "decision",
      "general",
      "jobs",
      "llm",
      "logs",
      "mcp",
      "outputs",
      "scripts",
      "storage",
      "worker",
    ]);
    expect((body.llm as JsonObject).model).toBe("test-main-v2");
    expect((body.chat as JsonObject).command_timeout).toBe("30m");
    expect((body.worker as JsonObject).model).toBe("test-worker");
    expect(screen.queryByText("unsaved changes")).not.toBeInTheDocument();
    expect(off(save())).toBe(true);
    expect(off(discard())).toBe(true);
  });

  it("shows what the server answers: a typed secret comes back as saved", async () => {
    const api = mockApi();
    const { user } = await open();
    await user.type(field("api key"), "new-key");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { llm: JsonObject }).llm.api_key).toBe("new-key");
    expect(field("api key")).toHaveValue("");
    expect(field("api key")).toHaveAttribute(
      "placeholder",
      "Saved — type to replace",
    );
  });

  it("sends a secret that was not touched as the mask, and a cleared one as empty", async () => {
    const api = mockApi();
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { llm: JsonObject }).llm.api_key).toBe("********");
    await user.click(screen.getByText("clear"));
    await user.click(save());
    await waitFor(() => expect(api.puts).toHaveLength(2));
    expect((api.puts[1] as { llm: JsonObject }).llm.api_key).toBe("");
    await waitFor(() =>
      expect(field("api key")).toHaveAttribute("placeholder", "Not set"),
    );
  });

  it("applies the saved text size of the page", async () => {
    mockApi();
    const { user } = await open("#/settings/general", "General");
    await user.clear(field("root font size"));
    await user.type(field("root font size"), "18");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(document.documentElement.style.fontSize).toBe("18px");
  });

  it("shows saving… and keeps both buttons off while the request is out", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = mockApi();
    api.put = async (body) => {
      await gate;
      return HttpResponse.json({ values: withMasks(body) });
    };
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    const busy = await screen.findByRole("button", { name: "saving…" });
    expect(off(busy)).toBe(true);
    expect(off(discard())).toBe(true);
    release();
    expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });

  it("takes the saved message away after four seconds", async () => {
    mockApi();
    const timers = vi.spyOn(globalThis, "setTimeout");
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    const call = timers.mock.calls.find((c) => c[1] === 4000);
    expect(call).toBeDefined();
    act(() => (call![0] as () => void)());
    expect(screen.queryByText("Saved and applied.")).not.toBeInTheDocument();
  });

  it("takes the saved message away at the next edit", async () => {
    mockApi();
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    await user.type(field("model"), "y");
    expect(screen.queryByText("Saved and applied.")).not.toBeInTheDocument();
    expect(screen.getByText("unsaved changes")).toBeInTheDocument();
  });

  it("says the save failed, with the server's words, and keeps the edits", async () => {
    const api = mockApi();
    api.put = () =>
      HttpResponse.json({ detail: "Disk is full" }, { status: 500 });
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    expect(
      await screen.findByText("Save failed: Disk is full"),
    ).toBeInTheDocument();
    expect(field("model")).toHaveValue("test-mainx");
    expect(off(save())).toBe(false);
  });

  it("says the save failed when the server cannot be reached", async () => {
    const api = mockApi();
    api.put = () => HttpResponse.error();
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    expect(await screen.findByText(/^Save failed: /)).toBeInTheDocument();
    expect(off(save())).toBe(false);
  });

  it("saves when its form is submitted (the Enter key in a field does that in a browser)", async () => {
    // happy-dom does not do the implicit submission of a form whose submit button stands outside it (form=<id>),
    // so the form's submit event is sent instead of the key.
    const api = mockApi();
    const { user } = await open();
    await user.type(field("model"), "x");
    const form = field("model").closest("form")!;
    const event = new Event("submit", { bubbles: true, cancelable: true });
    act(() => {
      form.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true); // (the page does not reload)
    await waitFor(() => expect(api.puts).toHaveLength(1));
    expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
  });

  it("asks the browser before the page is left with unsaved changes, and not otherwise", async () => {
    mockApi();
    const { user } = await open();
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await user.type(field("model"), "x");
    expect(leave()).toBe(true);
    await user.click(discard());
    expect(leave()).toBe(false);
  });
});

describe("errors of the server", () => {
  const rejected = (detail: unknown) => () =>
    HttpResponse.json({ detail }, { status: 422 });

  it("go to their fields, count in the section list, and take the page to the first one's section", async () => {
    const api = mockApi();
    api.put = rejected([
      { loc: ["llm", "base_url"], msg: "Must be an http(s) address" },
      { loc: ["mcp", "servers", 1, "url"], msg: "Address is wrong" },
      { loc: ["mcp", "servers", 1, "name"], msg: "Name is taken" },
    ]);
    const { user } = await open("#/settings/chat", "Chat");
    await user.clear(field("command timeout"));
    await user.type(field("command timeout"), "20m");
    await user.click(save());
    expect(
      await screen.findByRole("heading", { name: "Main model" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Some values are invalid — see the highlighted fields."),
    ).toBeInTheDocument();
    expect(screen.getByText("Must be an http(s) address")).toBeInTheDocument();
    expect(field("base url")).toHaveAttribute("aria-invalid", "true");
    expect(location.hash).toBe("#/settings/llm");
    expect(link(/^main model/)).toHaveTextContent("1");
    expect(link(/^mcp servers/)).toHaveTextContent("2");
    expect(link(/^chat/)).toHaveTextContent(/^chat$/);
    expect(
      screen.getByRole("option", { name: "main model (1 to fix)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: "mcp servers (2 to fix)" }),
    ).toBeInTheDocument();
    // the other section shows its errors at its fields, in the card of the entry that has them
    await user.click(link(/^mcp servers/));
    await screen.findByRole("heading", { name: "MCP servers" });
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Address is wrong")).toBeInTheDocument();
    expect(screen.getByText("Name is taken")).toBeInTheDocument();
  });

  it("stay where they are when the first one is not in a section", async () => {
    const api = mockApi();
    api.put = rejected([{ loc: ["body"], msg: "Unreadable" }]);
    const { user } = await open("#/settings/chat", "Chat");
    await user.clear(field("command timeout"));
    await user.type(field("command timeout"), "20m");
    await user.click(save());
    expect(
      await screen.findByText(
        "Some values are invalid — see the highlighted fields.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Chat" })).toBeInTheDocument();
    expect(location.hash).toBe("#/settings/chat");
  });

  it("are a failed save when they come without a list of fields", async () => {
    const api = mockApi();
    api.put = rejected("Not a JSON object");
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    expect(await screen.findByText(/^Save failed: /)).toBeInTheDocument();
    expect(
      screen.queryByText(
        "Some values are invalid — see the highlighted fields.",
      ),
    ).not.toBeInTheDocument();
  });

  it("go away with a discard, and with a save that works", async () => {
    const api = mockApi();
    api.put = rejected([
      { loc: ["llm", "base_url"], msg: "Must be an http(s) address" },
    ]);
    const { user } = await open();
    await user.type(field("model"), "x");
    await user.click(save());
    await screen.findByText("Must be an http(s) address");
    await user.click(discard());
    expect(
      screen.queryByText("Must be an http(s) address"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "Some values are invalid — see the highlighted fields.",
      ),
    ).not.toBeInTheDocument();
    expect(link("main model")).toHaveTextContent(/^main model$/);

    await user.type(field("model"), "y");
    await user.click(save());
    await screen.findByText("Must be an http(s) address");
    api.put = undefined;
    await user.click(save());
    expect(await screen.findByText("Saved and applied.")).toBeInTheDocument();
    expect(
      screen.queryByText("Must be an http(s) address"),
    ).not.toBeInTheDocument();
    expect(field("base url")).not.toHaveAttribute("aria-invalid");
  });
});

describe("the main model's form", () => {
  it.each([
    ["main", "#/settings/llm", "Main model"],
    ["worker", "#/settings/worker", "Worker model"],
    ["decision", "#/settings/decision", "Decision model"],
  ])(
    "puts the fields of the %s model into Connection, Output, Sampling and Advanced, which holds every limit left",
    async (_name, hash, heading) => {
      mockApi();
      await open(hash, heading);
      expect(
        screen.queryByRole("region", { name: "Requests" }),
      ).not.toBeInTheDocument();
      const rows: [string, string[]][] = [
        ["Connection", ["base url", "api key", "model"]],
        ["Output", ["max output tokens", "context size", "reasoning effort"]],
        ["Sampling", ["temperature", "top p", "top k"]],
        [
          "Advanced",
          [
            "no progress for",
            "timeout",
            "max retries",
            "structured output",
            "extra body",
          ],
        ],
      ];
      for (const [title, labels] of rows) {
        const region = within(screen.getByRole("region", { name: title }));
        for (const label of labels) {
          const found =
            region.queryByLabelText(new RegExp(`^${label}`), {
              selector: "input,textarea,select",
            }) ??
            region.queryByRole("radiogroup", {
              name: new RegExp(`^${label}`, "i"),
            });
          expect(found, `${label} in ${title}`).not.toBeNull();
        }
      }
    },
  );

  it("shows no note of inheriting (that is the worker's), and its sampling values as auto", async () => {
    mockApi();
    await open();
    expect(
      screen.queryByText(/Empty base URL and API key/),
    ).not.toBeInTheDocument();
    expect(field("temperature")).toHaveAttribute("placeholder", "auto");
    expect(field("temperature")).toHaveValue(null);
    expect(field("extra body")).toHaveValue("{}");
  });

  it("offers no suggestions for the model until a test has found some", async () => {
    mockApi();
    await open();
    expect(field("model")).not.toHaveAttribute("list");
  });
});

describe("context size", () => {
  const output = () => within(screen.getByRole("region", { name: "Output" }));

  it("is a number field of the Output group of every model, with the values it has", async () => {
    mockApi();
    await open();
    expect(output().getByLabelText(/^context size/)).toHaveValue(32768);
    expect(field("context size")).toHaveAttribute("type", "number");
    expect(screen.queryByLabelText(/^draft tokens/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Loaded context|Loaded by llama-server/),
    ).not.toBeInTheDocument();
  });

  it("has the worker's own size in its form", async () => {
    mockApi();
    await open("#/settings/worker", "Worker model");
    expect(field("context size")).toHaveValue(4096);
  });

  it("says Required next to the field while a model is set and the size is empty, and not when it is typed", async () => {
    mockApi();
    const { user } = await open();
    expect(
      screen.queryByText(/^Required: the context size/),
    ).not.toBeInTheDocument();
    await user.clear(field("context size"));
    // said once, as the field's own line: under Context size, not as a line of the field before it
    const note = screen.getByText(
      "Required: the context size configured on your server.",
    );
    expect(field("context size").closest("label")).toContainElement(note);
    expect(field("context size")).toBeInvalid();
    await user.type(field("context size"), "8192");
    expect(
      screen.queryByText(/^Required: the context size/),
    ).not.toBeInTheDocument();
  });

  it("says nothing of Required for the decision model, which needs none", async () => {
    mockApi();
    const { user } = await open("#/settings/decision", "Decision model");
    await user.type(field("model"), "tiny");
    expect(
      screen.queryByText(/^Required: the context size/),
    ).not.toBeInTheDocument();
    // the empty field says what its emptiness means, as the base URL and model fields of this form do
    expect(field("context size")).toHaveAttribute("placeholder", "not needed");
  });

  it("has no placeholder for the main model's context size, which is required", async () => {
    mockApi();
    await open();
    expect(field("context size")).not.toHaveAttribute("placeholder");
  });

  it("is sent in the save as a number, and as null when emptied", async () => {
    const api = mockApi((doc) => {
      (doc.values.llm as JsonObject).model = "";
    });
    const { user } = await open();
    await user.clear(field("context size"));
    await user.type(field("context size"), "65536");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(api.puts[0]).toMatchObject({
      llm: { context_size: 65536 },
      worker: { context_size: 4096 },
    });
    await user.clear(field("context size"));
    await user.click(save());
    await waitFor(() => expect(api.puts).toHaveLength(2));
    expect(api.puts[1]).toMatchObject({ llm: { context_size: null } });
  });

  it("shows the server's 422 at the field, and takes the page to its section", async () => {
    const api = mockApi();
    api.put = () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["llm", "context_size"],
              msg: "Required: the context size configured on your server.",
              type: "value_error",
            },
          ],
        },
        { status: 422 },
      );
    const { user } = await open("#/settings/worker", "Worker model");
    await user.type(field("temperature"), "0.3");
    await user.click(save());
    await screen.findByRole("heading", { name: "Main model" });
    expect(
      screen.getAllByText(
        "Required: the context size configured on your server.",
      ).length,
    ).toBeGreaterThan(0);
    expect(link("main model 1")).toBeInTheDocument();
  });
});

describe("the chat section", () => {
  it("has no setting for how many messages or how long a tool result the model sees (compaction sizes both)", async () => {
    mockApi();
    await open("#/settings/chat", "Chat");
    expect(
      screen.queryByRole("region", { name: "What the model sees" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/^history messages/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/^max tool result chars/i),
    ).not.toBeInTheDocument();
  });

  it("has no step count and no total time limit: a chat run ends on no progress or on Stop, so only the shell command's time is left", async () => {
    mockApi();
    await open("#/settings/chat", "Chat");
    expect(
      screen.queryByRole("region", { name: "Steps" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Time limits" }),
    ).not.toBeInTheDocument();
    for (const gone of ["max steps", "worker max steps", "tool timeout"]) {
      expect(
        screen.queryByLabelText(new RegExp(`^${gone}`, "i")),
        gone,
      ).not.toBeInTheDocument();
    }
    expect(field("command timeout")).toHaveValue("5m");
  });

  it("has the shell command's time apart in an Advanced group, the same as the jobs section", async () => {
    mockApi();
    await open("#/settings/chat", "Chat");
    const advanced = within(screen.getByRole("region", { name: "Advanced" }));
    expect(advanced.getByLabelText(/^command timeout/)).toHaveValue("5m");
  });

  it("still saves, without the removed keys", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/chat", "Chat");
    await user.clear(field("command timeout"));
    await user.type(field("command timeout"), "9m");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    const chat = (api.puts[0] as { chat: Record<string, unknown> }).chat;
    expect(chat).toEqual({ command_timeout: "9m" });
  });
});

describe("the jobs section", () => {
  it("has the runs at the same time, and the step guard of an unattended job apart in Advanced; no time limit", async () => {
    mockApi();
    await open("#/settings/jobs", "Jobs");
    expect(
      within(screen.getByRole("region", { name: "Runs" })).getByLabelText(
        /^max concurrent runs/,
      ),
    ).toHaveValue(1);
    expect(
      within(screen.getByRole("region", { name: "Advanced" })).getByLabelText(
        /^max steps/,
      ),
    ).toHaveValue(12);
    expect(screen.queryByLabelText(/^timeout/i)).not.toBeInTheDocument();
  });

  it("saves the step guard of a job and nothing of the removed time limit", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/jobs", "Jobs");
    await user.clear(field("max steps"));
    await user.type(field("max steps"), "30");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { jobs: Record<string, unknown> }).jobs).toEqual({
      max_concurrent_runs: 1,
      max_steps: 30,
    });
  });
});

describe("the scripts section", () => {
  it("has the run retention and the list of secrets, empty at first", async () => {
    mockApi();
    await open("#/settings/scripts", "Scripts");
    expect(field("run retention")).toHaveValue("7d");
    expect(screen.getByRole("button", { name: "add" })).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/^name/, { selector: "input" }),
    ).not.toBeInTheDocument();
  });

  it("saves a new secret by its name and value, and the run retention", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/scripts", "Scripts");
    await user.click(screen.getByRole("button", { name: "add" }));
    await user.type(
      screen.getByLabelText(/^name/, { selector: "input" }),
      "EXAMPLE_TOKEN",
    );
    const value = screen.getByLabelText(/^value/, { selector: "input" });
    expect(value).toHaveAttribute("type", "password");
    await user.type(value, "example-secret");
    await user.clear(field("run retention"));
    await user.type(field("run retention"), "3d");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { scripts: JsonObject }).scripts).toEqual({
      run_retention: "3d",
      secrets: [{ name: "EXAMPLE_TOKEN", value: "example-secret" }],
    });
  });

  it("shows a saved secret by its name, its value as the mask, and takes it out", async () => {
    const api = mockApi((doc) => {
      (doc.values.scripts as JsonObject).secrets = [
        { name: "EXAMPLE_TOKEN", value: "********" },
      ];
    });
    const { user } = await open("#/settings/scripts", "Scripts");
    expect(screen.getByLabelText(/^name/, { selector: "input" })).toHaveValue(
      "EXAMPLE_TOKEN",
    );
    expect(
      screen.getByLabelText(/^value/, { selector: "input" }),
    ).toHaveAttribute("placeholder", "Saved — type to replace");
    await user.click(screen.getByRole("button", { name: /remove/ }));
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { scripts: JsonObject }).scripts).toEqual({
      run_retention: "7d",
      secrets: [],
    });
  });
});

describe("the no-progress limit of a model", () => {
  it.each([
    ["the main model", "#/settings/llm", "Main model"],
    ["the worker model", "#/settings/worker", "Worker model"],
  ])(
    "sits in the Advanced group of %s, in minutes, 10 by default",
    async (_name, hash, heading) => {
      mockApi();
      await open(hash, heading);
      const advanced = within(screen.getByRole("region", { name: "Advanced" }));
      expect(
        advanced.getByLabelText(/^no progress for \(minutes\)/),
      ).toHaveValue(10);
      expect(field("no progress for")).toBeInTheDocument();
    },
  );

  it("is saved with the model it belongs to", async () => {
    const api = mockApi();
    const { user } = await open();
    await user.clear(field("no progress for"));
    await user.type(field("no progress for"), "25");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(
      (api.puts[0] as { llm: Record<string, unknown> }).llm.no_progress_minutes,
    ).toBe(25);
    expect(
      (api.puts[0] as { worker: Record<string, unknown> }).worker
        .no_progress_minutes,
    ).toBe(10);
  });
});

describe("the worker model's switch", () => {
  const connection = () =>
    within(screen.getByRole("region", { name: "Connection" }));

  it("is the first control of the Connection group, on in this fixture, and its note follows it", async () => {
    mockApi();
    const { user } = await open("#/settings/worker", "Worker model");
    const toggle = connection().getByRole("switch", { name: /enabled/i });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(
      [
        ...screen
          .getByRole("region", { name: "Connection" })
          .querySelectorAll("button[role=switch], input"),
      ][0],
    ).toBe(toggle);
    expect(
      connection().getByText(/^Empty base URL and API key = the main model's/),
    ).toBeInTheDocument();
    await user.click(toggle);
    expect(
      connection().getByText("Off: the main model does the sub-tasks."),
    ).toBeInTheDocument();
    expect(connection().queryByText(/Empty base URL/)).not.toBeInTheDocument();
    expect(field("model")).toHaveValue("test-worker");
    expect(field("model")).toBeEnabled();
  });

  it("saves off, and asks for no context size while off", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/worker", "Worker model");
    await user.click(connection().getByRole("switch", { name: /enabled/i }));
    await user.clear(field("context size"));
    expect(
      screen.queryByText(/^Required: the context size/),
    ).not.toBeInTheDocument();
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(api.puts[0]).toMatchObject({
      worker: { enabled: false, model: "test-worker" },
    });
  });
});

describe("the worker model's form", () => {
  it("says an empty endpoint and key mean the main model's, and has that for the placeholder", async () => {
    mockApi();
    await open("#/settings/worker", "Worker model");
    // one sentence a line: a line never ends in the first words of the next sentence
    expect(
      screen.getByText("Empty base URL and API key = the main model's."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Empty model = the main model does the sub-tasks too."),
    ).toBeInTheDocument();
    expect(field("base url")).toHaveAttribute(
      "placeholder",
      "main model's endpoint",
    );
    expect(field("model")).toHaveValue("test-worker");
    expect(field("temperature")).toHaveValue(0.2);
    expect(field("top k")).toHaveValue(40);
    expect(field("extra body")).toHaveValue('{\n  "keep_alive": "5m"\n}');
  });

  it("has no placeholder for the endpoint on the main model", async () => {
    mockApi();
    await open();
    expect(field("base url")).not.toHaveAttribute("placeholder");
  });
});

describe("an empty address field", () => {
  it("says in its placeholder what empty means: the Telegram API's own address, no Review button", async () => {
    mockApi();
    await open("#/settings/outputs", "Outputs");
    expect(field("api url")).toHaveAttribute(
      "placeholder",
      "https://api.telegram.org",
    );
    expect(field("web url")).toHaveAttribute("placeholder", "no Review button");
  });

  it("says the judge's empty endpoint is the main model's", async () => {
    mockApi();
    await open("#/settings/benchmark", "Benchmarks");
    expect(field("judge base url")).toHaveAttribute(
      "placeholder",
      "main model's endpoint",
    );
  });
});

describe("connection test of a model", () => {
  const testButton = () =>
    screen.getByRole("button", { name: "test connection" });

  it("is a panel of the form's columns right after the Connection group, never an assist column beside the form", async () => {
    mockApi();
    const { user } = await open();
    const group = screen.getByRole("region", { name: "Connection" });
    expect(
      within(group).queryByRole("button", { name: "test connection" }),
    ).not.toBeInTheDocument();
    const test = screen.getByRole("region", { name: "Test connection" });
    // a part of the form pane's flow as the groups are: no assist column, no slot
    expect(test).toHaveClass("fd-panel");
    expect(test).not.toHaveClass("fd-col-assist");
    expect(document.querySelector(".fd-col-assist")).toBeNull();
    expect(document.querySelector(".fd-assist-slot")).toBeNull();
    const form = screen.getByRole("form", { name: "Main model" });
    expect(form).toContainElement(test);
    // a panel of the panel grid, the track right after the Connection group's
    expect(test.parentElement).toHaveClass("fd-flow", "fd-flow-grid");
    expect(test.previousElementSibling).toBe(group);
    expect(test.nextElementSibling).toBe(
      screen.getByRole("region", { name: "Output" }),
    );
    // its title is a group's, on the band, as the other groups' are
    expect(
      within(test).getByRole("heading", { level: 3, name: "Test connection" }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^test/ })).toHaveLength(1);
    await user.click(testButton());
    expect(
      await within(test).findByText(/^Model replied/),
    ).toBeInTheDocument();
  });

  it("says what the test does as a sentence in sans text, never as mono meta", async () => {
    mockApi();
    await open();
    const note = screen.getByText(
      /Checks the endpoint and model, then runs one tool call and one structured answer/,
    );
    expect(note).not.toHaveClass("fd-meta");
    expect(note).toBeInstanceOf(HTMLParagraphElement);
  });

  it("says what a worker model's empty fields mean in the text colour in the Connection group", async () => {
    mockApi();
    await open("#/settings/worker", "Worker model");
    const note = within(
      screen.getByRole("region", { name: "Connection" }),
    ).getByText(/^Empty base URL and API key = the main model/);
    expect(note).not.toHaveClass("fd-meta");
  });

  it("sends the values in the form, and says what came back", async () => {
    const api = mockApi();
    const { user } = await open();
    await user.type(field("model"), "-x"); // (unsaved values are tested, as the text says)
    await user.click(testButton());
    expect(
      await screen.findByText("Model replied “pong” in 0.42s. Tool call OK."),
    ).toBeInTheDocument();
    expect(screen.getByText("Structured answer OK.")).toBeInTheDocument();
    expect(api.tests).toHaveLength(1);
    expect(api.tests[0].path).toBe("/api/settings/test-llm?profile=main");
    expect(api.tests[0].body).toMatchObject({
      base_url: "http://llm.test:11434/v1",
      model: "test-main-x",
    });
    expect(screen.getAllByText("ok").length).toBe(2);
  });

  it("tests the worker profile on the worker page", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/worker", "Worker model");
    await user.click(testButton());
    await screen.findByText(/^Model replied/);
    expect(api.tests[0].path).toBe("/api/settings/test-llm?profile=worker");
    expect(api.tests[0].body).toMatchObject({ model: "test-worker" });
  });

  it("notes a model the endpoint does not list, and a reply that is empty", async () => {
    const api = mockApi();
    api.llmTest = {
      ...llmTestOk,
      reply: "",
      tool_call: false,
      model_listed: false,
      structured_output: null,
    };
    const { user } = await open();
    await user.click(testButton());
    expect(
      await screen.findByText(
        "Model replied “(empty)” in 0.42s. Note: the endpoint's model list doesn't include this model name.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Structured answer OK.")).not.toBeInTheDocument();
  });

  it("adds the models of the endpoint as suggestions for the model fields", async () => {
    const api = mockApi();
    api.llmTest = {
      ...llmTestOk,
      models: ["alpha-7b", "beta-70b", "gamma-1b"],
    };
    const { user } = await open();
    await user.click(testButton());
    expect(
      await screen.findByText(
        /3 models available — suggestions added to the Model field\./,
      ),
    ).toBeInTheDocument();
    const list = field("model").getAttribute("list");
    expect(list).toBeTruthy();
    const options = Array.from(
      document.getElementById(list!)!.querySelectorAll("option"),
    ).map((o) => o.getAttribute("value"));
    expect(options).toEqual(["alpha-7b", "beta-70b", "gamma-1b"]);
    // the worker's model field is offered the same
    await user.click(link("worker model"));
    await screen.findByRole("heading", { name: "Worker model" });
    const workerList = field("model").getAttribute("list");
    expect(workerList).toBeTruthy();
    expect(
      document.getElementById(workerList!)!.querySelectorAll("option"),
    ).toHaveLength(3);
  });

  it("says failed with the error the test gives, or a plain failure without one", async () => {
    const api = mockApi();
    api.llmTest = { ok: false, error: "401 Unauthorized" };
    const { user } = await open();
    await user.click(testButton());
    expect(await screen.findByText("401 Unauthorized")).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
    api.llmTest = { ok: false };
    await user.click(testButton());
    expect(await screen.findByText("The test failed.")).toBeInTheDocument();
    expect(screen.queryByText("401 Unauthorized")).not.toBeInTheDocument();
  });

  it("says the test could not run when the request fails", async () => {
    const api = mockApi();
    api.llmTest = () =>
      HttpResponse.json({ detail: "Worker is down" }, { status: 502 });
    const { user } = await open();
    await user.click(testButton());
    expect(
      await screen.findByText("The test could not run: Worker is down"),
    ).toBeInTheDocument();
    expect(off(testButton())).toBe(false);
  });

  it("shows testing… while it runs and takes only one test at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = mockApi();
    api.llmTest = async () => {
      await gate;
      return HttpResponse.json(llmTestOk);
    };
    const { user } = await open();
    await user.click(testButton());
    const running = await screen.findByRole("button", { name: "testing…" });
    expect(off(running)).toBe(true);
    release();
    await screen.findByText(/^Model replied/);
    expect(api.tests).toHaveLength(1);
    expect(off(testButton())).toBe(false);
  });

  it("takes the result away when the values are edited, and drops an answer that comes after an edit", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = mockApi();
    const { user } = await open();
    await user.click(testButton());
    await screen.findByText(/^Model replied/);
    await user.type(field("model"), "x");
    expect(screen.queryByText(/^Model replied/)).not.toBeInTheDocument();

    api.llmTest = async () => {
      await gate;
      return HttpResponse.json(llmTestOk);
    };
    await user.click(testButton());
    await waitFor(() => expect(api.tests).toHaveLength(2));
    await user.type(field("model"), "y");
    release();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/^Model replied/)).not.toBeInTheDocument();
    expect(off(testButton())).toBe(false);
  });
});

describe("connection test of the benchmark judge", () => {
  const BENCHMARKS = "#/settings/benchmark";
  const testButton = () =>
    screen.getByRole("button", { name: "test connection" });
  const judgeOpen = () => open(BENCHMARKS, "Benchmarks");
  const judgeOk = { ...llmTestOk, tool_call: false, reply: "check-ab12cd" };

  it("is the assist column beside the Judge group; the pass score is in a group of its own", async () => {
    mockApi();
    await judgeOpen();
    const group = screen.getByRole("region", { name: "Judge" });
    for (const name of ["judge base url", "judge api key", "judge model"]) {
      expect(
        within(group).getByLabelText(new RegExp(`^${name}`, "i"), {
          selector: "input",
        }),
      ).toBeInTheDocument();
    }
    expect(
      within(group).queryByRole("button", { name: "test connection" }),
    ).not.toBeInTheDocument();
    const test = screen.getByRole("region", { name: "Test connection" });
    expect(test).not.toHaveClass("fd-col-assist");
    expect(test.parentElement).toHaveClass("fd-flow");
    expect(
      within(test).getByRole("button", { name: "test connection" }),
    ).toBeInTheDocument();
    expect(
      within(test).getByText(
        /Checks the endpoint and model, then runs one structured answer/,
      ),
    ).toBeInTheDocument();
    const fit = screen.getByRole("region", { name: "Fit" });
    expect(within(fit).getByLabelText(/^pass score/i)).toBeInTheDocument();
    expect(
      within(fit).queryByRole("button", { name: /test/ }),
    ).not.toBeInTheDocument();
    // a part of the form's columns between the Judge group and Fit
    expect(test.previousElementSibling).toBe(group);
    expect(test.nextElementSibling).toBe(fit);
  });

  it("tests the judge with the values in the form (the key as the mask), and says what came back", async () => {
    const api = mockApi((doc) => {
      (doc.values.benchmark as JsonObject).judge_api_key = "********";
    });
    api.llmTest = judgeOk;
    const { user } = await judgeOpen();
    await user.type(field("judge model"), "-x"); // (unsaved values are tested)
    await user.click(testButton());
    expect(
      await screen.findByText("Model replied “check-ab12cd” in 0.42s."),
    ).toBeInTheDocument();
    expect(screen.getByText("Structured answer OK.")).toBeInTheDocument();
    expect(api.tests).toHaveLength(1);
    expect(api.tests[0].path).toBe("/api/settings/test-llm?profile=judge");
    expect(api.tests[0].body).toEqual({
      judge_base_url: "",
      judge_api_key: "********",
      judge_model: "test-judge-x",
    });
  });

  it("says failed with the error the test gives", async () => {
    const api = mockApi();
    api.llmTest = {
      ok: false,
      error: "The endpoint has no model named 'test-judge'.",
    };
    const { user } = await judgeOpen();
    await user.click(testButton());
    expect(
      await screen.findByText("The endpoint has no model named 'test-judge'."),
    ).toBeInTheDocument();
    expect(screen.getByText("failed")).toBeInTheDocument();
  });

  it("adds the models of the endpoint as suggestions for the Judge model field", async () => {
    const api = mockApi();
    api.llmTest = { ...judgeOk, models: ["alpha-7b", "beta-70b"] };
    const { user } = await judgeOpen();
    await user.click(testButton());
    expect(
      await screen.findByText(
        /2 models available — suggestions added to the Model field\./,
      ),
    ).toBeInTheDocument();
    const list = field("judge model").getAttribute("list");
    expect(list).toBeTruthy();
    const options = Array.from(
      document.getElementById(list!)!.querySelectorAll("option"),
    ).map((o) => o.getAttribute("value"));
    expect(options).toEqual(["alpha-7b", "beta-70b"]);
  });

  it("takes the result away when the judge's values are edited, not when the pass score is", async () => {
    const api = mockApi();
    api.llmTest = judgeOk;
    const { user } = await judgeOpen();
    await user.click(testButton());
    await screen.findByText(/^Model replied/);
    await user.clear(field("pass score"));
    await user.type(field("pass score"), "70");
    expect(screen.getByText(/^Model replied/)).toBeInTheDocument();
    await user.type(field("judge base url"), "http://judge.test/v1");
    expect(screen.queryByText(/^Model replied/)).not.toBeInTheDocument();
    expect(off(testButton())).toBe(false);
  });

  it("shows testing… while it runs and takes only one test at a time", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const api = mockApi();
    api.llmTest = async () => {
      await gate;
      return HttpResponse.json(judgeOk);
    };
    const { user } = await judgeOpen();
    await user.click(testButton());
    expect(off(await screen.findByRole("button", { name: "testing…" }))).toBe(
      true,
    );
    release();
    await screen.findByText(/^Model replied/);
    expect(api.tests).toHaveLength(1);
  });
});

describe("other sections", () => {
  it("lists the MCP servers as cards, and a new server is saved with the others", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/mcp", "MCP servers");
    expect(
      screen.getByRole("button", { name: "test-server" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Dry run" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    // the one switch of the section stands in a group whose title says what it is about, not in a panel with no title
    expect(
      screen.getByRole("switch", { name: "Dry run" }).closest("section"),
    ).toHaveAccessibleName("Write calls");
    await user.click(
      within(
        screen.getByRole("heading", { name: "Servers" }).closest("section")!,
      ).getByRole("button", { name: "add" }),
    );
    await user.type(
      screen
        .getAllByLabelText(/^name/, { selector: "input:not([aria-label])" })
        .at(-1)!,
      "third",
    );
    await user.click(save());
    await screen.findByText("Saved and applied.");
    const servers = (api.puts[0] as { mcp: { servers: JsonObject[] } }).mcp
      .servers;
    expect(servers.map((s) => s.name)).toEqual([
      "test-server",
      "second-server",
      "third",
    ]);
    expect(servers[2]).toMatchObject({
      enabled: true,
      url: "",
      transport: "auto",
      timeout: "30s",
      default_policy: "approve",
      tool_filter: [],
      headers: [],
    });
  });

  it("lists the MCP servers as a table: the switch, the name, the values, remove, then the address taking the rest of the row", async () => {
    mockApi();
    await open("#/settings/mcp", "MCP servers");
    const table = screen.getByRole("table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["enabled", "name", "transport", "auth", "", "url"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    const cells = within(rows[1]).getAllByRole("cell");
    expect(
      within(within(rows[0]).getAllByRole("cell")[0]).getByText("on"),
    ).toBeInTheDocument();
    expect(cells[0]).toHaveTextContent("off");
    expect(cells[1]).toHaveTextContent("second-server");
    expect(cells[5]).toHaveTextContent(/^https?:\/\//);
    expect(
      within(cells[4]).getByRole("button", { name: "remove second-server" }),
    ).toBeInTheDocument();
    // stacks into blocks below 640px; the address takes the rest of the row (Td fill), as the text of every table of
    // records does, so the table spans its panel, and remove stands right before it, by the server's words on a wide window
    expect(table).toHaveClass("fd-table-stack");
    expect(table.querySelectorAll("td.fd-cut")).toHaveLength(0);
    for (const row of rows)
      expect(within(row).getAllByRole("cell").map((td) => td.classList.contains("fd-fill"))).toEqual([false, false, false, false, false, true]);
    // no server's form is open until its name is chosen
    expect(
      screen.queryByRole("region", { name: "Connection" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("group", { name: /auth/i }),
    ).not.toBeInTheDocument();
  });

  it("opens a server's form under the table by its name, and closes it again", async () => {
    mockApi();
    const { user } = await open("#/settings/mcp", "MCP servers");
    await user.click(screen.getByRole("button", { name: "test-server" }));
    expect(screen.getByRole("button", { name: "test-server" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const form = screen
      .getByRole("heading", { level: 2, name: "test-server" })
      .closest("section")!;
    expect(
      within(form).getByRole("region", { name: "Connection" }),
    ).toBeInTheDocument();
    expect(
      within(form).getByRole("button", { name: "load tools" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "false");
    await user.click(
      within(form).getByRole("button", { name: "close test-server" }),
    );
    expect(
      screen.queryByRole("heading", { level: 2, name: "test-server" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "test-server" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("removes a server from its row and saves the rest", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/mcp", "MCP servers");
    await user.click(
      screen.getByRole("button", { name: "remove test-server" }),
    );
    expect(
      screen.queryByRole("button", { name: "test-server" }),
    ).not.toBeInTheDocument();
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(
      (api.puts[0] as { mcp: { servers: JsonObject[] } }).mcp.servers.map(
        (x) => x.name,
      ),
    ).toEqual(["second-server"]);
  });

  it("opens the form of a server with an error at its field, and keeps the table", async () => {
    const api = mockApi();
    api.put = () =>
      HttpResponse.json(
        {
          detail: [
            { loc: ["mcp", "servers", 1, "url"], msg: "Address is wrong" },
          ],
        },
        { status: 422 },
      );
    const { user } = await open("#/settings/mcp", "MCP servers");
    await user.click(screen.getByRole("switch", { name: "Dry run" }));
    await user.click(save());
    expect(await screen.findByText("Address is wrong")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "second-server" }),
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "test-server" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("gives every section an intro line over its form: the section's description", async () => {
    mockApi();
    const { user } = await open("#/settings/general", "General");
    const intros: Record<string, string> = {
      general: "The service itself",
      chat: "The chat page",
      storage: "How long the monitor keeps",
      mcp: "The MCP servers whose tools",
    };
    for (const [section, text] of Object.entries(intros)) {
      await user.selectOptions(
        screen.getByRole("combobox", { name: "section" }),
        section,
      );
      expect(
        screen.getByText(new RegExp(`^${text}`)),
        section,
      ).toBeInTheDocument();
    }
  });

  it("names the sections in the list from L and in one select below it (the page shows both, the kit hides one by width)", async () => {
    mockApi();
    await open("#/settings/general", "General");
    const nav = within(
      screen.getByRole("navigation", { name: "Settings sections" }),
    );
    const select = screen.getByRole("combobox", { name: "section" });
    expect(within(select).getAllByRole("option")).toHaveLength(
      nav.getAllByRole("link").length,
    );
  });

  it("tests the Telegram bot with the values in the form, in a mode of its own too", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/outputs", "Outputs");
    await user.click(screen.getByRole("button", { name: "send test message" }));
    expect(await screen.findByText("Bot is reachable.")).toBeInTheDocument();
    expect(api.connTests[0].path).toBe("/api/settings/test/telegram?mode=send");
    expect(api.connTests[0].body).toMatchObject({
      enabled: false,
      allowed_chat_ids: [1001, 1002],
      new_session_after: "6h",
    });
    await user.click(screen.getByRole("button", { name: "test connection" }));
    await waitFor(() => expect(api.connTests).toHaveLength(2));
    expect(api.connTests[1].path).toBe("/api/settings/test/telegram");
  });

  it("shows the bot's fields as the form's own groups, its tests in the Test connection panel right after the Telegram group", async () => {
    mockApi();
    const { user } = await open("#/settings/outputs", "Outputs");
    const group = screen.getByRole("region", { name: "Telegram" });
    for (const name of ["token", "allowed chat ids"]) {
      expect(
        within(group).getByLabelText(new RegExp(`^${name}`, "i")),
      ).toBeInTheDocument();
    }
    // the group is a panel of its own, its title on the band; what the bot is (its schema's description) is what the
    // section is: the line over the form, as every section's description, not a note inside the group
    expect(group).toHaveClass("fd-panel");
    expect(group.querySelector(":scope > .fd-panel-head h3")).toHaveTextContent(
      "Telegram",
    );
    const note = screen.getByText("The bot for chatting with the monitor.");
    expect(
      group.contains(note),
      "the bot's description is no note of its group",
    ).toBe(false);
    // the section's description is the note beside the section's name over the form's columns (Cols title)
    expect(note).toHaveClass("fd-head-note");
    expect(note.closest(".fd-cols-led > .fd-section-head")).not.toBeNull();
    expect(
      note.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(group).getByLabelText(/^token/i)).toBeInTheDocument();
    expect(
      within(group).queryByRole("button", { name: /test/ }),
    ).not.toBeInTheDocument();
    const assist = screen.getByRole("region", { name: "Test connection" });
    expect(assist).not.toHaveClass("fd-col-assist");
    expect(assist.parentElement).toHaveClass("fd-flow");
    expect(
      within(assist).getByText(
        /^Checks the bot token with the values in the form/,
      ),
    ).not.toHaveClass("fd-meta");
    expect(
      within(assist).getByRole("button", { name: "send test message" }),
    ).toBeInTheDocument();
    // a part of the form's columns between the Telegram group and Messages
    const messages = screen.getByRole("region", { name: "Messages" });
    expect(assist.previousElementSibling).toBe(group);
    expect(assist.nextElementSibling).toBe(messages);
    expect(
      within(messages).queryByRole("button", { name: /test/ }),
    ).not.toBeInTheDocument();
    await user.click(
      within(assist).getByRole("button", { name: "test connection" }),
    );
    expect(
      await within(assist).findByText("Bot is reachable."),
    ).toBeInTheDocument();
  });

  it("marks a duration that is no duration, and sends what was typed on save", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/storage", "Data retention");
    await user.clear(field("retention"));
    await user.type(field("retention"), "soon");
    expect(field("retention")).toHaveAttribute("aria-invalid", "true");
    await user.clear(field("retention"));
    await user.type(field("retention"), "90d");
    expect(field("retention")).not.toHaveAttribute("aria-invalid");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { storage: JsonObject }).storage.retention).toBe(
      "90d",
    );
  });

  it("flips a switch of the approvals and logs sections and saves it", async () => {
    const api = mockApi();
    const { user } = await open("#/settings/logs", "Logs");
    await user.click(screen.getByRole("switch", { name: "Store bodies" }));
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect((api.puts[0] as { logs: JsonObject }).logs.store_bodies).toBe(false);
    expect((api.puts[0] as { logs: JsonObject }).logs.llm_trace).toBe(true);
  });
});

describe("the decision model's form", () => {
  const EMPTY_NOTE =
    "Empty model = the worker model makes these calls (domain selection, read/write marks, classification).";
  const FILLED_NOTE = "Empty base URL and API key = the worker model's.";
  const OFF_NOTE =
    "Off: the worker model makes these calls, the main model when the worker is off.";
  const open_ = () => open("#/settings/decision", "Decision model");
  const switchOn = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      within(screen.getByRole("region", { name: "Connection" })).getByRole(
        "switch",
        { name: /enabled/i },
      ),
    );
  };

  it("is a section after the worker model, with the schema's note and an icon, empty by default", async () => {
    mockApi();
    await open_();
    expect(
      screen.getByText(/^A small, fast model for the short internal calls/),
    ).toBeInTheDocument();
    expect(field("model")).toHaveValue("");
    expect(field("base url")).toHaveValue("");
    expect(location.hash).toBe("#/settings/decision");
  });

  it("says, while the model is empty, that the worker model makes the calls, and its fields ask for the worker model", async () => {
    mockApi();
    const { user } = await open_();
    await switchOn(user);
    const connection = within(
      screen.getByRole("region", { name: "Connection" }),
    );
    expect(connection.getByText(EMPTY_NOTE)).toBeInTheDocument();
    expect(connection.queryByText(FILLED_NOTE)).not.toBeInTheDocument();
    expect(field("base url")).toHaveAttribute(
      "placeholder",
      "worker model's endpoint",
    );
    expect(field("model")).toHaveAttribute("placeholder", "worker model");
  });

  it("says, once a model is typed, that an empty base URL and API key are the worker model's (the note follows the field)", async () => {
    mockApi();
    const { user } = await open_();
    await switchOn(user);
    await user.type(field("model"), "tiny");
    const connection = within(
      screen.getByRole("region", { name: "Connection" }),
    );
    expect(connection.getByText(FILLED_NOTE)).toBeInTheDocument();
    expect(connection.queryByText(/Empty model/)).not.toBeInTheDocument();
    await user.clear(field("model"));
    expect(connection.getByText(EMPTY_NOTE)).toBeInTheDocument();
    expect(connection.queryByText(FILLED_NOTE)).not.toBeInTheDocument();
  });

  it("has the switch first in the Connection group, off by default, and says what does the work while it is off", async () => {
    mockApi();
    const { user } = await open_();
    const connection = within(
      screen.getByRole("region", { name: "Connection" }),
    );
    const toggle = connection.getByRole("switch", { name: /enabled/i });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    const controls = [
      ...screen
        .getByRole("region", { name: "Connection" })
        .querySelectorAll("button[role=switch], input"),
    ];
    expect(controls[0]).toBe(toggle);
    expect(connection.getByText(OFF_NOTE)).toBeInTheDocument();
    expect(connection.queryByText(EMPTY_NOTE)).not.toBeInTheDocument();
    // the other fields stay editable while it is off
    await user.type(field("model"), "tiny");
    expect(field("model")).toHaveValue("tiny");
    expect(connection.getByText(OFF_NOTE)).toBeInTheDocument();
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(connection.queryByText(OFF_NOTE)).not.toBeInTheDocument();
    expect(connection.getByText(FILLED_NOTE)).toBeInTheDocument();
  });

  it("saves the switch with the rest and tests the form's model while it is off", async () => {
    const api = mockApi();
    const { user } = await open_();
    await user.type(field("model"), "tiny");
    await user.click(screen.getByRole("button", { name: "test connection" }));
    await screen.findByText(/^Model replied/);
    expect(api.tests[0].body).toMatchObject({ enabled: false, model: "tiny" });
    await switchOn(user);
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(api.puts[0]).toMatchObject({
      decision: { enabled: true, model: "tiny" },
      worker: { enabled: true },
    });
  });

  it("gives the other models' model field no placeholder", async () => {
    mockApi();
    await open();
    expect(field("model")).not.toHaveAttribute("placeholder");
  });

  it("says its test runs one structured answer, not a tool call", async () => {
    mockApi();
    await open_();
    const assist = within(
      screen.getByRole("region", { name: "Test connection" }),
    );
    expect(
      assist.getByText(
        "Checks the endpoint and model, then runs one structured answer with the values in the form (saved or not).",
      ),
    ).toBeInTheDocument();
    expect(assist.queryByText(/one tool call/)).not.toBeInTheDocument();
  });

  it("tests the decision profile with the values in the form", async () => {
    const api = mockApi();
    const { user } = await open_();
    await user.type(field("model"), "tiny");
    await user.click(screen.getByRole("button", { name: "test connection" }));
    await screen.findByText(/^Model replied/);
    expect(api.tests[0].path).toBe("/api/settings/test-llm?profile=decision");
    expect(api.tests[0].body).toMatchObject({ base_url: "", model: "tiny" });
  });

  it("shows the test's failure when no model is set", async () => {
    const api = mockApi();
    api.llmTest = {
      ok: false,
      error: "No decision model set: the worker model makes these calls.",
    };
    const { user } = await open_();
    await user.click(screen.getByRole("button", { name: "test connection" }));
    expect(
      await screen.findByText(
        "No decision model set: the worker model makes these calls.",
      ),
    ).toBeInTheDocument();
  });

  it("offers the models a test found as suggestions for its model", async () => {
    const api = mockApi();
    api.llmTest = { ...llmTestOk, models: ["tiny-a", "tiny-b"] };
    const { user } = await open_();
    await user.click(screen.getByRole("button", { name: "test connection" }));
    await screen.findByText(/^Model replied/);
    const list = field("model").getAttribute("list");
    expect(list).toBeTruthy();
    expect(
      [...document.querySelectorAll(`datalist#${list} option`)].map((o) =>
        o.getAttribute("value"),
      ),
    ).toEqual(["tiny-a", "tiny-b"]);
  });

  it("is saved in its own part of the save, with the context size as a number", async () => {
    const api = mockApi();
    const { user } = await open_();
    await user.type(field("model"), "tiny");
    await user.type(field("context size"), "2048");
    await user.click(save());
    await screen.findByText("Saved and applied.");
    expect(api.puts[0]).toMatchObject({
      decision: { model: "tiny", context_size: 2048 },
      worker: { model: "test-worker" },
    });
  });

  it("shows the error the server found in it, in the section list and at the field", async () => {
    const api = mockApi();
    api.put = () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["decision", "model"],
              msg: "Ollama refused: no such model",
              type: "value_error",
            },
          ],
        },
        { status: 422 },
      );
    const { user } = await open("#/settings/llm", "Main model");
    await user.click(link("main model"));
    await user.type(field("model"), "-x");
    await user.click(save());
    await screen.findByRole("heading", { name: "Decision model" });
    expect(
      screen.getByText("Ollama refused: no such model"),
    ).toBeInTheDocument();
    expect(link("decision model 1")).toBeInTheDocument();
  });
});

describe("SettingsPage: reads images (ASM-46)", () => {
  it("is a switch in the Connection group of the main model, off by default, and saves with the rest", async () => {
    const state = mockApi();
    const { user } = await open("#/settings/llm", "Main model");
    const connection = within(
      screen.getByRole("region", { name: "Connection" }),
    );
    const toggle = connection.getByRole("switch", { name: /reads images/i });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(toggle).toBeChecked();
    await user.click(save());
    await waitFor(() => expect(state.puts).toHaveLength(1));
    expect(((state.puts[0] as JsonObject).llm as JsonObject).reads_images).toBe(
      true,
    );
  });

  it.each([
    ["worker", "#/settings/worker", "Worker model"],
    ["decision", "#/settings/decision", "Decision model"],
  ])("is not on the %s model's form", async (_name, hash, heading) => {
    mockApi();
    await open(hash, heading);
    expect(
      screen.queryByRole("switch", { name: /reads images/i }),
    ).not.toBeInTheDocument();
  });
});
