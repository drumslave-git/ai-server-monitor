"""A server that is off contributes nothing: its tools are absent from the tools page, its
counts and domains, and are never offered to the model (chat, jobs, benchmarks all build their
tool list in `McpServers.run`). Its saved tool choices stay, so turning it on brings them back."""

from __future__ import annotations

from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from ai_server_monitor.config import McpSettings, Settings
from ai_server_monitor.context import AppContext
from ai_server_monitor.jobs.api import router as jobs_router
from ai_server_monitor.mcp_client import McpServers
from ai_server_monitor.mcp_client.api import router as mcp_router

from .mcp_fake import FakeMcp
from .test_chat import call
from .test_mcp_chat import ask, start_app
from .test_mcp_jobs import JOB, result, sorted_app
from .test_mcp_turns import CHOSEN, mcp_llm, mcp_tools, offered, settings


@pytest.fixture
async def fake46() -> AsyncIterator[FakeMcp]:
    server = FakeMcp("streamable_http", extra_tools=40)
    await server.start()
    yield server
    await server.stop()


def client(app: AppContext) -> httpx.AsyncClient:
    api = FastAPI()
    api.include_router(jobs_router)
    api.include_router(mcp_router)
    api.state.ctx = app
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=api), base_url="http://t")


async def switch(app: AppContext, enabled: bool) -> None:
    data = app.settings.storage_dict()
    data["mcp"]["servers"][0]["enabled"] = enabled
    await app.apply_settings(Settings.model_validate(data))


async def test_the_page_shows_nothing_of_a_server_that_is_off_and_gets_it_back(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    llm = mcp_llm(picks=None)
    async for app in start_app(tmp_path, llm, settings(fake46.url)):
        await sorted_app(app)
        async with client(app) as http:
            on = (await http.get("/api/mcp/tools")).json()
            assert len(on["tools"]) == 46 and on["domains"] and on["servers"][0]["enabled"]
            await switch(app, False)
            off = (await http.get("/api/mcp/tools")).json()
            assert off["tools"] == [] and off["domains"] == [] and off["servers"] == []
            # the owner's choices are still saved
            assert app.settings.mcp.servers[0].tool_filter == CHOSEN
            await switch(app, True)
            back = (await http.get("/api/mcp/tools")).json()
            assert back["domains"] == on["domains"] and back["servers"] == on["servers"]
            assert {t["tool"] for t in back["tools"] if t["enabled"]} == set(CHOSEN)


async def test_a_domain_the_owner_made_stays_while_a_server_is_off(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    async for app in start_app(tmp_path, mcp_llm(picks=None), settings(fake46.url)):
        await sorted_app(app)
        async with client(app) as http:
            assert (await http.post("/api/mcp/domains", json={"name": "empty"})).status_code == 201
            await switch(app, False)
            page = (await http.get("/api/mcp/tools")).json()
            assert [d["name"] for d in page["domains"]] == ["empty"]


async def test_the_toolsets_of_a_run_leave_out_a_server_that_is_off(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    """The one place every run (chat, jobs, benchmarks) builds its tool list from."""
    off = settings(fake46.url)
    off.mcp.servers[0].enabled = False
    run = McpServers(McpSettings.model_validate(off.mcp.model_dump())).run("test")
    assert run.servers == [] and run.toolsets == []


async def test_chat_never_offers_the_tools_of_a_server_that_is_off(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    llm = mcp_llm(call("final_result", {}), picks=["climate"])
    async for app in start_app(tmp_path, llm, settings(fake46.url)):
        await sorted_app(app)  # its tools are known and sorted, as on the live instance
        await switch(app, False)
        await ask(app, "how warm is the kitchen?")
        for request in llm.requests:
            assert mcp_tools(request) == set() and "load_capability" not in offered(request)
        assert llm.classify_requests == [] and fake46.calls == []


async def test_a_job_never_offers_the_tools_of_a_server_that_is_off(
    tmp_path: Path, fake46: FakeMcp
) -> None:
    llm = mcp_llm(result(), picks=None)
    async for app in start_app(tmp_path, llm, settings(fake46.url)):
        await sorted_app(app)
        await app.jobs.store.create({**JOB, "domains": ["climate"]}, created_by="user")
        await switch(app, False)
        await app.jobs.run("heating", "manual")
        for request in llm.requests:
            assert mcp_tools(request) == set()
        assert fake46.calls == []
