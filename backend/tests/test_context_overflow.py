"""A server that refuses a request as longer than its window: the numbers in its error (the
window and its own count of the request) are kept, every size taken from the window and the
characters per token follows them, and a summary's chunk call is made again at the smaller size
(`llm/window.py`, `jobs/chunks.py`)."""

from __future__ import annotations

import json
from datetime import UTC
from typing import Any

import httpx
import openai
import pytest
from pydantic_ai.exceptions import ModelContextWindowExceededError, ModelHTTPError

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.config import Settings
from ai_server_monitor.db import Database
from ai_server_monitor.jobs.chunks import Answer, summarize_check
from ai_server_monitor.jobs.prompts import chunk_prompt, combine_prompt, render_check_run
from ai_server_monitor.llm.window import Overflow, WindowLimits, parse_overflow

from .conftest import LLM_URL
from .test_summary_chunks import T0, make_run, put
from .test_tracing_transport import Rig, make_rig  # noqa: F401 (make_rig: a fixture)
from .tracing_helpers import make_tracing

MODEL = "test-model"

# What the live server said to run 38999 of summary:daily (qwen4, window 98304, typed 200000).
LIVE = (
    'HTTP 400: {"error":{"message":"This model\'s maximum context length is 98304 tokens. '
    "However, your prompt contains 100669 input tokens, which exceeds this limit even without "
    "any output tokens. Please reduce the length of the input prompt. "
    '(parameter=input_tokens, value=100669)","type":"BadRequestError","param":"input_tokens",'
    '"code":400}}'
)


def overflow_response(request: httpx.Request) -> httpx.Response:
    body = json.loads(LIVE.removeprefix("HTTP 400: "))
    return httpx.Response(400, json=body)


# --------------------------------------------------------------------------- the numbers


def test_the_numbers_of_the_live_error_are_read() -> None:
    assert parse_overflow(LIVE) == Overflow(98304, 100669)


def test_the_other_phrasings_of_the_error_are_read() -> None:
    vllm = (
        "This model's maximum context length is 4096 tokens. However, you requested 5000 tokens "
        "(4900 in the messages, 100 in the completion)."
    )
    assert parse_overflow(vllm) == Overflow(4096, 4900)
    llama = '{"error":{"code":400,"n_prompt_tokens":9000,"n_ctx":8192}}'
    assert parse_overflow(llama) == Overflow(8192, 9000)
    assert parse_overflow("maximum context length is 512 tokens") == Overflow(512, None)


@pytest.mark.parametrize("error", [None, "", "HTTP 400: bad json", "HTTP 429: slow down"])
def test_any_other_error_has_no_numbers(error: str | None) -> None:
    assert parse_overflow(error) is None


def test_the_smaller_window_wins_and_a_model_without_a_limit_keeps_the_typed_one() -> None:
    limits = WindowLimits()
    assert limits.window("m", 200000) == 200000
    limits.observe("m", 98304)
    limits.observe("m", 120000)  # a larger one never replaces it
    limits.observe("m", 0)
    assert limits.window("m", 200000) == 98304
    assert limits.window("m", 50000) == 50000  # typed smaller than the server's
    assert limits.window("other", 200000) == 200000


# --------------------------------------------------------------------------- from the transport


async def test_a_refused_request_gives_the_window_and_a_denser_rate_before_the_error_arrives(
    make_rig: Any,  # noqa: F811
) -> None:
    rig: Rig = await make_rig(overflow_response)
    with pytest.raises(openai.BadRequestError):
        await rig.client.complete([{"role": "user", "content": "x" * 289895}])
    # no flush: the caller that catches the error already sees what the server said
    assert rig.tracing.windows.window(MODEL, 200000) == 98304
    assert rig.tracing.rates.rate(MODEL) == 289895 / 100669


async def test_an_error_that_is_not_an_overflow_changes_nothing(
    make_rig: Any,  # noqa: F811
) -> None:
    rig: Rig = await make_rig(lambda request: httpx.Response(400, json={"error": "bad"}))
    with pytest.raises(openai.BadRequestError):
        await rig.client.complete([{"role": "user", "content": "x" * 100}])
    assert rig.tracing.windows.window(MODEL, 200000) == 200000
    assert rig.tracing.rates.rate(MODEL) == 1.0


async def test_the_hub_gives_the_smaller_of_the_typed_and_the_servers_window(db: Database) -> None:
    settings = Settings.model_validate(
        {
            "llm": {"base_url": LLM_URL, "model": "big", "context_size": 200000},
            "worker": {
                "enabled": True,
                "base_url": LLM_URL,
                "model": "small",
                "context_size": 4096,
            },
        }
    )
    tracing = await make_tracing(db)
    hub = ModelHub(settings, tracing=tracing, transport=httpx.MockTransport(overflow_response))
    try:
        assert hub.context_window("main") == 200000
        tracing.windows.observe("big", 98304)
        tracing.windows.observe("small", 8192)
        assert hub.context_window("main") == 98304
        assert hub.context_window("worker") == 4096  # typed smaller than the server's
    finally:
        await hub.aclose()
    plain = ModelHub(settings, transport=httpx.MockTransport(overflow_response))
    try:
        assert plain.context_window("main") == 200000
    finally:
        await plain.aclose()


# --------------------------------------------------------------------------- the summary


def exceeded() -> ModelContextWindowExceededError:
    return ModelHTTPError.for_category(  # type: ignore[return-value]
        ModelContextWindowExceededError, status_code=400, model_name="m", body=None
    )


class Overflowing:
    """Refuses a call whose text is longer than `window` characters, as a server would."""

    def __init__(self, window: int, shrink: Any = None) -> None:
        self.window = window
        self.shrink = shrink
        self.refused = 0
        self.calls: list[tuple[bool, str]] = []

    async def __call__(self, combine: bool, prompt: str) -> Answer:
        if len(prompt) > self.window:
            self.refused += 1
            if self.shrink:
                self.shrink()
            raise exceeded()
        self.calls.append((combine, prompt))
        return Answer(f"T{len(self.calls)}", "m", 10, 2)


async def check(db: Database, ask: Any, budget: Any, runs: list[dict]) -> Any:
    return await summarize_check(
        db,
        ask,
        slug="storage:usage",
        name="Storage",
        note="",
        runs=runs,
        start=T0 - 1,
        end=T0 + 86400,
        budget=budget,
        turn="t",
    )


async def test_a_refused_chunk_is_cut_again_at_the_smaller_budget_and_asked_again(
    db: Database,
) -> None:
    runs = [make_run(i) for i in range(8)]
    size = len(render_check_run(runs[0])) + 1
    budget = {"now": size * 8}  # the typed window is too large: all eight runs in one chunk
    three = len(chunk_prompt("Storage", "storage:usage", "", runs[:3], UTC))
    ask = Overflowing(window=three, shrink=lambda: budget.update(now=size * 3))
    result = await check(db, ask, lambda: budget["now"], runs)
    assert ask.refused == 1
    chunks = [p for combine, p in ask.calls if not combine]
    assert [sum(f"long line {i}" in c for i in range(8)) for c in chunks] == [3, 3, 2]
    rows = await db.fetchall("SELECT runs FROM chunk_summaries WHERE level = 0 ORDER BY id")
    assert [r["runs"] for r in rows] == [3, 3, 2]  # the refused call stored nothing
    assert result.text


async def test_a_refusal_that_leaves_the_budget_as_it_was_is_raised(db: Database) -> None:
    runs = [make_run(i) for i in range(4)]
    ask = Overflowing(window=10)
    with pytest.raises(ModelContextWindowExceededError):
        await check(db, ask, lambda: 100_000, runs)
    assert ask.refused == 1  # not asked again and again


async def test_a_refused_merge_groups_what_is_left_again(db: Database) -> None:
    runs = [make_run(i) for i in range(4)]
    for i in range(4):  # four stored notes cover all runs: only the merge is left
        await put(db, T0 + i * 60, T0 + i * 60, 1, 0, f"note {i} " + "x" * 50)
    budget = {"now": 10_000}  # one group of four
    notes = [(T0 + i * 60, T0 + i * 60, 1, f"note {i} " + "x" * 50) for i in range(4)]
    pair = len(combine_prompt("Storage", "storage:usage", "", notes[:2], UTC))
    ask = Overflowing(window=pair, shrink=lambda: budget.update(now=1))  # then pairs
    result = await check(db, ask, lambda: budget["now"], runs)
    assert ask.refused == 1
    merges = [p for combine, p in ask.calls if combine]
    assert len(merges) == 3 and all(len(p) <= pair for p in merges)  # two pairs, then their two
    assert result.reused == 4 and result.text.startswith("T")
