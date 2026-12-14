// A check: its script in an editor with Test run and Write with AI, its note, params and secrets, its schedule, the numbers it
// measured as charts, and its runs. The same page, empty, makes a new check.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../../api";
import { ActiveFilters, type ActiveFilter } from "../../components/ActiveFilters";
import { CheckResult } from "../../components/CheckResult";
import { CheckRules } from "../../components/CheckRules";
import { jobRunsHref, RunRef } from "../../components/EntityRefs";
import { CheckProposals } from "../../components/Proposals";
import { ScriptDiff } from "../../components/ScriptDiff";
import { ago, clock, bytes, plural, until } from "../../fmt";
import {
  errorText,
  firstLine,
  galleryHref,
  NOTIFY_CHOICES,
  paramFields,
  paramValues,
  runJob,
  scriptSettingsHref,
  STATUS_LEVEL,
  STATUS_WORD,
  TRIGGER_WORD,
  type CheckTest,
  type Example,
  type Job,
  type JobParam,
  type JobRun,
  type PerfSeries,
} from "../../jobs";
import {
  Actions,
  AssistSlot,
  Parts,
  Button,
  Cols,
  Column,
  Confirm,
  Empty,
  ErrorText,
  Field,
  FormCols,
  FormGroup,
  FormGroups,
  FormWide,
  IconButton,
  Inline,
  Input,
  Link,
  Meta,
  Notice,
  Overview,
  Pad,
  PageHeader,
  Pane,
  Panel,
  Select,
  Status,
  Switch,
  Table,
  Td,
  Text,
  Textarea,
  Toolbar,
  Tr,
  useFieldId,
} from "../../kit";
import { CodeEditor } from "../../kit/editor";
import { MetricChart } from "../../kit/metrics";
import { useStream } from "../../live";
import { useUrlFilters } from "../../route";
import { useNow, usePoll } from "../../ui";
import { authorStart, getPendingDraft, setPendingDraft } from "../../components/Author";
import { checkPlace, placeConversation, usePlacedConversation, type Conversation } from "../../chat/conversation";
import { InlineChat } from "../../chat/InlineChat";
import { checkTestScript, lastTestScript } from "../../chat/thread";
import { getSavedNotice, RunButton, ScheduleField, seconds, setSavedNotice, SLUG_PATTERN, SLUG_RENAME_HELP, SLUG_TITLE, summaryNames, useAllJobs, useSchedule } from "./shared";

/** What a new check starts with: a script that passes, in the Nagios format. */
export const STARTER_SCRIPT = `#!/bin/bash
# What this check looks at, in one line.
echo "CHECK OK - nothing is wrong"
exit 0
`;

/** The name of the editor's script when a message from the Write with AI pane carries it (the model's instructions name it). */
export const EDITOR_FILE = "script-in-the-editor.sh";

/** The model's test of a script (the text of its `check_test` result), as a Test run shows it; null when it is not one. Lists cut
 *  to fit the model's window end in a note, which is left out. */
function modelTest(text: string | undefined): CheckTest | null {
  let r: any;
  try {
    r = JSON.parse(text ?? "");
  } catch {
    return null;
  }
  if (!r || typeof r !== "object" || typeof r.status !== "string" || typeof r.summary !== "string") return null;
  const items = (v: unknown) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
  return { ...r, findings: items(r.findings), perf: items(r.perf), params: items(r.params), secrets: items(r.secrets) };
}

const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** The runs shown on a check's page are filtered by the address (`?status=crit`): the server filters them. */
const RUN_FILTERS = ["status", "trigger"] as const;

export function CheckPage({ slug }: { slug: string }) {
  const job = usePoll(() => api.get<Job>(`/api/jobs/${encodeURIComponent(slug)}`), 60_000, [slug]);
  const others = useAllJobs();
  // (above the editor, which a save opens anew: the conversation stays)
  const conversation = usePlacedConversation(checkPlace(slug));
  useStream(["job.finished"], (e) => {
    if (e.data.slug === slug) job.reload();
  });
  // discard opens the editor anew (its key), as it was saved
  const [opened, setOpened] = useState(0);
  const discard = () => {
    setPendingDraft(null);
    setOpened((n) => n + 1);
  };
  if (job.error && !job.data) return <ErrorText>{job.error}</ErrorText>;
  if (!job.data) return <Meta>Loading…</Meta>;
  return (
    <CheckEditor
      key={`${slug}:${job.data.updated}:${opened}`}
      job={job.data}
      all={others.all ?? []}
      reload={job.reload}
      onDiscard={discard}
      conversation={conversation}
    />
  );
}

export function NewCheckPage() {
  const others = useAllJobs();
  const conversation = usePlacedConversation(checkPlace(null));
  if (others.error) return <ErrorText>{others.error}</ErrorText>;
  if (!others.all) return <Meta>Loading…</Meta>;
  return <CheckEditor job={null} all={others.all} reload={() => undefined} conversation={conversation} />;
}

function CheckEditor({
  job,
  all,
  reload,
  onDiscard,
  conversation,
}: {
  job: Job | null;
  all: Job[];
  reload: () => void;
  /** Opens the form anew as the check was saved (a script from a chat that was not saved is dropped). */
  onDiscard?: () => void;
  conversation: Conversation;
}) {
  const creating = job === null;
  const formId = useFieldId();
  // a script opened from a Write with AI or Fix with AI chat (not saved), for this check or a new one
  const pending = getPendingDraft(job?.slug ?? null);
  const [name, setName] = useState(job?.name ?? pending?.name ?? "");
  const [slug, setSlug] = useState(job?.slug ?? (pending?.name ? slugOf(pending.name) : ""));
  const [slugTouched, setSlugTouched] = useState(false);
  const [script, setScript] = useState(pending?.script ?? job?.script ?? STARTER_SCRIPT);
  const [note, setNote] = useState(job?.note ?? "");
  const [declared, setDeclared] = useState<{ params: JobParam[]; secrets: Job["secrets"] }>({ params: job?.params ?? [], secrets: job?.secrets ?? [] });
  const [fields, setFields] = useState<Record<string, string>>(() => paramFields(job?.params ?? []));
  const [timeout, setTimeoutText] = useState(job?.timeout_s ? String(job.timeout_s) : "");
  const [notify, setNotify] = useState<Job["notify"]>(job?.notify ?? "warn_crit");
  const [enabled, setEnabled] = useState(job?.enabled ?? true);
  const schedule = useSchedule(job);
  const [result, setResult] = useState<CheckTest | null>(null);
  const [testing, setTesting] = useState(false);
  /** The model's `check_test` call that is running: its script is in the editor, its result comes into the result pane. */
  const [modelTesting, setModelTesting] = useState<string | null>(null);
  /** The script the model last saw or wrote in the Write with AI conversation (null: what its thread says). A message from the
   *  card carries the editor's script when it is not this one. */
  const seen = useRef<string | null>(null);
  const [request, setRequest] = useState("");
  const [asking, setAsking] = useState<"delete" | null>(null);
  const [busy, setBusy] = useState(false);
  /** The save is on its way (busy is the save or the delete): the save button says so and takes no second press. */
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState(() => (job && getSavedNotice()?.slug === job.slug ? getSavedNotice()!.text : null));
  const now = useNow();
  const [running, setRunning] = useState(job?.running_run_id != null);
  useStream(["job"], (e) => {
    if (job && e.data.slug === job.slug && (e.type === "job.started" || e.type === "job.finished")) setRunning(e.type === "job.started");
  });
  useEffect(
    () => () => {
      setSavedNotice(null);
      setPendingDraft(null);
    },
    [],
  );
  const names = summaryNames(all);
  const timeoutS = timeout.trim() ? Number(timeout) : null;
  // what a save sends, as one text: on a check that exists, save is pressed only when it differs from what was saved (as on
  // Settings and Memory); a script opened from a chat is a change from the start
  const form = JSON.stringify([name.trim(), slug, enabled, script, note, paramValues(fields), timeoutS, notify, schedule.body]);
  const [savedForm, setSavedForm] = useState(() => (pending ? null : form));
  const dirty = form !== savedForm;
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setSaved(false);
    set(v);
  };
  // Write with AI: the conversation the pane shows (one started here, or the one a script or the check came from)
  const talking = conversation.current !== null || conversation.turns.length > 0 || conversation.busy;
  const writeWithAi = () => {
    // (a new check's script goes along once the owner wrote something in place of the starter)
    const shown = creating && script === STARTER_SCRIPT ? undefined : script;
    const start = authorStart({
      kind: "write",
      request: request.trim(),
      slug: job?.slug ?? null,
      name: creating ? name.trim() || undefined : undefined,
      script: shown,
    });
    // (the starter is not the owner's: a follow-up does not carry it either)
    seen.current = script;
    setRequest("");
    void conversation.start(...start);
  };
  /** The editor's script for the next message from the card, when the model has not seen it as it is. */
  const editorScript = () => {
    if (script === (seen.current ?? lastTestScript(conversation.turns))) return null;
    const sent = script;
    return { file: new File([sent], EDITOR_FILE, { type: "text/plain" }), sent: () => void (seen.current = sent) };
  };

  /** What a script's test run (or the model's) says the script declares: the param fields follow it. */
  const adopt = (r: CheckTest) => {
    setResult(r);
    setDeclared({ params: r.params, secrets: r.secrets });
    setFields((f) => Object.fromEntries(r.params.map((p) => [p.name, f[p.name] ?? ""])));
  };
  const adoptRef = useRef(adopt);
  adoptRef.current = adopt;

  // The model writes the script: each `check_test` call of the conversation puts its script in the editor and its result in
  // the result pane, as a Test run of it would (nothing is saved).
  const watchTools = conversation.watchTools;
  useEffect(
    () =>
      watchTools((e) => {
        if (e.name !== "check_test") return;
        if (e.type === "tool_call") {
          const next = checkTestScript(e.args);
          if (!next) return;
          seen.current = next;
          setSaved(false);
          setScript(next);
          setResult(null);
          setModelTesting(e.id);
          return;
        }
        setModelTesting((id) => (id === e.id ? null : id));
        const r = e.ok ? modelTest(e.text) : null;
        if (r) adoptRef.current(r);
      }),
    [watchTools],
  );
  const runningModelTest = modelTesting !== null && conversation.busy;

  const test = () => {
    setTesting(true);
    setError(null);
    api.post<CheckTest>("/api/checks/test", { script, params: paramValues(fields), timeout_s: timeoutS ?? undefined }).then(
      (r) => {
        adopt(r);
        setTesting(false);
      },
      (e) => {
        setTesting(false);
        setError(errorText(e));
      },
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {
      name: name.trim(),
      enabled,
      script,
      note,
      params: paramValues(fields),
      timeout_s: timeoutS,
      notify,
      ...schedule.body,
    };
    if (creating) {
      body.slug = slug;
      body.kind = "check";
    } else if (slug !== job.slug) body.slug = slug;
    setBusy(true);
    setSaving(true);
    setError(null);
    const sent = form;
    const req = creating ? api.post<Job>("/api/jobs", body) : api.patch<Job>(`/api/jobs/${encodeURIComponent(job.slug)}`, body);
    req.then(
      (done) => {
        setBusy(false);
        setSaving(false);
        setSavedForm(sent);
        if (creating || done.slug !== job.slug) {
          // the Write with AI conversation goes on with the check on its page, under its new slug
          if (conversation.current) {
            placeConversation(checkPlace(done.slug), conversation.current);
            placeConversation(checkPlace(creating ? null : job.slug), null);
          }
          if (!creating) setSavedNotice(done.notice ? { slug: done.slug, text: done.notice } : null);
          location.hash = `#/jobs/${done.slug}`;
        } else {
          setSaved(true);
          if (done.notice) setNotice(done.notice);
          setSavedNotice(done.notice ? { slug: done.slug, text: done.notice } : null);
        }
      },
      (err) => {
        setBusy(false);
        setSaving(false);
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

  const start = () =>
    job &&
    runJob(job.slug).then(
      (r) => {
        location.hash = `#/jobs/${job.slug}/runs/${r.run_id}`;
      },
      (e) => setError(errorText(e)),
    );

  return (
    <>
      <PageHeader
        title={creating ? "New check" : job.name}
        back={{ label: "jobs", href: "#/jobs" }}
        meta={
          job && (
            <Parts>
              {job.enabled ? (job.next_run ? <span title={clock(job.next_run)}>next {until(job.next_run, now)}</span> : "no schedule") : "off"}
              {job.example ? (
                <>
                  copy of <Link href={galleryHref(job.example)}>{job.example}</Link>
                </>
              ) : null}
            </Parts>
          )
        }
        status={
          error ? (
            <ErrorText>{error}</ErrorText>
          ) : saved ? (
            <Status tone="ok" plain>
              saved
            </Status>
          ) : undefined
        }
      >
        {job && (
          <Button icon="remove" variant="danger" onClick={() => setAsking("delete")} disabled={busy}>
            delete
          </Button>
        )}
        {job && <RunButton big job={job} names={names} disabled={running} onRun={() => void start()} />}
        {/* discard, then save, as on every form: a new check is given up (back to the jobs, nothing made), a check that
            exists gets its form back as it was saved (pressed only when something changed) */}
        <Button icon="discard" disabled={busy || (!creating && !dirty)} onClick={creating ? () => (location.hash = "#/jobs") : onDiscard}>
          discard
        </Button>
        {/* while it saves it says so and stays where it is, read out as busy (kit Button busy), as Settings' save does: only
            disabled, a phone showed nothing at work; while the check is deleted, or with nothing changed, it is off */}
        <Button
          variant="primary"
          icon={creating ? "add" : "save"}
          type="submit"
          form={formId}
          disabled={(busy && !saving) || (!creating && !dirty)}
          busy={saving}
        >
          {saving ? (creating ? "creating…" : "saving…") : creating ? "create check" : "save"}
        </Button>
      </PageHeader>
      {notice && (
        <Notice title="Saved" action={<IconButton small icon="close" label="dismiss" hint="Dismiss" onClick={() => setNotice(null)} />}>
          {notice}
        </Notice>
      )}
      <Cols from="m">
        <Column gap={4}>
          {job && <CheckProposals slug={job.slug} />}
          {job?.example && job.example_update && <ExampleUpdate job={job} onUpdated={reload} onError={setError} />}
          <Column gap={4} id={formId} onSubmit={submit}>
            <Panel title="Script" pad>
              <FormCols>
                <Field label="name">
                  <Input
                    value={name}
                    onChange={(e) => {
                      edit(setName)(e.target.value);
                      if (creating && !slugTouched) setSlug(slugOf(e.target.value));
                    }}
                    required
                    maxLength={80}
                  />
                </Field>
                <Field label="slug" help={creating ? "Its id in links and logs." : SLUG_RENAME_HELP}>
                  <Input
                    value={slug}
                    onChange={(e) => {
                      edit(setSlug)(e.target.value);
                      setSlugTouched(true);
                    }}
                    required
                    pattern={SLUG_PATTERN}
                    title={SLUG_TITLE}
                  />
                </Field>
              </FormCols>
              <Field label="script" group help="It prints its status and findings in the Nagios format: a first line “LABEL STATUS - text | label=value;warn;crit;min;max”, details under it, and exit code 0, 1, 2 or 3.">
                <CodeEditor value={script} onChange={edit(setScript)} label="Script" minHeight="6rem" fill />
              </Field>
              <Inline gap={3} align="center">
                <Button icon="test" onClick={test} disabled={testing || runningModelTest || script.trim() === ""}>
                  {testing || runningModelTest ? "testing…" : "test run"}
                </Button>
                <Text>Runs the script as it is in the editor, nothing is saved.</Text>
              </Inline>
              {result && <CheckResult result={result} />}
            </Panel>
          </Column>
          {/* narrow: Write with AI and the settings stand here, right after the script it edits and its test run; then the
              numbers and the runs */}
          <AssistSlot />
          {/* under the script, where the room is: the numbers as charts side by side, the rules on its runs, the runs as a
              table */}
          {job && <Charts slug={job.slug} />}
          {job && <CheckRules slug={job.slug} />}
          {job && <Runs slug={job.slug} />}
        </Column>
        {/* the assist column: Write with AI, and the check's settings under it (their controls stand outside the form and name
            it, so required and Enter work on them). Side by side the column beside the script
            holds both, so neither column is a block of empty room under a short one (the settings under the script left the
            column under an idle Write with AI empty and ran below the window's foot); its groups stand under each other */}
        <Column assist gap={4}>
          <Pane title="Write with AI" label="Write with AI">
            <Pad>
              {talking ? (
                <InlineChat conversation={conversation} placeholder="Ask for a change, or about the script" attach={editorScript} />
              ) : (
                <Column gap={3}>
                  {/* the idle pane: what it is, the request right under it (a framed column as tall as its content) */}
                  <Text block>A chat with the main model, here and listed in Chat. It writes the script in the editor and tests it; nothing is saved until you save.</Text>
                  <Field
                    label={creating ? "what should the check look at" : "what should change"}
                    help={request.trim() === "" ? "write with AI is off until you describe what you want" : undefined}
                  >
                    <Textarea
                      value={request}
                      onChange={(e) => setRequest(e.target.value)}
                      rows={3}
                      placeholder={creating ? "Warn when any container has restarted in the last hour" : "Also report containers that are unhealthy"}
                    />
                  </Field>
                  <Actions>
                    <Button icon="ai" variant="primary" disabled={request.trim() === ""} onClick={writeWithAi}>
                      write with AI
                    </Button>
                  </Actions>
                </Column>
              )}
            </Pad>
          </Pane>
          <Panel title="Settings" pad>
            {/* the groups of the summary form: what the script reads, when it runs, what is done with its result */}
            <FormGroups>
              {(declared.params.length > 0 || declared.secrets.length > 0) && (
                <FormGroup title="Inputs" notes={declared.params.length > 0 ? ["The params are the script's own settings. An empty one uses the script's default, shown in italics in the field."] : undefined}>
                  <Params params={declared.params} fields={fields} onChange={(v) => edit(setFields)(v)} form={formId} />
                  <Secrets secrets={declared.secrets} />
                </FormGroup>
              )}
              <FormGroup title="Schedule">
                <ScheduleField schedule={schedule} form={formId} />
                <Field label="timeout (seconds)" help="How long a run may take before it is stopped. Empty: the default.">
                  <Input type="number" min={1} step={1} value={timeout} onChange={(e) => edit(setTimeoutText)(e.target.value)} placeholder="default" form={formId} />
                </Field>
              </FormGroup>
              <FormGroup title="Result">
                <Field label="notify" help="When the result is sent to Telegram.">
                  <Select form={formId} value={notify} onChange={(e) => edit(setNotify)(e.target.value as Job["notify"])}>
                    {NOTIFY_CHOICES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="enabled" group>
                  <Switch checked={enabled} onChange={edit(setEnabled)} label="Enabled" />
                </Field>
                <FormWide>
                  <Field label="note" help="How the LLM should read this check's output when a summary sums it up (optional).">
                    <Textarea form={formId} value={note} onChange={(e) => edit(setNote)(e.target.value)} rows={3} />
                  </Field>
                </FormWide>
              </FormGroup>
            </FormGroups>
          </Panel>
        </Column>
      </Cols>
      {asking === "delete" && job && (
        <Confirm title={`Delete the check ${job.name}?`} confirm="delete" onConfirm={remove} onClose={() => setAsking(null)}>
          <Text block>
            Its runs and its rules are deleted too{job.summaries.length ? `, and it is taken out of ${job.summaries.map((s) => names[s] ?? s).join(", ")}` : ""}. This cannot be undone.
          </Text>
        </Confirm>
      )}
    </>
  );
}

/** One field per param the script declares, each a row of the form (Inputs): the default is the placeholder, an empty
 *  field uses it. */
function Params({ params, fields, onChange, form }: { params: JobParam[]; fields: Record<string, string>; onChange: (v: Record<string, string>) => void; form: string }) {
  return (
    <>
      {params.map((p) => (
        <Field key={p.name} label={p.name} help={p.description || undefined}>
          <Input form={form} value={fields[p.name] ?? ""} placeholder={p.default ?? ""} onChange={(e) => onChange({ ...fields, [p.name]: e.target.value })} />
        </Field>
      ))}
    </>
  );
}

/** The secrets the script reads: set once for all scripts in Settings. */
function Secrets({ secrets }: { secrets: Job["secrets"] }) {
  if (secrets.length === 0) return null;
  return (
    <Field label="secrets" group help={<>Kept in <Link href={scriptSettingsHref}>Settings → Scripts</Link>, not in the script.</>}>
      <Column gap={1}>
        {secrets.map((s) => (
          <Inline key={s.name} gap={3} align="baseline">
            <Text kind="data">{s.name}</Text>
            <Status tone={s.configured ? "ok" : "warn"} hollow={!s.configured}>
              {s.configured ? "configured" : "not set"}
            </Status>
            {s.description && <Text>{s.description}</Text>}
          </Inline>
        ))}
      </Column>
    </Field>
  );
}

/** The gallery has a newer version of the example this check was copied from: the difference, and a button that takes it over. */
function ExampleUpdate({ job, onUpdated, onError }: { job: Job; onUpdated: () => void; onError: (e: string) => void }) {
  const examples = usePoll(() => api.get<Example[]>("/api/examples"), 300_000);
  const [asking, setAsking] = useState(false);
  const example = examples.data?.find((x) => x.slug === job.example);
  const update = () =>
    api.post<Job>(`/api/jobs/${encodeURIComponent(job.slug)}/update-from-example`, undefined).then(
      () => onUpdated(),
      (e) => onError(errorText(e)),
    );
  return (
    <Notice title="A newer version of this example is in the gallery" tone="warn">
      <Column gap={2}>
        <Text block>
          This check was copied from <Link href={galleryHref(job.example!)}>{job.example}</Link>. Updating replaces its script and note with the gallery's; its name, schedule and params stay.
        </Text>
        {example && <ScriptDiff before={job.script ?? ""} after={example.text} />}
        <Actions>
          <Button icon="update" onClick={() => setAsking(true)}>
            update from gallery
          </Button>
        </Actions>
      </Column>
      {asking && (
        <Confirm title={`Update ${job.name} from the gallery?`} confirm="update" variant="warn" onConfirm={() => void update()} onClose={() => setAsking(false)}>
          <Text block>Its script and note are replaced by the gallery's. The old ones are not kept.</Text>
        </Confirm>
      )}
    </Notice>
  );
}

/** One chart per number the check printed in the last 24 hours: an Overview of padded charts, as the hardware charts of a
 *  benchmark stand (as many side by side as fit, each at the panel's inset). */
function Charts({ slug }: { slug: string }) {
  const perf = usePoll(() => api.get<{ series: PerfSeries[] }>(`/api/jobs/${encodeURIComponent(slug)}/perf?hours=24`), 60_000, [slug]);
  useStream(["job.finished"], (e) => {
    if (e.data.slug === slug) perf.reload();
  });
  const series = perf.data?.series ?? [];
  if (!perf.data || series.length === 0) return null;
  return (
    <Panel title="Numbers" meta="the last 24 hours">
      <Overview fill>
        {series.map((s) => (
          <Pad key={s.label}>
            <MetricChart label={s.label} unit={s.uom} points={s.points as [number, number][]} warn={s.warn_value} crit={s.crit_value} min={s.min} max={s.max} />
          </Pad>
        ))}
      </Overview>
    </Panel>
  );
}

function Runs({ slug }: { slug: string }) {
  const [filters, setFilters] = useUrlFilters(RUN_FILTERS);
  const runs = usePoll(
    () => api.get<{ items: JobRun[] }>(`/api/jobs/${encodeURIComponent(slug)}/runs?${new URLSearchParams({ limit: "50", ...(filters.status && { status: filters.status }), ...(filters.trigger && { trigger: filters.trigger }) })}`),
    60_000,
    [slug, filters.status, filters.trigger],
  );
  useStream(["job"], (e) => {
    if (e.data.slug === slug) runs.reload();
  });
  const now = useNow();
  const items = runs.data?.items ?? [];
  const active: ActiveFilter[] = [
    filters.status && { label: "status", value: STATUS_WORD[filters.status as JobRun["status"]] ?? filters.status, onClear: () => setFilters({ status: "" }) },
    filters.trigger && { label: "trigger", value: TRIGGER_WORD[filters.trigger as JobRun["trigger"]] ?? filters.trigger, onClear: () => setFilters({ trigger: "" }) },
  ].filter((x): x is ActiveFilter => Boolean(x));
  return (
    <Panel title="Runs" meta={runs.data ? plural(items.length, "run") : undefined} aside={active.length > 0 ? <Toolbar><ActiveFilters items={active} /></Toolbar> : undefined}>
      {runs.error && !runs.data && <ErrorText>{runs.error}</ErrorText>}
      {runs.data && items.length === 0 ? (
        <Empty>{active.length ? "No run matches these filters." : "No runs yet. The first comes on schedule, or start one with run now."}</Empty>
      ) : (
        <Table stack dense head={[{ label: "started", name: true }, "trigger", "status", "duration", "exit", "output", "result"]}>
          <tbody>
            {items.map((r) => (
              <Tr key={r.id}>
                <Td nowrap>
                  <RunRef slug={slug} id={r.id}>
                    <span title={clock(r.started)}>{ago(r.started, now)}</span>
                  </RunRef>
                </Td>
                <Td nowrap>
                  <Link href={jobRunsHref(slug, { trigger: r.trigger })}>{TRIGGER_WORD[r.trigger]}</Link>
                </Td>
                <Td nowrap>
                  <Status tone={STATUS_LEVEL[r.status]} blink={r.status === "running"} href={jobRunsHref(slug, { status: r.status })}>
                    {STATUS_WORD[r.status]}
                  </Status>
                </Td>
                <Td nowrap>{r.duration_s != null ? seconds(r.duration_s) : "—"}</Td>
                <Td nowrap>{r.exit_code ?? "—"}</Td>
                <Td nowrap>{r.output_bytes != null ? bytes(r.output_bytes) : "—"}</Td>
                <Td fill>{r.summary ? firstLine(r.summary) : r.error ? firstLine(r.error) : "—"}</Td>
              </Tr>
            ))}
          </tbody>
        </Table>
      )}
    </Panel>
  );
}

