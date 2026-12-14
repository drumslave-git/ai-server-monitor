"""Comparing stored results played over different scenario sets: the scenarios every column
played, the rest left out of the scores, verdicts and levels, and what cannot be compared. Every
model and number is made up."""

from __future__ import annotations

from typing import Any

import pytest

from ai_server_monitor.benchmarks import compare as cmp


def _row(
    model_id: int,
    level: str | None,
    scenario: str,
    score: float,
    *,
    category: str = "tools",
    attempt: int = 1,
    **over: Any,
) -> dict[str, Any]:
    return {
        "model_id": model_id,
        "level": level,
        "scenario_id": scenario,
        "category": category,
        "title": f"Scenario {scenario}",
        "score": score,
        "attempt": attempt,
        "duration_s": 4.0,
        "tokens_out": 100,
        "reasoning_chars": 0,
        "answer_issue": None,
        "error": None,
        **over,
    }


def _level(level: str | None, score: float) -> dict[str, Any]:
    """A level as it was stored, rated over every scenario it played."""
    return {
        "level": level,
        "scores": {"tools": score},
        "verdict": {"worker": {"fits": score >= 70, "reason": "stored"}},
        "summary": {"score": score, "attempts": 1},
        "spread": None,
        "speed": {"tokens_per_s": 40.0},
        "hardware": None,
    }


def _result(model_id: int, *levels: dict[str, Any], role: str = "chat") -> dict[str, Any]:
    return {
        "id": model_id,
        "model": f"demo-{model_id}",
        "role": role,
        "levels": list(levels),
        "run": {"id": model_id * 10, "pass_score": 70},
    }


def test_the_shared_scenarios_are_the_ones_every_column_played_in_the_order_first_seen() -> None:
    rows = [
        _row(1, "none", "b", 80),
        _row(1, "none", "a", 80),
        _row(1, "none", "c", 80),
        _row(2, None, "a", 60),
        _row(2, None, "b", 60),
        _row(3, None, "z", 10),  # not a column: does not count
    ]
    assert cmp.shared_scenarios(rows, [(1, "none"), (2, None)]) == ["b", "a"]
    # a column that played nothing does not narrow the shared set
    assert cmp.shared_scenarios(rows, [(1, "none"), (2, None), (4, None)]) == ["b", "a"]
    assert cmp.shared_scenarios([], [(1, "none")]) == []


def test_a_column_that_played_more_is_rated_again_over_the_shared_scenarios_only() -> None:
    results = [_result(1, _level("none", 70)), _result(2, _level("none", 90))]
    rows = [
        _row(1, "none", "a", 100),
        _row(1, "none", "b", 40),  # a scenario added later: only the newer result played it
        _row(2, "none", "a", 90),
    ]
    out = cmp.compare(results, rows)
    assert out["shared"] == ["a"]
    [first, second] = out["results"]
    [lv] = first["levels"]
    assert lv["left_out"] == 1
    assert lv["scores"] == {"tools": 100.0}  # over "a" alone
    assert lv["verdict"]["worker"]["fits"] is True
    assert lv["verdict"]["main"]["fits"] is None  # main needs categories "a" does not have
    assert lv["summary"]["score"] == 100.0 and lv["summary"]["pass_rate"] == 100.0
    assert lv["speed"] == {"tokens_per_s": 40.0}  # measured over all it played: not split
    # the column that played just the shared ones keeps what was stored
    [kept] = second["levels"]
    assert kept["left_out"] == 0 and kept["scores"] == {"tools": 90}
    assert kept["summary"]["score"] == 90
    assert kept["verdict"]["worker"]["reason"] == "stored"
    # every scenario's stats are sent, the ones not in all results too
    assert {(s["model_id"], s["scenario_id"]) for s in out["scenarios"]} == {
        (1, "a"),
        (1, "b"),
        (2, "a"),
    }


def test_attempts_rated_again_give_the_spread_over_the_attempts() -> None:
    results = [_result(1, _level("high", 50)), _result(2, _level("high", 50))]
    rows = [
        _row(1, "high", "a", 60, attempt=1),
        _row(1, "high", "a", 80, attempt=2),
        _row(1, "high", "b", 0, attempt=1),
        _row(1, "high", "b", 0, attempt=2),
        _row(2, "high", "a", 50),
    ]
    [lv] = cmp.compare(results, rows)["results"][0]["levels"]
    assert lv["left_out"] == 1 and lv["scores"] == {"tools": 70.0}
    assert lv["spread"]["scores"] == {"tools": [60.0, 80.0]}
    assert lv["summary"]["attempts"] == 2 and lv["summary"]["score_range"] == [60.0, 80.0]


def test_one_attempt_rated_again_has_no_spread() -> None:
    results = [_result(1, _level("none", 50)), _result(2, _level("none", 50))]
    rows = [_row(1, "none", "a", 60), _row(1, "none", "b", 0), _row(2, "none", "a", 50)]
    [lv] = cmp.compare(results, rows)["results"][0]["levels"]
    assert lv["left_out"] == 1 and lv["spread"] is None


def test_a_column_that_played_nothing_has_nothing_left_out() -> None:
    failed = _result(3)
    failed["levels"] = [{**_level("none", 0), "scores": {}, "summary": None}]
    results = [_result(1, _level("none", 70)), _result(2, _level("none", 90)), failed]
    rows = [_row(1, "none", "a", 70), _row(2, "none", "a", 90)]
    out = cmp.compare(results, rows)
    assert out["shared"] == ["a"]
    assert [lv["left_out"] for r in out["results"] for lv in r["levels"]] == [0, 0, 0]
    assert out["results"][2]["levels"][0]["scores"] == {}
    # a result with no level at all is no column, and is sent as it is
    out = cmp.compare([*results[:2], _result(4)], rows)
    assert out["results"][2]["levels"] == []


def test_decision_models_are_rated_again_as_decision_models() -> None:
    results = [
        _result(1, _level("auto", 50), role="decision"),
        _result(2, _level("auto", 50), role="decision"),
    ]
    rows = [
        _row(1, "auto", "a", 100, category="decide_domain"),
        _row(1, "auto", "b", 0, category="decide_job"),
        _row(2, "auto", "a", 100, category="decide_domain"),
    ]
    [lv] = cmp.compare(results, rows)["results"][0]["levels"]
    assert list(lv["verdict"]) == ["decision_model"]
    assert lv["verdict"]["decision_model"]["fits"] is None  # the job pick was left out


def test_chat_and_decision_models_are_not_compared() -> None:
    results = [_result(1, _level("none", 50)), _result(2, _level("auto", 50), role="decision")]
    with pytest.raises(ValueError, match=cmp.MIXED_ROLES):
        cmp.compare(results, [])


def test_columns_with_no_scenario_in_common_are_not_compared() -> None:
    results = [_result(1, _level("none", 50)), _result(2, _level("none", 50))]
    rows = [_row(1, "none", "a", 50), _row(2, "none", "b", 50)]
    with pytest.raises(ValueError) as refused:
        cmp.compare(results, rows)
    assert str(refused.value) == cmp.nothing_shared(results)
    assert isinstance(refused.value, cmp.NothingShared)
    # nothing played by any column is refused the same way (a failed result beside a failed one),
    # in words that do not speak of scenarios that were never played
    with pytest.raises(cmp.NothingShared) as none:
        cmp.compare(results, [])
    assert str(none.value) == cmp.nothing_shared(results, played=False)
    assert "no scenario was played by all" not in str(none.value)
    # rows of results that were not picked count as nothing played by these
    with pytest.raises(cmp.NothingShared) as others:
        cmp.compare(results, [_row(9, "none", "a", 50)])
    assert str(others.value) == cmp.nothing_shared(results, played=False)


def test_the_refusal_names_each_picked_result_by_model_server_and_run() -> None:
    on_server = {**_result(1, _level("none", 50)), "server": "gpu"}
    at_address = {**_result(2, _level("none", 50)), "server": None}
    at_address["base_url"] = "http://llm.test:8080/v1"
    nowhere = _result(3, _level("none", 50))
    assert cmp.nothing_shared([on_server, at_address]) == (
        "There is nothing to compare: no scenario was played by all of demo-1 on gpu (run #10) "
        "and demo-2 on http://llm.test:8080/v1 (run #20)."
    )
    assert cmp.nothing_shared([on_server, at_address, nowhere]) == (
        "There is nothing to compare: no scenario was played by all of demo-1 on gpu (run #10), "
        "demo-2 on http://llm.test:8080/v1 (run #20) and demo-3 (run #30)."
    )


def test_the_refusal_of_results_that_played_nothing_says_so() -> None:
    first = {**_result(1, _level("none", 50)), "server": "gpu"}
    second = _result(2, _level("none", 50))
    third = _result(3, _level("none", 50))
    assert cmp.nothing_shared([first, second], played=False) == (
        "There is nothing to compare: neither demo-1 on gpu (run #10) nor demo-2 (run #20) "
        "played a scenario."
    )
    assert cmp.nothing_shared([first, second, third], played=False) == (
        "There is nothing to compare: none of demo-1 on gpu (run #10), demo-2 (run #20) and "
        "demo-3 (run #30) played a scenario."
    )
    assert cmp.nothing_shared([first], played=False) == (
        "There is nothing to compare: demo-1 on gpu (run #10) played no scenario."
    )
