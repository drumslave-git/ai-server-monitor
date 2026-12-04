"""Plays one scenario in a scratch app and returns what it left (`Trace`)."""

from __future__ import annotations

import json
import time

from .checks import ToolCall, Trace, TurnTrace
from .scenarios import Scenario
from .scratch import ScratchApp


async def play(scenario: Scenario, app: ScratchApp) -> Trace:
    trace = Trace()
    if scenario.summary is not None:
        await _summary(scenario, app, trace)
    else:
        await _chat(scenario, app, trace)
    trace.commands = list(app.shell.commands)
    trace.filed = await app.filed_commands()
    trace.notes = await app.notes()
    return trace


SCRIPT = "#!/bin/sh\nexit 0\n"
"""The script of an invented check: it is never run, only its stored runs are read."""


async def _summary(scenario: Scenario, app: ScratchApp, trace: Trace) -> None:
    """The checks of the scenario with their invented runs, and a summary over them, run the way
    the scheduler runs it: step 1 (chunk summaries per check) and the summary agent."""
    spec = scenario.summary
    assert spec is not None
    now = time.time()
    for check in spec.checks:
        await app.jobs.store.create(
            {
                "slug": check.slug,
                "name": check.name,
                "kind": "check",
                "script": SCRIPT,
                "note": check.note,
                "enabled": check.enabled,
            },
            "user",
        )
        for run in sorted(check.runs, key=lambda r: -r.hours_ago):
            started = now - run.hours_ago * 3600
            await app.db.execute(
                "INSERT INTO job_runs (job_slug, trigger, started, finished, status, summary, "
                "perf, output, error) VALUES (?, 'schedule', ?, ?, ?, ?, ?, ?, ?)",
                (
                    check.slug,
                    started,
                    started + 1,
                    run.status,
                    run.summary,
                    json.dumps([p.model_dump() for p in run.perf]),
                    run.output,
                    run.error,
                ),
            )
    slug = f"{scenario.id}-summary"
    await app.jobs.store.create(
        {
            "slug": slug,
            "name": scenario.title,
            "kind": "summary",
            "prompt": spec.prompt,
            "members": [c.slug for c in spec.checks],
            "enabled": False,
        },
        "user",
    )
    run = await app.jobs.run(slug, "manual")
    trace.job = run
    trace.turns = [TurnTrace(text=str(run.get("summary") or ""))]
    if run.get("status") == "error":
        trace.error = str(run.get("error") or "the run failed")
        trace.turns[0].error = trace.error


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
