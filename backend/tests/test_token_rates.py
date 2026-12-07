"""Characters per token measured from the token counts the server reports (`llm/rates.py`):
what a call's prompt counts, which calls are measured (with the trace on or off), the densest
rate kept per model and per check, stored and loaded again, and what the hub gives out."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.config import Settings
from ai_server_monitor.db import Database
from ai_server_monitor.llm.rates import START, TokenRates, counted_for, model_rate, prompt_chars

from .conftest import LLM_URL, chat_response, sse
from .test_chat import FakeLLM
from .test_tracing_transport import Rig, make_rig  # noqa: F401 (make_rig: a fixture)
from .tracing_helpers import make_tracing

MODEL = "test-model"  # what the rig's client asks for

# --------------------------------------------------------------------------- what is counted


def test_the_characters_of_a_prompt_are_its_messages_tool_calls_reasoning_and_tools() -> None:
    tools = [{"type": "function", "function": {"name": "bash", "parameters": {}}}]
    payload = {
        "model": MODEL,
        "messages": [
            {"role": "system", "content": "abcd"},
            {"role": "user", "content": [{"type": "text", "text": "efg"}]},
            {
                "role": "assistant",
                "content": None,
                "reasoning_content": "hm",
                "tool_calls": [{"function": {"name": "bash", "arguments": '{"c":1}'}}],
            },
            {"role": "tool", "content": "out"},
        ],
        "tools": tools,
    }
    tool_json = len(json.dumps(tools, ensure_ascii=False))
    assert prompt_chars(payload) == 4 + 3 + 2 + len("bash") + len('{"c":1}') + 3 + tool_json
    assert prompt_chars({"messages": [{"role": "user", "content": "x"}]}) == 1
    assert prompt_chars({}) == 0


def test_a_prompt_with_an_image_has_no_character_count() -> None:
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
    payload = {"messages": [{"role": "user", "content": [{"type": "text", "text": "a"}, image]}]}
    assert prompt_chars(payload) is None


# --------------------------------------------------------------------------- the kept rate


async def test_nothing_counted_gives_start_and_the_densest_rate_is_kept(db: Database) -> None:
    rates = TokenRates(db)
    assert rates.rate("m") == START == 1.0
    assert rates.observe("m", "", 4000, 1000)  # 4.0
    assert rates.observe("m", "", 3000, 1000)  # 3.0: denser, kept
    assert not rates.observe("m", "", 8000, 1000)  # 8.0: not kept
    assert not rates.observe("m", "", 6000, 2000)  # 3.0 again: nothing new
    assert not rates.observe("m", "", 0, 10) and not rates.observe("m", "", 10, 0)
    assert rates.rate("m") == 3.0
    assert rates.rate("m", "disk:usage") == START  # a check has its own rate
    assert rates.rate("other") == START


async def test_the_rates_are_stored_and_loaded_again(db: Database) -> None:
    rates = TokenRates(db)
    rates.observe("m", "", 3000, 1000)
    rates.observe("m", "disk:usage", 1900, 1000)
    await rates.save("m", "")
    await rates.save("m", "disk:usage")
    rates.observe("m", "", 2000, 1000)
    await rates.save("m", "")  # a denser rate replaces the row
    again = TokenRates(db)
    await again.load()
    assert again.rate("m") == 2.0 and again.rate("m", "disk:usage") == 1.9
    rows = await db.fetchall("SELECT model, scope, chars, tokens FROM token_rates ORDER BY scope")
    assert [tuple(r) for r in rows] == [("m", "", 2000, 1000), ("m", "disk:usage", 1900, 1000)]


# --------------------------------------------------------------------------- measured calls


def counted(prompt_tokens: int) -> Any:
    return lambda request: chat_response(
        "ok", usage={"prompt_tokens": prompt_tokens, "completion_tokens": 1}
    )


def user(chars: int) -> list[dict[str, Any]]:
    return [{"role": "user", "content": "x" * chars}]


async def stored(db: Database) -> list[tuple[Any, ...]]:
    rows = await db.fetchall("SELECT model, scope, chars, tokens FROM token_rates ORDER BY scope")
    return [tuple(r) for r in rows]


@pytest.mark.parametrize("trace", [True, False], ids=["trace on", "trace off"])
async def test_a_call_the_server_counted_is_measured_whether_or_not_it_is_traced(
    make_rig: Any,  # noqa: F811
    db: Database,
    trace: bool,
) -> None:
    rig: Rig = await make_rig(counted(10))
    rig.tracing.config.enabled = trace
    assert (await rig.client.complete(user(40))).content == "ok"
    assert len(await rig.rows()) == (1 if trace else 0)  # rows() waits for the writes
    assert rig.tracing.rates.rate(MODEL) == 4.0
    assert await stored(db) == [(MODEL, "", 40, 10)]


async def test_a_streamed_call_is_measured_from_its_last_usage_frame(
    make_rig: Any,  # noqa: F811
) -> None:
    body = sse(
        {"choices": [{"index": 0, "delta": {"content": "ok"}, "finish_reason": "stop"}]},
        {"choices": [], "usage": {"prompt_tokens": 20, "completion_tokens": 1}},
        "[DONE]",
    )
    rig: Rig = await make_rig(lambda request: httpx.Response(200, content=body))
    async for _ in rig.client.stream(user(50)):
        pass
    await rig.tracing.flush()
    assert rig.tracing.rates.rate(MODEL) == 2.5


async def test_a_call_the_server_did_not_count_is_not_measured(
    make_rig: Any,  # noqa: F811
    db: Database,
) -> None:
    rig: Rig = await make_rig(lambda request: chat_response("ok"))
    await rig.client.complete(user(40))
    (row,) = await rig.rows()
    assert row["usage_estimated"]  # the trace estimated it: not a count to measure by
    assert rig.tracing.rates.rate(MODEL) == START
    assert await stored(db) == []


async def test_a_call_with_an_image_is_not_measured(make_rig: Any) -> None:  # noqa: F811
    rig: Rig = await make_rig(counted(1000))
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}
    await rig.client.complete([{"role": "user", "content": [{"type": "text", "text": "a"}, image]}])
    await rig.tracing.flush()
    assert rig.tracing.rates.rate(MODEL) == START


async def test_calls_counted_for_a_check_are_measured_for_it_and_for_the_model(
    make_rig: Any,  # noqa: F811
    db: Database,
) -> None:
    rig: Rig = await make_rig(counted(10))
    with counted_for("disk:usage"):
        await rig.client.complete(user(30))  # 3.0
    await rig.client.complete(user(20))  # 2.0: the model's rate, not the check's
    await rig.tracing.flush()
    assert rig.tracing.rates.rate(MODEL, "disk:usage") == 3.0
    assert rig.tracing.rates.rate(MODEL) == 2.0
    assert await stored(db) == [(MODEL, "", 20, 10), (MODEL, "disk:usage", 30, 10)]


async def test_the_app_loads_the_stored_rates_at_start(db: Database) -> None:
    rates = TokenRates(db)
    rates.observe(MODEL, "", 2500, 1000)
    await rates.save(MODEL, "")
    tracing = await make_tracing(db)
    assert tracing.rates.rate(MODEL) == START  # a new service has read nothing yet
    await tracing.rates.load()
    assert tracing.rates.rate(MODEL) == 2.5


# --------------------------------------------------------------------------- what the hub gives


async def test_the_hub_gives_each_profile_the_rate_of_its_model(db: Database) -> None:
    settings = Settings.model_validate(
        {
            "llm": {"base_url": LLM_URL, "model": "big", "context_size": 8192},
            "worker": {
                "enabled": True,
                "base_url": LLM_URL,
                "model": "small",
                "context_size": 4096,
            },
        }
    )
    tracing = await make_tracing(db)
    tracing.rates.observe("big", "", 3000, 1000)
    tracing.rates.observe("big", "disk:usage", 1900, 1000)
    tracing.rates.observe("small", "", 4000, 1000)
    hub = ModelHub(settings, tracing=tracing, transport=httpx.MockTransport(FakeLLM().handler))
    try:
        assert hub.chars_per_token("main") == 3.0
        assert hub.chars_per_token("main", "disk:usage") == 1.9
        assert hub.chars_per_token("main", "docker:status") == START
        assert hub.chars_per_token("worker") == 4.0
        model = hub.model("main")
        assert model_rate(model) == 3.0
        tracing.rates.observe("big", "", 2000, 1000)  # measured later: asked for each time
        assert model_rate(model) == 2.0
    finally:
        await hub.aclose()
    untraced = ModelHub(settings, transport=httpx.MockTransport(FakeLLM().handler))
    try:
        assert untraced.chars_per_token("main") == START
        assert model_rate(untraced.model("main")) == START
    finally:
        await untraced.aclose()
    assert model_rate(object()) == START  # a model the hub did not build (a test's)
