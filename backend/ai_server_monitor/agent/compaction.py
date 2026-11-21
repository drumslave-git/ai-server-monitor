"""Compaction of a run's conversation instead of cutting it: the harness's `TieredCompaction`
sized from the model's real window (`llm/window.py`).

Before each model request, when the conversation would fill more than `TARGET_FRACTION` of the
window, old tool results are cleared first (no model call) and, if that is not enough, the older
messages are replaced by a summary the worker model writes. Token counts anchor on the usage the
backend reported for the last answer; only what came after is estimated (about 4 characters per
token). The stored conversation is not changed: the summary lives only in the run (see the README).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from pydantic_ai.capabilities import AbstractCapability
from pydantic_ai.models import Model, ModelRequestContext
from pydantic_ai.tools import RunContext
from pydantic_ai_harness.compaction import ClearToolResults, SummarizingCompaction, TieredCompaction

from ..llm.window import WindowResolver

TARGET_FRACTION = 0.85
"""Compaction starts when the conversation would take more than this share of the window, and
compacts down to it. The rest is room for the answer (reasoning included) and the tools."""


@dataclass
class WindowCompaction(TieredCompaction[Any]):
    """`TieredCompaction` whose window is resolved before each model request (`resolver`): the
    harness takes one fixed number, and on Ollama a model that is not loaded yet has none."""

    resolver: WindowResolver = field(default_factory=WindowResolver, kw_only=True)

    async def before_model_request(
        self, ctx: RunContext[Any], request_context: ModelRequestContext
    ) -> ModelRequestContext:
        self.context_window = (await self.resolver.resolve()).tokens
        return await super().before_model_request(ctx, request_context)


def compaction(resolver: WindowResolver, summarizer: Model) -> AbstractCapability[Any]:
    """The compaction capability of a run: clear old tool results, then summarise with
    `summarizer` (the worker model)."""
    return WindowCompaction(
        tiers=[ClearToolResults(), SummarizingCompaction(model=summarizer)],
        target_fraction=TARGET_FRACTION,
        resolver=resolver,
    )
