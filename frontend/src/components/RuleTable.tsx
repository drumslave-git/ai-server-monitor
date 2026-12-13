// Rules as a table, a row each: the rule's name, its check, its last firing, what it tests (when) and what it does
// (then). The Rules page lists every rule with its switch; a check's page lists its own (no check column: every rule is
// its own); the chat shows a rule it drafted, not saved yet, as the row it will be (no switch, no firing yet).
import { ago, clock } from "../fmt";
import { Button, Code, Panel, Parts, Stack, Status, Switch, Table, Td, Text, TitleLink, Tr, type TableColumn } from "../kit";
import { useAllJobs } from "../pages/jobs/shared";
import {
  ACTION_WORD,
  actionText,
  conditionLines,
  FIRING_TONE,
  FIRING_WORD,
  newRuleHref,
  openRuleDraft,
  ruleHref,
  setPendingRule,
  type Action,
  type Rule,
  type RuleCreate,
} from "../rules";
import { useNow } from "../ui";
import { JobRef } from "./EntityRefs";

export function RuleTable({
  rules,
  names,
  onToggle,
  firingsHref,
  stickyHead,
  dense,
  stack = true,
}: {
  /** Saved rules, or a draft (a RuleCreate: its name opens it in the rule editor). */
  rules: (Rule | RuleCreate)[];
  /** The check column, with the checks' names by slug. */
  names?: Record<string, string>;
  /** The on column: a saved rule's switch. */
  onToggle?: (rule: Rule, enabled: boolean) => void;
  /** The last firing column: where a saved rule's firing links to (its firings). */
  firingsHref?: (rule: Rule) => string;
  stickyHead?: boolean;
  dense?: boolean;
  /** "over": records only where the table is wider than its place (the chat's column holds it as a table at 1280, two lines a row). */
  stack?: true | "over";
}) {
  const now = useNow();
  const head: TableColumn[] = [
    ...(onToggle ? [{ label: "on", room: "5.5rem" }] : []),
    // the rule's name takes the rest of the facts' line where the texts stand under them (TableColumn grow)
    { label: "rule", role: "source", room: "16rem", line: true, grow: true },
    ...(names ? [{ label: "check", role: "source" } as const] : []),
    ...(firingsHref ? [{ label: "last firing", room: "12rem" }] : []),
    // the row's texts stand last and take the rest of the row, so the list spans its pane; where the facts crowd them
    // they stand on lines of their own under the facts, in this order (kit README, Layout system: records)
    { label: "when" },
    { label: "then" },
  ];
  return (
    <Table stack={stack} stickyHead={stickyHead} dense={dense} head={head}>
      <tbody>
        {rules.map((r, i) => {
          const saved = "id" in r ? r : null;
          return (
            <Tr key={saved?.id ?? i} off={saved ? !saved.enabled : undefined}>
              {onToggle && (
                <Td>{saved && <Switch checked={saved.enabled} onChange={(on) => onToggle(saved, on)} label={`${r.name} enabled`} title={saved.enabled ? "Turn off" : "Turn on"} />}</Td>
              )}
              <Td>
                {saved ? (
                  <TitleLink href={ruleHref(saved.id)}>{r.name}</TitleLink>
                ) : (
                  <TitleLink href={newRuleHref(r.check_slug)} onClick={() => setPendingRule(r)}>
                    {r.name}
                  </TitleLink>
                )}
              </Td>
              {names && (
                <Td nowrap>
                  <JobRef slug={r.check_slug} name={names[r.check_slug]} />
                </Td>
              )}
              {firingsHref && (
                <Td nowrap>
                  {saved?.last_firing ? (
                    <Parts>
                      <Status tone={FIRING_TONE[saved.last_firing.status]} href={firingsHref(saved)}>
                        {FIRING_WORD[saved.last_firing.status]}
                      </Status>
                      <span title={clock(saved.last_firing.ts)}>{ago(saved.last_firing.ts, now)}</span>
                    </Parts>
                  ) : saved && !saved.enabled && !onToggle ? (
                    "off"
                  ) : (
                    "never"
                  )}
                </Td>
              )}
              <Td fill>
                <Stack>
                  {conditionLines(r.conditions ?? []).map((line, i) => (
                    <Text key={i}>{line}</Text>
                  ))}
                </Stack>
              </Td>
              <Td fill>
                <Stack>
                  {r.actions.map((a, i) => (
                    <ActionLine key={i} action={a} />
                  ))}
                </Stack>
              </Td>
            </Tr>
          );
        })}
      </tbody>
    </Table>
  );
}

/** One action in a rule's "then": its kind and what it says or runs; a host command as code, its lines as written. */
function ActionLine({ action }: { action: Action }) {
  if (action.kind !== "host_command") return <Text>{actionText(action)}</Text>;
  return (
    <Stack>
      <Text>{ACTION_WORD.host_command}:</Text>
      <Code wrap>{action.command}</Code>
    </Stack>
  );
}

/** A rule the chat drafted (and its tool checked): the row it will be in the Rules list, and the way to open it in the
 *  rule editor, where it is saved. */
export function RuleDraftCard({ draft }: { draft: RuleCreate }) {
  const jobs = useAllJobs();
  const names = Object.fromEntries((jobs.all ?? []).map((j) => [j.slug, j.name]));
  return (
    <Panel
      title="Rule draft"
      meta="not saved"
      aside={
        <Button icon="rules" onClick={() => openRuleDraft(draft)}>
          open in the rule editor
        </Button>
      }
    >
      {/* a table with its column names, as in the Rules list, wherever the chat's column holds it; records on a phone */}
      <RuleTable rules={[draft]} names={names} stack="over" />
    </Panel>
  );
}
