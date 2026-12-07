"""The steps of a Settings test while it runs (`progress`): with `Accept: text/event-stream` the
test endpoints stream `log` lines as the test goes, then `done` (what the JSON answer says) or
`failed` (what an error answer would say). The lines never show the test's secrets."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path
from typing import Any

import pytest
import respx
from fastapi import HTTPException
from fastapi.testclient import TestClient

from ai_server_monitor import progress
from ai_server_monitor.config import SECRET_MASK, Bootstrap
from ai_server_monitor.mcp_client.api import sort_tested
from ai_server_monitor.mcp_client.discovery import check_mcp_server

from .conftest import CTX, LLM_URL
from .mcp_fake import FakeMcp
from .test_chat import FakeLLM, call, make_app, say
from .test_check_model import echo_shell, word_of  # noqa: F401 (echo_shell: a fixture)
from .test_conntest import TG, TG_TOKEN, client, tg_ok  # noqa: F401 (client: a fixture)
from .test_mcp_chat import settings_for, start_app
from .test_mcp_domains import fake46, sort_reply  # noqa: F401 (fake46: a fixture)

STREAM = {"accept": "text/event-stream"}
KEY = "sk-model-key-0123456789"


def events(text: str) -> list[tuple[str, Any]]:
    """The events of a streamed answer; a keepalive comment is ("keepalive", None)."""
    found: list[tuple[str, Any]] = []
    for block in text.split("\n\n"):
        if not block.strip():
            continue
        if block.startswith(":"):
            found.append(("keepalive", None))
            continue
        fields = dict(line.split(": ", 1) for line in block.splitlines())
        found.append((fields["event"], json.loads(fields["data"])))
    return found


def lines(found: list[tuple[str, Any]]) -> list[str]:
    return [data["text"] for event, data in found if event == "log"]


async def collect(work: Any) -> list[tuple[str, Any]]:
    return events("".join([frame async for frame in progress.stream(work)]))


# --------------------------------------------------------------------------- the endpoints


@respx.mock
def test_a_telegram_test_streams_its_steps_without_the_token(
    client: TestClient,  # noqa: F811
) -> None:
    respx.post(f"{TG}/getMe").mock(return_value=tg_ok({"id": 7, "username": "my_asm_bot"}))
    respx.post(f"{TG}/sendMessage").mock(return_value=tg_ok({"message_id": 1}))
    body = {"token": SECRET_MASK, "allowed_chat_ids": [111]}
    response = client.post(
        "/api/settings/test/telegram", json=body, params={"mode": "send"}, headers=STREAM
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    assert TG_TOKEN not in response.text and "api.telegram.org" not in response.text
    found = events(response.text)
    said = lines(found)
    assert said[0] == "Telegram getMe: sent, waiting for the answer"
    assert re.fullmatch(r"Telegram getMe: HTTP 200 in \d+ ms", said[1])
    assert said[2] == "Telegram sendMessage to chat 111: sent, waiting for the answer"
    assert all(data["t"] >= 0 for event, data in found if event == "log")
    event, result = found[-1]
    assert event == "done" and result["ok"] is True
    # without the header: the same result as plain JSON, no lines
    plain = client.post("/api/settings/test/telegram", json=body, params={"mode": "send"})
    assert plain.headers["content-type"] == "application/json"
    assert plain.json()["message"] == result["message"]


def test_a_model_test_streams_its_steps_then_the_result(
    bootstrap: Bootstrap,
    echo_shell: list[str],  # noqa: F811
) -> None:
    llm = FakeLLM(
        lambda body: call("bash", {"command": f"echo {word_of(body)}"}),
        lambda body: say(word_of(body)),
    )
    form = {"base_url": LLM_URL, "context_size": CTX, "model": "fake", "api_key": KEY}
    with TestClient(make_app(bootstrap, llm)) as http:
        response = http.post("/api/settings/test-llm", json=form, headers=STREAM)
        refused = http.post(
            "/api/settings/test-llm", json={**form, "base_url": "ollama:11434"}, headers=STREAM
        )
    assert KEY not in response.text
    found = events(response.text)
    said = lines(found)
    assert said[0].startswith("Asking ") and said[0].endswith(" for its models")
    asked = r"Asking fake to run `echo check-[0-9a-f]+` with the bash tool, as a real chat run asks"
    assert any(re.fullmatch(asked, s) for s in said)
    assert "The model called bash" in said
    assert any(s.startswith("bash printed: check-") for s in said)
    assert any(re.fullmatch(r"The model finished after [\d.]+ s", s) for s in said)
    event, result = found[-1]
    assert event == "done" and result["ok"] is True and result["tool_call"] is True
    # a form the settings refuse: what the 422 answer would have said, as `failed`
    [(event, failed)] = events(refused.text)
    assert event == "failed" and failed["status"] == 422
    assert failed["detail"][0]["loc"][-1] == "base_url"


# --------------------------------------------------------------------------- MCP load tools


async def test_load_tools_says_each_request_and_the_sorting(
    tmp_path: Path,
    fake46: FakeMcp,  # noqa: F811
) -> None:
    llm = FakeLLM(sort_reply)
    async for app in start_app(tmp_path, llm, settings_for(fake46.url)):

        async def load(app: Any = app) -> str:
            checked = await check_mcp_server(app.settings.mcp.servers[0])
            return await sort_tested(app, {"name": "home"}, checked.details)

        found = await collect(load)
        said = lines(found)
        assert said[0] == f"Connecting to 127.0.0.1:{fake46.port} over Streamable HTTP"
        # FastMCP's own tasks write to the same log: each request and its answer
        assert "POST /mcp (tools/list): sent, waiting for the answer" in said, said
        assert any(
            re.fullmatch(r"POST \S+ \(tools/list\): HTTP 200 OK in \d+ ms", s) for s in said
        ), said
        assert "Connected: asking for its tools" in said
        assert "It listed 46 tools" in said
        assert "46 of its tools have no domain yet: sorting them" in said
        assert any(s.startswith("Asking fake to sort 46 tools into domains") for s in said)
        assert found[-1] == ("done", "46 new tools sorted into domains: climate, misc.")


# --------------------------------------------------------------------------- the stream itself


async def test_nothing_is_noted_outside_a_streamed_test() -> None:
    progress.note("nobody listens")  # no error, nowhere to go
    progress.secret("x" * 20)


async def test_a_quiet_test_gets_keepalives_and_its_lines_are_scrubbed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(progress, "KEEPALIVE_S", 0.05)

    async def slow() -> dict[str, Any]:
        progress.secret(KEY, "short")
        progress.note(f"using {KEY} and short")
        await asyncio.sleep(0.3)
        progress.note("woke up")
        return {"ok": True}

    found = await collect(slow)
    assert found[0] == ("log", {"t": 0.0, "text": "using *** and short"})
    assert ("keepalive", None) in found
    assert lines(found)[-1] == "woke up"
    assert found[-1] == ("done", {"ok": True})


async def test_an_error_ends_the_stream_as_failed() -> None:
    async def refused() -> None:
        raise HTTPException(status_code=404, detail="no such test")

    async def broken() -> None:
        progress.note("about to break")
        raise ValueError("a bug")

    assert await collect(refused) == [("failed", {"status": 404, "detail": "no such test"})]
    found = await collect(broken)
    assert lines(found) == ["about to break"]
    assert found[-1] == (
        "failed",
        {"status": 500, "detail": "The test failed unexpectedly (ValueError)."},
    )


async def test_a_closed_stream_cancels_the_test() -> None:
    cancelled = asyncio.Event()

    async def endless() -> None:
        progress.note("started")
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    frames = progress.stream(endless)
    assert "started" in await anext(frames)
    await frames.aclose()
    await asyncio.wait_for(cancelled.wait(), 5)
