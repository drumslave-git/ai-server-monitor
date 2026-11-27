"""The context window a run is sized from: the number typed in Settings (*Context size*).

Everything that depends on the size of the model's window (when a conversation is compacted, how
long one tool result may be, how much source data an explain turn gets) uses that one number. The
app never asks the server for it and assumes none: a model without a context size is not
configured.
"""

from __future__ import annotations

import contextvars

CHARS_PER_TOKEN = 4
"""The harness's own estimate of characters per token (its compaction counts with it)."""
TOOL_RESULT_SHARE = 0.10
"""The share of the window one tool result may take; a longer one is cut in the middle."""


def result_chars(tokens: int) -> int:
    """The longest tool result, in characters, for a window of `tokens`."""
    return max(1, int(tokens * TOOL_RESULT_SHARE * CHARS_PER_TOKEN))


_current: contextvars.ContextVar[int] = contextvars.ContextVar("asm_run_window")
"""The window, in tokens, of the agent run this task belongs to (set by `runtime.run_agent`; the
same way the tracing scope is carried), so a tool such as `bash` sizes its output without being
handed it."""


def use_run_window(tokens: int) -> contextvars.Token[int]:
    return _current.set(tokens)


def run_result_chars() -> int:
    """The longest tool result of the agent run this code runs in. Outside a run there is no
    window: `LookupError`."""
    return result_chars(_current.get())
