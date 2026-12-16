import { createContext, Fragment, useContext, useState, type ReactNode } from "react";
import { api, ApiError, type Schemas } from "../api";
import { ago, bytes, plural, seconds } from "../fmt";
import { ActiveFilters, type ActiveFilter } from "../components/ActiveFilters";
import { errorText } from "../jobs";
import { useUrlFilters, withQuery } from "../route";
import {
  Actions,
  Address,
  Button,
  Checkbox,
  Chip,
  Code,
  Cols,
  Confirm,
  Empty,
  EntityLink,
  ErrorText,
  Field,
  Fold,
  FormGroup,
  FormGroups,
  FormWide,
  GroupHead,
  GroupRows,
  IconButton,
  Inline,
  Input,
  KeyValue,
  Labeled,
  Link,
  LinkButton,
  Meta,
  Notice,
  PageHeader,
  Pad,
  Pane,
  Panel,
  PanelLane,
  PanelLanes,
  Parts,
  Segmented,
  Stack,
  Status,
  Table,
  Td,
  TestLine,
  Text,
  TitleLink,
  Toolbar,
  Tr,
  type TableColumn,
  type Tone,
} from "../kit";
import { useStream } from "../live";
import { chartPictures, HardwareCharts } from "./HardwareCharts";
import { useMatchMedia, useNow, usePoll } from "../ui";

/* Which models fit which job. The owner picks models from the backends the app already uses, the benchmark plays the same
   scenarios against a made-up server with each of them in turn, and the page shows per model a score per category, its
   speed and whether it fits as the main model, the worker or the one that files change requests, with the reason. A run of a
   server whose switch "pause the app during benchmarks" is on pauses the app while it goes (see the notice on every page).
     #/benchmarks                 the list of runs, and the form for a new one (a phone shows the list only)
     #/benchmarks/new             the form for a new run
     #/benchmarks/<run>           a run: verdicts, scores and speed of its models
     #/benchmarks/<run>/<model>   one model: every scenario with its checks, the judge's rating and the transcript
     #/benchmarks/compare          tick the stored results to compare (the newest of a model, or an older one)
     #/benchmarks/compare/<a>,<b>  those results (model ids) side by side, a column to each at each level
   Every scenario is played several times (attempts): the numbers shown are the median over the attempts with the lowest and
   highest in brackets, and a scenario opens into its attempts. */

type Setup = Schemas["Setup"];
type RunT = Schemas["Run"];
type RunList = Schemas["RunList"];
type ModelRun = Schemas["ModelRun"];
type ModelDetail = Schemas["ModelDetail"];
type BackendList = Schemas["BackendList"];
type Pick = Schemas["Pick"];
type Comparison = Schemas["Comparison"];
type StoredResult = Schemas["StoredResult"];
type ResultList = Schemas["ResultList"];
type Result = Schemas["Result"];
type Played = Schemas["Pick"]["role"];
type Reading = Schemas["Reading"];
type ModelFacts = Schemas["ModelFacts"];
type HardwareSeries = Schemas["HardwareSeries"];

/** How a picked model is played: a chat model plays the chat, job and summary scenarios (the judge rates its dialogs), a
 *  decision model plays the small calls the app makes with it (which domains a request needs, read-only or write for a
 *  command, sorting tools) and nothing else. */
const PLAYED: { value: Played; label: string }[] = [
  { value: "chat", label: "chat model" },
  { value: "decision", label: "decision model" },
];
const playedLabel = (role: Played) => PLAYED.find((p) => p.value === role)?.label ?? role;
/** How a role is named: the id `decision` is the chat role that files change requests (the decision model has its own id). */
const ROLE_LABELS: Record<string, string> = { decision: "change filing", decision_model: "decision model" };
const roleLabel = (id: string) => ROLE_LABELS[id] ?? id;

/** Below this width the page shows the list or the open run, not both (the width where the panes stand under each other). */
const ONE_PANE = "(max-width: 760px)";

/** A run, a model of it, or a model with the filters its page takes: `?level=` shows one thinking level, `?scenario=` one scenario. */
const runHref = (run: number, model?: number, filters?: { level?: string | null; scenario?: string }) =>
  withQuery(`#/benchmarks/${run}${model === undefined ? "" : `/${model}`}`, filters ?? {});

/** The filters of a model's page, in the address (`#/benchmarks/3/12?level=high`): its data is all loaded, so they are applied here. */
const MODEL_FILTERS = ["level", "scenario"] as const;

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

const numberOrDash = (n: number | null | undefined, unit: string, digits = 0): ReactNode => (n === null || n === undefined ? "—" : together(`${n.toFixed(digits)} ${unit}`));

/** A speed with its lowest and highest over the attempts: "42.5 (38.0–47.1) tok/s" (`ranged`). */
const speedText = (n: number | null | undefined, range: number[] | null | undefined, unit: string, digits = 0): ReactNode =>
  n === null || n === undefined
    ? "—"
    : range
      ? ranged(n.toFixed(digits), `(${range[0].toFixed(digits)}–${range[1].toFixed(digits)})`, unit)
      : together(`${n.toFixed(digits)} ${unit}`);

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

/** A score as the server keeps it and its verdicts word it (`score.fit`: 91.7, 84): one decimal where it has one, none where
 *  it is whole. A score cut to a whole number disagreed with its verdict ("weakest Tool calls 91.7" beside 92), and a 79.6
 *  showed as 80 marked under a pass score of 80. */
export const scoreText = (n: number) => String(Math.round(n * 10) / 10);

/** "75 (55–95)": a score with the lowest and highest it had over the attempts; the range is left out where there was one attempt. */
const withRange = (text: string, range: number[] | null | undefined, format: (n: number) => string = scoreText): ReactNode =>
  range ? ranged(text, `(${format(range[0])}–${format(range[1])})`) : together(text);
const timeRange = (median: number, range: number[] | null | undefined) => withRange(seconds(median), range, seconds);

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** A number at one decimal exactly as Python's `round(x, 1)` gives it, the way the server rounds a scenario's median
 *  (`score.scenario_stats`). Both round the exact binary value, as toFixed does: 72.35 is held as 72.3499… and gives 72.3. They
 *  part only on an exact tie, which Python takes to the even tenth and toFixed up: 72.25 gives 72.2, not 72.3. A binary number
 *  is a tie at one decimal only at k + 1/4 and k + 3/4, where x * 4 and x * 10 are exact. */
const roundAsServer = (x: number) => {
  if (!Number.isInteger(x * 4) || Number.isInteger(x * 2)) return Number(x.toFixed(1));
  const low = Math.floor(x * 10);
  return (low % 2 === 0 ? low : low + 1) / 10;
};

/** How many times each scenario was played: a run from before repeats was played once. */
const attemptsOf = (run: RunT) => run.attempts ?? 1;

const COMPARE = "compare";
/** The code of the server's refusal of results with no scenario in common. */
const NOTHING_SHARED = "NOTHING_SHARED";
const compareHref = (results?: number[]) => `#/benchmarks/${COMPARE}${results && results.length > 0 ? `/${results.join(",")}` : ""}`;

/** What the page's parts read of the setup without being handed it: the names of the servers of Settings → LLM servers (a
 *  result of one that is gone has no link). */
const SetupContext = createContext<Setup | null>(null);

export function BenchmarksPage({ params }: { params: string[] }) {
  const [rawRun, rawModel] = params;
  const [filters, setFilters] = useUrlFilters(MODEL_FILTERS);
  const creating = rawRun === "new";
  const comparing = rawRun === COMPARE;
  const compared = comparing && rawModel ? rawModel.split(",").filter((x) => /^\d+$/.test(x)).map(Number) : [];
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
        {setup.error || runs.error ? <ErrorText>{setup.error ?? runs.error}</ErrorText> : <Text>Loading…</Text>}
      </>
    );
  }

  const open = runId === null ? null : (runs.data.items.find((r) => r.id === runId) ?? null);
  const detailOnly = onePane && runId !== null;
  const onModel = runId !== null && modelId !== null && Boolean(open);
  const active: ActiveFilter[] = onModel
    ? [
        filters.level && { label: "level", value: filters.level, onClear: () => setFilters({ level: "" }) },
        filters.scenario && { label: "scenario", value: filters.scenario, onClear: () => setFilters({ scenario: "" }) },
      ].filter((x): x is ActiveFilter => Boolean(x))
    : [];
  const reload = () => {
    setup.reload();
    runs.reload();
  };

  return (
    <SetupContext.Provider value={setup.data}>
      <PageHeader
        title="Benchmarks"
        note="Every picked model plays the same scenarios on an invented server, one after another."
        tools={active.length > 0 ? <Toolbar><ActiveFilters items={active} /></Toolbar> : undefined}
        fold="filters"
        active={active.length}
        back={creating || comparing || runId !== null ? { label: "all runs", href: "#/benchmarks" } : undefined}
      >
        {/* the same two buttons on every page of the benchmarks, and the same way back */}
        <LinkButton variant="primary" icon="add" href="#/benchmarks/new">
          new run
        </LinkButton>
        <LinkButton icon="test" href={compareHref()}>
          compare results
        </LinkButton>
      </PageHeader>
      {(setup.error || runs.error) && <ErrorText>{setup.error ?? runs.error}</ErrorText>}
      {creating ? (
        <NewRun setup={setup.data} />
      ) : comparing ? (
        // the comparison: its tables share the width of main, a column to each result at each level (`Table fit`); picking is a list
        <Cols from="l">{compared.length > 0 ? <CompareView ids={compared} setup={setup.data} /> : <ResultPick now={now} />}</Cols>
      ) : (
        // the table of runs; with a run chosen its results (or one model's page) are the lead and the runs stand beside them in
        // the assist column, with the run's setup under them. Source order is reading order: the results come first where the
        // columns stand under each other.
        <Cols from="l">
          {runId === null ? (
            <Pane bare label="Runs">
              <RunsTable runs={runs.data.items} runId={null} now={now} />
            </Pane>
          ) : !open ? (
            <Pane bare label="Run">
              <Empty>No such run.</Empty>
            </Pane>
          ) : modelId === null ? (
            <RunResults key={open.id} run={open} setup={setup.data} now={now} />
          ) : (
            <ModelView key={modelId} run={open} modelId={modelId} setup={setup.data} filters={filters} />
          )}
          {runId !== null && (!detailOnly || (open && modelId === null)) && (
            <Pane assist bare label={detailOnly ? "Setup" : "Runs"}>
              {!detailOnly && <RunsTable runs={runs.data.items} runId={runId} now={now} />}
              {open && modelId === null && <RunSetup run={open} onChanged={reload} />}
            </Pane>
          )}
        </Cols>
      )}
    </SetupContext.Provider>
  );
}

/** The runs, newest first as the server gives them: run, status, start, and the names of the models it played as the row's
 *  one text column (it takes the rest of the row and wraps). It is the same table wherever it stands: the page's column, or
 *  beside a run's results in the assist column, which has the room for its cells on one line where the results keep at
 *  least as much (--assist-table), else its share; there it does not stack, so a narrower place keeps it a table, two lines
 *  a row (the names under the run, its status and its start). The chosen run is marked. */
function RunsTable({ runs, runId, now }: { runs: RunT[]; runId: number | null; now: number }) {
  return (
    <Panel title="Runs" meta={plural(runs.length, "run")}>
      {runs.length === 0 ? (
        <Empty>No runs yet.</Empty>
      ) : (
        <Table stack={runId === null} head={[{ label: "run", name: true }, { label: "status", role: "status" }, { label: "started", role: "time" }, "models"]}>
          <tbody>
            {runs.map((r) => (
              <Tr key={r.id} selected={r.id === runId}>
                <Td nowrap>
                  <EntityLink kind="run" href={runHref(r.id)}>{`Run #${r.id}`}</EntityLink>
                </Td>
                <Td nowrap>
                  <Status tone={RUN_TONE[r.status]} blink={r.status === "running"}>
                    {r.status}
                  </Status>
                </Td>
                <Td nowrap>
                  <Text nowrap>{ago(r.started_at, now)}</Text>
                </Td>
                <Td fill>
                  {/* a name stays whole: the line breaks between the names, never inside one */}
                  {r.models.map((m, i) => (
                    <Fragment key={m.id}>
                      {i > 0 && " "}
                      <Text kind="data" nowrap>
                        {m.model}
                        {i < r.models.length - 1 && ","}
                      </Text>
                    </Fragment>
                  ))}
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

// ---- a new run -------------------------------------------------------------------------------------------------------------

/** The form of a run: the judge it will use (set in Settings), the models picked from the backends in the order they
 *  were picked, and the table that says how a model is rated. */
function NewRun({ setup }: { setup: Setup }) {
  const backends = usePoll(() => api.get<BackendList>("/api/benchmarks/backends"), 300_000);
  const [picked, setPicked] = useState<Pick[]>([]);
  const [levels, setLevels] = useState<Level[]>(setup.levels);
  const [attempts, setAttempts] = useState(String(setup.default_attempts));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const noJudge = !setup.judge_ready; // no judge picked, or a pick whose server or model is no longer in Settings
  const running = setup.running_run_id !== null;
  const needsJudge = noJudge && picked.some((p) => p.role === "chat");
  const sizeOk = (p: Pick) => p.role !== "chat" || (p.context_size ?? 0) >= 1;
  const sizesOk = picked.every(sizeOk);
  const attemptsOk = /^\d+$/.test(attempts) && Number(attempts) >= 1 && Number(attempts) <= setup.max_attempts;

  // one row per model of every backend (a backend that could not list its models or has none is told apart under the table)
  const models = (backends.data?.items ?? []).flatMap((b) => (b.error ? [] : b.models.map((m) => ({ b, m }))));

  // the servers of the picked models that pause the app while a run goes: one is enough (the server decides it again at the start)
  const pausing = [...new Set(picked.map((p) => p.server))].filter((s) => backends.data?.items.some((b) => b.server === s && b.pause_during_benchmarks));
  const pauses = pausing.length > 0;

  const same = (a: Pick, b: Pick) => a.server === b.server && a.model === b.model;
  const has = (p: Pick) => picked.some((x) => same(x, p));
  const toggle = (p: Pick, on: boolean) => setPicked(on ? [...picked, p] : picked.filter((x) => !same(x, p)));
  const size = (p: Pick, value: string) => setPicked(picked.map((x) => (same(x, p) ? { ...x, context_size: /^\d+$/.test(value) ? Number(value) : null } : x)));
  const play = (p: Pick, role: Played) => setPicked(picked.map((x) => (same(x, p) ? { ...x, role } : x)));
  // the ticked levels stay in the order the page lists them, whatever order they were ticked in
  const tick = (level: Level, on: boolean) => setLevels(setup.levels.filter((l) => (l === level ? on : levels.includes(l))));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const run = await api.post<RunT>("/api/benchmarks/runs", { models: picked, levels, attempts: Number(attempts) });
      location.hash = runHref(run.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // The Section-form layout: the form takes the room, how a model is rated is the assist column beside it from XL, where
  // the assist has the 640px its tables need to stand as tables (narrower it stood them as blocks); under XL it stands
  // under the form, as wide. Across the form's whole width at 3440px its tables ended at a fifth of it. The start button
  // stands in the form (under its fields), not in a foot over the pane, so the whole form scrolls into view.
  return (
    <Cols from="xl">
      <Pane
        label="New run"
        title="New run"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <Pad>
          {running && (
            <Notice tone="warn" title="A run is in progress" action={<LinkButton href={runHref(setup.running_run_id!)}>open it</LinkButton>}>
              Only one run goes at a time.
            </Notice>
          )}
          {noJudge ? (
            <Notice tone="warn" title={setup.judge_model === "" ? "No judge model" : "The judge is not available"} action={<LinkButton href="#/settings/benchmark">open settings</LinkButton>}>
              The judge rates how good the answers of the dialogs are. Pick one in Settings → Benchmarks before a run with a chat model can start; a run of
              decision models alone needs none.
            </Notice>
          ) : (
            <KeyValue
              items={[
                [
                  "judge",
                  <Parts key="j">
                    <TitleLink href={`#/settings/servers/${encodeURIComponent(setup.judge_server)}`} mono>{setup.judge_server}</TitleLink>
                    <TitleLink href="#/settings/benchmark" mono>{setup.judge_model}</TitleLink>
                  </Parts>,
                ],
                // the pass score links to where it is set, as the judge does (a help "(set in Settings → Benchmarks)" broke in two
                // in a phone's column of values)
                ["pass score", <TitleLink key="p" href="#/settings/benchmark">{`${setup.pass_score} of 100`}</TitleLink>],
              ]}
            />
          )}
          <FormGroups>
            <FormGroup title="Models">
              {/* (no empty row once the models are listed: it would open a gap under the group's title) */}
              {backends.error && (
                <FormWide>
                  <ErrorText>{backends.error}</ErrorText>
                </FormWide>
              )}
              {!backends.data && !backends.error && (
                <FormWide>
                  <Text>Asking the backends for their models…</Text>
                </FormWide>
              )}
              {backends.data && models.length > 0 && (
                <FormWide>
                  {/* who uses a backend is a fact, a short list of roles, not a text that takes the rest of the row: as the
                      text it kept 20rem beside the facts and at 768 went onto a line of its own; as a fact it wraps between
                      its words on the model's line */}
                  <Table stack head={[{ label: "model", role: "source", line: true }, { label: "server", line: true }, { label: "during a run", line: true }, { label: "used by", line: true }]}>
                    <tbody>
                      {models.map(({ b, m }) => (
                        <Tr key={`${b.base_url} ${m}`}>
                          <Td nowrap>
                            {/* a model the server list gives a context size starts with it (Settings → LLM servers) */}
                            <Checkbox label={m} checked={has({ server: b.server, model: m, role: "chat" })} onChange={(on) => toggle({ server: b.server, model: m, role: "chat", ...(b.context_sizes?.[m] ? { context_size: b.context_sizes[m] } : {}) }, on)} />
                          </Td>
                          <Td nowrap>
                            {/* the server by its name, a link to it in Settings, where its address is: beside "during a run" the
                                name and the address no longer stood on one line in the form's width at 1920 */}
                            <TitleLink href={`#/settings/servers/${encodeURIComponent(b.server)}`} mono>{b.server}</TitleLink>
                          </Td>
                          <Td nowrap>
                            {/* the server's switch "pause the app during benchmarks", where it is set */}
                            <TitleLink href={`#/settings/servers/${encodeURIComponent(b.server)}`}>{b.pause_during_benchmarks ? "pauses the app" : "app goes on"}</TitleLink>
                          </Td>
                          <Td>{b.used_by.join(", ")}</Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </FormWide>
              )}
              {backends.data?.items
                .filter((b) => b.error || b.models.length === 0)
                .map((b) => (
                  <FormWide key={b.base_url}>
                    <Labeled label={<Parts>{b.server}<Address>{b.base_url}</Address>{b.used_by.join(", ")}</Parts>}>
                      {b.error ? <ErrorText>{`Could not list the models: ${b.error}`}</ErrorText> : <Text>No models.</Text>}
                    </Labeled>
                  </FormWide>
                ))}
            </FormGroup>
            {picked.length > 0 && (
              <FormGroup title="Run order and role">
                <FormWide>
                  <Stack gap={2}>
                      {picked.map((p, i) => (
                        <Actions key={`${p.server} ${p.model}`}>
                          <Chip label={`remove ${p.model}`} onRemove={() => toggle(p, false)}>
                            {`${i + 1} · ${p.model}`}
                          </Chip>
                          <Segmented label={`how ${p.model} is played`} options={PLAYED} value={p.role} onChange={(role) => play(p, role)} />
                          {p.role === "chat" && (
                            // the label stays once a size is typed, and the refusal stands under the input it is about at every width
                            <Field label="context size (tokens)" error={sizeOk(p) ? undefined : "Required"}>
                              <Input
                                type="number"
                                min={1}
                                step={1}
                                aria-label={`context size of ${p.model}`}
                                value={p.context_size ?? ""}
                                onChange={(e) => size(p, e.target.value)}
                                invalid={!sizeOk(p)}
                              />
                            </Field>
                          )}
                        </Actions>
                      ))}
                  </Stack>
                </FormWide>
                <FormWide>
                  <Text block>
                    {pauses
                      ? `The app is paused while this run goes (${pausing.join(", ")} ${pausing.length === 1 ? "has" : "have"} “pause the app during benchmarks” on): the LLM is paused, so scheduled summaries do not run, and the machine’s hardware is recorded for each level.`
                      : "The app goes on while this run goes: none of its servers has “pause the app during benchmarks” on, so the LLM is not paused and no hardware is recorded."}
                  </Text>
                </FormWide>
              </FormGroup>
            )}
            <FormGroup
              title="Levels and attempts"
              actions={
                <>
                  <Button variant="primary" icon="run" type="submit" disabled={busy || needsJudge || running || picked.length === 0 || !sizesOk || levels.length === 0 || !attemptsOk}>
                    start run
                  </Button>
                  <Meta>{picked.length === 0 ? "pick a model first" : picked.length === 1 ? "1 model" : `${picked.length} models`}</Meta>
                </>
              }
            >
              <FormWide>
                <Field
                  label="Thinking levels"
                  group
                  help="Every scenario is played at each level ticked, the model is not unloaded between them. auto sends no reasoning effort; the others send it as that. Each level gets its own scores, speed and verdict."
                >
                  <Inline>
                    {setup.levels.map((l) => (
                      <Checkbox key={l} label={l} checked={levels.includes(l)} onChange={(on) => tick(l, on)} />
                    ))}
                  </Inline>
                </Field>
              </FormWide>
              {/* a row of its own, as the levels over it: its help reads across the group, not in a column with an empty one beside it */}
              <FormWide>
                <Field
                  label="Attempts per scenario"
                  error={attemptsOk ? undefined : `A whole number from 1 to ${setup.max_attempts}.`}
                  help={`Each scenario is played this many times at each level, and the run takes that many times longer. The scores and the speed are the median over the attempts, with the lowest and highest beside them. 1 to ${setup.max_attempts}.`}
                >
                  <Input type="number" min={1} max={setup.max_attempts} step={1} value={attempts} onChange={(e) => setAttempts(e.target.value)} invalid={!attemptsOk} />
                </Field>
              </FormWide>
            </FormGroup>
          </FormGroups>
          {error && <ErrorText>{error}</ErrorText>}
        </Pad>
      </Pane>
      <Pane assist bare label="How a model is rated">
        <Panel title="How a model is rated">
          <Pad>
            <Text block>
              Each scenario scores 0–100 from its checks (and the judge’s rating where a dialog has one); a category is the mean of its scenarios. A model fits a
              role when every category the role needs reaches the pass score. Speed is shown but is not part of the verdict.
            </Text>
            <Text block>
              A model picked as a decision model plays only the decision cases, no chat, job or summary scenarios, and no judge: each case is the app’s own small
              call with fixed input, right or wrong, and a reply that cannot be used counts as wrong and is shown as invalid.
            </Text>
          </Pad>
          {/* the categories a role needs are whole parts (breaks): in the assist column they go under each other where the row is
              tight, so a role stays one row with what it does beside it */}
          <Table stack head={[{ label: "role", name: true }, { label: "needs", breaks: true }, "what it does"]}>
            <tbody>
              {setup.roles.map((r) => (
                <Tr key={r.id}>
                  <Td nowrap>{roleLabel(r.id)}</Td>
                  <Td>
                    <Parts>{r.categories.map((c) => setup.categories.find((x) => x.id === c)?.label ?? c)}</Parts>
                  </Td>
                  <Td fill>{r.text}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Table stack head={[{ label: "category", name: true }, "cases", "played by", "rated by"]}>
            <tbody>
              {/* A retired category has no cases; it stays in the setup only to label stored results. */}
              {setup.categories.filter((c) => c.scenarios > 0).map((c) => (
                <Tr key={c.id}>
                  <Td nowrap>{c.label}</Td>
                  <Td nowrap>{c.scenarios}</Td>
                  <Td nowrap>{playedLabel(c.played_as)}</Td>
                  <Td fill>{c.judged ? "checks and the judge" : "checks"}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </Panel>
      </Pane>
    </Cols>
  );
}

// ---- a run -----------------------------------------------------------------------------------------------------------------

/** One fact of models side by side: its name and what each column (a model of a run at a level, or a compared result at a
 *  level) shows for it. */
type Fact<T = Row> = { name: string; cell: (r: T) => ReactNode; tone?: (r: T) => Tone | undefined };

/** Where a model was played: the server's name in Settings → LLM servers, or the address of a model played before servers
 *  had names at an address no server has now. */
const whereOf = (m: { server?: string | null; base_url: string }) => m.server || m.base_url;

/** The name of the server a model was played on while Settings → LLM servers still has it; none for a model played at an
 *  address no server has, or on a server that was renamed or deleted since (its name leads nowhere). */
const listedServer = (setup: Setup | null, model: { server?: string | null }): string | null =>
  model.server && (!setup || setup.servers.includes(model.server)) ? model.server : null;

/** The server of a model, a link to it in Settings; the address of one no server has now. */
function ServerOf({ model }: { model: { server?: string | null; base_url: string } }) {
  const server = listedServer(useContext(SetupContext), model);
  return server ? (
    <TitleLink href={`#/settings/servers/${encodeURIComponent(server)}`} mono>
      {server}
    </TitleLink>
  ) : (
    <Address>{model.base_url}</Address>
  );
}

/** A model of a run by its name, with its server where the run played the same name on two servers. */
const modelName = (m: ModelRun, models: ModelRun[]) => (models.some((x) => x.id !== m.id && x.model === m.model) ? `${m.model} on ${whereOf(m)}` : m.model);

/** The least width of a column of a run's tables (the row's name and each model at each level), in rem: the columns share the
 *  width evenly, and where it holds less than this for each of them the tables scroll sideways instead of squeezing. 8rem holds
 *  a figure and its unit on a line and lets the name and four columns share a tablet's row (at 11rem a 768 window scrolled
 *  them and hid the fourth). */
const RUN_COLUMN_MIN = 8;

const columnName = (r: Row, models: ModelRun[]) => (r.level?.level ? `${modelName(r.model, models)} · ${r.level.level}` : modelName(r.model, models));

/** The models of a run side by side: a column to each model at each level, a row to each fact, one table for each kind of
 *  result. All the tables of a page share their columns (`columnsWith`), so a model's values stand under each other all the
 *  way down. A table has the row of a fact only where some model has a value for it. */
function Measures({ run, models, facts }: { run: RunT; models: ModelRun[]; facts: Fact[] }) {
  const columns = rowsOf(models);
  return (
    <Table
      fit
      columnsWith="run-results"
      minWidth={`${(columns.length + 1) * RUN_COLUMN_MIN}rem`}
      head={[
        { label: "" },
        ...columns.map((r) => ({ label: columnName(r, models), head: <Link href={runHref(run.id, r.model.id, { level: r.level?.level })}>{columnName(r, models)}</Link> })),
      ]}
    >
      <tbody>
        {facts.map((f) => (
          <Tr key={f.name}>
            <Td wrap>{f.name}</Td>
            {columns.map((r) => (
              <Td key={rowKey(r)} wrap tone={f.tone?.(r)}>
                {f.cell(r)}
              </Td>
            ))}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

const passTone = (passScore: number, score: number | null | undefined): Tone | undefined => (score == null ? undefined : score >= passScore ? "ok" : "crit");

/** The roles a verdict is given for: the three of a chat model, the one of a decision model. */
const VERDICT_ROLES = ["worker", "main", "decision", "decision_model"] as const;

/** The facts of each kind of result, for any columns: `level` is what a column shows, `pass` its run's pass score and `href`
 *  the model's page at that level. A fact only some columns have a value for is kept where one of them has it. */
function verdictFacts<T>(columns: T[], level: (c: T) => LevelRun | null | undefined, href: (c: T) => string): Fact<T>[] {
  return VERDICT_ROLES.filter((role) => columns.some((c) => level(c)?.verdict?.[role])).map((role) => ({
    name: roleLabel(role),
    cell: (c) => <Fit fit={level(c)?.verdict?.[role]} href={href(c)} />,
  }));
}

function scoreFacts<T>(columns: T[], setup: Setup, level: (c: T) => LevelRun | null | undefined, pass: (c: T) => number): Fact<T>[] {
  const ids = [...new Set(columns.flatMap((c) => Object.keys(level(c)?.scores ?? {})))];
  // in the order of the setup; a category the setup no longer has goes last, by its id
  const known = setup.categories.filter((c) => ids.includes(c.id)).map((c) => ({ id: c.id, label: c.label }));
  const gone = ids.filter((id) => !known.some((c) => c.id === id)).map((id) => ({ id, label: id.replaceAll("_", " ") }));
  return [...known, ...gone].map((cat) => ({
    name: cat.label,
    cell: (c) => {
      const score = level(c)?.scores?.[cat.id];
      return score === undefined ? "—" : withRange(scoreText(score), level(c)?.spread?.scores[cat.id]);
    },
    tone: (c) => passTone(pass(c), level(c)?.scores?.[cat.id]),
  }));
}

/** What each level did over its scenarios: the score, how many scenarios pass, the median time of one, the tokens written and
 *  characters of reasoning, and how many ended empty, were cut off by the output limit or failed. */
function levelFacts<T>(columns: T[], level: (c: T) => LevelRun | null | undefined, pass: (c: T) => number): Fact<T>[] {
  const sum = (c: T) => level(c)?.summary;
  return [
    { name: "score", cell: (c) => (sum(c)?.score == null ? "—" : withRange(scoreText(sum(c)!.score!), sum(c)!.score_range)), tone: (c) => passTone(pass(c), sum(c)?.score) },
    { name: "pass rate", cell: (c) => numberOrDash(sum(c)?.pass_rate, "%") },
    { name: "median time", cell: (c) => (sum(c)?.median_s == null ? "—" : timeRange(sum(c)!.median_s!, sum(c)!.time_range)) },
    { name: "tokens out", cell: (c) => (sum(c) ? count(sum(c)!.tokens_out) : "—") },
    { name: "reasoning", cell: (c) => (sum(c) ? `${count(sum(c)!.reasoning_chars)} chars` : "—") },
    { name: "empty", cell: (c) => (sum(c) ? sum(c)!.empty : "—"), tone: (c) => (sum(c) && sum(c)!.empty > 0 ? "warn" : undefined) },
    { name: "cut off", cell: (c) => (sum(c) ? sum(c)!.limit : "—"), tone: (c) => (sum(c) && sum(c)!.limit > 0 ? "warn" : undefined) },
    { name: "failed", cell: (c) => (sum(c) ? sum(c)!.failed : "—"), tone: (c) => (sum(c) && sum(c)!.failed > 0 ? "crit" : undefined) },
    ...(columns.some((c) => level(c)?.invalid != null) ? [{ name: "invalid replies", cell: (c: T) => level(c)?.invalid ?? "—" }] : []),
  ];
}

const speedFacts = <T,>(level: (c: T) => LevelRun | null | undefined): Fact<T>[] => [
  { name: "tokens/s", cell: (c) => speedText(level(c)?.speed?.tokens_per_s, level(c)?.spread?.tokens_per_s, "tok/s", 1) },
  { name: "first token", cell: (c) => speedText(level(c)?.speed?.ttft_ms, level(c)?.spread?.ttft_ms, "ms") },
  { name: "wall time", cell: (c) => (level(c)?.speed ? seconds(level(c)!.speed!.wall_s) : "—") },
  { name: "requests", cell: (c) => level(c)?.speed?.requests ?? "—" },
];

/** What the machine was doing while each level was played: the GPU, its memory and power, the processor and the memory. */
const hardwareFacts = <T,>(level: (c: T) => LevelRun | null | undefined): Fact<T>[] => {
  const h = (c: T) => level(c)?.hardware;
  return [
    { name: "GPU busy", cell: (c) => peakText(h(c)?.gpu_util, percent) },
    { name: "VRAM", cell: (c) => memoryText(h(c)?.vram_used, h(c)?.vram_total) },
    { name: "GPU power", cell: (c) => peakText(h(c)?.power_w, watts) },
    { name: "CPU", cell: (c) => peakText(h(c)?.cpu, percent) },
    { name: "RAM", cell: (c) => memoryText(h(c)?.ram_used, h(c)?.ram_total) },
  ];
};

/** A run: its models side by side, one table for each kind of result (the state of each, the verdicts, the scores, the levels,
 *  the speed, the hardware), a column to each model at each level; what the run is doing now is a line over the first. The
 *  setup of the run stands beside, with the runs. */
function RunResults({ run, setup, now }: { run: RunT; setup: Setup; now: number }) {
  const columns = rowsOf(run.models);
  const some = (pick: (r: Row) => unknown) => columns.some((r) => pick(r) != null);

  // what the run is doing now: a line over the models' table under its name, naming the model, as wide as the panel (in the
  // model's column of four at 768 it took four lines of 138px; it is no comparison, the other models had a dash)
  const doing = columns.filter((r) => r.first && r.model.phase);
  // what each model is, and what is wrong with it
  const state: Fact[] = [
    { name: "status", cell: (r) => <ModelStatus model={r.model} /> },
    { name: "server", cell: (r) => <ServerOf model={r.model} /> },
    ...(columns.some((r) => r.first && r.model.levels_note) ? [{ name: "levels", cell: (r: Row) => (r.first && r.model.levels_note ? <Text block>{r.model.levels_note}</Text> : "—") }] : []),
    ...(columns.some((r) => r.first && r.model.error) ? [{ name: "error", cell: (r: Row) => (r.first && r.model.error ? <ErrorText>{r.model.error}</ErrorText> : "—") }] : []),
  ];
  const level = (r: Row) => r.level;
  const pass = () => run.pass_score;
  const verdicts = verdictFacts(columns, level, (r) => runHref(run.id, r.model.id, { level: r.level?.level }));
  const scores = scoreFacts(columns, setup, level, pass);
  const hasHardware = some((r) => r.level?.hardware);
  return (
    <Pane bare label="Run">
      <PanelLanes>
      <Panel title="Models" meta={`run #${run.id}, started ${ago(run.started_at, now)}`}>
        {doing.length > 0 && (
          <Pad>
            {doing.map((r) => (
              <Labeled key={rowKey(r)} label="doing now">
                <Text block>{`${r.model.model} · ${r.model.phase}`}</Text>
              </Labeled>
            ))}
          </Pad>
        )}
        <Measures run={run} models={run.models} facts={state} />
      </Panel>
      {verdicts.length > 0 && (
        <Panel title="Verdict" note="can this model do the job?">
          <Measures run={run} models={run.models} facts={verdicts} />
        </Panel>
      )}
      {scores.length > 0 && (
        <Panel title="Scores" note={`0–100, the pass score is ${run.pass_score}${attemptsOf(run) > 1 ? `; the median of ${attemptsOf(run)} attempts, the lowest and highest in brackets` : ""}`}>
          <Measures run={run} models={run.models} facts={scores} />
        </Panel>
      )}
      {run.models.some((m) => m.levels.some((l) => l.summary)) && (
        <Panel title="Levels" note={`what each thinking level did, over its scenarios${attemptsOf(run) > 1 ? `; the median of ${attemptsOf(run)} attempts, the lowest and highest in brackets` : ""}`}>
          <LevelTable run={run} models={run.models} />
        </Panel>
      )}
      {run.models.some((m) => m.levels.some((l) => l.speed)) && (
        <Panel title="Speed" note={`measured on the model’s own requests${attemptsOf(run) > 1 ? "; the median of the attempts, the lowest and highest in brackets" : ""}`}>
          <Measures run={run} models={run.models} facts={speedFacts(level)} />
        </Panel>
      )}
      {hasHardware && (
        <Panel title="Hardware" note="the highest reading with the average in brackets; read on the whole machine while the level was played">
          <HardwareTable run={run} models={run.models} />
        </Panel>
      )}
      </PanelLanes>
    </Pane>
  );
}

/** The setup of a run, and what can be done with it: stop it while it goes, delete it once it is over, save it as JSON or PDF. */
function RunSetup({ run, onChanged }: { run: RunT; onChanged: () => void }) {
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
    <>
      <Panel
        title={`Run #${run.id}`}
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
              ["attempts per scenario", run.attempts ? String(run.attempts) : "1 (played once)"],
              ["models", decision.length === 0 ? String(chat.length) : `${chat.length} chat, ${decision.length} decision`],
            ]}
          />
          <Saves href={`/api/benchmarks/runs/${run.id}/export`} models={run.models} label="save as" unfinished={live} />
          {run.error && <ErrorText>{run.error}</ErrorText>}
          {error && <ErrorText>{error}</ErrorText>}
        </Pad>
      </Panel>
      {asking && (
        <Confirm title={`Delete run #${run.id}?`} confirm="delete" onConfirm={() => void remove()} onClose={() => setAsking(false)}>
          The scores, the speed and every scenario of its models are gone for good.
        </Confirm>
      )}
    </>
  );
}

/** A verdict's reason with each number kept on the line of the word before it ("reaches 80"): a narrow role column stood a
 *  score alone at the start of the next line. Each number is whole (`wholeNumbers`). A reason that lists its categories
 *  ("below 80: Tool calls 50, Short dialogs 62.5", "not rated: no scenarios ran for Memory, Summary") has them as whole
 *  parts (`Parts`), as a role's needs are: where its column is tight it breaks between its categories, never inside one
 *  (a comparison stood "Read/write" over "marks 75"). */
export const reasonText = (reason: string): ReactNode => {
  const line = (text: string) => wholeNumbers(text.replace(/ (?=\d)/g, "\u00a0"));
  const items = reason.split(", ");
  if (items.length === 1) return line(reason);
  return (
    <Parts>
      {items.map((item, i) => (
        <Fragment key={i}>{line(item)}</Fragment>
      ))}
    </Parts>
  );
};

/** One role of a model: fits or not, and why; the word opens the model's page at that level. */
function Fit({ fit, href }: { fit: Schemas["Fit"] | undefined; href: string }) {
  if (!fit) return <Text>—</Text>;
  return (
    <Stack gap={1}>
      <Status tone={fit.fits === null ? "off" : fit.fits ? "ok" : "crit"} hollow={fit.fits === null} href={href}>
        {fit.fits === null ? "not rated" : fit.fits ? "fits" : "does not fit"}
      </Status>
      <Text block>{reasonText(fit.reason)}</Text>
    </Stack>
  );
}

/** The highest reading with its average over the level: "91 % (avg 74 %)". */
const peakText = (r: Reading | null | undefined, format: (n: number) => string) => (r ? reading(format(r.peak), `(avg ${format(r.avg)})`) : "—");
const percent = (n: number) => `${n.toFixed(0)} %`;
const watts = (n: number) => `${n.toFixed(0)} W`;
/** The highest an amount of memory reached, of what the machine has: "11.2 GB of 24.0 GB". */
const memoryText = (r: Reading | null | undefined, total: number | null | undefined) =>
  r ? (total ? reading(bytes(r.peak), `of ${bytes(total)}`) : together(bytes(r.peak))) : "—";

function LevelTable({ run, models }: { run: RunT; models: ModelRun[] }) {
  return <Measures run={run} models={models} facts={levelFacts(rowsOf(models), (r: Row) => r.level, () => run.pass_score)} />;
}

function HardwareTable({ run, models }: { run: RunT; models: ModelRun[] }) {
  return <Measures run={run} models={models} facts={hardwareFacts((r: Row) => r.level)} />;
}

/** What is known of the model and how it was run: the context size typed for the run and the sampling values with where
 *  each comes from. A run from before 0.16.0 also shows what the server was asked then, when it was recorded. */
function factItems(contextSize: number | null | undefined, facts: ModelFacts | null | undefined): [string, ReactNode][] {
  const rows: [string, ReactNode][] = [];
  if (contextSize) rows.push(["context size", `${count(contextSize)} tokens`]);
  if (!facts) return rows.length > 0 ? rows : [["model info", "not recorded for this run"]];
  const server = [facts.backend === "ollama" ? "Ollama" : facts.backend === "llama-server" ? "llama-server" : null, facts.version].filter(Boolean).join(" ");
  const context = (
    <Parts>
      {facts.context_max ? `${count(facts.context_max)} tokens at most` : null}
      {facts.context_loaded ? `${count(facts.context_loaded)} loaded` : null}
    </Parts>
  );
  const hasContext = Boolean(facts.context_max || facts.context_loaded);
  if (server) rows.push(["server software", server]);
  if (facts.quantization) rows.push(["quantization", facts.quantization]);
  if (facts.parameter_size) rows.push(["parameters", facts.parameter_size]);
  if (hasContext) rows.push(["context at the time", context]);
  rows.push(["temperature", facts.sampling.temperature?.text ?? "—"], ["top P", facts.sampling.top_p?.text ?? "—"], ["top K", facts.sampling.top_k?.text ?? "—"]);
  if (facts.gpus.length > 0) rows.push(["GPUs", facts.gpus.join(", ")]);
  return rows;
}

// ---- one model -------------------------------------------------------------------------------------------------------------

function ModelView({ run, modelId, setup, filters }: { run: RunT; modelId: number; setup: Setup; filters: Record<(typeof MODEL_FILTERS)[number], string> }) {
  const detail = usePoll(() => api.get<ModelDetail>(`/api/benchmarks/models/${modelId}`), 60_000, [modelId]);
  const hardware = usePoll(() => api.get<HardwareSeries>(`/api/benchmarks/models/${modelId}/hardware`), 60_000, [modelId]);
  useStream(["benchmark"], () => {
    detail.reload();
    hardware.reload();
  });
  const full = detail.data;
  if (!full)
    return (
      <Pane label="Model">
        <Pad>{detail.error ? <ErrorText>{detail.error}</ErrorText> : <Text>Loading…</Text>}</Pad>
      </Pane>
    );
  const label = (id: string) => setup.categories.find((c) => c.id === id)?.label ?? id;
  // the filters of the address: one thinking level, one scenario (the data is all here, so they are applied here)
  const m: ModelDetail = {
    ...full,
    levels: full.levels.filter((l) => !filters.level || l.level === filters.level),
    scenarios: full.scenarios.filter((s) => (!filters.level || s.level === filters.level) && (!filters.scenario || s.scenario_id === filters.scenario)),
  };
  const filtered = Boolean(filters.level || filters.scenario);
  const series = (hardware.data?.levels ?? []).filter((x) => !filters.level || x.level === filters.level);
  // the scenarios under the level they were played at, in the order of the model's levels; each scenario with its attempts
  const groups: [LevelRun["level"], ModelDetail["scenarios"][]][] = [];
  for (const level of [...m.levels.map((l) => l.level), null]) {
    if (groups.some(([g]) => g === level)) continue;
    const attempts = new Map<string, ModelDetail["scenarios"]>();
    for (const s of m.scenarios.filter((x) => (x.level ?? null) === level)) attempts.set(s.scenario_id, [...(attempts.get(s.scenario_id) ?? []), s]);
    if (attempts.size > 0) groups.push([level ?? null, [...attempts.values()]]);
  }
  const facts = (
    <Panel
      title={m.model}
      // (its status is a fact below, with its tone: the meta does not say it again)
      meta={<Link href={runHref(run.id)}>{`run #${run.id}`}</Link>}
      aside={
        <Actions>
          <IconButton icon="discard" label="back to the run" onClick={() => (location.hash = runHref(run.id))} />
        </Actions>
      }
    >
      <Pad>
        <KeyValue
          items={[
            ["server", <ServerOf key="b" model={m} />],
            ["played as", playedLabel(m.role)],
            ["status", <ModelStatus key="s" model={m} />],
            [
              "thinking levels",
              m.levels.length === 0
                ? "—"
                : m.levels.map((l, i) => (
                    <Fragment key={l.id}>
                      {i > 0 && ", "}
                      {l.level ? <Link href={runHref(run.id, m.id, { level: l.level })}>{levelLabel(l.level)}</Link> : levelLabel(l.level)}
                    </Fragment>
                  )),
            ],
            ...factItems(m.context_size, m.facts),
          ]}
        />
        {m.levels_note && <Text block>{m.levels_note}</Text>}
        {m.error && <ErrorText>{m.error}</ErrorText>}
        {m.levels.map(
          (l) =>
            l.invalid !== null &&
            l.invalid !== undefined && (
              <Text key={l.id} block>{`${m.levels.length > 1 ? `${levelLabel(l.level)}: ` : ""}${l.invalid} ${l.invalid === 1 ? "reply" : "replies"} could not be used and counted as wrong.`}</Text>
            ),
        )}
        {full.scenarios.length === 0 && <Empty>{m.role === "decision" ? "No case has finished for this model." : "No scenario has finished for this model."}</Empty>}
        {full.scenarios.length > 0 && filtered && m.scenarios.length === 0 && <Empty>Nothing played matches the filters.</Empty>}
      </Pad>
    </Panel>
  );
  const comparisons = (
    <>
      {m.levels.some((l) => l.summary) && (
        <Panel title="Levels">
          <LevelTable run={run} models={[m]} />
        </Panel>
      )}
      {m.levels.some((l) => l.hardware) && (
        <Panel title="Hardware">
          <HardwareTable run={run} models={[m]} />
        </Panel>
      )}
    </>
  );
  const lists = (series.length > 0 || groups.length > 0) && (
    <>
      {series.length > 0 && (
        <Panel title="Hardware while played">
          <section aria-label="hardware while played">
            {series.map((one) => (
              <Fold
                key={one.level ?? "none"}
                title={levelLabel(one.level ?? null)}
                meta={`${one.points.length} ${one.points.length === 1 ? "reading" : "readings"}`}
                keepMeta
              >
                <HardwareCharts series={one} />
              </Fold>
            ))}
          </section>
        </Panel>
      )}
      {groups.length > 0 && (
        // one panel for all the levels: each scenario names the level it was played at beside its title
        <Panel title="Scenarios">
          <section aria-label="scenarios">
            {groups.flatMap(([level, scenarios]) =>
              scenarios.map((played) => (
                <ScenarioFold
                  key={played[0].id}
                  run={run}
                  attempts={played}
                  category={label(played[0].category)}
                  level={groups.length > 1 ? levelLabel(level) : undefined}
                  only={filters.scenario ? undefined : (s) => runHref(run.id, m.id, { level: s.level, scenario: s.scenario_id })}
                />
              )),
            )}
          </section>
        </Panel>
      )}
    </>
  );
  // the facts read across the page as one sentence; under them the comparisons in one lane and the lists of folds in the
  // next, set by the page: each fold opened lengthens its own lane (in lanes the browser fills it moved the panels after
  // it to the next column; under the lanes, beside a short facts panel and the levels, it left a hole at 3440)
  if (lists)
    return (
      <Pane bare label="Model">
        {facts}
        <PanelLanes>
          {(m.levels.some((l) => l.summary) || m.levels.some((l) => l.hardware)) && <PanelLane>{comparisons}</PanelLane>}
          <PanelLane>{lists}</PanelLane>
        </PanelLanes>
      </Pane>
    );
  return (
    <Pane bare label="Model">
      <PanelLanes>
        {facts}
        {comparisons}
      </PanelLanes>
    </Pane>
  );
}

/** The JSON and the PDF of what the page shows; href is the export address without its format. The JSON is a plain download link.
 *  The PDF takes the page's own charts: this draws the charts of every model in `models` and every level it has hardware readings
 *  for (the ones not on screen too), as pictures, and sends them with the request; the server puts them in the file.
 *  unfinished: a run still goes (queued or running), so there is nothing to save yet: the whole row, its label included, is not
 *  drawn (not even disabled buttons). label: a word before the buttons ("save as"). */
function Saves({ href, models, label, unfinished }: { href: string; models: ModelRun[]; label?: string; unfinished?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const join = href.includes("?") ? "&" : "?";
  if (unfinished) return null;
  const savePdf = async () => {
    setBusy(true);
    setError(null);
    try {
      const charts: { model_id: number; level: string | null; image: string }[] = [];
      for (const model of models.filter((m) => m.levels.some((l) => l.hardware))) {
        const series = await api.get<HardwareSeries>(`/api/benchmarks/models/${model.id}/hardware`);
        for (const level of series.levels) for (const image of await chartPictures(level)) charts.push({ model_id: model.id, level: level.level ?? null, image });
      }
      const { blob, name } = await api.file("POST", href, { charts });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Actions>
      {label && <Text>{label}</Text>}
      <LinkButton icon="download" href={`${href}${join}format=json`} download>
        JSON
      </LinkButton>
      <Button icon="download" busy={busy} title={busy ? "Drawing the charts and building the file…" : undefined} onClick={savePdf}>
        PDF
      </Button>
      {error && <ErrorText>{error}</ErrorText>}
    </Actions>
  );
}

/** A number of a text ("91.7", "40,960"): */
const NUMBER = /(\d+(?:[.,]\d+)*)/;
/** Each number of a text in a piece that never breaks (Text nowrap): a result's cell breaks its text anywhere where a piece
 *  is wider than the cell (Td wrap), and that broke a number inside itself ("12." over "0 GB"); it now breaks before or
 *  after a number, never inside one. The words around a number break as before. */
const wholeNumbers = (text: string): ReactNode =>
  text.split(NUMBER).map((part, i) =>
    i % 2 === 1 ? (
      <Text key={i} nowrap>
        {part}
      </Text>
    ) : (
      part
    ),
  );
/** A few words kept together ("12.0 GB", "tok/s"), each number of them whole (`wholeNumbers`). */
const together = (text: string): ReactNode => wholeNumbers(text.replaceAll(" ", "\u00a0"));
/** A reading and its context ("12.0 GB" and "of 25.8 GB", "91 %" and "(avg 74 %)"): each part keeps its words together, so
 *  a cell narrower than the whole reading (a stacked row's figure) breaks it between the parts only. */
const reading = (...parts: string[]): ReactNode =>
  parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      {together(part)}
    </Fragment>
  ));
/** A reading with its range and its unit ("42.5", "(38.0–47.1)" and "tok/s"): the range is one piece (Text whole), so the line
 *  breaks before it or after it and never at its en dash where the cell holds the range (a cell narrower than the reading broke
 *  "42.5 (38.0–" over "47.1) tok/s"). A range wider than its cell, a long one in a comparison's narrow column at 390, breaks
 *  inside itself and stays in its cell: on one line it stood past its cell into the next one. The unit is a word of its own
 *  after the range. */
const ranged = (text: string, range: string, unit?: string): ReactNode => (
  <>
    {together(text)} <Text whole>{wholeNumbers(range)}</Text>
    {unit ? <> {together(unit)}</> : null}
  </>
);

/** One scenario of a model at one level. Played once: a fold with what happened. Played several times: a fold with the median
 *  score and the lowest and highest, and in it a fold per attempt. */
function ScenarioFold({
  run,
  attempts,
  category,
  level,
  only,
}: {
  run: RunT;
  attempts: ModelDetail["scenarios"];
  category: string;
  /** The level it was played at, named beside the title where the model's page has more than one. */
  level?: string;
  only?: (s: ModelDetail["scenarios"][number]) => string;
}) {
  const tone = (score: number) => (score >= run.pass_score ? "ok" : "crit");
  if (attempts.length === 1) {
    const [s] = attempts;
    return (
      <Fold wrap title={s.title} tag={scoreText(s.score)} tagTone={tone(s.score)} meta={level} keepMeta={Boolean(level)}>
        <Played s={s} category={category} only={only?.(s)} />
      </Fold>
    );
  }
  const scores = attempts.map((a) => a.score);
  // The page takes this median itself, from the attempts, and rounds it once, as the server rounds the same median for the
  // comparison and the export, so all three show one number: 72.35 (the median of 72.3 and 72.4) reads 72.3, and the exact
  // tie 72.25 (the median of 72 and 72.5) reads 72.2. The text and the tone read that one value, so a median of 79.95 reads
  // "80" with the ok tone of a pass score of 80.
  const middle = roundAsServer(median(scores));
  return (
    <Fold wrap title={attempts[0].title} tag={withRange(scoreText(middle), [Math.min(...scores), Math.max(...scores)])} tagTone={tone(middle)} meta={`${level ? `${level} · ` : ""}${attempts.length} attempts`} keepMeta>
      {attempts.map((s) => (
        <Fold key={s.id} inline nested title={`attempt ${s.attempt ?? 1}`} tag={scoreText(s.score)} tagTone={tone(s.score)}>
          <Played s={s} category={category} only={only?.(s)} />
        </Fold>
      ))}
    </Fold>
  );
}

/** What one attempt of a scenario did: its facts (category, the judge's rating), its checks, how the answer ended and what
 *  happened. The facts are a KeyValue, as the facts of the run above them are. */
function Played({ s, category, only }: { s: ModelDetail["scenarios"][number]; category: string; only?: string }) {
  const facts: [string, ReactNode][] = [["category", category]];
  if (only) facts.push(["scenario", <Link href={only}>show this scenario only</Link>]);
  if (s.judge)
    facts.push([
      "judge",
      <Parts>
        {`${scoreText(s.judge.score * 100)} of 100`}
        {s.judge.reason}
      </Parts>,
    ]);
  return (
    <>
      <KeyValue items={facts} />
      {s.error && <ErrorText>{s.error}</ErrorText>}
      {s.checks.map((c, i) => (
        <TestLine key={i} ok={c.passed}>
          <Text>{c.label}</Text>
          {c.detail && <Meta>{` ${c.detail}`}</Meta>}
        </TestLine>
      ))}
      {s.answer_issue && <ErrorText>{s.answer_issue === "limit" ? "The answer was cut off by the output limit." : "The model answered with nothing."}</ErrorText>}
      <Labeled label="what happened">
        <Code wrap lines={13}>
          {s.transcript}
        </Code>
      </Labeled>
      <Meta>
        <Parts>
          {seconds(s.duration_s)}
          {s.tokens_out == null ? null : `${count(s.tokens_out)} tokens out`}
          {s.reasoning_chars == null ? null : `${count(s.reasoning_chars)} chars of reasoning`}
        </Parts>
      </Meta>
    </>
  );
}

// ---- stored results side by side -------------------------------------------------------------------------------------------

/** The results of one model: the same name on the same server, played the same way (chat or decision model), newest first. */
type ResultGroup = { key: string; model: string; role: StoredResult["role"]; results: StoredResult[] };

function groupsOf(items: StoredResult[]): ResultGroup[] {
  const seen = new Map<string, ResultGroup>();
  for (const r of items) {
    const key = `${whereOf(r)}|${r.model}|${r.role}`;
    const group = seen.get(key) ?? { key, model: r.model, role: r.role, results: [] };
    group.results.push(r);
    seen.set(key, group);
  }
  return [...seen.values()];
}

/** A result is a column of the comparison for each thinking level it played (one with none, as a result that failed early). */
const columnsIn = (r: StoredResult) => Math.max(1, r.levels.length);

/** A result in words, for the checkbox of an older result (its row's cells say the same, under their columns' names). */
const resultText = (r: StoredResult, now: number) =>
  [`run #${r.run_id}`, ago(r.run_started_at, now), r.levels.map(levelLabel).join(", ") || "no level", plural(r.attempts ?? 1, "attempt"), plural(r.scenarios, "scenario"), r.status].join(" · ");

/** The columns of the picker: a model's row names it (the column that grows, as the Models page's), and a result's facts
 *  stand in a column each at the row's end, so the table spans the pane (at 3440 the result as one text stood its rows in
 *  the left third of the pane). */
const PICK_HEAD: TableColumn[] = [
  { label: "model", name: true, grow: true },
  "server",
  "run",
  { label: "status", role: "status" },
  { label: "started", role: "time" },
  "levels",
  "attempts",
  "scenarios",
];

/** The cells of a result after its model and server: its run (a link to the result), status, start, levels, attempts and
 *  scenarios. */
function ResultCells({ result: r, now }: { result: StoredResult; now: number }) {
  return (
    <>
      <Td nowrap>
        <Link href={runHref(r.run_id, r.id)}>{`run #${r.run_id}`}</Link>
      </Td>
      <Td nowrap>
        <Status tone={MODEL_TONE[r.status]} hollow={r.status === "queued"} blink={RUNNING.includes(r.status)}>
          {r.status}
        </Status>
      </Td>
      <Td nowrap>
        <Text nowrap>{ago(r.run_started_at, now)}</Text>
      </Td>
      <Td nowrap>{r.levels.map(levelLabel).join(", ") || "no level"}</Td>
      <Td nowrap>{r.attempts ?? 1}</Td>
      <Td nowrap>{r.scenarios}</Td>
    </>
  );
}

/** Tick the results to compare: a model's row ticks its newest result, and the older results of the model are rows under
 *  it, folded (its chevron opens them), so a re-run can be put beside the run before it. Two or more columns make a
 *  comparison, so one result played at two levels is one of its own. */
function ResultPick({ now }: { now: number }) {
  const list = usePoll(() => api.get<ResultList>("/api/benchmarks/results"), 60_000);
  useStream(["benchmark"], list.reload);
  // the results ticked, in the order they were ticked (the order of the comparison's columns)
  const [ticked, setTicked] = useState<number[]>([]);
  // the models whose older results are open
  const [opened, setOpened] = useState<string[]>([]);
  if (!list.data)
    return (
      <Pane label="Compare results">
        <Pad>{list.error ? <ErrorText>{list.error}</ErrorText> : <Text>Loading…</Text>}</Pad>
      </Pane>
    );
  const groups = groupsOf(list.data.items);
  const picked = ticked.map((id) => list.data!.items.find((r) => r.id === id)).filter((r): r is StoredResult => Boolean(r));
  const columns = picked.reduce((n, r) => n + columnsIn(r), 0);
  const tick = (id: number, on: boolean) => setTicked(on ? [...ticked, id] : ticked.filter((x) => x !== id));
  const open = (key: string, on: boolean) => setOpened(on ? [...opened, key] : opened.filter((x) => x !== key));
  return (
    <Pane label="Compare results" title="Compare results">
      <Pad>
        <Text block>
          Each result is a column for every thinking level it played: how it was run, then the verdicts, the scores, the levels, the speed and every scenario.
          Results that played other scenarios are compared over the ones they all played; the rest are listed apart.
        </Text>
        {groups.length === 0 ? (
          <Empty>No results yet.</Empty>
        ) : (
          <Table stack head={PICK_HEAD}>
            {groups.map((g) => {
              const [newest, ...older] = g.results;
              const name = `${g.model}${g.role === "decision" ? " (decision model)" : ""}`;
              const isOpen = opened.includes(g.key);
              return (
                <tbody key={g.key}>
                  <Tr group facts>
                    <Td nowrap>
                      {/* the chevron (a model with older results) opens them; it is named by the model and their count, which
                          stand apart */}
                      <GroupHead linked open={isOpen} onToggle={older.length > 0 ? (on) => open(g.key, on) : undefined}>
                        <Parts>
                          <Checkbox label={name} checked={ticked.includes(newest.id)} onChange={(on) => tick(newest.id, on)} />
                          {older.length > 0 && <Meta>{plural(older.length, "older result")}</Meta>}
                        </Parts>
                      </GroupHead>
                    </Td>
                    <Td nowrap>
                      <ServerOf model={newest} />
                    </Td>
                    <ResultCells result={newest} now={now} />
                  </Tr>
                  <GroupRows open={isOpen}>
                    {older.map((r) => (
                      <Tr key={r.id}>
                        {/* a row of the table as the model's is: its name and server shown (blank cells read as a broken row);
                            read out, the box names which result it is */}
                        <Td nowrap>
                          <Checkbox label={name} subject={resultText(r, now)} checked={ticked.includes(r.id)} onChange={(on) => tick(r.id, on)} />
                        </Td>
                        <Td nowrap>
                          <ServerOf model={r} />
                        </Td>
                        <ResultCells result={r} now={now} />
                      </Tr>
                    ))}
                  </GroupRows>
                </tbody>
              );
            })}
          </Table>
        )}
        <Actions>
          {columns < 2 ? (
            <Button variant="primary" icon="test" disabled>
              compare
            </Button>
          ) : (
            <LinkButton variant="primary" icon="test" href={compareHref(picked.map((r) => r.id))}>
              compare
            </LinkButton>
          )}
          <Meta>{columns < 2 ? "tick results with two or more columns between them" : `${plural(picked.length, "result")}, ${plural(columns, "column")}`}</Meta>
        </Actions>
      </Pad>
    </Pane>
  );
}

/** A column of the comparison: a result at one of its levels (a result with no level is one column). */
type Column = { result: Result; level: LevelRun | null };
const columnsOf = (results: Result[]): Column[] => results.flatMap((result): Column[] => (result.levels.length === 0 ? [{ result, level: null }] : result.levels.map((level) => ({ result, level }))));
const columnKey = (c: Column) => `${c.result.id}-${c.level?.id ?? 0}`;
const columnHref = (c: Column, scenario?: string) => runHref(c.result.run.id, c.result.id, { level: c.level?.level, scenario });
const columnLabel = (c: Column) => `${c.result.model}${c.result.role === "decision" ? " (decision model)" : ""}`;

/** The least width of a column of the comparison (the row's name and each column), in rem: the columns share the width of
 *  the comparison evenly, and where it holds less than this for each of them its tables scroll sideways instead of squeezing.
 *  The same least as a run's columns (RUN_COLUMN_MIN). */
const COMPARE_COLUMN_MIN = 8;

/** The facts of the comparison as a table: a column to each result at each level, a row to each fact. All its tables share
 *  their columns (`columnsWith`), so a column's values stand under each other all the way down. */
function Compared({ columns, facts, first = "" }: { columns: Column[]; facts: Fact<Column>[]; first?: string }) {
  const setup = useContext(SetupContext);
  return (
    <Table
      fit
      columnsWith="compare"
      minWidth={`${(columns.length + 1) * COMPARE_COLUMN_MIN}rem`}
      head={[
        { label: first },
        ...columns.map((c) => ({
          label: `${columnLabel(c)} · ${listedServer(setup, c.result) ?? c.result.base_url} · ${levelLabel(c.level?.level ?? null)} · run #${c.result.run.id}`,
          head: (
            <Stack gap={1}>
              <Link href={columnHref(c)}>{columnLabel(c)}</Link>
              {/* an address in place of a server breaks after its separators, never inside a name ("example." over "test") */}
              <Text>
                {listedServer(setup, c.result) ? together(c.result.server!) : <Address>{c.result.base_url}</Address>} {reading("·", levelLabel(c.level?.level ?? null))}
              </Text>
              <Link href={runHref(c.result.run.id)}>{`run #${c.result.run.id}`}</Link>
            </Stack>
          ),
        })),
      ]}
    >
      <tbody>
        {facts.map((f) => (
          <Tr key={f.name}>
            {/* a row's name wraps like the cells beside it: kept on one line it widened its column past the other tables' */}
            <Td wrap>{f.name}</Td>
            {columns.map((c) => (
              <Td key={columnKey(c)} wrap tone={f.tone?.(c)}>
                {f.cell(c)}
              </Td>
            ))}
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

/** Stored results side by side, a column to each result at each level: how each was run, then the verdicts, the scores, the
 *  levels, the speed, the hardware and every scenario. Results that played other scenarios are rated again over the ones every
 *  column played (the server does that); the scenarios not in all results are a table of their own at the end. */
function CompareView({ ids, setup }: { ids: number[]; setup: Setup }) {
  const query = ids.map((id) => `ids=${id}`).join("&");
  // results with no scenario in common (400 with the code NOTHING_SHARED) are an answer, said in the server's own words, which
  // name the picked results; anything else, any other 400 included, is an error
  const data = usePoll(
    () =>
      api.get<Comparison>(`/api/benchmarks/compare?${query}`).catch((e: unknown) => {
        const detail = e instanceof ApiError && e.status === 400 ? (e.detail as { code?: unknown; message?: unknown } | string | null) : null;
        if (typeof detail === "object" && detail !== null && detail.code === NOTHING_SHARED && typeof detail.message === "string") return { refused: detail.message };
        throw e;
      }),
    60_000,
    [query],
  );
  useStream(["benchmark"], data.reload);
  const c = data.data;
  if (!c || "refused" in c)
    return (
      <Pane label="Comparison">
        <Pad>
          {c ? (
            <Notice title="These results cannot be compared">{c.refused}</Notice>
          ) : data.error ? (
            <ErrorText>{data.error}</ErrorText>
          ) : (
            <Text>Loading…</Text>
          )}
        </Pad>
      </Pane>
    );
  const columns = columnsOf(c.results);
  const level = (col: Column) => col.level;
  const pass = (col: Column) => col.result.run.pass_score;
  const some = (pick: (col: Column) => unknown) => columns.some((col) => pick(col) != null && pick(col) !== false);
  const narrowed = some((col) => (col.level?.left_out ?? 0) > 0);
  const many = c.results.some((r) => (r.run.attempts ?? 1) > 1);
  const brackets = many ? "; the median of the attempts, the lowest and highest in brackets" : "";

  const setupFacts: Fact<Column>[] = [
    { name: "server", cell: (col) => <ServerOf model={col.result} /> },
    { name: "run", cell: (col) => <EntityLink kind="run" href={runHref(col.result.run.id)}>{`Run #${col.result.run.id}`}</EntityLink> },
    { name: "started", cell: (col) => <Text nowrap>{ago(col.result.run.started_at, Date.now() / 1000)}</Text> },
    { name: "status", cell: (col) => <ModelStatus model={col.result} /> },
    { name: "judge", cell: (col) => col.result.run.judge || "—" },
    { name: "pass score", cell: (col) => `${col.result.run.pass_score} of 100` },
    { name: "attempts per scenario", cell: (col) => String(col.result.run.attempts ?? 1) },
    ...(some((col) => col.result.context_size) ? [{ name: "context size", cell: (col: Column) => (col.result.context_size ? `${count(col.result.context_size)} tokens` : "—") }] : []),
    ...(narrowed
      ? [
          {
            name: "left out",
            cell: (col: Column) => (col.level?.left_out ? plural(col.level.left_out, "scenario") : "none"),
            tone: (col: Column): Tone | undefined => (col.level?.left_out ? "warn" : undefined),
          },
        ]
      : []),
    ...(some((col) => col.result.error) ? [{ name: "error", cell: (col: Column) => (col.result.error ? <ErrorText>{col.result.error}</ErrorText> : "—") }] : []),
  ];
  const verdicts = verdictFacts(columns, level, (col) => columnHref(col));
  const scores = scoreFacts(columns, setup, level, pass);

  // the scenarios: the ones every column played first (in the server's order), then the rest, as the columns played them
  const stat = (col: Column, scenarioId: string) =>
    c.scenarios.find((s) => s.model_id === col.result.id && (s.level ?? null) === (col.level?.level ?? null) && s.scenario_id === scenarioId);
  const titleOf = (scenarioId: string) => c.scenarios.find((s) => s.scenario_id === scenarioId)?.title ?? scenarioId;
  const apart = [...new Set(c.scenarios.map((s) => s.scenario_id))].filter((id) => !c.shared.includes(id));
  const scenarioFacts = (ids: string[]): Fact<Column>[] =>
    ids.map((id) => ({
      name: titleOf(id),
      cell: (col) => {
        const st = stat(col, id);
        return st ? <Link href={columnHref(col, id)}>
            {withRange(scoreText(st.score), st.score_range)}
            {st.failed > 0 ? ` · ${st.failed} failed` : ""}
          </Link> : "—";
      },
      tone: (col) => passTone(pass(col), stat(col, id)?.score),
    }));
  const running = c.results.some((r) => r.run.status === "running");

  return (
    <Pane bare label="Comparison">
      <PanelLanes>
        <Panel
          title="Results side by side"
          meta={`${plural(c.results.length, "result")}, ${plural(columns.length, "column")}`}
          aside={
            /* (picking other results is the page head's "compare results") */
            <Saves href={`/api/benchmarks/compare/export?${query}`} models={c.results} unfinished={running} />
          }
        >
          <Compared columns={columns} facts={setupFacts} />
        </Panel>
        {verdicts.length > 0 && (
          <Panel title="Verdicts" note={narrowed ? "can the model do the job? over the scenarios every column played" : "can the model do the job?"}>
            <Compared columns={columns} facts={verdicts} first="role" />
          </Panel>
        )}
        {scores.length > 0 && (
          <Panel title="Scores" note={`0–100 per category${narrowed ? ", over the scenarios every column played" : ""}${brackets}`}>
            <Compared columns={columns} facts={scores} first="category" />
          </Panel>
        )}
        {some((col) => col.level?.summary) && (
          <Panel title="Levels" note={`what each thinking level did${narrowed ? ", over the scenarios every column played" : ", over its scenarios"}${brackets}`}>
            <Compared columns={columns} facts={levelFacts(columns, level, pass)} />
          </Panel>
        )}
        {some((col) => col.level?.speed) && (
          <Panel title="Speed" note={`measured on the model’s own requests, over every scenario it played${brackets}`}>
            <Compared columns={columns} facts={speedFacts(level)} />
          </Panel>
        )}
        {some((col) => col.level?.hardware) && (
          <Panel title="Hardware" note="the highest reading with the average in brackets; read on the whole machine while the level was played">
            <Compared columns={columns} facts={hardwareFacts(level)} />
          </Panel>
        )}
        {/* the scenarios, many rows: one more panel of a lane */}
        {c.shared.length > 0 && (
          <Panel title="Scenarios" note={`score of every scenario every column played${brackets}`}>
            <Compared columns={columns} facts={scenarioFacts(c.shared)} first="scenario" />
          </Panel>
        )}
        {apart.length > 0 && (
          <Panel title="Not in all results" note="played by some of the columns only: left out of their verdicts, scores and levels above">
            <Compared columns={columns} facts={scenarioFacts(apart)} first="scenario" />
          </Panel>
        )}
      </PanelLanes>
    </Pane>
  );
}
