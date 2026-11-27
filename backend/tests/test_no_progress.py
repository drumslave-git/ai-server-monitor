"""A run has no step count and no total time limit (0.13.0): it ends when the model or a tool made
no progress for the model's no-progress minutes, or when the owner stops it. One "minute" is
shortened in these tests (`runtime.MINUTE_S`), never slept."""

from __future__ import annotations

import asyncio
import sqlite3
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel

from ai_server_monitor.agent import runtime
from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.agent.runtime import AgentConfig, AgentTool, run_agent, sub_run
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.db import Database, load_migrations
from ai_server_monitor.main import create_app

from .conftest import CTX, LLM_URL
from .jobfakes import ScriptedModels, tool
from .test_chat import ask
from .test_check_model import echo_shell, run_test  # noqa: F401  (echo_shell: a fixture)
from .test_jobs import make_app, run

SENTENCE = "No progress for 10 minutes - stopped."


@pytest.fixture
def short_minute(monkeypatch: pytest.MonkeyPatch) -> None:
    """A minute of the no-progress rule lasts 50 ms; the heartbeat of a running tool 10 ms."""
    monkeypatch.setattr(runtime, "MINUTE_S", 0.05)
    monkeypatch.setattr(runtime, "PROGRESS_EVERY_S", 0.01)


def agent(models: ScriptedModels, tools: list[AgentTool] | None = None, **cfg: Any) -> AgentConfig:
    model = FunctionModel(stream_function=models.stream, model_name="scripted")
    return AgentConfig(
        context_window=CTX, model=model, instructions="test", tools=tools or [], **cfg
    )


def a_tool(name: str, handler: Any) -> AgentTool:
    return AgentTool(
        name=name,
        description=f"The {name} tool.",
        parameters={"type": "object", "properties": {}},
        handler=handler,
    )


async def collect(cfg: AgentConfig) -> list[dict[str, Any]]:
    return [event async for event in run_agent(cfg, "go")]


# --------------------------------------------------------------------------- the rule itself


async def test_a_silent_model_is_stopped_with_the_sentence(short_minute: None) -> None:
    models = ScriptedModels()
    models.script = ["<sleep>"]
    started = time.monotonic()
    events = await collect(agent(models, no_progress_minutes=1))
    end = events[-1]
    assert end["type"] == "end" and end["stopped"] == "stalled"
    assert end["output"] == "No progress for 1 minute - stopped."  # one minute, not "1 minutes"
    assert time.monotonic() - started < 5


async def test_a_silent_tool_is_stopped_and_its_heartbeats_are_not_progress(
    short_minute: None,
) -> None:
    models = ScriptedModels()
    models.script = [tool("hang")]
    cancelled = asyncio.Event()

    async def hang(args: dict[str, Any]) -> str:
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return "never"

    events = await collect(agent(models, [a_tool("hang", hang)], no_progress_minutes=2))
    end = events[-1]
    assert end["stopped"] == "stalled" and end["output"] == "No progress for 2 minutes - stopped."
    # the app's own heartbeats of the running tool went on all the while, and did not keep it alive
    assert [e["name"] for e in events if e["type"] == "tool_progress"]
    assert cancelled.is_set()  # the tool that hung was cancelled with the run


async def test_a_model_that_keeps_streaming_is_not_stalled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.2)

    async def slow_stream(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[str]:
        for word in range(8):  # 0.4 s in all, over the 0.2 s of one minute, no gap near it
            await asyncio.sleep(0.05)
            yield f"w{word} "

    model = FunctionModel(stream_function=slow_stream, model_name="slow")
    cfg = AgentConfig(context_window=CTX, model=model, instructions="test", no_progress_minutes=1)
    events = await collect(cfg)
    assert events[-1]["stopped"] is None and events[-1]["output"].startswith("w0 ")


async def test_pressing_stop_cancels_the_running_tool(monkeypatch: pytest.MonkeyPatch) -> None:
    """Closing the iterator (what Stop does) cancels the tool, with the no-progress rule far off."""
    models = ScriptedModels()
    models.script = [tool("hang")]
    started, cancelled = asyncio.Event(), asyncio.Event()

    async def hang(args: dict[str, Any]) -> str:
        started.set()
        try:
            await asyncio.sleep(30)
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return "never"

    stream = run_agent(agent(models, [a_tool("hang", hang)]), "go")
    async for event in stream:
        if event["type"] == "tool_call":
            break
    await asyncio.wait_for(started.wait(), 5)
    await stream.aclose()  # type: ignore[attr-defined]
    await asyncio.wait_for(cancelled.wait(), 5)


async def test_more_than_sixty_tool_calls_finish_without_any_step_limit() -> None:
    """No step count, and not Pydantic AI's own hidden 50 requests: 75 calls, then the answer."""
    models = ScriptedModels()
    models.script = [tool("ping")] * 75 + ["All 75 done."]

    async def ping(args: dict[str, Any]) -> str:
        return "pong"

    events = await collect(agent(models, [a_tool("ping", ping)]))
    end = events[-1]
    assert end["stopped"] is None and end["output"] == "All 75 done."
    assert len([e for e in events if e["type"] == "tool_call"]) == 75 and end["steps"] >= 75
    assert len(models.requests) == 76


async def test_a_sub_run_does_not_stall_its_parent_but_the_sub_run_may_stall(
    short_minute: None,
) -> None:
    """`delegate` runs an agent in a tool: the parent waits for it (0.3 s, over its own 50 ms
    minute) and goes on when it returns."""
    models = ScriptedModels()
    models.script = [tool("sub"), "The sub-task returned."]

    async def sub(args: dict[str, Any]) -> str:
        with sub_run():
            await asyncio.sleep(0.3)
        return "finished"

    events = await collect(agent(models, [a_tool("sub", sub)], no_progress_minutes=1))
    end = events[-1]
    assert end["stopped"] is None and end["output"] == "The sub-task returned."
    assert [e["name"] for e in events if e["type"] == "tool_progress"]  # still heard from


# --------------------------------------------------------------------------- the chat


def partial_then_silent() -> FunctionModel:
    async def stream(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[str]:
        yield "Looking at the disks. "
        await asyncio.sleep(30)

    return FunctionModel(stream_function=stream, model_name="partial")


def test_a_stalled_chat_turn_says_so_after_what_it_had_written(
    bootstrap: Bootstrap, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.03)
    model = partial_then_silent()
    monkeypatch.setattr(ModelHub, "model", lambda self, profile: model)
    monkeypatch.setattr(ModelHub, "configured", lambda self, profile="main": True)
    with TestClient(make_app(bootstrap)) as client:
        events = ask(client, "how are the disks?")
        done = events[-1]
        assert done["type"] == "done" and done["stopped"] == "stalled"
        assert done["text"] == f"Looking at the disks.\n\n{SENTENCE}"
        [session] = client.get("/api/chat/sessions").json()["items"]
        messages = client.get(f"/api/chat/sessions/{session['id']}").json()["messages"]
    assert messages[-1]["content"] == done["text"] and messages[-1]["meta"]["stopped"] == "stalled"


def test_the_chat_takes_the_minutes_of_the_main_model(
    bootstrap: Bootstrap, models: ScriptedModels, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.05)
    models.script = ["<sleep>"]
    llm = {"base_url": LLM_URL, "context_size": CTX, "model": "big", "no_progress_minutes": 1}
    with TestClient(make_app(bootstrap, llm=llm)) as client:
        done = ask(client, "hello")[-1]
    assert done["stopped"] == "stalled" and done["text"] == "No progress for 1 minute - stopped."


def test_a_delegate_whose_worker_stalls_returns_the_sentence_to_the_main_model(
    bootstrap: Bootstrap, models: ScriptedModels, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.03)
    models.script = [tool("delegate", task="Find what fills /var."), "<sleep>", "It gave up."]
    with TestClient(make_app(bootstrap)) as client:  # the worker's minutes: its own, ten
        done = ask(client, "what fills /var?")[-1]
    assert done["stopped"] is None and done["text"] == "It gave up."  # the main run went on
    [main_again] = [r for r in models.requests if SENTENCE in r["text"] and "delegate" in r["text"]]
    assert "[worker model" not in main_again["text"]  # the sentence is the whole result


# --------------------------------------------------------------------------- jobs


def test_a_stalled_job_run_ends_with_the_sentence_as_its_error(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.03)
    models.script = [tool("bash", command="df -h /"), "<sleep>"]
    with TestClient(make_app(bootstrap)) as client:
        stalled = run(client, "storage:usage")
        assert stalled["status"] == "error" and stalled["error"] == SENTENCE
        assert stalled["steps"] == 2
        status = client.get("/api/status").json()
        headline = next(j for j in status["jobs"] if j["slug"] == "storage:usage")
        assert headline["status"] == "error"


def test_the_workers_minutes_govern_a_worker_job(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.05)
    models.script = ["<sleep>"]
    worker = {"model": "small", "context_size": CTX, "no_progress_minutes": 3}
    with TestClient(make_app(bootstrap, worker=worker)) as client:
        assert run(client, "storage:usage")["error"] == "No progress for 3 minutes - stopped."


def test_a_job_has_no_time_or_step_fields_any_more(bootstrap: Bootstrap) -> None:
    with TestClient(make_app(bootstrap)) as client:
        job = client.get("/api/jobs/storage:usage").json()
        assert "timeout_s" not in job and "max_steps" not in job
        body = {"slug": "own", "name": "Own", "prompt": "Check the own thing please."}
        for field, value in (("timeout_s", 600), ("max_steps", 4)):
            refused = client.post("/api/jobs", json={**body, field: value})
            assert refused.status_code == 422, field
            assert client.put("/api/jobs/storage:usage", json={field: value}).status_code == 422
        made = client.post("/api/jobs", json=body)
        assert made.status_code == 201 and "timeout_s" not in made.json()


def test_the_builtin_summaries_use_the_global_job_step_guard(bootstrap: Bootstrap) -> None:
    from ai_server_monitor.jobs.builtins import BUILTINS

    assert not any(hasattr(d, "max_steps") for d in BUILTINS)
    with TestClient(make_app(bootstrap)) as client:
        jobs = client.get("/api/settings").json()["values"]["jobs"]
        assert set(jobs) == {"max_concurrent_runs", "max_steps"} and jobs["max_steps"] == 12


# --------------------------------------------------------------------------- the Test button


def stall_handler(request: httpx.Request) -> Any:
    if request.url.path.endswith("/models"):
        return httpx.Response(404)  # (not every server lists its models)
    return slow_answer()


async def slow_answer() -> httpx.Response:
    await asyncio.sleep(30)
    return httpx.Response(500)


@pytest.mark.parametrize("profile", ["main", "worker"])
def test_a_test_connection_that_goes_silent_says_how_long_it_waited(
    bootstrap: Bootstrap,
    echo_shell: list[str],  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    profile: str,
) -> None:
    monkeypatch.setattr(runtime, "MINUTE_S", 0.05)
    settings = Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": "fake"}}
    )
    app = create_app(
        bootstrap, llm_transport=httpx.MockTransport(stall_handler), seed_settings=settings
    )
    with TestClient(app) as client:
        result = run_test(client, profile, no_progress_minutes=2)
    assert result["ok"] is False and result["error"] == "No progress for 2 minutes - stopped."


# --------------------------------------------------------------------------- the database


def _database_of_schema_28(path: Path) -> None:
    conn = sqlite3.connect(path)
    for version, _name, sql in load_migrations()[:28]:
        conn.executescript(f"BEGIN;\n{sql}\n;PRAGMA user_version = {version};\nCOMMIT;")
    now = time.time()
    conn.executemany(
        "INSERT INTO jobs (slug, name, kind, prompt, interval_s, cron, model, enabled, builtin, "
        "edited, timeout_s, max_steps, created_by, created, updated) "
        "VALUES (?, ?, ?, ?, NULL, NULL, ?, 1, 0, 0, ?, ?, 'user', ?, ?)",
        [
            ("slow", "Slow", "topic", "A slow check of things.", "worker", 7200, 30, now, now),
            ("night", "Night", "summary", "Sum up the night.", "main", None, None, now, now),
        ],
    )
    conn.execute(
        "INSERT INTO mcp_domains (name, description, set_by, updated_ts) "
        "VALUES ('climate', 'Room temperatures', 'owner', ?)",
        (now,),
    )
    conn.execute(
        "INSERT INTO job_domains (job_id, domain_id) SELECT j.id, d.id FROM jobs j, mcp_domains d "
        "WHERE j.slug = 'slow'"
    )
    conn.execute(
        "INSERT INTO summary_members (summary_id, job_id, position) "
        "SELECT s.id, j.id, 0 FROM jobs s, jobs j WHERE s.slug = 'night' AND j.slug = 'slow'"
    )
    conn.execute(
        "INSERT INTO job_runs (job_slug, trigger, started, finished, status, summary, findings) "
        "VALUES ('slow', 'schedule', ?, ?, 'ok', 'Fine.', '[]')",
        (now, now + 1),
    )
    conn.commit()
    conn.close()


async def test_migration_29_drops_the_two_job_columns_and_keeps_what_points_at_jobs(
    tmp_path: Path,
) -> None:
    path = tmp_path / "v28.db"
    _database_of_schema_28(path)
    db = Database(path)
    await db.connect()
    try:
        assert await db.schema_version() == 35
        columns = {r["name"] for r in await db.fetchall("PRAGMA table_info(jobs)")}
        assert not {"timeout_s", "max_steps"} & columns
        assert {"slug", "prompt", "model", "notify", "retired"} <= columns  # the rest is there
        assert (await db.fetchone("SELECT COUNT(*) FROM jobs"))[0] == 2
        assert (await db.fetchone("SELECT COUNT(*) FROM job_domains"))[0] == 1
        assert (await db.fetchone("SELECT COUNT(*) FROM summary_members"))[0] == 1
        assert (await db.fetchone("SELECT COUNT(*) FROM job_runs"))[0] == 1
        assert await db.fetchall("PRAGMA foreign_key_check") == []
    finally:
        await db.close()


# a model that never ends its tool calls is not stopped by this rule: its steps are, in a job
def test_an_unattended_job_that_keeps_calling_tools_ends_at_the_jobs_step_guard(
    bootstrap: Bootstrap, models: ScriptedModels, shell: list[str]
) -> None:
    models.script = [tool("bash", command="df -h /")] * 40
    with TestClient(make_app(bootstrap, jobs={"max_steps": 3})) as client:
        stuck = run(client, "storage:usage")
    assert stuck["status"] == "error" and "(the limit is 3)" in stuck["error"]
