// Rules: "if this, then that" on a check's runs. The list shows every rule with its last firing, and the firings under
// them; a rule's editor (a new rule, one that exists, or one the chat drafted) tests the rule on its check's newest run.
// A rule's actions run at once when it fires, with no approval card: the owner approved them by writing the rule.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError, type Schemas } from "../api";
import { ActiveFilters, type ActiveFilter } from "../components/ActiveFilters";
import { JobRef, RuleRef, RunRef } from "../components/EntityRefs";
import { RuleTable } from "../components/RuleTable";
import { ago, clock, plural } from "../fmt";
import { errorText, STATUS_LEVEL, STATUS_WORD } from "../jobs";
import { CodeEditor } from "../kit/editor";
import {
  AssistSlot,
  Button,
  Checkbox,
  Code,
  Cols,
  Column,
  Confirm,
  Empty,
  ErrorText,
  Field,
  FieldError,
  FieldPair,
  FormCols,
  IconButton,
  Inline,
  Input,
  Link,
  LinkButton,
  Meta,
  PageHeader,
  Pad,
  Pane,
  Panel,
  Parts,
  Select,
  Stack,
  Status,
  Switch,
  Table,
  Td,
  Text,
  Textarea,
  Toolbar,
  Tr,
  useFieldId,
  type TableColumn,
} from "../kit";
import { useStream } from "../live";
import { useUrlFilters } from "../route";
import {
  ACTION_WORD,
  blankAction,
  blankCondition,
  COMPARES,
  CONDITION_WORD,
  conditionText,
  FIRING_TONE,
  FIRING_WORD,
  newRuleHref,
  pendingRule,
  RESULT_TONE,
  RESULT_WORD,
  ruleHref,
  rulesHref,
  RUN_STATUSES,
  setPendingRule,
  SOURCE_WORD,
  TEXT_OP_WORD,
  type Action,
  type ActionResult,
  type Condition,
  type Firing,
  type Rule,
  type RuleCreate,
  type RuleTestResult,
} from "../rules";
import { useNewestRead, useNow, usePoll } from "../ui";
import { useAllJobs } from "./jobs/shared";

/** The filters of the list, in the address (`#/rules?check=ecoflow`): the server filters by them. */
const LIST_FILTERS = ["check", "rule"] as const;

const PLACEHOLDERS = "{check} {status} {summary} {findings} {output} {perf.<label>}";

export function RulesPage({ params = [] }: { params?: string[] }) {
  const id = params[0];
  if (id === "new") return <NewRule />;
  if (id && /^\d+$/.test(id)) return <OpenRule id={Number(id)} />;
  return <RuleList />;
}

/** The names of the checks by slug, for the links to them. */
function useCheckNames() {
  const jobs = useAllJobs();
  const names: Record<string, string> = {};
  for (const j of jobs.all ?? []) names[j.slug] = j.name;
  return { names, checks: (jobs.all ?? []).filter((j) => j.kind === "check"), error: jobs.error };
}

// ------------------------------------------------------------------------------------------------------------- list

function RuleList() {
  const [filters, setFilters] = useUrlFilters(LIST_FILTERS);
  const query = filters.check ? `?${new URLSearchParams({ check: filters.check })}` : "";
  const rules = usePoll(() => api.get<Schemas["RuleList"]>(`/api/rules${query}`), 30_000, [query]);
  useStream(["rule"], () => rules.reload());
  const { names } = useCheckNames();
  const [error, setError] = useState<string | null>(null);
  const items = rules.data?.rules ?? [];
  const active: ActiveFilter[] = [
    filters.check && { label: "check", value: names[filters.check] ?? filters.check, onClear: () => setFilters({ check: "" }) },
    filters.rule && { label: "rule", value: items.find((r) => String(r.id) === filters.rule)?.name ?? `#${filters.rule}`, onClear: () => setFilters({ rule: "" }) },
  ].filter((x): x is ActiveFilter => Boolean(x));

  const toggle = (rule: Rule, enabled: boolean) =>
    api.patch<Rule>(`/api/rules/${rule.id}`, { enabled }).then(
      () => rules.reload(),
      (e) => setError(errorText(e)),
    );

  return (
    <>
      <PageHeader
        title="Rules"
        tools={active.length > 0 ? <Toolbar><ActiveFilters items={active} /></Toolbar> : undefined}
        note="After every stored run of its check a rule tests its conditions; when all hold, its actions run at once, with no approval."
      >
        <LinkButton variant="primary" icon="add" href={newRuleHref(filters.check)}>
          new rule
        </LinkButton>
      </PageHeader>
      {error && <ErrorText>{error}</ErrorText>}
      {rules.error && !rules.data && <ErrorText>Backend unreachable: {rules.error}</ErrorText>}
      {!rules.data ? (
        !rules.error && <Meta>Loading…</Meta>
      ) : (
        <Cols from="l">
          <Pane bare label="Rules and their firings">
            <Panel title="Rules" meta={plural(items.length, "rule")}>
              {items.length === 0 ? (
                <Empty>
                  {filters.check ? (
                    <>
                      No rule on this check. <Link href={newRuleHref(filters.check)}>Write one</Link>
                    </>
                  ) : (
                    <>
                      No rules. <Link href={newRuleHref()}>Write one</Link>, or ask the chat to draft one.
                    </>
                  )}
                </Empty>
              ) : (
                <RuleTable rules={items} names={names} onToggle={(r, on) => void toggle(r, on)} firingsHref={(r) => rulesHref({ ...filters, rule: r.id })} stickyHead />
              )}
            </Panel>
            <Firings check={filters.check} rule={filters.rule} names={names} />
          </Pane>
        </Cols>
      )}
    </>
  );
}

const firingColumns: TableColumn[] = [
  { label: "fired", role: "time" },
  // the rule's name takes the rest of the facts' line where the actions stand under them, as in the rules over it
  { label: "rule", role: "source", grow: true },
  { label: "check", role: "source" },
  { label: "run", room: "6rem" },
  { label: "status", role: "status" },
  // the text: it takes the rest of the row, and stands on a line of its own under the facts where they crowd it
  { label: "actions" },
];

/** The latest firings, newest first: of one rule, of the rules of one check, or of all rules. */
function Firings({ check, rule, names }: { check?: string; rule?: string | number; names: Record<string, string> }) {
  const params = new URLSearchParams({ limit: "50" });
  if (check) params.set("check", check);
  if (rule) params.set("rule", String(rule));
  const query = params.toString();
  const firings = usePoll(() => api.get<Schemas["FiringList"]>(`/api/rules/firings?${query}`), 30_000, [query]);
  useStream(["rule"], () => firings.reload());
  const now = useNow();
  const items = firings.data?.firings ?? [];
  return (
    <Panel title="Firings" meta={firings.data ? plural(items.length, "firing") : undefined}>
      {firings.error && !firings.data && <ErrorText>{firings.error}</ErrorText>}
      {firings.data && items.length === 0 ? (
        <Empty>No firings yet. A rule fires when a run of its check meets all its conditions.</Empty>
      ) : (
        <Table stack dense head={firingColumns}>
          <tbody>
            {items.map((f) => (
              <FiringRow key={f.id} firing={f} names={names} now={now} />
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

function FiringRow({ firing: f, names, now }: { firing: Firing; names: Record<string, string>; now: number }) {
  return (
    <Tr>
      <Td nowrap>
        <span title={clock(f.ts)}>{ago(f.ts, now)}</span>
      </Td>
      <Td>
        <RuleRef id={f.rule_id} name={f.rule_name} />
      </Td>
      <Td nowrap>
        <JobRef slug={f.check_slug} name={names[f.check_slug]} />
      </Td>
      <Td nowrap>
        <RunRef slug={f.check_slug} id={f.run_id}>
          #{f.run_id}
        </RunRef>
      </Td>
      <Td nowrap>
        <Status tone={FIRING_TONE[f.status]} blink={f.status === "running"}>
          {FIRING_WORD[f.status]}
        </Status>
      </Td>
      <Td fill>
        <Stack>
          {f.results.map((r, i) => (
            <Result key={i} result={r} />
          ))}
        </Stack>
      </Td>
    </Tr>
  );
}

/** One action of a firing: how it went, and what it said (sent to, the exit, the error). */
function Result({ result: r }: { result: ActionResult }) {
  return (
    <Parts>
      <Status tone={RESULT_TONE[r.status]} blink={r.status === "pending"}>
        {RESULT_WORD[r.status]}
      </Status>
      {ACTION_WORD[r.kind as Action["kind"]] ?? r.kind}
      {r.detail || null}
    </Parts>
  );
}

// ----------------------------------------------------------------------------------------------------------- editor

function NewRule() {
  const [filters] = useUrlFilters(["check"] as const);
  // the chat's draft, once: the editor holds it from here, and the next new rule starts empty
  const [draft] = useState(() => pendingRule());
  useEffect(() => setPendingRule(null), []);
  const initial: RuleCreate = draft ?? { name: "", enabled: true, check_slug: filters.check, conditions: [], actions: [blankAction("telegram")] };
  return <RuleEditor key={filters.check} rule={null} initial={initial} drafted={draft !== null} />;
}

function OpenRule({ id }: { id: number }) {
  const rule = usePoll(() => api.get<Rule>(`/api/rules/${id}`), 60_000, [id]);
  // discard opens the editor anew (its key), as it was saved
  const [opened, setOpened] = useState(0);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  // the rule as the form was opened with, held while the form has unsaved edits: a newer version the poll brings does not
  // open the editor anew over them, and a save writes the form as it stands
  const [held, setHeld] = useState<Rule | null>(null);
  // the rule as the save answered, until the read again brings it (not the version it replaced in between)
  const [written, setWritten] = useState<Rule | null>(null);
  if (rule.error && !rule.data) return <ErrorText>{rule.error}</ErrorText>;
  if (!rule.data) return <Meta>Loading…</Meta>;
  const current = written && written.updated > rule.data.updated ? written : rule.data;
  const shown = held ?? current;
  return (
    <RuleEditor
      key={`${id}:${shown.updated}:${opened}`}
      rule={current}
      initial={shown}
      saved={savedAt === current.updated}
      onEdited={() => setHeld(shown)}
      onDiscard={() => {
        setHeld(null);
        setOpened((n) => n + 1);
      }}
      onSaved={(done) => {
        setHeld(null);
        setWritten(done);
        setSavedAt(done.updated);
        rule.reload();
      }}
    />
  );
}

/** One condition of the form, a stable key for its row; `value` is a number condition's value as typed. */
type ConditionRow = { key: number; condition: Condition; value: string };
/** One action of the form; `args` is an MCP call's arguments as typed (JSON). */
type ActionRow = { key: number; action: Action; args: string };

let lastKey = 0;
const conditionRow = (condition: Condition, value?: string): ConditionRow => ({
  key: ++lastKey,
  condition,
  value: value ?? (condition.kind === "perf" ? String(condition.value) : ""),
});
const actionRow = (action: Action): ActionRow => ({
  key: ++lastKey,
  action,
  // an MCP call with no arguments takes none ({}, as the server reads it)
  args: action.kind === "mcp_call" ? JSON.stringify(action.arguments ?? {}, null, 2) : "",
});

/** What is wrong with a condition as typed, if anything: a number condition's value, a status condition's statuses. */
function conditionProblem(row: ConditionRow): string | null {
  const c = row.condition;
  if (c.kind === "perf") return row.value.trim() === "" || !Number.isFinite(Number(row.value)) ? "a number" : null;
  if (c.kind === "status") return c.statuses.length === 0 ? "choose at least one" : null;
  return null;
}

/** The longest command the server takes (HostCommandAction.command). */
const COMMAND_MAX = 4000;

/** What is wrong with an action as typed, if anything: a host command's text or an MCP call's arguments. */
function actionProblem(row: ActionRow): string | null {
  if (row.action.kind === "host_command") {
    const command = row.action.command;
    return command.trim() === "" ? "a command" : command.length > COMMAND_MAX ? `at most ${COMMAND_MAX} characters` : null;
  }
  if (row.action.kind !== "mcp_call") return null;
  if (row.args.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(row.args);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? null : "a JSON object, such as {}";
  } catch {
    return "a JSON object, such as {}";
  }
}

/** The conditions and actions of the form, as the API takes them. */
function partsOf(conditions: ConditionRow[], actions: ActionRow[]): { conditions: Condition[]; actions: Action[] } {
  return {
    conditions: conditions.map((r) => (r.condition.kind === "perf" ? { ...r.condition, value: Number(r.value) } : r.condition)),
    actions: actions.map((r) => (r.action.kind === "mcp_call" ? { ...r.action, arguments: r.args.trim() ? (JSON.parse(r.args) as Record<string, unknown>) : {} } : r.action)),
  };
}

/** The MCP servers and their tools, for the selects of an MCP call (empty when the list could not be loaded); each tool
 *  with the schema of what it takes, as its server last listed it (null: none stored). */
type McpTools = { servers: string[]; tools: { server: string; tool: string; schema: Record<string, unknown> | null }[] };

function RuleEditor({
  rule,
  initial,
  drafted,
  saved,
  onEdited,
  onDiscard,
  onSaved,
}: {
  rule: Rule | null;
  initial: RuleCreate;
  drafted?: boolean;
  saved?: boolean;
  /** The form now has unsaved edits. */
  onEdited?: () => void;
  onDiscard?: () => void;
  onSaved?: (rule: Rule) => void;
}) {
  const formId = useFieldId();
  const { names, checks } = useCheckNames();
  const [name, setName] = useState(initial.name);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [check, setCheck] = useState(initial.check_slug);
  const [conditions, setConditions] = useState<ConditionRow[]>(() => (initial.conditions ?? []).map((c) => conditionRow(c)));
  const [actions, setActions] = useState<ActionRow[]>(() => initial.actions.map(actionRow));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  // a delete on its way: its own state, so the save button does not read "saving…" while the rule is being deleted
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a save or a test the server refused for one field: the check it was sent with no longer exists (its name as this page
  // last listed it), or another rule has the name it was sent with; the error stands under that field while it holds
  // that value
  const [checkGone, setCheckGone] = useState<{ slug: string; name?: string } | null>(null);
  const [nameTaken, setNameTaken] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [tested, setTested] = useState<{ result: RuleTestResult; conditions: Condition[] } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [mcp, setMcp] = useState<McpTools | null>(null);
  const needsMcp = actions.some((r) => r.action.kind === "mcp_call");
  const askMcp = useNewestRead();
  useEffect(() => {
    if (!needsMcp || mcp) return;
    const isNewest = askMcp();
    api.get<Schemas["McpToolsPage"]>("/api/mcp/tools").then(
      (r) => isNewest() && setMcp({ servers: r.servers.map((s) => s.name), tools: r.tools.map((t) => ({ server: t.server, tool: t.tool, schema: t.input_schema })) }),
      () => isNewest() && setMcp({ servers: [], tools: [] }),
    );
  }, [needsMcp, mcp, askMcp]);
  // the perf labels the check's newest finished run printed (the job's last run, as its page shows it), offered for a
  // number condition (free text stays allowed)
  const [printed, setPrinted] = useState<{ check: string; labels: string[] } | null>(null);
  const needsLabels = check !== "" && conditions.some((r) => r.condition.kind === "perf");
  const askLabels = useNewestRead();
  useEffect(() => {
    if (!needsLabels || printed?.check === check) return;
    const isNewest = askLabels();
    api.get<Schemas["Job"]>(`/api/jobs/${encodeURIComponent(check)}`).then(
      (job) => isNewest() && setPrinted({ check, labels: (job.last_run?.perf ?? []).map((p) => p.label) }),
      () => isNewest() && setPrinted({ check, labels: [] }),
    );
  }, [needsLabels, check, printed, askLabels]);
  const labels = printed?.check === check ? printed.labels : [];
  const labelList = `${formId}-labels`;

  const changed = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setDirty(true);
    onEdited?.();
  };
  const setCondition = (key: number, patch: Partial<ConditionRow>) =>
    changed(setConditions)(conditions.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const setAction = (key: number, patch: Partial<ActionRow>) => changed(setActions)(actions.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  // the fields' errors show from the first save or test on, as the server's do on the other forms: a line just added
  // is empty, not wrong
  const [tried, setTried] = useState(false);
  const problem =
    conditions.some((r) => conditionProblem(r)) || actions.some((r) => actionProblem(r))
      ? "Fix the fields marked in red first."
      : actions.length === 0
        ? "A rule needs at least one action."
        : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    setCheckGone(null);
    setNameTaken(null);
    const body = { name, enabled, check_slug: check, ...partsOf(conditions, actions) };
    const req = rule ? api.patch<Rule>(`/api/rules/${rule.id}`, body) : api.post<Rule>("/api/rules", body);
    req.then(
      (done) => {
        setBusy(false);
        if (rule) onSaved?.(done);
        else location.hash = ruleHref(done.id);
      },
      (err) => {
        setBusy(false);
        const refused = refusal(err);
        if (refused === "check gone") setCheckGone({ slug: body.check_slug, name: names[body.check_slug] });
        else if (refused === "name taken") setNameTaken(body.name);
        else setError(errorText(err));
      },
    );
  };

  const remove = () => {
    if (!rule) return;
    setRemoving(true);
    api.del(`/api/rules/${rule.id}`).then(
      () => {
        location.hash = rulesHref();
      },
      (err) => {
        setRemoving(false);
        setAsking(false);
        setError(errorText(err));
      },
    );
  };

  const test = () => {
    // the browser's own check of the fields the test sends, as a save has it: an empty one (a text, a message) is marked
    // at its field, where the server would refuse it as one error in the test pane (the name is not sent, and the test
    // waits for a check)
    const form = document.getElementById(formId) as HTMLFormElement | null;
    const empty = [...(form?.elements ?? [])].find(
      (el): el is HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement =>
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) && el.name !== "name" && !el.checkValidity(),
    );
    if (empty) {
      empty.reportValidity();
      return;
    }
    setTried(true);
    if (problem) {
      setTestError(problem);
      return;
    }
    setTesting(true);
    setTestError(null);
    const parts = partsOf(conditions, actions);
    api.post<RuleTestResult>("/api/rules/test", { check_slug: check, ...parts }).then(
      (r) => {
        setTesting(false);
        setTested({ result: r, conditions: parts.conditions });
      },
      (err) => {
        setTesting(false);
        setTested(null);
        if (refusal(err) === "check gone") {
          const gone = { slug: check, name: names[check] };
          setCheckGone(gone);
          setTestError(goneText(gone));
        } else setTestError(errorText(err));
      },
    );
  };

  const creating = rule === null;
  const known = checks.some((c) => c.slug === check);
  const gone = checkGone?.slug === check ? checkGone : null;
  const checkError = gone && goneText(gone);
  const nameError = nameTaken !== null && nameTaken === name ? "Another rule has this name: choose another." : null;
  return (
    <>
      <PageHeader
        title={creating ? "New rule" : rule.name}
        back={{ label: "rules", href: rulesHref() }}
        meta={
          rule && (
            <Parts>
              {rule.enabled ? "on" : "off"}
              {rule.last_firing ? <span title={clock(rule.last_firing.ts)}>last fired {ago(rule.last_firing.ts)}</span> : "never fired"}
            </Parts>
          )
        }
        note={drafted ? "Drafted in the chat: nothing is saved until you save it." : undefined}
        status={
          error ? (
            <ErrorText>{error}</ErrorText>
          ) : saved && !dirty ? (
            <Status tone="ok" plain>
              saved
            </Status>
          ) : undefined
        }
      >
        {rule && (
          <Button icon="remove" variant="danger" onClick={() => setAsking(true)} disabled={busy} busy={removing}>
            {removing ? "deleting…" : "delete"}
          </Button>
        )}
        {/* discard, then save, as on every form: a new rule is given up (back to the rules, nothing made), a rule that
            exists gets its form back as it was saved (pressed only when something changed) */}
        <Button icon="discard" disabled={busy || removing || (!creating && !dirty)} onClick={creating ? () => (location.hash = rulesHref()) : onDiscard}>
          discard
        </Button>
        <Button variant="primary" icon={creating ? "add" : "save"} type="submit" form={formId} disabled={removing || (!creating && !dirty)} busy={busy}>
          {busy ? "saving…" : creating ? "create rule" : "save"}
        </Button>
      </PageHeader>
      {/* the Test is a table (each condition and action with its result): it stands beside the form only where the
          assist column holds a table (main from XL, 1440px); under that it stands under the form at its whole width, before
          the firings. From M on (976px) a 1280 window gave it the assist's least, 384px, and its rows stood as sentences */}
      <Cols from="xl">
        <Column gap={4}>
          <Column gap={4} id={formId} onSubmit={submit}>
            <Panel title="Rule" pad>
              {/* one line where it fits, the name taking the most of it (a rule's name is a sentence); in the field grid
                  each had a column of its own, and at 3440 the name stood in 310px beside a bare row */}
              <FormCols>
                <Inline gap={5} align="start">
                  <Field label="name" required error={nameError} flex="2 1 var(--measure-control)">
                    <Input name="name" value={name} onChange={(e) => changed(setName)(e.target.value)} required maxLength={200} invalid={nameError !== null} />
                  </Field>
                  <Field label="check" required help="Its runs are what the rule tests." error={checkError} flex="1 1 var(--measure-control)">
                    <Select value={check} onChange={(e) => changed(setCheck)(e.target.value)} required invalid={checkError !== null}>
                      <option value="">choose a check</option>
                      {check && !known && <option value={check}>{names[check] ?? gone?.name ?? check}</option>}
                      {checks.map((c) => (
                        <option key={c.slug} value={c.slug}>
                          {c.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="on" group flex="0 0 auto">
                    <Switch checked={enabled} onChange={changed(setEnabled)} label="rule enabled" text={enabled ? "fires on runs of its check" : "off: fires on nothing"} />
                  </Field>
                </Inline>
              </FormCols>
            </Panel>
            <Panel title="When" meta={plural(conditions.length, "condition")} note="All must hold. With none the rule fires on every run of its check.">
              <Pad gap={3}>
                {conditions.length > 0 && (
                  <FormCols>
                    {conditions.map((row) => (
                      <ConditionFields
                        key={row.key}
                        row={row}
                        tried={tried}
                        labels={labels}
                        labelList={labelList}
                        onChange={(patch) => setCondition(row.key, patch)}
                        onRemove={() => changed(setConditions)(conditions.filter((r) => r.key !== row.key))}
                      />
                    ))}
                  </FormCols>
                )}
                {labels.length > 0 && (
                  <datalist id={labelList}>
                    {labels.map((l) => (
                      <option key={l} value={l} />
                    ))}
                  </datalist>
                )}
                <Inline gap={2}>
                  {(["status", "perf", "text"] as const).map((kind) => (
                    <Button key={kind} icon="add" onClick={() => changed(setConditions)([...conditions, conditionRow(blankCondition(kind), kind === "perf" ? "" : undefined)])}>
                      {CONDITION_WORD[kind]}
                    </Button>
                  ))}
                </Inline>
              </Pad>
            </Panel>
            <Panel title="Then" meta={plural(actions.length, "action")} note={`In this order, at once, with no approval. Placeholders, filled from the run: ${PLACEHOLDERS}.`}>
              <Pad gap={3}>
                {actions.length > 0 && (
                  <FormCols>
                    {actions.map((row) => (
                      <ActionFields
                        key={row.key}
                        row={row}
                        tried={tried}
                        mcp={mcp}
                        onChange={(patch) => setAction(row.key, patch)}
                        onRemove={() => changed(setActions)(actions.filter((r) => r.key !== row.key))}
                      />
                    ))}
                  </FormCols>
                )}
                <Inline gap={2}>
                  {(["telegram", "pause_llm", "resume_llm", "host_command", "mcp_call"] as const).map((kind) => (
                    <Button key={kind} icon="add" onClick={() => changed(setActions)([...actions, actionRow(blankAction(kind))])}>
                      {ACTION_WORD[kind]}
                    </Button>
                  ))}
                </Inline>
              </Pad>
            </Panel>
          </Column>
          {/* stacked, the test comes right after the form, before the firings: try it, then see what it did */}
          <AssistSlot />
          {rule && <Firings rule={rule.id} names={names} />}
        </Column>
        <Column assist gap={4}>
          <Pane
            title="Test"
            label="Test"
            aside={
              <Button icon="test" onClick={test} disabled={testing || !check}>
                {testing ? "testing…" : "test"}
              </Button>
            }
          >
            <Pad gap={3}>
              <Text block>Tests the rule as it stands here on the check&apos;s newest run. Nothing is sent or run.</Text>
              {testError && <ErrorText>{testError}</ErrorText>}
              {tested && <TestResult result={tested.result} conditions={tested.conditions} check={check} />}
            </Pad>
          </Pane>
        </Column>
      </Cols>
      {asking && rule && (
        <Confirm title={`Delete the rule ${rule.name}?`} confirm="delete" onConfirm={remove} onClose={() => setAsking(false)}>
          <Text block>Its firings are deleted too. This cannot be undone.</Text>
        </Confirm>
      )}
    </>
  );
}

/** The two refusals of the rules API that are said at their field: no such check (422 on the check, a `value_error`
 *  of its own: the model's checks of a text have types of their own) and a name another rule has (409 on the name). The
 *  place is the last part of the first error's `loc`, as FastAPI gives it. Any other refusal is said as the server says it. */
function refusal(err: unknown): "check gone" | "name taken" | null {
  if (!(err instanceof ApiError) || !Array.isArray(err.detail)) return null;
  const first = err.detail[0] as { loc?: unknown; type?: unknown } | undefined;
  const loc = first?.loc;
  const field = Array.isArray(loc) && loc.length > 0 ? String(loc[loc.length - 1]) : null;
  if (field === "check_slug" && err.status === 422 && first?.type === "value_error") return "check gone";
  if (field === "name" && err.status === 409) return "name taken";
  return null;
}

/** Why a rule's check cannot be used: it was deleted (by the name this page last listed), or no such check exists. */
const goneText = (gone: { slug: string; name?: string }) =>
  gone.name ? `The check “${gone.name}” was deleted: choose another.` : `There is no check ${gone.slug}: choose one.`;

/** The room of a line's fields that each start from a number's measure (the selects among them are narrower). */
const numbersRoom = (n: number) => `calc(${n} * var(--measure-number) + ${n - 1} * var(--space-2))`;

/** One condition or action on one line, as the kit's entry of a short list (SchemaForm's EntryLine): its fields share a
 *  box of their own from the start of the line, one gap apart, and remove ends the line; its errors and then its help
 *  stand under the line, so the controls and remove keep one level whatever is written under one of them. Remove stays
 *  on the line at every width: where the fields' room is wider than the line (a phone) they wrap inside their box, so an
 *  error stands right under the fields it is about, never under remove. A line whose error is about one of its fields
 *  (a number's value, an MCP call's arguments) gives that field the error, so it stands under that field alone; a
 *  number's value also takes remove (`remove` left out), and that line's fields stand by their tops (`align="start"`).
 *  The lines stand in the field grid (FormCols), where a control fills its field. */
function EntryLine({
  room,
  help,
  errors = [],
  remove,
  align = "end",
  children,
}: {
  room?: string;
  help?: string;
  errors?: (string | null)[];
  remove?: ReactNode;
  align?: "start" | "end";
  children: ReactNode;
}) {
  return (
    <Column gap={1}>
      <Inline gap={2} align="end" nowrap>
        <Inline gap={2} align={align} flex="1 1 auto" width={room}>
          {children}
        </Inline>
        {remove}
      </Inline>
      {errors.map((e) => e && <FieldError key={e}>{e}</FieldError>)}
      {help && <Text block>{help}</Text>}
    </Column>
  );
}

function ConditionFields({
  row,
  tried,
  labels,
  labelList,
  onChange,
  onRemove,
}: {
  row: ConditionRow;
  /** A save or a test was tried: the errors show. */
  tried: boolean;
  /** The perf labels of the check's last finished run, offered in the list `labelList` names. */
  labels: string[];
  labelList: string;
  onChange: (patch: Partial<ConditionRow>) => void;
  onRemove: () => void;
}) {
  const c = row.condition;
  const set = (patch: Partial<Condition>) => onChange({ condition: { ...c, ...patch } as Condition });
  const removeButton = <IconButton icon="remove" label={`remove the ${CONDITION_WORD[c.kind]} condition`} toEnd onClick={onRemove} />;
  const problem = tried ? conditionProblem(row) : null;
  if (c.kind === "status")
    return (
      <EntryLine remove={removeButton} errors={[problem]}>
        <Field label="status is any of" group required flex="1 1 auto">
          <Inline gap={3}>
            {RUN_STATUSES.map((s) => (
              <Checkbox key={s} checked={c.statuses.includes(s)} label={STATUS_WORD[s]} onChange={(on) => set({ statuses: on ? RUN_STATUSES.filter((x) => x === s || c.statuses.includes(x)) : c.statuses.filter((x) => x !== s) })} />
            ))}
          </Inline>
        </Field>
      </EntryLine>
    );
  if (c.kind === "perf") {
    return (
      <EntryLine
        room={numbersRoom(3)}
        align="start"
        help={labels.length > 0 ? `The perf label as the check prints it; its last run printed ${labels.join(", ")}.` : "The perf label as the check prints it, such as battery."}
      >
        <Field label="number (perf label)" required flex="1 1 var(--measure-number)">
          <Input value={c.label} onChange={(e) => set({ label: e.target.value })} list={labels.length > 0 ? labelList : undefined} required />
        </Field>
        <Field label="is" flex="0 0 auto">
          <Select value={c.op} onChange={(e) => set({ op: e.target.value as typeof c.op })}>
            {COMPARES.map((op) => (
              <option key={op} value={op}>
                {op}
              </option>
            ))}
          </Select>
        </Field>
        {/* the value's error is about the value alone: it stands under it, and remove ends the value's line (at 390 the
            error under the line stood under remove, away from the value) */}
        <Field label="value" group required error={problem} flex="1 1 var(--measure-number)">
          <Inline gap={2} nowrap>
            <Input aria-label="value" value={row.value} inputMode="decimal" invalid={problem !== null} onChange={(e) => onChange({ value: e.target.value })} required flex="1 1 0" />
            {removeButton}
          </Inline>
        </Field>
      </EntryLine>
    );
  }
  return (
    <EntryLine room={numbersRoom(3)} remove={removeButton}>
      <Field label="text of" flex="0 0 auto">
        <Select value={c.source} onChange={(e) => set({ source: e.target.value as typeof c.source })}>
          {(Object.keys(SOURCE_WORD) as (keyof typeof SOURCE_WORD)[]).map((s) => (
            <option key={s} value={s}>
              {SOURCE_WORD[s]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="if it" flex="0 0 auto">
        <Select value={c.op} onChange={(e) => set({ op: e.target.value as typeof c.op })}>
          {(Object.keys(TEXT_OP_WORD) as (keyof typeof TEXT_OP_WORD)[]).map((op) => (
            <option key={op} value={op}>
              {TEXT_OP_WORD[op]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="text" required flex="1 1 var(--measure-number)">
        <Input value={c.text} onChange={(e) => set({ text: e.target.value })} required />
      </Field>
    </EntryLine>
  );
}

function ActionFields({
  row,
  tried,
  mcp,
  onChange,
  onRemove,
}: {
  row: ActionRow;
  /** A save or a test was tried: the errors show. */
  tried: boolean;
  mcp: McpTools | null;
  onChange: (patch: Partial<ActionRow>) => void;
  onRemove: () => void;
}) {
  const a = row.action;
  const problem = tried ? actionProblem(row) : null;
  const set = (patch: Partial<Action>) => onChange({ action: { ...a, ...patch } as Action });
  const removeButton = <IconButton icon="remove" label={`remove the ${ACTION_WORD[a.kind]} action`} toEnd onClick={onRemove} />;
  // each action is one field named by its kind, remove at the end of its name's line (as the actions with nothing to fill
  // in have it), so what is filled in takes the field's whole width under it: at 390 remove beside a message or a command
  // took a column of its own and left their boxes 255px of the 336
  if (a.kind === "telegram")
    return (
      <Field label={ACTION_WORD.telegram} group required aside={removeButton} help="Sent as plain text to every allowed chat." span="all">
        <Textarea aria-label={ACTION_WORD.telegram} value={a.text} onChange={(e) => set({ text: e.target.value })} rows={2} required />
      </Field>
    );
  if (a.kind === "host_command")
    return (
      <Field
        label={ACTION_WORD.host_command}
        group
        required
        aside={removeButton}
        error={problem}
        help="Run by bash. A {name} placeholder is never written into the command: it becomes a reference to an environment variable that holds the value, and the command runs with the references (the test shows them with the values). {check} is $ASM_CHECK, {status} $ASM_STATUS, {summary} $ASM_SUMMARY, {findings} $ASM_FINDINGS, {output} $ASM_OUTPUT, and {perf.label} $ASM_PERF_1, $ASM_PERF_2 and so on, one for each different label in the order they stand. So the shell that reads the command never runs a value as code, in quotes or out; a command that hands it on to another shell (ssh, bash -c, eval, xargs sh -c) or reads it in arithmetic ($(( )), [[ -eq ]], let) runs it as code there, so check it first in such a command. Leave the placeholder where it is (a word, in double quotes, in single quotes, in a heredoc) and it reads as one word with the value as it is. In a heredoc with its delimiter in quotes it stays the text ${ASM_…}: write $ASM_… there yourself. A ${name} of yours stays as it is. It also gets ASM_RULE and ASM_RUN in its environment and the whole run as one JSON document on stdin (jq), where a jq object would look like a placeholder, such as {output}. The shell-changes setting still applies: off refuses it."
        span="all"
      >
        <CodeEditor value={a.command} onChange={(v) => set({ command: v })} label={ACTION_WORD.host_command} lang="shell" minHeight="4rem" invalid={problem !== null} />
      </Field>
    );
  if (a.kind === "mcp_call") {
    const servers = [...(mcp?.servers ?? [])];
    if (a.server && !servers.includes(a.server)) servers.unshift(a.server);
    const tools = (mcp?.tools ?? []).filter((t) => t.server === a.server).map((t) => t.tool);
    if (a.tool && !tools.includes(a.tool)) tools.unshift(a.tool);
    // what the chosen tool takes, as its server last listed it (none for a tool the list does not have)
    const listed = mcp?.tools.find((t) => t.server === a.server && t.tool === a.tool);
    // the server and the tool share a line that fills the field (each starts from a number's measure, so at 390 they
    // still stand side by side); the arguments and what the tool takes are a pair under them (FieldPair: side by side
    // where both get a control's measure, as tall as the arguments, the schema scrolling inside). The arguments' error is
    // theirs: it stands under them, and their box stays as tall as the schema's
    return (
      <Field
        label={ACTION_WORD.mcp_call}
        group
        required
        aside={removeButton}
        help="Placeholders in strings are filled from the run. The server's policy still applies: off refuses it, suggest only records it."
        span="all"
      >
        <Column gap={3}>
          <Inline gap={2} align="start">
            <Field label="MCP server" required flex="1 1 var(--measure-number)">
              <Select value={a.server} onChange={(e) => set({ server: e.target.value, tool: "" })} required>
                <option value="">{mcp ? "choose a server" : "loading…"}</option>
                {servers.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="tool" required flex="1 1 var(--measure-number)">
              <Select value={a.tool} onChange={(e) => set({ tool: e.target.value })} required>
                <option value="">choose a tool</option>
                {tools.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </Select>
            </Field>
          </Inline>
          <FieldPair>
            <Field label="arguments (JSON)" group error={problem}>
              <CodeEditor value={row.args} onChange={(v) => onChange({ args: v })} label="arguments (JSON)" lang="json" minHeight="6rem" invalid={problem !== null} />
            </Field>
            {listed && (
              <Field label={`input schema of ${a.tool}`} group>
                {listed.schema ? (
                  <CodeEditor value={JSON.stringify(listed.schema, null, 2)} label={`input schema of ${a.tool}`} lang="json" readOnly minHeight="6rem" />
                ) : (
                  <Text block>None stored: it is stored when its server&apos;s tools are next listed.</Text>
                )}
              </Field>
            )}
          </FieldPair>
        </Column>
      </Field>
    );
  }
  // nothing to fill in: its name, in a label's type as the other actions' names are
  return (
    <Inline gap={2} align="center" between>
      <Text kind="label">{ACTION_WORD[a.kind]}</Text>
      {removeButton}
    </Inline>
  );
}

/** What a test found: the run it read, whether each condition held there, and what each action would send or run. */
function TestResult({ result, conditions, check }: { result: RuleTestResult; conditions: Condition[]; check: string }) {
  return (
    <Column gap={3}>
      {result.run ? (
        <Parts>
          <RunRef slug={check} id={result.run.id}>
            run #{result.run.id}
          </RunRef>
          <Status tone={STATUS_LEVEL[result.run.status as keyof typeof STATUS_LEVEL] ?? "info"}>{STATUS_WORD[result.run.status as keyof typeof STATUS_WORD] ?? result.run.status}</Status>
          <span title={clock(result.run.started)}>{ago(result.run.started)}</span>
        </Parts>
      ) : (
        <Text block>This check has no finished run yet.</Text>
      )}
      <Status tone={result.matches ? "ok" : "info"}>{result.matches ? "the rule would fire on this run" : "the rule would not fire on this run"}</Status>
      {result.conditions.length > 0 && (
        // the run's detail is the row's text: stacked, it stands on a line of its own under its column's name, after the
        // fact whether the condition holds (beside it the two read as one sentence)
        <Table stack dense head={[{ label: "condition", name: true }, { label: "holds", role: "status" }, "the run had"]}>
          <tbody>
            {result.conditions.map((c, i) => (
              <Tr key={i}>
                <Td>{conditions[i] ? conditionText(conditions[i]) : `condition ${i + 1}`}</Td>
                <Td nowrap>
                  <Status tone={c.holds ? "ok" : "info"}>{c.holds ? "yes" : "no"}</Status>
                </Td>
                <Td fill>{c.detail}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
      {result.actions.length > 0 && (
        // the action, then what it would send or run, its placeholders filled from the run: the row's text
        <Table stack dense head={[{ label: "action", name: true }, "filled from the run"]}>
          <tbody>
            {result.actions.map((a, i) => (
              <Tr key={i}>
                <Td nowrap>{ACTION_WORD[a.kind as Action["kind"]] ?? a.kind}</Td>
                <Td fill>
                  <Stack>
                    {a.text && <Code wrap>{a.text}</Code>}
                    {a.error && <Text tone="crit">{a.error}</Text>}
                    {!a.text && !a.error && "nothing to fill"}
                  </Stack>
                </Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Column>
  );
}
