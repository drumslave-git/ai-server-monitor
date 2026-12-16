// The settings document the Settings page renders: values, the JSON schema the backend's pydantic models
// produce (same shapes: $defs and $ref, anyOf with a "auto" constant, duration and password formats, an
// array of objects with a `test` extra...), and the section titles. Everything is invented.
import type { JsonObject, JsonSchema, LlmTestResult, Schemas, SettingsDoc, TestStep } from "../../../src/api";
import type { ApiResponse } from "../types";
import { sseResponse, type ChatEvent } from "./chat";

/** The values as the API answers them: secrets that are set come back as the mask. */
export const settingsValues: Schemas["Settings"] = {
  general: {
    log_level: "info",
    language: "en",
    root_font_size: 16,
    docker_url: "tcp://docker-proxy.test:2375",
    timezone: "UTC",
    instructions: "Keep answers short.",
  },
  // the LLM servers: one the models run on, one with a model that has no context size yet
  servers: {
    servers: [
      {
        name: "gpu",
        base_url: "http://llm.test:11434/v1",
        api_key: "********",
        timeout: "3m",
        max_retries: 2,
        pause_during_benchmarks: true,
        models: [
          { name: "test-main", context_size: 32768, reads_images: false, structured_output: "json_schema" },
          { name: "test-worker", context_size: 4096, reads_images: false, structured_output: "json_schema" },
          { name: "test-judge", context_size: null, reads_images: false, structured_output: "tool_call" },
        ],
      },
      {
        name: "cloud",
        base_url: "https://cloud.test/v1",
        api_key: "",
        timeout: "1m",
        max_retries: 2,
        pause_during_benchmarks: false,
        models: [{ name: "cloud-big", context_size: 200000, reads_images: true, structured_output: "json_schema" }],
      },
    ],
  },
  llm: {
    server: "gpu",
    model: "test-main",
    max_output_tokens: 16384,
    reasoning_effort: "auto",
    temperature: "auto",
    top_p: "auto",
    top_k: "auto",
    no_progress_minutes: 10,
    extra_body: {},
  },
  worker: {
    enabled: true,
    server: "",
    model: "test-worker",
    max_output_tokens: 8192,
    reasoning_effort: "none",
    temperature: 0.2,
    top_p: "auto",
    top_k: 40,
    no_progress_minutes: 10,
    extra_body: { keep_alive: "5m" },
  },
  // off by default: the worker makes those calls
  decision: {
    enabled: false,
    server: "",
    model: "",
    max_output_tokens: 8192,
    reasoning_effort: "auto",
    temperature: "auto",
    top_p: "auto",
    top_k: "auto",
    no_progress_minutes: 10,
    extra_body: {},
  },
  chat: {
    command_timeout: "5m",
  },
  jobs: { max_concurrent_runs: 1, max_steps: 12 },
  scripts: { run_retention: "7d", secrets: [] },
  storage: { retention: "30d", prune_interval: "1h" },
  logs: { llm_trace: true, store_bodies: true, retention: "7d", max_total_mb: 200, keep_app_log: true },
  outputs: {
    telegram: {
      enabled: false,
      token: "",
      allowed_chat_ids: [1001, 1002],
      new_session_after: "6h",
      api_url: "",
      web_url: "",
    },
  },
  mcp: {
    servers: [
      {
        name: "test-server",
        enabled: true,
        url: "http://mcp-a.test:8080/mcp",
        transport: "auto",
        auth: "token",
        token: "********",
        headers: [{ name: "X-Api-Key", value: "********" }],
        timeout: "30s",
        tool_filter: ["list_things"],
        default_policy: "approve",
        tool_overrides: [],
      },
      {
        name: "second-server",
        enabled: false,
        url: "http://mcp-b.test/sse",
        transport: "sse",
        auth: "token",
        token: "",
        headers: [],
        timeout: "30s",
        tool_filter: [],
        default_policy: "suggest",
        tool_overrides: [],
      },
    ],
    dry_run: false,
  },
  approvals: { approval_ttl: "1d", shell_changes: "approve" },
  benchmark: { judge_server: "gpu", judge_model: "test-judge", pass_score: 80 },
};

export const sectionTitles: Record<string, string> = {
  general: "General",
  servers: "LLM servers",
  llm: "Main model",
  worker: "Worker model",
  decision: "Decision model",
  chat: "Chat",
  jobs: "Jobs",
  scripts: "Scripts",
  storage: "Data retention",
  logs: "Logs",
  approvals: "Approvals",
  outputs: "Outputs",
  mcp: "MCP servers",
  benchmark: "Benchmarks",
};

const DURATION_PATTERN = "^\\s*(\\d+(\\.\\d+)?\\s*(ms|s|m|h|d|w)\\s*)+$|^\\s*\\d+(\\.\\d+)?\\s*$";

const secret = (description: string): JsonSchema => ({ type: "string", format: "password", writeOnly: true, default: "", description } as JsonSchema);
const duration = (def: string, description: string): JsonSchema => ({
  type: "string",
  format: "duration",
  pattern: DURATION_PATTERN,
  examples: ["30s", "5m", "6h", "30d"],
  default: def,
  description,
});
const text = (def: string, description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", default: def, description, ...extra });
const int = (def: number, description: string, minimum?: number, maximum?: number): JsonSchema => ({ type: "integer", default: def, description, minimum, maximum });
/** "a number above 0, or empty" as pydantic writes `int | None = Field(default=None, gt=0)`. */
const optionalPositive = (description: string): JsonSchema => ({
  anyOf: [{ type: "integer", exclusiveMinimum: 0 } as JsonSchema, { type: "null" }],
  default: null,
  description,
});
const flag = (def: boolean, description: string): JsonSchema => ({ type: "boolean", default: def, description });
const choice = (values: string[], def: string, description: string): JsonSchema => ({ type: "string", enum: values, default: def, description });
/** "a number, or auto" as pydantic writes `Annotated[float, ...] | Literal["auto"]`. */
const numberOrAuto = (type: "number" | "integer", description: string, minimum?: number, maximum?: number): JsonSchema => ({
  anyOf: [{ type, minimum, maximum }, { type: "string", const: "auto" }],
  default: "auto",
  description,
});

const llmProperties = (serverHelp: string): Record<string, JsonSchema> => ({
  server: text("", serverHelp),
  model: text("", "One of the server's models."),
  max_output_tokens: int(16384, "Most tokens per answer, counting a thinking model's reasoning.", 64),
  reasoning_effort: choice(["auto", "none", "low", "medium", "high"], "auto", "How much a thinking model reasons before answering."),
  temperature: numberOrAuto("number", "Randomness of answers. auto = not sent.", 0, 2),
  top_p: numberOrAuto("number", "Nucleus sampling. auto = not sent.", 0, 1),
  top_k: numberOrAuto("integer", "Only this many most likely words are considered. auto = not sent.", 0),
  no_progress_minutes: int(10, "How long a run may stay silent before it is stopped.", 1),
  extra_body: { type: "object", additionalProperties: true, description: "Extra provider-specific request fields (JSON)." },
});

const defs: Record<string, JsonSchema> = {
  GeneralSettings: {
    type: "object",
    description: "The service itself: its log, language, time zone and text size, and your standing instructions for the model.",
    properties: {
      log_level: choice(["debug", "info", "warning", "error"], "info", "Log verbosity of the service."),
      language: text("en", "Language of chat answers."),
      root_font_size: { type: "number", exclusiveMinimum: 0, default: 16, description: "Text size of the web UI in pixels." } as JsonSchema,
      docker_url: text("", "Docker API the shell's docker commands use. Empty = $DOCKER_HOST."),
      timezone: text("", "Time zone of cron schedules, e.g. Europe/Berlin. Empty = the host's own."),
      instructions: text("", "Your standing instructions for the model.", { format: "multiline" }),
    },
  },
  ApprovalsSettings: {
    type: "object",
    description: "Actions waiting for your decision.",
    properties: {
      approval_ttl: duration("1d", "Pending approvals expire after this."),
      shell_changes: choice(["off", "approve", "auto"], "approve", "What happens to commands that change the host."),
    },
  },
  BenchmarkSettings: {
    type: "object",
    description: "Which model rates the answers of a benchmark, and when a model counts as a fit.",
    properties: {
      judge_server: { type: "string", default: "", description: "The judge's server in Settings → LLM servers." },
      judge_model: { type: "string", default: "", description: "The judge model, one of its server's models. Empty = no judge: a benchmark cannot be started." },
      pass_score: int(80, "The score a category needs for a model to count as a fit for a role (0-100).", 1, 100),
    },
  },
  ServerModel: {
    type: "object",
    properties: {
      name: text("", "The model's name as the server lists it."),
      context_size: optionalPositive("The model's context window in tokens, as configured on the server."),
      reads_images: flag(false, "The model reads images."),
      structured_output: choice(["json_schema", "tool_call"], "json_schema", "How the short helper calls get their structured answer."),
    },
  },
  LLMServer: {
    type: "object",
    properties: {
      name: text("", "Short name the models pick the server by."),
      base_url: text("", "OpenAI-compatible API base URL (/v1).", { pattern: "^https?://\\S+$" }),
      api_key: secret("API key, if the server needs one."),
      timeout: duration("3m", "Per-request timeout."),
      max_retries: int(2, "How many times a failed request is retried.", 0, 10),
      pause_during_benchmarks: flag(false, "Pause the app's LLM work while a benchmark runs on this server."),
      models: { type: "array", items: { $ref: "#/$defs/ServerModel" }, default: [], description: "The models the app uses on this server." },
    },
  },
  ServersSettings: {
    type: "object",
    description: "The LLM servers the models run on, and the models the app uses on each.",
    properties: {
      servers: { type: "array", items: { $ref: "#/$defs/LLMServer" }, default: [], test: "llm_server", description: "The LLM servers." },
    },
  },
  MainLLMSettings: {
    type: "object",
    description: "The big model: it answers chat questions and decides when to hand a sub-task to the worker model.",
    properties: llmProperties("The server of the model. Empty = LLM not configured."),
  },
  WorkerLLMSettings: {
    type: "object",
    description: "A smaller, faster model for sub-tasks the main model hands off.",
    properties: {
      enabled: flag(false, "Use the worker model. Off = the main model does the sub-tasks."),
      ...llmProperties("The server of the model. Empty = the main model's."),
    },
  },
  DecisionLLMSettings: {
    type: "object",
    description: "A small, fast model for the short internal calls that answer yes/no or pick one.",
    properties: {
      enabled: flag(false, "Use the decision model. Off = the worker model makes these calls."),
      ...llmProperties("The server of the model. Empty = the worker model's."),
    },
  },
  JobsSettings: {
    type: "object",
    description: "Scheduled checks by the language model.",
    properties: {
      max_concurrent_runs: int(1, "How many job runs may use the models at the same time.", 1, 8),
      max_steps: int(12, "Most tool-use rounds of one job run: the only thing that ends a job that keeps working without finishing.", 1, 60),
    },
  },
  ScriptSecret: {
    type: "object",
    properties: {
      name: text("", "The name a script declares with \"# secret NAME description\"; it gets the value in the environment variable of that name. Upper case letters, digits and _, not starting with ASM_."),
      value: secret("The secret. Kept secret: never shown again, never sent to the model, and removed from the output of every script run."),
    },
  },
  ScriptsSettings: {
    type: "object",
    description: "The scripts of checks: the secrets they may ask for and how long their runs are kept.",
    properties: {
      secrets: {
        type: "array",
        items: { $ref: "#/$defs/ScriptSecret" },
        default: [],
        description: "Secrets (API keys, tokens, passwords) that scripts can ask for by name. A script gets only the ones it declares with \"# secret NAME\", as environment variables, and never in a command line. Script output is scrubbed of them.",
      },
      run_retention: duration("7d", "How long the runs of checks (their output and performance data) are kept; older ones are deleted."),
    },
  },
  ChatSettings: {
    type: "object",
    description: "The chat page: how the shell commands the model runs for you behave.",
    properties: {
      command_timeout: duration("5m", "How long one shell command may run."),
    },
  },
  StorageSettings: {
    type: "object",
    description: "How long the monitor keeps chat messages and job runs, and how often it deletes what is older.",
    properties: {
      retention: duration("30d", "How long chat messages and job runs are kept."),
      prune_interval: duration("1h", "How often old data is deleted."),
    },
  },
  LogsSettings: {
    type: "object",
    description: "What is kept of every request to the language model, and of the app's own log.",
    properties: {
      llm_trace: flag(true, "Record every request to the language model."),
      store_bodies: flag(true, "Keep the full text of prompts and answers."),
      retention: duration("7d", "How long recorded calls stay."),
      max_total_mb: int(200, "Upper limit for the recorded calls on disk.", 10, 10000),
      keep_app_log: flag(true, "Save warnings and errors of the app log in the database."),
    },
  },
  TelegramSettings: {
    type: "object",
    description: "The bot for chatting with the monitor.",
    properties: {
      enabled: flag(false, "Turn the Telegram bot on."),
      token: secret("Bot token."),
      allowed_chat_ids: { type: "array", items: { type: "integer" }, default: [], description: "Only these chats may talk to the bot." },
      new_session_after: duration("6h", "Start a fresh chat after this long without a message."),
      api_url: text("", "Bot API server. Empty = the public one.", { pattern: "^(https?://\\S+)?$" }),
      web_url: text("", "Address of this web UI as you open it.", { pattern: "^(https?://\\S+)?$" }),
    },
  },
  OutputsSettings: {
    type: "object",
    properties: {
      telegram: { $ref: "#/$defs/TelegramSettings", test: "telegram", test_modes: { send: "Send test message" } },
    },
  },
  McpHeader: {
    type: "object",
    properties: {
      name: text("", "Header name, e.g. X-Api-Key."),
      value: secret("Header value (kept secret)."),
    },
  },
  McpToolOverride: {
    type: "object",
    properties: {
      name: text("", "Tool name as the server calls it."),
      policy: choice(["inherit", "suggest", "approve", "auto"], "inherit", "inherit = the server's default policy."),
      kind: choice(["auto", "read", "write"], "auto", "auto = read-only only if the server says so."),
    },
  },
  McpServerSettings: {
    type: "object",
    properties: {
      name: text("", "Short name shown in chat and in tool names.", { pattern: "^[A-Za-z0-9][A-Za-z0-9-]{0,23}$" }),
      enabled: flag(true, "Off = never connected, its tools are not offered."),
      url: text("", "MCP endpoint of a remote server.", { pattern: "^https?://\\S+$" }),
      transport: choice(["auto", "streamable_http", "sse"], "auto", "auto = chosen by the URL."),
      auth: choice(["token", "oauth"], "token", "token = the bearer token and the headers; oauth = sign in at the server: save, then press Connect."),
      token: secret("Bearer token, if the server needs one."),
      headers: { type: "array", items: { $ref: "#/$defs/McpHeader" }, default: [], description: "Extra HTTP headers." },
      timeout: duration("30s", "Connect timeout and per-call timeout."),
      tool_filter: { type: "array", items: { type: "string" }, default: [], description: "The tools the agents may use." },
      default_policy: choice(["suggest", "approve", "auto"], "approve", "For tools that change things."),
      tool_overrides: { type: "array", items: { $ref: "#/$defs/McpToolOverride" }, default: [], description: "Per-tool exceptions." },
    },
  },
  McpSettings: {
    type: "object",
    description: "The MCP servers whose tools the chat and the summaries may use: how to reach each one and which of its tools are on.",
    properties: {
      servers: { type: "array", items: { $ref: "#/$defs/McpServerSettings" }, default: [], test: "mcp", description: "MCP servers whose tools the chat may use." },
      dry_run: flag(false, "Pretend: record write calls but send nothing to the servers."),
    },
  },
};

export const settingsSchema: JsonSchema = {
  type: "object",
  properties: Object.fromEntries(
    [
      ["general", "GeneralSettings"],
      ["servers", "ServersSettings"],
      ["llm", "MainLLMSettings"],
      ["worker", "WorkerLLMSettings"],
      ["decision", "DecisionLLMSettings"],
      ["chat", "ChatSettings"],
      ["jobs", "JobsSettings"],
      ["scripts", "ScriptsSettings"],
      ["storage", "StorageSettings"],
      ["logs", "LogsSettings"],
      ["outputs", "OutputsSettings"],
      ["mcp", "McpSettings"],
      ["approvals", "ApprovalsSettings"],
      ["benchmark", "BenchmarkSettings"],
    ].map(([key, def]) => [key, { $ref: `#/$defs/${def}` }]),
  ),
  $defs: defs,
};

/** A fresh settings document (the caller may change it). */
export function makeSettingsDoc(change?: (doc: SettingsDoc) => void): SettingsDoc {
  const doc: SettingsDoc = {
    values: structuredClone(settingsValues) as unknown as JsonObject,
    schema: structuredClone(settingsSchema),
    sections: { ...sectionTitles },
  };
  change?.(doc);
  return doc;
}

export const llmTestOk: LlmTestResult = {
  ok: true,
  reply: "pong",
  latency_s: 0.42,
  tool_call: true,
  model_listed: true,
  models: null,
  structured_output: { ok: true, text: "Structured answer OK." },
};

/** An LLM server's connection test: the models its /v1/models lists. */
export const llmServerTestOk: ApiResponse<"/api/settings/test/{kind}", "post"> = {
  ok: true,
  message: "Connected: 4 models listed.",
  details: { models: ["test-main", "test-worker", "test-judge", "test-other"] },
};

export const connectionTestOk: ApiResponse<"/api/settings/test/{kind}", "post"> = {
  ok: true,
  message: "Connected: 2 tools.",
  details: {
    tools: [
      { name: "list_things", title: null, description: "List the things.", read_only: true },
      { name: "change_thing", title: null, description: "Change one thing.", read_only: false },
    ],
  },
};

// ---- a test followed as it runs: the steps it reports, then its result (Accept: text/event-stream)

/** The steps of a model test of `llm` (what the page posts: a role's server and model, or the judge's, with the form's
 *  LLM servers), worded as the backend's llm/check.py words them: the address it asks is the named server's. So the log
 *  names the server and the model the form shows (lane 6 review: the log named another host and model than the form). */
export function llmTestStepsOf(llm: JsonObject, profile = "main"): TestStep[] {
  const name = llm.server ?? llm.judge_server ?? "";
  const servers = (((llm.servers ?? {}) as JsonObject).servers ?? []) as JsonObject[];
  const base = String(servers.find((s) => s.name === name)?.base_url ?? name);
  const model = String(llm.model ?? llm.judge_model ?? "");
  const listed = llmServerTestOk.details?.models as string[];
  return [
    { t: 0, text: `Asking ${hostOf(base)} for its models` },
    { t: 0.1, text: `It lists ${listed.length} models, ${model} ${listed.includes(model) ? "among them" : "not among them"}` },
    { t: 0.2, text: `Asking ${model} to run \`echo check-ab12cd\` with the bash tool, as a real ${profile === "main" ? "chat" : "worker"} run asks` },
    { t: 1.4, text: "The model called bash" },
    { t: 1.5, text: "bash printed: check-ab12cd" },
    { t: 2.1, text: "The model finished after 2.1 s" },
  ];
}

/** The steps of the main model's test in the default document (gpu, test-main). */
export const llmTestSteps: TestStep[] = llmTestStepsOf({
  server: "gpu",
  model: "test-main",
  servers: { servers: [{ name: "gpu", base_url: "http://llm.test:11434/v1" }] },
});

/** The step of an LLM server's test (its row's `base_url`), worded as conntest.py's check_llm_server words it. */
export const llmServerTestSteps = (entry: JsonObject): TestStep[] => [
  { t: 0, text: `GET ${String(entry.base_url ?? "").replace(/\/+$/, "")}/models` },
];

/** The steps of loading the tools of an MCP server (its row's url and transport), worded as mcp_client/discovery.py
 *  and the HTTP lines of toolsets.py word them. */
export function mcpTestStepsOf(entry: JsonObject): TestStep[] {
  const url = new URL(String(entry.url || "http://mcp.example:8080/mcp"));
  // pydantic-ai's infer_transport_type_from_url: a path ending in /sse is HTTP+SSE
  const sse = entry.transport === "sse" || ((entry.transport ?? "auto") === "auto" && url.pathname.endsWith("/sse"));
  const where = url.port ? `${url.hostname}:${url.port}` : url.hostname;
  const post = `POST ${url.pathname}`;
  return [
    { t: 0, text: `Connecting to ${where} over ${sse ? "HTTP+SSE" : "Streamable HTTP"}` },
    { t: 0, text: `${post} (initialize): sent, waiting for the answer` },
    { t: 0.3, text: `${post} (initialize): HTTP 200 OK in 300 ms` },
    { t: 0.3, text: "Connected: asking for its tools" },
    { t: 0.3, text: `${post} (tools/list): sent, waiting for the answer` },
    { t: 0.6, text: `${post} (tools/list): HTTP 200 OK in 280 ms` },
    { t: 0.6, text: "It listed 2 tools" },
  ];
}

/** The steps of loading the tools of an MCP server at mcp.example:8080. */
export const mcpTestSteps: TestStep[] = mcpTestStepsOf({ url: "http://mcp.example:8080/mcp", transport: "auto" });

/** A URL's host and port as urlsplit's netloc has them, or the text itself when it is no URL. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A test's stream: a `log` event per step, then `done` with the result, or `failed` with what the error answer says. */
export function testStream(steps: TestStep[], end: { done: unknown } | { failed: { status: number; detail: unknown } }): Response {
  const events: ChatEvent[] = steps.map((step) => ["log", step]);
  events.push("done" in end ? ["done", end.done as Record<string, unknown>] : ["failed", end.failed]);
  return sseResponse(events);
}

/** The request follows the test as it runs (what the Settings page asks for). */
export const streamed = (request: Request) => request.headers.get("accept")?.includes("text/event-stream") ?? false;
