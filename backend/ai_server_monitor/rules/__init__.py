"""Rules: "if this, then that" on a check's runs.

A rule belongs to one check. After every stored run of that check (scheduled, "run now" or
started by the LLM; an editor test run is not stored and fires nothing) its conditions are
tested against that run, all of them together (AND), without an LLM. When they hold, its
actions run at once, in order: a Telegram message, pausing or resuming the LLM, a command on
the host, or a call of an MCP tool. The last two go through the action service like any
action (policy, check, dry run, the action lock, the audit row), without an approval card.
"""

from .engine import RuleEngine
from .schemas import RuleError

__all__ = ["RuleEngine", "RuleError"]
