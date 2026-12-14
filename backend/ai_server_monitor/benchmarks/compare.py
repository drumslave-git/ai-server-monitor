"""Comparing stored results: picked models of runs, each at every thinking level it played (a
column each). Pure functions, no I/O.

Results played over different scenario sets (scenarios were added or changed between runs) are
compared over the scenarios every column played: a column that played more is rated again over
the shared ones only (its category scores, verdict and level summary), and says how many it left
out. A column that played no scenario at all (it failed before the first) has nothing to compare
and does not narrow the shared set. Speed and hardware are what the column measured over all it
played: they are not split per scenario.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from .scenarios import CATEGORIES, DECIDE_CATEGORIES
from .score import (
    _by_attempt,
    aggregate_scores,
    category_scores,
    decision_verdict,
    level_summary,
    scenario_stats,
    spread,
    verdict,
)

MIXED_ROLES = "Compare results of one kind: chat models, or decision models."


class NothingShared(ValueError):
    """The results have no scenario in common (or played none): the API's `NOTHING_SHARED`."""


def nothing_shared(results: Sequence[Mapping[str, Any]], *, played: bool = True) -> str:
    """The refusal of results with no scenario in common, naming each picked result: its model,
    its server (the address where it has none) and its run. `played` False: none of them played
    a scenario at all (each failed or was stopped before the first), which it says instead."""
    names = []
    for r in results:
        where = r.get("server") or r.get("base_url")
        run = (r.get("run") or {}).get("id")
        names.append(f"{r['model']}{f' on {where}' if where else ''} (run #{run})")
    listed = names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"
    if not played:
        if len(names) == 1:
            return f"There is nothing to compare: {listed} played no scenario."
        none = f"neither {names[0]} nor {names[1]}" if len(names) == 2 else f"none of {listed}"
        return f"There is nothing to compare: {none} played a scenario."
    return f"There is nothing to compare: no scenario was played by all of {listed}."


def _key(model_id: int, level: str | None) -> tuple[int, str | None]:
    return (model_id, level)


def shared_scenarios(
    rows: Iterable[Mapping[str, Any]], columns: Sequence[tuple[int, Any]]
) -> list[str]:
    """The scenario ids every column that played any has played, in the order first seen."""
    played: dict[tuple[int, str | None], set[str]] = {c: set() for c in columns}
    order: list[str] = []
    for row in rows:
        key = _key(row["model_id"], row.get("level"))
        if key in played:
            played[key].add(row["scenario_id"])
            if row["scenario_id"] not in order:
                order.append(row["scenario_id"])
    sets = [s for s in played.values() if s]
    if not sets:
        return []
    common = set.intersection(*sets)
    return [s for s in order if s in common]


def rescore(rows: Sequence[Mapping[str, Any]], pass_score: int, decision: bool) -> dict[str, Any]:
    """A level rated over these scenario rows only: its category scores (the median over the
    attempts), the spread of each over the attempts, the verdict and the level summary."""
    per_attempt = [
        category_scores((r["category"], float(r["score"])) for r in played)
        for played in _by_attempt(rows)
    ]
    scores = aggregate_scores(per_attempt)
    by: dict[str, list[float]] = {}
    for attempt in per_attempt:
        for category, score in attempt.items():
            by.setdefault(category, []).append(score)
    spreads = {c: s for c in (*CATEGORIES, *DECIDE_CATEGORIES) if (s := spread(by.get(c, [])))}
    return {
        "scores": scores,
        "score_spread": spreads if len(per_attempt) > 1 else None,
        "verdict": (decision_verdict if decision else verdict)(scores, pass_score),
        "summary": level_summary(rows, pass_score),
    }


def compare(results: Sequence[dict[str, Any]], rows: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """`results` from `BenchmarkStore.results_by_ids`, `rows` their stored scenario rows. Returns
    {results, scenarios, shared}: the results with each level rated over the shared scenarios
    (`left_out`: how many it played that not every column did), the stats of every scenario
    played (`score.scenario_stats`) and the ids of the shared ones. ValueError when chat models
    and decision models are mixed (they play different scenarios); NothingShared when the
    columns that played have no scenario in common, or none played any."""
    if len({r["role"] for r in results}) > 1:
        raise ValueError(MIXED_ROLES)
    columns = [_key(r["id"], lv["level"]) for r in results for lv in r["levels"]]
    shared = shared_scenarios(rows, columns)
    if not shared:
        picked = set(columns)
        played = any(_key(row["model_id"], row.get("level")) in picked for row in rows)
        raise NothingShared(nothing_shared(results, played=played))
    common = set(shared)
    by: dict[tuple[int, str | None], list[Mapping[str, Any]]] = {}
    for row in rows:
        by.setdefault(_key(row["model_id"], row.get("level")), []).append(row)
    out: list[dict[str, Any]] = []
    for result in results:
        run = result.get("run") or {}
        pass_score = int(run.get("pass_score") or 0)
        decision = result["role"] == "decision"
        levels = []
        for lv in result["levels"]:
            played = by.get(_key(result["id"], lv["level"]), [])
            kept = [r for r in played if r["scenario_id"] in common]
            left_out = len({r["scenario_id"] for r in played} - common) if kept else 0
            # a column that played nothing (it failed before the first) has nothing left out
            level = {**lv, "left_out": left_out}
            if left_out:
                again = rescore(kept, pass_score, decision)
                spread_ = dict(lv.get("spread") or {})
                spread_["scores"] = again["score_spread"] or {}
                level.update(
                    scores=again["scores"],
                    verdict=again["verdict"],
                    summary=again["summary"],
                    spread=spread_ if lv.get("spread") or again["score_spread"] else None,
                )
            levels.append(level)
        out.append({**result, "levels": levels})
    return {"results": out, "scenarios": scenario_stats(rows), "shared": shared}
