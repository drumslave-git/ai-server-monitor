"""A settings save rebuilds the models (`ModelHub`): work that started on the old hub finishes on
it, and its HTTP clients close once nothing uses it any more."""

from __future__ import annotations

import asyncio
import contextvars
from pathlib import Path
from typing import Any

import httpx

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.context import AppContext

from .conftest import CTX, LLM_URL
from .test_chat import FakeLLM, call, say


def settings(model: str = "fake") -> Settings:
    return Settings.model_validate(
        {"llm": {"base_url": LLM_URL, "context_size": CTX, "model": model, "max_retries": 0}}
    )


async def test_a_settings_save_during_a_chat_turn_lets_the_turn_finish_on_its_models(
    tmp_path: Path, shell: Any
) -> None:
    llm = FakeLLM(call("bash", {"command": "uptime"}), say("Up 3 days."), say("Still up."))
    app: AppContext | None = None
    saved: list[Any] = []  # the hub and its client when the save came

    async def handler(request: httpx.Request) -> httpx.Response:
        response = llm.handler(request)
        if app is not None and not saved and len(llm.requests) == 1:
            # The owner saves Settings (another request, its own context) while the turn waits
            # for the model's first answer.
            saved.extend([app.models, app.models.model("main").client])
            await asyncio.create_task(
                app.apply_settings(settings("fake-2")), context=contextvars.Context()
            )
        return response

    app = AppContext(
        Bootstrap(data_dir=tmp_path / "data", host_root=tmp_path / "no-host"),
        llm_transport=httpx.MockTransport(handler),
        seed_settings=settings(),
    )
    await app.start()
    try:
        events = [e async for e in app.chat.run("how long is it up?")]
        assert events[-1]["type"] == "done", events[-1]
        assert "Up 3 days." in events[-1]["text"]
        # the whole turn ran on the models it started with
        assert [r["model"] for r in llm.requests] == ["fake", "fake"]
        old, client = saved
        assert old is not app.models
        assert client.is_closed()  # the turn let go of it: its clients are closed
        # the next turn runs on the saved settings
        events = [e async for e in app.chat.run("and now?")]
        assert events[-1]["type"] == "done", events[-1]
        assert llm.requests[-1]["model"] == "fake-2"
    finally:
        await app.stop()


async def test_a_hub_nobody_uses_closes_at_once() -> None:
    hub = ModelHub(settings(), transport=httpx.MockTransport(lambda r: httpx.Response(404)))
    client = hub.model("main").client
    await hub.aclose()
    assert client.is_closed()


async def test_a_used_hub_closes_when_its_last_user_lets_go() -> None:
    hub = ModelHub(settings(), transport=httpx.MockTransport(lambda r: httpx.Response(404)))
    async with hub.use():
        client = hub.model("main").client
        async with hub.use():
            await hub.aclose()
            assert not client.is_closed()
        assert not client.is_closed()
    assert client.is_closed()


async def test_shutdown_closes_the_live_hub(tmp_path: Path) -> None:
    app = AppContext(
        Bootstrap(data_dir=tmp_path / "data", host_root=tmp_path / "no-host"),
        llm_transport=httpx.MockTransport(lambda r: httpx.Response(404)),
        seed_settings=settings(),
    )
    await app.start()
    client = app.models.model("main").client
    await app.stop()
    assert client.is_closed()
