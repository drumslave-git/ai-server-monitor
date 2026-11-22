"""The benchmark lock: while a benchmark runs, nothing else uses the models.

A run takes the lock (`acquire`): the automation switch is turned on (scheduled queues, jobs
in no summary and every other scheduled run stop; see `AppContext.pause_automation`), the
emergency stop is turned on (it cancels what runs and refuses everything else; the benchmark's
own runs are in scratch apps with a stop of their own, so it never holds them back), and
manual job runs, web chat and Telegram chat are refused with `BenchmarkRunning` until it is
released. The state of both switches from before is kept in the database next to the lock, so
`release` puts them back exactly (a stop the owner had set stays on), also when the process
died meanwhile: `recover` does that at the next start (before the scheduler is built).
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..automation import EMERGENCY_KEY, AutomationState, EmergencyState
from ..automation import KV_KEY as AUTOMATION_KEY

if TYPE_CHECKING:
    from ..context import AppContext

log = logging.getLogger(__name__)

KV_KEY = "benchmark.lock"
BY = "benchmark"
"""`AutomationState.by` while a benchmark holds the switch."""
MESSAGE = "A benchmark is running: the models are in use until it ends (Benchmarks page)."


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
    previous_emergency: EmergencyState | None = None
    """The emergency stop as it was then (None: a lock stored before the run turned it on, whose
    stop is left as it is)."""

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "run_id": self.run_id,
            "since": self.since,
            "previous": self.previous.to_dict(),
        }
        if self.previous_emergency is not None:
            out["previous_emergency"] = self.previous_emergency.to_dict()
        return out

    @classmethod
    def from_stored(cls, raw: Any) -> LockState | None:
        if not isinstance(raw, dict) or not isinstance(raw.get("run_id"), int):
            return None
        since = raw.get("since")
        return cls(
            run_id=raw["run_id"],
            since=float(since) if isinstance(since, (int, float)) else time.time(),
            previous=AutomationState.from_stored(raw.get("previous")),
            previous_emergency=(
                EmergencyState.from_stored(raw["previous_emergency"])
                if "previous_emergency" in raw
                else None
            ),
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
            raise BenchmarkRunning

    def to_dict(self) -> dict[str, Any]:
        state = self.state
        return {
            "active": state is not None,
            "run_id": state.run_id if state else None,
            "since": state.since if state else None,
        }

    async def acquire(self, run_id: int) -> None:
        """Take the lock: store it with the current switches, then turn both on."""
        self.guard()
        app = self.app
        previous = AutomationState.from_stored(app.automation.to_dict())
        state = LockState(
            run_id,
            time.time(),
            previous,
            EmergencyState.from_stored(app.emergency.to_dict()),
        )
        # Stored before anything changes: a crash from here on is undone by `recover`.
        await app.db.kv_set(KV_KEY, state.to_dict())
        self.state = state
        try:
            await app.pause_automation(BY)
            await app.engage_emergency(BY)
        except BaseException:
            self.state = None
            await self._restore(state)
            raise
        app.events.publish("benchmark.lock", self.to_dict())

    async def release(self) -> None:
        """Put the switches back as they were and free the lock. Idempotent."""
        state, self.state = self.state, None
        if state is None:
            return
        await self._restore(state)
        self.app.events.publish("benchmark.lock", self.to_dict())

    async def recover(self) -> int | None:
        """At start, before the scheduler is built: a lock left in the database means the
        process died during a run. Puts the switches back as they were and returns that run's
        id."""
        state = LockState.from_stored(await self.app.db.kv_get(KV_KEY))
        if state is None:
            return None
        log.warning(
            "benchmark run %s was interrupted by the last stop: restoring the switches",
            state.run_id,
        )
        app = self.app
        app.automation = state.previous
        await app.db.kv_set(AUTOMATION_KEY, state.previous.to_dict())
        if state.previous_emergency is not None:
            app.emergency = state.previous_emergency
            await app.db.kv_set(EMERGENCY_KEY, state.previous_emergency.to_dict())
        await app.db.kv_set(KV_KEY, None)
        return state.run_id

    async def _restore(self, state: LockState) -> None:
        app = self.app
        if state.previous.paused:
            app.automation = state.previous
            await app.db.kv_set(AUTOMATION_KEY, state.previous.to_dict())
            app.schedule.pause()
            app.events.publish("automation.changed", await app.automation_status())
        else:
            await app.resume_automation(BY)
        if state.previous_emergency is not None and not state.previous_emergency.active:
            await app.release_emergency(BY)
        await app.db.kv_set(KV_KEY, None)
