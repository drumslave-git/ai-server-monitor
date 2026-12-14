"""A benchmark run end to end: the picked models one after another, the judge's ratings, the
verdicts, Stop, failures and the page's API. The backends are mocked HTTP, `/v1` only; no real
model runs."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.benchmarks.lock import MESSAGE, RUNNING
from ai_server_monitor.benchmarks.service import BUSY, NO_JUDGE
from ai_server_monitor.config import Bootstrap, LLMServer, ServerModel, Settings
from ai_server_monitor.main import create_app

from .conftest import CTX
from .jobfakes import ScriptedModels, ScriptShell
from .test_benchmark_runner import _scenarios
from .test_chat import FakeLLM, call, say

BASE = "http://ollama.test:11434/v1"
SERVER = "ollama"
"""The server Settings name for BASE (taken from the host of the old-shape settings below, which
also turn "pause the app during benchmarks" on for it)."""
OTHER = "http://other.test/v1"
RATING = {"reason": "short and right", "pass": True, "score": 0.5}


def _settings(**bench: Any) -> Settings:
    settings = Settings.model_validate(
        {
            "llm": {"base_url": BASE, "model": "main-m", "context_size": CTX, "max_retries": 0},
            "benchmark": {"judge_server": "ollama", "judge_model": "judge", **bench},
        }
    )
    if judge := settings.benchmark.judge_model:  # the judge is one of its server's models
        server = settings.servers.server(settings.benchmark.judge_server)
        if server is not None and server.model(judge) is None:
            server.models.append(ServerModel(name=judge))
    return settings


def _answers(*, tool: bool = True) -> FakeLLM:
    return FakeLLM(
        call("bash", {"command": "uptime"}), say("Up 12 days, load is low."), say("Fine.")
    )


class Backends:
    """One mocked host: a model per FakeLLM behind `/v1`, and a record of the order the models
    were used in. Anything outside `/v1` is a native call the app must not make: it is recorded
    in `native` and answered 404."""

    def __init__(self, **models: FakeLLM):
        self.models = models
        self.log: list[str] = []
        self.native: list[str] = []
        self.hold: Callable[[str], Awaitable[None]] | None = None

    def note(self, entry: str) -> None:
        if not self.log or self.log[-1] != entry:
            self.log.append(entry)

    async def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if not path.startswith("/v1/"):
            self.native.append(path)
            return httpx.Response(404, json={})
        if path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "b"}, {"id": "a"}]})
        if path == "/v1/chat/completions":
            model = json.loads(request.content)["model"]
            self.note(f"use {model}")
            if self.hold:
                await self.hold(model)
            return self.models[model].handler(request)
        return httpx.Response(404, json={})


def _client(
    bootstrap: Bootstrap, backends: Backends, *, pause: bool = True, **bench: Any
) -> TestClient:
    """The app against `backends`; `pause` is the server's "pause the app during benchmarks"."""
    settings = _settings(**bench)
    settings.servers.servers[0].pause_during_benchmarks = pause
    app = create_app(
        bootstrap,
        llm_transport=httpx.MockTransport(backends.handler),
        seed_settings=settings,
    )
    client = TestClient(app)
    return client


def _until(
    client: TestClient, run_id: int, done: Callable[[dict[str, Any]], bool]
) -> dict[str, Any]:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        run = client.get(f"/api/benchmarks/runs/{run_id}").json()
        if done(run):
            return run
        time.sleep(0.05)
    raise AssertionError(f"the run never got there: {run}")


def _finished(client: TestClient, run_id: int) -> dict[str, Any]:
    return _until(client, run_id, lambda r: r["status"] != "running")


def _pick(*models: str, levels: tuple[str, ...] = ("auto",), attempts: int = 1) -> dict[str, Any]:
    return {
        "models": [{"server": SERVER, "model": m, "context_size": CTX} for m in models],
        "levels": list(levels),
        "attempts": attempts,
    }


def _app(client: TestClient) -> Any:
    return client.app.state  # type: ignore[attr-defined]


def test_a_run_plays_each_model_then_judges_and_asks_the_server_nothing_native(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends(
        **{
            "bench-a": _answers(),
            "bench-b": _answers(),
            "judge": FakeLLM(call("final_result", RATING), call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        started = client.post("/api/benchmarks/runs", json=_pick("bench-a", "bench-b"))
        assert started.status_code == 202
        run = started.json()
        assert run["status"] == "running" and run["pass_score"] == 80
        assert run["judge"] == "ollama · judge"  # the judge's server and model
        assert [m["server"] for m in run["models"]] == ["ollama", "ollama"]
        assert [m["status"] for m in run["models"]] == ["queued", "queued"]
        # the lock is held while it runs
        assert client.get("/api/automation").json()["benchmark"]["run_id"] == run["id"]
        # the LLM is paused for the whole run, by the benchmark; the run itself plays in its own
        # scratch apps, so the pause does not hold it back
        held = client.get("/api/automation").json()
        assert held["paused"] is True and held["by"] == "benchmark"
        run = _finished(client, run["id"])
        assert run["status"] == "done" and run["finished_at"]
        a, b = run["models"]
        assert (a["status"], b["status"]) == ("done", "done")
        # each test model plays, then the judge speaks, then the next model: nothing is unloaded
        assert backends.log == ["use bench-a", "use judge", "use bench-b", "use judge"]
        assert backends.native == []  # only /v1 was ever asked
        # 'up' scored 2/3 of its checks, the dialog 1 check + the judge's 0.5
        assert run["levels"] == ["auto"]
        [level] = a["levels"]
        assert level["level"] == "auto" and a["levels_note"] is None
        assert level["scores"] == {"tools": 66.7, "dialog_short": 75.0}
        assert level["speed"]["requests"] >= 3 and level["speed"]["wall_s"] >= 0
        assert level["verdict"]["worker"]["fits"] is False  # tools 66.7 < 80
        assert level["verdict"]["main"]["reason"].startswith("not rated")
        # the level at a glance: 'up' 66.7 and the dialog 75 pass nothing at 80
        summary = level["summary"]
        assert summary["score"] == pytest.approx(70.85, abs=0.06) and summary["pass_rate"] == 0.0
        assert summary["failed"] == 0 and summary["empty"] == 0 and summary["limit"] == 0
        assert summary["tokens_out"] >= 0 and summary["median_s"] >= 0
        assert a["finished_at"] and a["phase"] == ""
        detail = client.get(f"/api/benchmarks/models/{a['id']}").json()
        by_id = {s["scenario_id"]: s for s in detail["scenarios"]}
        assert by_id["chat"]["judge"] == {"score": 0.5, "reason": "short and right"}
        assert by_id["up"]["judge"] is None and by_id["up"]["checks"][2]["passed"] is False
        assert "Up 12 days" in by_id["up"]["transcript"]
        # the switch is back and everything works again
        after = client.get("/api/automation").json()
        assert after["paused"] is False and after["benchmark"]["active"] is False
        assert after["by"] is None
        assert client.get("/api/benchmarks/setup").json()["running_run_id"] is None
        # the page lists past runs and can delete one
        assert [r["id"] for r in client.get("/api/benchmarks/runs").json()["items"]] == [run["id"]]
        assert client.delete(f"/api/benchmarks/runs/{run['id']}").status_code == 204
        assert client.get(f"/api/benchmarks/runs/{run['id']}").status_code == 404
        assert client.delete(f"/api/benchmarks/runs/{run['id']}").status_code == 404
        assert client.get(f"/api/benchmarks/models/{a['id']}").status_code == 404


def test_a_second_run_cannot_start_while_one_runs_and_stop_ends_it(bootstrap: Bootstrap) -> None:
    release = asyncio.Event()
    backends = Backends(**{"bench-a": _answers(), "bench-b": _answers()})

    async def hold(model: str) -> None:
        await release.wait()

    backends.hold = hold
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick("bench-a", "bench-b")).json()
        _until(client, run["id"], lambda r: "scenario 1/2" in r["models"][0]["phase"])
        again = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert again.status_code == 409 and again.json()["detail"] == MESSAGE
        # the pause is on and stays on: pausing again changes nothing, resuming is refused
        held = client.get("/api/automation").json()
        assert held["paused"] is True and held["by"] == "benchmark"
        pressed = client.post("/api/automation/pause").json()
        assert (pressed["since"], pressed["by"]) == (held["since"], held["by"])
        resumed = client.post("/api/automation/resume")
        assert resumed.status_code == 409 and resumed.json()["detail"] == MESSAGE
        assert client.get("/api/automation").json()["paused"] is True
        assert client.delete(f"/api/benchmarks/runs/{run['id']}").status_code == 409
        assert client.post(f"/api/benchmarks/runs/{run['id'] + 1}/stop").status_code == 409
        stopped = client.post(f"/api/benchmarks/runs/{run['id']}/stop")
        assert stopped.status_code == 200
        run = _finished(client, run["id"])
        assert run["status"] == "stopped" and run["error"] == "stopped by the owner"
        assert [m["status"] for m in run["models"]] == ["stopped", "stopped"]
        assert client.get("/api/automation").json()["benchmark"]["active"] is False
        assert client.get("/api/automation").json()["paused"] is False  # the run's Stop ends it
        assert client.post(f"/api/benchmarks/runs/{run['id']}/stop").status_code == 409


def test_a_run_on_a_server_that_does_not_pause_leaves_the_app_working(
    bootstrap: Bootstrap,
) -> None:
    release = asyncio.Event()
    backends = Backends(**{"bench-a": _answers(), "judge": FakeLLM(call("final_result", RATING))})

    async def hold(model: str) -> None:
        await release.wait()

    backends.hold = hold
    with _client(bootstrap, backends, pause=False) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        # a chat answer in progress does not hold it back: the app is not paused for it
        _app(client).ctx.chat.busy = lambda: True
        started = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert started.status_code == 202, started.text
        run = started.json()
        _until(client, run["id"], lambda r: "scenario 1/2" in r["models"][0]["phase"])
        status = client.get("/api/automation").json()
        assert status["paused"] is False and status["by"] is None
        assert status["benchmark"]["active"] is True and status["benchmark"]["pauses"] is False
        # the owner can pause and resume while it runs
        assert client.post("/api/automation/pause").json()["paused"] is True
        assert client.post("/api/automation/resume").status_code == 200
        # still one run at a time, with a message that does not speak of a pause
        again = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert again.status_code == 409 and again.json()["detail"] == RUNNING
        client.portal.call(release.set)  # type: ignore[union-attr]
        run = _finished(client, run["id"])
        assert run["status"] == "done"
        after = client.get("/api/automation").json()
        assert after["paused"] is False and after["benchmark"]["active"] is False


def test_a_model_the_judge_cannot_rate_fails_and_the_run_goes_on(bootstrap: Bootstrap) -> None:
    backends = Backends(
        **{
            "bench-a": _answers(),
            "bench-b": _answers(),
            "judge": FakeLLM(
                say("no rating"), say("no rating"), say("no rating"), call("final_result", RATING)
            ),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick("bench-a", "bench-b")).json()
        run = _finished(client, run["id"])
        a, b = run["models"]
        assert run["status"] == "done"
        assert a["status"] == "failed" and "no rating" in a["error"]
        assert a["levels"][0]["verdict"] is None  # no rating, no verdict
        assert a["levels"][0]["scores"]["tools"] == 66.7  # hard-check scores kept
        assert b["status"] == "done" and b["levels"][0]["verdict"] is not None


def test_a_backend_that_errors_fails_that_model_only(bootstrap: Bootstrap) -> None:
    backends = Backends(**{"bench-b": _answers(), "judge": FakeLLM(call("final_result", RATING))})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        # "gone" is not served at all: the scenarios fail, so it is the scores that say so
        run = client.post("/api/benchmarks/runs", json=_pick("bench-b", "gone")).json()
        run = _finished(client, run["id"])
        assert run["status"] == "done"
        gone = run["models"][1]
        assert gone["levels"][0]["scores"] == {"tools": 0.0, "dialog_short": 0.0}


def test_a_run_that_cannot_start_says_why(bootstrap: Bootstrap) -> None:
    backends = Backends(**{"bench-a": _answers()})
    with _client(bootstrap, backends, judge_model="") as client:
        no_judge = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert no_judge.status_code == 409 and no_judge.json()["detail"] == NO_JUDGE
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        assert client.post("/api/benchmarks/runs", json=_pick()).status_code == 409
        other = {
            "models": [{"server": "elsewhere", "model": "x", "context_size": CTX}],
            "levels": ["auto"],
        }
        unknown = client.post("/api/benchmarks/runs", json=other)
        assert unknown.status_code == 409
        assert unknown.json()["detail"] == "Not a server of Settings → LLM servers: elsewhere"
        _app(client).ctx.chat.busy = lambda: True
        busy = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert busy.status_code == 409 and busy.json()["detail"] == BUSY
        assert client.get("/api/benchmarks/runs").json() == {"items": []}
        assert client.get("/api/automation").json()["benchmark"]["active"] is False


def test_a_run_a_stop_left_behind_is_marked_interrupted(bootstrap: Bootstrap) -> None:
    backends = Backends()
    with _client(bootstrap, backends) as client:
        store = _app(client).benchmarks.store
        run_id = client.portal.call(  # type: ignore[union-attr]
            lambda: store.create_run(
                [(BASE, "m", "chat", CTX)], judge="j", pass_score=80, levels=["auto"]
            )
        )
    with _client(bootstrap, backends) as client:
        run = client.get(f"/api/benchmarks/runs/{run_id}").json()
        assert run["status"] == "interrupted" and run["models"][0]["status"] == "stopped"
        assert "the app stopped" in run["error"]


def test_results_played_before_servers_had_names_are_named_at_the_next_start(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends()
    with _client(bootstrap, backends) as client:
        store = _app(client).benchmarks.store
        # as 0.21 stored them: an address and no server; one at an address no server has
        run_id = client.portal.call(  # type: ignore[union-attr]
            lambda: store.create_run(
                [(BASE + "/", "m", "chat", CTX), (OTHER, "gone", "chat", CTX)],
                judge="j",
                pass_score=80,
                levels=["auto"],
            )
        )
        client.portal.call(  # type: ignore[union-attr]
            lambda: store.db.write(
                "UPDATE benchmark_models SET server = NULL WHERE run_id = ?", (run_id,)
            )
        )
    with _client(bootstrap, backends) as client:
        run = client.get(f"/api/benchmarks/runs/{run_id}").json()
        assert [(m["model"], m["server"]) for m in run["models"]] == [
            ("m", SERVER),
            ("gone", None),
        ]


def test_the_worker_model_is_a_backend_only_while_it_is_on(bootstrap: Bootstrap) -> None:
    from ai_server_monitor.benchmarks.service import BenchmarkService

    def used_by(role: dict[str, Any], section: str = "worker", *, other: bool = False) -> Any:
        settings = _settings(judge_model="")
        if other:
            settings.servers.servers.append(LLMServer(name="other", base_url=OTHER))
        own = dict(role)
        size = own.pop("context_size", None)
        if own.get("model"):
            target = settings.servers.servers[-1]
            target.models.append(ServerModel(name=own["model"], context_size=size))
            own["server"] = target.name
        current = getattr(settings, section)
        setattr(settings, section, type(current).model_validate(own))
        app = type("App", (), {"settings": settings, "db": None})()
        service = BenchmarkService.__new__(BenchmarkService)
        service.app = app  # type: ignore[assignment]
        return [b.used_by for b in service.backends()]

    own = {"model": "small", "context_size": CTX}
    assert used_by(own) == [["Main model"]]  # switch off
    assert used_by({**own, "enabled": True}) == [["Main model", "Worker model"]]
    assert used_by({"enabled": True}) == [["Main model"]]  # on, no model
    other = {**own, "enabled": True}
    assert used_by(other, other=True) == [["Main model"], ["Worker model"]]
    # the decision model is a user of its server the same way
    assert used_by({"model": "tiny"}, "decision") == [["Main model"]]
    assert used_by({"model": "tiny", "enabled": True}, "decision", other=True) == [
        ["Main model"],
        ["Decision model"],
    ]


def test_the_page_asks_what_it_can_pick_and_how_models_are_judged(bootstrap: Bootstrap) -> None:
    backends = Backends()
    with _client(bootstrap, backends, pass_score=70) as client:
        setup = client.get("/api/benchmarks/setup").json()
        assert setup["judge_model"] == "judge" and setup["pass_score"] == 70
        assert setup["judge_server"] == "ollama" and setup["judge_ready"] is True
        assert "judge_base_url" not in setup
        assert setup["servers"] == ["ollama"]  # the names there are now
        assert setup["running_run_id"] is None
        roles = {r["id"]: r["categories"] for r in setup["roles"]}
        assert roles["decision"] == ["decision", "cards"]
        cats = {c["id"]: c for c in setup["categories"]}
        assert cats["dialog_long"]["judged"] is True and cats["tools"]["judged"] is False
        assert sum(c["scenarios"] for c in setup["categories"] if c["played_as"] == "chat") == 22
        listed = client.get("/api/benchmarks/backends").json()["items"]
        assert listed == [
            {
                "base_url": BASE,
                "server": "ollama",
                "used_by": ["Main model", "Judge"],  # the worker model is off
                "models": ["a", "b"],
                "context_sizes": {"main-m": CTX},  # only the models with a typed size
                "pause_during_benchmarks": True,
                "error": None,
            }
        ]


def test_a_backend_that_cannot_be_asked_is_listed_with_the_reason(bootstrap: Bootstrap) -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={})

    app = create_app(
        bootstrap, llm_transport=httpx.MockTransport(refuse), seed_settings=_settings()
    )
    with TestClient(app) as client:
        item = client.get("/api/benchmarks/backends").json()["items"][0]
        assert item["models"] == [] and "500" in item["error"]


@pytest.mark.parametrize("path", ["/api/benchmarks/runs/99", "/api/benchmarks/models/99"])
def test_unknown_runs_and_models_are_404(bootstrap: Bootstrap, path: str) -> None:
    with _client(bootstrap, Backends()) as client:
        assert client.get(path).status_code == 404


def test_a_chat_pick_needs_its_context_size_and_a_decision_pick_does_not(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends(**{"bench-a": _answers(), "judge": FakeLLM(call("final_result", RATING))})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        for pick in (
            {"server": SERVER, "model": "bench-a"},
            {"server": SERVER, "model": "bench-a", "role": "chat", "context_size": None},
            {"server": SERVER, "model": "bench-a", "context_size": 0},
        ):
            refused = client.post(
                "/api/benchmarks/runs", json={"models": [pick], "levels": ["auto"]}
            )
            assert refused.status_code == 422, pick
        assert client.get("/api/benchmarks/runs").json() == {"items": []}
        decision = {"server": SERVER, "model": "bench-a", "role": "decision"}
        accepted = client.post(
            "/api/benchmarks/runs", json={"models": [decision], "levels": ["auto"]}
        )
        assert accepted.status_code == 202, accepted.text
        _finished(client, accepted.json()["id"])


def test_the_typed_size_of_a_pick_is_stored_shown_and_played_with(bootstrap: Bootstrap) -> None:
    backends = Backends(
        **{
            "bench-a": _answers(),
            "bench-b": _answers(),
            "judge": FakeLLM(call("final_result", RATING), call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        picks = [
            {"server": SERVER, "model": "bench-a", "context_size": 12288},
            {"server": SERVER, "model": "bench-b", "context_size": 4096},
        ]
        run = client.post(
            "/api/benchmarks/runs", json={"models": picks, "levels": ["auto"], "attempts": 1}
        )
        run = _finished(client, run.json()["id"])
        a, b = run["models"]
        assert (a["status"], b["status"]) == ("done", "done")
        assert (a["context_size"], b["context_size"]) == (12288, 4096)
        assert backends.native == []


def test_a_run_waits_for_a_chat_answer_or_a_summary_but_not_for_a_check(
    bootstrap: Bootstrap, models: ScriptedModels, script_shell: ScriptShell
) -> None:
    release = asyncio.Event()
    backends = Backends(**{"bench-a": _answers(), "judge": FakeLLM()})

    async def hold(model: str) -> None:
        await release.wait()

    backends.hold = hold
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        jobs = _app(client).ctx.jobs
        script_shell.delay = 30
        models.script = ["<sleep>"]
        # a check is a script: it does not use the models, so the benchmark starts
        client.portal.call(jobs.start, "docker:status", "manual")  # type: ignore[union-attr]
        wait = time.monotonic() + 5
        while not script_shell.calls and time.monotonic() < wait:
            time.sleep(0.02)
        assert script_shell.calls
        run = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert run.status_code == 202, run.text
        client.post(f"/api/benchmarks/runs/{run.json()['id']}/stop")
        _finished(client, run.json()["id"])
        release.set()
        # a summary run in flight does
        client.portal.call(jobs.start, "summary:daily", "manual")  # type: ignore[union-attr]
        wait = time.monotonic() + 5
        while not models.requests and time.monotonic() < wait:
            time.sleep(0.02)
        busy = client.post("/api/benchmarks/runs", json=_pick("bench-a"))
        assert busy.status_code == 409 and busy.json()["detail"] == BUSY
        assert client.get("/api/automation").json()["benchmark"]["active"] is False


class Keyed(Backends):
    """Backends that note the key each model's request came with."""

    def __init__(self, **models: FakeLLM):
        super().__init__(**models)
        self.auth: dict[str, set[str]] = {}

    async def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/chat/completions":
            model = json.loads(request.content)["model"]
            self.auth.setdefault(model, set()).add(request.headers.get("authorization", ""))
        return await super().handler(request)


def _two_servers(
    bootstrap: Bootstrap,
    backends: Backends,
    *,
    pause: tuple[bool, bool] = (False, False),
    judge_server: str = "a",
    judge_model: str = "judge",
) -> TestClient:
    """Two servers at ONE address (two keys of one cloud, say): a (key-a) and b (key-b)."""

    def server(name: str, key: str, models: list[str], pauses: bool) -> dict[str, Any]:
        return {
            "name": name,
            "base_url": BASE,
            "api_key": key,
            "max_retries": 0,
            "pause_during_benchmarks": pauses,
            "models": [{"name": m, "context_size": CTX} for m in models],
        }

    settings = Settings.model_validate(
        {
            "servers": {
                "servers": [
                    server("a", "key-a", ["bench-a", "judge"], pause[0]),
                    server("b", "key-b", ["bench-b"], pause[1]),
                ]
            },
            "llm": {"server": "a", "model": "bench-a"},
            "benchmark": {"judge_server": judge_server, "judge_model": judge_model},
        }
    )
    app = create_app(
        bootstrap, llm_transport=httpx.MockTransport(backends.handler), seed_settings=settings
    )
    return TestClient(app)


def _pick_on(*picks: tuple[str, str]) -> dict[str, Any]:
    return {
        "models": [{"server": s, "model": m, "context_size": CTX} for s, m in picks],
        "levels": ["auto"],
        "attempts": 1,
    }


def test_a_pick_plays_with_the_key_of_its_own_server_when_two_servers_share_an_address(
    bootstrap: Bootstrap,
) -> None:
    backends = Keyed(**{"bench-b": _answers(), "judge": FakeLLM(call("final_result", RATING))})
    with _two_servers(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick_on(("b", "bench-b")))
        assert run.status_code == 202, run.text
        _finished(client, run.json()["id"])
        assert backends.auth["bench-b"] == {"Bearer key-b"}


@pytest.mark.parametrize("judge_server", ["", "gone"])
def test_a_run_whose_judge_server_is_not_in_the_list_is_refused_and_leaves_no_run(
    bootstrap: Bootstrap, judge_server: str
) -> None:
    backends = Backends(**{"bench-a": _answers()})
    with _two_servers(bootstrap, backends, judge_server=judge_server) as client:
        assert client.get("/api/benchmarks/setup").json()["judge_ready"] is False
        refused = client.post("/api/benchmarks/runs", json=_pick_on(("a", "bench-a")))
        assert refused.status_code == 409
        assert "Settings" in refused.json()["detail"] and "judge" in refused.json()["detail"]
        assert client.get("/api/benchmarks/runs").json() == {"items": []}
        assert client.get("/api/automation").json()["benchmark"]["active"] is False


def test_a_run_whose_judge_model_is_not_a_model_of_its_server_is_refused(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends(**{"bench-a": _answers()})
    with _two_servers(bootstrap, backends, judge_model="nobody") as client:
        refused = client.post("/api/benchmarks/runs", json=_pick_on(("a", "bench-a")))
        assert refused.status_code == 409
        assert client.get("/api/benchmarks/runs").json() == {"items": []}


@pytest.mark.parametrize(
    ("pause", "picks", "pauses"),
    [
        ((False, True), (("a", "bench-a"), ("b", "bench-b")), True),
        ((True, False), (("a", "bench-a"), ("b", "bench-b")), True),
        ((False, False), (("a", "bench-a"), ("b", "bench-b")), False),
        ((False, True), (("a", "bench-a"),), False),
    ],
)
def test_a_run_pauses_the_app_when_any_picked_server_has_the_switch_on(
    bootstrap: Bootstrap,
    pause: tuple[bool, bool],
    picks: tuple[tuple[str, str], ...],
    pauses: bool,
) -> None:
    release = asyncio.Event()
    backends = Backends(
        **{
            "bench-a": _answers(),
            "bench-b": _answers(),
            "judge": FakeLLM(call("final_result", RATING), call("final_result", RATING)),
        }
    )

    async def hold(model: str) -> None:
        await release.wait()

    backends.hold = hold
    with _two_servers(bootstrap, backends, pause=pause) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick_on(*picks))
        assert run.status_code == 202, run.text
        status = client.get("/api/automation").json()
        assert status["benchmark"]["pauses"] is pauses and status["paused"] is pauses
        client.portal.call(release.set)  # type: ignore[union-attr]
        _finished(client, run.json()["id"])


def test_a_busy_chat_refuses_a_run_only_when_the_mix_of_servers_pauses(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends(**{"bench-a": _answers(), "bench-b": _answers(), "judge": FakeLLM()})
    both = (("a", "bench-a"), ("b", "bench-b"))
    with _two_servers(bootstrap, backends, pause=(False, True)) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        _app(client).ctx.chat.busy = lambda: True
        busy = client.post("/api/benchmarks/runs", json=_pick_on(*both))
        assert busy.status_code == 409 and busy.json()["detail"] == BUSY
        free = client.post("/api/benchmarks/runs", json=_pick_on(("a", "bench-a")))
        assert free.status_code == 202, free.text
        client.post(f"/api/benchmarks/runs/{free.json()['id']}/stop")
        _finished(client, free.json()["id"])
