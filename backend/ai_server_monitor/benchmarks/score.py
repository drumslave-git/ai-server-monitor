"""From what a model did to numbers and a verdict. Pure functions, no I/O.

- A scenario's score (0-100) is the mean of its results: each hard check counts 1 or 0, the
  judge's rating of a dialog (0-1) counts as one more.
- A category's score is the mean of its scenarios' scores.
- A model fits a role when every category the role needs reaches the pass score. `ROLES` is the
  table; the Benchmarks page shows it. A model benchmarked as a decision model plays only the
  four `decide_*` categories (`decide.py`) and fits the one role `DECISION_MODEL`.
- Speed is measured from the model's own requests, in the scratch app: tokens per second while
  it writes, time to the first token, and wall time of the whole run.
- A run plays every scenario several times (attempts). A level's category scores and speed are the
  median over the attempts, `spread` keeps the lowest and highest; the verdict is made from the
  medians. Counts (empty, cut off, failed) add up over all attempts.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping, Sequence
from statistics import median
from typing import Any

from .scenarios import CATEGORIES, DECIDE_CATEGORIES

ROLES: dict[str, tuple[str, ...]] = {
    "worker": ("tools",),
    "main": ("dialog_short", "dialog_long", "tools", "memory", "marks", "summary"),
    "decision": ("decision", "cards"),
}
"""What each role needs: a worker runs sub-tasks, the main model talks to the owner, keeps notes
and writes the summaries of the checks, the `decision` role files change requests: it proposes
changes and asks before acting."""

ROLE_TEXT: dict[str, str] = {
    "worker": "runs sub-tasks",
    "main": "talks to the owner, keeps notes, writes the summaries",
    "decision": "files change requests and asks before acting",
}

ROLE_LABELS: dict[str, str] = {
    "worker": "worker",
    "main": "main",
    "decision": "change filing",
    "decision_model": "decision model",
}
"""How a role is named to the owner. The id `decision` (the chat role that files change requests)
is kept in saved runs; it is not the decision model."""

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
    "decision": "Change requests",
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


LEVELS: tuple[str, ...] = ("auto", "none", "low", "medium", "high")
"""The thinking levels a run can play: the `reasoning_effort` sent (auto = not sent)."""

OWN_EFFORT_PURPOSES = frozenset({"chat_title"})
"""Requests the app sends with its own fixed effort: they say nothing about the level played."""


def attempt_stats(calls: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """What one scenario took, from its traced requests: the characters of reasoning, the tokens
    written, and `issue`: "limit" when a request was cut off by the output limit, "empty" when one
    came back with neither words nor a tool call (the model thought and said nothing); else None."""
    rows = [c for c in calls if c.get("purpose") not in OWN_EFFORT_PURPOSES]
    issue = None
    if any(c.get("finish_reason") == "length" for c in rows):
        issue = "limit"
    elif any(
        c.get("status") in (None, "ok")
        and not c.get("response_chars")
        and not c.get("tool_calls_count")
        for c in rows
    ):
        issue = "empty"
    return {
        "reasoning_chars": int(sum(c.get("reasoning_chars") or 0 for c in rows)),
        "tokens_out": int(sum(c.get("completion_tokens") or 0 for c in rows)),
        "issue": issue,
    }


DEFAULT_ATTEMPTS = 3
"""How many times a run plays each scenario unless told otherwise (the owner's choice)."""
MAX_ATTEMPTS = 10
"""The most attempts a run can ask for: a guard against a typo, not a measured limit."""


def spread(values: Iterable[float]) -> list[float] | None:
    """[lowest, highest] of the values; None for fewer than two (nothing to spread)."""
    items = list(values)
    return [round(min(items), 1), round(max(items), 1)] if len(items) > 1 else None


def aggregate_scores(per_attempt: Iterable[Mapping[str, float]]) -> dict[str, float]:
    """{category: median over the attempts} from each attempt's {category: score}."""
    by: dict[str, list[float]] = {}
    for scores in per_attempt:
        for category, score in scores.items():
            by.setdefault(category, []).append(score)
    return {c: round(median(by[c]), 1) for c in (*CATEGORIES, *DECIDE_CATEGORIES) if c in by}


def _numbers(rows: Iterable[Mapping[str, Any]], key: str) -> list[float]:
    return [float(r[key]) for r in rows if r.get(key) is not None]


def aggregate_speed(per_attempt: Iterable[Mapping[str, Any]]) -> dict[str, Any] | None:
    """The speed of a level from each attempt's `speed()`: the median tokens per second and time
    to the first token, and the wall time, requests and tokens summed. None without attempts."""
    rows = list(per_attempt)
    if not rows:
        return None
    rates, firsts = _numbers(rows, "tokens_per_s"), _numbers(rows, "ttft_ms")
    return {
        "tokens_per_s": round(median(rates), 1) if rates else None,
        "ttft_ms": round(median(firsts)) if firsts else None,
        "wall_s": round(sum(float(r["wall_s"]) for r in rows), 1),
        "requests": sum(int(r["requests"]) for r in rows),
        "completion_tokens": sum(int(r["completion_tokens"]) for r in rows),
    }


def level_spread(per_attempt: Sequence[Mapping[str, Any]]) -> dict[str, Any] | None:
    """[lowest, highest] over the attempts of each category's score, the tokens per second and the
    time to the first token; None when the level was played once. Each entry is left out
    (None) when fewer than two attempts measured it."""
    if len(per_attempt) < 2:
        return None
    by: dict[str, list[float]] = {}
    for attempt in per_attempt:
        for category, score in (attempt.get("scores") or {}).items():
            by.setdefault(category, []).append(score)
    speeds = [a["speed"] for a in per_attempt if a.get("speed")]
    return {
        "scores": {c: s for c in (*CATEGORIES, *DECIDE_CATEGORIES) if (s := spread(by.get(c, [])))},
        "tokens_per_s": spread(_numbers(speeds, "tokens_per_s")),
        "ttft_ms": spread(_numbers(speeds, "ttft_ms")),
    }


def _by_attempt(rows: Iterable[Mapping[str, Any]]) -> list[list[Mapping[str, Any]]]:
    """The stored scenario rows split into attempts, the first attempt first."""
    by: dict[int, list[Mapping[str, Any]]] = {}
    for row in rows:
        by.setdefault(int(row.get("attempt") or 1), []).append(row)
    return [by[k] for k in sorted(by)]


def level_summary(rows: Iterable[Mapping[str, Any]], pass_score: int) -> dict[str, Any]:
    """One thinking level at a glance, over the stored scenario rows played at it. Each number is
    made per attempt (a pass over every scenario) and the median over the attempts is shown, with
    the lowest and highest where there were several (`score_range`, `time_range`):
    score (mean of the scenarios), pass_rate (share of scenarios reaching the pass score, 0-100),
    median_s (median time of a scenario), tokens_out, reasoning_chars. `empty` / `limit`
    (scenarios with that `answer_issue`) and `failed` (scenarios that errored) are counted over
    all attempts; `attempts` says how many there were."""
    passes = _by_attempt(rows)

    def per_pass(pick: Callable[[list[Mapping[str, Any]]], float]) -> list[float]:
        return [pick(p) for p in passes]

    scores = per_pass(lambda p: mean(float(r["score"]) for r in p) or 0.0)
    times = per_pass(lambda p: median(float(r.get("duration_s") or 0.0) for r in p))
    rates = per_pass(lambda p: 100 * sum(1 for r in p if float(r["score"]) >= pass_score) / len(p))
    tokens = per_pass(lambda p: sum(int(r.get("tokens_out") or 0) for r in p))
    reasoning = per_pass(lambda p: sum(int(r.get("reasoning_chars") or 0) for r in p))
    every = [r for p in passes for r in p]
    return {
        "score": round(median(scores), 1) if scores else None,
        "pass_rate": round(median(rates), 1) if rates else None,
        "median_s": round(median(times), 1) if times else None,
        "tokens_out": round(median(tokens)) if tokens else 0,
        "reasoning_chars": round(median(reasoning)) if reasoning else 0,
        "empty": sum(1 for r in every if r.get("answer_issue") == "empty"),
        "limit": sum(1 for r in every if r.get("answer_issue") == "limit"),
        "failed": sum(1 for r in every if r.get("error")),
        "attempts": len(passes),
        "score_range": spread(scores),
        "time_range": spread(times),
    }


def scenario_stats(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """One entry per (model, level, scenario) over its attempts, in the order first seen:
    the median score and time, their lowest and highest, how many attempts, how many errored."""
    by: dict[tuple[Any, Any, str], list[Mapping[str, Any]]] = {}
    for row in rows:
        by.setdefault((row["model_id"], row.get("level"), row["scenario_id"]), []).append(row)
    out = []
    for (model_id, level, scenario_id), items in by.items():
        scores = [float(r["score"]) for r in items]
        times = [float(r.get("duration_s") or 0.0) for r in items]
        out.append(
            {
                "model_id": model_id,
                "level": level,
                "scenario_id": scenario_id,
                "category": items[0]["category"],
                "title": items[0]["title"],
                "score": round(median(scores), 1),
                "score_range": spread(scores),
                "median_s": round(median(times), 1),
                "time_range": spread(times),
                "attempts": len(items),
                "failed": sum(1 for r in items if r.get("error")),
            }
        )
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
