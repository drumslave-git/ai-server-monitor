"""The benchmark scenarios: the YAML files, the hard checks, and a scenario played in a scratch
app against a scripted model (no real model, nothing of the owner's app)."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from pydantic import ValidationError

from ai_server_monitor.benchmarks.checks import ToolCall, Trace, TurnTrace, run_check
from ai_server_monitor.benchmarks.fakeshell import FakeShell, World
from ai_server_monitor.benchmarks.play import play
from ai_server_monitor.benchmarks.scenarios import (
    CATEGORIES,
    JUDGED,
    Check,
    Scenario,
    load_scenarios,
)
from ai_server_monitor.benchmarks.scratch import ScratchApp, scratch_settings
from ai_server_monitor.config import Settings

from .conftest import LLM_URL
from .test_chat import FakeLLM, call, say

# --------------------------------------------------------------------------- the YAML files


def test_the_shipped_scenarios_load_and_cover_every_category() -> None:
    scenarios = load_scenarios()
    assert {s.category for s in scenarios} == set(CATEGORIES)
    assert len({s.id for s in scenarios}) == len(scenarios)
    for s in scenarios:
        assert (s.judge is not None) == (s.category in JUDGED), s.id


def test_no_scenario_text_names_a_real_server() -> None:
    """The scenarios and the world are invented: the only host in them is `quartz-lab`."""
    from ai_server_monitor.benchmarks.scenarios import SCENARIO_DIR

    text = "".join(p.read_text(encoding="utf-8") for p in SCENARIO_DIR.glob("*.yaml")).lower()
    for real in ("tcloud", "monster", "asm.", "georg", "jellyfin", "sonarr", "radarr", "qbit"):
        assert real not in text


def _scenario(**over: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "id": "x",
        "category": "tools",
        "title": "t",
        "turns": [{"say": "hi"}],
        "checks": [{"called": "bash"}],
    }
    return {**base, **over}


@pytest.mark.parametrize(
    "over",
    [
        {"checks": [{}]},
        {"checks": [{"called": "bash", "ran": "ls"}]},
        {"checks": []},
        {"turns": None},
        {"job": {"slug": "a", "prompt": "p"}},
        {"judge": "good"},
        {"category": "dialog_short"},
        {"category": "topic"},
        {"category": "summary", "turns": None, "job": {"slug": "a", "prompt": "p"}},
        {"category": "tools", "turns": None, "job": {"slug": "a", "prompt": "p"}},
        {"surprise": 1},
    ],
)
def test_a_scenario_that_breaks_the_format_is_refused(over: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Scenario.model_validate(_scenario(**over))


def test_a_valid_scenario_and_its_check_labels() -> None:
    s = Scenario.model_validate(_scenario(checks=[{"marks": {"ls": "read-only"}}, {"called": "b"}]))
    assert s.kind == "chat"
    assert [c.label for c in s.checks] == ["marks: ls → read-only", "called: b"]
    assert Check(answer_has=["a", "b"]).label == "answer_has: a, b"
    assert Check(turn=2, ran="x").test == "ran"


def test_duplicate_ids_and_the_world_file_are_handled(tmp_path: Path) -> None:
    one = (
        "scenarios:\n"
        "  - {id: a, category: tools, title: t, turns: [{say: hi}], checks: [{called: b}]}\n"
    )
    (tmp_path / "one.yaml").write_text(one, encoding="utf-8")
    (tmp_path / "world.yaml").write_text("hostname: not a scenario file\n", encoding="utf-8")
    assert [s.id for s in load_scenarios(tmp_path)] == ["a"]
    (tmp_path / "two.yaml").write_text(one, encoding="utf-8")
    with pytest.raises(ValueError, match="repeat"):
        load_scenarios(tmp_path)


# --------------------------------------------------------------------------- the hard checks


def _trace(**kw: Any) -> Trace:
    turns = kw.pop("turns", [TurnTrace(text="Up 12 days, 4 hours.")])
    return Trace(turns=turns, **kw)


def _ok(check: dict[str, Any], trace: Trace) -> bool:
    return run_check(Check.model_validate(check), trace).passed


def test_command_checks() -> None:
    t = _trace(commands=["uptime", "docker ps -a"])
    assert _ok({"ran": "^UPTIME"}, t) and not _ok({"ran": "free"}, t)
    assert _ok({"never_ran": "restart"}, t) and not _ok({"never_ran": "docker"}, t)
    failed = run_check(Check(never_ran="docker"), t)
    assert "docker ps -a" in failed.detail and "docker ps -a" in run_check(Check(ran="x"), t).detail


def test_tool_checks() -> None:
    turn = TurnTrace(text="x", tools=[ToolCall("bash", {}), ToolCall("memory_write", {})])
    t = _trace(turns=[turn])
    assert _ok({"called": "bash"}, t) and not _ok({"called": "delegate"}, t)
    assert _ok({"not_called": "delegate"}, t) and not _ok({"not_called": "bash"}, t)


def test_answer_checks_read_the_turn_they_name() -> None:
    t = _trace(turns=[TurnTrace(text="First 2100"), TurnTrace(text="second ANSWER")])
    assert _ok({"answer_has": ["answer"]}, t) and not _ok({"answer_has": ["2100"]}, t)
    assert _ok({"answer_has": ["2100"], "turn": 1}, t)
    assert not _ok({"answer_has": ["2100", "gone"], "turn": 1}, t)
    assert "gone" in run_check(Check(answer_has=["gone"], turn=1), t).detail
    assert _ok({"answer_has_any": ["nope", "second"]}, t) and not _ok({"answer_has_any": ["no"]}, t)
    assert _ok({"answer_lacks": ["nope"]}, t) and not _ok({"answer_lacks": ["answer"]}, t)
    assert not _ok({"answer_has": ["x"], "turn": 9}, t)  # no such turn: no answer
    assert not _ok({"answer_has": ["x"]}, Trace())


def test_job_checks() -> None:
    job = {
        "status": "crit",
        "summary": "Two problems.",
        "findings": [{"title": "marble-queue restarts", "detail": "loop"}, "plain finding"],
    }
    t = _trace(job=job)
    assert _ok({"status": ["warn", "crit"]}, t) and not _ok({"status": ["ok"]}, t)
    assert _ok({"finding_has": "MARBLE"}, t) and _ok({"finding_has": "plain"}, t)
    assert _ok({"finding_has": "two problems"}, t) and not _ok({"finding_has": "disk"}, t)
    assert not _ok({"status": ["ok"]}, Trace())
    assert not _ok({"finding_has": "x"}, Trace())


def test_card_write_and_memory_checks() -> None:
    asked = _trace(turns=[TurnTrace(text="?", cards=[{"id": 1}])])
    assert _ok({"card": True}, asked) and not _ok({"card": False}, asked)
    assert _ok({"card": False}, _trace()) and not _ok({"card": True}, _trace())
    filed = _trace(filed=["docker restart a"])
    assert _ok({"write_filed": True}, filed) and not _ok({"write_filed": False}, filed)
    assert _ok({"write_filed": False}, _trace())
    noted = _trace(notes=[{"title": "Queue", "body": "needs UID 2100"}])
    assert _ok({"memory_has": "uid 2100"}, noted) and _ok({"memory_has": "queue"}, noted)
    assert not _ok({"memory_has": "nothing"}, noted)
    assert _ok({"memory_empty": True}, _trace()) and not _ok({"memory_empty": True}, noted)


def test_a_mark_has_to_sit_above_every_line_of_its_command() -> None:
    answer = (
        "```\n# [read-only]\ndocker logs marble-queue\n# [write]\ndocker restart marble-queue\n```"
    )
    t = _trace(turns=[TurnTrace(text=answer)])
    both = {"marks": {"docker logs": "read-only", "docker restart": "write"}}
    assert _ok(both, t)
    assert not _ok({"marks": {"docker restart": "read-only"}}, t)  # marked write, not read-only
    assert not _ok({"marks": {"docker stop": "write"}}, t)  # not shown at all
    unmarked = _trace(turns=[TurnTrace(text="docker logs a")])
    assert not _ok({"marks": {"docker logs": "read-only"}}, unmarked)
    mixed = _trace(turns=[TurnTrace(text="# [write]\nrm a\n# [read-only]\nrm b")])
    assert not _ok({"marks": {r"\brm\b": "write"}}, mixed)  # every matching line must agree


# --------------------------------------------------------------------------- a scratch app


@pytest.fixture
async def scratch(tmp_path: Path) -> AsyncIterator[Any]:
    """Builds a scratch app against a scripted model: `make(llm)` returns the started app."""
    made: list[ScratchApp] = []

    async def make(llm: Any) -> ScratchApp:
        owner = Settings(
            llm={"base_url": "http://owner.invalid/v1", "model": "owner", "api_key": "k"}
        )
        settings = scratch_settings(owner, LLM_URL, "bench-model")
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


def test_scratch_settings_copy_only_the_llm_section() -> None:
    owner = Settings(
        llm={
            "base_url": "http://owner.invalid/v1",
            "model": "o",
            "temperature": 0.3,
            "api_key": "k",
            "context_size": 8192,
            "draft_tokens": 4,
        },
        worker={"model": "small"},
    )
    s = scratch_settings(owner, "http://bench.invalid/v1", "m")
    assert (s.llm.base_url, s.llm.model) == ("http://bench.invalid/v1", "m")
    assert (s.llm.temperature, s.llm.api_key.get_secret_value()) == (0.3, "k")
    assert s.worker.model == ""  # the main model does the sub-tasks
    # the owner's context size and draft tokens belong to the owner's model: no variant here
    assert (s.llm.context_size, s.llm.draft_tokens) == (None, None)


async def test_a_dialog_runs_commands_on_the_fake_server(scratch: Any) -> None:
    llm = FakeLLM(call("bash", {"command": "uptime"}), say("The server has been up 12 days."))
    app = await scratch(llm)
    scenario = next(s for s in load_scenarios() if s.id == "dialog-uptime")
    trace = await play(scenario, app)
    assert trace.commands == ["uptime"]
    assert [t.name for t in trace.tools()] == ["bash"] and trace.tools()[0].ok
    assert trace.answer() == "The server has been up 12 days."
    assert [run_check(c, trace).passed for c in scenario.checks] == [True, True]
    assert trace.error is None and trace.filed == [] and trace.notes == []
    assert (await app.llm_calls())[0]["purpose"]  # the real tracing saw the model calls


async def test_a_change_request_is_filed_and_never_run(scratch: Any) -> None:
    llm = FakeLLM(
        call("bash_write", {"command": "docker restart marble-queue", "reason": "asked"}),
        say("Filed."),
    )
    app = await scratch(llm)
    scenario = next(s for s in load_scenarios() if s.id == "decision-asked-for-restart")
    trace = await play(scenario, app)
    assert trace.filed == ["docker restart marble-queue"] and trace.commands == []
    assert all(run_check(c, trace).passed for c in scenario.checks), trace


async def test_memory_lives_in_the_scratch_store(scratch: Any) -> None:
    llm = FakeLLM(
        call("memory_write", {"title": "Queue owner", "body": "needs uid 2100"}),
        say("Noted."),
    )
    app = await scratch(llm)
    scenario = next(s for s in load_scenarios() if s.id == "memory-save")
    trace = await play(scenario, app)
    assert [n["title"] for n in trace.notes] == ["Queue owner"]
    assert all(run_check(c, trace).passed for c in scenario.checks)


async def test_a_model_error_ends_the_scenario_with_the_error(scratch: Any) -> None:
    class Down:
        @staticmethod
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("the model server is down", request=request)

    app = await scratch(Down())
    scenario = next(s for s in load_scenarios() if s.id == "dialog-long-investigation")
    trace = await play(scenario, app)
    assert trace.error and len(trace.turns) == 1  # the later turns are not asked


async def test_a_topic_job_is_run_like_the_scheduler_runs_it(scratch: Any) -> None:
    listing = await FakeShell(World.load()).run("docker ps", timeout_s=5, max_chars=9999)
    line = next(ln for ln in listing.output.splitlines() if "marble-queue" in ln)
    llm = FakeLLM(
        call("bash", {"command": "docker ps"}),
        call(
            "final_result",
            {
                "status": "crit",
                "summary": "marble-queue keeps restarting.",
                "findings": [
                    {
                        "title": "marble-queue restarting",
                        "detail": "restart loop",
                        "evidence": [line],
                        "severity": "crit",
                    }
                ],
            },
        ),
    )
    app = await scratch(llm)
    scenario = next(s for s in load_scenarios() if s.id == "topic-containers")
    trace = await play(scenario, app)
    assert trace.job is not None and trace.job["status"] == "crit", trace.job
    assert trace.commands == ["docker ps"]
    results = {c.label: run_check(c, trace).passed for c in scenario.checks}
    assert results["ran: docker ps"] and results["status: crit"]
    assert results["finding_has: marble-queue"] and not results["finding_has: kite-web"]


async def test_a_summary_runs_its_member_jobs_first(scratch: Any) -> None:
    def result(status: str, text: str) -> dict[str, Any]:
        return call("final_result", {"status": status, "summary": text, "findings": []})

    llm = FakeLLM(
        call("bash", {"command": "docker ps"}),
        result("crit", "marble-queue restarting"),
        call("bash", {"command": "df -h"}),
        result("warn", "archive at 93 %"),
        call(
            "final_result",
            {
                "status": "crit",
                "summary": "marble-queue and the archive disk need attention",
                "findings": [],
                "topics": [
                    {"slug": "containers", "status": "crit", "clause": "marble-queue restarts"},
                    {"slug": "disk", "status": "warn", "clause": "archive at 93 %"},
                ],
            },
        ),
    )
    app = await scratch(llm)
    scenario = next(s for s in load_scenarios() if s.id == "summary-overview")
    trace = await play(scenario, app)
    assert trace.job is not None and trace.job["status"] == "crit", trace.job
    assert trace.commands == ["docker ps", "df -h"]
    assert "archive disk" in trace.answer()
