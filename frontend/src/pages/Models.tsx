// What each model on each server did: its calls, tokens, cache reuse, speed and errors in a period, split by what the calls
// were for, and its speed hour by hour. From the hourly totals, which are kept apart from the call log and for good.
import { useState } from "react";
import { api, type Schemas } from "../api";
import { llmCallsHref } from "../components/EntityRefs";
import { millis } from "../fmt";
import { Empty, ErrorText, GroupHead, GroupRows, Link, Meta, Overview, Pad, PageHeader, Pane, Panel, Segmented, Cols, Table, Td, Text, Toolbar, Tr } from "../kit";
import { MetricChart, type MetricPoint } from "../kit/metrics";
import { useStream } from "../live";
import { useUrlFilters } from "../route";
import { usePoll } from "../ui";
import { purposeLabel } from "./logs/format";

type ModelStats = Schemas["ModelStats"];
type ModelUsage = Schemas["ModelUsage"];
type UsageTotals = Schemas["UsageTotals"];
type Period = ModelStats["period"];

const PERIODS: { value: Period; label: string }[] = [
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "all" },
];
const FILTERS = ["period"] as const;

const n = (v: number) => v.toLocaleString();
/** A server and model as the page names them; calls from before servers were recorded have no server. */
const nameOf = (m: { server: string; model: string }) => `${m.server || "no server recorded"} · ${m.model}`;
const keyOf = (m: { server: string; model: string }) => `${m.server}\n${m.model}`;

export function ModelsPage() {
  const [filters, setFilters] = useUrlFilters(FILTERS);
  const period: Period = PERIODS.some((p) => p.value === filters.period) ? (filters.period as Period) : "24h";
  const stats = usePoll(() => api.get<ModelStats>(`/api/models/stats?period=${period}`), 60_000, [period]);
  useStream(["llm"], () => stats.reload());
  const models = stats.data?.models ?? [];
  return (
    <>
      <PageHeader
        title="Models"
        note="What every model on every server did: calls, tokens, cache reuse, speed and errors, by what the calls were for. Kept by the hour, apart from the call log and for good."
        tools={
          <Toolbar>
            <Segmented label="Period" options={PERIODS} value={period} onChange={(v) => setFilters({ period: v === "24h" ? "" : v })} />
          </Toolbar>
        }
      />
      <Cols from="l">
        <Pane bare label="Models">
          {stats.error && <ErrorText>{stats.error}</ErrorText>}
          {!stats.data && !stats.error && <Text>Loading…</Text>}
          {stats.data && models.length === 0 && (
            <Panel>
              <Empty>No LLM calls in this period.</Empty>
            </Panel>
          )}
          {models.length > 0 && (
            <>
              <Usage models={models} />
              <Speed models={models} speed={stats.data?.speed ?? []} />
            </>
          )}
        </Pane>
      </Cols>
    </>
  );
}

function Usage({ models }: { models: ModelUsage[] }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (key: string, open: boolean) =>
    setClosed((was) => {
      const next = new Set(was);
      if (open) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <Panel title="Usage" meta="tokens count the calls whose server reported them (thinking: the reply tokens spent thinking); speed and first token come from the calls that finished">
      <Table
        stack
        stickyHead
        head={[
          { label: "server · model", role: "source", grow: true },
          // where the table is tight (1280) a long column name breaks between its words, so the rows' names keep their line
          { label: "calls", role: "number" },
          { label: "tokens in → out", role: "number", wrap: true },
          { label: "thinking", role: "number" },
          { label: "cache reuse", role: "number", wrap: true },
          { label: "tok/s", role: "number" },
          { label: "first token", role: "number", wrap: true },
          { label: "errors", role: "number" },
        ]}
      >
        {models.map((m) => {
          const key = keyOf(m);
          const open = !closed.has(key);
          return (
            <tbody key={key}>
              <Tr group facts>
                <Td>
                  {/* the server and the model open their calls in the call log (the model: those of this server), as in the
                      chat's numbers */}
                  <GroupHead open={open} onToggle={(o) => toggle(key, o)} linked>
                    {m.server ? <Link href={llmCallsHref({ server: m.server })}>{m.server}</Link> : "no server recorded"} ·{" "}
                    <Link href={llmCallsHref({ server: m.server, model: m.model })}>{m.model}</Link>
                  </GroupHead>
                </Td>
                <Numbers totals={m.total} server={m.server} model={m.model} />
              </Tr>
              <GroupRows open={open}>
                {m.purposes.map((p) => (
                  <Tr key={p.purpose}>
                    <Td>{purposeLabel(p.purpose)}</Td>
                    <Numbers totals={p} server={m.server} model={m.model} purpose={p.purpose} />
                  </Tr>
                ))}
              </GroupRows>
            </tbody>
          );
        })}
      </Table>
    </Panel>
  );
}

/** The number cells of a row: its calls and errors link to them in the call log (which may hold fewer: it can be switched
 *  off, and it is trimmed, while these totals are not), by server, model and purpose, so a model two servers serve opens the
 *  calls of one. Calls from before servers were recorded have none (an empty server): their link names the model only. */
function Numbers({ totals: t, server, model, purpose }: { totals: UsageTotals; server: string; model: string; purpose?: string }) {
  const calls = llmCallsHref({ server, model, purpose });
  return (
    <>
      <Td nowrap right>
        <Link href={calls}>{n(t.calls)}</Link>
      </Td>
      <Td nowrap right>{t.counted_calls ? `${n(t.prompt_tokens)} → ${n(t.completion_tokens)}` : "—"}</Td>
      <Td nowrap right>{t.counted_calls ? n(t.reasoning_tokens) : "—"}</Td>
      <Td nowrap right>{t.cache_pct == null ? "—" : `${t.cache_pct} %`}</Td>
      <Td nowrap right>{t.tokens_per_s == null ? "—" : String(t.tokens_per_s)}</Td>
      <Td nowrap right>{millis(t.ttft_ms)}</Td>
      <Td nowrap right tone={t.errors ? "crit" : undefined}>
        {t.errors ? <Link href={llmCallsHref({ server, model, purpose, status: "error" })}>{n(t.errors)}</Link> : "0"}
      </Td>
    </>
  );
}

/** A chart of tokens per second, hour by hour, for each server and model that finished a call in the period. */
function Speed({ models, speed }: { models: ModelUsage[]; speed: Schemas["SpeedPoint"][] }) {
  const lines = models
    .map((m) => ({
      m,
      points: speed.filter((p) => p.server === m.server && p.model === m.model && p.tokens_per_s != null).map((p): MetricPoint => [p.hour, p.tokens_per_s as number]),
    }))
    .filter((l) => l.points.length > 0);
  return (
    <Panel title="Speed" meta="reply tokens per second, hour by hour">
      {lines.length === 0 ? (
        <Meta>No call finished with a first token in this period.</Meta>
      ) : (
        <Overview fill>
          {lines.map(({ m, points }) => (
            <Pad key={keyOf(m)}>
              <MetricChart label={nameOf(m)} unit="tok/s" points={points} />
            </Pad>
          ))}
        </Overview>
      )}
    </Panel>
  );
}
