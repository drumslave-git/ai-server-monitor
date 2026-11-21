"""The context window a run is sized from (`llm/window.py`) and compaction instead of a hard cut
(`agent/compaction.py`): where the number comes from, when a conversation is summarised, that the
chat sends its whole stored history, and what the window decides elsewhere (tool result length,
explain budget, the model-info answer)."""

from __future__ import annotations

import json
import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.agent.runtime import AgentConfig, AgentTool, history_messages, run_agent
from ai_server_monitor.chat.explain import CHARS_PER_TOKEN, SOURCE_SHARE, budget_chars
from ai_server_monitor.config import Bootstrap, LLMSettings, Settings
from ai_server_monitor.db import Database
from ai_server_monitor.llm.modelinfo import clear_cache
from ai_server_monitor.llm.window import (
    ASSUMED_WINDOW,
    Window,
    WindowResolver,
    choose_window,
    result_chars,
    run_result_chars,
    use_run_window,
)
from ai_server_monitor.main import create_app
from ai_server_monitor.settings_store import SettingsStore

from .conftest import LLM_URL
from .test_chat import FakeLLM, ask, call, make_app, say
from .test_variant import OLLAMA, OTHER, Recorder

# --------------------------------------------------------------------------- choose_window


def test_the_typed_context_size_wins_then_what_is_loaded_then_the_assumed_window() -> None:
    typed = LLMSettings(base_url=OTHER, model="m", context_size=8192)
    plain = LLMSettings(base_url=OTHER, model="m")
    assert choose_window(typed, 65536) == Window(8192, "typed")  # typed beats loaded
    assert choose_window(plain, 65536) == Window(65536, "loaded")
    assert choose_window(plain, None) == Window(ASSUMED_WINDOW, "assumed")
    assert ASSUMED_WINDOW == 200_000


def test_a_tool_result_may_take_a_tenth_of_the_window() -> None:
    assert result_chars(200_000) == 80_000
    assert result_chars(8192) == 3276
    assert result_chars(0) == 1  # never zero


# --------------------------------------------------------------------------- WindowResolver


async def test_a_typed_size_is_known_at_once_and_nothing_is_read() -> None:
    backend = Recorder()
    resolver = WindowResolver(
        LLMSettings(base_url=OLLAMA, model="m", context_size=4096), transport=backend.transport
    )
    assert resolver.current == Window(4096, "typed")
    assert await resolver.resolve() == Window(4096, "typed")
    assert backend.seen == []


async def test_ollama_is_asked_before_each_request_until_the_model_is_loaded() -> None:
    """A model that is not loaded has no read-back: the first request runs on the assumed
    window; once it has answered it is loaded and the next one is sized from it."""
    backend = Recorder(ps={"models": []})
    resolver = WindowResolver(LLMSettings(base_url=OLLAMA, model="gemma4:e4b"), transport=None)
    resolver._transport = backend.transport
    assert resolver.current == Window(ASSUMED_WINDOW, "assumed")
    assert await resolver.resolve() == Window(ASSUMED_WINDOW, "assumed")
    assert await resolver.resolve() == Window(ASSUMED_WINDOW, "assumed")
    assert len(backend.seen) == 2  # one GET per request while unknown
    backend.ps = {"models": [{"name": "gemma4:e4b", "context_length": 32768}]}
    assert await resolver.resolve() == Window(32768, "loaded")
    assert resolver.current == Window(32768, "loaded")
    assert len(backend.seen) == 3
    assert await resolver.resolve() == Window(32768, "loaded")
    assert len(backend.seen) == 3  # known: no more GETs for the run


async def test_llama_server_is_asked_once_and_its_n_ctx_is_the_window() -> None:
    backend = Recorder(props={"default_generation_settings": {"n_ctx": 16384}})
    resolver = WindowResolver(LLMSettings(base_url=OTHER, model="m"), transport=backend.transport)
    assert await resolver.resolve() == Window(16384, "loaded")
    assert await resolver.resolve() == Window(16384, "loaded")
    assert [r.url.path for r in backend.seen] == ["/props"]


async def test_a_backend_that_never_answers_is_asked_once_and_the_window_is_assumed(
    caplog: pytest.LogCaptureFixture,
) -> None:
    backend = Recorder()  # no /props: 404
    cfg = LLMSettings(base_url=OTHER, model="some-model")
    resolver = WindowResolver(cfg, transport=backend.transport)
    with caplog.at_level(logging.WARNING, logger="ai_server_monitor.llm.window"):
        assert await resolver.resolve() == Window(ASSUMED_WINDOW, "assumed")
        assert await resolver.resolve() == Window(ASSUMED_WINDOW, "assumed")
    assert len(backend.seen) == 1
    said = [r for r in caplog.records if "some-model" in r.getMessage()]
    assert len(said) == 1 and "200000" in said[0].getMessage()  # named once, not per request


async def test_without_a_profile_or_an_endpoint_nothing_is_read() -> None:
    assert await WindowResolver().resolve() == Window(ASSUMED_WINDOW, "assumed")
    backend = Recorder()
    unset = WindowResolver(LLMSettings(), transport=backend.transport)
    assert await unset.resolve() == Window(ASSUMED_WINDOW, "assumed")
    assert backend.seen == []


def test_the_hub_gives_the_resolver_of_a_profile() -> None:
    settings = Settings.model_validate(
        {
            "llm": {"base_url": LLM_URL, "model": "fake", "context_size": 9000},
            "worker": {"base_url": LLM_URL, "model": "small"},
        }
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(FakeLLM().handler))
    assert hub.window("main").current == Window(9000, "typed")
    assert hub.window("worker").current == Window(ASSUMED_WINDOW, "assumed")


def test_outside_a_run_a_tool_result_is_sized_from_the_assumed_window() -> None:
    assert run_result_chars() == result_chars(ASSUMED_WINDOW)
    token = use_run_window(
        WindowResolver(LLMSettings(base_url=OTHER, model="m", context_size=1000))
    )
    try:
        assert run_result_chars() == result_chars(1000)
    finally:
        from ai_server_monitor.llm.window import _current

        _current.reset(token)


# --------------------------------------------------------------------------- compaction

LINE = "word " * 100  # 500 characters, about 125 tokens


def long_history(pairs: int) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for n in range(pairs):
        out.append({"role": "user", "content": f"question {n}: {LINE}"})
        out.append({"role": "assistant", "content": f"answer {n}: {LINE}"})
    return out


def two_hubs(window: int | None, main: FakeLLM, summary: FakeLLM) -> tuple[ModelHub, ModelHub]:
    llm: dict[str, Any] = {"base_url": LLM_URL, "model": "fake", "max_retries": 0}
    if window:
        llm["context_size"] = window
    settings = Settings.model_validate({"llm": llm, "worker": {"max_retries": 0}})
    return (
        ModelHub(settings, transport=httpx.MockTransport(main.handler)),
        ModelHub(settings, transport=httpx.MockTransport(summary.handler)),
    )


async def run_with(
    window: int | None, history: list[dict[str, str]], main: FakeLLM, summary: FakeLLM
) -> list[dict[str, Any]]:
    hub, summary_hub = two_hubs(window, main, summary)
    try:
        cfg = AgentConfig(
            model=hub.model("main"),
            instructions="test",
            window=hub.window("main"),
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


async def test_the_window_of_an_unloaded_ollama_model_is_asked_before_the_request() -> None:
    """On Ollama the model answered what it has loaded between two requests of a run."""
    backend = Recorder(ps={"models": [{"name": "gemma4:e4b", "context_length": 2000}]})
    main = FakeLLM(say("Carry on."))
    summary = FakeLLM(say("SUMMARY of the old part."))
    settings = Settings.model_validate(
        {"llm": {"base_url": OLLAMA, "model": "gemma4:e4b", "max_retries": 0}}
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(main.handler))
    summary_hub = ModelHub(settings, transport=httpx.MockTransport(summary.handler))
    try:
        cfg = AgentConfig(
            model=hub.model("main"),
            instructions="test",
            window=WindowResolver(settings.llm, transport=backend.transport),
            summarizer=summary_hub.model("main"),
        )
        history = history_messages(long_history(20))
        events = [e async for e in run_agent(cfg, "and now?", history=history)]
    finally:
        await hub.aclose()
        await summary_hub.aclose()
    assert events[-1]["output"] == "Carry on."
    assert len(summary.requests) == 1 and [r.url.path for r in backend.seen] == ["/api/ps"]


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


def explain_app(llm: dict[str, Any], transport: httpx.MockTransport) -> Any:
    settings = Settings.model_validate({"llm": llm})
    return SimpleNamespace(
        settings=settings,
        models=ModelHub(settings, transport=transport),
        _llm_transport=transport,
    )


def trained_length(length: int) -> httpx.MockTransport:
    """An Ollama whose model was trained for `length` tokens and has nothing loaded."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/show":
            return httpx.Response(
                200,
                json={"capabilities": ["completion"], "model_info": {"x.context_length": length}},
            )
        return httpx.Response(200, json={"models": []})

    return httpx.MockTransport(handler)


async def test_the_explain_budget_is_a_share_of_the_resolved_window() -> None:
    app = explain_app(
        {"base_url": LLM_URL, "model": "fake", "context_size": 16000},
        httpx.MockTransport(FakeLLM().handler),
    )
    assert await budget_chars(app) == int(16000 * SOURCE_SHARE * CHARS_PER_TOKEN)
    app.models.window("main")  # (a typed size is never read from the backend)


async def test_an_assumed_window_is_capped_by_the_trained_length_of_the_model() -> None:
    clear_cache()
    llm = {"base_url": OLLAMA, "model": "gemma4:e4b", "max_retries": 0}
    capped = explain_app(llm, trained_length(8192))
    assert await budget_chars(capped) == int(8192 * SOURCE_SHARE * CHARS_PER_TOKEN)
    clear_cache()
    roomy = explain_app(llm, trained_length(1_000_000))  # longer than the assumed: not raised
    assert await budget_chars(roomy) == int(ASSUMED_WINDOW * SOURCE_SHARE * CHARS_PER_TOKEN)
    clear_cache()
    unknown = explain_app(llm, httpx.MockTransport(lambda r: httpx.Response(404)))
    assert await budget_chars(unknown) == int(ASSUMED_WINDOW * SOURCE_SHARE * CHARS_PER_TOKEN)


async def test_a_loaded_window_is_not_capped_by_the_trained_length() -> None:
    clear_cache()
    llm = {"base_url": OLLAMA, "model": "gemma4:e4b", "max_retries": 0}
    loaded = Recorder(ps={"models": [{"name": "gemma4:e4b", "context_length": 20000}]})
    app = explain_app(llm, loaded.transport)
    assert await budget_chars(app) == int(20000 * SOURCE_SHARE * CHARS_PER_TOKEN)


# --------------------------------------------------------------------------- model info


def test_the_model_info_answer_names_the_window_and_where_it_comes_from(
    bootstrap: Bootstrap,
) -> None:
    BODY = {"base_url": OTHER, "model": "m"}
    llama = Recorder(props={"default_generation_settings": {"n_ctx": 16384}})

    def info(body: dict[str, Any], transport: httpx.MockTransport) -> dict[str, Any]:
        app = create_app(bootstrap, llm_transport=transport, seed_settings=Settings())
        with TestClient(app) as client:
            response = client.post("/api/settings/llm-model-info", json=body)
            assert response.status_code == 200, response.text
            return response.json()

    typed = info({**BODY, "context_size": 4096}, llama.transport)
    assert (typed["context_window"], typed["context_source"]) == (4096, "typed")
    loaded = info(BODY, llama.transport)
    assert (loaded["context_window"], loaded["context_source"]) == (16384, "loaded")
    assumed = info(BODY, Recorder().transport)
    assert (assumed["context_window"], assumed["context_source"]) == (200_000, "assumed")


# --------------------------------------------------------------------------- tool result length


async def test_a_tool_result_is_cut_to_a_tenth_of_the_window() -> None:
    async def big(_: dict[str, Any]) -> str:
        return "x" * 50_000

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
                window=hub.window("main"),
                summarizer=summary_hub.model("main"),
            )
            events = [e async for e in run_agent(cfg, "dump it")]
        finally:
            await hub.aclose()
            await summary_hub.aclose()
        [result] = [e for e in events if e["type"] == "tool_result"]
        assert result["truncated"] is (window == 1000)
        # a 1000 token window allows 400 characters (a little more for the cut marker)
        assert (result["size"] < 1000) is (window == 1000)
