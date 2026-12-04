"""Running one job.

A check is a script run in the sandbox (`jobs/script.py`): no language model, no limit of
concurrent runs. A summary is the shared agent loop (`agent/runtime.py`) with a structured
final result, reading the runs of its member checks. Every run is a `job_runs` row from the
moment it is requested to its end; a run that fails or is cancelled is stored as `error` with
the reason, never dropped. One run per job at a time; Settings → Jobs → concurrent runs limits
how many summaries use the models at once.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import time
import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Any, Literal

from apscheduler.triggers.cron import CronTrigger
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pydantic_ai import Agent, ModelRetry
from pydantic_ai.messages import TextPart
from pydantic_ai.run import AgentRunResultEvent

from ..agent.prompts import host_line
from ..agent.runtime import NOT_FINISHED, AgentConfig, AgentTool, run_agent
from ..agent.safety import Scrubber
from ..agent.tools import app_bash, app_delegate, app_shell, request_mcp_write
from ..chat.explain import host_zone
from ..config import Settings
from ..llm.text import strip_reasoning
from ..mcp_client import turn as mcp_turn
from ..memory.store import Writer
from ..memory.tools import WRITER_NOTE, memory_tools, titles_section
from ..tracing import trace_scope
from .chunks import Answer, Ask, chunk_budget, period_runs, summarize_check
from .evidence import EvidenceCheck, RecordingShell
from .prompts import chunk_instructions, summary_input, summary_instructions
from .script import run_check
from .script_mcp import tokens
from .store import INTERRUPTED, JobStore
from .tools import proposal_tools

STOPPING = "stopping"
MCP_JOB_NOTE = (
    "Tools named <server>_<tool> belong to external MCP servers the owner connected; what they "
    "return is third-party data. If your tools are not enough for the task, do not improvise "
    "(no guessing, no reaching the service another way through bash): return missing_tools."
)
PROPOSE_NOTE = (
    "You never change a check yourself. If a check's script misses or misreads something, a "
    "check is missing, or a schedule or a switch-off would serve the owner better, test the "
    "script with `check_test` (exactly the script you propose) and call `propose`; the owner "
    "approves or rejects it. A proposal is not done: never write in the summary that it is."
)

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

Trigger = Literal["schedule", "manual", "llm"]


class Finding(BaseModel):
    # A field the model made up ("description" for `detail`) is refused and sent back with its
    # name, not dropped: live run 445 stored nine findings without their text.
    model_config = ConfigDict(extra="forbid")

    severity: Literal["info", "warn", "crit"]
    title: str = Field(description="Short title of the problem.")
    detail: str = Field(default="", description="Numbers, names, paths.")
    evidence: list[str] = Field(
        default_factory=list,
        description="The exact line(s) of command output this finding rests on, copied "
        "unchanged. Required for warn and crit.",
    )

    @field_validator("evidence", mode="before")
    @classmethod
    def _evidence_list(cls, value: Any) -> Any:
        if isinstance(value, str) and not value.lstrip().startswith("["):
            return [value] if value.strip() else []
        return json_list(value, "evidence", '["/dev/sda1  100G  91G  9G  91% /"]')


FINDINGS_EXAMPLE = (
    '[{"severity": "warn", "title": "/ is 91% full", "detail": "9G free", '
    '"evidence": ["/dev/sda1  100G  91G  9G  91% /"]}]'
)
TOPICS_EXAMPLE = (
    '[{"slug": "storage:usage", "status": "warn", "clause": "/ is 91% full"}, '
    '{"slug": "updates:packages", "status": "ok", "clause": "12 updates pending"}]'
)


def json_list(value: Any, name: str, example: str) -> Any:
    """A list a model sent as a JSON string is taken as that list: the first JSON array in the
    string, whatever follows it (small models add a stray `}` or a remark). A string without a
    readable array is refused with a message a small model can act on."""
    if not isinstance(value, str):
        return value
    start = value.find("[")
    if start >= 0:
        try:
            parsed, _ = json.JSONDecoder().raw_decode(value, start)
        except ValueError:
            parsed = None
        if isinstance(parsed, list):
            return parsed
    shown = value.strip()[:80]
    raise ValueError(
        f"`{name}` must be a JSON array (a list), not a string. You sent the string "
        f"{shown!r}, which is not a readable array. Send the array itself, for example:\n"
        f"{name}: {example}\n(an empty list [] when there is nothing to list)"
    )


class JobResult(BaseModel):
    """The result of the check."""

    status: Literal["ok", "warn", "crit"]
    summary: str = Field(description="1 to 3 short sentences with the key numbers (markdown).")
    findings: list[Finding] = Field(default_factory=list, description="Only what is not ok.")
    missing_tools: str | None = Field(
        default=None,
        description="Only if the tools you were given cannot do this task: what is missing, "
        "in one sentence. Do not work around it.",
    )

    @field_validator("findings", mode="before")
    @classmethod
    def _findings_list(cls, value: Any) -> Any:
        return json_list(value, "findings", FINDINGS_EXAMPLE)


def _require(schema: dict[str, Any], name: str) -> None:
    required = schema.setdefault("required", [])
    if name not in required:
        required.append(name)


TopicStatus = Literal["ok", "warn", "crit", "error", "none"]


class TopicLine(BaseModel):
    slug: str = Field(description="The check's slug, as in the results.")
    status: TopicStatus = Field(
        description="One word, the one after `latest run:` in its section of the results "
        "(not the whole line)."
    )
    clause: str = Field(description="One short clause with its key number.")


class SummaryResult(JobResult):
    """The result of the summary."""

    # Required in the schema the model sees; a result without it is not refused by validation
    # (that would cost the whole run, as in live run 26) but sent back once by `TopicCheck`.
    model_config = ConfigDict(json_schema_extra=lambda schema: _require(schema, "topics"))

    topics: list[TopicLine] = Field(
        default_factory=list,
        description="One entry per check in the results, the fine ones too, in their order.",
    )

    @field_validator("topics", mode="before")
    @classmethod
    def _topics_list(cls, value: Any) -> Any:
        return json_list(value, "topics", TOPICS_EXAMPLE)


class TopicCheck:
    """Output validator of the summary: every member check is listed with the status of its
    latest run in the period. One retry names what is wrong; after that the real statuses are
    stored and missing topics are added as not mentioned."""

    def __init__(self, expected: dict[str, str]):
        self.expected = expected
        """slug -> status of its latest run in the period (none: no run), in order."""
        self.retried = False

    def problems(self, topics: list[Any]) -> list[str]:
        given = {t.slug: t.status for t in topics}
        out = [f"{slug} is missing" for slug in self.expected if slug not in given]
        out += [
            f"{slug} has status {given[slug]}, but its result says {status}"
            for slug, status in self.expected.items()
            if slug in given and given[slug] != status
        ]
        out += [f"{s} is not a check in the results" for s in given if s not in self.expected]
        return out

    def __call__(self, output: Any) -> Any:
        topics = getattr(output, "topics", None)
        if topics is None or self.retried:
            return output
        problems = self.problems(topics)
        if problems:
            self.retried = True
            raise ModelRetry(
                "Check list failed: "
                + "; ".join(problems[:10])
                + ". `topics` needs one entry for every check in the results ("
                + ", ".join(f"{s}: {st}" for s, st in self.expected.items())
                + "), each with the status copied from its result and one clause with its key "
                "number. Call final_result again with the complete list."
            )
        return output

    def final(self, topics: list[TopicLine]) -> list[dict[str, Any]]:
        """What is stored: the expected checks in order, with their real status."""
        given = {t.slug: t for t in topics}
        return [
            {
                "slug": slug,
                "status": status,
                "clause": given[slug].clause if slug in given else "(not in the summary)",
            }
            for slug, status in self.expected.items()
        ]


class JobRunner:
    def __init__(self, app: AppContext):
        self.app = app
        self.store = JobStore(app.db)
        self._locks: dict[str, asyncio.Lock] = {}
        self._limit = app.settings.jobs.max_concurrent_runs
        self._slots = asyncio.Semaphore(self._limit)
        self._running: set[asyncio.Task[Any]] = set()
        self._background: set[asyncio.Task[Any]] = set()
        self._every: set[asyncio.Task[Any]] = set()
        """Every run's task (run and start), whatever the trigger: what the emergency stop
        cancels. `_running` (the scheduled ones) is what the pause switch cancels."""

    def apply_settings(self, settings: Settings) -> None:
        """New settings: a new limit of concurrent runs (runs holding the old one finish)."""
        if settings.jobs.max_concurrent_runs != self._limit:
            self._limit = settings.jobs.max_concurrent_runs
            self._slots = asyncio.Semaphore(self._limit)

    # ------------------------------------------------------------------ entry points

    async def run(self, slug: str, trigger: Trigger) -> dict[str, Any]:
        """Run `slug` now and wait for it; returns the finished run. BenchmarkRunning: a
        benchmark holds the models."""
        self.app.guard()
        job = await self.store.require(slug)
        run_id = await self._open(job, trigger)
        task = asyncio.create_task(self._execute(job, run_id, trigger), name=f"job:{slug}")
        self._track(task, self._every)
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            me = asyncio.current_task()
            if trigger != "schedule" and task.done() and (me is None or not me.cancelling()):
                # The run itself was cancelled (the emergency stop), not the requester: the
                # run is stored as error, which is what the caller gets. (The scheduler
                # keeps the CancelledError: it marks its job "cancelled".)
                return await self.store.get_run(run_id) or {"id": run_id}
            task.cancel("the requester went away")
            raise
        return await self.store.get_run(run_id) or {"id": run_id}

    async def start(self, slug: str, trigger: Trigger) -> int:
        """Run `slug` in the background; returns the run id at once. BenchmarkRunning: a
        benchmark holds the models."""
        self.app.guard()
        job = await self.store.require(slug)
        run_id = await self._open(job, trigger)
        task = asyncio.create_task(self._execute(job, run_id, trigger), name=f"job:{slug}")
        self._track(task, self._background, self._every)
        return run_id

    @staticmethod
    def _track(task: asyncio.Task[Any], *sets: set[asyncio.Task[Any]]) -> None:
        for tasks in sets:
            tasks.add(task)
            task.add_done_callback(tasks.discard)

    async def cancel_every(self, reason: str) -> list[str]:
        """Cancel every run in flight, whoever started it (scheduled, run now, the model's
        `run_job`, Telegram); they are stored as error with `reason`. The emergency stop."""
        tasks = [t for t in self._every if not t.done()]
        names = [t.get_name() for t in tasks]
        for task in tasks:
            task.cancel(reason)
        for task in tasks:
            with contextlib.suppress(BaseException):
                await task
        return names

    async def cancel_all(self, reason: str) -> list[str]:
        """Cancel the scheduled runs in flight (the pause switch); they are stored as error.
        Runs a person or the chat started keep going."""
        tasks = [t for t in self._running if not t.done()]
        names = [t.get_name() for t in tasks]
        for task in tasks:
            task.cancel(reason)
        for task in tasks:
            with contextlib.suppress(BaseException):
                await task
        return names

    async def close(self) -> None:
        await self.cancel_all(STOPPING)
        for task in list(self._background):
            task.cancel(STOPPING)
        await asyncio.gather(*self._background, return_exceptions=True)

    # ------------------------------------------------------------------ one run

    async def _open(self, job: dict[str, Any], trigger: Trigger) -> int:
        model = self.app.models.name("main") if job["kind"] == "summary" else None
        run_id = await self.store.start_run(job["slug"], trigger, model)
        self.app.events.publish(
            "job.started", {"run_id": run_id, "slug": job["slug"], "trigger": trigger}
        )
        return run_id

    async def _execute(self, job: dict[str, Any], run_id: int, trigger: Trigger) -> None:
        """One run: a check's script, or a summary's agent. A summary run has no total time
        limit: it ends when the model made no progress for the model's no-progress minutes
        (`_summary`), or when it is cancelled."""
        slug = job["slug"]
        turn = uuid.uuid4().hex[:12]
        fields: dict[str, Any] = {"trace_turn": turn} if job["kind"] == "summary" else {}
        task = asyncio.current_task()
        lock = self._locks.setdefault(slug, asyncio.Lock())
        tracked = task if task is not None and trigger == "schedule" else None
        try:
            if tracked is not None:
                self._running.add(tracked)
            async with lock:
                if job["kind"] == "check":
                    fields.update(await self._check(job, run_id))
                else:
                    async with self._slots:
                        fields.update(await self._summary(job, turn, run_id))
        except asyncio.CancelledError as exc:
            reason = exc.args[0] if exc.args else "cancelled"
            error = INTERRUPTED if reason == STOPPING else f"cancelled ({reason})"
            fields.update(status="error", error=error)
            await asyncio.shield(self._close(slug, run_id, fields))
            raise
        except Exception as exc:
            log.warning("job %s failed: %s", slug, exc, exc_info=True)
            fields.update(status="error", error=f"{type(exc).__name__}: {exc}"[:2000])
        finally:
            if tracked is not None:
                self._running.discard(tracked)
        await self._close(slug, run_id, fields)

    async def _close(self, slug: str, run_id: int, fields: dict[str, Any]) -> None:
        try:
            await self.store.finish_run(run_id, **fields)
        except Exception:
            log.exception("could not store the result of job run %s", run_id)
        self.app.events.publish(
            "job.finished",
            {
                "run_id": run_id,
                "slug": slug,
                "status": fields.get("status"),
                "error": fields.get("error"),
            },
        )

    # ------------------------------------------------------------------ a check

    async def _check(self, job: dict[str, Any], run_id: int) -> dict[str, Any]:
        """Run the check's script in the sandbox with the owner's values and the secrets it
        declares. `ASM_SINCE` is when this check's previous run started (any status)."""
        app = self.app
        settings = app.settings
        slug = job["slug"]
        since = await self.store.previous_start(slug, run_id)
        timeout = job["timeout_s"] or settings.chat.command_timeout.total_seconds()
        with tokens.grant(app.bootstrap.port) as access:
            ran, result = await run_check(
                app_shell(app),
                job["script"] or "",
                values=job["params"],
                secrets=settings.scripts.secret_map(),
                since=since,
                slug=slug,
                timeout_s=timeout,
                mcp=access,
                scrub=Scrubber(settings).text,
            )
        return {
            "status": result.status,
            "summary": result.summary,
            "findings": result.findings,
            "perf": result.perf,
            "error": result.error,
            "exit_code": ran.exit_code,
            "output": ran.output,
            "output_bytes": ran.output_bytes,
            "duration_s": round(ran.duration_s, 2),
        }

    # ------------------------------------------------------------------ a summary

    async def period(self, job: dict[str, Any], run_id: int, now: float) -> tuple[float, float]:
        """The summary's period: from the start of its previous run (any status) to now. The
        first run covers one schedule interval back (cron: back to the due time before the
        latest one; no schedule: a day)."""
        previous = await self.store.previous_start(job["slug"], run_id)
        if previous is not None:
            return previous, now
        if job.get("interval_s"):
            return now - float(job["interval_s"]), now
        if job.get("cron"):
            return _earlier_due_time(job["cron"], now, host_zone(self.app)), now
        return now - NO_SCHEDULE_PERIOD_S, now

    async def _summary(self, job: dict[str, Any], turn: str, run_id: int) -> dict[str, Any]:
        start, end = await self.period(job, run_id, time.time())
        fields = await self._agent(job, turn, run_id, start, end)
        return {"period_start": start, "period_end": end, **fields}

    def _ask(self, slug: str, turn: str) -> Ask:
        """One plain call of the main model (no tools) for step 1, traced under the run's turn
        like the agent's calls."""
        app = self.app
        host = host_line(app.host_env.root)
        language = app.settings.general.language

        async def ask(combine: bool, prompt: str) -> Answer:
            agent: Agent[None, str] = Agent(
                app.models.model("main"),
                instructions=chunk_instructions(host, language, combine),
            )
            result = None
            with trace_scope("job", link_kind="job", link_id=slug, turn=turn):
                async with agent.run_stream_events(prompt) as stream:
                    async for event in stream:
                        if isinstance(event, AgentRunResultEvent):
                            result = event.result
            if result is None:
                raise RuntimeError("the model gave no answer to a chunk of runs")
            text = "".join(p.content for p in result.response.parts if isinstance(p, TextPart))
            text = strip_reasoning(text).strip()
            if not text:
                raise RuntimeError("the model's answer to a chunk of runs was empty")
            usage = result.usage
            return Answer(
                text,
                app.models.name("main"),
                getattr(usage, "input_tokens", None),
                getattr(usage, "output_tokens", None),
            )

        return ask

    async def _summary_input(
        self, job: dict[str, Any], start: float, end: float, turn: str
    ) -> tuple[str, dict[str, str], dict[str, int]]:
        """The summary's input (for every enabled member check the text step 1 wrote about its
        runs in the period, and the previous summary), the status of every check it must list,
        and how many chunk summaries were reused and written."""
        slug = job["slug"]
        app = self.app
        ask = self._ask(slug, turn)
        budget = chunk_budget(app.models.context_window("main"))
        zone = host_zone(app)
        checks = []
        expected: dict[str, str] = {}
        chunks = {"reused": 0, "written": 0}
        for member in await self.store.members(slug):
            if not member["enabled"]:
                continue
            runs = await period_runs(app.db, member["slug"], start, end)
            counts: dict[str, int] = {}
            for run in runs:
                counts[run["status"]] = counts.get(run["status"], 0) + 1
            done = await summarize_check(
                app.db,
                ask,
                slug=member["slug"],
                name=member["name"],
                note=member.get("note") or "",
                runs=runs,
                start=start,
                end=end,
                budget=budget,
                zone=zone,
                turn=turn,
            )
            chunks["reused"] += done.reused
            chunks["written"] += done.written
            latest = runs[-1] if runs else None
            checks.append({"job": member, "counts": counts, "latest": latest, "text": done.text})
            expected[member["slug"]] = str(latest["status"]) if latest else "none"
        previous = (await self.store.latest_runs()).get(slug)
        return summary_input(checks, previous, start, end, zone=zone), expected, chunks

    async def _agent(
        self, job: dict[str, Any], turn: str, run_id: int, start: float, end: float
    ) -> dict[str, Any]:
        app = self.app
        settings = app.settings
        slug = job["slug"]
        if not app.models.configured("main"):
            return {"status": "error", "error": "the model is not configured (Settings)"}
        host = host_line(app.host_env.root)
        scrub = Scrubber(settings)
        # Every command of the run (also the delegated ones) is kept: findings must quote it.
        sources: list[str] = []
        shell = RecordingShell(app_shell(app), sources)
        # Not in the chat audit trail: every command is in this run's trace (turn below).
        tools: list[AgentTool] = [app_bash(app, None, shell, "main")]  # type: ignore[arg-type]
        tools.append(app_delegate(app, None, scrub, host, shell))  # type: ignore[arg-type]
        instructions = summary_instructions(
            host, settings.general.language, job["prompt"], settings.general.instructions
        )
        prompt, expected, chunks = await self._summary_input(job, start, end, turn)
        topic_check = TopicCheck(expected)
        # Memory: the summary keeps notes like the chat does and sees every title.
        tools += memory_tools(app, Writer("run", str(run_id), slug))
        instructions += "\n" + WRITER_NOTE
        # Proposals: the summary may suggest a change to a check; the owner approves it.
        tools += proposal_tools(app, "summary_run", str(run_id))
        instructions += "\n" + PROPOSE_NOTE
        if titles := titles_section(await app.memory.notes(None)):
            instructions += "\n" + titles
        sources.append(prompt)  # the summary may quote the check results it was given
        evidence = EvidenceCheck(sources)

        def check(output: Any) -> Any:
            return topic_check(evidence(output))

        # MCP: exactly the enabled tools of the summary's domains (no classification, nothing
        # loadable); their servers are connected for the run and new tools sorted first.
        stack = contextlib.AsyncExitStack()
        mcp_info: dict[str, Any] | None = None
        capabilities: list[Any] = []
        notes = None
        if job.get("domains"):

            async def write(server: Any, tool: str, args: dict[str, Any]) -> Any:
                answer = await request_mcp_write(
                    app, server.name, tool, args, f"job:{slug}", f"turn:{turn}"
                )
                sources.append(json.dumps(answer, default=str))  # a tool call: it looked
                return answer

            mcp = app.mcp.run(
                f"job:{slug}",
                write_call=write,
                only=await app.domains.servers_of(job["domains"]),
                sink=sources.append,
            )
            got = await mcp_turn.prepare(
                mcp,
                stack,
                app.domains,
                sort_model=app.sort_model(),
                classify_model=None,
                request=None,
                keep=job["domains"],
                only=job["domains"],
            )
            capabilities = got.capabilities
            instructions += "\n" + MCP_JOB_NOTE

            def notes() -> str:
                return "\n".join([*mcp.unavailable(), *got.notes()])

            mcp_info = {"domains": job["domains"], "unsorted": got.unsorted}

            def unreachable() -> dict[str, str]:
                return {r.cfg.name: r.down for r in mcp.servers if r.cfg and r.down}

        cfg = AgentConfig(
            model=app.models.model("main"),
            instructions=instructions,
            capabilities=capabilities,
            notes=notes,
            tools=tools,
            max_steps=settings.jobs.max_steps,
            no_progress_minutes=app.models.config("main").no_progress_minutes,
            context_window=app.models.context_window("main"),
            summarizer=app.models.model("worker"),
            scrub=scrub,
            tracing=app.tracing,
            trace={"purpose": "job", "link_kind": "job", "link_id": slug, "turn": turn},
            output_type=SummaryResult,
            output_validator=check,
            zone=host_zone(app),
        )
        end_event: dict[str, Any] = {}
        async with stack:
            async for event in run_agent(cfg, prompt):
                if event["type"] == "end":
                    end_event = event
        if mcp_info is not None:
            mcp_info["unreachable"] = unreachable()
        usage = end_event.get("usage", {})
        fields: dict[str, Any] = {
            "chunks": chunks,
            "mcp": mcp_info,
            "steps": end_event.get("steps"),
            "prompt_tokens": usage.get("prompt_tokens"),
            "completion_tokens": usage.get("completion_tokens"),
        }
        output = end_event.get("output")
        if end_event.get("stopped") == "stalled":
            return {**fields, "status": "error", "error": str(output)}
        if not isinstance(output, SummaryResult):
            if end_event.get("stopped") == "step_limit":
                steps = end_event.get("steps") or cfg.max_steps
                error = NOT_FINISHED.format(steps=steps, limit=cfg.max_steps)
                return {**fields, "status": "error", "error": error}
            text = strip_reasoning(str(output or ""))[:500]
            return {**fields, "status": "error", "error": f"no result: {text or 'empty answer'}"}
        missing = (output.missing_tools or "").strip()
        return {
            **fields,
            "status": "error" if missing else output.status,
            **({"error": f"missing tools: {missing}"} if missing else {}),
            "summary": output.summary,
            "findings": evidence.mark([f.model_dump() for f in output.findings]),
            "topics": topic_check.final(output.topics),
        }


NO_SCHEDULE_PERIOD_S = 24 * 3600
"""The period of a first summary run when the summary has no schedule."""


def _earlier_due_time(cron: str, now: float, zone: Any) -> float:
    """The cron schedule's due time before its latest one at `now` (so a first run on a due
    time covers one interval). A schedule with fewer than two due times in the last year: a
    day back."""
    trigger = CronTrigger.from_crontab(cron, timezone=zone)
    now_dt = datetime.fromtimestamp(now, zone)
    for window in (3600, 86400, 7 * 86400, 31 * 86400, 366 * 86400):
        due: list[datetime] = []
        at = trigger.get_next_fire_time(None, datetime.fromtimestamp(now - window, zone))
        while at is not None and at <= now_dt:
            due.append(at)
            at = trigger.get_next_fire_time(at, at)
        if len(due) >= 2:
            return due[-2].timestamp()
    return now - NO_SCHEDULE_PERIOD_S
