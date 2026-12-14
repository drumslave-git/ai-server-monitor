"""The benchmark lock: one run at a time, and while a run that pauses goes, the LLM is paused.

A run takes the lock (`acquire`); a second run is refused with `BenchmarkRunning` until it ends.
A run pauses the app when one of its servers has "pause the app during benchmarks" on (your own
GPU servers; cloud APIs do not need it): then the "pause LLM" switch is turned on (scheduled
summaries do not start, the ones in flight are cancelled; see `AppContext.pause_llm`) and turning
it off is refused with `BenchmarkRunning` until the run ends. Nothing else is held back: chat,
manual runs and the Telegram bot keep working. The switch as it was before is kept in the database
next to the lock, so `release` puts it back exactly (a pause the owner had set stays on), also
when the process died meanwhile: `recover` does that at the next start. A pause someone asks
for during the run (`keep_paused`: a rule's) replaces the stored state, so it stays. A run that
does not pause leaves the switch alone: the owner can turn it on and off while that run goes.
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..automation import KV_KEY as AUTOMATION_KEY
from ..automation import AutomationState

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

KV_KEY = "benchmark.lock"
BY = "benchmark"
"""`AutomationState.by` while a benchmark holds the switch."""
MESSAGE = "A benchmark is running: the LLM stays paused until it ends (Benchmarks page)."
RUNNING = "A benchmark is running: one runs at a time (Benchmarks page)."
"""What is refused while a run that does not pause the app goes."""


class BenchmarkRunning(RuntimeError):
    """Raised by whatever the lock holds back."""

    def __init__(self, message: str = MESSAGE):
        super().__init__(message)


@dataclass
class LockState:
    run_id: int
    since: float
    previous: AutomationState
    """The switch as it was when the benchmark started."""
    pauses: bool = True
    """Whether the run paused the app (a lock stored before 0.22.0 always did)."""

    def to_dict(self) -> dict[str, Any]:
        return {
            "run_id": self.run_id,
            "since": self.since,
            "previous": self.previous.to_dict(),
            "pauses": self.pauses,
        }

    @classmethod
    def from_stored(cls, raw: Any) -> LockState | None:
        if not isinstance(raw, dict) or not isinstance(raw.get("run_id"), int):
            return None
        since = raw.get("since")
        return cls(
            run_id=raw["run_id"],
            since=float(since) if isinstance(since, (int, float)) else time.time(),
            previous=AutomationState.from_stored(raw.get("previous")),
            pauses=raw.get("pauses") is not False,
        )


class BenchmarkLock:
    def __init__(self, app: AppContext):
        self.app = app
        self.state: LockState | None = None

    @property
    def active(self) -> bool:
        return self.state is not None

    def guard(self) -> None:
        """Raise `BenchmarkRunning` while a benchmark holds the lock."""
        if self.state is not None:
            raise BenchmarkRunning(MESSAGE if self.state.pauses else RUNNING)

    def guard_resume(self) -> None:
        """Raise `BenchmarkRunning` while a benchmark that paused the app holds the lock."""
        if self.state is not None and self.state.pauses:
            raise BenchmarkRunning

    def to_dict(self) -> dict[str, Any]:
        state = self.state
        return {
            "active": state is not None,
            "run_id": state.run_id if state else None,
            "since": state.since if state else None,
            "pauses": state.pauses if state else False,
        }

    async def acquire(self, run_id: int, *, pause: bool = True) -> None:
        """Take the lock: store it with the current switch, then pause the LLM when `pause`."""
        self.guard()
        app = self.app
        previous = AutomationState(**app.automation.to_dict())
        state = LockState(run_id, time.time(), previous, pauses=pause)
        # Stored before anything changes: a crash from here on is undone by `recover`.
        await app.db.kv_set(KV_KEY, state.to_dict())
        self.state = state
        if pause:
            try:
                await app.pause_llm(BY)
            except BaseException:
                self.state = None
                await self._restore(state)
                raise
        else:
            app.events.publish("automation.changed", app.automation_status())
        app.events.publish("benchmark.lock", self.to_dict())

    async def keep_paused(self, by: str) -> bool:
        """Someone (a rule) asked for the pause while a run that pauses the app holds the lock:
        the switch is on because of the run, so the release would put back "not paused" and the
        asked pause would be lost. The stored previous state becomes that pause (by `by`), so the
        release keeps the switch on. True when it changed; False when no such run holds the lock
        or the switch was on before it."""
        state = self.state
        if state is None or not state.pauses or state.previous.paused:
            return False
        state.previous = AutomationState(paused=True, since=time.time(), by=by)
        await self.app.db.kv_set(KV_KEY, state.to_dict())
        return True

    async def release(self) -> None:
        """Put the switch back as it was (when the run paused) and free the lock. Idempotent."""
        state, self.state = self.state, None
        if state is None:
            return
        await self._restore(state)
        app = self.app
        app.events.publish("benchmark.lock", self.to_dict())
        if not state.pauses:
            # the sidebar shows the lock with the switch
            app.events.publish("automation.changed", app.automation_status())

    async def recover(self) -> int | None:
        """At start: a lock left in the database means the process died during a run. Puts the
        switch back as it was (when the run paused) and returns that run's id."""
        state = LockState.from_stored(await self.app.db.kv_get(KV_KEY))
        if state is None:
            return None
        log.warning("benchmark run %s was interrupted by the last stop", state.run_id)
        app = self.app
        if state.pauses:
            log.warning("restoring the pause switch as it was before run %s", state.run_id)
            app.automation = state.previous
            await app.db.kv_set(AUTOMATION_KEY, state.previous.to_dict())
        await app.db.kv_set(KV_KEY, None)
        return state.run_id

    async def _restore(self, state: LockState) -> None:
        app = self.app
        if not state.pauses:
            await app.db.kv_set(KV_KEY, None)
            return
        if state.previous.paused:
            app.automation = state.previous
            await app.db.kv_set(AUTOMATION_KEY, state.previous.to_dict())
            app.events.publish("automation.changed", app.automation_status())
        else:
            await app.resume_llm(BY)
        await app.db.kv_set(KV_KEY, None)
