import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../api";
import { OwnerRef, callsOfHref, llmCallsHref, mcpToolsHref } from "../../components/EntityRefs";
import { attachmentUrl, type CallImage } from "../../chat/attachments";
import { bytes } from "../../fmt";
import { Actions, Address, AssistSlot, AttachmentChip, AttachmentImage, AttachmentRow, Bar, Button, Code, Cols, Empty, ErrorText, Fold, KeyValue, Labeled, Legend, Link, LinkButton, Meta, Notice, PageHeader, Pad, Pane, Panel, Parts, Row, Status, Text } from "../../kit";
import { approxTokensText, messageText, ms, prettyJson, purposeLabel, stamp, tokens } from "./format";
import { CallStatus } from "./parts";
import { useNewestRead } from "../../ui";
import { TimelinePanel } from "./Timeline";
import type { ChatMessage, LlmCall, MessagePart, ResponseToolCall, ToolSpec } from "./types";

const SHOW_CHARS = 20_000;
const BACK = { label: "all LLM calls", href: "#/logs/llm" };

export function CallDetail({ id }: { id: number }) {
  const [call, setCall] = useState<LlmCall | null>(null);
  const [error, setError] = useState<string | null>(null);
  // a switch of id while a read is under way: the read of the id left behind does not land
  const ask = useNewestRead();
  useEffect(() => {
    setCall(null);
    setError(null);
    const isNewest = ask();
    api.get<LlmCall>(`/api/logs/llm/${id}`).then(
      (c) => isNewest() && setCall(c),
      (e: Error) => isNewest() && setError(e.message),
    );
  }, [id, ask]);

  if (error) {
    return (
      <>
        <PageHeader title={`LLM call #${id}`} back={BACK} />
        <ErrorText>{error}</ErrorText>
      </>
    );
  }
  if (!call) {
    return (
      <>
        <PageHeader title={`LLM call #${id}`} back={BACK} />
        <Text>Loading…</Text>
      </>
    );
  }
  return <Loaded call={call} />;
}

/** Expand-all / collapse-all: a counter so pressing the same button twice still acts. */
type FoldAll = { open: boolean; n: number } | null;

function Loaded({ call }: { call: LlmCall }) {
  const [copied, setCopied] = useState(false);
  const [fold, setFold] = useState<FoldAll>(null);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(call, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the download button still works */
    }
  };

  const facts: [ReactNode, ReactNode][] = [
    ["when", stamp(call.ts)],
    ["model", call.model ? <Link href={llmCallsHref({ model: call.model })}>{call.model}</Link> : "—"],
    ["endpoint", <Parts>{call.base_url ? <Address>{call.base_url}</Address> : "—"}{call.stream && "streamed"}</Parts>],
    [
      "tokens",
      <Parts>
        {tokens(call)}
        {call.tokens_per_s ? <Text>{call.tokens_per_s} tokens/s</Text> : null}
      </Parts>,
    ],
    ["finish", call.finish_reason ?? "—"],
    ["request", `${bytes(call.request_bytes)}, ${call.messages_count ?? 0} ${call.messages_count === 1 ? "message" : "messages"}${call.tools_count ? `, ${call.tools_count} ${call.tools_count === 1 ? "tool" : "tools"}` : ""}`],
  ];
  // the parameters it was sent with are a fact like the others: their name beside them, the list wrapping by whole parameters
  const params = Object.entries(call.params).filter(([k]) => k !== "response_model");
  if (params.length > 0) facts.push(["parameters", <Params params={params} />]);
  if (call.attempt > 1) facts.push(["attempt", `${call.attempt} (earlier ones failed)`]);
  if (call.link_kind) facts.push(["belongs to", <OwnerRef kind={call.link_kind} id={call.link_id} step={call.link_step} />]);
  if (call.turn && call.link_id && (call.link_kind === "chat" || call.link_kind === "job"))
    facts.push(["turn", <Link href={callsOfHref(call.link_kind, call.link_id, call.turn)}>{call.turn}</Link>]);

  return (
    <>
      {/* the page names what it shows, an LLM call (its purpose under it): a title "Chat" read as the Chat page */}
      <PageHeader title={`LLM call #${call.id}`} back={BACK} meta={purposeLabel(call.purpose)}>
        <CallStatus status={call.status} href={llmCallsHref({ status: call.status })} />
        {/* the head's buttons say what they do in words where there is room (a head's buttons, PageHeader), so
            expand and collapse, copy and download are not four icons to guess at */}
        <Button icon="expandAll" onClick={() => setFold({ open: true, n: (fold?.n ?? 0) + 1 })}>
          expand all
        </Button>
        <Button icon="collapseAll" onClick={() => setFold({ open: false, n: (fold?.n ?? 0) + 1 })}>
          collapse all
        </Button>
        <Button icon={copied ? "copied" : "copy"} onClick={copy}>
          {copied ? "copied" : "copy as JSON"}
        </Button>
        <LinkButton icon="download" href={`/api/logs/llm/${call.id}/export`} download>
          download JSON
        </LinkButton>
      </PageHeader>

      {call.error && (
        <Notice tone="crit" title={<Status tone="crit">{call.http_status ? `HTTP ${call.http_status}` : "Request failed"}</Status>}>
          <Code wrap lines={8}>
            {call.error}
          </Code>
        </Notice>
      )}
      {!call.bodies && <Notice>Only metadata was stored for this call (full bodies are switched off in the log settings).</Notice>}
      {call.truncated.length > 0 && <Notice>Stored with a size cap: {call.truncated.join(", ")} cut off. The marker “chars cut” shows where.</Notice>}

      <Cols from="m">
        {/* the messages take the room; the facts stand beside them as the assist */}
        <Pane bare label="Request and answer">
          {/* stacked, the facts and the timeline stand here, before the request */}
          <AssistSlot />
          <Panel title="Sent to the model" meta={`${call.messages?.length ?? 0} ${call.messages?.length === 1 ? "message" : "messages"}`}>
            {call.messages ? (
              call.messages.map((m, i) => <Message key={i} message={m} index={i} last={i === call.messages!.length - 1} fold={fold} images={call.images ?? []} />)
            ) : (
              <Empty>Not stored.</Empty>
            )}
            {call.tools && call.tools.length > 0 && <ToolsSent tools={call.tools} tokensEstimate={call.tools_tokens} fold={fold} />}
          </Panel>

          <Panel title="Received">
            <Response call={call} fold={fold} />
          </Panel>
        </Pane>

        <Pane assist bare label="About the call">
          <Panel title="Overview">
            <Pad>
              <KeyValue items={facts} />
            </Pad>
            <Timing call={call} />
          </Panel>

          <TimelinePanel callId={call.id} />
        </Pane>
      </Cols>
    </>
  );
}

/** Where the call's time went, as one bar of up to three parts: the wait in the queue (hollow),
 *  then the wait for the first token, then generating. */
function Timing({ call }: { call: LlmCall }) {
  const queued = call.queued_ms ?? 0;
  const total = call.total_ms ?? 0;
  const ttft = call.ttft_ms;
  const parts: { key: string; label: string; value: number; tone: "off" | "info" | "ok" }[] = [];
  if (queued >= 5) parts.push({ key: "q", label: "Waited", value: queued, tone: "off" });
  if (ttft !== null && ttft !== undefined) {
    parts.push({ key: "t", label: "To first token", value: ttft, tone: "info" });
    parts.push({ key: "g", label: "Generating", value: Math.max(total - ttft, 0), tone: "ok" });
  } else {
    parts.push({ key: "r", label: "Waiting for the reply", value: total, tone: "ok" });
  }
  const sum = parts.reduce((a, p) => a + p.value, 0);
  const lead = queued >= 5 ? queued : 0;
  return (
    <Row>
      <Bar
        size="sm"
        flex="1 0 100%"
        queued={0}
        start={lead}
        inner={ttft !== null && ttft !== undefined ? lead + ttft : undefined}
        end={sum}
        total={sum}
        label={parts.map((p) => `${p.label} ${ms(p.value)}`).join(", ")}
      />
      <Legend flex="1 0 100%">
        {parts.map((p) => (
          <Status key={p.key} tone={p.tone} hollow={p.tone === "off"} plain>
            {p.label.toLowerCase()} {ms(p.value)}
          </Status>
        ))}
        <Text toEnd>total {ms(total + queued)}</Text>
      </Legend>
    </Row>
  );
}

/** The parameters a call was sent with (each its name in sans, then its value in mono; a value that is not text as JSON), as one line of
 *  parts. */
function Params({ params }: { params: [string, unknown][] }) {
  const shown = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
  return (
    <Parts>
      {params.map(([k, v]) => (
        <Text key={k} kind="data" wrap>
          <Text>{k}</Text> {shown(v)}
        </Text>
      ))}
    </Parts>
  );
}

function useFold(fold: FoldAll, initial: boolean) {
  const [open, setOpen] = useState(initial);
  useEffect(() => {
    if (fold) setOpen(fold.open);
  }, [fold]);
  return [open, setOpen] as const;
}

/** A kit Fold that follows expand all / collapse all and builds its body only while open.
 *  peek is a taste of the content, shown in the head while the fold is closed. */
function Folded({
  tag,
  title,
  stats,
  peek,
  initial = false,
  fold,
  children,
}: {
  tag: string;
  title: ReactNode;
  /** the parts of its size line, kept whole: a narrow fold breaks the line between them */
  stats: (string | null | undefined)[];
  peek?: string;
  initial?: boolean;
  fold: FoldAll;
  children: ReactNode;
}) {
  const [open, setOpen] = useFold(fold, initial);
  return (
    <Fold tag={tag} title={title} meta={<Parts>{stats}</Parts>} peek={open ? undefined : peek} open={open} onToggle={setOpen}>
      {open && children}
    </Fold>
  );
}

/** Text quoted exactly; very long text is cut with a button to show the rest. */
function Body({ text, json = false, wrap = !json }: { text: string; json?: boolean; wrap?: boolean }) {
  const [all, setAll] = useState(false);
  const content = useMemo(() => (json ? prettyJson(text) : text), [text, json]);
  const long = content.length > SHOW_CHARS && !all;
  return (
    <>
      <Code wrap={wrap} lines={20}>
        {long ? content.slice(0, SHOW_CHARS) : content}
      </Code>
      {long && (
        <Actions>
          <Button variant="link" onClick={() => setAll(true)}>
            show all {content.length.toLocaleString()} characters
          </Button>
        </Actions>
      )}
    </>
  );
}

function Message({ message, index, last, fold, images }: { message: ChatMessage; index: number; last: boolean; fold: FoldAll; images: CallImage[] }) {
  const text = messageText(message.content);
  const role = message.role;
  const calls = message.tool_calls ?? [];
  const pictures = Array.isArray(message.content) ? message.content.filter((p) => p.type === "image_url") : [];
  const lastUser = role === "user" && last;
  // a message that only asks for tools has no text to count: it names the tools instead
  const asked = calls.map((c) => c.function?.name).filter(Boolean).join(", ");
  const size = !text && calls.length > 0 ? [] : [`${text.length.toLocaleString()} chars`, approxTokensText(text.length)];
  return (
    <Folded
      fold={fold}
      initial={lastUser || (role === "tool" && last)}
      tag={role}
      title={`#${index + 1}`}
      stats={[message.name, ...size, asked && `asked for ${asked}`]}
      peek={text.replace(/\s+/g, " ").slice(0, 90)}
    >
      {text && <Body text={text} />}
      {pictures.length > 0 && (
        <AttachmentRow>
          {pictures.map((part, i) => (
            <Picture key={i} part={part} images={images} />
          ))}
        </AttachmentRow>
      )}
      {calls.length > 0 && (
        <Labeled label="tool calls requested">
          {calls.map((c, i) => (
            <Body key={i} json text={JSON.stringify({ id: c.id, name: c.function?.name, arguments: parse(c.function?.arguments) }, null, 2)} />
          ))}
        </Labeled>
      )}
      {message.tool_call_id && <Meta>answers call {message.tool_call_id}</Meta>}
    </Folded>
  );
}

/** An image part of a recorded message: its bytes are not stored, only its hash. The hash is looked up among the call's
 *  `images` (those still matching a stored attachment); one that is not there was deleted with its conversation. */
function Picture({ part, images }: { part: MessagePart; images: CallImage[] }) {
  const hash = (part.image_url?.url ?? "").replace(/^sha256:/, "");
  const image = images.find((i) => i.sha256.replace(/^sha256:/, "") === hash);
  if (!image) return <AttachmentChip name="image" kind="image" detail="no longer stored" error />;
  const src = attachmentUrl(image.session_id, image.attachment_id);
  return <AttachmentImage name={image.name} src={src} href={src} detail={bytes(image.size)} />;
}

function parse(text: string | undefined): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function ToolsSent({ tools, tokensEstimate, fold }: { tools: ToolSpec[]; tokensEstimate: number | null; fold: FoldAll }) {
  const json = JSON.stringify(tools, null, 2);
  return (
    <Folded
      fold={fold}
      tag="tools"
      title={`${tools.length} defined`}
      stats={[`${json.length.toLocaleString()} chars`, tokensEstimate === null ? approxTokensText(json.length) : `~${tokensEstimate.toLocaleString()} ${tokensEstimate === 1 ? "token" : "tokens"}`]}
      peek={tools.map((t) => t.function?.name).filter(Boolean).join(", ")}
    >
      <KeyValue
        items={tools.map((t): [ReactNode, ReactNode] => [
          t.function?.name?.includes("__") ? <Link href={mcpToolsHref({ tool: t.function.name })}>{t.function.name}</Link> : t.function?.name,
          (t.function?.description ?? "").split("\n")[0].slice(0, 140),
        ])}
      />
      <Body text={json} wrap={false} />
    </Folded>
  );
}

function Response({ call, fold }: { call: LlmCall; fold: FoldAll }) {
  const calls: ResponseToolCall[] = call.tool_calls ?? [];
  const nothing = !call.content && !call.reasoning && calls.length === 0;
  if (!call.bodies) return <Empty>Not stored.</Empty>;
  return (
    <>
      {call.reasoning && (
        <Folded
          fold={fold}
          tag="reasoning"
          title={`${call.reasoning.length.toLocaleString()} chars`}
          stats={[approxTokensText(call.reasoning.length)]}
        >
          <Body text={call.reasoning} />
        </Folded>
      )}
      {(call.content || calls.length > 0) && (
        <Pad>
          {call.content && (
            <Labeled label={<Parts>{"answer"}{`${call.content.length.toLocaleString()} chars`}</Parts>}>
              <Body text={call.content} />
            </Labeled>
          )}
          {calls.length > 0 && (
            <Labeled label={<Parts>{"tool calls"}{String(calls.length)}</Parts>}>
              {calls.map((c) => (
                <Body key={c.id} json text={JSON.stringify({ id: c.id, name: c.name, arguments: parse(c.arguments) }, null, 2)} />
              ))}
            </Labeled>
          )}
        </Pad>
      )}
      {nothing && <Empty>{call.status === "ok" ? "The model returned an empty answer." : "No answer was received."}</Empty>}
    </>
  );
}
