// Invented chat data: conversations, their stored messages and the events of an answer stream.
import { mockNow } from "../clock";
import { HttpResponse } from "msw";
import type { ApiResponse } from "../types";

type SessionList = ApiResponse<"/api/chat/sessions">;
export type SessionDoc = ApiResponse<"/api/chat/sessions/{session_id}">;
type Message = SessionDoc["messages"][number];

const now = mockNow() / 1000;

export const LONG_TITLE =
  "Example conversation about why the container test-main on host-a restarts every night after the backup job and what to do about it";

export const sessionList: SessionList = {
  items: [
    { id: "s-disk", title: "Example disk usage", channel: "web", created: now - 4000, updated: now - 300, messages: 4 },
    { id: "s-telegram", title: "Example backup question", channel: "telegram", created: now - 90000, updated: now - 7200, messages: 2 },
    { id: "s-long", title: LONG_TITLE, channel: "web", created: now - 200000, updated: now - 90000, messages: 2 },
    { id: "s-untitled", title: null, channel: "web", created: now - 300000, updated: now - 200000, messages: 1 },
  ],
  limit: 50,
  offset: 0,
  total: 4,
};

let nextId = 1;
const message = (m: Omit<Message, "id" | "ts">): Message => ({ id: nextId++, ts: now - 1000, ...m });

/** The answer of s-disk: Markdown with a read-only command, a command without a mark and a non-shell block. */
export const DISK_ANSWER = [
  "`/var/lib/docker` holds most of the disk.",
  "",
  "```bash",
  "# [read-only] the biggest directories",
  "du -sh /var/lib/docker/*",
  "",
  "# [write] remove unused images",
  "docker image prune -f",
  "",
  "df -h",
  "```",
  "",
  "```json",
  '{"free": "40 GB"}',
  "```",
].join("\n");

export const diskSession: SessionDoc = {
  id: "s-disk",
  title: "Example disk usage",
  channel: "web",
  created: now - 4000,
  updated: now - 300,
  cards: [],
  messages: [
    message({ role: "user", content: "What is using the disk on host-a?" }),
    message({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call-1", type: "function", function: { name: "shell", arguments: { command: "df -h" } } }],
    }),
    message({ role: "tool", name: "shell", tool_call_id: "call-1", content: "Filesystem  Size  Used\n/dev/sda1   100G  60G", meta: { ok: true } }),
    message({
      role: "assistant",
      content: DISK_ANSWER,
      meta: { trace_turn: "t-1", mcp_domains: { picked: ["files"], loaded: ["torrents"], unreachable: { "test-server": "timeout" } } },
    }),
  ],
};

export const telegramSession: SessionDoc = {
  id: "s-telegram",
  title: "Example backup question",
  channel: "telegram",
  created: now - 90000,
  updated: now - 7200,
  cards: [],
  messages: [
    message({ role: "user", content: "Did the backup run last night?" }),
    message({ role: "assistant", content: "Yes, it finished at 03:12.", meta: { trace_turn: "t-2", unmarked: { commands: 2, error: "labelling timed out" } } }),
  ],
};

export const longSession: SessionDoc = {
  id: "s-long",
  title: LONG_TITLE,
  channel: "web",
  created: now - 200000,
  updated: now - 90000,
  cards: [],
  messages: [message({ role: "user", content: "Why does it restart?" }), message({ role: "assistant", content: "The backup stops it." })],
};

export const untitledSession: SessionDoc = {
  id: "s-untitled",
  title: null,
  channel: "web",
  created: now - 300000,
  updated: now - 200000,
  cards: [],
  messages: [message({ role: "user", content: "Hello" })],
};

/** What the server stores once the default answer of POST /api/chat is complete. */
export const newSession: SessionDoc = {
  id: "s-new",
  title: "Example new chat",
  channel: "web",
  created: now,
  updated: now,
  cards: [],
  messages: [
    message({ role: "user", content: "How much memory is free?" }),
    message({ role: "assistant", content: "About 12 GB of memory is free.", meta: { trace_turn: "t-new" } }),
  ],
};

/** What the server stores of a Write with AI conversation for the check script:disk: the composed first message with its
 *  label, the model's test of a script, and the answer. */
export const authorSession: SessionDoc = {
  id: "s-author",
  title: "Disk of the root volume Script 2026-12-06 10:00",
  channel: "web",
  created: now,
  updated: now,
  cards: [],
  messages: [
    message({
      role: "user",
      content: "## The check Disk of the root volume (script:disk)\nWhat the owner wants:\nalso check inodes",
      meta: { author: { label: "Write with AI: also check inodes", kind: "write", check: "script:disk", name: "Disk of the root volume" } },
    }),
    message({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call-test", type: "function", function: { name: "check_test", arguments: JSON.stringify({ script: "#!/bin/bash\necho 'DISK OK - stored'\n" }) } }],
    }),
    message({ role: "tool", name: "check_test", tool_call_id: "call-test", content: "DISK OK - stored", meta: { ok: true } }),
    message({ role: "assistant", content: "The script passes.", meta: { trace_turn: "t-author" } }),
  ],
};

/** The numbers of an answer as chat/stats.py stores them in its meta (invented). */
export const answerStats = (over: Record<string, unknown> = {}) => ({
  calls: 2,
  tools: 1,
  server: "test-server",
  model: "test-main",
  context_size: 32768,
  reply_tokens: 300,
  reasoning_tokens: 0,
  tokens_per_s: 42.5,
  ttft_ms: 350,
  total_ms: 8000,
  prompt_tokens: 12000,
  last_reply_tokens: 200,
  cached_tokens: 9000,
  split: { system: 2000, tools: 4000, history: 6000 },
  finish_reason: "stop",
  status: "ok",
  estimated: false,
  ...over,
});

/** A conversation of two answers that both have their numbers, the second the last (s-stats, not in the list). */
export const statsSession: SessionDoc = {
  id: "s-stats",
  title: "Example numbers",
  channel: "web",
  created: now - 3000,
  updated: now - 100,
  cards: [],
  messages: [
    { id: 101, ts: now - 2000, role: "user", content: "How full is the disk?" },
    { id: 102, ts: now - 1990, role: "assistant", content: "It is 41 % full.", meta: { trace_turn: "t-s1", stats: answerStats({ tokens_per_s: 30, calls: 1, tools: 0, reply_tokens: 100, total_ms: 4000 }) } },
    { id: 103, ts: now - 1000, role: "user", content: "And the memory?" },
    { id: 104, ts: now - 990, role: "assistant", content: "About 12 GB are free.", meta: { trace_turn: "t-s2", stats: answerStats() } },
  ],
};

/** A conversation whose last answer filled the context: the meter's widest words, "ctx 100 %" (s-full, not in the list). */
export const fullSession: SessionDoc = {
  ...statsSession,
  id: "s-full",
  title: "Example full context",
  messages: [
    { id: 111, ts: now - 1000, role: "user", content: "What filled the context?" },
    { id: 112, ts: now - 990, role: "assistant", content: "A long log.", meta: { trace_turn: "t-f1", stats: answerStats({ prompt_tokens: 32568 }) } },
  ],
};

export const sessionDocs: Record<string, SessionDoc> = {
  "s-stats": statsSession,
  "s-full": fullSession,
  "s-disk": diskSession,
  "s-telegram": telegramSession,
  "s-long": longSession,
  "s-untitled": untitledSession,
  "s-new": newSession,
  "s-author": authorSession,
};

// ---- the answer stream: Server-Sent Events as the backend writes them ----

export type ChatEvent = [type: string, data: Record<string, unknown>];

export const frame = ([type, data]: ChatEvent) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;

const SSE_HEADERS = { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" };

/** A complete answer stream. chunk: cut the bytes into pieces of this many characters (frames then
 *  arrive split across reads, as they can over a real connection); default: one piece per frame. */
export function sseResponse(events: ChatEvent[], chunk?: number): Response {
  const encoder = new TextEncoder();
  const text = events.map(frame).join("");
  const pieces = chunk ? text.match(new RegExp(`[\\s\\S]{1,${chunk}}`, "g")) ?? [] : events.map(frame);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  });
  return new HttpResponse(body, { headers: SSE_HEADERS });
}

/** An answer stream the test feeds by hand: send() one event at a time, close() ends it. */
export function liveStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: () => new HttpResponse(body, { headers: SSE_HEADERS }),
    send: (type: string, data: Record<string, unknown>) => controller.enqueue(encoder.encode(frame([type, data]))),
    /** Bytes as they are, e.g. half of a frame. */
    raw: (text: string) => controller.enqueue(encoder.encode(text)),
    close: () => controller.close(),
  };
}

/** The events of a plain answer in a new conversation. */
export const answerEvents = (text = "About 12 GB of memory is free.", session = "s-new"): ChatEvent[] => [
  ["session", { session_id: session }],
  ...text.split(/(?<= )/).map((piece): ChatEvent => ["token", { text: piece }]),
  ["done", { session_id: session, message_id: 2, steps: 1, usage: {}, stopped: null, trace_turn: "t-new" }],
  ["title", { session_id: session, title: "Example new chat" }],
];

/** The events of the answer to a command the owner ran. */
export const runEvents = (command: string): ChatEvent[] => [
  ["run", { command, mode: "read-only", action_id: null, exit_code: 0, duration_s: 0.4, stopped: "exit", output: "3.1G  /var/lib/docker/overlay2" }],
  ["session", { session_id: "s-disk" }],
  ["token", { text: "Overlay storage is the biggest part." }],
  ["done", { session_id: "s-disk", message_id: 9, steps: 1, usage: {}, stopped: null, trace_turn: "t-run" }],
];

/** The events of an explain conversation (the session event carries the label and the composed message). */
export const explainEvents = (label: string, source: string): ChatEvent[] => [
  ["session", { session_id: "s-explain", explain: { label, source } }],
  ["token", { text: "This run found one problem." }],
  ["done", { session_id: "s-explain", message_id: 2, steps: 1, usage: {}, stopped: null, trace_turn: "t-explain" }],
];

/** The script the model tests in a Write with AI or Fix with AI conversation. */
export const TESTED_SCRIPT = "#!/bin/bash\n# Disk space and inodes.\necho 'DISK OK - 41% used, inodes 3%'\n";

/** What the model's test of TESTED_SCRIPT found: the whole `check_test` result the server sends with its tool_result. */
export const TESTED_RESULT = {
  status: "ok",
  summary: "41% used, inodes 3%",
  findings: [],
  perf: [{ label: "used", value: 41, uom: "%", warn: "80", crit: "90", warn_value: 80, crit_value: 90, min: 0, max: 100 }],
  exit_code: 0,
  output: "DISK OK - 41% used, inodes 3% | used=41%;80;90;0;100\n",
  output_bytes: 55,
  duration_s: 0.2,
  error: null,
  params: [],
  secrets: [],
};

/** Who a Write with AI or Fix with AI conversation is for: the label shown, the composed message, the check it opens in. */
export type AuthorNote = { label: string; source: string; check: string | null; name: string | null };

/** The events of a Write with AI or Fix with AI conversation: the model tests a script with check_test, then answers. */
export const authorEvents = (author: AuthorNote, session = "s-author"): ChatEvent[] => [
  ["session", { session_id: session, author }],
  ["tool_call", { id: "call-test", name: "check_test", args: { script: TESTED_SCRIPT }, kind: null }],
  ["tool_result", { id: "call-test", name: "check_test", ok: true, ref: null, size: 300, preview: "DISK OK - 41% used, inodes 3%", text: JSON.stringify(TESTED_RESULT) }],
  ["token", { text: "The script passes: it reads `df` for space and inodes." }],
  ["done", { session_id: session, message_id: 4, steps: 2, usage: {}, stopped: null, trace_turn: "t-author" }],
];

// ---- attachments (ASM-46) ----

/** GET /api/chat/capabilities of a main model that reads images. */
export const capabilitiesYes = { images: true, reason: "" };
/** ... and of one that does not. */
export const capabilitiesNo = { images: false, reason: "The main model test-main does not read images. Turn on 'reads images' in Settings if it does, or remove the image." };

/** A picture to serve for an image attachment: a small invented SVG. */
export const pictureSvg = (label = "chart") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200"><rect width="320" height="200" fill="#2c5d73"/><path d="M0 150 L80 90 L150 120 L230 40 L320 80 V200 H0Z" fill="#9fd6e8"/><text x="16" y="32" font-family="monospace" font-size="18" fill="#fff">${label}</text></svg>`;

export const SHA_CHART = "a".repeat(64);
export const SHA_GONE = "b".repeat(64);

/** The stored user messages of s-files: an image and a small text file with a question, then a big log that the model reads by path. */
export const filesSession: SessionDoc = {
  id: "s-files",
  title: "Example attached files",
  channel: "web",
  created: now - 900,
  updated: now - 100,
  cards: [],
  messages: [
    message({
      role: "user",
      content: "Why is the disk graph flat after midnight?",
      meta: {
        attachments: [
          { id: "att-1", name: "disk-graph.png", size: 48213, kind: "image", mime: "image/png", lines: null, sha256: SHA_CHART, delivery: "image", path: null },
          { id: "att-2", name: "backup-notes.txt", size: 1820, kind: "text", mime: "text/plain", lines: 42, sha256: "c".repeat(64), delivery: "inline", path: null },
        ],
      },
    }),
    message({ role: "assistant", content: "The graph is flat because the backup holds the volume.", meta: { trace_turn: "t-files" } }),
    message({
      role: "user",
      content: "",
      meta: {
        attachments: [
          { id: "att-3", name: "nightly-backup-2026-11-20-host-a-full-verbose-output.log", size: 912345, kind: "text", mime: "text/plain", lines: 9120, sha256: "d".repeat(64), delivery: "path", path: "/tmp/asm-chat/s-files/att-3.log" },
        ],
      },
    }),
    message({ role: "assistant", content: "The log ends with a clean exit.", meta: { trace_turn: "t-files-2" } }),
  ],
};
sessionDocs["s-files"] = filesSession;
