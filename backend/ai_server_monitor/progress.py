"""What a Settings test is doing while it runs ("test connection", "load tools"), as log lines
the page shows while it waits.

The test's code calls `note(text)` at each step: connecting, each request to the server and its
answer, waiting for something, asking the model. Outside a streamed test `note` does nothing.
`respond` answers a test request: with plain JSON (the result), or, when the request accepts
`text/event-stream`, with Server-Sent Events: `log` ({t: seconds since the start, text}) for
each note, a comment every `KEEPALIVE_S` while nothing happens, then `done` (the result the JSON
answer has) or `failed` ({status, detail}: what an error answer would have said). The lines are
scrubbed of the secrets the test was given (`secret`), the way its result is."""

from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from typing import Any

from fastapi import HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse

from .outputs.sse import KEEPALIVE_S, SSE_HEADERS

log = logging.getLogger(__name__)

STREAMED: dict[int | str, dict[str, Any]] = {
    200: {
        "content": {"text/event-stream": {}},
        "description": "The result; with `Accept: text/event-stream`, the test's steps as they "
        "happen (`log` events), then the result (`done`) or the error (`failed`).",
    }
}
"""The `responses` of a test route that `respond` answers."""


def scrub(text: str, secrets: list[str] | set[str]) -> str:
    """`text` without the secrets of 8 characters or more (shorter ones would hit ordinary
    words)."""
    for secret_value in secrets:
        if len(secret_value) >= 8:
            text = text.replace(secret_value, "***")
    return text


class TestLog:
    """The lines of one streamed test."""

    def __init__(self) -> None:
        self.started = time.monotonic()
        self.lines: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.secrets: set[str] = set()

    def note(self, text: str) -> None:
        self.lines.put_nowait(
            {"t": round(time.monotonic() - self.started, 1), "text": scrub(text, self.secrets)}
        )


_current: contextvars.ContextVar[TestLog | None] = contextvars.ContextVar("test_log", default=None)


def note(text: str) -> None:
    """One step of the test running now (nothing outside a streamed test)."""
    current = _current.get()
    if current is not None:
        current.note(text)


def secret(*values: str) -> None:
    """Secrets the lines of the test running now must not show."""
    current = _current.get()
    if current is not None:
        current.secrets.update(v for v in values if v)


def _frame(event: str, data: Any) -> str:
    return f"event: {event}\ndata: {json.dumps(jsonable_encoder(data), separators=(',', ':'))}\n\n"


async def stream(work: Callable[[], Coroutine[Any, Any, Any]]) -> AsyncIterator[str]:
    """Run `work` with a log of its own and yield its lines as they come, then its result. The
    test is cancelled when the client goes away (the generator is closed)."""
    test_log = TestLog()
    context = contextvars.copy_context()
    context.run(_current.set, test_log)
    task = asyncio.create_task(work(), context=context)
    try:
        while not task.done():
            line = asyncio.ensure_future(test_log.lines.get())
            done, _ = await asyncio.wait(
                {line, task}, timeout=KEEPALIVE_S, return_when=asyncio.FIRST_COMPLETED
            )
            if line in done:
                yield _frame("log", line.result())
                continue
            line.cancel()
            if not done:
                yield ": keepalive\n\n"
        while not test_log.lines.empty():
            yield _frame("log", test_log.lines.get_nowait())
        try:
            result = task.result()
        except HTTPException as exc:
            yield _frame("failed", {"status": exc.status_code, "detail": exc.detail})
            return
        except Exception as exc:  # a bug: said the way a 500 would say it, the trace in the log
            log.exception("settings test failed")
            yield _frame(
                "failed",
                {"status": 500, "detail": f"The test failed unexpectedly ({type(exc).__name__})."},
            )
            return
        yield _frame("done", result)
    finally:
        task.cancel()


async def respond(request: Request, work: Callable[[], Coroutine[Any, Any, Any]]) -> Any:
    """The answer to a test request: `work`'s result, or its steps and result as events when the
    request accepts `text/event-stream`."""
    if "text/event-stream" not in request.headers.get("accept", ""):
        return await work()
    return StreamingResponse(stream(work), media_type="text/event-stream", headers=SSE_HEADERS)
