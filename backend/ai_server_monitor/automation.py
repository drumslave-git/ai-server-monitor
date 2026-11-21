"""The global "pause automation" switch.

While it is on, the monitor does nothing nobody asked for: every scheduled job (the LLM jobs,
approval sweeps, pruning) is held back and the scheduled LLM runs in flight are cancelled
(stored as error). What a person starts keeps working: chat, "run now", the Settings test
buttons, approving or rejecting and the Telegram bot. The point is a quiet host and a quiet
LLM.

The state is stored in the database (kv), so a restart while paused stays paused.
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from typing import Any

KV_KEY = "automation.pause"
EMERGENCY_KEY = "emergency.stop"


@dataclass
class AutomationState:
    paused: bool = False
    since: float | None = None
    by: str | None = None
    """Who paused it: "ui", "api" or "telegram"."""

    def to_dict(self) -> dict[str, Any]:
        return {"paused": self.paused, "since": self.since, "by": self.by}

    @classmethod
    def from_stored(cls, raw: Any) -> AutomationState:
        if not isinstance(raw, dict) or not raw.get("paused"):
            return cls()
        since = raw.get("since")
        by = raw.get("by")
        return cls(
            paused=True,
            since=float(since) if isinstance(since, (int, float)) else time.time(),
            by=by if isinstance(by, str) else None,
        )


@dataclass
class EmergencyState:
    """The emergency stop: a second switch, independent of the pause switch. While it is on,
    nothing runs, by itself or on request (scheduled and manual runs, chat on the web and in
    Telegram, approvals); everything in progress was cancelled when it was engaged. Stored in
    the database (kv), so a restart while stopped stays stopped."""

    active: bool = False
    since: float | None = None
    by: str | None = None
    """Who engaged it: "ui", "api" or "telegram"."""

    def to_dict(self) -> dict[str, Any]:
        return {"active": self.active, "since": self.since, "by": self.by}

    @classmethod
    def from_stored(cls, raw: Any) -> EmergencyState:
        if not isinstance(raw, dict) or not raw.get("active"):
            return cls()
        since = raw.get("since")
        by = raw.get("by")
        return cls(
            active=True,
            since=float(since) if isinstance(since, (int, float)) else time.time(),
            by=by if isinstance(by, str) else None,
        )
