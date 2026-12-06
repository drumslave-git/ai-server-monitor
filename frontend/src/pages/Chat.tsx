import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useDropzone } from "react-dropzone";
import { api, type Schemas } from "../api";
import { ApprovalCards } from "../components/ApprovalCards";
import { ProposalRef, ToolName, callsOfHref, llmCallsHref, mcpToolsHref } from "../components/EntityRefs";
import { HostCommand } from "../components/HostCommand";
import { PromptCard, type ChatCard } from "../components/PromptCard";
import { RunnableMarkdown } from "../components/RunnableMarkdown";
import { pendingToThread, storedToThread, useAttachments, type ThreadAttachment } from "../chat/attachments";
import { ago, bytes } from "../fmt";
import { takeExplain, type ExplainRequest } from "../components/Explain";
import { openInEditor, takeAuthor, type AuthorRequest } from "../components/Author";
import { ThinkingFold, ThinkingPreview, ToolArguments } from "../components/Thinking";
import { AttachmentChip, AttachmentImage, AttachmentRow, Button, Code, Column, Command, Composer, Empty, EntityLink, ErrorText, Field, Fold, IconButton, Inline, Link, LinkButton, List, ListItem, Message, Meta, PageHeader, Pad, Pane, Panes, Select, Status, Text, Toolbar, type Tone } from "../kit";
import { useStream } from "../live";
import { useMatchMedia, useNow, usePoll } from "../ui";
import { parseHash, useUrlFilters } from "../route";

type SessionList = Schemas["ChatSessionList"];
type SessionDoc = Schemas["ChatSession"];

type ToolUse = {
  id: string;
  name: string;
  args?: unknown;
  ok?: boolean;
  preview?: string;
  kind?: string | null;
  /** What the model said to the owner just before this call: stays as text above the call. */
  narration?: string;
  /** What the model thought in the step that made this call: a closed fold above the call (and its narration). */
  thought?: string;
  /** Seconds the tool has been running (progress events while it runs). */
  elapsed?: number;
  approval?: { id: number; status: string };
  /** The proposal a `propose` call filed (its result says `"proposal": <id>`). */
  proposal?: number;
};
/** The first message of an Explain, Write with AI or Fix with AI conversation: shown as its label, the source data folded. */
type ExplainNote = { label: string; source: string };
/** Where a Write with AI or Fix with AI conversation opens a tested script: the check, or a new one called `name`. */
type AuthorTarget = { check: string | null; name: string | null };
/** A command the owner ran from an answer (`run` event of POST /api/chat/sessions/{id}/run). */
type CommandRun = {
  command: string;
  mode?: "read-only" | "write";
  action_id?: number | null;
  exit_code: number | null;
  duration_s: number;
  /** "running" while it runs (only here), "error" when it could not run. */
  stopped: string | null;
  truncated: boolean;
  output: string;
};
type Turn =
  | { role: "user"; text: string; explain?: ExplainNote; author?: AuthorTarget; attachments?: ThreadAttachment[] }
  | { role: "run"; run: CommandRun }
  | {
      role: "assistant";
      text: string;
      tools: ToolUse[];
      /** What the model thought that no tool call followed yet: the step it is in now, or the one that led to the
       *  answer. The thinking of a step that made a call is that call's `thought`. */
      thinking: string[];
      /** The step whose thinking is still streaming in (the last entry of `thinking`), live only. */
      thinkingStep?: number;
      /** The model is thinking right now: its newest thinking shows as the rolling preview. */
      previewing?: boolean;
      live?: boolean;
      error?: string;
      stopped?: boolean;
      /** The answer broke off and is being asked for again (event `retry`), until its first new token. */
      retry?: { attempt: number; of: number };
      /** Questions the model asked the owner (`ask_owner`), open or answered. */
      cards?: ChatCard[];
      /** The run stopped for these approvals (action ids); `text` is the waiting note. */
      waiting?: number[];
      /** Set once the note was rewritten to what was decided: action id → final status. */
      outcome?: Record<string, string>;
      /** Logs page link: the session and the turn id of this answer. */
      session?: string;
      /** The MCP part of the turn (meta `mcp_domains`); absent when no MCP tool was enabled. */
      domains?: McpDomainsLog;
      /** Commands the marking call could not label (meta `unmarked`): they run with change rights. */
      unmarked?: Unmarked;
      trace?: string;
    };

type Unmarked = { commands: number; error?: string };

/** "The model did not state read-only or write for 2 commands: they run with change rights." */
function unmarkedText(u: Unmarked): string {
  const n = u.commands === 1 ? "1 command: it runs" : `${u.commands} commands: they run`;
  return `The model did not state read-only or write for ${n} with change rights`;
}

type McpDomainsLog = {
  picked?: string[];
  offered?: string[];
  loaded?: string[];
  unsorted?: string[];
  unreachable?: Record<string, string>;
  classify_error?: string;
};

/** "domains: sonarr (picked), torrents (loaded) · server arr unreachable": one quiet line. */
function DomainsText({ d }: { d: McpDomainsLog }) {
  const picked = d.picked ?? [];
  const earlier = (d.offered ?? []).filter((n) => !picked.includes(n));
  const names: [string, string][] = [
    ...picked.map((n): [string, string] => [n, "picked"]),
    ...earlier.map((n): [string, string] => [n, "loaded before"]),
    ...(d.loaded ?? []).map((n): [string, string] => [n, "loaded"]),
  ];
  const parts: ReactNode[] = [
    <>
      domains:{" "}
      {names.length
        ? names.map(([n, how], i) => (
            <Fragment key={`${n}-${how}`}>
              {i > 0 && ", "}
              <Link href={mcpToolsHref({ domain: n })}>{n}</Link> ({how})
            </Fragment>
          ))
        : "none"}
    </>,
  ];
  if (d.classify_error) parts.push("classification failed");
  for (const server of Object.keys(d.unreachable ?? {})) parts.push(`server ${server} unreachable`);
  if (d.unsorted?.length) parts.push(`${d.unsorted.length} tool${d.unsorted.length === 1 ? "" : "s"} not sorted`);
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && " · "}
          {p}
        </Fragment>
      ))}
    </>
  );
}

/** "45 s", "3 min 20 s": how long a tool has been running. */
function running(s: number): string {
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** A write tool's result mentions the audit record it created: {"action_id": 7, "status": "pending", ...}. */
function approvalOf(text: string | undefined): ToolUse["approval"] {
  if (!text) return undefined;
  const id = /"action_id"\s*:\s*(\d+)/.exec(text)?.[1];
  const status = /"status"\s*:\s*"(\w+)"/.exec(text)?.[1];
  return id && status ? { id: Number(id), status } : undefined;
}

/** A `propose` result names the proposal it filed: {"proposal": 7, "status": "pending", ...}. */
function proposalOf(name: string, text: string | undefined): number | undefined {
  if (name !== "propose" || !text) return undefined;
  const id = /"proposal"\s*:\s*(\d+)/.exec(text)?.[1];
  return id ? Number(id) : undefined;
}

/** The script a `check_test` call tested, when the test ran (a script it refused has no result to open). */
function testedScript(t: ToolUse): string | null {
  if (t.name !== "check_test" || t.ok !== true) return null;
  let args = t.args;
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  const script = (args as { script?: unknown } | null)?.script;
  return typeof script === "string" && script.trim() ? script : null;
}

const authorTarget = (author: any): AuthorTarget | undefined =>
  author && typeof author === "object" ? { check: typeof author.check === "string" ? author.check : null, name: typeof author.name === "string" ? author.name : null } : undefined;

/** Rebuild the thread from stored messages: tool traffic folds into the answer it led to. */
function toTurns(doc: SessionDoc): Turn[] {
  const cards = doc.cards ?? [];
  const asked = new Set(cards.map((c) => c.call_id));
  const turns: Turn[] = [];
  let current: Extract<Turn, { role: "assistant" }> | null = null;
  const open = () => (current ??= { role: "assistant", text: "", tools: [], thinking: [] });
  for (const m of doc.messages) {
    if (m.role === "user" && (m.meta as any)?.run) {
      if (current) turns.push(current);
      current = null;
      turns.push({ role: "run", run: (m.meta as any).run });
    } else if (m.role === "user") {
      if (current) turns.push(current);
      current = null;
      const label = ((m.meta as any)?.author ?? (m.meta as any)?.explain)?.label;
      turns.push({
        role: "user",
        text: m.content ?? "",
        explain: typeof label === "string" ? { label, source: m.content ?? "" } : undefined,
        author: authorTarget((m.meta as any)?.author),
        attachments: storedToThread(doc.id, (m.meta as any)?.attachments),
      });
    } else if (m.role === "assistant") {
      const turn = open();
      // (a step that made calls: its thinking stands above its first call; otherwise above the answer)
      if (m.thinking && !(m.tool_calls && m.tool_calls.length)) turn.thinking.push(m.thinking);
      for (const [i, call] of (m.tool_calls ?? []).entries()) {
        const fn = (call as any).function ?? call;
        // (what the model said before the calls stands above the first of them)
        turn.tools.push({ id: String((call as any).id ?? ""), name: String(fn.name ?? "tool"), args: fn.arguments, narration: i === 0 && m.narration ? m.narration : undefined, thought: i === 0 && m.thinking ? m.thinking : undefined });
      }
      const failure = (m.meta as any)?.error;
      if (typeof failure === "string" && !(m.tool_calls && m.tool_calls.length)) {
        // a turn the model failed: the tools it ran stand above the same error line the live stream showed
        turn.error = failure;
        turns.push(turn);
        current = null;
      } else if (!(m.tool_calls && m.tool_calls.length) && m.content) {
        turn.text = m.content;
        const waiting = (m.meta as any)?.waiting_for;
        if (Array.isArray(waiting) && waiting.length) turn.waiting = waiting.map(Number);
        const outcome = (m.meta as any)?.outcome;
        if (outcome && typeof outcome === "object") turn.outcome = outcome;
        const domains = (m.meta as any)?.mcp_domains;
        if (domains && typeof domains === "object") turn.domains = domains;
        const unmarked = (m.meta as any)?.unmarked;
        if (unmarked && typeof unmarked.commands === "number") turn.unmarked = unmarked;
        const traceTurn = (m.meta as any)?.trace_turn;
        if (typeof traceTurn === "string") {
          turn.trace = traceTurn;
          turn.session = doc.id;
        }
        turns.push(turn);
        current = null;
      }
    } else if (m.role === "tool" && asked.has(m.tool_call_id ?? "")) {
      // (the answers the model read: the card shows them)
    } else if (m.role === "tool") {
      const turn = open();
      const use = turn.tools.find((t) => t.id === m.tool_call_id) ?? { id: m.tool_call_id ?? "", name: m.name ?? "tool" };
      if (!turn.tools.includes(use)) turn.tools.push(use);
      use.ok = (m.meta as any)?.ok;
      use.preview = (m.content ?? "").slice(0, 400);
      use.approval = approvalOf(m.content ?? "");
      use.proposal = proposalOf(use.name, m.content ?? "");
    }
  }
  if (current) turns.push(current);
  // A card stands with the answer that asked it, in place of the tool call.
  for (const turn of turns) {
    if (turn.role !== "assistant") continue;
    const mine = cards.filter((c) => turn.tools.some((t) => t.id === c.call_id));
    if (!mine.length) continue;
    turn.cards = mine;
    // (a card takes the place of its call: the thinking that led to it stays, above the card)
    turn.thinking.unshift(...turn.tools.filter((t) => t.thought && mine.some((c) => c.call_id === t.id)).map((t) => t.thought!));
    turn.tools = turn.tools.filter((t) => !mine.some((c) => c.call_id === t.id));
    // (the waiting note of a card alone says nothing the card does not)
    if (turn.text === "Waiting for your answer." || turn.text === "Answered.") turn.text = "";
  }
  return turns;
}

// (the address may carry a filter of the list: `#/chat?channel=telegram`; the path is what names the conversation)
const chatRoute = () => parseHash(location.hash).path.slice(1);

/** Below this width the page shows the conversations or the thread, not both. */
const ONE_PANE = "(max-width: 820px)";

export function ChatPage() {
  // The page follows the hash itself: starting a conversation rewrites it (replaceState)
  // without a hashchange event, so App's route would be stale.
  const [params, setParams] = useState(chatRoute);
  useEffect(() => {
    const onHash = () => setParams(chatRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const now = useNow(30_000);
  const onePane = useMatchMedia(ONE_PANE);
  const [{ channel }, setChannel] = useUrlFilters(["channel"] as const);
  const sessions = usePoll(() => api.get<SessionList>(`/api/chat/sessions?${new URLSearchParams({ limit: "50", ...(channel && { channel }) })}`), 60_000, [channel]);
  const routeId = params[0] && params[0] !== "new" ? params[0] : null;
  const showThread = params[0] !== undefined;
  const [turns, setTurns] = useState<Turn[]>([]);
  /** Where this conversation opens a tested script (a Write with AI or Fix with AI conversation says; otherwise a new check). */
  const target = turns.find((t): t is Extract<Turn, { role: "user" }> => t.role === "user" && !!t.author)?.author;
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const attach = useAttachments();
  /** What the server refused to take (a 4xx of the upload): shown in the composer, the message and files stay. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const sessionId = useRef<string | null>(null);
  /** The session ("" for a new conversation that has none yet) whose last turn failed or was stopped: its error and
   *  its stop mark are not stored, so the live thread stays. */
  const keepThread = useRef<string | null>(null);

  const load = useCallback(async (id: string) => {
    try {
      setTurns(toTurns(await api.get<SessionDoc>(`/api/chat/sessions/${id}`)));
      attach.sweep(); // (the stored attachments replace the local files the thread showed)
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (busy) return; // the live stream owns the thread meanwhile
    if (keepThread.current !== null && keepThread.current === (routeId ?? "")) return;
    keepThread.current = null;
    sessionId.current = routeId;
    if (routeId) void load(routeId);
    else setTurns([]);
  }, [routeId, busy, load]);

  // A run that waited for an approval continues on the server: its answer arrives as
  // chat.message, the rewritten waiting note as chat.message.updated (prefix match).
  useStream(["chat.message", "chat.card"], (event) => {
    if (busy || !sessionId.current || event.data.session_id !== sessionId.current) return;
    void load(sessionId.current);
    sessions.reload();
  });

  const patchLast = (fn: (t: Extract<Turn, { role: "assistant" }>) => void) =>
    setTurns((all) => {
      const copy = [...all];
      const last = copy[copy.length - 1];
      if (last?.role === "assistant") {
        const next = { ...last, tools: last.tools.map((t) => ({ ...t })) };
        fn(next);
        copy[copy.length - 1] = next;
      }
      return copy;
    });

  const send = async () => {
    const message = draft.trim();
    const files = attach.items;
    if ((!message && files.length === 0) || busy) return;
    setRefusal(null);
    setDraft("");
    if (files.length === 0) {
      await stream("/api/chat", { message, session_id: sessionId.current }, { role: "user", text: message });
      return;
    }
    const form = new FormData();
    if (message) form.append("message", message);
    if (sessionId.current) form.append("session_id", sessionId.current);
    for (const { file } of files) form.append("files", file);
    await stream("/api/chat/upload", form, { role: "user", text: message, attachments: pendingToThread(files) }, {
      accepted: attach.handOver,
      refused: (detail) => {
        setRefusal(detail);
        setDraft(draft);
      },
    });
  };

  // Explain (Dashboard, Jobs), Write with AI and Fix with AI (the check pages): a new conversation whose first message the
  // server composes.
  useEffect(() => {
    const request = takeExplain();
    if (request) void explain(request);
    const authoring = takeAuthor();
    if (authoring) void author(authoring);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const explain = async (request: ExplainRequest) => {
    sessionId.current = null;
    const label = request.finding === null ? "Explain this run" : "Explain this finding";
    await stream("/api/chat/explain", { run_id: request.runId, finding: request.finding }, { role: "user", text: "", explain: { label, source: "" } });
  };

  const author = async (request: AuthorRequest) => {
    sessionId.current = null;
    if (request.kind === "write") {
      const body = { request: request.request, slug: request.slug ?? undefined, name: request.name, script: request.script };
      await stream("/api/chat/write-check", body, { role: "user", text: "", explain: { label: `Write with AI: ${request.request}`, source: "" } });
    } else {
      await stream("/api/chat/fix-run", { run_id: request.runId }, { role: "user", text: "", explain: { label: "Fix with AI", source: "" } });
    }
  };

  const stream = async (url: string, body: unknown, question: Turn, upload?: { accepted: () => void; refused: (detail: string) => void }) => {
    setBusy(true);
    keepThread.current = null;
    setTurns((t) => [...(sessionId.current ? t : []), question, { role: "assistant", text: "", tools: [], thinking: [], live: true }]);
    const controller = new AbortController();
    abort.current = controller;
    let finished = false;
    let failed = false;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: body instanceof FormData ? undefined : { "Content-Type": "application/json" },
        body: body instanceof FormData ? body : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => null);
        const detail = String(data?.detail ?? `HTTP ${response.status}`);
        if (upload && response.status >= 400 && response.status < 500) {
          // the server took nothing: the thread is as it was, and the composer keeps the text and the files
          upload.refused(detail);
          keepThread.current = sessionId.current ?? "";
          setTurns((all) => all.slice(0, -2));
          return;
        }
        throw new Error(detail);
      }
      upload?.accepted();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let cut: number;
        while ((cut = buffer.indexOf("\n\n")) >= 0) {
          const frame = buffer.slice(0, cut);
          buffer = buffer.slice(cut + 2);
          const type = /^event: (.+)$/m.exec(frame)?.[1];
          const raw = /^data: (.+)$/m.exec(frame)?.[1];
          if (!type || !raw) continue;
          const data = JSON.parse(raw);
          if (type === "run") {
            setTurns((all) => all.map((t, i) => (i === all.length - 2 && t.role === "run" ? { role: "run", run: data } : t)));
          } else if (type === "session") {
            sessionId.current = data.session_id;
            const first = data.author ?? data.explain;
            if (first) {
              const note: ExplainNote = { label: first.label, source: first.source };
              const target = authorTarget(data.author);
              setTurns((all) => all.map((t, i) => (i === 0 && t.role === "user" ? { ...t, text: note.source, explain: note, author: target } : t)));
            }
            history.replaceState(null, "", `#/chat/${data.session_id}`);
            setParams([data.session_id]);
            sessions.reload(); // the conversation is in the list from its start, under the name the server gave it
          } else if (type === "thinking") {
            // The model's reasoning, in pieces: one entry per step, shown as a rolling preview while it streams.
            patchLast((t) => {
              if (t.thinkingStep === data.step && t.thinking.length) t.thinking = [...t.thinking.slice(0, -1), t.thinking[t.thinking.length - 1] + data.text];
              else t.thinking = [...t.thinking, data.text];
              t.thinkingStep = data.step;
              t.previewing = true;
            });
          } else if (type === "tool_call") {
            // Whatever was streamed before a tool call was said to the owner: it stays as text above the call.
            patchLast((t) => {
              // (the thinking of this step moves to its first call, where it happened)
              t.tools.push({ id: data.id, name: data.name, args: data.args, kind: data.kind, narration: t.text || undefined, thought: t.thinking.length ? t.thinking.join("\n\n") : undefined });
              t.thinking = [];
              t.text = "";
              t.previewing = false;
            });
          } else if (type === "card") {
            patchLast((t) => {
              t.cards = [...(t.cards ?? []), data.card];
              const call = t.tools.find((x) => x.id === data.card.call_id);
              if (call?.thought) t.thinking = [...t.thinking, call.thought];
              t.tools = t.tools.filter((x) => x.id !== data.card.call_id);
            });
          } else if (type === "tool_progress") {
            patchLast((t) => {
              const use = t.tools.find((x) => x.id === data.id);
              if (use) use.elapsed = data.elapsed_s;
            });
          } else if (type === "tool_result") {
            patchLast((t) => {
              const use = t.tools.find((x) => x.id === data.id);
              if (use) {
                use.ok = data.ok;
                use.preview = data.preview;
                if (use.kind === "write") use.approval = approvalOf(data.preview);
                use.proposal = proposalOf(use.name, data.preview);
              }
            });
          } else if (type === "retry") {
            // The answer broke off and is asked for again: what it had shown since the last tool goes.
            patchLast((t) => {
              t.text = "";
              t.retry = { attempt: data.attempt, of: data.of };
            });
          } else if (type === "token") {
            patchLast((t) => {
              t.text += data.text;
              t.previewing = false;
              delete t.retry;
            });
          } else if (type === "error") {
            patchLast((t) => {
              t.error = data.message;
              t.previewing = false;
              delete t.retry;
            });
            finished = true;
            failed = true; // nothing of the answer is stored: keep the live thread with the error
            keepThread.current = sessionId.current ?? "";
          } else if (type === "done") {
            finished = true;
            patchLast((t) => {
              t.previewing = false;
              t.trace = data.trace_turn;
              t.session = data.session_id;
              if (data.mcp_domains) t.domains = data.mcp_domains;
              if (data.unmarked) t.unmarked = data.unmarked;
              if (Array.isArray(data.waiting_for) && data.waiting_for.length) t.waiting = data.waiting_for;
            });
            setBusy(false); // the title event may still follow: the composer need not wait for it
          } else if (type === "title") {
            sessions.reload();
          }
        }
      }
    } catch (e) {
      if (controller.signal.aborted) patchLast((t) => void (t.stopped = true));
      else patchLast((t) => void (t.error = (e as Error).message));
      failed = true;
      keepThread.current = sessionId.current ?? ""; // neither the stop mark nor the error is stored
    } finally {
      // (The stream can outlive the answer by the title event: by then a new question may be
      // running, which owns `abort` and the busy flag.)
      const current = abort.current === controller;
      if (current) {
        abort.current = null;
        setBusy(false);
      }
      sessions.reload();
      // Replace the live thread with the stored one once the answer is complete.
      if (finished && !failed && current && sessionId.current) {
        const id = sessionId.current;
        window.setTimeout(() => {
          if (sessionId.current === id) void load(id);
        }, 50);
      }
    }
  };

  // Run on a command in an answer: the click runs it (the server picks the shell by the
  // answer's mark), the card joins the thread and the model answers the result at once.
  const runCommand = async (command: string) => {
    const id = sessionId.current;
    if (!id || busy) return;
    const placeholder: CommandRun = { command, exit_code: null, duration_s: 0, stopped: "running", truncated: false, output: "" };
    await stream(`/api/chat/sessions/${id}/run`, { command }, { role: "run", run: placeholder });
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this conversation?")) return;
    await api.del(`/api/chat/sessions/${id}`);
    sessions.reload();
    if (id === routeId) location.hash = "#/chat/new";
  };

  // Files dropped anywhere on the conversation are attached; the button opens the file dialog.
  const dz = useDropzone({ onDrop: (files) => attach.add(files), noClick: true, noKeyboard: true });

  const items = sessions.data?.items ?? [];
  return (
    <>
      <PageHeader
        title="Chat"
        back={onePane && showThread ? { label: "all conversations", href: "#/chat" } : undefined}
        tools={
          <Toolbar>
            <Field label="channel" width="180px">
              <Select aria-label="Channel" value={channel} onChange={(e) => setChannel({ channel: e.target.value })}>
                <option value="">all channels</option>
                <option value="web">web</option>
                <option value="telegram">Telegram</option>
              </Select>
            </Field>
          </Toolbar>
        }
        fold="filters"
        active={channel ? 1 : 0}
      >
        <LinkButton variant="primary" icon="add" href="#/chat/new">
          new conversation
        </LinkButton>
      </PageHeader>
      <Panes>
        {(!onePane || !showThread) && (
          <Pane side label="Conversations">
            {sessions.data && items.length === 0 && <Empty>{channel ? "No conversation in this channel." : "No conversations yet."}</Empty>}
            <List label="Conversations">
              {items.map((s) => (
                <ListItem
                  key={s.id}
                  href={`#/chat/${s.id}`}
                  selected={s.id === routeId}
                  title={s.title || "Untitled"}
                  meta={`${s.channel === "telegram" ? "Telegram · " : ""}${ago(s.updated, now)} · ${s.messages} messages`}
                  action={<IconButton small icon="remove" label={`Delete conversation: ${s.title || "Untitled"}`} onClick={() => void remove(s.id)} />}
                />
              ))}
            </List>
          </Pane>
        )}
        {(!onePane || showThread) && (
          <Pane
            label="Conversation"
            endOn={turns}
            drop={{ root: dz.getRootProps(), over: dz.isDragActive, label: "Drop files to attach" }}
            foot={
              <Composer
                onSubmit={(e) => {
                  e.preventDefault();
                  void send();
                }}
                leading={
                  <>
                    <IconButton small icon="attach" label="attach files" hint="attach files (or drop them on the conversation, or paste them)" onClick={dz.open} />
                    <input {...dz.getInputProps()} />
                  </>
                }
                above={
                  (attach.items.length > 0 || refusal) && (
                    <>
                      {attach.items.length > 0 && (
                        <AttachmentRow>
                          {attach.items.map((p) => (
                            <AttachmentChip
                              key={p.key}
                              name={p.file.name}
                              kind={p.image ? "image" : "text"}
                              thumb={p.url}
                              detail={attach.refused && p.image ? `${bytes(p.file.size)} · refused` : bytes(p.file.size)}
                              error={!!attach.refused && p.image}
                              onRemove={() => attach.remove(p.key)}
                            />
                          ))}
                        </AttachmentRow>
                      )}
                      {attach.refused && <ErrorText>{attach.refused}</ErrorText>}
                      {refusal && <ErrorText>{refusal}</ErrorText>}
                    </>
                  )
                }
                actions={
                  busy ? (
                    <IconButton small icon="stop" label="stop" onClick={() => abort.current?.abort()} />
                  ) : (
                    <IconButton
                      small
                      type="submit"
                      variant="primary"
                      icon="send"
                      label="send"
                      disabled={(!draft.trim() && attach.items.length === 0) || !!attach.refused}
                      hint={attach.refused ?? undefined}
                    />
                  )
                }
                value={draft}
                placeholder="Ask about the server"
                onChange={(e) => setDraft(e.target.value)}
                onPaste={(e) => {
                  // a file on the clipboard (a screenshot) is attached; text pastes as it always did
                  const files = Array.from(e.clipboardData.files);
                  if (files.length === 0) return;
                  e.preventDefault();
                  attach.add(files);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    // Enter that confirms an IME candidate (Japanese, Chinese, Korean) is not a send.
                    // keyCode 229: Safari reports the composition as ended before this keydown.
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                aria-label="Message"
              />
            }
          >
            {(loadError || turns.length > 0) && (
              <Pad>
                {loadError && <ErrorText>{loadError}</ErrorText>}
                {turns.map((t, i) =>
                  t.role === "user" ? (
                    <UserMessage key={i} text={t.text} explain={t.explain} attachments={t.attachments} />
                  ) : t.role === "run" ? (
                    <RunCard key={i} run={t.run} />
                  ) : (
                    <AssistantMessage
                      key={i}
                      turn={t}
                      onRun={busy ? undefined : runCommand}
                      onCardAnswered={() => sessionId.current && void load(sessionId.current)}
                      target={target}
                      onOpenScript={busy ? undefined : (script) => openInEditor({ slug: target?.check ?? null, name: target?.name ?? null, script })}
                    />
                  ),
                )}
              </Pad>
            )}
            {turns.length === 0 && !busy && (
              <Empty>Ask about the server: what is using the disk, why a container restarted, what changed since yesterday.</Empty>
            )}
          </Pane>
        )}
      </Panes>
    </>
  );
}

function UserMessage({ text, explain, attachments }: { text: string; explain?: ExplainNote; attachments?: ThreadAttachment[] }) {
  // (a typed message keeps its line breaks; one of only files has no text)
  if (!explain)
    return (
      <Message who="you" typed>
        {text}
        {attachments && attachments.length > 0 && (
          <AttachmentRow>
            {attachments.map((a) => {
              const detail = [bytes(a.size), a.lines !== null ? `${a.lines.toLocaleString()} lines` : null].filter(Boolean).join(" · ");
              return a.thumb ? (
                <AttachmentImage key={a.key} name={a.name} src={a.thumb} href={a.href} detail={detail} hint={a.hint} />
              ) : (
                <AttachmentChip key={a.key} name={a.name} kind={a.kind} href={a.href} detail={detail} hint={a.hint} />
              );
            })}
          </AttachmentRow>
        )}
      </Message>
    );
  return (
    <Message who="you">
      <Text block>{explain.label}</Text>
      {explain.source && (
        <Fold inline title="source data">
          <Code wrap maxHeight={320}>
            {explain.source}
          </Code>
        </Fold>
      )}
    </Message>
  );
}

// MCP tools are named server__tool for the model; show "server · tool" (mcp_client.display_name).
function displayName(name: string): string {
  const i = name.indexOf("__");
  return i > 0 ? `${name.slice(0, i)} · ${name.slice(i + 2)}` : name;
}

/** A command the owner ran, with its exit code and output (stored in the conversation). */
function RunCard({ run }: { run: CommandRun }) {
  const failed = run.stopped === "error";
  const where = run.mode === "write" ? "as root (it can change the server)" : "in the read-only shell";
  // The owner's side of the thread, as wide as a message.
  if (run.stopped === "running")
    return (
      <Message who="you" says="running this command…" running wide>
        <Command wrap>{run.command}</Command>
      </Message>
    );
  return (
    <Message who="you" says={`you ran this command ${where}`} wide>
      <HostCommand
        item={{
          args: { command: run.command },
          reason: null,
          status: failed ? "failed" : "executed",
          result: failed
            ? { error: `Could not run: ${run.output}` }
            : { exit_code: run.exit_code, duration_s: run.duration_s, stopped: run.stopped, truncated: run.truncated, output: run.output },
        }}
      />
    </Message>
  );
}

function AssistantMessage({
  turn,
  onRun,
  onCardAnswered,
  target,
  onOpenScript,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  onRun?: (command: string) => Promise<void>;
  onCardAnswered?: () => void;
  /** Where a tested script opens (Write with AI, Fix with AI); a new check in any other conversation. */
  target?: AuthorTarget;
  /** Opens the script of a `check_test` call in the check's editor; absent while a turn runs. */
  onOpenScript?: (script: string) => void;
}) {
  // Tool calls in runs: what the model said before a call starts a new run, so that text stands above it.
  const groups = turn.tools.reduce<ToolUse[][]>((all, t) => {
    if (!all.length || t.narration || t.thought) all.push([t]);
    else all[all.length - 1].push(t);
    return all;
  }, []);
  // The thinking: that of a step with calls is folded above its first call; what is not followed by a call yet is the
  // rolling preview under the "thinking…" label while the model thinks, a closed fold above the answer after.
  // A turn that was stopped or failed stays `live` (its thread is kept as it was) but nothing of it is going on any more:
  // no running tool, no "thinking…" label, no preview.
  const active = !!turn.live && !turn.stopped && !turn.error;
  const previewing = active && !!turn.previewing && turn.thinking.length > 0;
  const folded = previewing ? turn.thinking.slice(0, -1) : turn.thinking;
  // approvals this answer waits for, and older write tools whose result named a pending approval
  const approvals = Array.from(
    new Set([...(turn.waiting ?? []), ...turn.tools.filter((t) => t.approval?.status === "pending").map((t) => t.approval!.id)]),
  );
  return (
    <Message who="assistant">
      {active &&
        turn.tools
          .filter((t) => t.ok === undefined)
          .map((t) => (
            <Inline key={t.id + t.name} align="baseline" gap={2}>
              <Status tone="info" blink href={turn.session ? callsOfHref("chat", turn.session) : undefined}>
                running {displayName(t.name)}
                {t.elapsed ? ` for ${running(t.elapsed)}` : "…"}
              </Status>
              <Meta>(big scans and slow services take a while)</Meta>
            </Inline>
          ))}
      {groups.map((group) => (
        <Column key={group[0].id + group[0].name} gap={2}>
          {group[0].thought && <ThinkingFold steps={[group[0].thought]} />}
          {group[0].narration && <RunnableMarkdown text={group[0].narration} />}
          <Fold inline title={`used ${group.length === 1 ? "a tool" : `${group.length} tools`}: ${Array.from(new Set(group.map((t) => displayName(t.name)))).join(", ")}`}>
            {group.map((t) => (
              <Column key={t.id + t.name} gap={1}>
                <Status tone={t.ok === undefined ? "off" : t.ok ? "ok" : "crit"}>
                  <ToolName name={t.name} />
                </Status>
                <ToolArguments args={t.args} />
                {t.preview && (
                  <Code wrap maxHeight={120}>
                    {t.preview}
                  </Code>
                )}
              </Column>
            ))}
          </Fold>
          {group.map((t) => t.proposal !== undefined && <ProposalRef key={`${t.id}-proposal`} id={t.proposal} />)}
          {onOpenScript &&
            group.map((t) => {
              const script = testedScript(t);
              return (
                script && (
                  <Inline key={`${t.id}-open`}>
                    <Button
                      icon="scripts"
                      onClick={() => onOpenScript(script)}
                      title={`This tested script in the editor of ${target?.check ? (target.name ?? target.check) : "a new check"}; nothing is saved until you save it there`}
                    >
                      open in the editor
                    </Button>
                  </Inline>
                )
              );
            })}
        </Column>
      ))}
      {folded.length > 0 && <ThinkingFold steps={folded} />}
      {turn.cards?.map((card) => <PromptCard key={card.id} card={card} onAnswered={onCardAnswered} />)}
      {approvals.length > 0 && <ApprovalCards key={approvals.join(",")} items={approvals} />}
      {turn.waiting && turn.text ? (
        <Status tone={outcomeTone(turn.outcome)} plain>
          {turn.text.trim()}
        </Status>
      ) : turn.text ? (
        <RunnableMarkdown text={turn.text} onRun={turn.live ? undefined : onRun} />
      ) : active && turn.retry ? (
        <Status tone="warn" blink href={turn.session ? llmCallsHref({ link_kind: "chat", link_id: turn.session, status: "error" }) : undefined}>
          answer broke off, asking again ({turn.retry.attempt} of {turn.retry.of})
        </Status>
      ) : active ? (
        <Status tone="info" blink>
          thinking…
        </Status>
      ) : null}
      {previewing && <ThinkingPreview text={turn.thinking[turn.thinking.length - 1]} />}
      {active && turn.text && (
        <Status tone="info" blink>
          answering…
        </Status>
      )}
      {!turn.live && turn.trace && turn.session && (
        <Meta>
          <EntityLink kind="call" href={`#/logs/llm/for/chat/${turn.session}/${turn.trace}`}>trace</EntityLink>
          {turn.domains && (
            <>
              {" · "}
              <DomainsText d={turn.domains} />
            </>
          )}
          {turn.unmarked && (
            <>
              {" · "}
              <span title={turn.unmarked.error ? `Labelling failed: ${turn.unmarked.error}` : undefined}>{unmarkedText(turn.unmarked)}</span>
            </>
          )}
        </Meta>
      )}
      {turn.stopped && <Status tone="off">stopped</Status>}
      {turn.error && <ErrorText>{turn.error}</ErrorText>}
    </Message>
  );
}

/** Lamp of a waiting note: amber while waiting, then by what happened to its actions. */
function outcomeTone(outcome: Record<string, string> | undefined): Tone {
  if (!outcome) return "warn";
  const all = Object.values(outcome);
  if (all.some((s) => s === "failed")) return "crit";
  if (all.length && all.every((s) => s === "executed")) return "ok";
  return "off";
}
