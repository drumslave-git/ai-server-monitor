"""`Reachable` keeps two things apart: `seen` (the HTTP recorder) and `tools` (the tool map
that `get_tools` fills). A tool the model calls on a run where nothing listed the server's tools
through `get_tools` yet must not break the chat's `kind` label."""

from __future__ import annotations

import asyncio
import contextlib
from pathlib import Path

import httpx2
import pytest
from pydantic_ai.tools import ToolDefinition

from ai_server_monitor.config import McpServerSettings
from ai_server_monitor.mcp_client import McpServers
from ai_server_monitor.mcp_client.toolsets import HttpSeen, McpRun, Reachable, def_kind, kind_of
from ai_server_monitor.mcp_client.turn import connect

from .mcp_fake import FakeMcp
from .test_mcp_chat import McpLLM, ask, call, say, settings_for, start_app


def cfg() -> McpServerSettings:
    return McpServerSettings.model_validate(
        {"name": "home", "url": "http://127.0.0.1:1/mcp", "tool_filter": ["get_logs"]}
    )


def reach_without_tools() -> Reachable:
    seen = HttpSeen()
    return Reachable(object(), cfg=cfg(), seen=seen)  # type: ignore[arg-type]


def test_kind_before_any_get_tools_is_none_not_an_error() -> None:
    reach = reach_without_tools()
    assert isinstance(reach.seen, HttpSeen)
    assert reach.tools == {}
    assert McpRun([reach]).kind("home_get_logs") is None


def test_kind_after_the_tools_are_known() -> None:
    reach = reach_without_tools()
    reach.tools = {
        "get_logs": ToolDefinition(
            name="get_logs", metadata={"annotations": {"readOnlyHint": True}}
        )
    }
    run = McpRun([reach])
    assert run.kind("home_get_logs") == "read"
    assert def_kind(reach.cfg, reach.tools["get_logs"]) == kind_of(
        reach.cfg, "get_logs", {"readOnlyHint": True}
    )


async def test_the_recorder_still_records_http_errors() -> None:
    seen = HttpSeen()
    transport = httpx2.MockTransport(lambda request: httpx2.Response(503))
    client = seen.client()
    client._transport = transport  # the recorder's own client, with the network replaced
    await client.post("http://mcp.invalid/mcp", json={})
    assert seen.last is not None and "HTTP 503" in seen.last and "POST /mcp" in seen.last
    client._transport = httpx2.MockTransport(lambda request: httpx2.Response(200))
    await client.post("http://mcp.invalid/mcp", json={})
    assert seen.last is None
    await client.aclose()


@pytest.fixture
async def fake():
    server = FakeMcp("streamable_http")
    await server.start()
    yield server
    await server.stop()


async def test_a_resumed_chat_run_that_calls_an_mcp_tool_goes_on(
    tmp_path: Path, fake: FakeMcp
) -> None:
    """Approve a write, then the model (on the resumed run) calls a read tool of the same
    server: the run ends with its answer, not with "could not continue"."""
    llm = McpLLM(
        call("home_set_heating", {"room": "bedroom", "on": False}),
        call("home_get_temperature", {"room": "kitchen"}, "c2"),
        say("All done."),
    )
    async for app in start_app(tmp_path, llm, settings_for(fake.url)):
        events = await ask(app, "turn the bedroom heating off")
        session_id = events[-1]["session_id"]
        (record,) = await app.actions.pending()
        await app.actions.decide(record["id"], "approve")
        history: list[dict[str, str]] = []
        for _ in range(300):
            await asyncio.gather(*list(app.chat._background))
            history = await app.chat.store.history(session_id, 20)
            if history[-1]["content"] == "All done.":
                break
            await asyncio.sleep(0.02)
        assert history[-1]["content"] == "All done."
        assert ("get_temperature", {"room": "kitchen"}) in fake.calls


async def test_a_resumed_run_that_loads_a_deferred_domain_and_calls_its_tool(
    tmp_path: Path, fake: FakeMcp
) -> None:
    """The resumed run classifies nothing: a domain the session has not loaded is deferred and
    the model loads it with `load_capability` before calling its tool."""
    llm = McpLLM(
        call("home_set_heating", {"room": "bedroom", "on": False}),
        call("load_capability", {"id": "domain-sensors"}, "c2"),
        call("home_get_temperature", {"room": "kitchen"}, "c3"),
        say("All done."),
    )
    llm.sort_into = lambda tool: "sensors" if tool == "get_temperature" else "heating"
    llm.picks = ["heating"]
    async for app in start_app(tmp_path, llm, settings_for(fake.url)):
        events = await ask(app, "turn the bedroom heating off")
        session_id = events[-1]["session_id"]
        (record,) = await app.actions.pending()
        await app.actions.decide(record["id"], "approve")
        history: list[dict[str, str]] = []
        for _ in range(300):
            await asyncio.gather(*list(app.chat._background))
            history = await app.chat.store.history(session_id, 20)
            if history[-1]["content"] == "All done.":
                break
            await asyncio.sleep(0.02)
        assert history[-1]["content"] == "All done."
        assert ("get_temperature", {"room": "kitchen"}) in fake.calls


async def test_a_resumed_run_that_calls_a_deferred_tool_without_loading_it(
    tmp_path: Path, fake: FakeMcp
) -> None:
    llm = McpLLM(
        call("home_set_heating", {"room": "bedroom", "on": False}),
        call("home_get_temperature", {"room": "kitchen"}, "c2"),
        say("All done."),
    )
    llm.sort_into = lambda tool: "sensors" if tool == "get_temperature" else "heating"
    llm.picks = ["heating"]
    async for app in start_app(tmp_path, llm, settings_for(fake.url)):
        events = await ask(app, "turn the bedroom heating off")
        session_id = events[-1]["session_id"]
        (record,) = await app.actions.pending()
        await app.actions.decide(record["id"], "approve")
        history: list[dict[str, str]] = []
        for _ in range(300):
            await asyncio.gather(*list(app.chat._background))
            history = await app.chat.store.history(session_id, 20)
            if history[-1]["content"] == "All done.":
                break
            await asyncio.sleep(0.02)
        assert history[-1]["content"] == "All done."


async def test_kind_after_connect_only_knows_a_write_tool(tmp_path: Path, fake: FakeMcp) -> None:
    """`connect()` lists the tools; `kind()` is right from then on, with no `get_tools` call."""
    settings = settings_for(fake.url)
    async for app in start_app(tmp_path, McpLLM(), settings):
        mcp = McpServers(settings.mcp).run("test")
        assert mcp.kind("home_set_heating") is None
        async with contextlib.AsyncExitStack() as stack:
            await connect(mcp, stack, app.domains, None)
            assert mcp.kind("home_set_heating") == "write"
            assert mcp.kind("home_get_temperature") == "read"
