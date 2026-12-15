import { useEffect, useState } from "react";
import { api } from "../../api";
import { callHref, llmCallsHref } from "../../components/EntityRefs";
import { bytes } from "../../fmt";
import { Axis, Bar, Button, Code, Column, EntityLink, ErrorText, Inline, Labeled, Legend, Meta, Panel, Parts, Row, Split, Status, Text } from "../../kit";
import { ms, num, prettyJson } from "./format";
import { CallStatus } from "./parts";
import { useNewestRead } from "../../ui";
import type { Timeline, TimelineEntry, ToolCallDetail } from "./types";

/** The LLM calls and tool calls that belong together (a chat turn, an agent run),
 *  in time order on one scale. Renders nothing for a call that stands alone. */
export function TimelinePanel({ callId }: { callId: number }) {
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const ask = useNewestRead();
  useEffect(() => {
    setTimeline(null);
    const isNewest = ask();
    api.get<Timeline>(`/api/logs/llm/${callId}/timeline`).then((t) => isNewest() && setTimeline(t), () => undefined);
  }, [callId, ask]);
  if (!timeline || timeline.entries.length < 2) return null;
  return <TimelineView timeline={timeline} />;
}

export function TimelineView({ timeline }: { timeline: Timeline }) {
  const entries = timeline.entries;
  const t0 = Math.min(...entries.map((e) => e.ts));
  const end = Math.max(...entries.map((e) => e.ts + duration(e) / 1000));
  const span = Math.max(end - t0, 0.001);
  const llm = entries.filter((e) => e.type === "llm").length;
  const tools = entries.length - llm;
  return (
    <Panel title="Timeline" meta={<Parts>{`${llm} LLM ${llm === 1 ? "call" : "calls"}, ${tools} tool ${tools === 1 ? "call" : "calls"}`}{ms(span * 1000)}</Parts>}>
      {entries.map((e) => (
        <TimelineRow key={`${e.type}-${e.id}`} entry={e} t0={t0} span={span} selected={e.type === "llm" && e.id === timeline.selected} />
      ))}
      <Row column gap={2}>
          {/* Ticks at every quarter of the span the bars above share. */}
          <Axis labels={[0, 1, 2, 3, 4].map((i) => (i === 0 ? "0" : ms((span * 1000 * i) / 4)))} />
          <Legend>
            <Status tone="info" plain>waiting for the first token</Status>
            <Status tone="ok" plain>generating</Status>
            <Status tone="text" plain>tool running</Status>
            {entries.some(failed) && <Status tone="crit" plain href={llmCallsHref({ status: "error" })}>failed</Status>}
          </Legend>
      </Row>
    </Panel>
  );
}

const duration = (e: TimelineEntry) => (e.type === "llm" ? (e.total_ms ?? 0) : (e.duration_ms ?? 0));
const failed = (e: TimelineEntry) => (e.type === "llm" ? e.status !== "ok" : e.ok === false);

function TimelineRow({ entry: e, t0, span, selected }: { entry: TimelineEntry; t0: number; span: number; selected: boolean }) {
  const [open, setOpen] = useState(false);
  const start = e.ts - t0;
  const bad = failed(e);
  const llm = e.type === "llm";
  // An LLM call that went well shows its wait for the first token inside its bar.
  const firstToken = llm && !bad && e.ttft_ms !== null && e.ttft_ms !== undefined ? start + e.ttft_ms / 1000 : undefined;
  return (
    <Row current={selected}>
      {/* the kind and the name stay on one line, so every name starts at one x; a long tool name is cut where the pane is
          narrow, what follows goes on the next line */}
      <Inline gap={5} nowrap flex="0 1 auto">
        <Meta flex="0 0 104px">{llm ? <Parts>{"LLM"}{e.link_step ? `step ${e.link_step}` : ""}</Parts> : "tool"}</Meta>
        {llm ? (
          selected ? (
            <strong>this call</strong>
          ) : (
            <Text kind="data">
              <EntityLink kind="call" href={callHref(e.id)}>call #{e.id}</EntityLink>
            </Text>
          )
        ) : (
          <Button variant="link" icon="mcp" cut onClick={() => setOpen(!open)} aria-expanded={open}>
            {e.tool}
          </Button>
        )}
      </Inline>
      {llm ? (
        <>
          <Text>
            <Parts>
              {`${num(e.prompt_tokens)} → ${num(e.completion_tokens)} tokens`}
              {e.tool_calls_count ? `asked for ${e.tool_calls_count} tool${e.tool_calls_count === 1 ? "" : "s"}` : e.finish_reason || ""}
            </Parts>
          </Text>
        </>
      ) : (
        e.result_size !== null && e.result_size !== undefined && <Text>{bytes(e.result_size)}</Text>
      )}
      {bad && <CallStatus status={llm ? (e.status ?? "") : "error"} href={llm ? llmCallsHref({ status: e.status ?? "error" }) : undefined} />}
      <Text kind="data" toEnd>
        {ms(duration(e))}
      </Text>
      <Bar size="sm" flex="1 0 100%" start={start} inner={firstToken} end={start + duration(e) / 1000} total={span} tone={bad ? "crit" : llm ? "ok" : "text"} />
      {open && !llm && <ToolBody id={e.id} fallbackError={e.error ?? null} />}
    </Row>
  );
}

function ToolBody({ id, fallbackError }: { id: number; fallbackError: string | null }) {
  const [tool, setTool] = useState<ToolCallDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ask = useNewestRead();
  useEffect(() => {
    setTool(null);
    setError(null);
    const isNewest = ask();
    api.get<ToolCallDetail>(`/api/logs/tools/${id}`).then(
      (t) => isNewest() && setTool(t),
      (e: Error) => isNewest() && setError(e.message),
    );
  }, [id, ask]);
  const show = (v: unknown) => (typeof v === "string" ? prettyJson(v) : JSON.stringify(v, null, 2));
  return (
    <Column gap={2} flex="1 0 100%">
      {error ? (
        <ErrorText>{error}</ErrorText>
      ) : !tool ? (
        <Text>Loading…</Text>
      ) : (
        <>
          <Split>
            <Labeled label="arguments" flex="1 1 260px">
              <Code lines={10}>{tool.args === null || tool.args === undefined ? "—" : show(tool.args)}</Code>
            </Labeled>
            <Labeled label={`${tool.ok ? "result" : "error"}${tool.truncated ? " (cut at the storage cap)" : ""}`} flex="1 1 260px">
              <Code wrap lines={10}>
                {tool.result === null || tool.result === undefined ? (tool.error ?? fallbackError ?? "—") : show(tool.result)}
              </Code>
            </Labeled>
          </Split>
          {!tool.ok && tool.error && tool.result !== null && <ErrorText>{tool.error}</ErrorText>}
        </>
      )}
    </Column>
  );
}
