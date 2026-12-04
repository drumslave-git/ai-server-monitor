"""The schedule (APScheduler) and the "pause LLM" switch."""

from __future__ import annotations

import asyncio
import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.automation import CANCELLED, EMERGENCY_KEY, KV_KEY, AutomationState
from ai_server_monitor.benchmarks.lock import MESSAGE
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.main import create_app
from ai_server_monitor.schedule import Schedule

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels, ScriptShell, finish
from .test_telegram import FakeTelegram, make_app, message, running, wait_for

pytestmark = pytest.mark.usefixtures("skip_evidence")
PAUSED = (
    "LLM paused: scheduled summaries do not run until /resume. Checks, chat and manual runs go on."
)


async def _until(predicate, timeout: float = 4.0) -> None:  # type: ignore[no-untyped-def]
    async with asyncio.timeout(timeout):
        while not predicate():
            await asyncio.sleep(0.02)


def _settings(**extra: Any) -> Settings:
    return Settings.model_validate(
        {
            "llm": {
                "base_url": LLM_URL,
                "context_size": CTX,
                "model": "fake-model",
                "max_retries": 0,
            },
            **extra,
        }
    )


# --------------------------------------------------------------------------- the schedule


# --------------------------------------------------------------------------- the schedule


async def test_housekeeping_runs_on_its_schedule() -> None:
    runs: list[float] = []

    async def work() -> None:
        runs.append(time.monotonic())

    sched = Schedule()
    sched.add_housekeeping("work", work, timedelta(hours=1), initial_delay=timedelta(0), jitter_s=0)
    sched.start()
    try:
        await _until(lambda: len(runs) == 1)
        [status] = sched.status()
        assert status["runs"] == 1 and status["last_status"] == "ok"
        assert status["next_run"] > time.time() + 3000  # then hourly
        assert "paused" not in status
    finally:
        sched.stop()


async def test_failures_and_timeouts_are_recorded() -> None:
    async def boom() -> None:
        raise RuntimeError("disk on fire")

    async def slow() -> None:
        await asyncio.sleep(5)

    sched = Schedule()
    sched.add_housekeeping("boom", boom, timedelta(hours=1), initial_delay=timedelta(0), jitter_s=0)
    sched.add_housekeeping(
        "slow", slow, timedelta(hours=1), initial_delay=timedelta(0), timeout_s=0.2, jitter_s=0
    )
    sched.start()
    try:
        await _until(lambda: all(s["runs"] == 1 for s in sched.status()))
        by_name = {s["name"]: s for s in sched.status()}
        assert by_name["boom"]["last_status"] == "error"
        assert "disk on fire" in by_name["boom"]["last_error"]
        assert by_name["slow"]["last_status"] == "timeout"
    finally:
        sched.stop()


async def test_sync_jobs_follows_the_table() -> None:
    ran: list[str] = []

    async def run_job(slug: str) -> None:
        ran.append(slug)

    jobs = [
        {"slug": "a", "enabled": True, "interval_s": 1800, "cron": None},
        {"slug": "b", "enabled": True, "interval_s": None, "cron": "0 6 * * *"},
        {"slug": "c", "enabled": False, "interval_s": 600, "cron": None},
    ]
    sched = Schedule()
    sched.start()
    try:
        sched.sync_jobs(jobs, run_job)
        assert {s["name"] for s in sched.status()} == {"job:a", "job:b"}
        first = sched.next_run("a")
        assert first is not None and 1700 < first - time.time() <= 1800
        assert sched.next_run("b") is not None and sched.next_run("c") is None
        # unchanged jobs keep their next run; a changed trigger replaces it; removed ones go
        sched.sync_jobs(jobs, run_job)
        assert sched.next_run("a") == first
        jobs[0]["interval_s"] = 60
        del jobs[1]
        sched.sync_jobs(jobs, run_job)
        assert sched.next_run("a") - time.time() <= 60  # type: ignore[operator]
        assert {s["name"] for s in sched.status()} == {"job:a"}
        assert ran == []
    finally:
        sched.stop()


# --------------------------------------------------------------------------- the app


def _call(client: TestClient, fn: Any, *args: Any) -> Any:
    return client.portal.call(fn, *args)  # type: ignore[union-attr]


def _record_events(ctx: Any) -> list[tuple[str, Any]]:
    published: list[tuple[str, Any]] = []
    original = ctx.events.publish

    def record(kind: str, data: Any = None, *args: Any, **kwargs: Any) -> Any:
        published.append((kind, data))
        return original(kind, data, *args, **kwargs)

    ctx.events.publish = record
    return published


def _job(client: TestClient, slug: str) -> dict[str, Any]:
    return client.get(f"/api/jobs/{slug}").json()


def test_api_pause_and_resume(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        state = client.get("/api/automation").json()
        assert state["paused"] is False and state["since"] is None and state["by"] is None
        assert state["benchmark"]["active"] is False
        events = _record_events(ctx)
        done = client.post("/api/automation/pause").json()
        assert done["paused"] is True and done["by"] == "ui" and done["since"] > 0
        assert done["cancelled"] == []
        assert client.get("/api/automation").json()["paused"] is True
        assert client.get("/api/info").json()["automation"]["paused"] is True
        stored = _call(client, ctx.db.kv_get, KV_KEY)
        assert stored["paused"] is True and stored["by"] == "ui"
        # idempotent: the second pause keeps the first one's time
        again = client.post("/api/automation/pause").json()
        assert again["since"] == done["since"] and again["cancelled"] == []
        resumed = client.post("/api/automation/resume").json()
        assert resumed["paused"] is False and resumed["since"] is None
        assert client.post("/api/automation/resume").json()["paused"] is False
        changed = [d for kind, d in events if kind == "automation.changed"]
        assert [d["paused"] for d in changed] == [True, False]  # the repeats say nothing


def test_the_scheduler_itself_keeps_running_while_paused(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        client.post("/api/automation/pause")
        jobs = client.get("/api/info").json()["jobs"]
        names = {j["name"] for j in jobs}
        assert {"prune", "trace_prune", "approvals:sweep", "job:summary:health"} <= names
        assert all("paused" not in j for j in jobs)
        housekeeping = next(j for j in jobs if j["name"] == "prune")
        assert housekeeping["next_run"] is not None


def test_a_summary_has_no_next_run_while_paused_and_a_check_keeps_its_own(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        body = {"slug": "certs", "name": "Certificates", "kind": "check",
                "script": "#!/bin/sh\necho OK - fine\n", "interval_s": 7200}  # fmt: skip
        assert client.post("/api/jobs", json=body).status_code == 201
        assert _job(client, "summary:health")["next_run"] is not None
        client.post("/api/automation/pause")
        assert _job(client, "summary:health")["next_run"] is None
        assert _job(client, "certs")["next_run"] is not None
        listed = {j["slug"]: j for j in client.get("/api/jobs").json()["jobs"]}
        assert listed["summary:health"]["next_run"] is None
        assert listed["certs"]["next_run"] is not None
        client.post("/api/automation/resume")
        assert _job(client, "summary:health")["next_run"] is not None


def test_the_pause_survives_a_restart(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        assert client.post("/api/automation/pause").status_code == 200
        since = client.get("/api/automation").json()["since"]
    # a fresh process on the same data directory
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["since"] == since and state["by"] == "ui"
        assert _job(client, "summary:health")["next_run"] is None
        client.post("/api/automation/resume")
    app = create_app(bootstrap)
    with TestClient(app) as client:
        assert client.get("/api/automation").json()["paused"] is False


def test_an_emergency_stop_left_on_by_0_17_becomes_the_pause(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        stop = {"active": True, "since": 1_700_000_000.0, "by": "telegram"}
        _call(client, app.state.ctx.db.kv_set, EMERGENCY_KEY, stop)
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "telegram"
        assert state["since"] == 1_700_000_000.0
        assert _call(client, app.state.ctx.db.kv_get, EMERGENCY_KEY) is None
        assert _call(client, app.state.ctx.db.kv_get, KV_KEY)["paused"] is True
        assert "emergency" not in state
        assert client.post("/api/emergency/release").status_code in (404, 405)
    app = create_app(bootstrap)
    with TestClient(app) as client:  # it stays what it became
        assert client.get("/api/automation").json()["paused"] is True


def test_a_stop_a_benchmark_left_and_a_stop_that_was_released_do_not_pause(
    bootstrap: Bootstrap,
) -> None:
    for stop in (
        {"active": True, "since": 1.0, "by": "benchmark"},
        {"active": False, "since": None, "by": None},
    ):
        app = create_app(bootstrap, seed_settings=_settings())
        with TestClient(app) as client:
            _call(client, app.state.ctx.db.kv_set, EMERGENCY_KEY, stop)
        app = create_app(bootstrap)
        with TestClient(app) as client:
            assert client.get("/api/automation").json()["paused"] is False
            assert _call(client, app.state.ctx.db.kv_get, EMERGENCY_KEY) is None


def test_the_schedule_follows_job_changes(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        body = {"slug": "certs", "name": "Certificates", "kind": "check",
                "script": "#!/bin/sh\necho OK - fine\n", "interval_s": 7200}  # fmt: skip
        created = client.post("/api/jobs", json=body).json()
        assert 7100 < created["next_run"] - time.time() <= 7200
        names = lambda: {j["name"] for j in client.get("/api/info").json()["jobs"]}  # noqa: E731
        assert "job:certs" in names()
        cron = client.patch("/api/jobs/certs", json={"cron": "15 3 * * *"}).json()
        assert cron["next_run"] is not None and cron["interval_s"] is None
        assert client.patch("/api/jobs/certs", json={"enabled": False}).json()["next_run"] is None
        assert "job:certs" not in names()
        client.patch("/api/jobs/summary:daily", json={"enabled": False})
        assert "job:summary:daily" not in names()
        client.delete("/api/jobs/certs")
        assert "job:certs" not in names()


# --------------------------------------------------------------------------- what the pause does


def test_a_due_summary_is_skipped_while_paused_and_a_due_check_runs(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        client.post("/api/automation/pause")
        _call(client, ctx._scheduled_run, "summary:daily")
        _call(client, ctx._scheduled_run, "docker:status")
        assert client.get("/api/jobs/summary:daily/runs").json()["items"] == []
        [ran] = client.get("/api/jobs/docker:status/runs").json()["items"]
        assert ran["trigger"] == "schedule" and ran["status"] in ("ok", "warn", "crit")
        assert models.requests == [] and len(script_shell.calls) == 1
        # after the resume the next due time runs it: there is no catch-up for the skipped one
        client.post("/api/automation/resume")
        assert client.get("/api/jobs/summary:daily/runs").json()["items"] == []
        models.script = [finish("ok", "Fine.")]
        _call(client, ctx._scheduled_run, "summary:daily")
        [summary] = client.get("/api/jobs/summary:daily/runs").json()["items"]
        assert summary["trigger"] == "schedule" and summary["status"] != "error"


def test_pausing_cancels_a_scheduled_summary_but_not_a_check_or_a_manual_summary(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        models.script = ["<sleep>", "<sleep>"]
        script_shell.delay = 30
        out: dict[str, Any] = {}

        async def go() -> None:
            check = asyncio.create_task(ctx._scheduled_run("docker:status"))
            summary = asyncio.create_task(ctx._scheduled_run("summary:daily"))
            await _until(lambda: len(models.requests) == 1 and len(script_shell.calls) == 1)
            out["manual_id"] = await ctx.jobs.start("summary:health", "manual")
            out["cancelled"] = await ctx.pause_llm("api")
            await asyncio.gather(summary, return_exceptions=True)
            await asyncio.sleep(0.1)
            out["check_done"] = check.done()
            check.cancel()
            await asyncio.gather(check, return_exceptions=True)

        _call(client, go)
        assert out["cancelled"] == ["job:summary:daily"] and out["check_done"] is False
        [stopped] = client.get("/api/jobs/summary:daily/runs").json()["items"]
        assert stopped["status"] == "error" and stopped["trigger"] == "schedule"
        assert stopped["error"] == f"cancelled ({CANCELLED})" == "cancelled (LLM paused)"
        assert client.get(f"/api/jobs/runs/{out['manual_id']}").json()["status"] == "running"
        assert client.get("/api/automation").json()["paused"] is True


def test_a_scheduled_summary_that_starts_during_the_pause_ends_at_once(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    """The race: the pause came while the run was being opened, so `pause_llm` did not see it."""
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        ctx.automation = AutomationState(paused=True, since=time.time(), by="ui")

        async def scheduled() -> None:
            await asyncio.gather(ctx.jobs.run("summary:daily", "schedule"), return_exceptions=True)

        _call(client, scheduled)
        [stored] = client.get("/api/jobs/summary:daily/runs").json()["items"]
        assert stored["status"] == "error" and stored["error"] == "cancelled (LLM paused)"
        assert models.requests == []
        # what a person starts is not held back
        models.script = [finish("ok", "Fine.")]
        manual = _call(client, ctx.jobs.run, "summary:daily", "manual")
        assert manual["status"] != "error" and len(models.requests) >= 1


def test_the_owner_keeps_using_the_llm_while_paused(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        client.post("/api/automation/pause")
        assert client.post("/api/jobs/storage:usage/run").status_code == 202
        wait = time.monotonic() + 5
        while time.monotonic() < wait and not script_shell.calls:
            time.sleep(0.02)
        assert script_shell.calls
        models.script = ["All fine."]

        async def ask() -> list[dict[str, Any]]:
            return [e async for e in ctx.chat.run("hello")]

        events = _call(client, ask)
        assert events[-1]["type"] in ("done", "title")
        assert not any(e["type"] == "error" for e in events)
        assert len(models.requests) == 1
        assert client.get("/api/automation").json()["paused"] is True


# --------------------------------------------------------------------------- Telegram


def test_telegram_pauses_and_resumes_and_says_what_it_did(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        commands = {b["command"] for b in tg.of("setMyCommands")[0]["commands"]}
        assert {"pause", "resume"} <= commands and not {"stop", "release"} & commands
        ctx = app.state.ctx
        events = _record_events(ctx)
        tg.feed(message("/pause"))
        wait_for(lambda: ctx.automation.paused)
        assert ctx.automation.by == "telegram"
        wait_for(lambda: tg.texts() == [PAUSED])
        assert client.get("/api/automation").json()["by"] == "telegram"
        assert _call(client, ctx.db.kv_get, KV_KEY)["paused"] is True
        tg.feed(message("/pause"))
        wait_for(lambda: len(tg.texts()) == 2)
        assert tg.texts()[-1] == "The LLM was paused already."
        # the waiting summaries show it in /jobs, the checks keep their next run
        tg.feed(message("/jobs"))
        wait_for(lambda: len(tg.texts()) == 3)
        listing = tg.texts()[-1]
        assert "waits (LLM paused)" in listing and "next run" in listing
        tg.feed(message("/resume"))
        wait_for(lambda: not ctx.automation.paused)
        wait_for(lambda: len(tg.texts()) == 4)
        assert tg.texts()[-1] == "LLM resumed: each summary runs at its next scheduled time."
        tg.feed(message("/resume"))
        wait_for(lambda: len(tg.texts()) == 5)
        assert tg.texts()[-1] == "The LLM was not paused."
        changed = [d for kind, d in events if kind == "automation.changed"]
        assert [d["paused"] for d in changed] == [True, False]
        tg.feed(message("/jobs"))
        wait_for(lambda: len(tg.texts()) == 6)
        assert "waits (LLM paused)" not in tg.texts()[-1]


def test_telegram_pause_names_the_summaries_it_cancelled(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        ctx = app.state.ctx
        models.script = ["<sleep>"]

        async def start() -> asyncio.Task[None]:
            task = asyncio.create_task(ctx._scheduled_run("summary:daily"))
            await _until(lambda: len(models.requests) == 1)
            return task

        task = _call(client, start)
        tg.feed(message("/pause"))
        reply = f"{PAUSED} Cancelled: summary:daily."
        wait_for(lambda: reply in tg.texts())
        [stopped] = client.get("/api/jobs/summary:daily/runs").json()["items"]
        assert stopped["error"] == "cancelled (LLM paused)"
        assert task.done()


def test_telegram_resume_is_refused_while_a_benchmark_runs(bootstrap: Bootstrap) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        ctx = app.state.ctx
        _call(client, ctx.benchmark_lock.acquire, 5)
        tg.feed(message("/resume"))
        wait_for(lambda: MESSAGE in tg.texts())
        assert ctx.automation.paused and ctx.automation.by == "benchmark"
        _call(client, ctx.benchmark_lock.release)
        assert not ctx.automation.paused


def test_resume_is_refused_over_the_api_while_a_benchmark_runs(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _call(client, app.state.ctx.benchmark_lock.acquire, 2)
        refused = client.post("/api/automation/resume")
        assert refused.status_code == 409 and refused.json()["detail"] == MESSAGE
        assert client.get("/api/automation").json()["paused"] is True
