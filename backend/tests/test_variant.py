"""The context size and draft tokens of a model profile on Ollama: applied through a model
variant `<model>-asm` (created on save and at start-up), the model name the hub sends, and the
read-back of the context the backend has loaded (Ollama /api/ps, llama-server /props)."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from ai_server_monitor.agent.models import ModelHub
from ai_server_monitor.config import Bootstrap, LLMSettings, Settings
from ai_server_monitor.llm.modelinfo import clear_cache, read_loaded
from ai_server_monitor.llm.variant import (
    VariantError,
    ensure_variant,
    served_model,
    variant_name,
    wanted,
    wants_variant,
)
from ai_server_monitor.main import create_app

OLLAMA = "http://ollama.test:11434/v1"
OTHER = "http://llm.test/v1"
SHOW = {"parameters": "temperature 1", "capabilities": ["completion"], "model_info": {}}


def _ollama(**over: Any) -> LLMSettings:
    return LLMSettings(base_url=OLLAMA, model="gemma4:e4b", **over)


class Recorder:
    """A mocked host that records requests and answers `/api/create` as told."""

    def __init__(
        self,
        create: httpx.Response | None = None,
        ps: Any = None,
        props: Any = None,
        show: bool = True,
    ):
        self.show = show
        self.create = create or httpx.Response(200, json={"status": "success"})
        self.ps = ps if ps is not None else {"models": []}
        self.props = props
        self.seen: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.seen.append(request)
        path = request.url.path
        if path == "/api/create":
            return self.create
        if path == "/api/ps":
            return httpx.Response(200, json=self.ps)
        if path == "/api/show" and self.show:
            return httpx.Response(200, json=SHOW)
        if path == "/props" and self.props is not None:
            return httpx.Response(200, json=self.props)
        return httpx.Response(404, json={})

    @property
    def creates(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.seen if r.url.path == "/api/create"]

    @property
    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self)


# --------------------------------------------------------------------------- settings


def test_the_fields_are_empty_by_default_and_must_be_positive() -> None:
    cfg = LLMSettings()
    assert cfg.context_size is None and cfg.draft_tokens is None
    assert LLMSettings(context_size=32768, draft_tokens=4).context_size == 32768
    for bad in ({"context_size": 0}, {"draft_tokens": -1}, {"context_size": "big"}):
        with pytest.raises(ValidationError):
            LLMSettings(**bad)


# --------------------------------------------------------------------------- names


def test_variant_name_adds_the_suffix_to_the_whole_name() -> None:
    assert variant_name("gemma4:e4b") == "gemma4:e4b-asm"
    assert variant_name("qwen3.8:27b") == "qwen3.8:27b-asm"
    assert variant_name("foo") == "foo-asm"


def test_a_variant_is_wanted_on_ollama_when_either_value_is_set() -> None:
    assert not wants_variant(_ollama())
    assert wants_variant(_ollama(context_size=8192))
    assert wants_variant(_ollama(draft_tokens=6))
    # not Ollama (llama-server, hosted): launch parameters, nothing to create
    assert not wants_variant(LLMSettings(base_url=OTHER, model="m", context_size=8192))
    assert not wants_variant(LLMSettings(base_url=OLLAMA, context_size=8192))  # no model


def test_served_model_is_the_variant_only_when_one_is_wanted() -> None:
    assert served_model(_ollama()) == "gemma4:e4b"
    assert served_model(_ollama(context_size=8192)) == "gemma4:e4b-asm"
    assert served_model(LLMSettings(base_url=OTHER, model="m", context_size=8192)) == "m"


def test_wanted_lists_the_profiles_as_the_agents_use_them() -> None:
    settings = Settings(llm=_ollama(context_size=4096, api_key="k"), worker={"model": "small"})
    # the worker has no values of its own: only the main model needs a variant
    assert [section for section, _ in wanted(settings)] == ["llm"]
    settings = Settings(
        llm=_ollama(api_key="k"), worker={"model": "small", "draft_tokens": 6, "context_size": 2048}
    )
    [(section, cfg)] = wanted(settings)
    assert section == "worker" and cfg.base_url == OLLAMA  # the main model's endpoint
    assert cfg.api_key.get_secret_value() == "k" and served_model(cfg) == "small-asm"
    both = Settings(llm=_ollama(context_size=4096), worker={"model": "w", "draft_tokens": 3})
    assert [s for s, _ in wanted(both)] == ["llm", "worker"]


# --------------------------------------------------------------------------- creating it


async def test_ensure_variant_sends_the_create_request() -> None:
    rec = Recorder()
    cfg = _ollama(context_size=8192, draft_tokens=6, api_key="sk-1")
    await ensure_variant(cfg, transport=rec.transport)
    [request] = rec.seen
    assert request.method == "POST" and str(request.url) == "http://ollama.test:11434/api/create"
    assert request.headers["authorization"] == "Bearer sk-1"
    assert rec.creates == [
        {
            "model": "gemma4:e4b-asm",
            "from": "gemma4:e4b",
            "parameters": {"num_ctx": 8192, "draft_num_predict": 6},
            "stream": False,
        }
    ]


async def test_ensure_variant_sends_only_the_values_that_are_set() -> None:
    rec = Recorder()
    await ensure_variant(_ollama(draft_tokens=5), transport=rec.transport)
    await ensure_variant(_ollama(context_size=4096), transport=rec.transport)
    assert [c["parameters"] for c in rec.creates] == [
        {"draft_num_predict": 5},
        {"num_ctx": 4096},
    ]


@pytest.mark.parametrize(
    ("reply", "words"),
    [
        (httpx.Response(500, json={"error": "pull model manifest: file does not exist"}), "file"),
        (httpx.Response(404, text="not found"), "not found"),
        (httpx.Response(502), "HTTP 502"),
        (httpx.Response(200, json={"status": "creating"}), "Ollama could not create"),
        (httpx.Response(200, text="<html>"), "Ollama could not create"),
    ],
)
async def test_ensure_variant_says_what_the_server_said(reply: httpx.Response, words: str) -> None:
    with pytest.raises(VariantError) as err:
        await ensure_variant(_ollama(context_size=8192), transport=Recorder(create=reply).transport)
    assert words in str(err.value) and "gemma4:e4b-asm" in str(err.value)


async def test_ensure_variant_reports_an_unreachable_server() -> None:
    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with pytest.raises(VariantError, match=r"Could not create gemma4:e4b-asm.*refused"):
        await ensure_variant(_ollama(context_size=8192), transport=httpx.MockTransport(down))


# --------------------------------------------------------------------------- saving


def _client(bootstrap: Bootstrap, rec: Recorder, **seed: Any) -> TestClient:
    settings = Settings(llm=_ollama(max_retries=0), **seed)
    return TestClient(create_app(bootstrap, llm_transport=rec.transport, seed_settings=settings))


def test_a_save_creates_the_variants_of_both_profiles(bootstrap: Bootstrap) -> None:
    rec = Recorder()
    with _client(bootstrap, rec) as client:
        assert rec.creates == []  # nothing set: nothing created
        values = client.get("/api/settings").json()["values"]
        values["llm"].update(context_size=16384)
        values["worker"].update(model="small", draft_tokens=6)
        assert client.put("/api/settings", json=values).status_code == 200
        assert rec.creates == [
            {
                "model": "gemma4:e4b-asm",
                "from": "gemma4:e4b",
                "parameters": {"num_ctx": 16384},
                "stream": False,
            },
            {
                "model": "small-asm",
                "from": "small",
                "parameters": {"draft_num_predict": 6},
                "stream": False,
            },
        ]
        assert client.get("/api/settings").json()["values"]["llm"]["context_size"] == 16384


def test_a_failed_create_rejects_the_save_with_the_servers_message(bootstrap: Bootstrap) -> None:
    rec = Recorder(create=httpx.Response(500, json={"error": "no such model"}))
    with _client(bootstrap, rec) as client:
        values = client.get("/api/settings").json()["values"]
        values["llm"].update(context_size=16384)
        got = client.put("/api/settings", json=values)
        assert got.status_code == 422
        [problem] = got.json()["detail"]
        assert problem["loc"] == ["llm", "model"] and "no such model" in problem["msg"]
        assert client.get("/api/settings").json()["values"]["llm"]["context_size"] is None
        # the worker's failure names the worker
        values["llm"].update(context_size=None)
        values["worker"].update(model="small", context_size=2048)
        got = client.put("/api/settings", json=values)
        assert got.status_code == 422 and got.json()["detail"][0]["loc"] == ["worker", "model"]


def test_a_save_without_values_or_off_ollama_creates_nothing(bootstrap: Bootstrap) -> None:
    rec = Recorder()
    settings = Settings(llm=LLMSettings(base_url=OTHER, model="m", context_size=8192))
    app = create_app(bootstrap, llm_transport=rec.transport, seed_settings=settings)
    with TestClient(app) as client:
        values = client.get("/api/settings").json()["values"]
        values["llm"].update(draft_tokens=3)
        assert client.put("/api/settings", json=values).status_code == 200
    assert rec.creates == []


# --------------------------------------------------------------------------- start-up


def test_start_up_creates_the_variant(bootstrap: Bootstrap) -> None:
    rec = Recorder()
    with _client(bootstrap, rec, worker={"model": "small", "draft_tokens": 4}) as client:
        client.get("/healthz")
    assert [c["model"] for c in rec.creates] == ["small-asm"]
    # and the main profile once it has a value
    rec = Recorder()
    settings = Settings(llm=_ollama(context_size=8192))
    app = create_app(bootstrap, llm_transport=rec.transport, seed_settings=settings)
    with TestClient(app) as client:
        client.get("/healthz")
    assert [c["model"] for c in rec.creates] == ["gemma4:e4b-asm"]


def test_a_failed_create_at_start_up_is_a_warning_and_the_app_starts(
    bootstrap: Bootstrap, caplog: pytest.LogCaptureFixture
) -> None:
    rec = Recorder(create=httpx.Response(500, json={"error": "boom"}))
    settings = Settings(
        llm=_ollama(context_size=8192), worker={"model": "small", "draft_tokens": 4}
    )
    app = create_app(bootstrap, llm_transport=rec.transport, seed_settings=settings)
    with caplog.at_level("WARNING"), TestClient(app) as client:
        assert client.get("/healthz").status_code == 200
    assert len(rec.creates) == 2  # one failure does not skip the other profile
    warned = [r.getMessage() for r in caplog.records if r.levelname == "WARNING"]
    assert any("boom" in m and "llm model" in m for m in warned)
    assert any("boom" in m and "worker model" in m for m in warned)


# --------------------------------------------------------------------------- the hub


async def test_the_hub_sends_the_variant_but_keeps_the_models_name() -> None:
    settings = Settings(
        llm=_ollama(context_size=8192),
        worker={"model": "small", "draft_tokens": 3},
    )
    sent: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content)["model"])
        return httpx.Response(
            200,
            json={
                "id": "1",
                "object": "chat.completion",
                "created": 0,
                "model": sent[-1],
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": "hi"},
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    hub = ModelHub(settings, transport=httpx.MockTransport(answer))
    try:
        for profile in ("main", "worker"):
            model = hub.model(profile)
            await model.client.chat.completions.create(
                model=model.model_name, messages=[{"role": "user", "content": "x"}]
            )
        assert sent == ["gemma4:e4b-asm", "small-asm"]
        assert [hub.name("main"), hub.name("worker")] == ["gemma4:e4b", "small"]
        assert hub.config("main").model == "gemma4:e4b"
    finally:
        await hub.aclose()


def test_the_hub_keeps_the_model_name_without_a_variant() -> None:
    hub = ModelHub(Settings(llm=_ollama()))
    assert hub.model("main").model_name == "gemma4:e4b"
    plain = ModelHub(Settings(llm=LLMSettings(base_url=OTHER, model="m", context_size=4096)))
    assert plain.model("main").model_name == "m"


# --------------------------------------------------------------------------- read-back


async def test_ollama_loaded_context_comes_from_api_ps() -> None:
    ps = {"models": [{"name": "gemma4:e4b", "context_length": 81920}]}
    got = await read_loaded(_ollama(), transport=Recorder(ps=ps).transport)
    assert got == ("ollama", 81920)


async def test_ollama_reads_the_variants_entry_and_is_latest_aware() -> None:
    ps = {
        "models": [
            {"name": "gemma4:e4b", "context_length": 81920},
            {"name": "gemma4:e4b-asm", "model": "gemma4:e4b-asm", "context_length": 4096},
        ]
    }
    cfg = _ollama(context_size=4096)
    assert await read_loaded(cfg, transport=Recorder(ps=ps).transport) == ("ollama", 4096)
    untagged = {"models": [{"name": "foo-asm:latest", "context_length": 2048}]}
    cfg = LLMSettings(base_url=OLLAMA, model="foo", draft_tokens=2)
    assert await read_loaded(cfg, transport=Recorder(ps=untagged).transport) == ("ollama", 2048)
    by_model = {"models": [{"name": "x", "model": "foo:latest", "context_length": 512}]}
    cfg = LLMSettings(base_url=OLLAMA, model="foo")
    assert await read_loaded(cfg, transport=Recorder(ps=by_model).transport) == ("ollama", 512)


async def test_ollama_model_not_loaded_or_not_reporting_gives_no_context() -> None:
    assert await read_loaded(_ollama(), transport=Recorder().transport) == ("ollama", None)
    other = {"models": [{"name": "another:7b", "context_length": 999}]}
    assert await read_loaded(_ollama(), transport=Recorder(ps=other).transport) == ("ollama", None)
    old = {"models": [{"name": "gemma4:e4b"}]}  # an Ollama without context_length
    assert await read_loaded(_ollama(), transport=Recorder(ps=old).transport) == ("ollama", None)
    # the base is loaded but the profile runs through a variant: that one is not
    loaded = {"models": [{"name": "gemma4:e4b", "context_length": 81920}]}
    cfg = _ollama(context_size=4096)
    assert await read_loaded(cfg, transport=Recorder(ps=loaded).transport) == ("ollama", None)


async def test_ollama_that_does_not_answer_ps_gives_nothing_quietly() -> None:
    assert await read_loaded(_ollama(), transport=Recorder(ps=[1]).transport) == (None, None)

    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="oops")

    assert await read_loaded(_ollama(), transport=httpx.MockTransport(broken)) == (None, None)

    def html(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>")

    assert await read_loaded(_ollama(), transport=httpx.MockTransport(html)) == (None, None)

    def down(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down")

    assert await read_loaded(_ollama(), transport=httpx.MockTransport(down)) == (None, None)
    assert await read_loaded(LLMSettings()) == (None, None)  # not configured


async def test_llama_server_loaded_context_comes_from_props() -> None:
    cfg = LLMSettings(base_url="http://llama:8080/v1", model="m", api_key="k")
    rec = Recorder(props={"default_generation_settings": {"n_ctx": 32768}})
    assert await read_loaded(cfg, transport=rec.transport) == ("llama-server", 32768)
    [request] = rec.seen
    # a router is asked about the model, a single server ignores the parameter
    assert request.url.path == "/props" and request.url.params["model"] == "m"
    assert request.headers["authorization"] == "Bearer k"


@pytest.mark.parametrize(
    "props",
    [
        None,  # 404
        {"role": "router"},
        {"default_generation_settings": {}},
        {"default_generation_settings": {"n_ctx": "big"}},
        {"default_generation_settings": {"n_ctx": True}},
        {"default_generation_settings": {"n_ctx": 0}},
        ["n_ctx"],
    ],
)
async def test_anything_but_the_props_shape_is_no_backend(props: Any) -> None:
    cfg = LLMSettings(base_url="http://llama:8080/v1", model="m")
    assert await read_loaded(cfg, transport=Recorder(props=props).transport) == (None, None)


# --------------------------------------------------------------------------- the endpoint


@pytest.fixture(autouse=True)
def _fresh_cache() -> None:
    clear_cache()


def test_model_info_endpoint_reads_back_the_variant_and_its_context(bootstrap: Bootstrap) -> None:
    ps = {"models": [{"name": "gemma4:e4b-asm", "context_length": 4096}]}
    rec = Recorder(ps=ps)
    with _client(bootstrap, rec) as client:
        got = client.post(
            "/api/settings/llm-model-info",
            json={"base_url": OLLAMA, "model": "gemma4:e4b", "context_size": 4096},
        ).json()
        assert got == {
            "available": True,
            "parameters": {"temperature": 1},
            "capabilities": ["completion"],
            "context_length": None,
            "backend": "ollama",
            "served_model": "gemma4:e4b-asm",
            "loaded_context": 4096,
            "variant": True,
            "context_window": 4096,
            "context_source": "typed",
        }
        plain = client.post(
            "/api/settings/llm-model-info", json={"base_url": OLLAMA, "model": "gemma4:e4b"}
        ).json()
        assert plain["served_model"] == "gemma4:e4b" and plain["variant"] is False
        assert plain["loaded_context"] is None and plain["backend"] == "ollama"
        assert (plain["context_window"], plain["context_source"]) == (200000, "assumed")
        # loaded_context is read every time, never cached
        rec.ps = {"models": [{"name": "gemma4:e4b", "context_length": 81920}]}
        again = client.post(
            "/api/settings/llm-model-info", json={"base_url": OLLAMA, "model": "gemma4:e4b"}
        ).json()
        assert again["loaded_context"] == 81920
        assert (again["context_window"], again["context_source"]) == (81920, "loaded")


def test_model_info_endpoint_on_llama_server_has_the_context_but_not_available(
    bootstrap: Bootstrap,
) -> None:
    rec = Recorder(props={"default_generation_settings": {"n_ctx": 16384}}, show=False)
    with _client(bootstrap, rec) as client:
        got = client.post(
            "/api/settings/llm-model-info",
            json={"base_url": "http://llama:8080/v1", "model": "m", "context_size": 4096},
        ).json()
    assert got["available"] is False and got["parameters"] == {}
    assert got["backend"] == "llama-server" and got["loaded_context"] == 16384
    assert got["served_model"] == "m" and got["variant"] is False


def test_model_info_endpoint_with_nothing_set(bootstrap: Bootstrap) -> None:
    with _client(bootstrap, Recorder()) as client:
        got = client.post("/api/settings/llm-model-info", json={"base_url": "", "model": ""}).json()
    assert got["available"] is False and got["backend"] is None
    assert got["served_model"] == "" and got["loaded_context"] is None and got["variant"] is False
