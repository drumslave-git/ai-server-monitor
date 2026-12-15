// The app shell: hash routing, the title of the page, the rail (nav, badge, version, lamp, text size).
// The eight pages are replaced by stubs that print the params they got: their own tests live elsewhere.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../../../src/App";
import { automationRunning, hardware, info, settingsShell, status } from "../../mocks/fixtures/shell";
import { server } from "../../mocks/server";
import { FakeEventSource, installFakeEventSource } from "./fake-event-source";

vi.mock("../../../src/pages/Dashboard", () => ({ DashboardPage: () => <div>dashboard page</div> }));
vi.mock("../../../src/pages/Jobs", () => ({ JobsPage: ({ params }: { params: string[] }) => <div>jobs page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Approvals", () => ({ ApprovalsPage: ({ params }: { params: string[] }) => <div>approvals page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Proposals", () => ({ ProposalsPage: ({ params }: { params: string[] }) => <div>proposals page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Chat", () => ({ ChatPage: () => <div>chat page</div> }));
vi.mock("../../../src/pages/McpTools", () => ({ McpToolsPage: () => <div>mcp page</div> }));
vi.mock("../../../src/pages/Memory", () => ({ MemoryPage: ({ params }: { params: string[] }) => <div>memory page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Benchmarks", () => ({ BenchmarksPage: ({ params }: { params: string[] }) => <div>benchmarks page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Logs", () => ({ LogsPage: ({ params }: { params: string[] }) => <div>logs page [{params.join("|")}]</div> }));
vi.mock("../../../src/pages/Settings", () => ({ SettingsPage: () => <div>settings page</div> }));

installFakeEventSource();

const PAGE_LINKS = ["dashboard", "jobs", "rules", "approvals", "proposals", "chat", "mcp tools", "memory", "models", "benchmarks", "logs", "settings"];

function renderAt(hash: string) {
  location.hash = hash;
  return render(<App />);
}

/** Wait until a request has been answered and the page had time to act on the answer. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

beforeEach(() => {
  // live.ts keeps one connection for the whole file: start every test "not connected".
  FakeEventSource.instances.at(-1)?.fail();
});

afterEach(async () => {
  // Let the requests the shell sent on mount finish before the page is torn down (an aborted fetch is noise).
  await settle();
  location.hash = "";
  document.title = "";
  document.documentElement.style.fontSize = "";
});

describe("routing", () => {
  it("shows the dashboard for an empty address, with its title, and marks it in both navigations", async () => {
    renderAt("");
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
    expect(document.title).toBe("Dashboard · AI Server Monitor");
    for (const link of screen.getAllByRole("link", { name: "dashboard" })) expect(link).toHaveAttribute("aria-current", "page");
    expect(screen.getAllByRole("link", { current: "page" })).toHaveLength(2);
  });

  it.each([
    ["jobs", "Jobs", "jobs page []", "jobs"],
    ["approvals", "Approvals", "approvals page []", "approvals"],
    ["proposals", "Proposals", "proposals page []", "proposals"],
    ["chat", "Chat", "chat page", "chat"],
    ["mcp", "MCP tools", "mcp page", "mcp tools"],
    ["memory", "Memory", "memory page []", "memory"],
    ["benchmarks", "Benchmarks", "benchmarks page []", "benchmarks"],
    ["logs", "Logs", "logs page []", "logs"],
    ["settings", "Settings", "settings page", "settings"],
  ])("#/%s shows that page, titles the tab %s and marks %s in the navigation", async (key, title, text, linkName) => {
    renderAt(`#/${key}`);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText("dashboard page")).not.toBeInTheDocument();
    expect(document.title).toBe(`${title} · AI Server Monitor`);
    const current = screen.getAllByRole("link", { current: "page" });
    expect(current).toHaveLength(2);
    for (const link of current) expect(link).toHaveAccessibleName(linkName);
  });

  it("passes the rest of the address to the page as params", async () => {
    renderAt("#/approvals/12");
    expect(await screen.findByText("approvals page [12]")).toBeInTheDocument();
  });

  it("passes every further segment, and ignores a trailing or doubled slash", async () => {
    renderAt("#/jobs/test:disk//runs/41/");
    expect(await screen.findByText("jobs page [test:disk|runs|41]")).toBeInTheDocument();
  });

  it("passes the params of the logs page", async () => {
    renderAt("#/logs/llm/for/job/x");
    expect(await screen.findByText("logs page [llm|for|job|x]")).toBeInTheDocument();
  });

  it("accepts an address without the slash after the hash", async () => {
    renderAt("#jobs");
    expect(await screen.findByText("jobs page []")).toBeInTheDocument();
  });

  it("falls back to the dashboard for an unknown page, and keeps its params to itself", async () => {
    renderAt("#/nowhere/1");
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
    expect(document.title).toBe("Dashboard · AI Server Monitor");
    expect(screen.getAllByRole("link", { current: "page" })[0]).toHaveAccessibleName("dashboard");
  });

  it("does not take a page name from the middle of the address", async () => {
    renderAt("#/x/jobs");
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
  });

  it("follows the address when it changes, and the title with it", async () => {
    renderAt("#/jobs");
    expect(await screen.findByText("jobs page []")).toBeInTheDocument();
    act(() => {
      location.hash = "#/approvals/7";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByText("approvals page [7]")).toBeInTheDocument();
    expect(screen.queryByText("jobs page []")).not.toBeInTheDocument();
    expect(document.title).toBe("Approvals · AI Server Monitor");
    act(() => {
      location.hash = "";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
    expect(document.title).toBe("Dashboard · AI Server Monitor");
  });

  it("stops listening for address changes when it is closed", () => {
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { unmount } = renderAt("#/jobs");
    const added = add.mock.calls.filter(([type]) => type === "hashchange").map(([, listener]) => listener);
    expect(added).toHaveLength(1);
    expect(remove.mock.calls.filter(([type]) => type === "hashchange")).toHaveLength(0);
    unmount();
    expect(remove.mock.calls.filter(([type]) => type === "hashchange").map(([, listener]) => listener)).toEqual(added);
    add.mockRestore();
    remove.mockRestore();
  });
});

describe("navigation", () => {
  it("has the same twelve links, in order, in the rail and in the bottom bar", () => {
    renderAt("");
    const navs = screen.getAllByRole("navigation", { name: "Main" });
    expect(navs).toHaveLength(2);
    for (const nav of navs) {
      const links = within(nav).getAllByRole("link");
      expect(links.map((a) => a.textContent)).toEqual(PAGE_LINKS);
      expect(links.map((a) => a.getAttribute("href"))).toEqual(["#/dashboard", "#/jobs", "#/rules", "#/approvals", "#/proposals", "#/chat", "#/mcp", "#/memory", "#/models", "#/benchmarks", "#/logs", "#/settings"]);
    }
  });

  it("marks only the page that is open", () => {
    renderAt("#/chat");
    const nav = screen.getAllByRole("navigation", { name: "Main" })[0];
    const marked = within(nav)
      .getAllByRole("link")
      .filter((a) => a.hasAttribute("aria-current"));
    expect(marked.map((a) => a.textContent)).toEqual(["chat"]);
  });
});

describe("pending approvals badge", () => {
  const serveStatus = (pending: number) => server.use(http.get("/api/status", () => HttpResponse.json({ ...status, pending_approvals: pending })));

  it("shows no number while nothing waits", async () => {
    serveStatus(0);
    renderAt("");
    await settle();
    for (const link of screen.getAllByRole("link", { name: /approvals/ })) expect(link).toHaveAccessibleName("approvals");
  });

  it("shows the number of waiting approvals beside the approvals link, in both navigations, and nowhere else", async () => {
    serveStatus(3);
    renderAt("");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "approvals 3" })).toHaveLength(2));
    expect(screen.getAllByRole("link", { name: "jobs" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "chat" })).toHaveLength(2);
  });

  it("shows nothing and does not break when the status cannot be read", async () => {
    server.use(http.get("/api/status", () => HttpResponse.json({ detail: "down" }, { status: 500 })));
    renderAt("");
    await settle();
    expect(screen.getAllByRole("link", { name: "approvals" })).toHaveLength(2);
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
  });

  it("keeps the count of the newest read when an older, slower one lands after it", async () => {
    let asked = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let late = false;
    server.use(
      http.get("/api/status", async () => {
        asked += 1;
        if (asked === 1) {
          await gate;
          late = true;
          return HttpResponse.json({ ...status, pending_approvals: 1, pending_proposals: 1 });
        }
        return HttpResponse.json({ ...status, pending_approvals: 4, pending_proposals: 5 });
      }),
    );
    renderAt("");
    await waitFor(() => expect(asked).toBe(1));
    act(() => FakeEventSource.current().emit("approval.pending", { id: 5 }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "approvals 4" })).toHaveLength(2));
    release();
    await waitFor(() => expect(late).toBe(true));
    await settle();
    expect(screen.getAllByRole("link", { name: "approvals 4" })).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: "proposals 5" })).toHaveLength(2);
  });

  it("asks again when an approval or an action event arrives, and ignores the other events", async () => {
    let pending = 1;
    let asked = 0;
    server.use(
      http.get("/api/status", () => {
        asked += 1;
        return HttpResponse.json({ ...status, pending_approvals: pending });
      }),
    );
    renderAt("");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "approvals 1" })).toHaveLength(2));
    const before = asked;

    act(() => FakeEventSource.current().emit("job.finished", { slug: "x" }));
    act(() => FakeEventSource.current().emit("chat.message", {}));
    await settle();
    expect(asked).toBe(before);

    pending = 2;
    act(() => FakeEventSource.current().emit("approval.pending", { id: 5 }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "approvals 2" })).toHaveLength(2));

    pending = 0;
    act(() => FakeEventSource.current().emit("action.result", { id: 5 }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "approvals" })).toHaveLength(2));
    expect(asked).toBeGreaterThan(before);
  });
});

describe("pending proposals badge", () => {
  it("shows the number of proposals that wait beside the proposals link, in both navigations, and nowhere else", async () => {
    server.use(http.get("/api/status", () => HttpResponse.json({ ...status, pending_proposals: 2 })));
    renderAt("");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "proposals 2" })).toHaveLength(2));
    expect(screen.getAllByRole("link", { name: "approvals" })).toHaveLength(2);
  });

  it("asks again when a proposal is made or decided", async () => {
    let waiting = 1;
    server.use(http.get("/api/status", () => HttpResponse.json({ ...status, pending_proposals: waiting })));
    renderAt("");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "proposals 1" })).toHaveLength(2));
    waiting = 3;
    act(() => FakeEventSource.current().emit("proposal.created", { id: 9 }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "proposals 3" })).toHaveLength(2));
    waiting = 0;
    act(() => FakeEventSource.current().emit("proposal.decided", { id: 9 }));
    await waitFor(() => expect(screen.getAllByRole("link", { name: "proposals" })).toHaveLength(2));
  });
});

/** Matches the element that holds this whole line (the rail joins the version's parts, each in a span of its own). */
const whole = (text: string) => (_: string, el: Element | null) =>
  el?.textContent === text && ![...el.children].some((c) => c.textContent === text);

describe("version and live lamp", () => {
  it("shows the version and the commit once the server has told, and 'reconnecting' until the stream is open", async () => {
    renderAt("");
    expect(screen.getByText("reconnecting")).toBeInTheDocument();
    expect(await screen.findByText(whole(`v${info.version} · ${info.commit} · reconnecting`))).toBeInTheDocument();
  });

  it("says live and turns the lamp when the stream opens, and goes back when it breaks", async () => {
    renderAt("");
    await screen.findByText(whole(`v${info.version} · ${info.commit} · reconnecting`));
    expect(screen.getByTitle("Reconnecting")).toBeInTheDocument();
    expect(screen.queryByTitle("Live updates on")).not.toBeInTheDocument();

    act(() => FakeEventSource.current().open());
    expect(screen.getByText(whole(`v${info.version} · ${info.commit} · live`))).toBeInTheDocument();
    expect(screen.getByTitle("Live updates on")).toBeInTheDocument();
    expect(screen.queryByTitle("Reconnecting")).not.toBeInTheDocument();

    act(() => FakeEventSource.current().fail());
    expect(screen.getByText(whole(`v${info.version} · ${info.commit} · reconnecting`))).toBeInTheDocument();
    expect(screen.getByTitle("Reconnecting")).toBeInTheDocument();
  });

  it("leaves the commit out when the server does not know it", async () => {
    server.use(http.get("/api/info", () => HttpResponse.json({ version: "1.2.3", commit: null })));
    renderAt("");
    expect(await screen.findByText(whole("v1.2.3 · reconnecting"))).toBeInTheDocument();
  });

  it("shows no version when the server does not answer, and the rest of the page still works", async () => {
    let asked = false;
    server.use(
      http.get("/api/info", () => {
        asked = true;
        return HttpResponse.json({ detail: "down" }, { status: 500 });
      }),
    );
    renderAt("");
    await waitFor(() => expect(asked).toBe(true));
    await settle();
    expect(screen.getByText("reconnecting")).toBeInTheDocument();
    expect(screen.queryByText(/^v\d/)).not.toBeInTheDocument();
    expect(await screen.findByText("dashboard page")).toBeInTheDocument();
  });
});

describe("text size", () => {
  it("sets the root font size to the server's setting", async () => {
    server.use(http.get("/api/settings", () => HttpResponse.json({ ...settingsShell, values: { general: { root_font_size: 20 } } })));
    renderAt("");
    await waitFor(() => expect(document.documentElement.style.fontSize).toBe("20px"));
  });

  it("leaves the size alone when the settings cannot be read", async () => {
    let asked = false;
    server.use(
      http.get("/api/settings", () => {
        asked = true;
        return HttpResponse.json({ detail: "down" }, { status: 500 });
      }),
    );
    renderAt("");
    await waitFor(() => expect(asked).toBe(true));
    await settle();
    expect(document.documentElement.style.fontSize).toBe("");
  });
});

describe("what stands around the page", () => {
  it("draws the hardware meters and the automation switch in the rail on every page", async () => {
    renderAt("#/settings");
    expect(await screen.findByRole("meter", { name: "CPU" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "pause LLM" })).toBeInTheDocument();
    expect(screen.getByText("LLM automatic")).toBeInTheDocument();
    expect(hardware.gpus).toHaveLength(1);
  });

  it("shows the paused notice above the page, whichever page it is", async () => {
    server.use(http.get("/api/automation", () => HttpResponse.json({ ...automationRunning, paused: true, since: 1_800_000_000 })));
    renderAt("#/chat");
    expect(await screen.findByRole("status")).toHaveTextContent("LLM paused since");
    expect(await screen.findByText("chat page")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "resume LLM" })).toBeInTheDocument();
  });

  it("keeps the state of the newest read of the automation when an older, slower one lands after it", async () => {
    let asked = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let late = false;
    server.use(
      http.get("/api/automation", async () => {
        asked += 1;
        if (asked === 1) {
          await gate;
          late = true;
          return HttpResponse.json(automationRunning);
        }
        return HttpResponse.json({ ...automationRunning, paused: true, since: 1_800_000_000 });
      }),
    );
    renderAt("#/settings");
    await waitFor(() => expect(asked).toBe(1));
    act(() => FakeEventSource.current().emit("automation.changed", {}));
    expect(await screen.findByRole("button", { name: "resume LLM" })).toBeInTheDocument();
    release();
    await waitFor(() => expect(late).toBe(true));
    await settle();
    expect(screen.getByRole("button", { name: "resume LLM" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "pause LLM" })).not.toBeInTheDocument();
  });

  it("keeps a newer read of the automation when the answer of the switch's own request lands after it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let posted = false;
    let paused = false;
    server.use(
      http.get("/api/automation", () => HttpResponse.json({ ...automationRunning, paused, since: paused ? 1_800_000_000 : null })),
      http.post("/api/automation/pause", async () => {
        await gate;
        posted = true;
        return HttpResponse.json({ ...automationRunning, paused: true, since: 1_700_000_000 });
      }),
    );
    renderAt("#/settings");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "pause LLM" }));
    // somebody else paused and resumed again meanwhile: the read that follows the event says it runs
    act(() => FakeEventSource.current().emit("automation.changed", {}));
    await settle();
    release();
    await waitFor(() => expect(posted).toBe(true));
    await settle();
    expect(screen.getByRole("button", { name: "pause LLM" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "resume LLM" })).not.toBeInTheDocument();
  });

  it("scrolls the main part back to the top when another page opens", () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(() => undefined);
    renderAt("#/jobs");
    const afterFirst = scroll.mock.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    act(() => {
      location.hash = "#/jobs/test:disk";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(scroll.mock.calls.length).toBeGreaterThan(afterFirst);
    scroll.mockRestore();
  });
});
