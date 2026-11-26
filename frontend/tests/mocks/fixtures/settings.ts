// The settings document the Settings page renders: values, the JSON schema the backend's pydantic models
// produce (same shapes: $defs and $ref, anyOf with a "auto" constant, duration and password formats, an
// array of objects with a `test` extra...), and the section titles. Everything is invented.
import type { JsonObject, JsonSchema, LlmTestResult, ModelInfo, Schemas, SettingsDoc } from "../../../src/api";
import type { ApiResponse } from "../types";

/** The values as the API answers them: secrets that are set come back as the mask. */
export const settingsValues: Schemas["Settings"] = {
  general: {
    log_level: "info",
    language: "en",
    root_font_size: 16,
    docker_url: "tcp://docker-proxy.test:2375",
    docker_hub_user: "test-user",
    docker_hub_token: "********",
    timezone: "UTC",
    instructions: "Keep answers short.",
  },
  llm: {
    base_url: "http://llm.test:11434/v1",
    api_key: "********",
    model: "test-main",
    max_output_tokens: 16384,
    context_size: null,
    draft_tokens: null,
    reasoning_effort: "auto",
    temperature: "auto",
    top_p: "auto",
    top_k: "auto",
    timeout: "3m",
    no_progress_minutes: 10,
    max_retries: 2,
    extra_body: {},
    structured_output: "json_schema",
    reads_images: false,
  },
  worker: {
    base_url: "",
    api_key: "",
    model: "test-worker",
    max_output_tokens: 8192,
    context_size: 4096,
    draft_tokens: 3,
    reasoning_effort: "none",
    temperature: 0.2,
    top_p: "auto",
    top_k: 40,
    timeout: "1m",
    no_progress_minutes: 10,
    max_retries: 2,
    extra_body: { keep_alive: "5m" },
    structured_output: "json_schema",
  },
  // no decision model by default: the worker makes those calls
  decision: {
    base_url: "",
    api_key: "",
    model: "",
    max_output_tokens: 8192,
    context_size: null,
    draft_tokens: null,
    reasoning_effort: "auto",
    temperature: "auto",
    top_p: "auto",
    top_k: "auto",
    timeout: "3m",
    no_progress_minutes: 10,
    max_retries: 2,
    extra_body: {},
    structured_output: "json_schema",
  },
  chat: {
    command_timeout: "5m",
  },
  jobs: { max_concurrent_runs: 1, max_steps: 12 },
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
  benchmark: { judge_base_url: "", judge_api_key: "", judge_model: "test-judge", pass_score: 80 },
};

export const sectionTitles: Record<string, string> = {
  general: "General",
  llm: "Main model",
  worker: "Worker model",
  decision: "Decision model",
  chat: "Chat",
  jobs: "Jobs",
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

const llmProperties = (baseUrlHelp: string): Record<string, JsonSchema> => ({
  base_url: text("", baseUrlHelp, { pattern: "^(https?://\\S+)?$" }),
  api_key: secret("API key, if the endpoint needs one."),
  model: text("", "Model name as the endpoint knows it."),
  max_output_tokens: int(16384, "Most tokens per answer, counting a thinking model's reasoning.", 64),
  context_size: optionalPositive(
    "Tokens the model loads with. On Ollama the app applies it through a model variant <model>-asm that it creates when you save. Empty: the backend decides.",
  ),
  draft_tokens: optionalPositive("Speculative-decoding draft tokens per step (Ollama, needs a draft model). Applied through the same variant."),
  reasoning_effort: choice(["auto", "none", "low", "medium", "high"], "auto", "How much a thinking model reasons before answering."),
  temperature: numberOrAuto("number", "Randomness of answers. auto = not sent.", 0, 2),
  top_p: numberOrAuto("number", "Nucleus sampling. auto = not sent.", 0, 1),
  top_k: numberOrAuto("integer", "Only this many most likely words are considered. auto = not sent.", 0),
  timeout: duration("3m", "Per-request timeout."),
  no_progress_minutes: int(10, "How long a run may stay silent before it is stopped.", 1),
  max_retries: int(2, "How many times a failed request is retried.", 0, 10),
  extra_body: { type: "object", additionalProperties: true, description: "Extra provider-specific request fields (JSON)." },
  structured_output: choice(["json_schema", "tool_call"], "json_schema", "How the short helper calls get their structured answer."),
});

const defs: Record<string, JsonSchema> = {
  GeneralSettings: {
    type: "object",
    properties: {
      log_level: choice(["debug", "info", "warning", "error"], "info", "Log verbosity of the service."),
      language: text("en", "Language of chat answers."),
      root_font_size: { type: "number", exclusiveMinimum: 0, default: 16, description: "Text size of the web UI in pixels." } as JsonSchema,
      docker_url: text("", "Docker API the shell's docker commands use. Empty = $DOCKER_HOST."),
      docker_hub_user: text("", "Docker Hub user name for the image check."),
      docker_hub_token: secret("Docker Hub access token of that user. Kept secret."),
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
      judge_base_url: { type: "string", default: "", description: "API base URL of the judge model. Empty = the main model's." },
      judge_api_key: secret("API key of the judge endpoint. Empty = the main model's key."),
      judge_model: { type: "string", default: "", description: "Model name of the judge. Empty = no judge: a benchmark cannot be started." },
      pass_score: int(80, "The score a category needs for a model to count as a fit for a role (0-100).", 1, 100),
    },
  },
  MainLLMSettings: {
    type: "object",
    description: "The big model: it answers chat questions and decides when to hand a sub-task to the worker model.",
    properties: {
      ...llmProperties("OpenAI-compatible API base URL. Empty = LLM not configured."),
      reads_images: { type: "boolean", default: false, description: "The model reads images. For servers that do not report it themselves; Ollama does." },
    },
  },
  WorkerLLMSettings: {
    type: "object",
    description: "A smaller, faster model for sub-tasks the main model hands off.",
    properties: llmProperties("OpenAI-compatible API base URL. Empty = the main model's endpoint and API key."),
  },
  DecisionLLMSettings: {
    type: "object",
    description: "A small, fast model for the short internal calls that answer yes/no or pick one. Empty model = the worker model makes them.",
    properties: llmProperties("OpenAI-compatible API base URL. Empty = the worker model's endpoint and API key."),
  },
  JobsSettings: {
    type: "object",
    description: "Scheduled checks by the language model.",
    properties: {
      max_concurrent_runs: int(1, "How many job runs may use the models at the same time.", 1, 8),
      max_steps: int(12, "Most tool-use rounds of one job run: the only thing that ends a job that keeps working without finishing.", 1, 60),
    },
  },
  ChatSettings: {
    type: "object",
    properties: {
      command_timeout: duration("5m", "How long one shell command may run."),
    },
  },
  StorageSettings: {
    type: "object",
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
      ["llm", "MainLLMSettings"],
      ["worker", "WorkerLLMSettings"],
      ["decision", "DecisionLLMSettings"],
      ["chat", "ChatSettings"],
      ["jobs", "JobsSettings"],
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
  // (the main model's own switch: the generated Settings type has no reads_images until api-types.ts is regenerated)
  (doc.values.llm as JsonObject).reads_images = false;
  change?.(doc);
  return doc;
}

/** What a model that is not an Ollama one answers: nothing to show. */
export const modelInfoUnavailable: ModelInfo = {
  available: false,
  parameters: {},
  capabilities: [],
  context_length: null,
  backend: null,
  served_model: "test-main",
  loaded_context: null,
  variant: false,
  context_window: 200000,
  context_source: "assumed",
};

/** What an Ollama model reports about itself, with the context its backend has loaded. */
export const modelInfoOllama: ModelInfo = {
  available: true,
  parameters: { temperature: 0.7, top_k: 20, top_p: 0.9 },
  capabilities: ["completion", "tools", "thinking"],
  context_length: 32768,
  backend: "ollama",
  served_model: "test-main",
  loaded_context: 8192,
  variant: false,
  context_window: 8192,
  context_source: "loaded",
};

/** Ollama with a context size set: the requests go to the variant, which has the context loaded. */
export const modelInfoOllamaVariant: ModelInfo = { ...modelInfoOllama, served_model: "test-main-asm", variant: true, context_source: "typed" };

/** An Ollama model that no request has loaded: only its trained maximum is known, so runs assume a window. */
export const modelInfoOllamaIdle: ModelInfo = { ...modelInfoOllama, loaded_context: null, context_window: 200000, context_source: "assumed" };

/** A llama-server endpoint: it reports no model details, only the context it was launched with. */
export const modelInfoLlamaServer: ModelInfo = {
  ...modelInfoUnavailable,
  backend: "llama-server",
  loaded_context: 16384,
  context_window: 16384,
  context_source: "loaded",
};

export const llmTestOk: LlmTestResult = {
  ok: true,
  reply: "pong",
  latency_s: 0.42,
  tool_call: true,
  model_listed: true,
  models: null,
  structured_output: { ok: true, text: "Structured answer OK." },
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
