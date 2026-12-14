// The numbers and buttons under each answer of the Chat page (copy, regenerate, branch), the thinking level of the
// composer, and the conversation's numbers beside the thread or in a sheet.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerEvents, answerStats, liveStream, type SessionDoc, sseResponse, statsSession } from "../../mocks/fixtures/chat";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { renderChat } from "./render";

// (happy-dom's <dialog> knows neither showModal's top layer nor <form method="dialog">: part1-support adds them)
let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
});
afterEach(() => {
  dialogs.remove();
  vi.unstubAllGlobals();
  history.replaceState(null, "", "#/");
});

const REGENERATE = "/api/chat/sessions/:id/messages/:mid/regenerate";

/** s-stats as the server stores it from now on (the page reads it again once an answer is complete). */
function storeStats(messages: SessionDoc["messages"]) {
  server.use(http.get("/api/chat/sessions/s-stats", () => HttpResponse.json({ ...statsSession, messages })));
}

/** A stored message of s-stats (invented ids from 200 up). */
let nextId = 200;
const stored = (role: "user" | "assistant", content: string): SessionDoc["messages"][number] => ({
  id: nextId++,
  ts: Date.now() / 1000,
  role,
  content,
  ...(role === "assistant" ? { meta: { trace_turn: `t-${nextId}`, stats: answerStats() } } : {}),
});

/** The answer that says `text`, as its message in the thread. */
async function answer(text: string) {
  return (await screen.findByText(text)).closest(".fd-msg") as HTMLElement;
}

describe("the numbers under an answer", () => {
  it("say its reply tokens, speed, first token, prompt and cache, and link its steps and tools to its calls", async () => {
    renderChat("#/chat/s-stats");
    const last = await answer("About 12 GB are free.");
    expect(within(last).getByText("300 reply tokens")).toBeInTheDocument();
    expect(within(last).getByText("42.5 tok/s")).toBeInTheDocument();
    expect(within(last).getByText("ttft 350 ms")).toBeInTheDocument();
    expect(within(last).getByText("prompt 12,000 (9,000 cached)")).toBeInTheDocument();
    expect(within(last).getByRole("link", { name: /2 steps · 1 tool/ })).toHaveAttribute("href", "#/logs/llm/for/chat/s-stats/t-s2");
    // each number a part of its own line, a dot between them, so no two run together
    expect(within(last).getByText("300 reply tokens").closest(".fd-parts")).toHaveTextContent(
      "300 reply tokens · 42.5 tok/s · ttft 350 ms · prompt 12,000 (9,000 cached) · 2 steps · 1 tool",
    );
    // no server or model under the answer: they stand in the conversation's numbers
    expect(within(last).queryByText("test-main")).not.toBeInTheDocument();
  });

  it("an answer from before the numbers were kept has only the link to its calls", async () => {
    renderChat("#/chat/s-telegram");
    const old = await answer("Yes, it finished at 03:12.");
    expect(within(old).getByRole("link", { name: "trace" })).toHaveAttribute("href", "#/logs/llm/for/chat/s-telegram/t-2");
    expect(within(old).queryByText(/reply token/)).not.toBeInTheDocument();
  });

  it("a streamed answer's numbers reach the composer's meter with the done event", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    server.use(http.post("/api/chat", () => stream.response()));
    renderChat("#/chat/new");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "hello{Enter}");
    stream.send("session", { session_id: "s-new" });
    stream.send("token", { text: "Hi there." });
    expect(await screen.findByRole("button", { name: "context used: ctx —" })).toBeInTheDocument();
    stream.send("done", { session_id: "s-new", message_id: 7, trace_turn: "t-new", stats: answerStats({ reply_tokens: 5, estimated: true }) });
    // (the stream is still open: the stored conversation is not read yet; the numbers under the answer come with it)
    expect(await screen.findByRole("button", { name: "context used: ctx 37 %" })).toBeInTheDocument();
    stream.close();
  });

  it("a page closed before the complete answer is read again asks the server for nothing", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    const reads: string[] = [];
    server.use(
      http.post("/api/chat", () => stream.response()),
      http.get("/api/chat/sessions/s-new", ({ request }) => {
        reads.push(request.url);
        return HttpResponse.json({ ...statsSession, id: "s-new" });
      }),
    );
    const page = renderChat("#/chat/new");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "hello{Enter}");
    stream.send("session", { session_id: "s-new" });
    stream.send("token", { text: "Hi there." });
    stream.send("done", { session_id: "s-new", message_id: 7, trace_turn: "t-new", stats: answerStats() });
    await screen.findByRole("button", { name: "context used: ctx 37 %" });
    stream.close();
    // (the open page reads the conversation as the answer ends; the read 50 ms later must not follow it once it is gone)
    await waitFor(() => expect(reads).toHaveLength(1));
    page.unmount();
    await new Promise((done) => setTimeout(done, 200));
    expect(reads).toHaveLength(1);
  });
});

describe("the buttons under an answer", () => {
  it("regenerate is offered on the last answer only; branch on every answer; there is no delete", async () => {
    renderChat("#/chat/s-stats");
    const first = await answer("It is 41 % full.");
    const last = await answer("About 12 GB are free.");
    expect(within(first).queryByRole("button", { name: "regenerate" })).not.toBeInTheDocument();
    expect(within(last).getByRole("button", { name: "regenerate" })).toBeInTheDocument();
    for (const one of [first, last]) {
      expect(within(one).getByRole("button", { name: "branch" })).toBeInTheDocument();
      expect(within(one).queryByRole("button", { name: "delete" })).not.toBeInTheDocument();
      expect(within(one).getByRole("button", { name: "copy answer" })).toBeInTheDocument();
    }
  });

  it("copy puts the answer's text on the clipboard", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderChat("#/chat/s-stats");
    const first = await answer("It is 41 % full.");
    await user.click(within(first).getByRole("button", { name: "copy answer" }));
    expect(writeText).toHaveBeenCalledWith("It is 41 % full.");
    expect(within(first).getByRole("button", { name: "copied" })).toBeInTheDocument();
  });

  it("regenerate asks for the last answer again, with the composer's thinking level, and streams the new one in its place", async () => {
    const user = userEvent.setup();
    const seen: { path: string; body: unknown }[] = [];
    server.use(
      http.post(REGENERATE, async ({ request }) => {
        seen.push({ path: new URL(request.url).pathname, body: await request.json() });
        storeStats([...statsSession.messages.slice(0, -1), stored("assistant", "Now 11 GB are free.")]);
        return sseResponse(answerEvents("Now 11 GB are free.", "s-stats"));
      }),
    );
    renderChat("#/chat/s-stats");
    const last = await answer("About 12 GB are free.");
    await user.selectOptions(screen.getByRole("combobox", { name: "Thinking" }), "high");
    await user.click(within(last).getByRole("button", { name: "regenerate" }));
    expect(await screen.findByText("Now 11 GB are free.")).toBeInTheDocument();
    expect(seen).toEqual([{ path: "/api/chat/sessions/s-stats/messages/104/regenerate", body: { reasoning_effort: "high" } }]);
  });

  it("a refused regenerate reads the thread again and says why under the answer", async () => {
    const user = userEvent.setup();
    server.use(http.post(REGENERATE, () => HttpResponse.json({ detail: "The conversation is being answered; wait for the answer first." }, { status: 409 })));
    renderChat("#/chat/s-stats");
    await user.click(within(await answer("About 12 GB are free.")).getByRole("button", { name: "regenerate" }));
    const back = await answer("About 12 GB are free.");
    expect(await within(back).findByText("The conversation is being answered; wait for the answer first.")).toBeInTheDocument();
  });

  it("branch opens the new conversation the server made", async () => {
    const user = userEvent.setup();
    const asked: string[] = [];
    server.use(
      http.post("/api/chat/sessions/:id/messages/:mid/branch", ({ request }) => {
        asked.push(new URL(request.url).pathname);
        return HttpResponse.json({ session_id: "s-new" });
      }),
    );
    renderChat("#/chat/s-stats");
    await user.click(within(await answer("It is 41 % full.")).getByRole("button", { name: "branch" }));
    await waitFor(() => expect(location.hash).toBe("#/chat/s-new"));
    expect(asked).toEqual(["/api/chat/sessions/s-stats/messages/102/branch"]);
  });

  it("a refused branch says why under the answer", async () => {
    const user = userEvent.setup();
    server.use(
      http.post("/api/chat/sessions/:id/messages/:mid/branch", () =>
        HttpResponse.json({ detail: "Only an answer can be regenerated or branched from." }, { status: 409 }),
      ),
    );
    renderChat("#/chat/s-stats");
    const first = await answer("It is 41 % full.");
    await user.click(within(first).getByRole("button", { name: "branch" }));
    expect(await within(first).findByText("Only an answer can be regenerated or branched from.")).toBeInTheDocument();
    expect(location.hash).toBe("#/chat/s-stats");
  });

  it("a question has no buttons: only the answers do", async () => {
    renderChat("#/chat/s-stats");
    await answer("About 12 GB are free.");
    expect(screen.getAllByRole("button", { name: "copy answer" })).toHaveLength(2);
    const question = screen.getByText("How full is the disk?").closest(".fd-msg") as HTMLElement;
    expect(within(question).queryByRole("button", { name: "branch" })).not.toBeInTheDocument();
  });
});

describe("the thinking level of the composer", () => {
  function chatPosts() {
    const bodies: unknown[] = [];
    let messages = [...statsSession.messages];
    server.use(
      http.post("/api/chat", async ({ request }) => {
        const body = (await request.json()) as { message: string };
        bodies.push(body);
        messages = [...messages, stored("user", body.message), stored("assistant", `Answer number ${bodies.length}.`)];
        storeStats(messages);
        return sseResponse(answerEvents(`Answer number ${bodies.length}.`, "s-stats"));
      }),
    );
    return bodies;
  }

  it("the model's default sends no level; a chosen one goes with every message until it is changed", async () => {
    const user = userEvent.setup();
    const bodies = chatPosts();
    renderChat("#/chat/s-stats");
    await answer("About 12 GB are free.");
    const box = screen.getByRole("textbox", { name: "Message" });
    const level = screen.getByRole("combobox", { name: "Thinking" });
    expect(level).toHaveValue("");
    expect(within(level).getAllByRole("option").map((o) => o.textContent)).toEqual(["model default", "no thinking", "low", "medium", "high"]);
    /** Sends a message and waits for its answer to be in. */
    const say = async (text: string, answers: number) => {
      await user.type(box, `${text}{Enter}`);
      await screen.findByText(`Answer number ${answers}.`);
      await screen.findByRole("button", { name: "send" });
    };
    await say("one", 1);
    await user.selectOptions(level, "none");
    await say("two", 2);
    await say("three", 3);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({ message: "one" });
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");
    expect(bodies[1]).toMatchObject({ message: "two", reasoning_effort: "none" });
    expect(bodies[2]).toMatchObject({ message: "three", reasoning_effort: "none" });
  });

  it("a message with files sends the level as a form field", async () => {
    const user = userEvent.setup();
    let level: FormDataEntryValue | null = null;
    server.use(
      http.post("/api/chat/upload", async ({ request }) => {
        level = (await request.formData()).get("reasoning_effort");
        return sseResponse(answerEvents());
      }),
    );
    renderChat("#/chat/new");
    await user.selectOptions(screen.getByRole("combobox", { name: "Thinking" }), "low");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, new File(["df -h"], "notes.txt", { type: "text/plain" }));
    await user.type(screen.getByRole("textbox", { name: "Message" }), "read this{Enter}");
    await waitFor(() => expect(level).toBe("low"));
  });
});

describe("the conversation's numbers", () => {
  it("name the server and model, what fills the context, the last reply and the conversation's totals", async () => {
    renderChat("#/chat/s-stats");
    const pane = await screen.findByRole("region", { name: "Conversation numbers" });
    expect(await within(pane).findByText("test-server")).toBeInTheDocument();
    expect(within(pane).getByText("test-main")).toBeInTheDocument();
    const bar = within(pane).getByRole("figure", { name: "What fills the context" });
    expect(bar).toHaveTextContent("system ≈2,000");
    expect(bar).toHaveTextContent("tools ≈4,000");
    expect(bar).toHaveTextContent("history ≈6,000");
    expect(bar).toHaveTextContent("reply 200");
    expect(bar).toHaveTextContent("cached 9,000");
    expect(bar).toHaveTextContent("free 20,568");
    expect(within(pane).getByText(/12,200 tokens of 32,768/)).toBeInTheDocument();
    // the one estimate of the panel says how it is made
    expect(within(pane).getByText(/System, tools and history are an estimate/)).toBeInTheDocument();
    expect(within(pane).getByText("42.5 tok/s")).toBeInTheDocument();
    expect(within(pane).getByText("stop")).toBeInTheDocument();
    expect(within(pane).getByRole("img", { name: "reply speed (tok/s): 2 readings" })).toBeInTheDocument();
    // totals: 2 answers, 3 steps, 1 tool, 400 reply tokens, 12 s
    const totals = within(pane).getByRole("heading", { name: "This conversation" }).parentElement as HTMLElement;
    expect(totals).toHaveTextContent(/answers\s*2/);
    expect(totals).toHaveTextContent(/steps\s*3/);
    expect(totals).toHaveTextContent(/reply tokens\s*400/);
    expect(totals).toHaveTextContent(/time\s*12 s/);
  });

  it("is the thread's assist column, drawn only beside it", async () => {
    renderChat("#/chat/s-stats");
    const pane = await screen.findByRole("region", { name: "Conversation numbers" });
    expect(pane).toHaveClass("fd-col-assist", "fd-pane-beside");
    expect(pane.parentElement).toHaveClass("fd-cols-xl");
  });

  it("a conversation without numbers yet has no numbers column; its meter opens a sheet that says when they come", async () => {
    // v0.22.0: an empty column beside the thread took a quarter of the window from the thread for one sentence
    const user = userEvent.setup();
    renderChat("#/chat/new");
    const meter = await screen.findByRole("button", { name: "context used: ctx —" });
    expect(screen.queryByRole("region", { name: "Conversation numbers" })).toBeNull();
    await user.click(meter);
    const sheet = await screen.findByRole("dialog", { name: "Numbers" });
    expect(within(sheet).getByText(/The numbers come with the first answer/)).toBeInTheDocument();
  });

  it("the composer's meter shows how full the context is", async () => {
    renderChat("#/chat/s-stats");
    const meter = await screen.findByRole("button", { name: "context used: ctx 37 %" });
    // the room of a full context's words, so the composer's row is the same before the first number and after it
    expect(meter.querySelector(".fd-meter-btn-text")).toHaveAttribute("data-widest", "ctx 100 %");
  });

  it("the meter opens the numbers in a sheet where they are not beside the thread, and the sheet closes", async () => {
    const user = userEvent.setup();
    renderChat("#/chat/s-stats");
    const pane = await screen.findByRole("region", { name: "Conversation numbers" });
    // (below XL the pane is not drawn: it has no boxes)
    pane.getClientRects = () => [] as unknown as DOMRectList;
    await user.click(await screen.findByRole("button", { name: "context used: ctx 37 %" }));
    const sheet = await screen.findByRole("dialog", { name: "Numbers" });
    expect(within(sheet).getByText("test-main")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Numbers" })).not.toBeInTheDocument());
  });

  it("where the numbers stand beside the thread the meter brings them into view instead", async () => {
    const user = userEvent.setup();
    renderChat("#/chat/s-stats");
    const pane = await screen.findByRole("region", { name: "Conversation numbers" });
    pane.getClientRects = () => [{}] as unknown as DOMRectList;
    const scroll = vi.fn();
    pane.scrollIntoView = scroll;
    await user.click(await screen.findByRole("button", { name: "context used: ctx 37 %" }));
    expect(scroll).toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Numbers" })).not.toBeInTheDocument();
  });
});
