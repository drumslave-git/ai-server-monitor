"""What a rule is made of, and what its firings record.

Conditions read one run of the rule's check; all of them must hold (an empty list holds for
every run). Actions run in order when they do. The texts of the Telegram, host command and
MCP actions may name parts of the run as placeholders (`PLACEHOLDER`); other text in braces
(a shell's `${VAR}` and `${output}`, awk's `{print $1}`, a jq filter) stays as written. A jq
object such as `{output}` is a placeholder too: a command that needs it reads the run from
stdin or `$ASM_*` instead.

Lengths: a rule's name is the action log's `title` of its host command and MCP call, so it has
their limit (200, `actions/host_command.py` `HostCommandArgs.title`); a host command has that
action's limit (4000, `HostCommandArgs.command`), counted on the command as it runs (with the
references its placeholders become). Nothing else has a length limit of its own.
"""

from __future__ import annotations

import re
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

RunStatus = Literal["ok", "warn", "crit", "error"]
Compare = Literal["<", "<=", "=", "!=", ">=", ">"]

PLACEHOLDER = re.compile(r"(?<!\$)\{(check|status|summary|findings|output|perf\.[^{}]+)\}")
"""`{check}` the check's slug, `{status}`, `{summary}` the status text, `{findings}` one line
per finding, `{output}` the whole output, `{perf.<label>}` that performance value. After a
`$` they are the shell's (`${output}`) and stay."""


class RuleError(Exception):
    """A rule cannot be saved as given (the API answers 409 / 422)."""


class _Part(BaseModel):
    model_config = ConfigDict(extra="forbid")


class StatusCondition(_Part):
    """The run's status is one of `statuses`."""

    kind: Literal["status"]
    statuses: list[RunStatus] = Field(min_length=1)


class PerfCondition(_Part):
    """The run's performance value `label` compared with `value`. False when the run has no
    such value, or it is not a number (`U`)."""

    kind: Literal["perf"]
    label: str = Field(min_length=1)
    op: Compare
    value: float = Field(allow_inf_nan=False)


class TextCondition(_Part):
    """The run's status text, output or findings (title, detail and evidence) contain, or do
    not contain, `text`; case is ignored."""

    kind: Literal["text"]
    source: Literal["summary", "output", "findings"]
    op: Literal["contains", "not_contains"]
    text: str = Field(min_length=1)


Condition = Annotated[StatusCondition | PerfCondition | TextCondition, Field(discriminator="kind")]


class TelegramAction(_Part):
    """A message to every allowed Telegram chat, as plain text. The bot's send splits a
    message longer than Telegram's 4096 characters into several."""

    kind: Literal["telegram"]
    text: str = Field(min_length=1)


class PauseLlmAction(_Part):
    """Turn the "pause LLM" switch on (nothing happens when it is on)."""

    kind: Literal["pause_llm"]


class ResumeLlmAction(_Part):
    """Turn the "pause LLM" switch off (refused while a benchmark holds it)."""

    kind: Literal["resume_llm"]


class HostCommandAction(_Part):
    """A command on the host (the `host_command` action). A placeholder is not written into the
    command: it becomes a reference to an environment variable that holds the value
    (`"${ASM_SUMMARY}"`; `ASM_CHECK`, `ASM_STATUS`, `ASM_SUMMARY`, `ASM_FINDINGS`, `ASM_OUTPUT`,
    `ASM_PERF_<n>`), so the shell that reads the command never runs a value as code (a command
    that hands it to another shell, `ssh`, `bash -c`, `eval`, or reads it in arithmetic,
    `$(( ))`, `[[ -eq ]]`, does). The command also gets `ASM_RULE`,
    `ASM_RUN` in its environment and the whole run as one JSON document on stdin."""

    kind: Literal["host_command"]
    command: str = Field(min_length=1, max_length=4000)


class McpCallAction(_Part):
    """A call of an MCP tool (the `mcp_call` action). Placeholders are filled in the string
    values of `arguments`."""

    kind: Literal["mcp_call"]
    server: str = Field(min_length=1)
    tool: str = Field(min_length=1)
    arguments: dict[str, Any] = Field(default_factory=dict)


Action = Annotated[
    TelegramAction | PauseLlmAction | ResumeLlmAction | HostCommandAction | McpCallAction,
    Field(discriminator="kind"),
]


class RuleCreate(_Part):
    name: str = Field(min_length=1, max_length=200)
    enabled: bool = True
    check_slug: str = Field(min_length=1)
    conditions: list[Condition] = Field(default_factory=list)
    """All must hold (none: every run)."""
    actions: list[Action] = Field(min_length=1)


class RuleUpdate(_Part):
    """The fields to change; the others stay."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    enabled: bool | None = None
    check_slug: str | None = Field(default=None, min_length=1)
    conditions: list[Condition] | None = None
    actions: list[Action] | None = Field(default=None, min_length=1)


ResultStatus = Literal["pending", "ok", "failed", "dry_run", "suggested", "skipped", "interrupted"]


class ActionResult(BaseModel):
    kind: str
    status: ResultStatus
    """pending: not run yet; dry_run / suggested: what the action service did with it (dry run
    on, policy "suggest"); skipped: not run, the rule was switched off while its firing ran;
    interrupted: the service stopped."""
    detail: str = ""
    action_id: int | None = None
    """The row in the action log (host command, MCP call)."""


class Firing(BaseModel):
    id: int
    rule_id: int
    rule_name: str
    check_slug: str
    run_id: int
    ts: float
    finished: float | None = None
    status: Literal["running", "ok", "failed"]
    """running: its actions are still running; failed: one of them failed or was
    interrupted."""
    results: list[ActionResult]


class Rule(BaseModel):
    id: int
    name: str
    enabled: bool
    check_slug: str
    conditions: list[Condition]
    actions: list[Action]
    created: float
    updated: float
    last_firing: Firing | None = None


class RuleList(BaseModel):
    rules: list[Rule]


class FiringList(BaseModel):
    firings: list[Firing]


class RuleTest(_Part):
    """A rule as the editor holds it, tested against one stored run (nothing runs)."""

    check_slug: str = Field(min_length=1)
    conditions: list[Condition] = Field(default_factory=list)
    actions: list[Action] = Field(default_factory=list)
    run_id: int | None = None
    """The run to test against; None: the check's last run as its page shows it (the newest
    finished one; one a stop interrupted only when the check has no other)."""


class ConditionResult(BaseModel):
    holds: bool
    detail: str
    """What the run had, e.g. "battery = 45"."""


class ActionPreview(BaseModel):
    kind: str
    text: str | None = None
    """The message, command or arguments (JSON) with the placeholders filled."""
    error: str | None = None
    """Why it would fail with this run (a missing performance value)."""


class SampleRun(BaseModel):
    id: int
    status: str
    started: float
    summary: str | None = None


class RuleTestResult(BaseModel):
    run: SampleRun | None
    """None: the check has no finished run yet."""
    matches: bool
    conditions: list[ConditionResult]
    actions: list[ActionPreview]
