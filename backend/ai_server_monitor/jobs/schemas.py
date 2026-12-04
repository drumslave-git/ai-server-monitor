"""Request and response shapes of the jobs API (also used by the chat's job tools)."""

from __future__ import annotations

from typing import Any, Literal

from apscheduler.triggers.cron import CronTrigger
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

SLUG_PATTERN = r"^[a-z0-9][a-z0-9_-]*(:[a-z0-9][a-z0-9_-]*)*$"
"""Lowercase letters, digits, - and _, parts joined by ':' (docker:status); 2-40 characters."""
MIN_INTERVAL_S = 60
MAX_INTERVAL_S = 31 * 86400
SCRIPT_MAX = 100_000
PROMPT_MAX = 20_000


def check_cron(expr: str) -> str:
    """A standard 5-field crontab expression (minute hour day month weekday)."""
    expr = " ".join(expr.split())
    if len(expr.split(" ")) != 5:
        raise ValueError("cron needs 5 fields: minute hour day-of-month month day-of-week")
    try:
        CronTrigger.from_crontab(expr)
    except ValueError as exc:
        raise ValueError(f"invalid cron expression: {exc}") from None
    return expr


class _JobFields(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=80)
    interval_s: int | None = Field(default=None, ge=MIN_INTERVAL_S, le=MAX_INTERVAL_S)
    """Run every N seconds; or `cron`; or neither: run by hand only."""
    cron: str | None = None
    """Run on a crontab schedule (minute hour day month weekday, in Settings → General → time
    zone)."""
    enabled: bool | None = None
    notify: Literal["always", "changed", "warn_crit", "never"] | None = None
    """When the result goes to Telegram. always = after every run; changed = when the status or
    the list of warnings differs from the previous run; warn_crit = when the status is warn,
    crit or error; never = only on request. Empty on create: never for a check, changed for a
    summary."""
    script: str | None = Field(default=None, max_length=SCRIPT_MAX)
    """A check: the script (a shebang line, `# param` / `# secret` declarations, Nagios plugin
    output)."""
    note: str | None = Field(default=None, max_length=4000)
    """A check: how the model should read its output (optional)."""
    timeout_s: int | None = Field(default=None, gt=0)
    """A check: seconds before the run is stopped. Empty = Settings → Chat → command timeout."""
    params: dict[str, str] | None = None
    """A check: the values of the parameters the script declares (the others keep their
    default)."""
    prompt: str | None = Field(default=None, max_length=PROMPT_MAX)
    """A summary: its instructions."""
    domains: list[str] | None = None
    """A summary: MCP domains whose enabled tools its runs get (empty = the shell only)."""
    members: list[str] | None = None
    """A summary: the checks (slugs) it reads, in order."""

    @field_validator("cron")
    @classmethod
    def _cron(cls, value: str | None) -> str | None:
        return check_cron(value) if value is not None else None

    @model_validator(mode="after")
    def _one_schedule(self) -> _JobFields:
        if self.interval_s is not None and self.cron is not None:
            raise ValueError("give either interval_s or cron, not both")
        return self


class JobCreate(_JobFields):
    slug: str = Field(pattern=SLUG_PATTERN, min_length=2, max_length=40)
    """Unique id: 2-40 characters, lowercase letters, digits, - and _, parts joined by ':'
    (docker:status)."""
    kind: Literal["check", "summary"] = "check"
    """check: a script run on a schedule, without the model; summary: the model's write-up over
    the runs of its `members`."""
    name: str = Field(min_length=1, max_length=80)
    enabled: bool = True


class JobUpdate(_JobFields):
    """Only the fields given are changed. Setting interval_s clears cron and vice versa."""


class Finding(BaseModel):
    severity: Literal["info", "warn", "crit"]
    title: str
    detail: str = ""
    evidence: list[str] = []
    """The line(s) of output the finding rests on."""
    verified: bool | None = None
    """True: every evidence line occurs in the run's command output (and warn/crit gave some);
    False: not confirmed by command output; None: a run from before evidence existed. Findings
    of a script are verified."""


class TopicLine(BaseModel):
    slug: str
    status: Literal["ok", "warn", "crit", "error", "none"]
    """The status of the check's latest run in the summary's period (none: no run in it)."""
    clause: str
    """The summary's one clause about it, with its key number."""


class PerfItem(BaseModel):
    """One performance datum of a check run (Nagios `label=value[uom];warn;crit;min;max`)."""

    label: str
    value: float | None = None
    uom: str = ""
    warn: str | None = None
    """The warning range as the script wrote it, e.g. `10:20`."""
    crit: str | None = None
    warn_value: float | None = None
    """`warn` as a number when it is a plain number."""
    crit_value: float | None = None
    min: float | None = None
    max: float | None = None


class JobRunMcp(BaseModel):
    domains: list[str]
    """The summary's domains when it ran."""
    unreachable: dict[str, str] = {}
    """MCP servers that could not be reached: name → why."""
    unsorted: list[str] = []
    """Enabled tools of those servers without a domain (not given to the run)."""


class Chunks(BaseModel):
    reused: int = 0
    written: int = 0


class JobRun(BaseModel):
    id: int
    job_slug: str
    trigger: Literal["schedule", "manual", "llm"]
    started: float
    finished: float | None = None
    duration_s: float | None = None
    status: Literal["running", "ok", "warn", "crit", "error"]
    summary: str | None = None
    """A check: the status text. A summary: markdown."""
    findings: list[Finding] = []
    error: str | None = None
    exit_code: int | None = None
    """A check: the script's exit code."""
    output: str | None = None
    """A check: the script's whole raw output. Left out (null) in the runs list; the run
    detail has it."""
    output_bytes: int | None = None
    perf: list[PerfItem] = []
    topics: list[TopicLine] = []
    """Summary runs: one entry per member check."""
    model: str | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    steps: int | None = None
    trace_turn: str | None = None
    """The run's LLM and tool calls on the Logs page (turn id)."""
    mcp: JobRunMcp | None = None
    """What the run had of MCP (None: the summary has no domains)."""
    period_start: float | None = None
    """A summary run: the period it covers."""
    period_end: float | None = None
    chunks: Chunks | None = None


class JobParam(BaseModel):
    name: str
    default: str
    description: str
    value: str
    """What the check uses: the owner's value, else the default."""


class JobSecret(BaseModel):
    name: str
    description: str
    configured: bool
    """Whether Settings → Scripts has a value for it."""


class Job(BaseModel):
    slug: str
    name: str
    kind: Literal["check", "summary"]
    enabled: bool
    interval_s: int | None = None
    cron: str | None = None
    notify: Literal["always", "changed", "warn_crit", "never"]
    created_by: Literal["builtin", "user", "llm"]
    created: float
    updated: float
    next_run: float | None = None
    """When the scheduler runs it next (None: disabled, no schedule, or a summary while the LLM is
    paused)."""
    last_run: JobRun | None = None
    """The newest finished run (without its output)."""
    running_run_id: int | None = None
    """The run in progress right now (None: not running)."""
    notice: str | None = None
    """After a change: what else changed, in plain words."""
    example: str | None = None
    """The gallery example it was copied from."""
    example_update: bool = False
    """The example's text has changed since this copy was made or last updated."""
    script: str | None = None
    note: str = ""
    timeout_s: int | None = None
    params: list[JobParam] = []
    secrets: list[JobSecret] = []
    summaries: list[str] = []
    """A check: the summaries that read it."""
    pending_proposals: int = 0
    """A check: the proposals about it that wait for the owner."""
    prompt: str = ""
    domains: list[str] = []
    members: list[str] = []


class JobList(BaseModel):
    jobs: list[Job]


class JobRunList(BaseModel):
    items: list[JobRun]


class RunStarted(BaseModel):
    run_id: int


class CheckTestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    script: str = Field(min_length=1, max_length=SCRIPT_MAX)
    params: dict[str, str] | None = None
    timeout_s: int | None = Field(default=None, gt=0)


class CheckTestResult(BaseModel):
    status: Literal["ok", "warn", "crit", "error"]
    summary: str
    findings: list[Finding] = []
    perf: list[PerfItem] = []
    exit_code: int | None = None
    output: str
    output_bytes: int
    duration_s: float
    error: str | None = None
    params: list[JobParam] = []
    """What the draft declares, with the values this test used."""
    secrets: list[JobSecret] = []


class CheckDraftRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: str = Field(min_length=1, max_length=PROMPT_MAX)
    """What the check should find out, in the owner's words."""
    script: str | None = Field(default=None, max_length=SCRIPT_MAX)
    """The script in the editor, to be improved (empty: write one from scratch)."""
    name: str | None = Field(default=None, max_length=200)


class CheckDraft(BaseModel):
    """What Write with AI and Fix with AI return; nothing is saved."""

    script: str
    note: str
    explanation: str
    """What the script does and what was changed, in words for the owner."""
    test: CheckTestResult
    """The Test run of exactly this script."""


class ProposalCurrent(BaseModel):
    """What the check is now, for a diff against the proposal."""

    script: str | None = None
    note: str = ""
    interval_s: int | None = None
    cron: str | None = None
    enabled: bool = True


class Proposal(BaseModel):
    id: int
    kind: Literal["improve_script", "new_check", "schedule", "disable"]
    job_slug: str
    """The check it is about (a new check: the slug proposed for it)."""
    job_name: str | None = None
    """The check's name (a new check: the proposed name; None when the check is deleted)."""
    check_deleted: bool = False
    """A pending proposal about a check that was deleted: it can only be rejected."""
    payload: dict[str, Any]
    """By kind: improve_script {script, note?}; new_check {slug, name, script, note,
    interval_s?, cron?, notify?}; schedule {interval_s?, cron?}; disable {}."""
    reason: str
    source_kind: Literal["summary_run", "chat", "fix"]
    source_id: str | None = None
    status: Literal["pending", "approved", "rejected", "failed"]
    error: str | None = None
    created: float
    decided: float | None = None
    decided_by: Literal["web", "telegram"] | None = None
    current: ProposalCurrent | None = None
    """The check as it is now (None for a new check or a deleted one)."""
    test: CheckTestResult | None = None
    """The Test run the model made of the proposed script (script proposals)."""


class ProposalList(BaseModel):
    proposals: list[Proposal]


class PerfSeries(BaseModel):
    label: str
    uom: str = ""
    warn: str | None = None
    crit: str | None = None
    warn_value: float | None = None
    crit_value: float | None = None
    min: float | None = None
    max: float | None = None
    value: float | None = None
    """The newest value."""
    points: list[tuple[float, float]]
    """[time, value] pairs, oldest first."""


class PerfResponse(BaseModel):
    series: list[PerfSeries]


class Tile(BaseModel):
    slug: str
    name: str
    status: Literal["running", "ok", "warn", "crit", "error"] | None = None
    last_run: float | None = None
    metrics: list[PerfSeries]


class ExampleOut(BaseModel):
    slug: str
    name: str
    kind: Literal["check", "summary"]
    text: str
    """A check's script, or a summary's instructions."""
    note: str
    interval_s: int | None = None
    cron: str | None = None
    notify: Literal["always", "changed", "warn_crit", "never"]
    members: list[str]
    params: list[JobParam]
    secrets: list[JobSecret]
    hash: str
    copies: list[str]
    """The slugs of the owner's jobs copied from it."""


class ExampleAdd(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slug: str | None = Field(default=None, pattern=SLUG_PATTERN, min_length=2, max_length=40)
    """Another slug for the copy, when the example's own is taken."""


def job_out(
    job: dict[str, Any],
    last: dict[str, Any] | None,
    next_run: float | None,
    running_run_id: int | None = None,
) -> Job:
    return Job.model_validate(
        {**job, "last_run": last, "next_run": next_run, "running_run_id": running_run_id}
    )
