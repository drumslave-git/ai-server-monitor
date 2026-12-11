"""The model's sampling settings ("auto" is not sent, so the server's own apply), the profile the
app gives a model (no server-specific guesses: the typed context size, a family by name) and
that the model is only ever asked through the OpenAI-compatible `/v1` API."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
import respx
from fastapi.testclient import TestClient
from pydantic import ValidationError
from pydantic_ai import Agent
from pydantic_ai.messages import ThinkingPart

from ai_server_monitor.agent.models import ModelHub, family_profile, model_profile, model_settings
from ai_server_monitor.config import Bootstrap, LLMSettings, Settings, settings_json_schema
from ai_server_monitor.db import Database
from ai_server_monitor.main import create_app
from ai_server_monitor.settings_store import SettingsStore, upgrade_stored

from .conftest import CTX, LLM_URL, model_body
from .test_chat import call, say, streamed

# --------------------------------------------------------------------------- settings


def test_sampling_defaults_to_auto_and_accepts_numbers() -> None:
    cfg = LLMSettings()
    assert (cfg.temperature, cfg.top_p, cfg.top_k) == ("auto", "auto", "auto")
    cfg = LLMSettings(temperature=0.7, top_p=0.9, top_k=40)
    assert (cfg.temperature, cfg.top_p, cfg.top_k) == (0.7, 0.9, 40)
    for bad in ({"temperature": 3}, {"top_p": 0}, {"top_k": -1}, {"temperature": "hot"}):
        with pytest.raises(ValidationError):
            LLMSettings(**bad)


def test_schema_offers_number_or_auto() -> None:
    props = settings_json_schema()["$defs"]["MainLLMSettings"]["properties"]
    for name in ("temperature", "top_p", "top_k"):
        kinds = props[name]["anyOf"]
        assert {"const": "auto", "type": "string"} in kinds
        assert any(k.get("type") in ("number", "integer") for k in kinds)
        assert props[name]["default"] == "auto"
    assert "Extra body" in props["top_k"]["description"]  # says a hand-written one wins


async def test_a_stored_draft_tokens_key_is_dropped_on_load_and_nothing_else(db: Database) -> None:
    raw = Settings().storage_dict()
    raw["llm"].update(model="kept", top_k=40, draft_tokens=4)  # a row of an older version
    await db.kv_set("settings", raw)
    store = SettingsStore(db)
    settings = await store.load()
    assert (settings.llm.model, settings.llm.top_k) == ("kept", 40)
    assert not hasattr(settings.llm, "draft_tokens")
    assert "draft_tokens" not in (await db.kv_get("settings"))["llm"]


def test_old_default_temperature_becomes_auto_but_a_chosen_one_stays() -> None:
    cleaned, dropped = upgrade_stored({"llm": {"temperature": 0.2, "model": "m"}})
    assert cleaned == {"llm": {"model": "m"}} and dropped
    kept, dropped = upgrade_stored({"llm": {"temperature": 0.5}})
    assert kept == {"llm": {"temperature": 0.5}} and not dropped


# --------------------------------------------------------------------------- request payload


def test_auto_sends_no_sampling_values() -> None:
    out = model_settings(LLMSettings(base_url=LLM_URL, model="m"))
    assert not {"temperature", "top_p", "top_k", "extra_body"} & out.keys()


def test_chosen_values_are_sent_and_top_k_goes_in_the_request_body() -> None:
    cfg = LLMSettings(base_url=LLM_URL, model="m", temperature=0.7, top_p=0.9, top_k=40)
    out: Any = model_settings(cfg)
    assert (out["temperature"], out["top_p"]) == (0.7, 0.9)
    assert "top_k" not in out and out["extra_body"] == {"top_k": 40}


def test_a_hand_written_top_k_in_extra_body_wins() -> None:
    cfg = LLMSettings(base_url=LLM_URL, model="m", top_k=40, extra_body={"top_k": 5, "min_p": 0.1})
    out: Any = model_settings(cfg)
    assert out["extra_body"] == {"top_k": 5, "min_p": 0.1}


@respx.mock
@pytest.mark.parametrize("top_k", ["auto", 40])
def test_the_settings_test_sends_top_k_in_the_body_and_nothing_for_auto(
    bootstrap: Bootstrap, shell: list[str], top_k: Any
) -> None:
    respx.get(f"{LLM_URL}/models").mock(return_value=httpx.Response(404))
    route = respx.post(f"{LLM_URL}/chat/completions").mock(
        side_effect=[streamed(call("bash", {"command": "echo x"})), streamed(say("OK"))]
    )
    with TestClient(create_app(bootstrap)) as client:
        body = model_body("m", top_k=top_k)
        result = client.post("/api/settings/test-llm", json=body).json()
    assert result["ok"] is True, result
    sent = json.loads(route.calls.last.request.content)
    assert not {"temperature", "top_p"} & sent.keys()
    assert sent.get("top_k") == (None if top_k == "auto" else top_k)


# --------------------------------------------------------------------------- the profile


def test_the_profile_has_the_typed_context_window_and_no_thinking_field() -> None:
    profile: Any = model_profile(LLMSettings(base_url=LLM_URL, model="m", context_size=12000))
    assert profile["context_window"] == 12000
    assert profile["openai_chat_supports_max_completion_tokens"] is False
    assert "openai_chat_thinking_field" not in profile
    assert model_profile(LLMSettings(base_url=LLM_URL, model="m"))["context_window"] is None


def test_a_plain_model_name_gets_its_family_and_a_vendor_name_is_left_alone() -> None:
    assert family_profile("qwen3:8b") is not None and family_profile("gemma4:e4b") is not None
    assert family_profile("Llama3.1:8b") is not None
    assert family_profile("some-unknown-model") is None
    assert family_profile("unsloth/qwen3-8b") is None  # the provider's own default covers it
    qwen = model_profile(LLMSettings(base_url=LLM_URL, model="qwen3:8b", context_size=1000))
    assert qwen["context_window"] == 1000  # the typed size wins over the family's


@pytest.mark.parametrize("field", ["reasoning", "reasoning_content"])
async def test_thinking_is_read_from_a_reply_of_any_server(field: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        message = {"role": "assistant", "content": "Done.", field: "let me think"}
        choice = {"index": 0, "message": message, "finish_reason": "stop"}
        return httpx.Response(
            200,
            json={"id": "c1", "object": "chat.completion", "model": "m", "choices": [choice]},
        )

    settings = Settings.model_validate(
        {"llm": {"base_url": "http://other.test/v1", "model": "m", "context_size": CTX}}
    )
    hub = ModelHub(settings, transport=httpx.MockTransport(handler))
    try:
        result = await Agent(hub.model("main")).run("hi")
    finally:
        await hub.aclose()
    parts = [p for m in result.all_messages() for p in m.parts if isinstance(p, ThinkingPart)]
    assert [p.content for p in parts] == ["let me think"] and result.output == "Done."


# --------------------------------------------------------------------------- only /v1


@respx.mock
def test_the_app_asks_a_server_only_under_v1(bootstrap: Bootstrap, shell: list[str]) -> None:
    """A settings save, the Test button, a chat and an upload: every request is a `/v1/...` one."""
    respx.get(f"{LLM_URL}/models").mock(return_value=httpx.Response(404))
    respx.post(f"{LLM_URL}/chat/completions").mock(
        side_effect=[streamed(call("bash", {"command": "echo x"})), streamed(say("OK"))]
        + [streamed(say("fine"))] * 6
    )
    app = create_app(
        bootstrap,
        seed_settings=Settings.model_validate(
            {"llm": {"base_url": LLM_URL, "model": "m", "context_size": CTX}}
        ),
    )
    with TestClient(app) as client:
        values = client.get("/api/settings").json()["values"]
        values["servers"]["servers"][0]["models"].append({"name": "other", "context_size": CTX})
        values["llm"]["model"] = "other"
        assert client.put("/api/settings", json=values).status_code == 200
        body = model_body("m")
        assert client.post("/api/settings/test-llm", json=body).json()["ok"] is True
        assert client.post("/api/chat", json={"message": "hello"}).status_code == 200
        upload = client.post(
            "/api/chat/upload",
            data={"message": "see"},
            files=[("files", ("a.txt", b"hi", "text/plain"))],
        )
        assert upload.status_code == 200, upload.text
    paths = [c.request.url.path for c in respx.calls]
    assert paths and all(p.startswith("/v1/") for p in paths), paths
