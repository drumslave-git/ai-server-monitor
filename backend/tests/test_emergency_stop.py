"""The emergency stop: while it is on nothing runs on its own or on request, everything in
progress is cancelled, and it survives a restart. Pause automation is a separate switch."""

from __future__ import annotations

import asyncio
import time
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.automation import EMERGENCY_KEY, EmergencyState
from ai_server_monitor.benchmarks.lock import KV_KEY
from ai_server_monitor.benchmarks.lock import MESSAGE as BENCH_MESSAGE
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.emergency import CANCELLED, MESSAGE, TELEGRAM_LINE, EmergencyStopped
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels, ScriptShell, finish, tool
from .test_telegram import FakeTelegram, make_app, message, running, wait_for

pytestmark = pytest.mark.usefixtures("skip_evidence")


def _settings() -> Settings:
    return Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake-model", "max_retries": 0}}
    )


def _call(client: TestClient, fn: Any, *args: Any) -> Any:
    return client.portal.call(fn, *args)  # type: ignore[union-attr]


async def _until(predicate: Any, timeout: float = 4.0) -> None:
    async with asyncio.timeout(timeout):
        while not predicate():
            await asyncio.sleep(0.02)


def _stop(client: TestClient) -> dict[str, Any]:
    reply = client.post("/api/emergency/stop")
    assert reply.status_code == 200, reply.text
    return reply.json()


# --------------------------------------------------------------------------- the endpoints


def test_stop_and_release_through_the_api_and_the_events(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        assert client.get("/api/emergency").json() == {"active": False, "since": None, "by": None}
        assert client.get("/api/automation").json()["emergency"]["active"] is False
        assert client.get("/api/status").json()["automation"]["emergency"]["active"] is False
        stopped = _stop(client)
        emergency = stopped["emergency"]
        assert emergency["active"] is True and emergency["by"] == "ui" and emergency["since"] > 0
        assert stopped["paused"] is False  # a separate switch
        assert client.get("/api/emergency").json() == emergency
        info = client.get("/api/info").json()
        assert info["automation"]["emergency"]["active"] is True
        assert all(j["paused"] for j in info["jobs"])  # the scheduler is held
        assert client.get("/api/jobs/summary:health").json()["next_run"] is None
        # idempotent: the second stop keeps the first one's time
        assert _stop(client)["emergency"]["since"] == emergency["since"]
        released = client.post("/api/emergency/release").json()
        assert released["emergency"]["active"] is False and released["paused"] is False
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert client.post("/api/emergency/release").json()["emergency"]["active"] is False


def test_stop_and_release_publish_automation_changed(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        published: list[tuple[str, Any]] = []
        original = ctx.events.publish

        def record(kind: str, data: Any = None, *args: Any, **kwargs: Any) -> Any:
            published.append((kind, data))
            return original(kind, data, *args, **kwargs)

        ctx.events.publish = record
        _stop(client)
        client.post("/api/emergency/release")
        changed = [d for kind, d in published if kind == "automation.changed"]
        assert [d["emergency"]["active"] for d in changed] == [True, False]


def test_it_is_persisted_and_a_restart_while_stopped_stays_stopped(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        since = _stop(client)["emergency"]["since"]
        assert _call(client, app.state.ctx.db.kv_get, EMERGENCY_KEY)["active"] is True
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert state["emergency"]["active"] is True and state["emergency"]["since"] == since
        assert state["paused"] is False
        time.sleep(1.2)  # the approval jobs would be due by now
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert client.post("/api/jobs/storage:usage/run").status_code == 409
        client.post("/api/emergency/release")
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])
    app = create_app(bootstrap)
    with TestClient(app) as client:  # released: stays released
        assert client.get("/api/emergency").json()["active"] is False
        assert models.requests == [] and shell == []


def test_the_pause_switch_and_the_stop_are_independent(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        jobs_paused = lambda: all(j["paused"] for j in client.get("/api/info").json()["jobs"])  # noqa: E731
        none_paused = lambda: not any(j["paused"] for j in client.get("/api/info").json()["jobs"])  # noqa: E731
        client.post("/api/automation/pause")
        _stop(client)
        client.post("/api/emergency/release")
        assert client.get("/api/automation").json()["paused"] is True
        assert jobs_paused()  # the pause switch still holds the scheduler
        client.post("/api/automation/resume")
        assert none_paused()
        _stop(client)
        # pause and resume stay possible while stopped, but the scheduler stays held
        assert client.post("/api/automation/pause").status_code == 200
        assert client.post("/api/automation/resume").status_code == 200
        assert client.get("/api/automation").json()["paused"] is False
        assert jobs_paused()
        client.post("/api/emergency/release")
        assert none_paused()


# --------------------------------------------------------------------------- the gate


def test_everything_that_starts_something_is_refused_while_stopped(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _stop(client)
        for method, url, body in [
            ("post", "/api/jobs/storage:usage/run", None),
            ("post", "/api/chat", {"message": "hi"}),
            ("post", "/api/chat/explain", {"run_id": 1}),
            ("post", "/api/chat/sessions/x/run", {"command": "df"}),
            ("post", "/api/approvals/1", {"decision": "approve"}),
            ("post", "/api/approvals/1", {"decision": "reject"}),
            ("post", "/api/benchmarks/runs", {"models": [], "levels": ["auto"]}),
        ]:
            reply = getattr(client, method)(url, json=body)
            assert reply.status_code == 409, url
            assert reply.json()["detail"] == MESSAGE, url
            assert reply.json()["emergency"] is True, url
        assert models.requests == [] and shell == []
        # a manual run of any kind leaves no run behind
        assert client.get("/api/jobs/storage:usage/runs").json()["items"] == []


def test_the_chat_engine_and_a_card_answer_say_it_is_stopped(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _stop(client)

        async def ask() -> list[dict[str, Any]]:
            return [e async for e in ctx.chat.run("hello")]

        assert _call(client, ask) == [{"type": "error", "message": MESSAGE}]
        assert client.get("/api/chat/sessions").json()["items"] == []
        assert client.post("/api/chat/cards/1/answer", json={"answers": []}).status_code == 409
        assert models.requests == []


def test_the_tool_that_runs_a_command_is_refused_and_the_model_reads_why(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx

        def engage_then_ask(messages: Any, info: Any) -> Any:
            ctx.emergency = EmergencyState(active=True, since=time.time(), by="test")
            return tool("bash", command="df -h")

        models.script = [engage_then_ask, finish("ok", "Nothing ran.")]
        run = _call(client, ctx.jobs.run, "summary:health", "manual")
        assert shell == []  # the command never reached the host
        assert "Emergency stop is on" in models.requests[1]["text"]  # the model read why
        assert run["status"] == "ok", run  # a summary needs no command to be written


def test_the_gate_tells_about_the_benchmark_first_and_the_stop_it_holds(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        ctx.guard()  # nothing is on
        _call(client, ctx.benchmark_lock.acquire, 1)
        with pytest.raises(Exception, match="benchmark") as bench:
            ctx.guard()
        assert str(bench.value) == BENCH_MESSAGE
        with pytest.raises(EmergencyStopped):  # the places a benchmark's own runs pass too
            ctx.guard_emergency()
        _call(client, ctx.benchmark_lock.release)
        ctx.guard()
        ctx.guard_emergency()


# --------------------------------------------------------------------------- cancelling


def test_stopping_cancels_a_scheduled_run_a_manual_run_and_the_models_own_run(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], script_shell: ScriptShell
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        script_shell.delay = 30  # the scripts of the checks hang until they are cancelled
        out: dict[str, Any] = {}

        async def go() -> None:
            scheduled = asyncio.create_task(ctx._scheduled_run("docker:status"))
            await _until(lambda: len(ctx.jobs._every) == 1)
            manual_id = await ctx.jobs.start("storage:usage", "manual")
            llm = asyncio.create_task(ctx.jobs.run("docker:updates", "llm"))
            manual_wait = asyncio.create_task(ctx.jobs.run("updates:packages", "manual"))
            await _until(lambda: len(ctx.jobs._every) == 4)
            await ctx.engage_emergency("test")
            await asyncio.gather(scheduled, return_exceptions=True)
            out["llm"] = await llm  # the caller gets the stored run, not a cancellation
            out["waited"] = await manual_wait
            out["manual_id"] = manual_id
            out["left"] = len(ctx.jobs._every)

        _call(client, go)
        assert out["left"] == 0
        assert out["llm"]["status"] == "error" and out["llm"]["trigger"] == "llm"
        assert out["llm"]["error"] == f"cancelled ({CANCELLED})"
        assert out["waited"]["status"] == "error"
        started = client.get(f"/api/jobs/runs/{out['manual_id']}").json()
        assert started["status"] == "error" and started["trigger"] == "manual"
        assert started["error"] == f"cancelled ({CANCELLED})"
        [scheduled] = client.get("/api/jobs/docker:status/runs").json()["items"]
        assert scheduled["trigger"] == "schedule" and scheduled["status"] == "error"
        assert scheduled["error"] == f"cancelled ({CANCELLED})"
        assert shell == []
        # nothing starts any more, so nothing is left running
        assert client.post("/api/jobs/docker:status/run").status_code == 409


def test_stopping_cancels_a_chat_turn_and_stores_why(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        models.script = ["<sleep>"]
        events: list[dict[str, Any]] = []

        async def go() -> None:
            async def ask() -> None:
                async for event in ctx.chat.run("how is the disk?"):
                    events.append(event)

            task = asyncio.create_task(ask())
            await _until(lambda: len(models.requests) == 1)
            await ctx.engage_emergency("test")
            await asyncio.wait_for(task, 4)

        _call(client, go)
        assert events[-1] == {"type": "error", "message": MESSAGE}
        [item] = client.get("/api/chat/sessions").json()["items"]
        session = client.get(f"/api/chat/sessions/{item['id']}").json()
        assert session["messages"][-1]["meta"]["error"] == MESSAGE
        assert not ctx.chat._turns


def test_releasing_lets_a_stopped_chat_ask_again(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _stop(client)
        client.post("/api/emergency/release")
        models.script = ["All fine."]

        async def ask() -> list[dict[str, Any]]:
            return [e async for e in ctx.chat.run("hello")]

        events = _call(client, ask)
        assert events[-1]["type"] in ("done", "title")


# --------------------------------------------------------------------------- a benchmark


def test_a_benchmark_turns_the_stop_on_holds_it_and_puts_it_back(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        client.post("/api/automation/pause")  # the owner's own switch, before the benchmark
        before = client.get("/api/automation").json()
        _call(client, ctx.benchmark_lock.acquire, 7)
        state = client.get("/api/automation").json()
        assert state["emergency"]["active"] is True and state["emergency"]["by"] == "benchmark"
        assert state["benchmark"]["active"] is True
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        # pressing the stop changes nothing, releasing it (and the pause switch) is refused
        assert _stop(client)["emergency"] == state["emergency"]
        released = client.post("/api/emergency/release")
        assert released.status_code == 409 and released.json()["detail"] == BENCH_MESSAGE
        assert client.post("/api/automation/resume").status_code == 409
        assert client.get("/api/emergency").json() == state["emergency"]
        _call(client, ctx.benchmark_lock.release)
        after = client.get("/api/automation").json()
        assert after["emergency"] == {"active": False, "since": None, "by": None}
        assert after["benchmark"]["active"] is False
        # the pause switch is back as the owner had it, the stop as it was (off)
        assert after["paused"] is True and after["by"] == before["by"]
        assert after["since"] == before["since"]
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        # and the stop works again by hand
        assert _stop(client)["emergency"]["by"] == "ui"
        assert client.post("/api/emergency/release").json()["emergency"]["active"] is False


def test_a_stop_the_owner_set_before_the_benchmark_stays_on_after_it(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        owners = _stop(client)["emergency"]
        _call(client, ctx.benchmark_lock.acquire, 3)
        assert client.get("/api/emergency").json() == owners  # still the owner's (by, since)
        _call(client, ctx.benchmark_lock.release)
        assert client.get("/api/emergency").json() == owners
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])


def test_a_crash_during_a_benchmark_puts_the_stop_back_at_the_next_start(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _call(client, ctx.benchmark_lock.acquire, 9)
        stored = _call(client, ctx.db.kv_get, KV_KEY)
        assert stored["run_id"] == 9 and stored["previous_emergency"]["active"] is False
        # the process dies here: the database keeps the lock and the stop it turned on
        assert _call(client, ctx.db.kv_get, EMERGENCY_KEY)["by"] == "benchmark"
    app = create_app(bootstrap)
    with TestClient(app) as client:
        ctx = app.state.ctx
        state = client.get("/api/automation").json()
        assert ctx.interrupted_benchmark == 9 and state["benchmark"]["active"] is False
        assert state["paused"] is False and state["emergency"]["active"] is False
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        assert client.post("/api/jobs/storage:usage/run").status_code == 202


def test_a_crash_keeps_a_stop_the_owner_set_before_the_run(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        owners = _stop(client)["emergency"]
        _call(client, app.state.ctx.benchmark_lock.acquire, 4)
    app = create_app(bootstrap)
    with TestClient(app) as client:
        assert client.get("/api/emergency").json() == owners
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        client.post("/api/emergency/release")
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])


# --------------------------------------------------------------------------- Telegram


def test_telegram_stops_releases_and_answers_one_line_while_stopped(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        assert {"stop", "release"} <= {b["command"] for b in tg.of("setMyCommands")[0]["commands"]}
        tg.feed(message("/stop"))
        wait_for(lambda: app.state.ctx.emergency.active)
        assert app.state.ctx.emergency.by == "telegram"
        wait_for(lambda: any("Emergency stop is on" in t for t in tg.texts()))
        for text in ("how is the disk?", "/run storage:usage", "/jobs"):
            expected = len(tg.texts()) + 1
            tg.feed(message(text))
            wait_for(lambda expected=expected: len(tg.texts()) == expected)
            assert tg.texts()[-1] == TELEGRAM_LINE
        assert models.requests == [] and shell == []
        assert client.get("/api/emergency").json()["active"] is True
        tg.feed(message("/release"))
        wait_for(lambda: not app.state.ctx.emergency.active)
        wait_for(lambda: "Emergency stop released." in tg.texts())
        tg.feed(message("/stop"))
        wait_for(lambda: app.state.ctx.emergency.active)
        client.post("/api/emergency/release")  # the web app releases it too
        assert client.get("/api/emergency").json()["active"] is False


def test_telegram_answers_a_button_press_with_the_line_while_stopped(
    bootstrap: Bootstrap,
) -> None:
    from .test_telegram import press

    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        _stop(client)
        tg.feed(press("a:1:approve", 1000))
        wait_for(lambda: tg.of("answerCallbackQuery"))
        assert tg.of("answerCallbackQuery")[0]["text"] == TELEGRAM_LINE


def test_a_job_the_telegram_run_command_starts_is_cancelled_by_the_stop(
    bootstrap: Bootstrap, script_shell: ScriptShell
) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        script_shell.delay = 30
        tg.feed(message("/run docker:status"))
        wait_for(lambda: len(script_shell.calls) == 1)
        _stop(client)
        runs = wait_for(
            lambda: [
                r
                for r in client.get("/api/jobs/docker:status/runs").json()["items"]
                if r["status"] == "error"
            ]
        )
        assert runs[0]["error"] == f"cancelled ({CANCELLED})"
