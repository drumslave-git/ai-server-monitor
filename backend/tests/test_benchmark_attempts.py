"""Repeats in a benchmark run: each scenario is played several times (attempts), scores and speed
are the median over the attempts with the lowest and highest beside them, every attempt is
stored, and runs can be put side by side. Plus the migration that gave old runs one attempt."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from ai_server_monitor.benchmarks.score import (
    DEFAULT_ATTEMPTS,
    MAX_ATTEMPTS,
    aggregate_scores,
    aggregate_speed,
    level_spread,
    level_summary,
    scenario_stats,
    spread,
)
from ai_server_monitor.benchmarks.store import BenchmarkStore
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.db import Database, load_migrations

from .test_benchmark_decide import BASE, JOB, MARKS, PICK, RIGHT, SORT, _decider
from .test_benchmark_runner import _scenarios
from .test_benchmark_service import Backends, _answers, _app, _client, _finished, _pick
from .test_chat import FakeLLM, call


def _rating(score: float) -> dict[str, Any]:
    return {"reason": "r", "pass": True, "score": score}


# --------------------------------------------------------------------------- the numbers


def test_the_spread_is_the_lowest_and_the_highest_and_needs_two_values() -> None:
    assert spread([3.0, 1.0, 2.0]) == [1.0, 3.0]
    assert spread([5.0]) is None and spread([]) is None


def test_scores_are_the_median_of_each_category_over_the_attempts() -> None:
    got = aggregate_scores(
        [
            {"tools": 100.0, "dialog_short": 20.0},
            {"tools": 40.0, "dialog_short": 80.0},
            {"tools": 70.0},
        ]
    )
    assert got == {"tools": 70.0, "dialog_short": 50.0}
    assert aggregate_scores([]) == {}


def test_speed_is_the_median_rate_and_the_summed_work() -> None:
    first = {
        "tokens_per_s": 10.0,
        "ttft_ms": 500,
        "wall_s": 2.0,
        "requests": 3,
        "completion_tokens": 30,
    }
    second = {**first, "tokens_per_s": 30.0, "ttft_ms": 900, "wall_s": 4.0}
    third = {**first, "tokens_per_s": 20.0, "ttft_ms": None, "requests": 1}
    assert aggregate_speed([first, second, third]) == {
        "tokens_per_s": 20.0,
        "ttft_ms": 700,  # the median of the two that measured it
        "wall_s": 8.0,
        "requests": 7,
        "completion_tokens": 90,
    }
    assert aggregate_speed([]) is None
    nothing = aggregate_speed([{**first, "tokens_per_s": None, "ttft_ms": None}])
    assert nothing is not None and nothing["tokens_per_s"] is None and nothing["ttft_ms"] is None


def test_a_level_played_once_has_no_spread_and_one_played_often_has_it() -> None:
    once = [{"scores": {"tools": 50.0}, "speed": {"tokens_per_s": 9.0, "ttft_ms": 100}}]
    assert level_spread(once) is None and level_spread([]) is None
    often = [
        {"scores": {"tools": 50.0}, "speed": {"tokens_per_s": 9.0, "ttft_ms": 100}},
        {"scores": {"tools": 90.0, "dialog_short": 70.0}, "speed": {"tokens_per_s": 12.0}},
        {"scores": {"tools": 70.0}, "speed": None},
    ]
    got = level_spread(often)
    assert got == {
        "scores": {"tools": [50.0, 90.0]},  # dialog_short was measured once: no spread
        "tokens_per_s": [9.0, 12.0],
        "ttft_ms": None,
    }


def _row(score: float, seconds: float, attempt: int, **extra: Any) -> dict[str, Any]:
    return {"score": score, "duration_s": seconds, "attempt": attempt, **extra}


def test_a_level_is_summarised_per_attempt_and_shown_as_the_median() -> None:
    rows = [
        _row(100.0, 2.0, 1, tokens_out=10),
        _row(60.0, 4.0, 1, tokens_out=10),
        _row(40.0, 6.0, 2, tokens_out=30, answer_issue="empty"),
        _row(40.0, 8.0, 2, tokens_out=30, error="boom"),
        _row(90.0, 1.0, 3, tokens_out=20),
        _row(70.0, 3.0, 3, tokens_out=20),
    ]
    got = level_summary(rows, 80)
    assert got["attempts"] == 3
    assert got["score"] == 80.0 and got["score_range"] == [40.0, 80.0]  # 80, 40, 80
    assert got["pass_rate"] == 50.0  # 50, 0, 50
    assert got["median_s"] == 3.0 and got["time_range"] == [2.0, 7.0]  # 3, 7, 2
    assert got["tokens_out"] == 40  # 20, 60, 40 -> the median
    assert got["empty"] == 1 and got["failed"] == 1  # counted over all attempts


def test_a_scenario_is_summarised_over_its_attempts() -> None:
    rows = [
        {"model_id": 1, "level": "high", "scenario_id": "up", "category": "tools", "title": "Up"}
        | {"score": s, "duration_s": t, **({"error": "x"} if s == 0 else {})}
        for s, t in ((100.0, 2.0), (0.0, 6.0), (50.0, 4.0))
    ] + [
        {"model_id": 2, "level": None, "scenario_id": "up", "category": "tools", "title": "Up"}
        | {"score": 30.0, "duration_s": 1.0}
    ]
    first, second = scenario_stats(rows)
    assert first == {
        "model_id": 1,
        "level": "high",
        "scenario_id": "up",
        "category": "tools",
        "title": "Up",
        "score": 50.0,
        "score_range": [0.0, 100.0],
        "median_s": 4.0,
        "time_range": [2.0, 6.0],
        "attempts": 3,
        "failed": 1,
    }
    assert second["attempts"] == 1 and second["score_range"] is None and second["level"] is None


# --------------------------------------------------------------------------- the store


@pytest.fixture
async def store(tmp_path: Path) -> Any:
    db = Database(tmp_path / "b.db")
    await db.connect()
    yield BenchmarkStore(db)
    await db.close()


async def test_every_attempt_of_a_scenario_is_a_row_and_updates_reach_only_that_attempt(
    store: BenchmarkStore,
) -> None:
    run_id = await store.create_run(
        [("u", "m")], judge="j", pass_score=80, levels=["auto"], attempts=2
    )
    run = await store.run(run_id)
    assert run is not None and run["attempts"] == 2
    model_id = run["models"][0]["id"]
    level_id = await store.add_level(model_id, 1, "auto")
    for attempt, score in ((1, 40.0), (2, 80.0)):
        await store.add_scenario(
            model_id,
            {
                "scenario_id": "s",
                "category": "tools",
                "title": "T",
                "score": score,
                "checks": [],
                "level": "auto",
                "attempt": attempt,
            },
        )
    await store.update_scenario(model_id, "s", "auto", attempt=2, score=95.0)
    rows = await store.scenario_rows(model_id, "auto")
    assert [(r["attempt"], r["score"]) for r in rows] == [(1, 40.0), (2, 95.0)]
    per_attempt = [
        {"scores": {"tools": 40.0}, "speed": {"tokens_per_s": 5.0}},
        {"scores": {"tools": 95.0}, "speed": {"tokens_per_s": 7.0}},
    ]
    await store.set_level(level_id, scores={"tools": 67.5}, per_attempt=per_attempt)
    shown = await store.model(model_id)
    assert shown is not None
    [level] = shown["levels"]
    assert level["spread"] == {
        "scores": {"tools": [40.0, 95.0]},
        "tokens_per_s": [5.0, 7.0],
        "ttft_ms": None,
    }
    assert "per_attempt" not in level
    stats = await store.scenario_stats([run_id])
    assert [(s["scenario_id"], s["score"], s["attempts"]) for s in stats] == [("s", 67.5, 2)]
    assert await store.scenario_stats([]) == []


# --------------------------------------------------------------------------- a run


def test_the_setup_says_how_many_attempts_a_run_can_have(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, Backends()) as client:
        setup = client.get("/api/benchmarks/setup").json()
        assert setup["default_attempts"] == DEFAULT_ATTEMPTS == 3
        assert setup["max_attempts"] == MAX_ATTEMPTS == 10
        for bad in (0, MAX_ATTEMPTS + 1):
            assert (
                client.post("/api/benchmarks/runs", json=_pick("bench-a", attempts=bad)).status_code
                == 422
            )


def test_a_run_without_attempts_plays_each_scenario_three_times(bootstrap: Bootstrap) -> None:
    backends = Backends(**{"bench-a": FakeLLM(), "judge": FakeLLM()})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        body = _pick("bench-a")
        del body["attempts"]
        run = client.post("/api/benchmarks/runs", json=body).json()
        assert run["attempts"] == 3
        client.post(f"/api/benchmarks/runs/{run['id']}/stop")
        _finished(client, run["id"])


def test_each_scenario_is_played_attempt_by_attempt_and_the_scores_are_their_median(
    bootstrap: Bootstrap,
) -> None:
    bench = FakeLLM(*_answers().script * 3)
    ratings = (0.1, 0.9, 0.5)  # the dialog scenario is rated 55, 95 and 75 on its attempts
    judge = FakeLLM(*(call("final_result", _rating(r)) for r in ratings))
    backends = Backends(**{"bench-a": bench, "judge": judge})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        run = client.post("/api/benchmarks/runs", json=_pick("bench-a", attempts=3)).json()
        run = _finished(client, run["id"])
        assert run["status"] == "done" and run["attempts"] == 3
        [model] = run["models"]
        [level] = model["levels"]
        assert level["scores"] == {"tools": 66.7, "dialog_short": 75.0}  # the medians
        assert level["spread"]["scores"] == {"tools": [66.7, 66.7], "dialog_short": [55.0, 95.0]}
        assert level["summary"]["attempts"] == 3
        assert level["summary"]["score_range"] is not None
        assert level["speed"]["requests"] >= 9  # summed over the attempts
        # one load for all the attempts, then one unload, then the judge
        assert backends.log == ["use bench-a", "unload bench-a", "use judge", "unload judge"]
        detail = client.get(f"/api/benchmarks/models/{model['id']}").json()
        assert [(s["scenario_id"], s["attempt"]) for s in detail["scenarios"]] == [
            ("up", 1),
            ("chat", 1),
            ("up", 2),
            ("chat", 2),
            ("up", 3),
            ("chat", 3),
        ]
        chat = [s["score"] for s in detail["scenarios"] if s["scenario_id"] == "chat"]
        assert chat == [55.0, 95.0, 75.0]


def test_a_decision_model_is_played_for_each_attempt(bootstrap: Bootstrap) -> None:
    decider = _decider(*RIGHT, *RIGHT)
    backends = Backends(**{"small-m": decider})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        body = {
            "models": [{"base_url": BASE, "model": "small-m", "role": "decision"}],
            "levels": ["auto"],
            "attempts": 2,
        }
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        [model] = run["models"]
        [level] = model["levels"]
        assert run["status"] == "done" and level["summary"]["attempts"] == 2
        assert level["invalid"] == 0 and level["verdict"]["decision_model"]["fits"] is True
        assert len(decider.requests) == 8  # four cases, twice
        assert backends.log == ["use small-m", "unload small-m"]


def test_runs_are_compared_side_by_side(bootstrap: Bootstrap) -> None:
    backends = Backends(
        **{
            "bench-a": FakeLLM(*_answers().script * 2),
            "judge": FakeLLM(
                call("final_result", _rating(0.5)), call("final_result", _rating(0.9))
            ),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._scenarios = _scenarios()
        ids = []
        for _ in range(2):
            started = client.post("/api/benchmarks/runs", json=_pick("bench-a", attempts=1))
            ids.append(_finished(client, started.json()["id"])["id"])
        got = client.get("/api/benchmarks/compare", params={"ids": [ids[1], ids[0]]})
        assert got.status_code == 200
        body = got.json()
        assert [r["id"] for r in body["runs"]] == [ids[1], ids[0]]  # in the order asked for
        assert all(r["attempts"] == 1 for r in body["runs"])
        by_model = {r["models"][0]["id"] for r in body["runs"]}
        assert {s["model_id"] for s in body["scenarios"]} == by_model
        assert len(body["scenarios"]) == 4  # two scenarios of two runs
        chat = sorted(s["score"] for s in body["scenarios"] if s["scenario_id"] == "chat")
        assert chat == [75.0, 95.0]
        assert all(s["attempts"] == 1 and s["score_range"] is None for s in body["scenarios"])
        # the same run twice is one run; an unknown run is not found; one run is no comparison
        same = client.get("/api/benchmarks/compare", params={"ids": [ids[0], ids[0], ids[1]]})
        assert [r["id"] for r in same.json()["runs"]] == [ids[0], ids[1]]
        assert (
            client.get("/api/benchmarks/compare", params={"ids": [ids[0], 999]}).status_code == 404
        )
        assert client.get("/api/benchmarks/compare", params={"ids": [ids[0]]}).status_code == 422


# --------------------------------------------------------------------------- migration


async def test_an_old_run_was_played_once(tmp_path: Path) -> None:
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    for _version, _name, sql in load_migrations()[:31]:
        old.executescript(sql)
    old.execute("PRAGMA user_version = 31")
    old.execute(
        "INSERT INTO benchmark_runs (id, status, started_at, judge, pass_score, levels) "
        "VALUES (1, 'done', 1.0, 'j', 80, '[\"auto\"]')"
    )
    old.execute(
        "INSERT INTO benchmark_models "
        "(id, run_id, position, base_url, model, status, phase) "
        "VALUES (1, 1, 1, 'u', 'm1', 'done', '')"
    )
    old.execute(
        "INSERT INTO benchmark_levels (id, model_id, position, level, scores) "
        "VALUES (1, 1, 1, 'auto', ?)",
        (json.dumps({"tools": 50.0}),),
    )
    old.execute(
        "INSERT INTO benchmark_scenarios "
        "(model_id, scenario_id, category, title, score, checks, level) "
        "VALUES (1, 's', 'tools', 'T', 50.0, '[]', 'auto')"
    )
    old.commit()
    old.close()
    db = Database(path)
    await db.connect()
    try:
        shown = await BenchmarkStore(db).run(1)
        assert shown is not None and shown["attempts"] is None
        [level] = shown["models"][0]["levels"]
        assert level["spread"] is None and level["scores"] == {"tools": 50.0}
        row = await db.fetchone("SELECT attempt FROM benchmark_scenarios")
        assert row is not None and row["attempt"] == 1
    finally:
        await db.close()
