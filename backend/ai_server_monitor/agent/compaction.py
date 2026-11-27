"""Compaction of a run's conversation instead of cutting it: the harness's `TieredCompaction`
sized from the model's typed context size (`llm/window.py`).

Before each model request, when the conversation would fill more than `TARGET_FRACTION` of the
window, old tool results are cleared first (no model call) and, if that is not enough, the older
messages are replaced by a summary the worker model writes. Token counts anchor on the usage the
backend reported for the last answer; only what came after is estimated (about 4 characters per
token). The stored conversation is not changed: the summary lives only in the run (see the README).
"""

from __future__ import annotations

from typing import Any

from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.models import Model
from pydantic_ai_harness.compaction import ClearToolResults, SummarizingCompaction, TieredCompaction

TARGET_FRACTION = 0.85
"""Compaction starts when the conversation would take more than this share of the window, and
compacts down to it. The rest is room for the answer (reasoning included) and the tools."""


def compaction(window: int, summarizer: Model) -> AbstractCapability[Any]:
    """The compaction capability of a run: clear old tool results, then summarise with
    `summarizer` (the worker model). `window` is the model's typed context size."""
    return TieredCompaction(
        tiers=[ClearToolResults(), SummarizingCompaction(model=summarizer)],
        target_fraction=TARGET_FRACTION,
        context_window=window,
    )
