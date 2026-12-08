// A summary: its page (the runs and the open one), its form, the checks it reads and the MCP domains its model may use.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ActiveFilters, type ActiveFilter } from "../../components/ActiveFilters";
import { ModelRef, jobRunsHref, jobsHref, mcpToolsHref, ServerRef } from "../../components/EntityRefs";
import { ExplainButton } from "../../components/Explain";
import { Findings } from "../../components/Findings";
import { api } from "../../api";
import type { components } from "../../api-types";
type McpToolsPage = components["schemas"]["McpToolsPage"];
import { ago, clock, until } from "../../fmt";
import {

  errorText,
  jobGroups,
  logsHref,
  NOTIFY_CHOICES,
  NOTIFY_WORD,
  originWord,
  runJob,
  scheduleWord,
  STATUS_LEVEL,
  STATUS_WORD,
  TRIGGER_WORD,


  whereWord,
  type Job,
  type JobRun,
} from "../../jobs";
import {
  Button, Chip, Code, Column, Cols, Confirm, Empty, EntityList, ErrorText, Field, FieldValue, FormGroup, FormGroups, FormWide, IconButton, IconLink, Inline, Input, KeyValue, Link, LinkButton, List, ListItem,
  Meta, Meter, Notice, PageHeader, Pad, Pane, Panel, Picker, Row, Select, SortableList, Status, Switch, Text, Textarea, Toolbar, useFieldId,
  type PickerGroup,
} from "../../kit";
import { useStream } from "../../live";
import { useUrlFilters } from "../../route";
import { Markdown, useNow, usePoll } from "../../ui";
import { getSavedNotice, hasSchedule, RunButton, ScheduleField, setSavedNotice, summaryNames, useSchedule, useAllJobs, useRunDetail, Where, cellTone, tokenSum, seconds } from "./shared";


export function SummaryForm({ job, all }: { job: Job | null; all: Job[] }) {
  const creating = job === null;
  const noun = "summary";
  const formId = useFieldId();
  const [name, setName] = useState(job?.name ?? "");
  const [slug, setSlug] = useState(job?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(false);
  const [prompt, setPrompt] = useState(job?.prompt ?? "");
  const schedule = useSchedule(job);
  const [notify, setNotify] = useState<Job["notify"]>(job?.notify ?? "changed");
  const [enabled, setEnabled] = useState(job?.enabled ?? true);
  const [domains, setDomains] = useState<string[]>(job?.domains ?? []);
  const [members, setMembers] = useState<string[]>(job?.members ?? []);
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState<"delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bySlug = Object.fromEntries(all.map((j) => [j.slug, j]));
  const names = summaryNames(all);
  const back = creating ? "#/jobs" : `#/jobs/${job.slug}`;
  const onName = (v: string) => {
    setName(v);
    if (creating && !slugTouched)
      setSlug(v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { name: name.trim(), enabled, prompt, domains, members, notify, ...schedule.body };
    if (creating) {
      body.slug = slug;
      body.kind = "summary";
    }
    setBusy(true);
    setError(null);
    const req = creating ? api.post<Job>("/api/jobs", body) : api.patch<Job>(`/api/jobs/${encodeURIComponent(job.slug)}`, body);
    req.then(
      (saved) => {
        setSavedNotice(saved.notice ? { slug: saved.slug, text: saved.notice } : null);
        location.hash = `#/jobs/${saved.slug}`;
      },
      (err) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };

  const remove = () => {
    if (!job) return;
    setBusy(true);
    api.del(`/api/jobs/${encodeURIComponent(job.slug)}`).then(
      () => {
        location.hash = "#/jobs";
      },
      (err) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };

  const move = (from: number, to: number) => {
    const next = [...members];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setMembers(next);
  };

  const candidates: PickerGroup[] = jobGroups(all.filter((j) => j.kind === "check" && !members.includes(j.slug))).map((g) => ({
    label: g.label,
    items: g.jobs.map((j) => ({
      value: j.slug,
      title: j.name,
      meta: `${j.slug} · ${whereWord(j, names)}`,
      text: `${j.name} ${j.slug}`,
    })),
  }));

  return (
    <>
      <PageHeader
        title={creating ? "New summary" : `Edit ${job.name}`}
        back={{ label: creating ? "jobs" : job.name, href: back }}
      >
        {job && (
          <IconButton icon="remove" variant="danger" label="delete" onClick={() => setAsking("delete")} disabled={busy} />
        )}
        <LinkButton href={back}>cancel</LinkButton>
        <Button variant="primary" icon={creating ? "add" : "save"} type="submit" form={formId} disabled={busy}>
          {creating ? `create ${noun}` : "save"}
        </Button>
      </PageHeader>
      {error && <ErrorText>{error}</ErrorText>}
      <Cols from="m">
        <Pane bare narrow label="Summary form">
          <Column gap={4} id={formId} onSubmit={submit}>
            <Panel pad>
              <FormGroups>
                <FormGroup title="Basics">
                  <Field label="name">
                    <Input id="job-name" value={name} onChange={(e) => onName(e.target.value)} required maxLength={80} />
                  </Field>
                  {creating ? (
                    <Field label="slug" help="Its id in links and logs. Cannot be changed later.">
                      <Input
                        id="job-slug"
                        value={slug}
                        onChange={(e) => {
                          setSlug(e.target.value);
                          setSlugTouched(true);
                        }}
                        required
                        pattern="[a-z0-9][a-z0-9_\-]*(:[a-z0-9][a-z0-9_\-]*)*"
                        title="Lower-case letters, digits, - and _; parts joined by a colon"
                      />
                    </Field>
                  ) : (
                    <Field label="slug" group help="Its id in links and logs.">
                      <FieldValue>{job.slug}</FieldValue>
                    </Field>
                  )}
                  <FormWide>
                    <Field label="prompt" help="How to sum up the runs of its checks: what matters most, what the headline says.">
                      <Textarea id="job-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} required rows={16} />
                    </Field>
                  </FormWide>
                </FormGroup>
                <FormGroup title="Schedule">
                  <ScheduleField schedule={schedule} />
                </FormGroup>
                <FormGroup title="Result">
                  <Field
                    label="notify"
                    help="When the result is sent to Telegram. “When the result changes”: the status or the list of warnings differs from the last run."
                  >
                    <Select id="job-notify" value={notify} onChange={(e) => setNotify(e.target.value as Job["notify"])}>
                      {NOTIFY_CHOICES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <DomainsField prompt={prompt} value={domains} onChange={setDomains} />
                  <Field label="enabled" group>
                    <Switch checked={enabled} onChange={setEnabled} label="Enabled" />
                  </Field>
                </FormGroup>
              </FormGroups>
              {job && (
                <Text dim block>
                  {job.created_by === "builtin" ? "Added with the app" : job.created_by === "llm" ? "Made by the LLM" : "Made by a user"}{" "}
                  <span title={clock(job.created)}>{ago(job.created)}</span>, changed <span title={clock(job.updated)}>{ago(job.updated)}</span>.
                </Text>
              )}
            </Panel>
          </Column>
        </Pane>
        {/* the jobs it sums up stand beside the form from L, under it below */}
        <Pane
          assist
          title="Jobs in this summary"
          label="Jobs in this summary"
          meta={String(members.length)}
          aside={<IconButton icon="add" label="add job" onClick={() => setPicking(true)} disabled={busy} />}
        >
          <Pad>
            <Text dim block>
              They run in this order, then the summary sums them up.
            </Text>
          </Pad>
          {members.length === 0 ? (
            <Empty>No jobs yet. Add the jobs this summary runs.</Empty>
          ) : (
            <SortableList
              label={`Jobs of ${name || "this summary"}, in the order they run`}
              items={members.map((m) => {
                const member = bySlug[m];
                const elsewhere = (member?.summaries ?? []).filter((s) => s !== job?.slug).map((s) => names[s] ?? s);
                const joins = !job?.members.includes(m);
                return {
                  id: m,
                  name: member?.name ?? m,
                  title: member?.name ?? m,
                  meta: [
                    m,
                    elsewhere.length ? `also in ${elsewhere.join(", ")}` : null,
                    joins && hasSchedule(member) ? `its schedule (${scheduleWord(member)}) is removed on save` : joins ? "added, not saved yet" : null,
                  ]
                    .filter(Boolean)
                    .join(" · "),
                };
              })}
              onMove={move}
              onRemove={(id) => setMembers(members.filter((m) => m !== id))}
            />
          )}
          {members.length > 0 && (
            <Pad>
              <Text dim block>
                Drag a row by its number, or focus the number and press space, the arrow keys and space again; or use up and down.
              </Text>
            </Pad>
          )}
        </Pane>
      </Cols>

      {picking && (
        <Picker
          title={`Add a job to ${name || "this summary"}`}
          groups={candidates}
          onPick={(slug) => setMembers([...members, slug])}
          onClose={() => setPicking(false)}
          empty="Every job is in this summary already."
        />
      )}
      {asking === "delete" && job && (
        <Confirm title={`Delete the ${noun} ${job.name}?`} confirm="delete" onConfirm={remove} onClose={() => setAsking(null)}>
          <Text block>
            {`Its runs are deleted too. Its ${job.members.length} checks stay; those in no other summary are left without a schedule and run only when started by hand.`}{" "}
            This cannot be undone.
          </Text>
        </Confirm>
      )}
    </>
  );
}


/** The job's MCP domains: its runs get exactly their enabled tools. "Classify" asks the worker
 *  model which domains the prompt needs and fills the field; nothing is saved until Save. */
function DomainsField({ prompt, value, onChange }: { prompt: string; value: string[]; onChange: (v: string[]) => void }) {
  const [page, setPage] = useState<McpToolsPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api.get<McpToolsPage>("/api/mcp/tools").then(setPage, () => setPage(null));
  }, []);
  const known = (page?.domains ?? []).filter((d) => d.tools > 0 || value.includes(d.name));
  const free = known.filter((d) => !value.includes(d.name));
  const tools = (page?.tools ?? []).filter((t) => t.enabled && t.domain && value.includes(t.domain));
  const writes = tools.filter((t) => t.kind === "write").length;
  const onIn = (name: string) => (page?.tools ?? []).filter((t) => t.enabled && t.domain === name).length;
  const classifiable = known.some((d) => onIn(d.name) > 0);
  const classify = () => {
    setBusy(true);
    setNote(null);
    api.post<{ domains: string[] }>("/api/jobs/classify-domains", { prompt }).then(
      (r) => {
        setBusy(false);
        onChange(r.domains);
        setNote(r.domains.length ? null : "The model picked no domain for this prompt.");
      },
      (err) => {
        setBusy(false);
        setNote(errorText(err));
      },
    );
  };
  return (
    <Field label="domains" group help="MCP tools the runs get: exactly the enabled tools of these domains. Empty: the shell only." error={note ?? undefined}>
      {value.length > 0 && (
        <Inline gap={2}>
          {value.map((name) => (
            <Chip key={name} label={`Remove ${name}`} onRemove={() => onChange(value.filter((v) => v !== name))}>
              {name}
            </Chip>
          ))}
        </Inline>
      )}
      <Inline>
        <Select
          id="job-domains"
          aria-label="Add domain"
          value=""
          disabled={free.length === 0}
          onChange={(e) => e.target.value && onChange([...value, e.target.value].sort())}
        >
          <option value="">{free.length ? "Add domain…" : known.length ? "All added" : "No domains yet"}</option>
          {free.map((d) => (
            <option key={d.id} value={d.name}>
              {d.name} ({onIn(d.name)} of {d.tools} on)
            </option>
          ))}
        </Select>
        <Button
          onClick={classify}
          disabled={busy || prompt.trim().length < 10 || !classifiable}
          title={classifiable ? "The decision model picks the domains this prompt needs (the worker or the main model while it is off)" : "No domain has a tool switched on"}
        >
          {busy ? "classifying…" : "classify"}
        </Button>
      </Inline>
      <Text dim block>
        {value.length === 0
          ? "This job uses only the shell."
          : `This job can use ${tools.length} tool${tools.length === 1 ? "" : "s"}: ${tools.length - writes} read, ${writes} write.`}
      </Text>
    </Field>
  );
}

// ---------------------------------------------------------------- detail

/** The filters of a job's page: the runs by status and by trigger (the server filters them), the findings of the open run by severity. */
const RUN_FILTERS = ["status", "trigger", "severity"] as const;

export function SummaryPage({ slug, runId }: { slug: string; runId: number | null }) {
  const [filters, setFilters] = useUrlFilters(RUN_FILTERS);
  const job = usePoll(() => api.get<Job>(`/api/jobs/${encodeURIComponent(slug)}`), 60_000);
  const runs = usePoll(
    () => api.get<{ items: JobRun[] }>(`/api/jobs/${encodeURIComponent(slug)}/runs?${new URLSearchParams({ limit: "50", ...(filters.status && { status: filters.status }), ...(filters.trigger && { trigger: filters.trigger }) })}`),
    60_000,
    [slug, filters.status, filters.trigger],
  );
  const others = useAllJobs();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  // the save's notice ("its own schedule was removed") is shown once, on the page the save led to
  const [notice, setNotice] = useState(() => (getSavedNotice()?.slug === slug ? getSavedNotice()!.text : null));
  useEffect(
    () => () => {
      setSavedNotice(null);
    },
    [],
  );
  // the open run is fetched again when a job finishes: the list leaves out the output
  const [finishedTick, setFinishedTick] = useState(0);
  useStream(["job"], (e) => {
    if (e.type === "job.finished") setFinishedTick((t) => t + 1);
    if (e.data.slug !== slug) return;
    runs.reload();
    if (e.type === "job.finished") job.reload();
  });

  const items = runs.data?.items ?? [];
  const selected = runId !== null ? (items.find((r) => r.id === runId) ?? null) : (items[0] ?? null);
  const full = useRunDetail(selected?.id ?? null, `${selected?.status}:${finishedTick}`);

  if (job.error && !job.data) return <ErrorText>{job.error}</ErrorText>;
  if (!job.data) return <Meta>Loading…</Meta>;
  const j = job.data;
  const isRunning = items[0]?.status === "running";
  const all = others.all ?? [];
  const names = summaryNames(all);
  // the meters of the list share one maximum: the longest of the listed runs
  const longest = Math.max(0, ...items.map((r) => r.duration_s ?? 0));

  const start = () =>
    runJob(slug).then(
      (r) => {
        location.hash = `#/jobs/${slug}/runs/${r.run_id}`;
        runs.reload();
      },
      (e) => setError(errorText(e)),
    );

  const shown = selected && full.run?.id === selected.id ? full.run : selected;
  const active: ActiveFilter[] = [
    filters.status && { label: "status", value: STATUS_WORD[filters.status as JobRun["status"]] ?? filters.status, onClear: () => setFilters({ status: "" }) },
    filters.trigger && { label: "trigger", value: TRIGGER_WORD[filters.trigger as JobRun["trigger"]] ?? filters.trigger, onClear: () => setFilters({ trigger: "" }) },
    filters.severity && { label: "severity", value: SEVERITY_WORD[filters.severity] ?? filters.severity, onClear: () => setFilters({ severity: "" }) },
  ].filter((x): x is ActiveFilter => Boolean(x));

  return (
    <>
      <PageHeader
        title={j.name}
        back={{ label: "jobs", href: "#/jobs" }}
        // when it notifies is a phrase, so it is a sentence under the title, not a part of the mono meta line
        note={
          <>
            Sends its result to Telegram: <Link href={jobsHref({ notify: j.notify })}>{NOTIFY_WORD[j.notify]}</Link>.
          </>
        }
        tools={active.length > 0 ? <Toolbar><ActiveFilters items={active} /></Toolbar> : undefined}
        fold="filters"
        active={active.length}
        meta={
          <>
            {j.enabled ? <Where job={j} names={names} /> : "off"} · <ModelRef model="main" /> ·{" "}
            <Link href={jobsHref({ origin: originWord(j) })}>{originWord(j)}</Link>
            {j.enabled && j.next_run && (
              <>
                {" · "}
                <span title={clock(j.next_run)}>next {until(j.next_run, now)}</span>
              </>
            )}
          </>
        }
      >
        <IconLink icon="rename" label="edit" href={`#/jobs/${slug}/edit`} />
        <RunButton job={j} names={names} main disabled={isRunning} onRun={() => void start()} />
      </PageHeader>
      {error && <ErrorText>{error}</ErrorText>}
      {notice && (
        <Notice
          title="Saved"
          action={
            <IconButton small icon="close" label="dismiss" hint="Dismiss" onClick={() => setNotice(null)} />
          }
        >
          {notice}
        </Notice>
      )}
      {runs.data && items.length === 0 ? (
        <Panel>
          <Empty>
            {filters.status || filters.trigger
              ? "No run matches these filters."
              : "No runs yet. The first comes on schedule, or start one with run now."}
          </Empty>
        </Panel>
      ) : (
        <Cols from="l">
          {/* the run reads at a form's width (its findings and its text), the list of runs beside it */}
          {shown ? (
            <Pane bare narrow label="Run" resetOn={shown.id}>
              <RunView
                run={shown}
                now={now}
                detailError={full.error}
                severity={filters.severity}
              />
            </Pane>
          ) : runId !== null && runs.data ? (
            <Pane bare narrow label="Run">
              <Panel>
                <Empty>This run is not among the last 50.</Empty>
              </Panel>
            </Pane>
          ) : null}
          <Pane assist title="Runs" label="Runs">
              <Pad>
                <Text dim block>
                  The bar is how long the run took.
                </Text>
              </Pad>
              <List>
                {items.map((r) => (
                  <ListItem
                    key={r.id}
                    href={`#/jobs/${slug}/runs/${r.id}`}
                    selected={selected?.id === r.id}
                    title={
                      <Status tone={STATUS_LEVEL[r.status]} blink={r.status === "running"}>
                        <span title={clock(r.started)}>{ago(r.started, now)}</span>
                      </Status>
                    }
                    meta={
                      <>
                        {STATUS_WORD[r.status]}
                        {r.duration_s != null && ` · ${seconds(r.duration_s)}`}
                        {tokenSum(r) > 0 && ` · ${tokenSum(r).toLocaleString()} tokens`}
                      </>
                    }
                    trailing={TRIGGER_WORD[r.trigger]}
                  >
                    <Meter value={r.duration_s ?? 0} max={longest} count={12} tone={cellTone(STATUS_LEVEL[r.status])} />
                  </ListItem>
                ))}
              </List>
          </Pane>
        </Cols>
      )}
    </>
  );
}

const SEVERITY_WORD: Record<string, string> = { crit: "critical", warn: "warning", info: "info" };

function RunView({
  run,
  now,
  detailError,
  severity,
}: {
  run: JobRun;
  now: number;
  detailError: string | null;
  /** Only the findings of this severity, when the address says so. */
  severity: string;
}) {
  const running = run.status === "running";
  const facts: [ReactNode, ReactNode][] = [
    [
      "started",
      // each part whole; the dot ends the part before it, so a narrow place never opens a line with it
      <>
        <Text whole>
          <span title={new Date(run.started * 1000).toLocaleString()}>{clock(run.started)}</span>
          <Text dim> ·</Text>
        </Text>{" "}
        <Text dim whole>
          {ago(run.started, now)} ·
        </Text>{" "}
        <Text dim>
          <Link href={jobRunsHref(run.job_slug, { trigger: run.trigger })}>{TRIGGER_WORD[run.trigger]}</Link>
        </Text>
      </>,
    ],
    ["duration", run.duration_s != null ? <Link href={logsHref(run)}>{seconds(run.duration_s)}</Link> : running ? "still running" : "—"],
  ];
  if (run.period_start != null && run.period_end != null)
    facts.push(["period", <span key="p" title={`${clock(run.period_start)} to ${clock(run.period_end)}`}>{clock(run.period_start)} to {clock(run.period_end)}</span>]);
  if (run.chunks)
    facts.push([
      "chunks",
      <span key="c">
        {run.chunks.reused} reused, {run.chunks.written} written
      </span>,
    ]);
  facts.push([
    "model",
    // each part whole ("1,200 in, 340 out" is one); the dot ends the part before it
    <>
      <Text whole>
        {run.model ? <Link href={logsHref(run)}>{run.model}</Link> : "—"}
        {(run.steps != null || tokenSum(run) > 0) && <Text dim> ·</Text>}
      </Text>
      {run.steps != null && (
        <>
          {" "}
          <Text dim whole>
            {run.steps} step{run.steps === 1 ? "" : "s"}
            {tokenSum(run) > 0 && " ·"}
          </Text>
        </>
      )}
      {tokenSum(run) > 0 && (
        <>
          {" "}
          <Text dim whole>
            <Link href={logsHref(run)}>
              {(run.prompt_tokens ?? 0).toLocaleString()} in, {(run.completion_tokens ?? 0).toLocaleString()} out
            </Link>
          </Text>
        </>
      )}
    </>,
  ]);
  if (run.mcp)
    facts.push([
      "MCP",
      <>
        {run.mcp.domains.length ? (
          <EntityList items={run.mcp.domains.map((d) => <Link key={d} href={mcpToolsHref({ domain: d })}>{d}</Link>)} />
        ) : (
          "—"
        )}
        {Object.entries(run.mcp.unreachable ?? {}).map(([server, why]) => (
          <Text key={server} dim>
            {" "}· server <ServerRef name={server} /> unreachable: {why}
          </Text>
        ))}
        {(run.mcp.unsorted ?? []).length > 0 && <Text dim> · not sorted, not given: {(run.mcp.unsorted ?? []).join(", ")}</Text>}
      </>,
    ]);
  return (
    <Panel
      title={
        <Status tone={STATUS_LEVEL[run.status]} blink={running} href={jobRunsHref(run.job_slug, { status: run.status })}>
          {STATUS_WORD[run.status]}
        </Status>
      }
      aside={
        <>
          {!running && <ExplainButton runId={run.id} />}
          <LinkButton variant="link" href={logsHref(run)} title="This run's model and tool calls on the Logs page">
            LLM and tool calls
          </LinkButton>
        </>
      }
    >
      <Row column gap={4}>
        <KeyValue items={facts} />
        {detailError && <ErrorText>This run could not be loaded: {detailError}</ErrorText>}
        {run.output && <Code wrap>{run.output}</Code>}
        {run.error && <Code wrap>{run.error}</Code>}
        {running && (
          <Text block dim>
            The model is working on it. This view updates when it ends.
          </Text>
        )}
        {run.summary && <Markdown text={run.summary} />}
      </Row>
      {run.findings.length > 0 &&
        (severity && !run.findings.some((f) => f.severity === severity) ? (
          <Empty>This run has no {SEVERITY_WORD[severity] ?? severity} finding.</Empty>
        ) : (
          <Findings findings={severity ? run.findings.filter((f) => f.severity === severity) : run.findings} runId={run.id} />
        ))}
      {!running && !run.summary && !run.error && run.findings.length === 0 && <Empty>The run left no summary.</Empty>}
    </Panel>
  );
}

/** A summary opened for editing, or a new one. */
export function SummaryNew() {
  const { all, error } = useAllJobs();
  if (error) return <ErrorText>{error}</ErrorText>;
  if (!all) return <Meta>Loading…</Meta>;
  return <SummaryForm job={null} all={all} />;
}

export function SummaryEdit({ slug }: { slug: string }) {
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState<string | null>(null);
  const others = useAllJobs();
  useEffect(() => {
    api.get<Job>(`/api/jobs/${encodeURIComponent(slug)}`).then(setJob, (e) => setError(errorText(e)));
  }, [slug]);
  if (error || others.error) return <ErrorText>{error ?? others.error}</ErrorText>;
  if (!job || !others.all) return <Meta>Loading…</Meta>;
  return <SummaryForm key={job.updated} job={job} all={others.all} />;
}
