// The list of checks and summaries: what each last said, when it runs next, and what waits for the owner.
import { useState } from "react";
import { useAutomation } from "../../automation";
import { plural } from "../../fmt";
import { api } from "../../api";
import { ActiveFilters, type ActiveFilter } from "../../components/ActiveFilters";
import { JobRef, ModelRef, jobsHref } from "../../components/EntityRefs";
import {
  errorText,
  firstLine,
  galleryHref,
  jobGroups,
  newCheckHref,
  newSummaryHref,
  NO_PREFIX_GROUP,
  NOTIFY_WORD,
  originWord,
  proposalsListHref,
  runJob,
  useRunning,
  type Job,
} from "../../jobs";
import { Cols, Count, Empty, ErrorText, Link, LinkButton, Meta, PageHeader, Pad, Pane, Panel, Parts, Stack, Switch, Table, Tag, Td, Text, TitleLink, Toolbar, Tr, EntityList, type TableColumn } from "../../kit";
import { useStream } from "../../live";
import { useUrlFilters } from "../../route";
import { useNow, usePoll } from "../../ui";
import { LastResult, NextRun, RunButton, summaryNames, Where, type JobListResponse } from "./shared";

/** The filters of the list, in the address (`#/jobs?status=crit`): the jobs are all loaded, so they are applied here. */
const LIST_FILTERS = ["kind", "summary", "notify", "group", "status", "origin"] as const;
const groupOf = (slug: string) => (slug.indexOf(":") > 0 ? slug.slice(0, slug.indexOf(":")) : NO_PREFIX_GROUP);

/** The columns of both tables, in one order: on, the name (a source), the schedule with the next run under it, whom it
 *  notifies, then the last result, the text column that takes the rest of the row, and the buttons. The same rooms in both,
 *  so a column of the summaries stands under the same column of the checks. The name's room holds a check's name on one
 *  line; a summary's lines under its name ("added with the app · main model") break between their parts there. On a wide
 *  table the name keeps 22 % of it (its share), so those lines stand whole while the last result still has the most room.
 *  The last result takes the rest: at 1280 it holds its state and time on one line and the run's first line in at most
 *  three. The schedule's room holds its column name on one line; on a wide table it keeps 18 % of it, so a check that runs
 *  with a summary of a short name ("with Example daily") names it on one line from a table of about 1120px (the 1440
 *  window); the switch and the buttons ask for the room they take.
 *  Whom it notifies keeps 19 % of a wide table, so the longest choice ("on warning, critical or error") is one line from
 *  a table of about 1450px; narrower it breaks between its words.
 *  Stacked, the name and the schedule each take two tracks (line): in one track the name and its lines, and a schedule that
 *  names a summary, would break into many short lines. */
const jobColumns = (name: string): TableColumn[] => [
  { label: "on", room: "5.5rem" },
  { label: name, role: "source", room: "16rem", share: 0.22, line: true },
  { label: "schedule · next run", head: <Parts>{"schedule"}{"next run"}</Parts>, room: "12rem", share: 0.18, line: true },
  { label: "notify", room: "10rem", share: 0.19 },
  "last result",
  { label: "", room: "4.5rem" },
];

export function JobList() {
  const [filters, setFilters] = useUrlFilters(LIST_FILTERS);
  const jobs = usePoll(() => api.get<JobListResponse>("/api/jobs"), 30_000);
  const items = jobs.data?.jobs ?? [];
  const running = useRunning(jobs.data?.jobs);
  const { state: auto } = useAutomation();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  useStream(["job.finished"], () => jobs.reload());

  const toggle = (job: Job) =>
    api.patch<Job>(`/api/jobs/${encodeURIComponent(job.slug)}`, { enabled: !job.enabled }).then(
      () => jobs.reload(),
      (e) => setError(errorText(e)),
    );
  const start = (job: Job) => runJob(job.slug).catch((e) => setError(errorText(e)));

  const summaries = items.filter((j) => j.kind === "summary");
  const checks = items.filter((j) => j.kind === "check");
  const names = summaryNames(items);
  const bySlug = Object.fromEntries(items.map((j) => [j.slug, j]));
  const paused = Boolean(auto?.paused);
  const keep = (j: Job) =>
    (!filters.kind || j.kind === filters.kind) &&
    (!filters.summary || j.summaries.includes(filters.summary)) &&
    (!filters.notify || j.notify === filters.notify) &&
    (!filters.group || groupOf(j.slug) === filters.group) &&
    (!filters.status || (running.has(j.slug) ? "running" : j.last_run?.status) === filters.status) &&
    (!filters.origin || originWord(j) === filters.origin);
  const shownSummaries = summaries.filter(keep);
  const shownChecks = checks.filter(keep);
  const filtered = LIST_FILTERS.some((k) => filters[k]);
  const active: ActiveFilter[] = [
    filters.kind && { label: "kind", value: filters.kind, onClear: () => setFilters({ kind: "" }) },
    filters.summary && { label: "in summary", value: names[filters.summary] ?? filters.summary, onClear: () => setFilters({ summary: "" }) },
    filters.notify && { label: "notify", value: NOTIFY_WORD[filters.notify as Job["notify"]] ?? filters.notify, onClear: () => setFilters({ notify: "" }) },
    filters.group && { label: "group", value: filters.group, onClear: () => setFilters({ group: "" }) },
    filters.status && { label: "last result", value: filters.status, onClear: () => setFilters({ status: "" }) },
    filters.origin && { label: "origin", value: filters.origin, onClear: () => setFilters({ origin: "" }) },
  ].filter((x): x is ActiveFilter => Boolean(x));

  return (
    <>
      <PageHeader
        title="Jobs"
        tools={filtered ? <Toolbar><ActiveFilters items={active} /></Toolbar> : undefined}
        fold="filters"
        active={active.length}
        note="Checks are scripts that print a status. Summaries sum them up with the main model."
      >
        <LinkButton icon="gallery" href={galleryHref()}>
          gallery
        </LinkButton>
        <LinkButton icon="newSummary" href={newSummaryHref}>
          new summary
        </LinkButton>
        <LinkButton variant="primary" icon="add" href={newCheckHref}>
          new check
        </LinkButton>
      </PageHeader>
      {error && <ErrorText>{error}</ErrorText>}
      {jobs.error && !jobs.data && <ErrorText>Backend unreachable: {jobs.error}</ErrorText>}
      {!jobs.data ? (
        !jobs.error && <Meta>Loading…</Meta>
      ) : (
        /* the jobs have no detail beside them: their tables take the room of a table and its detail */
        <Cols from="l" records="wide">
          <Pane bare label="Checks and summaries">
            <Panel
              title="Checks"
              meta={<Link href={jobsHref({ kind: "check" })}>{plural(checks.length, "check")}</Link>}
            >
              <Pad>
                <Text dim block>
                  Grouped by the part of the slug before the colon.
                </Text>
              </Pad>
              {shownChecks.length === 0 ? (
                <Empty>
                  {checks.length > 0 ? (
                    "No check matches these filters."
                  ) : (
                    <>
                      No checks. <a href={newCheckHref}>Write one</a> or <a href={galleryHref()}>add one from the gallery</a>
                    </>
                  )}
                </Empty>
              ) : (
                <Table stack stickyHead head={jobColumns("check")}>
                  {jobGroups(shownChecks).map((g) => (
                    <tbody key={g.label}>
                      <Tr group>
                        <Td colSpan={6}>
                          <Parts>
                            <Link href={jobsHref({ group: g.label })}>{g.label}</Link>
                            <Meta>{plural(g.jobs.length, "check")}</Meta>
                          </Parts>
                        </Td>
                      </Tr>
                      {g.jobs.map((job) => (
                        <Tr key={job.slug} off={!job.enabled}>
                          <Td>
                            <Switch checked={job.enabled} onChange={() => void toggle(job)} label={`${job.name} enabled`} title={job.enabled ? "Turn off" : "Turn on"} />
                          </Td>
                          <Td>
                            <Stack>
                              <TitleLink href={`#/jobs/${job.slug}`}>{job.name}</TitleLink>
                              <Meta>
                                <Parts>
                                  <Link href={jobsHref({ origin: originWord(job) })}>{originWord(job)}</Link>
                                  {job.example_update ? (
                                    <Tag tone="warn" href={`#/jobs/${encodeURIComponent(job.slug)}`}>
                                      newer in the gallery
                                    </Tag>
                                  ) : null}
                                  {job.pending_proposals > 0 ? (
                                    <Count tone="warn" href={proposalsListHref}>
                                      {job.pending_proposals} proposal{job.pending_proposals === 1 ? "" : "s"}
                                    </Count>
                                  ) : null}
                                </Parts>
                              </Meta>
                            </Stack>
                          </Td>
                          <ScheduleCell job={job} names={names} paused={paused} now={now} via={job.summaries.map((s) => bySlug[s]).filter(Boolean)} />
                          <Td>
                            {job.summaries.length > 0 ? (
                              <Text kind="data" dim>
                                its summary reports
                              </Text>
                            ) : (
                              <Text kind="data">
                                <Link href={jobsHref({ notify: job.notify })}>{NOTIFY_WORD[job.notify]}</Link>
                              </Text>
                            )}
                          </Td>
                          <ResultCell job={job} running={running.has(job.slug)} now={now} />
                          <Td right>
                            <RunButton job={job} names={names} disabled={running.has(job.slug)} onRun={() => void start(job)} />
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  ))}
                </Table>
              )}
            </Panel>

            <Panel
              title="Summaries"
              meta={<Link href={jobsHref({ kind: "summary" })}>{plural(summaries.length, "summary", "summaries")}</Link>}
            >
              <Pad>
                <Text dim block>
                  Each reads its checks' runs, then sums them up.
                </Text>
              </Pad>
              {shownSummaries.length === 0 ? (
                <Empty>
                  {summaries.length > 0 ? (
                    "No summary matches these filters."
                  ) : (
                    <>
                      No summaries. <a href={newSummaryHref}>Create one</a>
                    </>
                  )}
                </Empty>
              ) : (
                <Table stack stickyHead head={jobColumns("summary")}>
                  <tbody>
                    {shownSummaries.map((s) => (
                      <Tr key={s.slug} off={!s.enabled}>
                        <Td>
                          <Switch checked={s.enabled} onChange={() => void toggle(s)} label={`${s.name} enabled`} title={s.enabled ? "Turn off" : "Turn on"} />
                        </Td>
                        <Td>
                          <Stack>
                            <TitleLink href={`#/jobs/${s.slug}`}>{s.name}</TitleLink>
                            <Meta>
                              <Parts>
                                <Link href={jobsHref({ origin: originWord(s) })}>{originWord(s)}</Link>
                                <ModelRef model="main" />
                              </Parts>
                            </Meta>
                            <Meta>
                              <Parts>
                                <Link href={jobsHref({ summary: s.slug })}>{plural(s.members.length, "check")}</Link>
                                <MemberPreview summary={s.slug} members={s.members} bySlug={bySlug} />
                              </Parts>
                            </Meta>
                          </Stack>
                        </Td>
                        <ScheduleCell job={s} names={names} paused={paused} now={now} />
                        <Td>
                          <Text kind="data">
                            <Link href={jobsHref({ notify: s.notify })}>{NOTIFY_WORD[s.notify]}</Link>
                          </Text>
                        </Td>
                        <ResultCell job={s} running={running.has(s.slug)} now={now} />
                        <Td right>
                          <RunButton job={s} names={names} disabled={running.has(s.slug)} onRun={() => void start(s)} />
                        </Td>
                      </Tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Panel>
          </Pane>
        </Cols>
      )}
    </>
  );
}

/** A job's schedule (or the summaries it runs with) and, under it, when it runs next. */
function ScheduleCell({ job, names, paused, now, via }: { job: Job; names: Record<string, string>; paused: boolean; now: number; via?: Job[] }) {
  return (
    <Td>
      <Stack>
        <Text kind="data">
          <Where job={job} names={names} />
        </Text>
        <NextRun job={job} paused={paused} now={now} via={via} />
      </Stack>
    </Td>
  );
}

/** A job's last result with the first line of what the run said, in at most three lines: the text column that takes the rest
 *  of the row. */
function ResultCell({ job, running, now }: { job: Job; running: boolean; now: number }) {
  return (
    <Td fill>
      <Stack>
        <LastResult job={job} running={running} now={now} />
        {job.last_run?.summary && <Meta clamp>{firstLine(job.last_run.summary)}</Meta>}
      </Stack>
    </Td>
  );
}

/** The first members of a summary by name, each a link: "Containers, Disks and 7 more". */
function MemberPreview({ summary, members, bySlug }: { summary: string; members: string[]; bySlug: Record<string, Job> }) {
  if (members.length === 0) return <>none yet</>;
  const shown = members.slice(0, 2);
  const rest = members.length - shown.length;
  return (
    <>
      <EntityList items={shown.map((m) => <JobRef key={m} slug={m} name={bySlug[m]?.name} />)} />
      {rest > 0 && (
        <>
          {" and "}
          <Link href={jobsHref({ summary })}>{rest} more</Link>
        </>
      )}
    </>
  );
}
