// The live side of a chat conversation: the thread it shows, the stream of an answer, and the calls that ask a question, start a
// new conversation or run a command from an answer. The Chat page and the chats embedded in a page (Write with AI on a check,
// Fix with AI on a run) use it, so every conversation with the model works the same and is listed in Chat.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Schemas } from "../api";
import { useStream } from "../live";
import { useNewestRead } from "../ui";
import { pendingToThread, type Pending } from "./attachments";
import { approvalOf, authorTarget, keptOf, proposalOf, toTurns, type CommandRun, type ExplainNote, type Turn } from "./thread";

type SessionDoc = Schemas["ChatSession"];

/** What a question with files does when the server takes them, or refuses them (a 4xx: nothing was taken). */
export type Upload = { accepted: () => void; refused: (detail: string) => void };

export type Conversation = ReturnType<typeof useConversation>;

/** A tool call of the answer that streams, or its result: heard live only, not when a stored thread is read. A check's page
 *  follows the scripts its Write with AI conversation tests (`text`: the whole result, which the server sends for `check_test`). */
export type ToolEvent =
  | { type: "tool_call"; id: string; name: string; args: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; text?: string };

export function useConversation(
  options: {
    /** The conversation shown first (null or absent: none yet). */
    initial?: string | null;
    /** The server named the conversation a new question started. */
    onSession?: (id: string) => void;
    /** The list of conversations changed: one started, got its name or a message. */
    onListChange?: () => void;
    /** The stored thread was read: it replaces what was shown while the answer streamed. */
    onLoad?: () => void;
  } = {},
) {
  // (the stream outlives the render that started it: it calls the page's latest callbacks)
  const hooks = useRef(options);
  hooks.current = options;
  /** The conversation shown: the one the page selects, or the one a new question started. */
  const [current, setCurrent] = useState<string | null>(options.initial ?? null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [busy, setBusy] = useState(false);
  /** The run that waited for an approval or an answer goes on in the background: it has no stream of its own, so the
   *  server says so (`chat.resumed`, and `resuming` of the stored session on a reload) until its `chat.message`. */
  const [resuming, setResuming] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const sessionId = useRef<string | null>(null);
  /** The session ("" for a new conversation that has none yet) whose last turn failed or was stopped: its error and
   *  its stop mark are not stored, so the live thread stays. */
  const keepThread = useRef<string | null>(null);
  const watchers = useRef(new Set<(event: ToolEvent) => void>());
  const tell = (event: ToolEvent) => watchers.current.forEach((w) => w(event));
  /** Hear the tool calls of the answers that stream from now on, and their results; returns the call that stops it. */
  const watchTools = useCallback((watcher: (event: ToolEvent) => void) => {
    watchers.current.add(watcher);
    return () => void watchers.current.delete(watcher);
  }, []);

  /** The read of the stored thread due once an answer is complete, and whether the page that shows it is still there: an
   *  answer that ends after the page is gone reads nothing. */
  const reload = useRef<number | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      window.clearTimeout(reload.current);
    };
  }, []);

  // a stream burst or a switch of thread starts reads that overlap: only the newest one asked for shows
  const ask = useNewestRead();
  const load = useCallback(async (id: string) => {
    const isNewest = ask();
    try {
      const doc = await api.get<SessionDoc>(`/api/chat/sessions/${id}`);
      if (!isNewest()) return;
      setTurns(toTurns(doc));
      setResuming(!!doc.resuming);
      hooks.current.onLoad?.();
      setLoadError(null);
    } catch (e) {
      if (isNewest()) setLoadError((e as Error).message);
    }
  }, [ask]);

  useEffect(() => {
    if (busy) return; // the live stream owns the thread meanwhile
    if (keepThread.current !== null && keepThread.current === (current ?? "")) return;
    keepThread.current = null;
    sessionId.current = current;
    if (current) void load(current);
    else {
      ask(); // a read of the thread left behind lands on no thread
      setTurns([]);
      setResuming(false);
    }
  }, [current, busy, load, ask]);

  // A run that waited for an approval continues on the server: its answer arrives as
  // chat.message, the rewritten waiting note as chat.message.updated (prefix match).
  useStream(["chat.message", "chat.card", "chat.resumed"], (event) => {
    if (busy || !sessionId.current || event.data.session_id !== sessionId.current) return;
    if (event.type === "chat.resumed") return setResuming(true);
    if (event.type === "chat.message") setResuming(false);
    void load(sessionId.current);
    hooks.current.onListChange?.();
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

  /** Streams an answer: `question` joins the thread above it (null: the answer is made again for the question already there). */
  const stream = async (url: string, body: unknown, question: Turn | null, upload?: Upload) => {
    setBusy(true);
    keepThread.current = null;
    const live: Turn = { role: "assistant", text: "", tools: [], thinking: [], live: true };
    setTurns((t) => [...(sessionId.current ? t : []), ...(question ? [question] : []), live]);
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
          setTurns((all) => all.slice(0, question ? -2 : -1));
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
            setCurrent(data.session_id);
            hooks.current.onSession?.(data.session_id);
            hooks.current.onListChange?.(); // the conversation is in the list from its start, under the name the server gave it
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
            tell({ type: "tool_call", id: data.id, name: data.name, args: data.args });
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
                use.kept = keptOf(data);
                use.preview = data.preview;
                if (use.kind === "write") use.approval = approvalOf(data.preview);
                use.proposal = proposalOf(use.name, data.preview);
              }
            });
            tell({ type: "tool_result", id: data.id, name: data.name, ok: data.ok, text: data.text });
          } else if (type === "retry") {
            // The answer is asked for again (it broke off, or the server could not read its tool
            // call): what it had shown since the last tool goes.
            patchLast((t) => {
              t.text = "";
              t.retry = { attempt: data.attempt, of: data.of, reason: data.reason };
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
              if (typeof data.message_id === "number") t.id = data.message_id;
              if (data.stats) t.stats = data.stats;
              // the answer was saved as this event was sent: its time, until the next load gives the stored one
              t.ts = Date.now() / 1000;
            });
            setBusy(false); // the title event may still follow: the composer need not wait for it
          } else if (type === "title") {
            hooks.current.onListChange?.();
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
      const latest = abort.current === controller;
      if (latest) {
        abort.current = null;
        setBusy(false);
      }
      hooks.current.onListChange?.();
      // Replace the live thread with the stored one once the answer is complete.
      if (finished && !failed && latest && sessionId.current && mounted.current) {
        const id = sessionId.current;
        window.clearTimeout(reload.current);
        reload.current = window.setTimeout(() => {
          if (sessionId.current === id) void load(id);
        }, 50);
      }
    }
  };

  return {
    /** The conversation shown (null: none yet, or a new one before the server named it). */
    current,
    /** Shows a stored conversation, or none (a new one). */
    select: setCurrent,
    /** Shows no conversation, not even one that failed before the server named it: the next question starts a new one. */
    clear: () => {
      keepThread.current = null;
      sessionId.current = null;
      setTurns([]);
      setResuming(false);
      setCurrent(null);
    },
    /** The id of the conversation the next question goes to (null: a new one). */
    session: () => sessionId.current,
    turns,
    busy,
    /** The answer goes on in the background after an approval or an answer (no stream of its own, so no stop). */
    resuming,
    loadError,
    stream,
    /** A question in this conversation (a new one when there is none); `effort`: how hard the model thinks about it (the
     *  model role's own setting when absent). */
    ask: (message: string, effort?: string) =>
      stream("/api/chat", { message, session_id: sessionId.current, ...(effort ? { reasoning_effort: effort } : {}) }, { role: "user", text: message }),
    /** A question with files (a new conversation when there is none): `upload` hears whether the server took them. */
    askWithFiles: (message: string, files: Pending[], upload: Upload, effort?: string) => {
      const form = new FormData();
      if (message) form.append("message", message);
      if (sessionId.current) form.append("session_id", sessionId.current);
      if (effort) form.append("reasoning_effort", effort);
      for (const { file } of files) form.append("files", file);
      return stream("/api/chat/upload", form, { role: "user", text: message, attachments: pendingToThread(files) }, upload);
    },
    /** Makes the last answer again for its question: it leaves the thread (its calls stay in the call log) and the new one
     *  streams in its place. Resolves to the server's refusal (the thread is read again then), or null. */
    regenerate: async (answerId: number, effort?: string): Promise<string | null> => {
      const id = sessionId.current;
      if (!id) return null;
      setTurns((all) => {
        const at = all.findIndex((t) => t.role === "assistant" && t.id === answerId);
        return at < 0 ? all : all.slice(0, at);
      });
      let refusal: string | null = null;
      await stream(`/api/chat/sessions/${id}/messages/${answerId}/regenerate`, effort ? { reasoning_effort: effort } : {}, null, {
        accepted: () => undefined,
        refused: (detail) => void (refusal = detail),
      });
      if (refusal !== null) {
        keepThread.current = null;
        await load(id);
      }
      return refusal;
    },
    /** A new conversation with this one's messages up to this answer; resolves to its id. */
    branch: async (answerId: number) => {
      const out = await api.post<{ session_id: string }>(`/api/chat/sessions/${sessionId.current}/messages/${answerId}/branch`, {});
      hooks.current.onListChange?.();
      return out.session_id;
    },
    watchTools,
    /** A new conversation whose first message the server composes (Explain, Write with AI, Fix with AI): `label` stands for it
     *  until the server's own label and source data come with the session. */
    start: (url: string, body: unknown, label: string) => {
      sessionId.current = null;
      return stream(url, body, { role: "user", text: "", explain: { label, source: "" } });
    },
    /** Run on a command in an answer: the click runs it (the server picks the shell by the answer's mark), the card joins the
     *  thread and the model answers the result at once. */
    runCommand: async (command: string) => {
      const id = sessionId.current;
      if (!id || busy || resuming) return;
      const placeholder: CommandRun = { command, exit_code: null, duration_s: 0, stopped: "running", output: "" };
      await stream(`/api/chat/sessions/${id}/run`, { command }, { role: "run", run: placeholder });
    },
    /** Stops the answer that is streaming. */
    stop: () => abort.current?.abort(),
    /** Reads the stored thread again (a card was answered). */
    reload: () => {
      if (sessionId.current) void load(sessionId.current);
    },
  };
}

/** The conversation each page's embedded chat shows, while the app is open (a reload forgets it; Chat lists them all): the last one
 *  started or opened there, the one a script was opened from, or the one a check was created with. A place is a check's page
 *  (`checkPlace`) or a run's (`runPlace`). */
const placed = new Map<string, string>();
export const checkPlace = (slug: string | null) => `check:${slug ?? ""}`;
export const runPlace = (runId: number) => `run:${runId}`;

export function placeConversation(place: string, session: string | null) {
  if (session) placed.set(place, session);
  else placed.delete(place);
}

/** The conversation of a page's embedded chat: the one the page showed last, and whatever it shows next is remembered for it. */
export function usePlacedConversation(place: string) {
  const conversation = useConversation({ initial: placed.get(place) ?? null });
  const { current } = conversation;
  useEffect(() => placeConversation(place, current), [place, current]);
  return conversation;
}
