"""Thinking levels in a benchmark run: every scenario is played at every level ticked, the model
stays loaded for all of them, a model that does not think is played once, and every level has
its own scores, speed and verdict. Plus the migration that gave old runs a single level."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from ai_server_monitor.benchmarks.store import BenchmarkStore
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.db import Database, load_migrations

from .test_benchmark_decide import (
    BASE,
    JOB,
    MARKS,
    PICK,
    RIGHT,
    SORT,
    _decider,
)
from .test_benchmark_runner import _scenarios
from .test_benchmark_service import (
    RATING,
    SERVER,
    Backends,
    _answers,
    _app,
    _client,
    _finished,
    _pick,
)
from .test_chat import FakeLLM, call


def _efforts(llm: FakeLLM) -> list[str | None]:
    return [r.get("reasoning_effort") for r in llm.requests]


def _judge(ratings: int) -> FakeLLM:
    return FakeLLM(*(call("final_result", RATING) for _ in range(ratings)))


def _thrice() -> FakeLLM:
    """The replies of `_answers` for three levels of the two scenarios."""
    return FakeLLM(*_answers().script * 3)


def test_every_scenario_is_played_at_every_level_with_nothing_unloaded_between(
    bootstrap: Bootstrap,
) -> None:
    bench = _thrice()
    backends = Backends(
        **{
            "bench-a": bench,
            "judge": FakeLLM(call("final_result", RATING), call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post(
            "/api/benchmarks/runs", json=_pick("bench-a", levels=("none", "high"))
        ).json()
        assert run["levels"] == ["none", "high"]
        run = _finished(client, run["id"])
        assert run["status"] == "done"
        [model] = run["models"]
        assert model["levels_note"] is None
        assert [lv["level"] for lv in model["levels"]] == ["none", "high"]
        # three requests per level, each level at its own effort; the app unloads nothing
        assert _efforts(bench) == ["none"] * 3 + ["high"] * 3
        assert backends.log == ["use bench-a", "use judge"]
        assert backends.native == []
        for lv in model["levels"]:
            assert lv["scores"] == {"tools": 66.7, "dialog_short": 75.0}
            assert lv["verdict"]["main"]["reason"].startswith("not rated")
            assert lv["summary"]["pass_rate"] == 0.0 and lv["speed"]["requests"] >= 3
        detail = client.get(f"/api/benchmarks/models/{model['id']}").json()
        assert sorted((s["level"], s["scenario_id"]) for s in detail["scenarios"]) == [
            ("high", "chat"),
            ("high", "up"),
            ("none", "chat"),
            ("none", "up"),
        ]
        # the judge rated each level's dialog on its own row
        assert all(s["judge"] for s in detail["scenarios"] if s["scenario_id"] == "chat")
        assert all(s["judge"] is None for s in detail["scenarios"] if s["scenario_id"] == "up")


def test_auto_sends_no_reasoning_effort(bootstrap: Bootstrap) -> None:
    bench = _answers()
    backends = Backends(**{"bench-a": bench, "judge": FakeLLM(call("final_result", RATING))})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick("bench-a", levels=("auto",))).json()
        run = _finished(client, run["id"])
        assert run["models"][0]["levels"][0]["level"] == "auto"
        assert _efforts(bench) == [None, None, None]


def test_every_ticked_level_is_played_whether_or_not_the_model_thinks(
    bootstrap: Bootstrap,
) -> None:
    """The app cannot ask the server whether a model thinks, so it plays every level ticked."""
    bench = FakeLLM(*_answers().script * 3)
    backends = Backends(**{"bench-a": bench, "judge": _judge(3)})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post(
            "/api/benchmarks/runs", json=_pick("bench-a", levels=("low", "medium", "high"))
        ).json()
        run = _finished(client, run["id"])
        [model] = run["models"]
        assert run["levels"] == ["low", "medium", "high"]
        assert [lv["level"] for lv in model["levels"]] == ["low", "medium", "high"]
        assert model["levels_note"] is None
        assert _efforts(bench) == ["low"] * 3 + ["medium"] * 3 + ["high"] * 3


async def test_a_run_from_before_keeps_its_note_that_the_model_was_played_once(
    tmp_path: Path,
) -> None:
    db = Database(tmp_path / "note.db")
    await db.connect()
    try:
        store = BenchmarkStore(db)
        run_id = await store.create_run(
            [(BASE, "m", "chat", None)], judge="j", pass_score=80, levels=["low", "high"]
        )
        shown = await store.run(run_id)
        assert shown is not None
        await store.set_model(
            shown["models"][0]["id"], levels_note="Does not think: played once, at low."
        )
        shown = await store.run(run_id)
        assert shown is not None
        assert shown["models"][0]["levels_note"] == "Does not think: played once, at low."
        assert shown["models"][0]["context_size"] is None  # a run before 0.16.0 has none
    finally:
        await db.close()


def test_a_backend_that_does_not_say_is_played_at_every_level(bootstrap: Bootstrap) -> None:
    bench = _thrice()
    # /api/show is a 404 here: not Ollama, so nothing says the model does not think
    backends = Backends(
        **{
            "bench-a": bench,
            "judge": FakeLLM(call("final_result", RATING), call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post(
            "/api/benchmarks/runs", json=_pick("bench-a", levels=("low", "high"))
        ).json()
        model = _finished(client, run["id"])["models"][0]
        assert [lv["level"] for lv in model["levels"]] == ["low", "high"]
        assert model["levels_note"] is None


def test_the_ticked_levels_must_be_some_known_ones(bootstrap: Bootstrap) -> None:
    backends = Backends(**{"bench-a": _answers()})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        assert (
            client.post("/api/benchmarks/runs", json=_pick("bench-a", levels=())).status_code == 422
        )
        bad = client.post("/api/benchmarks/runs", json=_pick("bench-a", levels=("extreme",)))
        assert bad.status_code == 422
        no_levels = {"models": [{"server": SERVER, "model": "bench-a"}]}
        assert client.post("/api/benchmarks/runs", json=no_levels).status_code == 422
        assert client.get("/api/benchmarks/setup").json()["levels"] == [
            "auto",
            "none",
            "low",
            "medium",
            "high",
        ]


def test_a_decision_model_is_played_at_each_level_with_a_verdict_for_each(
    bootstrap: Bootstrap,
) -> None:
    decider = _decider(*RIGHT, *RIGHT)
    backends = Backends(**{"small-m": decider})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        body = {
            "models": [{"server": SERVER, "model": "small-m", "role": "decision"}],
            "levels": ["none", "high", "none"],
            "attempts": 1,
        }
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        assert run["levels"] == ["none", "high"]  # each level once, in the page's order
        [model] = run["models"]
        assert [lv["level"] for lv in model["levels"]] == ["none", "high"]
        for lv in model["levels"]:
            assert lv["verdict"]["decision_model"]["fits"] is True
            assert lv["invalid"] == 0 and lv["summary"]["pass_rate"] == 100.0
        efforts = _efforts(decider)
        assert efforts[:4] == ["none"] * 4 and efforts[4:] == ["high"] * 4
        assert backends.log == ["use small-m"]


# --------------------------------------------------------------------------- migration


async def test_an_old_run_keeps_its_results_as_a_single_level_without_a_name(
    tmp_path: Path,
) -> None:
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:30]:
        old.executescript(sql)
    old.execute("PRAGMA user_version = 30")
    # run 2: the migration to 0.22.0 deletes run 1 of before levels (test_db)
    old.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score) "
        "VALUES (2, 'done', 1.0, 'j', 80)"
    )
    verdict = {"main": {"fits": True, "reason": "ok"}}
    for model_id, name, scores in ((1, "m1", {"tools": 90.0}), (2, "m2", None)):
        old.execute(
            "INSERT INTO benchmark_models (id, run_id, position, base_url, model, status, "
            "phase, scores, speed, verdict, invalid) "
            "VALUES (?, 2, ?, 'u', ?, 'done', '', ?, ?, ?, ?)",
            (
                model_id,
                model_id,
                name,
                json.dumps(scores) if scores else None,
                json.dumps({"wall_s": 1.0}) if scores else None,
                json.dumps(verdict) if scores else None,
                3 if scores else None,
            ),
        )
    old.execute(
        "INSERT INTO benchmark_scenarios (model_id, scenario_id, category, title, score, checks) "
        "VALUES (1, 's', 'tools', 'T', 90.0, '[]')"
    )
    old.commit()
    old.close()

    db = Database(path)
    await db.connect()
    try:
        levels = [dict(r) for r in await db.fetchall("SELECT * FROM benchmark_levels ORDER BY id")]
        # the model with results got one level, named nothing (what was configured is not known)
        assert [(lv["model_id"], lv["level"], lv["invalid"]) for lv in levels] == [(1, None, 3)]
        assert json.loads(levels[0]["scores"]) == {"tools": 90.0}
        assert json.loads(levels[0]["verdict"]) == verdict
        # the scenario row has no level either, and a model with nothing stored has no level row
        row = await db.fetchone("SELECT level, answer_issue FROM benchmark_scenarios")
        assert row is not None and row["level"] is None and row["answer_issue"] is None
        run = await db.fetchone("SELECT levels FROM benchmark_runs")
        assert run is not None and run["levels"] is None
        columns = {r["name"] for r in await db.fetchall("PRAGMA table_info(benchmark_models)")}
        assert not {"scores", "speed", "verdict", "invalid"} & columns
    finally:
        await db.close()


async def test_an_old_run_is_shown_through_the_store_with_one_level(tmp_path: Path) -> None:
    from ai_server_monitor.benchmarks.store import BenchmarkStore

    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:30]:
        old.executescript(sql)
    old.execute("PRAGMA user_version = 30")
    old.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score) "
        "VALUES (2, 'done', 1.0, 'j', 80)"
    )
    old.execute(
        "INSERT INTO benchmark_models "
        "(id, run_id, position, base_url, model, status, phase, scores) "
        "VALUES (1, 2, 1, 'u', 'm1', 'done', '', '{\"tools\": 50.0}')"
    )
    old.commit()
    old.close()
    db = Database(path)
    await db.connect()
    try:
        run: dict[str, Any] | None = await BenchmarkStore(db).run(2)
        assert run is not None and run["levels"] is None
        [model] = run["models"]
        assert [(lv["level"], lv["scores"]) for lv in model["levels"]] == [(None, {"tools": 50.0})]
    finally:
        await db.close()


async def test_a_saved_verdict_reason_names_the_change_requests_category(tmp_path: Path) -> None:
    path = tmp_path / "v33.db"
    old = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:33]:
        old.executescript(sql)
    old.execute("PRAGMA user_version = 33")
    old.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score) "
        "VALUES (2, 'done', 1.0, 'j', 80)"
    )
    old.execute(
        "INSERT INTO benchmark_models (id, run_id, position, base_url, model, status, phase) "
        "VALUES (1, 2, 1, 'u', 'demo-m', 'done', '')"
    )
    reasons = {
        "decision": {"fits": False, "reason": "below 80: Decisions 40, Prompt cards 70"},
        "main": {"fits": True, "reason": "every category reaches 80; weakest Tool calls 90"},
    }
    old.execute(
        "INSERT INTO benchmark_levels (model_id, position, verdict) VALUES (1, 1, ?)",
        (json.dumps(reasons),),
    )
    old.commit()
    old.close()

    db = Database(path)
    await db.connect()
    try:
        row = await db.fetchone("SELECT verdict FROM benchmark_levels")
        assert row is not None
        got = json.loads(row["verdict"])
        assert got["decision"]["reason"] == "below 80: Change requests 40, Prompt cards 70"
        assert got["main"] == reasons["main"]
    finally:
        await db.close()
