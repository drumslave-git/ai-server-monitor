// Write with AI and Fix with AI (the check pages) open a new chat with the main model, as Explain does: the conversation is
// in the list at once under the name the server gave it, the model tests scripts with check_test, and each tested script
// opens in the check's editor (a new check's when the chat is for none), not saved.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { getPendingDraft, openInEditor, setPendingDraft, startAuthor, takeAuthor } from "../../../src/components/Author";
import { authorEvents, authorSession, liveStream, TESTED_SCRIPT } from "../../mocks/fixtures/chat";
import { server } from "../../mocks/server";
import { renderChat } from "./render";

afterEach(() => {
  takeAuthor(); // a request a test left behind must not reach the next one
  setPendingDraft(null);
  history.replaceState(null, "", "#/");
});

const WRITE = { label: "Write with AI: also check inodes", source: "What the owner wants:\nalso check inodes", check: "script:disk", name: "Disk of the root volume" };

describe("the hand-over between the check pages, the chat and the editor", () => {
  it("startAuthor opens a new chat and leaves the request for the Chat page, once", () => {
    startAuthor({ kind: "fix", runId: 53 });
    expect(location.hash).toBe("#/chat/new");
    expect(takeAuthor()).toEqual({ kind: "fix", runId: 53 });
    expect(takeAuthor()).toBeNull();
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

describe("the Chat page opened by Write with AI or Fix with AI", () => {
  function capture(path: string, stream: ReturnType<typeof liveStream>) {
    const bodies: unknown[] = [];
    server.use(
      http.post(path, async ({ request }) => {
        bodies.push(await request.json());
        return stream.response();
      }),
    );
    return bodies;
  }

  function countLists() {
    const calls = { n: 0 };
    server.events.on("request:start", ({ request }) => {
      if (request.method === "GET" && new URL(request.url).pathname === "/api/chat/sessions") calls.n++;
    });
    return calls;
  }

  it("Write with AI posts the request, shows its label with the composed message folded, and the list gets the chat at once", async () => {
    startAuthor({ kind: "write", request: "also check inodes", slug: "script:disk", name: undefined, script: "#!/bin/bash\necho old\n" });
    const stream = liveStream();
    const bodies = capture("/api/chat/write-check", stream);
    const lists = countLists();
    renderChat("#/chat/new");
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    await waitFor(() => expect(bodies).toEqual([{ request: "also check inodes", slug: "script:disk", script: "#!/bin/bash\necho old\n" }]));
    const before = lists.n;
    const [session] = authorEvents(WRITE);
    stream.send(...session);
    // the conversation has its address, and the list is asked again at once: the server named it before the model answered
    await waitFor(() => expect(location.hash).toBe("#/chat/s-author"));
    await waitFor(() => expect(lists.n).toBeGreaterThan(before));
    const fold = screen.getByText("source data").closest("details")!;
    expect(fold).not.toHaveAttribute("open");
    expect(fold).toHaveTextContent("What the owner wants:");
    stream.close();
    server.events.removeAllListeners();
  });

  it("a tested script opens in the check's editor once the answer is complete, not while the model works", async () => {
    const user = userEvent.setup();
    startAuthor({ kind: "write", request: "also check inodes", slug: "script:disk", script: "x" });
    const stream = liveStream();
    capture("/api/chat/write-check", stream);
    renderChat("#/chat/new");
    const events = authorEvents(WRITE);
    for (const event of events.slice(0, 3)) stream.send(...event);
    await screen.findByText(/^used a tool/);
    expect(screen.queryByRole("button", { name: "open in the editor" })).not.toBeInTheDocument();
    for (const event of events.slice(3)) stream.send(...event);
    stream.close();
    const button = await screen.findByRole("button", { name: "open in the editor" });
    expect(button).toHaveAttribute("title", expect.stringContaining("Disk of the root volume"));
    await user.click(button);
    await waitFor(() => expect(location.hash).toBe("#/jobs/script%3Adisk"));
    // the live thread was replaced by the stored one: its script is the one that opens
    expect(getPendingDraft("script:disk")?.script).toMatch(/DISK OK - (stored|41%)/);
  });

  it("Fix with AI posts the run and opens the fixed script in the check's editor", async () => {
    const user = userEvent.setup();
    startAuthor({ kind: "fix", runId: 53 });
    const stream = liveStream();
    const bodies = capture("/api/chat/fix-run", stream);
    server.use(http.get("/api/chat/sessions/s-fix", () => HttpResponse.json({ detail: "gone" }, { status: 404 })));
    renderChat("#/chat/new");
    expect(await screen.findByText("Fix with AI")).toBeInTheDocument();
    await waitFor(() => expect(bodies).toEqual([{ run_id: 53 }]));
    const fix = { label: "Fix with AI: Disk of the root volume, run from 2026-12-06 10:00", source: "Run 53", check: "script:disk", name: "Disk of the root volume" };
    const events = authorEvents(fix, "s-fix");
    // stopped before done: the live thread stays, with its tested script
    for (const event of events.slice(0, 4)) stream.send(...event);
    expect(await screen.findByText(fix.label)).toBeInTheDocument();
    stream.send(...events[4]);
    stream.close();
    const button = await screen.findByRole("button", { name: "open in the editor" });
    await user.click(button);
    expect(location.hash).toBe("#/jobs/script%3Adisk");
    expect(getPendingDraft("script:disk")).toEqual({ slug: "script:disk", name: "Disk of the root volume", script: TESTED_SCRIPT });
  });

  it("the server's refusal is shown and nothing opens", async () => {
    startAuthor({ kind: "fix", runId: 999 });
    server.use(http.post("/api/chat/fix-run", () => HttpResponse.json({ detail: "Run not found" }, { status: 404 })));
    renderChat("#/chat/new");
    expect(await screen.findByText(/Run not found/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open in the editor" })).not.toBeInTheDocument();
  });
});

describe("a stored conversation", () => {
  it("a Write with AI conversation shows its label and opens its tested script in its check's editor", async () => {
    const user = userEvent.setup();
    renderChat("#/chat/s-author");
    expect(await screen.findByText("Write with AI: also check inodes")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "open in the editor" }));
    expect(location.hash).toBe("#/jobs/script%3Adisk");
    expect(getPendingDraft("script:disk")).toEqual({ slug: "script:disk", name: "Disk of the root volume", script: "#!/bin/bash\necho 'DISK OK - stored'\n" });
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
