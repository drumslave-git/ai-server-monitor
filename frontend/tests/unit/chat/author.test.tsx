// Write with AI (a check's page) and Fix with AI (a failed run's page) are chats with the main model embedded in the page: the
// page does not change, the conversation is listed in Chat, and the model writes scripts with check_test, which tests them. On a
// check's page each one goes into the editor as the model makes it, with its result, not saved; a message from the card carries
// the editor's script when the model has not seen it. A failed run's page and the Chat page open a tested script in the editor.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorView } from "@uiw/react-codemirror";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPlace, placeConversation, runPlace } from "../../../src/chat/conversation";
import { authorStart, getPendingDraft, openInEditor, setPendingDraft } from "../../../src/components/Author";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { answerEvents, authorEvents, authorSession, liveStream, newSession, sseResponse, TESTED_SCRIPT } from "../../mocks/fixtures/chat";
import { DISK_SCRIPT, jobsList } from "../../mocks/fixtures/jobs";
import { server } from "../../mocks/server";
import { installDialogBehaviour } from "../kit/part1-support";
import { installFakeEventSource } from "../shell/fake-event-source";
import { capture as captureJob, renderJobs } from "../jobs/support";
import { renderChat } from "./render";

installFakeEventSource();
let dialogs: ReturnType<typeof installDialogBehaviour>;
beforeEach(() => {
  dialogs = installDialogBehaviour();
  server.use(http.get("/api/jobs", () => HttpResponse.json(jobsList())));
});
afterEach(() => {
  dialogs.remove();
  setPendingDraft(null);
  for (const place of [checkPlace("script:disk"), checkPlace(null), checkPlace("my-disk"), runPlace(53)]) placeConversation(place, null);
  server.events.removeAllListeners();
  history.replaceState(null, "", "#/");
});

const WRITE = { label: "Write with AI: also check inodes", source: "What the owner wants:\nalso check inodes", check: "script:disk", name: "Disk of the root volume" };
const FIX = { label: "Fix with AI: Disk of the root volume, run from 2026-12-06 10:00", source: "Run 53", check: "script:disk", name: "Disk of the root volume" };

/** Answers POST `path` with the stream the test feeds, and records the bodies. */
function feed(path: string, stream: ReturnType<typeof liveStream>) {
  const bodies: unknown[] = [];
  server.use(
    http.post(path, async ({ request }) => {
      bodies.push(await request.json());
      return stream.response();
    }),
  );
  return bodies;
}

const openCheck = async () => {
  history.replaceState(null, "", "#/jobs/script:disk");
  const view = renderJobs("script:disk");
  await screen.findByRole("heading", { level: 1, name: "Disk of the root volume" });
  return view;
};

/** The owner's edit at the end of the check's script (jsdom cannot type into CodeMirror; its own change is what typing makes). */
function typeInEditor(text: string) {
  const view = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Script" }))!;
  act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: text } }));
}

const writeCard = () => screen.getByRole("region", { name: "Write with AI" });

describe("how a conversation starts and where a script goes", () => {
  it("authorStart names the address, the body and the label of Write with AI and of Fix with AI", () => {
    expect(authorStart({ kind: "write", request: "inodes", slug: "script:disk", script: "x" })).toEqual([
      "/api/chat/write-check",
      { request: "inodes", slug: "script:disk", name: undefined, script: "x" },
      "Write with AI: inodes",
    ]);
    expect(authorStart({ kind: "write", request: "inodes", slug: null, name: "Disk" })[1]).toEqual({ request: "inodes", slug: undefined, name: "Disk", script: undefined });
    expect(authorStart({ kind: "fix", runId: 53 })).toEqual(["/api/chat/fix-run", { run_id: 53 }, "Fix with AI"]);
  });

  it("openInEditor opens the check's page, or the new check page, with the script waiting for that editor only", () => {
    openInEditor({ slug: "script:disk", script: "A", name: "Disk" });
    expect(location.hash).toBe("#/jobs/script%3Adisk");
    expect(getPendingDraft("script:disk")).toEqual({ slug: "script:disk", script: "A", name: "Disk" });
    expect(getPendingDraft(null)).toBeNull();
    expect(getPendingDraft("other")).toBeNull();
    openInEditor({ slug: null, script: "B", name: null });
    expect(location.hash).toBe("#/jobs/new");
    expect(getPendingDraft(null)?.script).toBe("B");
    expect(getPendingDraft("script:disk")).toBeNull();
  });
});

describe("Write with AI on a check's page", () => {
  it("starts the conversation in the card: the page stays, the label shows with the composed message folded, Chat lists it", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    const bodies = feed("/api/chat/write-check", stream);
    await openCheck();
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    expect(screen.getByText(/A chat with the main model, here and listed in Chat/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should change/), "  also check inodes ");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ request: "also check inodes", slug: "script:disk" });
    expect((bodies[0] as { script: string }).script).toContain("df --output");
    expect(screen.getByText("Listed in Chat once it starts.")).toBeInTheDocument();
    const [session] = authorEvents(WRITE);
    stream.send(...session);
    expect(await screen.findByRole("link", { name: "open it there" })).toHaveAttribute("href", "#/chat/s-author");
    const fold = screen.getByText("source data").closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    expect(fold).toHaveTextContent("What the owner wants:");
    // the conversation scrolls in its own box on the page
    expect(screen.getByRole("region", { name: "Conversation" })).toHaveClass("fd-scroll");
    // its messages stand a panel's gap apart, as in Chat's thread: a name chip never touches the message above it
    const messages = screen.getByRole("region", { name: "Conversation" }).querySelector(".fd-msg")!.parentElement!;
    expect(messages).toHaveClass("fd-col", "fd-gap-4");
    // and fills its pane, the composer to the pane's edge: no prose measure inside a pane that is a share of the row already
    expect(screen.getByRole("region", { name: "Write with AI" }).querySelector(".fd-measure-prose")).toBeNull();
    expect(location.hash).toBe("#/jobs/script:disk");
    // the request box made way for the conversation; while the model works, its composer stops it
    expect(screen.queryByLabelText(/^what should change/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "stop" })).toBeInTheDocument();
    stream.close();
  });

  it("each test the model makes puts its script in the editor on this page and its result under it; the other edits stay, nothing is saved", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    feed("/api/chat/write-check", stream);
    const saves: string[] = [];
    server.events.on("request:start", ({ request }) => {
      if (request.method === "PATCH") saves.push(request.url);
    });
    await openCheck();
    await user.clear(screen.getByLabelText(/^note/));
    await user.type(screen.getByLabelText(/^note/), "Read inodes too.");
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should change/), "also check inodes");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    const [session, call, result, ...rest] = authorEvents(WRITE);
    stream.send(...session);
    stream.send(...call);
    // the model's script is in the editor while its test runs; the page's own test run waits for it
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%"));
    expect(screen.getByRole("button", { name: "testing…" })).toBeDisabled();
    stream.send(...result);
    // its result shows as a test run's does
    expect(await screen.findByText("41% used, inodes 3%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "test run" })).toBeEnabled();
    for (const event of rest) stream.send(...event);
    stream.close();
    // the stored thread that replaces the live one changes nothing in the editor, and there is nothing to click to use a script
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%");
    expect(screen.getByText("41% used, inodes 3%")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /in the editor/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^note/)).toHaveValue("Read inodes too.");
    expect(location.hash).toBe("#/jobs/script:disk");
    expect(saves).toEqual([]);
  });

  it("a test that failed puts its script in the editor without a result; another tool changes nothing", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    feed("/api/chat/write-check", stream);
    await openCheck();
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should change/), "also check inodes");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    const [session, call] = authorEvents(WRITE);
    stream.send(...session);
    stream.send("tool_call", { id: "call-bash", name: "bash", args: { command: "echo '#!/bin/bash'" }, kind: null });
    stream.send("tool_result", { id: "call-bash", name: "bash", ok: true, truncated: false, size: 12, preview: "#!/bin/bash" });
    await screen.findByText(/^used a tool/);
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("df --output");
    stream.send(...call);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%"));
    expect(screen.getByRole("button", { name: "testing…" })).toBeDisabled();
    stream.send("tool_result", { id: "call-test", name: "check_test", ok: false, truncated: false, size: 40, preview: "the script cannot be saved", text: "the script cannot be saved: no shebang" });
    expect(await screen.findByRole("button", { name: "test run" })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%");
    expect(screen.queryByText("41% used, inodes 3%")).not.toBeInTheDocument();
    stream.close();
  });

  it("asks the model more in the same conversation, from the box under it, with the editor's script when the model has not seen it", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const uploaded: { fields: Record<string, string>; files: { name: string; text: string }[] }[] = [];
    const [question, answer] = newSession.messages;
    const reply = (text: string) => [{ ...question, content: text }, { ...answer, content: `Answer ${asked.length + uploaded.length}.` }];
    const thread: unknown[] = [];
    server.use(
      http.post("/api/chat", async ({ request }) => {
        const body = (await request.json()) as { message: string };
        asked.push(body);
        thread.push(...reply(body.message));
        return sseResponse(answerEvents(`Answer ${asked.length + uploaded.length}.`, "s-author"));
      }),
      http.post("/api/chat/upload", async ({ request }) => {
        const form = await request.formData();
        const fields: Record<string, string> = {};
        const files: { name: string; text: string }[] = [];
        for (const [key, value] of form.entries()) {
          if (typeof value === "string") fields[key] = value;
          else files.push({ name: `${key}:${value.name}`, text: await value.text() });
        }
        uploaded.push({ fields, files });
        thread.push(...reply(fields.message));
        return sseResponse(answerEvents(`Answer ${asked.length + uploaded.length}.`, "s-author"));
      }),
      // once asked, the stored conversation has the questions and their answers
      http.get("/api/chat/sessions/s-author", () => HttpResponse.json({ ...authorSession, messages: [...authorSession.messages, ...thread] })),
    );
    placeConversation(checkPlace("script:disk"), "s-author");
    await openCheck();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send" })).toHaveAttribute("aria-disabled", "true");
    // the editor has the saved script, not the one the model tested last: the message carries it
    await user.type(screen.getByRole("textbox", { name: "Message" }), "how are inodes read?{Enter}");
    expect(await screen.findByText("Answer 1.")).toBeInTheDocument();
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].fields).toEqual({ message: "how are inodes read?", session_id: "s-author" });
    expect(uploaded[0].files).toHaveLength(1);
    expect(uploaded[0].files[0].name).toBe("files:script-in-the-editor.sh");
    expect(uploaded[0].files[0].text).toContain("df --output");
    expect(screen.getByText("how are inodes read?")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
    // the model has it now: the next message goes without it
    await user.type(screen.getByRole("textbox", { name: "Message" }), "and the warn level?{Enter}");
    expect(await screen.findByText("Answer 2.")).toBeInTheDocument();
    expect(asked).toEqual([{ message: "and the warn level?", session_id: "s-author" }]);
    // the owner changed the script: the next message carries it again
    typeInEditor("\n# mine");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "look at my change{Enter}");
    expect(await screen.findByText("Answer 3.")).toBeInTheDocument();
    expect(uploaded).toHaveLength(2);
    expect(uploaded[1].files[0].text).toMatch(/\n# mine$/);
  });

  it("a message whose script the model has seen goes without it; a refused one stays in the box with the server's reason", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const [question, answer] = newSession.messages;
    const thread: unknown[] = [];
    server.use(
      http.post("/api/chat", async ({ request }) => {
        const body = (await request.json()) as { message: string };
        asked.push(body);
        thread.push({ ...question, content: body.message }, { ...answer, content: "Inodes are read with df -i." });
        return sseResponse(answerEvents("Inodes are read with df -i.", "s-author"));
      }),
      http.post("/api/chat/upload", () => HttpResponse.json({ detail: "The attachments are too large." }, { status: 413 })),
      // the model's last test is the script the check has saved; once asked, the stored conversation has the answer
      http.get("/api/chat/sessions/s-author", () => {
        const [first, call, ...rest] = authorSession.messages;
        return HttpResponse.json({
          ...authorSession,
          messages: [first, { ...call, tool_calls: [{ ...call.tool_calls![0], function: { name: "check_test", arguments: JSON.stringify({ script: DISK_SCRIPT }) } }] }, ...rest, ...thread],
        });
      }),
    );
    placeConversation(checkPlace("script:disk"), "s-author");
    await openCheck();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "how are inodes read?{Enter}");
    await waitFor(() => expect(asked).toEqual([{ message: "how are inodes read?", session_id: "s-author" }]));
    expect(await screen.findByText("Inodes are read with df -i.")).toBeInTheDocument();
    // the owner's change goes along, and the server refuses it: nothing is lost
    typeInEditor("\n# mine");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "look at my change{Enter}");
    expect(await screen.findByText("The attachments are too large.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("look at my change");
    // the thread is as it was: the refused message is not in it
    expect(within(screen.getByRole("region", { name: "Conversation" })).queryByText("look at my change")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("# mine");
  });

  it("the page opens with the conversation it had, which stays through a save; new conversation brings the request box back", async () => {
    const user = userEvent.setup();
    placeConversation(checkPlace("script:disk"), "s-author");
    await openCheck();
    // the card is open with the conversation, as it was left
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^name/), " 2");
    await user.click(screen.getByRole("button", { name: "save" }));
    expect(await screen.findByText("saved")).toBeInTheDocument();
    expect(screen.getByText("The script passes.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "new conversation" }));
    expect(screen.queryByText("The script passes.")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^what should change/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "open it there" })).not.toBeInTheDocument();
  });

  it("a conversation started for a new check goes on with the check once it is created", async () => {
    const user = userEvent.setup();
    const created = captureJob("post", "/api/jobs", () => HttpResponse.json(makeJob({ slug: "my-disk", name: "My disk" }), { status: 201 }));
    history.replaceState(null, "", "#/jobs/new");
    const page = renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    await user.type(screen.getByLabelText(/^name/), "My disk");
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should the check look at/), "also check inodes");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    // the model's script is in the new check's editor
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%");
    await user.click(screen.getByRole("button", { name: "create check" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/my-disk"));
    expect(created[0].body).toMatchObject({ name: "My disk", slug: "my-disk", script: TESTED_SCRIPT });
    page.unmount();
    server.use(http.get("/api/jobs/my-disk", () => HttpResponse.json(makeJob({ slug: "my-disk", name: "My disk", kind: "check" }))));
    renderJobs("my-disk");
    await screen.findByRole("heading", { level: 1, name: "My disk" });
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open it there" })).toHaveAttribute("href", "#/chat/s-author");
  });

  it("a new check's starter script is not the owner's: it goes neither with the start nor with a follow-up", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const uploaded: unknown[] = [];
    const [question, answer] = newSession.messages;
    const started: { script?: string }[] = [];
    // the model asked before it wrote anything: the stored thread has no check_test
    const thread: unknown[] = [authorSession.messages[0], { ...answer, content: "Which volume should it watch?" }];
    server.use(
      http.post("/api/chat/write-check", async ({ request }) => {
        started.push((await request.json()) as { script?: string });
        return sseResponse(answerEvents("Which volume should it watch?", "s-author"));
      }),
      http.post("/api/chat", async ({ request }) => {
        const body = (await request.json()) as { message: string };
        asked.push(body);
        thread.push({ ...question, content: body.message }, { ...answer, content: "The root one then." });
        return sseResponse(answerEvents("The root one then.", "s-author"));
      }),
      http.post("/api/chat/upload", () => {
        uploaded.push(true);
        return sseResponse(answerEvents("The root one then.", "s-author"));
      }),
      http.get("/api/chat/sessions/s-author", () => HttpResponse.json({ ...authorSession, messages: thread })),
    );
    history.replaceState(null, "", "#/jobs/new");
    renderJobs("new");
    await screen.findByRole("heading", { level: 1, name: "New check" });
    expect(screen.getByRole("region", { name: "Write with AI" })).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^what should the check look at/), "disk space");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    expect(await screen.findByText("Which volume should it watch?")).toBeInTheDocument();
    expect(started).toHaveLength(1);
    expect(started[0].script).toBeUndefined();
    await user.type(screen.getByRole("textbox", { name: "Message" }), "the root one{Enter}");
    expect(await screen.findByText("The root one then.")).toBeInTheDocument();
    expect(asked).toEqual([{ message: "the root one", session_id: "s-author" }]);
    expect(uploaded).toEqual([]);
  });
});

describe("Fix with AI on a failed run's page", () => {
  const openRun = async () => {
    history.replaceState(null, "", "#/jobs/script:disk/runs/53");
    const view = renderJobs("script:disk", "runs", "53");
    await screen.findByRole("heading", { level: 1, name: "Run #53" });
    return view;
  };

  it("posts the run, shows the conversation on the page, and opens the fixed script in the check's editor with it", async () => {
    const user = userEvent.setup();
    const stream = liveStream();
    const bodies = feed("/api/chat/fix-run", stream);
    server.use(http.get("/api/chat/sessions/s-fix", () => HttpResponse.json({ detail: "gone" }, { status: 404 })));
    const page = await openRun();
    expect(screen.getByText(/reads this run's error and the script/)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "fix with AI" }));
    // until the server's label comes, the first message says what was asked
    expect(await within(await screen.findByRole("region", { name: "Conversation" })).findByText("Fix with AI")).toBeInTheDocument();
    await waitFor(() => expect(bodies).toEqual([{ run_id: 53 }]));
    const events = authorEvents(FIX, "s-fix");
    // stopped before done: the live thread stays, with its tested script
    for (const event of events.slice(0, 4)) stream.send(...event);
    expect(await screen.findByText(FIX.label)).toBeInTheDocument();
    expect(location.hash).toBe("#/jobs/script:disk/runs/53");
    stream.send(...events[4]);
    stream.close();
    const button = await screen.findByRole("button", { name: "open in the editor" });
    expect(button).toHaveAttribute("title", expect.stringContaining("Disk of the root volume"));
    await user.click(button);
    expect(location.hash).toBe("#/jobs/script%3Adisk");
    expect(getPendingDraft("script:disk")).toEqual({ slug: "script:disk", name: "Disk of the root volume", script: TESTED_SCRIPT });
    page.unmount();
    // the check's page has the script in its editor and the conversation in its Write with AI pane
    server.use(http.get("/api/chat/sessions/s-fix", () => HttpResponse.json({ ...authorSession, id: "s-fix" })));
    await openCheck();
    expect(await screen.findByRole("textbox", { name: "Script" })).toHaveTextContent("inodes 3%");
    expect(await screen.findByRole("link", { name: "open it there" })).toHaveAttribute("href", "#/chat/s-fix");
  });

  it("the run's page shows its conversation again when it is opened again", async () => {
    placeConversation(runPlace(53), "s-author");
    await openRun();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "fix with AI" })).not.toBeInTheDocument();
  });

  it("the server's refusal is shown in the card and nothing opens", async () => {
    const user = userEvent.setup();
    server.use(http.post("/api/chat/fix-run", () => HttpResponse.json({ detail: "Run not found" }, { status: 404 })));
    await openRun();
    await user.click(await screen.findByRole("button", { name: "fix with AI" }));
    expect(await screen.findByText(/Run not found/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the editor" })).not.toBeInTheDocument();
    // a new conversation starts over: the button is back
    await user.click(screen.getByRole("button", { name: "new conversation" }));
    expect(screen.getByRole("button", { name: "fix with AI" })).toBeInTheDocument();
  });
});

describe("a stored conversation in Chat", () => {
  it("a Write with AI conversation shows its label and opens its tested script in its check's editor, with the conversation", async () => {
    const user = userEvent.setup();
    const chat = renderChat("#/chat/s-author");
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "open in the editor" }));
    expect(location.hash).toBe("#/jobs/script%3Adisk");
    expect(getPendingDraft("script:disk")).toEqual({ slug: "script:disk", name: "Disk of the root volume", script: "#!/bin/bash\necho 'DISK OK - stored'\n" });
    chat.unmount();
    await openCheck();
    const card = writeCard();
    expect(await within(card).findByText("The script passes.")).toBeInTheDocument();
  });

  it("a check_test in a plain conversation opens in a new check's editor", async () => {
    const user = userEvent.setup();
    const [first, ...rest] = authorSession.messages;
    server.use(
      http.get("/api/chat/sessions/s-plain", () =>
        HttpResponse.json({ ...authorSession, id: "s-plain", title: "Plain", messages: [{ ...first, content: "write me a disk check", meta: {} }, ...rest] }),
      ),
    );
    renderChat("#/chat/s-plain");
    const button = await screen.findByRole("button", { name: "open in the editor" });
    expect(button).toHaveAttribute("title", expect.stringContaining("a new check"));
    await user.click(button);
    expect(location.hash).toBe("#/jobs/new");
    expect(getPendingDraft(null)?.script).toContain("DISK OK - stored");
  });

  it("a test that failed, or another tool, has nothing to open", async () => {
    const [first, call, result, answer] = authorSession.messages;
    server.use(
      http.get("/api/chat/sessions/s-failed", () =>
        HttpResponse.json({ ...authorSession, id: "s-failed", messages: [first, call, { ...result, meta: { ok: false } }, answer] }),
      ),
    );
    const failed = renderChat("#/chat/s-failed");
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the editor" })).not.toBeInTheDocument();
    failed.unmount();
    // a plain answer with a shell call (s-disk) has none either
    renderChat("#/chat/s-disk");
    expect(await screen.findByText(/used a tool/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the editor" })).not.toBeInTheDocument();
  });
});
