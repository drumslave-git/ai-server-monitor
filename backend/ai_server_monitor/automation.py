"""The "pause LLM" switch.

While it is on, the LLM is not used by itself: scheduled summaries do not start and the
scheduled summaries in flight are cancelled (stored as error). Checks are scripts, so they keep
running on their schedule, and so do the housekeeping jobs and the approved actions waiting in
the queue. What the owner starts keeps working: chat, Explain, "run now", asking the LLM to
write a script, the Telegram bot. A summary whose time passed meanwhile is not caught up: it
runs at its next scheduled time, and its period covers the gap.

A benchmark run turns it on and refuses turning it off until the run ends (benchmarks/lock.py).

The state is stored in the database (kv), so a restart while paused stays paused.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

KV_KEY = "automation.pause"
EMERGENCY_KEY = "emergency.stop"
"""Where the emergency stop of 0.17 and before was stored: read once at start
(`AppContext.start`) and folded into the switch."""
CANCELLED = "LLM paused"
"""The reason the scheduled summaries the switch cancels are stored with."""


@dataclass
class AutomationState:
    paused: bool = False
    since: float | None = None
    by: str | None = None
    """Who paused it: "ui", "telegram", "benchmark" or "rule: <name>" (rules/engine.py)."""

    def to_dict(self) -> dict[str, Any]:
        return {"paused": self.paused, "since": self.since, "by": self.by}

    @classmethod
    def from_stored(cls, raw: Any, flag: str = "paused") -> AutomationState:
        """`flag`: the key that says it is on ("active" in a stored emergency stop)."""
        if not isinstance(raw, dict) or not raw.get(flag):
            return cls()
        since = raw.get("since")
        by = raw.get("by")
        return cls(
            paused=True,
            since=float(since) if isinstance(since, (int, float)) else time.time(),
            by=by if isinstance(by, str) else None,
        )
