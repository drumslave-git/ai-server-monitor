// The messages of a chat conversation: the thread rebuilt from a stored session, and how each message is drawn. The Chat page
// and the chats embedded in a page (Write with AI on a check, Fix with AI on a run) show the same thread.
import { Fragment, useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import type { Schemas } from "../api";
import { ApprovalCards } from "../components/ApprovalCards";
import { ProposalRef, ToolName, callsOfHref, llmCallsHref, mcpToolsHref } from "../components/EntityRefs";
import { HostCommand } from "../components/HostCommand";
import { PromptCard, type ChatCard } from "../components/PromptCard";
import { RuleDraftCard } from "../components/RuleTable";
import { RunnableMarkdown } from "../components/RunnableMarkdown";
import { ThinkingFold, ThinkingPreview, TOOL_BOX_LINES, ToolArguments } from "../components/Thinking";
import { bytes, millis, plural } from "../fmt";
import {
  AttachmentChip,
  AttachmentImage,
  AttachmentRow,
  Button,
  Code,
  Column,
  Command,
  EntityLink,
  ErrorText,
  Fold,
  IconButton,
  Inline,
  Link,
  Message,
  Parts,
  Status,
  Text,
  type Tone,
} from "../kit";
import { ruleDraftOf } from "../rules";
import { storedToThread, type ThreadAttachment } from "./attachments";
import type { Conversation } from "./conversation";

type SessionDoc = Schemas["ChatSession"];

export type ToolUse = {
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
  /** The result was too big for the model's context: kept whole under `ref` (r1, r2, …), `size` characters; the model got a preview. */
  kept?: KeptResult;
};
export type KeptResult = { ref: string; size: number };

/** A result's `ref` and `size` (stored message meta or `tool_result` event) when it was kept whole. */
export function keptOf(from: { ref?: unknown; size?: unknown } | null | undefined): KeptResult | undefined {
  return typeof from?.ref === "string" && typeof from.size === "number" ? { ref: from.ref, size: from.size } : undefined;
}
/** The first message of an Explain, Write with AI or Fix with AI conversation: shown as its label, the source data folded. */
export type ExplainNote = { label: string; source: string };
/** Where a Write with AI or Fix with AI conversation opens a tested script: the check, or a new one called `name`. */
export type AuthorTarget = { check: string | null; name: string | null };
/** A command the owner ran from an answer (`run` event of POST /api/chat/sessions/{id}/run). */
export type CommandRun = {
  command: string;
  mode?: "read-only" | "write";
  action_id?: number | null;
  exit_code: number | null;
  duration_s: number;
  /** "running" while it runs (only here), "error" when it could not run. */
  stopped: string | null;
  /** Only in runs stored before 0.22.0: the output was cut. Newer runs keep it whole. */
  truncated?: boolean;
  output: string;
};
export type Turn =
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
      /** The answer is being asked for again (event `retry`), until its first new token: it broke
       * off (`broke_off`) or the server could not read its tool call (`bad_tool_call`). */
      retry?: { attempt: number; of: number; reason?: "broke_off" | "bad_tool_call" };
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
      /** The stored answer (its last message): what regenerate and branch name. Absent while it streams. */
      id?: number;
      /** When it was stored (Unix seconds). */
      ts?: number;
      /** Its numbers (meta `stats`); absent for answers from before they were kept. */
      stats?: AnswerStats;
    };

/** The numbers of an answer (meta `stats`, chat/stats.py `AnswerStats`, generated from the OpenAPI schema): made from the
 *  calls of purpose "chat" of its run. Reply and thinking tokens are summed over them; tok/s is those reply tokens over the
 *  time they took to come; ttft is the first call's; prompt and cached tokens are the last call's, the context the answer
 *  was made in; `split` shares that prompt out by characters. */
export type AnswerStats = Schemas["AnswerStats"];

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
  return <Parts>{parts}</Parts>;
}

/** "45 s", "3 min 20 s": how long a tool has been running. */
function running(s: number): string {
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** A write tool's result mentions the audit record it created: {"action_id": 7, "status": "pending", ...}. */
export function approvalOf(text: string | undefined): ToolUse["approval"] {
  if (!text) return undefined;
  const id = /"action_id"\s*:\s*(\d+)/.exec(text)?.[1];
  const status = /"status"\s*:\s*"(\w+)"/.exec(text)?.[1];
  return id && status ? { id: Number(id), status } : undefined;
}

/** A `propose` result names the proposal it filed: {"proposal": 7, "status": "pending", ...}. */
export function proposalOf(name: string, text: string | undefined): number | undefined {
  if (name !== "propose" || !text) return undefined;
  const id = /"proposal"\s*:\s*(\d+)/.exec(text)?.[1];
  return id ? Number(id) : undefined;
}

/** The script of a `check_test` call, from its arguments (an object live, their JSON in a stored thread). */
export function checkTestScript(args: unknown): string | null {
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

/** The script a `check_test` call tested, when the test ran (a script it refused has no result to open). */
function testedScript(t: ToolUse): string | null {
  return t.name === "check_test" && t.ok === true ? checkTestScript(t.args) : null;
}

/** The script of the last `check_test` call in a thread: the last one the model put in a check's editor. */
export function lastTestScript(turns: Turn[]): string | null {
  for (const turn of [...turns].reverse()) {
    if (turn.role !== "assistant") continue;
    for (const t of [...turn.tools].reverse()) {
      const script = t.name === "check_test" ? checkTestScript(t.args) : null;
      if (script) return script;
    }
  }
  return null;
}

export const authorTarget = (author: any): AuthorTarget | undefined =>
  author && typeof author === "object" ? { check: typeof author.check === "string" ? author.check : null, name: typeof author.name === "string" ? author.name : null } : undefined;

/** Rebuild the thread from stored messages: tool traffic folds into the answer it led to. */
export function toTurns(doc: SessionDoc): Turn[] {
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
        turn.id = m.id;
        turn.ts = m.ts;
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
        turn.id = m.id;
        turn.ts = m.ts;
        if (m.meta?.stats) turn.stats = m.meta.stats;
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
      use.kept = keptOf(m.meta as any);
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

function UserMessage({ text, explain, attachments }: { text: string; explain?: ExplainNote; attachments?: ThreadAttachment[] }) {
  // (a typed message keeps its line breaks; one of only files has no text)
  if (!explain)
    return (
      <Message who="you" typed>
        {text}
        {attachments && attachments.length > 0 && (
          <AttachmentRow>
            {attachments.map((a) => {
              const detail = (
                <Parts>
                  {bytes(a.size)}
                  {a.lines !== null && `${a.lines.toLocaleString()} lines`}
                </Parts>
              );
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
          <Code wrap lines={13}>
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
  script: action,
  tools,
}: {
  turn: Extract<Turn, { role: "assistant" }>;
  onRun?: (command: string) => Promise<void>;
  onCardAnswered?: () => void;
  /** The button under the script of a `check_test` call (into the check's editor); absent while a turn runs. */
  script?: { label: string; hint: string; use: (script: string) => void };
  /** The buttons under a stored answer (the Chat page's thread). */
  tools?: AnswerButtons;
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
              <Text>(big scans and slow services take a while)</Text>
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
                {t.kept && (
                  <Text>
                    {/* written as the server writes it in the preview under this line ({n:,}), whatever the browser's language */}
                    kept whole as {t.kept.ref} · {t.kept.size.toLocaleString("en-US")} chars
                  </Text>
                )}
                {t.preview && (
                  <Code wrap fill lines={TOOL_BOX_LINES}>
                    {t.preview}
                  </Code>
                )}
              </Column>
            ))}
          </Fold>
          {group.map((t) => t.proposal !== undefined && <ProposalRef key={`${t.id}-proposal`} id={t.proposal} />)}
          {action &&
            group.map((t) => {
              const script = testedScript(t);
              return (
                script && (
                  <Inline key={`${t.id}-open`}>
                    <Button icon="scripts" onClick={() => action.use(script)} title={action.hint}>
                      {action.label}
                    </Button>
                  </Inline>
                )
              );
            })}
          {/* a rule the model drafted (and the tool checked): it is saved only from the rule's editor */}
          {group.map((t) => {
            const draft = ruleDraftOf(t.name, t.ok, t.args);
            return (
              draft && <RuleDraftCard key={`${t.id}-rule`} draft={draft} />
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
          {turn.retry.reason === "bad_tool_call" ? "tool call could not be read" : "answer broke off"}, asking
          again ({turn.retry.attempt} of {turn.retry.of})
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
        <Text>
          <Parts>
            {turn.stats ? (
              answerNumbers(turn.stats, `#/logs/llm/for/chat/${turn.session}/${turn.trace}`)
            ) : (
              <EntityLink kind="call" href={`#/logs/llm/for/chat/${turn.session}/${turn.trace}`}>
                trace
              </EntityLink>
            )}
            {turn.domains && <DomainsText d={turn.domains} />}
            {turn.unmarked && <span title={turn.unmarked.error ? `Labelling failed: ${turn.unmarked.error}` : undefined}>{unmarkedText(turn.unmarked)}</span>}
          </Parts>
        </Text>
      )}
      {turn.stopped && <Status tone="off">stopped</Status>}
      {turn.error && <ErrorText>{turn.error}</ErrorText>}
      {tools && !turn.live && turn.id !== undefined && <AnswerTools id={turn.id} text={turn.text} {...tools} />}
    </Message>
  );
}

/** The numbers under an answer: its reply tokens and how fast they came, how long the first one took, the prompt it was made
 *  from and how much of it the server took from its cache, and its steps and tools, which open its calls in the call log.
 *  "≈": the server sent no usage for a call, so the app counted its tokens. Each is a part of its own, so `Parts` puts its dot
 *  between them. */
function answerNumbers(s: AnswerStats, href: string): ReactNode[] {
  const about = s.estimated ? "≈" : "";
  return [
    <span key="reply">
      {about}
      {s.reply_tokens.toLocaleString()} {s.reply_tokens === 1 ? "reply token" : "reply tokens"}
    </span>,
    s.tokens_per_s !== null && <span key="speed">{s.tokens_per_s} tok/s</span>,
    s.ttft_ms !== null && <span key="ttft">ttft {millis(s.ttft_ms)}</span>,
    s.prompt_tokens !== null && (
      <span key="prompt">
        prompt {about}
        {s.prompt_tokens.toLocaleString()}
        {s.cached_tokens !== null && ` (${s.cached_tokens.toLocaleString()} cached)`}
      </span>
    ),
    <EntityLink key="calls" kind="call" href={href}>
      {plural(s.calls, "step")} · {plural(s.tools, "tool")}
    </EntityLink>,
  ].filter(Boolean);
}

/** What the buttons under an answer do: the Chat page's thread has them, the chats embedded in a page do not. */
export type AnswerButtons = {
  /** Another answer is being made, or one goes on after a decision: only copy is offered. */
  idle: boolean;
  /** This is the conversation's last answer: only it can be made again. */
  last: boolean;
  /** Each resolves to the server's refusal, or null. */
  regenerate: (id: number) => Promise<string | null>;
  branch: (id: number) => Promise<string | null>;
  /** The refusal or failure of the last button pressed under this answer. */
  failure?: string;
};

/** Copy, regenerate (the last answer only) and branch under an answer. */
function AnswerTools({ id, text, idle, last, regenerate, branch, failure }: { id: number; text: string } & AnswerButtons) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* the browser refused the clipboard: nothing was copied */
    }
  };
  return (
    <>
      <Inline gap={1}>
        {text && <IconButton small icon={copied ? "copied" : "copy"} label={copied ? "copied" : "copy answer"} onClick={() => void copy()} />}
        {last && <IconButton small icon="refresh" label="regenerate" hint="make this answer again; the old one stays in the call log" disabled={!idle} onClick={() => void regenerate(id)} />}
        <IconButton small icon="branch" label="branch" hint="a new conversation with the messages up to this answer" disabled={!idle} onClick={() => void branch(id)} />
      </Inline>
      {failure && <ErrorText>{failure}</ErrorText>}
    </>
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

/** Enter sends the message (its form is submitted), Shift+Enter is a new line. Enter that confirms an IME candidate (Japanese,
 *  Chinese, Korean) is not a send; keyCode 229: Safari reports the composition as ended before this keydown. */
export function submitOnEnter(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Enter" || e.shiftKey) return;
  e.preventDefault();
  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
  e.currentTarget.form?.requestSubmit();
}

/** What the button under a tested script does (the script of a `check_test` call): open it in the check's editor, or put it in
 *  the editor on the same page. */
export type ScriptAction = {
  label: string;
  /** Its hint: where the script goes, for the conversation's target. */
  hint: (target?: AuthorTarget) => string;
  use: (script: string, target?: AuthorTarget) => void;
};

/** Where a conversation opens a tested script: what its Write with AI or Fix with AI start says (otherwise a new check). */
export const targetOf = (turns: Turn[]): AuthorTarget | undefined =>
  turns.find((t): t is Extract<Turn, { role: "user" }> => t.role === "user" && !!t.author)?.author;

/** What the Chat page does with the buttons under its answers: how hard the model thinks when it makes one again, and where a
 *  branch opens (its new conversation). */
export type AnswerChoices = { effort?: string; onBranch: (session: string) => void };

/** The thread of a conversation: the owner's messages, the commands they ran and the answers. answers: the buttons under each
 *  stored answer (copy, regenerate, branch), which only the Chat page offers. */
export function ThreadTurns({ conversation: c, script, answers }: { conversation: Conversation; script?: ScriptAction; answers?: AnswerChoices }) {
  const target = targetOf(c.turns);
  // the refusal or failure of the last button pressed, under the answer it was pressed on (regenerate reads the thread again)
  const [failure, setFailure] = useState<{ id: number; text: string } | null>(null);
  const press = (fn: (id: number) => Promise<string | null>) => async (id: number) => {
    setFailure(null);
    try {
      const refusal = await fn(id);
      if (refusal) setFailure({ id, text: refusal });
    } catch (e) {
      setFailure({ id, text: (e as Error).message });
    }
    return null;
  };
  const buttons = answers && {
    idle: !c.busy && !c.resuming,
    regenerate: press((id) => c.regenerate(id, answers.effort)),
    branch: press(async (id) => {
      answers.onBranch(await c.branch(id));
      return null;
    }),
  };
  return (
    <>
      {c.loadError && <ErrorText>{c.loadError}</ErrorText>}
      {c.turns.map((t, i) =>
        t.role === "user" ? (
          <UserMessage key={i} text={t.text} explain={t.explain} attachments={t.attachments} />
        ) : t.role === "run" ? (
          <RunCard key={i} run={t.run} />
        ) : (
          <AssistantMessage
            key={i}
            turn={t}
            onRun={c.busy || c.resuming ? undefined : c.runCommand}
            onCardAnswered={c.reload}
            script={c.busy || c.resuming || !script ? undefined : { label: script.label, hint: script.hint(target), use: (text) => script.use(text, target) }}
            tools={buttons && { ...buttons, last: i === c.turns.length - 1, failure: failure && failure.id === t.id ? failure.text : undefined }}
          />
        ),
      )}
      {/* the answer that goes on after a decision has no stream here: it shows as a running turn does, until its message */}
      {c.resuming && <AssistantMessage turn={{ role: "assistant", text: "", tools: [], thinking: [], live: true }} />}
    </>
  );
}
