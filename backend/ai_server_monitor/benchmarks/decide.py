"""A model benchmarked as a decision model: the small calls the app makes with it.

The decision model (Settings → Decision model) never chats and never runs a job. It makes four
structured calls, and a model picked as a decision model plays exactly these, through the very
functions the app calls, with the benchmarked model in the decision slot:

- `decide_domain`: which MCP domains a chat request needs (`mcp_client.turn.classify`, with the
  domains' tools and the time zone, as the chat turn calls it);
- `decide_job`: the same pick for a job's prompt (the job form's Classify button: domains only);
- `decide_marks`: read-only or write for each unmarked command of an answer
  (`chat.marks.label_commands`);
- `decide_sort`: sorting new MCP tools into domains (`mcp_client.domains.ask_sort`).

The cases are the `decide-*.yaml` files next to the scenarios: fixed, made-up inputs and what a
right answer holds. A case is right when every one of its checks holds (score 100, else 0); there
is no judge. A reply that cannot be used (not the shape asked for, even after the library's
retries) is wrong and counted as invalid; a failed request (the backend answered with an error or
did not answer) is wrong and shown as the case's error.
"""

from __future__ import annotations

import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC
from pathlib import Path
from typing import Any, Literal

import httpx
import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from pydantic_ai.exceptions import UnexpectedModelBehavior
from pydantic_ai.models import Model

from ..agent.models import decision_config
from ..chat.marks import Kind, label_commands, unmarked_commands
from ..config import ReasoningEffort, Settings
from ..mcp_client.domains import DomainOut, ask_sort, full_name
from ..mcp_client.turn import classify
from ..tracing.scope import trace_scope
from .fakeshell import World
from .scenarios import DECIDE_CATEGORIES, DECIDE_PREFIX, SCENARIO_DIR
from .score import attempt_stats
from .scratch import ScratchApp

Progress = Callable[[str], Awaitable[None]]

INVALID = (UnexpectedModelBehavior, ValidationError, ValueError)
"""What a reply that cannot be used raises: the library gave up retrying it
(UnexpectedModelBehavior), or the labels did not fit the commands (ValueError)."""


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DomainDef(_Strict):
    """An existing domain as the app lists it: name, one line, and its tools (full names)."""

    name: str
    description: str
    tools: list[str] = Field(default_factory=list)


class Target(_Strict):
    """A tool still to be sorted."""

    server: str
    tool: str
    description: str = ""

    @property
    def name(self) -> str:
        return full_name(self.server, self.tool)


class Case(_Strict):
    """One decision call with a fixed input and what a right answer holds (see the YAML files)."""

    id: str
    title: str
    category: Literal["decide_domain", "decide_job", "decide_marks", "decide_sort"]
    domains: list[DomainDef] = Field(default_factory=list)
    """The domains of the file (the existing ones)."""
    # decide_domain / decide_job
    request: str = ""
    expect: list[str] = Field(default_factory=list, description="Domains that must be picked.")
    avoid: list[str] = Field(default_factory=list, description="Domains that must not be picked.")
    # decide_marks
    answer: str = ""
    kinds: list[Kind] = Field(default_factory=list, description="One per unmarked command.")
    # decide_sort
    targets: list[Target] = Field(default_factory=list)
    placed: dict[str, str] = Field(default_factory=dict, description="Tool -> its domain.")
    together: list[list[str]] = Field(default_factory=list)
    apart: list[list[str]] = Field(default_factory=list)

    @model_validator(mode="after")
    def _shape(self) -> Case:
        names = {d.name for d in self.domains}
        if self.category in ("decide_domain", "decide_job"):
            if not (self.request and self.domains and (self.expect or self.avoid)):
                raise ValueError(f"{self.id}: needs a request, domains and expect or avoid")
            if not (set(self.expect) | set(self.avoid)) <= names:
                raise ValueError(f"{self.id}: expect/avoid name a domain that does not exist")
        elif self.category == "decide_marks":
            if not self.answer or len(unmarked_commands(self.answer)) != len(self.kinds):
                raise ValueError(f"{self.id}: needs an answer and one kind per unmarked command")
        else:
            tools = {t.name for t in self.targets}
            groups = [tool for g in (*self.together, *self.apart) for tool in g]
            if not (self.targets and (self.placed or self.together or self.apart)):
                raise ValueError(f"{self.id}: needs targets and something to check")
            if not ({*self.placed, *groups} <= tools and set(self.placed.values()) <= names):
                raise ValueError(f"{self.id}: names a tool or domain that does not exist")
        return self


def load_cases(folder: Path = SCENARIO_DIR) -> list[Case]:
    """Every case of the `decide-*.yaml` files in `folder`: each file has a `category`, the
    `domains` its cases share, and the `cases`."""
    found: list[Case] = []
    for path in sorted(folder.glob(f"{DECIDE_PREFIX}*.yaml")):
        data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        category, domains = data["category"], data.get("domains", [])
        found.extend(
            Case.model_validate({**item, "category": category, "domains": domains})
            for item in data.get("cases", [])
        )
    return found


# ---------------------------------------------------------------------- scoring


@dataclass
class Outcome:
    """What one case came to for one model."""

    case: Case
    checks: list[dict[str, Any]] = field(default_factory=list)
    answer: str = ""
    invalid: bool = False
    error: str | None = None
    duration_s: float = 0.0
    llm_calls: list[dict[str, Any]] = field(default_factory=list)
    level: str | None = None
    """The thinking level it was played at (the `reasoning_effort` sent; auto = not sent)."""

    @property
    def score(self) -> float:
        return 100.0 if self.checks and all(c["passed"] for c in self.checks) else 0.0

    def row(self) -> dict[str, Any]:
        reply = self.answer or (f"(no usable reply: {self.error})" if self.error else "")
        stats = attempt_stats(self.llm_calls)
        return {
            "level": self.level,
            "reasoning_chars": stats["reasoning_chars"],
            "tokens_out": stats["tokens_out"],
            "answer_issue": stats["issue"],
            "scenario_id": self.case.id,
            "category": self.case.category,
            "title": self.case.title,
            "score": self.score,
            "checks": self.checks,
            "judge": None,
            "transcript": f"{self.prompt()}\n\nAnswer:\n{reply}",
            "duration_s": self.duration_s,
            "error": self.error,
        }

    def prompt(self) -> str:
        c = self.case
        if c.category == "decide_marks":
            return f"Answer with commands to label:\n{c.answer}"
        if c.category == "decide_sort":
            return "Tools to sort:\n" + "\n".join(f"- {t.name}: {t.description}" for t in c.targets)
        return f"Request: {c.request}"


def _check(label: str, passed: bool, detail: str = "") -> dict[str, Any]:
    return {"label": label, "passed": passed, "detail": "" if passed else detail}


def judge_picks(case: Case, picked: list[str]) -> list[dict[str, Any]]:
    """Every domain the request needs is picked, none that must stay out is."""
    got = ", ".join(picked) or "none"
    return [
        *(_check(f"picks {d}", d in picked, f"picked: {got}") for d in case.expect),
        *(_check(f"leaves out {d}", d not in picked, f"picked: {got}") for d in case.avoid),
    ]


def judge_kinds(case: Case, kinds: list[Kind]) -> list[dict[str, Any]]:
    commands = unmarked_commands(case.answer)
    return [
        _check(f"command {n}: {want}", got == want, f"labelled {got}: {command.command}")
        for n, (command, want, got) in enumerate(zip(commands, case.kinds, kinds, strict=True), 1)
    ]


def judge_sort(case: Case, out: list[DomainOut]) -> list[dict[str, Any]]:
    domain_of = {tool: d.name for d in out for tool in d.tools}
    checks = [
        _check(f"{tool} goes to {want}", domain_of.get(tool) == want, f"put in {domain_of[tool]}")
        for tool, want in case.placed.items()
    ]
    for group in case.together:
        homes = {domain_of[t] for t in group}
        checks.append(_check(f"together: {', '.join(group)}", len(homes) == 1, "split up"))
    for group in case.apart:
        homes = [domain_of[t] for t in group]
        checks.append(
            _check(f"apart: {', '.join(group)}", len(set(homes)) == len(homes), "put together")
        )
    return checks


# ---------------------------------------------------------------------- one case


def failed_checks(case: Case, why: str) -> list[dict[str, Any]]:
    """Every check of the case as failed (no usable reply to judge)."""
    template: list[dict[str, Any]]
    if case.category in ("decide_domain", "decide_job"):
        template = [
            *(_check(f"picks {d}", False) for d in case.expect),
            *(_check(f"leaves out {d}", False) for d in case.avoid),
        ]
    elif case.category == "decide_marks":
        template = [_check(f"command {n}: {k}", False) for n, k in enumerate(case.kinds, 1)]
    else:
        template = [
            *(_check(f"{t} goes to {d}", False) for t, d in case.placed.items()),
            *(_check(f"together: {', '.join(g)}", False) for g in case.together),
            *(_check(f"apart: {', '.join(g)}", False) for g in case.apart),
        ]
    return [{**c, "detail": why} for c in template]


async def ask(case: Case, model: Model) -> tuple[list[dict[str, Any]], str]:
    """The call of the case through the app's own function; its checks and the reply as text."""
    if case.category in ("decide_domain", "decide_job"):
        domains = [{"name": d.name, "description": d.description} for d in case.domains]
        if case.category == "decide_domain":
            tools = {d.name: d.tools for d in case.domains}
            picked = await classify(model, domains, case.request, tools, UTC)
        else:
            picked = await classify(model, domains, case.request)
        return judge_picks(case, picked), ", ".join(picked) or "(no domain)"
    if case.category == "decide_marks":
        commands = unmarked_commands(case.answer)
        with trace_scope("chat_marks"):
            kinds = await label_commands(model, commands)
        return judge_kinds(case, kinds), ", ".join(kinds)
    rows = [
        {"server": t.server, "tool": t.tool, "description": t.description, "domain_id": None}
        for t in case.targets
    ]
    existing = [
        {"server": server, "tool": tool, "description": "", "domain_id": i}
        for i, d in enumerate(case.domains, 1)
        for server, _, tool in (name.partition("_") for name in d.tools)
    ]
    known = [
        {"id": i, "name": d.name, "description": d.description}
        for i, d in enumerate(case.domains, 1)
    ]
    out = await ask_sort(model, [*rows], [*existing, *rows], known)
    return judge_sort(case, out), "\n".join(
        f"{d.name}: {', '.join(d.tools)}" + (f" ({d.description})" if d.description else "")
        for d in out
    )


async def play_case(case: Case, model: Model) -> Outcome:
    outcome = Outcome(case)
    started = time.monotonic()
    try:
        outcome.checks, outcome.answer = await ask(case, model)
    except INVALID as exc:
        outcome.invalid = True
        outcome.error = None
        outcome.answer = f"invalid reply: {type(exc).__name__}: {exc}"[:600]
        outcome.checks = failed_checks(case, "invalid reply")
    except Exception as exc:
        outcome.error = f"{type(exc).__name__}: {exc}"[:600]
        outcome.checks = failed_checks(case, "the request failed")
    outcome.duration_s = round(time.monotonic() - started, 1)
    return outcome


def decision_settings(
    owner: Settings, base_url: str, model: str, level: ReasoningEffort | None = None
) -> Settings:
    """Settings whose decision slot is `model` of `base_url`: the owner's decision settings
    (sampling, timeouts, extra body: what the app uses for this model's calls) with the owner's key
    of that backend; the owner's context size and draft tokens belong to the owner's own model.
    `level` is the thinking level (the `reasoning_effort` sent; auto = not sent); left out, the
    owner's setting for the decision model stays."""
    update: dict[str, Any] = {
        "base_url": base_url,
        "model": model,
        "api_key": owner.llm.api_key,
        "context_size": None,
        "draft_tokens": None,
    }
    if level is not None:
        update["reasoning_effort"] = level
    return Settings(llm=decision_config(owner).model_copy(update=update))


async def play_decisions(
    cases: list[Case],
    *,
    owner: Settings,
    base_url: str,
    model: str,
    world: World | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    progress: Progress | None = None,
    level: ReasoningEffort | None = None,
) -> tuple[list[Outcome], list[dict[str, Any]]]:
    """Every case one after another in one scratch app at thinking `level` (its tracing keeps the
    requests: each outcome gets its own, and all of them come back for the speed)."""
    settings = decision_settings(owner, base_url, model, level)
    outcomes: list[Outcome] = []
    with tempfile.TemporaryDirectory(prefix="asm-bench-") as folder:
        app = ScratchApp(Path(folder), settings, world or World.load(), transport=transport)
        await app.start()
        try:
            slot = app.models.model("decision")
            calls: list[dict[str, Any]] = []
            for case in cases:
                if progress:
                    await progress(case.id)
                outcome = await play_case(case, slot)
                outcome.level = level
                outcome.llm_calls = await app.llm_calls(calls[-1]["id"] if calls else 0)
                calls += outcome.llm_calls
                outcomes.append(outcome)
        finally:
            await app.stop()
    return outcomes, calls


def counts(cases: list[Case]) -> dict[str, int]:
    return {c: sum(1 for k in cases if k.category == c) for c in DECIDE_CATEGORIES}
