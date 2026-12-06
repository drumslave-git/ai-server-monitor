import { useEffect, useState } from "react";
import { useAutomation } from "../automation";
import { api, type StatusResponse } from "../api";
import { callsOfHref, jobEditHref, jobHref, jobsHref, RunRef, runFindingsHref, runHref } from "../components/EntityRefs";
import { ExplainButton } from "../components/Explain";
import { Findings } from "../components/Findings";
import { ago, clock, until } from "../fmt";
import { errorText, findingCounts, firstLine, galleryHref, lastReading, newCheckHref, runJob, scheduleWord, STATUS_LEVEL, STATUS_TEXT, STATUS_WORD, useRunning, type CheckTile, type Job, type JobRun } from "../jobs";
import {
  Actions,
  Button,
  Code,
  Counter,
  Counters,
  Empty,
  ErrorText,
  Hero,
  Lane,
  Legend,
  Link,
  metricText,
  LinkButton,
  Meta,
  Notice,
  Panel,
  Schedule,
  Split,
  Status,
  Text,
  type ScheduleRun,
  type Tone,
} from "../kit";
import { Sparkline, Tile, TileGrid, TileMetric } from "../kit/metrics";
import { useStream } from "../live";
import { InlineMarkdown, useNow, usePoll } from "../ui";

/** The clock of the lanes: half-hour slots, twelve hours back and three ahead. */
const SLOT_S = 1800;
const PAST_SLOTS = 24;
const FUTURE_SLOTS = 6;

type SummaryState = NonNullable<StatusResponse["overall"]>["summaries"][number];

export function DashboardPage() {
  const status = usePoll(() => api.get<StatusResponse>("/api/status"), 30_000);
  const jobs = usePoll(() => api.get<{ jobs: Job[] }>("/api/jobs"), 30_000);
  const tiles = usePoll(() => api.get<CheckTile[]>("/api/checks/tiles"), 30_000);
  const { state: auto } = useAutomation();
  const now = useNow();
  const items = jobs.data?.jobs ?? [];
  const running = useRunning(jobs.data?.jobs);
  const history = useRunHistory(items);
  useStream(["job.finished", "automation"], () => {
    status.reload();
    jobs.reload();
    tiles.reload();
    history.reload();
  });

  if ((status.error && !status.data) || (jobs.error && !jobs.data)) return <ErrorText>Backend unreachable: {status.error ?? jobs.error}</ErrorText>;
  if (!status.data || !jobs.data) return <Meta>Loading…</Meta>;
  const s = status.data;
  const paused = Boolean(auto?.paused);
  const summaries = items.filter((j) => j.kind === "summary");
  const enabled = summaries.filter((j) => j.enabled);
  const states: Record<string, SummaryState> = Object.fromEntries((s.overall?.summaries ?? []).map((x) => [x.slug, x]));
  const topics = items.filter((j) => j.kind !== "summary");
  // what the summaries said about each job, the newest summary run winning
  const clauses: Record<string, string> = {};
  for (const job of [...enabled].sort((a, b) => (a.last_run?.finished ?? 0) - (b.last_run?.finished ?? 0)))
    for (const t of job.last_run?.topics ?? []) clauses[t.slug] = t.clause;
  const withFindings = enabled.filter((j) => (j.last_run?.findings ?? []).length > 0);
  const findings = withFindings.reduce((n, j) => n + (j.last_run?.findings.length ?? 0), 0);

  return (
    <>
      {!s.llm_configured && (
        <Notice title="No model is configured, so no job can run. A model without its Context size does not count.">
          <a href="#/settings/llm">Open the model settings</a>
        </Notice>
      )}
      {enabled.length === 0 ? (
        <Panel>
          <Hero meta="no summary is on" headline="Nothing sums up the checks yet">
            <Text dim block>
              A summary reads the runs of its checks and sets the status shown here.{" "}
              {summaries.length > 0 ? "Turn one on, or create one, on the Jobs page." : "Create one on the Jobs page."}
            </Text>
            <Actions>
              <LinkButton variant="primary" icon="jobs" href="#/jobs">
                open jobs
              </LinkButton>
            </Actions>
          </Hero>
        </Panel>
      ) : (
        <Split stretch>
          {enabled.map((job) => (
            <SummaryCard key={job.slug} job={job} state={states[job.slug]} running={running.has(job.slug)} paused={paused && job.kind === "summary"} now={now} />
          ))}
        </Split>
      )}

      <CheckTiles tiles={tiles.data ?? []} now={now} />

      <Panel
        title="Checks and summaries on the clock"
        meta="one cell = 30 minutes · the last 12 h, then the next 3 h"
        aside={
          <Legend>
            <Status tone="ok" plain href={jobsHref({ status: "ok" })}>ok</Status>
            <Status tone="warn" plain href={jobsHref({ status: "warn" })}>warning</Status>
            <Status tone="crit" plain href={jobsHref({ status: "crit" })}>critical</Status>
            <Status tone="info" plain href={jobsHref({ status: "running" })}>running</Status>
            <Status tone="next" plain>scheduled</Status>
          </Legend>
        }
      >
        {items.length === 0 ? (
          <Empty>
            No jobs yet. <a href="#/jobs/new">Create one</a>
          </Empty>
        ) : (
          [...topics, ...summaries].map((job) => (
            <JobLane key={job.slug} job={job} runs={history.data[job.slug] ?? []} clause={clauses[job.slug]} running={running.has(job.slug)} paused={paused && job.kind === "summary"} now={now} />
          ))
        )}
      </Panel>

      {withFindings.length > 0 && (
        <Panel
          title="Findings"
          meta={
            withFindings.length === 1 ? (
              `${findings} from ${withFindings[0].name}`
            ) : (
              <>
                {findings} from <Link href={jobsHref({ kind: "summary" })}>{withFindings.length} summaries</Link>
              </>
            )
          }
        >
          {withFindings.map((job) => (
            <Findings key={job.slug} findings={job.last_run?.findings ?? []} runId={job.last_run?.id} source={withFindings.length > 1 && job.last_run ? <RunRef slug={job.slug} id={job.last_run.id}>{job.name}</RunRef> : undefined} />
          ))}
        </Panel>
      )}
    </>
  );
}

/** The recent runs of every job, as marks for its lane. One request per job, refreshed every minute. */
function useRunHistory(jobs: Job[]) {
  const slugs = jobs.map((j) => j.slug).join(",");
  const poll = usePoll(async () => {
    const entries = await Promise.all(
      jobs.map(async (job) => {
        const res = await api.get<{ items: JobRun[] }>(`/api/jobs/${encodeURIComponent(job.slug)}/runs?limit=${PAST_SLOTS + 1}`);
        return [job.slug, res.items.map((r): ScheduleRun => ({ at: r.started, tone: STATUS_LEVEL[r.status] }))] as const;
      }),
    );
    return Object.fromEntries(entries);
  }, 60_000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => poll.reload(), [slugs]);
  return { data: poll.data ?? ({} as Record<string, ScheduleRun[]>), reload: poll.reload };
}

function JobLane({ job, runs, clause, running, paused, now }: { job: Job; runs: ScheduleRun[]; clause?: string; running: boolean; paused: boolean; now: number }) {
  const run = job.last_run ?? null;
  const tone: Tone = running ? "info" : !job.enabled || !run ? "off" : STATUS_LEVEL[run.status];
  const said = run && job.enabled && !running ? (run.status === "error" ? (run.error ?? "the run failed") : clause || firstLine(run.summary) || "no summary") : null;
  const line =
    said === null ? (
      running ? (
        run ? "running now" : "first run in progress"
      ) : !job.enabled ? (
        "turned off"
      ) : (
        "waiting for its first run"
      )
    ) : (
      <Link href={runHref(job.slug, run!.id)}>{run!.status === "error" ? said : <InlineMarkdown text={said} />}</Link>
    );
  const next = !job.enabled ? null : paused ? "schedule paused" : job.next_run ? `next ${until(job.next_run, now)}` : null;
  const when = (
    <>
      {run?.finished ? <Link href={callsOfHref("job", job.slug)}>ran {ago(run.finished, now)}</Link> : null}
      {run?.finished && next ? " · " : null}
      {next}
    </>
  );
  return (
    <Lane name={job.name} tone={tone} blink={running} href={`#/jobs/${job.slug}`} line={line} when={when}>
      <Schedule
        runs={runs}
        now={now}
        slot={SLOT_S}
        past={PAST_SLOTS}
        future={FUTURE_SLOTS}
        next={job.enabled && !paused ? job.next_run : null}
        every={job.interval_s}
      />
    </Lane>
  );
}

/** One enabled summary: its state, headline and counts, when it ran and runs next, run now. */
function SummaryCard({ job, state, running, paused, now }: { job: Job; state: SummaryState | undefined; running: boolean; paused: boolean; now: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = job.last_run ?? null;
  const result = state?.status ?? null;
  const finished = state?.finished ?? run?.finished ?? null;
  const tone: Tone = result ? STATUS_LEVEL[result] : "off";
  const counts = findingCounts(run?.findings);
  const jobsWord = `${job.members.length} check${job.members.length === 1 ? "" : "s"}`;
  const next = paused ? "schedule paused" : job.next_run ? `next ${until(job.next_run, now)}` : null;

  const start = () => {
    setBusy(true);
    setError(null);
    runJob(job.slug).then(
      () => setBusy(false),
      (e) => {
        setBusy(false);
        setError(errorText(e));
      },
    );
  };

  return (
    <Panel hazard={result === "crit" || result === "error" ? "crit" : undefined} flex="1 1 460px">
      <Hero
        compact
        meta={
          <>
            <Link href={jobHref(job.slug)}>{job.name}</Link> · <Link href={jobEditHref(job.slug)}>{scheduleWord(job)}</Link>
            {finished ? (
              <>
                {" · "}
                <span title={clock(finished)}>
                  <Link href={callsOfHref("job", job.slug)}>ran {ago(finished, now)}</Link>
                </span>
              </>
            ) : null}
            {next && (
              <>
                {" · "}
                <Link href={jobHref(job.slug)}>{next}</Link>
              </>
            )}
            {" · "}
            <a href={`#/jobs/${job.slug}`} aria-label={`History of ${job.name}`}>
              history
            </a>
          </>
        }
        status={
          running ? (
            <Status tone="info" blink>
              running: sums up its {jobsWord}
            </Status>
          ) : undefined
        }
        word={result ? STATUS_TEXT[result] : undefined}
        tone={tone}
        headline={
          result ? (
            state?.headline || firstLine(run?.summary) ? (
              <Link href={run ? runHref(job.slug, run.id) : jobHref(job.slug)}>
                <InlineMarkdown text={state?.headline || firstLine(run?.summary)} />
              </Link>
            ) : (
              `${job.name} has no headline`
            )
          ) : (
            `${job.name} has not run yet`
          )
        }
        aside={
          run ? (
            <Counters flex="1 1 220px">
              <Counter size="sm" value={counts.crit} label="critical" tone={counts.crit ? "crit" : "off"} href={runFindingsHref(job.slug, run.id, "crit")} />
              <Counter size="sm" value={counts.warn} label="warning" tone={counts.warn ? "warn" : "off"} href={runFindingsHref(job.slug, run.id, "warn")} />
              <Counter size="sm" value={counts.info} label="info" tone={counts.info ? "info" : "off"} href={runFindingsHref(job.slug, run.id, "info")} />
            </Counters>
          ) : undefined
        }
      >
        {run?.status === "error" && run.error && run.error.trim() !== state?.headline && <Code wrap>{run.error}</Code>}
        {error && <ErrorText>{error}</ErrorText>}
        <Actions>
          <Button
            variant="primary"
            icon={running ? "running" : "run"}
            onClick={start}
            disabled={busy || running}
            title={`Sums up the runs of its ${jobsWord}`}
            aria-label={`Run ${job.name} now: sums up its ${jobsWord}`}
          >
            {running ? "running…" : "run now"}
          </Button>
          {run && <ExplainButton runId={run.id} />}
        </Actions>
      </Hero>
    </Panel>
  );
}

/** Where the browser keeps the places of the tiles. */
const TILES_LAYOUT_KEY = "asm.dashboard.tiles";

/** One tile per check: its status, when it last ran, and each number it measures as a value with a sparkline. */
function CheckTiles({ tiles, now }: { tiles: CheckTile[]; now: number }) {
  return (
    <Panel title="Checks" meta={<Link href={jobsHref({ kind: "check" })}>{tiles.length}</Link>} pad={tiles.length > 0}>
      {tiles.length === 0 ? (
        <Empty>
          No checks yet. <a href={newCheckHref}>Write one</a> or <a href={galleryHref()}>add one from the gallery</a>
        </Empty>
      ) : (
        <TileGrid
          storageKey={TILES_LAYOUT_KEY}
          tiles={tiles.map((t) => ({
            id: t.slug,
            metrics: t.metrics.length,
            content: (
              <Tile
                name={t.name}
                href={jobHref(t.slug)}
                status={
                  t.status ? (
                    <Status tone={STATUS_LEVEL[t.status]} blink={t.status === "running"} href={jobsHref({ status: t.status })}>
                      {STATUS_WORD[t.status]}
                    </Status>
                  ) : (
                    <Status tone="off" hollow>
                      never run
                    </Status>
                  )
                }
                meta={t.last_run ? <span title={clock(t.last_run)}>ran {ago(t.last_run, now)}</span> : undefined}
              >
                {t.metrics.map((m) => (
                  <TileMetric key={m.label} label={m.label} value={metricText(lastReading(m), m.uom)}>
                    <Sparkline label={m.label} points={m.points as [number, number][]} warn={m.warn_value} crit={m.crit_value} min={m.min} max={m.max} />
                  </TileMetric>
                ))}
              </Tile>
            ),
          }))}
        />
      )}
    </Panel>
  );
}
