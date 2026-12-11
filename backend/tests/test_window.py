"""The context window a run is sized from (`llm/window.py`) and compaction instead of a hard cut
(`agent/compaction.py`): the number is the one typed in Settings, nothing is asked of the server;
when a conversation is summarised, that the chat sends its whole stored history, and what the
window decides elsewhere (tool result length, explain budget), in characters at the rate the
model's server counted (`llm/rates.py`)."""

from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.agent.runtime import AgentConfig, AgentTool, history_messages, run_agent
from ai_server_monitor.chat.explain import MIN_BUDGET_CHARS, SOURCE_SHARE, budget_chars
from ai_server_monitor.config import Bootstrap, Settings
from ai_server_monitor.db import Database
from ai_server_monitor.llm.rates import START, TokenRates
from ai_server_monitor.llm.window import _current, result_chars, run_result_chars, use_run_window
from ai_server_monitor.settings_store import SettingsStore

from .conftest import LLM_URL
from .test_chat import FakeLLM, ask, call, make_app, say

# --------------------------------------------------------------------------- the window


def test_a_tool_result_may_take_a_tenth_of_the_window() -> None:
    assert result_chars(200_000, 4.0) == 80_000
    assert result_chars(8192, 4.0) == 3276
    assert result_chars(8192, 1.9) == 1556
    assert result_chars(8192, START) == 819
    assert result_chars(0, 4.0) == 1  # never zero


def test_the_hub_gives_the_typed_size_of_a_profile_and_no_other() -> None:
    settings = Settings.model_validate(
        {
            "llm": {
                "base_url": LLM_URL,
                "model": "fake",
                "context_size": 9000,
            },
            "worker": {
                "enabled": True,
                "base_url": LLM_URL,
                "model": "small",
                "context_size": 4000,
            },
        }
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(FakeLLM().handler))
    assert hub.context_window("main") == 9000
    assert hub.context_window("worker") == 4000
    assert hub.configured("main") and hub.configured("worker")


def test_a_model_without_a_context_size_is_not_configured_and_has_no_window() -> None:
    settings = Settings.model_validate({"llm": {"base_url": LLM_URL, "model": "fake"}})
    hub = ModelHub(settings, transport=httpx.MockTransport(FakeLLM().handler))
    assert not hub.configured("main")
    with pytest.raises(ValueError, match=r"context size of fake in Settings → LLM servers"):
        hub.context_window("main")


def test_the_decision_model_is_configured_without_a_context_size() -> None:
    settings = Settings.model_validate(
        {"decision": {"enabled": True, "base_url": LLM_URL, "model": "tiny"}}
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(FakeLLM().handler))
    assert hub.configured("decision")


def test_outside_a_run_there_is_no_window_and_inside_one_it_is_the_run_s() -> None:
    with pytest.raises(LookupError):
        run_result_chars()
    rate = [2.0]
    token = use_run_window(1000, lambda: rate[0])
    try:
        assert run_result_chars() == result_chars(1000, 2.0) == 200
        rate[0] = 3.0  # measured during the run: the next result is sized by it
        assert run_result_chars() == 300
    finally:
        _current.reset(token)


# --------------------------------------------------------------------------- compaction

LINE = "word " * 100  # 500 characters, about 125 tokens


def long_history(pairs: int) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for n in range(pairs):
        out.append({"role": "user", "content": f"question {n}: {LINE}"})
        out.append({"role": "assistant", "content": f"answer {n}: {LINE}"})
    return out


def two_hubs(window: int, main: FakeLLM, summary: FakeLLM) -> tuple[ModelHub, ModelHub]:
    llm: dict[str, Any] = {
        "base_url": LLM_URL,
        "model": "fake",
        "max_retries": 0,
    }
    llm["context_size"] = window
    settings = Settings.model_validate({"llm": llm, "worker": {"max_retries": 0}})
    return (
        ModelHub(settings, transport=httpx.MockTransport(main.handler)),
        ModelHub(settings, transport=httpx.MockTransport(summary.handler)),
    )


async def run_with(
    window: int, history: list[dict[str, str]], main: FakeLLM, summary: FakeLLM
) -> list[dict[str, Any]]:
    hub, summary_hub = two_hubs(window, main, summary)
    try:
        cfg = AgentConfig(
            model=hub.model("main"),
            instructions="test",
            context_window=hub.context_window("main"),
            summarizer=summary_hub.model("main"),
        )
        return [e async for e in run_agent(cfg, "and now?", history=history_messages(history))]
    finally:
        await hub.aclose()
        await summary_hub.aclose()


async def test_a_conversation_over_the_window_is_summarised_and_goes_on() -> None:
    main = FakeLLM(say("Carry on."))
    summary = FakeLLM(say("SUMMARY: the user asked ten questions about words."))
    # 40 messages of about 125 tokens: far over 85 % of a 2000 token window
    events = await run_with(2000, long_history(20), main, summary)
    assert events[-1]["output"] == "Carry on." and events[-1]["stopped"] is None
    assert len(summary.requests) == 1  # one worker call wrote the summary
    [request] = main.requests
    sent = json.dumps(request["messages"])
    assert "SUMMARY: the user asked ten questions about words." in sent
    # the first request stays (the harness keeps it); the messages after it were replaced
    assert "question 0:" in sent and "answer 0:" not in sent and "question 1:" not in sent
    assert "and now?" in sent  # the new question is still there
    assert len(request["messages"]) < 40  # fewer messages than the stored conversation


async def test_a_conversation_inside_the_window_is_sent_whole_and_nothing_is_summarised() -> None:
    main = FakeLLM(say("Fine."))
    summary = FakeLLM(say("never asked"))
    events = await run_with(200_000, long_history(20), main, summary)
    assert events[-1]["output"] == "Fine."
    assert summary.requests == []
    sent = json.dumps(main.requests[0]["messages"])
    assert "question 0:" in sent and "answer 19:" in sent
    # the system message, 40 stored messages and the new question
    assert len(main.requests[0]["messages"]) == 42


# --------------------------------------------------------------------------- the chat


def test_the_chat_sends_the_whole_stored_history_not_the_last_messages(
    bootstrap: Bootstrap, shell: list[str]
) -> None:
    """There is no history setting any more: what is too long is compacted, not cut off."""
    llm = FakeLLM(*[say(f"answer {n}") for n in range(8)])
    with TestClient(make_app(bootstrap, llm)) as client:
        session = None
        for n in range(7):
            session = ask(client, f"question {n}", session)[-1]["session_id"]
        ask(client, "question 7", session)
    last = llm.requests[-1]["messages"]
    texts = json.dumps(last)
    for n in range(8):
        assert f"question {n}" in texts
    assert len([m for m in last if m["role"] == "user"]) == 8
    assert len([m for m in last if m["role"] == "assistant"]) == 7


async def test_settings_rows_saved_with_the_removed_keys_still_load_and_save(db: Database) -> None:
    raw = Settings().storage_dict()
    raw["chat"]["history_messages"] = 100  # removed settings of an older version
    raw["chat"]["max_tool_result_chars"] = 30000
    raw["llm"]["model"] = "kept"
    await db.kv_set("settings", raw)
    store = SettingsStore(db)
    settings = await store.load()
    assert settings.llm.model == "kept"  # the rest of the row is untouched
    assert not hasattr(settings.chat, "history_messages")
    assert not hasattr(settings.chat, "max_tool_result_chars")
    saved = await db.kv_get("settings")
    assert "history_messages" not in saved["chat"] and "max_tool_result_chars" not in saved["chat"]
    assert (await store.load()).llm.model == "kept"  # and the repaired row loads quietly


# --------------------------------------------------------------------------- explain budget


def measured(rates: TokenRates) -> Any:
    """Stands in for `Tracing` in a hub: its rates, and a transport left as it is."""
    return SimpleNamespace(rates=rates, wrap_transport=lambda transport, server=None: transport)


def explain_app(llm: dict[str, Any], rates: TokenRates | None = None) -> Any:
    settings = Settings.model_validate({"llm": llm})
    tracing = measured(rates) if rates is not None else None
    return SimpleNamespace(
        settings=settings,
        models=ModelHub(
            settings, tracing=tracing, transport=httpx.MockTransport(FakeLLM().handler)
        ),
    )


def test_the_explain_budget_is_a_share_of_the_typed_window() -> None:
    app = explain_app({"base_url": LLM_URL, "model": "fake", "context_size": 100_000})
    assert budget_chars(app) == int(100_000 * SOURCE_SHARE * START)


def test_the_explain_budget_is_in_characters_at_the_main_model_s_measured_rate(
    db: Database,
) -> None:
    rates = TokenRates(db)
    rates.observe("fake", "", 2500, 1000)
    rates.observe("other", "", 9000, 1000)  # another model's rate is not used
    llm = {"base_url": LLM_URL, "model": "fake", "context_size": 16000}
    assert budget_chars(explain_app(llm, rates)) == int(16000 * SOURCE_SHARE * 2.5)


def test_a_small_window_still_gets_the_least_budget() -> None:
    app = explain_app({"base_url": LLM_URL, "model": "fake", "context_size": 100})
    assert budget_chars(app) == MIN_BUDGET_CHARS


def test_the_explain_budget_of_an_unconfigured_model_is_an_error() -> None:
    app = explain_app({"base_url": LLM_URL, "model": "fake"})
    with pytest.raises(ValueError):
        budget_chars(app)


# --------------------------------------------------------------------------- tool result length


async def big(_: dict[str, Any]) -> str:
    return "x" * 15_000


async def test_a_tool_result_is_cut_to_a_tenth_of_the_window() -> None:

    tool = AgentTool(
        name="dump", description="A long output.", parameters={"type": "object"}, handler=big
    )
    for window in (1000, 200_000):
        main = FakeLLM(call("dump", {}), say("done"))
        hub, summary_hub = two_hubs(window, main, FakeLLM())
        try:
            cfg = AgentConfig(
                model=hub.model("main"),
                instructions="t",
                tools=[tool],
                context_window=hub.context_window("main"),
                summarizer=summary_hub.model("main"),
            )
            events = [e async for e in run_agent(cfg, "dump it")]
        finally:
            await hub.aclose()
            await summary_hub.aclose()
        [result] = [e for e in events if e["type"] == "tool_result"]
        assert result["truncated"] is (window == 1000)
        # nothing counted yet: a 1000 token window allows 100 characters (a little more for
        # the cut marker); a 200000 token window, 20000
        assert (result["size"] < 1000) is (window == 1000)


async def test_a_tool_result_is_cut_at_the_rate_the_model_s_server_counted(
    db: Database,
) -> None:
    tool = AgentTool(
        name="dump", description="A long output.", parameters={"type": "object"}, handler=big
    )
    sizes: dict[float, int] = {}
    for rate in (START, 4.0):
        rates = TokenRates(db)
        if rate != START:
            rates.observe("fake", "", 4000, 1000)
        settings = Settings.model_validate(
            {"llm": {"base_url": LLM_URL, "model": "fake", "context_size": 1000}}
        )
        main = FakeLLM(call("dump", {}), say("done"))
        hub = ModelHub(
            settings, tracing=measured(rates), transport=httpx.MockTransport(main.handler)
        )
        try:
            cfg = AgentConfig(
                model=hub.model("main"),
                instructions="t",
                tools=[tool],
                context_window=hub.context_window("main"),
            )
            events = [e async for e in run_agent(cfg, "dump it")]
        finally:
            await hub.aclose()
        [result] = [e for e in events if e["type"] == "tool_result"]
        assert result["truncated"]
        sizes[rate] = result["size"]
    # 100 characters at START, 400 at four characters per token (each with the cut marker)
    assert 100 <= sizes[START] < 300 and 400 <= sizes[4.0] < 600
