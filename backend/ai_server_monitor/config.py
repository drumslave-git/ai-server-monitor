"""Configuration.

Two layers:

* `Bootstrap` — the few things the container needs before it can even start (data
  directory, port, where the host root is mounted). Read from `ASM_*` environment
  variables; the image defaults are right for the standard compose file, so normally
  nothing needs setting.
* `Settings` — everything else. Stored in the database and edited in the web UI
  (Settings page / `PUT /api/settings`), applied live. Field docstrings become the help
  text in the UI.
"""

from __future__ import annotations

import copy
import re
from datetime import timedelta
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    PlainSerializer,
    SecretStr,
    SerializationInfo,
    StringConstraints,
    WithJsonSchema,
    field_validator,
    model_validator,
)
from pydantic.json_schema import GenerateJsonSchema
from pydantic_settings import BaseSettings, SettingsConfigDict

SECRET_MASK = "********"
"""What the API returns for a secret that is set. Sending it back means "unchanged"."""

# --------------------------------------------------------------------------- durations

_DURATION_PART = re.compile(r"(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)", re.IGNORECASE)
_UNIT_SECONDS = {"ms": 0.001, "s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
DURATION_PATTERN = r"^\s*(\d+(\.\d+)?\s*(ms|s|m|h|d|w)\s*)+$|^\s*\d+(\.\d+)?\s*$"


def parse_duration(value: Any) -> timedelta:
    """Parse '15s', '5m', '1h30m', '30d', plain seconds (int/float/'90'), or a timedelta."""
    if isinstance(value, timedelta):
        return value
    if isinstance(value, bool):
        raise ValueError("invalid duration: boolean")
    if isinstance(value, int | float):
        return timedelta(seconds=value)
    if not isinstance(value, str):
        raise ValueError(f"invalid duration: {value!r}")
    text = value.strip().replace(" ", "")
    if not text:
        raise ValueError("invalid duration: empty")
    try:
        return timedelta(seconds=float(text))
    except ValueError:
        pass
    pos, total = 0, 0.0
    for match in _DURATION_PART.finditer(text):
        if match.start() != pos:
            raise ValueError(f"invalid duration {value!r} (use e.g. 30s, 5m, 6h, 30d, 1h30m)")
        total += float(match.group(1)) * _UNIT_SECONDS[match.group(2).lower()]
        pos = match.end()
    if pos != len(text):
        raise ValueError(f"invalid duration {value!r} (use e.g. 30s, 5m, 6h, 30d, 1h30m)")
    return timedelta(seconds=total)


def format_duration(value: timedelta) -> str:
    """Inverse of parse_duration: 300s -> '5m', 5400s -> '1h30m', 0.5s -> '500ms'."""
    ms = round(value.total_seconds() * 1000)
    if ms == 0:
        return "0s"
    parts: list[str] = []
    for unit, size in (("d", 86_400_000), ("h", 3_600_000), ("m", 60_000), ("s", 1000)):
        if ms >= size:
            count, ms = divmod(ms, size)
            parts.append(f"{count}{unit}")
    if ms:
        parts.append(f"{ms}ms")
    return "".join(parts)


Duration = Annotated[
    timedelta,
    BeforeValidator(parse_duration),
    PlainSerializer(format_duration, return_type=str, when_used="json"),
    WithJsonSchema(
        {
            "type": "string",
            "format": "duration",
            "pattern": DURATION_PATTERN,
            "examples": ["30s", "5m", "6h", "30d"],
        }
    ),
]


def _serialize_secret(value: SecretStr, info: SerializationInfo) -> str:
    raw = value.get_secret_value()
    if (info.context or {}).get("reveal_secrets"):
        return raw
    return SECRET_MASK if raw else ""


Secret = Annotated[
    SecretStr,
    PlainSerializer(_serialize_secret, return_type=str, when_used="json"),
    WithJsonSchema({"type": "string", "format": "password", "writeOnly": True}),
]

HttpUrl = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^https?://\S+$")]
OptionalHttpUrl = Annotated[
    str, StringConstraints(strip_whitespace=True, pattern=r"^(https?://\S+)?$")
]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]

# --------------------------------------------------------------------------- bootstrap


class Bootstrap(BaseSettings):
    """Startup parameters from the environment (ASM_DATA_DIR, ASM_PORT, ...)."""

    model_config = SettingsConfigDict(env_prefix="ASM_", extra="ignore")

    data_dir: Path = Path("/data")
    host: str = "0.0.0.0"
    port: int = 8080
    host_root: Path = Path("/host")
    """Where the host's / is mounted read-only. Falls back to / when it doesn't exist."""
    static_dir: Path | None = None
    """Built web UI to serve at /. Set in the image."""

    @property
    def db_path(self) -> Path:
        return self.data_dir / "monitor.db"


# --------------------------------------------------------------------------- settings


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", use_attribute_docstrings=True)


class GeneralSettings(_Model):
    """The service itself: its log, language, time zone and text size, and your standing
    instructions for the model."""

    log_level: Literal["debug", "info", "warning", "error"] = "info"
    """Log verbosity of the service."""
    language: str = "en"
    """Language of chat answers and Telegram messages."""
    root_font_size: float = Field(default=16, gt=0)
    """Text size of the web UI in pixels: the root font size every text of the page is sized from
    (the big headings too). Applies on every device that opens the UI."""
    docker_url: str = ""
    """Docker API the shell's `docker` commands use, e.g. tcp://docker-proxy:2375 or
    unix:///var/run/docker.sock. Empty = $DOCKER_HOST (set by the compose file), else the local
    socket."""
    timezone: str = ""
    """Time zone of cron schedules, e.g. Europe/Berlin. Empty = the host's own time zone (its
    /etc/timezone or /etc/localtime), UTC when that cannot be read."""
    instructions: str = Field("", json_schema_extra={"format": "multiline"})
    """Your standing instructions for the model, in your own words: how this server is run, what
    matters to you, how answers should look. Added after the built-in instructions of the chat,
    its worker and summaries. Empty = nothing is added."""

    @field_validator("timezone")
    @classmethod
    def _known_timezone(cls, value: str) -> str:
        value = value.strip()
        if value:
            try:
                ZoneInfo(value)
            except (ZoneInfoNotFoundError, ValueError) as exc:
                raise ValueError(f"unknown time zone {value!r}") from exc
        return value


class ApprovalsSettings(_Model):
    """Actions waiting for your decision (the Approvals page, Telegram buttons)."""

    approval_ttl: Duration = timedelta(hours=24)
    """Pending approvals expire after this."""
    shell_changes: Literal["off", "approve", "auto"] = "approve"
    """Commands that change the host, which the chat proposes when you ask for a change
    (restart a container, delete files): approve = each one waits for your approval (here or
    in Telegram) and the chat continues with the result; auto = they run without asking;
    off = the chat cannot change anything. They run as root on the host, which needs
    `cap_add: [SYS_ADMIN, SYS_PTRACE]` in compose.yaml (commented out in the example);
    without it the chat only reads, and the status says so."""


ReasoningEffort = Literal["auto", "none", "low", "medium", "high"]
StructuredOutput = Literal["json_schema", "tool_call"]


class ServerModel(_Model):
    """One model of an LLM server, as the app uses it."""

    name: Name
    """Model name as the server lists it (GET /v1/models), e.g. qwen2.5:14b."""
    context_size: int | None = Field(default=None, gt=0)
    """The model's context window in tokens, as configured on the server (Ollama:
    OLLAMA_CONTEXT_LENGTH or the model's num_ctx; llama-server: -c). The app never reads it from
    the server: it sizes compaction, tool results and Explain with it. A model without it cannot
    be picked for a role."""
    reads_images: bool = False
    """Tick it if the model reads images (a vision model); the chat then takes image attachments
    when it is the main model. The app does not ask the server."""
    structured_output: StructuredOutput = "json_schema"
    """How the short helper calls get their structured answer from this model: picking the MCP
    domains a chat question needs, marking the commands of an answer read-only or write, sorting
    MCP tools into domains and the benchmark judge's ratings. json_schema = the request carries
    the JSON schema (response_format) and the server holds the model to it; tool_call = the
    model is asked to call a final_result tool, which small models sometimes skip by answering in
    prose. Pick tool_call if the server rejects response_format (the Test connection button says
    so). Chat answers and job runs are not affected."""


class LLMServer(_Model):
    """One OpenAI-compatible server the models run on: a local Ollama or llama-server, or a
    cloud API (OpenAI, Anthropic, OpenRouter) through its /v1 endpoint."""

    name: Name
    """A short name of your choice, unique among the servers; the roles pick a server by it."""
    base_url: HttpUrl
    """OpenAI-compatible API base URL, e.g. http://ollama:11434/v1, http://llama:8080/v1,
    https://api.anthropic.com/v1, https://openrouter.ai/api/v1."""
    api_key: Secret = SecretStr("")
    """API key, if the server needs one."""
    timeout: Duration = timedelta(minutes=3)
    """Per-request timeout. Local models on CPU can be slow."""
    max_retries: int = Field(default=2, ge=0, le=10)
    """How many times a failed model request is retried before giving up: no answer, a
    timeout, a temporary error of the server (HTTP 408, 409, 429, 5xx), or an answer that
    breaks off part-way. A tool call the model asked for is never run again because of it. When
    the chat's own answer breaks off after its first words are shown, the chat drops them and
    the answer starts again."""
    pause_during_benchmarks: bool = False
    """Pause the app's own use of the language model while a benchmark runs on this server, so
    the measurements have the server to themselves. On for your own GPU servers, off for cloud
    APIs."""
    models: list[ServerModel] = Field(default_factory=list)
    """The models of this server the app uses, with their context size. The server's own list
    (GET /v1/models) is shown next to them; type a context size to add one."""

    @model_validator(mode="after")
    def _unique_models(self) -> LLMServer:
        names = [m.name for m in self.models]
        dupes = sorted({n for n in names if names.count(n) > 1})
        if dupes:
            raise ValueError(f"duplicate models: {', '.join(dupes)}")
        return self

    def model(self, name: str) -> ServerModel | None:
        return next((m for m in self.models if m.name == name), None)


class ServersSettings(_Model):
    """The OpenAI-compatible servers the language models run on, each with the models the app
    uses. The main, worker and decision models and the benchmark judge pick a server and one of
    its models."""

    servers: list[LLMServer] = Field(default_factory=list, json_schema_extra={"test": "llm_server"})
    """Each server: its URL and key, and its models with their context size."""

    @model_validator(mode="after")
    def _unique_names(self) -> ServersSettings:
        names = [s.name.lower() for s in self.servers]
        dupes = sorted({n for n in names if names.count(n) > 1})
        if dupes:
            raise ValueError(f"duplicate server names: {', '.join(dupes)}")
        return self

    def server(self, name: str) -> LLMServer | None:
        return next((s for s in self.servers if s.name == name), None)


class _RoleTuning(_Model):
    """What a role sets for its model, whichever server and model it picks."""

    max_output_tokens: int = Field(default=16384, ge=64)
    """Maximum tokens per answer, counting a thinking model's reasoning too. Too low and
    a model that thinks long runs out before it writes the answer (shown as an error)."""
    reasoning_effort: ReasoningEffort = "auto"
    """How much a thinking model reasons before answering chat questions, sent as the API's
    reasoning_effort (left out from then on if the endpoint rejects it). auto = not sent, the
    model decides; none = no thinking (fast, shallower); low / medium / high = as the model
    supports. Short helper calls (chat titles, tests) always ask for none."""
    temperature: Annotated[float, Field(ge=0, le=2)] | Literal["auto"] = "auto"
    """Randomness of answers: 0 is the most predictable, higher is more varied. auto = not sent,
    so the model's own default applies."""
    top_p: Annotated[float, Field(gt=0, le=1)] | Literal["auto"] = "auto"
    """Nucleus sampling: only the most likely words that together cover this share of the
    probability are considered. auto = not sent, the model's own default applies."""
    top_k: Annotated[int, Field(ge=0)] | Literal["auto"] = "auto"
    """Only the this-many most likely words are considered at each step (0 = no limit). auto =
    not sent, the model's own default applies. Sent as `top_k` in the request body; a `top_k`
    written by hand in Extra body wins over this field. Not every endpoint honours it."""
    no_progress_minutes: int = Field(default=10, gt=0)
    """How long a run may stay silent - no text, no thinking, no tool call and no tool result -
    before it is stopped, however far it has come (there is no step or time limit besides it, and
    the Stop button). A model still reading a long prompt counts as silent, and so does a tool
    that runs this long without a result."""
    extra_body: dict[str, Any] = Field(default_factory=dict)
    """Extra provider-specific request fields (JSON), passed through verbatim."""


class LLMSettings(_RoleTuning):
    """One model as the app calls it: the role's own settings joined with its server's (URL,
    key, timeout, retries) and its model's (context size, images, structured output). Built
    from the settings by `Settings.llm_config`; not stored itself."""

    server: str = ""
    """Name of the server the model runs on."""
    base_url: OptionalHttpUrl = ""
    """OpenAI-compatible API base URL. Empty = LLM not configured."""
    api_key: Secret = SecretStr("")
    model: str = ""
    """Model name as the server knows it."""
    context_size: int | None = Field(default=None, gt=0)
    reads_images: bool = False
    structured_output: StructuredOutput = "json_schema"
    timeout: Duration = timedelta(minutes=3)
    max_retries: int = Field(default=2, ge=0, le=10)

    @property
    def configured(self) -> bool:
        return bool(self.base_url.strip() and self.model.strip())


class ModelRole(_RoleTuning):
    """A role's pick of server and model, with its own tuning."""

    server: str = ""
    """The server the model runs on, from Settings → LLM servers."""
    model: str = ""
    """The model, one of the server's models with a context size."""


class MainLLMSettings(ModelRole):
    """The big model: it answers chat questions and decides when to hand a sub-task to the
    worker model. It must support native tool calling (OpenAI `tools`)."""

    server: str = ""
    """The server the model runs on, from Settings → LLM servers. Empty = LLM not configured."""


class WorkerLLMSettings(ModelRole):
    """A smaller, faster model for sub-tasks the main model hands off (looking through the
    host with the shell)."""

    enabled: bool = False
    """Use the worker model. Off = the main model does the sub-tasks; the other fields here are
    kept and used once you switch it on."""
    server: str = ""
    """The server the worker model runs on, from Settings → LLM servers. Empty = the main model's
    server."""
    model: str = ""
    """The worker model, one of that server's models; it needs a context size when the worker is
    on. Empty = the main model does the sub-tasks."""


class DecisionLLMSettings(ModelRole):
    """A small, fast model for the short internal calls that answer yes/no or pick one: which
    MCP domains a request needs, whether a command is read-only or write, and sorting MCP tools
    into domains. It does not answer chat questions, ask you anything or file changes."""

    enabled: bool = False
    """Use the decision model. Off = the worker model makes these calls (the main model when the
    worker model is off); the other fields here are kept and used once you switch it on."""
    server: str = ""
    """The server the decision model runs on, from Settings → LLM servers. Empty = the worker
    model's server when the worker model is on, else the main model's server."""
    model: str = ""
    """The decision model, one of that server's models (it needs no context size). Empty = the
    worker model makes these calls (the main model when the worker model is off)."""


class JobsSettings(_Model):
    """Summaries: the language model's write-ups over the runs of the checks (Health, Daily).
    The checks themselves are scripts, run without the model; they are on the Jobs page."""

    max_concurrent_runs: int = Field(default=1, ge=1, le=8)
    """How many summary runs may use the models at the same time. 1 suits one local GPU: runs
    that come due together wait for each other. Check runs are scripts and are not limited by
    this."""
    max_steps: int = Field(default=12, ge=1, le=60)
    """Most tool-use rounds of one summary run: the only thing that ends a run that keeps
    working without ever finishing (a run that goes silent is stopped by the model's
    no-progress limit). Past it the model gets no more tools and must answer with what it has."""


class ChatSettings(_Model):
    """The chat page: how the shell commands the model runs for you behave."""

    command_timeout: Duration = timedelta(minutes=5)
    """How long one shell command may run when the model does not ask for longer (it may ask
    for up to its model's no-progress limit, e.g. for a disk walk)."""


class StorageSettings(_Model):
    """How long the monitor keeps chat messages and job runs, and how often it deletes what is
    older."""

    retention: Duration = timedelta(days=30)
    """How long chat messages and job runs are kept. The action log is permanent."""
    prune_interval: Duration = timedelta(hours=1)
    """How often old data is deleted."""


class LogsSettings(_Model):
    """The Logs page: what is kept of every request to the language model, and of the app's own
    log."""

    llm_trace: bool = True
    """Record every request to the language model: what was sent, what came back, how long it
    took. Shown on the Logs page. Off = new calls are not recorded."""
    store_bodies: bool = True
    """Keep the full text of prompts, tool definitions, answers and reasoning. Off = only the
    numbers are kept (timings, token counts, status), and the page cannot show what was sent.
    Passwords, API keys and tokens are removed from stored text either way."""
    retention: Duration = timedelta(days=7)
    """How long recorded calls and saved warnings stay."""
    max_total_mb: int = Field(default=200, ge=10, le=10_000)
    """Upper limit for the recorded calls on disk; the oldest go first when it is exceeded."""
    keep_app_log: bool = True
    """Save warnings and errors of the app log in the database so they survive a restart.
    The Logs page always shows the newest few thousand lines since the last start."""


class TelegramSettings(_Model):
    """The bot for chatting with the monitor. Which job and summary results it sends, and when,
    is set per summary and job on the Jobs page (notify)."""

    enabled: bool = False
    """Turn the Telegram bot on (needs a bot token and at least one allowed chat id)."""
    token: Secret = SecretStr("")
    """Bot token from @BotFather."""
    allowed_chat_ids: list[int] = Field(default_factory=list)
    """Only these chats may talk to the bot. Don't know a chat id? Send /id to the bot: it
    answers in any chat."""
    new_session_after: Duration = timedelta(hours=6)
    """Start a fresh chat after this long without a message in a Telegram chat (the old one
    stays in the Chat list on the web page). 0 = never: one chat until you send /new."""
    api_url: OptionalHttpUrl = ""
    """Bot API server. Empty = https://api.telegram.org."""
    web_url: OptionalHttpUrl = ""
    """Address of this web UI as you open it, e.g. https://monitor.example.com. Approval and
    proposal messages get a "Review" button that opens them there. Empty = no button."""


class OutputsSettings(_Model):
    telegram: TelegramSettings = Field(
        default=TelegramSettings(),
        json_schema_extra={"test": "telegram", "test_modes": {"send": "Send test message"}},
    )


# --------------------------------------------------------------------------- mcp

McpTransport = Literal["auto", "streamable_http", "sse"]
McpAuth = Literal["token", "oauth"]
Policy = Literal["suggest", "approve", "auto"]
ToolPolicy = Literal["inherit", "suggest", "approve", "auto"]
ToolKindSetting = Literal["auto", "read", "write"]

ServerName = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9-]{0,23}$")]
"""Used in tool names (`<server>__<tool>`), so: letters, digits and '-', no underscores."""


def pattern_problem(err: Any) -> str:
    """Plain words for a `string_pattern_mismatch` of a pydantic error (needs its input):
    a server name and a URL have different rules."""
    field = next((p for p in reversed(err["loc"]) if isinstance(p, str)), "")
    if field == "name":
        if not str(err.get("input") or "").strip():
            return "is required"
        return "may only use letters, digits and '-' (up to 24, starting with a letter or digit)"
    return "must start with http:// or https://"


class McpHeader(_Model):
    name: Name
    """Header name, e.g. X-Api-Key."""
    value: Secret
    """Header value (kept secret, like the token)."""


class McpToolOverride(_Model):
    name: Name
    """Tool name as the server calls it."""
    policy: ToolPolicy = "inherit"
    """inherit = the server's default policy; suggest / approve / auto as for the server (only
    used for tools that change things)."""
    kind: ToolKindSetting = "auto"
    """auto = read-only only if the server says so; read / write = your own call. A tool
    treated as read runs immediately; a write goes through the action policy."""


class McpServerSettings(_Model):
    name: ServerName
    """Short name shown in chat and in tool names, e.g. home-assistant."""
    enabled: bool = True
    """Off = never connected, its tools are not offered."""
    url: HttpUrl
    """MCP endpoint, e.g. http://homeassistant.local:8123/mcp_server/sse or
    https://grafana.example/mcp. Remote servers only (Streamable HTTP or the older HTTP+SSE);
    servers that run as a local program (stdio) are not supported."""
    transport: McpTransport = "auto"
    """auto = chosen by the URL: a path ending in /sse is the older HTTP+SSE, anything else
    Streamable HTTP (nothing is tried first)."""
    auth: McpAuth = "token"
    """token = the bearer token and the headers below (none if both are empty); oauth = sign in
    at the server: save, then press Connect on this server (the token is not used). For OAuth
    the server fetches this app's client document at `/oauth/mcp/client.json` itself, so a login
    proxy in front of the app must let `/oauth/mcp/client.json` through without a login."""
    token: Secret = SecretStr("")
    """Bearer token sent as `Authorization: Bearer ...`, if the server needs one."""
    headers: list[McpHeader] = Field(default_factory=list)
    """Extra HTTP headers (for servers that want an API key header instead of a token)."""
    timeout: Duration = timedelta(seconds=30)
    """Connect timeout and per-call timeout."""
    tool_filter: list[str] = Field(default_factory=list)
    """The tools the agents may use. Empty = none: pick them after pressing Load tools."""
    default_policy: Policy = "approve"
    """For tools that change things: suggest = only record the request; approve = ask you
    first (UI / Telegram); auto = just do it. Read-only tools always run."""
    tool_overrides: list[McpToolOverride] = Field(default_factory=list)
    """Per-tool exceptions to the policy or to the read-only detection."""

    @model_validator(mode="before")
    @classmethod
    def _policy_off_is_gone(cls, data: Any) -> Any:
        """Settings saved before 0.8 may say `off`: a server's `off` (writes never run) is now
        `suggest` (writes only recorded); a tool's `off` (not offered) is the tool unchosen."""
        if not isinstance(data, dict):
            return data
        if data.get("default_policy") == "off":
            data = {**data, "default_policy": "suggest"}
        overrides = data.get("tool_overrides")
        if isinstance(overrides, list):
            off = {
                o.get("name") for o in overrides if isinstance(o, dict) and o.get("policy") == "off"
            }
            if off:
                data = {
                    **data,
                    "tool_filter": [t for t in data.get("tool_filter") or [] if t not in off],
                    "tool_overrides": [
                        {**o, "policy": "inherit"}
                        if isinstance(o, dict) and o.get("name") in off
                        else o
                        for o in overrides
                    ],
                }
        return data

    @field_validator("tool_filter")
    @classmethod
    def _dedupe(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(v.strip() for v in value if v.strip()))

    @model_validator(mode="after")
    def _unique_overrides(self) -> McpServerSettings:
        names = [o.name for o in self.tool_overrides]
        dupes = sorted({n for n in names if names.count(n) > 1})
        if dupes:
            raise ValueError(f"duplicate tool overrides: {', '.join(dupes)}")
        return self

    def override(self, tool: str) -> McpToolOverride | None:
        return next((o for o in self.tool_overrides if o.name == tool), None)

    def policy_of(self, tool: str) -> Policy:
        """The policy that governs calls of `tool` that change things."""
        override = self.override(tool)
        if override is not None and override.policy != "inherit":
            return override.policy
        return self.default_policy

    def secret_values(self) -> list[str]:
        values = [
            self.token.get_secret_value(),
            *(h.value.get_secret_value() for h in self.headers),
        ]
        return [v.strip() for v in values if len(v.strip()) >= 6]


class McpSettings(_Model):
    """The MCP servers whose tools the chat and the summaries may use: how to reach each one and
    which of its tools are on."""

    servers: list[McpServerSettings] = Field(
        default_factory=list, json_schema_extra={"test": "mcp"}
    )
    """MCP servers whose tools the chat may use (tools only: prompts and resources of a
    server are not used)."""
    dry_run: bool = False
    """Pretend: record write calls in the action log but send nothing to the servers."""

    @model_validator(mode="after")
    def _unique_names(self) -> McpSettings:
        names = [s.name.lower() for s in self.servers]
        dupes = sorted({n for n in names if names.count(n) > 1})
        if dupes:
            raise ValueError(f"duplicate server names: {', '.join(dupes)}")
        return self

    def server(self, name: str) -> McpServerSettings | None:
        return next((s for s in self.servers if s.name == name), None)


SCRIPT_VARIABLE = re.compile(r"[A-Z][A-Z0-9_]*")
"""The name of a script's parameter or secret: an environment variable."""
SCRIPT_RESERVED = (
    "PATH",
    "HOME",
    "LANG",
    "TERM",
    "PAGER",
    "SYSTEMD_PAGER",
    "SYSTEMD_COLORS",
    "DOCKER_HOST",
)
"""The shell's own variables, which a script's parameter or secret may not be named."""


def script_variable_problem(name: str) -> str | None:
    """Why `name` cannot be a script parameter or secret (None = it can)."""
    if not SCRIPT_VARIABLE.fullmatch(name):
        return f"{name!r} must be upper case letters, digits and _, starting with a letter"
    if name.startswith("ASM_"):
        return f"{name!r} must not start with ASM_ (those are the monitor's own variables)"
    if name in SCRIPT_RESERVED:
        return f"{name!r} is one of the shell's own variables ({', '.join(SCRIPT_RESERVED)})"
    return None


class ScriptSecret(_Model):
    name: str
    """The name a script declares with "# secret NAME description"; it gets the value in the
    environment variable of that name. Upper case letters, digits and _, not starting with ASM_."""
    value: Secret
    """The secret. Kept secret: never shown again, never sent to the model, and removed from the
    output of every script run."""

    @field_validator("name")
    @classmethod
    def _variable_name(cls, value: str) -> str:
        value = value.strip()
        if problem := script_variable_problem(value):
            raise ValueError(problem)
        return value


class ScriptsSettings(_Model):
    """The scripts of checks: the secrets they may ask for and how long their runs are kept."""

    secrets: list[ScriptSecret] = Field(default_factory=list)
    """Secrets (API keys, tokens, passwords) that scripts can ask for by name. A script gets
    only the ones it declares with "# secret NAME", as environment variables, and never in a
    command line. Script output is scrubbed of them."""
    run_retention: Duration = timedelta(days=7)
    """How long the runs of checks (their output and performance data) are kept; older ones are
    deleted. Summary runs and their chunk summaries are kept as long as Data retention says."""

    @model_validator(mode="after")
    def _unique_secret_names(self) -> ScriptsSettings:
        names = [s.name for s in self.secrets]
        dupes = sorted({n for n in names if names.count(n) > 1})
        if dupes:
            raise ValueError(f"duplicate secret names: {', '.join(dupes)}")
        return self

    def secret_map(self) -> dict[str, str]:
        """Name → value of every secret that has a value."""
        return {s.name: v for s in self.secrets if (v := s.value.get_secret_value())}


class BenchmarkSettings(_Model):
    """The Benchmarks page: which model rates the answers, and when a model counts as a fit."""

    judge_server: str = ""
    """The server of the judge model, which rates the quality of the answers in the dialog
    scenarios, from Settings → LLM servers."""
    judge_model: str = ""
    """The judge model, one of its server's models. Empty = no judge: a benchmark cannot be
    started. Pick a model at least as capable as the ones it rates; it is called with the main
    model's sampling settings."""
    pass_score: int = Field(default=80, ge=1, le=100)
    """The score a category needs for a model to count as a fit for a role (0-100). A model
    fits as main, worker or change filing when every category the role needs reaches it."""


# ------------------------------------------------------------- 0.22.0: the server list

ROLE_SECTIONS = ("llm", "worker", "decision")
OLD_SERVER_FIELDS = ("base_url", "api_key", "timeout", "max_retries")
"""What each model section held of its server before 0.22.0 (now on the server)."""
OLD_MODEL_FIELDS = ("context_size", "reads_images", "structured_output")
"""What each model section held of its model before 0.22.0 (now on the server's model)."""
OLD_JUDGE_FIELDS = ("judge_base_url", "judge_api_key")


def has_old_llm_fields(data: dict[str, Any]) -> bool:
    """`data` (settings as JSON) still has a model section or the judge in the old shape."""
    old = OLD_SERVER_FIELDS + OLD_MODEL_FIELDS
    roles = (data.get(s) for s in ROLE_SECTIONS)
    if any(isinstance(r, dict) and any(k in r for k in old) for r in roles):
        return True
    bench = data.get("benchmark")
    return isinstance(bench, dict) and any(k in bench for k in OLD_JUDGE_FIELDS)


def _server_name(url: str, taken: set[str]) -> str:
    """The first label of the URL's host (strata.example.com → strata; an IP address whole),
    with -2, -3 ... when another server has it."""
    host = urlsplit(url).hostname or "server"
    is_ip = ":" in host or host.replace(".", "").isdigit()
    base = host if is_ip else host.split(".")[0]
    name, n = base, 1
    while name.lower() in taken:
        n += 1
        name = f"{base}-{n}"
    return name


def _text(node: dict[str, Any], key: str) -> str:
    value = node.get(key)
    return value.strip() if isinstance(value, str) else ""


def llm_roles_to_servers(data: dict[str, Any]) -> list[str]:
    """0.22.0: the main, worker and decision models and the benchmark judge each had their own
    URL, key and model; now they pick a server and a model from `servers`. In place: every
    distinct URL becomes a server (named after its host, with the key, timeout and retries of
    the first model on it), every model in use becomes one of its models (with its context
    size, image and structured-output settings), and each section names its server and model.
    An empty URL is the one it fell back to: the worker's the main model's, the decision
    model's the worker's, the judge's (and its key) the main model's. The servers are marked to
    pause the app during benchmarks, as every benchmark did before. Returns what was moved."""
    section = data.setdefault("servers", {})
    if not isinstance(section, dict):
        return []
    servers = section.setdefault("servers", [])
    if not isinstance(servers, list):
        return []
    taken = {str(s.get("name", "")).lower() for s in servers if isinstance(s, dict)}
    moved: list[str] = []

    def server_for(url: str, own: dict[str, Any], key: Any) -> dict[str, Any]:
        bare = url.rstrip("/")
        for server in servers:
            if isinstance(server, dict) and str(server.get("base_url", "")).rstrip("/") == bare:
                return server
        name = _server_name(url, taken)
        taken.add(name.lower())
        server = {"name": name, "base_url": url, "pause_during_benchmarks": True, "models": []}
        if key:
            server["api_key"] = key
        for field_name in ("timeout", "max_retries"):
            if field_name in own:
                server[field_name] = own[field_name]
        servers.append(server)
        return server

    def add_model(server: dict[str, Any], name: str, own: dict[str, Any]) -> None:
        models = server.setdefault("models", [])
        entry = next((m for m in models if isinstance(m, dict) and m.get("name") == name), None)
        if entry is None:
            entry = {"name": name}
            models.append(entry)
        for field_name in OLD_MODEL_FIELDS:
            if own.get(field_name) is not None and entry.get(field_name) in (None, False):
                entry[field_name] = own[field_name]

    main_old = data.get("llm") if isinstance(data.get("llm"), dict) else {}
    main_structured = main_old.get("structured_output")
    # (url, key) each section ends up on: its own, else what it fell back to
    reach: dict[str, tuple[str, Any]] = {}
    fallback = {"llm": None, "worker": "llm", "decision": "worker"}
    for name in ROLE_SECTIONS:
        own = data.get(name)
        if not isinstance(own, dict) or not any(
            k in own for k in OLD_SERVER_FIELDS + OLD_MODEL_FIELDS
        ):
            continue
        url, key = _text(own, "base_url"), own.get("api_key")
        parent = fallback[name]
        if not url and parent in reach:
            url, key = reach[parent]
        reach[name] = (url, key)
        model = _text(own, "model")
        if url and (model or _text(own, "base_url")):
            server = server_for(url, own, key)
            own["server"] = server["name"]
            if model:
                add_model(server, model, own)
            moved.append(f"{name}: {server['name']} / {model or '(no model)'}")
        for field_name in OLD_SERVER_FIELDS + OLD_MODEL_FIELDS:
            own.pop(field_name, None)

    bench = data.get("benchmark")
    if isinstance(bench, dict) and any(k in bench for k in OLD_JUDGE_FIELDS):
        main_url, main_key = reach.get("llm", ("", None))
        url = _text(bench, "judge_base_url") or main_url
        key = bench.get("judge_api_key") or main_key
        model = _text(bench, "judge_model")
        if url and model:
            server = server_for(url, {}, key)
            # the judge was called with the main model's structured-output setting
            add_model(server, model, {"structured_output": main_structured})
            bench["judge_server"] = server["name"]
            moved.append(f"benchmark judge: {server['name']} / {model}")
        for field_name in OLD_JUDGE_FIELDS:
            bench.pop(field_name, None)
    return moved


class Settings(_Model):
    """Everything configurable from the web UI."""

    general: GeneralSettings = GeneralSettings()
    servers: ServersSettings = ServersSettings()
    llm: MainLLMSettings = MainLLMSettings()
    worker: WorkerLLMSettings = WorkerLLMSettings()
    decision: DecisionLLMSettings = DecisionLLMSettings()
    chat: ChatSettings = ChatSettings()
    jobs: JobsSettings = JobsSettings()
    storage: StorageSettings = StorageSettings()
    logs: LogsSettings = LogsSettings()
    outputs: OutputsSettings = OutputsSettings()
    mcp: McpSettings = McpSettings()
    approvals: ApprovalsSettings = ApprovalsSettings()
    benchmark: BenchmarkSettings = BenchmarkSettings()
    scripts: ScriptsSettings = ScriptsSettings()

    @model_validator(mode="before")
    @classmethod
    def _old_llm_sections(cls, value: Any) -> Any:
        """Settings written before the server list (each model with its own URL and key) are
        taken in the new shape: see `llm_roles_to_servers`."""
        if isinstance(value, dict) and has_old_llm_fields(value):
            value = copy.deepcopy(value)
            llm_roles_to_servers(value)
        return value

    def resolve(self, tuning: _RoleTuning, server_name: str, model: str) -> LLMSettings:
        """`model` of the server named `server_name` as the app calls it, with `tuning` (a
        role's sampling, output and timing settings). A server not in the list gives a model
        without URL (not configured); a model not in the server's list one without its context
        size and flags."""
        data = tuning.model_dump(include=set(_RoleTuning.model_fields))
        data["model"] = model
        server = self.servers.server(server_name)
        if server is not None:
            data.update(
                server=server.name,
                base_url=server.base_url,
                api_key=server.api_key,
                timeout=server.timeout,
                max_retries=server.max_retries,
            )
            entry = server.model(model)
            if entry is not None:
                data.update(
                    context_size=entry.context_size,
                    reads_images=entry.reads_images,
                    structured_output=entry.structured_output,
                )
        return LLMSettings.model_validate(data)

    def llm_config(self, role: ModelRole) -> LLMSettings:
        """The role's own pick (server and model) as the app calls it. For the worker and
        decision models as the agents use them (with the fallback when they are off), see
        `agent.models.worker_config` / `decision_config`."""
        return self.resolve(role, role.server, role.model)

    def server_by_url(self, base_url: str) -> LLMServer | None:
        """The server with this base URL (a trailing / aside)."""
        url = base_url.strip().rstrip("/")
        return next((s for s in self.servers.servers if s.base_url.rstrip("/") == url), None)

    @classmethod
    def for_model(cls, cfg: LLMSettings) -> Settings:
        """Defaults everywhere, with `cfg` as the main model, alone on its server, and no worker
        or decision model of its own: the connection test, the benchmark's scratch apps and its
        judge."""
        name = cfg.server or "model"
        server = LLMServer(
            name=name,
            base_url=cfg.base_url,
            api_key=cfg.api_key,
            timeout=cfg.timeout,
            max_retries=cfg.max_retries,
            models=[
                ServerModel(
                    name=cfg.model,
                    context_size=cfg.context_size,
                    reads_images=cfg.reads_images,
                    structured_output=cfg.structured_output,
                )
            ],
        )
        tuning = cfg.model_dump(include=set(_RoleTuning.model_fields))
        return cls(
            servers=ServersSettings(servers=[server]),
            llm=MainLLMSettings(server=name, model=cfg.model, **tuning),
        )

    def public_dict(self) -> dict[str, Any]:
        """JSON for the API: secrets masked."""
        return self.model_dump(mode="json")

    def storage_dict(self) -> dict[str, Any]:
        """JSON for the database: secrets in clear text."""
        return self.model_dump(mode="json", context={"reveal_secrets": True})


class _SettingsSchema(GenerateJsonSchema):
    """Encode schema defaults the way the API encodes values ('5m', not 'PT5M')."""

    def encode_default(self, dft: Any) -> Any:
        if isinstance(dft, timedelta):
            return format_duration(dft)
        if isinstance(dft, BaseModel):
            return dft.model_dump(mode="json")
        return super().encode_default(dft)


def settings_json_schema() -> dict[str, Any]:
    return Settings.model_json_schema(schema_generator=_SettingsSchema)
