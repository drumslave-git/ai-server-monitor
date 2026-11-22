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

type LevelRun = Schemas["LevelRun"];
type Level = Setup["levels"][number];

/** A level has no name in a run from before levels were recorded: it was played as configured then. */
const levelLabel = (level: LevelRun["level"]) => level ?? "as configured";

/** One row of a per-model table: a model at one of its levels (a model that has none yet gets one row with no level). */
type Row = { model: ModelRun; level: LevelRun | null; first: boolean };
const rowsOf = (models: ModelRun[]): Row[] =>
  models.flatMap((model): Row[] => (model.levels.length === 0 ? [{ model, level: null, first: true }] : model.levels.map((level, i) => ({ model, level, first: i === 0 }))));
const rowKey = (r: Row) => `${r.model.id}-${r.level?.id ?? 0}`;

const count = (n: number) => n.toLocaleString("en-US");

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
  const [levels, setLevels] = useState<Level[]>(setup.levels);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noJudge = setup.judge_model === "";
  const running = setup.running_run_id !== null;
  const needsJudge = noJudge && picked.some((p) => p.role === "chat");

  const same = (a: Pick, b: Pick) => a.base_url === b.base_url && a.model === b.model;
  const has = (p: Pick) => picked.some((x) => same(x, p));
  const toggle = (p: Pick, on: boolean) => setPicked(on ? [...picked, p] : picked.filter((x) => !same(x, p)));
  const play = (p: Pick, role: Played) => setPicked(picked.map((x) => (same(x, p) ? { ...x, role } : x)));
  // the ticked levels stay in the order the page lists them, whatever order they were ticked in
  const tick = (level: Level, on: boolean) => setLevels(setup.levels.filter((l) => (l === level ? on : levels.includes(l))));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const run = await api.post<RunT>("/api/benchmarks/runs", { models: picked, levels });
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
          <Button variant="primary" icon="run" type="submit" disabled={busy || needsJudge || running || picked.length === 0 || levels.length === 0}>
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
        <Field label="Thinking levels" group>
          {setup.levels.map((l) => (
            <Checkbox key={l} label={l} checked={levels.includes(l)} onChange={(on) => tick(l, on)} />
          ))}
          <Meta block>
            Every scenario is played at each level ticked, the model stays loaded for all of them. auto sends no reasoning effort; the others send it as
            that. A model that does not think is played once, at the first level ticked. Each level gets its own scores, speed and verdict.
          </Meta>
        </Field>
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
              ["thinking levels", run.levels ? run.levels.join(", ") : "as configured (not recorded)"],
              ["models", decision.length === 0 ? String(chat.length) : `${chat.length} chat, ${decision.length} decision`],
            ]}
          />
          {run.error && <ErrorText>{run.error}</ErrorText>}
          {error && <ErrorText>{error}</ErrorText>}
        </Pad>
      </Panel>
      {chat.length > 0 && (
        <Panel title="Verdict" meta="can this model do the job?">
          <Table stack head={["model", "status", "level", "worker", "main", "decision"]}>
            <tbody>
              {rowsOf(chat).map((r) => (
                <Tr key={rowKey(r)}>
                  <Td fill>
                    <ModelCell run={run} row={r} />
                  </Td>
                  <Td nowrap minWidth="7rem">
                    <ModelStatus model={r.model} />
                  </Td>
                  <Td nowrap>{r.level ? levelLabel(r.level.level) : "—"}</Td>
                  {(["worker", "main", "decision"] as const).map((role) => (
                    <Td key={role} wrap minWidth="12rem">
                      <Fit fit={r.level?.verdict?.[role]} />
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
          <Table stack head={["model", "status", "level", "decision model", "invalid replies"]}>
            <tbody>
              {rowsOf(decision).map((r) => (
                <Tr key={rowKey(r)}>
                  <Td fill>
                    <ModelCell run={run} row={r} />
                  </Td>
                  <Td nowrap minWidth="7rem">
                    <ModelStatus model={r.model} />
                  </Td>
                  <Td nowrap>{r.level ? levelLabel(r.level.level) : "—"}</Td>
                  <Td wrap minWidth="12rem">
                    <Fit fit={r.level?.verdict?.decision_model} />
                  </Td>
                  <Td nowrap minWidth="5rem">
                    {r.level?.invalid ?? "—"}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      )}
      <Scores title="Scores" run={run} models={chat} setup={setup} />
      <Scores title="Decision scores" run={run} models={decision} setup={setup} />
      {run.models.some((m) => m.levels.some((l) => l.summary)) && (
        <Panel title="Levels" meta="what each thinking level did, over its scenarios">
          <LevelTable run={run} models={run.models} />
        </Panel>
      )}
      {run.models.some((m) => m.levels.some((l) => l.speed)) && (
        <Panel title="Speed" meta="measured on the model’s own requests">
          <Table head={["model", "level", "tokens/s", "first token", "wall time", "requests"]} minWidth="34rem">
            <tbody>
              {rowsOf(run.models).map((r) => (
                <Tr key={rowKey(r)}>
                  <Td nowrap>{r.model.model}</Td>
                  <Td nowrap>{r.level ? levelLabel(r.level.level) : "—"}</Td>
                  <Td nowrap>{numberOrDash(r.level?.speed?.tokens_per_s, "tok/s", 1)}</Td>
                  <Td nowrap>{numberOrDash(r.level?.speed?.ttft_ms, "ms")}</Td>
                  <Td nowrap>{r.level?.speed ? seconds(r.level.speed.wall_s) : "—"}</Td>
                  <Td nowrap>{r.level?.speed?.requests ?? "—"}</Td>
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

/** A model in a verdict table: its name (a link to its scenarios); on its first row what it is doing now, why it failed,
 *  why it was played at fewer levels than ticked. */
function ModelCell({ run, row }: { run: RunT; row: Row }) {
  const { model } = row;
  return (
    <Stack gap={1}>
      <TitleLink href={runHref(run.id, model.id)} mono>
        {model.model}
      </TitleLink>
      {row.first && model.phase && <Meta>{model.phase}</Meta>}
      {row.first && model.levels_note && <Meta>{model.levels_note}</Meta>}
      {row.first && model.error && <ErrorText>{model.error}</ErrorText>}
    </Stack>
  );
}

/** What each level of the models did over its scenarios: the score, how many scenarios pass, the median time of one,
 *  the tokens written and characters of reasoning, and how many ended empty, were cut off by the output limit or failed. */
function LevelTable({ run, models }: { run: RunT; models: ModelRun[] }) {
  const several = models.length > 1; // the page of one model does not repeat its name on every row
  return (
    <Table
      head={[...(several ? ["model"] : []), "level", "score", "pass rate", "median time", "tokens out", "reasoning", "empty", "cut off", "failed"]}
      minWidth={several ? "52rem" : "44rem"}
    >
      <tbody>
        {rowsOf(models).map((r) => {
          const s = r.level?.summary;
          return (
            <Tr key={rowKey(r)}>
              {several && <Td nowrap>{r.model.model}</Td>}
              <Td nowrap>{r.level ? levelLabel(r.level.level) : "—"}</Td>
              <Td nowrap tone={s?.score == null ? undefined : s.score >= run.pass_score ? "ok" : "crit"}>
                {s?.score == null ? "—" : s.score.toFixed(0)}
              </Td>
              <Td nowrap>{numberOrDash(s?.pass_rate, "%")}</Td>
              <Td nowrap>{s?.median_s == null ? "—" : seconds(s.median_s)}</Td>
              <Td nowrap>{s ? count(s.tokens_out) : "—"}</Td>
              <Td nowrap>{s ? `${count(s.reasoning_chars)} chars` : "—"}</Td>
              <Td nowrap tone={s && s.empty > 0 ? "warn" : undefined}>{s ? s.empty : "—"}</Td>
              <Td nowrap tone={s && s.limit > 0 ? "warn" : undefined}>{s ? s.limit : "—"}</Td>
              <Td nowrap tone={s && s.failed > 0 ? "crit" : undefined}>{s ? s.failed : "—"}</Td>
            </Tr>
          );
        })}
      </tbody>
    </Table>
  );
}

/** The score of every category the models played at each level (0–100): green from the pass score up. */
function Scores({ title, run, models, setup }: { title: string; run: RunT; models: ModelRun[]; setup: Setup }) {
  const columns = rowsOf(models).filter((r) => r.level?.scores);
  const categories = setup.categories.filter((c) => columns.some((r) => r.level?.scores && c.id in r.level.scores));
  if (categories.length === 0) return null;
  const name = (r: Row) => (r.level?.level ? `${r.model.model} · ${r.level.level}` : r.model.model);
  return (
    <Panel title={title} meta={`0–100, the pass score is ${run.pass_score}`}>
      <Table head={["category", ...columns.map(name)]} minWidth="30rem">
        <tbody>
          {categories.map((c) => (
            <Tr key={c.id}>
              <Td nowrap>{c.label}</Td>
              {columns.map((r) => {
                const score = r.level?.scores?.[c.id];
                return (
                  <Td key={rowKey(r)} nowrap minWidth="5rem" tone={score === undefined ? undefined : score >= run.pass_score ? "ok" : "crit"}>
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
  // the scenarios under the level they were played at, in the order of the model's levels
  const groups: [LevelRun["level"], ModelDetail["scenarios"]][] = [];
  for (const level of [...m.levels.map((l) => l.level), null]) {
    if (groups.some(([g]) => g === level)) continue;
    const scenarios = m.scenarios.filter((s) => (s.level ?? null) === level);
    if (scenarios.length > 0) groups.push([level ?? null, scenarios]);
  }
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
            ["thinking levels", m.levels.length === 0 ? "—" : m.levels.map((l) => levelLabel(l.level)).join(", ")],
          ]}
        />
        {m.levels_note && <Meta block>{m.levels_note}</Meta>}
        {m.error && <ErrorText>{m.error}</ErrorText>}
        {m.levels.some((l) => l.summary) && <LevelTable run={run} models={[m]} />}
        {m.levels.map(
          (l) =>
            l.invalid !== null &&
            l.invalid !== undefined && (
              <Meta key={l.id} block>{`${m.levels.length > 1 ? `${levelLabel(l.level)}: ` : ""}${l.invalid} ${l.invalid === 1 ? "reply" : "replies"} could not be used and counted as wrong.`}</Meta>
            ),
        )}
        {m.scenarios.length === 0 && <Empty>{m.role === "decision" ? "No case has finished for this model." : "No scenario has finished for this model."}</Empty>}
      </Pad>
      {groups.map(([level, scenarios]) => (
        <section key={level ?? "none"} aria-label={`played at ${levelLabel(level)}`}>
          {groups.length > 1 && (
            <Pad>
              <Meta block>{`played at ${levelLabel(level)}`}</Meta>
            </Pad>
          )}
          {scenarios.map((s) => (
            <ScenarioFold key={s.id} run={run} s={s} category={label(s.category)} />
          ))}
        </section>
      ))}
    </Pane>
  );
}

/** One scenario of a model at one level: its checks, the judge's rating, how the answer ended and what happened. */
function ScenarioFold({ run, s, category }: { run: RunT; s: ModelDetail["scenarios"][number]; category: string }) {
  return (
    <Fold title={s.title} tag={s.score.toFixed(0)} tagTone={s.score >= run.pass_score ? "ok" : "crit"}>
      <Labeled label="category">
        <Text>{category}</Text>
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
      {s.answer_issue && <ErrorText>{s.answer_issue === "limit" ? "The answer was cut off by the output limit." : "The model answered with nothing."}</ErrorText>}
      <Labeled label="what happened">
        <Code wrap maxHeight={320}>
          {s.transcript}
        </Code>
      </Labeled>
      <Meta>
        {[
          seconds(s.duration_s),
          s.tokens_out == null ? null : `${count(s.tokens_out)} tokens out`,
          s.reasoning_chars == null ? null : `${count(s.reasoning_chars)} chars of reasoning`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Meta>
    </Fold>
  );
}
