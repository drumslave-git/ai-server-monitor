"""HTTP API of the Models page: what each server's model did, from the hourly totals
(`tracing.hourly`), which outlive the call log.

GET /api/models/stats?period=24h|7d|30d|all   per server + model (and per purpose) totals and
                                               the speed per hour
"""

from __future__ import annotations

import time
from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import BaseModel

from .hourly import HourlyTotals

router = APIRouter(prefix="/api/models", tags=["models"])

Period = Literal["24h", "7d", "30d", "all"]
PERIOD_S: dict[str, int | None] = {"24h": 86400, "7d": 7 * 86400, "30d": 30 * 86400, "all": None}
HOUR = 3600


class UsageTotals(BaseModel):
    """What the calls of a period add up to. Token sums count only calls whose usage the server
    reported (`counted_calls`); speed and time to first token only finished calls with a first
    token (`gen_calls`); cache reuse only calls whose server reported cached tokens
    (`cache_calls`)."""

    calls: int
    errors: int
    counted_calls: int
    prompt_tokens: int
    completion_tokens: int
    reasoning_tokens: int
    cache_calls: int
    cached_tokens: int
    cache_pct: float | None = None
    """Cached tokens as a share of the prompt tokens of the calls that reported them."""
    gen_calls: int
    tokens_per_s: float | None = None
    """Reply tokens over the time they took (first token to the end), summed over the calls."""
    ttft_ms: int | None = None
    """Average time to the first token."""


class PurposeUsage(UsageTotals):
    purpose: str


class ModelUsage(BaseModel):
    server: str
    """Empty for calls made before servers were recorded (before 0.22.0)."""
    model: str
    total: UsageTotals
    purposes: list[PurposeUsage]


class SpeedPoint(BaseModel):
    hour: int
    """Start of the hour (unix seconds)."""
    server: str
    model: str
    calls: int
    tokens_per_s: float | None = None
    ttft_ms: int | None = None


class ModelStats(BaseModel):
    period: Period
    since: float | None = None
    models: list[ModelUsage]
    speed: list[SpeedPoint]


def _totals(sums: dict[str, Any]) -> dict[str, Any]:
    gen_ms, gen_calls = sums["gen_ms"], sums["gen_calls"]
    cache_prompt = sums["cache_prompt_tokens"]
    return {
        **{k: v for k, v in sums.items() if k in UsageTotals.model_fields},
        "cache_pct": round(100 * sums["cached_tokens"] / cache_prompt, 1) if cache_prompt else None,
        "tokens_per_s": round(sums["gen_tokens"] / (gen_ms / 1000), 1) if gen_ms else None,
        "ttft_ms": round(sums["ttft_ms"] / gen_calls) if gen_calls else None,
    }


def _add(into: dict[str, Any], row: dict[str, Any]) -> None:
    for key, value in row.items():
        if isinstance(value, int) and key not in ("server", "model", "purpose"):
            into[key] = into.get(key, 0) + value


@router.get("/stats")
async def model_stats(request: Request, period: Period = "24h") -> ModelStats:
    hourly: HourlyTotals = request.app.state.tracing.hourly
    span = PERIOD_S[period]
    since = time.time() - span if span is not None else None
    grouped: dict[tuple[str, str], tuple[dict[str, Any], list[dict[str, Any]]]] = {}
    for row in await hourly.rows(since):
        total, purposes = grouped.setdefault((row["server"], row["model"]), ({}, []))
        _add(total, row)
        purposes.append({"purpose": row["purpose"], **_totals(row)})
    models = [
        ModelUsage(
            server=server,
            model=model,
            total=UsageTotals(**_totals(total)),
            purposes=[PurposeUsage(**p) for p in purposes],
        )
        for (server, model), (total, purposes) in grouped.items()
    ]
    speed = [
        SpeedPoint(
            hour=p["bucket"],
            server=p["server"],
            model=p["model"],
            calls=p["calls"],
            tokens_per_s=round(p["gen_tokens"] / (p["gen_ms"] / 1000), 1) if p["gen_ms"] else None,
            ttft_ms=round(p["ttft_ms"] / p["gen_calls"]) if p["gen_calls"] else None,
        )
        for p in await hourly.series(since, HOUR)
    ]
    return ModelStats(period=period, since=since, models=models, speed=speed)
