"""Plays one scenario in a scratch app and returns what it left (`Trace`)."""

from __future__ import annotations

from .checks import ToolCall, Trace, TurnTrace
from .scenarios import Scenario
from .scratch import ScratchApp


async def play(scenario: Scenario, app: ScratchApp) -> Trace:
    trace = Trace()
    await _chat(scenario, app, trace)
    trace.commands = list(app.shell.commands)
    trace.filed = await app.filed_commands()
    trace.notes = await app.notes()
    return trace


async def _chat(scenario: Scenario, app: ScratchApp, trace: Trace) -> None:
    session_id: str | None = None
    for turn in scenario.turns:
        mine = TurnTrace(say=turn.say)
        if turn.new_session:
            session_id = None
        trace.turns.append(mine)
        async for event in app.chat.run(turn.say, session_id, channel="web"):
            kind = event["type"]
            if kind == "session":
                session_id = event["session_id"]
            elif kind == "tool_call":
                mine.tools.append(ToolCall(event["name"], dict(event["args"])))
            elif kind == "tool_result":
                for call in reversed(mine.tools):
                    if call.name == event["name"]:
                        call.ok = bool(event["ok"])
                        break
            elif kind == "card":
                mine.cards.append(event["card"])
            elif kind == "done":
                mine.text = event["text"]
                mine.waiting_for = list(event.get("waiting_for") or [])
            elif kind == "error":
                mine.error = event["message"]
        if mine.error:
            trace.error = trace.error or mine.error
            break
