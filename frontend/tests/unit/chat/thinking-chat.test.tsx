// The model's thinking and narration in the chat page: the rolling preview while it thinks, the closed fold once the
// answer starts, what a reload shows from the stored conversation, and the arguments of tool calls.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { liveStream } from "../../mocks/fixtures/chat";
import type { ApiResponse } from "../../mocks/types";
import { server } from "../../mocks/server";
import { renderChat } from "./render";

type Doc = ApiResponse<"/api/chat/sessions/{session_id}">;
type Message = Doc["messages"][number];

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "#/");
});

let id = 500;
const msg = (m: Omit<Message, "id" | "ts" | "thinking" | "narration"> & { thinking?: string | null; narration?: string | null }): Message =>
  ({ id: id++, ts: 1, thinking: null, narration: null, ...m }) as Message;

function store(messages: Message[]) {
  server.use(http.get("/api/chat/sessions/s-x", () => HttpResponse.json({ id: "s-x", title: "Example x", channel: "web", created: 1, updated: 1, cards: [], messages } satisfies Doc)));
}

const DONE = { session_id: "s-new", message_id: 2, steps: 2, usage: {}, stopped: null, trace_turn: "t-new" };

/** A question asked, its stream open: the test feeds the events. */
async function ask() {
  const user = userEvent.setup();
  const stream = liveStream();
  server.use(http.post("/api/chat", () => stream.response()));
  renderChat("#/chat/new");
  await user.type(screen.getByRole("textbox", { name: "Message" }), "how full is the disk?{Enter}");
  stream.send("session", { session_id: "s-new" });
  return stream;
}

describe("while the model thinks", () => {
  it("shows what it thinks in a preview that grows with the text", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "The user asks about the disk. ", step: 1 });
    const preview = await screen.findByTestId("thinking-preview");
    expect(preview).toHaveTextContent("The user asks about the disk.");
    stream.send("thinking", { text: "I should run df.", step: 1 });
    expect(await screen.findByText(/I should run df\./)).toBeInTheDocument();
    expect(screen.getByTestId("thinking-preview")).toHaveTextContent("The user asks about the disk. I should run df.");
    stream.send("done", DONE);
    stream.close();
  });

  it("closes the preview into the folded thinking when the answer starts", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "It is probably the logs.", step: 1 });
    await screen.findByTestId("thinking-preview");
    stream.send("token", { text: "The logs fill it." });
    expect(await screen.findByText("The logs fill it.")).toBeInTheDocument();
    expect(screen.queryByTestId("thinking-preview")).not.toBeInTheDocument();
    const fold = screen.getByText("thinking", { selector: "summary *, summary" }).closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    expect(within(fold).getByText("It is probably the logs.")).toBeInTheDocument();
    stream.send("done", { ...DONE, steps: 1 });
    stream.close();
  });

  it("keeps the thinking of every step, in order, in one fold", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "First I look at df.", step: 1 });
    stream.send("tool_call", { id: "c1", name: "bash", args: { command: "df -h" }, kind: "read", step: 1 });
    stream.send("tool_result", { id: "c1", name: "bash", ok: true, truncated: false, size: 4, preview: "40%" });
    stream.send("thinking", { text: "Forty percent is fine.", step: 2 });
    stream.send("token", { text: "All fine." });
    await screen.findByText("All fine.");
    const fold = screen.getByText("thinking", { selector: "summary *, summary" }).closest("details")!;
    expect(within(fold).getByText("step 1")).toBeInTheDocument();
    expect(within(fold).getByText("step 2")).toBeInTheDocument();
    const text = fold.textContent ?? "";
    expect(text.indexOf("First I look at df.")).toBeLessThan(text.indexOf("Forty percent is fine."));
    stream.send("done", DONE);
    stream.close();
  });
});

describe("what the model says before a tool call", () => {
  it("stays on the page as text above the tool, and shows the tool's arguments", async () => {
    const stream = await ask();
    stream.send("token", { text: "Let me check the root disk." });
    stream.send("tool_call", { id: "c1", name: "bash", args: { command: "df -h /" }, kind: "read", step: 1 });
    stream.send("tool_result", { id: "c1", name: "bash", ok: true, truncated: false, size: 4, preview: "40%" });
    expect(await screen.findByText("Let me check the root disk.")).toBeInTheDocument();
    const tool = screen.getByText("used a tool: bash").closest("details")!;
    // the narration is above the tool, and the arguments are in the tool as readable JSON
    expect(screen.getByText("Let me check the root disk.").compareDocumentPosition(tool) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(tool).getByText("arguments")).toBeInTheDocument();
    expect(within(tool).getByText(/"command": "df -h \/"/)).toBeInTheDocument();
    stream.send("token", { text: "It is 40 % full." });
    stream.send("done", DONE);
    stream.close();
    expect(await screen.findByText("It is 40 % full.")).toBeInTheDocument();
  });
});

describe("a reload", () => {
  const call = (args: string) => [{ id: "c1", type: "function", function: { name: "bash", arguments: args } }];

  it("shows the stored thinking in a closed fold above the answer", async () => {
    store([
      msg({ role: "user", content: "how full is the disk?" }),
      msg({ role: "assistant", content: null, tool_calls: call('{"command":"df -h /"}'), thinking: "I should run df first.", narration: "Let me check the root disk." }),
      msg({ role: "tool", name: "bash", tool_call_id: "c1", content: "40%", meta: { ok: true } }),
      msg({ role: "assistant", content: "It is 40 % full.", thinking: "Forty percent is fine." }),
    ]);
    renderChat("#/chat/s-x");
    expect(await screen.findByText("It is 40 % full.")).toBeInTheDocument();
    const fold = screen.getByText("thinking", { selector: "summary *, summary" }).closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    const text = fold.textContent ?? "";
    expect(text).toContain("I should run df first.");
    expect(text.indexOf("I should run df first.")).toBeLessThan(text.indexOf("Forty percent is fine."));
    // the thinking is above the answer
    expect(fold.compareDocumentPosition(screen.getByText("It is 40 % full.")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the narration as text, and the arguments of the call (stored as a JSON string) as JSON", async () => {
    store([
      msg({ role: "user", content: "how full is the disk?" }),
      msg({ role: "assistant", content: null, tool_calls: call('{"command":"df -h /","timeout":20}'), narration: "Let me check the root disk." }),
      msg({ role: "tool", name: "bash", tool_call_id: "c1", content: "40%", meta: { ok: true } }),
      msg({ role: "assistant", content: "It is 40 % full." }),
    ]);
    renderChat("#/chat/s-x");
    expect(await screen.findByText("Let me check the root disk.")).toBeInTheDocument();
    const tool = screen.getByText("used a tool: bash").closest("details")!;
    expect(within(tool).getByText("arguments")).toBeInTheDocument();
    expect(within(tool).getByText(/"timeout": 20/)).toBeInTheDocument();
    expect(screen.queryByText("thinking")).not.toBeInTheDocument(); // nothing stored, no fold
  });

  it("a call without arguments shows no arguments block", async () => {
    store([
      msg({ role: "user", content: "q" }),
      msg({ role: "assistant", content: null, tool_calls: call("{}") }),
      msg({ role: "tool", name: "bash", tool_call_id: "c1", content: "ok", meta: { ok: true } }),
      msg({ role: "assistant", content: "a" }),
    ]);
    renderChat("#/chat/s-x");
    await screen.findByText("used a tool: bash");
    expect(screen.queryByText("arguments")).not.toBeInTheDocument();
  });
});
