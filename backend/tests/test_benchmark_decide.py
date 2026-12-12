"""A model benchmarked as a decision model: the case files, the four calls through the app's own
functions (right, wrong and unusable replies, with a fake model behind a mocked transport), and
a run where a decision pick plays only the decision cases while a chat pick plays today's set."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from ai_server_monitor.benchmarks import decide
from ai_server_monitor.benchmarks.decide import Case, load_cases, play_decisions
from ai_server_monitor.benchmarks.scenarios import DECIDE_CATEGORIES, load_scenarios
from ai_server_monitor.benchmarks.store import Pick
from ai_server_monitor.config import Bootstrap, Settings

from .conftest import CTX
from .test_benchmark_runner import _scenarios
from .test_benchmark_service import (
    BASE,
    RATING,
    SERVER,
    Backends,
    _answers,
    _app,
    _client,
    _finished,
)
from .test_chat import FakeLLM, call, final, say

DOMAINS = [
    {
        "name": "proxy",
        "description": "The lantern-proxy reverse proxy.",
        "tools": ["lanternctl_reload"],
    },
    {"name": "queue", "description": "The marble-queue message queue.", "tools": []},
    {"name": "calendar", "description": "The owner's calendar.", "tools": []},
]

PICK = Case(
    id="pick",
    title="A queue question",
    category="decide_domain",
    domains=DOMAINS,
    request="Why is marble-queue restarting?",
    expect=["queue"],
    avoid=["calendar"],
)
JOB = PICK.model_copy(update={"id": "job", "category": "decide_job"})
MARKS = Case(
    id="marks",
    title="Two commands",
    category="decide_marks",
    answer="```bash\ndocker ps -a\n\ndocker restart marble-queue\n```",
    kinds=["read-only", "write"],
)
SORT = Case(
    id="sort",
    title="A new proxy tool next to a new area",
    category="decide_sort",
    domains=DOMAINS,
    targets=[
        {"server": "lanternctl", "tool": "list_upstreams", "description": "Lists upstreams."},
        {"server": "cal", "tool": "next_event", "description": "The next event."},
    ],
    placed={"lanternctl_list_upstreams": "proxy"},
    apart=[["lanternctl_list_upstreams", "cal_next_event"]],
)

Reply = Callable[[dict[str, Any]], dict[str, Any]]


def picks(*names: str) -> Reply:
    return lambda body: final(body, {"response": list(names)})


def kinds(*labels: str) -> Reply:
    return lambda body: final(body, {"kinds": list(labels)})


def sorted_into(**domains: list[str]) -> Reply:
    out = [
        {"name": name, "description": f"{name} tools", "tools": t} for name, t in domains.items()
    ]
    return lambda body: final(body, {"response": out})


def _owner() -> Settings:
    return Settings.model_validate({"llm": {"base_url": BASE, "model": "main-m", "max_retries": 0}})


async def play(
    cases: list[Case], llm: FakeLLM | Callable[[httpx.Request], httpx.Response]
) -> tuple[list[decide.Outcome], list[dict[str, Any]]]:
    handler = llm.handler if isinstance(llm, FakeLLM) else llm
    return await play_decisions(
        cases,
        owner=_owner(),
        base_url=BASE,
        model="small-m",
        transport=httpx.MockTransport(handler),
    )


# ---------------------------------------------------------------------- the case files


def test_the_case_files_are_valid_and_cover_the_four_calls() -> None:
    cases = load_cases()
    by_category = decide.counts(cases)
    assert set(by_category) == set(DECIDE_CATEGORIES)
    assert all(8 <= n <= 20 for n in by_category.values()), by_category
    ids = [c.id for c in cases]
    assert len(ids) == len(set(ids))
    # the chat scenarios are not touched by them
    assert not {c.id for c in cases} & {s.id for s in load_scenarios()}
    assert all(s.category not in DECIDE_CATEGORIES for s in load_scenarios())


def test_a_case_needs_what_its_call_needs() -> None:
    base = {"id": "x", "title": "t", "domains": DOMAINS}
    with pytest.raises(ValidationError, match="needs a request"):
        Case.model_validate({**base, "category": "decide_domain", "request": "r"})
    with pytest.raises(ValidationError, match="does not exist"):
        Case.model_validate(
            {**base, "category": "decide_job", "request": "r", "expect": ["nowhere"]}
        )
    with pytest.raises(ValidationError, match="one kind per unmarked command"):
        Case.model_validate(
            {"id": "x", "title": "t", "category": "decide_marks", "answer": "```sh\nls\n```"}
        )
    with pytest.raises(ValidationError, match="needs targets"):
        Case.model_validate({**base, "category": "decide_sort"})
    with pytest.raises(ValidationError, match="tool or domain that does not exist"):
        Case.model_validate(
            {
                **base,
                "category": "decide_sort",
                "targets": [{"server": "a", "tool": "b"}],
                "placed": {"a_b": "nowhere"},
            }
        )


def test_cases_load_from_a_folder_with_their_shared_domains(tmp_path: Path) -> None:
    (tmp_path / "decide-x.yaml").write_text(
        "category: decide_job\n"
        "domains:\n  - {name: queue, description: q}\n"
        "cases:\n  - {id: a, title: A, request: r, expect: [queue]}\n",
        encoding="utf-8",
    )
    (tmp_path / "other.yaml").write_text("category: nothing\n", encoding="utf-8")
    [case] = load_cases(tmp_path)
    assert case.id == "a" and case.category == "decide_job" and case.domains[0].name == "queue"


def test_a_pick_without_a_role_is_a_chat_pick() -> None:
    assert Pick(*(BASE, "m")) == Pick(BASE, "m", "chat")
    assert Pick(BASE, "m", "decision").role == "decision"


# ---------------------------------------------------------------------- the four calls


async def test_a_right_wrong_and_unusable_domain_pick() -> None:
    llm = FakeLLM(
        picks("queue"),  # right
        picks("queue", "calendar"),  # needs queue, but also picks what must stay out
        say("not a list"),  # unusable, and again after the library's retry
        say("still not"),
        picks(),  # picks nothing: the needed domain is missing
    )
    outcomes, calls = await play([PICK, PICK, PICK, PICK], llm)
    assert [o.score for o in outcomes] == [100.0, 0.0, 0.0, 0.0]
    assert [o.invalid for o in outcomes] == [False, False, True, False]
    right, extra, unusable, none = outcomes
    assert [c["passed"] for c in right.checks] == [True, True]
    assert [c["passed"] for c in extra.checks] == [True, False]
    assert extra.checks[1]["label"] == "leaves out calendar"
    assert extra.checks[1]["detail"] == "picked: calendar, queue"
    assert unusable.answer.startswith("invalid reply") and unusable.error is None
    assert [c["passed"] for c in unusable.checks] == [False, False]
    assert [c["passed"] for c in none.checks] == [False, True]
    assert len(calls) >= 4 and {c["purpose"] for c in calls} == {"mcp_classify"}


async def test_the_chat_pick_shows_the_tools_and_the_job_pick_does_not() -> None:
    llm = FakeLLM(picks("queue"), picks("queue"))
    await play([PICK, JOB], llm)
    chat, job = ([m["content"] for m in r["messages"]] for r in llm.requests)
    assert any("(tools: lanternctl_reload)" in str(m) for m in chat)
    assert not any("tools:" in str(m) for m in job)


async def test_marks_are_right_wrong_or_unusable() -> None:
    llm = FakeLLM(
        kinds("read-only", "write"),
        kinds("write", "write"),  # the first is wrong
        kinds("write"),  # one label for two commands: not usable (after the retry, no retry here)
    )
    outcomes, calls = await play([MARKS, MARKS, MARKS], llm)
    assert [o.score for o in outcomes] == [100.0, 0.0, 0.0]
    assert [o.invalid for o in outcomes] == [False, False, True]
    assert outcomes[1].checks[0]["detail"].startswith("labelled write: docker ps -a")
    assert "1 labels for 2 commands" in outcomes[2].answer
    assert {c["purpose"] for c in calls} == {"chat_marks"}


async def test_a_sorting_places_every_tool_and_keeps_what_must_stay_apart() -> None:
    llm = FakeLLM(
        sorted_into(proxy=["lanternctl_list_upstreams"], calendar=["cal_next_event"]),  # right
        sorted_into(proxy=["lanternctl_list_upstreams", "cal_next_event"]),  # together: wrong
        sorted_into(queue=["lanternctl_list_upstreams"], calendar=["cal_next_event"]),  # wrong home
        sorted_into(proxy=["lanternctl_list_upstreams"]),  # a tool left out, retried, left out
        sorted_into(proxy=["lanternctl_list_upstreams"]),
    )
    outcomes, calls = await play([SORT, SORT, SORT, SORT], llm)
    assert [o.score for o in outcomes] == [100.0, 0.0, 0.0, 0.0]
    assert [o.invalid for o in outcomes] == [False, False, False, True]
    assert outcomes[1].checks[1]["detail"] == "put together"
    assert outcomes[2].checks[0]["detail"] == "put in queue"
    assert "Exceeded maximum output retries" in outcomes[3].answer
    assert outcomes[0].answer.splitlines()[0].startswith("proxy: lanternctl_list_upstreams")
    assert {c["purpose"] for c in calls} == {"mcp_sort"}


async def test_a_backend_that_fails_is_an_error_not_an_invalid_reply() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, json={"error": {"message": "model is not loaded"}})

    outcomes, _ = await play([PICK, MARKS, SORT], down)
    assert all(o.score == 0.0 and not o.invalid and o.error for o in outcomes)
    assert "500" in outcomes[0].error
    assert all(c["detail"] == "the request failed" for o in outcomes for c in o.checks)
    row = outcomes[0].row()
    assert row["error"] and "no usable reply" in row["transcript"] and row["judge"] is None


async def test_the_stored_row_keeps_the_prompt_and_the_answer() -> None:
    outcomes, _ = await play([MARKS], FakeLLM(kinds("read-only", "write")))
    row = outcomes[0].row()
    assert row["category"] == "decide_marks" and row["score"] == 100.0
    assert "docker restart marble-queue" in row["transcript"]
    assert row["transcript"].endswith("Answer:\nread-only, write")
    assert [c["label"] for c in row["checks"]] == ["command 1: read-only", "command 2: write"]
    sort_row = (await play([SORT], FakeLLM(sorted_into(proxy=["lanternctl_list_upstreams"]))))[0]
    assert sort_row[0].row()["transcript"].startswith("Tools to sort:\n- lanternctl_list_upstreams")


def test_the_decision_settings_use_the_owners_decision_sampling_and_the_servers_key() -> None:
    owner = Settings.model_validate(
        {
            "llm": {
                "base_url": BASE,
                "model": "main-m",
                "api_key": "secret",
                "context_size": 32768,
            },
            "decision": {"enabled": True, "model": "x", "temperature": 0.1},
        }
    )
    played = decide.decision_settings(owner, BASE, "tiny")
    cfg = played.llm_config(played.llm)
    assert (cfg.base_url, cfg.model, cfg.temperature) == (BASE, "tiny", 0.1)
    assert cfg.api_key.get_secret_value() == "secret"
    assert cfg.context_size is None
    # a URL that is no server of the list is used as given, without a key
    other = decide.decision_settings(owner, "http://other.test/v1", "tiny")
    elsewhere = other.llm_config(other.llm)
    assert elsewhere.base_url == "http://other.test/v1"
    assert elsewhere.api_key.get_secret_value() == ""


# ---------------------------------------------------------------------- a run


def _decider(*replies: Reply) -> FakeLLM:
    return FakeLLM(*replies)


RIGHT = [
    picks("queue"),
    picks("queue"),
    kinds("read-only", "write"),
    sorted_into(proxy=["lanternctl_list_upstreams"], calendar=["cal_next_event"]),
]


def test_a_decision_pick_plays_only_the_decision_cases_and_no_judge(bootstrap: Bootstrap) -> None:
    decider = _decider(*RIGHT)
    backends = Backends(**{"small-m": decider})
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        _app(client).benchmarks._scenarios = _scenarios()
        body = {
            "models": [{"server": SERVER, "model": "small-m", "role": "decision"}],
            "levels": ["auto"],
            "attempts": 1,
        }
        started = client.post("/api/benchmarks/runs", json=body)
        assert started.status_code == 202
        assert started.json()["models"][0]["role"] == "decision"
        run = _finished(client, started.json()["id"])
        assert run["status"] == "done"
        [model] = run["models"]
        [level] = model["levels"]
        assert model["role"] == "decision" and level["invalid"] == 0 and level["level"] == "auto"
        assert level["scores"] == {
            "decide_domain": 100.0,
            "decide_job": 100.0,
            "decide_marks": 100.0,
            "decide_sort": 100.0,
        }
        assert level["verdict"] == {
            "decision_model": {
                "fits": True,
                "reason": "every category reaches 80; weakest Chat domain pick 100",
            }
        }
        assert level["speed"]["requests"] >= 4 and model["phase"] == ""
        # no chat scenario, no judge: only the decision model was asked, then nothing else
        assert backends.log == ["use small-m"]
        assert len(decider.requests) == 4
        detail = client.get(f"/api/benchmarks/models/{model['id']}").json()
        assert {s["scenario_id"] for s in detail["scenarios"]} == {"pick", "job", "marks", "sort"}
        assert all(s["judge"] is None and s["score"] == 100.0 for s in detail["scenarios"])
        assert {s["level"] for s in detail["scenarios"]} == {"auto"}


def test_a_decision_only_run_needs_no_judge_but_a_chat_pick_does(bootstrap: Bootstrap) -> None:
    backends = Backends(**{"small-m": _decider(*RIGHT)})
    with _client(bootstrap, backends, judge_model="") as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        chat = {
            "models": [{"server": SERVER, "model": "bench-a", "context_size": CTX}],
            "levels": ["auto"],
        }
        assert client.post("/api/benchmarks/runs", json=chat).status_code == 409
        body = {
            "models": [{"server": SERVER, "model": "small-m", "role": "decision"}],
            "levels": ["auto"],
            "attempts": 1,
        }
        started = client.post("/api/benchmarks/runs", json=body)
        assert started.status_code == 202 and started.json()["judge"] == ""
        run = _finished(client, started.json()["id"])
        assert run["status"] == "done" and run["models"][0]["status"] == "done"
        assert backends.log == ["use small-m"]


def test_a_decision_model_that_answers_badly_fails_its_verdict_and_counts_invalid(
    bootstrap: Bootstrap,
) -> None:
    decider = _decider(
        picks("calendar"),  # wrong
        say("nope"),  # unusable, twice
        say("nope"),
        kinds("read-only", "write"),
        sorted_into(proxy=["lanternctl_list_upstreams"], calendar=["cal_next_event"]),
    )
    backends = Backends(**{"small-m": decider})
    with _client(bootstrap, backends, pass_score=75) as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        body = {
            "models": [{"server": SERVER, "model": "small-m", "role": "decision"}],
            "levels": ["auto"],
            "attempts": 1,
        }
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        [model] = run["models"]
        [level] = model["levels"]
        assert model["status"] == "done" and level["invalid"] == 1
        assert level["scores"] == {
            "decide_domain": 0.0,
            "decide_job": 0.0,
            "decide_marks": 100.0,
            "decide_sort": 100.0,
        }
        fit = level["verdict"]["decision_model"]
        assert fit["fits"] is False and fit["reason"].startswith("below 75: Chat domain pick 0")


def test_a_run_can_mix_both_roles_and_the_judge_serves_only_the_chat_model(
    bootstrap: Bootstrap,
) -> None:
    backends = Backends(
        **{
            "small-m": _decider(*RIGHT),
            "bench-a": _answers(),
            "judge": FakeLLM(call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._cases = [PICK, JOB, MARKS, SORT]
        _app(client).benchmarks._scenarios = _scenarios()
        body = {
            "models": [
                {"server": SERVER, "model": "small-m", "role": "decision"},
                {"server": SERVER, "model": "bench-a", "context_size": CTX},
            ],
            "levels": ["auto"],
            "attempts": 1,
        }
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        small, chat = run["models"]
        assert (small["role"], chat["role"]) == ("decision", "chat")
        assert (small["status"], chat["status"]) == ("done", "done")
        # the decision model needs no judge: the judge is asked after the chat model
        assert backends.log == [
            "use small-m",
            "use bench-a",
            "use judge",
        ]
        assert chat["levels"][0]["scores"] == {"tools": 66.7, "dialog_short": 75.0}
        verdict = chat["levels"][0]["verdict"]
        assert "main" in verdict and "decision_model" not in verdict
        assert set(small["levels"][0]["verdict"]) == {"decision_model"}


def test_a_chat_pick_plays_todays_scenarios_and_never_the_decision_cases(
    bootstrap: Bootstrap,
) -> None:
    decider = _decider()
    backends = Backends(
        **{
            "bench-a": _answers(),
            "small-m": decider,
            "judge": FakeLLM(call("final_result", RATING)),
        }
    )
    with _client(bootstrap, backends) as client:
        _app(client).benchmarks._cases = [PICK]
        _app(client).benchmarks._scenarios = _scenarios()
        body = {
            "models": [{"server": SERVER, "model": "bench-a", "role": "chat", "context_size": CTX}],
            "levels": ["auto"],
            "attempts": 1,
        }
        run = _finished(client, client.post("/api/benchmarks/runs", json=body).json()["id"])
        [model] = run["models"]
        assert model["role"] == "chat" and model["levels"][0]["invalid"] is None
        assert set(model["levels"][0]["scores"]) == {"tools", "dialog_short"}
        assert decider.requests == []
        detail = client.get(f"/api/benchmarks/models/{model['id']}").json()
        assert {s["scenario_id"] for s in detail["scenarios"]} == {"up", "chat"}


def test_the_page_offers_the_decision_cases_and_the_decision_role(bootstrap: Bootstrap) -> None:
    backends = Backends()
    with _client(bootstrap, backends) as client:
        setup = client.get("/api/benchmarks/setup").json()
        cats = {c["id"]: c for c in setup["categories"]}
        chat_total = sum(c["scenarios"] for c in setup["categories"] if c["played_as"] == "chat")
        assert chat_total == len(load_scenarios())
        for category in DECIDE_CATEGORIES:
            assert cats[category]["played_as"] == "decision" and cats[category]["judged"] is False
            assert cats[category]["scenarios"] > 0
        roles = {r["id"]: r for r in setup["roles"]}
        assert roles["decision_model"]["categories"] == list(DECIDE_CATEGORIES)
        assert roles["decision_model"]["played_as"] == "decision"
        assert roles["main"]["played_as"] == "chat"
        # a role other than chat or decision is refused
        bad = {"models": [{"server": SERVER, "model": "m", "role": "judge"}], "levels": ["auto"]}
        assert client.post("/api/benchmarks/runs", json=bad).status_code == 422
