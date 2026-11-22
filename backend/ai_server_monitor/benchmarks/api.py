"""HTTP API of the Benchmarks page: what can be run, starting and stopping a run, the results."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from .runner import judge_config
from .scenarios import CATEGORIES, DECIDE_CATEGORIES, JUDGED
from .score import (
    DECISION_MODEL,
    DECISION_MODEL_TEXT,
    DEFAULT_ATTEMPTS,
    LABELS,
    LEVELS,
    MAX_ATTEMPTS,
    ROLE_TEXT,
    ROLES,
)
from .service import BenchmarkService, CannotStart

router = APIRouter()

RunStatus = Literal["running", "done", "stopped", "interrupted", "error"]
ModelStatus = Literal["queued", "running", "judging", "done", "failed", "stopped"]
Level = Literal["auto", "none", "low", "medium", "high"]
"""A thinking level: the `reasoning_effort` sent to the model (auto = none sent)."""
Played = Literal["chat", "decision"]
"""How a model is played: as a chat model (the scenarios) or as a decision model (the small
structured calls the app makes with it)."""


def _service(request: Request) -> BenchmarkService:
    return request.app.state.benchmarks


class Backend(BaseModel):
    base_url: str
    used_by: list[str] = Field(description="Which of the app's models use this endpoint.")
    models: list[str]
    error: str | None = Field(default=None, description="Why the models could not be listed.")


class BackendList(BaseModel):
    items: list[Backend]


class Category(BaseModel):
    id: str
    label: str
    played_as: Played = Field(description="The kind of model that plays this category.")
    scenarios: int = Field(description="Scenarios (chat) or cases (decision).")
    judged: bool = Field(description="The judge model rates the answers of this category.")


class Role(BaseModel):
    id: Literal["worker", "main", "decision", "decision_model"]
    played_as: Played = Field(description="The kind of model that is rated for this role.")
    text: str
    categories: list[str] = Field(description="The categories that must reach the pass score.")


class Setup(BaseModel):
    judge_model: str = Field(
        description="Empty: no judge picked; only a run of decision models only can start."
    )
    judge_base_url: str
    pass_score: int
    levels: list[Level] = Field(description="The thinking levels a run can play.")
    default_attempts: int = Field(description="How many times each scenario is played, unless set.")
    max_attempts: int = Field(description="The most attempts a run can ask for.")
    categories: list[Category]
    roles: list[Role]
    running_run_id: int | None


class Speed(BaseModel):
    tokens_per_s: float | None = None
    ttft_ms: int | None = None
    wall_s: float
    requests: int
    completion_tokens: int


class Fit(BaseModel):
    fits: bool | None = Field(description="None: not rated (a category had no scenarios).")
    reason: str


class CheckResult(BaseModel):
    label: str
    passed: bool
    detail: str


class Rating(BaseModel):
    score: float = Field(description="0-1")
    reason: str


class ScenarioResult(BaseModel):
    id: int
    scenario_id: str
    category: str
    title: str
    score: float = Field(description="0-100")
    attempt: int = Field(default=1, description="Which attempt of the scenario this is (from 1).")
    checks: list[CheckResult]
    judge: Rating | None = None
    transcript: str
    duration_s: float
    error: str | None = None
    level: Level | None = Field(
        default=None, description="The thinking level it was played at; None: an old run."
    )
    reasoning_chars: int | None = Field(default=None, description="Characters of reasoning.")
    tokens_out: int | None = Field(default=None, description="Tokens the model wrote.")
    answer_issue: Literal["empty", "limit"] | None = Field(
        default=None, description="Empty: it thought and said nothing. Limit: cut off by the limit."
    )


Range = Annotated[list[float], Field(min_length=2, max_length=2)]
"""[lowest, highest] over the attempts."""


class LevelSummary(BaseModel):
    """Each number is made per attempt and shown as the median over the attempts."""

    score: float | None = Field(default=None, description="0-100, mean of the scenarios.")
    score_range: Range | None = Field(default=None, description="None: played once.")
    pass_rate: float | None = Field(
        default=None, description="0-100, share of scenarios that reach the pass score."
    )
    median_s: float | None = Field(default=None, description="Median time of a scenario.")
    time_range: Range | None = Field(default=None, description="Of median_s; None: played once.")
    tokens_out: int
    reasoning_chars: int
    empty: int = Field(description="Scenarios that ended with an empty answer (all attempts).")
    limit: int = Field(description="Scenarios cut off by the output limit (all attempts).")
    failed: int = Field(description="Scenarios that errored (all attempts).")
    attempts: int = Field(default=1, description="How many times each scenario was played.")


class Spread(BaseModel):
    """The lowest and highest over the attempts; left out where fewer than two measured it."""

    scores: dict[str, Range] = Field(description="Per category.")
    tokens_per_s: Range | None = None
    ttft_ms: Range | None = None


class LevelRun(BaseModel):
    id: int
    position: int
    level: Level | None = Field(
        default=None, description="None: an old run, played as configured then (not recorded)."
    )
    scores: dict[str, float] | None = Field(default=None, description="0-100 per category.")
    speed: Speed | None = None
    verdict: dict[str, Fit] | None = Field(default=None, description="Per role.")
    invalid: int | None = Field(
        default=None, description="Decision model: replies that could not be used."
    )
    summary: LevelSummary | None = None
    spread: Spread | None = Field(
        default=None, description="Over the attempts (scores, speed); None: played once."
    )


class ModelRun(BaseModel):
    id: int
    run_id: int
    position: int
    base_url: str
    model: str
    role: Played = "chat"
    status: ModelStatus
    phase: str = Field(description="What it is doing now (while running).")
    started_at: float | None = None
    finished_at: float | None = None
    levels: list[LevelRun] = Field(description="One per thinking level it was played at.")
    levels_note: str | None = Field(
        default=None, description="Why it was played at fewer levels than ticked."
    )
    error: str | None = None


class ModelDetail(ModelRun):
    scenarios: list[ScenarioResult]


class Run(BaseModel):
    id: int
    status: RunStatus
    started_at: float
    finished_at: float | None = None
    judge: str
    pass_score: int
    levels: list[Level] | None = Field(
        default=None, description="The thinking levels ticked; None: an old run."
    )
    attempts: int | None = Field(
        default=None, description="Times each scenario was played; None: an old run (once)."
    )
    error: str | None = None
    models: list[ModelRun]


class RunList(BaseModel):
    items: list[Run]


class ScenarioStat(BaseModel):
    """One scenario of a model at a level over its attempts: median score and time, lowest and
    highest, how many attempts."""

    model_id: int
    level: Level | None = None
    scenario_id: str
    category: str
    title: str
    score: float
    score_range: Range | None = None
    median_s: float
    time_range: Range | None = None
    attempts: int
    failed: int


class Comparison(BaseModel):
    runs: list[Run] = Field(description="In the order asked for.")
    scenarios: list[ScenarioStat] = Field(description="Of every model of these runs.")


class Pick(BaseModel):
    base_url: str
    model: str = Field(min_length=1)
    role: Played = Field(default="chat", description="How the model is played in this run.")


class StartRequest(BaseModel):
    models: list[Pick] = Field(description="Run one after another, in this order.")
    levels: list[Level] = Field(
        min_length=1, description="The thinking levels every model is played at."
    )
    attempts: int = Field(
        default=DEFAULT_ATTEMPTS,
        ge=1,
        le=MAX_ATTEMPTS,
        description="How many times each scenario is played; scores and speed are the median.",
    )


@router.get("/api/benchmarks/setup")
async def setup(request: Request) -> Setup:
    """What the page needs: the judge, the pass score, the categories and the role table."""
    service = _service(request)
    settings = request.app.state.ctx.settings
    counts: dict[str, int] = {}
    for scenario in service.scenarios():
        counts[scenario.category] = counts.get(scenario.category, 0) + 1
    for case in service.cases():
        counts[case.category] = counts.get(case.category, 0) + 1
    return Setup(
        judge_model=settings.benchmark.judge_model.strip(),
        judge_base_url=judge_config(settings).base_url,
        pass_score=settings.benchmark.pass_score,
        levels=list(LEVELS),  # type: ignore[arg-type]
        default_attempts=DEFAULT_ATTEMPTS,
        max_attempts=MAX_ATTEMPTS,
        categories=[
            Category(
                id=c,
                label=LABELS[c],
                played_as="decision" if c in DECIDE_CATEGORIES else "chat",
                scenarios=counts.get(c, 0),
                judged=c in JUDGED,
            )
            for c in (*CATEGORIES, *DECIDE_CATEGORIES)
        ],
        roles=[
            *(
                Role(id=r, played_as="chat", text=ROLE_TEXT[r], categories=list(ROLES[r]))  # type: ignore[arg-type]
                for r in ROLES
            ),
            Role(
                id=DECISION_MODEL,  # type: ignore[arg-type]
                played_as="decision",
                text=DECISION_MODEL_TEXT,
                categories=list(DECIDE_CATEGORIES),
            ),
        ],
        running_run_id=service.running_run_id,
    )


@router.get("/api/benchmarks/backends")
async def backends(request: Request) -> BackendList:
    """The endpoints of the main and the worker model with the models each offers."""
    return BackendList(items=[Backend(**b) for b in await _service(request).listing()])


@router.get("/api/benchmarks/runs")
async def list_runs(request: Request) -> RunList:
    """Every run, the newest first, with its models (their scores, speed and verdicts)."""
    return RunList(items=[Run.model_validate(r) for r in await _service(request).store.runs()])


@router.get("/api/benchmarks/compare")
async def compare(request: Request, ids: Annotated[list[int], Query(min_length=2)]) -> Comparison:
    """Two or more runs side by side: each with its models, levels, scores, speed and verdicts,
    and every scenario of every model over its attempts."""
    store = _service(request).store
    runs = []
    for run_id in dict.fromkeys(ids):
        run = await store.run(run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"no benchmark run {run_id}")
        runs.append(Run.model_validate(run))
    return Comparison(runs=runs, scenarios=await store.scenario_stats([r.id for r in runs]))


@router.post("/api/benchmarks/runs", status_code=202)
async def start_run(request: Request, body: StartRequest) -> Run:
    """Start a run over the picked models (one after another). It takes the benchmark lock:
    jobs, chat and Telegram are held back until it ends."""
    service = _service(request)
    try:
        run_id = await service.begin(
            [(p.base_url, p.model, p.role) for p in body.models], body.levels, body.attempts
        )
    except CannotStart as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    run = await service.store.run(run_id)
    return Run.model_validate(run)


@router.get("/api/benchmarks/runs/{run_id}")
async def get_run(request: Request, run_id: int) -> Run:
    run = await _service(request).store.run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"no benchmark run {run_id}")
    return Run.model_validate(run)


@router.post("/api/benchmarks/runs/{run_id}/stop")
async def stop_run(request: Request, run_id: int) -> Run:
    """Stop the run in flight; the models that had not finished are stored as stopped."""
    service = _service(request)
    if service.running_run_id != run_id or not await service.stop_run():
        raise HTTPException(status_code=409, detail="That run is not running.")
    run = await service.store.run(run_id)
    return Run.model_validate(run)


@router.delete("/api/benchmarks/runs/{run_id}", status_code=204)
async def delete_run(request: Request, run_id: int) -> Response:
    service = _service(request)
    if service.running_run_id == run_id:
        raise HTTPException(status_code=409, detail="Stop the run before deleting it.")
    if not await service.store.delete_run(run_id):
        raise HTTPException(status_code=404, detail=f"no benchmark run {run_id}")
    return Response(status_code=204)


@router.get("/api/benchmarks/models/{model_id}")
async def get_model(request: Request, model_id: int) -> ModelDetail:
    """One model of a run with every scenario it played: checks, judge rating, transcript."""
    model = await _service(request).store.model(model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"no benchmark model {model_id}")
    return ModelDetail.model_validate(model)
