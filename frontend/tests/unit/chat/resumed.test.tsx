// A run that waited for an approval goes on in the background after the decision: it has no stream of its own, so the page
// shows it as a running turn ("thinking…", no send) from the server's word until the answer arrives.
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../../mocks/server";
import type { ApiResponse } from "../../mocks/types";
import { FakeEventSource } from "../shell/fake-event-source";
import { renderChat } from "./render";

type Doc = ApiResponse<"/api/chat/sessions/{session_id}">;

beforeEach(() => {
  vi.stubGlobal("EventSource", FakeEventSource);
});

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "#/");
});

const waiting = (over: Partial<Doc> = {}): Doc => ({
  id: "s-x",
  title: "Example restart",
  channel: "web",
  created: 1,
  updated: 1,
  cards: [],
  messages: [
    { id: 1, ts: 1, role: "user", content: "restart the example service" },
    { id: 2, ts: 1, role: "assistant", content: "Approval #29: restart, approved and run, exit code 0.", meta: { waiting_for: [29] } },
  ],
  ...over,
});

const store = (doc: Doc) => server.use(http.get("/api/chat/sessions/s-x", () => HttpResponse.json(doc)));
const box = () => screen.getByRole("textbox", { name: "Message" });
const sendButton = () => screen.getByRole("button", { name: "send" });

describe("the run that goes on after a decision", () => {
  it("shows the working indicator and no send from the server's word, and ends with the answer", async () => {
    const user = userEvent.setup();
    store(waiting());
    renderChat("#/chat/s-x");
    await screen.findByText(/approved and run, exit code 0/);
    expect(screen.queryByText("thinking…")).not.toBeInTheDocument();

    act(() => FakeEventSource.current().emit("chat.resumed", { session_id: "s-x" }));
    expect(await screen.findByText("thinking…")).toBeInTheDocument();
    await user.type(box(), "and the logs?");
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");

    store(waiting({ messages: [...waiting().messages, { id: 3, ts: 2, role: "assistant", content: "nginx is up again.", meta: { continued: true } }] }));
    act(() => FakeEventSource.current().emit("chat.message", { session_id: "s-x", message_id: 3, text: "nginx is up again." }));
    expect(await screen.findByText("nginx is up again.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("thinking…")).not.toBeInTheDocument());
    expect(sendButton()).not.toHaveAttribute("aria-disabled");
  });

  it("shows it after a reload while the run goes on (the stored session says so)", async () => {
    store(waiting({ resuming: true }));
    renderChat("#/chat/s-x");
    expect(await screen.findByText("thinking…")).toBeInTheDocument();
    expect(sendButton()).toHaveAttribute("aria-disabled", "true");
  });

  it("ignores the run of another conversation", async () => {
    store(waiting());
    renderChat("#/chat/s-x");
    await screen.findByText(/approved and run, exit code 0/);
    act(() => FakeEventSource.current().emit("chat.resumed", { session_id: "s-other" }));
    expect(screen.queryByText("thinking…")).not.toBeInTheDocument();
  });
});

describe("reads of one thread that overlap", () => {
  const OLD = "The old answer, from a slow read.";
  const NEW = "The new answer, from the read that came after.";
  const doc = (text: string) => waiting({ messages: [{ id: 1, ts: 1, role: "user", content: "question" }, { id: 2, ts: 1, role: "assistant", content: text }] });
  /** The first read of s-x waits for `release` and then answers with `first`; every later read answers at once with `later`. */
  function slowFirst(first: () => Response, later: Doc) {
    let asked = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let landed = false;
    server.use(
      http.get("/api/chat/sessions/s-x", async () => {
        asked += 1;
        if (asked > 1) return HttpResponse.json(later);
        await gate;
        landed = true;
        return first();
      }),
    );
    return { asked: () => asked, release, landed: () => landed };
  }
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 60)));

  it("shows the thread of the newest read when an older, slower one lands after it", async () => {
    const read = slowFirst(() => HttpResponse.json(doc(OLD)), doc(NEW));
    renderChat("#/chat/s-x");
    await waitFor(() => expect(read.asked()).toBe(1));
    act(() => FakeEventSource.current().emit("chat.message", { session_id: "s-x", message_id: 2 }));
    expect(await screen.findByText(NEW)).toBeInTheDocument();
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(screen.getByText(NEW)).toBeInTheDocument();
    expect(screen.queryByText(OLD)).not.toBeInTheDocument();
  });

  it("does not show the error of an older read after a newer one answered", async () => {
    const read = slowFirst(() => HttpResponse.json({ detail: "the database was locked" }, { status: 500 }), doc(NEW));
    renderChat("#/chat/s-x");
    await waitFor(() => expect(read.asked()).toBe(1));
    act(() => FakeEventSource.current().emit("chat.message", { session_id: "s-x", message_id: 2 }));
    expect(await screen.findByText(NEW)).toBeInTheDocument();
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(screen.getByText(NEW)).toBeInTheDocument();
    expect(screen.queryByText(/database was locked/)).not.toBeInTheDocument();
  });

  it("shows nothing of a thread that was left for a new conversation while its read was under way", async () => {
    const read = slowFirst(() => HttpResponse.json(doc(OLD)), doc(NEW));
    renderChat("#/chat/s-x");
    await waitFor(() => expect(read.asked()).toBe(1));
    act(() => {
      history.replaceState(null, "", "#/chat/new");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    read.release();
    await waitFor(() => expect(read.landed()).toBe(true));
    await settle();
    expect(screen.queryByText(OLD)).not.toBeInTheDocument();
  });
});
