"""LLM stats: the /v1 usage details of each call, the hourly totals of the Models page and the
numbers under a chat answer (`chat/stats.py`)."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from ai_server_monitor.chat.stats import answer_stats
from ai_server_monitor.config import Bootstrap
from ai_server_monitor.db import Database, load_migrations
from ai_server_monitor.tracing import trace_scope
from ai_server_monitor.tracing.hourly import HourlyTotals, first_hour, hour_of, increments

from .conftest import sse
from .test_chat import FakeLLM, make_app
from .test_tracing_transport import make_rig  # noqa: F401  (the fixture)
from .tracing_helpers import call

H = 1_800_000_000 - 1_800_000_000 % 3600
"""The start of an invented hour."""

MESSAGES = [
    {"role": "system", "content": "You watch a server."},
    {"role": "user", "content": "How is the disk?"},
]


async def _stream(rigs: Any, body: bytes, *, enabled: bool = True) -> tuple[Any, Any]:
    rig = await rigs(lambda r: httpx.Response(200, content=body))
    rig.tracing.config.enabled = enabled
    with trace_scope("chat") as scope:
        _ = [c async for c in rig.client.stream(MESSAGES)]
    await rig.tracing.flush()
    return rig.tracing, scope


USAGE_BODY = sse(
    {"choices": [{"delta": {"content": "Fine."}}]},
    {"choices": [{"delta": {}, "finish_reason": "stop"}]},
    {
        "choices": [],
        "usage": {
            "prompt_tokens": 400,
            "completion_tokens": 30,
            "prompt_tokens_details": {"cached_tokens": 320},
            "completion_tokens_details": {"reasoning_tokens": 12},
        },
    },
    "[DONE]",
)


# --------------------------------------------------------------------------- usage details


async def test_cached_and_reasoning_tokens_are_recorded_with_the_call(
    make_rig: Any,  # noqa: F811
) -> None:
    tracing, scope = await _stream(make_rig, USAGE_BODY)
    items, _, _ = await tracing.store.list_calls(limit=10)
    (row,) = items
    assert (row["prompt_tokens"], row["cached_tokens"], row["reasoning_tokens"]) == (400, 320, 12)
    # the scope keeps the call's numbers, the prompt's characters split by part
    (stats,) = scope.calls
    assert stats["purpose"] == "chat" and stats["cached_tokens"] == 320
    assert stats["system_chars"] > 0 and stats["history_chars"] > 0 and stats["tools_chars"] == 0
    # and the hour of the call has it
    (hour,) = await tracing.hourly.rows(None)
    assert (hour["model"], hour["purpose"], hour["calls"], hour["cached_tokens"]) == (
        "test-model",
        "chat",
        1,
        320,
    )
    assert hour["cache_prompt_tokens"] == 400 and hour["reasoning_tokens"] == 12


async def test_a_server_that_reports_no_details_leaves_them_empty(
    make_rig: Any,  # noqa: F811
) -> None:
    body = sse(
        {"choices": [{"delta": {"content": "Fine."}}]},
        {"choices": [], "usage": {"prompt_tokens": 40, "completion_tokens": 3}},
        "[DONE]",
    )
    tracing, _ = await _stream(make_rig, body)
    items, _, _ = await tracing.store.list_calls(limit=10)
    assert (items[0]["cached_tokens"], items[0]["reasoning_tokens"]) == (None, None)
    (hour,) = await tracing.hourly.rows(None)
    assert hour["cache_calls"] == 0 and hour["counted_calls"] == 1


async def test_the_hourly_totals_are_kept_with_the_call_log_off(
    make_rig: Any,  # noqa: F811
) -> None:
    tracing, scope = await _stream(make_rig, USAGE_BODY, enabled=False)
    items, total, _ = await tracing.store.list_calls(limit=10)
    assert items == [] and total == 0
    (hour,) = await tracing.hourly.rows(None)
    assert hour["calls"] == 1 and hour["completion_tokens"] == 30
    assert len(scope.calls) == 1  # the answer's numbers too


# --------------------------------------------------------------------------- hourly totals


def test_what_one_call_adds_to_its_hour() -> None:
    inc = increments(call(prompt_tokens=100, completion_tokens=20, ttft_ms=400, total_ms=1400))
    assert inc["calls"] == 1 and inc["counted_calls"] == 1 and inc["errors"] == 0
    assert (inc["gen_calls"], inc["gen_tokens"], inc["gen_ms"], inc["ttft_ms"]) == (
        1,
        20,
        1000,
        400,
    )
    assert inc["cache_calls"] == 0  # the server said nothing about its cache
    # an estimated usage counts the call, not its tokens or speed
    est = increments(call(usage_estimated=True, prompt_tokens=100, completion_tokens=20))
    assert est["calls"] == 1 and est["counted_calls"] == 0 and est["prompt_tokens"] == 0
    assert est["gen_calls"] == 0
    # an error, or a call without a first token, has no speed
    err = increments(call(status="error", ttft_ms=100, total_ms=500))
    assert err["errors"] == 1 and err["gen_calls"] == 0
    assert increments(call(ttft_ms=None))["gen_calls"] == 0
    cached = increments(call(prompt_tokens=50, cached_tokens=0))
    assert cached["cache_calls"] == 1 and cached["cache_prompt_tokens"] == 50


async def test_calls_of_one_hour_add_up_and_the_series_buckets_them(db: Database) -> None:
    hourly = HourlyTotals(db)
    await hourly.add(call(ts=H + 10, server="gpu", model="m", purpose="chat", cached_tokens=10))
    await hourly.add(call(ts=H + 20, server="gpu", model="m", purpose="chat"))
    await hourly.add(call(ts=H + 30, server="gpu", model="m", purpose="report"))
    await hourly.add(call(ts=H + 3600, server="gpu", model="m", purpose="chat"))
    rows = await hourly.rows(None)
    assert [(r["purpose"], r["calls"]) for r in rows] == [("chat", 3), ("report", 1)]
    assert rows[0]["prompt_tokens"] == 60 and rows[0]["cache_calls"] == 1
    series = await hourly.series(None)
    assert [(s["hour"], s["gen_tokens"]) for s in series] == [(H, 15), (H + 3600, 5)]
    assert hour_of(H + 3599) == H


async def test_a_period_starts_at_the_first_whole_hour_after_its_start(db: Database) -> None:
    # the hours hold sums, so the hour a period starts in is left out whole rather than counted
    # whole: "24 h" is never 25 hours
    hourly = HourlyTotals(db)
    await hourly.add(call(ts=H + 10, server="gpu", model="m", purpose="chat"))
    await hourly.add(call(ts=H + 3600 + 10, server="gpu", model="m", purpose="chat"))
    assert [r["calls"] for r in await hourly.rows(H + 1800)] == [1]  # half way into the first hour
    assert [r["calls"] for r in await hourly.rows(H)] == [2]  # exactly at its start: it is whole
    assert [r["calls"] for r in await hourly.rows(H + 3600 + 1)] == []
    assert [s["hour"] for s in await hourly.series(H + 1800)] == [H + 3600]
    assert first_hour(H) == H and first_hour(H + 1) == H + 3600


async def test_the_migration_fills_the_hours_from_the_call_log(tmp_path: Path) -> None:
    path = tmp_path / "old.db"
    old = sqlite3.connect(path)
    # the database as it was before the migration under test (found by its name: a new migration
    # does not move it)
    before = [m for m in load_migrations() if m[1] < "0039_llm_stats.sql"]
    for _version, _name, sql in before:
        old.executescript(sql)
    old.execute(f"PRAGMA user_version = {len(before)}")
    rows = [
        # ts, server, model, purpose, status, estimated, prompt, completion, ttft, total
        (H + 1, "gpu", "m", "chat", "ok", 0, 100, 20, 200, 1200),
        (H + 2, "gpu", "m", "chat", "ok", 0, 50, 10, None, 900),
        (H + 3, "gpu", "m", "chat", "error", 0, None, None, None, 300),
        (H + 4, "gpu", "m", "chat", "ok", 1, 999, 99, 100, 500),
        (H + 3600, None, "old", "report", "ok", 0, 10, 5, 100, 600),
    ]
    old.executemany(
        "INSERT INTO llm_calls (ts, server, model, purpose, status, usage_estimated, "
        "prompt_tokens, completion_tokens, ttft_ms, total_ms) VALUES (?,?,?,?,?,?,?,?,?,?)",
        rows,
    )
    old.commit()
    old.close()
    db = Database(path)
    await db.connect()
    try:
        got = await HourlyTotals(db).rows(None)
    finally:
        await db.close()
    chat = next(r for r in got if r["purpose"] == "chat")
    assert (chat["server"], chat["calls"], chat["errors"], chat["counted_calls"]) == (
        "gpu",
        4,
        1,
        2,
    )
    assert (chat["prompt_tokens"], chat["completion_tokens"]) == (150, 30)
    assert (chat["gen_calls"], chat["gen_tokens"], chat["gen_ms"], chat["ttft_ms"]) == (
        1,
        20,
        1000,
        200,
    )
    assert chat["total_ms"] == 2900 and chat["cache_calls"] == 0
    report = next(r for r in got if r["purpose"] == "report")
    assert (report["server"], report["model"], report["calls"]) == ("", "old", 1)


# --------------------------------------------------------------------------- Models API


def test_the_models_page_gets_totals_per_server_model_and_purpose(bootstrap: Bootstrap) -> None:
    app = make_app(bootstrap, FakeLLM())
    with TestClient(app) as client:
        hourly = app.state.tracing.hourly
        now = hour_of(time.time())

        async def fill() -> None:
            await hourly.add(
                call(
                    ts=now,
                    server="gpu",
                    model="m",
                    purpose="chat",
                    cached_tokens=15,
                    prompt_tokens=20,
                    completion_tokens=10,
                    ttft_ms=100,
                    total_ms=1100,
                )
            )
            await hourly.add(
                call(
                    ts=now,
                    server="gpu",
                    model="m",
                    purpose="report",
                    prompt_tokens=20,
                    completion_tokens=30,
                    ttft_ms=300,
                    total_ms=2300,
                )
            )
            await hourly.add(call(ts=now - 10 * 86400, server="gpu", model="m", purpose="chat"))
            # the hour 24 h ago is the one the period starts in (an hour is not split): not in it
            await hourly.add(call(ts=now - 86400, server="gpu", model="m", purpose="chat"))

        client.portal.call(fill)  # type: ignore[union-attr]
        day = client.get("/api/models/stats").json()
        assert day["period"] == "24h" and day["since"] is not None
        (model,) = day["models"]
        assert (model["server"], model["model"]) == ("gpu", "m")
        total = model["total"]
        assert total["calls"] == 2 and total["completion_tokens"] == 40
        assert total["tokens_per_s"] == 13.3  # 40 tokens over 3 s
        assert total["ttft_ms"] == 200 and total["cache_pct"] == 75.0  # 15 of the 20 that said
        chat = next(p for p in model["purposes"] if p["purpose"] == "chat")
        assert chat["tokens_per_s"] == 10.0 and chat["cache_pct"] == 75.0
        report = next(p for p in model["purposes"] if p["purpose"] == "report")
        assert report["cache_pct"] is None
        (point,) = day["speed"]
        assert point["hour"] == now and point["tokens_per_s"] == 13.3
        assert set(point) == {"hour", "server", "model", "tokens_per_s"}

        everything = client.get("/api/models/stats", params={"period": "all"}).json()
        assert everything["since"] is None and everything["models"][0]["total"]["calls"] == 4
        assert len(everything["speed"]) == 3
        assert client.get("/api/models/stats", params={"period": "1y"}).status_code == 422


def test_the_call_log_filters_by_server(bootstrap: Bootstrap) -> None:
    """One model served by two servers: a link from the Models page opens the calls of one."""
    app = make_app(bootstrap, FakeLLM())
    with TestClient(app) as client:
        store = app.state.tracing.store

        async def fill() -> None:
            await store.insert_call(call(server="gpu", model="m", purpose="chat"))
            await store.insert_call(call(server="gpu", model="m", purpose="report"))
            await store.insert_call(call(server="cpu", model="m", purpose="chat"))
            await store.insert_call(call(server="cpu", model="m", purpose="chat", status="error"))

        client.portal.call(fill)  # type: ignore[union-attr]

        def servers(**params: str) -> list[str]:
            items = client.get("/api/logs/llm", params=params).json()["items"]
            return sorted(i["server"] for i in items)

        assert servers(model="m") == ["cpu", "cpu", "gpu", "gpu"]
        assert servers(server="gpu", model="m") == ["gpu", "gpu"]
        assert servers(server="cpu", model="m", purpose="chat") == ["cpu", "cpu"]
        assert servers(server="cpu", model="m", purpose="chat", status="error") == ["cpu"]
        assert servers(server="gpu", purpose="chat", q="Disk") == ["gpu"]


# --------------------------------------------------------------------------- answer numbers


def _c(**kw: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "purpose": "chat",
        "status": "ok",
        "model": "m",
        "server": "gpu",
        "finish_reason": "stop",
        "usage_estimated": False,
        "prompt_tokens": 100,
        "completion_tokens": 10,
        "cached_tokens": None,
        "reasoning_tokens": None,
        "ttft_ms": 200,
        "total_ms": 1200,
        "system_chars": 300,
        "tools_chars": 500,
        "history_chars": 200,
    }
    return {**base, **kw}


def _stats(calls: list[dict[str, Any]], **kw: Any) -> dict[str, Any] | None:
    """The answer's numbers as they are stored (`meta.stats`)."""
    got = answer_stats(calls, **kw)
    return None if got is None else got.model_dump()


def test_an_answer_of_several_steps_sums_its_reply_and_keeps_the_last_prompt() -> None:
    calls = [
        _c(finish_reason="tool_calls", ttft_ms=300, completion_tokens=20, reasoning_tokens=5),
        _c(purpose="delegate", completion_tokens=900, prompt_tokens=5000),  # another's work
        _c(prompt_tokens=1000, cached_tokens=600, completion_tokens=40, total_ms=2200),
    ]
    got = _stats(calls, server="fallback", context_size=8192, tools=1)
    assert got is not None
    assert (got["calls"], got["tools"], got["server"], got["model"]) == (2, 1, "gpu", "m")
    assert got["reply_tokens"] == 60 and got["reasoning_tokens"] == 5
    assert got["tokens_per_s"] == 20.7  # 60 tokens over 0.9 s + 2.0 s
    assert got["ttft_ms"] == 300 and got["total_ms"] == 3400
    assert (got["prompt_tokens"], got["cached_tokens"], got["last_reply_tokens"]) == (1000, 600, 40)
    assert got["split"] == {"system": 300, "tools": 500, "history": 200}
    assert got["finish_reason"] == "stop" and got["status"] == "ok" and got["estimated"] is False
    assert got["context_size"] == 8192


def test_answer_numbers_without_chat_calls_speed_or_characters() -> None:
    assert _stats([_c(purpose="delegate")], server=None, context_size=None, tools=0) is None
    got = _stats(
        [
            _c(
                ttft_ms=None,
                server=None,
                usage_estimated=True,
                system_chars=0,
                tools_chars=0,
                history_chars=0,
            )
        ],
        server="role-server",
        context_size=None,
        tools=0,
    )
    assert got is not None
    assert got["tokens_per_s"] is None and got["server"] == "role-server"
    assert got["split"] is None and got["estimated"] is True and got["reasoning_tokens"] is None
    # the rounding of the shares lands in the history
    odd = _stats(
        [_c(prompt_tokens=10, system_chars=1, tools_chars=1, history_chars=1)],
        server=None,
        context_size=None,
        tools=0,
    )
    assert odd is not None and odd["split"] == {"system": 3, "tools": 3, "history": 4}


def test_an_answers_speed_leaves_out_calls_whose_tokens_the_app_counted() -> None:
    # as the hourly totals do: a call with an estimated usage has no speed of its own
    calls = [
        _c(usage_estimated=True, completion_tokens=900, ttft_ms=100, total_ms=200),
        _c(completion_tokens=40, ttft_ms=200, total_ms=1200),
    ]
    got = _stats(calls, server=None, context_size=None, tools=0)
    assert got is not None and got["tokens_per_s"] == 40.0 and got["estimated"] is True
    only = _stats(calls[:1], server=None, context_size=None, tools=0)
    assert only is not None and only["tokens_per_s"] is None
