"""The context window a run is sized from: the number typed in Settings (*Context size*).

Everything that depends on the size of the model's window (when a conversation is compacted, when
a tool result is kept whole and how long its preview is, how much source data an explain turn
gets) uses that one number. The app never asks the server for it and assumes none: a model
without a context size is not configured. A size in characters is that number times the model's
characters per token, as its server's token counts measured it (`llm/rates.py`).

A server can have a smaller window than the one typed. When it refuses a request as too long and
says so in the error (`Overflow`), that real limit is kept for the model (`WindowLimits`) and the
window sizes are taken from the smaller of the two, from then on and until the service restarts.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

TOOL_RESULT_SHARE = 0.10
"""The share of the window one tool result may take, and the size of the preview the model gets
of a longer one (which is kept whole, `agent/kept.py`)."""


def result_chars(tokens: int, chars_per_token: float) -> int:
    """The longest tool result the model gets whole (and the size of a preview), in characters,
    for a window of `tokens`."""
    return max(1, int(tokens * TOOL_RESULT_SHARE * chars_per_token))


@dataclass(frozen=True)
class Overflow:
    """What a server said when it refused a request as longer than its context window."""

    limit: int
    """The window of the model on the server, in tokens."""
    prompt_tokens: int | None
    """The tokens the server counted in the request (None when it did not say)."""


_LIMIT = re.compile(r"maximum context length is (\d+) tokens", re.I)
_PROMPT = re.compile(r"contains (\d+) input tokens|\((\d+) in the messages", re.I)
_N_CTX = re.compile(r'"n_ctx"\s*:\s*(\d+)')
_N_PROMPT = re.compile(r'"n_prompt_tokens"\s*:\s*(\d+)')


def parse_overflow(error: str | None) -> Overflow | None:
    """The numbers in a "request longer than the context window" error: vLLM (`maximum context
    length is N tokens ... your prompt contains M input tokens`, or `(M in the messages, ...)`)
    and llama.cpp (`n_ctx`, `n_prompt_tokens`). None for any other error."""
    text = error or ""
    found = _LIMIT.search(text)
    if found:
        prompt = _PROMPT.search(text)
        count = (prompt.group(1) or prompt.group(2)) if prompt else None
        return Overflow(int(found.group(1)), int(count) if count else None)
    found = _N_CTX.search(text)
    if found:
        prompt = _N_PROMPT.search(text)
        return Overflow(int(found.group(1)), int(prompt.group(1)) if prompt else None)
    return None


class WindowLimits:
    """The smallest window each model was found to have, from the errors of its server."""

    def __init__(self) -> None:
        self._limits: dict[str, int] = {}

    def observe(self, model: str, limit: int) -> None:
        if limit > 0:
            self._limits[model] = min(limit, self._limits.get(model, limit))

    def window(self, model: str, typed: int) -> int:
        """The window to size from: the one typed in Settings, or the server's when smaller."""
        return min(typed, self._limits.get(model, typed))
