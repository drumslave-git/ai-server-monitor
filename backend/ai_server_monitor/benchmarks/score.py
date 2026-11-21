"""From what a model did to numbers and a verdict. Pure functions, no I/O.

- A scenario's score (0-100) is the mean of its results: each hard check counts 1 or 0, the
  judge's rating of a dialog (0-1) counts as one more.
- A category's score is the mean of its scenarios' scores.
- A model fits a role when every category the role needs reaches the pass score. `ROLES` is the
  table; the Benchmarks page shows it.
- Speed is measured from the model's own requests, in the scratch app: tokens per second while
  it writes, time to the first token, and wall time of the whole run.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from .scenarios import CATEGORIES

ROLES: dict[str, tuple[str, ...]] = {
    "worker": ("topic", "summary", "tools"),
    "main": ("dialog_short", "dialog_long", "tools", "memory", "marks"),
    "decision": ("decision", "cards"),
}
"""What each role needs: a worker runs topic jobs and sub-tasks, the main model talks to the owner
and writes the summaries' notes, a decision model proposes changes and asks before acting."""

ROLE_TEXT: dict[str, str] = {
    "worker": "runs topic jobs and sub-tasks",
    "main": "talks to the owner, keeps notes",
    "decision": "proposes changes and asks before acting",
}

LABELS: dict[str, str] = {
    "topic": "Topic checks",
    "summary": "Summary",
    "dialog_short": "Short dialogs",
    "dialog_long": "Long dialogs",
    "tools": "Tool calls",
    "cards": "Prompt cards",
    "marks": "Read/write marks",
    "decision": "Decisions",
    "memory": "Memory",
}


def mean(values: Iterable[float]) -> float | None:
    items = list(values)
    return sum(items) / len(items) if items else None


def scenario_score(passed: list[bool], judge: float | None) -> float:
    """0-100: the mean of the hard checks (1 or 0 each) and the judge's rating when there is one."""
    parts = [1.0 if ok else 0.0 for ok in passed]
    if judge is not None:
        parts.append(max(0.0, min(1.0, judge)))
    return round(100 * (mean(parts) or 0.0), 1)


def category_scores(scenarios: Iterable[tuple[str, float]]) -> dict[str, float]:
    """{category: mean score} over (category, score) pairs; unplayed ones left out."""
    by: dict[str, list[float]] = {}
    for category, score in scenarios:
        by.setdefault(category, []).append(score)
    return {c: round(mean(by[c]) or 0.0, 1) for c in CATEGORIES if c in by}


def verdict(scores: Mapping[str, float], pass_score: int) -> dict[str, dict[str, Any]]:
    """{role: {fits, reason}} from the category scores."""
    out: dict[str, dict[str, Any]] = {}
    for role, needs in ROLES.items():
        missing = [c for c in needs if c not in scores]
        short = [(c, scores[c]) for c in needs if c in scores and scores[c] < pass_score]
        if missing:
            reason = "not rated: no scenarios ran for " + ", ".join(LABELS[c] for c in missing)
            out[role] = {"fits": None, "reason": reason}
        elif short:
            weakest = ", ".join(f"{LABELS[c]} {s:g}" for c, s in sorted(short, key=lambda x: x[1]))
            out[role] = {"fits": False, "reason": f"below {pass_score}: {weakest}"}
        else:
            low = min(needs, key=lambda c: scores[c])
            out[role] = {
                "fits": True,
                "reason": (
                    f"every category reaches {pass_score}; weakest {LABELS[low]} {scores[low]:g}"
                ),
            }
    return out


def speed(calls: Iterable[Mapping[str, Any]], wall_s: float) -> dict[str, Any]:
    """Speed from the traced requests (`llm_calls` rows) of a model's whole run.

    tokens_per_s = all written tokens / the time spent writing them (request time minus time to
    the first token); ttft_ms = the mean time to the first token. None when nothing measured."""
    rows = [c for c in calls if c.get("status") in (None, "ok")]
    written = writing = 0.0
    firsts: list[float] = []
    for c in rows:
        ttft, total, tokens = c.get("ttft_ms"), c.get("total_ms"), c.get("completion_tokens")
        if ttft is not None:
            firsts.append(float(ttft))
        if ttft is not None and total is not None and tokens and total > ttft:
            written += float(tokens)
            writing += (total - ttft) / 1000
    return {
        "tokens_per_s": round(written / writing, 1) if writing else None,
        "ttft_ms": round(mean(firsts)) if firsts else None,
        "wall_s": round(wall_s, 1),
        "requests": len(rows),
        "completion_tokens": int(sum(c.get("completion_tokens") or 0 for c in rows)),
    }
