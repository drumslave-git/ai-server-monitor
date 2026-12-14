"""FastAPI application factory."""

from __future__ import annotations

import os
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any, Literal

import httpx
from fastapi import Body, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError

from . import __version__, api_models
from .actions.api import router as actions_router
from .agent.models import Profile, decision_config, worker_config
from .benchmarks.api import router as benchmarks_router
from .benchmarks.lock import BenchmarkRunning
from .benchmarks.runner import judge_config
from .benchmarks.service import BenchmarkService
from .chat.api import router as chat_router
from .chat.engine import change_shell_offered
from .config import (
    BenchmarkSettings,
    Bootstrap,
    DecisionLLMSettings,
    LLMSettings,
    ModelRole,
    ServersSettings,
    Settings,
    WorkerLLMSettings,
    pattern_problem,
    settings_json_schema,
)
from .conntest import KINDS as TEST_KINDS
from .conntest import run_test
from .context import AppContext
from .hardware import hardware as read_hardware
from .jobs.api import router as jobs_router
from .jobs.proposals_api import router as proposals_router
from .jobs.script_mcp import router as script_mcp_router
from .jobs.status import job_status
from .llm.check import check_model
from .mcp_client.api import router as mcp_router
from .mcp_client.api import sort_tested
from .mcp_client.oauth_api import router as mcp_oauth_router
from .memory.api import router as memory_router
from .outputs.sse import SSE_HEADERS, event_stream, parse_types
from .progress import STREAMED, respond
from .rules.api import router as rules_router
from .settings_store import SettingsStore, merge_secrets
from .tracing.api import router as logs_router
from .tracing.models_api import router as models_router

JsonBody = Annotated[dict[str, Any], Body()]

SECTION_TITLES = {
    "general": "General",
    "servers": "LLM servers",
    "llm": "Main model",
    "worker": "Worker model",
    "decision": "Decision model",
    "chat": "Chat",
    "jobs": "Jobs",
    "storage": "Data retention",
    "logs": "Logs",
    "approvals": "Approvals",
    "outputs": "Outputs",
    "mcp": "MCP servers",
    "benchmark": "Benchmarks",
    "scripts": "Scripts",
}


def _build_commit() -> str | None:
    """Short git commit the image was built from, None for dev runs / unknown builds."""
    raw = os.environ.get("ASM_BUILD_COMMIT", "").strip()
    return None if not raw or raw == "unknown" else raw[:7]


def get_ctx(request: Request) -> AppContext:
    return request.app.state.ctx


MODEL_SECTIONS: dict[Profile, str] = {"main": "llm", "worker": "worker", "decision": "decision"}
"""The settings section of each model profile."""
TestProfile = Literal["main", "worker", "decision", "judge"]
"""What the Test connection button can test: the three models, and the benchmark judge."""
CONTEXT_REQUIRED = (
    "Type this model's context size (as configured on its server) in Settings → LLM servers."
)


def _pick_problems(
    settings: Settings,
    section: str,
    server_name: str,
    model: str,
    sized: bool,
    fields: tuple[str, str] = ("server", "model"),
    *,
    on: bool = True,
) -> list[dict[str, Any]]:
    """What is wrong with one pick of a server and a model (`sized`: it needs a context size),
    at the section's `fields` that hold the server and the model. A model that is switched off
    (`on` False) is not checked: nothing uses its pick."""
    server_at, model_at = [section, fields[0]], [section, fields[1]]
    if not on or not model.strip():
        return []
    if not server_name:
        return [{"loc": server_at, "msg": "Pick the server of this model."}]
    server = settings.servers.server(server_name)
    if server is None:
        return [{"loc": server_at, "msg": f"No server {server_name!r} in LLM servers."}]
    entry = server.model(model.strip())
    if entry is None:
        missing = f"Add {model.strip()} to the models of {server.name} first."
        return [{"loc": model_at, "msg": missing}]
    if sized and entry.context_size is None:
        return [{"loc": model_at, "msg": CONTEXT_REQUIRED}]
    return []


def _role_problems(settings: Settings) -> list[dict[str, Any]]:
    """422 details for the model picks that do not fit the server list: a server that is not
    there, a model not in its server's models, and a missing context size where the model
    needs a window: the main model and a worker model that is on. (A worker or decision model that
    is switched off is not checked: nothing uses its pick. A worker or decision model
    without a server of its own is on the main or worker model's server; the decision model and
    the judge need no window.)"""
    main = settings.llm
    worker, decision = settings.worker, settings.decision
    out = _pick_problems(settings, "llm", main.server, main.model, True)
    out += _pick_problems(
        settings,
        "worker",
        worker.server or main.server,
        worker.model,
        worker.enabled,
        on=worker.enabled,
    )
    out += _pick_problems(
        settings,
        "decision",
        decision.server
        or (worker.server if worker.enabled and worker.model else "")
        or main.server,
        decision.model,
        False,
        on=decision.enabled,
    )
    bench = settings.benchmark
    return out + _pick_problems(
        settings,
        "benchmark",
        bench.judge_server,
        bench.judge_model,
        False,
        ("judge_server", "judge_model"),
    )


NO_OWN_MODEL = {
    "worker": "No worker model set: sub-tasks use the main model.",
    "decision": "No decision model set: the worker model makes these calls.",
}


def _effective(settings: Settings, profile: Profile, own: ModelRole) -> LLMSettings:
    """The given (possibly unsaved) worker or decision model as the agents would use it. The
    switch is taken as on: the button tests the form's model either way."""
    data = {**own.model_dump(), "enabled": True}
    if profile == "decision":
        decision = DecisionLLMSettings.model_validate(data)
        return decision_config(settings.model_copy(update={"decision": decision}))
    worker = WorkerLLMSettings.model_validate(data)
    return worker_config(settings.model_copy(update={"worker": worker}))


def _with_servers(settings: Settings, body: dict[str, Any]) -> Settings:
    """`settings` with the form's (possibly unsaved) server list when the body has one under
    `servers`; masked keys keep the stored ones."""
    draft = body.pop("servers", None)
    if draft is None:
        return settings
    current = settings.servers.model_dump(mode="json", context={"reveal_secrets": True})
    servers = ServersSettings.model_validate(merge_secrets(draft, current))
    return settings.model_copy(update={"servers": servers})


def _friendly(err: dict[str, Any]) -> str:
    if err["type"] == "string_pattern_mismatch":
        problem = pattern_problem(err)
        if problem.startswith("must start"):
            return "Must be a URL starting with http:// or https://"
        return "Required" if problem == "is required" else problem.replace("may", "May", 1)
    if err["type"] == "string_too_short":
        return "Required"
    msg = str(err["msg"])
    return msg.removeprefix("Value error, ")


def _validation_error(exc: ValidationError) -> HTTPException:
    errors = [
        {"loc": [str(p) for p in err["loc"]], "msg": _friendly(err)}  # type: ignore[arg-type]
        for err in exc.errors(include_url=False, include_context=False)  # input: not sent back
    ]
    return HTTPException(status_code=422, detail=errors)


def create_app(
    bootstrap: Bootstrap | None = None,
    *,
    llm_transport: httpx.AsyncBaseTransport | None = None,
    seed_settings: Settings | None = None,
    telegram_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    bootstrap = bootstrap or Bootstrap()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        ctx = AppContext(
            bootstrap,
            llm_transport=llm_transport,
            seed_settings=seed_settings,
            telegram_transport=telegram_transport,
        )
        app.state.ctx = ctx
        app.state.tracing = ctx.tracing
        await ctx.start()
        benchmarks = BenchmarkService(ctx)
        app.state.benchmarks = benchmarks
        await benchmarks.start()
        try:
            yield
        finally:
            await benchmarks.close()
            await ctx.stop()

    app = FastAPI(title="AI Server Monitor", version=__version__, lifespan=lifespan)

    @app.exception_handler(BenchmarkRunning)
    async def benchmark_running(request: Request, exc: BenchmarkRunning) -> JSONResponse:
        return JSONResponse(status_code=409, content={"detail": str(exc)})

    app.include_router(actions_router)
    app.include_router(benchmarks_router)
    app.include_router(chat_router)
    app.include_router(jobs_router)
    app.include_router(logs_router)
    app.include_router(mcp_router)
    app.include_router(mcp_oauth_router)
    app.include_router(memory_router)
    app.include_router(models_router)
    app.include_router(proposals_router)
    app.include_router(rules_router)
    app.include_router(script_mcp_router)

    @app.get("/healthz", include_in_schema=False)
    async def healthz(request: Request) -> JSONResponse:
        ok = await get_ctx(request).db.ping()
        return JSONResponse({"status": "ok" if ok else "error"}, status_code=200 if ok else 503)

    @app.get("/api/info")
    async def info(request: Request) -> dict[str, Any]:
        ctx = get_ctx(request)
        llm = ctx.models.config("main")
        return {
            "version": __version__,
            "commit": _build_commit(),
            "uptime_s": round(time.time() - ctx.started_at, 1),
            "schema_version": await ctx.db.schema_version(),
            "host_root": str(ctx.host_env.root),
            "llm": {
                "configured": ctx.models.configured("main"),
                "server": llm.server,
                "base_url": llm.base_url,
                "model": llm.model,
                "worker_model": ctx.models.name("worker"),
            },
            "automation": ctx.automation_status(),
            "jobs": ctx.schedule.status(),
        }

    @app.get("/api/automation")
    async def automation(request: Request) -> dict[str, Any]:
        """The "pause LLM" switch: paused, since when, by whom, and the benchmark that holds it."""
        return get_ctx(request).automation_status()

    @app.post("/api/automation/pause")
    async def pause_llm(request: Request) -> dict[str, Any]:
        """Pause the LLM: scheduled summaries do not start and the ones in flight are cancelled.
        Checks, chat and manual runs go on. Survives a restart."""
        ctx = get_ctx(request)
        cancelled = await ctx.pause_llm("ui")
        return {**ctx.automation_status(), "cancelled": cancelled}

    @app.post("/api/automation/resume")
    async def resume_llm(request: Request) -> dict[str, Any]:
        """Resume the LLM: each summary runs at its next scheduled time (no catch-up). 409 while
        a benchmark runs (it keeps the LLM paused until it ends)."""
        ctx = get_ctx(request)
        await ctx.resume_llm("ui")
        return ctx.automation_status()

    @app.get("/api/status")
    async def status(request: Request) -> api_models.StatusResponse:
        """Dashboard header in one call: the models, approvals and the automation switch."""
        ctx = get_ctx(request)
        now = time.time()
        return api_models.StatusResponse(
            version=__version__,
            uptime_s=round(now - ctx.started_at, 1),
            now=now,
            llm_configured=ctx.models.configured("main"),
            main_model=ctx.models.name("main"),
            worker_model=ctx.models.name("worker"),
            pending_approvals=await ctx.pending_approvals_count(),
            pending_proposals=await ctx.pending_proposals_count(),
            automation=ctx.automation_status(),
            **await job_status(ctx),
            change_shell=api_models.ChangeShellStatus(
                policy=ctx.settings.approvals.shell_changes,
                available=ctx.change_shell.status.available,
                offered=change_shell_offered(ctx),
                reason=ctx.change_shell.status.reason,
            ),
        )

    @app.get("/api/hardware")
    async def hardware(request: Request) -> api_models.HardwareResponse:
        """CPU, RAM and NVIDIA GPU use now, for the meters in the page's sidebar."""
        return await read_hardware(get_ctx(request))

    @app.get("/api/stream")
    async def stream(request: Request, types: str | None = None) -> StreamingResponse:
        """Server-sent events (chat, approvals, automation, LLM calls). `?types=action,chat`
        limits what is sent (prefix match)."""
        ctx = get_ctx(request)
        return StreamingResponse(
            event_stream(ctx.events, parse_types(types)),
            media_type="text/event-stream",
            headers=SSE_HEADERS,
        )

    # ------------------------------------------------------------------ settings

    @app.get("/api/settings")
    async def get_settings(request: Request) -> api_models.SettingsResponse:
        """Current values (secrets masked), the JSON schema for the form, section titles."""
        return api_models.SettingsResponse.model_validate(
            {
                "values": get_ctx(request).settings.public_dict(),
                "schema": settings_json_schema(),
                "sections": SECTION_TITLES,
            }
        )

    @app.put("/api/settings")
    async def put_settings(request: Request, body: JsonBody) -> api_models.SettingsValues:
        """Replace all settings. Secrets sent back as the mask keep their stored value.
        Applied immediately (models, MCP, approvals and Telegram are restarted)."""
        ctx = get_ctx(request)
        try:
            new = SettingsStore.apply_update(ctx.settings, body)
        except ValidationError as exc:
            raise _validation_error(exc) from exc
        if problems := _role_problems(new):
            raise HTTPException(status_code=422, detail=problems)
        await ctx.apply_settings(new)
        await ctx.mcp_settings_saved()
        return api_models.SettingsValues.model_validate({"values": ctx.settings.public_dict()})

    @app.post("/api/settings/test-llm", response_model=dict[str, Any], responses=STREAMED)
    async def test_llm(request: Request, body: JsonBody, profile: TestProfile = "main") -> Any:
        """Try the given (possibly unsaved) model settings: server reachable, model listed,
        one native tool-call round trip, one structured answer (the decision model: only the
        structured answer, which is all it is asked for). The body is the model's section;
        `servers` in it, the form's server list (else the saved one).
        `profile=worker` tests the worker model as the agents would use it (on the main
        model's server when it names none); `profile=decision` the decision model (on the
        worker model's server when it names none); `profile=judge` the benchmark judge (body:
        the benchmark section), which makes only structured answers.
        With `Accept: text/event-stream` the steps come as they happen, then the result."""
        return await respond(request, lambda: _test_llm(get_ctx(request), body, profile))

    async def _test_llm(ctx: AppContext, body: Any, profile: TestProfile) -> dict[str, Any]:
        body = dict(body) if isinstance(body, dict) else body
        try:
            settings = _with_servers(ctx.settings, body) if isinstance(body, dict) else ctx.settings
            if profile == "judge":
                return await _test_judge(ctx, settings, body)
            stored = getattr(ctx.settings, MODEL_SECTIONS[profile])
            role: ModelRole = type(stored).model_validate(body)
        except ValidationError as exc:
            raise _validation_error(exc) from exc
        if profile == "main":
            cfg = settings.llm_config(role)
        else:
            if not role.model.strip():
                return {"ok": False, "error": NO_OWN_MODEL[profile]}
            cfg = _effective(settings, profile, role)
        if not cfg.configured:
            return {"ok": False, "error": "Pick a server and a model first."}
        if profile != "decision" and cfg.context_size is None:
            return {"ok": False, "error": CONTEXT_REQUIRED}
        return await check_model(cfg, ctx, profile=profile, transport=llm_transport)

    async def _test_judge(ctx: AppContext, settings: Settings, body: Any) -> dict[str, Any]:
        bench = BenchmarkSettings.model_validate(body)
        if not bench.judge_model.strip():
            return {"ok": False, "error": "No judge model set: a benchmark cannot start."}
        cfg = judge_config(settings.model_copy(update={"benchmark": bench}))
        if not cfg.configured:
            return {"ok": False, "error": "Pick the judge's server and model first."}
        # the judge only gives structured ratings: the decision model's test (no tool call)
        return await check_model(cfg, ctx, profile="decision", transport=llm_transport)

    @app.post(
        "/api/settings/test/{kind}",
        response_model=api_models.ConnectionTestResult,
        responses=STREAMED,
    )
    async def test_connection(
        kind: str,
        request: Request,
        body: JsonBody,
        mode: Annotated[str | None, Query(max_length=20)] = None,
    ) -> Any:
        """Try one connection with the given (possibly unsaved) form values: Telegram, an
        MCP server or an LLM server (its models are listed in `details.models`). Masked
        secrets are replaced by the stored ones (of the list item with the same name).
        `mode=send` (Telegram) sends a test message to every allowed chat. With
        `Accept: text/event-stream` the steps come as they happen (each request to the server,
        the sorting of new MCP tools), then the result."""
        if kind not in TEST_KINDS:
            raise HTTPException(status_code=404, detail=f"no connection test {kind!r}")
        ctx = get_ctx(request)

        async def work() -> api_models.ConnectionTestResult:
            result = await run_test(
                kind,
                body,
                ctx.settings,
                mode=mode,
                oauth=ctx.oauth,
                transport=llm_transport,
            )
            if kind == "mcp" and result.ok:
                result.message += " " + await sort_tested(ctx, body, result.details)
            return api_models.ConnectionTestResult(
                ok=result.ok, message=result.message, details=result.details
            )

        return await respond(request, work)

    static_dir = bootstrap.static_dir
    if static_dir is not None and static_dir.is_dir():
        app.mount("/", StaticFiles(directory=static_dir, html=True), name="spa")

    return app
