"""The context window a run is sized from: the number typed in Settings (*Context size*).

Everything that depends on the size of the model's window (when a conversation is compacted, when
a tool result is kept whole and how long its preview is, how much source data an explain turn
gets) uses that one number. The app never asks the server for it and assumes none: a model
without a context size is not configured. A size in characters is that number times the model's
characters per token, as its server's token counts measured it (`llm/rates.py`).
"""

from __future__ import annotations

TOOL_RESULT_SHARE = 0.10
"""The share of the window one tool result may take, and the size of the preview the model gets
of a longer one (which is kept whole, `agent/kept.py`)."""


def result_chars(tokens: int, chars_per_token: float) -> int:
    """The longest tool result the model gets whole (and the size of a preview), in characters,
    for a window of `tokens`."""
    return max(1, int(tokens * TOOL_RESULT_SHARE * chars_per_token))
