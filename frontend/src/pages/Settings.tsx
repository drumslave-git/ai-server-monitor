import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { decodeSegment } from "../ui";
import { api, ApiError, type FieldError, type Json, type JsonObject, type JsonSchema, type LlmTestResult, type ModelInfo, type SettingsDoc } from "../api";
import { ObjectFields, resolve, type FieldGroup, type FormContext } from "../components/SchemaForm";
import { Button, Count, ErrorText, IconButton, type IconName, List, ListItem, ListPicker, Meta, PageHeader, Pane, Panes, SectionHead, setRootFontSize, Status, TestLine } from "../kit";

/** What each settings section is, as an icon (the sections that are also pages use those pages' icons). */
const SECTION_ICONS: Record<string, IconName> = {
  general: "general",
  llm: "model",
  worker: "worker",
  decision: "decision",
  chat: "chat",
  jobs: "jobs",
  storage: "storage",
  logs: "logs",
  benchmark: "benchmarks",
  approvals: "approvals",
  outputs: "outputs",
  mcp: "mcp",
};

function modelDefaultsLine(info: ModelInfo): string {
  const p = info.parameters;
  const sampling = ["temperature", "top_k", "top_p"].filter((k) => p[k] !== undefined).map((k) => `${k.replace("_", " ")} ${p[k]}`);
  const parts = [`Model default: ${sampling.length ? sampling.join(", ") : "no sampling values set"}`];
  if (info.capabilities.length) parts.push(info.capabilities.filter((c) => c !== "completion").join(", "));
  if (info.context_length) parts.push(`context ${info.context_length}`);
  return parts.filter(Boolean).join(" · ");
}

/** What the backend has loaded of a model right now, in one line; null when it does not say. Ollama: the loaded
    context (and the variant the requests go to) or that the model is not loaded; llama-server: the context it was
    launched with, read-only. A backend that is neither says nothing about the context. */
function loadedContextLine(info: ModelInfo): string | null {
  const tokens = (n: number) => `${n.toLocaleString()} tokens`;
  if (info.backend === "llama-server") {
    return info.loaded_context ? `Loaded by llama-server (read-only): ${tokens(info.loaded_context)}` : null;
  }
  if (info.backend !== "ollama") return null;
  if (info.loaded_context) return `Loaded context: ${tokens(info.loaded_context)}${info.variant ? ` (variant ${info.served_model})` : ""}`;
  return ["Not loaded now", ...(info.context_length ? [`Model's trained maximum: ${tokens(info.context_length)}`] : [])].join(" · ");
}

/** The window runs are sized from, when nothing says it: compaction then assumes a number (the API's). Typed and loaded
    windows have their own lines above; null for them. */
function assumedContextLine(info: ModelInfo): string | null {
  if (info.context_source !== "assumed") return null;
  return `Context unknown; compaction assumes ${info.context_window.toLocaleString()} tokens. Set Context size (num_ctx) to change it.`;
}

/** The three model slots: Settings section, what its empty fields mean (the note of its Connection group), and what its
    Test connection runs (the decision model makes no tool calls, so its test is one structured answer). */
type ModelProfile = "main" | "worker" | "decision";
const MODEL_SECTION: Record<ModelProfile, string> = { main: "llm", worker: "worker", decision: "decision" };
const INHERITS: Record<ModelProfile, string[]> = {
  main: [],
  worker: ["Empty base URL and API key = the main model's. Empty model = the main model does the sub-tasks too."],
  decision: [],
};
/** The decision model's note says only what applies: with no model the worker makes the calls (its endpoint and key are
    not used); with one, an empty base URL and API key are the worker's. */
const decisionNote = (model: string) =>
  model.trim()
    ? "Empty base URL and API key = the worker model's."
    : "Empty model = the worker model makes these calls (domain selection, read/write marks, classification).";
const BASE_URL_PLACEHOLDER: Partial<Record<ModelProfile, string>> = { worker: "main model's endpoint", decision: "worker model's endpoint" };
const MODEL_PLACEHOLDER: Partial<Record<ModelProfile, string>> = { decision: "worker model" };
/** Said under Output of a llama-server model only: the one backend whose context size and draft tokens are launch parameters. */
const LLAMA_SERVER_GAP = "llama-server: both are launch parameters (-c, --spec-draft-n-max) and cannot be applied from here; the app only shows what the server loaded.";

/** What the model of a profile reports about itself (Ollama only) and what its backend has loaded, re-read when its
    endpoint or model changes, and when its context size or draft tokens do (they decide the variant). The worker and the
    decision model are asked about as the agents use them: with the endpoint of the model they fall back to when their own
    is empty, and that model when they have none. */
function useModelInfo(profile: ModelProfile, model: JsonObject): ModelInfo | null {
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const latest = useRef(model);
  latest.current = model;
  const baseUrl = String(model.base_url ?? "");
  const name = String(model.model ?? "");
  const context = String(model.context_size ?? "");
  const draft = String(model.draft_tokens ?? "");
  // another model is another answer; the same model with another context size keeps its line until the new one comes
  const identity = `${profile}|${baseUrl}|${name}`;
  const asked = useRef(identity);
  useEffect(() => {
    if (asked.current !== identity) {
      asked.current = identity;
      setInfo(null);
    }
    if (profile === "main" && (!baseUrl.trim() || !name.trim())) return;
    let stale = false;
    const timer = setTimeout(() => {
      api.post<ModelInfo>(`/api/settings/llm-model-info?profile=${profile}`, latest.current).then(
        (r) => { if (!stale) setInfo(r); },
        () => undefined,
      );
    }, 500);
    return () => { stale = true; clearTimeout(timer); };
  }, [profile, baseUrl, name, context, draft]);
  return info;
}

/** The groups of a model's fields, the same for the main, the worker and the decision model. */
function modelGroups(profile: ModelProfile, info: ModelInfo | null, modelName: string): FieldGroup[] {
  const inherits = profile === "decision" ? [decisionNote(modelName)] : INHERITS[profile];
  const loaded = info && loadedContextLine(info);
  const assumed = info && assumedContextLine(info);
  return [
    {
      title: "Connection",
      fields: ["base_url", "api_key", "model", ...(profile === "main" ? ["reads_images"] : [])],
      test: true,
      notes: [
        ...inherits,
        ...(info?.available ? [modelDefaultsLine(info)] : []),
        profile === "decision"
          ? "Test connection checks the endpoint and model, then runs one structured answer with the values above (saved or not)."
          : "Test connection checks the endpoint and model, then runs one tool call and one structured answer with the values above (saved or not).",
      ],
    },
    {
      title: "Output",
      fields: ["max_output_tokens", "context_size", "draft_tokens", "reasoning_effort"],
      notes: [
        ...(info?.backend === "llama-server" ? [LLAMA_SERVER_GAP] : []),
        ...(loaded ? [loaded] : []),
        ...(assumed ? [assumed] : []),
      ],
    },
    { title: "Sampling", fields: ["temperature", "top_p", "top_k"] },
    // what is left to tune by hand: the limits of a request and of a silent run, and the provider-specific switches
    { title: "Advanced", fields: ["no_progress_minutes", "timeout", "max_retries", "structured_output", "extra_body"], wide: ["extra_body"] },
  ];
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
  // the judge is a model too: its test sits under its fields (see BenchmarkForm)
  benchmark: [
    {
      title: "Judge",
      fields: ["judge_base_url", "judge_api_key", "judge_model"],
      test: true,
      notes: ["Test connection checks the endpoint and model, then runs one structured answer with the values above (saved or not)."],
    },
    { title: "Fit", fields: ["pass_score"] },
  ],
  logs: [
    { title: "Recording", fields: ["llm_trace", "store_bodies", "keep_app_log"] },
    { title: "Retention", fields: ["retention", "max_total_mb"] },
  ],
  // the test of the bot goes under the fields it tests
  "outputs.telegram": [
    { title: "Connection", fields: ["enabled", "token", "allowed_chat_ids", "api_url"], test: true },
    { title: "Messages", fields: ["new_session_after", "web_url"] },
  ],
  // an MCP server: how to reach it (its test, or sign-in and loading the tools, ends the group), then the tools it gave
  "mcp.servers.*": [
    { title: "Connection", fields: ["name", "enabled", "url", "transport", "auth", "token", "headers", "timeout"], wide: ["headers"], test: true },
    { title: "Tools", fields: ["tool_filter", "default_policy", "tool_overrides"], wide: ["tool_overrides"], tools: true },
  ],
};

/** The form of a model: the main, the worker and the decision model are the same groups of the same fields;
    the worker and the decision model only have their empty values mean those of the model before them. */
function ModelForm({ profile, schema, value, onChange, ctx, onModels }: {
  profile: ModelProfile;
  schema: JsonSchema;
  value: JsonObject;
  onChange: (v: Json) => void;
  ctx: FormContext;
  onModels: (m: string[]) => void;
}) {
  const section = MODEL_SECTION[profile];
  const info = useModelInfo(profile, value);
  const test = useLlmTest(profile, value, onModels);
  const form: FormContext = {
    ...ctx,
    groups: { ...ctx.groups, [section]: modelGroups(profile, info, String(value.model ?? "")) },
    placeholders: {
      ...(BASE_URL_PLACEHOLDER[profile] && { [`${section}.base_url`]: BASE_URL_PLACEHOLDER[profile]! }),
      ...(MODEL_PLACEHOLDER[profile] && { [`${section}.model`]: MODEL_PLACEHOLDER[profile]! }),
    },
    // the owner's names of the two settings that are the backend's own parameters
    labels: {
      [`${section}.context_size`]: "context size (num_ctx)",
      [`${section}.draft_tokens`]: "draft tokens (draft_num_predict)",
      [`${section}.no_progress_minutes`]: "no progress for (minutes)",
    },
    // a model that does not report "thinking" has no reasoning to set
    hidden: info?.available && !info.capabilities.includes("thinking") ? [`${section}.reasoning_effort`] : [],
  };
  return (
    <>
      <ObjectFields schema={schema} value={value} onChange={onChange} path={section} ctx={form} slots={{ test }} />
    </>
  );
}

/** The Benchmarks form: the judge is a model, so its connection has the Test connection of a model (the judge's URL and
    key, or the main model's where they are empty), and the models the endpoint lists suggest the Judge model field. */
function BenchmarkForm({ schema, value, onChange, ctx, onModels }: {
  schema: JsonSchema;
  value: JsonObject;
  onChange: (v: Json) => void;
  ctx: FormContext;
  onModels: (m: string[]) => void;
}) {
  const judge = { judge_base_url: value.judge_base_url ?? "", judge_api_key: value.judge_api_key ?? "", judge_model: value.judge_model ?? "" };
  const test = useLlmTest("judge", judge, onModels);
  return <ObjectFields schema={schema} value={value} onChange={onChange} path="benchmark" ctx={ctx} slots={{ test }} />;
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
  const [models, setModels] = useState<string[]>([]);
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
        <Meta>Loading…</Meta>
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
    suggestions: { "llm.model": models, "worker.model": models, "decision.model": models, "benchmark.judge_model": models },
    groups: GROUPS,
    focusEntry,
    // a server that signs in with OAuth has no bearer token (its headers stay: a server may want both)
    hide: (path, holder) => holder.auth === "oauth" && /^mcp\.servers\.\d+\.token$/.test(path),
  };

  const update = (key: string, v: Json) => {
    setValues({ ...values, [key]: v });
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
      <IconButton icon="discard" label="discard" disabled={!dirty || saving} onClick={() => { setValues(doc.values); setErrors({}); setStatus(null); }} />
      <Button type="submit" form={formId} variant="primary" icon="save" disabled={!dirty || saving}>
        {saving ? "saving…" : "save"}
      </Button>
    </>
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

        <Pane
          bare
          narrow
          label={doc.sections[section]}
          id={formId}
          resetOn={section}
          onSubmit={(e) => { e.preventDefault(); void save(); }}
        >
          <SectionHead title={doc.sections[section]} note={sectionSchema.description} />
          {modelProfile ? (
            <ModelForm
              key={section}
              profile={modelProfile}
              schema={sectionSchema}
              value={values[section] as JsonObject}
              onChange={(v) => update(section, v)}
              ctx={ctx}
              onModels={setModels}
            />
          ) : section === "benchmark" ? (
            <BenchmarkForm key={section} schema={sectionSchema} value={values[section] as JsonObject} onChange={(v) => update(section, v)} ctx={ctx} onModels={setModels} />
          ) : (
            <ObjectFields schema={sectionSchema} value={values[section]} onChange={(v) => update(section, v)} path={section} ctx={ctx} />
          )}
        </Pane>
      </Panes>
    </>
  );
}

/** The connection test of a model, for the Connection group: a "test connection" button, an ok / failed
    line, and a result that goes away as soon as the values it was run with are edited. It feeds the
    models the endpoint lists into the suggestions of the Model field. */
function useLlmTest(profile: ModelProfile | "judge", llm: JsonObject, onModels: (m: string[]) => void): { actions: ReactNode; result: ReactNode } {
  type Line = { ok: boolean; text: string };
  const [result, setResult] = useState<(Line & { structured?: Line | null }) | null>(null);
  const [running, setRunning] = useState(false);
  const requestId = useRef(0);
  const snapshot = JSON.stringify(llm);
  useEffect(() => {
    requestId.current++; // an edit makes an older answer (or a test still running) stale
    setResult(null);
    setRunning(false);
  }, [snapshot]);
  const run = async () => {
    const mine = ++requestId.current;
    setRunning(true);
    setResult(null);
    let outcome: Line & { structured?: Line | null };
    try {
      const r = await api.post<LlmTestResult>(`/api/settings/test-llm?profile=${profile}`, llm);
      if (mine !== requestId.current) return;
      if (r.models?.length) onModels(r.models);
      outcome = r.ok
        ? {
            ok: true,
            text:
              `Model replied “${r.reply || "(empty)"}” in ${r.latency_s}s.` +
              (r.tool_call ? " Tool call OK." : "") +
              (r.model_listed === false ? " Note: the endpoint's model list doesn't include this model name." : "") +
              (r.models?.length ? ` ${r.models.length} models available — suggestions added to the Model field.` : ""),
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
        {running && <TestLine running />}
        {result && <TestLine ok={result.ok}>{result.text}</TestLine>}
        {result?.structured && <TestLine ok={result.structured.ok}>{result.structured.text}</TestLine>}
      </>
    ),
  };
}
