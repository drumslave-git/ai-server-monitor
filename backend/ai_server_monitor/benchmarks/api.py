"""HTTP API of the Benchmarks page: what can be run, starting and stopping a run, the results."""

from __future__ import annotations

import asyncio
import json
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Base64Bytes, BaseModel, Field, field_validator, model_validator

from .compare import NothingShared
from .compare import compare as compare_results
from .export import Charts, compare_json, compare_pdf, png_size, run_json, run_pdf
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
from .service import BenchmarkService, CannotStart, judge_ready
from .store import BenchmarkStore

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
    server: str = Field(description="The server's name in Settings → LLM servers.")
    used_by: list[str] = Field(description="Which of the app's models use this server.")
    models: list[str]
    context_sizes: dict[str, int] = Field(
        default_factory=dict,
        description="The context size typed in Settings → LLM servers, by model name.",
    )
    pause_during_benchmarks: bool = Field(
        default=False,
        description="A run with a model of this server pauses the app's own use of the LLM.",
    )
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
    judge_server: str = Field(description="The judge's server in Settings → LLM servers.")
    judge_ready: bool = Field(
        description="The judge is a model of a listed server (chat models can be rated)."
    )
    servers: list[str] = Field(
        description="The names of the servers of Settings → LLM servers, as they are now."
    )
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


class Reading(BaseModel):
    """One hardware reading over a thinking level, summed up."""

    avg: float
    peak: float


class LevelHardware(BaseModel):
    """What the host did while a level was played (readings every few seconds, all programs
    together); a reading the host could not give is None (no GPU, no power report)."""

    n: int = Field(description="How many readings.")
    gpu_util: Reading | None = Field(default=None, description="% busy; the busiest GPU.")
    vram_used: Reading | None = Field(default=None, description="Bytes, all GPUs together.")
    vram_total: int | None = Field(default=None, description="Bytes, all GPUs together.")
    power_w: Reading | None = Field(default=None, description="Watts, all GPUs together.")
    cpu: Reading | None = Field(default=None, description="% of all CPUs.")
    ram_used: Reading | None = Field(default=None, description="Bytes: total minus available.")
    ram_total: int | None = None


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
    hardware: LevelHardware | None = Field(
        default=None,
        description="None: not recorded (a run that did not pause the app, or a run from before).",
    )
    left_out: int = Field(
        default=0,
        description="Compared results only: how many scenarios it played that not every compared "
        "column did; its scores, verdict and summary are then over the shared ones.",
    )


SamplingSource = Literal["set", "model", "ollama", "server"]


class SamplingValue(BaseModel):
    """The value a sampling parameter had in the run, and where it comes from."""

    setting: float | Literal["auto"] = Field(description="What the app was set to.")
    value: float | None = Field(description="None: the server's own default, not reported.")
    source: SamplingSource = Field(
        description="set: the owner's number. server: the server's own default, which it does not "
        "report. model and ollama: a default read from Ollama in a run from before 0.16.0."
    )
    text: str = Field(description='e.g. "0.2 (set)".')


class ModelFacts(BaseModel):
    """What a run kept about the model: its sampling and the GPUs. The backend, its version, the
    quantization, the size and the context are only in runs from before 0.16.0 (the app no longer
    asks the server for them)."""

    backend: Literal["ollama", "llama-server"] | None = None
    version: str | None = None
    quantization: str | None = None
    parameter_size: str | None = None
    context_max: int | None = Field(default=None, description="The model's largest context.")
    context_loaded: int | None = Field(
        default=None, description="The context the backend loaded it with."
    )
    sampling: dict[str, SamplingValue] = Field(
        description="temperature, top_p and top_k as used in the run."
    )
    gpus: list[str] = Field(description="The GPUs of the host, as they are named.")


class ModelRun(BaseModel):
    id: int
    run_id: int
    position: int
    server: str | None = Field(
        default=None,
        description="The server's name in Settings → LLM servers; None: a model played before "
        "0.22.0 at an address no server has (base_url says where).",
    )
    base_url: str
    model: str
    role: Played = "chat"
    context_size: int | None = Field(
        default=None,
        description="The context window typed for a chat model of this run (None: a decision "
        "model, or a run from before 0.16.0).",
    )
    status: ModelStatus
    phase: str = Field(description="What it is doing now (while running).")
    started_at: float | None = None
    finished_at: float | None = None
    levels: list[LevelRun] = Field(description="One per thinking level it was played at.")
    levels_note: str | None = Field(
        default=None,
        description="Runs from before 0.16.0: why it was played at fewer levels than ticked.",
    )
    facts: ModelFacts | None = Field(
        default=None, description="None: not recorded (a run from before)."
    )
    error: str | None = None


class HardwarePoint(BaseModel):
    t: float = Field(description="Seconds since the first reading of the level.")
    gpu_util: float | None = None
    vram_used: int | None = None
    power_w: float | None = None
    cpu: float | None = None
    ram_used: int | None = None


class HardwareLevelSeries(BaseModel):
    level: Level | None = None
    vram_total: int | None = None
    ram_total: int | None = None
    points: list[HardwarePoint]


class HardwareSeries(BaseModel):
    """The readings of a model, one series per thinking level (for the chart)."""

    levels: list[HardwareLevelSeries]


class ModelDetail(ModelRun):
    scenarios: list[ScenarioResult]


class RunHead(BaseModel):
    """A run without its models."""

    id: int
    status: RunStatus
    started_at: float
    finished_at: float | None = None
    judge: str = Field(description='The judge as "server · model" (just the model before 0.22.0).')
    pass_score: int
    levels: list[Level] | None = Field(
        default=None, description="The thinking levels ticked; None: an old run."
    )
    attempts: int | None = Field(
        default=None, description="Times each scenario was played; None: an old run (once)."
    )
    error: str | None = None


class Run(RunHead):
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


class StoredResult(BaseModel):
    """A stored result: one model of a run (a server + model played as chat or decision model),
    with what tells it apart from the other results of the same model."""

    id: int = Field(description="The model of the run: what compare takes.")
    run_id: int
    server: str | None = Field(default=None, description="None: see ModelRun.server.")
    base_url: str
    model: str
    role: Played = "chat"
    context_size: int | None = None
    status: ModelStatus
    started_at: float | None = None
    finished_at: float | None = None
    run_started_at: float
    run_status: RunStatus
    attempts: int | None = Field(default=None, description="None: an old run (once).")
    levels: list[Level | None] = Field(description="The thinking levels it played.")
    scenarios: int = Field(description="How many scenarios (or cases) it played.")


class ResultList(BaseModel):
    items: list[StoredResult] = Field(description="The newest first.")


class Result(ModelRun):
    """A compared result: a model of a run with its levels and the run it is from."""

    run: RunHead


class Comparison(BaseModel):
    results: list[Result] = Field(
        description="In the order asked for; each level is a column of the comparison."
    )
    scenarios: list[ScenarioStat] = Field(description="Every scenario each column played.")
    shared: list[str] = Field(
        description="The scenario ids every column played (the rest are not in all results)."
    )


class Pick(BaseModel):
    server: str = Field(min_length=1, description="The server's name in Settings → LLM servers.")
    model: str = Field(min_length=1)
    role: Played = Field(default="chat", description="How the model is played in this run.")
    context_size: int | None = Field(
        default=None,
        gt=0,
        description="The model's context window in tokens, as configured on the server. Required "
        "for a chat model (the scratch app is sized from it); a decision model needs none.",
    )

    @model_validator(mode="after")
    def _chat_needs_a_window(self) -> Pick:
        if self.role == "chat" and self.context_size is None:
            raise ValueError("Required for a chat model: its context size.")
        return self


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
        judge_server=settings.benchmark.judge_server,
        judge_ready=judge_ready(settings),
        servers=[s.name for s in settings.servers.servers],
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
    """The servers of Settings → LLM servers with the models each offers."""
    return BackendList(items=[Backend(**b) for b in await _service(request).listing()])


@router.get("/api/benchmarks/runs")
async def list_runs(request: Request) -> RunList:
    """Every run, the newest first, with its models (their scores, speed and verdicts)."""
    return RunList(items=[Run.model_validate(r) for r in await _service(request).store.runs()])


@router.get("/api/benchmarks/results")
async def list_results(request: Request) -> ResultList:
    """Every stored result (a model of a run), the newest first: what can be compared. Re-runs
    of a server + model keep every result."""
    rows = await _service(request).store.results()
    return ResultList(items=[StoredResult.model_validate(r) for r in rows])


ResultIds = Annotated[
    list[int], Query(min_length=1, description="Stored results (models of runs) to compare.")
]

NOTHING_SHARED = "NOTHING_SHARED"
TOO_FEW = "Pick two or more results, or one played at two or more thinking levels."


@router.get("/api/benchmarks/compare")
async def compare(request: Request, ids: ResultIds) -> Comparison:
    """Stored results side by side, a column to each at each thinking level it played (two or
    more columns; 400 for fewer or for chat and decision models mixed, 400 with the code
    NOTHING_SHARED for results with no scenario in common, those that played nothing included).
    Results that played different scenarios are compared over the ones every column played: the
    others are listed as not in all results, and each level says how many it left out."""
    store = _service(request).store
    wanted = list(dict.fromkeys(ids))
    results = await store.results_by_ids(wanted)
    found = {r["id"] for r in results}
    if (missing := next((i for i in wanted if i not in found), None)) is not None:
        raise HTTPException(status_code=404, detail=f"no benchmark result {missing}")
    if sum(len(r["levels"]) or 1 for r in results) < 2:
        raise HTTPException(status_code=400, detail=TOO_FEW)
    rows = await store.result_scenarios(wanted)
    try:
        comparison = compare_results(results, rows)
    except NothingShared as exc:
        # a code of its own: the page tells this refusal from any other 400
        detail = {"code": NOTHING_SHARED, "message": str(exc)}
        raise HTTPException(status_code=400, detail=detail) from None
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    return Comparison.model_validate(comparison)


@router.post("/api/benchmarks/runs", status_code=202)
async def start_run(request: Request, body: StartRequest) -> Run:
    """Start a run over the picked models (one after another). It takes the benchmark lock; when
    a server of the run has "pause the app during benchmarks" on, it also turns "pause LLM" on
    until it ends."""
    service = _service(request)
    try:
        run_id = await service.begin(
            [(p.server, p.model, p.role, p.context_size) for p in body.models],
            body.levels,
            body.attempts,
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


async def _hardware_series(store: BenchmarkStore, model: dict) -> HardwareSeries:
    by_level: dict[int, HardwareLevelSeries] = {}
    for level in model["levels"]:
        by_level[level["id"]] = HardwareLevelSeries(level=level["level"], points=[])
    first: dict[int, float] = {}
    for row in await store.samples(model["id"]):
        series = by_level[row["level_id"]]
        start = first.setdefault(row["level_id"], row["ts"])
        series.vram_total = series.vram_total or row["vram_total"]
        series.ram_total = series.ram_total or row["ram_total"]
        series.points.append(
            HardwarePoint(
                t=round(row["ts"] - start, 1),
                gpu_util=row["gpu_util"],
                vram_used=row["vram_used"],
                power_w=row["power_w"],
                cpu=row["cpu"],
                ram_used=row["ram_used"],
            )
        )
    return HardwareSeries(levels=list(by_level.values()))


@router.get("/api/benchmarks/models/{model_id}/hardware")
async def get_hardware(request: Request, model_id: int) -> HardwareSeries:
    """Every hardware reading taken while the model played, by thinking level."""
    store = _service(request).store
    model = await store.model(model_id)
    if model is None:
        raise HTTPException(status_code=404, detail=f"no benchmark model {model_id}")
    return await _hardware_series(store, model)


Saved = Annotated[Literal["json", "pdf"], Query(alias="format", description="The file to save.")]


def _file(body: bytes, kind: Literal["json", "pdf"], name: str) -> Response:
    return Response(
        body,
        media_type="application/pdf" if kind == "pdf" else "application/json",
        headers={"Content-Disposition": f'attachment; filename="{name}.{kind}"'},
    )


async def _readings(store: BenchmarkStore, runs: list[dict]) -> dict[int, dict]:
    """The hardware readings of every model of the runs, by model id."""
    out = {}
    for run in runs:
        for m in run["models"]:
            detail = await store.model(m["id"])
            out[m["id"]] = (await _hardware_series(store, detail)).model_dump(mode="json")
    return out


def _finished(run: dict) -> None:
    """A run that is still going cannot be saved: what it holds is not final."""
    if run["status"] == "running":
        raise HTTPException(
            status_code=409,
            detail=f"Run #{run['id']} is still running: save it once it has ended or been stopped.",
        )


class ChartImage(BaseModel):
    """One chart of the model page, drawn by the page."""

    model_id: int = Field(description="The model of the run the chart is of.")
    level: str | None = Field(
        default=None, description="The thinking level it was drawn for (none: as configured)."
    )
    image: Base64Bytes = Field(description="The picture: a PNG, base64 encoded.")

    @field_validator("image")
    @classmethod
    def _png(cls, image: bytes) -> bytes:
        try:
            png_size(image)
        except ValueError as e:
            raise ValueError("the chart is not a PNG picture") from e
        return image


class SavedCharts(BaseModel):
    charts: list[ChartImage] = Field(
        default_factory=list,
        description="The charts of the hardware readings, in the order the page shows them.",
    )

    def by_model(self) -> Charts:
        out: Charts = {}
        for c in self.charts:
            out.setdefault((c.model_id, c.level), []).append(c.image)
        return out


async def _run_pdf(request: Request, run_id: int, charts: Charts) -> Response:
    store = _service(request).store
    run = await store.run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"no benchmark run {run_id}")
    _finished(run)
    stats = await store.scenario_stats([run_id])
    body = await asyncio.to_thread(
        run_pdf, Run.model_validate(run).model_dump(mode="json"), stats, charts
    )
    return _file(body, "pdf", f"benchmark-run-{run_id}")


@router.post("/api/benchmarks/runs/{run_id}/export", response_class=Response)
async def export_run_pdf(request: Request, run_id: int, body: SavedCharts) -> Response:
    """The run as a PDF with the charts the page drew of its hardware readings (409 while it
    runs). The same file as `GET .../export?format=pdf`, which has no charts."""
    return await _run_pdf(request, run_id, body.by_model())


@router.get("/api/benchmarks/runs/{run_id}/export", response_class=Response)
async def export_run(request: Request, run_id: int, kind: Saved = "json") -> Response:
    """The run as a file to save, once it has finished or been stopped (409 while it runs).
    JSON: everything stored (every scenario with its checks, rating and transcript, the hardware
    readings). PDF: the tables of the run page, without its charts (the page sends those: POST)."""
    if kind == "pdf":
        return await _run_pdf(request, run_id, {})
    store = _service(request).store
    run = await store.run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"no benchmark run {run_id}")
    _finished(run)
    name = f"benchmark-run-{run_id}"
    hardware = await _readings(store, [run])
    details = []
    for m in run["models"]:
        detail = await store.model(m["id"])
        details.append(ModelDetail.model_validate(detail).model_dump(mode="json"))
    whole = {**Run.model_validate(run).model_dump(mode="json"), "models": details}
    text = json.dumps(run_json(whole, hardware), ensure_ascii=False, indent=2)
    return _file(text.encode(), kind, name)


async def _comparison(request: Request, ids: list[int]) -> tuple[dict, str]:
    """The comparison to save, and its file name; 409 if a result's run is still going."""
    comparison = (await compare(request, ids)).model_dump(mode="json")
    for result in comparison["results"]:
        _finished(result["run"])
    name = "benchmark-compare-" + "-".join(str(r["id"]) for r in comparison["results"])
    return comparison, name


async def _compare_pdf(request: Request, ids: list[int], charts: Charts) -> Response:
    comparison, name = await _comparison(request, ids)
    return _file(await asyncio.to_thread(compare_pdf, comparison, charts), "pdf", name)


@router.post("/api/benchmarks/compare/export", response_class=Response)
async def export_compare_pdf(request: Request, ids: ResultIds, body: SavedCharts) -> Response:
    """The comparison as a PDF with the charts the page drew of the hardware readings of the
    compared results (409 if the run of one is still going)."""
    return await _compare_pdf(request, ids, body.by_model())


@router.get("/api/benchmarks/compare/export", response_class=Response)
async def export_compare(request: Request, ids: ResultIds, kind: Saved = "json") -> Response:
    """The comparison of stored results as a file to save: the same data as the compare page
    (409 if the run of one is still going). PDF: without charts (the page sends those: POST)."""
    if kind == "pdf":
        return await _compare_pdf(request, ids, {})
    comparison, name = await _comparison(request, ids)
    return _file(
        json.dumps(compare_json(comparison), ensure_ascii=False, indent=2).encode(), kind, name
    )
