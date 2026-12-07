"""A model answer whose tool call the server cannot read: Ollama ends the stream (HTTP 200) with
an `error` frame, "error parsing tool call: raw='...', err=...". The model is asked once more,
with that error after the conversation so it can make the call again (`agent/models.py`
`Reopened`, `TOOL_CALL_REPAIRS`); a second such answer ends the run with the error, as before.
The client gets a `retry` event with reason `bad_tool_call`. Invented names only."""

from __future__ import annotations

import json
import re
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic_ai.exceptions import ModelAPIError

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.agent.runtime import AgentConfig, run_agent
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.db import Database
from ai_server_monitor.tracing import Tracing

from .conftest import CTX, LLM_URL
from .test_chat import FakeLLM, ask, call, llm_rows, make_app, say, sse_body
from .test_check_model import echo_shell, word_of  # noqa: F401 (echo_shell: a fixture)
from .test_model_retry import counter, rows
from .test_test_progress import STREAM, events, lines
from .tracing_helpers import make_tracing

# what Ollama sent for a gpt-oss call whose `script` argument had an unescaped quote in it
UNREAD = (
    'error parsing tool call: raw=\'{"script":"#!/bin/sh\\necho "power" ok\\n"}\', '
    "err=invalid character 'p' after object key:value pair"
)
REPAIR = "could not read the tool call of your last response"
SSE = {"content-type": "text/event-stream"}


def error_body(message: str) -> bytes:
    """A stream the way Ollama ends it when it cannot parse the model's tool call: the model's
    thinking so far, then an error frame instead of the call."""
    thinking = {"index": 0, "delta": {"reasoning": "I will test it."}, "finish_reason": None}
    frames = [
        {"choices": [thinking]},
        {"error": {"message": message, "type": "api_error", "param": None, "code": None}},
    ]
    return "".join(f"data: {json.dumps(f)}\n\n" for f in frames).encode()


class Endpoint(httpx.AsyncBaseTransport):
    """Plays one reply per model request: a message, or a text that comes as an error frame."""

    def __init__(self, *script: dict[str, Any] | str):
        self.script = list(script)
        self.bodies: list[dict[str, Any]] = []

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.bodies.append(json.loads(await request.aread()))
        step = self.script.pop(0)
        content = error_body(step) if isinstance(step, str) else sse_body(step)
        return httpx.Response(200, headers=SSE, content=content)


async def make(db: Database, endpoint: Endpoint, retries: int) -> tuple[ModelHub, Tracing]:
    tracing = await make_tracing(db)
    settings = Settings.model_validate(
        {
            "llm": {
                "base_url": LLM_URL,
                "context_size": CTX,
                "model": "invented-model",
                "max_retries": retries,
            }
        }
    )
    return ModelHub(settings, tracing=tracing, transport=endpoint), tracing


def texts(messages: list[dict[str, Any]]) -> str:
    return json.dumps(messages)


@pytest.mark.parametrize("live", [True, False], ids=["chat answer", "job"])
async def test_a_tool_call_the_server_could_not_read_is_asked_for_again_with_its_error(
    db: Database, live: bool
) -> None:
    ran: list[dict[str, Any]] = []
    endpoint = Endpoint(UNREAD, call("uptime", {}), say("Up for 3 days."))
    hub, tracing = await make(db, endpoint, retries=0)  # max_retries is not what repairs it
    cfg = AgentConfig(
        context_window=CTX,
        model=hub.model("main"),
        instructions="Look after the invented host.",
        tools=[counter(ran)],
        tracing=tracing,
        live=live,
    )
    try:
        got = [event async for event in run_agent(cfg, "how long is it up?")]
    finally:
        await hub.aclose()
    assert ran == [{}]  # the call made again ran once
    assert got[-1]["output"] == "Up for 3 days."
    retries = [e for e in got if e["type"] == "retry"]
    assert retries == [{"type": "retry", "attempt": 2, "of": 2, "reason": "bad_tool_call"}]
    first, second, third = endpoint.bodies
    # the same conversation, the instructions included, and the server's error after it, the
    # way pydantic-ai renders feedback on a response it could not use (with its note on frames)
    asked = len(first["messages"])
    assert second["messages"][:asked] == first["messages"]
    assert "invented host" in first["messages"][0]["content"]
    feedback = second["messages"][asked]
    assert feedback["role"] == "user"
    assert "<pyai:retry_feedback>" in feedback["content"]
    assert REPAIR in feedback["content"] and UNREAD in feedback["content"]
    assert "valid JSON" in feedback["content"]
    assert [m["role"] for m in second["messages"][asked + 1 :]] == ["system"]
    # the error was only for that request: the conversation goes on without it
    later = texts(third["messages"])
    assert REPAIR not in later and "error parsing" not in later
    logged = await rows(tracing)
    assert [(r["attempt"], r["status"]) for r in logged] == [(1, "error"), (2, "ok"), (1, "ok")]
    assert "error parsing tool call" in logged[0]["error"]
    assert logged[0]["group_id"] == logged[1]["group_id"] != logged[2]["group_id"]


async def test_a_second_unreadable_call_ends_the_run_with_the_servers_error(db: Database) -> None:
    endpoint = Endpoint(UNREAD, UNREAD, say("never asked for"))
    hub, tracing = await make(db, endpoint, retries=2)
    cfg = AgentConfig(
        context_window=CTX, model=hub.model("worker"), instructions="test", tracing=tracing
    )
    got: list[dict[str, Any]] = []
    try:
        with pytest.raises(ModelAPIError) as info:
            async for event in run_agent(cfg, "hello"):
                got.append(event)
    finally:
        await hub.aclose()
    assert info.value.message == UNREAD  # what the run stored before this change
    assert len(endpoint.bodies) == 2  # one repair, whatever max_retries says
    retries = [e for e in got if e["type"] == "retry"]
    assert retries == [{"type": "retry", "attempt": 2, "of": 2, "reason": "bad_tool_call"}]
    logged = await rows(tracing)
    assert [(r["attempt"], r["status"]) for r in logged] == [(1, "error"), (2, "error")]


async def test_other_errors_in_the_stream_are_not_asked_again(db: Database) -> None:
    stopped = "model runner has unexpectedly stopped"
    endpoint = Endpoint(stopped, say("never asked for"))
    hub, tracing = await make(db, endpoint, retries=2)
    cfg = AgentConfig(
        context_window=CTX, model=hub.model("main"), instructions="test", tracing=tracing, live=True
    )
    got: list[dict[str, Any]] = []
    try:
        with pytest.raises(ModelAPIError) as info:
            async for event in run_agent(cfg, "hello"):
                got.append(event)
    finally:
        await hub.aclose()
    assert info.value.message == stopped
    assert len(endpoint.bodies) == 1
    assert "retry" not in [e["type"] for e in got]


class UnreadLLM(FakeLLM):
    """FakeLLM whose conversation script may hold texts: such a request gets that text as the
    error frame Ollama ends a stream with when it cannot read the model's tool call."""

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.method != "GET":
            body = json.loads(request.content)
            titling = str(body["messages"][0]["content"]).startswith("You name chat conversations")
            if not titling and self.script and isinstance(self.script[0], str):
                self.requests.append(body)
                return httpx.Response(200, headers=SSE, content=error_body(self.script.pop(0)))
        return super().handler(request)


def test_the_chat_asks_again_and_stores_only_the_conversation(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    llm = UnreadLLM(UNREAD, call("bash", {"command": "uptime"}), say("Up for 3 days."))  # type: ignore[arg-type]
    app = make_app(bootstrap, llm)
    with TestClient(app) as client:
        got = ask(client, "how long is the invented host up?")
        retries = [e for e in got if e["type"] == "retry"]
        assert retries == [{"type": "retry", "attempt": 2, "of": 2, "reason": "bad_tool_call"}]
        done = next(e for e in got if e["type"] == "done")
        assert done["text"] == "Up for 3 days."
        messages = client.get(f"/api/chat/sessions/{done['session_id']}").json()["messages"]
        calls = [
            r
            for r in client.portal.call(llm_rows(app, "llm_calls"))  # type: ignore[union-attr]
            if r["purpose"] == "chat"
        ]
    assert shell == ["uptime"]
    assert [m["role"] for m in messages] == ["user", "assistant", "tool", "assistant"]
    assert REPAIR not in json.dumps(messages) and "error parsing" not in json.dumps(messages)
    assert REPAIR in texts(llm.requests[1]["messages"])
    assert [(c["attempt"], c["status"]) for c in calls] == [(1, "error"), (2, "ok"), (1, "ok")]


def test_the_settings_model_test_says_why_it_asks_again(
    bootstrap: Bootstrap,
    echo_shell: list[str],  # noqa: F811
) -> None:
    llm = UnreadLLM(
        UNREAD,  # type: ignore[arg-type]
        lambda body: call("bash", {"command": f"echo {word_of(body)}"}),
        lambda body: say(word_of(body)),
    )
    form = {"base_url": LLM_URL, "context_size": CTX, "model": "fake"}
    with TestClient(make_app(bootstrap, llm)) as http:
        response = http.post("/api/settings/test-llm", json=form, headers=STREAM)
    found = events(response.text)
    said = lines(found)
    assert "The server could not read the model's tool call: asking again (2 of 2)" in said
    assert "The model called bash" in said
    event, result = found[-1]
    assert event == "done" and result["ok"] is True
    assert re.fullmatch(r"check-[0-9a-f]+ \(printed by bash\)", result["reply"])
