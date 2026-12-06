// Write with AI (a check's page) and Fix with AI (a failed run's page) are chats with the main model embedded in the page: the
// page does not change, the conversation is listed in Chat, the model tests scripts with check_test, and a tested script goes
// into the check's editor (on the same page for Write with AI), not saved. The Chat page opens a tested script in the editor too.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkPlace, placeConversation, runPlace } from "../../../src/chat/conversation";
import { authorStart, getPendingDraft, openInEditor, setPendingDraft } from "../../../src/components/Author";
import { makeJob } from "../../mocks/fixtures/dashboard";
import { answerEvents, authorEvents, authorSession, liveStream, newSession, sseResponse, TESTED_SCRIPT } from "../../mocks/fixtures/chat";
import { jobsList } from "../../mocks/fixtures/jobs";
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

const writeCard = () => screen.getByRole("button", { name: "Write with AI" }).closest("section")!;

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
    await user.click(screen.getByText("Write with AI"));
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
    expect(location.hash).toBe("#/jobs/script:disk");
    // the request box made way for the conversation; while the model works, its composer stops it
    expect(screen.queryByLabelText(/^what should change/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "stop" })).toBeInTheDocument();
    stream.close();
  });

  it("a tested script goes into the editor on this page once the answer is complete; the other edits stay, nothing is saved", async () => {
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
    await user.click(screen.getByText("Write with AI"));
    await user.type(screen.getByLabelText(/^what should change/), "also check inodes");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    const events = authorEvents(WRITE);
    for (const event of events.slice(0, 3)) stream.send(...event);
    await screen.findByText(/^used a tool/);
    expect(screen.queryByRole("button", { name: "use in the editor" })).not.toBeInTheDocument();
    for (const event of events.slice(3)) stream.send(...event);
    stream.close();
    // the live thread is replaced by the stored one: its script is the one that goes in
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    const button = await screen.findByRole("button", { name: "use in the editor" });
    expect(button).toHaveAttribute("title", expect.stringContaining("editor on this page"));
    await user.click(button);
    expect(screen.getByRole("textbox", { name: "Script" })).toHaveTextContent("DISK OK - stored");
    expect(screen.getByLabelText(/^note/)).toHaveValue("Read inodes too.");
    expect(location.hash).toBe("#/jobs/script:disk");
    expect(saves).toEqual([]);
  });

  it("asks the model more in the same conversation, from the box under it", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const [question, answer] = newSession.messages;
    server.use(
      http.post("/api/chat", async ({ request }) => {
        asked.push(await request.json());
        return sseResponse(answerEvents("Inodes are read with df -i.", "s-author"));
      }),
      // once asked, the stored conversation has the question and its answer
      http.get("/api/chat/sessions/s-author", () =>
        HttpResponse.json(
          asked.length
            ? { ...authorSession, messages: [...authorSession.messages, { ...question, content: "how are inodes read?" }, { ...answer, content: "Inodes are read with df -i." }] }
            : authorSession,
        ),
      ),
    );
    placeConversation(checkPlace("script:disk"), "s-author");
    await openCheck();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send" })).toHaveAttribute("aria-disabled", "true");
    await user.type(screen.getByRole("textbox", { name: "Message" }), "how are inodes read?{Enter}");
    await waitFor(() => expect(asked).toEqual([{ message: "how are inodes read?", session_id: "s-author" }]));
    expect(await screen.findByText("Inodes are read with df -i.")).toBeInTheDocument();
    expect(screen.getByText("how are inodes read?")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("");
  });

  it("the page opens with the conversation it had, which stays through a save; new conversation brings the request box back", async () => {
    const user = userEvent.setup();
    placeConversation(checkPlace("script:disk"), "s-author");
    await openCheck();
    // the card is open with the conversation, as it was left
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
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
    await user.click(screen.getByText("Write with AI"));
    await user.type(screen.getByLabelText(/^what should the check look at/), "also check inodes");
    await user.click(screen.getByRole("button", { name: "write with AI" }));
    await user.click(await screen.findByRole("button", { name: "use in the editor" }));
    await user.click(screen.getByRole("button", { name: "create check" }));
    await waitFor(() => expect(location.hash).toBe("#/jobs/my-disk"));
    expect(created[0].body).toMatchObject({ name: "My disk", slug: "my-disk" });
    expect(String(created[0].body?.script)).toMatch(/DISK OK - (stored|41%)/);
    page.unmount();
    server.use(http.get("/api/jobs/my-disk", () => HttpResponse.json(makeJob({ slug: "my-disk", name: "My disk", kind: "check" }))));
    renderJobs("my-disk");
    await screen.findByRole("heading", { level: 1, name: "My disk" });
    expect(await screen.findByText("The script passes.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "open it there" })).toHaveAttribute("href", "#/chat/s-author");
  });
});

describe("Fix with AI on a failed run's page", () => {
  const openRun = async () => {
    history.replaceState(null, "", "#/jobs/script:disk/runs/53");
    const view = renderJobs("script:disk", "runs", "53");
    await screen.findByRole("heading", { level: 1, name: "Disk of the root volume, run #53" });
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
    // the check's page has the script in its editor and the conversation in its Write with AI card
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
