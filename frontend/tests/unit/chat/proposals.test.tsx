import { screen } from "@testing-library/react";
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
const msg = (m: Omit<Message, "id" | "ts">): Message => ({ id: id++, ts: 1, ...m });

function store(messages: Message[]) {
  server.use(http.get("/api/chat/sessions/s-x", () => HttpResponse.json({ id: "s-x", title: "Example x", channel: "web", created: 1, updated: 1, cards: [], messages } satisfies Doc)));
}

describe("the propose tool in the chat", () => {
  it("a stored result links to its proposal", async () => {
    store([
      msg({ role: "user", content: "make the disk check better" }),
      msg({ role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "propose", arguments: { kind: "improve_script" } } }] }),
      msg({ role: "tool", name: "propose", tool_call_id: "c1", content: '{"proposal": 7, "status": "pending"}', meta: { ok: true } }),
      msg({ role: "assistant", content: "Proposed." }),
    ]);
    renderChat("#/chat/s-x");
    const link = await screen.findByRole("link", { name: /proposal #7/ });
    expect(link).toHaveAttribute("href", "#/proposals/7");
  });

  it("another tool's result that mentions a proposal gets no link", async () => {
    store([
      msg({ role: "user", content: "hi" }),
      msg({ role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "shell", arguments: {} } }] }),
      msg({ role: "tool", name: "shell", tool_call_id: "c1", content: '{"proposal": 7}', meta: { ok: true } }),
      msg({ role: "assistant", content: "Done." }),
    ]);
    renderChat("#/chat/s-x");
    await screen.findByText("Done.");
    expect(screen.queryByRole("link", { name: /proposal #7/ })).not.toBeInTheDocument();
  });

  it("a streamed result links to its proposal", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    server.use(http.post("/api/chat", () => stream.response()));
    renderChat("#/chat/new");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "propose it{Enter}");
    stream.send("session", { session_id: "s-new" });
    stream.send("tool_call", { id: "call-1", name: "propose", args: { kind: "disable" }, kind: "write" });
    stream.send("tool_result", { id: "call-1", name: "propose", ok: true, truncated: false, size: 30, preview: '{"proposal": 7, "status": "pending"}' });
    const link = await screen.findByRole("link", { name: /proposal #7/ });
    expect(link).toHaveAttribute("href", "#/proposals/7");
    stream.send("done", { session_id: "s-new", message_id: 2, steps: 1, usage: {}, stopped: null, trace_turn: "t-new" });
    stream.close();
  });
});
