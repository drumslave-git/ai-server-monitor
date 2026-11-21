"""The emergency stop: what it refuses and how the one gate reads.

`AppContext.guard()` is the single gate: every place that starts something with a model or a
command calls it, and it raises `EmergencyStopped` while the stop is on, `BenchmarkRunning`
while a benchmark holds the models. `REFUSED` is what a caller that answers instead of failing
catches (the chat engine, the Telegram bot); the HTTP layer turns either into a 409.
"""

from __future__ import annotations

from .benchmarks.lock import BenchmarkRunning

MESSAGE = (
    "Emergency stop is on: nothing runs until it is released (the Release button in the web "
    "app, or /release in Telegram)."
)
TELEGRAM_LINE = "Emergency stop is on: nothing runs. Send /release to release it."
CANCELLED = "emergency stop"
"""The reason the runs and turns it cancels are stored with."""


class EmergencyStopped(RuntimeError):
    """Raised by whatever the emergency stop holds back."""

    def __init__(self, message: str = MESSAGE):
        super().__init__(message)


REFUSED = (BenchmarkRunning, EmergencyStopped)
