"""HTTP API of the checks and summaries."""

from __future__ import annotations

import time
from typing import Annotated, Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field

from ..agent.safety import Scrubber
from ..agent.tools import app_shell
from ..context import AppContext
from ..mcp_client.api import page
from ..mcp_client.turn import classify
from . import script as scripts
from .examples import BY_SLUG, EXAMPLES, Example
from .schemas import (
    CheckTestRequest,
    CheckTestResult,
    ExampleAdd,
    ExampleOut,
    Job,
    JobCreate,
    JobList,
    JobParam,
    JobRun,
    JobRunList,
    JobSecret,
    JobUpdate,
    PerfResponse,
    PerfSeries,
    RunStarted,
    Tile,
    job_out,
)
from .script_mcp import tokens
from .store import JobError, UnknownDomain

router = APIRouter()

TILE_HOURS = 24
"""The span of the points on a check's tile."""


def _ctx(request: Request) -> AppContext:
    return request.app.state.ctx


def _params(script: str, values: dict[str, str]) -> list[JobParam]:
    try:
        declared = scripts.declarations(script)[0]
    except ValueError:
        return []
    return [
        JobParam(name=p.name, default=p.default, description=p.description,
                 value=str(values.get(p.name, p.default)))
        for p in declared
    ]  # fmt: skip


def _secrets(ctx: AppContext, script: str) -> list[JobSecret]:
    try:
        declared = scripts.declarations(script)[1]
    except ValueError:
        return []
    have = ctx.settings.scripts.secret_map()
    return [
        JobSecret(name=d.name, description=d.description, configured=bool(have.get(d.name)))
        for d in declared
    ]


async def _out(
    ctx: AppContext,
    job: dict[str, Any],
    latest: dict[str, dict[str, Any]],
    running: dict[str, int],
    summaries: dict[str, list[str]],
) -> Job:
    slug = job["slug"]
    script = job.get("script") or ""
    example = BY_SLUG.get(job["example"]) if job.get("example") else None
    out = job_out(
        {
            **job,
            "params": _params(script, job["params"]) if job["kind"] == "check" else [],
            "secrets": _secrets(ctx, script) if job["kind"] == "check" else [],
            "summaries": summaries.get(slug, []),
            "example_update": example is not None
            and example.content_hash != job.get("example_hash"),
        },
        latest.get(slug),
        ctx.job_next_run(slug),
        running.get(slug),
    )
    out.notice = job.get("notice")
    return out


async def _summaries_of(ctx: AppContext, jobs: list[dict[str, Any]]) -> dict[str, list[str]]:
    """check slug -> the summaries that read it."""
    out: dict[str, list[str]] = {}
    for j in jobs:
        if j["kind"] == "summary":
            for m in j["members"]:
                out.setdefault(m, []).append(j["slug"])
    return out


async def _job(ctx: AppContext, slug: str, notice: str | None = None) -> Job:
    store = ctx.jobs.store
    job = await store.get(slug)
    if job is None:
        raise HTTPException(status_code=404, detail=f"no job {slug!r}")
    return await _out(
        ctx,
        {**job, "notice": notice},
        await store.latest_runs(),
        await store.running_runs(),
        await _summaries_of(ctx, await store.list()),
    )


async def _exists(ctx: AppContext, slug: str) -> dict[str, Any]:
    job = await ctx.jobs.store.get(slug)
    if job is None:
        raise HTTPException(status_code=404, detail=f"no job {slug!r}")
    return job


@router.get("/api/jobs")
async def list_jobs(request: Request) -> JobList:
    """Every summary, then every check, with its newest finished run (without output) and
    next scheduled time."""
    ctx = _ctx(request)
    store = ctx.jobs.store
    jobs = await store.list()
    latest = await store.latest_runs()
    running = await store.running_runs()
    summaries = await _summaries_of(ctx, jobs)
    return JobList(jobs=[await _out(ctx, j, latest, running, summaries) for j in jobs])


@router.post("/api/jobs", status_code=201)
async def create_job(request: Request, body: JobCreate) -> Job:
    """A new check (`kind` check: a script on its own schedule) or summary (`kind` summary: the
    model's write-up over its `members`' runs). The script is validated like a save."""
    ctx = _ctx(request)
    try:
        job = await ctx.jobs.store.create(body.model_dump(), created_by="user")
    except UnknownDomain as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except JobError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    await ctx.jobs_changed()
    return await _job(ctx, body.slug, job.get("notice"))


class ClassifyRequest(BaseModel):
    prompt: str = Field(min_length=1, max_length=8000)


class ClassifyResult(BaseModel):
    domains: list[str]
    """The domains the summary's prompt needs (empty: none, or there are no domains with tools)."""


@router.post("/api/jobs/classify-domains")
async def classify_domains(request: Request, body: ClassifyRequest) -> ClassifyResult:
    """The form's "Classify" button: the decision model picks, among the domains with at
    least one enabled tool, the MCP domains a summary's prompt needs (nothing is saved)."""
    ctx = _ctx(request)
    tools = await page(ctx)
    on = {t.domain_id for t in tools.tools if t.enabled and t.domain_id is not None}
    domains = [d.model_dump() for d in tools.domains if d.id in on]
    if not domains:
        return ClassifyResult(domains=[])
    try:
        picked = await classify(ctx.models.model("decision"), domains, body.prompt)
    except Exception as exc:
        raise HTTPException(
            status_code=502, detail=f"classification failed: {type(exc).__name__}: {exc}"
        ) from None
    return ClassifyResult(domains=picked)


@router.post("/api/checks/test")
async def test_check(request: Request, body: CheckTestRequest) -> CheckTestResult:
    """Run an unsaved script once, like a scheduled run but with `ASM_SINCE` and `ASM_CHECK`
    empty. Nothing is stored. A declared secret that Settings lacks is left unset and named in
    `secrets` (`configured: false`)."""
    ctx = _ctx(request)
    try:
        scripts.validate(body.script)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    settings = ctx.settings
    timeout = body.timeout_s or settings.chat.command_timeout.total_seconds()
    values = body.params or {}
    with tokens.grant(ctx.bootstrap.port) as access:
        ran, result = await scripts.run_check(
            app_shell(ctx),
            body.script,
            values=values,
            secrets=settings.scripts.secret_map(),
            since=None,
            slug=None,
            timeout_s=timeout,
            mcp=access,
            scrub=Scrubber(settings).text,
        )
    return CheckTestResult(
        status=result.status,
        summary=result.summary,
        findings=result.findings,
        perf=result.perf,
        exit_code=ran.exit_code,
        output=ran.output,
        output_bytes=ran.output_bytes,
        duration_s=round(ran.duration_s, 2),
        error=result.error,
        params=_params(body.script, values),
        secrets=_secrets(ctx, body.script),
    )


def _series(points: list[dict[str, Any]]) -> list[PerfSeries]:
    """The perf points of a check's runs as one series per label; the thresholds, unit and
    range come from the newest run that has the label."""
    by_label: dict[str, PerfSeries] = {}
    for point in points:  # oldest first
        for item in point["perf"]:
            if item.get("value") is None:
                continue
            label = item["label"]
            series = by_label.get(label)
            if series is None:
                series = by_label[label] = PerfSeries(label=label, points=[])
            series.points.append((point["started"], item["value"]))
            series.value = item["value"]
            series.uom = item.get("uom") or ""
            for key in ("warn", "crit", "warn_value", "crit_value", "min", "max"):
                setattr(series, key, item.get(key))
    return list(by_label.values())


@router.get("/api/jobs/{slug}/perf")
async def job_perf(
    request: Request, slug: str, hours: Annotated[int, Query(ge=1, le=24 * 366)] = 24
) -> PerfResponse:
    """The performance data of the check's runs in the last `hours`, one series per label."""
    ctx = _ctx(request)
    await _exists(ctx, slug)
    points = await ctx.jobs.store.perf_points(slug, time.time() - hours * 3600)
    return PerfResponse(series=_series(points))


@router.get("/api/checks/tiles")
async def tiles(request: Request) -> list[Tile]:
    """Every enabled check with performance data in the last day: its status, last run and
    one series per metric."""
    ctx = _ctx(request)
    store = ctx.jobs.store
    latest = await store.latest_runs()
    since = time.time() - TILE_HOURS * 3600
    out = []
    for job in await store.list():
        if job["kind"] != "check" or not job["enabled"]:
            continue
        series = _series(await store.perf_points(job["slug"], since))
        if not series:
            continue
        last = latest.get(job["slug"])
        out.append(
            Tile(
                slug=job["slug"],
                name=job["name"],
                status=last["status"] if last else None,
                last_run=last["started"] if last else None,
                metrics=series,
            )
        )
    return out


@router.get("/api/jobs/runs/{run_id}")
async def get_run(request: Request, run_id: int) -> JobRun:
    """One run, with the check's whole output."""
    run = await _ctx(request).jobs.store.get_run(run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"no run {run_id}")
    return JobRun.model_validate(run)


@router.get("/api/jobs/{slug}")
async def get_job(request: Request, slug: str) -> Job:
    return await _job(_ctx(request), slug)


@router.patch("/api/jobs/{slug}")
async def update_job(request: Request, slug: str, body: JobUpdate) -> Job:
    """Change the given fields. A changed script is validated; the values of parameters it no
    longer declares are dropped, and `notice` says so."""
    ctx = _ctx(request)
    await _exists(ctx, slug)
    try:
        job = await ctx.jobs.store.update(slug, body.model_dump(exclude_unset=True))
    except UnknownDomain as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from None
    except JobError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    await ctx.jobs_changed()
    return await _job(ctx, slug, job.get("notice"))


@router.delete("/api/jobs/{slug}", status_code=204)
async def delete_job(request: Request, slug: str) -> Response:
    """A check or summary and its runs. Deleting a check removes it from the summaries."""
    ctx = _ctx(request)
    await _exists(ctx, slug)
    try:
        await ctx.jobs.store.delete(slug)
    except JobError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    await ctx.jobs_changed()
    return Response(status_code=204)


@router.post("/api/jobs/{slug}/run", status_code=202)
async def run_job(request: Request, slug: str) -> RunStarted:
    """Start a run now (also when the job is disabled or automation is paused). Returns the
    run id at once; `job.started` / `job.finished` events follow on /api/stream."""
    ctx = _ctx(request)
    await _exists(ctx, slug)
    return RunStarted(run_id=await ctx.jobs.start(slug, "manual"))


@router.get("/api/jobs/{slug}/runs")
async def list_runs(
    request: Request,
    slug: str,
    limit: Annotated[int, Query(ge=1, le=200)] = 20,
    status: Literal["running", "ok", "warn", "crit", "error"] | None = None,
    trigger: Literal["schedule", "manual", "llm"] | None = None,
) -> JobRunList:
    """The job's runs, newest first (a running one included), without a check's output (the run
    detail has it). `status` and `trigger` keep only the runs with that status / that trigger
    (the newest `limit` of them)."""
    ctx = _ctx(request)
    await _exists(ctx, slug)
    return JobRunList(
        items=[
            JobRun.model_validate(r)
            for r in await ctx.jobs.store.runs(slug, limit, status, trigger)
        ]
    )


def _example_out(ctx: AppContext, example: Example, jobs: list[dict[str, Any]]) -> ExampleOut:
    is_check = example.kind == "check"
    return ExampleOut(
        slug=example.slug,
        name=example.name,
        kind=example.kind,
        text=example.text,
        note=example.note,
        interval_s=example.interval_s,
        cron=example.cron,
        notify=example.notify,
        members=list(example.members),
        params=_params(example.text, {}) if is_check else [],
        secrets=_secrets(ctx, example.text) if is_check else [],
        hash=example.content_hash,
        copies=[j["slug"] for j in jobs if j.get("example") == example.slug],
    )


@router.get("/api/examples")
async def list_examples(request: Request) -> list[ExampleOut]:
    """The gallery: the example checks and summaries, with the owner's copies of each."""
    ctx = _ctx(request)
    jobs = await ctx.jobs.store.list()
    return [_example_out(ctx, e, jobs) for e in EXAMPLES]


@router.post("/api/examples/{slug}/add", status_code=201)
async def add_example(request: Request, slug: str, body: ExampleAdd | None = None) -> Job:
    """Copy an example to the owner's jobs (its schedule and notify, a summary's members that
    exist). `slug` in the body: another slug for the copy, needed when the example's own is
    taken (409)."""
    ctx = _ctx(request)
    example = BY_SLUG.get(slug)
    if example is None:
        raise HTTPException(status_code=404, detail=f"no example {slug!r}")
    new = body.slug if body and body.slug else None
    try:
        job = await ctx.jobs.store.add_example(example, new)
    except JobError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    await ctx.jobs_changed()
    return await _job(ctx, job["slug"])


@router.post("/api/jobs/{slug}/update-from-example")
async def update_from_example(request: Request, slug: str) -> Job:
    """Replace the copy's script and note (a summary's prompt) with the example's current text.
    Schedule, parameter values, notify, enabled and members stay."""
    ctx = _ctx(request)
    job = await _exists(ctx, slug)
    example = BY_SLUG.get(job["example"] or "")
    if example is None:
        raise HTTPException(status_code=409, detail=f"{slug!r} is not a copy of an example")
    try:
        await ctx.jobs.store.update_from_example(slug, example)
    except JobError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from None
    await ctx.jobs_changed()
    return await _job(ctx, slug)
