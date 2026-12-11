import type { LlmCallSummary } from "./types";

export function ms(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  if (value < 1) return "<1 ms";
  if (value < 999.5) return `${Math.round(value)} ms`; // 999.6 rounds to "1000 ms": that is a second
  if (value < 60_000) {
    const seconds = (value / 1000).toFixed(value < 10_000 ? 2 : 1);
    // 59 960 ms rounds to "60.0": that is a minute, and the minutes branch below says it
    if (Number(seconds) < 60) return `${seconds} s`;
  }
  const total = Math.round(value / 1000); // whole seconds first, so the seconds shown never reach 60
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

export function num(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : value.toLocaleString();
}

export function tokens(call: Pick<LlmCallSummary, "prompt_tokens" | "completion_tokens" | "usage_estimated">): string {
  if (call.prompt_tokens === null && call.completion_tokens === null) return "—";
  return `${num(call.prompt_tokens)} → ${num(call.completion_tokens)}${call.usage_estimated ? " (est.)" : ""}`;
}

/** About four characters a token: a text of any length is at least one token, no text none. */
export function approxTokens(chars: number): number {
  return chars === 0 ? 0 : Math.max(1, Math.round(chars / 4));
}

/** The estimate as a part of a size line: "~5 tokens", "~1 token". */
export function approxTokensText(chars: number): string {
  const n = approxTokens(chars);
  return `~${n.toLocaleString()} ${n === 1 ? "token" : "tokens"}`;
}

/** The date and the time of a time stamp as two pieces (the Logs table stacks them: date above time). */
export function stampParts(ts: number): { day: string; time: string } {
  const d = new Date(ts * 1000);
  return {
    day: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    // one clock in the whole app, 24 hours (as the charts and the app log): "14:05:09", never "02:05:09 PM"
    time: d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
  };
}

export function stamp(ts: number): string {
  const { day, time } = stampParts(ts);
  return `${day}, ${time}`;
}

export function clockTime(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString(undefined, { hourCycle: "h23" });
}

export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: string }).text ?? "") : "")).join("\n");
  return content === null || content === undefined ? "" : JSON.stringify(content, null, 2);
}

/** Pretty JSON when the text is JSON, otherwise the text as it is. */
export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** A label for each purpose the app writes now (backend `tracing.scope.Purpose`). */
export const PURPOSE_LABEL: Record<string, string> = {
  chat: "Chat",
  chat_title: "Chat title",
  // the decision model marks the commands of a chat answer read-only or write
  chat_marks: "Command marks",
  subagent: "Worker sub-task",
  job: "Job",
  test: "Connection test",
  // an MCP server's tools sorted into domains, and the domains a chat request needs picked
  mcp_sort: "MCP tool sorting",
  mcp_classify: "MCP domain pick",
  other: "Other",
};

/** Purposes of removed features (benchmarks, reports, ...) still sit in old rows: one neutral label. */
export const purposeLabel = (p: string) => PURPOSE_LABEL[p] ?? "Earlier feature";
