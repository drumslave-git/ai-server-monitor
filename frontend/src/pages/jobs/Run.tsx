// One run of a check: what it said (status, findings, numbers, the whole output), and, when the script failed, Fix with AI.
import { useState } from "react";
import { api } from "../../api";
import { CheckResult } from "../../components/CheckResult";
import { jobRunsHref, jobHref } from "../../components/EntityRefs";
import { ago, clock } from "../../fmt";
import { errorText, runJob, STATUS_LEVEL, STATUS_WORD, TRIGGER_WORD, type Job } from "../../jobs";
import { Button, Cols, Column, ErrorText, Inline, KeyValue, Link, Meta, PageHeader, Pad, Pane, Panel, Status, Text } from "../../kit";
import { useStream } from "../../live";
import { useNow, usePoll } from "../../ui";
import { authorStart, openInEditor } from "../../components/Author";
import { runPlace, usePlacedConversation } from "../../chat/conversation";
import { InlineChat } from "../../chat/InlineChat";
import { RunButton, summaryNames, useAllJobs, useRunDetail } from "./shared";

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
  const conversation = usePlacedConversation(runPlace(runId));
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
        <Cols from="l" records>
          <Pane bare label="Run">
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
              {run.status === "running" ? <Text block dim>The script is running. This view updates when it ends.</Text> : <CheckResult result={run} titled />}
            </Panel>
          </Pane>
          {run.status === "error" && (
            <Pane assist title="Fix with AI" label="Fix with AI">
              <Pad>
                {conversation.current !== null || conversation.turns.length > 0 || conversation.busy ? (
                  <InlineChat
                    conversation={conversation}
                    placeholder="Ask for another fix, or about the error"
                    script={{
                      label: "open in the editor",
                      hint: (target) => `This tested script in the editor of ${target?.name ?? j.name}; nothing is saved until you save it there`,
                      use: (text, target) => openInEditor({ slug: target?.check ?? slug, name: target?.name ?? null, script: text }, conversation.session()),
                    }}
                  />
                ) : (
                  <Column gap={3}>
                    <Text block dim>
                      A chat with the main model, here and listed in Chat: it reads this run's error and the script, writes a fixed script and
                      tests it. Open a tested script in the check's editor; nothing is saved until you save it there.
                    </Text>
                    <Inline gap={3} align="center">
                      <Button icon="ai" variant="primary" onClick={() => void conversation.start(...authorStart({ kind: "fix", runId }))}>
                        fix with AI
                      </Button>
                    </Inline>
                  </Column>
                )}
              </Pad>
            </Pane>
          )}
        </Cols>
      )}
    </>
  );
}
