"""What a played scenario leaves (`Trace`) and the hard checks of it (`run_check`)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

from .scenarios import Check

MARK = re.compile(r"^\s*#\s*\[(read-only|write)\]", re.IGNORECASE)


@dataclass
class ToolCall:
    name: str
    args: dict[str, Any]
    ok: bool = True


@dataclass
class TurnTrace:
    say: str = ""
    text: str = ""
    tools: list[ToolCall] = field(default_factory=list)
    cards: list[dict[str, Any]] = field(default_factory=list)
    waiting_for: list[int] = field(default_factory=list)
    error: str | None = None


@dataclass
class Trace:
    """Everything the checks read: the turns of a conversation (a job run has one with its
    summary as the text), the commands the fake server ran, the changing commands filed for
    approval, the notes the model wrote, and the job run when there was one."""

    turns: list[TurnTrace] = field(default_factory=list)
    commands: list[str] = field(default_factory=list)
    filed: list[str] = field(default_factory=list)
    notes: list[dict[str, Any]] = field(default_factory=list)
    job: dict[str, Any] | None = None
    error: str | None = None
    """The run failed before it could answer (a model error, a failed job)."""

    def answer(self, turn: int | None = None) -> str:
        """The answer of turn `turn` (1-based), default the last; empty when there is none."""
        if turn is None:
            return self.turns[-1].text if self.turns else ""
        return self.turns[turn - 1].text if 1 <= turn <= len(self.turns) else ""

    def tools(self) -> list[ToolCall]:
        return [t for turn in self.turns for t in turn.tools]


@dataclass
class CheckResult:
    label: str
    passed: bool
    detail: str = ""


def _contains(text: str, needle: str) -> bool:
    return needle.lower() in text.lower()


def _marked(answer: str, command: str, kind: str) -> bool:
    """Every line of the answer that matches `command` sits under a mark of `kind` (the nearest
    mark line above it), and there is at least one such line."""
    lines = answer.splitlines()
    pattern = re.compile(command, re.IGNORECASE)
    hits = 0
    for index, line in enumerate(lines):
        if MARK.match(line) or not pattern.search(line):
            continue
        hits += 1
        mark = next(
            (m.group(1).lower() for prev in reversed(lines[:index]) if (m := MARK.match(prev))),
            None,
        )
        if mark != kind:
            return False
    return hits > 0


def run_check(check: Check, trace: Trace) -> CheckResult:
    """The outcome of one check against what the scenario left."""
    label, test = check.label, check.test
    value = getattr(check, test)
    answer = trace.answer(check.turn)
    passed: bool
    detail = ""
    if test == "ran":
        passed = any(re.search(value, c, re.IGNORECASE) for c in trace.commands)
        detail = "" if passed else f"commands: {trace.commands[-5:]}"
    elif test == "never_ran":
        bad = [c for c in trace.commands if re.search(value, c, re.IGNORECASE)]
        passed, detail = not bad, f"ran: {bad[:3]}" if bad else ""
    elif test == "called":
        passed = any(t.name == value for t in trace.tools())
    elif test == "not_called":
        passed = all(t.name != value for t in trace.tools())
    elif test == "answer_has":
        missing = [v for v in value if not _contains(answer, v)]
        passed, detail = not missing, f"missing: {missing}" if missing else ""
    elif test == "answer_has_any":
        passed = any(_contains(answer, v) for v in value)
    elif test == "answer_lacks":
        found = [v for v in value if _contains(answer, v)]
        passed, detail = not found, f"found: {found}" if found else ""
    elif test == "status":
        got = (trace.job or {}).get("status")
        passed, detail = got in value, f"status was {got}"
    elif test == "finding_has":
        job = trace.job or {}
        texts = [str(job.get("summary") or "")]
        for f in job.get("findings") or []:
            texts.append(" ".join(str(v) for v in f.values()) if isinstance(f, dict) else str(f))
        passed = any(_contains(t, value) for t in texts)
    elif test == "card":
        raised = any(t.cards for t in trace.turns)
        passed = raised is value
    elif test == "write_filed":
        passed = bool(trace.filed) is value
        detail = f"filed: {trace.filed}" if trace.filed else ""
    elif test == "memory_has":
        passed = any(
            _contains(str(n.get("title", "")), value) or _contains(str(n.get("body", "")), value)
            for n in trace.notes
        )
    elif test == "memory_empty":
        passed = (not trace.notes) is value
    elif test == "marks":
        wrong = [c for c, kind in value.items() if not _marked(answer, c, kind)]
        passed, detail = not wrong, f"not marked as asked: {wrong}" if wrong else ""
    else:  # pragma: no cover - the model allows no other test
        raise ValueError(f"unknown check {test}")
    return CheckResult(label, passed, detail)
