import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { decodeSegment } from "../ui";
import { api, ApiError, type FieldError, type Json, type JsonObject, type JsonSchema, type LlmTestResult, type SettingsDoc } from "../api";
import { ObjectFields, resolve, SECRET_MASK, useConnectionTest, type FieldGroup, type FormContext } from "../components/SchemaForm";
import { TestLog, TestRunning, useTestSteps } from "../components/TestSteps";
import { Button, Cols, Count, EntityLink, ErrorText, FormGroup, type IconName, List, ListItem, ListPicker, PageHeader, Pane, Panes, setRootFontSize, Status, TestLine, Text } from "../kit";

/** What each settings section is, as an icon (the sections that are also pages use those pages' icons). */
const SECTION_ICONS: Record<string, IconName> = {
  general: "general",
  servers: "servers",
  llm: "model",
  worker: "worker",
  decision: "decision",
  chat: "chat",
  jobs: "jobs",
  scripts: "scripts",
  storage: "storage",
  logs: "logs",
  benchmark: "benchmarks",
  approvals: "approvals",
  outputs: "outputs",
  mcp: "mcp",
};

/** The three model slots: Settings section, what its empty fields mean (the note of its Connection group), and what its
    Test connection runs (the decision model makes no tool calls, so its test is one structured answer). */
type ModelProfile = "main" | "worker" | "decision";
const MODEL_SECTION: Record<ModelProfile, string> = { main: "llm", worker: "worker", decision: "decision" };
/** What the Connection note says about the empty fields, and what does the work while the switch is off (the worker and
    the decision model are off by default; their other fields stay editable, and are used once the switch is on). */
const inheritsNote = (profile: ModelProfile, enabled: boolean, model: string): string[] => {
  if (profile === "main") return [];
  // one sentence a line, so a line never ends in the first half of another sentence
  if (profile === "worker") {
    return enabled
      ? ["Empty server = the main model's.", "Empty model = the main model does the sub-tasks too."]
      : ["Off: the main model does the sub-tasks."];
  }
  // the decision model's note says only what applies: with no model the worker makes the calls (its server is not used);
  // with one, an empty server is the worker's
  if (!enabled) return ["Off: the worker model makes these calls, the main model when the worker is off."];
  return [
    model.trim()
      ? "Empty server = the worker model's (the main model's when the worker is off)."
      : "Empty model = the worker model makes these calls (domain selection, read/write marks, classification).",
  ];
};
/** What an empty URL field of the other sections means, in the field (the field's own help says it too). */
const URL_PLACEHOLDERS: Record<string, string> = {
  "outputs.telegram.api_url": "https://api.telegram.org",
  "outputs.telegram.web_url": "no Review button",
};
/** Said under the model while the role needs a context size and its model has none: the same words as the server's refusal. */
const CONTEXT_REQUIRED = "Type this model's context size (as configured on its server) in Settings → LLM servers.";

/** The groups of a model's fields, the same for the main, the worker and the decision model. What the model is (its context
    size, whether it reads images, how it gives structured answers) is set with the model in LLM servers. */
function modelGroups(profile: ModelProfile, notes: string[]): FieldGroup[] {
  return [
    { title: "Connection", fields: [...(profile === "main" ? [] : ["enabled"]), "server", "model"], notes, assist: true },
    // what a run may take: its answer's size, its thinking and how long it may stay silent
    { title: "Output and limits", fields: ["max_output_tokens", "reasoning_effort", "no_progress_minutes"] },
    // what the request carries: the sampling and the provider-specific fields (a wide row)
    { title: "Sampling and request", fields: ["temperature", "top_p", "top_k", "extra_body"], wide: ["extra_body"] },
  ];
}

/** An LLM server of the form's values (Settings → LLM servers), as the pickers read it. */
type ServerEntry = { name: string; base_url: string; models: { name: string; context_size: number | null; reads_images: boolean; structured_output: string }[] };
const serversOf = (values: JsonObject): ServerEntry[] =>
  (((values.servers as JsonObject | undefined)?.servers as JsonObject[] | undefined) ?? []).map((s) => ({
    name: String(s.name ?? ""),
    base_url: String(s.base_url ?? ""),
    models: ((s.models as JsonObject[] | undefined) ?? []).map((m) => ({
      name: String(m.name ?? ""),
      context_size: typeof m.context_size === "number" ? m.context_size : null,
      reads_images: m.reads_images === true,
      structured_output: String(m.structured_output ?? "json_schema"),
    })),
  }));
const serverChoices = (servers: ServerEntry[]) => servers.filter((s) => s.name).map((s) => ({ value: s.name, label: `${s.name} — ${s.base_url}` }));
/** The models of a server a role can pick: with `sized`, only those with a context size (the main and the worker model). */
const modelChoices = (server: ServerEntry | undefined, sized: boolean, picked = "") =>
  (server?.models ?? [])
    .filter((m) => m.name && (!sized || m.context_size !== null || m.name === picked))
    .map((m) => ({
      value: m.name,
      label: m.context_size !== null ? `${m.name} — ${m.context_size} tokens` : sized ? `${m.name} — no context size` : m.name,
    }));
/** What the picked model is, as its server's list says: one line of the Connection note. */
function modelFacts(server: ServerEntry | undefined, model: string): string | null {
  const m = server?.models.find((x) => x.name === model);
  if (!server || !m) return null;
  const size = m.context_size !== null ? `context size ${m.context_size} tokens` : "no context size";
  return `${m.name} on ${server.name}: ${size}, ${m.reads_images ? "reads images" : "no images"}, structured output ${m.structured_output} (set in LLM servers).`;
}

/** The server a role's model runs on: its own, or the one an empty server takes (the main model's for the worker; the
    worker's, or the main model's while the worker is off or has no model, for the decision model). */
function effectiveServer(profile: ModelProfile, values: JsonObject): string {
  const own = (section: string) => String(((values[section] as JsonObject | undefined)?.server as string | undefined) ?? "");
  const main = own("llm");
  if (profile === "main") return main;
  const workerSection = (values.worker ?? {}) as JsonObject;
  const worker = own("worker") || main;
  if (profile === "worker") return worker;
  const workerUsed = workerSection.enabled === true && String(workerSection.model ?? "").trim() !== "";
  return own("decision") || (workerUsed ? worker : main);
}

/** Where a role or the judge names a server: its section and field. */
const SERVER_PICKS: [string, string][] = [["llm", "server"], ["worker", "server"], ["decision", "server"], ["benchmark", "judge_server"]];
/** `values` with the picks that name a server the edit renamed now naming it by its new name. A rename is an entry
    that kept its place in the list and whose old name is gone (a name another entry has, or a list that grew or
    shrank, is not one). An entry whose name was cleared on the way to a new one keeps the name it had in `emptied`
    (by its place), so the new name still takes over its picks. Deleting a server changes no pick: the pick then says
    "not in the list" and a save refuses it. */
function followRenames(values: JsonObject, next: Json, emptied: Map<number, string>): JsonObject {
  const before = serversOf(values).map((s) => s.name);
  const after = serversOf({ servers: next } as JsonObject).map((s) => s.name);
  if (before.length !== after.length) {
    emptied.clear();
    return values;
  }
  const renamed = new Map<string, string>();
  before.forEach((old, i) => {
    if (old === after[i]) return;
    if (!after[i]) {
      if (old) emptied.set(i, old);
      return;
    }
    const from = old || emptied.get(i);
    if (from && !after.includes(from) && !before.includes(after[i])) renamed.set(from, after[i]);
    emptied.delete(i);
  });
  if (renamed.size === 0) return values;
  const out = { ...values };
  for (const [section, field] of SERVER_PICKS) {
    const node = out[section] as JsonObject | undefined;
    const pick = node?.[field];
    if (node && typeof pick === "string" && renamed.has(pick)) out[section] = { ...node, [field]: renamed.get(pick)! };
  }
  return out;
}

/** What the key of a server renamed in the form says: the backend keeps a saved key by the server's name, so the saved key
    (the form holds only its mask) does not go with a new name. */
const RENAMED_KEY = "Renamed: the saved key stays with the old name. Type the key again, or the server is saved without one.";
/** The notes of the server rows that hold the saved key (its mask) under a name the saved list does not have. */
function renamedKeyNotes(saved: JsonObject, values: JsonObject): Record<string, string> {
  const names = new Set(serversOf(saved).map((s) => s.name));
  const rows = ((values.servers as JsonObject | undefined)?.servers as JsonObject[] | undefined) ?? [];
  return Object.fromEntries(
    rows.flatMap((row, i) => (row.api_key === SECRET_MASK && !names.has(String(row.name ?? "")) ? [[`servers.servers.${i}.api_key`, RENAMED_KEY]] : [])),
  );
}

/** The groups of the other sections that have more than a handful of fields. */
const GROUPS: Record<string, FieldGroup[]> = {
  general: [
    { title: "Service", fields: ["log_level", "timezone", "docker_url"] },
    { title: "Language and display", fields: ["language", "root_font_size"] },
    { title: "Instructions", fields: ["instructions"], wide: ["instructions"] },
  ],
  // the one limit of a chat shell command stands apart in Advanced, like the step guard of jobs
  chat: [{ title: "Advanced", fields: ["command_timeout"] }],
  // the step guard of an unattended job is the only limit that is not "no progress": it stands apart
  jobs: [
    { title: "Runs", fields: ["max_concurrent_runs"] },
    { title: "Advanced", fields: ["max_steps"] },
  ],
  // the judge is a model too: its Test connection comes right after the Judge group (see BenchmarkForm)
  benchmark: [
    { title: "Judge", fields: ["judge_server", "judge_model"], assist: true },
    { title: "Fit", fields: ["pass_score"] },
  ],
  // an LLM server: how to reach it (its test, which lists its models, ends the group), then the models the app uses
  "servers.servers.*": [
    { title: "Connection", fields: ["name", "base_url", "api_key", "timeout", "max_retries", "pause_during_benchmarks"], test: true },
    // the models are a table of their own (ServerModels), with the server's own list beside them: never typed as cards
    { title: "Models", fields: [], tools: true },
  ],
  // the one group of the approvals form says what its fields are about; the heading above it is the section's
  approvals: [{ title: "Expiry and shell changes", fields: ["approval_ttl", "shell_changes"] }],
  // a retention is a field of a group like any other
  scripts: [{ title: "Retention", fields: ["run_retention"] }],
  storage: [{ title: "Old data", fields: ["retention", "prune_interval"] }],
  logs: [
    { title: "Recording", fields: ["llm_trace", "store_bodies", "keep_app_log"] },
    { title: "Retention", fields: ["retention", "max_total_mb"] },
  ],
  // the bot is a connection like a model's: its Test connection comes right after the Telegram group (see OutputsForm,
  // which shows the bot's fields as the form itself, not as a panel inside it)
  "outputs.telegram": [
    { title: "Telegram", fields: ["enabled", "token", "allowed_chat_ids", "api_url"], assist: true },
    { title: "Messages", fields: ["new_session_after", "web_url"] },
  ],
  // the servers are a table panel of their own; the one switch of the section says what it is about, never a panel with
  // no title under the table
  mcp: [{ title: "Write calls", fields: ["dry_run"] }],
  // an MCP server: how to reach it (its test, or sign-in and loading the tools, ends the group), then the tools it gave
  "mcp.servers.*": [
    { title: "Connection", fields: ["name", "enabled", "url", "transport", "auth", "token", "headers", "timeout"], wide: ["headers"], test: true },
    // the tools chosen and their own settings (tool_filter, tool_overrides) are set in the picker, never typed (see ctx.hide)
    { title: "Tools", fields: ["default_policy"], tools: true },
  ],
};

/** The form of a model: the main, the worker and the decision model are the same groups of the same fields;
    the worker and the decision model only have their empty values mean those of the model before them. */
/** What an empty server and an empty model of a role mean, in its pickers. */
const EMPTY_SERVER: Record<ModelProfile, string> = { main: "none (LLM not configured)", worker: "main model's server", decision: "worker model's server" };
const EMPTY_MODEL: Record<ModelProfile, string> = { main: "none (LLM not configured)", worker: "main model", decision: "worker model" };

function ModelForm({ profile, schema, value, values, onChange, ctx, frame }: {
  profile: ModelProfile;
  schema: JsonSchema;
  value: JsonObject;
  /** All the form's values: the server list and the other roles (whose server an empty one takes). */
  values: JsonObject;
  onChange: (v: Json) => void;
  ctx: FormContext;
  frame: Frame;
}) {
  const section = MODEL_SECTION[profile];
  const servers = serversOf(values);
  const model = String(value.model ?? "").trim();
  const server = servers.find((s) => s.name === effectiveServer(profile, { ...values, [section]: value }));
  // a model needs its context size as the main model and as a worker that is on (the decision model needs none): only those
  // with one can be picked; a stored pick without one says so
  const sized = profile === "main" || (profile === "worker" && value.enabled === true);
  const picked = server?.models.find((m) => m.name === model);
  const facts = modelFacts(server, model);
  const notes = [...inheritsNote(profile, value.enabled === true, model), ...(facts ? [facts] : [])];
  const test = useLlmTest(profile, { ...value, servers: values.servers ?? { servers: [] } });
  const form: FormContext = {
    ...ctx,
    groups: { ...ctx.groups, [section]: modelGroups(profile, notes) },
    choices: {
      [`${section}.server`]: { options: serverChoices(servers), empty: EMPTY_SERVER[profile] },
      [`${section}.model`]: { options: modelChoices(server, sized, model), empty: EMPTY_MODEL[profile] },
    },
    labels: { [`${section}.no_progress_minutes`]: "no progress for (minutes)" },
    notes: sized && model && picked?.context_size == null ? { [`${section}.model`]: CONTEXT_REQUIRED } : {},
    // the server's row, where its models and their sizes are set
    after: server ? { [`${section}.server`]: <EntityLink kind="server" href={`#/settings/servers/${encodeURIComponent(server.name)}`}>{server.name}</EntityLink> } : {},
  };
  return frame(<ObjectFields schema={schema} value={value} onChange={onChange} path={section} ctx={form} slots={{ assist: <TestPart note={TEST_NOTE[profile]} test={test} /> }} />);
}

/** The Section form's frame, which Settings makes: the form's pane, its groups (and a connection's test) in its columns. */
type Frame = (form: ReactNode) => ReactNode;

/** What Test connection does, over its button. The decision model makes no tool calls, so its test is one structured answer. */
const TEST_NOTE: Record<ModelProfile | "judge" | "telegram", string> = {
  main: "Checks the endpoint and model, then runs one tool call and one structured answer with the values in the form (saved or not).",
  worker: "Checks the endpoint and model, then runs one tool call and one structured answer with the values in the form (saved or not).",
  decision: "Checks the endpoint and model, then runs one structured answer with the values in the form (saved or not).",
  judge: "Checks the endpoint and model, then runs one structured answer with the values in the form (saved or not).",
  telegram: "Checks the bot token with the values in the form (saved or not); send test message also sends one to every allowed chat.",
};

/** The connection test of a form: a part of the form's columns as its groups are, right after the group it tests (at
    1920 an assist column beside the form held the test alone over an empty column while the form's groups stood in one
    long column): what it does, the button, what it said and the steps it took. */
function TestPart({ note, test }: { note: string; test: { actions: ReactNode; result: ReactNode; log?: ReactNode } }) {
  return <FormGroup panel title="Test connection" notes={[note]} actions={test.actions} result={test.result} log={test.log} />;
}

/** The Benchmarks form: the judge is a model, so it picks a server and one of its models as a role does, and its
    connection has the Test connection of a model (with the server list of the form, saved or not). */
function BenchmarkForm({ schema, value, values, onChange, ctx, frame }: {
  schema: JsonSchema;
  value: JsonObject;
  values: JsonObject;
  onChange: (v: Json) => void;
  ctx: FormContext;
  frame: Frame;
}) {
  const servers = serversOf(values);
  const server = servers.find((s) => s.name === String(value.judge_server ?? ""));
  const facts = modelFacts(server, String(value.judge_model ?? "").trim());
  // the judge's own fields and the servers: an edit of the pass score keeps the result of a test
  const test = useLlmTest("judge", { judge_server: value.judge_server ?? "", judge_model: value.judge_model ?? "", servers: values.servers ?? { servers: [] } });
  const form: FormContext = {
    ...ctx,
    groups: { ...ctx.groups, benchmark: (ctx.groups?.benchmark ?? []).map((g) => (g.title === "Judge" && facts ? { ...g, notes: [facts] } : g)) },
    choices: {
      "benchmark.judge_server": { options: serverChoices(servers), empty: "none (no judge)" },
      "benchmark.judge_model": { options: modelChoices(server, false), empty: "none (no judge)" },
    },
  };
  return frame(<ObjectFields schema={schema} value={value} onChange={onChange} path="benchmark" ctx={form} slots={{ assist: <TestPart note={TEST_NOTE.judge} test={test} /> }} />);
}

/** The bot's part of the Outputs section's schema. */
const telegramSpec = (schema: JsonSchema, defs: Record<string, JsonSchema>) => resolve(resolve(schema, defs).properties?.telegram ?? {}, defs);

/** The line over a section's form: what the section is (its schema's description). The Outputs form is the
    bot's fields (see OutputsForm), so what the bot is, is what that section is: the line over the form, as every section's,
    not a note inside its first group. */
function sectionLead(section: string, schema: JsonSchema, defs: Record<string, JsonSchema>): string | undefined {
  return schema.description ?? (section === "outputs" ? telegramSpec(schema, defs).description : undefined);
}

/** The Outputs form: the Telegram bot is a connection, so its tests (test connection, send test message) are the Test
    connection of a connection, as a model's are. Its fields are the groups of the form itself (Telegram, Messages), not a
    panel inside it: a panel has no place for the test, the form does (after the Telegram group). What the bot is (its
    schema's description) is the section's line over the form (sectionLead). */
function OutputsForm({ schema, value, onChange, ctx, frame }: { schema: JsonSchema; value: JsonObject; onChange: (v: Json) => void; ctx: FormContext; frame: Frame }) {
  const spec = telegramSpec(schema, ctx.defs);
  const telegram = (value.telegram ?? {}) as JsonObject;
  const bot = useConnectionTest(spec, telegram);
  return frame(
    <>
      <ObjectFields
        schema={spec}
        value={telegram}
        onChange={(v) => onChange({ ...value, telegram: v })}
        path="outputs.telegram"
        ctx={ctx}
        slots={{ assist: bot.test && <TestPart note={TEST_NOTE.telegram} test={bot.test} /> }}
      />
      {/* any other output stays a field of the section as before */}
      <ObjectFields schema={schema} value={value} onChange={onChange} path="outputs" ctx={{ ...ctx, hidden: [...(ctx.hidden ?? []), "outputs.telegram"] }} />
    </>,
  );
}

export function SettingsPage() {
  const [doc, setDoc] = useState<SettingsDoc | null>(null);
  const [values, setValues] = useState<JsonObject | null>(null);
  const [section, setSection] = useState<string>(() => location.hash.split("/")[2] || "llm");
  // #/settings/mcp/<server>: a link to one entry of the section; its card opens and scrolls into view (the address keeps it until another section is chosen)
  const [focusEntry, setFocusEntry] = useState<string | undefined>(() => {
    const name = location.hash.split("/")[3];
    return name ? decodeSegment(name) : undefined;
  });
  const linkedSection = useRef(section);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const formId = useId();

  useEffect(() => {
    api.get<SettingsDoc>("/api/settings").then(
      (d) => {
        setDoc(d);
        setValues(d.values);
      },
      (e: Error) => setLoadError(e.message),
    );
  }, []);

  useEffect(() => {
    // a link inside the app (the name of a server on another page, or on this one) changes the address while the page stays:
    // it takes the section and the entry from the address as a fresh load does (the card opens and comes into view)
    const onHash = () => {
      const [, page, linked, entry] = location.hash.split("/");
      if (page !== "settings") return;
      linkedSection.current = linked || "llm";
      setSection(linked || "llm");
      setFocusEntry(entry ? decodeSegment(entry) : undefined);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    // the address keeps the linked entry while its section is shown, so a reload or a shared link opens the same card
    const entry = section === linkedSection.current ? focusEntry : undefined;
    history.replaceState(null, "", `#/settings/${section}${entry ? `/${encodeURIComponent(entry)}` : ""}`);
    if (section !== linkedSection.current) setFocusEntry(undefined);
    window.scrollTo({ top: 0 });
  }, [section]);

  useEffect(() => {
    if (status?.kind !== "ok") return;
    const timer = setTimeout(() => setStatus(null), 4000);
    return () => clearTimeout(timer);
  }, [status]);

  const emptiedNames = useRef(new Map<number, string>());
  const dirty = useMemo(() => !!doc && JSON.stringify(values) !== JSON.stringify(doc.values), [doc, values]);

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  if (loadError) {
    return (
      <>
        <PageHeader title="Settings" />
        <ErrorText>Could not load settings: {loadError}</ErrorText>
      </>
    );
  }
  if (!doc || !values) {
    return (
      <>
        <PageHeader title="Settings" />
        <Text>Loading…</Text>
      </>
    );
  }

  const defs = doc.schema.$defs ?? {};
  const modelProfile = (Object.keys(MODEL_SECTION) as ModelProfile[]).find((p) => MODEL_SECTION[p] === section);
  const sectionSchema = resolve(doc.schema.properties![section], defs);
  const errorCount = (key: string) => Object.keys(errors).filter((p) => p === key || p.startsWith(`${key}.`)).length;
  const ctx: FormContext = {
    defs,
    errors,
    saved: doc.values,
    groups: GROUPS,
    placeholders: URL_PLACEHOLDERS,
    notes: renamedKeyNotes(doc.values, values),
    focusEntry,
    // the servers are a table: its facts in columns, the address taking the rest of the row, the buttons last; a server's form opens under it
    tables: {
      // one MCP server's form open at a time (ASM-64)
      "mcp.servers": { columns: ["enabled", "name", "transport", "auth", "url"], text: "url", oneOpen: true },
      "servers.servers": { columns: ["name", "pause_during_benchmarks", "base_url"], text: "base_url" },
    },
    // a server that signs in with OAuth has no bearer token (its headers stay: a server may want both);
    // the tools of a server are chosen in its tool picker, not typed as names and JSON; the models of an LLM server are
    // its model table (ServerModels), not cards
    hide: (path, holder) =>
      (holder.auth === "oauth" && /^mcp\.servers\.\d+\.token$/.test(path)) ||
      /^mcp\.servers\.\d+\.(tool_filter|tool_overrides)$/.test(path) ||
      /^servers\.servers\.\d+\.models$/.test(path),
  };

  const update = (key: string, v: Json) => {
    setValues({ ...(key === "servers" ? followRenames(values, v, emptiedNames.current) : values), [key]: v });
    if (status) setStatus(null);
  };

  const save = async () => {
    setSaving(true);
    setStatus(null);
    try {
      const result = await api.put<{ values: JsonObject }>("/api/settings", values);
      setDoc({ ...doc, values: result.values });
      setValues(result.values);
      setRootFontSize(Number((result.values.general as JsonObject).root_font_size));
      setErrors({});
      setStatus({ kind: "ok", text: "Saved and applied." });
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && Array.isArray(e.detail)) {
        const map: Record<string, string> = {};
        for (const err of e.detail as FieldError[]) map[err.loc.join(".")] = err.msg;
        setErrors(map);
        const first = (e.detail as FieldError[])[0]?.loc[0];
        if (first && first in doc.sections) setSection(first);
        setStatus({ kind: "error", text: "Some values are invalid — see the highlighted fields." });
      } else {
        setStatus({ kind: "error", text: `Save failed: ${(e as Error).message}` });
      }
    } finally {
      setSaving(false);
    }
  };


  /** Discard and save, once, in the page's head (it stays in view), with what they did or what waits beside them. */
  const buttons = (
    <>
      {status ? <Status tone={status.kind === "ok" ? "ok" : "crit"}>{status.text}</Status> : dirty && <Status tone="warn">unsaved changes</Status>}
      <Button icon="discard" disabled={!dirty || saving} onClick={() => { setValues(doc.values); setErrors({}); setStatus(null); }}>
        discard
      </Button>
      <Button type="submit" form={formId} variant="primary" icon="save" disabled={!dirty} busy={saving}>
        {saving ? "saving…" : "save"}
      </Button>
    </>
  );

  // the form's groups (and a connection's test) are panels in columns, as many as fit and never more than there are
  // panels, each whole in one column (Pane flow), their fields in the field grid (what the section is, its schema's
  // description, is the line over the form: Cols lead)
  const frame: Frame = (form) => (
    <Pane
      bare
      flow
      label={doc.sections[section]}
      id={formId}
      resetOn={section}
      onSubmit={(e) => { e.preventDefault(); void save(); }}
    >
      {form}
    </Pane>
  );

  return (
    <>
      <PageHeader title="Settings">{buttons}</PageHeader>
      <Panes>
        <Pane side label="Settings sections">
          <ListPicker
            label="section"
            value={section}
            options={Object.entries(doc.sections).map(([key, title]) => ({ value: key, label: errorCount(key) > 0 ? `${title.toLowerCase()} (${errorCount(key)} to fix)` : title.toLowerCase() }))}
            onChange={setSection}
          >
            <List label="Settings sections">
              {Object.entries(doc.sections).map(([key, title]) => (
                <ListItem
                  key={key}
                  mono
                  icon={SECTION_ICONS[key]}
                  title={title.toLowerCase()}
                  href={`#/settings/${key}`}
                  selected={key === section}
                  // the page stays, the address follows (see the effect above)
                  onClick={(e) => {
                    e.preventDefault();
                    setSection(key);
                  }}
                >
                  {errorCount(key) > 0 && <Count tone="crit">{errorCount(key)}</Count>}
                </ListItem>
              ))}
            </List>
          </ListPicker>
        </Pane>

        {/* the Section form template: the section's name over the form with what the section is beside it on its line, then
            the groups side by side as many as fit, a connection's test right after the group it tests */}
        <Cols from="xl" title={doc.sections[section]} lead={sectionLead(section, sectionSchema, defs)}>
          {modelProfile ? (
            <ModelForm
              key={section}
              profile={modelProfile}
              schema={sectionSchema}
              value={values[section] as JsonObject}
              values={values}
              onChange={(v) => update(section, v)}
              ctx={ctx}
              frame={frame}
            />
          ) : section === "benchmark" ? (
            <BenchmarkForm key={section} schema={sectionSchema} value={values[section] as JsonObject} values={values} onChange={(v) => update(section, v)} ctx={ctx} frame={frame} />
          ) : section === "outputs" ? (
            <OutputsForm key={section} schema={sectionSchema} value={values[section] as JsonObject} onChange={(v) => update(section, v)} ctx={ctx} frame={frame} />
          ) : (
            frame(<ObjectFields schema={sectionSchema} value={values[section]} onChange={(v) => update(section, v)} path={section} ctx={ctx} />)
          )}
        </Cols>
      </Panes>
    </>
  );
}

/** The connection test of a model, for the Connection group: a "test connection" button, an ok / failed
    line, and a result that goes away as soon as the values it was run with are edited. The body is the role's
    section with the form's server list (`servers`), saved or not. */
function useLlmTest(profile: ModelProfile | "judge", llm: JsonObject): { actions: ReactNode; result: ReactNode; log: ReactNode } {
  type Line = { ok: boolean; text: string };
  const [result, setResult] = useState<(Line & { structured?: Line | null }) | null>(null);
  const [running, setRunning] = useState(false);
  const requestId = useRef(0);
  const log = useTestSteps();
  const { clear } = log;
  const snapshot = JSON.stringify(llm);
  useEffect(() => {
    requestId.current++; // an edit makes an older answer (or a test still running) stale
    setResult(null);
    setRunning(false);
    clear();
  }, [snapshot, clear]);
  const run = async () => {
    const mine = ++requestId.current;
    setRunning(true);
    setResult(null);
    log.start();
    let outcome: Line & { structured?: Line | null };
    try {
      const r = await api.test<LlmTestResult>(`/api/settings/test-llm?profile=${profile}`, llm, (step) => {
        if (mine === requestId.current) log.add(step);
      });
      if (mine !== requestId.current) return;
      outcome = r.ok
        ? {
            ok: true,
            text:
              `Model replied “${r.reply || "(empty)"}” in ${r.latency_s}s.` +
              (r.tool_call ? " Tool call OK." : "") +
              (r.model_listed === false ? " Note: the server's model list doesn't include this model name." : ""),
            structured: r.structured_output,
          }
        : { ok: false, text: r.error ?? "The test failed." };
    } catch (e) {
      outcome = { ok: false, text: `The test could not run: ${(e as Error).message}` };
    }
    if (mine !== requestId.current) return;
    setResult(outcome);
    setRunning(false);
  };
  return {
    actions: (
      <Button disabled={running} onClick={() => void run()}>
        {running ? "testing…" : "test connection"}
      </Button>
    ),
    result: (
      <>
        {running && <TestRunning label="testing…" steps={log.steps} started={log.started} />}
        {result && <TestLine ok={result.ok}>{result.text}</TestLine>}
        {result?.structured && <TestLine ok={result.structured.ok}>{result.structured.text}</TestLine>}
      </>
    ),
    log: <TestLog steps={log.steps} />,
  };
}
