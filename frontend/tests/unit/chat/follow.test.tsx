// The Chat page follows the end of its thread: a conversation opens at its end, an answer that streams in keeps the
// thread at its end (also when it grows with no new turn, a fold that opens), scrolling up lets go and scrolling back to
// the end follows again, and another conversation carries none of this over. While the answer streams in and the owner
// has scrolled up, "jump to latest" takes them to the end and the focus to the composer; a question sent while scrolled
// up follows its answer from the end. (happy-dom has no layout: the page scrolls, as on a phone.)
import { act, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { liveStream } from "../../mocks/fixtures/chat";
import { server } from "../../mocks/server";
import { followLayout } from "../kit/follow-support";
import { renderChat } from "./render";

let page: ReturnType<typeof followLayout>;
beforeEach(() => {
  vi.stubGlobal("confirm", vi.fn(() => true));
  page = followLayout();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "#/");
});

const jump = () => screen.queryByRole("button", { name: "jump to latest" });

/** An answer stream fed by hand, for the next message sent. */
function answering() {
  const stream = liveStream();
  server.use(http.post("/api/chat", () => stream.response()));
  return stream;
}

describe("the Chat page follows the end of its thread", () => {
  it("opens a conversation at the end of its thread", async () => {
    page.set(800, 800);
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    page.grow(2000);
    expect(page.top).toBe(1200);
    // its head is held full till the page first scrolls (PageHeader still): the scroll to the end would compact it for a frame
    expect(document.querySelector("header.fd-head-sticky")).toHaveClass("fd-head-still");
  });

  it("follows again from the end when a question is sent while the owner is scrolled up", async () => {
    const user = userEvent.setup();
    const stream = answering();
    page.set(800, 800);
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    page.grow(2000);
    page.scroll(300, document);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "and the memory?{Enter}");
    expect(page.top).toBe(1200);
    expect(jump()).not.toBeInTheDocument();
    stream.send("session", { session_id: "s-disk" });
    stream.send("token", { text: "The memory " });
    await screen.findByText(/The memory/);
    page.grow(2400);
    expect(page.top).toBe(1600);
    act(() => stream.close());
  });

  it("another conversation carries nothing over: it opens at its end and follows its answer", async () => {
    const user = userEvent.setup();
    page.set(800, 800);
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    page.grow(2000);
    page.scroll(300, document);
    await user.click(screen.getByText("Example backup question"));
    await screen.findByText("Did the backup run last night?");
    page.grow(2400);
    expect(page.top).toBe(1600);
  });

  it("keeps the end while an answer streams in past the view, and when a fold opens with no new turn", async () => {
    const user = userEvent.setup();
    const stream = answering();
    page.set(800, 800);
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    page.grow(2000);
    await user.type(screen.getByRole("textbox", { name: "Message" }), "and the memory?{Enter}");
    stream.send("session", { session_id: "s-disk" });
    for (const [i, text] of ["The memory ", "is fine, ", "12 GB are free."].entries()) {
      stream.send("token", { text });
      await screen.findByText(new RegExp(text.trim()));
      page.grow(2400 + 600 * i);
      expect(page.top).toBe(1600 + 600 * i);
    }
    fireEvent.click(screen.getByText(/used a tool: shell/));
    page.grow(4000);
    expect(page.top).toBe(3200);
    act(() => stream.close());
  });

  it("lets go when the owner scrolls up during the answer, offers the jump, and the jump follows again", async () => {
    const user = userEvent.setup();
    const stream = answering();
    page.set(800, 800);
    renderChat("#/chat/s-disk");
    await screen.findByText("What is using the disk on host-a?");
    page.grow(2000);
    expect(jump()).not.toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "and the memory?{Enter}");
    stream.send("session", { session_id: "s-disk" });
    stream.send("token", { text: "The memory " });
    await screen.findByText(/The memory/);
    page.grow(2400);
    expect(jump()).not.toBeInTheDocument();
    page.scroll(500, document);
    expect(jump()).toBeInTheDocument();
    stream.send("token", { text: "is fine." });
    await screen.findByText(/is fine/);
    page.grow(3000);
    expect(page.top).toBe(500);
    await user.click(jump()!);
    expect(page.top).toBe(2200);
    expect(jump()).not.toBeInTheDocument();
    // the button is gone: the focus is in the composer
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveFocus();
    page.grow(3400);
    expect(page.top).toBe(2600);
    // back at the end by scrolling: it follows again; scrolled up once the answer is done, no jump is offered
    page.scroll(1000, document);
    page.scroll(2600, document);
    page.grow(3600);
    expect(page.top).toBe(2800);
    stream.send("done", { session_id: "s-disk", message_id: 9, steps: 1, usage: {}, stopped: null, trace_turn: "t-x" });
    act(() => stream.close());
    await screen.findByRole("button", { name: "send" });
    page.scroll(500, document);
    expect(jump()).not.toBeInTheDocument();
  });
});
