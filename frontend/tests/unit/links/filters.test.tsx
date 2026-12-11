// Numbers and labels that open a filtered list: a click lands on the page with the filter in the address (so Back and a
// shared link work), the page shows the filter in its control or as a chip that takes it away, and the server-side
// filters reach the request. All through the real shell (App) and the mock backend.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { App } from "../../../src/App";
import { server } from "../../mocks/server";
import { installFakeEventSource } from "../shell/fake-event-source";

installFakeEventSource();

// App loads a page when it is first opened. Load the code of every page this file opens once here, so the first test
// waits for its page, not for the transform of the modules of all of them (which a loaded machine takes seconds for).
beforeAll(async () => {
  await Promise.all([
    import("../../../src/pages/Dashboard"),
    import("../../../src/pages/Jobs"),
    import("../../../src/pages/Approvals"),
    import("../../../src/pages/Chat"),
    import("../../../src/pages/Logs"),
    import("../../../src/pages/McpTools"),
    import("../../../src/pages/Memory"),
  ]);
});

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));
afterEach(settle);

/** Opens the app at an address, as a pasted link does. */
function open(hash: string) {
  window.history.replaceState(null, "", hash || "/");
  return render(<App />);
}

/** The requests a path got, as their query strings. */
function watch(path: string) {
  const seen: URLSearchParams[] = [];
  server.use(
    http.get(path, ({ request }) => {
      seen.push(new URL(request.url).searchParams);
      return undefined; // the default handler answers
    }),
  );
  return seen;
}

describe("the dashboard", () => {
  it("opens the run with only the critical findings from the critical counter, and Back returns", async () => {
    const user = userEvent.setup();
    open("#/");
    const counter = (await screen.findAllByRole("link", { name: /critical/ }, { timeout: 3000 })).find((a) => a.getAttribute("href")?.endsWith("?severity=crit"))!;
    await user.click(counter);
    await waitFor(() => expect(location.hash).toMatch(/^#\/jobs\/[^/?]+\/runs\/\d+\?severity=crit$/));
    expect(await screen.findByRole("button", { name: "Clear the severity filter" }, { timeout: 3000 })).toBeInTheDocument();
    act(() => history.back());
    await waitFor(() => expect(location.hash).not.toContain("severity"));
    expect((await screen.findAllByRole("link", { name: /critical/ })).length).toBeGreaterThan(0);
  });
});

describe("the jobs list", () => {
  it("shows only the summaries for ?kind=summary, says so in a chip, and the chip takes it away", async () => {
    const user = userEvent.setup();
    open("#/jobs?kind=summary");
    const clear = await screen.findByRole("button", { name: "Clear the kind filter" });
    await waitFor(() => expect(document.body).toHaveTextContent("Example daily"));
    expect(screen.getByText("No check matches these filters.")).toBeInTheDocument(); // the checks are filtered out
    await user.click(clear);
    expect(location.hash).toBe("#/jobs");
    expect(screen.queryByRole("button", { name: "Clear the kind filter" })).toBeNull();
  });

  it("says when nothing matches the filters", async () => {
    open("#/jobs?group=nothing-like-this");
    expect(await screen.findByText("No check matches these filters.")).toBeInTheDocument();
  });
});

describe("the page of one job", () => {
  it("asks the server for the runs of the status and the trigger in the address, and shows both as chips", async () => {
    const seen = watch("/api/jobs/:slug/runs");
    open("#/jobs/daily?status=error&trigger=manual");
    await waitFor(() => expect(seen.some((q) => q.get("status") === "error" && q.get("trigger") === "manual")).toBe(true));
    expect(await screen.findByRole("button", { name: "Clear the status filter" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear the trigger filter" })).toBeInTheDocument();
  });

  it("asks again without the status when its chip is cleared", async () => {
    const user = userEvent.setup();
    const seen = watch("/api/jobs/:slug/runs");
    open("#/jobs/daily?status=error");
    await user.click(await screen.findByRole("button", { name: "Clear the status filter" }));
    await waitFor(() => expect(seen.some((q) => !q.has("status"))).toBe(true));
    expect(location.hash).toBe("#/jobs/daily");
  });
});

describe("the LLM calls list", () => {
  it("passes the filters of the address to the server and shows them in the controls", async () => {
    const seen = watch("/api/logs/llm");
    open("#/logs/llm?status=error&model=test-worker");
    await waitFor(() => expect(seen.some((q) => q.get("status") === "error" && q.get("model") === "test-worker")).toBe(true));
    expect(await screen.findByRole("combobox", { name: "Status" })).toHaveValue("error");
    expect(screen.getByRole("button", { name: "Clear the model filter" })).toBeInTheDocument();
  });

  it("opens the calls of one day from a date link", async () => {
    const seen = watch("/api/logs/llm");
    open("#/logs/llm?since=1700000000&until=1700086400");
    await waitFor(() => expect(seen.some((q) => q.get("since") === "1700000000" && q.get("until") === "1700086400")).toBe(true));
  });
});

describe("the app log", () => {
  it("shows the level and the logger of the address in their selects and asks for them", async () => {
    const seen = watch("/api/logs/app");
    open("#/logs/app?level=error&logger=ai_server_monitor.mcp.client");
    await waitFor(() => expect(seen.some((q) => q.get("level") === "ERROR" && q.get("logger") === "ai_server_monitor.mcp.client")).toBe(true));
    expect(await screen.findByRole("combobox", { name: "Minimum level" })).toHaveValue("ERROR");
  });

  it("changes the level in the address without a history entry of its own", async () => {
    const user = userEvent.setup();
    open("#/logs/app");
    const before = history.length;
    await user.selectOptions(await screen.findByRole("combobox", { name: "Minimum level" }), "WARNING");
    expect(location.hash).toBe("#/logs/app?level=warning");
    expect(history.length).toBe(before);
  });
});

describe("the MCP tools page", () => {
  it("opens with the state and the kind of the address in its selects", async () => {
    open("#/mcp?state=on&kind=write");
    expect(await screen.findByRole("combobox", { name: "On or off" })).toHaveValue("on");
    expect(screen.getByRole("combobox", { name: "Read or write" })).toHaveValue("write");
  });

  it("shows a domain filter as a chip", async () => {
    open("#/mcp?domain=monitoring");
    expect(await screen.findByRole("button", { name: "Clear the domain filter" })).toBeInTheDocument();
  });
});

describe("the approvals page", () => {
  it("asks the audit log for the status and the batch of the address", async () => {
    const seen = watch("/api/actions");
    open("#/approvals?status=failed&batch=41");
    await waitFor(() => expect(seen.some((q) => q.get("status") === "failed" && q.get("batch") === "41")).toBe(true));
    expect(await screen.findByRole("combobox", { name: "Status" })).toHaveValue("failed");
  });
});

describe("the approvals page opened with a filter", () => {
  it("shows the audit log first, so nothing has to bring it into view", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    try {
      open("#/approvals?status=queued");
      await screen.findByRole("combobox", { name: "Status" });
      const panes = [...document.querySelectorAll("main [id]")].filter((el) => el.closest(".fd-pane, [class*='fd-pane']") === el);
      expect(document.getElementById("audit-log")).not.toBeNull();
      expect(panes[0]?.id).toBe("audit-log");
      expect(scroll.mock.contexts.some((el) => (el as Element).id === "audit-log")).toBe(false);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe("the filter button on a narrow screen", () => {
  it("counts the filters of the app log that are set", async () => {
    open("#/logs/app?level=error&logger=ai_server_monitor.mcp.client");
    expect(await screen.findByRole("button", { name: "filters (2)" })).toBeInTheDocument();
  });
});

describe("the memory page", () => {
  it("shows the area of the address in its select", async () => {
    open("#/memory?area=none");
    expect(await screen.findByRole("combobox", { name: "Area" })).toHaveValue("none");
  });
});

describe("the chat page", () => {
  it("asks the server for the sessions of one channel", async () => {
    const seen = watch("/api/chat/sessions");
    open("#/chat?channel=telegram");
    await waitFor(() => expect(seen.some((q) => q.get("channel") === "telegram")).toBe(true));
    const sessions = () => screen.getAllByRole("link").filter((a) => /^#\/chat\/s-/.test(a.getAttribute("href") ?? ""));
    await waitFor(() => expect(sessions()).toHaveLength(1));
    expect(screen.getByRole("combobox", { name: "Channel" })).toHaveValue("telegram");
  });

  it("still opens a conversation when the address carries a filter", async () => {
    open("#/chat/s-disk?channel=web");
    expect(await screen.findByRole("combobox", { name: "Channel" })).toHaveValue("web");
  });
});
