"""The one agent loop: chat, `delegate` and scheduled jobs all call `run_agent`.

The loop itself is Pydantic AI's. This module only adds what the monitor needs around it:
- plain event dicts for the caller (token, tool_call, tool_progress, tool_result, end), with
  `tool_progress` every few seconds while a tool runs (keeps the chat stream alive);
- every tool call recorded in `llm_tool_calls` (LLM calls are recorded by the tracing
  transport under the HTTP client, see `models.py`), scrubbed of secrets and marked as
  untrusted data for the model; a result too big for its share of the window is kept whole
  (r1, r2, ...) and the model gets a preview of it (`kept.py`);
- no step or time limit of its own: a run ends with its answer, when it makes no progress for
  `no_progress_minutes` (no text, thinking, tool call or tool result: the end event says
  stopped="stalled"), or when the caller stops it (closing the iterator). A caller may set a
  step limit (`max_steps`: the unattended jobs), after which the model gets no tools and is told
  to answer with what it has;
- tools that need approval end the run as deferred calls (Pydantic AI's approval mechanism);
  `on_approval` files each one with the approval service and its message goes back to the
  model, which then continues in the same run.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator, Sequence
from dataclasses import dataclass, field
from datetime import tzinfo
from typing import Any

from pydantic import ValidationError
from pydantic_ai import (
    Agent,
    ApprovalRequired,
    CallDeferred,
    DeferredToolRequests,
    DeferredToolResults,
    RunContext,
    Tool,
    ToolApproved,
    ToolDenied,
    UsageLimits,
)
from pydantic_ai._deferred_capabilities import parse_loaded_capabilities
from pydantic_ai.capabilities import AbstractCapability, PrepareTools
from pydantic_ai.exceptions import (
    ModelRetry,
    ToolFailed,
    ToolFailedError,
    ToolRetryError,
    UnexpectedModelBehavior,
    UsageLimitExceeded,
)
from pydantic_ai.messages import (
    FunctionToolCallEvent,
    FunctionToolResultEvent,
    ModelMessage,
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    PartDeltaEvent,
    PartStartEvent,
    RetryPromptPart,
    TextPart,
    TextPartDelta,
    ThinkingPart,
    ThinkingPartDelta,
    ToolReturnPart,
    UserContent,
    UserPromptPart,
)
from pydantic_ai.models import Model
from pydantic_ai.run import AgentRunResultEvent
from pydantic_ai.settings import ModelSettings
from pydantic_ai.tools import ToolDefinition
from pydantic_ai.toolsets import AbstractToolset
from pydantic_ai.usage import RunUsage

from ..llm.rates import model_rate
from ..llm.window import result_chars
from ..tracing import trace_scope
from ..tracing.scope import TraceScope, current_scope
from .compaction import compaction
from .kept import Fitted, Kept, KeptResults, RunResults, about_call, fit, use_kept
from .models import AnswerRetry, live_answer
from .prompts import STEP_LIMIT_NOTE, now_line
from .safety import Scrubber, wrap_untrusted

log = logging.getLogger(__name__)

PROGRESS_EVERY_S = 5.0
PREVIEW = 400
RETRIES = 3
"""Retries of a tool call or a final result before the model is given up on (Pydantic AI)."""
MINUTE_S = 60.0
"""Seconds in a minute of `no_progress_minutes` (tests shorten it)."""
NOT_FINISHED = "The model did not finish within {steps} steps (the limit is {limit})."
STALLED = "No progress for {minutes} - stopped."


_nested: contextvars.ContextVar[Callable[[int], None] | None] = contextvars.ContextVar(
    "asm_run_nested", default=None
)
"""How a tool of a run tells the run that an agent of its own started (+1) or ended (-1); set by
`run_agent` for its tasks, the way the window is carried."""


@contextlib.contextmanager
def sub_run() -> Iterator[None]:
    """Around an agent that a tool runs (`delegate`): the run waiting for the tool does not
    stall meanwhile, the sub-run's own no-progress limit is the one that counts (it ends the
    sub-run, and the tool returns)."""
    tell = _nested.get()
    if tell is not None:
        tell(1)
    try:
        yield
    finally:
        if tell is not None:
            tell(-1)


def stalled_text(minutes: int) -> str:
    """The sentence a stalled run ends with (the chat's answer, a job run's error, a sub-task's
    result for the main model)."""
    return STALLED.format(minutes=f"{minutes} minute{'' if minutes == 1 else 's'}")


WAITING_FOR_ANSWER = "Asked the owner. Waiting for the answer."
Event = dict[str, Any]
ToolCallFailures = (ToolRetryError, ToolFailedError, ModelRetry, ToolFailed)
"""How a toolset's tool (MCP) reports its own failure: the message is for the model."""


def _failure(exc: Exception) -> str:
    if isinstance(exc, ToolCallFailures) and str(exc).strip():
        return str(exc).strip()
    return f"{type(exc).__name__}: {exc}"


class ToolError(Exception):
    """The tool could not do what was asked; the message goes back to the model."""


@dataclass
class AgentTool:
    """A tool in our terms: a JSON-schema signature and an async handler taking the argument
    dict. What it returns (text or JSON-able data) is what the model reads."""

    name: str
    description: str
    parameters: dict[str, Any]
    handler: Callable[[dict[str, Any]], Awaitable[Any]]
    requires_approval: bool = False
    """Pydantic AI defers the call instead of running it; `on_approval` takes over."""
    asks: bool = False
    """The handler raises `CallDeferred(kind="question")`: the run stops for a person's answer
    (`Suspended.questions`) and is resumed with it (`resume_results`)."""


@dataclass
class PendingApproval:
    """What `on_approval` returns for a call that waits for a person: the run stops there and
    is resumed (`resume_results`) when the approval is decided."""

    action_ids: list[int]
    message: str
    """What the user is told meanwhile (and the tool result shown for the call)."""


@dataclass
class Suspended:
    """The `output` of a run that stopped at calls waiting for approval."""

    messages: list[ModelMessage]
    resolved: dict[str, str]
    """Call id -> result text of the deferred calls that were settled at once."""
    pending: dict[str, PendingApproval]
    names: dict[str, str]
    """Call id -> tool name of every deferred call."""
    domains: list[str] = field(default_factory=list)
    """The MCP domains the run was offered (the chat sets it): the resumed run gets them."""
    questions: dict[str, dict[str, Any]] = field(default_factory=dict)
    """Call id -> arguments of the calls that wait for a person's answer (`AgentTool.asks`)."""

    def to_json(self) -> dict[str, Any]:
        return {
            "messages": ModelMessagesTypeAdapter.dump_python(self.messages, mode="json"),
            "resolved": self.resolved,
            "pending": {
                cid: {"action_ids": p.action_ids, "message": p.message}
                for cid, p in self.pending.items()
            },
            "names": self.names,
            "domains": self.domains,
            "questions": self.questions,
        }

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> Suspended:
        return cls(
            messages=ModelMessagesTypeAdapter.validate_python(data["messages"]),
            resolved=dict(data["resolved"]),
            pending={cid: PendingApproval(**p) for cid, p in data["pending"].items()},
            names=dict(data["names"]),
            domains=list(data.get("domains", [])),
            questions=dict(data.get("questions", {})),
        )


def resume_results(
    suspended: Suspended,
    settled: dict[str, tuple[bool, str]],
    answers: dict[str, str] | None = None,
) -> tuple[DeferredToolResults, dict[str, str]]:
    """The deferred results to resume `suspended` with: `settled` maps each pending call id to
    (ran, text): ran = the model gets `text` as the tool's result, else as the reason it was
    not run. `answers` maps each question call id to the answer text the model reads.
    Returns the results and the `AgentConfig.resolved` texts."""
    results = DeferredToolResults()
    for call_id, text in (answers or {}).items():
        results.calls[call_id] = text
    resolved = dict(suspended.resolved)
    for call_id in suspended.resolved:
        results.approvals[call_id] = ToolApproved()
    for call_id, (ran, text) in settled.items():
        if ran:
            resolved[call_id] = text
            results.approvals[call_id] = ToolApproved()
        else:
            results.approvals[call_id] = ToolDenied(text)
    return results, resolved


@dataclass
class AgentConfig:
    model: Model
    instructions: str
    tools: Sequence[AgentTool] = ()
    model_settings: ModelSettings | None = None
    max_steps: int | None = None
    """Model requests that may call tools; one more without tools is allowed for the answer.
    None: no limit (only `no_progress_minutes` and the caller's stop end the run)."""
    no_progress_minutes: int = 10
    """The run is stopped (end event `stopped="stalled"`) when this many minutes pass without
    an event of the model or a tool (`LLMSettings.no_progress_minutes` of its model profile)."""
    scrub: Scrubber | None = None
    tracing: Any = None
    """`tracing.Tracing`: tool calls go to `llm_tool_calls`."""
    trace: dict[str, Any] = field(default_factory=dict)
    """`trace_scope` arguments for this run (purpose, link_kind, link_id, turn)."""
    trace_tool_prefix: str = ""
    """Prefix of the tool names in the trace (sub-agent calls: 'worker:')."""
    output_type: Any = str
    output_validator: Callable[[Any], Any] | None = None
    """Checks a structured result; raising `ModelRetry` sends it back to the model once more."""
    on_approval: Callable[[AgentTool, dict[str, Any]], Awaitable[str | PendingApproval]] | None = (
        None
    )
    """Files an approval-required call: returns the result text when it was settled at once
    (policy auto, rejected, ...), or PendingApproval when a person has to decide."""
    resolved: dict[str, str] = field(default_factory=dict)
    """Call id -> result of an approval-required call that already ran (settled at once, or
    approved and executed before a resume): the tool returns it instead of running."""
    toolsets: Sequence[AbstractToolset[Any]] = ()
    """Pydantic AI toolsets besides `tools` (the MCP servers). Connected in parallel when the
    run starts; their calls get the same tracing, scrubbing, keeping and untrusted wrapping."""
    approval_tool: Callable[[str], AgentTool | None] | None = None
    """For approval-required calls of a toolset's tool (no AgentTool of that name): the tool
    whose handler files the approval request."""
    notes: Callable[[], str | Awaitable[str]] | None = None
    """Extra instructions decided when the run is under way (e.g. MCP servers that could not
    be reached, the chat's kept results), asked for again for every model request."""
    zone: tzinfo | None = None
    """The owner's time zone: the instructions get the current moment in it (`now_line`),
    computed for every model request. None: no date line."""
    capabilities: Sequence[AbstractCapability[Any]] = ()
    """More Pydantic AI capabilities (the chat's MCP domains, some deferred: then the library
    adds `load_capability` and the catalog). Which ones the run loaded: `end` event `loaded`."""
    context_window: int = field(kw_only=True)
    """The model's context window in tokens (`ModelHub.context_window`, the Context size typed
    in Settings): the conversation is compacted before it fills it, and a tool result longer
    than a share of it is kept whole and previewed (`kept.py`)."""
    summarizer: Model | None = None
    """The model that writes the summary when the conversation is compacted (the worker model);
    None: `model`."""
    live: bool = False
    """The answer is passed on as it streams in (the chat). Otherwise each model request is read
    whole first, so a stream that breaks off is retried like any failed request (`max_retries`);
    the `token` events then come all at once."""
    kept: KeptResults | None = None
    """Where the run keeps tool results too big for the context (`kept.py`): the chat's store
    (`ChatResults`), the store of the run that started this one (`delegate`), or None: a store
    of its own, in memory, gone with the run."""


@dataclass
class _ToolCalls(AbstractCapability[Any]):
    """Toolset tools (MCP) go through `_Run.execute` like our own tools do."""

    run: Any = None

    async def wrap_tool_execute(
        self, ctx: RunContext[Any], *, call: Any, tool_def: ToolDefinition, args: Any, handler: Any
    ) -> Any:
        if tool_def.name in self.run.by_name or tool_def.name == "load_capability":
            return await handler(args)  # (the library's own tool: its typed return stays)
        return await self.run.execute(
            tool_def.name, call.tool_call_id or "", dict(args or {}), lambda: handler(args)
        )


@dataclass
class _ToolOutcome:
    ok: bool
    text: str
    kept: Kept | None = None

    @property
    def size(self) -> int:
        """Characters of the whole result."""
        return self.kept.size if self.kept is not None else len(self.text)


def history_messages(history: Sequence[dict[str, Any]]) -> list[ModelMessage]:
    """Earlier user/assistant texts of a conversation as Pydantic AI messages (a user's content
    may already be a list of parts: text and images, see `chat/attachments.model_content`)."""
    out: list[ModelMessage] = []
    for item in history:
        if item.get("role") == "user":
            out.append(ModelRequest(parts=[UserPromptPart(content=item["content"])]))
        elif item.get("role") == "assistant":
            out.append(ModelResponse(parts=[TextPart(content=item["content"])]))
    return out


def _args_dict(part: Any) -> dict[str, Any]:
    try:
        args = part.args_as_dict()
    except (ValueError, TypeError):
        return {"_raw": str(part.args)[:2000]}
    return args if isinstance(args, dict) else {"_raw": args}


def _usage(usage: Any) -> dict[str, int]:
    return {
        "prompt_tokens": getattr(usage, "input_tokens", 0) or 0,
        "completion_tokens": getattr(usage, "output_tokens", 0) or 0,
        "requests": getattr(usage, "requests", 0) or 0,
    }


class _Run:
    """State of one `run_agent` call."""

    def __init__(self, cfg: AgentConfig):
        self.cfg = cfg
        self.steps = 0
        self.usage = RunUsage()
        self.stopped: str | None = None
        self.loaded: set[str] = set()
        """Capability ids loaded with `load_capability` (in the history or this run)."""
        self.outcomes: dict[str, _ToolOutcome] = {}
        self.queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
        self.by_name = {t.name: t for t in cfg.tools}
        self.window = cfg.context_window
        self.pending: dict[str, PendingApproval] = {}
        self.round_resolved: dict[str, str] = {}
        self.scope: TraceScope | None = None
        """The run's trace scope: the numbers of the calls it made (`TraceScope.calls`)."""
        self.kept = cfg.kept or RunResults()

    def calls(self) -> list[dict[str, Any]]:
        return list(self.scope.calls) if self.scope is not None else []

    # ------------------------------------------------------------------ tools

    async def _fit(self, name: str, args: dict[str, Any], value: Any) -> Fitted:
        """The result as the model gets it: whole within its share of the window, else kept
        whole and previewed (`kept.fit`)."""
        return await fit(
            value,
            limit=result_chars(self.window, model_rate(self.cfg.model)),
            store=self.kept,
            tool=self.cfg.trace_tool_prefix + name,
            about=about_call(args),
            scrub=self.cfg.scrub,
        )

    async def execute(
        self,
        name: str,
        call_id: str,
        args: dict[str, Any],
        call: Callable[[], Awaitable[Any]],
    ) -> str:
        """Run one tool call; never raises (every failure is text the model can react to),
        except the deferrals Pydantic AI handles itself."""
        timer = None
        if self.cfg.tracing is not None:
            timer = self.cfg.tracing.start_tool(self.cfg.trace_tool_prefix + name, args)
        ok = True
        if call_id in self.cfg.resolved:  # approved and run already (by the approval service)
            fitted = await self._fit(name, args, self.cfg.resolved[call_id])
            if timer is not None:
                timer.finish(ok=True, result=fitted.full, result_size=len(fitted.full))
            self.outcomes[call_id] = _ToolOutcome(True, fitted.text, fitted.kept)
            return wrap_untrusted(name, fitted.text)
        try:
            fitted = await self._fit(name, args, await call())
        except (ApprovalRequired, CallDeferred):
            if timer is not None:
                timer.finish(ok=True, result="deferred")
            raise
        except ToolError as exc:
            ok, fitted = False, await self._fit(name, args, str(exc))
        except ValidationError as exc:
            details = "; ".join(
                f"{'.'.join(map(str, e['loc'])) or 'args'}: {e['msg']}"
                for e in exc.errors(include_url=False, include_input=False, include_context=False)
            )
            text = f"invalid arguments for {name}: {details}"
            ok, fitted = False, Fitted(text, text)
        except asyncio.CancelledError:
            if timer is not None:
                timer.finish(ok=False, error="cancelled")
            raise
        except Exception as exc:
            if not isinstance(exc, ToolCallFailures):
                log.exception("agent tool %s crashed", name)
            ok, fitted = False, await self._fit(name, args, f"{name} failed: {_failure(exc)}")
        if timer is not None:
            full = fitted.full
            timer.finish(ok=ok, result=full, error=None if ok else full, result_size=len(full))
        self.outcomes[call_id] = _ToolOutcome(ok, fitted.text, fitted.kept)
        return wrap_untrusted(name, fitted.text)

    def pydantic_tool(self, tool: AgentTool) -> Tool[Any]:
        async def call(ctx: RunContext[Any], **kwargs: Any) -> str:
            return await self.execute(
                tool.name, ctx.tool_call_id or "", kwargs, lambda: tool.handler(kwargs)
            )

        out = Tool.from_schema(
            call,
            name=tool.name,
            description=tool.description,
            json_schema=tool.parameters,
            takes_ctx=True,
        )
        out.requires_approval = tool.requires_approval
        return out

    # ------------------------------------------------------------------ step limit

    async def prepare(
        self, ctx: RunContext[Any], defs: list[ToolDefinition]
    ) -> list[ToolDefinition]:
        """Called before every model request: counts steps (events and the trace carry the
        number), and past the step limit (if the caller set one) hides the tools."""
        self.steps = ctx.run_step
        scope = current_scope()
        if scope is not None:
            scope.step = ctx.run_step
        limit = self.cfg.max_steps
        if limit is not None and ctx.run_step > limit and defs:
            self.stopped = "step_limit"
            return []
        return defs

    def not_finished(self) -> str:
        """The ending of a run out of steps: the steps it really took, and the limit."""
        limit = self.cfg.max_steps or 0
        return NOT_FINISHED.format(steps=self.steps or limit, limit=limit)

    def limit_note(self, ctx: RunContext[Any]) -> str:
        limit = self.cfg.max_steps
        return STEP_LIMIT_NOTE if limit is not None and ctx.run_step > limit else ""

    async def notes(self, ctx: RunContext[Any]) -> str:
        if self.cfg.notes is None:
            return ""
        got = self.cfg.notes()
        return got if isinstance(got, str) else await got

    def now(self, ctx: RunContext[Any]) -> str:
        return now_line(self.cfg.zone) if self.cfg.zone is not None else ""

    # ------------------------------------------------------------------ the run

    async def pump(
        self,
        prompt: str | Sequence[UserContent] | None,
        history: list[ModelMessage] | None,
        deferred: DeferredToolResults | None = None,
    ) -> None:
        cfg = self.cfg
        agent: Agent[None, Any] = Agent(
            cfg.model,
            instructions=[cfg.instructions, self.now, self.limit_note, self.notes],
            tools=[self.pydantic_tool(t) for t in cfg.tools],
            toolsets=list(cfg.toolsets),
            output_type=[cfg.output_type, DeferredToolRequests]
            if any(t.requires_approval or t.asks for t in cfg.tools)
            or ((cfg.toolsets or cfg.capabilities) and cfg.approval_tool is not None)
            else cfg.output_type,
            model_settings=cfg.model_settings,
            capabilities=[
                PrepareTools(self.prepare),
                _ToolCalls(run=self),
                compaction(self.window, cfg.summarizer or cfg.model),
                *cfg.capabilities,
            ],
            # A small model at the step limit may still call a tool that is gone or give a
            # malformed result a few times before it answers: retry instead of crashing.
            retries={"tools": RETRIES, "output": RETRIES},
            end_strategy="early",  # a final result ends the run; calls beside it are dropped
        )
        if cfg.output_validator is not None:
            check = cfg.output_validator

            def validate(output: Any) -> Any:
                return output if isinstance(output, DeferredToolRequests) else check(output)

            agent.output_validator(validate)
        # Pydantic AI caps a run at 50 model requests unless told otherwise: None lifts that cap,
        # so a run without a step limit is not ended by it.
        limits = UsageLimits(
            request_limit=None if cfg.max_steps is None else cfg.max_steps + RETRIES + 2
        )
        messages = history
        # Filled in place by Pydantic AI: a run that ends in an exception (the step limit, too
        # many invalid results) or is stopped still reports what it used.
        usage = self.usage = RunUsage()
        # The toolsets (MCP servers) connect in parallel; one that cannot be reached gives no
        # tools (see mcp_client.toolsets.Reachable). Pydantic AI enters them again per run.
        stack = contextlib.AsyncExitStack()
        await asyncio.gather(*(stack.enter_async_context(t) for t in cfg.toolsets))
        # (this task's own context: the run's tools read it)
        use_kept(self.kept)
        _nested.set(lambda delta: self.queue.put_nowait(("nested", delta)))
        try:
            with trace_scope(**cfg.trace) as self.scope, live_answer(cfg.live):
                # A round ends at approval-required calls; settled at once (policy auto, an
                # approval that covers the rest of the run), the run goes on. `limits` counts
                # the model requests of all rounds, so the step limit ends this loop.
                while True:
                    result = None
                    async with agent.run_stream_events(
                        prompt if deferred is None else None,
                        message_history=messages,
                        deferred_tool_results=deferred,
                        usage_limits=limits,
                        usage=usage,
                    ) as stream:
                        async for event in stream:
                            if isinstance(event, AgentRunResultEvent):
                                result = event.result
                            else:
                                await self.queue.put(("event", event))
                    assert result is not None
                    usage = self.usage = result.usage
                    self.loaded |= parse_loaded_capabilities(result.all_messages())
                    if not isinstance(result.output, DeferredToolRequests):
                        await self.queue.put(("end", (result.output, usage)))
                        return
                    deferred = await self.approve(result.output)
                    messages = result.all_messages()
                    questions = await self.ask(result.output)
                    if self.pending or questions:
                        suspended = Suspended(
                            messages=messages,
                            resolved=self.round_resolved,
                            pending=self.pending,
                            names={
                                p.tool_call_id: p.tool_name
                                for p in [*result.output.approvals, *result.output.calls]
                            },
                            questions=questions,
                        )
                        await self.queue.put(("end", (suspended, usage)))
                        return
        except UsageLimitExceeded:
            self.stopped = "step_limit"
            await self.queue.put(("end", (self.not_finished(), usage)))
        except UnexpectedModelBehavior as exc:
            if self.stopped != "step_limit":
                await self.queue.put(("error", exc))
                return
            # Out of steps and still no valid answer after the retries: a plain ending.
            log.info("agent did not finish at the step limit: %s", exc)
            await self.queue.put(("end", (self.not_finished(), usage)))
        except BaseException as exc:  # handed to the consumer, which re-raises it
            await self.queue.put(("error", exc))
        finally:
            await stack.aclose()

    async def ask(self, requests: DeferredToolRequests) -> dict[str, dict[str, Any]]:
        """The calls that wait for a person's answer: call id -> arguments (the run stops after
        this round). Each is reported as a tool result saying so."""
        questions: dict[str, dict[str, Any]] = {}
        for part in requests.calls:
            if requests.kind(part.tool_call_id) != "question":
                continue
            questions[part.tool_call_id] = _args_dict(part)
            self.outcomes[part.tool_call_id] = _ToolOutcome(True, WAITING_FOR_ANSWER)
            await self.queue.put(("approval", (part.tool_call_id, part.tool_name)))
        return questions

    async def approve(self, requests: DeferredToolRequests) -> DeferredToolResults:
        """File each approval-required call. Settled at once: the model reads what happened.
        Waiting for a person: collected in `self.pending` (the run stops after this round)."""
        results = DeferredToolResults()
        self.pending = {}
        self.round_resolved = {}
        for part in requests.approvals:
            tool = self.by_name.get(part.tool_name)
            if tool is None and self.cfg.approval_tool is not None:
                tool = self.cfg.approval_tool(part.tool_name)
            args = _args_dict(part)
            call_id = part.tool_call_id
            if tool is None or self.cfg.on_approval is None:
                message = f"{part.tool_name} cannot run here: nothing can approve it"
                self.outcomes[call_id] = _ToolOutcome(False, message)
            else:
                timer = None
                if self.cfg.tracing is not None:
                    timer = self.cfg.tracing.start_tool(
                        self.cfg.trace_tool_prefix + tool.name, args
                    )
                outcome: str | PendingApproval
                try:
                    outcome = await self.cfg.on_approval(tool, args)
                    ok = True
                except Exception as exc:
                    outcome, ok = f"{tool.name} could not be filed for approval: {exc}", False
                message = outcome.message if isinstance(outcome, PendingApproval) else outcome
                if timer is not None:
                    timer.finish(ok=ok, result=message, error=None if ok else message)
                self.outcomes[call_id] = _ToolOutcome(ok, message)
                if isinstance(outcome, PendingApproval):
                    self.pending[call_id] = outcome
                elif ok:
                    self.cfg.resolved[call_id] = message
                    self.round_resolved[call_id] = message
            await self.queue.put(("approval", (call_id, part.tool_name)))
            if call_id not in self.pending:
                approved = call_id in self.cfg.resolved
                results.approvals[call_id] = ToolApproved() if approved else ToolDenied(message)
        return results


async def run_agent(
    cfg: AgentConfig,
    prompt: str | Sequence[UserContent] | None,
    *,
    history: list[ModelMessage] | None = None,
    deferred: DeferredToolResults | None = None,
) -> AsyncIterator[Event]:
    """Run one agent to its answer, yielding events. The last event is
    `{"type": "end", "output", "usage", "steps", "stopped"}`; errors of the model are raised.
    `output` is a `Suspended` when calls wait for approval: resume with its messages as
    `history`, `deferred` from `resume_results` and those texts as `cfg.resolved`.
    Closing the iterator early cancels the run (and the tool that is running)."""
    run = _Run(cfg)
    task = asyncio.create_task(run.pump(prompt, history, deferred))
    running: dict[str, tuple[str, float]] = {}
    reported: set[str] = set()
    scrub = cfg.scrub

    def result_event(call_id: str, name: str, fallback: str, ok: bool) -> Event:
        outcome = run.outcomes.get(call_id) or _ToolOutcome(ok, fallback)
        reported.add(call_id)
        running.pop(call_id, None)
        return {
            "type": "tool_result",
            "id": call_id,
            "name": name,
            "ok": outcome.ok,
            # kept whole as `ref` (the model got a preview); `size`: of the whole result
            "ref": outcome.kept.ref if outcome.kept is not None else None,
            "size": outcome.size,
            "preview": outcome.text[:PREVIEW],
            "text": outcome.text,
            "step": run.steps,
        }

    stall_s = cfg.no_progress_minutes * MINUTE_S
    # When the model or a tool last showed life. The `tool_progress` below is the app's own
    # heartbeat of a running tool, not progress: it does not count.
    last = time.monotonic()
    nested = 0  # sub-runs of a tool going on (`sub_run`): they stall on their own
    try:
        while True:
            wait = last + stall_s - time.monotonic()
            if nested:
                wait = PROGRESS_EVERY_S
            try:
                kind, item = await asyncio.wait_for(
                    run.queue.get(),
                    timeout=max(min(wait, PROGRESS_EVERY_S) if running else wait, 0),
                )
            except TimeoutError:
                now = time.monotonic()
                if not nested and now - last >= stall_s:
                    # Silent for too long: ending the run (the `finally` cancels the model call
                    # or the tool that is running) with the sentence as its answer.
                    yield {
                        "type": "end",
                        "output": stalled_text(cfg.no_progress_minutes),
                        "steps": run.steps,
                        "stopped": "stalled",
                        "loaded": sorted(run.loaded),
                        "usage": _usage(run.usage),
                        "calls": run.calls(),
                    }
                    return
                for call_id, (name, started) in list(running.items()):
                    yield {
                        "type": "tool_progress",
                        "id": call_id,
                        "name": name,
                        "elapsed_s": int(now - started),
                    }
                continue
            last = time.monotonic()
            if kind == "nested":
                nested += item
                continue
            if kind == "error":
                raise item
            if kind == "end":
                output, usage = item
                yield {
                    "type": "end",
                    "output": output,
                    "steps": run.steps,
                    "stopped": run.stopped,
                    "loaded": sorted(run.loaded),
                    "usage": _usage(usage),
                    "calls": run.calls(),
                }
                return
            if kind == "approval":
                call_id, name = item
                yield result_event(call_id, name, "", True)
                continue
            event = item
            if isinstance(event, AnswerRetry):
                # the answer is asked for again: its text so far is void
                yield {
                    "type": "retry",
                    "attempt": event.attempt,
                    "of": event.of,
                    "reason": event.reason,
                }
            elif isinstance(event, PartStartEvent) and isinstance(event.part, TextPart):
                if event.part.content:
                    yield {"type": "token", "text": event.part.content, "step": run.steps}
            elif isinstance(event, PartDeltaEvent) and isinstance(event.delta, TextPartDelta):
                if event.delta.content_delta:
                    yield {"type": "token", "text": event.delta.content_delta, "step": run.steps}
            elif isinstance(event, PartStartEvent) and isinstance(event.part, ThinkingPart):
                if event.part.content:
                    yield {"type": "thinking", "text": event.part.content, "step": run.steps}
            elif isinstance(event, PartDeltaEvent) and isinstance(event.delta, ThinkingPartDelta):
                if event.delta.content_delta:
                    yield {"type": "thinking", "text": event.delta.content_delta, "step": run.steps}
            elif isinstance(event, FunctionToolCallEvent):
                part = event.part
                args = _args_dict(part)
                if part.tool_call_id not in reported:
                    running[part.tool_call_id] = (part.tool_name, time.monotonic())
                yield {
                    "type": "tool_call",
                    "id": part.tool_call_id,
                    "name": part.tool_name,
                    "args": scrub.clean(args) if scrub else args,
                    "raw_args": args,
                    "step": run.steps,
                }
            elif isinstance(event, FunctionToolResultEvent):
                part = event.part
                if part.tool_call_id in reported:
                    continue  # an approval-required call: reported when it was filed
                if isinstance(part, RetryPromptPart):
                    text = part.model_response()
                    yield result_event(part.tool_call_id, part.tool_name or "?", text, False)
                elif isinstance(part, ToolReturnPart):
                    content = part.content
                    text = content if isinstance(content, str) else json.dumps(content, default=str)
                    yield result_event(part.tool_call_id, part.tool_name, text, True)
    finally:
        if not task.done():
            task.cancel()
        with contextlib.suppress(BaseException):
            await task
