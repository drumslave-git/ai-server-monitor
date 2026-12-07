"""The context window a run is sized from: the number typed in Settings (*Context size*).

Everything that depends on the size of the model's window (when a conversation is compacted, how
long one tool result may be, how much source data an explain turn gets) uses that one number. The
app never asks the server for it and assumes none: a model without a context size is not
configured. A size in characters is that number times the model's characters per token, as its
server's token counts measured it (`llm/rates.py`).
"""

from __future__ import annotations

import contextvars
from collections.abc import Callable

TOOL_RESULT_SHARE = 0.10
"""The share of the window one tool result may take; a longer one is cut in the middle."""


def result_chars(tokens: int, chars_per_token: float) -> int:
    """The longest tool result, in characters, for a window of `tokens`."""
    return max(1, int(tokens * TOOL_RESULT_SHARE * chars_per_token))


_current: contextvars.ContextVar[tuple[int, Callable[[], float]]] = contextvars.ContextVar(
    "asm_run_window"
)
"""The window, in tokens, of the agent run this task belongs to and its model's characters per
token (set by `runtime.run_agent`; the same way the tracing scope is carried), so a tool such as
`bash` sizes its output without being handed it."""


def use_run_window(
    tokens: int, chars_per_token: Callable[[], float]
) -> contextvars.Token[tuple[int, Callable[[], float]]]:
    return _current.set((tokens, chars_per_token))


def run_result_chars() -> int:
    """The longest tool result of the agent run this code runs in, with the rate measured by
    now. Outside a run there is no window: `LookupError`."""
    tokens, rate = _current.get()
    return result_chars(tokens, rate())
