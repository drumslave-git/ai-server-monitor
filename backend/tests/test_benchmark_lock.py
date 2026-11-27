"""The benchmark lock: nothing else uses the models while a benchmark runs, and the automation
switch comes back as it was (also after a crash)."""

from __future__ import annotations

import time
from typing import Any

from fastapi.testclient import TestClient

from ai_server_monitor.automation import EMERGENCY_KEY
from ai_server_monitor.benchmarks.lock import KV_KEY, MESSAGE
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels
from .test_telegram import FakeTelegram, make_app, message, running, wait_for


def _settings() -> Settings:
    return Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake-model", "max_retries": 0}}
    )


def _call(client: TestClient, coro: Any) -> Any:
    return client.portal.call(lambda: coro)  # type: ignore[union-attr]


def test_the_lock_holds_back_everything_that_uses_the_models(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        assert client.get("/api/automation").json()["benchmark"]["active"] is False
        _call(client, ctx.benchmark_lock.acquire(7))
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "benchmark"
        assert state["benchmark"]["active"] is True and state["benchmark"]["run_id"] == 7
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        # manual runs, web chat, explain, the run button, cards, the kill switch itself
        for method, url, body in [
            ("post", "/api/jobs/storage:usage/run", None),
            ("post", "/api/chat", {"message": "hi"}),
            ("post", "/api/chat/explain", {"run_id": 1}),
            ("post", "/api/chat/sessions/x/run", {"command": "df"}),
            ("post", "/api/chat/cards/1/answer", {"answers": []}),
            ("post", "/api/automation/pause", None),
            ("post", "/api/automation/resume", None),
        ]:
            reply = getattr(client, method)(url, json=body)
            assert reply.status_code == 409, url
            assert reply.json()["detail"] == MESSAGE, url
        assert models.requests == [] and shell == []
        _call(client, ctx.benchmark_lock.release())
        after = client.get("/api/automation").json()
        assert after["paused"] is False and after["benchmark"]["active"] is False
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert client.post("/api/jobs/storage:usage/run").status_code == 202


def test_the_chat_engine_answers_with_an_error_event_while_locked(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx

        async def ask() -> list[dict[str, Any]]:
            await ctx.benchmark_lock.acquire(1)
            return [e async for e in ctx.chat.run("hello")]

        events = client.portal.call(ask)  # type: ignore[union-attr]
        assert events == [{"type": "error", "message": MESSAGE}]
        assert client.get("/api/chat/sessions").json()["items"] == []


def test_a_switch_that_was_on_stays_on_after_the_benchmark(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        client.post("/api/automation/pause")
        before = client.get("/api/automation").json()
        _call(client, ctx.benchmark_lock.acquire(3))
        _call(client, ctx.benchmark_lock.release())
        after = client.get("/api/automation").json()
        assert after["paused"] is True
        assert (after["since"], after["by"]) == (before["since"], before["by"])
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert client.post("/api/automation/resume").status_code == 200


def test_a_second_acquire_is_refused_and_release_is_idempotent(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        lock = app.state.ctx.benchmark_lock
        _call(client, lock.release())  # nothing held: nothing happens
        _call(client, lock.acquire(1))
        try:
            _call(client, lock.acquire(2))
        except Exception as exc:
            assert str(exc) == MESSAGE
        else:
            raise AssertionError("a second lock was granted")
        assert lock.state is not None and lock.state.run_id == 1
        _call(client, lock.release())
        _call(client, lock.release())
        assert lock.state is None


def test_a_crash_during_a_run_is_undone_at_the_next_start(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _call(client, app.state.ctx.benchmark_lock.acquire(9))
        # the process dies here: the database keeps the lock and the switch it turned on
        stored = _call(client, app.state.ctx.db.kv_get(KV_KEY))
        assert stored["run_id"] == 9 and stored["previous"]["paused"] is False
    app = create_app(bootstrap)
    with TestClient(app) as client:
        ctx = app.state.ctx
        assert ctx.interrupted_benchmark == 9 and not ctx.benchmark_lock.active
        state = client.get("/api/automation").json()
        assert state["paused"] is False and state["benchmark"]["active"] is False
        assert not any(j["paused"] for j in client.get("/api/info").json()["jobs"])
        assert _call(client, ctx.db.kv_get(KV_KEY)) is None
    app = create_app(bootstrap)
    with TestClient(app):
        assert app.state.ctx.interrupted_benchmark is None


def test_a_crash_keeps_a_switch_that_was_on_before_the_run(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        client.post("/api/automation/pause")
        since = client.get("/api/automation").json()["since"]
        _call(client, app.state.ctx.benchmark_lock.acquire(4))
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "ui" and state["since"] == since
        assert all(j["paused"] for j in client.get("/api/info").json()["jobs"])


def test_a_lock_stored_before_the_stop_was_part_of_it_leaves_the_stop_alone(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        db = app.state.ctx.db
        _call(client, db.kv_set(KV_KEY, {"run_id": 5, "since": 1.0, "previous": {"paused": False}}))
        _call(client, db.kv_set(EMERGENCY_KEY, {"active": True, "since": 2.0, "by": "ui"}))
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert app.state.ctx.interrupted_benchmark == 5
        assert state["emergency"] == {"active": True, "since": 2.0, "by": "ui"}
        assert _call(client, app.state.ctx.db.kv_get(KV_KEY)) is None


def test_telegram_chat_and_run_tell_the_owner_a_benchmark_is_running(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    tg = FakeTelegram()
    app = make_app(bootstrap, tg)
    with running(app, tg) as client:
        _call(client, app.state.ctx.benchmark_lock.acquire(5))
        tg.feed(message("how is the disk?"))
        wait_for(lambda: MESSAGE in tg.texts())
        tg.feed(message("/run storage:usage"))
        wait_for(lambda: tg.texts().count(MESSAGE) == 2)
        # the stop the benchmark holds is not the owner's: /stop and /release change nothing
        for command in ("/stop", "/release"):
            tg.feed(message(command))
            wait_for(lambda: "until it ends" in tg.texts()[-1])
        assert app.state.ctx.emergency.by == "benchmark"
        assert models.requests == [] and shell == []
        _call(client, app.state.ctx.benchmark_lock.release())
        time.sleep(0.1)
