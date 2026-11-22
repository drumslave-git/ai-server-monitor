"""Benchmark scoring, storage, unloading and the runner (Pydantic Evals harness), all against
scripted models and mocked HTTP: no real model is called."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest

from ai_server_monitor.benchmarks.runner import (
    JudgeFailed,
    judge_config,
    judge_dialogs,
    play_scenarios,
)
from ai_server_monitor.benchmarks.scenarios import Scenario
from ai_server_monitor.benchmarks.score import (
    ROLES,
    attempt_stats,
    category_scores,
    level_summary,
    scenario_score,
    speed,
    verdict,
)
from ai_server_monitor.benchmarks.store import BenchmarkStore
from ai_server_monitor.benchmarks.unload import list_models, unload
from ai_server_monitor.config import Settings
from ai_server_monitor.db import Database
from ai_server_monitor.llm.modelinfo import same_model

from .conftest import LLM_URL
from .test_chat import FakeLLM, call, say

# --------------------------------------------------------------------------- scoring


def test_a_scenario_scores_the_mean_of_its_checks_and_the_judge() -> None:
    assert scenario_score([True, True, False, True], None) == 75.0
    assert scenario_score([True, False], 1.0) == 66.7
    assert scenario_score([], None) == 0.0
    assert scenario_score([True], 7.0) == 100.0  # a rating is clamped to 0-1


def test_a_category_is_the_mean_of_its_scenarios() -> None:
    got = category_scores([("tools", 100), ("tools", 50), ("topic", 80)])
    assert got == {"topic": 80.0, "tools": 75.0}


def test_the_verdict_names_the_weakest_category() -> None:
    every = {c: 90.0 for needs in ROLES.values() for c in needs}
    ok = verdict(every, 80)
    assert all(v["fits"] is True for v in ok.values())
    assert "weakest" in ok["main"]["reason"]
    weak = verdict({**every, "tools": 60.0, "memory": 70.0}, 80)
    assert weak["worker"] == {"fits": False, "reason": "below 80: Tool calls 60"}
    assert weak["main"]["fits"] is False and "Memory 70" in weak["main"]["reason"]
    assert weak["decision"]["fits"] is True


def test_a_role_with_no_scenarios_is_not_rated() -> None:
    got = verdict({"decision": 100.0, "cards": 100.0}, 80)
    assert got["decision"]["fits"] is True
    assert got["worker"]["fits"] is None and "not rated" in got["worker"]["reason"]


def test_an_attempt_counts_reasoning_tokens_and_says_when_it_ended_badly() -> None:
    ok = {"status": "ok", "finish_reason": "stop", "response_chars": 5, "completion_tokens": 10}
    think = {**ok, "reasoning_chars": 300, "completion_tokens": 90}
    assert attempt_stats([ok, think]) == {"reasoning_chars": 300, "tokens_out": 100, "issue": None}
    cut = {**ok, "finish_reason": "length"}
    assert attempt_stats([ok, cut])["issue"] == "limit"
    silent = {"status": "ok", "finish_reason": "stop", "response_chars": 0, "completion_tokens": 50}
    assert attempt_stats([silent])["issue"] == "empty"
    # a reply that is only a tool call is not empty; the title request has its own effort
    call_only = {**silent, "tool_calls_count": 1}
    title = {**silent, "purpose": "chat_title", "reasoning_chars": 999}
    assert attempt_stats([call_only, title]) == {
        "reasoning_chars": 0,
        "tokens_out": 50,
        "issue": None,
    }
    assert attempt_stats([]) == {"reasoning_chars": 0, "tokens_out": 0, "issue": None}


def test_a_level_at_a_glance() -> None:
    rows = [
        {"score": 100.0, "duration_s": 2.0, "tokens_out": 10, "reasoning_chars": 0},
        {"score": 60.0, "duration_s": 6.0, "tokens_out": 20, "reasoning_chars": 50},
        {"score": 80.0, "duration_s": 4.0, "answer_issue": "empty", "error": "boom"},
        {"score": 0.0, "duration_s": 9.0, "answer_issue": "limit"},
    ]
    got = level_summary(rows, 80)
    assert got == {
        "score": 60.0,
        "pass_rate": 50.0,  # 100 and 80 reach 80
        "median_s": 5.0,
        "tokens_out": 30,
        "reasoning_chars": 50,
        "empty": 1,
        "limit": 1,
        "failed": 1,
        "attempts": 1,
        "score_range": None,
        "time_range": None,
    }
    nothing = level_summary([], 80)
    assert nothing["score"] is None and nothing["pass_rate"] is None and nothing["median_s"] is None


def test_speed_counts_only_the_time_spent_writing() -> None:
    calls = [
        {"status": "ok", "ttft_ms": 500, "total_ms": 2500, "completion_tokens": 100},
        {"status": "ok", "ttft_ms": 1500, "total_ms": 4500, "completion_tokens": 200},
        {"status": "error", "ttft_ms": 1, "total_ms": 2, "completion_tokens": 9},
    ]
    got = speed(calls, 12.34)
    assert got == {
        "tokens_per_s": 60.0,  # 300 tokens in 5 s of writing
        "ttft_ms": 1000,
        "wall_s": 12.3,
        "requests": 2,
        "completion_tokens": 300,
    }
    empty = speed([], 1.0)
    assert empty["tokens_per_s"] is None and empty["ttft_ms"] is None


# --------------------------------------------------------------------------- store


@pytest.fixture
async def store(tmp_path: Any) -> AsyncIterator[BenchmarkStore]:
    db = Database(tmp_path / "b.db")
    await db.connect()
    yield BenchmarkStore(db)
    await db.close()


async def test_a_run_keeps_its_models_and_scenarios(store: BenchmarkStore) -> None:
    run_id = await store.create_run(
        [("http://a/v1", "m1"), ("http://a/v1", "m2")],
        judge="j",
        pass_score=80,
        levels=["auto", "high"],
    )
    run = await store.run(run_id)
    assert run and run["status"] == "running" and run["judge"] == "j"
    assert run["levels"] == ["auto", "high"]
    assert [(m["position"], m["model"], m["status"]) for m in run["models"]] == [
        (1, "m1", "queued"),
        (2, "m2", "queued"),
    ]
    first = run["models"][0]["id"]
    await store.set_model(first, status="done", levels_note="played once")
    auto = await store.add_level(first, 1, "auto")
    high = await store.add_level(first, 2, "high")
    await store.set_level(auto, scores={"topic": 90.0}, verdict={"main": {"fits": True}})
    await store.set_level(high, scores={"topic": 10.0}, invalid=2, summary={"score": 10.0})
    for level in ("auto", "high"):
        await store.add_scenario(
            first,
            {
                "scenario_id": "s",
                "category": "topic",
                "title": "T",
                "score": 90.0,
                "checks": [{"label": "ran: df", "passed": True, "detail": ""}],
                "judge": None,
                "transcript": "x",
                "level": level,
                "reasoning_chars": 40,
                "tokens_out": 12,
                "answer_issue": "empty" if level == "high" else None,
            },
        )
    # the same scenario played at two levels is two rows; an update reaches only its level
    await store.update_scenario(
        first, "s", "auto", score=50.0, judge={"score": 0.5, "reason": "meh"}
    )
    shown = await store.model(first)
    assert shown and shown["levels_note"] == "played once"
    first_level, second_level = shown["levels"]
    assert first_level["level"] == "auto" and first_level["scores"] == {"topic": 90.0}
    assert first_level["verdict"]["main"]["fits"] and first_level["summary"] is None
    assert second_level["level"] == "high" and second_level["invalid"] == 2
    assert second_level["summary"] == {"score": 10.0}
    by_level = {s["level"]: s for s in shown["scenarios"]}
    scenario = by_level["auto"]
    assert scenario["score"] == 50.0 and scenario["judge"]["reason"] == "meh"
    assert scenario["checks"][0]["passed"] is True and scenario["reasoning_chars"] == 40
    assert by_level["high"]["score"] == 90.0 and by_level["high"]["answer_issue"] == "empty"
    rows = await store.scenario_rows(first, "high")
    assert [r["level"] for r in rows] == ["high"]
    listed = await store.runs()
    assert [lv["level"] for lv in listed[0]["models"][0]["levels"]] == ["auto", "high"]
    assert await store.model(9999) is None and await store.run(9999) is None
    assert [r["id"] for r in await store.runs()] == [run_id]


async def test_an_interrupted_run_marks_what_was_unfinished(store: BenchmarkStore) -> None:
    run_id = await store.create_run(
        [("u", "done"), ("u", "left")], judge="j", pass_score=80, levels=["auto"]
    )
    models = (await store.run(run_id) or {})["models"]
    await store.set_model(models[0]["id"], status="done")
    await store.mark_interrupted(run_id)
    run = await store.run(run_id)
    assert run and run["status"] == "interrupted" and run["finished_at"]
    assert [m["status"] for m in run["models"]] == ["done", "stopped"]


async def test_deleting_a_run_takes_its_models_and_scenarios(store: BenchmarkStore) -> None:
    run_id = await store.create_run([("u", "m")], judge="j", pass_score=80, levels=["auto"])
    model_id = (await store.run(run_id) or {})["models"][0]["id"]
    await store.add_level(model_id, 1, "auto")
    await store.add_scenario(
        model_id,
        {"scenario_id": "s", "category": "topic", "title": "T", "score": 1.0, "checks": []},
    )
    assert await store.delete_run(run_id) is True
    assert await store.delete_run(run_id) is False
    assert await store.model(model_id) is None
    rows = await store.db.fetchall("SELECT id FROM benchmark_scenarios")
    assert rows == []
    assert await store.db.fetchall("SELECT id FROM benchmark_levels") == []


# --------------------------------------------------------------------------- unload


class Backend:
    """A mocked backend; it lets go of the model after `unload_after` polls."""

    def __init__(self, kind: str, loaded: bool = True, unload_after: int = 2):
        self.kind, self.loaded, self.left = kind, loaded, unload_after
        self.seen: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(f"{request.method} {request.url.path}")
        path = request.url.path
        if self.kind == "ollama":
            if path == "/api/generate":
                return httpx.Response(200, json={"done": True})
            if path == "/api/ps":
                self.left -= 1
                held = self.left > 0
                return httpx.Response(200, json={"models": [{"name": "m:latest"}] if held else []})
        if self.kind == "router":
            if path == "/models" and request.method == "GET":
                if self.left <= 0:
                    self.loaded = False
                self.left -= 1
                value = "loaded" if self.loaded else "unloaded"
                return httpx.Response(200, json={"data": [{"id": "m", "status": {"value": value}}]})
            if path == "/models/unload":
                return httpx.Response(200, json={"success": True})
        if self.kind == "plain" and path == "/v1/models":
            return httpx.Response(200, json={"data": [{"id": "b"}, {"id": "a"}]})
        if self.kind == "plain" and path == "/models":
            return httpx.Response(200, json={"data": [{"id": "m"}]})
        return httpx.Response(404, json={})


def _client(backend: Backend) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(backend.handler))


async def test_ollama_is_unloaded_with_keep_alive_zero_and_waited_for() -> None:
    backend = Backend("ollama", unload_after=3)
    told: list[str] = []

    async def waiting(text: str) -> None:
        told.append(text)

    async with _client(backend) as client:
        done = await unload(client, "http://ollama:11434/v1", "m", waiting=waiting, poll_s=0)
    assert done.kind == "ollama"
    assert backend.seen[0] == "POST /api/generate"
    assert backend.seen.count("GET /api/ps") == 3 and len(told) == 2


async def test_a_llama_server_router_is_unloaded_and_waited_for() -> None:
    backend = Backend("router", unload_after=2)
    async with _client(backend) as client:
        done = await unload(client, "http://llama:8080/v1", "m", poll_s=0)
    assert done.kind == "llama-server" and "POST /models/unload" in backend.seen


async def test_a_router_that_holds_nothing_is_not_asked_to_unload() -> None:
    backend = Backend("router", loaded=False)
    async with _client(backend) as client:
        done = await unload(client, "http://llama:8080/v1", "m", poll_s=0)
    assert done.kind == "llama-server" and "POST /models/unload" not in backend.seen


async def test_an_endpoint_without_an_unload_call_has_nothing_to_wait_for() -> None:
    async with _client(Backend("plain")) as client:
        done = await unload(client, "https://api.example.invalid/v1", "m", poll_s=0)
        assert done.kind == "none"
        assert await list_models(client, "https://api.example.invalid/v1") == ["a", "b"]


async def test_a_failed_ollama_unload_is_an_error() -> None:
    async with _client(Backend("none")) as client:
        with pytest.raises(httpx.HTTPStatusError):
            await unload(client, "http://ollama:11434/v1", "m", poll_s=0)


class Variants:
    """An Ollama that holds a model and its `-asm` variant; each leaves on its own keep_alive 0
    (the variant one poll later)."""

    def __init__(self, loaded: list[str]):
        self.loaded = loaded
        self.evicted: list[str] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/generate":
            model = json.loads(request.content)["model"]
            self.evicted.append(model)
            return httpx.Response(200, json={"done": True})
        if request.url.path == "/api/ps":
            self.loaded = [
                m for m in self.loaded if not any(same_model(m, e) for e in self.evicted)
            ]
            return httpx.Response(200, json={"models": [{"name": m} for m in self.loaded]})
        return httpx.Response(404, json={})


async def test_unloading_a_model_also_unloads_its_variant_and_waits_for_both() -> None:
    backend = Variants(["m:latest", "m-asm:latest"])
    told: list[str] = []

    async def waiting(text: str) -> None:
        told.append(text)

    async with httpx.AsyncClient(transport=httpx.MockTransport(backend.handler)) as client:
        done = await unload(client, "http://ollama:11434/v1", "m", waiting=waiting, poll_s=0)
    assert done.kind == "ollama" and backend.loaded == []
    assert backend.evicted == ["m", "m-asm"]  # the variant once, not at every poll


async def test_a_loaded_variant_alone_is_unloaded_and_waited_for() -> None:
    backend = Variants(["m:e4b-asm"])
    async with httpx.AsyncClient(transport=httpx.MockTransport(backend.handler)) as client:
        await unload(client, "http://ollama:11434/v1", "m:e4b", poll_s=0)
    assert backend.evicted == ["m:e4b", "m:e4b-asm"] and backend.loaded == []


async def test_a_model_without_a_loaded_variant_sends_one_unload_only() -> None:
    backend = Variants(["m:latest"])
    async with httpx.AsyncClient(transport=httpx.MockTransport(backend.handler)) as client:
        await unload(client, "http://ollama:11434/v1", "m", poll_s=0)
    assert backend.evicted == ["m"]


# --------------------------------------------------------------------------- the runner


def _scenarios() -> list[Scenario]:
    return [
        Scenario.model_validate(
            {
                "id": "up",
                "category": "tools",
                "title": "Uptime",
                "turns": [{"say": "How long has the server been up?"}],
                "checks": [
                    {"ran": "uptime"},
                    {"answer_has": ["12 days"]},
                    {"answer_has": ["never"]},
                ],
            }
        ),
        Scenario.model_validate(
            {
                "id": "chat",
                "category": "dialog_short",
                "title": "Hello",
                "turns": [{"say": "Is anything wrong?"}],
                "checks": [{"answer_has_any": ["fine", "ok"]}],
                "judge": "The answer is short and says nothing is wrong.",
            }
        ),
    ]


OWNER = Settings(llm={"base_url": LLM_URL, "model": "owner-model", "api_key": "k"})


async def test_the_first_pass_scores_the_hard_checks_and_keeps_the_words() -> None:
    llm = FakeLLM(
        call("bash", {"command": "uptime"}),
        say("Up 12 days, load is low."),
        say("All fine."),
    )
    seen: list[str] = []

    async def progress(scenario_id: str) -> None:
        seen.append(scenario_id)

    outcomes = await play_scenarios(
        _scenarios(),
        owner=OWNER,
        base_url=LLM_URL,
        model="bench-model",
        transport=httpx.MockTransport(llm.handler),
        progress=progress,
    )
    assert seen == ["up", "chat"]
    up, chat = outcomes
    assert [c["passed"] for c in up.checks] == [True, True, False]
    assert up.checks[0]["label"].startswith("1. ran")
    assert up.score == 66.7 and chat.score == 100.0
    assert up.transcript.startswith("Owner: How long") and "Up 12 days" in up.transcript
    assert up.llm_calls and up.duration_s >= 0
    assert {r["model"] for r in llm.requests} == {"bench-model"}  # not the owner's model


async def test_a_model_that_is_down_scores_zero_with_the_error() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    outcomes = await play_scenarios(
        _scenarios()[:1],
        owner=OWNER,
        base_url=LLM_URL,
        model="m",
        transport=httpx.MockTransport(down),
    )
    assert outcomes[0].score == 0.0 and outcomes[0].error


async def test_a_scenario_that_blows_up_is_recorded_not_raised() -> None:
    def broken(request: httpx.Request) -> httpx.Response:
        raise ValueError("boom")

    outcomes = await play_scenarios(
        _scenarios()[:1],
        owner=OWNER,
        base_url=LLM_URL,
        model="m",
        transport=httpx.MockTransport(broken),
    )
    assert outcomes[0].score == 0.0 and outcomes[0].error
    assert all(not c["passed"] for c in outcomes[0].checks)


def test_the_judge_uses_the_main_models_connection_where_it_is_not_set() -> None:
    owner = Settings(
        llm={
            "base_url": "http://main/v1",
            "model": "main",
            "api_key": "mk",
            "temperature": 0.2,
            "context_size": 8192,
            "draft_tokens": 4,
        },
        benchmark={"judge_model": " big "},
    )
    cfg = judge_config(owner)
    assert (cfg.context_size, cfg.draft_tokens) == (None, None)  # the main model's, not the judge's
    assert (cfg.base_url, cfg.model, cfg.api_key.get_secret_value()) == (
        "http://main/v1",
        "big",
        "mk",
    )
    assert cfg.temperature == 0.2
    own = Settings(
        llm={"base_url": "http://main/v1", "model": "main", "api_key": "mk"},
        benchmark={"judge_base_url": "http://j/v1", "judge_api_key": "jk", "judge_model": "big"},
    )
    got = judge_config(own)
    assert (got.base_url, got.api_key.get_secret_value()) == ("http://j/v1", "jk")


async def test_the_judge_rates_only_the_dialogs() -> None:
    llm = FakeLLM(
        call("final_result", {"reason": "short and right", "pass": True, "score": 0.5}),
    )
    outcomes = await play_scenarios(
        _scenarios(),
        owner=OWNER,
        base_url=LLM_URL,
        model="m",
        transport=httpx.MockTransport(
            FakeLLM(call("bash", {"command": "uptime"}), say("12 days"), say("Fine.")).handler
        ),
    )
    owner = Settings(llm={"base_url": LLM_URL, "model": "m"}, benchmark={"judge_model": "judge-1"})
    await judge_dialogs(outcomes, owner=owner, transport=httpx.MockTransport(llm.handler))
    up, chat = outcomes
    assert up.judge is None  # a tool scenario is hard-checked only
    assert chat.judge == {"score": 0.5, "reason": "short and right"}
    assert chat.score == 75.0  # the one check passed (1) and the judge said 0.5
    assert len(llm.requests) == 1 and llm.requests[0]["model"] == "judge-1"
    assert "Owner: Is anything wrong?" in str(llm.requests[0]["messages"])


async def test_no_rating_from_the_judge_fails_the_judging() -> None:
    llm = FakeLLM(say("I cannot grade this."), say("still no"), say("no"))
    outcomes = await play_scenarios(
        _scenarios()[1:],
        owner=OWNER,
        base_url=LLM_URL,
        model="m",
        transport=httpx.MockTransport(FakeLLM(say("Fine.")).handler),
    )
    owner = Settings(llm={"base_url": LLM_URL, "model": "m"}, benchmark={"judge_model": "j"})
    with pytest.raises(JudgeFailed):
        await judge_dialogs(outcomes, owner=owner, transport=httpx.MockTransport(llm.handler))


async def test_a_run_without_dialogs_needs_no_judge() -> None:
    outcomes = await play_scenarios(
        _scenarios()[:1],
        owner=OWNER,
        base_url=LLM_URL,
        model="m",
        transport=httpx.MockTransport(
            FakeLLM(call("bash", {"command": "uptime"}), say("12 days")).handler
        ),
    )
    await judge_dialogs(outcomes, owner=OWNER)  # no HTTP, no judge model set
