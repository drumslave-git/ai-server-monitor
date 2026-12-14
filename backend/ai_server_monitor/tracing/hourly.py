"""Hourly totals of the LLM calls per server, model and purpose (table `llm_hourly`, migration
0039), for the Models page. Every call adds itself, also with the call log off; the table is
never pruned."""

from __future__ import annotations

from typing import Any

from ..db import Database
from .store import CallRecord

_SUMS = (
    "calls",
    "errors",
    "counted_calls",
    "prompt_tokens",
    "completion_tokens",
    "reasoning_tokens",
    "cache_calls",
    "cache_prompt_tokens",
    "cached_tokens",
    "gen_calls",
    "gen_tokens",
    "gen_ms",
    "ttft_ms",
    "total_ms",
)


def increments(rec: CallRecord) -> dict[str, int]:
    """What one call adds to its hour. Tokens count only when the server reported them; speed
    only for a finished call with a first token; the cache share only when the server reported
    cached tokens."""
    counted = not rec.usage_estimated and rec.prompt_tokens is not None
    out = dict.fromkeys(_SUMS, 0)
    out["calls"] = 1
    out["errors"] = int(rec.status == "error")
    out["total_ms"] = rec.total_ms or 0
    if counted:
        out["counted_calls"] = 1
        out["prompt_tokens"] = rec.prompt_tokens or 0
        out["completion_tokens"] = rec.completion_tokens or 0
        out["reasoning_tokens"] = rec.reasoning_tokens or 0
        if rec.cached_tokens is not None:
            out["cache_calls"] = 1
            out["cache_prompt_tokens"] = rec.prompt_tokens or 0
            out["cached_tokens"] = rec.cached_tokens
    gen_ms = (rec.total_ms or 0) - (rec.ttft_ms or 0)
    if (
        counted
        and rec.status == "ok"
        and rec.ttft_ms is not None
        and rec.completion_tokens
        and gen_ms > 0
    ):
        out["gen_calls"] = 1
        out["gen_tokens"] = rec.completion_tokens
        out["gen_ms"] = gen_ms
        out["ttft_ms"] = rec.ttft_ms
    return out


def hour_of(ts: float) -> int:
    return int(ts // 3600) * 3600


def first_hour(since: float) -> int:
    """The first whole hour from `since` on: the totals are sums per hour, so the hour `since`
    falls in is not split; it is left out, and "24 h" never covers 25."""
    return -int(-since // 3600) * 3600


class HourlyTotals:
    def __init__(self, db: Database):
        self.db = db

    async def add(self, rec: CallRecord) -> None:
        inc = increments(rec)
        cols = ", ".join(_SUMS)
        marks = ",".join("?" * len(_SUMS))
        sets = ", ".join(f"{c} = {c} + excluded.{c}" for c in _SUMS)
        await self.db.execute(
            f"INSERT INTO llm_hourly (hour, server, model, purpose, {cols})"
            f" VALUES (?,?,?,?,{marks})"
            f" ON CONFLICT(hour, server, model, purpose) DO UPDATE SET {sets}",
            (
                hour_of(rec.ts),
                rec.server or "",
                rec.model or "",
                rec.purpose,
                *(inc[c] for c in _SUMS),
            ),
        )

    async def rows(self, since: float | None) -> list[dict[str, Any]]:
        """Totals per server, model and purpose from the first whole hour after `since` on (all
        with None)."""
        where, params = ("WHERE hour >= ?", [first_hour(since)]) if since is not None else ("", [])
        sums = ", ".join(f"SUM({c}) AS {c}" for c in _SUMS)
        rows = await self.db.fetchall(
            f"SELECT server, model, purpose, {sums} FROM llm_hourly {where}"
            " GROUP BY server, model, purpose ORDER BY server, model, purpose",
            params,
        )
        return [dict(r) for r in rows]

    async def series(self, since: float | None) -> list[dict[str, Any]]:
        """Speed per hour, server and model, from the first whole hour after `since` on."""
        where, params = ("WHERE hour >= ?", [first_hour(since)]) if since is not None else ("", [])
        rows = await self.db.fetchall(
            f"SELECT hour, server, model, SUM(gen_tokens) AS gen_tokens, SUM(gen_ms) AS gen_ms"
            f" FROM llm_hourly {where} GROUP BY hour, server, model ORDER BY hour, server, model",
            params,
        )
        return [dict(r) for r in rows]
