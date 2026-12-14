"""The benchmark lock: while a benchmark runs the LLM is paused and stays paused, and the switch
comes back as it was (also after a crash)."""

from __future__ import annotations

import asyncio
import functools
from typing import Any

import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.automation import KV_KEY as AUTOMATION_KEY
from ai_server_monitor.benchmarks.lock import KV_KEY, MESSAGE, RUNNING, BenchmarkRunning
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels, ScriptShell

pytestmark = pytest.mark.usefixtures("skip_evidence")


def _settings() -> Settings:
    return Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake-model", "max_retries": 0}}
    )


def _call(client: TestClient, fn: Any, *args: Any) -> Any:
    return client.portal.call(fn, *args)  # type: ignore[union-attr]


def test_acquire_pauses_the_llm_and_refuses_the_resume_until_release(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        assert client.get("/api/automation").json()["benchmark"]["active"] is False
        _call(client, ctx.benchmark_lock.acquire, 7)
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "benchmark"
        assert state["benchmark"]["active"] is True and state["benchmark"]["run_id"] == 7
        stored = _call(client, ctx.db.kv_get, AUTOMATION_KEY)
        assert stored["paused"] is True and stored["by"] == "benchmark"
        refused = client.post("/api/automation/resume")
        assert refused.status_code == 409 and refused.json()["detail"] == MESSAGE
        assert client.get("/api/automation").json()["paused"] is True
        _call(client, ctx.benchmark_lock.release)
        after = client.get("/api/automation").json()
        assert after["paused"] is False and after["benchmark"]["active"] is False
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        assert client.post("/api/automation/resume").status_code == 200


def test_nothing_else_is_refused_while_a_benchmark_runs(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _call(client, ctx.benchmark_lock.acquire, 7)
        assert client.post("/api/jobs/storage:usage/run").status_code == 202
        models.script = ["All fine."]

        async def ask() -> list[dict[str, Any]]:
            return [e async for e in ctx.chat.run("hello")]

        events = _call(client, ask)
        assert not any(e["type"] == "error" for e in events)
        # pausing again is fine and changes nothing
        again = client.post("/api/automation/pause")
        assert again.status_code == 200 and again.json()["by"] == "benchmark"


def test_a_summary_run_in_flight_is_cancelled_when_a_benchmark_starts(
    bootstrap: Bootstrap, models: ScriptedModels
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        models.script = ["<sleep>"]

        async def go() -> None:
            task = asyncio.create_task(ctx._scheduled_run("summary:daily"))
            async with asyncio.timeout(4):
                while not models.requests:
                    await asyncio.sleep(0.02)
            await ctx.benchmark_lock.acquire(1)
            await asyncio.gather(task, return_exceptions=True)

        _call(client, go)
        [stopped] = client.get("/api/jobs/summary:daily/runs").json()["items"]
        assert stopped["error"] == "cancelled (LLM paused)"


def test_a_pause_that_was_on_stays_on_after_the_benchmark(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        client.post("/api/automation/pause")
        before = client.get("/api/automation").json()
        _call(client, ctx.benchmark_lock.acquire, 3)
        held = client.get("/api/automation").json()
        # already paused: the switch keeps its owner, and the run still refuses the resume
        assert held["paused"] is True and held["by"] == "ui" and held["benchmark"]["active"]
        assert client.post("/api/automation/resume").status_code == 409
        _call(client, ctx.benchmark_lock.release)
        after = client.get("/api/automation").json()
        assert after["paused"] is True
        assert (after["since"], after["by"]) == (before["since"], before["by"])
        stored = _call(client, ctx.db.kv_get, AUTOMATION_KEY)
        assert (stored["since"], stored["by"]) == (before["since"], before["by"])
        assert client.post("/api/automation/resume").status_code == 200


def test_release_publishes_the_switch_it_restored(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        published: list[tuple[str, Any]] = []
        original = ctx.events.publish

        def record(kind: str, data: Any = None, *args: Any, **kwargs: Any) -> Any:
            published.append((kind, data))
            return original(kind, data, *args, **kwargs)

        ctx.events.publish = record
        _call(client, ctx.benchmark_lock.acquire, 3)
        _call(client, ctx.benchmark_lock.release)
        changed = [d for kind, d in published if kind == "automation.changed"]
        assert [d["paused"] for d in changed] == [True, False]
        assert [d["active"] for kind, d in published if kind == "benchmark.lock"] == [True, False]


def test_a_second_acquire_is_refused_and_release_is_idempotent(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        lock = app.state.ctx.benchmark_lock
        _call(client, lock.release)  # nothing held: nothing happens
        _call(client, lock.acquire, 1)
        try:
            _call(client, lock.acquire, 2)
        except Exception as exc:
            assert str(exc) == MESSAGE
        else:
            raise AssertionError("a second lock was granted")
        assert lock.state is not None and lock.state.run_id == 1
        _call(client, lock.release)
        _call(client, lock.release)
        assert lock.state is None


def test_an_acquire_that_fails_while_pausing_restores_and_raises(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx

        async def broken(by: str = "ui") -> list[str]:
            raise RuntimeError("database is gone")

        working = ctx.pause_llm
        monkeypatch.setattr(ctx, "pause_llm", broken)
        with pytest.raises(RuntimeError, match="database is gone"):
            _call(client, ctx.benchmark_lock.acquire, 4)
        assert not ctx.benchmark_lock.active
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        assert client.get("/api/automation").json()["paused"] is False
        # a pause the owner had set is still there after the failed attempt
        monkeypatch.setattr(ctx, "pause_llm", working)
        client.post("/api/automation/pause")
        since = client.get("/api/automation").json()["since"]
        monkeypatch.setattr(ctx, "pause_llm", broken)
        with pytest.raises(RuntimeError, match="database is gone"):
            _call(client, ctx.benchmark_lock.acquire, 5)
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "ui" and state["since"] == since


def test_a_crash_during_a_run_is_undone_at_the_next_start(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _call(client, app.state.ctx.benchmark_lock.acquire, 9)
        # the process dies here: the database keeps the lock and the switch it turned on
        stored = _call(client, app.state.ctx.db.kv_get, KV_KEY)
        assert stored["run_id"] == 9 and stored["previous"]["paused"] is False
    app = create_app(bootstrap)
    with TestClient(app) as client:
        ctx = app.state.ctx
        assert ctx.interrupted_benchmark == 9 and not ctx.benchmark_lock.active
        state = client.get("/api/automation").json()
        assert state["paused"] is False and state["benchmark"]["active"] is False
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        assert _call(client, ctx.db.kv_get, AUTOMATION_KEY)["paused"] is False
    app = create_app(bootstrap)
    with TestClient(app):
        assert app.state.ctx.interrupted_benchmark is None


def test_a_crash_keeps_a_pause_that_was_on_before_the_run(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        client.post("/api/automation/pause")
        since = client.get("/api/automation").json()["since"]
        _call(client, app.state.ctx.benchmark_lock.acquire, 4)
    app = create_app(bootstrap)
    with TestClient(app) as client:
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "ui" and state["since"] == since
        assert client.post("/api/automation/resume").status_code == 200


def _keep_going(lock: Any, run_id: int) -> Any:
    """`acquire` for a run whose servers all have "pause the app during benchmarks" off."""
    return functools.partial(lock.acquire, run_id, pause=False)


def test_a_run_that_does_not_pause_holds_the_lock_and_leaves_the_switch_alone(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        lock = ctx.benchmark_lock
        published: list[tuple[str, Any]] = []
        original = ctx.events.publish

        def record(kind: str, data: Any = None, *args: Any, **kwargs: Any) -> Any:
            published.append((kind, data))
            return original(kind, data, *args, **kwargs)

        ctx.events.publish = record
        _call(client, _keep_going(lock, 6))
        state = client.get("/api/automation").json()
        assert state["paused"] is False and state["by"] is None
        assert state["benchmark"] == {
            "active": True,
            "run_id": 6,
            "since": state["benchmark"]["since"],
            "pauses": False,
        }
        assert _call(client, ctx.db.kv_get, KV_KEY)["pauses"] is False
        # the owner turns the switch on and off while it goes
        assert client.post("/api/automation/pause").status_code == 200
        assert client.post("/api/automation/resume").status_code == 200
        assert client.post("/api/automation/pause").status_code == 200
        # one run at a time, told without speaking of a pause
        with pytest.raises(BenchmarkRunning) as refused:
            _call(client, lock.acquire, 7)
        assert str(refused.value) == RUNNING
        lock.guard_resume()  # nothing refused
        _call(client, lock.release)
        # the switch the owner set stays as it is; the lock is gone
        after = client.get("/api/automation").json()
        assert after["paused"] is True and after["by"] == "ui"
        assert after["benchmark"]["active"] is False and after["benchmark"]["pauses"] is False
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        locks = [d["active"] for kind, d in published if kind == "benchmark.lock"]
        assert locks == [True, False]
        # the sidebar hears of the lock with the switch, when it is taken and when it is freed
        changed = [d for kind, d in published if kind == "automation.changed"]
        assert changed[0]["benchmark"]["active"] is True
        assert changed[-1]["benchmark"]["active"] is False


def test_a_run_that_pauses_refuses_the_resume_with_the_pause_message(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        lock = app.state.ctx.benchmark_lock
        _call(client, lock.acquire, 8)
        assert lock.to_dict()["pauses"] is True
        with pytest.raises(BenchmarkRunning) as refused:
            lock.guard_resume()
        assert str(refused.value) == MESSAGE
        _call(client, lock.release)
        lock.guard_resume()


def test_a_crash_during_a_run_that_did_not_pause_keeps_the_switch_the_owner_set(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _call(client, _keep_going(app.state.ctx.benchmark_lock, 5))
        client.post("/api/automation/pause")
        since = client.get("/api/automation").json()["since"]
    app = create_app(bootstrap)
    with TestClient(app) as client:
        ctx = app.state.ctx
        assert ctx.interrupted_benchmark == 5 and not ctx.benchmark_lock.active
        state = client.get("/api/automation").json()
        assert state["paused"] is True and state["by"] == "ui" and state["since"] == since
        assert _call(client, ctx.db.kv_get, KV_KEY) is None


def test_a_lock_stored_before_servers_had_the_switch_paused_the_app(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        _call(client, app.state.ctx.benchmark_lock.acquire, 3)
        stored = _call(client, app.state.ctx.db.kv_get, KV_KEY)
        del stored["pauses"]  # as 0.21 stored it
        _call(client, app.state.ctx.db.kv_set, KV_KEY, stored)
    app = create_app(bootstrap)
    with TestClient(app) as client:
        assert app.state.ctx.interrupted_benchmark == 3
        assert client.get("/api/automation").json()["paused"] is False


def test_a_pause_asked_for_during_a_benchmark_stays_after_it(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _call(client, ctx.benchmark_lock.acquire, 3)
        assert _call(client, ctx.benchmark_lock.keep_paused, "rule: on battery") is True
        assert _call(client, ctx.benchmark_lock.keep_paused, "rule: on battery") is False  # once
        _call(client, ctx.benchmark_lock.release)
        after = client.get("/api/automation").json()
        assert after["paused"] is True and after["by"] == "rule: on battery"
        assert _call(client, ctx.db.kv_get, KV_KEY) is None
        assert client.post("/api/automation/resume").status_code == 200


def test_a_pause_kept_during_a_benchmark_survives_a_crash_of_the_run(
    bootstrap: Bootstrap,
) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        ctx = app.state.ctx
        _call(client, ctx.benchmark_lock.acquire, 3)
        _call(client, ctx.benchmark_lock.keep_paused, "rule: on battery")
        ctx.benchmark_lock.state = None  # the process died: only the stored lock is left
        assert _call(client, ctx.benchmark_lock.recover) == 3
        assert ctx.automation.paused is True and ctx.automation.by == "rule: on battery"


def test_a_pause_is_not_kept_when_no_benchmark_pauses_the_app(bootstrap: Bootstrap) -> None:
    app = create_app(bootstrap, seed_settings=_settings())
    with TestClient(app) as client:
        lock = app.state.ctx.benchmark_lock
        assert _call(client, lock.keep_paused, "rule: x") is False  # no benchmark
        _call(client, lock.acquire, 3)
        _call(client, lock.release)
        _call(client, functools.partial(lock.acquire, 4, pause=False))
        assert _call(client, lock.keep_paused, "rule: x") is False  # it holds no switch
        _call(client, lock.release)
