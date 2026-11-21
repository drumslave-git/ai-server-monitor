"""Plays one scenario in a scratch app and returns what it left (`Trace`)."""

from __future__ import annotations

from .checks import ToolCall, Trace, TurnTrace
from .scenarios import Scenario
from .scratch import ScratchApp


async def play(scenario: Scenario, app: ScratchApp) -> Trace:
    trace = Trace()
    if scenario.job is not None:
        await _job(scenario, app, trace)
    elif scenario.summary is not None:
        await _summary(scenario, app, trace)
    else:
        await _chat(scenario, app, trace)
    trace.commands = list(app.shell.commands)
    trace.filed = await app.filed_commands()
    trace.notes = await app.notes()
    return trace


async def _create(app: ScratchApp, slug: str, name: str, prompt: str, **extra: object) -> None:
    """A job of the scenario: switched off (nothing schedules it) unless the queue needs it."""
    await app.jobs.store.create(
        {"slug": slug, "name": name, "prompt": prompt, "enabled": False, **extra}, "user"
    )


def _finished(trace: Trace, run: dict) -> None:  # type: ignore[type-arg]
    trace.job = run
    trace.turns = [TurnTrace(text=str(run.get("summary") or ""))]
    if run.get("status") == "error":
        trace.error = str(run.get("error") or "the run failed")
        trace.turns[0].error = trace.error


async def _job(scenario: Scenario, app: ScratchApp, trace: Trace) -> None:
    spec = scenario.job
    assert spec is not None
    await _create(app, spec.slug, spec.name or spec.slug, spec.prompt)
    _finished(trace, await app.jobs.run(spec.slug, "manual"))


async def _summary(scenario: Scenario, app: ScratchApp, trace: Trace) -> None:
    spec = scenario.summary
    assert spec is not None
    for job in spec.jobs:
        await _create(app, job.slug, job.name or job.slug, job.prompt, enabled=True)
    await _create(
        app,
        f"{scenario.id}-summary",
        scenario.title,
        spec.prompt,
        kind="summary",
        members=[j.slug for j in spec.jobs],
    )
    _finished(trace, await app.jobs.run(f"{scenario.id}-summary", "manual"))


async def _chat(scenario: Scenario, app: ScratchApp, trace: Trace) -> None:
    session_id: str | None = None
    for turn in scenario.turns or []:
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
