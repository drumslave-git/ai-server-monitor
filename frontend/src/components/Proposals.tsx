// What the model proposes (a better script, a new check, another schedule, switching a check off) and the owner decides:
// the card of one proposal, shared by the Proposals page and by the banner on a check's page.
import { type ReactNode, useEffect, useState } from "react";
import { api, type Schemas } from "../api";
import { ago } from "../fmt";
import { errorText, NOTIFY_WORD, scheduleWord, type Job } from "../jobs";
import { Actions, Button, Card, Cards, Code, Column, Icon, type IconName, Labeled, LinkButton, Panel, Pad, Split, Status, Table, Td, Text, type Tone, Tr } from "../kit";
import { useStream } from "../live";
import { usePoll } from "../ui";
import { CheckResult } from "./CheckResult";
import { ChatRef, JobRef, ProposalRef, proposalsHref, RunRef } from "./EntityRefs";
import { ScriptDiff } from "./ScriptDiff";

export type Proposal = Schemas["Proposal"];
type ProposalList = Schemas["ProposalList"];

export const KIND_WORD: Record<Proposal["kind"], string> = {
  improve_script: "better script",
  new_check: "new check",
  schedule: "other schedule",
  disable: "switch off",
};
const KIND_ICON: Record<Proposal["kind"], IconName> = { improve_script: "scripts", new_check: "add", schedule: "jobs", disable: "stop" };
const STATUS_TONE: Record<Proposal["status"], Tone> = { pending: "warn", approved: "ok", rejected: "off", failed: "crit" };
export const STATUS_WORDS: Record<Proposal["status"], string> = { pending: "pending", approved: "approved", rejected: "rejected", failed: "failed" };
const BY_WORD = { web: "in the web UI", telegram: "in Telegram" } as const;

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | null => (typeof v === "number" ? v : null);
/** The schedule a payload or the check's current state carries, in words. */
const scheduleOf = (s: { interval_s?: unknown; cron?: unknown }) => scheduleWord({ interval_s: num(s.interval_s), cron: text(s.cron) || null });

/** The check a proposal is about: its name and slug, a link to it unless it is new or gone. */
function CheckLine({ proposal: p }: { proposal: Proposal }) {
  if (p.kind === "new_check") return <>{`${text(p.payload.name) || p.job_slug} (${p.job_slug}), not made yet`}</>;
  if (p.check_deleted) return <>{`${p.job_name ?? p.job_slug} (${p.job_slug}), deleted`}</>;
  return <JobRef slug={p.job_slug} name={p.job_name ?? undefined} />;
}

/** The run a summary's proposal came from: the link needs the run's check, which the run says. */
function RunSource({ id }: { id: string }) {
  const [slug, setSlug] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.get<{ job_slug: string }>(`/api/jobs/runs/${encodeURIComponent(id)}`).then(
      (run) => alive && setSlug(run.job_slug),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [id]);
  return slug ? <RunRef slug={slug} id={Number(id)}>{`run #${id} of ${slug}`}</RunRef> : <>{`run #${id}`}</>;
}

/** Where a proposal came from. */
function Source({ proposal: p }: { proposal: Proposal }) {
  if (p.source_kind === "chat" && p.source_id) return <ChatRef id={p.source_id} />;
  if (p.source_kind === "summary_run" && p.source_id) return <RunSource id={p.source_id} />;
  return <>{p.source_kind === "fix" ? "Fix with AI" : p.source_kind.replace("_", " ")}</>;
}

/** Facts about a proposal as a one-row table (the table rule: every fact on one line at its content, the last one takes the
 *  rest of the row; under 640px each stands as a block under its name). */
function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <Table stack head={items.map(([name]) => name)}>
      <tbody>
        <Tr>
          {items.map(([name, value], i) => (
            <Td key={name} fill={i === items.length - 1}>
              {value}
            </Td>
          ))}
        </Tr>
      </tbody>
    </Table>
  );
}

const noteText = (n: string) => (n.trim() ? n : "none");

/** What the proposal would change, by kind. */
export function ProposalChange({ proposal: p }: { proposal: Proposal }) {
  const cur = p.current;
  if (p.kind === "disable") return <Text block>The check would be switched off. Its runs and its script stay.</Text>;
  if (p.kind === "schedule")
    return (
      <Facts
        items={[
          ["now", cur ? scheduleOf(cur) : "unknown"],
          ["proposed", scheduleOf(p.payload)],
        ]}
      />
    );
  const script = text(p.payload.script);
  const noteChanged = p.kind === "improve_script" && typeof p.payload.note === "string" && p.payload.note !== (cur?.note ?? "");
  const facts: [string, string][] = [];
  if (p.kind === "new_check") {
    facts.push(["name", text(p.payload.name) || p.job_slug], ["schedule", scheduleOf(p.payload)]);
    const notify = text(p.payload.notify) as Job["notify"];
    if (notify) facts.push(["notify", NOTIFY_WORD[notify] ?? notify]);
    if (text(p.payload.note)) facts.push(["note", text(p.payload.note)]);
  }
  return (
    <Column gap={3}>
      {facts.length > 0 && <Facts items={facts} />}
      {/* a new script names itself ("New script"); a changed one is labeled over its two versions */}
      {p.kind === "new_check" ? (
        <ScriptDiff before="" after={script} />
      ) : (
        <Labeled label="script, now → proposed">
          <ScriptDiff before={cur?.script ?? ""} after={script} />
        </Labeled>
      )}
      {noteChanged && (
        <Labeled label="note for the model">
          <Facts items={[["now", noteText(cur?.note ?? "")], ["proposed", noteText(text(p.payload.note))]]} />
        </Labeled>
      )}
    </Column>
  );
}

/** How the proposals are decided: the buttons of a card use it. `done` runs after an answer (the lists reload). */
export function useDecide(done: () => void) {
  const [busy, setBusy] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const decide = async (id: number, decision: "approve" | "reject") => {
    setBusy(id);
    setErrors((e) => ({ ...e, [id]: "" }));
    try {
      await api.post(`/api/proposals/${id}/${decision}`, {});
    } catch (e) {
      setErrors((all) => ({ ...all, [id]: errorText(e) }));
    } finally {
      setBusy(null);
      done();
    }
  };
  return { busy, errors, decide };
}

/** One proposal as a card: its head shows what it is; the body says why, what changes and what the model's test run showed,
 *  and ends in the two decisions (as an approval's card does). compact (the banner on a check's page) leaves out where it came from and when.
 *  alone: the card is the page of this proposal, so it leaves out the link to that page. */
export function ProposalCard({
  proposal: p,
  now,
  compact,
  alone,
  defaultOpen,
  busy,
  error,
  onDecide,
}: {
  proposal: Proposal;
  now: number;
  compact?: boolean;
  alone?: boolean;
  defaultOpen?: boolean;
  busy?: boolean;
  error?: string;
  onDecide: (id: number, decision: "approve" | "reject") => void;
}) {
  const pending = p.status === "pending";
  const name = p.kind === "new_check" ? text(p.payload.name) || p.job_slug : (p.job_name ?? p.job_slug);
  return (
    <Card
      defaultOpen={defaultOpen}
      title={
        <>
          <Icon name={KIND_ICON[p.kind]} /> {KIND_WORD[p.kind]}: {name}
        </>
      }
      status={<Status tone={STATUS_TONE[p.status]}>{STATUS_WORDS[p.status]}</Status>}
      meta={ago(p.created, now)}
      below={error ? <Pad><Text block tone="crit">{error}</Text></Pad> : undefined}
    >
      <Column gap={3}>
        {p.check_deleted && pending && <Text block tone="warn">The check was deleted since this was proposed, so it can only be rejected.</Text>}
        <Text block wrap>{p.reason}</Text>
        {/* what would change, and beside it, where the card has the room for both (80rem for the change, a script's two
            versions side by side, and 48rem, the facts on one line with a new check's name: at 40rem the check of "proposal
            #2" broke onto a second line at 2560, 8px short, the change beside it half empty), the model's test run, the
            facts and the decisions; narrower they stand under each other in that order */}
        <Split>
          <Column gap={3} flex="2 1 80rem">
            <ProposalChange proposal={p} />
          </Column>
          <Column gap={3} flex="1 1 48rem">
            {p.test && (
              <Labeled label="test run by the model">
                <CheckResult result={p.test} compact={compact} />
              </Labeled>
            )}
            {!compact && (
              <Facts
                // the short facts first, the check (a name and what it is, the long one) last, taking the rest of the row: as
                // the first it took a third of a narrow card and put "proposal #2" on a line of its own
                items={[
                  ...(alone ? [] : ([["proposal", <ProposalRef id={p.id} />]] as [string, ReactNode][])),
                  ["from", <Source proposal={p} />],
                  ["proposed", ago(p.created, now)],
                  ...(p.decided ? ([["decided", `${p.status} ${p.decided_by ? BY_WORD[p.decided_by] : ""} ${ago(p.decided, now)}`.replace(/\s+/g, " ")]] as [string, string][]) : []),
                  ["check", <CheckLine proposal={p} />],
                ]}
              />
            )}
            {p.error && <Code wrap>{p.error}</Code>}
            {pending && (
              <Actions>
                {!p.check_deleted && (
                  <Button variant="primary" title={`Apply this change to ${name}`} disabled={busy} onClick={() => onDecide(p.id, "approve")}>
                    approve
                  </Button>
                )}
                <Button title="Reject this proposal" disabled={busy} onClick={() => onDecide(p.id, "reject")}>
                  reject
                </Button>
              </Actions>
            )}
          </Column>
        </Split>
      </Column>
    </Card>
  );
}

/** The banner on a check's page: its proposals that wait for a decision, as compact cards. Nothing when there are none. */
export function CheckProposals({ slug }: { slug: string }) {
  const list = usePoll(() => api.get<ProposalList>("/api/proposals?status=pending"), 30_000, [slug]);
  useStream(["proposal"], () => list.reload());
  const { busy, errors, decide } = useDecide(list.reload);
  const mine = (list.data?.proposals ?? []).filter((p) => p.job_slug === slug);
  if (mine.length === 0) return null;
  const now = Date.now() / 1000;
  return (
    <Panel
      hazard="warn"
      title={mine.length === 1 ? "1 proposal waits for you" : `${mine.length} proposals wait for you`}
      aside={<LinkButton href={proposalsHref({ check: slug })}>open on the proposals page</LinkButton>}
    >
      <Pad>
        <Text block>The model suggests these changes to this check. Nothing changes until you approve.</Text>
      </Pad>
      {/* the proposals are the panel's rows (a card in a panel has no frame of its own) */}
      <Cards>
        {mine.map((p) => (
          <ProposalCard key={p.id} proposal={p} now={now} compact defaultOpen busy={busy === p.id} error={errors[p.id]} onDecide={(id, d) => void decide(id, d)} />
        ))}
      </Cards>
    </Panel>
  );
}
