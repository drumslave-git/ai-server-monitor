"""From what a model did to numbers and a verdict. Pure functions, no I/O.

- A scenario's score (0-100) is the mean of its results: each hard check counts 1 or 0, the
  judge's rating of a dialog (0-1) counts as one more.
- A category's score is the mean of its scenarios' scores.
- A model fits a role when every category the role needs reaches the pass score. `ROLES` is the
  table; the Benchmarks page shows it. A model benchmarked as a decision model plays only the
  four `decide_*` categories (`decide.py`) and fits the one role `DECISION_MODEL`.
- Speed is measured from the model's own requests, in the scratch app: tokens per second while
  it writes, time to the first token, and wall time of the whole run.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from .scenarios import CATEGORIES, DECIDE_CATEGORIES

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

DECISION_MODEL = "decision_model"
"""The role of a model benchmarked as a decision model: it makes the app's small structured
calls (domain picks, read/write labels, tool sorting) and nothing else."""
DECISION_MODEL_TEXT = "makes the small yes/no and pick-one calls"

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
    "decide_domain": "Chat domain pick",
    "decide_job": "Job domain pick",
    "decide_marks": "Command labels",
    "decide_sort": "Tool sorting",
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
    return {c: round(mean(by[c]) or 0.0, 1) for c in (*CATEGORIES, *DECIDE_CATEGORIES) if c in by}


def fit(needs: Iterable[str], scores: Mapping[str, float], pass_score: int) -> dict[str, Any]:
    """{fits, reason}: does every category in `needs` reach `pass_score`?"""
    needs = tuple(needs)
    missing = [c for c in needs if c not in scores]
    short = [(c, scores[c]) for c in needs if c in scores and scores[c] < pass_score]
    if missing:
        reason = "not rated: no scenarios ran for " + ", ".join(LABELS[c] for c in missing)
        return {"fits": None, "reason": reason}
    if short:
        weakest = ", ".join(f"{LABELS[c]} {s:g}" for c, s in sorted(short, key=lambda x: x[1]))
        return {"fits": False, "reason": f"below {pass_score}: {weakest}"}
    low = min(needs, key=lambda c: scores[c])
    return {
        "fits": True,
        "reason": f"every category reaches {pass_score}; weakest {LABELS[low]} {scores[low]:g}",
    }


def verdict(scores: Mapping[str, float], pass_score: int) -> dict[str, dict[str, Any]]:
    """{role: {fits, reason}} from the category scores of a chat model."""
    return {role: fit(needs, scores, pass_score) for role, needs in ROLES.items()}


def decision_verdict(scores: Mapping[str, float], pass_score: int) -> dict[str, dict[str, Any]]:
    """{decision_model: {fits, reason}} from the category scores of a decision model."""
    return {DECISION_MODEL: fit(DECIDE_CATEGORIES, scores, pass_score)}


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
