import { useState } from "react";
import { api, type Schemas } from "../api";
import { ago, seconds } from "../fmt";
import { errorText } from "../jobs";
import {
  Actions,
  Button,
  Checkbox,
  Chip,
  Code,
  Confirm,
  Empty,
  ErrorText,
  Field,
  Fold,
  IconButton,
  KeyValue,
  Labeled,
  LinkButton,
  List,
  ListItem,
  Meta,
  Notice,
  PageHeader,
  Pad,
  Pane,
  Panel,
  Panes,
  SaveBar,
  Segmented,
  Stack,
  Status,
  Table,
  Td,
  TestLine,
  Text,
  TitleLink,
  Tr,
  type Tone,
} from "../kit";
import { useStream } from "../live";
import { useMatchMedia, useNow, usePoll } from "../ui";

/* Which models fit which job. The owner picks models from the backends the app already uses, the benchmark plays the same
   scenarios against a made-up server with each of them in turn, and the page shows per model a score per category, its
   speed and whether it fits as the main model, the worker or the decision model, with the reason. While a run goes,
   everything else in the app is locked (see the notice on every page).
     #/benchmarks                 the list of runs, and the form for a new one (a phone shows the list only)
     #/benchmarks/new             the form for a new run
     #/benchmarks/<run>           a run: verdicts, scores and speed of its models
     #/benchmarks/<run>/<model>   one model: every scenario with its checks, the judge's rating and the transcript */

type Setup = Schemas["Setup"];
type RunT = Schemas["Run"];
type RunList = Schemas["RunList"];
type ModelRun = Schemas["ModelRun"];
type ModelDetail = Schemas["ModelDetail"];
type BackendList = Schemas["BackendList"];
type Pick = Schemas["Pick"];
type Played = Schemas["Pick"]["role"];

/** How a picked model is played: a chat model plays the chat, job and summary scenarios (the judge rates its dialogs), a
 *  decision model plays the small calls the app makes with it (which domains a request needs, read-only or write for a
 *  command, sorting tools) and nothing else. */
const PLAYED: { value: Played; label: string }[] = [
  { value: "chat", label: "chat model" },
  { value: "decision", label: "decision model" },
];
const playedLabel = (role: Played) => PLAYED.find((p) => p.value === role)?.label ?? role;
const roleLabel = (id: string) => id.replace("_", " ");

/** Below this width the page shows the list or the open run, not both (the width where the panes stand under each other). */
const ONE_PANE = "(max-width: 760px)";

const runHref = (run: number, model?: number) => `#/benchmarks/${run}${model === undefined ? "" : `/${model}`}`;

const RUN_TONE: Record<RunT["status"], Tone> = { running: "info", done: "ok", stopped: "warn", interrupted: "warn", error: "crit" };
const MODEL_TONE: Record<ModelRun["status"], Tone> = { queued: "off", running: "info", judging: "info", done: "ok", failed: "crit", stopped: "warn" };
const RUNNING: ModelRun["status"][] = ["running", "judging"];

function ModelStatus({ model }: { model: ModelRun }) {
  return (
    <Status tone={MODEL_TONE[model.status]} hollow={model.status === "queued"} blink={RUNNING.includes(model.status)}>
      {model.status}
    </Status>
  );
}

const numberOrDash = (n: number | null | undefined, unit: string, digits = 0) => (n === null || n === undefined ? "—" : `${n.toFixed(digits)} ${unit}`);

export function BenchmarksPage({ params }: { params: string[] }) {
  const [rawRun, rawModel] = params;
  const creating = rawRun === "new";
  const runId = /^\d+$/.test(rawRun ?? "") ? Number(rawRun) : null;
  const modelId = /^\d+$/.test(rawModel ?? "") ? Number(rawModel) : null;
  const setup = usePoll(() => api.get<Setup>("/api/benchmarks/setup"), 60_000);
  const runs = usePoll(() => api.get<RunList>("/api/benchmarks/runs"), 60_000);
  useStream(["benchmark"], () => {
    setup.reload();
    runs.reload();
  });
  const now = useNow(30_000);
  const onePane = useMatchMedia(ONE_PANE);

  if (!setup.data || !runs.data) {
    return (
      <>
        <PageHeader title="Benchmarks" />
        {setup.error || runs.error ? <ErrorText>{setup.error ?? runs.error}</ErrorText> : <Meta>Loading…</Meta>}
      </>
    );
  }

  const open = runId === null ? null : (runs.data.items.find((r) => r.id === runId) ?? null);
  const detailOnly = onePane && (runId !== null || creating);
  const reload = () => {
    setup.reload();
    runs.reload();
  };

  return (
    <>
      <PageHeader
        title="Benchmarks"
        note="Every picked model plays the same scenarios on an invented server, one after another."
        back={detailOnly ? { label: runId !== null && modelId !== null ? `run #${runId}` : "all runs", href: runId !== null && modelId !== null ? runHref(runId) : "#/benchmarks" } : undefined}
      />
      {(setup.error || runs.error) && <ErrorText>{setup.error ?? runs.error}</ErrorText>}
      <Panes stack>
        {!detailOnly && (
          <Pane side="wide" label="Runs" title="Runs" meta={String(runs.data.items.length)}>
            <List label="Runs">
              <ListItem href="#/benchmarks/new" icon="add" selected={runId === null} title="New run" meta="pick models and start" />
              {runs.data.items.map((r) => (
                <ListItem
                  key={r.id}
                  href={runHref(r.id)}
                  selected={r.id === runId}
                  title={`Run #${r.id}`}
                  meta={`${r.models.length} model${r.models.length === 1 ? "" : "s"} · ${ago(r.started_at, now)}`}
                  trailing={r.status}
                />
              ))}
            </List>
          </Pane>
        )}
        {runId === null ? (
          onePane && !creating ? null : <NewRun setup={setup.data} />
        ) : !open ? (
          <Pane label="Run" bare>
            <Empty>No such run.</Empty>
          </Pane>
        ) : modelId === null ? (
          <RunView key={open.id} run={open} setup={setup.data} now={now} onChanged={reload} />
        ) : (
          <ModelView key={modelId} run={open} modelId={modelId} setup={setup.data} />
        )}
      </Panes>
    </>
  );
}

// ---- a new run -------------------------------------------------------------------------------------------------------------

/** The form of a run: the judge it will use (set in Settings), the models picked from the backends in the order they
 *  were picked, and the table that says how a model is rated. */
function NewRun({ setup }: { setup: Setup }) {
  const backends = usePoll(() => api.get<BackendList>("/api/benchmarks/backends"), 300_000);
  const [picked, setPicked] = useState<Pick[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noJudge = setup.judge_model === "";
  const running = setup.running_run_id !== null;
  const needsJudge = noJudge && picked.some((p) => p.role === "chat");

  const same = (a: Pick, b: Pick) => a.base_url === b.base_url && a.model === b.model;
  const has = (p: Pick) => picked.some((x) => same(x, p));
  const toggle = (p: Pick, on: boolean) => setPicked(on ? [...picked, p] : picked.filter((x) => !same(x, p)));
  const play = (p: Pick, role: Played) => setPicked(picked.map((x) => (same(x, p) ? { ...x, role } : x)));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const run = await api.post<RunT>("/api/benchmarks/runs", { models: picked });
      location.hash = runHref(run.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Pane
      label="New run"
      title="New run"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
      foot={
        <SaveBar>
          <Button variant="primary" icon="run" type="submit" disabled={busy || needsJudge || running || picked.length === 0}>
            start run
          </Button>
          {picked.length > 0 && <Meta>{picked.length === 1 ? "1 model" : `${picked.length} models`}</Meta>}
        </SaveBar>
      }
    >
      <Pad>
        {running && (
          <Notice tone="warn" title="A run is in progress" action={<LinkButton href={runHref(setup.running_run_id!)}>open it</LinkButton>}>
            Only one run goes at a time.
          </Notice>
        )}
        {noJudge ? (
          <Notice tone="warn" title="No judge model" action={<LinkButton href="#/settings/benchmark">open settings</LinkButton>}>
            The judge rates how good the answers of the dialogs are. Pick one in Settings → Benchmarks before a run with a chat model can start; a run of
            decision models alone needs none.
          </Notice>
        ) : (
          <KeyValue
            items={[
              ["judge model", <TitleLink key="j" href="#/settings/benchmark" mono>{setup.judge_model}</TitleLink>],
              ["pass score", `${setup.pass_score} of 100 (set in Settings → Benchmarks)`],
            ]}
          />
        )}
        {backends.error && <ErrorText>{backends.error}</ErrorText>}
        {!backends.data && !backends.error && <Meta>Asking the backends for their models…</Meta>}
        {backends.data?.items.map((b) => (
          <Field key={b.base_url} label={`${b.base_url} · ${b.used_by.join(", ")}`} group>
            {b.error ? <ErrorText>{`Could not list the models: ${b.error}`}</ErrorText> : b.models.length === 0 ? <Meta>No models.</Meta> : null}
            {b.models.map((m) => (
              <Checkbox key={m} label={m} checked={has({ base_url: b.base_url, model: m, role: "chat" })} onChange={(on) => toggle({ base_url: b.base_url, model: m, role: "chat" }, on)} />
            ))}
          </Field>
        ))}
        {picked.length > 0 && (
          <Labeled label="run order and role">
            <Stack gap={2}>
              {picked.map((p, i) => (
                <Actions key={`${p.base_url} ${p.model}`}>
                  <Chip label={`remove ${p.model}`} onRemove={() => toggle(p, false)}>
                    {`${i + 1} · ${p.model}`}
                  </Chip>
                  <Segmented label={`how ${p.model} is played`} options={PLAYED} value={p.role} onChange={(role) => play(p, role)} />
                </Actions>
              ))}
            </Stack>
          </Labeled>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        <Fold title="How a model is rated">
          <Stack gap={2}>
            <Meta block>
              Each scenario scores 0–100 from its checks (and the judge’s rating where a dialog has one); a category is the mean of its scenarios. A model fits a
              role when every category the role needs reaches the pass score. Speed is shown but is not part of the verdict.
            </Meta>
            <Meta block>
              A model picked as a decision model plays only the decision cases, no chat, job or summary scenarios, and no judge: each case is the app’s own small
              call with fixed input, right or wrong, and a reply that cannot be used counts as wrong and is shown as invalid.
            </Meta>
            <Table stack head={["role", "what it does", "needs"]}>
              <tbody>
                {setup.roles.map((r) => (
                  <Tr key={r.id}>
                    <Td nowrap>{roleLabel(r.id)}</Td>
                    <Td wrap>{r.text}</Td>
                    <Td wrap>{r.categories.map((c) => setup.categories.find((x) => x.id === c)?.label ?? c).join(", ")}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <Table stack head={["category", "cases", "played by", "rated by"]}>
              <tbody>
                {setup.categories.map((c) => (
                  <Tr key={c.id}>
                    <Td nowrap>{c.label}</Td>
                    <Td nowrap>{c.scenarios}</Td>
                    <Td nowrap>{playedLabel(c.played_as)}</Td>
                    <Td nowrap>{c.judged ? "checks and the judge" : "checks"}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </Stack>
        </Fold>
      </Pad>
    </Pane>
  );
}

// ---- a run -----------------------------------------------------------------------------------------------------------------

function RunView({ run, setup, now, onChanged }: { run: RunT; setup: Setup; now: number; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = run.status === "running";
  const chat = run.models.filter((m) => m.role === "chat");
  const decision = run.models.filter((m) => m.role === "decision");

  const stop = async () => {
    try {
      await api.post(`/api/benchmarks/runs/${run.id}/stop`, {});
      onChanged();
    } catch (e) {
      setError(errorText(e));
    }
  };
  const remove = async () => {
    try {
      await api.del(`/api/benchmarks/runs/${run.id}`);
      location.hash = "#/benchmarks";
      onChanged();
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <Pane bare label="Run">
      <Panel
        title={`Run #${run.id}`}
        meta={`${run.status} · started ${ago(run.started_at, now)}`}
        aside={
          <Actions>
            {live ? <IconButton icon="stop" label="stop run" variant="danger" onClick={() => void stop()} /> : <IconButton icon="remove" label="delete run" variant="danger" onClick={() => setAsking(true)} />}
          </Actions>
        }
      >
        <Pad>
          <Status tone={RUN_TONE[run.status]} blink={live}>
            {run.status}
          </Status>
          <KeyValue
            items={[
              ["judge", run.judge || "—"],
              ["pass score", `${run.pass_score} of 100`],
              ["models", decision.length === 0 ? String(chat.length) : `${chat.length} chat, ${decision.length} decision`],
            ]}
          />
          {run.error && <ErrorText>{run.error}</ErrorText>}
          {error && <ErrorText>{error}</ErrorText>}
        </Pad>
      </Panel>
      {chat.length > 0 && (
        <Panel title="Verdict" meta="can this model do the job?">
          <Table stack head={["model", "status", "worker", "main", "decision"]}>
            <tbody>
              {chat.map((m) => (
                <Tr key={m.id}>
                  <Td fill>
                    <ModelCell run={run} model={m} />
                  </Td>
                  <Td nowrap minWidth="7rem">
                    <ModelStatus model={m} />
                  </Td>
                  {(["worker", "main", "decision"] as const).map((role) => (
                    <Td key={role} wrap minWidth="12rem">
                      <Fit fit={m.verdict?.[role]} />
                    </Td>
                  ))}
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      {decision.length > 0 && (
        <Panel title="Decision models" meta="do they make the small calls right?">
          <Table stack head={["model", "status", "decision model", "invalid replies"]}>
            <tbody>
              {decision.map((m) => (
                <Tr key={m.id}>
                  <Td fill>
                    <ModelCell run={run} model={m} />
                  </Td>
                  <Td nowrap minWidth="7rem">
                    <ModelStatus model={m} />
                  </Td>
                  <Td wrap minWidth="12rem">
                    <Fit fit={m.verdict?.decision_model} />
                  </Td>
                  <Td nowrap minWidth="5rem">
                    {m.invalid ?? "—"}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      <Scores title="Scores" run={run} models={chat} setup={setup} />
      <Scores title="Decision scores" run={run} models={decision} setup={setup} />
      {run.models.some((m) => m.speed) && (
        <Panel title="Speed" meta="measured on the model’s own requests">
          <Table head={["model", "tokens/s", "first token", "wall time", "requests"]} minWidth="30rem">
            <tbody>
              {run.models.map((m) => (
                <Tr key={m.id}>
                  <Td nowrap>{m.model}</Td>
                  <Td nowrap>{numberOrDash(m.speed?.tokens_per_s, "tok/s", 1)}</Td>
                  <Td nowrap>{numberOrDash(m.speed?.ttft_ms, "ms")}</Td>
                  <Td nowrap>{m.speed ? seconds(m.speed.wall_s) : "—"}</Td>
                  <Td nowrap>{m.speed?.requests ?? "—"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      {asking && (
        <Confirm title={`Delete run #${run.id}?`} confirm="delete" onConfirm={() => void remove()} onClose={() => setAsking(false)}>
          The scores, the speed and every scenario of its models are gone for good.
        </Confirm>
      )}
    </Pane>
  );
}

/** A model in a verdict table: its name (a link to its scenarios), what it is doing now, why it failed. */
function ModelCell({ run, model }: { run: RunT; model: ModelRun }) {
  return (
    <Stack gap={1}>
      <TitleLink href={runHref(run.id, model.id)} mono>
        {model.model}
      </TitleLink>
      {model.phase && <Meta>{model.phase}</Meta>}
      {model.error && <ErrorText>{model.error}</ErrorText>}
    </Stack>
  );
}

/** The score of every category the models played (0–100): green from the pass score up. */
function Scores({ title, run, models, setup }: { title: string; run: RunT; models: ModelRun[]; setup: Setup }) {
  const categories = setup.categories.filter((c) => models.some((m) => m.scores && c.id in m.scores));
  if (categories.length === 0) return null;
  return (
    <Panel title={title} meta={`0–100, the pass score is ${run.pass_score}`}>
      <Table head={["category", ...models.map((m) => m.model)]} minWidth="30rem">
        <tbody>
          {categories.map((c) => (
            <Tr key={c.id}>
              <Td nowrap>{c.label}</Td>
              {models.map((m) => {
                const score = m.scores?.[c.id];
                return (
                  <Td key={m.id} nowrap minWidth="5rem" tone={score === undefined ? undefined : score >= run.pass_score ? "ok" : "crit"}>
                    {score === undefined ? "—" : score.toFixed(0)}
                  </Td>
                );
              })}
            </Tr>
          ))}
        </tbody>
      </Table>
    </Panel>
  );
}

/** One role of a model: fits or not, and why. */
function Fit({ fit }: { fit: Schemas["Fit"] | undefined }) {
  if (!fit) return <Meta>—</Meta>;
  return (
    <Stack gap={1}>
      <Status tone={fit.fits === null ? "off" : fit.fits ? "ok" : "crit"} hollow={fit.fits === null}>
        {fit.fits === null ? "not rated" : fit.fits ? "fits" : "does not fit"}
      </Status>
      <Meta>{fit.reason}</Meta>
    </Stack>
  );
}

// ---- one model -------------------------------------------------------------------------------------------------------------

function ModelView({ run, modelId, setup }: { run: RunT; modelId: number; setup: Setup }) {
  const detail = usePoll(() => api.get<ModelDetail>(`/api/benchmarks/models/${modelId}`), 60_000, [modelId]);
  useStream(["benchmark"], detail.reload);
  const m = detail.data;
  if (!m) return <Pane label="Model" bare>{detail.error ? <ErrorText>{detail.error}</ErrorText> : <Meta>Loading…</Meta>}</Pane>;
  const label = (id: string) => setup.categories.find((c) => c.id === id)?.label ?? id;
  return (
    <Pane
      label="Model"
      title={m.model}
      meta={`run #${run.id} · ${m.status}`}
      aside={<IconButton icon="discard" label="back to the run" onClick={() => (location.hash = runHref(run.id))} />}
    >
      <Pad>
        <KeyValue
          items={[
            ["backend", m.base_url],
            ["played as", playedLabel(m.role)],
            ["status", <ModelStatus key="s" model={m} />],
            ["speed", m.speed ? `${numberOrDash(m.speed.tokens_per_s, "tok/s", 1)} · first token ${numberOrDash(m.speed.ttft_ms, "ms")} · ${seconds(m.speed.wall_s)}` : "—"],
          ]}
        />
        {m.role === "decision" && m.invalid !== null && m.invalid !== undefined && (
          <Meta block>{`${m.invalid} ${m.invalid === 1 ? "reply" : "replies"} could not be used and counted as wrong.`}</Meta>
        )}
        {m.error && <ErrorText>{m.error}</ErrorText>}
        {m.scenarios.length === 0 && <Empty>{m.role === "decision" ? "No case has finished for this model." : "No scenario has finished for this model."}</Empty>}
      </Pad>
      {m.scenarios.map((s) => (
        <Fold key={s.id} title={s.title} tag={s.score.toFixed(0)} tagTone={s.score >= run.pass_score ? "ok" : "crit"}>
          <Labeled label="category">
            <Text>{label(s.category)}</Text>
          </Labeled>
          {s.error && <ErrorText>{s.error}</ErrorText>}
          {s.checks.map((c, i) => (
            <TestLine key={i} ok={c.passed}>
              <Text>{c.label}</Text>
              {c.detail && <Meta>{` ${c.detail}`}</Meta>}
            </TestLine>
          ))}
          {s.judge && (
            <Labeled label="judge">
              <Text>{`${Math.round(s.judge.score * 100)} of 100 · ${s.judge.reason}`}</Text>
            </Labeled>
          )}
          <Labeled label="what happened">
            <Code wrap maxHeight={320}>
              {s.transcript}
            </Code>
          </Labeled>
          <Meta>{seconds(s.duration_s)}</Meta>
        </Fold>
      ))}
    </Pane>
  );
}
