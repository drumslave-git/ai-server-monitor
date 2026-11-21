"""The context window a run is sized from, and where the number comes from.

Everything that depends on the size of the model's window (when a conversation is compacted, how
long one tool result may be, how much source data an explain turn gets) uses the one number this
module resolves, in this order:

1. `typed`: the model's own *Context size* in Settings. On Ollama the app applies it through the
   `<model>-asm` variant (see `variant.py`), so it is the real window there.
2. `loaded`: what the backend reports it has loaded (Ollama `/api/ps`, llama-server `/props`,
   see `modelinfo.read_loaded`).
3. `assumed`: nothing is known: `ASSUMED_WINDOW` (the harness's own default). It is never silent:
   the model-info answer says so (`context_source`), Settings shows it and the log names it.

A model that Ollama has not loaded yet has no read-back. `WindowResolver` therefore asks again
before each model request of a run until the answer is known (once the model has answered it is
loaded).
"""

from __future__ import annotations

import contextvars
import logging
from dataclasses import dataclass
from typing import Literal

import httpx
from pydantic_ai_harness.compaction import DEFAULT_CONTEXT_WINDOW

from ..agent.models import _is_ollama
from ..config import LLMSettings
from .modelinfo import read_loaded

log = logging.getLogger(__name__)

ASSUMED_WINDOW = DEFAULT_CONTEXT_WINDOW
"""Tokens assumed when neither the settings nor the backend say (200,000, the harness default)."""
CHARS_PER_TOKEN = 4
"""The harness's own estimate of characters per token (its compaction counts with it)."""
TOOL_RESULT_SHARE = 0.10
"""The share of the window one tool result may take; a longer one is cut in the middle."""

Source = Literal["typed", "loaded", "assumed"]


@dataclass(frozen=True)
class Window:
    tokens: int
    source: Source


def choose_window(cfg: LLMSettings, loaded: int | None) -> Window:
    """The window of a profile: its typed context size, else what the backend has loaded
    (`loaded`, from `read_loaded`), else the assumed one."""
    if cfg.context_size:
        return Window(cfg.context_size, "typed")
    if loaded:
        return Window(loaded, "loaded")
    return Window(ASSUMED_WINDOW, "assumed")


def result_chars(tokens: int) -> int:
    """The longest tool result, in characters, for a window of `tokens`."""
    return max(1, int(tokens * TOOL_RESULT_SHARE * CHARS_PER_TOKEN))


class WindowResolver:
    """The window of one run, found lazily and kept for the run.

    `cfg` None (a run without a model profile): always the assumed window, nothing is read.
    A typed context size is known at once. Otherwise `resolve` reads what the backend has
    loaded, at most one GET per call: on Ollama before every model request until the model is
    loaded and reports its context; on anything else once (those backends either answer when
    asked or never do)."""

    def __init__(
        self, cfg: LLMSettings | None = None, *, transport: httpx.AsyncBaseTransport | None = None
    ):
        self._cfg = cfg
        self._transport = transport
        self._window: Window | None = choose_window(cfg, None) if cfg and cfg.context_size else None
        self._asked = False
        self._said = False

    @property
    def current(self) -> Window:
        """The window as far as it is known now (assumed until a read answered)."""
        return self._window or Window(ASSUMED_WINDOW, "assumed")

    async def resolve(self) -> Window:
        """The window for the next model request."""
        cfg = self._cfg
        if (
            self._window is None
            and cfg is not None
            and cfg.configured
            and (not self._asked or _is_ollama(cfg.base_url))
        ):
            self._asked = True
            _, loaded = await read_loaded(cfg, transport=self._transport)
            if loaded:
                self._window = Window(loaded, "loaded")
        window = self.current
        if window.source == "assumed" and cfg is not None and not self._said:
            self._said = True
            log.warning(
                "context window of %s is unknown; compaction assumes %d tokens "
                "(set Context size in Settings)",
                cfg.model,
                window.tokens,
            )
        return window


_current: contextvars.ContextVar[WindowResolver | None] = contextvars.ContextVar(
    "asm_run_window", default=None
)
"""The window of the agent run this task belongs to (set by `runtime.run_agent`; the same way
the tracing scope is carried), so a tool such as `bash` sizes its output without being handed it."""


def use_run_window(resolver: WindowResolver) -> contextvars.Token[WindowResolver | None]:
    return _current.set(resolver)


def run_result_chars() -> int:
    """The longest tool result of the agent run this code runs in; the assumed window's outside
    a run."""
    resolver = _current.get()
    return result_chars(resolver.current.tokens if resolver else ASSUMED_WINDOW)
