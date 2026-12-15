import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { ActiveFilters, type ActiveFilter } from "../../components/ActiveFilters";
import { OwnerRef, callHref, llmCallsHref } from "../../components/EntityRefs";
import { Actions, Button, Cols, Empty, ErrorText, Field, Inline, Input, Legend, Link, Meta, Meter, Notice, Pane, Panel, Parts, Row, Select, Stack, Stamp, Status, Table, Td, Text, TitleLink, Toolbar } from "../../kit";
import { useStream } from "../../live";
import { useUrlFilters } from "../../route";
import { useMatchMedia, useNewestRead } from "../../ui";
import { ms, purposeLabel, stampParts, tokens } from "./format";
import { CallStatus, LogsHead, type CallsLink } from "./parts";
import type { LlmCallList, LlmCallSummary, TraceStats } from "./types";

const PAGE = 50;
const RANGES: { key: string; label: string; seconds: number | null }[] = [
  { key: "1h", label: "last hour", seconds: 3600 },
  { key: "24h", label: "last 24 hours", seconds: 86400 },
  { key: "7d", label: "last 7 days", seconds: 7 * 86400 },
  { key: "all", label: "everything stored", seconds: null },
];
/** Cells of the two meters of a row. */
const TOKEN_CELLS = 12;
const TIME_CELLS = 16;
/** A phone: the table stacks, so a call is told in fewer, denser lines (no meters, the status beside the time). */
const PHONE = "(max-width: 639px)";

/** The filters of the list, in the address (`#/logs/llm?status=error&model=x`). `since` and `until` (seconds) are one day,
 *  from a day link; `link_kind` and `link_id` are the chat or job the calls belong to; `server` the server the calls went to
 *  (a model served by two servers: the calls of one, from the Models page). */
const FILTER_KEYS = ["purpose", "status", "range", "q", "model", "server", "link_kind", "link_id", "since", "until"] as const;

export function LlmCallsList({ link: pathLink }: { link: CallsLink | null }) {
  const [filters, setFilters] = useUrlFilters(FILTER_KEYS);
  const { purpose, status, model, server, since, until, q } = filters;
  const range = filters.range || "all";
  const link: CallsLink | null = pathLink ?? (filters.link_kind && filters.link_id ? { kind: filters.link_kind, id: filters.link_id } : null);
  const [text, setText] = useState(q);
  // the page the list is on: the first again whenever a filter changes (a click on a link included)
  const sig = [purpose, status, range, q, model, server, since, until, link?.kind, link?.id, link?.turn].join("|");
  const [paging, setPaging] = useState({ sig, offset: 0 });
  const offset = paging.sig === sig ? paging.offset : 0;
  const setOffset = (o: number) => setPaging({ sig, offset: o });
  const [data, setData] = useState<LlmCallList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<TraceStats | null>(null);
  const [tick, setTick] = useState(0);

  // the search box follows the address (Back, a link), and the address follows the box after a pause
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    const t = setTimeout(() => {
      // a search that stays the same (also the empty one at the start) leaves the page where it is
      if (text.trim() === q) return;
      setFilters({ q: text.trim() });
    }, 350);
    return () => clearTimeout(t);
  }, [text, q, setFilters]);

  useEffect(() => {
    let alive = true;
    const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (purpose) params.set("purpose", purpose);
    if (status) params.set("status", status);
    if (model) params.set("model", model);
    if (server) params.set("server", server);
    if (since) {
      params.set("since", since);
      if (until) params.set("until", until);
    } else {
      const seconds = RANGES.find((r) => r.key === range)?.seconds;
      if (seconds) params.set("since", String(Date.now() / 1000 - seconds));
    }
    if (q) params.set("q", q);
    if (link) {
      params.set("link_kind", link.kind);
      params.set("link_id", link.id);
      if (link.turn) params.set("turn", link.turn);
    }
    api.get<LlmCallList>(`/api/logs/llm?${params}`).then(
      (d) => {
        if (!alive) return;
        setData(d);
        setError(null);
        // One call, or a chat turn: open it (a turn's detail page carries the whole timeline).
        if (pathLink && d.items.length > 0 && (d.items.length === 1 || pathLink.turn)) {
          location.replace(`#/logs/llm/${d.items[d.items.length - 1].id}`);
        }
      },
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [purpose, status, range, q, model, server, since, until, offset, tick, link?.kind, link?.id, link?.turn]);

  // the 30 s tick and stream events overlap: only the newest read asked for sets the sums
  const askStats = useNewestRead();
  useEffect(() => {
    const isNewest = askStats();
    api.get<TraceStats>("/api/logs/llm/stats").then((s) => isNewest() && setStats(s), () => undefined);
  }, [tick, askStats]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    const timer = setInterval(reload, 30_000);
    return () => clearInterval(timer);
  }, [reload]);
  useStream(["llm"], () => offset === 0 && reload());

  const items = data?.items ?? [];
  const filtered = Boolean(purpose || status || q || model || server || since || range !== "all" || link);
  const dayLabel = since ? new Date(Number(since) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  // The meters of every row share one maximum, so the rows of a page compare.
  const maxTokens = Math.max(0, ...items.map((c) => c.prompt_tokens ?? 0));
  const maxMs = Math.max(0, ...items.map((c) => c.total_ms ?? 0));
  const phone = useMatchMedia(PHONE);
  return (
    <>
      <LogsHead
        tab="llm"
        link={link}
        active={[purpose, status, q, model, server, since || range !== "all"].filter(Boolean).length}
        tools={
      <Toolbar>
        <Field label="search">
          <Input type="search" placeholder="Search prompts and answers" value={text} onChange={(e) => setText(e.target.value)} aria-label="Search in messages" />
        </Field>
        {/* the three selects keep together: where they do not fit beside the search field they take the next row together (at
            768 and 1024 "range" stood alone on a row of its own) */}
        <Inline gap={4} align="end">
        <Field label="purpose">
          <Select value={purpose} onChange={(e) => setFilters({ purpose: e.target.value })} aria-label="Purpose">
            <option value="">all purposes</option>
            {(stats?.purposes ?? []).map((p) => (
              <option key={p.purpose} value={p.purpose}>{purposeLabel(p.purpose)} ({p.count})</option>
            ))}
          </Select>
        </Field>
        <Field label="status">
          <Select value={status} onChange={(e) => setFilters({ status: e.target.value })} aria-label="Status">
            <option value="">any status</option>
            <option value="ok">OK</option>
            <option value="error">failed</option>
            <option value="cancelled">cancelled</option>
          </Select>
        </Field>
        <Field label="range">
          <Select
            value={since ? "day" : range}
            onChange={(e) => setFilters({ range: e.target.value === "all" ? "" : e.target.value, since: "", until: "" })}
            aria-label="Time range"
          >
            {since && <option value="day">{dayLabel}</option>}
            {RANGES.map((r) => (<option key={r.key} value={r.key}>{r.label}</option>))}
          </Select>
        </Field>
        </Inline>
        <ActiveFilters
          items={[
            server && { label: "server", value: server, onClear: () => setFilters({ server: "" }) },
            model && { label: "model", value: model, onClear: () => setFilters({ model: "" }) },
          ].filter((x): x is ActiveFilter => Boolean(x))}
        />
      </Toolbar>
        }
      />
      <Cols from="l">
      <Pane bare label="LLM calls">
      {stats && !stats.enabled && <Notice>LLM call logging is switched off. New calls are not recorded.</Notice>}
      {stats && stats.enabled && !stats.store_bodies && (
        <Notice>Only metadata is stored (no prompts or answers). Turn on full bodies in the log settings to see what was sent.</Notice>
      )}
      {error && <ErrorText>{error}</ErrorText>}
      {data && items.length === 0 && (
        <Panel>
          <Empty>{filtered ? "No calls match these filters." : "No LLM calls recorded yet. They appear here as soon as you ask the chat something or the agent runs."}</Empty>
        </Panel>
      )}
      {items.length > 0 && (
        <Panel
          aside={
            // the key of the number column's colours, on one line over the table (in the column's head it took five lines)
            <Legend>
              <span>tokens in → out</span>
              <Status tone="info" plain>first token</Status>
              <Status tone="ok" plain>total</Status>
            </Legend>
          }
        >
          <Table
            stack
            stickyHead
            head={[
              { label: "time", role: "time" },
              // the purpose and the tokens and times are whole parts (breaks): where the row is tight they go under each
              // other in their columns ("first 420 ms" over "total 12.5 s") and a call stays one row with its prompt beside
              // it, not two lines with the prompt under the facts (1280 beside the rail); where the table's place is 64rem or
              // more (line) the two times share one line
              { label: "purpose · model", head: <Parts>{"purpose"}{"model"}</Parts>, role: "source", breaks: true },
              { label: "status", role: "status" },
              { label: "tokens · time", role: "number", line: true, breaks: true },
              // the text last, as in every log: it takes the rest of the row, so a row's facts stand together at its start
              { label: "prompt or answer · where it ran", head: <Parts>{"prompt or answer"}{"where it ran"}</Parts> },
            ]}
          >
            <tbody>
              {items.map((c) => (<CallRow key={c.id} call={c} maxTokens={maxTokens} maxMs={maxMs} phone={phone} />))}
            </tbody>
          </Table>
          <Row>
            <Meta>
              {offset + 1}–{offset + items.length} of {data?.total}
            </Meta>
            {data && !data.complete && <Text>Search covers the newest 2,000 calls.</Text>}
            <Actions toEnd>
              <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>newer</Button>
              <Button disabled={!data || offset + PAGE >= data.total} onClick={() => setOffset(offset + PAGE)}>older</Button>
            </Actions>
          </Row>
        </Panel>
      )}
      </Pane>
      </Cols>
    </>
  );
}

function CallRow({ call: c, maxTokens, maxMs, phone }: { call: LlmCallSummary; maxTokens: number; maxMs: number; phone: boolean }) {
  const preview = c.status !== "ok" && c.error ? c.error : c.response_preview || c.request_preview || "";
  const when = stampParts(c.ts);
  // the whole local day of the call, for the link on its date
  const dayStart = new Date(c.ts * 1000);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);
  const day = { start: dayStart.getTime() / 1000, end: dayEnd.getTime() / 1000 };
  return (
    <tr>
      <Td nowrap>
        {phone ? (
          // the status a gap after the time, as the stamp's day and time are apart (side by side they touched)
          <Inline gap={2}>
            <Stamp day={<Link href={llmCallsHref({ since: day.start, until: day.end })}>{when.day}</Link>} time={when.time} />
            <CallStatus status={c.status} href={llmCallsHref({ status: c.status })} />
          </Inline>
        ) : (
          <Stamp day={<Link href={llmCallsHref({ since: day.start, until: day.end })}>{when.day}</Link>} time={when.time} />
        )}
      </Td>
      <Td>
        <Stack>
          {/* each part whole ("worker sub-task", "retry 2", "3 tool calls"); the line breaks only between them, so a tight
              table (1100 px beside the rail) still fits its pane */}
          <Text kind="label">
            <Parts>
              <Link href={llmCallsHref({ purpose: c.purpose })}>{purposeLabel(c.purpose).toLowerCase()}</Link>
              {c.attempt > 1 && (c.link_kind && c.link_id ? <Link href={llmCallsHref({ link_kind: c.link_kind, link_id: c.link_id })}>retry {c.attempt}</Link> : `retry ${c.attempt}`)}
              {c.tool_calls_count > 0 && (
                <Link href={callHref(c.id)}>
                  {c.tool_calls_count} tool call{c.tool_calls_count === 1 ? "" : "s"}
                </Link>
              )}
            </Parts>
          </Text>
          <Meta>{c.model ? <Link href={llmCallsHref({ model: c.model })}>{c.model}</Link> : "—"}</Meta>
        </Stack>
      </Td>
      <Td>{!phone && <CallStatus status={c.status} href={llmCallsHref({ status: c.status })} />}</Td>
      <Td right>
        {phone ? (
          <Meta>
            <Parts>
              {tokens(c)}
              {`first ${ms(c.ttft_ms)}`}
              {`total ${ms(c.total_ms)}`}
            </Parts>
          </Meta>
        ) : (
        <Stack gap={1}>
          <Meter value={c.prompt_tokens ?? 0} max={maxTokens} count={TOKEN_CELLS} tone="text" fluid />
          <Meta>
            <Text whole>{tokens(c)}</Text>
          </Meta>
          <Meter value={c.total_ms ?? 0} inner={c.ttft_ms ?? undefined} innerTone="info" max={maxMs} count={TIME_CELLS} tone="ok" fluid />
          {/* the two times share a line where the column has the room for it */}
          <Meta>
            <Parts>
              {`first ${ms(c.ttft_ms)}`}
              {`total ${ms(c.total_ms)}`}
            </Parts>
          </Meta>
        </Stack>
        )}
      </Td>
      <Td fill tone={c.status === "error" ? "crit" : undefined}>
        <Stack>
          {/* The row's way into the call: its preview, whole, or its number when nothing was stored to preview. */}
          <TitleLink href={`#/logs/llm/${c.id}`}>
            {preview || `call #${c.id}`}
          </TitleLink>
          {c.link_kind && (
            <Meta>
              <OwnerRef kind={c.link_kind} id={c.link_id} step={c.link_step} />
            </Meta>
          )}
        </Stack>
      </Td>
    </tr>
  );
}
