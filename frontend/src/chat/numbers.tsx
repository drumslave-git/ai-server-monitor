// The numbers of a chat conversation, from the stats of its answers (meta `stats`, chat/stats.py): the server and model that
// made the last answer, what filled the model's context then, how the last reply came, the speed of the answers over time and
// the conversation's totals. The Chat page shows them beside the thread from XL, and in a sheet from the composer's context
// meter below it.
import { llmCallsHref } from "../components/EntityRefs";
import { millis, seconds } from "../fmt";
import { Empty, KeyValue, Labeled, Link, Overview, Pad, StackBar, Text, type StackPart } from "../kit";
import { MetricChart } from "../kit/metrics";
import type { AnswerStats, Turn } from "./thread";

type Answer = Extract<Turn, { role: "assistant" }> & { stats: AnswerStats };

/** The answers of the thread that have numbers (those from before they were kept have none), oldest first. */
export const answersWithNumbers = (turns: Turn[]): Answer[] => turns.filter((t): t is Answer => t.role === "assistant" && !!t.stats);

/** How full the model's context was after the last answer: its prompt and the reply the last call added, out of the model
 *  role's context size. Null where either is not known. */
export function contextUse(turns: Turn[]): { used: number; size: number } | null {
  const last = answersWithNumbers(turns).at(-1)?.stats;
  if (!last || last.prompt_tokens === null || !last.context_size) return null;
  return { used: last.prompt_tokens + (last.last_reply_tokens ?? 0), size: last.context_size };
}

/** The meter's widest words, whose room it keeps: a full context (a fuller one reads as many characters). */
export const CONTEXT_WIDEST = "ctx 100 %";

/** The composer's meter: the context's use as a whole percent ("ctx —" where it is not known). */
export function contextText(turns: Turn[]): { value: number; max: number; text: string } {
  const use = contextUse(turns);
  if (!use) return { value: 0, max: 1, text: "ctx —" };
  return { value: use.used, max: use.size, text: `ctx ${Math.round((use.used / use.size) * 100)} %` };
}

const n = (v: number) => v.toLocaleString();

export function ChatNumbers({ turns }: { turns: Turn[] }) {
  const answers = answersWithNumbers(turns);
  if (!answers.length) return <Empty>The numbers come with the first answer: the server and model, what fills the context, and how fast the replies come.</Empty>;
  const s = answers[answers.length - 1].stats;
  const speed = answers.filter((a) => a.stats.tokens_per_s !== null && a.ts !== undefined).map((a) => [a.ts!, a.stats.tokens_per_s!] as [number, number]);
  return (
    <>
      <Pad gap={4}>
        <KeyValue
          items={[
            // each opens the calls of it in the call log (the model: those of this server)
            ["server", s.server ? <Link href={llmCallsHref({ server: s.server })}>{s.server}</Link> : "—"],
            ["model", s.model ? <Link href={llmCallsHref({ server: s.server, model: s.model })}>{s.model}</Link> : "—"],
          ]}
        />
        <Labeled label="Context after the last answer">
          <ContextBar stats={s} />
        </Labeled>
        <Labeled label="Last reply">
          <KeyValue
            items={[
              ["speed", s.tokens_per_s === null ? "—" : `${s.tokens_per_s} tok/s`],
              ["first token", millis(s.ttft_ms)],
              ...(s.reasoning_tokens === null ? [] : [["thinking", `${n(s.reasoning_tokens)} tokens`] as [string, string]]),
              ["ended", s.finish_reason ?? s.status ?? "—"],
            ]}
          />
        </Labeled>
      </Pad>
      {speed.length > 0 && (
        <Overview fill label="Speed of the answers">
          <Pad>
            <MetricChart label="reply speed" unit="tok/s" points={speed} min={0} />
          </Pad>
        </Overview>
      )}
      <Pad>
        <Labeled label="This conversation">
          <KeyValue
            items={[
              ["answers", n(answers.length)],
              ["steps", n(answers.reduce((sum, a) => sum + a.stats.calls, 0))],
              ["tools", n(answers.reduce((sum, a) => sum + a.stats.tools, 0))],
              ["reply tokens", n(answers.reduce((sum, a) => sum + a.stats.reply_tokens, 0))],
              ["time", seconds(answers.reduce((sum, a) => sum + a.stats.total_ms, 0) / 1000)],
            ]}
          />
        </Labeled>
      </Pad>
    </>
  );
}

/** What filled the model's context after the last answer: the prompt (split into system prompt, tools and history where the
 *  characters are known) and the reply the last call added, out of the context size; the part the server took from its cache
 *  outlined over the start. */
function ContextBar({ stats: s }: { stats: AnswerStats }) {
  if (s.prompt_tokens === null) return <Text>The server reported no prompt size for the last answer.</Text>;
  const parts: StackPart[] = s.split
    ? [
        { label: "system", value: s.split.system, tone: "text", estimated: true },
        { label: "tools", value: s.split.tools, tone: "warn", estimated: true },
        { label: "history", value: s.split.history, tone: "info", estimated: true },
      ]
    : [{ label: "prompt", value: s.prompt_tokens, tone: "info" }];
  parts.push({ label: "reply", value: s.last_reply_tokens ?? 0, tone: "ok" });
  const used = s.prompt_tokens + (s.last_reply_tokens ?? 0);
  return (
    <>
      <StackBar
        label="What fills the context"
        parts={parts}
        total={s.context_size ?? used}
        mark={s.cached_tokens === null ? undefined : { label: "cached", value: s.cached_tokens }}
        rest={s.context_size ? "free" : undefined}
      />
      <Text>
        {n(used)} tokens of {s.context_size ? n(s.context_size) : "an unknown context size"}
        {s.estimated && "; the server sent no usage for a call, so the app counted its tokens"}.
      </Text>
      {s.split && (
        <Text>
          ≈ System, tools and history are an estimate: the server reports the prompt as one number, and it is shared out here by
          the characters of each part.
        </Text>
      )}
    </>
  );
}
