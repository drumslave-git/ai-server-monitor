"""EffortGuard: an endpoint that rejects `reasoning_effort` is asked again without it. A 400 it
reads on the way is passed on with a body that `WholeBody` can read once more: reading a
connection's finished stream a second time froze the whole app (2026-12-07)."""

from __future__ import annotations

import asyncio
import json
import socket
import threading
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx

from ai_server_monitor.agent.models import EffortGuard, WholeBody

URL = "http://llm.test/v1/chat/completions"
CONTEXT_FULL = b'{"error": {"message": "the request exceeds the available context size"}}'


def _request() -> httpx.Request:
    body = {"model": "m", "messages": [], "reasoning_effort": "low"}
    return httpx.Request("POST", URL, json=body)


def _rig(reply: httpx.Response) -> tuple[EffortGuard, list[dict[str, Any]]]:
    sent: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        sent.append(body)
        return reply if "reasoning_effort" in body else httpx.Response(200, json={"ok": True})

    return EffortGuard(httpx.MockTransport(handler)), sent


async def test_a_400_naming_the_field_is_retried_once_without_it() -> None:
    rejection = httpx.Response(400, json={"error": "Unsupported parameter: reasoning_effort"})
    guard, sent = _rig(rejection)

    first = await guard.handle_async_request(_request())
    assert first.status_code == 200 and guard.rejected
    assert ["reasoning_effort" in body for body in sent] == [True, False]

    again = await guard.handle_async_request(_request())  # later requests go without it
    assert again.status_code == 200
    assert ["reasoning_effort" in body for body in sent] == [True, False, False]


async def test_a_400_about_something_else_is_returned_as_it_is() -> None:
    guard, sent = _rig(httpx.Response(400, json={"error": "max_tokens is too large"}))

    response = await guard.handle_async_request(_request())
    assert response.status_code == 400 and not guard.rejected
    assert len(sent) == 1 and sent[0]["reasoning_effort"] == "low"

    await guard.handle_async_request(_request())  # still sent: nothing was learned
    assert len(sent) == 2 and sent[1]["reasoning_effort"] == "low"


async def test_a_request_without_the_field_is_not_retried() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(400, json={"error": "reasoning_effort is bad"})

    guard = EffortGuard(httpx.MockTransport(handler))
    plain = httpx.Request("POST", URL, json={"model": "m", "messages": []})
    response = await guard.handle_async_request(plain)
    assert response.status_code == 400 and not guard.rejected and len(calls) == 1


class ReadOnce(httpx.AsyncByteStream):
    """A connection's body: it can be read only once."""

    def __init__(self, body: bytes):
        self.body = body
        self.reads = 0

    async def __aiter__(self) -> AsyncIterator[bytes]:
        self.reads += 1
        assert self.reads == 1, "the connection's body was read twice"
        yield self.body


async def test_a_400_it_read_reaches_whole_body_with_a_body_that_can_be_read_again() -> None:
    stream = ReadOnce(CONTEXT_FULL)

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, headers={"content-type": "application/json"}, stream=stream)

    chain = WholeBody(EffortGuard(httpx.MockTransport(handler)))
    response = await chain.handle_async_request(_request())
    assert response.status_code == 400 and stream.reads == 1
    assert await response.aread() == CONTEXT_FULL


def _serve_one_400_then_close(server: socket.socket) -> None:
    """A model endpoint behind a proxy: a keep-alive 400, then the proxy closes the idle
    connection."""
    conn, _ = server.accept()
    with conn:
        data = b""
        while b"\r\n\r\n" not in data:
            data += conn.recv(65536)
        head, _, body = data.partition(b"\r\n\r\n")
        length = next(
            int(line.split(b":", 1)[1])
            for line in head.split(b"\r\n")
            if line.lower().startswith(b"content-length:")
        )
        while len(body) < length:
            body += conn.recv(65536)
        conn.sendall(
            b"HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\n"
            + b"content-length: %d\r\n\r\n" % len(CONTEXT_FULL)
            + CONTEXT_FULL
        )
        time.sleep(0.2)


def test_a_400_over_a_real_connection_that_is_closed_after_it_does_not_freeze_the_app() -> None:
    """The freeze itself, through httpcore: before the fix the second read spun forever in a
    loop that never awaits, so only a thread of its own can notice it (`join` with a timeout)."""
    server = socket.create_server(("127.0.0.1", 0))
    port = server.getsockname()[1]
    threading.Thread(target=_serve_one_400_then_close, args=(server,), daemon=True).start()
    result: list[tuple[int, bytes]] = []

    async def ask() -> None:
        chain = WholeBody(EffortGuard(httpx.AsyncHTTPTransport()))
        request = httpx.Request(
            "POST",
            f"http://127.0.0.1:{port}/v1/chat/completions",
            json={"model": "m", "messages": [], "stream": True, "reasoning_effort": "low"},
        )
        response = await chain.handle_async_request(request)
        result.append((response.status_code, await response.aread()))
        await chain.aclose()

    client = threading.Thread(target=asyncio.run, args=(ask(),), daemon=True)
    client.start()
    client.join(timeout=10)
    server.close()
    assert not client.is_alive(), "the event loop froze on the 400"
    assert result == [(400, CONTEXT_FULL)]
