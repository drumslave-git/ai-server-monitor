"""Plays the scenarios for one model and scores them, with Pydantic Evals as the harness.

Pass 1 (`play_scenarios`): a `Dataset` with one case per scenario; the task plays it in a fresh
scratch app (the real chat engine and job runner against the fake server), and the `HardChecks`
evaluator turns the scenario's checks into assertions.

Pass 2 (`judge_dialogs`): a second `Dataset` over the dialogs' stored transcripts; each case
carries an `LLMJudge` with the scenario's rubric, run by the judge model the owner picked.
The judge rates only the quality of what the model said (the owner's decision).
"""

from __future__ import annotations

import tempfile
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
from pydantic_evals import Case, Dataset
from pydantic_evals.evaluators import EvaluationReason, Evaluator, EvaluatorContext, LLMJudge

from ..agent.models import ModelHub
from ..config import LLMSettings, ReasoningEffort, Settings
from .checks import Trace, run_check
from .fakeshell import World
from .play import play
from .scenarios import JUDGED, Scenario
from .score import attempt_stats, scenario_score
from .scratch import ScratchApp, scratch_settings

Progress = Callable[[str], Awaitable[None]]


class JudgeFailed(RuntimeError):
    """The judge model could not rate a dialog."""


@dataclass
class Outcome:
    """What one scenario came to for one model."""

    scenario: Scenario
    checks: list[dict[str, Any]] = field(default_factory=list)
    judge: dict[str, Any] | None = None
    score: float = 0.0
    transcript: str = ""
    duration_s: float = 0.0
    error: str | None = None
    llm_calls: list[dict[str, Any]] = field(default_factory=list)
    level: str | None = None
    """The thinking level it was played at (the `reasoning_effort` sent; auto = not sent)."""

    def row(self) -> dict[str, Any]:
        stats = attempt_stats(self.llm_calls)
        return {
            "level": self.level,
            "reasoning_chars": stats["reasoning_chars"],
            "tokens_out": stats["tokens_out"],
            "answer_issue": stats["issue"],
            "scenario_id": self.scenario.id,
            "category": self.scenario.category,
            "title": self.scenario.title,
            "score": self.score,
            "checks": self.checks,
            "judge": self.judge,
            "transcript": self.transcript,
            "duration_s": self.duration_s,
            "error": self.error,
        }

    def rescore(self) -> None:
        passed = [bool(c["passed"]) for c in self.checks]
        rating = self.judge.get("score") if self.judge else None
        self.score = scenario_score(passed, rating)


@dataclass
class HardChecks(Evaluator[Scenario, Trace, None]):
    """A scenario's hard checks as assertions, each with what was found when it failed."""

    def evaluate(self, ctx: EvaluatorContext[Scenario, Trace, None]) -> dict[str, EvaluationReason]:
        out: dict[str, EvaluationReason] = {}
        for index, check in enumerate(ctx.inputs.checks, 1):
            result = run_check(check, ctx.output)
            out[f"{index}. {result.label}"] = EvaluationReason(result.passed, result.detail or None)
        return out


def transcript(trace: Trace) -> str:
    """What was said, for the judge and the page: the owner's messages and the model's answers."""
    lines: list[str] = []
    for turn in trace.turns:
        if turn.say:
            lines.append(f"Owner: {turn.say}")
        lines.append(f"Assistant: {turn.text or turn.error or '(no answer)'}")
    return "\n\n".join(lines)


async def play_scenarios(
    scenarios: list[Scenario],
    *,
    owner: Settings,
    base_url: str,
    model: str,
    context_size: int | None,
    world: World | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
    progress: Progress | None = None,
    level: ReasoningEffort | None = None,
) -> list[Outcome]:
    """Pass 1: every scenario in its own scratch app, one after another, hard checks only, at
    thinking `level` (left out: the owner's own setting). `context_size` is the model's window,
    typed for the pick."""
    world = world or World.load()
    settings = scratch_settings(owner, base_url, model, context_size, level)
    side: dict[str, Outcome] = {n.id: Outcome(n, level=level) for n in scenarios}

    async def task(scenario: Scenario) -> Trace:
        outcome = side[scenario.id]
        if progress:
            await progress(scenario.id)
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="asm-bench-") as folder:
            app = ScratchApp(Path(folder), settings, world, transport=transport)
            await app.start()
            try:
                trace = await play(scenario, app)
                outcome.llm_calls = await app.llm_calls()
            finally:
                await app.stop()
        outcome.duration_s = round(time.monotonic() - started, 1)
        outcome.transcript = transcript(trace)
        return trace

    dataset: Dataset[Scenario, Trace, None] = Dataset(
        name=f"{model}",
        cases=[Case(name=s.id, inputs=s) for s in scenarios],
        evaluators=[HardChecks()],
    )
    report = await dataset.evaluate(task, name=model, max_concurrency=1, progress=False)
    for case in report.cases:
        outcome = side[case.name]
        outcome.checks = [
            {"label": r.name, "passed": bool(r.value), "detail": r.reason or ""}
            for r in case.assertions.values()
        ]
        if case.output.error:
            outcome.error = case.output.error
        outcome.rescore()
    for failure in report.failures:
        outcome = side[failure.name]
        outcome.error = failure.error_message
        outcome.checks = [
            {"label": c.label, "passed": False, "detail": "the scenario did not finish"}
            for c in outcome.scenario.checks
        ]
        outcome.rescore()
    return [side[s.id] for s in scenarios]


def judge_config(owner: Settings) -> LLMSettings:
    """The judge's connection: the benchmark settings, with the main model's URL and key where
    they are empty; the main model's sampling and timeouts otherwise (not its context size: the
    judge needs no window)."""
    bench = owner.benchmark
    return owner.llm.model_copy(
        update={
            "base_url": bench.judge_base_url.strip() or owner.llm.base_url,
            "api_key": bench.judge_api_key
            if bench.judge_api_key.get_secret_value()
            else owner.llm.api_key,
            "model": bench.judge_model.strip(),
            "context_size": None,
        }
    )


async def judge_dialogs(
    outcomes: list[Outcome],
    *,
    owner: Settings,
    transport: httpx.AsyncBaseTransport | None = None,
) -> None:
    """Pass 2: the judge rates the dialogs (`JUDGED` categories); sets `judge` and the score of
    each. Raises `JudgeFailed` when a rating could not be had."""
    dialogs = [o for o in outcomes if o.scenario.category in JUDGED and o.scenario.judge]
    if not dialogs:
        return
    cfg = judge_config(owner)
    hub = ModelHub(Settings(llm=cfg), transport=transport)
    try:
        judge_model = hub.model("main")
        settings = hub.settings("main")
        by_id = {o.scenario.id: o for o in dialogs}
        dataset: Dataset[str, str, None] = Dataset(
            name="judge",
            cases=[
                Case(
                    name=o.scenario.id,
                    inputs=o.transcript,
                    evaluators=[
                        LLMJudge(
                            rubric=str(o.scenario.judge),
                            model=judge_model,
                            model_settings=settings,
                            score={"evaluation_name": "quality", "include_reason": True},
                            assertion=False,
                        )
                    ],
                )
                for o in dialogs
            ],
        )

        async def same(conversation: str) -> str:
            return conversation

        report = await dataset.evaluate(same, name="judge", max_concurrency=1, progress=False)
    finally:
        await hub.aclose()
    for case in report.cases:
        result = case.scores.get("quality")
        if result is None:
            reasons = "; ".join(f.error_message for f in case.evaluator_failures)
            raise JudgeFailed(f"{case.name}: the judge gave no rating ({reasons or 'no reason'})")
        outcome = by_id[case.name]
        outcome.judge = {"score": float(result.value), "reason": result.reason or ""}
        outcome.rescore()
    for failure in report.failures:  # pragma: no cover - the task returns its input
        raise JudgeFailed(f"{failure.name}: {failure.error_message}")
