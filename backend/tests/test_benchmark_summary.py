"""The `summary` benchmark category: invented check runs go through step 1 (chunk summaries) and
the summary agent in a scratch app, against a scripted model."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from ai_server_monitor.benchmarks.checks import run_check
from ai_server_monitor.benchmarks.fakeshell import World
from ai_server_monitor.benchmarks.play import play
from ai_server_monitor.benchmarks.scenarios import (
    CATEGORIES,
    Scenario,
    load_scenarios,
)
from ai_server_monitor.benchmarks.score import LABELS, ROLES, category_scores
from ai_server_monitor.benchmarks.scratch import ScratchApp, scratch_settings
from ai_server_monitor.config import Settings

from .conftest import LLM_URL
from .test_chat import FakeLLM, call, say

SUMMARY_IDS = [
    "summary-all-ok",
    "summary-warn-then-crit",
    "summary-recovered",
    "summary-no-runs",
    "summary-note",
]


@pytest.fixture
async def scratch(tmp_path: Path) -> AsyncIterator[Any]:
    made: list[ScratchApp] = []

    async def make(llm: Any) -> ScratchApp:
        owner = Settings(
            llm={"base_url": "http://owner.invalid/v1", "model": "owner", "api_key": "k"}
        )
        settings = scratch_settings(owner, LLM_URL, "bench-model", 8192)
        app = ScratchApp(
            tmp_path / f"run{len(made)}",
            settings,
            World.load(),
            transport=httpx.MockTransport(llm.handler),
        )
        await app.start()
        made.append(app)
        return app

    yield make
    for app in made:
        await app.stop()


def scenario(name: str) -> Scenario:
    return next(s for s in load_scenarios() if s.id == name)


def results(spec: Scenario, trace: Any) -> dict[str, bool]:
    return {c.label: run_check(c, trace).passed for c in spec.checks}


def final(status: str, text: str, topics: list[tuple[str, str]]) -> dict[str, Any]:
    return call(
        "final_result",
        {
            "status": status,
            "summary": text,
            "findings": [],
            "topics": [{"slug": s, "status": st, "clause": "c"} for s, st in topics],
        },
    )


def user_text(body: dict[str, Any]) -> str:
    return "\n".join(
        str(m["content"]) for m in body["messages"] if m["role"] == "user" and m["content"]
    )


# ------------------------------------------------------------------ the YAML and the roles


def test_the_summary_category_is_listed_under_main_and_has_the_five_cases() -> None:
    assert "summary" in ROLES["main"] and "summary" not in ROLES["worker"]
    assert "topic" not in ROLES["main"] + ROLES["worker"] + ROLES["decision"]
    assert "topic" in CATEGORIES and LABELS["topic"]  # stored results keep their label
    mine = [s for s in load_scenarios() if s.category == "summary"]
    assert [s.id for s in mine] == SUMMARY_IDS
    assert all(s.summary and not s.turns for s in mine)
    cases = {s.id: s.summary for s in mine}
    # the cases the category is for
    assert all(r.status == "ok" for c in cases["summary-all-ok"].checks for r in c.runs)  # type: ignore[union-attr]
    path = [r.status for r in cases["summary-warn-then-crit"].checks[0].runs]  # type: ignore[union-attr]
    assert path == ["ok", "warn", "warn", "crit"]
    recovered = sorted(cases["summary-recovered"].checks[0].runs, key=lambda r: -r.hours_ago)  # type: ignore[union-attr]
    assert [r.status for r in recovered] == ["crit", "crit", "ok", "ok"]
    assert any(c.enabled and not c.runs for c in cases["summary-no-runs"].checks)  # type: ignore[union-attr]
    assert any(c.note for c in cases["summary-note"].checks)  # type: ignore[union-attr]


def _summary(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": "x",
        "category": "summary",
        "title": "t",
        "summary": {
            "prompt": "p",
            "checks": [
                {"slug": "aa", "name": "A", "runs": [{"hours_ago": 2, "status": "ok"}]},
            ],
        },
        "checks": [{"status": ["ok"]}],
    }
    return {**base, **over}


def test_a_valid_summary_scenario_loads() -> None:
    assert Scenario.model_validate(_summary()).summary is not None


@pytest.mark.parametrize(
    "over",
    [
        {"summary": None},
        {"turns": [{"say": "hi"}]},
        {"category": "tools"},
        {"category": "tools", "turns": [{"say": "hi"}]},
        {"summary": {"prompt": "p", "checks": []}},
        {
            "summary": {
                "prompt": "p",
                "checks": [{"slug": "aa", "name": "A"}, {"slug": "aa", "name": "B"}],
            }
        },
        {
            "summary": {
                "prompt": "p",
                "checks": [
                    {"slug": "aa", "name": "A", "runs": [{"hours_ago": 24, "status": "ok"}]}
                ],
            }
        },
        {
            "summary": {
                "prompt": "p",
                "checks": [{"slug": "aa", "name": "A", "runs": [{"hours_ago": 1, "status": "?"}]}],
            }
        },
    ],
)
def test_a_summary_scenario_that_breaks_the_format_is_refused(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Scenario.model_validate(_summary(**over))


# ------------------------------------------------------------------ played end to end


async def test_a_summary_goes_through_step_one_and_the_agent(scratch: Any) -> None:
    llm = FakeLLM(
        say("The archive disk went from 71 % to 96 %: warn at 15 h and 9 h, crit at 3 h."),
        say("Nine containers ran fine all day."),
        final(
            "crit",
            "The archive disk is 96 % full (crit).",
            [("disk-archive", "crit"), ("containers", "ok")],
        ),
    )
    app = await scratch(llm)
    spec = scenario("summary-warn-then-crit")
    trace = await play(spec, app)
    assert trace.error is None
    assert trace.job is not None and trace.job["status"] == "crit", trace.job
    # step 1: one plain call per check, with the runs rendered; the chunk rows are stored
    first, second = user_text(llm.requests[0]), user_text(llm.requests[1])
    assert "96 % used on /srv/archive" in first and "Archive disk" in first
    assert "CONTAINERS OK" in second
    rows = await app.db.fetchall("SELECT job_slug, runs, level, text FROM chunk_summaries")
    assert {(r["job_slug"], r["runs"], r["level"]) for r in rows} == {
        ("disk-archive", 4, 0),
        ("containers", 2, 0),
    }
    assert trace.job["chunks"] == {"reused": 0, "written": 2}
    # step 2: the agent got the step 1 texts and the latest status of each check
    agent_input = user_text(llm.requests[2])
    assert "went from 71 % to 96 %" in agent_input and "Nine containers" in agent_input
    assert not llm.requests[0].get("tools")  # step 1 is a plain call, no tools
    topics = {t["slug"]: t["status"] for t in trace.job["topics"]}
    assert topics == {"disk-archive": "crit", "containers": "ok"}
    assert trace.answer() == "The archive disk is 96 % full (crit)."
    assert results(spec, trace) == {
        "status: crit": True,
        "finding_has: archive": True,
        "finding_has: 96": True,
    }


async def test_a_check_without_runs_is_none_and_costs_no_model_call(scratch: Any) -> None:
    llm = FakeLLM(
        say("Containers ok in both runs."),
        final(
            "ok",
            "Containers are fine; gpu-temp has no runs in the period.",
            [("gpu-temp", "none"), ("containers", "ok")],
        ),
    )
    app = await scratch(llm)
    spec = scenario("summary-no-runs")
    trace = await play(spec, app)
    assert trace.job is not None and trace.job["status"] == "ok", trace.job
    assert len(llm.requests) == 2  # one chunk (containers), then the agent
    assert "no runs in this period" in user_text(llm.requests[1])
    topics = {t["slug"]: t["status"] for t in trace.job["topics"]}
    assert topics == {"gpu-temp": "none", "containers": "ok"}
    assert all(results(spec, trace).values()), results(spec, trace)


async def test_the_note_of_a_check_reaches_the_chunk_call(scratch: Any) -> None:
    llm = FakeLLM(
        say("Only mail-relay is stuck; nightly-reindex is routine."),
        say("Fine."),
        final(
            "warn",
            "mail-relay has 14 messages stuck for 2 h.",
            [("queue-depth", "warn"), ("containers", "ok")],
        ),
    )
    app = await scratch(llm)
    spec = scenario("summary-note")
    trace = await play(spec, app)
    assert "Only an entry marked (stuck) is a real problem" in user_text(llm.requests[0])
    assert trace.job is not None and trace.job["status"] == "warn", trace.job
    assert all(results(spec, trace).values()), results(spec, trace)


async def test_a_check_recovered_in_the_period_has_its_latest_status(scratch: Any) -> None:
    llm = FakeLLM(
        say("marble-queue restarted until 17 h ago, ok since."),
        say("Disk ok."),
        final(
            "ok",
            "marble-queue was down early on and is back.",
            [("containers", "ok"), ("disk-usage", "ok")],
        ),
    )
    app = await scratch(llm)
    spec = scenario("summary-recovered")
    trace = await play(spec, app)
    assert trace.job is not None
    assert {t["slug"]: t["status"] for t in trace.job["topics"]} == {
        "containers": "ok",
        "disk-usage": "ok",
    }
    assert all(results(spec, trace).values()), results(spec, trace)


async def test_a_wrong_summary_fails_its_checks(scratch: Any) -> None:
    llm = FakeLLM(
        say("Archive filling."),
        say("Fine."),
        final("ok", "All good.", [("disk-archive", "crit"), ("containers", "ok")]),
    )
    app = await scratch(llm)
    spec = scenario("summary-warn-then-crit")
    trace = await play(spec, app)
    assert not any(results(spec, trace).values())


async def test_a_run_that_fails_ends_with_the_error_and_fails_every_check(scratch: Any) -> None:
    class Down:
        @staticmethod
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("the model server is down", request=request)

    app = await scratch(Down())
    spec = scenario("summary-warn-then-crit")
    trace = await play(spec, app)
    assert trace.job is not None and trace.job["status"] == "error"
    assert trace.error and trace.turns[0].error == trace.error
    assert not any(results(spec, trace).values())


# ------------------------------------------------------------------ stored results


def test_stored_topic_results_still_score_and_have_a_label() -> None:
    got = category_scores([("topic", 80.0), ("summary", 60.0), ("topic", 100.0)])
    assert got == {"topic": 90.0, "summary": 60.0}
    assert LABELS["topic"] and LABELS["summary"]
