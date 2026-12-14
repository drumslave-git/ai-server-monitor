// A tool result too big for the model's context is kept whole for the chat (r1, r2, …): its row says so.
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keptOf } from "../../../src/chat/thread";
import { liveStream } from "../../mocks/fixtures/chat";
import type { ApiResponse } from "../../mocks/types";
import { server } from "../../mocks/server";
import { renderChat } from "./render";

type Doc = ApiResponse<"/api/chat/sessions/{session_id}">;
type Message = Doc["messages"][number];

afterEach(() => history.replaceState(null, "", "#/"));

let id = 300;
const msg = (m: Omit<Message, "id" | "ts">): Message => ({ id: id++, ts: 1, ...m });

const BIG = '[result too big for the context: 123,456 chars, 3,000 lines — full result: r3]\nfirst part:\n{"services": [';

/** A stored conversation "s-k": one answer that used two tools, the first result kept whole as r3. */
function store() {
  const messages = [
    msg({ role: "user", content: "which service is down?" }),
    msg({
      role: "assistant",
      content: null,
      tool_calls: [
        { id: "c1", function: { name: "bash", arguments: { command: "systemctl list-units --output=json" } } },
        { id: "c2", function: { name: "bash", arguments: { command: "uptime" } } },
      ],
    }),
    msg({ role: "tool", name: "bash", tool_call_id: "c1", content: BIG, meta: { ok: true, ref: "r3", size: 123456 } }),
    msg({ role: "tool", name: "bash", tool_call_id: "c2", content: "up 3 days", meta: { ok: true } }),
    msg({ role: "assistant", content: "svc2345 is down." }),
  ];
  server.use(http.get("/api/chat/sessions/s-k", () => HttpResponse.json({ id: "s-k", title: "Kept", channel: "web", created: 1, updated: 1, cards: [], messages } satisfies Doc)));
}

describe("keptOf", () => {
  it("takes the id and the size of a kept result", () => {
    expect(keptOf({ ok: true, ref: "r3", size: 123456 } as never)).toEqual({ ref: "r3", size: 123456 });
  });

  it("is nothing for a result that was not kept, or a meta without both fields", () => {
    expect(keptOf({ ref: null, size: 12 })).toBeUndefined();
    expect(keptOf({ ref: "r3" })).toBeUndefined();
    expect(keptOf({ size: 12 })).toBeUndefined();
    expect(keptOf(null)).toBeUndefined();
    expect(keptOf(undefined)).toBeUndefined();
  });
});

describe("a kept result in a stored conversation", () => {
  it("its row says it was kept whole, its id and size, in plain text; a row not kept says nothing", async () => {
    store();
    renderChat("#/chat/s-k");
    const fold = (await screen.findByText("used 2 tools: bash")).closest("details")!;
    const label = within(fold).getByText("kept whole as r3 · 123,456 chars");
    expect(label.tagName).toBe("SPAN");
    expect(label).not.toHaveAttribute("class");
    expect(within(fold).getAllByText(/kept whole as/)).toHaveLength(1);
    expect(within(fold).getByText(/full result: r3\]/)).toBeInTheDocument();
    expect(within(fold).getByText("up 3 days")).toBeInTheDocument();
  });

  it("its size is written as the preview writes it (123,456) in a browser of any language", async () => {
    // a browser in German writes a number as 123.456 (toLocaleString with no language); the preview the model got, which
    // the row shows under the line, has the server's 123,456
    const own = Number.prototype.toLocaleString;
    const german = vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number, locales?: Intl.LocalesArgument, options?: Intl.NumberFormatOptions) {
      return own.call(this, locales ?? "de-DE", options);
    });
    try {
      store();
      renderChat("#/chat/s-k");
      const fold = (await screen.findByText("used 2 tools: bash")).closest("details")!;
      expect(within(fold).getByText("kept whole as r3 · 123,456 chars")).toBeInTheDocument();
    } finally {
      german.mockRestore();
    }
  });
});

describe("a kept result while the answer streams", () => {
  it("its row gets the label when the result arrives; a result not kept gets none", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    server.use(http.post("/api/chat", () => stream.response()));
    renderChat("#/chat/new");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "which service is down?{Enter}");
    stream.send("session", { session_id: "s-new" });
    stream.send("tool_call", { id: "c1", name: "bash", args: { command: "systemctl list-units --output=json" }, kind: "read", step: 1 });
    stream.send("tool_result", { id: "c1", name: "bash", ok: true, ref: "r1", size: 98765, preview: BIG });
    stream.send("tool_call", { id: "c2", name: "bash", args: { command: "uptime" }, kind: "read", step: 2 });
    stream.send("tool_result", { id: "c2", name: "bash", ok: true, ref: null, size: 9, preview: "up 3 days" });
    stream.send("token", { text: "svc2345 is down." });
    await screen.findByText("svc2345 is down.");
    const fold = screen.getByText("used 2 tools: bash").closest("details")!;
    expect(within(fold).getByText("kept whole as r1 · 98,765 chars")).toBeInTheDocument();
    expect(within(fold).getAllByText(/kept whole as/)).toHaveLength(1);
    stream.send("done", { session_id: "s-new", message_id: 2, steps: 2, usage: {}, stopped: null, trace_turn: "t-new" });
    stream.close();
  });
});
