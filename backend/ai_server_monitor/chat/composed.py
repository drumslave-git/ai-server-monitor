"""The first message of a chat the app starts for the owner (Explain, Write with AI, Fix with
AI): composed on the server from stored data, shown as a short label, and named at once."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, tzinfo
from typing import Any, Literal


@dataclass
class Composed:
    key: Literal["explain", "author"]
    """The key of `meta` on the stored first message (and of the `session` event)."""
    label: str
    """The short first message shown in the chat; the LLM title is made from it."""
    prompt: str
    """The whole first message the model gets: source data and the request."""
    title: str
    """The conversation's name from the start, until the LLM names it after the first
    answer (`opening_title`)."""
    meta: dict[str, Any] = field(default_factory=dict)
    require_look: bool = False
    """The answer must follow a look at the host (`LookFirst`)."""


def opening_title(subject: str, what: str, zone: tzinfo) -> str:
    """'Storage: usage Explanation 2026-12-06 14:05': the subject, what the chat is for and
    when it started, in the host's time zone."""
    return f"{subject} {what} {datetime.now(zone).strftime('%Y-%m-%d %H:%M')}"
