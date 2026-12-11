import { Fragment, useState, type ReactNode } from "react";
import { api, type Schemas } from "../api";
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
  type Tone,
} from "../kit";
import { useStream } from "../live";
import { chartPictures, HardwareCharts } from "./HardwareCharts";
import { useMatchMedia, useNow, usePoll } from "../ui";

/* Which models fit which job. The owner picks models from the backends the app already uses, the benchmark plays the same
   scenarios against a made-up server with each of them in turn, and the page shows per model a score per category, its
   speed and whether it fits as the main model, the worker or the one that files change requests, with the reason. While a run goes,
   everything else in the app is locked (see the notice on every page).
     #/benchmarks                 the list of runs, and the form for a new one (a phone shows the list only)
     #/benchmarks/new             the form for a new run
     #/benchmarks/<run>           a run: verdicts, scores and speed of its models
     #/benchmarks/<run>/<model>   one model: every scenario with its checks, the judge's rating and the transcript
     #/benchmarks/compare          tick two or more runs
     #/benchmarks/compare/<a>,<b>  those runs side by side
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
type Spread = Schemas["Spread"];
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

const numberOrDash = (n: number | null | undefined, unit: string, digits = 0) => (n === null || n === undefined ? "—" : `${n.toFixed(digits)} ${unit}`);

/** A speed with its lowest and highest over the attempts: "42.5 (38.0–47.1) tok/s". */
const speedText = (n: number | null | undefined, range: number[] | null | undefined, unit: string, digits = 0) =>
  n === null || n === undefined
    ? "—"
    : range
      ? reading(n.toFixed(digits), `(${range[0].toFixed(digits)}–${range[1].toFixed(digits)}) ${unit}`)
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

/** "75 (55–95)": a number with the lowest and highest it had over the attempts; the range is left out where there was one attempt. */
const withRange = (text: string, range: number[] | null | undefined, format: (n: number) => string = (n) => n.toFixed(0)) =>
  range ? reading(text, `(${format(range[0])}–${format(range[1])})`) : together(text);
const timeRange = (median: number, range: number[] | null | undefined) => withRange(seconds(median), range, seconds);

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** How many times each scenario was played: a run from before repeats was played once. */
const attemptsOf = (run: RunT) => run.attempts ?? 1;

const COMPARE = "compare";
const compareHref = (runs?: number[]) => `#/benchmarks/${COMPARE}${runs && runs.length > 0 ? `/${runs.join(",")}` : ""}`;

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
    <>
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
          compare runs
        </LinkButton>
      </PageHeader>
      {(setup.error || runs.error) && <ErrorText>{setup.error ?? runs.error}</ErrorText>}
      {creating ? (
        <NewRun setup={setup.data} />
      ) : comparing ? (
        // the comparison: its tables share the width of main, a column to each run (`Table fit`); picking the runs is a list
        <Cols from="l">{compared.length >= 2 ? <CompareView ids={compared} /> : <ComparePick runs={runs.data.items} now={now} />}</Cols>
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
    </>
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
  const noJudge = setup.judge_model === "";
  const running = setup.running_run_id !== null;
  const needsJudge = noJudge && picked.some((p) => p.role === "chat");
  const sizeOk = (p: Pick) => p.role !== "chat" || (p.context_size ?? 0) >= 1;
  const sizesOk = picked.every(sizeOk);
  const attemptsOk = /^\d+$/.test(attempts) && Number(attempts) >= 1 && Number(attempts) <= setup.max_attempts;

  // one row per model of every backend (a backend that could not list its models or has none is told apart under the table)
  const models = (backends.data?.items ?? []).flatMap((b) => (b.error ? [] : b.models.map((m) => ({ b, m }))));

  const same = (a: Pick, b: Pick) => a.base_url === b.base_url && a.model === b.model;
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
            <Notice tone="warn" title="No judge model" action={<LinkButton href="#/settings/benchmark">open settings</LinkButton>}>
              The judge rates how good the answers of the dialogs are. Pick one in Settings → Benchmarks before a run with a chat model can start; a run of
              decision models alone needs none.
            </Notice>
          ) : (
            <KeyValue
              items={[
                ["judge model", <TitleLink key="j" href="#/settings/benchmark" mono>{setup.judge_model}</TitleLink>],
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
                  <Table stack head={[{ label: "model", role: "source", line: true }, { label: "backend", line: true }, { label: "used by", line: true }]}>
                    <tbody>
                      {models.map(({ b, m }) => (
                        <Tr key={`${b.base_url} ${m}`}>
                          <Td nowrap>
                            {/* a model the server list gives a context size starts with it (Settings → LLM servers) */}
                            <Checkbox label={m} checked={has({ base_url: b.base_url, model: m, role: "chat" })} onChange={(on) => toggle({ base_url: b.base_url, model: m, role: "chat", ...(b.context_sizes?.[m] ? { context_size: b.context_sizes[m] } : {}) }, on)} />
                          </Td>
                          <Td nowrap>
                            <Parts>
                              <TitleLink href={`#/settings/servers/${encodeURIComponent(b.server)}`} mono>{b.server}</TitleLink>
                              <Meta>
                                <Address>{b.base_url}</Address>
                              </Meta>
                            </Parts>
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
                        <Actions key={`${p.base_url} ${p.model}`}>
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

/** One fact of the comparison of a run's models: its name and what each model (at each level) shows for it. */
type Fact = { name: string; cell: (r: Row) => ReactNode; tone?: (r: Row) => Tone | undefined };

/** The least width of a column of a run's tables (the row's name and each model at each level), in rem: the columns share the
 *  width evenly, and where it holds less than this for each of them the tables scroll sideways instead of squeezing. 8rem holds
 *  a figure and its unit on a line and lets the name and four columns share a tablet's row (at 11rem a 768 window scrolled
 *  them and hid the fourth). */
const RUN_COLUMN_MIN = 8;

const columnName = (r: Row) => (r.level?.level ? `${r.model.model} · ${r.level.level}` : r.model.model);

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
        ...columns.map((r) => ({ label: columnName(r), head: <Link href={runHref(run.id, r.model.id, { level: r.level?.level })}>{columnName(r)}</Link> })),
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

/** The facts of a table kept to the ones some model has a value for. */
const withValues = (models: ModelRun[], facts: Fact[], has: (r: Row, f: Fact) => boolean) => {
  const columns = rowsOf(models);
  return facts.filter((f) => columns.some((r) => has(r, f)));
};

const passTone = (run: RunT, score: number | null | undefined): Tone | undefined => (score == null ? undefined : score >= run.pass_score ? "ok" : "crit");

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
    ...(columns.some((r) => r.first && r.model.levels_note) ? [{ name: "levels", cell: (r: Row) => (r.first && r.model.levels_note ? <Text block>{r.model.levels_note}</Text> : "—") }] : []),
    ...(columns.some((r) => r.first && r.model.error) ? [{ name: "error", cell: (r: Row) => (r.first && r.model.error ? <ErrorText>{r.model.error}</ErrorText> : "—") }] : []),
  ];
  // the verdict of each role: the three of a chat model, the one of a decision model
  const roles = ["worker", "main", "decision", "decision_model"] as const;
  const verdicts: Fact[] = roles
    .filter((role) => columns.some((r) => r.level?.verdict?.[role]))
    .map((role) => ({
      name: roleLabel(role),
      cell: (r) => <Fit fit={r.level?.verdict?.[role]} href={runHref(run.id, r.model.id, { level: r.level?.level })} />,
    }));
  const categories = setup.categories.filter((c) => columns.some((r) => r.level?.scores && c.id in r.level.scores));
  const scores: Fact[] = categories.map((c) => ({
    name: c.label,
    cell: (r) => {
      const score = r.level?.scores?.[c.id];
      return score === undefined ? "—" : withRange(score.toFixed(0), r.level?.spread?.scores[c.id]);
    },
    tone: (r) => passTone(run, r.level?.scores?.[c.id]),
  }));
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
          <Measures
            run={run}
            models={run.models}
            facts={[
              { name: "tokens/s", cell: (r) => speedText(r.level?.speed?.tokens_per_s, r.level?.spread?.tokens_per_s, "tok/s", 1) },
              { name: "first token", cell: (r) => speedText(r.level?.speed?.ttft_ms, r.level?.spread?.ttft_ms, "ms") },
              { name: "wall time", cell: (r) => (r.level?.speed ? seconds(r.level.speed.wall_s) : "—") },
              { name: "requests", cell: (r) => r.level?.speed?.requests ?? "—" },
            ]}
          />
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
          <Actions>
            <Text>save as</Text>
            <Saves href={`/api/benchmarks/runs/${run.id}/export`} models={run.models} waiting={live ? "A run can be saved once it has finished or been stopped." : undefined} />
          </Actions>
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

/** What each level of the models did over its scenarios: the score, how many scenarios pass, the median time of one,
 *  the tokens written and characters of reasoning, and how many ended empty, were cut off by the output limit or failed. */
function LevelTable({ run, models }: { run: RunT; models: ModelRun[] }) {
  const sum = (r: Row) => r.level?.summary;
  const facts: Fact[] = [
    { name: "score", cell: (r) => (sum(r)?.score == null ? "—" : withRange(sum(r)!.score!.toFixed(0), sum(r)!.score_range)), tone: (r) => passTone(run, sum(r)?.score) },
    { name: "pass rate", cell: (r) => numberOrDash(sum(r)?.pass_rate, "%") },
    { name: "median time", cell: (r) => (sum(r)?.median_s == null ? "—" : timeRange(sum(r)!.median_s!, sum(r)!.time_range)) },
    { name: "tokens out", cell: (r) => (sum(r) ? count(sum(r)!.tokens_out) : "—") },
    { name: "reasoning", cell: (r) => (sum(r) ? `${count(sum(r)!.reasoning_chars)} chars` : "—") },
    { name: "empty", cell: (r) => (sum(r) ? sum(r)!.empty : "—"), tone: (r) => (sum(r) && sum(r)!.empty > 0 ? "warn" : undefined) },
    { name: "cut off", cell: (r) => (sum(r) ? sum(r)!.limit : "—"), tone: (r) => (sum(r) && sum(r)!.limit > 0 ? "warn" : undefined) },
    { name: "failed", cell: (r) => (sum(r) ? sum(r)!.failed : "—"), tone: (r) => (sum(r) && sum(r)!.failed > 0 ? "crit" : undefined) },
    ...(withValues(models, [{ name: "invalid replies", cell: (r: Row) => r.level?.invalid ?? "—" }], (r) => r.level?.invalid != null)),
  ];
  return <Measures run={run} models={models} facts={facts} />;
}

/** A verdict's reason with each number kept on the line of the word before it ("Tool calls 92", "reaches 80"): a narrow
 *  role column broke a reason after a category's name and stood its score alone at the start of the next line. */
export const reasonText = (reason: string) => reason.replace(/ (?=\d)/g, "\u00a0");

/** One role of a model: fits or not, and why; the word opens the model's page at that level. */
function Fit({ fit, href }: { fit: Schemas["Fit"] | undefined; href: string }) {
  if (!fit) return <Text>—</Text>;
  return (
    <Stack gap={1}>
      <Status tone={fit.fits === null ? "off" : fit.fits ? "ok" : "crit"} hollow={fit.fits === null} href={href}>
        {fit.fits === null ? "not rated" : fit.fits ? "fits" : "does not fit"}
      </Status>
      <Text block>
        {reasonText(fit.reason)}
      </Text>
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

/** What the machine was doing while each level of the models was played: the GPU, its memory and power, the processor and the memory. */
function HardwareTable({ run, models }: { run: RunT; models: ModelRun[] }) {
  const h = (r: Row) => r.level?.hardware;
  return (
    <Measures
      run={run}
      models={models}
      facts={[
        { name: "GPU busy", cell: (r) => peakText(h(r)?.gpu_util, percent) },
        { name: "VRAM", cell: (r) => memoryText(h(r)?.vram_used, h(r)?.vram_total) },
        { name: "GPU power", cell: (r) => peakText(h(r)?.power_w, watts) },
        { name: "CPU", cell: (r) => peakText(h(r)?.cpu, percent) },
        { name: "RAM", cell: (r) => memoryText(h(r)?.ram_used, h(r)?.ram_total) },
      ]}
    />
  );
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
            ["backend", <Address key="b">{m.base_url}</Address>],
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
 *  waiting: a run still goes, so there is nothing to save yet; the buttons are off and the title says why. */
function Saves({ href, models, waiting }: { href: string; models: ModelRun[]; waiting?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const join = href.includes("?") ? "&" : "?";
  if (waiting)
    return (
      <>
        {["JSON", "PDF"].map((name) => (
          <Button key={name} icon="download" disabled title={waiting}>
            {name}
          </Button>
        ))}
      </>
    );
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
    <>
      <LinkButton icon="download" href={`${href}${join}format=json`} download>
        JSON
      </LinkButton>
      <Button icon="download" disabled={busy} aria-busy={busy} title={busy ? "Drawing the charts and building the file…" : undefined} onClick={savePdf}>
        PDF
      </Button>
      {error && <ErrorText>{error}</ErrorText>}
    </>
  );
}

const together = (text: string) => text.replaceAll(" ", "\u00a0");
/** A reading and its context ("12.0 GB" and "of 25.8 GB", "91 %" and "(avg 74 %)"): each part keeps its words together, so
 *  a cell narrower than the whole reading (a stacked row's figure) breaks it between the parts only. */
const reading = (...parts: string[]) => parts.map(together).join(" ");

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
      <Fold wrap title={s.title} tag={s.score.toFixed(0)} tagTone={tone(s.score)} meta={level} keepMeta={Boolean(level)}>
        <Played s={s} category={category} only={only?.(s)} />
      </Fold>
    );
  }
  const scores = attempts.map((a) => a.score);
  const middle = median(scores);
  return (
    <Fold wrap title={attempts[0].title} tag={withRange(middle.toFixed(0), [Math.min(...scores), Math.max(...scores)])} tagTone={tone(middle)} meta={`${level ? `${level} · ` : ""}${attempts.length} attempts`} keepMeta>
      {attempts.map((s) => (
        <Fold key={s.id} inline nested title={`attempt ${s.attempt ?? 1}`} tag={s.score.toFixed(0)} tagTone={tone(s.score)}>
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
        {`${Math.round(s.judge.score * 100)} of 100`}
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
        <Code wrap maxHeight={320}>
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

// ---- two or more runs side by side ------------------------------------------------------------------------------------------

/** Tick the runs to compare (two or more, as many as there are). */
function ComparePick({ runs, now }: { runs: RunT[]; now: number }) {
  const [ticked, setTicked] = useState<number[]>([]);
  const tick = (id: number, on: boolean) => setTicked(on ? [...ticked, id] : ticked.filter((x) => x !== id));
  return (
    <Pane label="Compare runs" title="Compare runs">
      <Pad>
        <Text block>
          The runs are put side by side: how they were set up, then the verdicts, the scores of every category, the speed and every scenario.
        </Text>
        <Table stack head={[{ label: "run", name: true }, { label: "status", role: "status" }, { label: "attempts", role: "number" }, { label: "started", role: "time" }, "models"]}>
          <tbody>
            {runs.map((r) => (
              <Tr key={r.id}>
                <Td nowrap>
                  <Checkbox label={`Run #${r.id}`} checked={ticked.includes(r.id)} onChange={(on) => tick(r.id, on)} />
                </Td>
                <Td nowrap>
                  <Status tone={RUN_TONE[r.status]} blink={r.status === "running"}>
                    {r.status}
                  </Status>
                </Td>
                <Td nowrap right>
                  {attemptsOf(r)}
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
        <Actions>
          {ticked.length < 2 ? (
            <Button variant="primary" icon="test" disabled>
              compare
            </Button>
          ) : (
            <LinkButton variant="primary" icon="test" href={compareHref([...ticked].sort((a, b) => a - b))}>
              compare
            </LinkButton>
          )}
          <Meta>{ticked.length < 2 ? "tick two or more runs" : `${ticked.length} runs`}</Meta>
        </Actions>
      </Pad>
    </Pane>
  );
}

/** What a model of a run is called across runs: the same model, played the same way, at the same level. */
type Entry = { key: string; label: string; model: string; level: LevelRun["level"]; role: ModelRun["role"] };
const entryKey = (m: ModelRun, level: LevelRun["level"]) => `${m.role}|${m.model}|${level ?? ""}`;
const entryLabel = (m: ModelRun, level: LevelRun["level"]) => `${m.model}${m.role === "decision" ? " (decision model)" : ""}${level ? ` · ${level}` : ""}`;

function entriesOf(runs: RunT[]): Entry[] {
  const seen = new Map<string, Entry>();
  for (const run of runs)
    for (const m of run.models)
      for (const level of m.levels.length === 0 ? [null] : m.levels.map((l) => l.level)) {
        const key = entryKey(m, level);
        if (!seen.has(key)) seen.set(key, { key, label: entryLabel(m, level), model: m.model, level, role: m.role });
      }
  return [...seen.values()];
}

/** The level of `entry` in `run`, if the run played it. */
const levelIn = (run: RunT, entry: Entry): LevelRun | undefined => run.models.find((m) => m.role === entry.role && m.model === entry.model)?.levels.find((l) => l.level === entry.level);

/** The page of the model an entry is in a run, at its level (and one scenario of it): where a cell of the comparison leads. */
const modelHref = (run: RunT, entry: Entry, scenario?: string) => {
  const model = run.models.find((m) => m.role === entry.role && m.model === entry.model);
  return model ? runHref(run.id, model.id, { level: entry.level, scenario }) : undefined;
};
/** A cell's words as a link to that model's page, where the run has the model. */
const toModel = (href: string | undefined, text: ReactNode) => (href ? <Link href={href}>{text}</Link> : text);

function fitText(role: string, fit: Schemas["Fit"] | undefined, href?: string) {
  if (!fit) return null;
  const verdict = fit.fits === null ? "not rated" : fit.fits ? "fits" : "does not fit";
  // the role and its verdict read as one line ("change filing does not fit") where the run's column holds it; narrower the
  // line breaks between them only (each part keeps its words together, one string: no gap between boxes to underline)
  return (
    <Status key={role} tone={fit.fits === null ? "off" : fit.fits ? "ok" : "crit"} hollow={fit.fits === null} href={href}>
      {reading(roleLabel(role), verdict)}
    </Status>
  );
}

/** The least width of a column of the comparison (the row's name and each compared run), in rem: the columns share the width of
 *  the comparison evenly, and where it holds less than this for each of them its tables scroll sideways instead of squeezing.
 *  The same least as a run's columns (RUN_COLUMN_MIN). */
const COMPARE_COLUMN_MIN = 8;

function CompareView({ ids }: { ids: number[] }) {
  const query = ids.map((id) => `ids=${id}`).join("&");
  const data = usePoll(() => api.get<Comparison>(`/api/benchmarks/compare?${query}`), 60_000, [query]);
  useStream(["benchmark"], data.reload);
  const c = data.data;
  if (!c)
    return (
      <Pane label="Comparison">
        <Pad>{data.error ? <ErrorText>{data.error}</ErrorText> : <Text>Loading…</Text>}</Pad>
      </Pane>
    );
  const entries = entriesOf(c.runs);
  // the row's name and the compared runs are equal columns that share the whole width of the comparison: their cells wrap
  // within them, so every table of the comparison is as wide as the next and a run's values stand under each other from table
  // to table; where a column would get less than COMPARE_COLUMN_MIN the table scrolls sideways instead of squeezing them, the
  // row's name standing still (a comparison is a table at every width, never stacked).
  // `role` is what the first column holds (a model of the runs)
  const least = `${(c.runs.length + 1) * COMPARE_COLUMN_MIN}rem`;
  const head = (first: string, role?: "source") => [
    { label: first, role },
    ...c.runs.map((r) => ({ label: `Run #${r.id}`, head: <Link href={runHref(r.id)}>{`Run #${r.id}`}</Link> })),
  ];
  const levelCell = (run: RunT, e: Entry, show: (l: LevelRun) => React.ReactNode) => {
    const l = levelIn(run, e);
    return l ? show(l) : "—";
  };
  const categories = c.runs.flatMap((r) => r.models.flatMap((m) => m.levels.flatMap((l) => Object.keys(l.scores ?? {}))));
  const categoryIds = [...new Set(categories)];
  // the scenario rows: every (model, level, scenario) any run played, found again in the other runs by its names
  const modelOf = new Map(c.runs.flatMap((r) => r.models.map((m) => [m.id, { run: r.id, model: m }] as const)));
  const stat = (runId: number, e: Entry, scenarioId: string) =>
    c.scenarios.find((s) => modelOf.get(s.model_id)?.run === runId && entryKey(modelOf.get(s.model_id)!.model, s.level ?? null) === e.key && s.scenario_id === scenarioId);
  const scenarioRows = entries.flatMap((e) => {
    const ids = new Set<string>();
    for (const s of c.scenarios) {
      const owner = modelOf.get(s.model_id);
      if (owner && entryKey(owner.model, s.level ?? null) === e.key) ids.add(s.scenario_id);
    }
    return [...ids].map((scenarioId) => ({ entry: e, scenarioId, title: c.scenarios.find((s) => s.scenario_id === scenarioId)!.title }));
  });
  return (
    <Pane bare label="Comparison">
      <PanelLanes>
      <Panel title="Runs side by side" meta={`${c.runs.length} runs`} aside={
          <Actions>
            {/* (picking other runs is the page head's "compare runs") */}
            <Saves href={`/api/benchmarks/compare/export?${query}`} models={c.runs.flatMap((r) => r.models)} waiting={c.runs.some((r) => r.status === "running") ? "A comparison can be saved once every run in it has finished or been stopped." : undefined} />
          </Actions>
        }
      >
        <Table fit columnsWith="compare" minWidth={least} head={head("")}>
          <tbody>
            {(
              [
                ["started", (r: RunT) => <Text nowrap>{ago(r.started_at, Date.now() / 1000)}</Text>],
                ["judge", (r: RunT) => r.judge || "—"],
                ["pass score", (r: RunT) => `${r.pass_score} of 100`],
                ["thinking levels", (r: RunT) => (r.levels ? r.levels.join(", ") : "as configured")],
                ["attempts per scenario", (r: RunT) => String(attemptsOf(r))],
                ["models", (r: RunT) => r.models.map((m, i) => <Fragment key={m.id}>{i > 0 && ", "}<Text whole><Link href={runHref(r.id, m.id)}>{m.model}</Link></Text></Fragment>)],
              ] as [string, (r: RunT) => ReactNode][]
            ).map(([name, show]) => (
              <Tr key={name}>
                {/* a row's name wraps like the cells beside it: kept on one line it widened its column past the other tables' */}
                <Td wrap>{name}</Td>
                {c.runs.map((r) => (
                  <Td key={r.id} wrap>
                    {show(r)}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel title="Verdicts" note="can the model do the job?">
        <Table fit columnsWith="compare" minWidth={least} head={head("model", "source")}>
          <tbody>
            {entries.map((e) => (
              <Tr key={e.key}>
                <Td wrap>{e.label}</Td>
                {c.runs.map((r) => (
                  <Td key={r.id} wrap>
                    <Stack gap={1}>{levelCell(r, e, (l) => Object.entries(l.verdict ?? {}).map(([role, fit]) => fitText(role, fit, modelHref(r, e))))}</Stack>
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel title="Scores" note="0–100 per category; the median, the lowest and highest in brackets when a run played a scenario several times">
        <Table fit columnsWith="compare" minWidth={least} head={head("model · category")}>
          <tbody>
            {entries.flatMap((e) =>
              categoryIds
                .filter((cat) => c.runs.some((r) => levelIn(r, e)?.scores?.[cat] !== undefined))
                .map((cat) => (
                  <Tr key={`${e.key}|${cat}`}>
                    <Td wrap>
                      <Parts>
                        {e.label}
                        {cat.replaceAll("_", " ")}
                      </Parts>
                    </Td>
                    {c.runs.map((r) => {
                      const l = levelIn(r, e);
                      const score = l?.scores?.[cat];
                      return (
                        <Td key={r.id} nowrap tone={score === undefined ? undefined : score >= r.pass_score ? "ok" : "crit"}>
                          {score === undefined ? "—" : toModel(modelHref(r, e), withRange(score.toFixed(0), (l?.spread as Spread | null | undefined)?.scores[cat]))}
                        </Td>
                      );
                    })}
                  </Tr>
                )),
            )}
          </tbody>
        </Table>
      </Panel>
      <Panel title="Speed" note="tokens per second and time to the first token">
        <Table fit columnsWith="compare" minWidth={least} head={head("model", "source")}>
          <tbody>
            {entries.map((e) => (
              <Tr key={e.key}>
                <Td wrap>{e.label}</Td>
                {c.runs.map((r) => (
                  <Td key={r.id} wrap>
                    {levelCell(r, e, (l) =>
                      l.speed ? toModel(
                          modelHref(r, e),
                          <Parts>
                            {speedText(l.speed.tokens_per_s, l.spread?.tokens_per_s, "tok/s", 1)}
                            {speedText(l.speed.ttft_ms, l.spread?.ttft_ms, "ms")}
                          </Parts>,
                        ) : "—",
                    )}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      <Panel title="Levels" note="what each thinking level did, over its scenarios">
        <Table fit columnsWith="compare" minWidth={least} head={head("model", "source")}>
          <tbody>
            {entries.map((e) => (
              <Tr key={e.key}>
                <Td wrap>{e.label}</Td>
                {c.runs.map((r) => (
                  <Td key={r.id} wrap>
                    {levelCell(r, e, (l) =>
                      l.summary ? (
                        <Stack gap={1}>
                          <Text>
                            {toModel(
                              modelHref(r, e),
                              <Parts>
                                {together(`score ${l.summary.score == null ? "—" : withRange(l.summary.score.toFixed(0), l.summary.score_range)}`)}
                                {together(`pass ${numberOrDash(l.summary.pass_rate, "%")}`)}
                              </Parts>,
                            )}
                          </Text>
                          <Meta>
                            <Parts>
                              {`median ${l.summary.median_s == null ? "—" : timeRange(l.summary.median_s, l.summary.time_range)}`}
                              {`${count(l.summary.tokens_out)} tokens out`}
                            </Parts>
                          </Meta>
                        </Stack>
                      ) : (
                        "—"
                      ),
                    )}
                  </Td>
                ))}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      {/* the scenarios, many rows: one more panel of a lane */}
      <Panel title="Scenarios" note="score of every scenario; the median, the lowest and highest in brackets when it was played several times">
        <Table fit columnsWith="compare" minWidth={least} head={head("scenario")}>
          <tbody>
            {scenarioRows.map(({ entry, scenarioId, title }) => (
              <Tr key={`${entry.key}|${scenarioId}`}>
                <Td wrap>
                  <Stack gap={1}>
                    <Text>{title}</Text>
                    <Meta>{entry.label}</Meta>
                  </Stack>
                </Td>
                {c.runs.map((r) => {
                  const st = stat(r.id, entry, scenarioId);
                  return (
                    <Td key={r.id} nowrap tone={st ? (st.score >= r.pass_score ? "ok" : "crit") : undefined}>
                      {st ? toModel(modelHref(r, entry, scenarioId), `${withRange(st.score.toFixed(0), st.score_range)}${st.failed > 0 ? ` · ${st.failed} failed` : ""}`) : "—"}
                    </Td>
                  );
                })}
              </Tr>
            ))}
          </tbody>
        </Table>
      </Panel>
      </PanelLanes>
    </Pane>
  );
}
