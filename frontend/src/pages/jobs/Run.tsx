// One run of a check: what it said (status, findings, numbers, the whole output), and, when the script failed, Fix with AI.
import { useState } from "react";
import { api } from "../../api";
import { CheckResult } from "../../components/CheckResult";
import { jobRunsHref, jobHref } from "../../components/EntityRefs";
import { ago, clock } from "../../fmt";
import { errorText, postCancelable, runJob, STATUS_LEVEL, STATUS_WORD, TRIGGER_WORD, type CheckDraft, type Job } from "../../jobs";
import { Button, ErrorText, KeyValue, Link, Meta, PageHeader, Panel, Status, Text } from "../../kit";
import { useStream } from "../../live";
import { useNow, usePoll } from "../../ui";
import { AiCard } from "./ai";
import { RunButton, setPendingDraft, summaryNames, useAllJobs, useRunDetail } from "./shared";

export function CheckRunPage({ slug, runId }: { slug: string; runId: number }) {
  const job = usePoll(() => api.get<Job>(`/api/jobs/${encodeURIComponent(slug)}`), 60_000, [slug]);
  const [again, setAgain] = useState(0);
  useStream(["job.finished"], (e) => {
    if (e.data.slug === slug) {
      job.reload();
      setAgain((t) => t + 1);
    }
  });
  const full = useRunDetail(runId, String(again));
  const others = useAllJobs();
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (job.error && !job.data) return <ErrorText>{job.error}</ErrorText>;
  if (!job.data) return <Meta>Loading…</Meta>;
  const j = job.data;
  const run = full.run;
  const names = summaryNames(others.all ?? []);

  const start = () =>
    runJob(slug).then(
      (r) => {
        location.hash = `#/jobs/${slug}/runs/${r.run_id}`;
      },
      (e) => setError(errorText(e)),
    );
  const save = (d: CheckDraft) =>
    api.patch<Job>(`/api/jobs/${encodeURIComponent(slug)}`, { script: d.script, note: d.note }).then(
      () => {
        setSaved(true);
        job.reload();
      },
      (e) => setError(errorText(e)),
    );
  const open = (d: CheckDraft) => {
    setPendingDraft({ slug, script: d.script, note: d.note });
    location.hash = jobHref(slug);
  };

  return (
    <>
      <PageHeader
        title={`${j.name}, run #${runId}`}
        back={{ label: j.name, href: jobHref(slug) }}
        meta={run && <span title={clock(run.started)}>{ago(run.started, now)}</span>}
      >
        <RunButton job={j} names={names} main disabled={run?.status === "running"} onRun={() => void start()} />
      </PageHeader>
      {error && <ErrorText>{error}</ErrorText>}
      {full.error && <ErrorText>This run could not be loaded: {full.error}</ErrorText>}
      {!run ? (
        !full.error && <Meta>Loading…</Meta>
      ) : (
        <>
          <Panel
            title={
              <Status tone={STATUS_LEVEL[run.status]} blink={run.status === "running"} href={jobRunsHref(slug, { status: run.status })}>
                {STATUS_WORD[run.status]}
              </Status>
            }
            pad
          >
            <KeyValue
              items={[
                ["started", <span key="s" title={clock(run.started)}>{clock(run.started)}</span>],
                ["trigger", <Link key="t" href={jobRunsHref(slug, { trigger: run.trigger })}>{TRIGGER_WORD[run.trigger]}</Link>],
              ]}
            />
            {run.status === "running" ? <Text block dim>The script is running. This view updates when it ends.</Text> : <CheckResult result={run} />}
          </Panel>
          {run.status === "error" && (
            <AiCard
              title="Fix with AI"
              ask="fix with AI"
              defaultOpen
              intro={<Text block dim>The model reads this run's error and the script, writes a fixed script and runs it once.</Text>}
              run={(signal) => postCancelable<CheckDraft>(`/api/jobs/${encodeURIComponent(slug)}/runs/${runId}/fix`, undefined, signal)}
              before={j.script ?? ""}
              actions={(d) => (
                <>
                  <Button icon="save" variant="primary" onClick={() => void save(d)} disabled={saved}>
                    {saved ? "saved to the check" : "save to the check"}
                  </Button>
                  <Button icon="fix" onClick={() => open(d)}>
                    open in the editor
                  </Button>
                </>
              )}
            />
          )}
        </>
      )}
    </>
  );
}
