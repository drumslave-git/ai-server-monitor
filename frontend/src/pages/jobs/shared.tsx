// What the pages of the Jobs section share: the names of the summaries, one job's state in a row, the schedule fields, a run fetched by id.
import { useEffect, useState } from "react";
import { JobRef, jobEditHref, jobsHref, runHref } from "../../components/EntityRefs";
import { api } from "../../api";
import type { components } from "../../api-types";
import { ago, clock, until } from "../../fmt";
import { cronText, errorText, STATUS_LEVEL, STATUS_WORD, UNITS, whereWord, type Job, type JobRun } from "../../jobs";
import { Button, Column, EntityList, Field, IconButton, Inline, Input, Link, Meta, Parts, Segmented, Select, Status, Text, type Choice, type Tone } from "../../kit";
import { useNewestRead, useNow } from "../../ui";

export type JobListResponse = components["schemas"]["JobList"];

/** Summary slug → name, for "in Health, Daily" and "with Health, Daily". */
export const summaryNames = (jobs: Job[]) => Object.fromEntries(jobs.filter((j) => j.kind === "summary").map((j) => [j.slug, j.name]));

export const hasSchedule = (job: Pick<Job, "interval_s" | "cron"> | undefined) => Boolean(job && (job.interval_s || job.cron));

/** The API's notice of the last save ("its own schedule was removed"), shown on the page the save leads to. */
let savedNotice: { slug: string; text: string } | null = null;
export const setSavedNotice = (notice: { slug: string; text: string } | null) => {
  savedNotice = notice;
};
export const getSavedNotice = () => savedNotice;

/** The slug field of a job's form: the server's rule (`^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$`, 2–40 characters). */
export const SLUG_PATTERN = "[a-z0-9][a-z0-9_\\-]*(:[a-z0-9][a-z0-9_\\-]*)*";
export const SLUG_TITLE = "Lower-case letters, digits, - and _; parts joined by a colon";
export const SLUG_RENAME_HELP = "Its id in links and logs. Changing it keeps its runs and history; links to the old slug stop working.";

/** What whereWord says, with the summaries a job is in as links. */
export function Where({ job, names }: { job: Pick<Job, "slug" | "kind" | "summaries" | "interval_s" | "cron">; names: Record<string, string> }) {
  if (job.kind === "check" && job.summaries.length)
    // "with": it runs with them (the part after it says "in 10m"); the word stays on the line of the first summary's name
    return <EntityList lead="with" items={job.summaries.map((slug) => <JobRef key={slug} summary slug={slug} name={names[slug]} />)} />;
  // its schedule: the words open the form that sets it
  return job.interval_s || job.cron ? <Link href={jobEditHref(job.slug)}>{whereWord(job, names)}</Link> : <>{whereWord(job, names)}</>;
}

/** A job's last result, one line: its state (a link to the list of jobs in that state), then when the run finished (a link to
 *  the run). The line breaks between the two where its column is narrow. */
export function LastResult({ job, running, now }: { job: Job; running: boolean; now: number }) {
  const run = job.last_run;
  if (running)
    return (
      <Status tone="info" blink href={jobsHref({ status: "running" })}>
        running
      </Status>
    );
  if (!run)
    return (
      <Status tone="off" hollow>
        never run
      </Status>
    );
  return (
    <Status tone={STATUS_LEVEL[run.status]}>
      <Parts>
        <Link href={jobsHref({ status: run.status })}>{STATUS_WORD[run.status]}</Link>
        <Meta title={run.finished ? clock(run.finished) : undefined}>
          <Link href={runHref(job.slug, run.id)}>{ago(run.finished, now)}</Link>
        </Meta>
      </Parts>
    </Status>
  );
}

/** When it runs next: its own schedule, or (a job in summaries) the soonest of its summaries, named after the time when it is
 *  in more than one ("in 10m with Daily"; the schedule before it names its summary when it is in one). One part of a line. */
export function NextRun({ job, paused, now, via = [] }: { job: Job; paused: boolean; now: number; via?: Job[] }) {
  if (!job.enabled)
    return (
      <Text kind="data">
        off
      </Text>
    );
  if (paused && job.kind === "summary")
    return (
      <Text kind="data">
        paused
      </Text>
    );
  const soonest = via.filter((s) => s.enabled && s.next_run).sort((a, b) => (a.next_run ?? 0) - (b.next_run ?? 0))[0];
  const at = job.next_run ?? soonest?.next_run ?? null;
  if (!at)
    return (
      <Text kind="data">
        —
      </Text>
    );
  return (
    <>
      <Text kind="data" title={clock(at)}>
        <Link href={jobEditHref(job.slug)}>{until(at, now)}</Link>
      </Text>
      {!job.next_run && soonest && via.length > 1 && (
        <>
          {" "}
          <Meta>
            with <JobRef summary slug={soonest.slug} name={soonest.name} />
          </Meta>
        </>
      )}
    </>
  );
}

/** "run now" for a job on its own; "run alone" for a job in a summary, which runs it without the summary.
 *  In a row a small icon with its hint (big: the size of the page header's other icon buttons); main: the page's main action, icon and word. */
export function RunButton({ job, names, disabled, onRun, main, big }: { job: Job; names: Record<string, string>; disabled: boolean; onRun: () => void; main?: boolean; big?: boolean }) {
  const where = job.summaries.map((s) => names[s] ?? s).join(", ");
  const { word, label, detail, hint } =
    job.kind === "summary"
      ? { word: "run now", label: `Run ${job.name} now: sums up its ${job.members.length} checks`, detail: `${job.name}, sums up its ${job.members.length} checks`, hint: "Sum up the runs of its checks now" }
      : job.summaries.length === 0
        ? { word: "run now", label: `Run ${job.name} now`, detail: job.name, hint: undefined }
        : { word: "run alone", label: `Run ${job.name} alone, without ${where}`, detail: `${job.name}, without ${where}`, hint: "Run only this check" };
  if (!main) return <IconButton small={!big} icon="run" label={label} hint={hint} disabled={disabled} onClick={onRun} />;
  // the button shows its word, so its name starts with that word and adds what it runs (WCAG 2.5.3, label in name)
  return (
    <Button variant="primary" icon="run" onClick={onRun} disabled={disabled} title={hint} aria-label={`${word}: ${detail}`}>
      {word}
    </Button>
  );
}

export type Unit = (typeof UNITS)[number]["key"];
export type Mode = "interval" | "cron" | "none";

export const MODES: Choice<Mode>[] = [
  { value: "interval", label: "interval" },
  { value: "cron", label: "cron" },
  { value: "none", label: "none" },
];

export function splitInterval(seconds: number | null | undefined): { n: string; unit: Unit } {
  if (!seconds) return { n: "1", unit: "hours" };
  for (const u of UNITS) if (seconds % u.s === 0) return { n: String(seconds / u.s), unit: u.key };
  return { n: String(Math.max(1, Math.round(seconds / 60))), unit: "minutes" };
}

/** Every job and summary, for the summaries of a job and the members of a summary. */
export function useAllJobs() {
  const [all, setAll] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const ask = useNewestRead();
  useEffect(() => {
    const isNewest = ask();
    api.get<JobListResponse>("/api/jobs").then(
      (r) => {
        if (!isNewest()) return;
        setAll(r.jobs);
        setError(null);
      },
      (e) => isNewest() && setError(errorText(e)),
    );
  }, [tick, ask]);
  return { all, error, reload: () => setTick((t) => t + 1) };
}

/** How many of the next run times the preview names. */
const PREVIEW_TIMES = 4;
const DAY_S = 86_400;

/** When an interval of `every` seconds fires: how many runs a day, and the next few times as text, the first one interval from now. */
export function IntervalPreview({ every }: { every: number }) {
  const now = useNow();
  const valid = every > 0;
  const count = valid ? Math.floor(DAY_S / every) : 0;
  const times = valid ? Array.from({ length: PREVIEW_TIMES }, (_, i) => clock(now + every * (i + 1))) : [];
  return (
    <Column gap={1}>
      <Text>{`${count} run${count === 1 ? "" : "s"} in the next 24 h`}</Text>
      {/* "next:" is the first time's part: the line breaks between the times, never after "next:" alone */}
      {times.length > 0 && (
        <Text kind="data">
          <Parts>{times.map((time, i) => (i === 0 ? `next: ${time}` : time))}</Parts>
        </Text>
      )}
    </Column>
  );
}

/** One run fetched by id, with its whole output (the list of runs may leave it out).
 *  `again` changes when it should be fetched again. */
export function useRunDetail(id: number | null, again: string) {
  const [run, setRun] = useState<JobRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (id === null) {
      setRun(null);
      setError(null);
      return;
    }
    let live = true;
    api.get<JobRun>(`/api/jobs/runs/${id}`).then(
      (r) => {
        if (!live) return;
        setRun(r);
        setError(null);
      },
      (e) => {
        if (live) setError(errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [id, again]);
  return { run: run?.id === id ? run : null, error };
}

/** A run's tone as the fill of a meter (a run is never "off"). */
export const cellTone = (tone: Tone) => (tone === "off" ? "text" : tone);

export const tokenSum = (r: JobRun) => (r.prompt_tokens ?? 0) + (r.completion_tokens ?? 0);

export function seconds(s: number): string {
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${Math.round(s % 60)}s`;
}

/** The schedule of a job as the fields hold it: interval or cron or none. */
export function useSchedule(job: Pick<Job, "interval_s" | "cron"> | null) {
  const initial = splitInterval(job?.interval_s);
  const [mode, setMode] = useState<Mode>(job?.cron ? "cron" : job?.interval_s || job === null ? "interval" : "none");
  const [n, setN] = useState(initial.n);
  const [unit, setUnit] = useState<Unit>(initial.unit);
  const [cron, setCron] = useState(job?.cron ?? "0 6 * * *");
  const intervalS = Math.round(Number(n) * (UNITS.find((u) => u.key === unit)?.s ?? 60));
  return {
    mode,
    setMode,
    n,
    setN,
    unit,
    setUnit,
    cron,
    setCron,
    intervalS,
    /** What the API's `interval_s` and `cron` get. */
    body: { interval_s: mode === "interval" ? intervalS : null, cron: mode === "cron" ? cron.trim() : null },
  };
}

/** The schedule field: the kind, the interval or the cron expression, and what it means in words.
 *  form: the id of the form it is part of, where it stands outside it (a job's settings in the assist column), so its
 *  required inputs are checked on save and Enter in them saves. */
export function ScheduleField({ schedule, form }: { schedule: ReturnType<typeof useSchedule>; form?: string }) {
  const { mode, setMode, n, setN, unit, setUnit, cron, setCron, intervalS } = schedule;
  const cronWords = mode === "cron" ? cronText(cron) : null;
  return (
    <Field label="schedule" group help={mode === "cron" ? "Cron times use the time zone set in Settings → General (the host's by default)." : undefined}>
      <Inline>
        <Segmented label="Schedule type" options={MODES} value={mode} onChange={setMode} />
        {mode === "interval" ? (
          <Inline nowrap gap={2}>
            <Text kind="data">every</Text>
            <Input type="number" min={1} step={1} value={n} onChange={(e) => setN(e.target.value)} required aria-label="Interval" width="76px" form={form} />
            <Select form={form} value={unit} onChange={(e) => setUnit(e.target.value as Unit)} aria-label="Unit">
              {[...UNITS].reverse().map((u) => (
                <option key={u.key} value={u.key}>
                  {Number(n) === 1 ? u.key.slice(0, -1) : u.key}
                </option>
              ))}
            </Select>
          </Inline>
        ) : mode === "cron" ? (
          <Input form={form} value={cron} onChange={(e) => setCron(e.target.value)} required aria-label="Cron expression" placeholder="0 6 * * *" invalid={!cronWords} />
        ) : null}
      </Inline>
      {mode === "cron" && (cronWords ? <Text>{cronWords}</Text> : <Text tone="crit">Not a cron expression this page can read: minute hour day month weekday.</Text>)}
      {mode === "interval" && <IntervalPreview every={intervalS} />}
      {mode === "none" && <Text>No schedule: it runs only when started by hand or by the LLM.</Text>}
    </Field>
  );
}
