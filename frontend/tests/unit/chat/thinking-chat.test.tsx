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

  it("keeps the thinking of a step that made a call above that call, and the last thinking above the answer", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "First I look at df.", step: 1 });
    stream.send("tool_call", { id: "c1", name: "bash", args: { command: "df -h" }, kind: "read", step: 1 });
    stream.send("tool_result", { id: "c1", name: "bash", ok: true, truncated: false, size: 4, preview: "40%" });
    stream.send("thinking", { text: "Forty percent is fine.", step: 2 });
    stream.send("token", { text: "All fine." });
    await screen.findByText("All fine.");
    const folds = screen.getAllByText("thinking", { selector: "summary *, summary" }).map((s) => s.closest("details")!);
    expect(folds).toHaveLength(2);
    const tool = screen.getByText("used a tool: bash").closest("details")!;
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(folds[0]).toHaveTextContent("First I look at df.");
    expect(folds[1]).toHaveTextContent("Forty percent is fine.");
    expect(before(folds[0], tool)).toBe(true);
    expect(before(tool, folds[1])).toBe(true);
    expect(before(folds[1], screen.getByText("All fine."))).toBe(true);
    stream.send("done", DONE);
    stream.close();
  });

  it("places each thinking where it happened in a turn of several steps, the live one under the label", async () => {
    const stream = await ask();
    const call = (id: string, step: number) => stream.send("tool_call", { id, name: "bash", args: { command: `cmd-${id}` }, kind: "read", step });
    const result = (id: string) => stream.send("tool_result", { id, name: "bash", ok: true, truncated: false, size: 1, preview: "ok" });
    stream.send("thinking", { text: "Thought one.", step: 1 });
    call("c1", 1);
    result("c1");
    stream.send("thinking", { text: "Thought two.", step: 2 });
    stream.send("token", { text: "Narration two." });
    call("c2", 2);
    result("c2");
    stream.send("thinking", { text: "Thought three, live.", step: 3 });
    const preview = await screen.findByTestId("thinking-preview");
    expect(preview).toHaveTextContent("Thought three, live.");
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const folds = screen.getAllByText("thinking", { selector: "summary *, summary" }).map((s) => s.closest("details")!);
    // the closed ones are the two finished steps: nothing of the live thought is in a fold
    expect(folds).toHaveLength(2);
    for (const fold of folds) expect(fold).not.toHaveAttribute("open");
    expect(folds[0]).toHaveTextContent("Thought one.");
    expect(folds[1]).toHaveTextContent("Thought two.");
    const tools = screen.getAllByText("used a tool: bash").map((s) => s.closest("details")!);
    expect(tools).toHaveLength(2);
    const narration = screen.getByText("Narration two.");
    // thought one, tool one, thought two, its narration, tool two, then the label, then the live preview
    const label = screen.getAllByText("thinking…").at(-1)!;
    const order = [folds[0], tools[0], folds[1], narration, tools[1], label, preview];
    for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i]), `item ${i} follows item ${i - 1}`).toBe(true);
    stream.send("done", DONE);
    stream.close();
  });
});

describe("once the turn has ended", () => {
  const indicators = () => {
    expect(screen.queryByText("thinking…")).not.toBeInTheDocument();
    expect(screen.queryByTestId("thinking-preview")).not.toBeInTheDocument();
    expect(screen.queryByText(/^running /)).not.toBeInTheDocument();
    expect(screen.queryByText("answering…")).not.toBeInTheDocument();
  };

  it("Stop while the model thinks leaves no thinking label or preview, only the closed fold of what was thought", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "First I look at df.", step: 1 });
    stream.send("tool_call", { id: "c1", name: "bash", args: { command: "df -h" }, kind: "read", step: 1 });
    stream.send("thinking", { text: "Waiting for the result.", step: 2 });
    await screen.findByTestId("thinking-preview");
    expect(screen.getByText("thinking…")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "stop" }));
    expect(await screen.findByText("stopped")).toBeInTheDocument();
    indicators();
    // what was thought stays, folded
    const folds = screen.getAllByText("thinking", { selector: "summary *, summary" }).map((s) => s.closest("details")!);
    expect(folds[0]).toHaveTextContent("First I look at df.");
    for (const fold of folds) expect(fold).not.toHaveAttribute("open");
  });

  it("an error while the model thinks leaves no thinking label or preview either", async () => {
    const stream = await ask();
    stream.send("thinking", { text: "Let me think about the disk.", step: 1 });
    await screen.findByTestId("thinking-preview");
    stream.send("error", { message: "The model is unreachable." });
    expect(await screen.findByText("The model is unreachable.")).toBeInTheDocument();
    indicators();
    stream.close();
  });

  it("a reload of a turn that ended in a call without a result shows no live indicator", async () => {
    store([
      msg({ role: "user", content: "how full is the disk?" }),
      msg({ role: "assistant", content: null, thinking: "I should run df.", tool_calls: [{ id: "c1", type: "function", function: { name: "bash", arguments: '{"command":"df"}' } }] }),
    ]);
    renderChat("#/chat/s-x");
    await screen.findByText("used a tool: bash");
    indicators();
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

  it("shows the stored thinking of a step above its call and the last thinking above the answer, in closed folds", async () => {
    store([
      msg({ role: "user", content: "how full is the disk?" }),
      msg({ role: "assistant", content: null, tool_calls: call('{"command":"df -h /"}'), thinking: "I should run df first.", narration: "Let me check the root disk." }),
      msg({ role: "tool", name: "bash", tool_call_id: "c1", content: "40%", meta: { ok: true } }),
      msg({ role: "assistant", content: "It is 40 % full.", thinking: "Forty percent is fine." }),
    ]);
    renderChat("#/chat/s-x");
    expect(await screen.findByText("It is 40 % full.")).toBeInTheDocument();
    const folds = screen.getAllByText("thinking", { selector: "summary *, summary" }).map((s) => s.closest("details")!);
    expect(folds).toHaveLength(2);
    for (const fold of folds) expect(fold).not.toHaveAttribute("open");
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(folds[0]).toHaveTextContent("I should run df first.");
    expect(folds[1]).toHaveTextContent("Forty percent is fine.");
    const tool = screen.getByText("used a tool: bash").closest("details")!;
    // thought, narration, tool, thought, answer
    const order = [folds[0], screen.getByText("Let me check the root disk."), tool, folds[1], screen.getByText("It is 40 % full.")];
    for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i]), `item ${i} follows item ${i - 1}`).toBe(true);
  });

  it("keeps each thinking in front of its own call over several steps", async () => {
    const two = [{ id: "c2", type: "function", function: { name: "bash", arguments: '{"command":"du"}' } }];
    store([
      msg({ role: "user", content: "why?" }),
      msg({ role: "assistant", content: null, tool_calls: call('{"command":"df"}'), thinking: "Thought one." }),
      msg({ role: "tool", name: "bash", tool_call_id: "c1", content: "x", meta: { ok: true } }),
      msg({ role: "assistant", content: null, tool_calls: two, thinking: "Thought two.", narration: "Narration two." }),
      msg({ role: "tool", name: "bash", tool_call_id: "c2", content: "y", meta: { ok: true } }),
      msg({ role: "assistant", content: "Done.", thinking: "Thought three." }),
    ]);
    renderChat("#/chat/s-x");
    await screen.findByText("Done.");
    const folds = screen.getAllByText("thinking", { selector: "summary *, summary" }).map((s) => s.closest("details")!);
    const tools = screen.getAllByText("used a tool: bash").map((s) => s.closest("details")!);
    expect(folds.map((f) => f.textContent)).toEqual([expect.stringContaining("Thought one."), expect.stringContaining("Thought two."), expect.stringContaining("Thought three.")]);
    const before = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const order = [folds[0], tools[0], folds[1], screen.getByText("Narration two."), tools[1], folds[2], screen.getByText("Done.")];
    for (let i = 1; i < order.length; i++) expect(before(order[i - 1], order[i]), `item ${i} follows item ${i - 1}`).toBe(true);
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
