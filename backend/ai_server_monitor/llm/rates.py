"""How many characters one token of a model holds, measured from the token counts its server
reports.

Every chat completion whose prompt the server counted (`usage.prompt_tokens` in its answer) is
measured: the characters of its messages and tool definitions per prompt token. A model keeps
the densest rate measured (the fewest characters per token), because a size computed from it
must fit the window: a chunk of check runs, one tool result, the source data of an explain.
Calls made for one check's summary chunks are also kept for that check, since how dense a text
is depends on what it is (digits and units in check output take more tokens than prose).

The rates live in the table `token_rates` (model, scope); they are measured whether or not the
LLM trace is on. A model or check the server has counted nothing of yet gets `START`.
"""

from __future__ import annotations

import contextlib
import json
import time
from collections.abc import Iterator
from contextvars import ContextVar
from typing import Any

from ..db import Database

START = 1.0
"""Characters per token before the server has counted anything: a tokenizer that works on
bytes never makes more than one token of one byte, so a text of ASCII characters takes at most
one token per character."""

_scope: ContextVar[str] = ContextVar("asm_rate_scope", default="")


@contextlib.contextmanager
def counted_for(scope: str) -> Iterator[None]:
    """The model calls made inside are measured for `scope` (a check's slug) too."""
    token = _scope.set(scope)
    try:
        yield
    finally:
        _scope.reset(token)


def current_scope() -> str:
    return _scope.get()


def prompt_chars(payload: dict[str, Any]) -> int | None:
    """The characters of a chat completion request that the model reads as text: the content of
    its messages, the tool calls in them (name and arguments), their reasoning, and the tool
    definitions as JSON. None when a message holds anything but text (an image): its tokens are
    not characters."""
    total = 0
    messages = payload.get("messages")
    for message in messages if isinstance(messages, list) else []:
        if not isinstance(message, dict):
            continue
        content = message.get("content")
        if isinstance(content, str):
            total += len(content)
        elif isinstance(content, list):
            for part in content:
                if not isinstance(part, dict) or part.get("type") != "text":
                    return None
                total += len(str(part.get("text") or ""))
        for key in ("reasoning_content", "reasoning"):
            if isinstance(message.get(key), str):
                total += len(message[key])
        calls = message.get("tool_calls")
        for call in calls if isinstance(calls, list) else []:
            function = call.get("function") if isinstance(call, dict) else None
            if isinstance(function, dict):
                total += len(str(function.get("name") or ""))
                total += len(str(function.get("arguments") or ""))
    tools = payload.get("tools")
    if isinstance(tools, list) and tools:
        total += len(json.dumps(tools, ensure_ascii=False))
    return total


class TokenRates:
    """The densest characters-per-token rate measured for each model (scope "") and for each
    check's summary chunks of it (scope: the check's slug)."""

    def __init__(self, db: Database):
        self._db = db
        self._rates: dict[tuple[str, str], tuple[int, int]] = {}

    async def load(self) -> None:
        rows = await self._db.fetchall("SELECT model, scope, chars, tokens FROM token_rates")
        self._rates = {(r["model"], r["scope"]): (r["chars"], r["tokens"]) for r in rows}

    def rate(self, model: str, scope: str = "") -> float:
        """Characters per token of `model` (in `scope`); `START` when nothing was counted."""
        found = self._rates.get((model, scope))
        return found[0] / found[1] if found else START

    def observe(self, model: str, scope: str, chars: int, tokens: int) -> bool:
        """Take a call of `chars` characters the server counted as `tokens`; True when it is
        denser than the rate kept so far (and replaces it: `save` stores it)."""
        if chars <= 0 or tokens <= 0:
            return False
        kept = self._rates.get((model, scope))
        if kept is not None and chars * kept[1] >= kept[0] * tokens:
            return False
        self._rates[(model, scope)] = (chars, tokens)
        return True

    async def save(self, model: str, scope: str) -> None:
        chars, tokens = self._rates[(model, scope)]
        await self._db.execute(
            "INSERT INTO token_rates (model, scope, chars, tokens, updated) "
            "VALUES (?, ?, ?, ?, ?) ON CONFLICT (model, scope) DO UPDATE SET "
            "chars = excluded.chars, tokens = excluded.tokens, updated = excluded.updated",
            (model, scope, chars, tokens, time.time()),
        )


def model_rate(model: Any) -> float:
    """The rate of a model the hub built (`ModelHub._build` gives it `token_rate`); `START` for
    any other model (a test's function model)."""
    rate = getattr(model, "token_rate", None)
    return rate() if callable(rate) else START
