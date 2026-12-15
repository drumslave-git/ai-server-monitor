import { useEffect, useState } from "react";
import { useAutomation } from "../automation";
import { api, type StatusResponse } from "../api";
import { callsOfHref, jobEditHref, jobHref, jobsHref, RunRef, runFindingsHref, runHref } from "../components/EntityRefs";
import { ExplainButton } from "../components/Explain";
import { Findings } from "../components/Findings";
import { ago, clock, plural, until } from "../fmt";
import { errorText, findingCounts, firstLine, runJob, scheduleWord, STATUS_LEVEL, STATUS_TEXT, useRunning, type Job, type JobRun } from "../jobs";
import {
  Actions,
  Button,
  Clock,
  Code,
  Cols,
  Column,
  Counter,
  Counters,
  Empty,
  ErrorText,
  Hero,
  Lane,
  Legend,
  Link,
  LinkButton,
  Notice,
  PageHeader,
  Pane,
  Panel,
  Schedule,
  Overview,
  Parts,
  Status,
  Text,
  type ScheduleRun,
  type Tone,
} from "../kit";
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
  const { state: auto } = useAutomation();
  const now = useNow();
  const items = jobs.data?.jobs ?? [];
  const running = useRunning(jobs.data?.jobs);
  const history = useRunHistory(items);
  useStream(["job.finished", "automation"], () => {
    status.reload();
    jobs.reload();
    history.reload();
  });

  if (!status.data || !jobs.data)
    return (
      <>
        <PageHeader title="Dashboard" />
        {(status.error && !status.data) || (jobs.error && !jobs.data) ? <ErrorText>Backend unreachable: {status.error ?? jobs.error}</ErrorText> : <Text>Loading…</Text>}
      </>
    );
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

  const clock = (
    <Panel
      title="Checks and summaries on the clock"
      meta={<Parts>{"one cell = 30 minutes"}{"the last 12 h, then the next 3 h"}</Parts>}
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
        <Clock>
          {[...topics, ...summaries].map((job) => (
            <JobLane key={job.slug} job={job} runs={history.data[job.slug] ?? []} clause={clauses[job.slug]} running={running.has(job.slug)} paused={paused && job.kind === "summary"} now={now} />
          ))}
        </Clock>
      )}
    </Panel>
  );

  return (
    <>
      <PageHeader title="Dashboard" />
      {!s.llm_configured && (
        <Notice title="No model is configured, so no job can run. A model without its Context size does not count.">
          <a href="#/settings/llm">Open the model settings</a>
        </Notice>
      )}
      {/* the cards and the clock; the findings stand beside them from L, under them below. The clock stands under the cards,
          or beside them where the lead has the room (Overview wide) */}
      <Cols from="l">
        <Column gap={4}>
          {enabled.length === 0 ? (
            <>
              <Panel>
                <Hero meta="no summary is on" headline="Nothing sums up the checks yet">
                  <Text block>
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
              {clock}
            </>
          ) : (
            <Overview wide={clock}>
              {enabled.map((job) => (
                <SummaryCard key={job.slug} job={job} state={states[job.slug]} running={running.has(job.slug)} paused={paused && job.kind === "summary"} now={now} />
              ))}
            </Overview>
          )}
        </Column>

        {withFindings.length > 0 && (
          <Pane assist bare label="Findings">
            <Panel
              title="Findings"
              meta={
                withFindings.length === 1 ? (
                  `${plural(findings, "finding")} from ${withFindings[0].name}`
                ) : (
                  <>
                    {plural(findings, "finding")} from <Link href={jobsHref({ kind: "summary" })}>{withFindings.length} summaries</Link>
                  </>
                )
              }
            >
              <Findings
                runs={withFindings.map((job) => ({
                  findings: job.last_run?.findings ?? [],
                  runId: job.last_run?.id,
                  source: withFindings.length > 1 && job.last_run ? <RunRef slug={job.slug} id={job.last_run.id}>{job.name}</RunRef> : undefined,
                }))}
              />
            </Panel>
          </Pane>
        )}
      </Cols>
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
    <Parts>
      {run?.finished ? <Link href={callsOfHref("job", job.slug)}>ran {ago(run.finished, now)}</Link> : null}
      {next}
    </Parts>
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
  // the status's state of the summary, or else its last finished run: a summary that ran never reads "has not run yet"
  // beside "ran 5m ago"
  const result = state?.status ?? (run?.finished && run.status !== "running" ? run.status : null);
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
    <Panel hazard={result === "crit" || result === "error" ? "crit" : undefined}>
      <Hero
        compact
        meta={
          <Parts>
            <Link href={jobHref(job.slug)}>{job.name}</Link>
            <Link href={jobEditHref(job.slug)}>{scheduleWord(job)}</Link>
            {finished ? (
              <span title={clock(finished)}>
                <Link href={callsOfHref("job", job.slug)}>ran {ago(finished, now)}</Link>
              </span>
            ) : null}
            {next ? <Link href={jobHref(job.slug)}>{next}</Link> : null}
            <a href={`#/jobs/${job.slug}`} aria-label={`History of ${job.name}`}>
              history
            </a>
          </Parts>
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
            <Counters>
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
            aria-label={`${running ? "running…" : "run now"}: ${job.name}, sums up its ${jobsWord}`}
          >
            {running ? "running…" : "run now"}
          </Button>
          {run && <ExplainButton runId={run.id} />}
        </Actions>
      </Hero>
    </Panel>
  );
}
